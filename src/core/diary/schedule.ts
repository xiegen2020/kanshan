export type TimePeriod = '清晨' | '上午' | '中午' | '下午' | '傍晚' | '晚上' | '深夜';

export const TIME_PERIODS: readonly TimePeriod[] = [
  '清晨',
  '上午',
  '中午',
  '下午',
  '傍晚',
  '晚上',
  '深夜',
] as const;

export const TIME_PERIOD_RANK: Record<TimePeriod, number> = {
  清晨: 0,
  上午: 1,
  中午: 2,
  下午: 3,
  傍晚: 4,
  晚上: 5,
  深夜: 6,
};

export const TIME_PERIOD_LIGHTING: Record<TimePeriod, string> = {
  清晨: 'crisp early dawn pale sunlight through the window',
  上午: 'bright fresh morning sunlight on the desk',
  中午: 'warm clear midday light',
  下午: 'soft golden slanted afternoon sunbeams',
  傍晚: 'warm amber sunset twilight sky outside the window',
  晚上: 'cozy glowing evening desk lamp light with dark window',
  深夜: 'quiet deep-blue moonlit night room with soft dim desk lamp',
};

export type DiaryScheduleSource =
  | 'memory'
  | 'promise'
  | 'feed'
  | 'search'
  | 'draft'
  | 'stock'
  | 'dialogue'
  | 'manual';

export interface DiaryScheduleEvent {
  id: string;
  period: TimePeriod;
  text: string;
  source: DiaryScheduleSource;
  timestampMs?: number;
}

export interface DiaryScheduleEventInput {
  period?: TimePeriod;
  text: string;
  source?: DiaryScheduleSource;
  timestampMs?: number;
}

export type DiaryComicLayout =
  | 'auto'
  | 'single-panel'
  | 'four-panel'
  | 'six-panel'
  | 'eight-panel';

export interface ComicPagePlan {
  pageIndex: number;
  cols: 1 | 2;
  rows: 1 | 2 | 3;
  panelCount: 1 | 4 | 6;
  pageStyle: 'single-panel' | 'four-panel' | 'six-panel';
  isContinuation: boolean;
  startNumber: number;
}

export interface ComicGridPlan {
  layoutStyle: 'single-panel' | 'four-panel' | 'six-panel' | 'eight-panel' | 'multi-page';
  cols: 1 | 2;
  totalRows: number;
  totalPanels: number;
  pages: ComicPagePlan[];
}

export function normalizeTimePeriod(raw?: string | null, fallbackMs?: number): TimePeriod {
  if (raw && (TIME_PERIODS as readonly string[]).includes(raw.trim())) {
    return raw.trim() as TimePeriod;
  }
  if (typeof fallbackMs === 'number' && Number.isFinite(fallbackMs)) {
    return resolveTimePeriod(fallbackMs);
  }
  return '上午';
}

/** 按本地小时与分钟将时间戳映射到温柔克制的中文时段 */
export function resolveTimePeriod(tsMs: number): TimePeriod {
  const d = new Date(tsMs);
  const mins = d.getHours() * 60 + d.getMinutes();
  if (mins >= 5 * 60 && mins < 8 * 60) return '清晨';
  if (mins >= 8 * 60 && mins < 11 * 60 + 30) return '上午';
  if (mins >= 11 * 60 + 30 && mins < 13 * 60 + 30) return '中午';
  if (mins >= 13 * 60 + 30 && mins < 17 * 60) return '下午';
  if (mins >= 17 * 60 && mins < 19 * 60 + 30) return '傍晚';
  if (mins >= 19 * 60 + 30 && mins < 22 * 60 + 30) return '晚上';
  return '深夜';
}

