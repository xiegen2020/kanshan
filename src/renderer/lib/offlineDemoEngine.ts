import { computeAttributions, computeEquityCurve, computeReviewHeat, replayFifoLedger } from '../../core/stock/ledgerMath';
import type {
  ActivityCategory,
  ActivityHeatmapQueryDTO,
  ActivityHeatmapSnapshotDTO,
  AppStatusDTO,
  AudioMode,
  BasketItemDTO,
  CleanDraftFormatMode,
  CommentCardDTO,
  CommentSourceMode,
  CommentsFetchResult,
  CompanionRhythmSnapshotDTO,
  CompanionSettingsDTO,
  ConflictPairDTO,
  CrossPostPlatform,
  CrossPostResultDTO,
  DailyHeatmapCellDTO,
  DiaryComicDTO,
  DiaryComicLayout,
  DiaryComicPageDTO,
  DiaryComicPanelDTO,
  DiaryDTO,
  DiaryScheduleEventDTO,
  DraftCoverDTO,
  DraftCoverInputDTO,
  DraftFramework,
  DraftResearchInputDTO,
  DraftResearchResultDTO,
  DraftResearchSource,
  DraftRevisionDTO,
  DraftStatus,
  DreamDTO,
  FeedLogDTO,
  FocusSnapshotDTO,
  FullDraftDTO,
  GenerateDiaryComicInputDTO,
  GlobalReviseDraftInputDTO,
  HoldingDTO,
  HotTopicCardDTO,
  HotTopicSummaryDTO,
  InboxImageDTO,
  InstallSkillInputDTO,
  JournalPayloadDTO,
  LedgerAiReviewDTO,
  LedgerPositionDTO,
  LedgerSnapshotDTO,
  LocalSearchHitDTO,
  LocalSearchSource,
  LocalVaultStatusDTO,
  ManualDraftEditInputDTO,
  MarkdownExportResultDTO,
  MaterialDTO,
  MaterialSourceKind,
  McpPresetDTO,
  McpServerDTO,
  MemoryDTO,
  MemoryKind,
  PetBubbleDTO,
  PlanStatus,
  ProactiveCallScene,
  ProactiveCallTriggerResultDTO,
  QuickCaptureInputDTO,
  QuickCaptureResultDTO,
  QuickSearchResultDTO,
  QuickSearchSettingsDTO,
  QuickSearchSnapshotDTO,
  RecordTradeInputDTO,
  ReplyCoachDTO,
  SaveTradePlanInputDTO,
  SaveTradeReviewInputDTO,
  SelectionActionKind,
  SelectionRecordDTO,
  SelectionSourceKind,
  SkillDTO,
  SkinId,
  StockCompanionSettingsDTO,
  StockPulseSnapshotDTO,
  StockSnapshotDTO,
  StyleCardDTO,
  ThsMcpConnectInputDTO,
  ThsMcpConnectResultDTO,
  ThsMcpStatusDTO,
  ThsSyncResultDTO,
  TimePeriodLabel,
  TradePlanDTO,
  TradeReviewDTO,
  TradeTxDTO,
  TurnProgressEventDTO,
  TurnResponse,
  UserTurnRequest,
  ViewpointCardDTO,
  WritingProfileDTO,
  ZhihuDigestDTO,
  ZhihuMeOverviewDTO,
  ZhihuQuestionAnswerDTO,
  ZhihuQuestionRecDTO,
  ZhihuQuickHitDTO,
  ZhihuSearchItemDTO,
  ZhihuZhidaAnswerDTO,
} from '../../shared/apiTypes';
import {
  DEMO_COMIC_REL_PATH,
  DEMO_COMMENT_CARDS,
  DEMO_DIARY_SEED,
  DEMO_FEEDS_SEED,
  DEMO_HOT_TOPICS,
  DEMO_MEMORIES_SEED,
  DEMO_ME_OVERVIEW,
  DEMO_QUESTIONS,
  DEMO_RAW_COMMENTS,
  DEMO_STYLE_CARD,
  buildDemoQuestionAnswers,
  buildDemoZhidaAnswer,
  buildDemoZhihuQuickHits,
  decideOfflineChatTurn,
  getDemoStockQuotes,
  pickDemoHotTopic,
  searchDemoZhihu,
} from '../../core/offline/demoCatalog';
import { VOICE_PRESETS } from '../../core/voice/bridge';
import { findBannedPhrases } from '../../core/persona';
import { evaluateCrisisGuard } from '../../core/safety/crisisGuard';

import { DEMO_CALL_DRAFT_ID, DEMO_CALL_DRAFT_SAVED, DEMO_CALL_SCRIPT, updateDemoCallDraft } from '../../core/offline/demoCall';
import { speakOffline, stopOfflineSpeech } from './offlineSpeech';
import { BUILTIN_MACROS as DEFAULT_MACROS, runSelectionMacro } from '../../core/quicksearch/macros';
import { DEMO_DIARIES, DEMO_DREAMS, DEMO_HOLDINGS, DEMO_MCP_SERVERS,
  buildDemoDrafts, demoActivity, demoClips, demoDay, demoPrices, demoLedgerSeed, demoWritingRules } from '../../core/offline/demoWorkspace';

const STORAGE_KEY = 'kanshan:offline-demo:state:v2';
const STOCK_DISCLAIMER = '仅作个人交易记录与情绪复盘演示，数据为离线模拟行情，不构成任何投资建议。';

const BUILTIN_SKILLS: SkillDTO[] = [
  {
    name: 'zhihu-hot-gap',
    description: '分析知乎热榜共识与尚未被写透的反方缺口',
    whenToUse: '寻找知乎高互动选题或热榜角度时',
    tools: ['hot_topics', 'zhihu_search'],
    loaded: true,
    source: 'builtin',
  },
  {
    name: 'reply-coach',
    description: '报人不报数，结合共同记忆帮你找到真心想回的角度',
    whenToUse: '回应读者长评或情绪追问时',
    tools: ['read_comments', 'suggest_reply'],
    loaded: true,
    source: 'builtin',
  },
  {
    name: 'draft-studio',
    description: '分节起草带引用锚点的知乎长文，并自动过 AI 味审校',
    whenToUse: '把口述和评论素材落成结构化草稿时',
    tools: ['write_draft'],
    loaded: true,
    source: 'builtin',
  },
  {
    name: 'stock-ledger-companion',
    description: '只做情绪降温与纪律核对，严格涨红跌绿且不荐股',
    whenToUse: '收盘复盘或持仓波动时',
    tools: ['stock_snapshot'],
    loaded: false,
    source: 'builtin',
  },
];

const BUILTIN_MCP_PRESETS: McpPresetDTO[] = [
  {
    id: 'demo-local-tools',
    label: '内置离线示例工具',
    badge: '只读演示',
    description: '演示桌面端 stdio MCP 协议接入形态（浏览器纯离线版仅模拟状态）',
    transport: 'stdio',
    command: 'node',
    args: ['scripts/mcp-demo.mjs'],
    readOnly: true,
  },
];

const POKE_REACTIONS: Array<{ state: string; reply: string }> = [
  { state: 'surprised', reply: '哎呀，短尾巴被你戳得抖了一下。' },
  { state: 'greet', reply: '刘看山在呢，要不要顺手看看王小明那条长评论？' },
  { state: 'celebrating', reply: '再戳一下，刘看山就把今天的灵感纸条递给你。' },
  { state: 'thinking', reply: '嗯？是不是突然想到一个新标题，快记下来吧。' },
];

const FEED_REPLIES: Record<string, string> = {
  新鲜北冰洋鳕鱼: '是新鲜的北冰洋鳕鱼，刘看山吃得很认真。',
  冰镇小银鱼: '冰冰凉的，刘看山留着慢慢吃。',
  热牛奶: '有点烫鼻子，刘看山先吹两口。',
};

interface OfflineDemoState {
  skin: SkinId;
  demoMode: boolean;
  audioMode: AudioMode;
  voiceSpeaker: string;
  manualDnd: boolean;
  pokeCount: number;
  nextId: number;
  pastedComments: CommentCardDTO[];
  memories: MemoryDTO[];
  feeds: FeedLogDTO[];
  diaries: DiaryDTO[];
  dreams: DreamDTO[];
  drafts: FullDraftDTO[];
  writingProfile: WritingProfileDTO;
  inbox: InboxImageDTO[];
  holdings: HoldingDTO[];
  cash: number;
  txs: TradeTxDTO[];
  reviews: TradeReviewDTO[];
  plans: TradePlanDTO[];
  records: SelectionRecordDTO[];
  basket: BasketItemDTO[];
  quickSearchSettings: QuickSearchSettingsDTO;
  companionSettings: CompanionSettingsDTO;
  stockCompanionSettings: StockCompanionSettingsDTO;
  skills: SkillDTO[];
  mcpServers: McpServerDTO[];
  sentNudgesToday: number;
  sentCallsToday: number;
}

type OfflineChannelMap = {
  onSpriteState: string;
  onSay: string;
  onRichBubble: PetBubbleDTO;
  onStudioHandoff: unknown;
  onSkinChange: SkinId;
  onTurnProgress: TurnProgressEventDTO;
  onAppEvent: string;
  onVoiceTranscript: { role: 'user' | 'assistant'; text: string; final: boolean };
};

const listeners = new Map<string, Set<(payload: unknown) => void>>();

function emit<K extends keyof OfflineChannelMap>(channel: K, payload: OfflineChannelMap[K]): void {
  const set = listeners.get(channel);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(payload);
    } catch {
      // listener errors never break demo engine
    }
  }
}

export function subscribeOffline<K extends keyof OfflineChannelMap>(
  channel: K,
  listener: (payload: OfflineChannelMap[K]) => void,
): () => void {
  let set = listeners.get(channel);
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
  }
  const wrapped = listener as (payload: unknown) => void;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}

function todayIso(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function resolveDemoAssetUrl(relPath: string): string {
  return `./pet-sprites/${relPath}`;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function renderBrowserDreamSvg(caption: string, idx: number): string {
  const palettes = [
    ['#E9F1F7', '#C8DCEF', '#6D8DB5', '#1F2A38'],
    ['#F4EFE6', '#DDE6F2', '#D99B58', '#222B3A'],
    ['#EFECE6', '#C9D6E8', '#52719B', '#1B222C'],
  ];
  const [bg1, bg2, accent, ink] = palettes[idx % palettes.length];
  const line = escapeXml(caption.slice(0, 34));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs>
    <rect width="640" height="420" rx="20" fill="url(#sky)"/>
    <circle cx="515" cy="92" r="42" fill="#FFFDF8" opacity="0.9"/>
    <circle cx="120" cy="78" r="3" fill="${ink}" opacity="0.28"/>
    <circle cx="192" cy="112" r="2.2" fill="${ink}" opacity="0.25"/>
    <circle cx="390" cy="64" r="2.8" fill="${ink}" opacity="0.22"/>
    <path d="M0 315 Q160 278 320 312 T640 298 L640 420 L0 420 Z" fill="#FFFFFF" opacity="0.72"/>
    <g transform="translate(260, 180)">
      <ellipse cx="60" cy="118" rx="44" ry="12" fill="${accent}" opacity="0.18"/>
      <path d="M28 52 C24 22 44 12 60 12 C76 12 96 22 92 52 L102 108 C104 118 96 122 60 122 C24 122 16 118 18 108 Z" fill="#FFFFFF" stroke="${ink}" stroke-width="3"/>
      <polygon points="34,26 42,4 54,18" fill="#FFFFFF" stroke="${ink}" stroke-width="3" stroke-linejoin="round"/>
      <polygon points="86,26 78,4 66,18" fill="#FFFFFF" stroke="${ink}" stroke-width="3" stroke-linejoin="round"/>
      <circle cx="48" cy="46" r="3.5" fill="${ink}"/>
      <circle cx="72" cy="46" r="3.5" fill="${ink}"/>
      <circle cx="60" cy="60" r="11" fill="${ink}"/>
      <circle cx="104" cy="96" r="12" fill="#FFFFFF" stroke="${ink}" stroke-width="3"/>
    </g>
    <text x="320" y="378" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="14" fill="${ink}" opacity="0.85">${line}</text>
  </svg>`;
  return svgToDataUrl(svg);
}

function renderBrowserComicSvg(title: string, items: DiaryComicPanelDTO[], cols: 1 | 2, rows: 1 | 2 | 3): string {
  const pad = 28;
  const headerH = 66;
  const gap = 18;
  const cellW = cols === 1 ? 700 : 340;
  const cellH = rows === 1 ? 420 : rows === 2 ? 320 : 250;
  const width = pad * 2 + cols * cellW + (cols - 1) * gap;
  const height = headerH + pad + rows * cellH + (rows - 1) * gap + pad;
  const tints = ['#F7F2E7', '#EDF3F8', '#F5EFEA', '#EFF4EE', '#F3EFF8', '#F9F3E3'];
  const cells = items.slice(0, cols * rows).map((item, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    const x = pad + c * (cellW + gap);
    const y = headerH + r * (cellH + gap);
    const bg = tints[idx % tints.length];
    const line1 = escapeXml(item.text.slice(0, 18));
    const line2 = escapeXml(item.text.slice(18, 36));
    return `<g transform="translate(${x},${y})">
      <rect width="${cellW}" height="${cellH}" rx="16" fill="${bg}" stroke="#233042" stroke-width="2.5"/>
      <rect x="14" y="14" width="84" height="24" rx="12" fill="#FFFDF8" stroke="#233042" stroke-width="1.5"/>
      <text x="56" y="30" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="12" font-weight="600" fill="#233042">${String(item.index).padStart(2, '0')} ${escapeXml(item.period)}</text>
      <g transform="translate(${Math.round(cellW / 2 - 42)}, ${Math.round(cellH / 2 - 42)}) scale(0.72)">
        <path d="M28 52 C24 22 44 12 60 12 C76 12 96 22 92 52 L102 108 C104 118 96 122 60 122 C24 122 16 118 18 108 Z" fill="#FFFFFF" stroke="#233042" stroke-width="3"/>
        <polygon points="34,26 42,4 54,18" fill="#FFFFFF" stroke="#233042" stroke-width="3" stroke-linejoin="round"/>
        <polygon points="86,26 78,4 66,18" fill="#FFFFFF" stroke="#233042" stroke-width="3" stroke-linejoin="round"/>
        <circle cx="48" cy="46" r="3.5" fill="#233042"/>
        <circle cx="72" cy="46" r="3.5" fill="#233042"/>
        <circle cx="60" cy="60" r="10" fill="#233042"/>
      </g>
      <rect x="16" y="${cellH - 64}" width="${cellW - 32}" height="50" rx="10" fill="#FFFFFF" opacity="0.92"/>
      <text x="${Math.round(cellW / 2)}" y="${cellH - 42}" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="13" fill="#1F2A38">${line1}</text>
      ${line2 ? `<text x="${Math.round(cellW / 2)}" y="${cellH - 22}" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="13" fill="#1F2A38">${line2}</text>` : ''}
    </g>`;
  }).join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" rx="20" fill="#FAF6EE"/>
    <text x="${Math.round(width / 2)}" y="42" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" font-weight="700" fill="#1F2A38">${escapeXml(title)}</text>
    ${cells}
  </svg>`;
  return svgToDataUrl(svg);
}

function createInitialState(): OfflineDemoState {
  const now = Date.now();
  const today = todayIso(0);
  const diaries: DiaryDTO[] = DEMO_DIARIES.map((diary, index) => {
    const curated = index === 0;
    const rows = curated ? 3 as const : 2 as const;
    const date = demoDay(-index, now);
    const createdAt = now - (index * 24 + 1) * 3600_000;
    const panelItems: DiaryComicPanelDTO[] = diary.panels.map((text, panel) => ({
      index: panel + 1,
      period: panel === diary.panels.length - 1 ? '晚上' : panel < 2 ? '下午' : '傍晚',
      text: text.replace(/^\d+\s*\S+：/, ''),
    }));
    const imageFile = curated ? 'diary-comic-sample.jpg' : '';
    const imageUrl = curated ? resolveDemoAssetUrl(DEMO_COMIC_REL_PATH) : renderBrowserComicSvg(diary.comicTitle, panelItems, 2, rows);
    const page = {
      imageFile, imageUrl, cols: 2 as const, rows, panelItems,
      prompt: diary.comicTitle, source: curated ? 'seedream' as const : 'comic-svg' as const,
      usedReference: curated, createdAt,
    };
    return {
      id: index + 1, date, content: diary.content, mood: diary.mood, createdAt,
      comic: { ...page, style: curated ? 'six-panel' : 'four-panel', title: diary.comicTitle, panels: diary.panels, pages: [page] },
    };
  });

  const memories: MemoryDTO[] = DEMO_MEMORIES_SEED.map((m, idx) => ({
    id: idx + 1,
    kind: m.kind,
    subject: m.subject,
    content: m.content,
    importance: m.importance,
    confidence: 0.95,
    happenedAt: today,
    dueAt: m.dueAt,
    createdAt: now - (idx + 1) * 3600_000,
    updatedAt: now - (idx + 1) * 3600_000,
    lastHitAt: idx === 0 ? now - 1200_000 : null,
    hitCount: idx === 0 ? 3 : 1,
    pinned: m.pinned,
    status: 'active',
  }));

  const feeds: FeedLogDTO[] = DEMO_FEEDS_SEED.map((f, idx) => ({
    id: idx + 1,
    food: f.food,
    reply: f.reply,
    createdAt: now - (idx + 2) * 1800_000,
  }));

  const defaultRules = demoWritingRules(now);
  const { txs, reviews, plans, cash } = demoLedgerSeed(now);
  const clips = demoClips(now);
  const records: SelectionRecordDTO[] = clips.map(({ query, sourceApp, note, pinned, zhihuSnapshot, now: ts }, index) => ({
    id: 401 + index, query, normalizedQuery: query.toLowerCase(), action: 'zhihu_search', sourceApp,
    captureMethod: 'manual', zhihuHits: zhihuSnapshot.length, localHits: 0, note, pinned,
    zhihuSnapshot, createdAt: ts, updatedAt: ts,
  }));
  const basket: BasketItemDTO[] = clips.slice(0, 5).map(({ query, sourceApp, note, tags, zhihuSnapshot, now: ts }, index) => ({
    id: 501 + index, query, sourceApp, note, tags, zhihuStatus: 'ready', zhihuSnapshot,
    createdAt: ts, updatedAt: ts,
  }));

  return {
    skin: 'anime',
    demoMode: true,
    audioMode: 'speaker',
    voiceSpeaker: VOICE_PRESETS[0]?.id ?? 'zh_female_vv_jupiter_bigtts',
    manualDnd: false,
    pokeCount: 0,
    nextId: 1000,
    pastedComments: [],
    memories,
    feeds,
    diaries,
    dreams: DEMO_DREAMS.map(({ path, caption, prompt }, index) => ({
      id: 'dream-demo-' + (index + 1), date: demoDay(-index, now), caption, prompt,
      imageDataUrl: resolveDemoAssetUrl(path), source: 'seedream', createdAt: now - (index * 24 + 10) * 3600_000,
    })),
    drafts: buildDemoDrafts(),
    writingProfile: {
      styleCard: DEMO_STYLE_CARD,
      rules: defaultRules,
      hardRules: defaultRules.filter((r) => r.hard),
      softHints: defaultRules.filter((r) => !r.hard),
      updatedAt: now,
    },
    inbox: [],
    holdings: DEMO_HOLDINGS.map((holding) => ({ ...holding })),
    cash,
    txs,
    reviews,
    plans,
    records,
    basket,
    quickSearchSettings: {
      enabled: true,
      autoFloatTrigger: true,
      hotkey: 'Alt+Q',
      captureHotkey: 'Alt+C',
      respectFocusQuiet: true,
      minChars: 2,
      maxChars: 120,
      excludedApps: ['1Password', 'KeePass'],
      vaultDirs: [],
      macros: DEFAULT_MACROS,
    },
    companionSettings: {
      enabled: true,
      dailyCap: 4,
      quietFromHour: 23,
      quietToHour: 8,
      minIdleSec: 120,
      maxIdleSec: 900,
      callInviteEnabled: true,
      callDailyCap: 2,
      callRingtone: true,
    },
    stockCompanionSettings: {
      enabled: true,
      dropThresholdPct: -3,
      surgeThresholdPct: 4,
      dailyCap: 2,
    },
    skills: BUILTIN_SKILLS.map((s) => ({ ...s })),
    mcpServers: DEMO_MCP_SERVERS.map((server) => ({ ...server })),
    sentNudgesToday: 1,
    sentCallsToday: 0,
  };
}

let cachedState: OfflineDemoState | null = null;

function getState(): OfflineDemoState {
  if (cachedState) return cachedState;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OfflineDemoState>;
      cachedState = { ...createInitialState(), ...parsed };
      return cachedState;
    }
  } catch {
    // ignore corrupted localStorage
  }
  cachedState = createInitialState();
  return cachedState;
}

