import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRealtimeClient } from '@volcengine/speech';
import {
  CALL_INVITE_TTL_MS,
  CALL_MIN_SPACING_MS,
  buildProactiveCallInvite,
  buildVoiceSessionInstructions,
  evaluateProactiveCallGate,
  markCallInviteDispatched,
  type VoiceCallBrief,
} from '../../../src/core/companion/proactiveCall.js';
import {
  DEFAULT_COMPANION_SETTINGS,
  applyNudgeFeedback,
  createEmptyLedger,
  syncLedgerForDay,
} from '../../../src/core/companion/rhythm.js';
import { createAppRuntime } from '../../../src/main/appRuntime.js';
import { startWebBridge } from '../../../src/main/webBridge.js';
import { registerVoiceIpc } from '../../../src/main/voice.js';
import { createToolPool } from '../../../src/core/tools/pool.js';
import { webVoice } from '../../../src/renderer/lib/webVoice.js';

vi.mock('@volcengine/speech', () => ({ createRealtimeClient: vi.fn() }));

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (cleanups.length) await cleanups.pop()!();
});

function assertKanshanVoice(text: string) {
  expect(text).not.toContain('我');
  expect(text).not.toMatch(/[啦哦呀呢]/);
  expect(text).not.toMatch(/[¥￥]|万元|总资产|浮盈|浮亏/);
}

describe('proactiveCall pure state machine & builders', () => {
  const noon = new Date(2026, 11, 6, 12, 30, 0).getTime();
  const lateNight = new Date(2026, 11, 6, 1, 20, 0).getTime();

  it('enforces all anti-disturbance, voice readiness, cap, and spacing gates', () => {
    const baseLedger = syncLedgerForDay(createEmptyLedger(), DEFAULT_COMPANION_SETTINGS, noon, () => 0);
    const baseCtx = {
      nowMs: noon,
      settings: DEFAULT_COMPANION_SETTINGS,
      ledger: baseLedger,
      voiceReady: true,
      voiceActive: false,
      focusQuiet: false,
      uiBusy: false,
    };

    expect(evaluateProactiveCallGate(baseCtx)).toEqual({ allow: true });
    expect(evaluateProactiveCallGate({ ...baseCtx, settings: { ...DEFAULT_COMPANION_SETTINGS, callInviteEnabled: false } }))
      .toEqual({ allow: false, reason: 'call-disabled' });
    expect(evaluateProactiveCallGate({ ...baseCtx, voiceReady: false }))
      .toEqual({ allow: false, reason: 'voice-unconfigured' });
    expect(evaluateProactiveCallGate({ ...baseCtx, voiceActive: true }))
      .toEqual({ allow: false, reason: 'voice-active' });
    expect(evaluateProactiveCallGate({ ...baseCtx, focusQuiet: true }))
      .toEqual({ allow: false, reason: 'focus-quiet' });
    expect(evaluateProactiveCallGate({ ...baseCtx, uiBusy: true }))
      .toEqual({ allow: false, reason: 'ui-busy' });

    // 夜间免打扰默认拦住普通来电，但深夜关怀显式 allowQuietHours 可通过
    expect(evaluateProactiveCallGate({ ...baseCtx, nowMs: lateNight }))
      .toEqual({ allow: false, reason: 'quiet-hours' });
    expect(evaluateProactiveCallGate({ ...baseCtx, nowMs: lateNight, allowQuietHours: true }))
      .toEqual({ allow: true });

    // 连续 2 次婉拒触发退避
    const backedOff = applyNudgeFeedback(applyNudgeFeedback(baseLedger, 'dismiss'), 'dismiss');
    expect(evaluateProactiveCallGate({ ...baseCtx, ledger: backedOff }))
      .toEqual({ allow: false, reason: 'backed-off' });

    // 每日上限 + 3 小时冷却间隔
    const afterOne = markCallInviteDispatched(baseLedger, noon, 'call:checkin', false, false);
    expect(afterOne.callSentCount).toBe(1);
    expect(evaluateProactiveCallGate({ ...baseCtx, ledger: afterOne }))
      .toEqual({ allow: false, reason: 'call-cap' });

    const higherCap = { ...DEFAULT_COMPANION_SETTINGS, callDailyCap: 2 };
    expect(evaluateProactiveCallGate({ ...baseCtx, settings: higherCap, ledger: afterOne, nowMs: noon + 60_000 }))
      .toEqual({ allow: false, reason: 'call-spacing' });
    expect(
      evaluateProactiveCallGate({
        ...baseCtx,
        settings: higherCap,
        ledger: afterOne,
        nowMs: noon + CALL_MIN_SPACING_MS + 1000,
      }),
    ).toEqual({ allow: true });
  });

  it('builds third-person call-invite bubbles and opening briefs across all scenes', () => {
    const cases = [
      buildProactiveCallInvite({
        scene: 'promise',
        nowMs: noon,
        ringtone: true,
        memoryId: 42,
        snippet: '把黑客松视频录完',
      }),
      buildProactiveCallInvite({ scene: 'late-night', nowMs: lateNight, ringtone: false }),
      buildProactiveCallInvite({
        scene: 'stock-comfort',
        nowMs: noon,
        ringtone: true,
        stockTargetName: '宁德时代',
        stockDropPctAbs: 4.3,
        stockWorstTrigger: '追高',
      }),
      buildProactiveCallInvite({
        scene: 'note',
        nowMs: noon,
        ringtone: true,
        memoryId: 11,
        snippet: '写一篇关于桌面 Agent 的长文',
      }),
      buildProactiveCallInvite({ scene: 'checkin', nowMs: noon, ringtone: true }),
    ];

    for (const { bubble, brief } of cases) {
      expect(bubble.kind).toBe('call-invite');
      expect(bubble.ttlMs).toBe(CALL_INVITE_TTL_MS);
      expect(bubble.callMeta?.briefId).toBe(brief.id);
      expect(bubble.actions?.some((a) => a.id === 'call:accept')).toBe(true);
      assertKanshanVoice(bubble.text);
      expect(brief.openingPrompt).toContain('刘看山');
    }

    const instructions = buildVoiceSessionInstructions({
      persona: '你是刘看山，严格第三人称。',
      coreMemories: ['[fact] 养了一只橘猫叫豆豆'],
      boundaries: ['前任（不要提起前任）'],
      recentDialogue: [{ role: 'user', content: '今天加班好累' }],
      callBrief: cases[1].brief,
    });
    expect(instructions).toContain('绝对不要主动提起的话题边界');
    expect(instructions).toContain('前任');
    expect(instructions).toContain('橘猫叫豆豆');
    expect(instructions).toContain('今天加班好累');
    expect(instructions).toContain('本次主动来电背景');
  });
});

