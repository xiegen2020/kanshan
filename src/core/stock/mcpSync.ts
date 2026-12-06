/**
 * 同花顺只读 MCP 同步适配器：
 * - 统一兼容 EasyTHS (xiadan.exe)、Guling 股灵、RHTHS、同花顺网页模拟盘及官方「扶摇」行情 HTTP MCP；
 * - 物理只读：只发现并调用查询类工具（holding_query/position、funds_query/balance、orders_filled/settlement、watchlist），
 *   绝不调用任何买入/卖出/撤单写操作；
 * - 兼容中英文字段名、数组/包装对象/Markdown 表格，支持「预览差异 → 确认只读落账」两步闭环。
 */
import { join } from 'node:path';
import type { McpServerConfig, McpToolInfo } from '../mcp/client.js';
import { normalizeSymbol } from './portfolio.js';
import { todayIso, type LedgerSnapshot, type TradeSide, type TradingLedgerStore } from './journalLedger.js';

export type ThsPresetId = 'ths-easyths' | 'ths-guling' | 'ths-moni' | 'ths-fuyao' | 'ths-demo';

export interface ThsMcpPreset {
  id: ThsPresetId;
  label: string;
  badge: string;
  description: string;
  setupHint: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  supportsPositions: boolean;
  supportsTrades: boolean;
  readOnly: true;
}

export interface DetectedThsTools {
  positionTool?: string;
  balanceTool?: string;
  filledOrdersTool?: string;
  settlementTool?: string;
  watchlistTool?: string;
}

export interface NormalizedMcpPosition {
  symbol: string;
  name: string;
  qty: number;
  cost: number;
  price?: number;
  marketValue?: number;
  floatPnl?: number;
}

export interface NormalizedMcpTrade {
  externalId: string;
  symbol: string;
  name: string;
  side: TradeSide;
  date: string;
  price: number;
  qty: number;
  fee: number;
  reason?: string;
}

export interface ThsPositionDiff {
  symbol: string;
  name: string;
  localQty: number;
  remoteQty: number;
  deltaQty: number;
  remoteCost: number;
  remotePrice: number;
  action: 'add' | 'adjust' | 'reduce' | 'match';
}

export interface ThsSyncPreview {
  serverName: string;
  sourceLabel: string;
  detectedTools: DetectedThsTools;
  blockedWriteTools: string[];
  positions: NormalizedMcpPosition[];
  trades: NormalizedMcpTrade[];
  newTradesCount: number;
  duplicateTradesCount: number;
  watchlist: string[];
  cash: number | null;
  localCash: number;
  diffs: ThsPositionDiff[];
  warnings: string[];
  syncedAt: number;
}

export interface ThsSyncResult {
  preview: ThsSyncPreview;
  applied: boolean;
  importedTrades: number;
  skippedTrades: number;
  adjustedPositions: number;
  cashUpdated: boolean;
  snapshot: LedgerSnapshot;
}