function saveState(): void {
  if (!cachedState) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cachedState));
  } catch {
    // ignore storage quota
  }
}

export function resetOfflineDemoState(): void {
  cachedState = createInitialState();
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  saveState();
  emit('onSkinChange', cachedState.skin);
  emit('onAppEvent', 'demo:reset');
}

function allocId(s: OfflineDemoState): number {
  s.nextId += 1;
  return s.nextId;
}

// ── 模拟语音电话演出引擎（浏览器纯离线免 Key 演示主镜头） ──
export type SimulatedDesktopScene = 'zhihu' | 'coding' | 'stock';

let simVoiceState = 'idle';
let simMicMuted = false;
let simTimers: number[] = [];
let lastCallScene: ProactiveCallScene = 'checkin';
let simDesktopScene: SimulatedDesktopScene = 'zhihu';

export function emitOfflineEvent<K extends keyof OfflineChannelMap>(channel: K, payload: OfflineChannelMap[K]): void {
  emit(channel, payload);
}

export function setSimulatedDesktopScene(scene: SimulatedDesktopScene): FocusSnapshotDTO {
  simDesktopScene = scene;
  const s = getState();
  emit('onSpriteState', scene === 'coding' ? 'working' : scene === 'stock' ? 'thinking' : 'idle');
  emit('onAppEvent', 'focus:changed');
  const now = Date.now();
  const isQuiet = s.manualDnd || scene === 'coding';
  return {
    state: s.manualDnd ? 'dnd' : scene === 'coding' ? 'focus' : scene === 'stock' ? 'distracted' : 'normal',
    score: s.manualDnd ? 92 : scene === 'coding' ? 88 : scene === 'stock' ? 54 : 42,
    manualDnd: s.manualDnd,
    shouldQuiet: isQuiet,
    category: scene === 'coding' ? 'work' : scene === 'stock' ? 'entertainment' : 'unknown',
    reasons: [
      s.manualDnd
        ? '已开启手动勿扰静音，刘看山收起主动冒泡'
        : scene === 'coding'
          ? '检测到专注写代码/深度工作，刘看山自动静默陪伴不打断'
          : scene === 'stock'
            ? '检测到看盘波动期，刘看山开启温和情绪护栏与止损纪律提醒'
            : '正在浏览知乎讨论，刘看山可随时划词查证与接话',
    ],
    contentProtection: true,
    recent: [{
      ts: now,
      category: scene === 'coding' ? 'work' : 'unknown',
      state: s.manualDnd ? 'dnd' : scene === 'coding' ? 'focus' : 'normal',
      score: scene === 'coding' ? 88 : 52,
      reason: scene === 'coding' ? 'VS Code · 深度编码模拟' : scene === 'stock' ? '行情看板 · 情绪看护模拟' : '知乎阅读窗 · 划词查证模拟',
    }],
  };
}

export function getSimulatedDesktopScene(): SimulatedDesktopScene {
  return simDesktopScene;
}

export function buildCloudContextSnapshot(activeStep?: string) {
  const s = getState();
  const quotes = getDemoStockQuotes(s.holdings.map((h) => h.symbol));
  const qMap = new Map(quotes.map((q) => [q.symbol.toLowerCase(), q]));
  return {
    memories: s.memories
      .filter((m) => m.kind !== 'boundary' && m.status === 'active')
      .slice(0, 8)
      .map((m) => ({ kind: m.kind, subject: m.subject, content: m.content })),
    boundaries: s.memories
      .filter((m) => m.kind === 'boundary' && m.status === 'active')
      .slice(0, 8)
      .map((m) => `${m.subject}：${m.content}`),
    draftTitles: s.drafts.slice(0, 5).map((d) => d.title),
    holdings: s.holdings.slice(0, 6).map((h) => {
      const q = qMap.get(h.symbol.toLowerCase());
      const price = q?.price ?? h.cost;
      return {
        symbol: h.symbol,
        name: q?.name ?? h.name,
        dayChangePct: q?.changePct ?? 0,
        floatPnl: Number(((price - h.cost) * h.shares).toFixed(2)),
      };
    }),
    activeStep,
  };
}

export function applyCloudSideEffects(ops: {
  memoryOps?: Array<{ kind: MemoryKind; subject: string; content: string }>;
  draftOps?: Array<{ title?: string; note: string; citation?: string }>;
}): void {
  const s = getState();
  const now = Date.now();
  let memChanged = false;
  let draftChanged = false;

  if (ops.memoryOps?.length) {
    for (const op of ops.memoryOps) {
      s.memories.unshift({
        id: allocId(s),
        kind: op.kind,
        subject: op.subject.slice(0, 24),
        content: op.content.slice(0, 200),
        importance: op.kind === 'boundary' ? 5 : 4,
        confidence: 1,
        happenedAt: todayIso(0),
        dueAt: op.kind === 'promise' ? now + 6 * 3600_000 : null,
        createdAt: now,
        updatedAt: now,
        lastHitAt: null,
        hitCount: 0,
        pinned: op.kind === 'boundary',
        status: 'active',
      });
      memChanged = true;
    }
  }

  if (ops.draftOps?.length) {
    for (const op of ops.draftOps) {
      const existing = s.drafts.find((d) => d.id === DEMO_CALL_DRAFT_ID) ?? s.drafts[0];
      if (existing) {
        const cite = (op.citation || 'c3').replace(/^\[|\]$/g, '');
        const line = `通话/对话补记：${op.note} [${cite}]`;
        const first = existing.sections[0];
        if (first && !existing.markdown.includes(op.note)) {
          const updatedFirst = {
            ...first,
            content: `${first.content}\n\n${line}`,
            citations: [...new Set([...first.citations, cite])],
          };
          const updatedDraft: FullDraftDTO = {
            ...existing,
            title: op.title || existing.title,
            sections: [updatedFirst, ...existing.sections.slice(1)],
            markdown: existing.markdown.replace(first.content, updatedFirst.content),
          };
          s.drafts = [updatedDraft, ...s.drafts.filter((d) => d.id !== updatedDraft.id)];
          draftChanged = true;
        }
      }
    }
  }

  if (memChanged || draftChanged) saveState();
  if (memChanged) emit('onAppEvent', 'memory:changed');
  if (draftChanged) emit('onAppEvent', 'draft:saved');
}

export function applyCloudDiaryContent(content: string, mood: string): DiaryDTO {
  const s = getState();
  const today = todayIso(0);
  const existing = s.diaries.find((d) => d.date === today);
  const entry: DiaryDTO = existing
    ? { ...existing, content, mood }
    : { id: allocId(s), date: today, content, mood, createdAt: Date.now() };
  s.diaries = [entry, ...s.diaries.filter((d) => d.date !== today)];
  saveState();
  emit('onAppEvent', 'diary:changed');
  return entry;
}

export function pushCallTranscript(role: 'user' | 'assistant', text: string, opts?: { speak?: boolean }): void {
  if (simVoiceState === 'idle') {
    simVoiceState = role === 'assistant' ? 'speaking' : 'listening';
    emit('onAppEvent', 'voice:state');
  }
  emit('onVoiceTranscript', { role, text, final: true });
  if (role === 'assistant') {
    simVoiceState = 'speaking';
    emit('onSpriteState', 'calling');
    emit('onAppEvent', 'voice:state');
    if (opts?.speak !== false) speakOffline(text);
    const t = window.setTimeout(() => {
      if (simVoiceState === 'speaking') {
        simVoiceState = 'listening';
        emit('onSpriteState', 'idle');
        emit('onAppEvent', 'voice:state');
      }
    }, Math.min(5200, Math.max(2200, text.length * 95)));
    simTimers.push(t);
  }
}