describe('runtime proactive voice call integration', () => {
  function makeDir() {
    const dir = mkdtempSync(join(tmpdir(), 'kanshan-call-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it('dispatches manual call invite, starts voice with context on accept, and falls back to chat without voice key', () => {
    const dirWithKey = makeDir();
    const startedCalls: VoiceCallBrief[] = [];
    const sprites: string[] = [];
    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dirWithKey,
      env: { DOUBAO_SPEECH_KEY: 'test-voice-key' },
      callbacks: {
        onSprite: (s) => sprites.push(s),
        onStartVoiceCall: (brief) => startedCalls.push(brief),
      },
    });
    cleanups.push(() => runtime.close());

    const now = new Date(2026, 11, 6, 14, 0, 0).getTime();
    runtime.sqlite.add({ kind: 'fact', subject: '宠物', content: '养了一只叫豆豆的猫', importance: 5, now });
    runtime.sqlite.muteTopic('体重', '不想聊体重');
    runtime.sqlite.add({
      kind: 'promise',
      subject: '复盘',
      content: '把远程办公那篇回答补完',
      dueAt: now - 10_000,
      now: now - 3600_000,
    });

    const snap = runtime.getCompanionSnapshot(now);
    expect(snap.voiceReady).toBe(true);
    expect(snap.callsSentToday).toBe(0);

    const invite = runtime.triggerProactiveCall({ manual: true, scene: 'auto', nowMs: now });
    expect(invite.dispatched).toBe(true);
    expect(invite.scene).toBe('promise');
    expect(invite.bubble?.kind).toBe('call-invite');
    // 手动触发不占自动额度
    expect(runtime.getCompanionSnapshot(now).callsSentToday).toBe(0);

    // 点击接听 -> 触发 onStartVoiceCall，并可通过 buildVoiceContext 消费一次性上下文与开场提示
    const accepted = runtime.handleBubbleAction({
      bubbleId: invite.bubble!.id,
      actionId: 'call:accept',
      memoryId: invite.bubble!.memoryId,
      promptText: invite.bubble!.promptText,
    });
    expect(accepted).toMatchObject({ ok: true, startVoiceCall: true, callBriefId: invite.bubble!.id });
    expect(startedCalls).toHaveLength(1);
    expect(startedCalls[0].scene).toBe('promise');

    const ctx = runtime.buildVoiceContext(accepted.callBriefId);
    expect(ctx.instructions).toContain('把远程办公那篇回答补完');
    expect(ctx.instructions).toContain('豆豆');
    expect(ctx.instructions).toContain('体重');
    expect(ctx.openingPrompt).toContain('把远程办公那篇回答补完');
    // 消费后第二次普通通话不再复用旧来电开场词
    expect(runtime.buildVoiceContext().openingPrompt).toBeUndefined();

    // 未配置语音凭证时，点接听优雅降级到文字对话
    const dirNoKey = makeDir();
    const handoffs: Array<{ target: string; text: string }> = [];
    const noVoiceRuntime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dirNoKey,
      env: {},
      callbacks: { onStudioHandoff: (h) => handoffs.push({ target: h.target, text: h.text }) },
    });
    cleanups.push(() => noVoiceRuntime.close());

    const demoCall = noVoiceRuntime.triggerProactiveCall({ manual: true, scene: 'late-night', nowMs: now });
    const fallback = noVoiceRuntime.handleBubbleAction({
      bubbleId: demoCall.bubble!.id,
      actionId: 'call:accept',
      promptText: demoCall.bubble!.promptText,
    });
    expect(fallback).toMatchObject({ ok: true, openedStudio: true });
    expect(handoffs.at(-1)?.target).toBe('chat');
  });

  it('auto-upgrades late-night care, high-priority due promises, and stock drops into call invites when voice is ready', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const lateNight = new Date(2026, 11, 6, 1, 20, 0).getTime();
    vi.setSystemTime(lateNight);
    const dir = makeDir();
    const received: Array<{ kind: string; scene?: string; text: string }> = [];
    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dir,
      env: { DOUBAO_SPEECH_KEY: 'test-voice-key' },
      callbacks: {
        onRichBubble: (b) => received.push({ kind: b.kind, scene: b.callMeta?.scene, text: b.text }),
      },
    });
    cleanups.push(() => runtime.close());

    // 1. 深夜关怀自动升级为深夜来电邀约
    const ran = await runtime.runDailyLifeTick({ nowMs: lateNight, idleSec: 15, uiBusy: false });
    expect(ran).toContain('late-night-care');
    expect(received.at(-1)).toMatchObject({ kind: 'call-invite', scene: 'late-night' });
    expect(runtime.getCompanionSnapshot(lateNight).callsSentToday).toBe(1);

    // 2. 放开上限并过 3h 冷却后，到期约定自动升级为语音来电（且尊重 boundary 过滤 + 跳过喂鱼事件）
    const afternoon = new Date(2026, 11, 6, 14, 0, 0).getTime();
    vi.setSystemTime(afternoon);
    runtime.updateCompanionSettings({ callDailyCap: 3, dailyCap: 4 });
    runtime.sqlite.recordFeed('新鲜北冰洋鳕鱼', '吃得很认真', afternoon - 60_000);
    runtime.sqlite.add({ kind: 'promise', subject: '前任', content: '给前任寄东西', dueAt: afternoon - 5000, now: afternoon - 10_000 });
    runtime.sqlite.muteTopic('前任', '别提前任');
    // 被屏蔽的 promise 不会出现在 duePromises
    expect(runtime.sqlite.duePromises(afternoon)).toHaveLength(0);

    // 喂鱼记录不会被主动轻敲当成纸条发问
    const manualNudge = runtime.triggerProactiveNudge({ manual: true, nowMs: afternoon });
    expect(manualNudge.bubble?.text).not.toContain('鳕鱼');

    // 新增合法到期约定，手动验证走来电升级
    runtime.sqlite.add({ kind: 'promise', subject: '演练', content: '做一次黑客松最终排练', dueAt: afternoon - 1000, now: afternoon - 20_000 });
    // 越过下午安排的第一个时段，保持在 23:00 勿扰时段之前。
    const evening = new Date(2026, 11, 6, 22, 30, 0).getTime();
    vi.setSystemTime(evening);
    const autoNudge = runtime.triggerProactiveNudge({ manual: false, idleSec: 120, uiBusy: false, nowMs: evening });
    expect(autoNudge.dispatched).toBe(true);
    expect(autoNudge.reason).toBe('dispatched-call');
    expect(autoNudge.bubble?.kind).toBe('call-invite');
    expect(autoNudge.bubble?.callMeta?.scene).toBe('promise');
    expect(autoNudge.bubble?.text).toContain('黑客松最终排练');

    // 3. 拒接累计退避、超时未接静默重置
    const decline = runtime.handleBubbleAction({ bubbleId: autoNudge.bubble!.id, actionId: 'call:decline' });
    expect(decline.ok).toBe(true);
    expect(runtime.getCompanionSnapshot(evening).consecutiveDismissals).toBe(1);

    const missedInvite = runtime.triggerProactiveCall({ manual: true, scene: 'checkin', nowMs: evening + 1000 });
    const missed = runtime.handleBubbleAction({ bubbleId: missedInvite.bubble!.id, actionId: 'call:missed' });
    expect(missed).toEqual({ ok: true });
    expect(runtime.getCompanionSnapshot(evening + 1000).lastCallGateReason).toBe('call-missed');
  });

  it('wires voice:start IPC, WebBridge /api/companion/trigger-call, and webVoice.startCall opening prompt end-to-end', async () => {
    vi.stubEnv('DOUBAO_APP_ID', '');
    vi.stubEnv('DOUBAO_SPEECH_KEY', 'bridge-voice-key');
    const dir = makeDir();
    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dir,
      env: process.env,
      mode: 'web',
    });
    cleanups.push(() => runtime.close());

    // A. Electron voice:start IPC 透传 buildVoiceContext
    const handlers = new Map<string, (...a: any[]) => any>();
    registerVoiceIpc({
      ipcMain: { handle: (ch: string, fn: any) => handlers.set(ch, fn), on: () => {} } as any,
      pool: createToolPool(),
      env: process.env,
      cfg: runtime.cfg,
      log: () => {},
      buildVoiceContext: (id) => runtime.buildVoiceContext(id),
    });

    const ipcInvite = runtime.triggerProactiveCall({ manual: true, scene: 'late-night' });
    const ipcStart = await handlers.get('voice:start')!({}, { callBriefId: ipcInvite.bubble!.id });
    expect(ipcStart.ok).toBe(true);
    expect(ipcStart.session.instructions).toContain('本次主动来电背景');
    expect(ipcStart.openingPrompt).toContain('刘看山');

    // B. WebBridge HTTP -> webVoice.startCall 发送开场提示事件让模型先开口
    const bridge = await startWebBridge({
      runtime,
      rendererDir: join(process.cwd(), 'src', 'renderer'),
      spritesDir: join(process.cwd(), 'pet-sprites'),
      port: 0,
    });
    cleanups.push(() => bridge.close());

    const post = (path: string, body: unknown) =>
      fetch(`${bridge.url}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).then((r) => r.json());

    const webInvite = await post('/api/companion/trigger-call', { scene: 'checkin' });
    expect(webInvite.dispatched).toBe(true);
    expect(webInvite.bubble.kind).toBe('call-invite');

    const webAccept = await post('/api/bubble/action', {
      bubbleId: webInvite.bubble.id,
      actionId: 'call:accept',
      promptText: webInvite.bubble.promptText,
    });
    expect(webAccept).toMatchObject({ ok: true, startVoiceCall: true, callBriefId: webInvite.bubble.id });

    const sentEvents: unknown[] = [];
    const mockClient = {
      on: vi.fn(),
      start: vi.fn(async () => {}),
      send: vi.fn(async (ev: unknown) => { sentEvents.push(ev); }),
      mute: vi.fn(),
      unmute: vi.fn(),
      stop: vi.fn(async () => {}),
    };
    vi.mocked(createRealtimeClient).mockReturnValueOnce(mockClient as any);

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof input === 'string' && input.startsWith('/api/')) {
        return realFetch(`${bridge.url}${input}`, init);
      }
      return realFetch(input, init);
    });

    await webVoice.startCall(webAccept.callBriefId);
    expect(mockClient.start).toHaveBeenCalledOnce();
    expect(sentEvents).toEqual([
      expect.objectContaining({
        type: 'conversation.item.create',
        item: expect.objectContaining({ role: 'user' }),
      }),
      { type: 'conversation.item.update', items: [] },
    ]);
    await webVoice.toggle();
  });
});
