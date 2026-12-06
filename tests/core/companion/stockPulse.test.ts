import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_STOCK_COMPANION_SETTINGS,
  STOCK_SIGNAL_COOLDOWN_MS,
  createEmptyStockPulseState,
  evaluateStockPulse,
  isPostCloseWindow,
  markStockPulseSent,
  markStockQuietToday,
  summarizePortfolioClimate,
} from '../../../src/core/companion/stockPulse.js';
import type { LedgerAttribution, LedgerPosition, TradePlan } from '../../../src/core/stock/journalLedger.js';
import { createAppRuntime } from '../../../src/main/appRuntime.js';

const tempDirs: string[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

// 北京时间周三 10:30（UTC 02:30）= 盘中交易时段
const BJ_TRADING_MS = Date.UTC(2026, 3, 15, 2, 30, 0);
// 北京时间周三 15:15（UTC 07:15）= 收盘复盘窗口
const BJ_POST_CLOSE_MS = Date.UTC(2026, 3, 15, 7, 15, 0);
// 北京时间周三 21:00（UTC 13:00）= 休市晚间
const BJ_NIGHT_MS = Date.UTC(2026, 3, 15, 13, 0, 0);
// 北京时间周六 15:15（UTC 07:15）= 周末休市
const BJ_WEEKEND_MS = Date.UTC(2026, 3, 18, 7, 15, 0);

function makePosition(overrides: Partial<LedgerPosition> = {}): LedgerPosition {
  return {
    symbol: 'sz300750',
    name: '宁德时代',
    qty: 200,
    cost: 220,
    price: 210,
    market: 42000,
    weight: 0.6,
    floatPnl: -2000,
    floatRate: -0.045,
    realizedPnl: 0,
    dayChangePct: -3.8,
    direction: 'down',
    ...overrides,
  };
}

function makePlan(overrides: Partial<TradePlan> = {}): TradePlan {
  return {
    id: 7,
    symbol: 'sz300750',
    name: '宁德时代',
    direction: 'buy',
    triggerPrice: 212,
    stopPrice: 200,
    targetPosition: 20,
    reason: '回踩年线分批观察',
    day: '2026-04-15',
    status: 'active',
    updatedAt: BJ_TRADING_MS - 86_400_000,
    ...overrides,
  };
}

const SAMPLE_ATTRIBUTIONS: LedgerAttribution[] = [
  { key: '追高', kind: 'tag', count: 3, wins: 0, realized: -3200, winRate: 0 },
  { key: '按计划', kind: 'tag', count: 4, wins: 3, realized: 4500, winRate: 0.75 },
];

function assertKanshanVoiceAndPrivacy(text: string) {
  expect(text).not.toContain('我');
  expect(text).not.toMatch(/[啦哦呀呢]/);
  expect(text).not.toMatch(/[¥￥]|万元|总资产|浮盈|浮亏/);
}

describe('stockPulse pure emotional companion engine', () => {
  it('detects Beijing weekday post-close review window accurately', () => {
    expect(isPostCloseWindow(BJ_POST_CLOSE_MS)).toBe(true);
    expect(isPostCloseWindow(BJ_TRADING_MS)).toBe(false);
    expect(isPostCloseWindow(BJ_NIGHT_MS)).toBe(false);
    expect(isPostCloseWindow(BJ_WEEKEND_MS)).toBe(false);
  });

  it('prioritizes user plan-hit > drop-comfort > surge-cool during trading hours', () => {
    const dropPos = makePosition({ symbol: 'sz300750', name: '宁德时代', price: 210, dayChangePct: -4.1 });
    const surgePos = makePosition({
      symbol: 'sh600519',
      name: '贵州茅台',
      price: 1650,
      market: 33000,
      weight: 0.4,
      dayChangePct: 5.2,
      direction: 'up',
    });

    // 1. 自设交易计划触价优先级最高，只复述用户自己的条件
    const hitPlan = evaluateStockPulse({
      nowMs: BJ_TRADING_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [dropPos, surgePos],
      plans: [makePlan({ triggerPrice: 212 })],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(hitPlan.trigger).toBe(true);
    expect(hitPlan.kind).toBe('plan-hit');
    expect(hitPlan.bubble?.text).toContain('回踩年线分批观察');
    assertKanshanVoiceAndPrivacy(hitPlan.bubble!.text);

    // 2. 计划冷却后，优先触发吃面安抚而非大涨降温，并带出历史失血归因「追高」
    const afterPlan = markStockPulseSent(createEmptyStockPulseState(), BJ_TRADING_MS, hitPlan, false);
    const dropDecision = evaluateStockPulse({
      nowMs: BJ_TRADING_MS + 60_000,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: afterPlan,
      positions: [dropPos, surgePos],
      plans: [makePlan({ triggerPrice: 212 })],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(dropDecision.trigger).toBe(true);
    expect(dropDecision.kind).toBe('drop-comfort');
    expect(dropDecision.bubble?.text).toContain('宁德时代');
    expect(dropDecision.bubble?.text).toContain('追高');
    assertKanshanVoiceAndPrivacy(dropDecision.bubble!.text);

    // 3. 大跌标的进入 4 小时冷却后，可触发另一只标的的吃肉降温
    const afterDrop = markStockPulseSent(afterPlan, BJ_TRADING_MS + 60_000, dropDecision, false);
    const surgeDecision = evaluateStockPulse({
      nowMs: BJ_TRADING_MS + 120_000,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: afterDrop,
      positions: [dropPos, surgePos],
      plans: [makePlan({ triggerPrice: 212 })],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(surgeDecision.trigger).toBe(true);
    expect(surgeDecision.kind).toBe('surge-cool');
    expect(surgeDecision.bubble?.text).toContain('贵州茅台');
    expect(surgeDecision.bubble?.text).toContain('追高');
    assertKanshanVoiceAndPrivacy(surgeDecision.bubble!.text);

    // 4. 冷却期未过不再重复同一信号；超过 4 小时后允许再次提醒
    const afterSurge = markStockPulseSent(afterDrop, BJ_TRADING_MS + 120_000, surgeDecision, false);
    const capped = evaluateStockPulse({
      nowMs: BJ_TRADING_MS + 180_000,
      settings: { ...DEFAULT_STOCK_COMPANION_SETTINGS, dailyCap: 3 },
      state: afterSurge,
      positions: [dropPos, surgePos],
      plans: [],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(capped).toEqual({ trigger: false, reason: 'daily-cap' });

    const cooledOff = evaluateStockPulse({
      nowMs: BJ_TRADING_MS + STOCK_SIGNAL_COOLDOWN_MS + 120_000,
      settings: { ...DEFAULT_STOCK_COMPANION_SETTINGS, dailyCap: 5 },
      state: afterDrop,
      positions: [dropPos],
      plans: [],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(cooledOff.trigger).toBe(true);
    expect(cooledOff.kind).toBe('drop-comfort');
  });

  it('triggers portfolio-level drop comfort and post-close review reminder once', () => {
    const p1 = makePosition({ symbol: 'sh600036', name: '招商银行', market: 50000, dayChangePct: -2.6 });
    const p2 = makePosition({ symbol: 'sz000001', name: '平安银行', market: 50000, dayChangePct: -2.7 });
    const portfolioDrop = evaluateStockPulse({
      nowMs: BJ_TRADING_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [p1, p2],
      plans: [],
      attributions: [],
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(portfolioDrop.trigger).toBe(true);
    expect(portfolioDrop.reason).toBe('portfolio-drop-comfort');
    assertKanshanVoiceAndPrivacy(portfolioDrop.bubble!.text);

    // 收盘窗口未写复盘且当日波动 >= 1% -> 轻提醒复盘
    const closeReminder = evaluateStockPulse({
      nowMs: BJ_POST_CLOSE_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [p1, p2],
      plans: [],
      attributions: [],
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(closeReminder.trigger).toBe(true);
    expect(closeReminder.kind).toBe('post-close');
    assertKanshanVoiceAndPrivacy(closeReminder.bubble!.text);

    // 已提醒过或已写完复盘则不再打扰
    const afterClose = markStockPulseSent(createEmptyStockPulseState(), BJ_POST_CLOSE_MS, closeReminder, false);
    const secondClose = evaluateStockPulse({
      nowMs: BJ_POST_CLOSE_MS + 600_000,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: afterClose,
      positions: [p1, p2],
      plans: [],
      attributions: [],
      hasTodayReview: false,
      hasTodayTrade: true,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    });
    expect(secondClose).toEqual({ trigger: false, reason: 'post-close-idle' });
  });

  it('enforces all privacy and anti-disturbance gates cleanly', () => {
    const base = {
      nowMs: BJ_TRADING_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [makePosition()],
      plans: [],
      attributions: [],
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
    };

    expect(evaluateStockPulse({ ...base, settings: { ...DEFAULT_STOCK_COMPANION_SETTINGS, enabled: false } }))
      .toEqual({ trigger: false, reason: 'disabled' });
    expect(evaluateStockPulse({ ...base, topicMuted: true }))
      .toEqual({ trigger: false, reason: 'boundary-muted' });
    expect(evaluateStockPulse({ ...base, state: markStockQuietToday(createEmptyStockPulseState(), BJ_TRADING_MS) }))
      .toEqual({ trigger: false, reason: 'quiet-today' });
    expect(evaluateStockPulse({ ...base, focusQuiet: true }))
      .toEqual({ trigger: false, reason: 'focus-quiet' });
    expect(evaluateStockPulse({ ...base, uiBusy: true }))
      .toEqual({ trigger: false, reason: 'ui-busy' });
    expect(evaluateStockPulse({ ...base, positions: [] }))
      .toEqual({ trigger: false, reason: 'no-positions' });
    expect(evaluateStockPulse({ ...base, nowMs: BJ_NIGHT_MS }))
      .toEqual({ trigger: false, reason: 'market-closed' });
  });

  it('summarizes non-monetary portfolio climate and allows manual demo without consuming quota', () => {
    const climate = summarizePortfolioClimate(
      [
        makePosition({ name: '宁德时代', market: 60000, dayChangePct: -4.0 }),
        makePosition({ symbol: 'sh600519', name: '贵州茅台', market: 40000, dayChangePct: -1.0 }),
      ],
      SAMPLE_ATTRIBUTIONS,
    );
    expect(climate.weightedDayPct).toBe(-2.8);
    expect(climate.mover?.name).toBe('宁德时代');
    expect(climate.worstTrigger?.key).toBe('追高');
    expect(climate.contextLine).toContain('偏绿承压');
    expect(climate.contextLine).toContain('宁德时代');
    expect(climate.contextLine).not.toMatch(/60000|40000|[¥￥]/);
    expect(climate.diaryHint).toContain('偏绿');

    const demo = evaluateStockPulse({
      nowMs: BJ_NIGHT_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [makePosition()],
      plans: [],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: true,
      uiBusy: true,
      topicMuted: false,
      manualMode: 'drop-comfort',
    });
    expect(demo.trigger).toBe(true);
    expect(demo.kind).toBe('drop-comfort');
    assertKanshanVoiceAndPrivacy(demo.bubble!.text);
    const nextState = markStockPulseSent(createEmptyStockPulseState(), BJ_NIGHT_MS, demo, true);
    expect(nextState.sentCount).toBe(0);

    // 模拟吃肉降温：即使实时涨跌幅仅 +1.89%，也保底展示超过阈值（4.60%）的演示幅度
    const surgeDemo = evaluateStockPulse({
      nowMs: BJ_NIGHT_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [makePosition({ name: '贵州茅台', dayChangePct: 1.89, direction: 'up' })],
      plans: [],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
      manualMode: 'surge-cool',
    });
    expect(surgeDemo.trigger).toBe(true);
    expect(surgeDemo.bubble?.text).toContain('4.60%');
    assertKanshanVoiceAndPrivacy(surgeDemo.bubble!.text);

    // 模拟自设计划触价：严格复述用户原定理由、不荐股
    const planDemo = evaluateStockPulse({
      nowMs: BJ_NIGHT_MS,
      settings: DEFAULT_STOCK_COMPANION_SETTINGS,
      state: createEmptyStockPulseState(),
      positions: [makePosition()],
      plans: [makePlan()],
      attributions: SAMPLE_ATTRIBUTIONS,
      hasTodayReview: false,
      hasTodayTrade: false,
      focusQuiet: false,
      uiBusy: false,
      topicMuted: false,
      manualMode: 'plan-hit',
    });
    expect(planDemo.trigger).toBe(true);
    expect(planDemo.kind).toBe('plan-hit');
    expect(planDemo.bubble?.text).toContain('回踩年线分批观察');
    assertKanshanVoiceAndPrivacy(planDemo.bubble!.text);
  });
});

describe('runtime stock companion integration', () => {
  it('supports manual demo bubbles, Studio stock handoff, quiet-today, and boundary topic muting', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhihu-pet-stock-pulse-'));
    tempDirs.push(dir);
    const bubbles: Array<{ id: string; text: string; actionIds: string[] }> = [];
    const handoffs: Array<{ target: string; text: string; stockSubTab?: string }> = [];

    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dir,
      env: {},
      callbacks: {
        onRichBubble: (b) =>
          bubbles.push({ id: b.id, text: b.text, actionIds: (b.actions ?? []).map((a) => a.id) }),
        onStudioHandoff: (h) => handoffs.push(h),
      },
    });
    cleanups.push(() => runtime.close());

    runtime.seedSampleLedger();

    // 更新配置并读取快照
    const updated = await runtime.updateStockCompanionSettings({ dropThresholdPct: 4, dailyCap: 2 });
    expect(updated.settings.dropThresholdPct).toBe(4);
    expect(updated.settings.dailyCap).toBe(2);
    expect(updated.disclaimer).toContain('不构成投资建议');

    // 手动模拟吃面安抚（无需连外网）
    const demoRes = await runtime.checkStockCompanionPulse({
      manualMode: 'drop-comfort',
      refreshQuotes: false,
      nowMs: BJ_NIGHT_MS,
    });
    expect(demoRes.dispatched).toBe(true);
    expect(demoRes.kind).toBe('drop-comfort');
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0].actionIds).toEqual(['stock:chat-comfort', 'stock:open-review', 'stock:quiet-today']);
    assertKanshanVoiceAndPrivacy(bubbles[0].text);

    // 点击「去写复盘」跳转到工作室持仓页的 review 子标签
    const reviewAct = runtime.handleBubbleAction({
      bubbleId: demoRes.bubble!.id,
      actionId: 'stock:open-review',
    });
    expect(reviewAct).toEqual({ ok: true, openedStudio: true });
    expect(handoffs.at(-1)).toEqual({ target: 'stock', text: '', stockSubTab: 'review' });

    // 点击「聊聊心情」跳转到工作室对话页
    const comfortAct = runtime.handleBubbleAction({
      bubbleId: demoRes.bubble!.id,
      actionId: 'stock:chat-comfort',
      promptText: demoRes.bubble!.promptText,
    });
    expect(comfortAct).toEqual({ ok: true, openedStudio: true });
    expect(handoffs.at(-1)?.target).toBe('chat');
    expect(handoffs.at(-1)?.text).toContain('刘看山');

    // 点击「今日别提行情」后，当天自动巡检会被拦截
    const quietAct = runtime.handleBubbleAction({
      bubbleId: demoRes.bubble!.id,
      actionId: 'stock:quiet-today',
    });
    expect(quietAct.ok).toBe(true);
    expect(quietAct.reply).toContain('不提行情');
    const afterQuietSnap = await runtime.getStockCompanionSnapshot();
    expect(afterQuietSnap.quietToday).toBe(true);
    const blockedByQuiet = await runtime.checkStockCompanionPulse({ refreshQuotes: false });
    expect(blockedByQuiet).toEqual({ dispatched: false, reason: 'quiet-today' });

    // 静音「股票」话题后，boundary 硬过滤立即生效
    runtime.muteTopic('股票', '不想聊股市');
    const afterMuteSnap = await runtime.getStockCompanionSnapshot();
    expect(afterMuteSnap.topicMuted).toBe(true);
    const blockedByMute = await runtime.checkStockCompanionPulse({ refreshQuotes: false });
    expect(blockedByMute).toEqual({ dispatched: false, reason: 'boundary-muted' });
  });
});
