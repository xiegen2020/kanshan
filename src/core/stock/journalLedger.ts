import { todayIso, shiftIsoDay, daysBetweenIso, replayFifoLedger, computeAttributions, computeReviewHeat, computeEquityCurve } from './ledgerMath.js';
export { todayIso, shiftIsoDay, daysBetweenIso, replayFifoLedger, computeAttributions, computeReviewHeat, computeEquityCurve } from './ledgerMath.js';
export type { ReplayOutput } from './ledgerMath.js';

/**
 * 参照鸿伴复盘（hongbeifupan / TurtleTrace）纯 TypeScript 交易账本与复盘引擎：
 * - FIFO 先进先出批次核销（同日按录入顺序、不允许超卖负余量、精准算已实现盈亏与平均持仓天数）
 * - 胜率 / 盈亏比 / 复盘覆盖率 / 计划执行率 / 纪律违约统计
 * - 情绪 & 行为标签盈亏归因（最亏排最前：知道哪种行为在亏钱）
 * - 14 日总资产净值曲线（持仓估值 + 倒推现金，与持仓占比同源）
 * - 四段式日复盘笔记 + 热力档位 + 无资金纯文本分享
 * - 与腾讯 GBK 实时行情无缝结合，严守不荐股、不预测合规红线
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TextGenClient } from '../persona.js';
import {
  STOCK_DISCLAIMER,
  detectAnomalies,
  fetchTencentQuotes,
  isTradingHours,
  normalizeSymbol,
  parseHoldingsCsv,
  type StockAnomaly,
  type StockQuote,
} from './portfolio.js';

export const TRADE_MOODS = ['果断', '有计划', '平静', '贪婪', '恐惧', '侥幸', '后悔'] as const;
export const TRADE_REVIEW_TAGS = [
  '按计划',
  '追高',
  '止盈早',
  '止损晚',
  '重仓',
  '轻仓',
  '空仓',
  '打板',
  '低吸',
  '情绪化',
] as const;

export type TradeSide = 'buy' | 'sell';
export type PlanStatus = 'draft' | 'active' | 'executed' | 'invalid';

export interface TradeTx {
  id: number;
  symbol: string;
  name: string;
  side: TradeSide;
  date: string; // YYYY-MM-DD
  price: number;
  qty: number;
  fee: number;
  pnl: number;
  reason: string;
  mood: string;
  createdAt: number;
  externalId?: string;
}

export interface TradeBatch {
  id: number;
  txId: number;
  symbol: string;
  qty: number;
  remainQty: number;
  cost: number;
  openDate: string;
}

export interface TradeReview {
  id: number;
  day: string; // YYYY-MM-DD
  marketView: string;
  operations: string;
  positions: string;
  summary: string;
  satisfaction: number; // 1..5
  mood: string;
  tags: string[];
  symbols: string[];
  updatedAt: number;
}

export interface TradePlan {
  id: number;
  symbol: string;
  name: string;
  direction: TradeSide;
  triggerPrice: number;
  stopPrice: number;
  targetPosition: number; // 0..100 (%)
  reason: string;
  day: string;
  status: PlanStatus;
  updatedAt: number;
}

export interface PriceSnapshot {
  symbol: string;
  day: string;
  price: number;
  source: 'manual' | 'tencent';
}

export interface LedgerPosition {
  symbol: string;
  name: string;
  qty: number;
  cost: number;
  price: number;
  market: number;
  weight: number; // 占总资产比例 0..1
  floatPnl: number;
  floatRate: number;
  realizedPnl: number;
  dayChangePct?: number;
  direction: 'up' | 'down' | 'flat';
}

export interface LedgerAttribution {
  key: string;
  kind: 'mood' | 'tag';
  count: number;
  realized: number;
  wins: number;
  winRate: number;
}

export interface LedgerCurvePoint {
  day: string;
  value: number;
}

export interface LedgerSummary {
  totalAsset: number;
  totalMarket: number;
  totalCash: number;
  totalCost: number;
  floatPnl: number;
  floatRate: number;
  realizedPnl: number;
  winRate: number;
  profitFactor: number;
  tradeCount: number;
  closedCount: number;
  reviewCount: number;
  reviewCoverage: number;
  planExecuteRate: number;
  disciplineBreaks: number;
  avgHoldDays: number;
}

export interface LedgerSnapshot {
  summary: LedgerSummary;
  positions: LedgerPosition[];
  txs: TradeTx[];
  reviews: TradeReview[];
  plans: TradePlan[];
  attributions: LedgerAttribution[];
  curve: LedgerCurvePoint[];
  heat: Record<string, number>;
  anomalies: StockAnomaly[];
  tradingHours: boolean;
  disclaimer: string;
  quoteError?: string;
}

interface PersistedLedger {
  nextId: number;
  cash: number;
  txs: TradeTx[];
  reviews: TradeReview[];
  plans: TradePlan[];
  prices: PriceSnapshot[];
}

const DAY_MS = 86_400_000;

/** 纯文本复盘分享（对齐 ReviewText.format，严禁包含账户资金金额） */
export function formatShareableReview(review: TradeReview, nameMap: Map<string, string>): string {
  const lines = [`交易复盘 · ${review.day}`];
  if (review.symbols.length) {
    lines.push(
      '',
      '涉及标的：' +
        review.symbols.map((s) => (nameMap.has(s) ? `${nameMap.get(s)}（${s}）` : s)).join('、'),
    );
  }
  if (review.marketView.trim()) lines.push('', '【市场判断】', review.marketView.trim());
  if (review.operations.trim()) lines.push('', '【今日操作】', review.operations.trim());
  if (review.positions.trim()) lines.push('', '【持仓思考】', review.positions.trim());
  if (review.summary.trim()) lines.push('', '【复盘总结】', review.summary.trim());
  if (review.mood) lines.push('', `今日情绪：${review.mood}（满意度 ${review.satisfaction}/5）`);
  if (review.tags.length) lines.push(`行为标签：${review.tags.join('、')}`);
  return lines.join('\n');
}

