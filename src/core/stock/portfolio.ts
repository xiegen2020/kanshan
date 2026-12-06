import iconv from 'iconv-lite';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TextGenClient } from '../persona.js';

export const STOCK_DISCLAIMER = '以上仅作客观行情与持仓陈述，不构成投资建议。';
export const MAX_WATCH_STOCKS = 20;

export interface Holding {
  symbol: string; // e.g. sh600519, sz000001
  name: string;
  shares: number;
  cost: number;
}

export interface StockQuote {
  symbol: string;
  name: string;
  price: number;
  prevClose: number;
  change: number;
  changePct: number; // +3.25 = 上涨 3.25%（A股涨红跌绿）
  direction: 'up' | 'down' | 'flat';
  updatedAt: number;
  stale?: boolean;
}

export interface HoldingValuation extends Holding {
  quote?: StockQuote;
  marketValue?: number;
  pnl?: number;
  pnlPct?: number;
}

export interface StockAnomaly {
  symbol: string;
  name: string;
  changePct: number;
  message: string;
}

/** 将常见股票代码标准化为腾讯行情前缀格式 */
export function normalizeSymbol(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s) throw new Error('股票代码不能为空');
  if (/^(sh|sz|bj|hk)\d+$/.test(s)) return s;
  if (/^\d{6}$/.test(s)) {
    if (s.startsWith('6') || s.startsWith('5')) return `sh${s}`;
    if (s.startsWith('8') || s.startsWith('4')) return `bj${s}`;
    return `sz${s}`;
  }
  if (/^\d{5}$/.test(s)) return `hk${s}`;
  throw new Error(`不支持的股票代码格式：${raw}`);
}

