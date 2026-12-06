import type {
  HoldingDTO,
  LedgerSnapshotDTO,
  LocalSearchHitDTO,
  LocalSearchSource,
  MemoryDTO,
  QuickSearchResultDTO,
  QuickSearchSettingsDTO,
  SelectionActionKind,
  SelectionFrequencyDTO,
  SelectionMacroDTO,
  SelectionRecordDTO,
  SelectionSourceKind,
  ZhihuQuickHitDTO,
} from '../../shared/apiTypes.js';
import type { DraftRecord, SqliteMemoryStore } from '../memory/sqliteStore.js';
import type { ZhihuCli, ZhihuSearchItem } from '../zhihu/cli.js';
import type { LocalVaultIndex } from './localVault.js';
import { BUILTIN_MACROS, normalizeMacros } from './macros.js';
import { normalizeQueryKey, type SelectionStore } from './store.js';

export const DEFAULT_EXCLUDED_APPS = [
  'keepass.exe',
  'keepassxc.exe',
  '1password.exe',
  'bitwarden.exe',
  'mstsc.exe',
  'taskmgr.exe',
];

export const SELF_PROCESS_NAMES = new Set(['electron.exe', 'zhihu-pet.exe', 'kanshan.exe']);

export const DEFAULT_QUICK_SEARCH_SETTINGS: QuickSearchSettingsDTO = {
  enabled: true,
  autoFloatTrigger: true,
  hotkey: 'Alt+Q',
  captureHotkey: 'Alt+N',
  respectFocusQuiet: true,
  minChars: 2,
  maxChars: 400,
  excludedApps: [...DEFAULT_EXCLUDED_APPS],
  vaultDirs: [],
  macros: BUILTIN_MACROS.map((m) => ({ ...m, steps: [...m.steps] })),
};

export interface NormalizedSelection {
  text: string;
  originalChars: number;
  truncated: boolean;
  stockCode?: string;
  isLongText: boolean;
}

export interface SelectionMenuDescriptorItem {
  type: 'action' | 'separator' | 'submenu';
  id?: string;
  label?: string;
  action?: SelectionActionKind;
  macroId?: string;
  query?: string;
  enabled?: boolean;
  submenu?: SelectionMenuDescriptorItem[];
}

export function normalizeQuickSearchSettings(
  raw?: Partial<QuickSearchSettingsDTO>,
): QuickSearchSettingsDTO {
  const excluded = Array.isArray(raw?.excludedApps)
    ? Array.from(
      new Set(
        raw.excludedApps
          .map((item) => String(item ?? '').trim().toLowerCase())
          .filter(Boolean),
      ),
    )
    : [...DEFAULT_EXCLUDED_APPS];
  const minChars = Number.isFinite(raw?.minChars) ? Math.max(1, Math.min(20, Math.floor(raw!.minChars!))) : 2;
  const maxChars = Number.isFinite(raw?.maxChars) ? Math.max(40, Math.min(2000, Math.floor(raw!.maxChars!))) : 400;
  const hotkey = typeof raw?.hotkey === 'string' && raw.hotkey.trim() ? raw.hotkey.trim() : 'Alt+Q';
  const captureHotkey = typeof raw?.captureHotkey === 'string' && raw.captureHotkey.trim()
    ? raw.captureHotkey.trim()
    : 'Alt+N';
  const vaultDirs = Array.isArray(raw?.vaultDirs)
    ? Array.from(new Set(raw.vaultDirs.map((d) => String(d ?? '').trim()).filter(Boolean)))
    : [];
  const macros = normalizeMacros(raw?.macros);
  return {
    enabled: raw?.enabled ?? true,
    autoFloatTrigger: raw?.autoFloatTrigger ?? true,
    hotkey,
    captureHotkey,
    respectFocusQuiet: raw?.respectFocusQuiet ?? true,
    minChars,
    maxChars,
    excludedApps: excluded,
    vaultDirs,
    macros,
  };
}

/** 识别选中文本里的 6 位 A 股代码（如 600519 / sh600519 / SZ000001） */
export function extractStockCode(text: string): string | undefined {
  const m = text.trim().match(/^(?:sh|sz|bj)?((?:60|00|30|68|83|87|43)\d{4})$/i);
  return m ? m[1] : undefined;
}