export async function runLocalCallTurn(text: string): Promise<{
  reply: string;
  toolCalls: TurnResponse['toolCalls'];
  openTab?: 'zhihu' | 'draft' | 'memory' | 'stock' | 'journal';
}> {
  const s = getState();
  const q = text.trim();
  clearSimTimers();
  simVoiceState = 'listening';
  emit('onSpriteState', 'searching');
  emit('onAppEvent', 'voice:state');

  const toolCalls: TurnResponse['toolCalls'] = [];
  let reply = '';
  let openTab: 'zhihu' | 'draft' | 'memory' | 'stock' | 'journal' | undefined;

  if (/热榜|知乎|搜索|查证|评论|王小明|直答/.test(q)) {
    const topic = pickDemoHotTopic(['大厂', '离职']) ?? DEMO_HOT_TOPICS[0];
    const comment = DEMO_COMMENT_CARDS[0];
    emit('onTurnProgress', { channel: 'voice', type: 'tool_start', name: 'hot_topics', args: '{"keywords":["大厂"]}', ts: Date.now() });
    await new Promise((r) => window.setTimeout(r, 240));
    toolCalls.push({
      name: 'hot_topics',
      args: '{"keywords":["大厂"]}',
      ok: true,
      result: { title: topic.title, consensus: topic.consensus, gap: topic.gap },
    });
    emit('onTurnProgress', { channel: 'voice', type: 'tool_end', name: 'hot_topics', ok: true, ts: Date.now() });

    emit('onTurnProgress', { channel: 'voice', type: 'tool_start', name: 'read_comments', args: '{"limit":1}', ts: Date.now() });
    await new Promise((r) => window.setTimeout(r, 220));
    toolCalls.push({
      name: 'read_comments',
      args: '{"limit":1}',
      ok: true,
      result: [{ id: comment.id, author: comment.author, quote: comment.quote }],
    });
    emit('onTurnProgress', { channel: 'voice', type: 'tool_end', name: 'read_comments', ok: true, ts: Date.now() });

    if (/草稿|写进|落笔|记下来/.test(q)) {
      emit('onTurnProgress', { channel: 'voice', type: 'tool_start', name: 'write_draft', args: '{"citation":"c3"}', ts: Date.now() });
      await new Promise((r) => window.setTimeout(r, 200));
      const draft = updateDemoCallDraft(s.drafts.find(({ id }) => id === DEMO_CALL_DRAFT_ID));
      s.drafts = [draft, ...s.drafts.filter(({ id }) => id !== draft.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      toolCalls.push({
        name: 'write_draft',
        args: '{"citation":"c3"}',
        ok: true,
        result: { id: draft.id, title: draft.title },
      });
      emit('onTurnProgress', { channel: 'voice', type: 'tool_end', name: 'write_draft', ok: true, ts: Date.now() });
      reply = '刘看山刚调了知乎热榜和王小明的评论：高赞都在聊离开后的自由，缺的是留任自救与现金流算账。已经顺手补进草稿第一节并标了 [c3]。';
      openTab = 'draft';
    } else {
      reply = `刘看山刚翻完知乎热榜《${topic.title}》：高赞共识是提前搭退路，但大家没写透留任者自救和家里反对怎么谈，正好能接住王小明 [c3] 的追问。`;
      openTab = 'zhihu';
    }
  } else if (/草稿|写进|落笔|整理/.test(q)) {
    emit('onTurnProgress', { channel: 'voice', type: 'tool_start', name: 'write_draft', args: '{"citation":"c3"}', ts: Date.now() });
    await new Promise((r) => window.setTimeout(r, 240));
    const draft = updateDemoCallDraft(s.drafts.find(({ id }) => id === DEMO_CALL_DRAFT_ID));
    s.drafts = [draft, ...s.drafts.filter(({ id }) => id !== draft.id)];
    saveState();
    emit('onAppEvent', 'draft:saved');
    toolCalls.push({ name: 'write_draft', args: '{"citation":"c3"}', ok: true, result: { id: draft.id, title: draft.title } });
    emit('onTurnProgress', { channel: 'voice', type: 'tool_end', name: 'write_draft', ok: true, ts: Date.now() });
    reply = DEMO_CALL_DRAFT_SAVED;
    openTab = 'draft';
  } else if (/持仓|股票|宁德|止损|亏|跌/.test(q)) {
    emit('onTurnProgress', { channel: 'voice', type: 'tool_start', name: 'stock_snapshot', args: '{}', ts: Date.now() });
    await new Promise((r) => window.setTimeout(r, 200));
    toolCalls.push({ name: 'stock_snapshot', args: '{}', ok: true, result: getDemoStockQuotes(['sz300750', 'hk00700']) });
    emit('onTurnProgress', { channel: 'voice', type: 'tool_end', name: 'stock_snapshot', ok: true, ts: Date.now() });
    reply = '刘看山核对过你的盘前计划：宁德时代还在 245 元止损线上方，先别盯分时图上头，按原定纪律来就好。';
    openTab = 'stock';
  } else {
    reply = '刘看山听见了。你可以直接让刘看山在电话里查知乎热榜、搜高赞观点，或者把刚刚这段直接落进草稿。';
  }

  emit('onTurnProgress', { channel: 'voice', type: 'done', ts: Date.now() });
  pushCallTranscript('assistant', reply, { speak: true });
  return { reply, toolCalls, openTab };
}

function clearSimTimers(): void {
  for (const id of simTimers) window.clearTimeout(id);
  simTimers = [];
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
}

function stopSimulatedVoiceCall(): void {
  clearSimTimers();
  simVoiceState = 'idle';
  simMicMuted = false;
  emit('onSpriteState', 'idle');
  emit('onAppEvent', 'voice:state');
}

function startSimulatedVoiceCall(openingScene?: string): void {
  clearSimTimers();
  simVoiceState = 'connecting';
  emit('onSpriteState', 'calling');
  emit('onAppEvent', 'voice:state');

  const script: Array<{ delay: number; role: 'assistant' | 'user'; text: string; state: 'speaking' | 'listening' }> =
    openingScene === 'stock-comfort'
      ? [
          {
            delay: 600,
            role: 'assistant',
            text: '刘看山看今天宁德时代波动有点大，先打个电话陪你喘口气，别急着盯分时图。',
            state: 'speaking',
          },
          {
            delay: 4200,
            role: 'user',
            text: '嗯，确实有点焦虑，帮我核对一下昨晚写的止损计划。',
            state: 'listening',
          },
          {
            delay: 7000,
            role: 'assistant',
            text: '你昨晚写的是跌破 245 才减半仓，现在还在 254.8 之上，按计划先不动就好。',
            state: 'speaking',
          },
        ]
      : DEMO_CALL_SCRIPT.map((step) => ({ ...step, state: step.role === 'assistant' ? 'speaking' : 'listening' }));

  for (const step of script) {
    const t = window.setTimeout(() => {
      simVoiceState = step.state;
      emit('onSpriteState', step.state === 'speaking' ? 'calling' : 'idle');
      emit('onAppEvent', 'voice:state');
      emit('onVoiceTranscript', { role: step.role, text: step.text, final: true });
      if (step.text === DEMO_CALL_DRAFT_SAVED) {
        const state = getState();
        const draft = updateDemoCallDraft(state.drafts.find(({ id }) => id === DEMO_CALL_DRAFT_ID));
        state.drafts = [draft, ...state.drafts.filter(({ id }) => id !== draft.id)];
        saveState();
        emit('onAppEvent', 'draft:saved');
      }
      if (step.role === 'assistant') speakOffline(step.text);
    }, step.delay);
    simTimers.push(t);
  }

  const endTimer = window.setTimeout(() => {
    simVoiceState = 'listening';
    emit('onSpriteState', 'idle');
    emit('onAppEvent', 'voice:state');
  }, 12500);
  simTimers.push(endTimer);
}

// ── 评论解析（浏览器版纯前端实现） ──
function parsePastedCommentsLocal(rawText: string): CommentCardDTO[] {
  const noise = /^(?:赞同|点赞|回复|展开|收起|IP\s*属地|发布于|编辑于|昨天|今天|\d+\s*(?:分钟|小时|天)前)/i;
  const blocks = rawText
    .split(/\n{2,}/)
    .map((b) => b.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !noise.test(l)))
    .filter((lines) => lines.length > 0);
  const out: CommentCardDTO[] = [];
  blocks.forEach((lines, idx) => {
    let author = `知乎读者 ${idx + 1}`;
    let body = lines.join(' ');
    const firstMatch = lines[0].match(/^([^：:\s，。！？!?]{1,18})\s*[:：]\s*(.*)$/);
    if (firstMatch) {
      author = firstMatch[1];
      body = [firstMatch[2], ...lines.slice(1)].filter(Boolean).join(' ').trim();
    } else if (lines.length >= 2 && lines[0].length <= 14) {
      author = lines[0];
      body = lines.slice(1).join(' ').trim();
    }
    if (!body) return;
    out.push({
      id: `paste-${Date.now()}-${idx + 1}`,
      author,
      chars: body.length,
      gist: body.slice(0, 42) + (body.length > 42 ? '…' : ''),
      quote: body.slice(0, 68),
      rawText: body,
      likes: Math.max(5, 36 - idx * 6),
      score: Math.min(96, 62 + Math.min(30, Math.round(body.length / 4))),
    });
  });
  return out;
}

// ── FIFO 股票账本实时快照 ──
function computeLedgerSnapshot(s: OfflineDemoState): LedgerSnapshotDTO {
  const replayed = replayFifoLedger(s.txs);
  const names = new Map(replayed.txs.map((tx) => [tx.symbol, tx.name]));
  const batches = new Map<string, typeof replayed.batches>();
  for (const batch of replayed.batches) {
    if (batch.remainQty > 0) {
      const lots = batches.get(batch.symbol) ?? [];
      lots.push(batch);
      batches.set(batch.symbol, lots);
    }
  }
  const realizedBySym = new Map<string, number>();
  const sells = replayed.txs.filter((tx) => tx.side === 'sell');
  let grossWin = 0;
  let grossLoss = 0;
  for (const tx of sells) {
    realizedBySym.set(tx.symbol, (realizedBySym.get(tx.symbol) ?? 0) + tx.pnl);
    grossWin += Math.max(0, tx.pnl);
    grossLoss += Math.max(0, -tx.pnl);
  }
  const activeSymbols = [...batches.keys()];
  const quotes = getDemoStockQuotes(activeSymbols);
  const quoteMap = new Map(quotes.map((q) => [q.symbol.toLowerCase(), q]));

  const positions: LedgerPositionDTO[] = [];
  let totalMarket = 0;
  let totalCost = 0;
  for (const [sym, arr] of batches.entries()) {
    const qty = arr.reduce((sum, b) => sum + b.remainQty, 0);
    if (qty <= 0) continue;
    const costBasis = arr.reduce((sum, b) => sum + b.remainQty * b.cost, 0);
    const avgCost = Number((costBasis / qty).toFixed(2));
    const q = quoteMap.get(sym);
    const price = q?.price ?? avgCost;
    const market = Number((price * qty).toFixed(2));
    const floatPnl = Number((market - costBasis).toFixed(2));
    const floatRate = costBasis > 0 ? floatPnl / costBasis : 0;
    totalMarket += market;
    totalCost += costBasis;
    positions.push({
      symbol: sym,
      name: q?.name ?? names.get(sym) ?? sym.toUpperCase(),
      qty,
      cost: avgCost,
      price,
      market,
      weight: 0,
      floatPnl,
      floatRate,
      realizedPnl: Number((realizedBySym.get(sym) ?? 0).toFixed(2)),
      dayChangePct: q?.changePct ?? 0,
      direction: q?.direction ?? 'flat',
    });
  }
  const totalAsset = Number((totalMarket + s.cash).toFixed(2));
  for (const p of positions) {
    p.weight = totalAsset > 0 ? p.market / totalAsset : 0;
  }

  const attributions = computeAttributions(replayed.txs, s.reviews);
  const prices = demoPrices(Date.now());
  for (const tx of replayed.txs) {
    if (!quoteMap.has(tx.symbol)) prices.push({ symbol: tx.symbol, day: tx.date, price: tx.price, source: 'manual' });
  }
  const curve = computeEquityCurve(replayed.txs, prices, s.cash, todayIso(0));
  if (curve.length) curve[curve.length - 1].value = totalAsset;
  const heat = computeReviewHeat(s.reviews);

  const anomalies = positions
    .filter((p) => Math.abs(p.dayChangePct ?? 0) >= 3)
    .map((p) => ({
      symbol: p.symbol,
      name: p.name,
      changePct: p.dayChangePct ?? 0,
      message: `${p.name} 今日模拟波动 ${(p.dayChangePct ?? 0) > 0 ? '+' : ''}${p.dayChangePct}%，建议对照止损计划复盘。`,
    }));

  const floatPnl = Number((totalMarket - totalCost).toFixed(2));
  const executedPlans = s.plans.filter((p) => p.status === 'executed').length;
  return {
    summary: {
      totalAsset,
      totalMarket: Number(totalMarket.toFixed(2)),
      totalCash: Number(s.cash.toFixed(2)),
      totalCost: Number(totalCost.toFixed(2)),
      floatPnl,
      floatRate: totalCost > 0 ? floatPnl / totalCost : 0,
      realizedPnl: Number((grossWin - grossLoss).toFixed(2)),
      winRate: sells.length > 0 ? sells.filter(({ pnl }) => pnl >= 0).length / sells.length : 0,
      profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 3.2 : 1,
      tradeCount: s.txs.length,
      closedCount: sells.length,
      reviewCount: s.reviews.length,
      reviewCoverage: s.txs.length > 0 ? Math.min(1, s.reviews.length / Math.max(1, new Set(s.txs.map((t) => t.date)).size)) : 0,
      planExecuteRate: s.plans.length > 0 ? executedPlans / s.plans.length : 0,
      disciplineBreaks: s.txs.filter((t) => /冲动|焦虑|追高/.test(`${t.mood}${t.reason}`)).length,
      avgHoldDays: replayed.avgHoldDays,
    },
    positions,
    txs: [...replayed.txs].sort((a, b) => b.createdAt - a.createdAt),
    reviews: [...s.reviews].sort((a, b) => b.updatedAt - a.updatedAt),
    plans: [...s.plans].sort((a, b) => b.updatedAt - a.updatedAt),
    attributions,
    curve,
    heat,
    anomalies,
    tradingHours: false,
    disclaimer: STOCK_DISCLAIMER,
  };
}

function buildHeatmapSnapshot(s: OfflineDemoState, query: ActivityHeatmapQueryDTO): ActivityHeatmapSnapshotDTO {
  const days = Math.min(180, Math.max(14, query.days ?? 90));
  const cells: DailyHeatmapCellDTO[] = [];
  const categoryTotals: Record<ActivityCategory, number> = {
    chat: 0,
    writing: 0,
    search: 0,
    companion: 0,
    stock: 0,
  };
  let totalActivities = 0;
  let totalFocusMinutes = 0;

  const now = Date.now();
  const historicalEvents = query.includeDemo === false ? [] : demoActivity(now);
  const liveEvents = [
    ...s.drafts.map(({ title }) => ({ ts: now, category: 'writing' as const, action: 'draft', label: title })),
    ...s.feeds.map(({ createdAt, food }) => ({ ts: createdAt, category: 'companion' as const, action: 'feed', label: food })),
    ...s.records.map(({ createdAt, query: label }) => ({ ts: createdAt, category: 'search' as const, action: 'selection', label })),
    ...s.reviews.map(({ updatedAt, day: date, summary: label }) => ({ ts: updatedAt, date, category: 'stock' as const, action: 'review', label })),
  ];
  const events = [...historicalEvents, ...liveEvents.map((event) => ({ ...event, date: 'date' in event ? event.date : demoDay(0, event.ts) }))];
  for (let i = days - 1; i >= 0; i--) {
    const date = demoDay(-i, now);
    const weekday = new Date(date + 'T12:00:00').getDay();
    const wave = (days - i) * 7 + weekday * 3;
    const dayEvents = events.filter((event) => event.date === date);
    const chat = dayEvents.filter((event) => event.category === 'chat').length;
    const writing = dayEvents.filter((event) => event.category === 'writing').length;
    const search = dayEvents.filter((event) => event.category === 'search').length;
    const companion = dayEvents.filter((event) => event.category === 'companion').length;
    const stock = dayEvents.filter((event) => event.category === 'stock').length;
    const count = chat + writing + search + companion + stock;
    const focusMin = count > 0 ? 25 + (wave % 4) * 20 : 0;

    categoryTotals.chat += chat;
    categoryTotals.writing += writing;
    categoryTotals.search += search;
    categoryTotals.companion += companion;
    categoryTotals.stock += stock;
    totalActivities += count;
    totalFocusMinutes += focusMin;

    const lvl = (n: number): 0 | 1 | 2 | 3 | 4 => (n === 0 ? 0 : n <= 2 ? 1 : n <= 4 ? 2 : n <= 7 ? 3 : 4);
    cells.push({
      date,
      weekday,
      totalActivities: count,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      llmCalls: 0,
      imageCalls: 0,
      focusMinutes: focusMin,
      workMinutes: Math.round(focusMin * 0.8),
      meetingMinutes: Math.round(focusMin * 0.1),
      activeMinutes: focusMin > 0 ? focusMin + 15 : 0,
      peakFocusScore: focusMin > 0 ? 78 : 0,
      categories: { chat, writing, search, companion, stock },
      activityLevel: lvl(count),
      tokenLevel: 0,
      focusLevel: lvl(Math.round(focusMin / 25)),
      categoryLevels: {
        chat: lvl(chat),
        writing: lvl(writing),
        search: lvl(search),
        companion: lvl(companion),
        stock: lvl(stock),
      },
      topEvents: dayEvents.slice(0, 5),
    });
  }

  const activeDays = cells.filter((c) => c.totalActivities > 0).length;
  let streak = 0;
  let bestStreak = 0;
  for (const cell of cells) {
    streak = cell.totalActivities ? streak + 1 : 0;
    bestStreak = Math.max(streak, bestStreak);
  }
  const activityPeak = cells.reduce((max, cell) => cell.totalActivities > max.totalActivities ? cell : max, cells[0]);
  const focusPeak = cells.reduce((max, cell) => cell.focusMinutes > max.focusMinutes ? cell : max, cells[0]);
  return {
    days,
    startDate: cells[0]?.date ?? todayIso(-days + 1),
    endDate: cells[cells.length - 1]?.date ?? todayIso(0),
    isDemo: true,
    hasRealTokens: false,
    hasRealFocus: true,
    cells,
    summary: {
      totalActivities,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      llmCalls: 0,
      imageCalls: 0,
      totalFocusMinutes,
      totalWorkMinutes: Math.round(totalFocusMinutes * 0.8),
      totalMeetingMinutes: Math.round(totalFocusMinutes * 0.1),
      totalActiveMinutes: totalFocusMinutes + activeDays * 15,
      activeDays,
      tokenActiveDays: 0,
      focusActiveDays: activeDays,
      currentStreak: streak,
      bestStreak,
      tokenCurrentStreak: 0,
      tokenBestStreak: 0,
      focusCurrentStreak: streak,
      focusBestStreak: bestStreak,
      avgDailyActivities: Number((totalActivities / Math.max(1, activeDays)).toFixed(1)),
      avgDailyTokens: 0,
      avgDailyFocusMinutes: Math.round(totalFocusMinutes / Math.max(1, activeDays)),
      peakActivityDay: { date: activityPeak.date, value: activityPeak.totalActivities },
      peakTokenDay: null,
      peakFocusDay: { date: focusPeak.date, value: focusPeak.focusMinutes },
      categoryTotals,
      models: [],
    },
  };
}

function buildQuickSearchSnapshot(s: OfflineDemoState): QuickSearchSnapshotDTO {
  const freqMap = new Map<string, { display: string; count: number; lastUsedAt: number; lastAction: SelectionActionKind; pinned: boolean; zhihuHits: number; localHits: number }>();
  for (const r of s.records) {
    const cur = freqMap.get(r.normalizedQuery);
    if (cur) {
      cur.count += 1;
      cur.lastUsedAt = Math.max(cur.lastUsedAt, r.createdAt);
      cur.pinned = cur.pinned || r.pinned;
    } else {
      freqMap.set(r.normalizedQuery, {
        display: r.query,
        count: 1,
        lastUsedAt: r.createdAt,
        lastAction: r.action,
        pinned: r.pinned,
        zhihuHits: r.zhihuHits,
        localHits: r.localHits,
      });
    }
  }
  const today = todayIso(0);
  return {
    settings: s.quickSearchSettings,
    stats: {
      totalRecords: s.records.length,
      todayRecords: s.records.filter((r) => new Date(r.createdAt).toISOString().startsWith(today)).length,
      uniqueQueries: freqMap.size,
      zhihuSearches: s.records.filter((r) => r.action === 'zhihu_search').length,
      localSearches: s.records.filter((r) => r.action === 'local_search').length,
      estimatedMinutesSaved: Math.max(8, s.records.length * 4),
      topApps: [{ app: 'BrowserDemo', count: s.records.length }],
    },
    topKeywords: [...freqMap.entries()].map(([normalizedQuery, v]) => ({
      normalizedQuery,
      displayQuery: v.display,
      count: v.count,
      lastUsedAt: v.lastUsedAt,
      lastAction: v.lastAction,
      sourceApps: ['BrowserDemo'],
      zhihuHits: v.zhihuHits,
      localHits: v.localHits,
      pinned: v.pinned,
    })),
    records: [...s.records].sort((a, b) => b.createdAt - a.createdAt),
    basket: [...s.basket].sort((a, b) => b.createdAt - a.createdAt),
    macros: s.quickSearchSettings.macros,
    vault: {
      dirs: [],
      indexedFiles: 0,
      totalBytes: 0,
      lastIndexedAt: null,
      watching: false,
      lastError: '本地文件夹扫描仅桌面端支持，浏览器版可直接搜索记忆、草稿、手帐与模拟持仓。',
    },
    watcherStatus: {
      active: false,
      mode: 'web',
      hotkey: s.quickSearchSettings.hotkey,
      captureHotkey: s.quickSearchSettings.captureHotkey,
      hotkeyRegistered: false,
      captureHotkeyRegistered: false,
    },
  };
}

function searchLocalItems(s: OfflineDemoState, query: string): { items: LocalSearchHitDTO[]; counts: Record<LocalSearchSource, number> } {
  const q = query.trim().toLowerCase();
  const counts: Record<LocalSearchSource, number> = { memory: 0, draft: 0, diary: 0, stock: 0, clip: 0, vault: 0 };
  const hits: LocalSearchHitDTO[] = [];
  const match = (text: string) => !q || text.toLowerCase().includes(q) || q.split(/\s+/).some((w) => w && text.toLowerCase().includes(w));

  for (const m of s.memories) {
    if (match(`${m.subject} ${m.content}`)) {
      counts.memory += 1;
      hits.push({ source: 'memory', id: String(m.id), title: m.subject, snippet: m.content, meta: m.kind, score: 0.9, ts: m.createdAt });
    }
  }
  for (const d of s.drafts) {
    if (match(`${d.title} ${d.markdown}`)) {
      counts.draft += 1;
      hits.push({ source: 'draft', id: d.id, title: d.title, snippet: d.markdown.slice(0, 120), meta: '草稿台', score: 0.92, ts: Date.now() });
    }
  }
  for (const d of s.diaries) {
    if (match(d.content)) {
      counts.diary += 1;
      hits.push({ source: 'diary', id: String(d.id), title: `${d.date} 日记`, snippet: d.content.slice(0, 120), meta: d.mood, score: 0.85, ts: d.createdAt });
    }
  }
  for (const h of s.holdings) {
    if (match(`${h.symbol} ${h.name}`)) {
      counts.stock += 1;
      hits.push({ source: 'stock', id: h.symbol, title: `${h.name} (${h.symbol})`, snippet: `模拟持仓 ${h.shares} 股，均价 ¥${h.cost}`, meta: '持仓', score: 0.8, ts: Date.now() });
    }
  }
  return { items: hits.slice(0, 12), counts };
}

function renderOfflineCoverSvg(title: string, thesis: string, ratio: '16:9' | '3:4'): string {
  const portrait = ratio === '3:4';
  const width = portrait ? 900 : 1200;
  const height = portrait ? 1200 : 675;
  const left = portrait ? 76 : 88;
  const titleLine = escapeXml(title.trim().slice(0, portrait ? 18 : 22) || '未命名文章');
  const thesisLine = escapeXml((thesis || '观点与证据边界并重').trim().slice(0, 32));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" fill="#F5EDDD"/>
    <path d="M${left} 72H${width - left}M${left} ${height - 72}H${width - left}" stroke="#211E1A" stroke-width="2"/>
    <circle cx="${portrait ? 690 : 1040}" cy="${portrait ? 260 : 335}" r="140" fill="#AF3526"/>
    <circle cx="${portrait ? 690 : 1040}" cy="${portrait ? 260 : 335}" r="106" fill="none" stroke="#F5EDDD" stroke-width="2.5"/>
    <rect x="${left}" y="${portrait ? 450 : 175}" width="64" height="8" fill="#AF3526"/>
    <text x="${left}" y="${portrait ? 540 : 265}" font-family="Songti SC, PingFang SC, Microsoft YaHei, serif" font-size="64" font-weight="700" fill="#211E1A">${titleLine}</text>
    <text x="${left}" y="${portrait ? 620 : 345}" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="28" fill="#443A32">${thesisLine}</text>
  </svg>`;
  return svgToDataUrl(svg);
}

function buildOfflineDynamicQuestions(input: {
  title?: string;
  thesis?: string;
  conflicts?: ConflictPairDTO[];
  digest?: ZhihuDigestDTO;
}): string[] {
  const thesis = input.thesis?.trim();
  const title = input.title?.trim();
  const topic = input.conflicts?.[0]?.topic;
  const gap = input.digest?.gaps[0];
  return [
    thesis
      ? `你对「${thesis.slice(0, 24)}」这个判断有没有动摇过？最容易被反驳的点是什么？`
      : '你在这件事上的真实立场是什么？有没有过动摇？',
    '你亲身经历过的一个具体场景（时间/地点/数字）？',
    topic
      ? `围绕「${topic}」的分歧，你最想说服站在哪一边的读者？`
      : gap
        ? `针对「${gap.slice(0, 26)}」这个盲区，你最想先说服哪类读者？`
        : '你最想说服的读者是谁？他现在相信什么？',
    '有没有不能写的：公司、人物、客户、数字？',
    title
      ? `读完《${title.slice(0, 20)}》后，你希望读者马上对照检查或做哪一件事？`
      : '你希望读者读完做什么？',
  ];
}

function makeOfflineRevision(draft: FullDraftDTO, label: string, createdAt = Date.now()): DraftRevisionDTO {
  return {
    id: `rev-${createdAt}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt,
    label,
    title: draft.title,
    outline: [...draft.outline],
    markdown: draft.markdown,
    sections: draft.sections.map((sec) => ({ ...sec, citations: [...sec.citations], violations: [...sec.violations] })),
  };
}