export function buildThsPresets(rootDir: string, nodeExecPath = process.execPath): ThsMcpPreset[] {
  return [
    {
      id: 'ths-demo',
      label: '内置同花顺演示 MCP',
      badge: '零依赖体验',
      description: '本地内置模拟同花顺客户端响应（含持仓/资金/当日成交，并自带 decoy 买卖撤单工具用于现场验证只读护栏）。',
      setupHint: '无需打开同花顺客户端，点击「连接并校验」即可完整体验只读拦截与一键对账。',
      transport: 'stdio',
      command: nodeExecPath,
      args: [join(rootDir, 'scripts', 'mcp-ths-demo.mjs')],
      supportsPositions: true,
      supportsTrades: true,
      readOnly: true,
    },
    {
      id: 'ths-easyths',
      label: 'EasyTHS（同花顺 xiadan.exe）',
      badge: '本机实盘/模拟',
      description: '开源 noimank/easyths，通过 PyWinAuto 只读查询本机已登录的同花顺独立委托客户端持仓与资金。',
      setupHint: '先在 Windows 打开并登录同花顺独立委托客户端 xiadan.exe；本机已检测到 uvx 可直接启动。',
      transport: 'stdio',
      command: 'uvx',
      args: ['easyths[server]'],
      supportsPositions: true,
      supportsTrades: false,
      readOnly: true,
    },
    {
      id: 'ths-guling',
      label: 'Guling 股灵（含交割单）',
      badge: '支持 FIFO 成交',
      description: '开源 guling-trader 桥接 xiadan.exe，除持仓与资金外还支持当日成交（orders_filled）与历史交割单（settlement）。',
      setupHint: '启动本地 guling-trader MCP 网关后填入地址（如 http://127.0.0.1:8765/mcp），买卖撤单工具将被自动屏蔽。',
      transport: 'http',
      url: 'http://127.0.0.1:8765/mcp',
      supportsPositions: true,
      supportsTrades: true,
      readOnly: true,
    },
    {
      id: 'ths-moni',
      label: '同花顺网页模拟盘 MCP',
      badge: '安全演示盘',
      description: '接管 Chrome 9222 调试口中的同花顺网页模拟炒股（如 ai_ths_moni_trading_mcp），不碰真实资金。',
      setupHint: '填好本地 ai_ths_moni_trading_mcp 的 Python 路径与入口脚本后连接。',
      transport: 'stdio',
      command: 'python',
      args: ['-m', 'server'],
      supportsPositions: true,
      supportsTrades: true,
      readOnly: true,
    },
    {
      id: 'ths-fuyao',
      label: '同花顺官方「扶摇」行情 MCP',
      badge: '官方 HTTP 数据',
      description: '同花顺官方 Financial-API（fuyao.aicubes.cn），提供 A 股行情、财务报表、板块与资讯，供刘看山复盘补充基本面。',
      setupHint: '前往 fuyao.aicubes.cn/admin 申请 API Key 填入 X-api-key（不含个人账户持仓，可与持仓 MCP 并存）。',
      transport: 'http',
      url: 'https://fuyao.aicubes.cn/mcp/a-share',
      headers: { 'X-api-key': '' },
      supportsPositions: false,
      supportsTrades: false,
      readOnly: true,
    },
  ];
}

export function presetToServerConfig(
  preset: ThsMcpPreset,
  overrides?: {
    name?: string;
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
  },
): McpServerConfig {
  const name = overrides?.name?.trim() || preset.id;
  if (preset.transport === 'stdio') {
    const baseEnv: Record<string, string> = { ...(overrides?.env ?? {}) };
    // Electron 环境下以 process.execPath 跑本地 Node 脚本时必须传 ELECTRON_RUN_AS_NODE=1
    if (preset.id === 'ths-demo' && !baseEnv.ELECTRON_RUN_AS_NODE) {
      baseEnv.ELECTRON_RUN_AS_NODE = '1';
    }
    return {
      name,
      transport: 'stdio',
      enabled: true,
      command: overrides?.command?.trim() || preset.command,
      args: overrides?.args?.length ? overrides.args : preset.args,
      ...(Object.keys(baseEnv).length ? { env: baseEnv } : {}),
      readOnly: true,
    };
  }
  const mergedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...(preset.headers ?? {}), ...(overrides?.headers ?? {}) })) {
    if (v.trim()) mergedHeaders[k] = v.trim();
  }
  return {
    name,
    transport: 'http',
    enabled: true,
    url: overrides?.url?.trim() || preset.url,
    ...(Object.keys(mergedHeaders).length ? { headers: mergedHeaders } : {}),
    readOnly: true,
  };
}

/** 自动识别 EasyTHS / Guling / RHTHS / 网页模拟盘 的标准只读工具名 */
export function detectThsToolMapping(tools: Array<Pick<McpToolInfo, 'name' | 'description'>>): DetectedThsTools {
  const pick = (patterns: RegExp[]): string | undefined => {
    for (const pat of patterns) {
      const hit = tools.find((t) => pat.test(t.name));
      if (hit) return hit.name;
    }
    return undefined;
  };

  return {
    positionTool: pick([
      /^holding_query$/i,
      /^positions?$/i,
      /^get_positions?$/i,
      /^rh_trade_positions$/i,
      /holding|position/i,
    ]),
    balanceTool: pick([
      /^funds_query$/i,
      /^balance$/i,
      /^get_balance$/i,
      /^rh_trade_account$/i,
      /funds|balance|account|asset/i,
    ]),
    filledOrdersTool: pick([
      /^orders_filled$/i,
      /^filled_orders$/i,
      /^today_trades$/i,
      /^get_trades$/i,
      /filled|trade_history|deal/i,
    ]),
    settlementTool: pick([/^settlement$/i, /settlement|delivery/i]),
    watchlistTool: pick([/^watchlist$/i, /watchlist|favorite|self_select/i]),
  };
}