export function normalizeSelectionText(
  raw: string,
  opts: { minChars?: number; maxChars?: number } = {},
): NormalizedSelection | null {
  const minChars = opts.minChars ?? 2;
  const maxChars = opts.maxChars ?? 400;
  // 去掉控制字符，压缩连续空白但保留自然阅读感
  const cleaned = raw
    .replace(/\u0000/g, '')
    .replace(/[\r\t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ ]{2,}/g, ' ')
    .trim();

  if (!cleaned) return null;
  // 拒绝纯标点或纯符号
  const meaningful = cleaned.replace(/[\s\p{P}\p{S}]+/gu, '');
  if ([...meaningful].length < minChars) return null;

  const chars = [...cleaned];
  const truncated = chars.length > maxChars;
  const text = truncated ? chars.slice(0, maxChars).join('').trim() : cleaned;
  return {
    text,
    originalChars: chars.length,
    truncated,
    stockCode: extractStockCode(text),
    isLongText: chars.length >= 60,
  };
}

export function shouldSuppressSelectionTrigger(input: {
  settings: QuickSearchSettingsDTO;
  focusQuiet: boolean;
  sourceApp?: string;
  text: string;
  lastText?: string;
  lastAt?: number;
  nowMs?: number;
  isHotkey?: boolean;
}): { suppress: boolean; reason?: string; normalized?: NormalizedSelection } {
  const nowMs = input.nowMs ?? Date.now();
  const app = (input.sourceApp ?? 'unknown').trim().toLowerCase();

  if (!input.settings.enabled) {
    return { suppress: true, reason: 'disabled' };
  }

  if (!input.isHotkey) {
    if (!input.settings.autoFloatTrigger) {
      return { suppress: true, reason: 'auto-float-disabled' };
    }
    if (input.settings.respectFocusQuiet && input.focusQuiet) {
      return { suppress: true, reason: 'focus-quiet' };
    }
    if (SELF_PROCESS_NAMES.has(app)) {
      return { suppress: true, reason: 'self-app' };
    }
    if (input.settings.excludedApps.some((ex) => ex === app)) {
      return { suppress: true, reason: 'excluded-app' };
    }
  }

  const normalized = normalizeSelectionText(input.text, {
    minChars: input.settings.minChars,
    maxChars: input.settings.maxChars,
  });
  if (!normalized) {
    return { suppress: true, reason: 'invalid-text' };
  }

  if (
    !input.isHotkey
    && input.lastText
    && normalizeQueryKey(input.lastText) === normalizeQueryKey(normalized.text)
    && typeof input.lastAt === 'number'
    && nowMs - input.lastAt < 2500
  ) {
    return { suppress: true, reason: 'dedupe' };
  }

  return { suppress: false, normalized };
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function tokenizeQuery(query: string): string[] {
  const norm = normalizeQueryKey(query);
  if (!norm) return [];
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(norm)) {
    if (!isWordLike || [...segment].length < 2) continue;
    if (!seen.has(segment)) {
      seen.add(segment);
      tokens.push(segment);
      if (tokens.length >= 8) break;
    }
  }
  if (!tokens.length) tokens.push(norm);
  return tokens;
}

function scoreTextMatch(haystack: string, queryNorm: string, tokens: string[]): number {
  const hay = normalizeQueryKey(haystack);
  if (!hay || !queryNorm) return 0;
  if (hay.includes(queryNorm)) {
    return hay === queryNorm ? 1.0 : 0.88;
  }
  let matched = 0;
  for (const token of tokens) {
    if (hay.includes(token)) matched++;
  }
  if (!matched) return 0;
  return Number((0.35 + (matched / tokens.length) * 0.45).toFixed(3));
}

