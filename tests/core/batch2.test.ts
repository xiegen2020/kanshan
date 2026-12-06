import iconv from 'iconv-lite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  STOCK_DISCLAIMER,
  createHoldingsStore,
  detectAnomalies,
  isTradingHours,
  normalizeSymbol,
  parseHoldingsCsv,
  parseTencentQuotes,
  reviewPortfolio,
  valuateHoldings,
} from '../../src/core/stock/portfolio.js';
import { createDreamStore, paintKanshanDream } from '../../src/core/dream/painter.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Stock module (#20-#22)', () => {
  it('normalizes A-share and HK symbols and parses CSV holdings', () => {
    expect(normalizeSymbol('600519')).toBe('sh600519');
    expect(normalizeSymbol('000001')).toBe('sz000001');
    expect(normalizeSymbol('00700')).toBe('hk00700');

    const rows = parseHoldingsCsv(`symbol,name,shares,cost\n600519,贵州茅台,100,1500\nsz300750,宁德时代,200,210`);
    expect(rows).toEqual([
      { symbol: 'sh600519', name: '贵州茅台', shares: 100, cost: 1500 },
      { symbol: 'sz300750', name: '宁德时代', shares: 200, cost: 210 },
    ]);
  });

  it('decodes GBK Tencent quote payload, detects anomalies, and reviews with disclaimer', async () => {
    const raw = 'v_sh600519="1~贵州茅台~600519~1560.00~1500.00~1505.00";v_sz000001="51~平安银行~000001~10.50~11.00~10.90";';
    const gbk = iconv.encode(raw, 'gbk');
    const quotes = parseTencentQuotes(gbk, 1000);
    expect(quotes).toHaveLength(2);
    expect(quotes[0]).toMatchObject({ symbol: 'sh600519', name: '贵州茅台', changePct: 4, direction: 'up' });
    expect(quotes[1]).toMatchObject({ symbol: 'sz000001', name: '平安银行', direction: 'down' });

    const anomalies = detectAnomalies(quotes, 3);
    expect(anomalies).toHaveLength(2);
    expect(anomalies[0].message).toContain('刘看山');

    const vals = valuateHoldings([{ symbol: 'sh600519', name: '贵州茅台', shares: 10, cost: 1500 }], quotes);
    expect(vals[0].pnl).toBe(600);
    const review = await reviewPortfolio(null, { holdings: vals });
    expect(review.disclaimer).toBe(STOCK_DISCLAIMER);
    expect(review.summary).toContain('贵州茅台');
  });

  it('checks Beijing trading hours and persists holdings store', () => {
    // 2026-12-07 Monday 10:00 Beijing = 02:00 UTC
    expect(isTradingHours(new Date('2026-12-07T02:00:00Z'))).toBe(true);
    // 2026-12-06 Sunday 10:00 Beijing
    expect(isTradingHours(new Date('2026-12-06T02:00:00Z'))).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'stock-'));
    tmpDirs.push(dir);
    const store = createHoldingsStore(join(dir, 'holdings.json'));
    store.upsert({ symbol: '600519', name: '贵州茅台', shares: 100, cost: 1500 });
    expect(store.list()).toHaveLength(1);
    store.remove('sh600519');
    expect(store.list()).toHaveLength(0);
  });
});

describe('Dream painter (#14)', () => {
  it('paints a surreal dream via seedream when API succeeds and falls back to watercolor SVG offline', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ b64_json: 'AAAA' }] }),
    });
    const painted = await paintKanshanDream({
      arkApiKey: 'key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(painted.source).toBe('seedream');
    expect(painted.imageDataUrl).toBe('data:image/png;base64,AAAA');
    expect(painted.caption).toContain('刘看山');

    const offline = await paintKanshanDream({});
    expect(offline.source).toBe('watercolor-svg');
    expect(offline.imageDataUrl).toContain('data:image/svg+xml;base64,');

    const dir = mkdtempSync(join(tmpdir(), 'dreams-'));
    tmpDirs.push(dir);
    const store = createDreamStore(join(dir, 'dreams.json'));
    store.add(offline);
    expect(store.list()).toHaveLength(1);
  });
});
