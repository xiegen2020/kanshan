import { createRealtimeClient } from '@volcengine/speech';
import {
  buildToolResultEvent,
  parseToolCalls,
  HalfDuplex,
  spriteStateOf,
  extractTranscript,
  type VoiceToolCall,
  type AudioMode,
} from '../core/voice/bridge.js';
import { DEMO_CALL_SCRIPT } from '../core/offline/demoCall.js';
import { speakOffline, stopOfflineSpeech } from './lib/offlineSpeech.js';

declare global {
  interface Window {
    pet?: {
      voiceStart(opts?: { callBriefId?: string }): Promise<{
        ok: boolean;
        reason?: string;
        url?: string;
        session?: unknown;
        openingPrompt?: string;
      }>;
      voiceToolCall(p: { callId: string; name: string; args: string }): Promise<{ ok: boolean; output?: unknown; error?: string }>;
      voiceState(p: { state: string; detail?: string }): void;
      voiceStop(): void;
      voiceTranscript?(p: { role: 'user' | 'assistant'; text: string; final: boolean }): void;
      onVoiceToggle?(cb: () => void): void;
      onVoiceStartCall?(cb: (payload: { callBriefId?: string }) => void): void;
      onVoiceSay?(cb: (text: string) => void): void;
      onVoiceMode?(cb: (mode: AudioMode) => void): void;
      onVoiceMicMute?(cb: (muted: boolean) => void): void;
      onVoiceSpeaker?(cb: (voice: string) => void): void;
      onVoiceInterrupt?(cb: () => void): void;
      onVoiceSyncTools?(cb: (session: unknown) => void): void;
      onSpriteState?(cb: (s: string) => void): void;
      onSay?(cb: (t: string) => void): void;
    };
  }
}

type RealtimeClient = ReturnType<typeof createRealtimeClient>;

let client: RealtimeClient | null = null;
let userMuted = false;
let voiceOperation = Promise.resolve();
const duplex = new HalfDuplex('speaker');
let assistantBuf = '';
let demoTimers: number[] = [];

function queueVoiceOperation(run: () => Promise<void>): Promise<void> {
  const next = voiceOperation.then(run);
  voiceOperation = next.catch(() => {});
  return next;
}

function sayBubble(text: string) {
  window.dispatchEvent(new CustomEvent('pet:say', { detail: text }));
}

function state(s: string, detail?: string) {
  window.pet?.voiceState({ state: s, detail });
}

function sprite(semantic: string) {
  window.pet?.voiceState({ state: 'semantic', detail: semantic });
}

async function stop(): Promise<void> {
  if (demoTimers.length) {
    demoTimers.forEach((timer) => window.clearTimeout(timer));
    demoTimers = [];
    stopOfflineSpeech();
    userMuted = false;
    sprite('idle');
    state('idle');
    return;
  }
  const active = client;
  userMuted = false;
  if (!active) return;
  client = null;
  try {
    await active.stop();
  } catch {
    /* 停不下来也不要卡住用户 */
  }
  window.pet?.voiceStop();
  assistantBuf = '';
  duplex.onPlaying(false);
  state('idle');
}

function startDemoCall(): void {
  sprite('call');
  demoTimers = DEMO_CALL_SCRIPT.map(({ delay, role, text }) => window.setTimeout(() => {
    state(role === 'assistant' ? 'speaking' : 'listening');
    sprite(role === 'assistant' ? 'talking' : 'call');
    window.pet?.voiceTranscript?.({ role, text, final: true });
    if (role === 'assistant') speakOffline(text);
  }, delay));
  demoTimers.push(window.setTimeout(() => { state('listening'); sprite('call'); }, 12_500));
}

function describeError(e: unknown): string {
  const err = e as { code?: string; message?: string; cause?: unknown };
  const cause = err?.cause ? ` cause=${JSON.stringify(err.cause).slice(0, 180)}` : '';
  return `${err?.code ?? 'ERR'}:${err?.message ?? String(e)}${cause}`.slice(0, 300);
}

