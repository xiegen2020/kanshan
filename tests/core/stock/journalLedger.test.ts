import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeAttributions,
  computeEquityCurve,
  createTradingLedgerStore,
  formatShareableReview,
  replayFifoLedger,
  reviewTradingLedgerWithLlm,
  type TradeTx,
} from '../../../src/core/stock/journalLedger.js';
import { STOCK_DISCLAIMER } from '../../../src/core/stock/portfolio.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('hongbeifupan-inspired FIFO trading ledger', () => {
  it('consumes batches in FIFO order across same-day & multi-day buys and rejects overselling', () => {
    const txs: TradeTx[] = [
      { id: 1, symbol: 'sh600519', name: '贵州茅台', side: 'buy', date: '2026-12-01', price: 100, qty: 10, fee: 0, pnl: 0, reason: '', mood: '有计划', createdAt: 1 },
      { id: 2, symbol: 'sh600519', name: '贵州茅台', side: 'buy', date: '2026-12-01', price: 120, qty: 10, fee: 0, pnl: 0, reason: '', mood: '平静', createdAt: 2 },
      { id: 3, symbol: 'sh600519', name: '贵州茅台', side: 'sell', date: '2026-12-05', price: 130, qty: 15, fee: 5, pnl: 0, reason: '', mood: '果断', createdAt: 3 },
    ];
    const replayed = replayFifoLedger(txs);
    // 10 * (130 - 100) + 5 * (130 - 120) - 5 = 300 + 50 - 5 = 345
    expect(replayed.txs[2].pnl).toBe(345);
    expect(replayed.batches[0].remainQty).toBe(0);
    expect(replayed.batches[1].remainQty).toBe(5);
    expect(replayed.avgHoldDays).toBe(4);

    // Oversell throws and refuses negative remainQty
    expect(() =>
      replayFifoLedger([
        ...txs,
        { id: 4, symbol: 'sh600519', name: '贵州茅台', side: 'sell', date: '2026-12-06', price: 130, qty: 6, fee: 0, pnl: 0, reason: '', mood: '贪婪', createdAt: 4 },
      ]),
    ).toThrow(/超出当日可用持仓/);
  });

  it('ranks mood and behavior-tag attributions from worst loss to best profit', () => {
    const txs: TradeTx[] = [
      { id: 1, symbol: 'sz300750', name: '宁德', side: 'sell', date: '2026-12-01', price: 200, qty: 10, fee: 0, pnl: -500, reason: '', mood: '贪婪', createdAt: 1 },
      { id: 2, symbol: 'sh600519', name: '茅台', side: 'sell', date: '2026-12-02', price: 1500, qty: 10, fee: 0, pnl: 800, reason: '', mood: '果断', createdAt: 2 },
    ];
    const reviews = [
      { id: 1, day: '2026-12-01', marketView: '弱', operations: '追高', positions: '', summary: '教训', satisfaction: 2, mood: '后悔', tags: ['追高'], symbols: ['sz300750'], updatedAt: 1 },
      { id: 2, day: '2026-12-02', marketView: '稳', operations: '止盈', positions: '', summary: '稳', satisfaction: 5, mood: '平静', tags: ['按计划'], symbols: ['sh600519'], updatedAt: 2 },
    ];
    const attrs = computeAttributions(txs, reviews);
    expect(attrs[0]).toMatchObject({ key: '贪婪', kind: 'mood', realized: -500, winRate: 0 });
    expect(attrs[1]).toMatchObject({ key: '追高', kind: 'tag', realized: -500, winRate: 0 });
    expect(attrs[attrs.length - 1].realized).toBe(800);
  });

  it('seeds sample ledger, builds 14-day curve, formats shareable review without exposing account cash, and produces compliant review', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
    tmpDirs.push(dir);
    const store = createTradingLedgerStore(join(dir, 'ledger.json'));
    const snap = store.seedSample();

    expect(snap.positions.length).toBe(2);
    expect(snap.summary.closedCount).toBe(3);
    expect(snap.summary.winRate).toBeCloseTo(2 / 3, 2);
    expect(snap.summary.planExecuteRate).toBeCloseTo(1 / 3, 2);
    expect(snap.summary.disciplineBreaks).toBe(1);
    expect(snap.attributions[0].realized).toBeLessThan(0);
    expect(snap.curve).toHaveLength(14);
    expect(Object.values(snap.heat)).toContain(3);

    const share = store.formatReviewText();
    expect(share).toContain('交易复盘');
    expect(share).not.toContain('86520');
    expect(share).not.toContain('86,520');

    const curve = computeEquityCurve(snap.txs, [], 10_000, '2026-12-06', 7);
    expect(curve).toHaveLength(7);

    const formatted = formatShareableReview(snap.reviews[0], new Map([['sh600519', '贵州茅台']]));
    expect(formatted).toContain('贵州茅台（sh600519）');

    const review = await reviewTradingLedgerWithLlm(null, snap, '稳健');
    expect(review.disclaimer).toBe(STOCK_DISCLAIMER);
    expect(review.summary).toContain('刘看山');
  });
});
