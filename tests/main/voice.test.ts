import { describe, it, expect, vi } from 'vitest';
import { createRealtimeClient } from '@volcengine/speech';
import { resolveSpeechKey, resolveVoiceAuth, buildVoiceUrl, registerVoiceIpc } from '../../src/main/voice.js';
import { createToolPool } from '../../src/core/tools/pool.js';
import { api } from '../../src/renderer/lib/api.js';

vi.mock('@volcengine/speech', () => ({ createRealtimeClient: vi.fn() }));

function fakeIpc() {
  const handlers = new Map<string, (...a: any[]) => any>();
  const ons = new Map<string, (...a: any[]) => any>();
  return {
    ipcMain: {
      handle: (ch: string, fn: any) => handlers.set(ch, fn),
      on: (ch: string, fn: any) => ons.set(ch, fn),
    } as any,
    call: (ch: string, ...args: any[]) => handlers.get(ch)!({}, ...args),
    emit: (ch: string, ...args: any[]) => ons.get(ch)!({}, ...args),
    has: (ch: string) => handlers.has(ch) || ons.has(ch),
  };
}

describe('resolveVoiceAuth', () => {
  it('AppID+AccessToken 优先，走中继', () => {
    expect(resolveVoiceAuth({}, { voice: { appId: '1', accessToken: 't' } })).toMatchObject({
      mode: 'app-token',
      appId: '1',
      accessToken: 't',
    });
  });

  it('只有 api_key 时降级为直连', () => {
    expect(resolveVoiceAuth({ DOUBAO_SPEECH_KEY: 'k' }, {})).toMatchObject({ mode: 'api-key', key: 'k' });
  });

  it('都没有就是 none，不假装能用', () => {
    expect(resolveVoiceAuth({}, {})).toEqual({ mode: 'none' });
  });
});

describe('resolveSpeechKey', () => {
  it('优先吃环境变量', () => {
    expect(resolveSpeechKey({ DOUBAO_SPEECH_KEY: 'k1' }, {})).toEqual({ key: 'k1', source: 'env' });
  });

  it('其次吃配置里的 voice.key', () => {
    expect(resolveSpeechKey({}, { voice: { key: 'k2' } })).toEqual({ key: 'k2', source: 'config' });
  });

  it('都没有就返回 null，不抛', () => {
    expect(resolveSpeechKey({}, {})).toEqual({ key: null, source: 'none' });
  });
});

describe('buildVoiceUrl', () => {
  it('把 key 拼进 query，不落到日志里', () => {
    const url = buildVoiceUrl('secret');
    expect(url).toContain('/api/v3/duplex/realtime/dialogue');
    expect(url).toContain('api_key=secret');
  });
});