/** 解析手工或券商导出的简单持仓 CSV（symbol,name,shares,cost），自动跳过表头 */
export function parseHoldingsCsv(csv: string): Holding[] {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: Holding[] = [];
  for (const line of lines) {
    const cols = line.split(/[,\t;，]+/).map((c) => c.trim().replace(/^["']|["']$/g, ''));
    if (cols.length < 3) continue;
    if (/^(symbol|code|代码|股票代码)$/i.test(cols[0])) continue;
    try {
      const symbol = normalizeSymbol(cols[0]);
      const hasName = Number.isNaN(Number(cols[1]));
      const name = hasName ? cols[1] || symbol : symbol;
      const shares = Number(hasName ? cols[2] : cols[1]);
      const cost = Number(hasName ? cols[3] ?? 0 : cols[2] ?? 0);
      if (!Number.isFinite(shares) || shares < 0) continue;
      out.push({ symbol, name, shares, cost: Number.isFinite(cost) && cost >= 0 ? cost : 0 });
    } catch {
      // 忽略无效行
    }
  }
  return out.slice(0, MAX_WATCH_STOCKS);
}

/**
 * 解析腾讯快照响应（GBK 编码，iconv-lite 解码）。
 * 格式示例：v_sh600519="1~贵州茅台~600519~1520.00~1500.00~..."
 * 字段索引：1=名称, 3=现价, 4=昨收（避免盲信涨跌幅字段，自行精准计算防市场差异）
 */
export function parseTencentQuotes(buffer: Uint8Array, now = Date.now()): StockQuote[] {
  const text = iconv.decode(Buffer.from(buffer), 'gbk');
  const quotes: StockQuote[] = [];
  for (const line of text.split(';')) {
    const match = line.match(/v_([a-z0-9]+)="([^"]*)"/i);
    if (!match) continue;
    const symbol = match[1].toLowerCase();
    const fields = match[2].split('~');
    if (fields.length < 5) continue;
    const name = fields[1]?.trim() || symbol;
    const price = Number(fields[3]);
    const prevClose = Number(fields[4]);
    if (!Number.isFinite(price) || !Number.isFinite(prevClose) || prevClose <= 0) continue;
    const change = Number((price - prevClose).toFixed(3));
    const changePct = Number((((price - prevClose) / prevClose) * 100).toFixed(2));
    const direction: StockQuote['direction'] = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
    quotes.push({ symbol, name, price, prevClose, change, changePct, direction, updatedAt: now });
  }
  return quotes;
}

export async function fetchTencentQuotes(
  symbols: string[],
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<StockQuote[]> {
  const clean = [...new Set(symbols.map((s) => normalizeSymbol(s)))].slice(0, MAX_WATCH_STOCKS);
  if (!clean.length) return [];
  const url = `https://qt.gtimg.cn/q=${clean.join(',')}`;
  const res = await fetchFn(url, { headers: { Referer: 'https://gu.qq.com/' } });
  if (!res.ok) throw new Error(`行情接口响应 ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  return parseTencentQuotes(buf);
}

/** A 股交易时段判定（工作日 09:25-11:35 / 13:00-15:05，北京时间 UTC+8） */
export function isTradingHours(date = new Date()): boolean {
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60_000;
  const bj = new Date(utcMs + 8 * 3600_000);
  const day = bj.getDay();
  if (day === 0 || day === 6) return false;
  const mins = bj.getHours() * 60 + bj.getMinutes();
  return (mins >= 9 * 60 + 25 && mins <= 11 * 60 + 35) || (mins >= 13 * 60 && mins <= 15 * 60 + 5);
}

export function detectAnomalies(quotes: StockQuote[], thresholdPct = 3): StockAnomaly[] {
  const out: StockAnomaly[] = [];
  for (const q of quotes) {
    if (Math.abs(q.changePct) >= thresholdPct) {
      const verb = q.changePct > 0 ? '涨了' : '跌了';
      out.push({
        symbol: q.symbol,
        name: q.name,
        changePct: q.changePct,
        message: `刘看山盯着的那只${q.name}${verb} ${Math.abs(q.changePct).toFixed(2)}%，现在 ${q.price} 元。`,
      });
    }
  }
  return out;
}

export function valuateHoldings(holdings: Holding[], quotes: StockQuote[]): HoldingValuation[] {
  const map = new Map(quotes.map((q) => [q.symbol, q]));
  return holdings.map((h) => {
    const q = map.get(h.symbol);
    if (!q) return { ...h };
    const marketValue = Number((q.price * h.shares).toFixed(2));
    const costValue = h.cost * h.shares;
    const pnl = h.cost > 0 ? Number((marketValue - costValue).toFixed(2)) : undefined;
    const pnlPct = costValue > 0 && pnl !== undefined ? Number(((pnl / costValue) * 100).toFixed(2)) : undefined;
    return { ...h, name: q.name || h.name, quote: q, marketValue, pnl, pnlPct };
  });
}

export async function reviewPortfolio(
  llm: TextGenClient | null,
  input: { holdings: HoldingValuation[]; riskProfile?: string },
): Promise<{ summary: string; disclaimer: string }> {
  if (!input.holdings.length) {
    return { summary: '持仓列表还是空的，先录入几只票，刘看山再替你盯着。', disclaimer: STOCK_DISCLAIMER };
  }
  const lines = input.holdings.map((h) => {
    const q = h.quote;
    if (!q) return `${h.name}(${h.symbol})：暂未拿到最新行情`;
    const sign = q.changePct > 0 ? '+' : '';
    const pnl = h.pnlPct !== undefined ? `，相对成本 ${h.pnlPct >= 0 ? '+' : ''}${h.pnlPct}%` : '';
    return `${h.name}(${h.symbol})：现价 ${q.price}，今日 ${sign}${q.changePct}%${pnl}`;
  });

  if (llm) {
    try {
      const summary = (
        await llm.complete({
          system:
            '你是知乎吉祥物刘看山（第三人称“刘看山…”，不用“我”，不用卖萌语气词）。你只客观陈述持仓股票今天发生了什么变化，严禁荐股、严禁预测涨跌、严禁给买卖点或目标价，3-4 句简洁口语。',
          prompt: `用户风险偏好：${input.riskProfile || '稳健'}\n持仓与今日行情：\n${lines.join('\n')}`,
          temperature: 0.3,
          maxTokens: 240,
        })
      ).trim();
      if (summary) return { summary, disclaimer: STOCK_DISCLAIMER };
    } catch {
      // fall back to deterministic summary
    }
  }

  return {
    summary: `刘看山看完了今天这 ${input.holdings.length} 只票：${lines.join('；')}。波动大的那几只，可以回过头看看有没有公告或行业消息。`,
    disclaimer: STOCK_DISCLAIMER,
  };
}

export function createHoldingsStore(filePath: string) {
  function load(): Holding[] {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as Holding[]) : [];
    } catch {
      return [];
    }
  }

  function save(list: Holding[]): Holding[] {
    mkdirSync(dirname(filePath), { recursive: true });
    const bounded = list.slice(0, MAX_WATCH_STOCKS);
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(bounded, null, 2));
    renameSync(tmp, filePath);
    return bounded;
  }

  return {
    list: load,
    upsert(input: { symbol: string; name?: string; shares: number; cost: number }): Holding[] {
      const symbol = normalizeSymbol(input.symbol);
      const list = load();
      const idx = list.findIndex((h) => h.symbol === symbol);
      const item: Holding = {
        symbol,
        name: input.name?.trim() || (idx >= 0 ? list[idx].name : symbol),
        shares: Math.max(0, Number(input.shares) || 0),
        cost: Math.max(0, Number(input.cost) || 0),
      };
      if (idx >= 0) list[idx] = item;
      else list.push(item);
      return save(list);
    },
    importCsv(csv: string): Holding[] {
      const parsed = parseHoldingsCsv(csv);
      const map = new Map(load().map((h) => [h.symbol, h]));
      for (const h of parsed) map.set(h.symbol, h);
      return save([...map.values()]);
    },
    remove(symbol: string): Holding[] {
      const norm = normalizeSymbol(symbol);
      return save(load().filter((h) => h.symbol !== norm));
    },
  };
}