export function formatLocalDayKey(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function cleanEventText(text: string): string {
  return text.replace(/\?{3,}/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function isFeedDuplicateMemory(text: string): boolean {
  return /^用户喂刘看山吃了/.test(text.trim());
}

/** 归并当日多源用户日程与互动（记忆、DDL 承诺、喂饭、划词快搜、草稿、复盘、对话、手动补充），按时段顺序正序排列 */
export function buildDailyScheduleTimeline(input: {
  date: string;
  memories?: Array<{ id?: number; kind?: string; subject?: string; content: string; createdAt: number; dueAt?: number | null }>;
  feeds?: Array<{ id?: number; food: string; createdAt: number }>;
  searches?: Array<{ id?: number; query: string; sourceApp?: string; action?: string; createdAt: number }>;
  drafts?: Array<{ id?: string; title: string; updatedAt: number }>;
  stockReviews?: Array<{ day: string; summary?: string; mood?: string; updatedAt?: number }>;
  stockTxs?: Array<{ date: string; side?: string; reason?: string; createdAt?: number }>;
  stockHint?: string;
  dialogues?: Array<{ role: string; content: string; ts: number }>;
  customEvents?: DiaryScheduleEventInput[];
}): DiaryScheduleEvent[] {
  const raw: Array<DiaryScheduleEvent & { order: number }> = [];
  let seq = 0;

  // 1. 用户手动输入的日程（最高保真保留）
  for (const item of input.customEvents ?? []) {
    const text = cleanEventText(item.text);
    if (!text) continue;
    raw.push({
      id: `manual-${seq}`,
      period: normalizeTimePeriod(item.period, item.timestampMs),
      text,
      source: item.source ?? 'manual',
      timestampMs: item.timestampMs,
      order: seq++,
    });
  }

  // 2. 喂饭仪式
  for (const feed of input.feeds ?? []) {
    if (formatLocalDayKey(feed.createdAt) !== input.date) continue;
    const text = cleanEventText(`吃了${feed.food}`);
    raw.push({
      id: `feed-${feed.id ?? seq}`,
      period: resolveTimePeriod(feed.createdAt),
      text,
      source: 'feed',
      timestampMs: feed.createdAt,
      order: seq++,
    });
  }

  // 3. 纸条墙事件 & 今日到期/今日立下的 DDL 承诺
  for (const mem of input.memories ?? []) {
    if (isFeedDuplicateMemory(mem.content)) continue;
    const dueMatch = typeof mem.dueAt === 'number' && formatLocalDayKey(mem.dueAt) === input.date;
    const createdMatch = formatLocalDayKey(mem.createdAt) === input.date;
    if (!dueMatch && !createdMatch) continue;
    const ts = dueMatch && typeof mem.dueAt === 'number' ? mem.dueAt : mem.createdAt;
    const isPromise = mem.kind === 'promise';
    const text = cleanEventText(
      isPromise
        ? `日程约定：${mem.content}`
        : mem.content,
    );
    if (!text) continue;
    raw.push({
      id: `mem-${mem.id ?? seq}`,
      period: resolveTimePeriod(ts),
      text,
      source: isPromise ? 'promise' : 'memory',
      timestampMs: ts,
      order: seq++,
    });
  }

  // 4. 草稿写作与改稿
  for (const draft of input.drafts ?? []) {
    if (formatLocalDayKey(draft.updatedAt) !== input.date) continue;
    const title = cleanEventText(draft.title || '新草稿');
    raw.push({
      id: `draft-${draft.id ?? seq}`,
      period: resolveTimePeriod(draft.updatedAt),
      text: cleanEventText(`写作草稿《${title}》`),
      source: 'draft',
      timestampMs: draft.updatedAt,
      order: seq++,
    });
  }

  // 5. 划词快搜 / 查资料轨迹（同时段去重合并，避免刷屏）
  const seenSearchSlot = new Set<string>();
  for (const hit of input.searches ?? []) {
    if (formatLocalDayKey(hit.createdAt) !== input.date) continue;
    const period = resolveTimePeriod(hit.createdAt);
    const q = cleanEventText(hit.query);
    if (!q) continue;
    const slotKey = `${period}#${q.toLowerCase().slice(0, 10)}`;
    if (seenSearchSlot.has(slotKey)) continue;
    seenSearchSlot.add(slotKey);
    const verb = hit.action === 'basket' ? '收藏素材' : hit.action === 'draft' ? '摘录起草' : '查资料搜';
    raw.push({
      id: `search-${hit.id ?? seq}`,
      period,
      text: cleanEventText(`${verb}「${q.slice(0, 18)}」`),
      source: 'search',
      timestampMs: hit.createdAt,
      order: seq++,
    });
  }

  // 6. 交易复盘与当日盘面（严守不透露金额/标的推荐规则）
  let addedStock = false;
  for (const rev of input.stockReviews ?? []) {
    if (rev.day !== input.date) continue;
    const ts = rev.updatedAt ?? new Date(`${input.date}T15:30:00`).getTime();
    const summary = cleanEventText(rev.summary || '收盘复盘记下当日节奏');
    raw.push({
      id: `stock-rev-${seq}`,
      period: resolveTimePeriod(ts),
      text: cleanEventText(`收盘复盘：${summary}`),
      source: 'stock',
      timestampMs: ts,
      order: seq++,
    });
    addedStock = true;
    break;
  }
  if (!addedStock) {
    const todayTx = (input.stockTxs ?? []).find((t) => t.date === input.date);
    if (todayTx) {
      const ts = todayTx.createdAt ?? new Date(`${input.date}T14:30:00`).getTime();
      raw.push({
        id: `stock-tx-${seq}`,
        period: resolveTimePeriod(ts),
        text: '盘中记下一笔持仓操作并复盘心态',
        source: 'stock',
        timestampMs: ts,
        order: seq++,
      });
      addedStock = true;
    } else if (input.stockHint?.trim()) {
      raw.push({
        id: `stock-hint-${seq}`,
        period: '下午',
        text: cleanEventText(input.stockHint),
        source: 'stock',
        order: seq++,
      });
    }
  }

  // 7. 当日对话滑窗（若当前素材少于 4 条时，择优补入用户提过的真实话题）
  if (raw.length < 6) {
    const seenDialogPeriod = new Set<TimePeriod>();
    for (const turn of input.dialogues ?? []) {
      if (turn.role !== 'user') continue;
      if (formatLocalDayKey(turn.ts) !== input.date) continue;
      const text = cleanEventText(turn.content);
      if (text.length < 4) continue;
      const period = resolveTimePeriod(turn.ts);
      if (seenDialogPeriod.has(period)) continue;
      seenDialogPeriod.add(period);
      raw.push({
        id: `dlg-${seq}`,
        period,
        text: cleanEventText(`聊到「${text.slice(0, 22)}」`),
        source: 'dialogue',
        timestampMs: turn.ts,
        order: seq++,
      });
    }
  }

  // 文本去重并按（时段顺序 → 时间戳 → 插入顺序）严格正序排序
  const deduped: Array<DiaryScheduleEvent & { order: number }> = [];
  const seenText = new Set<string>();
  for (const item of raw) {
    const key = `${item.period}#${item.text.toLowerCase().slice(0, 14)}`;
    if (seenText.has(key)) continue;
    seenText.add(key);
    deduped.push(item);
  }

  deduped.sort((a, b) => {
    const rankDiff = TIME_PERIOD_RANK[a.period] - TIME_PERIOD_RANK[b.period];
    if (rankDiff !== 0) return rankDiff;
    const tsA = a.timestampMs ?? Number.MAX_SAFE_INTEGER;
    const tsB = b.timestampMs ?? Number.MAX_SAFE_INTEGER;
    if (tsA !== tsB) return tsA - tsB;
    return a.order - b.order;
  });

  // 最多保留 16 条高价值时间线节点（支持 2×8 甚至多页续画）
  return deduped.slice(0, 16).map(({ order: _, ...rest }) => rest);
}

/**
 * 规划动态网格与多页无缝拼接方案：
 * - 单格：1×1 (1 页)
 * - 2×2（4 格）：1 页 3:4 高清
 * - 2×3（6 格）：1 页 2:3 高清
 * - 2×4（8 格）：自动拆成 2 页 2×2 无缝竖拼（每格保持出版级清晰度不糊字）
 * - auto（按日程数自适应）：<=4→2×2，5-6→2×3，7-8→2×4(2页)，9+→按 6/4 格组合自动扩成 2×5/2×6/2×N
 */
export function planComicGrid(opts: {
  eventCount: number;
  layout?: DiaryComicLayout;
  startNumber?: number;
  isContinuation?: boolean;
}): ComicGridPlan {
  const layout: DiaryComicLayout = opts.layout ?? 'auto';
  const startBase = opts.startNumber ?? 1;
  const continuation = Boolean(opts.isContinuation);

  if (layout === 'single-panel') {
    return {
      layoutStyle: 'single-panel',
      cols: 1,
      totalRows: 1,
      totalPanels: 1,
      pages: [
        {
          pageIndex: 0,
          cols: 1,
          rows: 1,
          panelCount: 1,
          pageStyle: 'single-panel',
          isContinuation: continuation,
          startNumber: startBase,
        },
      ],
    };
  }

  const buildPages = (counts: Array<4 | 6>): ComicGridPlan => {
    let cursor = startBase;
    const pages: ComicPagePlan[] = counts.map((count, idx) => {
      const rows: 2 | 3 = count === 6 ? 3 : 2;
      const page: ComicPagePlan = {
        pageIndex: idx,
        cols: 2,
        rows,
        panelCount: count,
        pageStyle: count === 6 ? 'six-panel' : 'four-panel',
        isContinuation: continuation || idx > 0,
        startNumber: cursor,
      };
      cursor += count;
      return page;
    });
    const totalPanels = counts.reduce((sum, n) => sum + n, 0);
    const totalRows = pages.reduce((sum, p) => sum + p.rows, 0);
    const layoutStyle: ComicGridPlan['layoutStyle'] =
      totalPanels === 4
        ? 'four-panel'
        : totalPanels === 6
          ? 'six-panel'
          : totalPanels === 8
            ? 'eight-panel'
            : 'multi-page';
    return {
      layoutStyle,
      cols: 2,
      totalRows,
      totalPanels,
      pages,
    };
  };

  if (layout === 'four-panel') return buildPages([4]);
  if (layout === 'six-panel') return buildPages([6]);
  if (layout === 'eight-panel') return buildPages([4, 4]);

  // auto：根据当日日程数动态决定 2×2 / 2×3 / 2×4 / 2×5 / 2×6 ...
  const count = Math.max(1, opts.eventCount);
  if (count <= 4) return buildPages([4]);
  if (count <= 6) return buildPages([6]);
  if (count <= 8) return buildPages([4, 4]);
  if (count <= 10) return buildPages([6, 4]);
  if (count <= 12) return buildPages([6, 6]);
  // 13+ 条继续按每页 6 格或 4 格无限扩展（上限 16 格 = 6+6+4）
  return buildPages(count <= 16 ? [6, 6, 4] : [6, 6, 6]);
}
