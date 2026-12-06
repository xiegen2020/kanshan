import { createRealtimeClient } from '@volcengine/speech';
import {
  buildToolResultEvent,
  extractTranscript,
  HalfDuplex,
  parseToolCalls,
  type AudioMode,
  type VoiceToolCall,
} from '../../core/voice/bridge';
import type { TurnProgressEventDTO } from '../../shared/apiTypes';

export type WebVoiceTranscript = { role: 'user' | 'assistant'; text: string; final: boolean };

type RealtimeClient = ReturnType<typeof createRealtimeClient>;

const duplex = new HalfDuplex('speaker');
const transcriptListeners = new Set<(event: WebVoiceTranscript) => void>();
const appEventListeners = new Set<(event: string) => void>();
const progressListeners = new Set<(event: TurnProgressEventDTO) => void>();

let client: RealtimeClient | null = null;
let userMuted = false;
let voiceOperation = Promise.resolve();
let currentState = 'idle';
let assistantBuf = '';

function isActive(): boolean {
  return client !== null || ['connecting', 'listening', 'speaking'].includes(currentState);
}

function queueVoiceOperation(run: () => Promise<void>): Promise<void> {
  const next = voiceOperation.then(run);
  voiceOperation = next.catch(() => {});
  return next;
}

async function postJson<T>(path: string, payload: object): Promise<T> {
  const res = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`语音服务请求失败（${res.status}）`);
  return (await res.json()) as T;
}

function notifyEvent(ev: string) {
  for (const cb of appEventListeners) cb(ev);
}

function emitProgress(event: TurnProgressEventDTO): void {
  for (const cb of progressListeners) cb(event);
}

function setState(next: string, detail?: string) {
  currentState = next;
  void postJson('voice/state', { state: next, detail }).catch(() => {});
  notifyEvent('voice:state');
}

function emitTranscript(tr: WebVoiceTranscript) {
  for (const cb of transcriptListeners) cb(tr);
  if (tr.final && tr.text.trim()) {
    void postJson('voice/transcript', tr).catch(() => {});
  }
}

function formatVoiceError(e: unknown): string {
  const err = e as { name?: string; code?: string; message?: string };
  if (err?.name === 'NotAllowedError' || /Permission denied|NotAllowed/i.test(String(err?.message ?? ''))) {
    return '浏览器未授予麦克风权限，请在地址栏允许麦克风后重试。';
  }
  if (err?.name === 'NotFoundError') {
    return '未检测到可用麦克风设备。';
  }
  return `实时语音连接失败：${err?.message ?? String(e)}`;
}

async function runToolsBatch(calls: VoiceToolCall[]) {
  const active = client;
  if (!active) return;
  const results: Array<{ callId: string; output: string }> = [];
  for (const call of calls) {
    if (active !== client) return;
    emitProgress({ channel: 'voice', type: 'tool_start', name: call.name, args: call.args, ts: Date.now() });
    const res = call.badJson
      ? { ok: false, error: 'bad json args' }
      : await postJson<{ ok: boolean; output?: unknown; error?: string }>('voice/tool-call', {
          callId: call.callId,
          name: call.name,
          args: call.args,
        }).catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    emitProgress({ channel: 'voice', type: 'tool_end', name: call.name, ok: res.ok, ts: Date.now() });

    if (active !== client) return;
    const output = res.ok ? JSON.stringify(res.output ?? null) : JSON.stringify({ error: res.error });
    results.push({ callId: call.callId, output });
  }
  if (!results.length || active !== client) return;
  try {
    await active.send(buildToolResultEvent(results));
  } catch {
    // ignore if disconnected mid-call
  }
}

async function stop(): Promise<void> {
  const active = client;
  client = null;
  userMuted = false;
  assistantBuf = '';
  duplex.onPlaying(false);
  if (active) {
    try {
      await active.stop();
    } catch {
      // ignore
    }
  }
  await postJson('voice/stop', {}).catch(() => {});
  setState('idle');
}

async function triggerOpeningGreeting(active: RealtimeClient, openingPrompt: string): Promise<void> {
  if (active !== client || !openingPrompt.trim() || typeof active.send !== 'function') return;
  try {
    await active.send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: openingPrompt }],
      },
    });
    if (active === client) {
      await active.send({ type: 'conversation.item.update', items: [] });
    }
  } catch {
    // non-fatal: user can still speak freely
  }
}