async function triggerOpeningGreeting(active: RealtimeClient, openingPrompt: string): Promise<void> {
  if (active !== client || !openingPrompt.trim()) return;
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
    state('trace', 'proactive-call opening prompt sent');
  } catch (e) {
    state('trace', `proactive-call opening failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function start(opts?: { callBriefId?: string }): Promise<void> {
  if (!window.pet || client) return;
  state('connecting');
  try {
    const r = await window.pet.voiceStart(opts);
    if (r.reason === 'offline-demo') {
      startDemoCall();
      return;
    }
    if (!r.ok || !r.url) {
      state('error', r.reason ?? 'start refused');
      sayBubble('刘看山听不清，你打字吧');
      return;
    }

    const nextClient = createRealtimeClient({ url: r.url });
    client = nextClient;

    nextClient.on('event', (evt: any) => {
      if (client !== nextClient) return;
      state('trace', String(evt?.type ?? 'unknown'));
      const spriteName = spriteStateOf(evt);
      if (spriteName) sprite(spriteName);

      // 用户一开口就立即切到安静倾听态；耳机模式下同时真打断正在播放的语音
      if (evt?.type === 'conversation.item.input_audio_transcription.started') {
        if (duplex.onUserSpeechStart() === 'interrupt') {
          try {
            (client as any)?.interrupt?.();
          } catch {}
        }
        state('listening');
      }

      const tr = extractTranscript(evt);
      if (tr) {
        if (tr.role === 'assistant' && !tr.final) {
          assistantBuf += tr.text;
          sayBubble(assistantBuf.slice(-60));
        } else if (tr.role === 'assistant' && tr.final) {
          const finalText = tr.text || assistantBuf;
          assistantBuf = '';
          if (finalText) {
            sayBubble(finalText);
            window.pet?.voiceTranscript?.({ role: 'assistant', text: finalText, final: true });
          }
        } else if (tr.role === 'user' && tr.final) {
          window.pet?.voiceTranscript?.(tr);
        }
      }

      if (evt?.type === 'error') state('error', JSON.stringify(evt).slice(0, 200));

      let calls: VoiceToolCall[] = [];
      try {
        calls = parseToolCalls(evt);
      } catch (e) {
        state('error', e instanceof Error ? e.message : String(e));
        return;
      }
      if (calls.length > 0) void runToolsBatch(calls);
    });

    nextClient.on('playing', (playing: boolean) => {
      if (client !== nextClient) return;
      const action = duplex.onPlaying(playing);
      if (action === 'mute') client?.mute();
      if (!playing && !userMuted) client?.unmute();
      state(playing ? 'speaking' : 'listening');
    });

    nextClient.on('error', ({ error }: any) => {
      if (client !== nextClient) return;
      state('error', describeError(error));
      if (!error?.recoverable) {
        void queueVoiceOperation(async () => {
          if (client === nextClient) await stop();
        });
      }
    });

    const starting = nextClient.start({ session: r.session as any });
    if (userMuted) nextClient.mute();
    await starting;
    state('trace', 'start resolved（会话已建立，开始采集）');
    state('listening');
    if (r.openingPrompt) {
      await triggerOpeningGreeting(nextClient, r.openingPrompt);
    }
  } catch (e) {
    await stop();
    state('error', describeError(e));
    sayBubble('刘看山连不上，先打字吧');
  }
}

/** 一次事件可能含多个并行调用：全部执行完后按 Seeduplex 协议一次性通过 conversation.item.create(items[]) 回传 */
async function runToolsBatch(calls: VoiceToolCall[]): Promise<void> {
  const active = client;
  if (!active || !window.pet) return;
  const results: Array<{ callId: string; output: string }> = [];
  for (const call of calls) {
    if (active !== client) return;
    const res = call.badJson
      ? { ok: false, error: 'bad json args' }
      : await window.pet.voiceToolCall({ callId: call.callId, name: call.name, args: call.args });

    if (active !== client) return;
    const output = res.ok ? JSON.stringify(res.output ?? null) : JSON.stringify({ error: res.error });
    results.push({ callId: call.callId, output });
  }
  if (!results.length || active !== client) return;
  try {
    await active.send(buildToolResultEvent(results));
    state('trace', `tool-reply sent count=${results.length}`);
  } catch (e) {
    state('error', `tool-reply:${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
  }
}

window.pet?.onVoiceToggle?.(() => {
  void queueVoiceOperation(() => client || demoTimers.length ? stop() : start());
});

window.pet?.onVoiceStartCall?.((payload) => {
  void queueVoiceOperation(async () => {
    if (client || demoTimers.length) await stop();
    await start({ callBriefId: payload?.callBriefId });
  });
});

window.pet?.onVoiceMode?.((mode) => {
  duplex.setMode(mode);
  if (mode === 'headset' && !userMuted) client?.unmute();
  state('trace', `audio-mode=${mode}`);
});

window.pet?.onVoiceMicMute?.((muted) => {
  userMuted = Boolean(muted);
  if (!client) return;
  if (userMuted) client.mute();
  else if (!duplex.isPlaying) client.unmute();
});

window.pet?.onVoiceSpeaker?.(() => {
  void queueVoiceOperation(async () => {
    if (!client) return;
    await stop();
    await start();
  });
});

window.pet?.onVoiceInterrupt?.(() => {
  if (demoTimers.length) {
    stopOfflineSpeech();
    state('listening');
    sprite('call');
    return;
  }
  try {
    (client as any)?.interrupt?.();
  } catch {}
});

window.pet?.onVoiceSyncTools?.((session) => {
  if (!client) return;
  void client.send({ type: 'session.update', session }).catch(() => {});
});

window.pet?.onVoiceSay?.((text) => {
  if (!client) return;
  void client
    .send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
    .then(() => state('trace', `say sent ${text.slice(0, 20)}`))
    .catch((e) => state('trace', `say failed ${e instanceof Error ? e.message : String(e)}`));
});

window.addEventListener('beforeunload', () => {
  void stop();
});