function makeSnippet(text: string, queryNorm: string, maxLen = 140): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLen) return compact;
  const idx = compact.toLowerCase().indexOf(queryNorm);
  if (idx < 0) return `${compact.slice(0, maxLen)}…`;
  const start = Math.max(0, idx - 32);
  const end = Math.min(compact.length, start + maxLen);
  return `${start > 0 ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}

export interface LocalCorpusSources {
  sqlite: Pick<SqliteMemoryStore, 'search' | 'listDrafts' | 'listDiary'>;
  selectionStore: Pick<SelectionStore, 'search'>;
  holdings?: HoldingDTO[];
  ledger?: Pick<LedgerSnapshotDTO, 'positions' | 'reviews' | 'plans' | 'txs'> | null;
  vault?: Pick<LocalVaultIndex, 'search'> | null;
}

export function searchLocalCorpus(
  rawQuery: string,
  sources: LocalCorpusSources,
  opts: { excludeRecordId?: number; maxPerSource?: number } = {},
): { items: LocalSearchHitDTO[]; counts: Record<LocalSearchSource, number> } {
  const query = rawQuery.trim();
  const counts: Record<LocalSearchSource, number> = {
    memory: 0,
    draft: 0,
    diary: 0,
    stock: 0,
    clip: 0,
    vault: 0,
  };
  if (!query) return { items: [], counts };

  const queryNorm = normalizeQueryKey(query);
  const tokens = tokenizeQuery(query);
  const maxPerSource = opts.maxPerSource ?? 6;
  const hits: LocalSearchHitDTO[] = [];

  // 1. 共同记忆（自带 boundary 屏蔽护栏）
  const memories: MemoryDTO[] = sources.sqlite.search(query, { limit: maxPerSource });
  for (const m of memories) {
    hits.push({
      source: 'memory',
      id: `memory:${m.id}`,
      title: `${m.subject} · ${m.kind}`,
      snippet: makeSnippet(m.content, queryNorm),
      meta: m.pinned ? '置顶记忆' : `重要度 ${m.importance}`,
      score: Math.max(0.7, scoreTextMatch(`${m.subject} ${m.content}`, queryNorm, tokens)),
      ts: m.updatedAt,
    });
  }
  counts.memory = memories.length;

  // 2. 草稿库
  const drafts: DraftRecord[] = sources.sqlite.listDrafts();
  const draftHits: LocalSearchHitDTO[] = [];
  for (const d of drafts) {
    const score = Math.max(
      scoreTextMatch(d.title, queryNorm, tokens) * 1.1,
      scoreTextMatch(d.markdown, queryNorm, tokens),
    );
    if (score > 0) {
      draftHits.push({
        source: 'draft',
        id: `draft:${d.id}`,
        title: d.title || '未命名草稿',
        snippet: makeSnippet(d.markdown, queryNorm),
        meta: '草稿台',
        score: Math.min(1, score),
        ts: d.updatedAt,
      });
    }
  }
  draftHits.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const topDrafts = draftHits.slice(0, maxPerSource);
  hits.push(...topDrafts);
  counts.draft = topDrafts.length;

  // 3. 刘看山日记
  const diaries = sources.sqlite.listDiary(60);
  const diaryHits: LocalSearchHitDTO[] = [];
  for (const entry of diaries) {
    const comicText = entry.comic?.panels?.join(' ') ?? '';
    const score = scoreTextMatch(`${entry.date} ${entry.content} ${comicText}`, queryNorm, tokens);
    if (score > 0) {
      diaryHits.push({
        source: 'diary',
        id: `diary:${entry.id}`,
        title: `看山日记 · ${entry.date}`,
        snippet: makeSnippet(entry.content, queryNorm),
        meta: entry.mood,
        score,
        ts: entry.createdAt,
      });
    }
  }
  diaryHits.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const topDiaries = diaryHits.slice(0, maxPerSource);
  hits.push(...topDiaries);
  counts.diary = topDiaries.length;

  // 4. 持仓与交易复盘
  const stockHits: LocalSearchHitDTO[] = [];
  const seenStock = new Set<string>();
  const ledger = sources.ledger;
  if (ledger) {
    for (const pos of ledger.positions) {
      const score = scoreTextMatch(`${pos.symbol} ${pos.name}`, queryNorm, tokens);
      if (score > 0) {
        const key = `pos:${pos.symbol}`;
        seenStock.add(key);
        stockHits.push({
          source: 'stock',
          id: key,
          title: `${pos.name} (${pos.symbol})`,
          snippet: `持仓 ${pos.qty} 股 · 成本 ${pos.cost.toFixed(2)} · 现价 ${pos.price.toFixed(2)} · 浮盈 ${(pos.floatRate * 100).toFixed(1)}%`,
          meta: '当前持仓',
          score: Math.min(1, score * 1.05),
          ts: Date.now(),
        });
      }
    }
    for (const rev of ledger.reviews) {
      const text = `${rev.day} ${rev.marketView} ${rev.operations} ${rev.summary} ${rev.tags.join(' ')} ${rev.symbols.join(' ')}`;
      const score = scoreTextMatch(text, queryNorm, tokens);
      if (score > 0) {
        stockHits.push({
          source: 'stock',
          id: `review:${rev.id}`,
          title: `收盘复盘 · ${rev.day}`,
          snippet: makeSnippet(rev.summary || rev.marketView || rev.operations, queryNorm),
          meta: rev.mood || '复盘手账',
          score,
          ts: rev.updatedAt,
        });
      }
    }
    for (const plan of ledger.plans) {
      const score = scoreTextMatch(`${plan.symbol} ${plan.name} ${plan.reason}`, queryNorm, tokens);
      if (score > 0) {
        stockHits.push({
          source: 'stock',
          id: `plan:${plan.id}`,
          title: `交易计划 · ${plan.name || plan.symbol} (${plan.direction === 'buy' ? '买入' : '卖出'})`,
          snippet: makeSnippet(plan.reason, queryNorm),
          meta: `触发 ${plan.triggerPrice} / 止损 ${plan.stopPrice}`,
          score,
          ts: plan.updatedAt,
        });
      }
    }
  }
  for (const h of sources.holdings ?? []) {
    if (seenStock.has(`pos:${h.symbol}`)) continue;
    const score = scoreTextMatch(`${h.symbol} ${h.name}`, queryNorm, tokens);
    if (score > 0) {
      stockHits.push({
        source: 'stock',
        id: `holding:${h.symbol}`,
        title: `${h.name} (${h.symbol})`,
        snippet: `持仓 ${h.shares} 股 · 成本 ${h.cost.toFixed(2)}`,
        meta: '持仓记录',
        score,
        ts: Date.now(),
      });
    }
  }
  stockHits.sort((a, b) => b.score - a.score || b.ts - a.ts);
  const topStocks = stockHits.slice(0, maxPerSource);
  hits.push(...topStocks);
  counts.stock = topStocks.length;

  // 5. 历史划词摘录
  const pastClips: SelectionRecordDTO[] = sources.selectionStore.search(query, {
    limit: maxPerSource,
    excludeId: opts.excludeRecordId,
  });
  for (const clip of pastClips) {
    hits.push({
      source: 'clip',
      id: `clip:${clip.id}`,
      title: clip.query.length > 42 ? `${clip.query.slice(0, 42)}…` : clip.query,
      snippet: clip.note ? `${clip.note} · ${makeSnippet(clip.query, queryNorm, 90)}` : makeSnippet(clip.query, queryNorm),
      meta: `${clip.sourceApp} · ${clip.action}`,
      score: Math.max(0.55, scoreTextMatch(`${clip.query} ${clip.note}`, queryNorm, tokens)),
      ts: clip.createdAt,
    });
  }
  counts.clip = pastClips.length;

  // 6. 本地外部挂载目录（Obsidian / Markdown / 代码 FTS5 索引）
  if (sources.vault) {
    try {
      const vaultHits = sources.vault.search(query, maxPerSource);
      hits.push(...vaultHits);
      counts.vault = vaultHits.length;
    } catch {
      counts.vault = 0;
    }
  }

  hits.sort((a, b) => b.score - a.score || b.ts - a.ts);
  return { items: hits, counts };
}

function mapZhihuItem(item: ZhihuSearchItem): ZhihuQuickHitDTO {
  return {
    title: item.Title,
    author: item.AuthorName || '知乎用户',
    contentType: item.ContentType || 'answer',
    contentId: item.ContentID || '',
    excerpt: item.ContentText.slice(0, 260),
    url: item.Url,
    votes: item.VoteUpCount,
    comments: item.CommentCount,
    topComments: (item.CommentInfoList ?? []).slice(0, 2).map((c) => c.Content),
  };
}

function buildDemoZhihuHits(query: string): ZhihuQuickHitDTO[] {
  const safe = query.slice(0, 36);
  return [
    {
      title: `关于「${safe}」，一线实践者最容易踩的三个误区是什么？`,
      author: '示例答主 · 林知行',
      contentType: 'answer',
      contentId: 'demo-1',
      excerpt: `讨论「${safe}」时，高赞共识往往集中在效率本身，却忽略了上下文切换与沉淀成本。真正拉开差距的是把零散检索沉淀成可复用的结构化笔记。`,
      url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}`,
      votes: 1286,
      comments: 94,
      topComments: ['确实，查完不记等于白查。'],
    },
    {
      title: `为什么越来越多人开始重新审视「${safe}」的长期价值？`,
      author: '示例答主 · 陈默',
      contentType: 'article',
      contentId: 'demo-2',
      excerpt: `复盘过去两年围绕「${safe}」的讨论可以发现，从工具热潮回到工作流闭环，关键在于减少打断、保留个人判断与真实证据。`,
      url: `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(query)}`,
      votes: 642,
      comments: 41,
      topComments: [],
    },
  ];
}

