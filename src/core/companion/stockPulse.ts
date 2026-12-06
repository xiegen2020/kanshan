/**
 * 持仓情绪陪伴引擎（纯函数，无 IO）：
 * 把 A 股/港股持仓实时涨跌、用户历史情绪归因、自设交易计划价位与收盘复盘节奏接入刘看山情感陪伴体系。
 *
 * 合规与隐私硬边界：
 * - 严禁荐股、严禁预测涨跌、严禁给买卖点或目标价；只陈述客观涨跌幅、用户自设纪律与历史情绪归因；
 * - 桌面气泡绝不暴露账户总资产、现金或具体盈亏金额（仅百分比与标的称呼）；
 * - 全部文案严格遵循刘看山第三人称克制口吻（不用「我」、无卖萌语气词）。
 */

import type { PetBubbleDTO } from '../../shared/apiTypes.js';
import type { LedgerAttribution, LedgerPosition, TradePlan } from '../stock/journalLedger.js';
import { isTradingHours, STOCK_DISCLAIMER } from '../stock/portfolio.js';
import { formatLocalDateKey } from './rhythm.js';

export type StockPulseKind = 'drop-comfort' | 'surge-cool' | 'plan-hit' | 'post-close';

export interface StockCompanionSettings {
  enabled: boolean;
  /** 单票波动触发阈值（默认 3%） */
  dropThresholdPct: number;
  /** 单票大涨降温阈值（默认 4%） */
  surgeThresholdPct: number;
  /** 每日主动行情陪伴上限（默认 3 次） */
  dailyCap: number;
}

export interface StockPulseState {
  dateKey: string;
  sentCount: number;
  /** 当天点击「今日别提行情」后记下日期，全天不再推行情陪伴 */
  quietDate: string | null;
  postCloseRemindedDate: string | null;
  /** 键（如 drop:sz300750 / plan:12）→ 最近触发时间戳（4 小时冷却） */
  cooldowns: Record<string, number>;
}

export interface StockPulseInput {
  nowMs: number;
  settings: StockCompanionSettings;
  state: StockPulseState;
  positions: readonly LedgerPosition[];
  plans: readonly TradePlan[];
  attributions: readonly LedgerAttribution[];
  hasTodayReview: boolean;
  hasTodayTrade: boolean;
  /** 专注/会议/全屏/手动勿扰 */
  focusQuiet: boolean;
  /** 工作室前台聚焦或语音通话中 */
  uiBusy: boolean;
  /** 用户已在 boundary 中屏蔽股票/行情话题 */
  topicMuted: boolean;
  /** 是否强制演示触发（绕过交易时段/冷却/静默检查，不占当日额度） */
  manualMode?: 'auto' | 'plan-hit' | 'drop-comfort' | 'surge-cool' | 'post-close';
}

export interface StockPulseDecision {
  trigger: boolean;
  reason: string;
  kind?: StockPulseKind;
  signalKey?: string;
  sprite?: 'idle' | 'think' | 'celebrate' | 'remind';
  bubble?: PetBubbleDTO;
}

export interface PortfolioClimate {
  /** 市值加权日涨跌幅（%），无行情时为 null */
  weightedDayPct: number | null;
  /** 波动最大的标的 */
  mover: LedgerPosition | null;
  /** 账本历史最亏情绪/行为标签 */
  worstTrigger: LedgerAttribution | null;
  /** 注入对话 coreMemories 的超简短盘面气候（不含任何资金额） */
  contextLine: string | null;
  /** 供晚间一行日记引用的盘面素材（不含任何资金额） */
  diaryHint: string | null;
}

export const DEFAULT_STOCK_COMPANION_SETTINGS: StockCompanionSettings = {
  enabled: true,
  dropThresholdPct: 3,
  surgeThresholdPct: 4,
  dailyCap: 3,
};

export const STOCK_SIGNAL_COOLDOWN_MS = 4 * 3600_000;