function toNum(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string') {
    const cleaned = v.replace(/[¥￥,%元股手\s]/g, '').trim();
    if (!cleaned || cleaned === '-' || cleaned === '--') return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function pickField(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (k in obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  const lowerEntries = Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v] as const);
  for (const k of keys) {
    const lk = k.toLowerCase();
    const hit = lowerEntries.find(([ek]) => ek === lk);
    if (hit && hit[1] !== undefined && hit[1] !== null && hit[1] !== '') return hit[1];
  }
  return undefined;
}

function parseMarkdownTable(text: string): Record<string, string>[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.includes('|'));
  if (lines.length < 3) return [];
  const splitRow = (line: string) =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  const headers = splitRow(lines[0]);
  if (!/^[-:\s|]+$/.test(lines[1])) return [];
  const rows: Record<string, string>[] = [];
  for (const line of lines.slice(2)) {
    const cols = splitRow(line);
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => {
      if (h) rec[h] = cols[i] ?? '';
    });
    rows.push(rec);
  }
  return rows;
}

function extractRecords(raw: unknown): Record<string, unknown>[] {
  if (raw == null) return [];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      return extractRecords(JSON.parse(trimmed));
    } catch {
      return parseMarkdownTable(trimmed);
    }
  }
  if (Array.isArray(raw)) {
    return raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item));
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of ['positions', 'holdings', 'data', 'items', 'rows', 'list', 'orders', 'trades', 'records', 'result']) {
      if (key in obj) {
        const nested = extractRecords(obj[key]);
        if (nested.length) return nested;
      }
    }
    return [obj];
  }
  return [];
}

/** 兼容 EasyTHS / Guling / RHTHS / 模拟盘 的中英文字段持仓解析 */
export function parseMcpPositions(raw: unknown): NormalizedMcpPosition[] {
  const records = extractRecords(raw);
  const out: NormalizedMcpPosition[] = [];
  for (const r of records) {
    const rawCode = pickField(r, ['symbol', 'stock_code', 'code', 'sec_code', '证券代码', '股票代码', '代码']);
    if (!rawCode) continue;
    const codeStr = String(rawCode).trim();
    if (!/\d{5,6}/.test(codeStr)) continue;
    const symbol = normalizeSymbol(codeStr);
    const rawName = pickField(r, ['name', 'stock_name', 'sec_name', '证券名称', '股票名称', '名称']);
    const qty = toNum(
      pickField(r, [
        'qty',
        'quantity',
        'current_amount',
        'shares',
        'volume',
        'position',
        '股票余额',
        '当前持仓',
        '持仓数量',
        '实际数量',
        '股份余额',
        '数量',
      ]),
    );
    const cost = toNum(
      pickField(r, ['cost', 'cost_price', 'avg_cost', 'buy_price', '成本价', '参考成本价', '持仓成本', '摊薄成本价']),
    );
    const price = toNum(pickField(r, ['price', 'last_price', 'current_price', 'market_price', '市价', '当前价', '最新价', '现价']));
    const marketValue = toNum(pickField(r, ['market_value', 'market', '市值', '最新市值']));
    const floatPnl = toNum(pickField(r, ['float_pnl', 'pnl', 'profit', '盈亏', '浮动盈亏', '参考盈亏']));
    if (!Number.isFinite(qty) || qty <= 0) continue;

    out.push({
      symbol,
      name: rawName ? String(rawName).trim() : symbol,
      qty: Math.round(qty),
      cost: Number.isFinite(cost) && cost > 0 ? cost : Number.isFinite(price) && price > 0 ? price : 0,
      ...(Number.isFinite(price) && price > 0 ? { price } : {}),
      ...(Number.isFinite(marketValue) ? { marketValue } : {}),
      ...(Number.isFinite(floatPnl) ? { floatPnl } : {}),
    });
  }
  return out;
}

