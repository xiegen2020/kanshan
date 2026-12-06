import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpManager, isBlockedWriteTool } from '../../../src/core/mcp/client.js';
import { createToolPool } from '../../../src/core/tools/pool.js';
import { createTradingLedgerStore } from '../../../src/core/stock/journalLedger.js';
import {
  buildThsPresets,
  detectThsToolMapping,
  parseMcpCash,
  parseMcpPositions,
  parseMcpTrades,
  presetToServerConfig,
  syncThsMcpToLedger,
} from '../../../src/core/stock/mcpSync.js';

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Tonghuashun (同花顺) read-only MCP sync & guardrail', () => {
  it('blocks every order/cancel write tool while preserving all read-only query tools', () => {
    for (const bad of ['buy', 'sell', 'cancel', 'order_cancel', 'rh_trade_buy', 'rh_trade_sell', 'reverse_repo_buy', 'confirm_external_cancel']) {
      expect(isBlockedWriteTool(bad), bad).toBe(true);
    }
    for (const safe of ['holding_query', 'funds_query', 'order_query', 'orders_filled', 'orders_active', 'position', 'balance', 'settlement', 'watchlist', 'rh_trade_positions', 'rh_trade_account']) {
      expect(isBlockedWriteTool(safe), safe).toBe(false);
    }
  });

  it('parses bilingual Chinese/English positions, cash, trades, and Markdown tables cleanly', () => {
    const pos = parseMcpPositions([
      { 证券代码: '600519', 证券名称: '贵州茅台', 股票余额: '20', 参考成本价: '1480.5', 市价: '1513' },
      { stock_code: '000001', stock_name: '平安银行', current_amount: 1000, cost_price: 11.4, last_price: 12.19 },
    ]);
    expect(pos).toHaveLength(2);
    expect(pos[0]).toMatchObject({ symbol: 'sh600519', name: '贵州茅台', qty: 20, cost: 1480.5, price: 1513 });
    expect(pos[1]).toMatchObject({ symbol: 'sz000001', name: '平安银行', qty: 1000, cost: 11.4, price: 12.19 });

    const mdPos = parseMcpPositions(`
| 证券代码 | 证券名称 | 持仓数量 | 成本价 | 当前价 |
| --- | --- | --- | --- | --- |
| 601318 | 中国平安 | 300 | 51.8 | 53.2 |
`);
    expect(mdPos).toEqual([{ symbol: 'sh601318', name: '中国平安', qty: 300, cost: 51.8, price: 53.2 }]);

    expect(parseMcpCash({ 可用金额: '64,280.50 元' })).toBe(64280.5);
    expect(parseMcpCash({ data: { available_cash: 12345.67 } })).toBe(12345.67);

    const trades = parseMcpTrades(
      {
        orders: [
          { 成交编号: 'D001', 成交日期: '20261206', 证券代码: '000001', 证券名称: '平安银行', 买卖标志: '证券卖出', 成交均价: 12.18, 成交数量: 500, 手续费: 5, 印花税: 3.05 },
        ],
      },
      'guling',
    );
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({
      externalId: 'guling:D001',
      symbol: 'sz000001',
      side: 'sell',
      date: '2026-12-06',
      price: 12.18,
      qty: 500,
      fee: 8.05,
    });

    const mapped = detectThsToolMapping([
      { name: 'rh_trade_positions', description: '' },
      { name: 'rh_trade_account', description: '' },
      { name: 'orders_filled', description: '' },
    ]);
    expect(mapped).toMatchObject({
      positionTool: 'rh_trade_positions',
      balanceTool: 'rh_trade_account',
      filledOrdersTool: 'orders_filled',
    });
  });

  it('connects to real stdio ths-demo MCP, physically blocks buy/sell/order_cancel, previews diff, applies FIFO sync idempotently', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ths-mcp-sync-'));
    tmpDirs.push(dir);
    const pool = createToolPool();
    const mcp = createMcpManager({ configPath: join(dir, 'mcp.json'), pool });
    const ledger = createTradingLedgerStore(join(dir, 'ledger.json'));

    // 先写一篇用户手工复盘，确认同步不会覆盖复盘与情绪记录
    ledger.saveReview({
      day: '2026-12-05',
      marketView: '震荡',
      operations: '不动',
      positions: '防守',
      summary: '手写复盘必须保留',
      satisfaction: 5,
      mood: '平静',
      tags: ['按计划'],
    });

    const presets = buildThsPresets(process.cwd(), process.execPath);
    const demoPreset = presets.find((p) => p.id === 'ths-demo')!;
    const cfg = presetToServerConfig(demoPreset);
    mcp.upsertConfig(cfg);

    try {
      const reg = await mcp.enableServer(cfg.name);
      // 验证物理只读护栏：3 个写工具全部被剔除，绝不进入 ToolPool
      expect(reg.blocked).toEqual(expect.arrayContaining(['buy', 'sell', 'order_cancel']));
      expect(pool.active().map((t) => t.name)).not.toContain('mcp__ths_demo__buy');
      expect(pool.active().map((t) => t.name)).not.toContain('mcp__ths_demo__sell');
      expect(pool.active().map((t) => t.name)).not.toContain('mcp__ths_demo__order_cancel');
      expect(pool.active().map((t) => t.name)).toContain('mcp__ths_demo__holding_query');

      // 直接 callServerTool 尝试调用被拦截的 buy 也会被物理拒绝
      await expect(mcp.callServerTool(cfg.name, 'buy', { stock_code: '600519', price: 1500, quantity: 100 })).rejects.toThrow(
        /只读护栏已拦截/,
      );

      // Step 1: 预览差异（不改本地账本）
      const previewRes = await syncThsMcpToLedger({
        serverName: cfg.name,
        rawTools: mcp.listServerRawTools(cfg.name),
        blockedWriteTools: mcp.getBlockedTools(cfg.name),
        callTool: (tool, args) => mcp.callServerTool(cfg.name, tool, args),
        ledger,
        apply: false,
      });
      expect(previewRes.applied).toBe(false);
      expect(previewRes.preview.positions).toHaveLength(3);
      expect(previewRes.preview.cash).toBe(64280.5);
      expect(previewRes.preview.newTradesCount).toBe(2);
      expect(previewRes.preview.blockedWriteTools).toEqual(expect.arrayContaining(['buy', 'sell', 'order_cancel']));
      expect(previewRes.snapshot.positions).toHaveLength(0);

      // Step 2: 确认只读落账（含当日卖出单也不会 FIFO 超卖，最终持仓与同花顺逐股精准一致）
      const applied = await syncThsMcpToLedger({
        serverName: cfg.name,
        rawTools: mcp.listServerRawTools(cfg.name),
        blockedWriteTools: mcp.getBlockedTools(cfg.name),
        callTool: (tool, args) => mcp.callServerTool(cfg.name, tool, args),
        ledger,
        apply: true,
      });
      expect(applied.applied).toBe(true);
      expect(applied.importedTrades).toBe(2);
      expect(applied.cashUpdated).toBe(true);
      expect(applied.snapshot.summary.totalCash).toBe(64280.5);
      expect(applied.snapshot.positions.find((p) => p.symbol === 'sh600519')?.qty).toBe(20);
      expect(applied.snapshot.positions.find((p) => p.symbol === 'sz000001')?.qty).toBe(1500);
      expect(applied.snapshot.positions.find((p) => p.symbol === 'sh601318')?.qty).toBe(300);
      // 确认手写复盘完好无损
      expect(applied.snapshot.reviews[0].summary).toBe('手写复盘必须保留');

      // Step 3: 再次同步必须严格幂等（0 新增成交、0 持仓差额）
      const second = await syncThsMcpToLedger({
        serverName: cfg.name,
        rawTools: mcp.listServerRawTools(cfg.name),
        blockedWriteTools: mcp.getBlockedTools(cfg.name),
        callTool: (tool, args) => mcp.callServerTool(cfg.name, tool, args),
        ledger,
        apply: true,
      });
      expect(second.importedTrades).toBe(0);
      expect(second.skippedTrades).toBe(2);
      expect(second.adjustedPositions).toBe(0);
      expect(second.preview.diffs.every((d) => d.action === 'match')).toBe(true);
    } finally {
      await mcp.closeAll();
    }
  });
});