export function normalizeStockCompanionSettings(
  raw?: Partial<StockCompanionSettings> | null,
): StockCompanionSettings {
  const s = raw ?? {};
  const clampNum = (v: unknown, fb: number, min: number, max: number) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : fb;
    return Math.min(max, Math.max(min, n));
  };
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : DEFAULT_STOCK_COMPANION_SETTINGS.enabled,
    dropThresholdPct: Number(clampNum(s.dropThresholdPct, DEFAULT_STOCK_COMPANION_SETTINGS.dropThresholdPct, 1, 10).toFixed(1)),
    surgeThresholdPct: Number(clampNum(s.surgeThresholdPct, DEFAULT_STOCK_COMPANION_SETTINGS.surgeThresholdPct, 1.5, 10).toFixed(1)),
    dailyCap: Math.round(clampNum(s.dailyCap, DEFAULT_STOCK_COMPANION_SETTINGS.dailyCap, 0, 6)),
  };
}

export function createEmptyStockPulseState(dateKey = ''): StockPulseState {
  return {
    dateKey,
    sentCount: 0,
    quietDate: null,
    postCloseRemindedDate: null,
    cooldowns: {},
  };
}

export function sanitizeStockPulseState(raw: unknown): StockPulseState {
  if (!raw || typeof raw !== 'object') return createEmptyStockPulseState();
  const s = raw as Partial<StockPulseState>;
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const cooldowns: Record<string, number> = {};
  if (s.cooldowns && typeof s.cooldowns === 'object') {
    for (const [k, v] of Object.entries(s.cooldowns).slice(-120)) {
      if (typeof v === 'number' && Number.isFinite(v)) cooldowns[k] = v;
    }
  }
  return {
    dateKey: typeof s.dateKey === 'string' ? s.dateKey : '',
    sentCount: typeof s.sentCount === 'number' && Number.isFinite(s.sentCount) ? Math.max(0, Math.round(s.sentCount)) : 0,
    quietDate: day(s.quietDate),
    postCloseRemindedDate: day(s.postCloseRemindedDate),
    cooldowns,
  };
}

export function syncStockPulseState(state: StockPulseState, nowMs: number): StockPulseState {
  const dateKey = formatLocalDateKey(nowMs);
  const freshCooldowns: Record<string, number> = {};
  for (const [k, ts] of Object.entries(state.cooldowns)) {
    if (nowMs - ts < STOCK_SIGNAL_COOLDOWN_MS) freshCooldowns[k] = ts;
  }
  if (state.dateKey === dateKey) {
    return { ...state, cooldowns: freshCooldowns };
  }
  return {
    dateKey,
    sentCount: 0,
    quietDate: state.quietDate === dateKey ? dateKey : null,
    postCloseRemindedDate: state.postCloseRemindedDate === dateKey ? dateKey : null,
    cooldowns: freshCooldowns,
  };
}

/** 北京时间收盘后复盘窗：工作日 15:05 – 17:30 */
export function isPostCloseWindow(nowMs: number): boolean {
  const date = new Date(nowMs);
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60_000;
  const bj = new Date(utcMs + 8 * 3600_000);
  const day = bj.getDay();
  if (day === 0 || day === 6) return false;
  const mins = bj.getHours() * 60 + bj.getMinutes();
  return mins >= 15 * 60 + 5 && mins <= 17 * 60 + 30;
}