export async function runQuickSearch(input: {
  query: string;
  primaryMode?: 'zhihu' | 'local';
  sourceApp?: string;
  captureMethod?: SelectionSourceKind;
  demoMode?: boolean;
  skipRecord?: boolean;
  zhihuCount?: number;
  zhihuCli: Pick<ZhihuCli, 'searchZhihu'>;
  sqlite: Pick<SqliteMemoryStore, 'search' | 'listDrafts' | 'listDiary'>;
  selectionStore: SelectionStore;
  holdings?: HoldingDTO[];
  ledger?: Pick<LedgerSnapshotDTO, 'positions' | 'reviews' | 'plans' | 'txs'> | null;
  vault?: Pick<LocalVaultIndex, 'search'> | null;
}): Promise<QuickSearchResultDTO> {
  const startedAt = Date.now();
  const query = input.query.trim();
  if (!query) throw new Error('请输入或划选要搜索的内容');

  const primaryMode = input.primaryMode ?? 'zhihu';
  const sourceApp = (input.sourceApp ?? 'unknown').trim().toLowerCase() || 'unknown';
  const captureMethod = input.captureMethod ?? 'manual';

  // 先并行跑本地全库秒搜（<5ms）与知乎快搜（放第一位！）
  const local = searchLocalCorpus(query, {
    sqlite: input.sqlite,
    selectionStore: input.selectionStore,
    holdings: input.holdings,
    ledger: input.ledger,
    vault: input.vault,
  });

  let zhihuItems: ZhihuQuickHitDTO[] = [];
  let zhihuSource: QuickSearchResultDTO['zhihu']['source'] = 'live';
  let zhihuError: string | undefined;

  if (input.demoMode) {
    zhihuItems = buildDemoZhihuHits(query);
    zhihuSource = 'demo';
  } else {
    try {
      const raw = await input.zhihuCli.searchZhihu(query, input.zhihuCount ?? 6);
      zhihuItems = raw.map(mapZhihuItem);
      zhihuSource = 'live';
    } catch (err) {
      zhihuError = err instanceof Error ? err.message : String(err);
      const cachedSnapshot = input.selectionStore.getLatestSnapshot(query);
      if (cachedSnapshot?.length) {
        zhihuItems = cachedSnapshot;
        zhihuSource = 'cache';
      } else {
        zhihuItems = [];
        zhihuSource = 'offline';
      }
    }
  }

  const action: SelectionActionKind = primaryMode === 'local' ? 'local_search' : 'zhihu_search';
  const record: SelectionRecordDTO = input.skipRecord
    ? {
      id: 0,
      query,
      normalizedQuery: normalizeQueryKey(query),
      action,
      sourceApp,
      captureMethod,
      zhihuHits: zhihuItems.length,
      localHits: local.items.length,
      note: '',
      pinned: false,
      zhihuSnapshot: zhihuItems,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    : input.selectionStore.record({
      query,
      action,
      sourceApp,
      captureMethod,
      zhihuHits: zhihuItems.length,
      localHits: local.items.length,
      zhihuSnapshot: zhihuItems,
    });

  return {
    query,
    primaryMode,
    sourceApp,
    captureMethod,
    zhihu: {
      items: zhihuItems,
      source: zhihuSource,
      ...(zhihuError ? { error: zhihuError } : {}),
    },
    local,
    record,
    elapsedMs: Math.max(1, Date.now() - startedAt),
  };
}

function previewLabel(text: string, max = 18): string {
  const single = text.replace(/\s+/g, ' ').trim();
  const chars = [...single];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : single;
}

/**
 * 构建系统原生右键风格弹出菜单描述（严格按用户要求：知乎快搜放第一位！）
 */
export function buildSelectionMenuDescriptor(input: {
  selectedText: string;
  topKeywords: SelectionFrequencyDTO[];
  autoFloatEnabled: boolean;
  holdingNames?: string[];
  macros?: SelectionMacroDTO[];
  basketCount?: number;
  captureHotkey?: string;
}): SelectionMenuDescriptorItem[] {
  const clean = input.selectedText.trim();
  const short = previewLabel(clean, 16);
  const stockCode = extractStockCode(clean);
  const matchedHolding = !stockCode && input.holdingNames?.some(
    (name) => name && (clean.includes(name) || name.includes(clean)),
  );
  const macros = input.macros?.length ? input.macros : BUILTIN_MACROS;

  const items: SelectionMenuDescriptorItem[] = [];

  if (clean) {
    // 第一位：知乎快搜
    items.push({
      type: 'action',
      id: 'zhihu_search',
      label: `知乎快搜「${short}」`,
      action: 'zhihu_search',
      query: clean,
    });
    // 第二位：本地全库秒搜（含挂载笔记目录）
    items.push({
      type: 'action',
      id: 'local_search',
      label: `本地全库秒搜「${short}」`,
      action: 'local_search',
      query: clean,
    });
    // 第三位：不切窗口后台静默囤进素材篮并顺手查知乎
    items.push({
      type: 'action',
      id: 'basket',
      label: `囤进素材篮（后台静默搜知乎${input.basketCount ? ` · 已有 ${input.basketCount} 条` : ''}）`,
      action: 'basket',
      query: clean,
    });
    if (macros.length > 0) {
      items.push({
        type: 'submenu',
        id: 'macros',
        label: '划词一键连招',
        submenu: macros.map((macro) => ({
          type: 'action' as const,
          id: `macro:${macro.id}`,
          label: `${macro.name}${macro.silent ? '（静默）' : ''}`,
          macroId: macro.id,
          query: clean,
        })),
      });
    }
    items.push({ type: 'separator' });
    items.push({
      type: 'action',
      id: 'clip',
      label: '仅记录摘录（静默保存）',
      action: 'clip',
      query: clean,
    });
    items.push({
      type: 'action',
      id: 'memory',
      label: '存入共同记忆',
      action: 'memory',
      query: clean,
    });
    items.push({
      type: 'action',
      id: 'draft',
      label: '塞进草稿台素材篮',
      action: 'draft',
      query: clean,
    });
    items.push({
      type: 'action',
      id: 'chat',
      label: '问刘看山聊聊这段',
      action: 'chat',
      query: clean,
    });
    if (stockCode || matchedHolding) {
      items.push({
        type: 'action',
        id: 'stock',
        label: `查持仓与复盘「${short}」`,
        action: 'stock',
        query: clean,
      });
    }
    items.push({ type: 'separator' });
  }

  if (input.topKeywords.length > 0) {
    items.push({
      type: 'submenu',
      id: 'recent_top',
      label: '高频与最近划词',
      submenu: input.topKeywords.slice(0, 8).map((kw) => ({
        type: 'action' as const,
        id: `history:${kw.normalizedQuery}`,
        label: `${previewLabel(kw.displayQuery, 18)} (${kw.count}次)`,
        action: 'zhihu_search' as const,
        query: kw.displayQuery,
      })),
    });
  }

  items.push({
    type: 'action',
    id: 'open_quick_capture',
    label: `极速记一句闪念 (${input.captureHotkey || 'Alt+N'})`,
  });
  items.push({
    type: 'action',
    id: 'open_studio_quicksearch',
    label: '打开「划词快搜」工作台',
  });
  items.push({
    type: 'action',
    id: 'toggle_auto_float',
    label: input.autoFloatEnabled ? '暂停划词松手浮条' : '开启划词松手浮条',
  });

  return items;
}