/** 解析账户可用现金余额 */
export function parseMcpCash(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      return parseMcpCash(JSON.parse(trimmed));
    } catch {
      const m = trimmed.match(/(?:可用金额|可用资金|现金余额|available[_\s]?cash|available|cash)\s*[:：=]\s*([0-9,.]+)/i);
      if (m) {
        const n = toNum(m[1]);
        if (Number.isFinite(n) && n >= 0) return n;
      }
      const rows = parseMarkdownTable(trimmed);
      if (rows.length) return parseMcpCash(rows[0]);
      return null;
    }
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const v = parseMcpCash(item);
      if (v !== null) return v;
    }
    return null;
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const direct = toNum(
      pickField(obj, [
        'available_cash',
        'available',
        'cash',
        'enable_balance',
        'available_balance',
        '可用金额',
        '可用资金',
        '现金余额',
        '资金余额',
      ]),
    );
    if (Number.isFinite(direct) && direct >= 0) return direct;
    for (const key of ['data', 'balance', 'funds', 'account', 'result']) {
      if (key in obj) {
        const nested = parseMcpCash(obj[key]);
        if (nested !== null) return nested;
      }
    }
  }
  return null;
}

function normalizeIsoDate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}\/\d{1,2}\/\d{1,2}/.test(s)) {
    const [y, m, d] = s.split(/[\/\s]/);
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return todayIso();
}

function normalizeTradeSide(raw: unknown): TradeSide | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/sell|卖出|证券卖出|卖|s\b/.test(s)) return 'sell';
  if (/buy|买入|证券买入|买|b\b/.test(s)) return 'buy';
  return null;
}

/** 解析当日已成交 / 历史交割单（orders_filled / settlement） */
export function parseMcpTrades(raw: unknown, serverName: string): NormalizedMcpTrade[] {
  const records = extractRecords(raw);
  const out: NormalizedMcpTrade[] = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const rawCode = pickField(r, ['symbol', 'stock_code', 'code', '证券代码', '股票代码', '代码']);
    if (!rawCode || !/\d{5,6}/.test(String(rawCode))) continue;
    const side = normalizeTradeSide(pickField(r, ['side', 'direction', 'action', 'op', '操作', '买卖标志', '业务名称', '方向']));
    if (!side) continue;
    const price = toNum(pickField(r, ['price', 'filled_price', 'deal_price', 'avg_price', '成交均价', '成交价格', '价格']));
    const qty = toNum(pickField(r, ['qty', 'quantity', 'filled_qty', 'deal_amount', 'volume', '成交数量', '发生数量', '数量']));
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) continue;

    const symbol = normalizeSymbol(String(rawCode));
    const rawName = pickField(r, ['name', 'stock_name', '证券名称', '股票名称', '名称']);
    const date = normalizeIsoDate(pickField(r, ['date', 'trade_date', 'deal_date', 'filled_at', '成交日期', '发生日期', '日期']));
    const commission = toNum(pickField(r, ['fee', 'commission', '手续费', '佣金', '净佣金']));
    const stampTax = toNum(pickField(r, ['tax', 'stamp_tax', '印花税']));
    const fee = (Number.isFinite(commission) ? commission : 0) + (Number.isFinite(stampTax) ? stampTax : 0);
    const rawId = pickField(r, ['deal_id', 'trade_id', 'order_id', 'client_order_id', 'id', '成交编号', '合同编号', '流水号']);
    const externalId = rawId
      ? `${serverName}:${String(rawId).trim()}`
      : `${serverName}:${date}:${symbol}:${side}:${price}:${Math.round(qty)}:${i}`;

    out.push({
      externalId,
      symbol,
      name: rawName ? String(rawName).trim() : symbol,
      side,
      date,
      price,
      qty: Math.round(qty),
      fee: Math.max(0, Number(fee.toFixed(2))),
    });
  }
  return out;
}

export function parseMcpWatchlist(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [
      ...new Set(
        raw
          .map((item) => {
            if (typeof item === 'string') return /\d{5,6}/.test(item) ? normalizeSymbol(item) : '';
            if (item && typeof item === 'object') {
              const code = pickField(item as Record<string, unknown>, ['symbol', 'stock_code', 'code', '证券代码', '代码']);
              return code && /\d{5,6}/.test(String(code)) ? normalizeSymbol(String(code)) : '';
            }
            return '';
          })
          .filter(Boolean),
      ),
    ];
  }
  if (typeof raw === 'string') {
    const matches = raw.match(/\b(?:sh|sz|hk)?\d{5,6}\b/gi) ?? [];
    return [...new Set(matches.map((m) => normalizeSymbol(m)))];
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const k of ['watchlist', 'codes', 'symbols', 'data', 'items']) {
      if (k in obj) return parseMcpWatchlist(obj[k]);
    }
  }
  return [];
}