/** 提炼不含任何资金数字的组合日内气候（供对话隐性感知与晚间一行日记使用） */
export function summarizePortfolioClimate(
  positions: readonly LedgerPosition[],
  attributions: readonly LedgerAttribution[],
): PortfolioClimate {
  const withDay = positions.filter((p) => typeof p.dayChangePct === 'number' && Number.isFinite(p.dayChangePct));
  const worstTrigger = attributions.find((a) => a.realized < 0) ?? null;

  if (!withDay.length) {
    return { weightedDayPct: null, mover: null, worstTrigger, contextLine: null, diaryHint: null };
  }

  const totalWeight = withDay.reduce((sum, p) => sum + Math.max(p.market, 1), 0);
  const weightedDayPct = Number(
    (
      withDay.reduce((sum, p) => sum + (p.dayChangePct ?? 0) * Math.max(p.market, 1), 0) /
      Math.max(1, totalWeight)
    ).toFixed(2),
  );

  const mover = [...withDay].sort((a, b) => Math.abs(b.dayChangePct ?? 0) - Math.abs(a.dayChangePct ?? 0))[0] ?? null;
  const moverPct = mover?.dayChangePct ?? 0;

  let contextLine: string | null = null;
  if (Math.abs(weightedDayPct) >= 1.5 || Math.abs(moverPct) >= 2.5) {
    const tone = weightedDayPct <= -1.5 ? '偏绿承压' : weightedDayPct >= 1.5 ? '偏红走强' : '分化波动';
    const moverText = mover
      ? `，波动最大的是${mover.name}（${moverPct > 0 ? '+' : ''}${moverPct.toFixed(2)}%）`
      : '';
    const bleedText = worstTrigger ? `；账本历史易出血心态：${worstTrigger.key}` : '';
    contextLine = `[stock-climate] 今日持仓整体${tone}（约 ${weightedDayPct > 0 ? '+' : ''}${weightedDayPct.toFixed(2)}%）${moverText}${bleedText}。（只在对方聊到心情或行情时自然体谅，严禁荐股或预测涨跌）`;
  }

  let diaryHint: string | null = null;
  if (weightedDayPct <= -2 || moverPct <= -3) {
    diaryHint = '今天盘面偏绿波动较大，陪着把分时图先放一边缓了口气';
  } else if (weightedDayPct >= 2 || moverPct >= 3) {
    diaryHint = '今天持仓红得挺精神，记着稳住节奏没乱追';
  }

  return { weightedDayPct, mover, worstTrigger, contextLine, diaryHint };
}

function isCooling(state: StockPulseState, key: string, nowMs: number): boolean {
  const prev = state.cooldowns[key];
  return prev !== undefined && nowMs - prev < STOCK_SIGNAL_COOLDOWN_MS;
}

function findHitPlan(
  plans: readonly TradePlan[],
  positions: readonly LedgerPosition[],
  state: StockPulseState,
  nowMs: number,
  ignoreCooldown: boolean,
): { plan: TradePlan; price: number; kind: 'trigger' | 'stop' } | null {
  const priceBySymbol = new Map<string, number>();
  for (const p of positions) {
    if (p.price > 0) priceBySymbol.set(p.symbol, p.price);
  }
  for (const plan of plans) {
    if (plan.status !== 'active') continue;
    const price = priceBySymbol.get(plan.symbol);
    if (price === undefined) continue;
    const key = `plan:${plan.id}`;
    if (!ignoreCooldown && isCooling(state, key, nowMs)) continue;

    if (plan.stopPrice > 0 && plan.direction === 'buy' && price <= plan.stopPrice) {
      return { plan, price, kind: 'stop' };
    }
    if (plan.triggerPrice > 0) {
      if (plan.direction === 'buy' && price <= plan.triggerPrice) {
        return { plan, price, kind: 'trigger' };
      }
      if (plan.direction === 'sell' && price >= plan.triggerPrice) {
        return { plan, price, kind: 'trigger' };
      }
    }
  }
  return null;
}

function makeDropComfortBubble(
  targetName: string,
  pctAbs: number,
  worstTrigger: LedgerAttribution | null,
  nowMs: number,
): PetBubbleDTO {
  const habitTip = worstTrigger
    ? `账本里「${worstTrigger.key}」时最容易吃亏，先歇五分钟再看。`
    : '账面起伏不用一直盯着分时图，先起身倒杯水缓口气。';
  return {
    id: `stock-drop-${nowMs}`,
    kind: 'nudge',
    text: `${targetName}跌了 ${pctAbs.toFixed(2)}%。${habitTip}`,
    promptText: `今天持仓跌得有点闷（${targetName} 跌了 ${pctAbs.toFixed(2)}%），刘看山陪着聊两句，不用讲大道理也不预测行情`,
    ttlMs: 90_000,
    actions: [
      { id: 'stock:chat-comfort', label: '聊聊心情', emphasis: 'primary' },
      { id: 'stock:open-review', label: '去写复盘', emphasis: 'subtle' },
      { id: 'stock:quiet-today', label: '今日别提行情', emphasis: 'danger' },
    ],
  };
}