function appendOfflineRevision(revisions: DraftRevisionDTO[] | undefined, snap: DraftRevisionDTO): DraftRevisionDTO[] {
  return [...(revisions ?? []), snap].slice(-12);
}

function formatOfflinePublish(draft: FullDraftDTO, mode: CleanDraftFormatMode = 'clean'): string {
  if (mode === 'raw') return draft.markdown;
  if (mode === 'clean') {
    return draft.markdown
      .replace(/[ \t]*\[(?:[cu]\d+)\]/gi, '')
      .replace(/[ \t]+([。！？，；：,.!?;:])/g, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n';
  }
  const order: string[] = [];
  const matMap = new Map((draft.materials ?? []).map((m) => [m.cid.toLowerCase(), m]));
  const body = draft.markdown
    .replace(/[ \t]*\[u\d+\]/gi, '')
    .replace(/\[(c\d+)\]/gi, (_match, rawCid: string) => {
      const key = rawCid.toLowerCase();
      let idx = order.indexOf(key);
      if (idx === -1) {
        order.push(key);
        idx = order.length - 1;
      }
      return `[${idx + 1}]`;
    })
    .replace(/[ \t]+([。！？，；：,.!?;:])/g, '$1')
    .trim();
  if (!order.length) return `${body}\n`;
  const refs = order.map((cid, idx) => {
    const mat = matMap.get(cid);
    if (!mat) return `[${idx + 1}] 内部素材（${cid}）`;
    const head = mat.title ? `${mat.author}《${mat.title}》` : mat.author;
    const link = mat.url ? ` ${mat.url}` : '';
    return `[${idx + 1}] ${head}：${mat.text.replace(/\s+/g, ' ').slice(0, 80)}${link}`;
  });
  return `${body}\n\n## 参考来源\n\n${refs.join('\n')}\n`;
}

function curateOfflineMaterials(
  inputs: Array<{ id: string; author: string; text: string; likes?: number; sourceKind?: MaterialSourceKind; title?: string; url?: string }>,
  existing: MaterialDTO[] = [],
  maxItems = 12,
): MaterialDTO[] {
  const seenIds = new Set(existing.map((m) => m.id));
  const seenTexts = new Set(existing.map((m) => m.text.trim().toLowerCase().slice(0, 80)));
  let maxNum = existing.reduce((acc, m) => {
    const n = Number(m.cid.replace(/^c/i, ''));
    return Number.isFinite(n) ? Math.max(acc, n) : acc;
  }, 0);
  const out: MaterialDTO[] = [...existing];
  for (const item of inputs) {
    if (out.length >= maxItems) break;
    const text = item.text.trim();
    if (text.length < 4) continue;
    const norm = text.toLowerCase().slice(0, 80);
    if (seenIds.has(item.id) || seenTexts.has(norm)) continue;
    seenIds.add(item.id);
    seenTexts.add(norm);
    maxNum += 1;
    out.push({
      id: item.id,
      cid: `c${String(maxNum).padStart(2, '0')}`,
      author: item.author || '素材来源',
      text,
      likes: item.likes ?? 0,
      score: Math.min(1, Math.max(0.45, text.length / 400)),
      ...(item.sourceKind ? { sourceKind: item.sourceKind } : {}),
      ...(item.title ? { title: item.title } : {}),
      ...(item.url ? { url: item.url } : {}),
    });
  }
  return out;
}

function generateOfflineDraft(
  s: OfflineDemoState,
  input: {
    title: string;
    outline: string[];
    materials: MaterialDTO[];
    oralAnswers: Record<string, string>;
    styleCard?: StyleCardDTO;
    conflicts?: ConflictPairDTO[];
    framework?: DraftFramework;
    thesis?: string;
    researchSummary?: ZhihuDigestDTO;
    dynamicQuestions?: string[];
    viewpointCards?: ViewpointCardDTO[];
    status?: DraftStatus;
  },
): FullDraftDTO {
  const mats = input.materials?.length ? input.materials : [];
  const headings = input.outline?.length
    ? input.outline
    : ['先说清我的核心判断与前提', '把关键依据与反方代价摊开算清', '留给读者的下一步对照清单'];
  const oralAnswers = input.oralAnswers ?? {};
  const thesisText = input.thesis?.trim() || Object.values(oralAnswers).find((v) => v.trim())?.trim() || '';
  const sections = headings.map((heading, idx) => {
    const mat = mats.length ? mats[idx % mats.length] : undefined;
    const oral = Object.values(oralAnswers).filter((v) => v.trim())[idx] || (idx === 0 ? thesisText : '');
    const parts: string[] = [];
    if (mat) {
      parts.push(`先看 ${mat.author} 提到的关键点 [${mat.cid}]：「${mat.text.slice(0, 56)}${mat.text.length > 56 ? '…' : ''}」。`);
    }
    if (oral) {
      parts.push(`结合核心判断：${oral}${idx === 0 ? ' [u01]' : ''}`);
    } else {
      parts.push('前提是先核对样本范围和现实代价，不要把单一经验外推成普遍结论。');
    }
    const content = parts.join('\n\n');
    const citations = [...new Set([...content.matchAll(/\[([cu]\d+)\]/gi)].map((m) => m[1].toLowerCase()))];
    return {
      index: idx,
      heading,
      content,
      citations,
      violations: findBannedPhrases(content),
    };
  });
  const markdown = [`# ${input.title}`, '', ...sections.flatMap((sec) => [`## ${sec.heading}`, '', sec.content, ''])].join('\n');
  const violations = [...new Set(sections.flatMap((sec) => sec.violations))];
  const nowTs = Date.now();
  const draft: FullDraftDTO = {
    id: `draft-${nowTs}`,
    title: input.title,
    outline: headings,
    sections,
    markdown,
    violations,
    uncitedSentences: [],
    brief: {
      framework: input.framework ?? 'viewpoint',
      audience: '关心这个话题、希望看到具体依据的知乎读者',
      thesis: thesisText || `围绕「${input.title}」给出有边界的判断`,
      boundary: '结论只适用于文中交代的前提条件，不外推为普适答案',
      counterpoint: input.conflicts?.[0]?.tension ?? '反对者最可能质疑的成本、前提或反例',
      goalAction: '带走一个可复用的判断标准或自检问题',
      hasPersonalMaterial: Boolean(Object.values(oralAnswers)[1]?.trim()),
      privacyTerms: [],
    },
    materials: mats,
    viewpointCards: input.viewpointCards,
    conflicts: input.conflicts,
    oralAnswers: input.oralAnswers,
    styleCard: input.styleCard ?? s.writingProfile.styleCard,
    status: input.status ?? 'drafting',
    thesis: input.thesis?.trim() || undefined,
    researchSummary: input.researchSummary,
    dynamicQuestions: input.dynamicQuestions,
    revisions: [],
    crossPosts: {},
    updatedAt: nowTs,
    review: {
      decision: violations.length ? 'needs_attention' : 'pass',
      averageScore: violations.length ? 3.8 : 4.5,
      scores: { accuracy: 5, viewpoint: 4, usefulness: 5, voice: 4, readability: 4 },
      blockers: violations.length ? [`发现禁用词：${violations.join('、')}`] : [],
      suggestions: ['离线引擎已按你的观点、口述与调研证据落稿，可直接手动精修或逐节改写。'],
      aiStyleHints: violations,
      privacyAlerts: [],
      revisedSectionIndexes: [],
      source: 'heuristic',
    },
  };
  s.drafts = [draft, ...s.drafts.filter((d) => d.id !== draft.id)].slice(0, 20);
  saveState();
  emit('onAppEvent', 'draft:saved');
  return draft;
}

export async function invokeOfflineApi<T>(method: string, payload?: Record<string, unknown>, args: unknown[] = []): Promise<T> {
  const s = getState();
  const now = Date.now();

  switch (method) {
    case 'getStatus': {
      const status: AppStatusDTO = {
        mode: 'web',
        skin: s.skin,
        demoMode: true,
        llmReady: true,
        llmModel: '纯离线交互引擎（免 Key）',
        voiceReady: true,
        voiceState: simVoiceState,
        voiceSpeaker: s.voiceSpeaker,
        voicePresets: [...VOICE_PRESETS],
        audioMode: s.audioMode,
        activeToolCount: 6 + s.skills.filter((sk) => sk.loaded).length * 2,
        maxTools: 20,
        webUrl: typeof window !== 'undefined' ? window.location.origin : '',
      };
      return status as T;
    }
    case 'setSkin': {
      const next: SkinId = (args[0] ?? payload?.skin) === 'pixel' ? 'pixel' : 'anime';
      s.skin = next;
      saveState();
      emit('onSkinChange', next);
      emit('onAppEvent', 'skin:changed');
      return undefined as T;
    }
    case 'setDemoMode': {
      s.demoMode = true;
      saveState();
      emit('onAppEvent', 'demo:changed');
      return undefined as T;
    }
    case 'submitTurn': {
      const req = (args[0] ?? payload ?? { source: 'text', text: '' }) as UserTurnRequest;
      const text = String(req.text ?? '').trim();
      emit('onSpriteState', 'thinking');
      emit('onTurnProgress', { channel: 'chat', type: 'model_wait', ts: Date.now() });

      const crisis = evaluateCrisisGuard(text);
      if (crisis.triggered) {
        emit('onTurnProgress', { channel: 'chat', type: 'done', ts: Date.now() });
        emit('onSpriteState', 'idle');
        const res: TurnResponse = {
          reply: crisis.reply,
          toolCalls: [],
          usedMemoryIds: [],
          crisis: true,
          helplines: [...crisis.helplines],
        };
        return res as T;
      }

      await new Promise((r) => window.setTimeout(r, 240));
      const toolCalls: TurnResponse['toolCalls'] = [];
      const usedMemoryIds = s.memories
        .filter((m) => m.kind !== 'boundary' && text && (text.includes(m.subject.slice(0, 2)) || m.content.includes(text.slice(0, 2))))
        .slice(0, 2)
        .map((m) => String(m.id));

      const decision = decideOfflineChatTurn(text);
      let finalReply = decision.content;

      if (/别提了|不想聊|忘掉|静音/.test(text)) {
        const topic = text.replace(/别提了|不想聊|忘掉|静音|这个|话题|了|吧|！|。/g, '').trim() || '当前敏感话题';
        s.memories.unshift({
          id: allocId(s),
          kind: 'boundary',
          subject: topic,
          content: `用户明确表示不再讨论「${topic}」`,
          importance: 5,
          confidence: 1,
          happenedAt: todayIso(0),
          dueAt: null,
          createdAt: now,
          updatedAt: now,
          lastHitAt: null,
          hitCount: 0,
          pinned: false,
          status: 'active',
        });
        saveState();
        emit('onSpriteState', 'muted');
        emit('onAppEvent', 'memory:changed');
      } else if (/提醒|答应|明天|周五|ddl|别忘了|记住/i.test(text)) {
        s.memories.unshift({
          id: allocId(s),
          kind: 'promise',
          subject: text.slice(0, 12),
          content: text,
          importance: 4,
          confidence: 0.9,
          happenedAt: todayIso(0),
          dueAt: now + 6 * 3600_000,
          createdAt: now,
          updatedAt: now,
          lastHitAt: null,
          hitCount: 0,
          pinned: false,
          status: 'active',
        });
        saveState();
        emit('onAppEvent', 'memory:changed');
      }

      if (decision.toolCall) {
        const toolName = decision.toolCall.name;
        const toolArgs = decision.toolCall.args;
        emit('onSpriteState', toolName === 'write_draft' ? 'writing' : toolName === 'hot_topics' ? 'searching' : 'reading');
        emit('onTurnProgress', { channel: 'chat', type: 'tool_start', name: toolName, args: toolArgs, ts: Date.now() });
        await new Promise((r) => window.setTimeout(r, 320));

        let output: unknown = {};
        if (toolName === 'read_comments') {
          output = s.pastedComments.length ? s.pastedComments.slice(0, 2) : DEMO_COMMENT_CARDS.slice(0, 2);
        } else if (toolName === 'hot_topics') {
          output = DEMO_HOT_TOPICS[0];
        } else if (toolName === 'write_draft') {
          const parsed = JSON.parse(toolArgs) as { title?: string; outline?: string[] };
          const draft = generateOfflineDraft(s, {
            title: parsed.title || '关于离开大厂与家庭沟通的正面回应',
            outline: parsed.outline ?? [],
            materials: [],
            oralAnswers: {},
          });
          output = { id: draft.id, title: draft.title, sections: draft.sections };
        } else if (toolName === 'see_image') {
          const img = s.inbox[0];
          output = img
            ? { description: `图片「${img.label}」已进入收件箱；当前离线版不上传云端视觉模型，已帮你记录为配图素材。` }
            : { description: '收件箱里还没有图片，你可以点左下角上传一张截图试试。' };
        }

        toolCalls.push({ name: toolName, args: toolArgs, ok: true, result: output });
        emit('onTurnProgress', { channel: 'chat', type: 'tool_end', name: toolName, ok: true, ts: Date.now() });
        finalReply = decideOfflineChatTurn(text, JSON.stringify(output)).content;
      }

      emit('onTurnProgress', { channel: 'chat', type: 'done', ts: Date.now() });
      emit('onSpriteState', 'idle');
      emit('onSay', finalReply);

      const res: TurnResponse = {
        reply: finalReply,
        toolCalls,
        usedMemoryIds,
        offline: true,
      };
      return res as T;
    }
    case 'toggleVoice': {
      if (simVoiceState === 'idle') startSimulatedVoiceCall('checkin');
      else stopSimulatedVoiceCall();
      return undefined as T;
    }
    case 'startVoiceCall': {
      startSimulatedVoiceCall(String(args[0] ?? 'checkin'));
      return undefined as T;
    }
    case 'setAudioMode': {
      s.audioMode = (args[0] ?? payload?.mode) === 'headset' ? 'headset' : 'speaker';
      saveState();
      emit('onAppEvent', 'voice:mode');
      return undefined as T;
    }
    case 'setVoiceSpeaker': {
      const voiceId = String(args[0] ?? payload?.voiceId ?? s.voiceSpeaker);
      s.voiceSpeaker = voiceId;
      saveState();
      return { ok: true, voiceSpeaker: voiceId } as T;
    }
    case 'setVoiceMicMuted': {
      simMicMuted = Boolean(args[0] ?? payload?.muted);
      return undefined as T;
    }
    case 'getVoiceMicMuted':
      return simMicMuted as T;
    case 'interruptVoice': {
      stopOfflineSpeech();
      if (simVoiceState === 'idle') return undefined as T;
      simVoiceState = 'listening';
      emit('onSpriteState', 'idle');
      emit('onAppEvent', 'voice:state');
      return undefined as T;
    }
    case 'getAsrConfig':
      return { ok: false, reason: '纯离线演示模式暂不连接云端 ASR，可直接打字或体验模拟通话。' } as T;
    case 'transcribeAudio':
      return { ok: false, error: '纯离线演示模式暂不连接云端语音转写。' } as T;
    case 'attachImage': {
      const input = (args[0] ?? payload) as { dataUrl: string; label?: string };
      const item: InboxImageDTO = {
        id: `img-${allocId(s)}`,
        dataUrl: input.dataUrl,
        label: input.label || '本地图片',
        ts: now,
      };
      s.inbox = [item, ...s.inbox].slice(0, 8);
      saveState();
      return item as T;
    }
    case 'captureClipboardImage':
    case 'captureScreen':
      return { ok: false, error: '系统级截屏/剪贴板抓图仅桌面端支持，浏览器版可直接拖拽或选择本地图片。' } as T;
    case 'listInboxImages':
      return s.inbox as T;
    case 'fetchComments': {
      const opts = (args[0] ?? payload ?? {}) as { mode?: CommentSourceMode; limit?: number };
      const limit = opts.limit ?? 6;
      if (opts.mode === 'paste' && s.pastedComments.length) {
        const res: CommentsFetchResult = {
          mode: 'paste',
          fallbackUsed: false,
          sourceLabel: '已粘贴的知乎评论',
          comments: s.pastedComments.slice(0, limit),
        };
        return res as T;
      }
      const list = s.pastedComments.length ? s.pastedComments : DEMO_COMMENT_CARDS;
      const res: CommentsFetchResult = {
        mode: s.pastedComments.length ? 'paste' : 'demo',
        fallbackUsed: false,
        sourceLabel: s.pastedComments.length ? '已粘贴的知乎评论' : '内置知乎评论样本（纯离线演示）',
        comments: list.slice(0, limit),
      };
      return res as T;
    }
    case 'pasteComments': {
      const rawText = String(args[0] ?? payload?.rawText ?? '');
      const parsed = parsePastedCommentsLocal(rawText);
      s.pastedComments = parsed;
      saveState();
      emit('onAppEvent', 'comments:updated');
      const res: CommentsFetchResult = {
        mode: 'paste',
        fallbackUsed: false,
        sourceLabel: `已清洗导入 ${parsed.length} 条评论`,
        comments: parsed,
      };
      return res as T;
    }
    case 'suggestReply': {
      const input = (args[0] ?? payload ?? {}) as { author?: string; text?: string };
      const res: ReplyCoachDTO = {
        tension: `${input.author || '这位读者'}真正卡住的不是观点对错，而是「落到自己身上能不能承担后果」。`,
        matchedMemory: s.memories[0]?.content,
        prompts: [
          '先复述对方最难受的那个细节，证明你认真读完了这百来字。',
          '补上一个你当时真实踩过的坑或具体数字，不要给万能结论。',
          '顺手说明你的方案在什么前提下并不适用。',
        ],
        openerHint: `先别急着劝，开口可以先说一句：「你提到的${String(input.text ?? '').slice(0, 14)}，我当时也卡了很久…」`,
        antiTemplateNote: '拒绝「感谢关注/祝好」类客服模板，只帮你找回自己真正想说的话。',
      };
      return res as T;
    }
    case 'fetchHotTopic': {
      const request = (args[0] ?? payload ?? {}) as { keywords?: string[] };
      return pickDemoHotTopic(request.keywords) as T;
    }
    case 'fetchHotTopicList': {
      const request = (args[0] ?? payload ?? {}) as { keywords?: string[]; limit?: number };
      const limit = Math.max(1, request.limit ?? 10);
      const kws = (request.keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
      const mapped: HotTopicSummaryDTO[] = DEMO_HOT_TOPICS.map((item) => ({
        title: item.title,
        url: item.url ?? '',
        summary: item.summary ?? item.why,
        source: 'demo',
      }));
      if (kws.length) {
        mapped.sort((a, b) => {
          const ah = kws.some((k) => `${a.title} ${a.summary}`.toLowerCase().includes(k)) ? 1 : 0;
          const bh = kws.some((k) => `${b.title} ${b.summary}`.toLowerCase().includes(k)) ? 1 : 0;
          return bh - ah;
        });
      }
      return mapped.slice(0, limit) as T;
    }
    case 'searchZhihu': {
      const input = (args[0] ?? payload ?? {}) as { query?: string; count?: number };
      return searchDemoZhihu(String(input.query ?? ''), input.count ?? 6) as T;
    }
    case 'answerZhida': {
      const input = (args[0] ?? payload ?? {}) as { query?: string; model?: string };
      return buildDemoZhidaAnswer(String(input.query ?? ''), input.model) as T;
    }
    case 'recommendZhihuQuestions':
      return DEMO_QUESTIONS as T;
    case 'fetchZhihuQuestionAnswers': {
      const input = (args[0] ?? payload ?? {}) as { questionUrl?: string; limit?: number };
      return buildDemoQuestionAnswers(String(input.questionUrl ?? ''), input.limit ?? 3) as T;
    }
    case 'fetchZhihuMeOverview':
      return DEMO_ME_OVERVIEW as T;
    case 'analyzeDraftMaterials': {
      const comments = ((args[0] ?? payload?.comments ?? []) as Array<{
        id: string;
        author: string;
        text: string;
        likes?: number;
        sourceKind?: MaterialSourceKind;
        title?: string;
        url?: string;
      }>);
      const opts = (args[1] ?? payload?.opts ?? {}) as {
        existingMaterials?: MaterialDTO[];
        append?: boolean;
        thesis?: string;
        title?: string;
      };
      const source = comments.length ? comments : DEMO_RAW_COMMENTS.map((c) => ({ ...c, sourceKind: 'comment' as const }));
      const materials = curateOfflineMaterials(source, opts.append ? (opts.existingMaterials ?? []) : []);
      const viewpointCards: ViewpointCardDTO[] = materials.map((m, idx) => ({
        cid: m.cid,
        author: m.author,
        stance: idx % 2 === 0 ? '核心主张 / 正面依据' : '现实约束 / 反方视角',
        coreArgument: m.text.slice(0, 56) + (m.text.length > 56 ? '…' : ''),
        quote: m.text.slice(0, 84),
      }));
      const conflicts: ConflictPairDTO[] = materials.length >= 2
        ? [{
            topic: (opts.title || materials[0].title || '核心取舍').slice(0, 18),
            sideA: { cid: materials[0].cid, view: `${materials[0].author} 关注直接收益与行动切口` },
            sideB: { cid: materials[materials.length - 1].cid, view: `${materials[materials.length - 1].author} 强调隐性代价与边界条件` },
            tension: '两边都只覆盖了特定前提，真正决定取舍的是适用边界。',
          }]
        : [];
      return {
        materials,
        viewpointCards,
        conflicts,
        suggestedOutline: [
          '先把问题与核心判断摆到台面上',
          conflicts.length ? `围绕「${conflicts[0].topic}」的两方真实依据` : '把关键依据与反方代价算清',
          '留给读者的适用边界与下一步动作',
        ],
        recommendedFramework: 'viewpoint',
        dynamicQuestions: buildOfflineDynamicQuestions({ title: opts.title, thesis: opts.thesis, conflicts }),
      } as T;
    }
    case 'researchDraftTopic': {
      const input = (args[0] ?? payload ?? {}) as DraftResearchInputDTO;
      const thesis = input.thesis?.trim() || undefined;
      const query = (input.topic?.trim() || thesis || '').slice(0, 48);
      if (!query) throw new Error('请先输入选题关键词或你的观点');
      const enabled = new Set<DraftResearchSource>(input.sources?.length ? input.sources : ['zhihu', 'zhida', 'local', 'basket']);
      const sourceCounts: Record<DraftResearchSource, number> = { zhihu: 0, zhida: 0, local: 0, basket: 0 };
      const collected: Array<{ id: string; author: string; text: string; likes?: number; sourceKind: MaterialSourceKind; title?: string; url?: string }> = [];
      let hits: ZhihuQuickHitDTO[] = [];

      if (enabled.has('zhihu')) {
        hits = buildDemoZhihuQuickHits(query);
        sourceCounts.zhihu = hits.length;
        hits.forEach((hit, idx) => {
          collected.push({
            id: `zhihu-${hit.contentId || idx}-${now}`,
            author: hit.author || '知乎答主',
            text: [hit.title, hit.excerpt, ...hit.topComments.slice(0, 1)].filter(Boolean).join('\n'),
            likes: hit.votes,
            sourceKind: 'zhihu_search',
            title: hit.title,
            url: hit.url,
          });
        });
      }
      if (enabled.has('zhida')) {
        const zd = buildDemoZhidaAnswer(query);
        sourceCounts.zhida = 1;
        collected.push({
          id: `zhida-${now}`,
          author: `知乎直答 (${zd.model})`,
          text: zd.answer,
          likes: 0,
          sourceKind: 'zhihu_answer',
          title: `知乎直答：${query}`,
        });
      }
      if (enabled.has('local')) {
        const local = searchLocalItems(s, query).items.filter((i) => i.source === 'memory' || i.source === 'clip').slice(0, 3);
        sourceCounts.local = local.length;
        local.forEach((item) => {
          collected.push({
            id: `local-${item.source}-${item.id}`,
            author: item.source === 'memory' ? '共同记忆' : '本地摘录',
            text: `${item.title}：${item.snippet}`,
            likes: 0,
            sourceKind: 'local_note',
            title: item.title,
          });
        });
      }
      if (enabled.has('basket')) {
        const basketPicks = s.basket.slice(0, 2);
        sourceCounts.basket = basketPicks.length;
        basketPicks.forEach((b) => {
          collected.push({
            id: `basket-${b.id}`,
            author: '囤料篮',
            text: [b.query, b.note].filter(Boolean).join('\n'),
            likes: 0,
            sourceKind: 'basket',
            title: b.query.slice(0, 28),
          });
        });
      }

      const existing = input.existingMaterials ?? [];
      const materials = curateOfflineMaterials(collected, existing, input.maxItems ?? 12);
      const addedCount = Math.max(0, materials.length - existing.length);
      const digest: ZhihuDigestDTO | undefined = hits.length
        ? {
            query,
            consensus: hits.slice(0, 2).map((h) => `高赞回答关注「${h.title.slice(0, 28)}」`),
            gaps: [`围绕「${query}」，讨论较少交代不同处境下的适用边界与试错成本。`],
            counterQuestions: [
              `如果把没跑通的样本算进去，「${query}」的结论还成立吗？`,
              `在资源有限的前提下，执行「${query}」最大的隐性代价是什么？`,
              `什么具体信号出现时，应该立刻停下来重估判断？`,
            ],
            oneLineVerdict: `刘看山建议围绕「${query}」先补一条反方边界，再下结论。`,
            sourceCount: hits.length,
            mode: 'heuristic',
            createdAt: now,
          }
        : undefined;
      const viewpointCards: ViewpointCardDTO[] = materials.map((m, idx) => ({
        cid: m.cid,
        author: m.author,
        stance: idx % 2 === 0 ? '正面支持 / 经验佐证' : '反方质疑 / 边界提醒',
        coreArgument: m.text.slice(0, 60) + (m.text.length > 60 ? '…' : ''),
        quote: m.text.slice(0, 90),
      }));
      const conflicts: ConflictPairDTO[] = materials.length >= 2
        ? [{
            topic: query.slice(0, 18),
            sideA: { cid: materials[0].cid, view: `${materials[0].author} 主张抓住机会窗口并小步验证` },
            sideB: { cid: materials[1].cid, view: `${materials[1].author} 提醒隐性成本与不适用前提` },
            tension: '核心分歧在于前提条件与代价承担方不同。',
          }]
        : [];
      const res: DraftResearchResultDTO = {
        query,
        ...(thesis ? { thesis } : {}),
        materials,
        addedCount,
        sourceCounts,
        ...(digest ? { digest } : {}),
        viewpointCards,
        conflicts,
        suggestedOutline: [
          `先说清楚我对「${query.slice(0, 16)}」的核心判断`,
          '两方最硬的依据与容易被忽略的代价',
          '什么条件下成立，读完可以直接对照什么',
        ],
        recommendedFramework: 'viewpoint',
        dynamicQuestions: buildOfflineDynamicQuestions({ title: query, thesis, conflicts, digest }),
        warnings: [],
      };
      return res as T;
    }
    case 'saveManualDraftEdit': {
      const input = (args[0] ?? payload) as ManualDraftEditInputDTO;
      const base = s.drafts.find((d) => d.id === input.draft.id) ?? input.draft;
      const snapshot = makeOfflineRevision(base, input.label || '手工编辑前', now);
      const nextTitle = input.title?.trim() || base.title;
      const rawSections = input.sections ?? base.sections;
      const sections = rawSections.map((sec, idx) => {
        const content = sec.content.trim();
        const heading = sec.heading.trim() || `第 ${idx + 1} 节`;
        const citations = [...new Set([...content.matchAll(/\[([cu]\d+)\]/gi)].map((m) => m[1].toLowerCase()))];
        return { index: idx, heading, content, citations, violations: findBannedPhrases(`${heading}\n${content}`) };
      });
      const markdown = `# ${nextTitle}\n\n${sections.map((sec) => `## ${sec.heading}\n\n${sec.content}`).join('\n\n')}\n`;
      const violations = [...new Set(sections.flatMap((sec) => sec.violations))];
      const next: FullDraftDTO = {
        ...base,
        title: nextTitle,
        outline: sections.map((sec) => sec.heading),
        sections,
        markdown,
        violations,
        materials: input.materials ?? base.materials,
        oralAnswers: input.oralAnswers ?? base.oralAnswers,
        styleCard: input.styleCard ?? base.styleCard,
        revisions: appendOfflineRevision(base.revisions, snapshot),
        updatedAt: now,
        review: {
          ...(base.review ?? {
            decision: 'pass',
            averageScore: 4.5,
            scores: { accuracy: 5, viewpoint: 4, usefulness: 5, voice: 4, readability: 4 },
            blockers: [],
            suggestions: [],
            aiStyleHints: [],
            privacyAlerts: [],
            revisedSectionIndexes: [],
            source: 'heuristic',
          }),
          decision: violations.length ? 'needs_attention' : 'pass',
          blockers: violations.length ? [`含禁用词：${violations.join('、')}`] : [],
        },
      };
      s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      return next as T;
    }
    case 'restoreDraftRevision': {
      const draftId = String(args[0] ?? payload?.draftId ?? '');
      const revisionId = String(args[1] ?? payload?.revisionId ?? '');
      const current = s.drafts.find((d) => d.id === draftId);
      if (!current) throw new Error('未找到对应草稿');
      const target = (current.revisions ?? []).find((r) => r.id === revisionId);
      if (!target) throw new Error('未找到对应的历史版本');
      const snapshot = makeOfflineRevision(current, '回退前自动保存', now);
      const next: FullDraftDTO = {
        ...current,
        title: target.title,
        outline: [...target.outline],
        sections: target.sections.map((sec, idx) => ({ ...sec, index: idx })),
        markdown: target.markdown,
        revisions: appendOfflineRevision(current.revisions, snapshot),
        updatedAt: now,
      };
      s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      return next as T;
    }
    case 'reviseDraftGlobally': {
      const input = (args[0] ?? payload) as GlobalReviseDraftInputDTO;
      const base = s.drafts.find((d) => d.id === input.draft.id) ?? input.draft;
      const snapshot = makeOfflineRevision(base, `整篇修订：${input.instruction.slice(0, 14)}`, now);
      const shorten = /短|精简|压缩|删/.test(input.instruction);
      const sections = base.sections.map((sec, idx) => {
        const content = shorten
          ? sec.content.split(/\n+/).slice(0, 2).join('\n\n')
          : idx === 0
            ? `直说结论：${sec.content}`
            : sec.content;
        return { ...sec, index: idx, content, violations: findBannedPhrases(content) };
      });
      const markdown = `# ${base.title}\n\n${sections.map((sec) => `## ${sec.heading}\n\n${sec.content}`).join('\n\n')}\n`;
      const next: FullDraftDTO = {
        ...base,
        sections,
        markdown,
        violations: [...new Set(sections.flatMap((sec) => sec.violations))],
        revisions: appendOfflineRevision(base.revisions, snapshot),
        updatedAt: now,
      };
      s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      return next as T;
    }
    case 'updateDraftStatus': {
      const draftId = String(args[0] ?? payload?.draftId ?? '');
      const status = (args[1] ?? payload?.status ?? 'drafting') as DraftStatus;
      const current = s.drafts.find((d) => d.id === draftId);
      if (!current) throw new Error('未找到对应草稿');
      const next: FullDraftDTO = { ...current, status, updatedAt: now };
      s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      return next as T;
    }
    case 'deleteDraft': {
      const draftId = String(args[0] ?? payload?.draftId ?? '');
      const before = s.drafts.length;
      s.drafts = s.drafts.filter((d) => d.id !== draftId);
      saveState();
      if (s.drafts.length < before) emit('onAppEvent', 'draft:deleted');
      return (s.drafts.length < before) as T;
    }
    case 'generateDraftCover': {
      const input = (args[0] ?? payload ?? {}) as DraftCoverInputDTO;
      const target = input.draft ?? (input.draftId ? s.drafts.find((d) => d.id === input.draftId) : undefined);
      const title = input.title?.trim() || target?.title || '知乎创作封面';
      const thesis = input.thesis?.trim() || target?.thesis || target?.brief?.thesis || '';
      const ratio = input.ratio === '3:4' ? '3:4' : '16:9';
      const cover: DraftCoverDTO = {
        imageUrl: renderOfflineCoverSvg(title, thesis, ratio),
        prompt: `离线编辑风封面 · ${title}`,
        ratio,
        source: 'editorial-svg',
        createdAt: now,
      };
      if (target) {
        const next: FullDraftDTO = { ...target, cover, updatedAt: now };
        s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
        saveState();
        emit('onAppEvent', 'draft:saved');
      }
      return cover as T;
    }
    case 'formatDraftForPublish': {
      const input = (args[0] ?? payload ?? {}) as { draft?: FullDraftDTO; draftId?: string; mode?: CleanDraftFormatMode };
      const target = input.draft ?? (input.draftId ? s.drafts.find((d) => d.id === input.draftId) : s.drafts[0]);
      if (!target) throw new Error('还没有可排版的草稿');
      const mode: CleanDraftFormatMode = input.mode ?? 'clean';
      return { title: target.title, mode, markdown: formatOfflinePublish(target, mode) } as T;
    }
    case 'extractStyleCard':
      return (s.writingProfile.styleCard ?? DEMO_STYLE_CARD) as T;
    case 'generateDraft': {
      const input = (args[0] ?? payload) as Parameters<typeof generateOfflineDraft>[1];
      return generateOfflineDraft(s, input) as T;
    }
    case 'rewriteDraftSection': {
      const input = (args[0] ?? payload) as { draft: FullDraftDTO; sectionIndex: number; instruction: string };
      const base = s.drafts.find((d) => d.id === input.draft.id) ?? input.draft;
      const snapshot = makeOfflineRevision(base, `改写第 ${input.sectionIndex + 1} 节前`, now);
      const sections = base.sections.map((sec, idx) => {
        if (idx !== input.sectionIndex) return sec;
        const revised = `${sec.content}\n\n（已按「${input.instruction}」微调：删去多余过渡句，直接给出具体判断与边界。）`;
        return { ...sec, content: revised, violations: findBannedPhrases(revised) };
      });
      const markdown = [`# ${base.title}`, '', ...sections.flatMap((sec) => [`## ${sec.heading}`, '', sec.content, ''])].join('\n');
      const next: FullDraftDTO = {
        ...base,
        sections,
        markdown,
        violations: [...new Set(sections.flatMap((sec) => sec.violations))],
        revisions: appendOfflineRevision(base.revisions, snapshot),
        updatedAt: now,
      };
      s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      return next as T;
    }
    case 'reviewDraft': {
      const input = (args[0] ?? payload) as { draft: FullDraftDTO };
      const base = s.drafts.find((d) => d.id === input.draft.id) ?? input.draft;
      const violations = [...new Set(base.sections.flatMap((sec) => findBannedPhrases(sec.content)))];
      const next: FullDraftDTO = {
        ...base,
        violations,
        status: base.status === 'finalized' ? 'finalized' : 'reviewed',
        updatedAt: now,
        review: {
          decision: violations.length ? 'needs_attention' : 'pass',
          averageScore: violations.length ? 3.8 : 4.6,
          scores: { accuracy: 5, viewpoint: 5, usefulness: 4, voice: 5, readability: 4 },
          blockers: violations.length ? [`检测到模板词：${violations.join('、')}`] : [],
          suggestions: ['段落节奏与引用锚点完整，可用「复制纯净知乎版」直接发布。'],
          aiStyleHints: violations,
          privacyAlerts: [],
          revisedSectionIndexes: [],
          source: 'heuristic',
        },
      };
      s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
      saveState();
      emit('onAppEvent', 'draft:saved');
      return next as T;
    }
    case 'getWritingProfile':
      return s.writingProfile as T;
    case 'confirmWritingRule': {
      const ruleId = String(args[0] ?? payload?.ruleId ?? '');
      const confirmed = Boolean(args[1] ?? payload?.confirmed);
      s.writingProfile.rules = s.writingProfile.rules.map((r) => (r.id === ruleId ? { ...r, confirmed, hard: confirmed } : r));
      s.writingProfile.hardRules = s.writingProfile.rules.filter((r) => r.hard && !r.muted);
      s.writingProfile.softHints = s.writingProfile.rules.filter((r) => !r.hard && !r.muted);
      saveState();
      return s.writingProfile as T;
    }
    case 'muteWritingRule': {
      const ruleId = String(args[0] ?? payload?.ruleId ?? '');
      s.writingProfile.rules = s.writingProfile.rules.map((r) => (r.id === ruleId ? { ...r, muted: true } : r));
      s.writingProfile.hardRules = s.writingProfile.rules.filter((r) => r.hard && !r.muted);
      s.writingProfile.softHints = s.writingProfile.rules.filter((r) => !r.hard && !r.muted);
      saveState();
      return s.writingProfile as T;
    }
    case 'clearSavedStyleCard': {
      s.writingProfile.styleCard = undefined;
      saveState();
      return s.writingProfile as T;
    }
    case 'crossPostDraft': {
      const input = (args[0] ?? payload) as { draft?: FullDraftDTO; draftId?: string; platform: CrossPostPlatform };
      const target = input.draft ?? s.drafts.find((d) => d.id === input.draftId) ?? s.drafts[0];
      const labels: Record<CrossPostPlatform, string> = { wechat: '微信公众号', xiaohongshu: '小红书图文笔记', jike: '即刻动态' };
      const cleanBody = formatOfflinePublish(target, 'clean');
      const body = input.platform === 'xiaohongshu'
        ? `很多人问我当初是怎么选的，今天把最真实的 3 条底线摊开写：\n\n${target.sections.map((sec, i) => `${i + 1}. ${sec.heading}\n${sec.content.replace(/\[[cu]\d+\]/gi, '').slice(0, 90)}`).join('\n\n')}\n\n#职业选择 #知乎长文 #真实复盘`
        : input.platform === 'jike'
          ? `围绕「${target.title}」，最关键的一条体会：${target.sections[0]?.content.replace(/\[[cu]\d+\]/gi, '').slice(0, 120) ?? target.title}`
          : `${cleanBody}\n---\n写给认真读到这里的你：如果眼下也在做类似决定，欢迎把你的具体处境留在评论区。`;
      const res: CrossPostResultDTO = {
        platform: input.platform,
        platformLabel: labels[input.platform],
        title: input.platform === 'xiaohongshu' ? `别只看幸存者故事｜${target.title.slice(0, 16)}` : target.title,
        content: body,
        tags: ['真实经历', '深度复盘', '知乎创作'],
        wordCount: body.replace(/\s+/g, '').length,
        similarity: input.platform === 'xiaohongshu' ? 0.34 : input.platform === 'jike' ? 0.28 : 0.62,
        violations: [],
        privacyAlerts: [],
        passedGate: true,
        gateNotes: ['离线规则改写通过：无模板词，无隐私泄露。'],
        source: 'heuristic',
      };
      if (target) {
        const persisted = s.drafts.find((d) => d.id === target.id) ?? target;
        const next: FullDraftDTO = {
          ...persisted,
          crossPosts: { ...(persisted.crossPosts ?? {}), [input.platform]: res },
          updatedAt: now,
        };
        s.drafts = [next, ...s.drafts.filter((d) => d.id !== next.id)];
        saveState();
        emit('onAppEvent', 'draft:saved');
      }
      return res as T;
    }
    case 'listDrafts':
      return s.drafts as T;
    case 'listMemories': {
      const kind = args[0] as MemoryKind | undefined;
      return (kind ? s.memories.filter((m) => m.kind === kind) : s.memories) as T;
    }
    case 'addMemory': {
      const input = (args[0] ?? payload) as { kind: MemoryKind; subject: string; content: string; importance?: number; dueAt?: number | null };
      const rec: MemoryDTO = {
        id: allocId(s),
        kind: input.kind,
        subject: input.subject || input.content.slice(0, 12),
        content: input.content,
        importance: input.importance ?? 3,
        confidence: 1,
        happenedAt: todayIso(0),
        dueAt: input.dueAt ?? null,
        createdAt: now,
        updatedAt: now,
        lastHitAt: null,
        hitCount: 0,
        pinned: false,
        status: 'active',
      };
      s.memories.unshift(rec);
      saveState();
      emit('onAppEvent', 'memory:changed');
      return rec as T;
    }
    case 'updateMemory': {
      const id = Number(args[0] ?? payload?.id);
      const patch = (args[1] ?? payload?.patch ?? {}) as Partial<MemoryDTO>;
      let updated: MemoryDTO | null = null;
      s.memories = s.memories.map((m) => {
        if (m.id !== id) return m;
        updated = { ...m, ...patch, updatedAt: now };
        return updated;
      });
      saveState();
      emit('onAppEvent', 'memory:changed');
      return updated as T;
    }
    case 'removeMemory': {
      const id = Number(args[0] ?? payload?.id);
      const before = s.memories.length;
      s.memories = s.memories.filter((m) => m.id !== id);
      saveState();
      emit('onAppEvent', 'memory:changed');
      return (s.memories.length < before) as T;
    }
    case 'muteTopic': {
      const topic = String(args[0] ?? payload?.topic ?? '某话题');
      const reason = String(args[1] ?? payload?.reason ?? `不再提起「${topic}」`);
      const rec: MemoryDTO = {
        id: allocId(s),
        kind: 'boundary',
        subject: topic,
        content: reason,
        importance: 5,
        confidence: 1,
        happenedAt: todayIso(0),
        dueAt: null,
        createdAt: now,
        updatedAt: now,
        lastHitAt: null,
        hitCount: 0,
        pinned: false,
        status: 'active',
      };
      s.memories.unshift(rec);
      saveState();
      emit('onSpriteState', 'muted');
      emit('onAppEvent', 'memory:changed');
      return rec as T;
    }
    case 'clearMemories': {
      s.memories = [];
      saveState();
      emit('onAppEvent', 'memory:changed');
      return undefined as T;
    }
    case 'listPaperNotes':
      return s.memories.filter((m) => m.kind === 'event' || m.kind === 'promise') as T;
    case 'listDuePromises':
      return s.memories.filter((m) => m.kind === 'promise') as T;
    case 'listDiary':
      return s.diaries as T;
    case 'getDailySchedule': {
      const events: DiaryScheduleEventDTO[] = [
        { id: 'ev-1', period: '上午', text: '筛完评论区，挑出王小明那条 126 字的追问', source: 'memory' },
        { id: 'ev-2', period: '下午', text: '翻看知乎热榜，记录「留下来的人」写作缺口', source: 'search' },
        { id: 'ev-3', period: '傍晚', text: '把口述回答落成三节草稿并做完去 AI 味自检', source: 'draft' },
        { id: 'ev-4', period: '晚上', text: '吃了一条新鲜北冰洋鳕鱼，陪主人收尾今天的工作', source: 'feed' },
      ];
      return events as T;
    }
    case 'generateTodayDiary': {
      const today = todayIso(0);
      const existing = s.diaries.find((d) => d.date === today);
      const entry: DiaryDTO = {
        id: existing?.id ?? allocId(s),
        date: today,
        content: `今天在桌边记录了 ${s.memories.length} 条记忆、整理了 ${s.drafts.length} 篇草稿，还收到了 ${s.feeds.length} 次投喂。节奏稳稳的，明天继续把想写的话慢慢落纸。`,
        mood: 'writing',
        createdAt: now,
        comic: existing?.comic,
      };
      s.diaries = [entry, ...s.diaries.filter((d) => d.date !== today)];
      saveState();
      emit('onAppEvent', 'diary:updated');
      return entry as T;
    }
    case 'generateDiaryComic': {
      const input = (args[0] ?? payload ?? {}) as GenerateDiaryComicInputDTO;
      const today = input.date || todayIso(0);
      const existing = s.diaries.find((d) => d.date === today) ?? s.diaries[0];
      const layout: DiaryComicLayout = input.layout ?? input.style ?? 'four-panel';
      const cols: 1 | 2 = layout === 'single-panel' ? 1 : 2;
      const rows: 1 | 2 | 3 = layout === 'single-panel' ? 1 : layout === 'six-panel' ? 3 : 2;
      const count = cols * rows;
      const periods: TimePeriodLabel[] = ['上午', '中午', '下午', '傍晚', '晚上', '深夜'];
      const srcTexts = input.scheduleEvents?.length
        ? input.scheduleEvents.map((e, i) => ({
            index: i + 1,
            period: (e.period ?? periods[i % periods.length]) as TimePeriodLabel,
            text: e.text,
          }))
        : DEMO_DIARY_SEED.panels.slice(0, count).map((t, i) => ({
            index: i + 1,
            period: periods[i % periods.length],
            text: t.replace(/^\d+\s*\S+：/, ''),
          }));
      const title = `刘看山手绘日记 · ${today.slice(5)}`;
      const imageUrl = renderBrowserComicSvg(title, srcTexts, cols, rows);
      const page: DiaryComicPageDTO = {
        imageFile: `${today}-${layout}-offline.svg`,
        imageUrl,
        cols,
        rows,
        panelItems: srcTexts,
        prompt: 'offline browser SVG diary comic',
        source: 'comic-svg',
        usedReference: false,
        createdAt: now,
      };
      const prevPages = input.append && existing?.comic?.pages ? existing.comic.pages : [];
      const pages = [...prevPages, page];
      const comic: DiaryComicDTO = {
        imageFile: page.imageFile,
        imageUrl: page.imageUrl,
        style: pages.length > 1 ? 'multi-page' : layout === 'auto' ? 'four-panel' : layout,
        title,
        cols,
        rows,
        panels: srcTexts.map((p) => `${p.period}：${p.text}`),
        panelItems: srcTexts,
        pages,
        prompt: page.prompt,
        source: 'comic-svg',
        usedReference: false,
        createdAt: now,
      };
      const updated: DiaryDTO = {
        id: existing?.id ?? allocId(s),
        date: today,
        content: existing?.content ?? DEMO_DIARY_SEED.content,
        mood: existing?.mood ?? 'writing',
        createdAt: existing?.createdAt ?? now,
        comic,
      };
      s.diaries = [updated, ...s.diaries.filter((d) => d.date !== today)];
      saveState();
      emit('onAppEvent', 'diary:updated');
      return updated as T;
    }
    case 'feedPet': {
      const food = String(args[0] ?? payload?.food ?? '新鲜北冰洋鳕鱼');
      const reply = FEED_REPLIES[food] ?? `刘看山收下了${food}，晃了晃短尾巴。`;
      const log: FeedLogDTO = { id: allocId(s), food, reply, createdAt: now };
      s.feeds.unshift(log);
      saveState();
      emit('onSpriteState', 'eat');
      emit('onSay', reply);
      emit('onAppEvent', 'feed:recorded');
      return log as T;
    }
    case 'listFeeds':
      return s.feeds as T;
    case 'getJournalPayload': {
      const latestDiary = s.diaries[0];
      const res: JournalPayloadDTO = {
        date: latestDiary?.date ?? todayIso(0),
        quote: DEMO_COMMENT_CARDS[0].quote,
        quoteAuthor: DEMO_COMMENT_CARDS[0].author,
        diaryLine: latestDiary?.content ?? DEMO_DIARY_SEED.content,
        mood: 'writing',
        memoryNote: s.memories[0]?.content ?? '记得今晚把想回的话落成草稿。',
        comic: latestDiary?.comic,
      };
      return res as T;
    }
    case 'listSkills':
      return s.skills as T;
    case 'toggleSkill': {
      const name = String(args[0] ?? payload?.name ?? '');
      const load = Boolean(args[1] ?? payload?.load);
      s.skills = s.skills.map((sk) => (sk.name === name ? { ...sk, loaded: load } : sk));
      saveState();
      return { ok: true, skills: s.skills } as T;
    }
    case 'installSkill': {
      const input = (args[0] ?? payload) as InstallSkillInputDTO;
      const next: SkillDTO = {
        name: input.name.trim() || `custom-${s.skills.length + 1}`,
        description: input.description,
        whenToUse: input.whenToUse,
        tools: ['custom_skill'],
        loaded: true,
        source: 'custom',
      };
      s.skills = [next, ...s.skills.filter((sk) => sk.name !== next.name)];
      saveState();
      return { ok: true, skills: s.skills } as T;
    }
    case 'removeSkill': {
      const name = String(args[0] ?? payload?.name ?? '');
      s.skills = s.skills.filter((sk) => sk.name !== name);
      saveState();
      return { ok: true, skills: s.skills } as T;
    }
    case 'listMcpServers':
      return s.mcpServers as T;
    case 'listMcpPresets':
      return BUILTIN_MCP_PRESETS as T;
    case 'installMcpPreset': {
      const preset = BUILTIN_MCP_PRESETS[0];
      const srv: McpServerDTO = {
        name: preset.id,
        transport: preset.transport,
        enabled: true,
        command: preset.command,
        args: preset.args,
        readOnly: true,
        connected: true,
        tools: ['mcp__demo__echo'],
      };
      s.mcpServers = [srv, ...s.mcpServers.filter((x) => x.name !== srv.name)];
      saveState();
      return { ok: true, servers: s.mcpServers } as T;
    }
    case 'upsertMcpServer': {
      const cfg = (args[0] ?? payload) as McpServerDTO;
      const srv: McpServerDTO = { ...cfg, connected: false, tools: [], error: '浏览器纯离线版仅预览配置，真实 stdio MCP 请使用桌面端。' };
      s.mcpServers = [srv, ...s.mcpServers.filter((x) => x.name !== srv.name)];
      saveState();
      return s.mcpServers as T;
    }
    case 'toggleMcpServer': {
      const name = String(args[0] ?? payload?.name ?? '');
      const enable = Boolean(args[1] ?? payload?.enable);
      s.mcpServers = s.mcpServers.map((x) => (x.name === name ? { ...x, enabled: enable, connected: enable } : x));
      saveState();
      return { ok: true, servers: s.mcpServers } as T;
    }
    case 'removeMcpServer': {
      const name = String(args[0] ?? payload?.name ?? '');
      s.mcpServers = s.mcpServers.filter((x) => x.name !== name);
      saveState();
      return { ok: true, servers: s.mcpServers } as T;
    }
    case 'getFocusSnapshot': {
      const isQuiet = s.manualDnd || simDesktopScene === 'coding';
      const state = s.manualDnd
        ? 'dnd'
        : simDesktopScene === 'coding'
          ? 'focus'
          : simDesktopScene === 'stock'
            ? 'distracted'
            : 'normal';
      const snap: FocusSnapshotDTO = {
        state,
        score: s.manualDnd ? 92 : simDesktopScene === 'coding' ? 88 : simDesktopScene === 'stock' ? 54 : 42,
        manualDnd: s.manualDnd,
        shouldQuiet: isQuiet,
        category: s.manualDnd || simDesktopScene === 'coding' ? 'work' : simDesktopScene === 'stock' ? 'entertainment' : 'unknown',
        reasons: [
          s.manualDnd
            ? '已开启手动勿扰静音，刘看山收起主动冒泡'
            : simDesktopScene === 'coding'
              ? '检测到专注写代码/深度工作，刘看山自动静默陪伴不打断'
              : simDesktopScene === 'stock'
                ? '检测到看盘波动期，刘看山开启温和情绪护栏与止损纪律提醒'
                : '浏览器桌面模式 · 正常陪伴状态',
        ],
        contentProtection: true,
        recent: [{ ts: now, category: 'work', state, score: isQuiet ? 88 : 68, reason: simDesktopScene === 'coding' ? '专注工作模拟' : '工作室浏览中' }],
      };
      return snap as T;
    }
    case 'setManualDnd': {
      s.manualDnd = Boolean(args[0] ?? payload?.on);
      saveState();
      emit('onAppEvent', 'focus:changed');
      return invokeOfflineApi<T>('getFocusSnapshot');
    }
    case 'getCompanionSnapshot': {
      const snap: CompanionRhythmSnapshotDTO = {
        settings: s.companionSettings,
        sentToday: s.sentNudgesToday,
        remainingToday: Math.max(0, s.companionSettings.dailyCap - s.sentNudgesToday),
        nextSlotAt: now + 35 * 60_000,
        consecutiveDismissals: 0,
        backedOff: false,
        lastGateReason: 'ready',
        callsSentToday: s.sentCallsToday,
        callsRemainingToday: Math.max(0, s.companionSettings.callDailyCap - s.sentCallsToday),
        lastCallGateReason: 'ready',
        voiceReady: true,
      };
      return snap as T;
    }
    case 'updateCompanionSettings': {
      const patch = (args[0] ?? payload ?? {}) as Partial<CompanionSettingsDTO>;
      s.companionSettings = { ...s.companionSettings, ...patch };
      saveState();
      return invokeOfflineApi<T>('getCompanionSnapshot');
    }
    case 'triggerCompanionNudge': {
      s.sentNudgesToday += 1;
      saveState();
      const bubble: PetBubbleDTO = {
        id: `nudge-${now}`,
        kind: 'promise',
        text: '提醒一下：你答应今晚把王小明的追问补进草稿第一节，现在要顺手写几句吗？',
        promptText: '帮我把王小明的问题补进草稿第一节',
        ttlMs: 18_000,
        actions: [
          { id: 'nudge:chat', label: '现在去写', emphasis: 'primary' },
          { id: 'nudge:dismiss', label: '等会儿再说', emphasis: 'subtle' },
        ],
      };
      emit('onRichBubble', bubble);
      return { dispatched: true, reason: 'manual-offline-demo', bubble } as T;
    }
    case 'triggerCompanionCall': {
      const scene = (args[0] ?? payload?.scene ?? 'checkin') as 'auto' | ProactiveCallScene;
      const resolvedScene: ProactiveCallScene = scene === 'auto' ? 'checkin' : scene;
      lastCallScene = resolvedScene;
      s.sentCallsToday += 1;
      saveState();
      const bubble: PetBubbleDTO = {
        id: `call-${now}`,
        kind: 'call-invite',
        text:
          resolvedScene === 'stock-comfort'
            ? '宁德时代今天模拟波动有点大，刘看山打个电话陪你看看止损计划？'
            : '刘看山挑好了王小明那条 126 字的评论，想顺着电话跟你把第一节草稿聊出来。',
        ttlMs: 30_000,
        callMeta: {
          briefId: resolvedScene,
          scene: resolvedScene,
          title: resolvedScene === 'stock-comfort' ? '刘看山 · 波动安抚来电' : '刘看山 · 边聊边写来电',
          ringtone: s.companionSettings.callRingtone,
          expiresAt: now + 30_000,
        },
        actions: [
          { id: 'call:accept', label: '接听演示通话', emphasis: 'primary' },
          { id: 'call:decline', label: '稍后再聊', emphasis: 'subtle' },
        ],
      };
      const res: ProactiveCallTriggerResultDTO = {
        dispatched: true,
        reason: 'manual-offline-demo',
        scene: resolvedScene,
        bubble,
      };
      return res as T;
    }
    case 'getStockCompanionSnapshot': {
      const snap: StockPulseSnapshotDTO = {
        settings: s.stockCompanionSettings,
        sentToday: 0,
        quietToday: false,
        topicMuted: false,
        tradingHours: false,
        weightedDayPct: -0.48,
        moverName: '宁德时代',
        moverPct: -3.26,
        worstTrigger: 'drop-comfort',
        lastReason: 'offline-demo-ready',
        disclaimer: STOCK_DISCLAIMER,
      };
      return snap as T;
    }
    case 'updateStockCompanionSettings': {
      const patch = (args[0] ?? payload ?? {}) as Partial<StockCompanionSettingsDTO>;
      s.stockCompanionSettings = { ...s.stockCompanionSettings, ...patch };
      saveState();
      return invokeOfflineApi<T>('getStockCompanionSnapshot');
    }
    case 'triggerStockCompanionPulse': {
      const bubble: PetBubbleDTO = {
        id: `stock-pulse-${now}`,
        kind: 'nudge',
        text: '宁德时代模拟回撤 -3.26%，还在你设定的 245 元止损线之上。先喝口水，别盯分时图上头。',
        ttlMs: 16_000,
        actions: [
          { id: 'stock:review', label: '打开持仓复盘', emphasis: 'primary' },
          { id: 'nudge:dismiss', label: '知道了', emphasis: 'subtle' },
        ],
      };
      emit('onRichBubble', bubble);
      return { dispatched: true, reason: 'manual-offline-demo', kind: 'drop-comfort', bubble } as T;
    }
    case 'handleBubbleAction': {
      const input = (args[0] ?? payload ?? {}) as { actionId?: string; promptText?: string; bubbleId?: string };
      if (input.actionId === 'call:accept') {
        return { ok: true, startVoiceCall: true, callBriefId: lastCallScene } as T;
      }
      if (input.actionId === 'nudge:chat') {
        return { ok: true, openedStudio: true } as T;
      }
      return { ok: true, reply: '好，刘看山先安静退回桌角。' } as T;
    }
    case 'pokePet': {
      const reaction = POKE_REACTIONS[s.pokeCount % POKE_REACTIONS.length];
      s.pokeCount += 1;
      saveState();
      return reaction as T;
    }
    case 'fetchStockSnapshot': {
      const quotes = getDemoStockQuotes(s.holdings.map((h) => h.symbol));
      const qMap = new Map(quotes.map((q) => [q.symbol.toLowerCase(), q]));
      const valued = s.holdings.map((h) => {
        const quote = qMap.get(h.symbol.toLowerCase());
        const price = quote?.price ?? h.cost;
        const marketValue = Number((price * h.shares).toFixed(2));
        const pnl = Number(((price - h.cost) * h.shares).toFixed(2));
        const pnlPct = h.cost > 0 ? Number((((price - h.cost) / h.cost) * 100).toFixed(2)) : 0;
        return { ...h, quote, marketValue, pnl, pnlPct };
      });
      const snap: StockSnapshotDTO = {
        holdings: valued,
        anomalies: quotes
          .filter((q) => Math.abs(q.changePct) >= 3)
          .map((q) => ({ symbol: q.symbol, name: q.name, changePct: q.changePct, message: `${q.name} 模拟波动 ${q.changePct}%` })),
        tradingHours: false,
        disclaimer: STOCK_DISCLAIMER,
      };
      return snap as T;
    }
    case 'upsertHolding': {
      const input = (args[0] ?? payload) as { symbol: string; name?: string; shares: number; cost: number };
      const sym = input.symbol.trim().toLowerCase();
      const item: HoldingDTO = { symbol: sym, name: input.name?.trim() || sym.toUpperCase(), shares: Number(input.shares), cost: Number(input.cost) };
      s.holdings = [item, ...s.holdings.filter((h) => h.symbol.toLowerCase() !== sym)];
      saveState();
      return s.holdings as T;
    }
    case 'importHoldingsCsv':
      return s.holdings as T;
    case 'removeHolding': {
      const sym = String(args[0] ?? payload?.symbol ?? '').toLowerCase();
      s.holdings = s.holdings.filter((h) => h.symbol.toLowerCase() !== sym);
      saveState();
      return s.holdings as T;
    }
    case 'reviewStocks': {
      const snapshot = await invokeOfflineApi<StockSnapshotDTO>('fetchStockSnapshot');
      return {
        summary: '离线模拟复盘：核心消费与科技仓位提供稳定底仓，波动较大的成长股建议严格对照预先写好的止损触发价执行，避免盘中情绪加减仓。',
        disclaimer: STOCK_DISCLAIMER,
        snapshot,
      } as T;
    }
    case 'getTradingLedger':
      return computeLedgerSnapshot(s) as T;
    case 'recordTrade': {
      const input = (args[0] ?? payload) as RecordTradeInputDTO;
      const tx: TradeTxDTO = {
        id: allocId(s),
        symbol: input.symbol.trim().toLowerCase(),
        name: input.name?.trim() || input.symbol.toUpperCase(),
        side: input.side,
        date: input.date || todayIso(0),
        price: Number(input.price),
        qty: Number(input.qty),
        fee: Number(input.fee ?? 0),
        pnl: 0,
        reason: input.reason ?? '',
        mood: input.mood ?? '平静',
        createdAt: now,
      };
      if (!(tx.price > 0) || !(tx.qty > 0) || !Number.isFinite(tx.price) || !Number.isFinite(tx.qty)) throw new Error('成交价和数量必须大于 0');
      s.txs = replayFifoLedger([...s.txs, tx]).txs;
      s.cash += tx.side === 'buy' ? -(tx.price * tx.qty + tx.fee) : tx.price * tx.qty - tx.fee;
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'deleteTrade': {
      const id = Number(args[0] ?? payload?.id);
      const trade = s.txs.find((item) => item.id === id);
      if (!trade) return computeLedgerSnapshot(s) as T;
      s.txs = replayFifoLedger(s.txs.filter((item) => item.id !== id)).txs;
      s.cash -= trade.side === 'buy' ? -(trade.price * trade.qty + trade.fee) : trade.price * trade.qty - trade.fee;
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'setCashBalance': {
      s.cash = Math.max(0, Number(args[0] ?? payload?.cash ?? 0));
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'importLedgerCsv':
      return computeLedgerSnapshot(s) as T;
    case 'saveTradeReview': {
      const input = (args[0] ?? payload) as SaveTradeReviewInputDTO;
      const day = input.day || todayIso(0);
      const rev: TradeReviewDTO = {
        id: allocId(s),
        day,
        marketView: input.marketView,
        operations: input.operations,
        positions: input.positions,
        summary: input.summary,
        satisfaction: input.satisfaction ?? 4,
        mood: input.mood ?? '平静',
        tags: input.tags ?? [],
        symbols: input.symbols ?? [],
        updatedAt: now,
      };
      s.reviews = [rev, ...s.reviews.filter((r) => r.day !== day)];
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'saveTradePlan': {
      const input = (args[0] ?? payload) as SaveTradePlanInputDTO;
      const plan: TradePlanDTO = {
        id: allocId(s),
        symbol: input.symbol.trim().toLowerCase(),
        name: input.name?.trim() || input.symbol.toUpperCase(),
        direction: input.direction,
        triggerPrice: Number(input.triggerPrice),
        stopPrice: Number(input.stopPrice),
        targetPosition: Number(input.targetPosition ?? 100),
        reason: input.reason,
        day: todayIso(0),
        status: input.status ?? 'active',
        updatedAt: now,
      };
      s.plans.unshift(plan);
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'updateTradePlanStatus': {
      const id = Number(args[0] ?? payload?.id);
      const status = (args[1] ?? payload?.status) as PlanStatus;
      s.plans = s.plans.map((p) => (p.id === id ? { ...p, status, updatedAt: now } : p));
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'seedSampleLedger': {
      const fresh = createInitialState();
      s.txs = fresh.txs;
      s.reviews = fresh.reviews;
      s.plans = fresh.plans;
      s.cash = fresh.cash;
      saveState();
      return computeLedgerSnapshot(s) as T;
    }
    case 'formatShareReview': {
      const rev = s.reviews[0];
      return {
        text: rev
          ? `【${rev.day} 交易复盘】\n大盘观察：${rev.marketView}\n操作纪律：${rev.operations}\n一句话总结：${rev.summary}\n（记录于刘看山桌面伴侣 · 非投资建议）`
          : '今天还没有写收盘复盘，先记下一笔心情和交易纪律吧。',
      } as T;
    }
    case 'reviewTradingLedger': {
      const snapshot = computeLedgerSnapshot(s);
      const res: LedgerAiReviewDTO = {
        summary: `账本离线体检：当前模拟总资产 ¥${snapshot.summary.totalAsset.toLocaleString()}，浮盈 ${snapshot.summary.floatPnl >= 0 ? '+' : ''}¥${snapshot.summary.floatPnl}。历史「冷静/克制」状态下的操作胜率显著高于「焦虑」状态，建议继续遵守既定触发价计划。`,
        disclaimer: STOCK_DISCLAIMER,
        snapshot,
      };
      return res as T;
    }
    case 'getThsMcpStatus': {
      const res: ThsMcpStatusDTO = { presets: [], servers: s.mcpServers };
      return res as T;
    }
    case 'connectThsMcp': {
      const input = (args[0] ?? payload) as ThsMcpConnectInputDTO;
      const res: ThsMcpConnectResultDTO = {
        ok: false,
        serverName: input.name || 'ths-mcp',
        registeredTools: [],
        blockedWriteTools: [],
        detectedTools: {},
        servers: s.mcpServers,
        error: '同花顺本地 MCP 同步仅在桌面客户端可用，浏览器演示版已预置完整 FIFO 模拟账本。',
      };
      return res as T;
    }
    case 'syncThsMcp': {
      const res: ThsSyncResultDTO = {
        preview: {
          serverName: 'offline',
          sourceLabel: '离线演示',
          detectedTools: {},
          blockedWriteTools: [],
          positions: [],
          trades: [],
          newTradesCount: 0,
          duplicateTradesCount: 0,
          watchlist: [],
          cash: s.cash,
          localCash: s.cash,
          diffs: [],
          warnings: ['仅桌面端支持连接本地同花顺 MCP'],
          syncedAt: now,
        },
        applied: false,
        importedTrades: 0,
        skippedTrades: 0,
        adjustedPositions: 0,
        cashUpdated: false,
        snapshot: computeLedgerSnapshot(s),
      };
      return res as T;
    }
    case 'listDreams':
      return s.dreams as T;
    case 'paintDream': {
      const hint = String(args[0] ?? payload?.hint ?? '').trim();
      const idx = s.dreams.length;
      const captions = [
        '昨晚刘看山梦见一盏飘在冰湖上的台灯，灯罩里装满了没写完的知乎草稿纸。',
        '昨晚刘看山梦见一条挂在云上的银色鳕鱼，游过留声机时掉下来几颗音符。',
        '昨晚刘看山梦见自己的短尾巴长成了降落伞，慢慢飘过一片安静的纸船海。',
      ];
      const caption = hint
        ? `昨晚刘看山梦见「${hint.slice(0, 14)}」化作一片会发光的雪原，狐狸在上面慢慢走。`
        : captions[idx % captions.length];
      const dream: DreamDTO = {
        id: `dream-${allocId(s)}`,
        date: todayIso(0),
        caption,
        prompt: hint || 'offline watercolor dream',
        imageDataUrl: renderBrowserDreamSvg(caption, idx),
        source: 'watercolor-svg',
        createdAt: now,
      };
      s.dreams.unshift(dream);
      saveState();
      return dream as T;
    }
    case 'quickSearch': {
      const input = (args[0] ?? payload) as { query: string; primaryMode?: 'zhihu' | 'local'; sourceApp?: string; captureMethod?: SelectionSourceKind; skipRecord?: boolean; zhihuCount?: number };
      const q = String(input.query ?? '').trim();
      const zhihuItems = buildDemoZhihuQuickHits(q, input.zhihuCount ?? 4);
      const local = searchLocalItems(s, q);
      const record: SelectionRecordDTO = {
        id: allocId(s),
        query: q,
        normalizedQuery: q.toLowerCase(),
        action: input.primaryMode === 'local' ? 'local_search' : 'zhihu_search',
        sourceApp: input.sourceApp || 'BrowserDemo',
        captureMethod: input.captureMethod || 'manual',
        zhihuHits: zhihuItems.length,
        localHits: local.items.length,
        note: '',
        pinned: false,
        zhihuSnapshot: zhihuItems,
        createdAt: now,
        updatedAt: now,
      };
      if (!input.skipRecord && q) {
        s.records.unshift(record);
        saveState();
        emit('onAppEvent', 'quicksearch:updated');
      }
      const res: QuickSearchResultDTO = {
        query: q,
        primaryMode: input.primaryMode ?? 'zhihu',
        sourceApp: record.sourceApp,
        captureMethod: record.captureMethod,
        zhihu: { items: zhihuItems, source: 'demo' },
        local,
        record,
        elapsedMs: 18,
      };
      return res as T;
    }
    case 'executeSelectionAction': {
      const input = (args[0] ?? payload) as { query: string; action: SelectionActionKind; sourceApp?: string; captureMethod?: SelectionSourceKind; note?: string };
      const query = input.query.trim();
      if (!query) return { ok: false, message: '没有读到选中的文字' } as T;
      const sourceApp = input.sourceApp ?? 'BrowserDemo';
      if (input.action === 'zhihu_search' || input.action === 'local_search') {
        const searchResult = await invokeOfflineApi<QuickSearchResultDTO>('quickSearch', {
          query, sourceApp, captureMethod: input.captureMethod, primaryMode: input.action === 'local_search' ? 'local' : 'zhihu',
        });
        return { ok: true, record: searchResult.record, searchResult, message: '已完成离线快搜' } as T;
      }
      if (input.action === 'basket') await invokeOfflineApi('addToBasket', { query, note: input.note, sourceApp });
      if (input.action === 'memory') await invokeOfflineApi('addMemory', { kind: 'event', subject: query.slice(0, 12), content: query });
      const record: SelectionRecordDTO = {
        id: allocId(s), query, normalizedQuery: query.toLowerCase(), action: input.action, sourceApp,
        captureMethod: input.captureMethod ?? 'manual', zhihuHits: 0, localHits: 0, note: input.note ?? '',
        pinned: false, zhihuSnapshot: [], createdAt: now, updatedAt: now,
      };
      s.records.unshift(record);
      saveState();
      emit('onAppEvent', 'quicksearch:updated');
      return { ok: true, record, message: input.action === 'basket' ? '已加入素材篮' : '已记录划词' } as T;
    }
    case 'getQuickSearchSnapshot':
      return buildQuickSearchSnapshot(s) as T;
    case 'updateQuickSearchSettings': {
      const patch = (args[0] ?? payload ?? {}) as Partial<QuickSearchSettingsDTO>;
      s.quickSearchSettings = { ...s.quickSearchSettings, ...patch };
      saveState();
      return s.quickSearchSettings as T;
    }
    case 'updateSelectionRecord': {
      const id = Number(args[0] ?? payload?.id);
      const patch = (args[1] ?? payload?.patch ?? {}) as Partial<SelectionRecordDTO>;
      let updated: SelectionRecordDTO | null = null;
      s.records = s.records.map((r) => (r.id === id ? (updated = { ...r, ...patch, updatedAt: now }) : r));
      saveState();
      return updated as T;
    }
    case 'removeSelectionRecord': {
      const id = Number(args[0] ?? payload?.id);
      const before = s.records.length;
      s.records = s.records.filter((r) => r.id !== id);
      saveState();
      return (s.records.length < before) as T;
    }
    case 'clearSelectionRecords': {
      s.records = [];
      saveState();
      return undefined as T;
    }
    case 'addToBasket': {
      const input = (args[0] ?? payload) as { query: string; sourceApp?: string; note?: string; tags?: string[] };
      const item: BasketItemDTO = {
        id: allocId(s),
        query: input.query,
        sourceApp: input.sourceApp || 'BrowserDemo',
        note: input.note || '',
        tags: input.tags ?? ['素材'],
        zhihuStatus: 'ready',
        zhihuSnapshot: buildDemoZhihuQuickHits(input.query, 2),
        createdAt: now,
        updatedAt: now,
      };
      s.basket.unshift(item);
      saveState();
      return item as T;
    }
    case 'updateBasketItem': {
      const id = Number(args[0] ?? payload?.id);
      const patch = (args[1] ?? payload?.patch ?? {}) as Partial<BasketItemDTO>;
      let updated: BasketItemDTO | null = null;
      s.basket = s.basket.map((b) => (b.id === id ? (updated = { ...b, ...patch, updatedAt: now }) : b));
      saveState();
      return updated as T;
    }
    case 'removeBasketItem': {
      const id = Number(args[0] ?? payload?.id);
      const before = s.basket.length;
      s.basket = s.basket.filter((b) => b.id !== id);
      saveState();
      return (s.basket.length < before) as T;
    }
    case 'clearBasket': {
      s.basket = [];
      saveState();
      return undefined as T;
    }
    case 'prepareBasketDraftComments': {
      const ids = (args[0] ?? payload?.ids) as number[] | undefined;
      const items = ids?.length ? s.basket.filter((b) => ids.includes(b.id)) : s.basket;
      return items.map((b, i) => ({
        id: `basket-${b.id}`,
        author: `素材篮 #${i + 1}`,
        text: `${b.query}${b.note ? `（笔记：${b.note}）` : ''}`,
        likes: 20,
      })) as T;
    }
    case 'summarizeZhihuHits': {
      const input = (args[0] ?? payload) as { query: string; hits: ZhihuQuickHitDTO[] };
      const res: ZhihuDigestDTO = {
        query: input.query,
        consensus: ['高赞讨论普遍强调可验证的一手细节与现实约束，而非抽象口号。'],
        gaps: ['缺少反方长期样本与普通人低预算起步的真实细节。'],
        counterQuestions: [`关于「${input.query}」，在只有 6 个月缓冲期时结论还成立吗？`],
        oneLineVerdict: `「${input.query}」适合用真实读者追问破题，补足反方边界。`,
        sourceCount: input.hits.length,
        mode: 'heuristic',
        createdAt: now,
      };
      return res as T;
    }
    case 'runSelectionMacro': {
      const input = (args[0] ?? payload) as { macroId: string; query: string; sourceApp?: string };
      const macro = s.quickSearchSettings.macros.find(({ id }) => id === input.macroId);
      if (!macro) throw new Error('找不到划词宏');
      const step = (action: SelectionActionKind) => (context: { query: string; sourceApp: string }) =>
        invokeOfflineApi('executeSelectionAction', { ...context, action });
      return await runSelectionMacro({
        ...input, macro,
        handlers: {
          zhihuSearch: (context) => invokeOfflineApi('quickSearch', { query: context.query, sourceApp: context.sourceApp }),
          localSearch: (context) => invokeOfflineApi('quickSearch', { query: context.query, sourceApp: context.sourceApp, primaryMode: 'local' }),
          addToBasket: (context) => invokeOfflineApi('addToBasket', { query: context.query, sourceApp: context.sourceApp }),
          clip: step('clip'), addMemory: step('memory'), sendToDraft: step('draft'), sendToChat: step('chat'),
        },
      }) as T;
    }
    case 'reindexLocalVault':
      return buildQuickSearchSnapshot(s).vault as T;
    case 'submitQuickCapture': {
      const input = (args[0] ?? payload) as QuickCaptureInputDTO;
      const isPromise = /提醒|明天|周五|答应|ddl/i.test(input.text);
      const route = input.forcedRoute ?? (isPromise ? 'promise' : 'memory_note');
      const mem = await invokeOfflineApi<MemoryDTO>('addMemory', {
        kind: route === 'promise' ? 'promise' : 'event',
        subject: input.text.slice(0, 12),
        content: input.text,
        dueAt: route === 'promise' ? now + 4 * 3600_000 : null,
      });
      const res: QuickCaptureResultDTO = {
        ok: true,
        route,
        routeLabel: route === 'promise' ? '承诺提醒' : '记忆纸条',
        summary: input.text,
        dueAt: mem.dueAt,
        tags: ['快速捕获'],
        recordId: mem.id,
      };
      return res as T;
    }
    case 'exportMarkdownArchive': {
      const md = [
        `# 刘看山离线演示档案 (${todayIso(0)})`,
        '',
        '## 共同记忆',
        ...s.memories.map((m) => `- [${m.kind}] **${m.subject}**：${m.content}`),
        '',
        '## 草稿列表',
        ...s.drafts.map((d) => `### ${d.title}\n\n${d.markdown}`),
      ].join('\n');
      if (typeof document !== 'undefined') {
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `kanshan-offline-archive-${todayIso(0)}.md`;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
      const res: MarkdownExportResultDTO = {
        ok: true,
        exportDir: '浏览器下载目录',
        fileCount: 1,
        counts: {
          memories: s.memories.length,
          drafts: s.drafts.length,
          clips: s.records.length,
          basket: s.basket.length,
          reviews: s.reviews.length,
          diary: s.diaries.length,
        },
        files: [`kanshan-offline-archive-${todayIso(0)}.md`],
      };
      return res as T;
    }
    case 'getActivityHeatmap':
      return buildHeatmapSnapshot(s, (args[0] ?? payload ?? {}) as ActivityHeatmapQueryDTO) as T;
    default:
      return undefined as T;
  }
}