export async function reviewTradingLedgerWithLlm(
  llm: TextGenClient | null,
  snapshot: LedgerSnapshot,
  riskProfile = '稳健',
): Promise<{ summary: string; disclaimer: string }> {
  const { summary, positions, attributions, reviews } = snapshot;
  if (!positions.length && !snapshot.txs.length) {
    return {
      summary: '账本还是空的。先记一笔交易或点「填入示例账本」，刘看山再帮你一起复盘纪律和归因。',
      disclaimer: STOCK_DISCLAIMER,
    };
  }

  const posLines = positions.map(
    (p) =>
      `${p.name}(${p.symbol}) 持仓${p.qty}股 成本${p.cost.toFixed(2)} 现价${p.price.toFixed(2)} 浮盈${(p.floatRate * 100).toFixed(2)}%${
        p.dayChangePct !== undefined ? ` 今日${p.dayChangePct > 0 ? '+' : ''}${p.dayChangePct}%` : ''
      }`,
  );
  const worst = attributions[0];
  const best = attributions[attributions.length - 1];
  const latestReview = reviews[0];

  if (llm) {
    try {
      const text = (
        await llm.complete({
          system:
            '你是知乎吉祥物刘看山（一只短尾巴北极狐）。必须用第三人称（“刘看山…”），不用“我”，不用卖萌语气词。基于用户的交易账本、情绪/行为归因和最近复盘，做 3~4 句温柔克制的客观纪律复盘。严禁荐股、严禁预测涨跌、严禁给目标价或买卖点。',
          prompt: `风险偏好：${riskProfile}
总资产：${summary.totalAsset.toFixed(2)}，浮盈：${summary.floatPnl.toFixed(2)}，已实现：${summary.realizedPnl.toFixed(2)}，胜率：${(summary.winRate * 100).toFixed(0)}%，复盘覆盖率：${(summary.reviewCoverage * 100).toFixed(0)}%，计划执行率：${(summary.planExecuteRate * 100).toFixed(0)}%
当前持仓：\n${posLines.join('\n') || '无'}
盈亏归因（最亏在前）：\n${attributions.slice(0, 4).map((a) => `${a.kind === 'mood' ? '情绪' : '标签'}[${a.key}] ${a.count}笔 胜率${(a.winRate * 100).toFixed(0)}% 盈亏${a.realized}`).join('\n') || '暂无已平仓归因'}
最近复盘总结：${latestReview?.summary || '暂未填写'}`,
          temperature: 0.35,
          maxTokens: 280,
        })
      ).trim();
      if (text) return { summary: text, disclaimer: STOCK_DISCLAIMER };
    } catch {
      // fallback below
    }
  }

  const parts: string[] = [];
  parts.push(
    `刘看山翻完了账本：目前 ${positions.length} 只持仓，浮盈 ${summary.floatPnl >= 0 ? '+' : ''}${summary.floatPnl.toFixed(2)} 元，已实现 ${summary.realizedPnl >= 0 ? '+' : ''}${summary.realizedPnl.toFixed(2)} 元。`,
  );
  if (worst && worst.realized < 0) {
    parts.push(
      `最值得留心的是「${worst.key}」：这类状态下共平仓 ${worst.count} 笔，合计 ${worst.realized.toFixed(2)} 元。`,
    );
  }
  if (best && best.realized > 0 && best.key !== worst?.key) {
    parts.push(`反过来「${best.key}」这一项最稳，赚了 +${best.realized.toFixed(2)} 元，可以多守这条纪律。`);
  }
  return { summary: parts.join(' '), disclaimer: STOCK_DISCLAIMER };
}