function makeSurgeCoolBubble(
  targetName: string,
  pctAbs: number,
  worstTrigger: LedgerAttribution | null,
  nowMs: number,
): PetBubbleDTO {
  const calmTip = worstTrigger
    ? `高兴归高兴，账本里「${worstTrigger.key}」踩过坑，记得对照原定计划。`
    : '今天红得挺精神，高兴归高兴，节奏别被盘面带乱。';
  return {
    id: `stock-surge-${nowMs}`,
    kind: 'nudge',
    text: `${targetName}涨了 ${pctAbs.toFixed(2)}%，刘看山短尾巴晃了一下。${calmTip}`,
    ttlMs: 90_000,
    actions: [
      { id: 'stock:open-review', label: '看交易计划', emphasis: 'primary' },
      { id: 'stock:open-trade', label: '记一笔', emphasis: 'subtle' },
      { id: 'nudge:dismiss', label: '先忙着', emphasis: 'subtle' },
    ],
  };
}

function makePostCloseBubble(weightedDayPct: number | null, nowMs: number): PetBubbleDTO {
  const summary =
    weightedDayPct === null
      ? '今天收盘了'
      : `今天收盘了，持仓整体 ${weightedDayPct > 0 ? '+' : ''}${weightedDayPct.toFixed(2)}%`;
  return {
    id: `stock-close-${nowMs}`,
    kind: 'nudge',
    text: `${summary}。账本还没写今日复盘，记两句就可以把行情软件关掉了。`,
    ttlMs: 90_000,
    actions: [
      { id: 'stock:open-review', label: '写今日复盘', emphasis: 'primary' },
      { id: 'stock:open-overview', label: '看账本概览', emphasis: 'subtle' },
      { id: 'stock:quiet-today', label: '今天先不写', emphasis: 'subtle' },
    ],
  };
}