describe('registerVoiceIpc', () => {
  const pool = createToolPool();
  pool.register({
    name: 'read_comments',
    layer: 'L0',
    description: '读评论',
    schema: { type: 'object' },
    run: async () => [{ author: '王小明' }],
  });

  it('没有 Key 时 voice:start 明确拒绝，不假装开好了', async () => {
    const ipc = fakeIpc();
    registerVoiceIpc({ ipcMain: ipc.ipcMain, pool, env: {}, cfg: {}, log: () => {} });
    const r = await ipc.call('voice:start');
    expect(r).toMatchObject({ ok: false, reason: 'no-key' });
  });

  it('AppID+Token 模式返回中继地址（本机 ws），不是裸上游', async () => {
    const ipc = fakeIpc();
    registerVoiceIpc({
      ipcMain: ipc.ipcMain,
      pool,
      env: {},
      cfg: { voice: { appId: '3344', accessToken: 'tok' } },
      log: () => {},
      makeRelay: async () => ({ url: 'ws://127.0.0.1:9999/duplex', close: async () => {} }),
    });
    const r = await ipc.call('voice:start');
    expect(r.ok).toBe(true);
    expect(r.url).toBe('ws://127.0.0.1:9999/duplex');
  });

  it('有 Key 时返回 url、人设与工具定义', async () => {
    const ipc = fakeIpc();
    registerVoiceIpc({ ipcMain: ipc.ipcMain, pool, env: { DOUBAO_SPEECH_KEY: 'k' }, cfg: {}, log: () => {} });
    const r = await ipc.call('voice:start');
    expect(r.ok).toBe(true);
    expect(r.url).toContain('api_key=k');
    expect(r.session.instructions).toContain('第三人称');
    expect(r.session.tools[0].type).toBe('function');
    expect(r.session.tools[0].name).toBe('read_comments');
    expect(r.session.audio.output.voice).toBe('zh_male_yunzhou_jupiter_bigtts');
  });

  it('voice:start 使用配置中保存的音色，并在下一次启动时读取更新后的音色', async () => {
    const ipc = fakeIpc();
    const cfg = { voice: { key: 'k', voice: 'zh_female_xiaohe_jupiter_bigtts' } };
    registerVoiceIpc({ ipcMain: ipc.ipcMain, pool, env: {}, cfg, log: () => {} });

    const first = await ipc.call('voice:start');
    expect(first.session.audio.output.voice).toBe('zh_female_xiaohe_jupiter_bigtts');

    cfg.voice = { ...cfg.voice, voice: 'zh_male_xiaotian_jupiter_bigtts' };
    const second = await ipc.call('voice:start');
    expect(second.session.audio.output.voice).toBe('zh_male_xiaotian_jupiter_bigtts');
  });

  it('voice:toolCall 执行工具并返回结果', async () => {
    const ipc = fakeIpc();
    registerVoiceIpc({ ipcMain: ipc.ipcMain, pool, env: { DOUBAO_SPEECH_KEY: 'k' }, cfg: {}, log: () => {} });
    const r = await ipc.call('voice:toolCall', { callId: 'c1', name: 'read_comments', args: '{}' });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.output)).toContain('王小明');
  });

  it('工具不存在时返回 ok:false 与错误文本，不抛给渲染端', async () => {
    const ipc = fakeIpc();
    registerVoiceIpc({ ipcMain: ipc.ipcMain, pool, env: { DOUBAO_SPEECH_KEY: 'k' }, cfg: {}, log: () => {} });
    const r = await ipc.call('voice:toolCall', { callId: 'c2', name: 'nope', args: '{}' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/unknown tool/);
  });

  it('坏 JSON 参数也返回 ok:false，绝不让工具拿空参乱跑', async () => {
    const ipc = fakeIpc();
    registerVoiceIpc({ ipcMain: ipc.ipcMain, pool, env: { DOUBAO_SPEECH_KEY: 'k' }, cfg: {}, log: () => {} });
    const r = await ipc.call('voice:toolCall', { callId: 'c3', name: 'read_comments', args: '{"k":' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/json/i);
  });

  it('voice:state 把状态映射成精灵语义并下发给宠物窗', async () => {
    const ipc = fakeIpc();
    const sendSprite = vi.fn();
    registerVoiceIpc({
      ipcMain: ipc.ipcMain,
      pool,
      env: { DOUBAO_SPEECH_KEY: 'k' },
      cfg: {},
      log: () => {},
      sendSprite,
    });
    ipc.emit('voice:state', { state: 'connecting' });
    ipc.emit('voice:state', { state: 'speaking' });
    ipc.emit('voice:state', { state: 'error' });
    expect(sendSprite.mock.calls.map((c) => c[0])).toEqual(['call', 'talk', 'error']);
  });
});

describe('web speaker switching', () => {
  it('waits for an in-flight start, then reconnects with the saved speaker', async () => {
    const initialVoice = 'zh_male_yunzhou_jupiter_bigtts';
    const voiceId = 'zh_female_vv_jupiter_bigtts';
    let voiceSpeaker = initialVoice;
    let finishStart!: () => void;
    const starting = new Promise<void>((resolve) => { finishStart = resolve; });
    const first = { on: vi.fn(), start: vi.fn(() => starting), stop: vi.fn(async () => {}) };
    const second = { on: vi.fn(), start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    type RealtimeClient = ReturnType<typeof createRealtimeClient>;
    vi.mocked(createRealtimeClient)
      .mockReturnValueOnce(first as unknown as RealtimeClient)
      .mockReturnValueOnce(second as unknown as RealtimeClient);

    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/voice/speaker') {
        voiceSpeaker = JSON.parse(String(init?.body)).voiceId;
        return Response.json({ ok: true, voiceSpeaker });
      }
      if (url === '/api/voice/start') {
        return Response.json({ ok: true, url: 'ws://localhost', session: { audio: { output: { voice: voiceSpeaker } } } });
      }
      return Response.json({ ok: true });
    });

    const initialStart = api.toggleVoice();
    try {
      await vi.waitFor(() => expect(first.start).toHaveBeenCalledWith({ session: { audio: { output: { voice: initialVoice } } } }));
      const speakerChange = api.setVoiceSpeaker(voiceId);
      await vi.waitFor(() => expect(voiceSpeaker).toBe(voiceId));
      expect(first.stop).not.toHaveBeenCalled();

      finishStart();
      await initialStart;
      expect(await speakerChange).toEqual({ ok: true, voiceSpeaker: voiceId });
      expect(first.stop).toHaveBeenCalledOnce();
      expect(second.start).toHaveBeenCalledWith({ session: { audio: { output: { voice: voiceId } } } });
      await api.toggleVoice();
    } finally {
      finishStart();
      await initialStart.catch(() => {});
      vi.unstubAllGlobals();
    }
  });
});