export function createTradingLedgerStore(filePath: string) {
  let cachedQuotes: StockQuote[] = [];

  function load(): PersistedLedger {
    const empty: PersistedLedger = { nextId: 1, cash: 50_000, txs: [], reviews: [], plans: [], prices: [] };
    if (!existsSync(filePath)) return empty;
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<PersistedLedger>;
      return {
        nextId: typeof raw.nextId === 'number' ? raw.nextId : 1,
        cash: typeof raw.cash === 'number' && Number.isFinite(raw.cash) ? raw.cash : 50_000,
        txs: Array.isArray(raw.txs) ? raw.txs : [],
        reviews: Array.isArray(raw.reviews) ? raw.reviews : [],
        plans: Array.isArray(raw.plans) ? raw.plans : [],
        prices: Array.isArray(raw.prices) ? raw.prices : [],
      };
    } catch {
      return empty;
    }
  }

  function save(data: PersistedLedger): void {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, filePath);
  }

  function buildSnapshot(data: PersistedLedger, quotes: StockQuote[], quoteError?: string, today = todayIso()): LedgerSnapshot {
    const replayed = replayFifoLedger(data.txs);
    const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));
    const nameMap = new Map<string, string>();
    for (const t of replayed.txs) {
      if (t.name) nameMap.set(t.symbol, t.name);
    }
    for (const q of quotes) {
      if (q.name) nameMap.set(q.symbol, q.name);
    }
    const latestPriceMap = new Map<string, number>();
    for (const p of [...data.prices].sort((a, b) => (a.day < b.day ? -1 : 1))) {
      if (p.price > 0) latestPriceMap.set(p.symbol, p.price);
    }
    for (const q of quotes) {
      if (q.price > 0) latestPriceMap.set(q.symbol, q.price);
    }

    const activeSymbols = [...new Set(replayed.batches.filter((b) => b.remainQty > 0).map((b) => b.symbol))];
    const rawPositions: LedgerPosition[] = activeSymbols.map((symbol) => {
      const openLots = replayed.batches.filter((b) => b.symbol === symbol && b.remainQty > 0);
      const qty = openLots.reduce((s, b) => s + b.remainQty, 0);
      const costSum = openLots.reduce((s, b) => s + b.remainQty * b.cost, 0);
      const avgCost = qty > 0 ? costSum / qty : 0;
      const q = quoteMap.get(symbol);
      const price = q?.price ?? latestPriceMap.get(symbol) ?? avgCost;
      const market = Number((qty * price).toFixed(2));
      const floatPnl = Number((market - costSum).toFixed(2));
      const floatRate = costSum > 0 ? floatPnl / costSum : 0;
      const realizedPnl = Number(
        replayed.txs
          .filter((t) => t.symbol === symbol && t.side === 'sell')
          .reduce((s, t) => s + t.pnl, 0)
          .toFixed(2),
      );
      return {
        symbol,
        name: nameMap.get(symbol) ?? symbol,
        qty,
        cost: Number(avgCost.toFixed(3)),
        price: Number(price.toFixed(3)),
        market,
        weight: 0,
        floatPnl,
        floatRate,
        realizedPnl,
        dayChangePct: q?.changePct,
        direction: q?.direction ?? (floatPnl > 0 ? 'up' : floatPnl < 0 ? 'down' : 'flat'),
      };
    });

    const totalMarket = Number(rawPositions.reduce((s, p) => s + p.market, 0).toFixed(2));
    const totalCost = Number(rawPositions.reduce((s, p) => s + p.cost * p.qty, 0).toFixed(2));
    const totalAsset = Number((totalMarket + data.cash).toFixed(2));
    for (const p of rawPositions) {
      p.weight = totalAsset > 0 ? Number((p.market / totalAsset).toFixed(4)) : 0;
    }

    const sells = replayed.txs.filter((t) => t.side === 'sell');
    let wins = 0;
    let gain = 0;
    let loss = 0;
    for (const s of sells) {
      if (s.pnl >= 0) {
        wins++;
        gain += s.pnl;
      } else {
        loss += -s.pnl;
      }
    }
    const tradeDays = new Set(replayed.txs.map((t) => t.date));
    const reviewedTradeDays = new Set(data.reviews.filter((r) => tradeDays.has(r.day)).map((r) => r.day));
    const reviewCoverage = tradeDays.size > 0 ? reviewedTradeDays.size / tradeDays.size : data.reviews.length > 0 ? 1 : 0;
    const realPlans = data.plans.filter((p) => p.status !== 'draft');
    const executedPlans = realPlans.filter((p) => p.status === 'executed');
    const disciplineBreaks = data.plans.filter((p) => p.status === 'invalid').length;

    const summary: LedgerSummary = {
      totalAsset,
      totalMarket,
      totalCash: Number(data.cash.toFixed(2)),
      totalCost,
      floatPnl: Number((totalMarket - totalCost).toFixed(2)),
      floatRate: totalCost > 0 ? (totalMarket - totalCost) / totalCost : 0,
      realizedPnl: Number(sells.reduce((s, t) => s + t.pnl, 0).toFixed(2)),
      winRate: sells.length > 0 ? wins / sells.length : 0,
      profitFactor: loss > 0 ? Number((gain / loss).toFixed(2)) : gain > 0 ? 99 : 0,
      tradeCount: replayed.txs.length,
      closedCount: sells.length,
      reviewCount: data.reviews.length,
      reviewCoverage,
      planExecuteRate: realPlans.length > 0 ? executedPlans.length / realPlans.length : 0,
      disciplineBreaks,
      avgHoldDays: replayed.avgHoldDays,
    };

    const reviewsDesc = [...data.reviews].sort((a, b) => (a.day < b.day ? 1 : -1));
    const plansDesc = [...data.plans].sort((a, b) => b.updatedAt - a.updatedAt);

    return {
      summary,
      positions: rawPositions.sort((a, b) => b.market - a.market),
      txs: [...replayed.txs].reverse(),
      reviews: reviewsDesc,
      plans: plansDesc,
      attributions: computeAttributions(replayed.txs, data.reviews),
      curve: computeEquityCurve(replayed.txs, data.prices, data.cash, today, 14),
      heat: computeReviewHeat(data.reviews),
      anomalies: detectAnomalies(quotes, 3),
      tradingHours: isTradingHours(),
      disclaimer: STOCK_DISCLAIMER,
      ...(quoteError ? { quoteError } : {}),
    };
  }

  return {
    async snapshot(opts?: { refreshQuotes?: boolean; fetchFn?: typeof fetch }): Promise<LedgerSnapshot> {
      const data = load();
      const today = todayIso();
      let quoteError: string | undefined;

      if (opts?.refreshQuotes !== false) {
        const replayed = replayFifoLedger(data.txs);
        const symbols = [...new Set(replayed.batches.filter((b) => b.remainQty > 0).map((b) => b.symbol))];
        if (symbols.length) {
          try {
            cachedQuotes = await fetchTencentQuotes(symbols, opts?.fetchFn);
            // 把最新快照落入 priceHistory 驱动净值曲线
            for (const q of cachedQuotes) {
              const idx = data.prices.findIndex((p) => p.symbol === q.symbol && p.day === today);
              const snap: PriceSnapshot = { symbol: q.symbol, day: today, price: q.price, source: 'tencent' };
              if (idx >= 0) data.prices[idx] = snap;
              else data.prices.push(snap);
            }
            save(data);
          } catch (e) {
            quoteError = e instanceof Error ? e.message : String(e);
          }
        } else {
          cachedQuotes = [];
        }
      }
      return buildSnapshot(data, cachedQuotes, quoteError, today);
    },

    snapshotLocal(quotes = cachedQuotes): LedgerSnapshot {
      return buildSnapshot(load(), quotes);
    },

    replaceWithSample(sample: Omit<PersistedLedger, 'nextId'>, quotes: StockQuote[]): LedgerSnapshot {
      const txs = replayFifoLedger(sample.txs).txs;
      const nextId = 1 + Math.max(0, ...txs.map(({ id }) => id), ...sample.reviews.map(({ id }) => id), ...sample.plans.map(({ id }) => id));
      const data = { ...sample, txs, nextId };
      save(data);
      return buildSnapshot(data, quotes);
    },

    recordTrade(input: {
      symbol: string;
      name?: string;
      side: TradeSide;
      date?: string;
      price: number;
      qty: number;
      fee?: number;
      reason?: string;
      mood?: string;
    }): LedgerSnapshot {
      const data = load();
      const symbol = normalizeSymbol(input.symbol);
      const price = Number(input.price);
      const qty = Number(input.qty);
      const fee = Math.max(0, Number(input.fee ?? 0) || 0);
      if (!Number.isFinite(price) || price <= 0) throw new Error('成交价必须大于 0');
      if (!Number.isFinite(qty) || qty <= 0) throw new Error('成交数量必须大于 0');

      const date = input.date?.trim() || todayIso();
      const tx: TradeTx = {
        id: data.nextId++,
        symbol,
        name: input.name?.trim() || symbol,
        side: input.side,
        date,
        price,
        qty,
        fee,
        pnl: 0,
        reason: input.reason?.trim() || '',
        mood: input.mood?.trim() || '平静',
        createdAt: Date.now(),
      };
      const candidateTxs = [...data.txs, tx];
      // 校验 FIFO 可用仓位（超卖会抛错且不落盘！）
      const replayed = replayFifoLedger(candidateTxs);
      data.txs = replayed.txs;
      const cashDelta = tx.side === 'buy' ? -(price * qty + fee) : price * qty - fee;
      data.cash = Number((data.cash + cashDelta).toFixed(2));
      const pIdx = data.prices.findIndex((p) => p.symbol === symbol && p.day === date);
      const snap: PriceSnapshot = { symbol, day: date, price, source: 'manual' };
      if (pIdx >= 0) data.prices[pIdx] = snap;
      else data.prices.push(snap);
      save(data);
      return buildSnapshot(data, cachedQuotes);
    },

    deleteTrade(id: number): LedgerSnapshot {
      const data = load();
      const target = data.txs.find((t) => t.id === id);
      if (!target) return buildSnapshot(data, cachedQuotes);
      const nextTxs = data.txs.filter((t) => t.id !== id);
      const replayed = replayFifoLedger(nextTxs);
      const cashDelta = target.side === 'buy' ? target.price * target.qty + target.fee : -(target.price * target.qty - target.fee);
      data.txs = replayed.txs;
      data.cash = Number((data.cash + cashDelta).toFixed(2));
      save(data);
      return buildSnapshot(data, cachedQuotes);
    },

    setCash(cash: number): LedgerSnapshot {
      if (!Number.isFinite(cash) || cash < 0) throw new Error('现金余额必须是非负数');
      const data = load();
      data.cash = Number(cash.toFixed(2));
      save(data);
      return buildSnapshot(data, cachedQuotes);
    },

    importCsvHoldings(csv: string): LedgerSnapshot {
      const holdings = parseHoldingsCsv(csv);
      const data = load();
      const today = todayIso();
      for (const h of holdings) {
        if (h.shares <= 0 || h.cost <= 0) continue;
        data.txs.push({
          id: data.nextId++,
          symbol: h.symbol,
          name: h.name,
          side: 'buy',
          date: today,
          price: h.cost,
          qty: h.shares,
          fee: 0,
          pnl: 0,
          reason: 'CSV 期初持仓导入',
          mood: '有计划',
          createdAt: Date.now(),
        });
        data.prices.push({ symbol: h.symbol, day: today, price: h.cost, source: 'manual' });
      }
      data.txs = replayFifoLedger(data.txs).txs;
      save(data);
      return buildSnapshot(data, cachedQuotes);
    },

    /**
     * 只读外部持仓/交割单同步（供同花顺 MCP 适配器调用）：
     * - 用 externalId 去重，重复同步幂等不产生脏流水；
     * - 通过 openDelta = remoteQty - (localQty + netNewTrades) 自动补齐期初/差额，
     *   避免「账本为空却先同步到今日卖出单」触发 FIFO 超卖；
     * - 绝不覆盖用户已手写的复盘笔记、交易计划和情绪标签。
     */
    syncFromExternal(input: {
      sourceLabel: string;
      positions: Array<{ symbol: string; name: string; qty: number; cost: number; price?: number }>;
      trades?: Array<{
        externalId: string;
        symbol: string;
        name: string;
        side: TradeSide;
        date: string;
        price: number;
        qty: number;
        fee?: number;
        reason?: string;
      }>;
      cash?: number | null;
      reconcilePositions?: boolean;
    }): {
      snapshot: LedgerSnapshot;
      importedTrades: number;
      skippedTrades: number;
      adjustedPositions: number;
      cashUpdated: boolean;
      warnings: string[];
    } {
      const data = load();
      const today = todayIso();
      const warnings: string[] = [];
      const existingExtIds = new Set(data.txs.map((t) => t.externalId).filter(Boolean) as string[]);

      // 1. 当前本地每个标的的在手数量
      const curReplay = replayFifoLedger(data.txs);
      const localQtyMap = new Map<string, number>();
      for (const b of curReplay.batches) {
        if (b.remainQty > 0) localQtyMap.set(b.symbol, (localQtyMap.get(b.symbol) ?? 0) + b.remainQty);
      }

      // 2. 过滤未入账的外部成交单，并按日期 + 先买后卖排序
      const incomingTrades = (input.trades ?? []).map((t) => ({
        ...t,
        symbol: normalizeSymbol(t.symbol),
        date: t.date || today,
        fee: Math.max(0, Number(t.fee ?? 0) || 0),
      }));
      const newTrades = incomingTrades
        .filter((t) => t.qty > 0 && t.price > 0 && !existingExtIds.has(t.externalId))
        .sort((a, b) => {
          if (a.date !== b.date) return a.date < b.date ? -1 : 1;
          if (a.side !== b.side) return a.side === 'buy' ? -1 : 1;
          return 0;
        });
      const skippedTrades = incomingTrades.length - newTrades.length;

      const tradeDeltaMap = new Map<string, number>();
      const earliestTradeDate = new Map<string, string>();
      for (const t of newTrades) {
        tradeDeltaMap.set(t.symbol, (tradeDeltaMap.get(t.symbol) ?? 0) + (t.side === 'buy' ? t.qty : -t.qty));
        const prev = earliestTradeDate.get(t.symbol);
        if (!prev || t.date < prev) earliestTradeDate.set(t.symbol, t.date);
      }

      const normPositions = input.positions
        .map((p) => ({
          symbol: normalizeSymbol(p.symbol),
          name: p.name?.trim() || normalizeSymbol(p.symbol),
          qty: Math.max(0, Math.round(Number(p.qty) || 0)),
          cost: Math.max(0, Number(p.cost) || 0),
          price: Number(p.price) > 0 ? Number(p.price) : Math.max(0, Number(p.cost) || 0),
        }))
        .filter((p) => p.symbol);

      const reconcile = input.reconcilePositions !== false;
      let adjustedPositions = 0;
      const pendingSells: TradeTx[] = [];

      // 3. 若需要与远程持仓快照对账：先补正向期初差额，保证后续卖出单可被 FIFO 核销
      if (reconcile && normPositions.length > 0) {
        for (const p of normPositions) {
          const localQty = localQtyMap.get(p.symbol) ?? 0;
          const netTrades = tradeDeltaMap.get(p.symbol) ?? 0;
          const openDelta = p.qty - (localQty + netTrades);
          if (openDelta > 0) {
            const openDate = earliestTradeDate.has(p.symbol)
              ? shiftIsoDay(earliestTradeDate.get(p.symbol)!, -1)
              : today;
            const unitPrice = p.cost > 0 ? p.cost : p.price > 0 ? p.price : 1;
            data.txs.push({
              id: data.nextId++,
              symbol: p.symbol,
              name: p.name,
              side: 'buy',
              date: openDate,
              price: unitPrice,
              qty: openDelta,
              fee: 0,
              pnl: 0,
              reason: `${input.sourceLabel} 只读持仓对账`,
              mood: '平静',
              createdAt: Date.now(),
            });
            adjustedPositions += 1;
          } else if (openDelta < 0) {
            pendingSells.push({
              id: data.nextId++,
              symbol: p.symbol,
              name: p.name,
              side: 'sell',
              date: today,
              price: p.price > 0 ? p.price : p.cost > 0 ? p.cost : 1,
              qty: Math.abs(openDelta),
              fee: 0,
              pnl: 0,
              reason: `${input.sourceLabel} 持仓减量对账`,
              mood: '平静',
              createdAt: Date.now(),
            });
            adjustedPositions += 1;
          }
          if (p.price > 0) {
            const pIdx = data.prices.findIndex((x) => x.symbol === p.symbol && x.day === today);
            const snap: PriceSnapshot = { symbol: p.symbol, day: today, price: p.price, source: 'manual' };
            if (pIdx >= 0) data.prices[pIdx] = snap;
            else data.prices.push(snap);
          }
        }
      }

      // 4. 逐笔插入外部去重成交单（单笔异常跳过并记 warning，不毁整次同步）
      let importedTrades = 0;
      for (const t of newTrades) {
        const candidate: TradeTx = {
          id: data.nextId++,
          symbol: t.symbol,
          name: t.name?.trim() || t.symbol,
          side: t.side,
          date: t.date,
          price: t.price,
          qty: t.qty,
          fee: t.fee,
          pnl: 0,
          reason: t.reason?.trim() || `${input.sourceLabel} 成交同步`,
          mood: '平静',
          createdAt: Date.now(),
          externalId: t.externalId,
        };
        try {
          const checked = replayFifoLedger([...data.txs, candidate]);
          data.txs = checked.txs;
          importedTrades += 1;
          const pIdx = data.prices.findIndex((x) => x.symbol === t.symbol && x.day === t.date);
          if (pIdx < 0) data.prices.push({ symbol: t.symbol, day: t.date, price: t.price, source: 'manual' });
        } catch (err) {
          warnings.push(`跳过 ${t.name}(${t.symbol}) ${t.date} ${t.side === 'buy' ? '买入' : '卖出'}：${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 5. 应用减量对账单
      for (const sellAdj of pendingSells) {
        try {
          const checked = replayFifoLedger([...data.txs, sellAdj]);
          data.txs = checked.txs;
        } catch (err) {
          adjustedPositions = Math.max(0, adjustedPositions - 1);
          warnings.push(`减量对账 ${sellAdj.symbol} 跳过：${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // 6. 重放全量 FIFO 并同步外部可用现金
      data.txs = replayFifoLedger(data.txs).txs;
      let cashUpdated = false;
      if (typeof input.cash === 'number' && Number.isFinite(input.cash) && input.cash >= 0) {
        data.cash = Number(input.cash.toFixed(2));
        cashUpdated = true;
      }

      save(data);
      return {
        snapshot: buildSnapshot(data, cachedQuotes),
        importedTrades,
        skippedTrades,
        adjustedPositions,
        cashUpdated,
        warnings,
      };
    },

    saveReview(input: {
      day?: string;
      marketView: string;
      operations: string;
      positions: string;
      summary: string;
      satisfaction?: number;
      mood?: string;
      tags?: string[];
      symbols?: string[];
    }): LedgerSnapshot {
      const data = load();
      const day = input.day?.trim() || todayIso();
      const idx = data.reviews.findIndex((r) => r.day === day);
      const rec: TradeReview = {
        id: idx >= 0 ? data.reviews[idx].id : data.nextId++,
        day,
        marketView: input.marketView ?? '',
        operations: input.operations ?? '',
        positions: input.positions ?? '',
        summary: input.summary ?? '',
        satisfaction: Math.min(5, Math.max(1, Number(input.satisfaction ?? 3) || 3)),
        mood: input.mood?.trim() || '平静',
        tags: Array.isArray(input.tags) ? input.tags.filter(Boolean) : [],
        symbols: Array.isArray(input.symbols) ? input.symbols.filter(Boolean) : [],
        updatedAt: Date.now(),
      };
      if (idx >= 0) data.reviews[idx] = rec;
      else data.reviews.push(rec);
      save(data);
      return buildSnapshot(data, cachedQuotes);
    },

    savePlan(input: {
      symbol: string;
      name?: string;
      direction: TradeSide;
      triggerPrice: number;
      stopPrice: number;
      targetPosition?: number;
      reason: string;
      status?: PlanStatus;
    }): LedgerSnapshot {
      const data = load();
      const symbol = normalizeSymbol(input.symbol);
      data.plans.push({
        id: data.nextId++,
        symbol,
        name: input.name?.trim() || symbol,
        direction: input.direction,
        triggerPrice: Number(input.triggerPrice) || 0,
        stopPrice: Number(input.stopPrice) || 0,
        targetPosition: Math.min(100, Math.max(0, Number(input.targetPosition ?? 20) || 0)),
        reason: input.reason?.trim() || '',
        day: todayIso(),
        status: input.status ?? 'active',
        updatedAt: Date.now(),
      });
      save(data);
      return buildSnapshot(data, cachedQuotes);
    },

    updatePlanStatus(id: number, status: PlanStatus): LedgerSnapshot {
      const data = load();
      const plan = data.plans.find((p) => p.id === id);
      if (plan) {
        plan.status = status;
        plan.updatedAt = Date.now();
        save(data);
      }
      return buildSnapshot(data, cachedQuotes);
    },

    formatReviewText(day?: string): string {
      const data = load();
      const target = day ? data.reviews.find((r) => r.day === day) : [...data.reviews].sort((a, b) => (a.day < b.day ? 1 : -1))[0];
      if (!target) return '';
      const nameMap = new Map(data.txs.map((t) => [t.symbol, t.name]));
      return formatShareableReview(target, nameMap);
    },

    /** 一键填充鸿伴风格示例账本（便于空账本演示净值曲线、FIFO 与情绪归因） */
    seedSample(): LedgerSnapshot {
      const today = todayIso();
      const d = (offset: number) => shiftIsoDay(today, offset);
      const txs: TradeTx[] = [
        { id: 1, symbol: 'sh600519', name: '贵州茅台', side: 'buy', date: d(-10), price: 1460, qty: 20, fee: 12, pnl: 0, reason: '回踩年线分批建仓', mood: '有计划', createdAt: 1 },
        { id: 2, symbol: 'sz300750', name: '宁德时代', side: 'buy', date: d(-8), price: 215, qty: 100, fee: 10, pnl: 0, reason: '看涨情绪高涨直接追进去', mood: '贪婪', createdAt: 2 },
        { id: 3, symbol: 'sz300750', name: '宁德时代', side: 'sell', date: d(-6), price: 206, qty: 100, fee: 15, pnl: 0, reason: '跌破 5 日线慌张砍仓', mood: '贪婪', createdAt: 3 },
        { id: 4, symbol: 'sz000001', name: '平安银行', side: 'buy', date: d(-5), price: 11.4, qty: 2000, fee: 8, pnl: 0, reason: '高股息防守仓位', mood: '平静', createdAt: 4 },
        { id: 5, symbol: 'sh600519', name: '贵州茅台', side: 'sell', date: d(-3), price: 1510, qty: 10, fee: 10, pnl: 0, reason: '按预设止盈位减半仓', mood: '果断', createdAt: 5 },
        { id: 6, symbol: 'sz000001', name: '平安银行', side: 'sell', date: d(-1), price: 12.1, qty: 1000, fee: 8, pnl: 0, reason: '到达目标区间兑现一半', mood: '有计划', createdAt: 6 },
      ];
      const replayed = replayFifoLedger(txs);
      const data: PersistedLedger = {
        nextId: 20,
        cash: 86_520,
        txs: replayed.txs,
        reviews: [
          {
            id: 10,
            day: d(-6),
            marketView: '午后新能源板块冲高回落，跟风资金撤退快。',
            operations: '宁德时代追高后跌破均线止损，教训明显。',
            positions: '茅台底仓不动，避免情绪化频繁换手。',
            summary: '冲动追高几乎每次都挨打，以后盘中不临时加计划外的单。',
            satisfaction: 2,
            mood: '后悔',
            tags: ['追高', '情绪化'],
            symbols: ['sz300750'],
            updatedAt: Date.now() - 6 * DAY_MS,
          },
          {
            id: 11,
            day: d(-1),
            marketView: '指数缩量震荡，高股息与消费龙头承接更稳。',
            operations: '按计划止盈一半平安银行，留底仓观察。',
            positions: '目前现金比例充足，心态稳很多。',
            summary: '耐心等待，按计划执行，收益和睡眠质量一起变好。',
            satisfaction: 5,
            mood: '平静',
            tags: ['按计划', '轻仓'],
            symbols: ['sz000001', 'sh600519'],
            updatedAt: Date.now() - DAY_MS,
          },
        ],
        plans: [
          { id: 12, symbol: 'sh600519', name: '贵州茅台', direction: 'sell', triggerPrice: 1510, stopPrice: 1420, targetPosition: 20, reason: '到压力位减半锁定利润', day: d(-4), status: 'executed', updatedAt: Date.now() - 3 * DAY_MS },
          { id: 13, symbol: 'sz300750', name: '宁德时代', direction: 'buy', triggerPrice: 208, stopPrice: 198, targetPosition: 15, reason: '原计划等回踩 208 再买，实际 215 追高违约', day: d(-8), status: 'invalid', updatedAt: Date.now() - 8 * DAY_MS },
          { id: 14, symbol: 'sz000001', name: '平安银行', direction: 'buy', triggerPrice: 11.6, stopPrice: 11.0, targetPosition: 20, reason: '回踩支撑分两笔接回底仓', day: today, status: 'active', updatedAt: Date.now() },
        ],
        prices: [
          { symbol: 'sh600519', day: d(-10), price: 1460, source: 'manual' },
          { symbol: 'sh600519', day: d(-7), price: 1482, source: 'manual' },
          { symbol: 'sh600519', day: d(-3), price: 1510, source: 'manual' },
          { symbol: 'sh600519', day: today, price: 1513, source: 'manual' },
          { symbol: 'sz300750', day: d(-8), price: 215, source: 'manual' },
          { symbol: 'sz300750', day: d(-6), price: 206, source: 'manual' },
          { symbol: 'sz000001', day: d(-5), price: 11.4, source: 'manual' },
          { symbol: 'sz000001', day: d(-1), price: 12.1, source: 'manual' },
          { symbol: 'sz000001', day: today, price: 12.19, source: 'manual' },
        ],
      };
      save(data);
      return buildSnapshot(data, cachedQuotes, undefined, today);
    },
  };
}

export type TradingLedgerStore = ReturnType<typeof createTradingLedgerStore>;
