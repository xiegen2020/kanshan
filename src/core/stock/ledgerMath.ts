import type { LedgerAttribution, LedgerCurvePoint, PriceSnapshot, TradeBatch, TradeReview, TradeTx } from './journalLedger.js';

const DAY_MS = 86_400_000;

export function todayIso(now = Date.now()): string {
  const d = new Date(now);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function shiftIsoDay(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function daysBetweenIso(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  return Math.max(0, Math.round((new Date(y2, m2 - 1, d2).getTime() - new Date(y1, m1 - 1, d1).getTime()) / DAY_MS));
}

export interface ReplayOutput {
  batches: TradeBatch[];
  txs: TradeTx[];
  avgHoldDays: number;
}

/**
 * 严谨 FIFO 重放（对齐 hongbeifupan/calc/Fifo.ts + Ledger.ts）：
 * - 按 (date, id) 升序重放全部买卖流水
 * - 买入生成新批次（含手续费摊入单位成本）
 * - 卖出从当日及之前尚有余量的最早批次依次核销，超卖直接抛错拒绝，绝不出现负余量
 */
export function replayFifoLedger(rawTxs: TradeTx[]): ReplayOutput {
  const sorted = rawTxs
    .map((t) => ({ ...t }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));

  const batches: TradeBatch[] = [];
  let holdWeightedDays = 0;
  let holdTotalQty = 0;

  for (const tx of sorted) {
    if (tx.side === 'buy') {
      const unitCost = tx.qty > 0 ? (tx.qty * tx.price + tx.fee) / tx.qty : tx.price;
      batches.push({
        id: batches.length + 1,
        txId: tx.id,
        symbol: tx.symbol,
        qty: tx.qty,
        remainQty: tx.qty,
        cost: unitCost,
        openDate: tx.date,
      });
      tx.pnl = 0;
    } else {
      let need = tx.qty;
      const tol = Number.EPSILON * Math.abs(tx.qty) * 8;
      let grossPnl = 0;
      const pool = batches.filter((b) => b.symbol === tx.symbol && b.remainQty > 0 && b.openDate <= tx.date);
      for (const b of pool) {
        if (need <= tol) break;
        const take = Math.min(need, b.remainQty);
        grossPnl += take * (tx.price - b.cost);
        holdWeightedDays += daysBetweenIso(b.openDate, tx.date) * take;
        holdTotalQty += take;
        b.remainQty -= take;
        if (Math.abs(b.remainQty) <= Number.EPSILON * Math.abs(b.qty) * 8) b.remainQty = 0;
        need -= take;
      }
      if (need > tol) {
        throw new Error(`${tx.date} 卖出 ${tx.name || tx.symbol} 超出当日可用持仓（缺口 ${need} 股），本次操作未生效`);
      }
      tx.pnl = Number((grossPnl - tx.fee).toFixed(2));
    }
  }

  return {
    batches,
    txs: sorted,
    avgHoldDays: holdTotalQty > 0 ? Number((holdWeightedDays / holdTotalQty).toFixed(1)) : 0,
  };
}

/** 盈亏归因（对齐 Stats.attribute）：按「当时情绪」和「当天复盘行为标签」拆解，最亏排最前 */
export function computeAttributions(txs: TradeTx[], reviews: TradeReview[]): LedgerAttribution[] {
  const index = new Map<string, LedgerAttribution>();
  const dayTags = new Map<string, string[]>();
  for (const r of reviews) {
    if (r.tags.length) dayTags.set(r.day, r.tags);
  }

  const bump = (key: string, kind: 'mood' | 'tag', pnl: number) => {
    const id = `${kind}|${key}`;
    let a = index.get(id);
    if (!a) {
      a = { key, kind, count: 0, realized: 0, wins: 0, winRate: 0 };
      index.set(id, a);
    }
    a.count += 1;
    a.realized = Number((a.realized + pnl).toFixed(2));
    if (pnl >= 0) a.wins += 1;
    a.winRate = a.count > 0 ? Number((a.wins / a.count).toFixed(4)) : 0;
  };

  for (const t of txs) {
    if (t.side !== 'sell') continue;
    if (t.mood.trim()) bump(t.mood.trim(), 'mood', t.pnl);
    const tags = dayTags.get(t.date);
    if (tags) {
      for (const tag of tags) bump(tag, 'tag', t.pnl);
    }
  }

  return [...index.values()].sort((a, b) => a.realized - b.realized);
}

/** 日历热力（0~3 档：按四段复盘完整度分档） */
export function computeReviewHeat(reviews: TradeReview[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of reviews) {
    const filled =
      (r.marketView.trim() ? 1 : 0) +
      (r.operations.trim() ? 1 : 0) +
      (r.positions.trim() ? 1 : 0) +
      (r.summary.trim() ? 1 : 0);
    out[r.day] = filled === 4 ? 3 : filled >= 2 ? 2 : filled === 1 ? 1 : 0;
  }
  return out;
}

/** 14 日总资产净值曲线（持仓市值 + 现金倒推，与占比同源） */
export function computeEquityCurve(
  txs: TradeTx[],
  prices: PriceSnapshot[],
  cashNow: number,
  today: string,
  spanDays = 14,
): LedgerCurvePoint[] {
  if (!txs.length && cashNow <= 0) return [];
  const sortedPrices = [...prices].sort((a, b) => (a.day < b.day ? -1 : 1));
  const sortedTxs = [...txs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const points: LedgerCurvePoint[] = [];

  for (let offset = spanDays - 1; offset >= 0; offset--) {
    const day = shiftIsoDay(today, -offset);
    const lastPrice = new Map<string, number>();
    for (const p of sortedPrices) {
      if (p.day <= day && p.price > 0) lastPrice.set(p.symbol, p.price);
    }
    const dayTxs = sortedTxs.filter((t) => t.date <= day);
    let marketValue = 0;
    if (dayTxs.length) {
      try {
        const replayed = replayFifoLedger(dayTxs);
        for (const b of replayed.batches) {
          if (b.remainQty > 0) {
            marketValue += b.remainQty * (lastPrice.get(b.symbol) ?? b.cost);
          }
        }
      } catch {
        // Ignore broken partial prefix
      }
    }
    // 倒推当日现金：减掉当日之后产生的现金变动（买为负、卖为正）
    let dayCash = cashNow;
    for (const t of sortedTxs) {
      if (t.date > day) {
        const delta = t.side === 'buy' ? -(t.price * t.qty + t.fee) : t.price * t.qty - t.fee;
        dayCash -= delta;
      }
    }
    points.push({ day, value: Number((marketValue + dayCash).toFixed(2)) });
  }
  return points;
}