/** 执行只读 MCP 拉取 → 预览差异 → （可选）安全落入本地 FIFO 账本 */
export async function syncThsMcpToLedger(opts: {
  serverName: string;
  sourceLabel?: string;
  rawTools: McpToolInfo[];
  blockedWriteTools: string[];
  callTool: (rawToolName: string, args?: Record<string, unknown>) => Promise<unknown>;
  ledger: TradingLedgerStore;
  apply: boolean;
}): Promise<ThsSyncResult> {
  const { serverName, rawTools, blockedWriteTools, callTool, ledger, apply } = opts;
  const sourceLabel = opts.sourceLabel || `同花顺 MCP (${serverName})`;
  const detectedTools = detectThsToolMapping(rawTools);
  const warnings: string[] = [];

  let positions: NormalizedMcpPosition[] = [];
  let cash: number | null = null;
  let trades: NormalizedMcpTrade[] = [];
  let watchlist: string[] = [];

  if (detectedTools.positionTool) {
    try {
      const raw = await callTool(detectedTools.positionTool, {});
      positions = parseMcpPositions(raw);
    } catch (e) {
      warnings.push(`持仓查询(${detectedTools.positionTool})失败：${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    warnings.push('未在此 MCP 上检测到持仓查询工具（例如 holding_query / position），如为纯行情 MCP（如扶摇）请配合持仓类 MCP 使用。');
  }

  if (detectedTools.balanceTool) {
    try {
      const raw = await callTool(detectedTools.balanceTool, {});
      cash = parseMcpCash(raw);
    } catch (e) {
      warnings.push(`资金查询(${detectedTools.balanceTool})失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (detectedTools.filledOrdersTool) {
    try {
      const raw = await callTool(detectedTools.filledOrdersTool, {});
      trades = parseMcpTrades(raw, serverName);
    } catch (e) {
      warnings.push(`成交查询(${detectedTools.filledOrdersTool})失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (detectedTools.watchlistTool) {
    try {
      const raw = await callTool(detectedTools.watchlistTool, {});
      watchlist = parseMcpWatchlist(raw);
    } catch {
      // 自选股非必需，失败不阻断
    }
  }

  const currentSnap = await ledger.snapshot({ refreshQuotes: false });
  const existingExtIds = new Set(currentSnap.txs.map((t) => t.externalId).filter(Boolean) as string[]);
  const newTradesCount = trades.filter((t) => !existingExtIds.has(t.externalId)).length;
  const duplicateTradesCount = trades.length - newTradesCount;

  const localPosMap = new Map(currentSnap.positions.map((p) => [p.symbol, p]));
  const diffs: ThsPositionDiff[] = positions.map((p) => {
    const local = localPosMap.get(p.symbol);
    const localQty = local?.qty ?? 0;
    const deltaQty = p.qty - localQty;
    const action: ThsPositionDiff['action'] =
      localQty === 0 ? 'add' : deltaQty === 0 ? 'match' : deltaQty > 0 ? 'adjust' : 'reduce';
    return {
      symbol: p.symbol,
      name: p.name,
      localQty,
      remoteQty: p.qty,
      deltaQty,
      remoteCost: p.cost,
      remotePrice: p.price ?? p.cost,
      action,
    };
  });

  const preview: ThsSyncPreview = {
    serverName,
    sourceLabel,
    detectedTools,
    blockedWriteTools,
    positions,
    trades,
    newTradesCount,
    duplicateTradesCount,
    watchlist,
    cash,
    localCash: currentSnap.summary.totalCash,
    diffs,
    warnings,
    syncedAt: Date.now(),
  };

  if (!apply) {
    return {
      preview,
      applied: false,
      importedTrades: 0,
      skippedTrades: duplicateTradesCount,
      adjustedPositions: 0,
      cashUpdated: false,
      snapshot: currentSnap,
    };
  }

  const res = ledger.syncFromExternal({
    sourceLabel,
    positions,
    trades,
    cash,
    reconcilePositions: true,
  });
  preview.warnings.push(...res.warnings);

  return {
    preview,
    applied: true,
    importedTrades: res.importedTrades,
    skippedTrades: res.skippedTrades,
    adjustedPositions: res.adjustedPositions,
    cashUpdated: res.cashUpdated,
    snapshot: res.snapshot,
  };
}