/** 评估当前是否应触发一条持仓情绪陪伴冒泡（支持盘中异动、自设触价、收盘复盘与手动演示） */
export function evaluateStockPulse(input: StockPulseInput): StockPulseDecision {
  const { nowMs, settings, positions, plans, attributions, manualMode } = input;
  const state = syncStockPulseState(input.state, nowMs);
  const dateKey = state.dateKey;
  const climate = summarizePortfolioClimate(positions, attributions);

  if (manualMode) {
    const samplePos = climate.mover ?? positions[0];
    const sampleName = samplePos?.name || '持仓标的';
    if (manualMode === 'plan-hit') {
      const samplePlan = plans.find((p) => p.status === 'active') ?? plans[0];
      const planName = samplePlan?.name || sampleName;
      const targetPrice = samplePlan?.triggerPrice || samplePos?.price || 215;
      const currentPrice = samplePos && samplePlan && samplePos.symbol === samplePlan.symbol ? samplePos.price : targetPrice;
      const reasonSnippet = samplePlan?.reason ? `，当初写的理由是「${samplePlan.reason.slice(0, 22)}」` : '';
      return {
        trigger: true,
        reason: 'manual-plan-hit',
        kind: 'plan-hit',
        signalKey: `manual:plan:${samplePlan?.id ?? 'demo'}`,
        sprite: 'remind',
        bubble: {
          id: `stock-plan-demo-${nowMs}`,
          kind: 'nudge',
          text: `${planName}现价 ${currentPrice.toFixed(2)}，到了你自己记下的计划价 ${targetPrice}${reasonSnippet}。刘看山只递纸条。`,
          ttlMs: 90_000,
          actions: [
            { id: 'stock:open-review', label: '去核对计划', emphasis: 'primary' },
            { id: 'nudge:dismiss', label: '知道了', emphasis: 'subtle' },
          ],
        },
      };
    }
    if (manualMode === 'drop-comfort') {
      const liveDrop = samplePos?.dayChangePct && samplePos.dayChangePct < 0 ? Math.abs(samplePos.dayChangePct) : 0;
      const pct = Number(Math.max(liveDrop, settings.dropThresholdPct + 0.8).toFixed(2));
      return {
        trigger: true,
        reason: 'manual-drop',
        kind: 'drop-comfort',
        signalKey: `manual:drop:${samplePos?.symbol ?? 'demo'}`,
        sprite: 'idle',
        bubble: makeDropComfortBubble(sampleName, pct, climate.worstTrigger, nowMs),
      };
    }
    if (manualMode === 'surge-cool') {
      const liveSurge = samplePos?.dayChangePct && samplePos.dayChangePct > 0 ? Math.abs(samplePos.dayChangePct) : 0;
      const pct = Number(Math.max(liveSurge, settings.surgeThresholdPct + 0.6).toFixed(2));
      return {
        trigger: true,
        reason: 'manual-surge',
        kind: 'surge-cool',
        signalKey: `manual:surge:${samplePos?.symbol ?? 'demo'}`,
        sprite: 'celebrate',
        bubble: makeSurgeCoolBubble(sampleName, pct, climate.worstTrigger, nowMs),
      };
    }
    if (manualMode === 'post-close') {
      return {
        trigger: true,
        reason: 'manual-post-close',
        kind: 'post-close',
        signalKey: `post-close:${dateKey}`,
        sprite: 'remind',
        bubble: makePostCloseBubble(climate.weightedDayPct, nowMs),
      };
    }
    // manualMode === 'auto': pick strongest real signal, otherwise drop-comfort demo on first position
    if (samplePos && (samplePos.dayChangePct ?? 0) <= -settings.dropThresholdPct) {
      return {
        trigger: true,
        reason: 'manual-auto-drop',
        kind: 'drop-comfort',
        signalKey: `drop:${samplePos.symbol}`,
        sprite: 'idle',
        bubble: makeDropComfortBubble(sampleName, Math.abs(samplePos.dayChangePct ?? 3.5), climate.worstTrigger, nowMs),
      };
    }
    if (samplePos && (samplePos.dayChangePct ?? 0) >= settings.surgeThresholdPct) {
      return {
        trigger: true,
        reason: 'manual-auto-surge',
        kind: 'surge-cool',
        signalKey: `surge:${samplePos.symbol}`,
        sprite: 'celebrate',
        bubble: makeSurgeCoolBubble(sampleName, Math.abs(samplePos.dayChangePct ?? 4.2), climate.worstTrigger, nowMs),
      };
    }
    return {
      trigger: true,
      reason: 'manual-auto-close',
      kind: 'post-close',
      signalKey: `post-close:${dateKey}`,
      sprite: 'remind',
      bubble: makePostCloseBubble(climate.weightedDayPct, nowMs),
    };
  }

  if (!settings.enabled || settings.dailyCap <= 0) return { trigger: false, reason: 'disabled' };
  if (input.topicMuted) return { trigger: false, reason: 'boundary-muted' };
  if (state.quietDate === dateKey) return { trigger: false, reason: 'quiet-today' };
  if (input.focusQuiet) return { trigger: false, reason: 'focus-quiet' };
  if (input.uiBusy) return { trigger: false, reason: 'ui-busy' };
  if (state.sentCount >= settings.dailyCap) return { trigger: false, reason: 'daily-cap' };
  if (!positions.length) return { trigger: false, reason: 'no-positions' };

  const inTrading = isTradingHours(new Date(nowMs));
  const inPostClose = isPostCloseWindow(nowMs);
  if (!inTrading && !inPostClose) return { trigger: false, reason: 'market-closed' };

  // 1. 交易时段优先：用户自设交易计划触价（严格只复述用户自己的条件，不给买卖建议）
  if (inTrading) {
    const hit = findHitPlan(plans, positions, state, nowMs, false);
    if (hit) {
      const targetPrice = hit.kind === 'stop' ? hit.plan.stopPrice : hit.plan.triggerPrice;
      const reasonSnippet = hit.plan.reason ? `，当初写的理由是「${hit.plan.reason.slice(0, 22)}」` : '';
      return {
        trigger: true,
        reason: 'plan-hit',
        kind: 'plan-hit',
        signalKey: `plan:${hit.plan.id}`,
        sprite: 'remind',
        bubble: {
          id: `stock-plan-${hit.plan.id}-${nowMs}`,
          kind: 'nudge',
          text: `${hit.plan.name}现价 ${hit.price.toFixed(2)}，到了你自己记下的${hit.kind === 'stop' ? '止损位' : '计划价'} ${targetPrice}${reasonSnippet}。刘看山只递纸条。`,
          ttlMs: 90_000,
          actions: [
            { id: 'stock:open-review', label: '去核对计划', emphasis: 'primary' },
            { id: 'nudge:dismiss', label: '知道了', emphasis: 'subtle' },
          ],
        },
      };
    }

    // 2. 吃面安抚（大跌优先于大涨：心理承压时最需要稳住）
    const worstDrop = [...positions]
      .filter((p) => typeof p.dayChangePct === 'number' && p.dayChangePct <= -settings.dropThresholdPct)
      .sort((a, b) => (a.dayChangePct ?? 0) - (b.dayChangePct ?? 0))
      .find((p) => !isCooling(state, `drop:${p.symbol}`, nowMs));

    if (worstDrop) {
      return {
        trigger: true,
        reason: 'drop-comfort',
        kind: 'drop-comfort',
        signalKey: `drop:${worstDrop.symbol}`,
        sprite: 'idle',
        bubble: makeDropComfortBubble(worstDrop.name, Math.abs(worstDrop.dayChangePct ?? 0), climate.worstTrigger, nowMs),
      };
    }

    if (
      climate.weightedDayPct !== null &&
      climate.weightedDayPct <= -Math.max(2.5, settings.dropThresholdPct - 0.5) &&
      !isCooling(state, 'drop:portfolio', nowMs)
    ) {
      return {
        trigger: true,
        reason: 'portfolio-drop-comfort',
        kind: 'drop-comfort',
        signalKey: 'drop:portfolio',
        sprite: 'idle',
        bubble: makeDropComfortBubble('整体持仓', Math.abs(climate.weightedDayPct), climate.worstTrigger, nowMs),
      };
    }

    // 3. 吃肉降温（防追高上头）
    const bestSurge = [...positions]
      .filter((p) => typeof p.dayChangePct === 'number' && p.dayChangePct >= settings.surgeThresholdPct)
      .sort((a, b) => (b.dayChangePct ?? 0) - (a.dayChangePct ?? 0))
      .find((p) => !isCooling(state, `surge:${p.symbol}`, nowMs));

    if (bestSurge) {
      return {
        trigger: true,
        reason: 'surge-cool',
        kind: 'surge-cool',
        signalKey: `surge:${bestSurge.symbol}`,
        sprite: 'celebrate',
        bubble: makeSurgeCoolBubble(bestSurge.name, Math.abs(bestSurge.dayChangePct ?? 0), climate.worstTrigger, nowMs),
      };
    }

    return { trigger: false, reason: 'calm-market' };
  }

  // 4. 收盘后复盘轻提醒（15:05–17:30，每天最多一次）
  if (
    inPostClose &&
    !input.hasTodayReview &&
    state.postCloseRemindedDate !== dateKey &&
    (input.hasTodayTrade || (climate.weightedDayPct !== null && Math.abs(climate.weightedDayPct) >= 1))
  ) {
    return {
      trigger: true,
      reason: 'post-close',
      kind: 'post-close',
      signalKey: `post-close:${dateKey}`,
      sprite: 'remind',
      bubble: makePostCloseBubble(climate.weightedDayPct, nowMs),
    };
  }

  return { trigger: false, reason: 'post-close-idle' };
}

export function markStockPulseSent(
  state: StockPulseState,
  nowMs: number,
  decision: StockPulseDecision,
  manual: boolean,
): StockPulseState {
  const synced = syncStockPulseState(state, nowMs);
  const cooldowns = decision.signalKey
    ? { ...synced.cooldowns, [decision.signalKey]: nowMs }
    : synced.cooldowns;
  if (manual) {
    return { ...synced, cooldowns };
  }
  return {
    ...synced,
    sentCount: synced.sentCount + 1,
    postCloseRemindedDate:
      decision.kind === 'post-close' ? synced.dateKey : synced.postCloseRemindedDate,
    cooldowns,
  };
}

export function markStockQuietToday(state: StockPulseState, nowMs: number): StockPulseState {
  const synced = syncStockPulseState(state, nowMs);
  return { ...synced, quietDate: synced.dateKey };
}

export { STOCK_DISCLAIMER };
