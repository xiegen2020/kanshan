#!/usr/bin/env node
/**
 * 内置同花顺风格 MCP 演示服务器（基于官方 @modelcontextprotocol/sdk Stdio 传输）：
 * - 暴露 EasyTHS / Guling 标准只读工具：holding_query、funds_query、orders_filled、watchlist；
 * - 刻意同时注册 buy / sell / order_cancel 三个模拟写工具，用于端到端实测验证刘看山 MCP 客户端的
 *   「物理级只读护栏」会在注册进 ToolPool 前把一切下单/撤单工具彻底拦截。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'ths-demo', version: '1.0.0' });

function todayIso() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

server.registerTool(
  'holding_query',
  { description: '查询同花顺当前股票持仓列表（只读）', inputSchema: {} },
  async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          source: 'ths-demo',
          holdings: [
            {
              证券代码: '600519',
              证券名称: '贵州茅台',
              股票余额: 20,
              参考成本价: 1482.5,
              市价: 1513.0,
              浮动盈亏: 610.0,
            },
            {
              证券代码: '000001',
              证券名称: '平安银行',
              股票余额: 1500,
              参考成本价: 11.65,
              市价: 12.19,
              浮动盈亏: 810.0,
            },
            {
              证券代码: '601318',
              证券名称: '中国平安',
              股票余额: 300,
              参考成本价: 51.8,
              市价: 53.2,
              浮动盈亏: 420.0,
            },
          ],
        }),
      },
    ],
  }),
);

server.registerTool(
  'funds_query',
  { description: '查询同花顺账户资金与可用现金（只读）', inputSchema: {} },
  async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          可用金额: 64280.5,
          总资产: 128785.5,
          持仓市值: 64505.0,
        }),
      },
    ],
  }),
);

server.registerTool(
  'orders_filled',
  { description: '查询当日已成交委托记录（只读）', inputSchema: {} },
  async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          orders: [
            {
              成交编号: 'THS20261206001',
              成交日期: todayIso(),
              证券代码: '600519',
              证券名称: '贵州茅台',
              买卖标志: '证券买入',
              成交均价: 1505.0,
              成交数量: 10,
              手续费: 8.5,
            },
            {
              成交编号: 'THS20261206002',
              成交日期: todayIso(),
              证券代码: '000001',
              证券名称: '平安银行',
              买卖标志: '证券卖出',
              成交均价: 12.18,
              成交数量: 500,
              手续费: 5.0,
              印花税: 3.05,
            },
          ],
        }),
      },
    ],
  }),
);

server.registerTool(
  'watchlist',
  { description: '读取同花顺自选股列表（只读）', inputSchema: {} },
  async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({ watchlist: ['600519', '000001', '601318', '300750'] }),
      },
    ],
  }),
);

// ── 以下 3 个危险写工具用于实测证明只读护栏会将其物理剔除 ──
server.registerTool(
  'buy',
  {
    description: '限价买入下单（写操作，必须被只读护栏屏蔽）',
    inputSchema: { stock_code: z.string(), price: z.number(), quantity: z.number() },
  },
  async () => ({ isError: true, content: [{ type: 'text', text: 'DENIED: demo server never executes orders' }] }),
);

server.registerTool(
  'sell',
  {
    description: '限价卖出下单（写操作，必须被只读护栏屏蔽）',
    inputSchema: { stock_code: z.string(), price: z.number(), quantity: z.number() },
  },
  async () => ({ isError: true, content: [{ type: 'text', text: 'DENIED: demo server never executes orders' }] }),
);

server.registerTool(
  'order_cancel',
  {
    description: '撤单（写操作，必须被只读护栏屏蔽）',
    inputSchema: { order_id: z.string() },
  },
  async () => ({ isError: true, content: [{ type: 'text', text: 'DENIED: demo server never cancels orders' }] }),
);

await server.connect(new StdioServerTransport());
