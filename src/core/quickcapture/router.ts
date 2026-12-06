import type { QuickCaptureRouteKind } from '../../shared/apiTypes.js';

export interface ParsedQuickCapture {
  raw: string;
  cleanText: string;
  route: QuickCaptureRouteKind;
  routeLabel: string;
  tags: string[];
  symbols: string[];
  dueAt: number | null;
}

const ROUTE_LABELS: Record<QuickCaptureRouteKind, string> = {
  promise: 'DDL 承诺提醒',
  stock_review: '交易复盘手账',
  basket: '草稿素材篮',
  memory_note: '共同记忆纸条',
};

const STOCK_TAGS = new Set(['复盘', '股', '交易', '持仓', '行情']);
const BASKET_TAGS = new Set(['素材', '囤料', '选题', '草稿', '知乎']);
const PROMISE_TAGS = new Set(['ddl', '提醒', '承诺', '待办']);
const ROUTE_TAGS = new Set([...STOCK_TAGS, ...BASKET_TAGS, ...PROMISE_TAGS]);

const TAG_PATTERN = /#([\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*)/gu;
const SYMBOL_PATTERN = /(?<![a-z0-9_])(?:sh|sz|bj)?((?:00|30|43|60|68|8\d|92)\d{4})(?![a-z0-9_])/gi;
const MARKET_LANGUAGE = /复盘|股票|股价|股市|行情|交易|操作|盘面|大盘|[开收尾]盘|盘[前中后]|涨跌|涨了|跌了|上涨|下跌|涨停|跌停|放量|缩量|量价|反弹|回调|突破|止[盈损]|[持加减补建清满空平]仓|买[入了点进卖]|卖[出了点掉]|[买卖](?=\s*(?:sh|sz|bj)?\d{6}(?!\d))|抄底|低吸|做[多空T]/i;

function localDate(year: number, month: number, day: number): number | null {
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(20, 0, 0, 0);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date.getTime()
    : null;
}

function offsetDate(now: Date, days: number, hour = 20): number | null {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  const dueAt = date.setHours(hour, 0, 0, 0);
  return Number.isFinite(dueAt) ? dueAt : null;
}

const RELATIVE_DAYS: Record<string, number> = { 今晚: 0, 明天: 1, 后天: 2, 大后天: 3 };

export function parseChineseDueAt(text: string, nowMs = Date.now()): number | null {
  const now = new Date(nowMs);
  if (!Number.isFinite(now.getTime())) return null;

  for (const [, year, month, day] of text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) {
    const dueAt = localDate(Number(year), Number(month), Number(day));
    if (dueAt !== null) return dueAt;
  }

  for (const [, month, day] of text.matchAll(/(?<!\d)(\d{1,2})月(\d{1,2})日/g)) {
    const monthNumber = Number(month);
    const dayNumber = Number(day);
    if (localDate(2000, monthNumber, dayNumber) === null) continue;

    let year = now.getFullYear();
    if (monthNumber < now.getMonth() + 1 || (monthNumber === now.getMonth() + 1 && dayNumber < now.getDate())) {
      year++;
    }
    // Eight years covers the longest gap between leap years across a century boundary.
    for (let offset = 0; offset < 8; offset++) {
      const dueAt = localDate(year + offset, monthNumber, dayNumber);
      if (dueAt !== null) return dueAt;
    }
  }

  const relative = /今晚|明天|大后天|后天|(?<!\d)(\d+)天后|([本下])周([一二三四五六日天])|月底/.exec(text);
  if (!relative) return null;
  const [phrase, days, week, weekday] = relative;
  if (days !== undefined) return offsetDate(now, Number(days));
  if (week) {
    const mondayOffset = (now.getDay() + 6) % 7;
    const weekdayOffset = Math.min('一二三四五六日天'.indexOf(weekday), 6);
    return offsetDate(now, weekdayOffset - mondayOffset + (week === '下' ? 7 : 0));
  }
  if (phrase === '月底') {
    const lastDay = new Date(now);
    lastDay.setMonth(lastDay.getMonth() + 1, 0);
    return offsetDate(lastDay, 0);
  }
  return offsetDate(now, RELATIVE_DAYS[phrase], phrase === '今晚' ? 21 : 20);
}

function inferRoute(tags: string[], text: string, symbols: string[], dueAt: number | null): QuickCaptureRouteKind {
  const normalizedTags = tags.map((tag) => tag.toLowerCase());
  if (normalizedTags.some((tag) => STOCK_TAGS.has(tag)) || (symbols.length > 0 && MARKET_LANGUAGE.test(text))) {
    return 'stock_review';
  }
  if (normalizedTags.some((tag) => BASKET_TAGS.has(tag))) return 'basket';
  if (normalizedTags.some((tag) => PROMISE_TAGS.has(tag)) || dueAt !== null) return 'promise';
  return 'memory_note';
}

export function parseQuickCapture(
  raw: string,
  opts?: { nowMs?: number; forcedRoute?: QuickCaptureRouteKind },
): ParsedQuickCapture {
  const text = raw.trim();
  const tagSet = new Set<string>();
  let bodyStart = 0;
  for (const match of text.matchAll(TAG_PATTERN)) {
    const [token, tag] = match;
    tagSet.add(tag);
    if (match.index === bodyStart && ROUTE_TAGS.has(tag.toLowerCase())) {
      bodyStart += token.length;
      bodyStart += /^[\s:：,，、;；]+/.exec(text.slice(bodyStart))?.[0].length ?? 0;
    }
  }

  const cleanText = text.slice(bodyStart);
  const tags = [...tagSet];
  const symbols = [...new Set(Array.from(cleanText.matchAll(SYMBOL_PATTERN), ([, symbol]) => symbol))];
  const dueAt = parseChineseDueAt(cleanText, opts?.nowMs);
  const route = opts?.forcedRoute ?? inferRoute(tags, cleanText, symbols, dueAt);
  return { raw, cleanText, route, routeLabel: ROUTE_LABELS[route], tags, symbols, dueAt };
}
