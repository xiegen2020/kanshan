import type { IpcMain } from 'electron';
import type { ToolPool } from '../core/tools/pool.js';
import { buildSession, type SessionInput } from '../core/voice/bridge.js';
import { PERSONA } from '../core/turn.js';
import { startVoiceRelay, type Relay } from './voiceRelay.js';

const SPEECH_ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue';

export interface KeySource {
  key: string | null;
  source: 'env' | 'config' | 'none';
}

export type VoiceAuth =
  | { mode: 'app-token'; appId: string; accessToken: string; resourceId?: string; source: string }
  | { mode: 'api-key'; key: string; source: string }
  | { mode: 'none' };

interface VoiceCfg {
  voice?: { key?: string; appId?: string; accessToken?: string; resourceId?: string; model?: string; voice?: string };
}

/**
 * 优先级：AppID+AccessToken（openspeech 正式鉴权，走中继加头）> api_key（浏览器直连）。
 * 之前那把方舟 Key 就属于"看着像、其实不是语音 Key"，这里用 mode 把差别显式化。
 */
export function resolveVoiceAuth(env: Record<string, string | undefined>, cfg: VoiceCfg): VoiceAuth {
  const appId = (env.DOUBAO_APP_ID ?? cfg.voice?.appId)?.trim();
  const accessToken = (env.DOUBAO_ACCESS_TOKEN ?? cfg.voice?.accessToken)?.trim();
  if (appId && accessToken) {
    return {
      mode: 'app-token',
      appId,
      accessToken,
      resourceId: cfg.voice?.resourceId,
      source: env.DOUBAO_APP_ID ? 'env' : 'config',
    };
  }
  const { key, source } = resolveSpeechKey(env, cfg);
  if (key) return { mode: 'api-key', key, source };
  return { mode: 'none' };
}

/** Key 只从环境变量或本地配置来，永远不落盘到仓库、不写进日志 */
export function resolveSpeechKey(
  env: Record<string, string | undefined>,
  cfg: { voice?: { key?: string } },
): KeySource {
  const fromEnv = env.DOUBAO_SPEECH_KEY?.trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };
  const fromCfg = cfg.voice?.key?.trim();
  if (fromCfg) return { key: fromCfg, source: 'config' };
  return { key: null, source: 'none' };
}

export function buildVoiceUrl(key: string): string {
  return `${SPEECH_ENDPOINT}?api_key=${encodeURIComponent(key)}`;
}

export interface VoiceDeps {
  ipcMain: Pick<IpcMain, 'handle' | 'on'>;
  pool: ToolPool;
  env: Record<string, string | undefined>;
  cfg: VoiceCfg;
  offlineDemo?: boolean;
  log: (msg: string) => void;
  sendSprite?: (semantic: string) => void;
  /** 主进程用它更新"麦克风是否开着"，右键菜单文案才对 */
  onStateChange?: (state: string) => void;
  voiceName?: string;
  /** 可选上下文构造器（注入长期记忆、禁忌边界与主动来电开场指令） */
  buildVoiceContext?: (briefId?: string) => { instructions: string; openingPrompt?: string };
  /** 测试可注入，默认就是真的中继 */
  makeRelay?: typeof startVoiceRelay;
}

const STATE_TO_SEMANTIC: Record<string, string> = {
  connecting: 'call',
  listening: 'idle',
  speaking: 'talk',
  error: 'error',
  idle: 'idle',
};

export function registerVoiceIpc(deps: VoiceDeps): void {
  const { ipcMain, pool, env, cfg, log, sendSprite } = deps;
  const makeRelay = deps.makeRelay ?? startVoiceRelay;
  let relay: Relay | null = null;

  ipcMain.handle('voice:start', async (_e, opts?: { callBriefId?: string }) => {
    if (deps.offlineDemo) return { ok: false, reason: 'offline-demo' };
    const auth = resolveVoiceAuth(env, cfg);
    if (auth.mode === 'none') {
      log('voice:start rejected (no credential)');
      return { ok: false, reason: 'no-key' };
    }

    const tools = pool.active().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.schema,
    }));

    const voiceCtx = deps.buildVoiceContext?.(opts?.callBriefId);
    const instructions = voiceCtx?.instructions ?? PERSONA;
    const openingPrompt = voiceCtx?.openingPrompt;

    try {
      const session = buildSession({
        instructions,
        voice: deps.voiceName ?? cfg.voice?.voice ?? '',
        tools,
        model: cfg.voice?.model,
      } as SessionInput);

      let url: string;
      if (auth.mode === 'api-key') {
        url = buildVoiceUrl(auth.key);
      } else {
        // 浏览器不能带自定义头，走本机中继加鉴权头
        relay = relay ?? (await makeRelay({
          upstreamUrl: 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue',
          auth: { appId: auth.appId, accessToken: auth.accessToken, resourceId: auth.resourceId },
          log,
        }));
        url = relay.url;
      }

      log(
        `voice:start ok auth=${auth.mode} via=${auth.mode === 'app-token' ? 'relay' : 'direct'} tools=${tools.length}${openingPrompt ? ' proactive-call=1' : ''}`,
      );
      return { ok: true, url, session, ...(openingPrompt ? { openingPrompt } : {}) };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      log(`voice:start failed: ${reason}`);
      return { ok: false, reason };
    }
  });

  ipcMain.on('voice:stop', () => {
    void relay?.close();
    relay = null;
    log('voice stopped');
  });

  ipcMain.handle('voice:toolCall', async (_e, call: { callId: string; name: string; args: string }) => {
    let args: unknown = {};
    try {
      args = call.args ? JSON.parse(call.args) : {};
    } catch {
      log(`voice-tool ${call.name} bad json`);
      return { ok: false, error: 'bad json args' };
    }
    const started = Date.now();
    try {
      const output = await pool.invoke(call.name, args);
      log(`voice-tool ${call.name} ${Date.now() - started}ms ok`);
      return { ok: true, output };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      log(`voice-tool ${call.name} ${Date.now() - started}ms fail ${error}`);
      return { ok: false, error };
    }
  });

  ipcMain.on('voice:state', (_e, payload: { state: string; detail?: string }) => {
    // 事件流追踪：PET_VOICE_TRACE=1 时把每个下行事件类型写日志，排查协议问题用
    if (payload?.state === 'trace' && payload.detail) {
      log(`voice-event ${payload.detail}`);
      return;
    }
    // 渲染端算出的语义状态（calling/talking/error）直接透传，两张表不重复维护
    if (payload?.state === 'semantic' && payload.detail) {
      sendSprite?.(payload.detail);
      return;
    }
    deps.onStateChange?.(payload?.state);
    const semantic = STATE_TO_SEMANTIC[payload?.state] ?? null;
    if (payload?.detail) log(`voice-state ${payload.state} ${payload.detail}`);
    if (semantic) sendSprite?.(semantic);
  });

}