async function start(opts?: { callBriefId?: string }): Promise<void> {
  setState('connecting');
  try {
    const started = await postJson<{
      ok: boolean;
      reason?: string;
      url?: string;
      session?: unknown;
      openingPrompt?: string;
    }>('voice/start', opts?.callBriefId ? { callBriefId: opts.callBriefId } : {});
    if (!started.ok || !started.url) {
      throw new Error(started.reason ?? '实时语音未就绪');
    }

    const nextClient = createRealtimeClient({ url: started.url });
    client = nextClient;

    nextClient.on('event', (evt: any) => {
      if (client !== nextClient) return;
      if (evt?.type === 'conversation.item.input_audio_transcription.started') {
        if (duplex.onUserSpeechStart() === 'interrupt') {
          try {
            (nextClient as any)?.interrupt?.();
          } catch {}
        }
        setState('listening');
      }

      const tr = extractTranscript(evt);
      if (tr) {
        if (tr.role === 'assistant' && !tr.final) {
          assistantBuf += tr.text;
          emitTranscript(tr);
        } else if (tr.role === 'assistant' && tr.final) {
          const finalText = tr.text || assistantBuf;
          assistantBuf = '';
          if (finalText) emitTranscript({ role: 'assistant', text: finalText, final: true });
        } else {
          emitTranscript(tr);
        }
      }

      if (evt?.type === 'error') {
        setState('error', JSON.stringify(evt).slice(0, 180));
      }

      try {
        const calls = parseToolCalls(evt);
        if (calls.length > 0) void runToolsBatch(calls);
      } catch {
        // malformed tool payload
      }
    });

    nextClient.on('playing', (playing: boolean) => {
      if (client !== nextClient) return;
      const action = duplex.onPlaying(playing);
      if (action === 'mute') nextClient.mute();
      if (!playing && !userMuted) nextClient.unmute();
      setState(playing ? 'speaking' : 'listening');
    });

    nextClient.on('error', ({ error }: any) => {
      if (client !== nextClient) return;
      setState('error', error?.message ?? 'realtime error');
      if (!error?.recoverable) {
        void queueVoiceOperation(async () => {
          if (client === nextClient) await stop();
        });
      }
    });

    const starting = nextClient.start({ session: started.session as any });
    if (userMuted) nextClient.mute();
    await starting;
    setState('listening');
    if (started.openingPrompt) {
      await triggerOpeningGreeting(nextClient, started.openingPrompt);
    }
  } catch (e) {
    await stop();
    const msg = formatVoiceError(e);
    setState('error', msg);
    throw new Error(msg);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    if (client) void stop();
  });
}

export const webVoice = {
  getState: () => currentState,
  toggle(): Promise<void> {
    return queueVoiceOperation(() => isActive() ? stop() : start());
  },
  startCall(callBriefId?: string): Promise<void> {
    return queueVoiceOperation(async () => {
      if (isActive()) await stop();
      await start({ callBriefId });
    });
  },
  async restartIfActive(): Promise<void> {
    await queueVoiceOperation(async () => {
      if (!isActive()) return;
      await stop();
      await start();
    });
  },
  setMode(mode: AudioMode): void {
    duplex.setMode(mode);
    if (mode === 'headset' && !userMuted) client?.unmute();
  },
  setMicMuted(muted: boolean): void {
    userMuted = muted;
    if (userMuted) client?.mute();
    else if (!duplex.isPlaying) client?.unmute();
    notifyEvent('voice:mute');
  },
  isMicMuted: () => userMuted,
  interrupt(): void {
    try {
      (client as any)?.interrupt?.();
    } catch {}
  },
  subscribeTranscript(cb: (event: WebVoiceTranscript) => void): () => void {
    transcriptListeners.add(cb);
    return () => transcriptListeners.delete(cb);
  },
  subscribeAppEvent(cb: (event: string) => void): () => void {
    appEventListeners.add(cb);
    return () => appEventListeners.delete(cb);
  },
  subscribeProgress(cb: (event: TurnProgressEventDTO) => void): () => void {
    progressListeners.add(cb);
    return () => progressListeners.delete(cb);
  },
};
