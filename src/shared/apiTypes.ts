/**
 * 前后端唯一共享契约（Electron IPC 与 Web Bridge HTTP API 严格同构）。
 */

export type SkinId = 'anime' | 'pixel';
export type AudioMode = 'speaker' | 'headset';
export type CommentSourceMode = 'cli' | 'paste' | 'demo';
export type MemoryKind = 'fact' | 'event' | 'promise' | 'boundary' | 'preference';
export type FocusState = 'focus' | 'normal' | 'distracted' | 'away' | 'dnd';
export type AppCategory = 'work' | 'meeting' | 'entertainment' | 'system' | 'unknown';

export interface UserTurnRequest {
  source: 'text' | 'voice' | 'asr';
  text: string;
  images?: string[];
}

export interface TurnProgressEventDTO {
  channel: 'chat' | 'voice';
  type: 'model_wait' | 'tool_start' | 'tool_end' | 'done';
  name?: string;
  args?: string;
  ok?: boolean;
  ts: number;
}

export interface ToolCallTraceDTO {
  name: string;
  args: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface CrisisHelplineDTO {
  label: string;
  number: string;
  note: string;
}

export interface TurnResponse {
  reply: string;
  toolCalls: ToolCallTraceDTO[];
  usedMemoryIds: string[];
  offline?: boolean;
  crisis?: boolean;
  helplines?: CrisisHelplineDTO[];
}

export interface MemoryDTO {
  id: number;
  kind: MemoryKind;
  subject: string;
  content: string;
  importance: number;
  confidence: number;
  happenedAt: string | null;
  dueAt: number | null;
  createdAt: number;
  updatedAt: number;
  lastHitAt: number | null;
  hitCount: number;
  pinned: boolean;
  status: 'active' | 'superseded' | 'archived';
}

export type TimePeriodLabel = '清晨' | '上午' | '中午' | '下午' | '傍晚' | '晚上' | '深夜';

export type DiaryComicStyle =
  | 'single-panel'
  | 'four-panel'
  | 'six-panel'
  | 'eight-panel'
  | 'multi-page';

export type DiaryComicLayout =
  | 'auto'
  | 'single-panel'
  | 'four-panel'
  | 'six-panel'
  | 'eight-panel';

export interface DiaryScheduleEventDTO {
  id: string;
  period: TimePeriodLabel;
  text: string;
  source: 'memory' | 'promise' | 'feed' | 'search' | 'draft' | 'stock' | 'dialogue' | 'manual';
  timestampMs?: number;
}

export interface DiaryScheduleEventInputDTO {
  period?: TimePeriodLabel;
  text: string;
}

export interface DiaryComicPanelDTO {
  index: number;
  period: TimePeriodLabel;
  text: string;
  sfx?: string;
}

export interface DiaryComicPageDTO {
  imageFile: string;
  imageUrl: string;
  cols: 1 | 2;
  rows: 1 | 2 | 3;
  panelItems: DiaryComicPanelDTO[];
  prompt: string;
  source: 'seedream' | 'comic-svg';
  usedReference: boolean;
  createdAt: number;
}

export interface DiaryComicDTO {
  imageFile: string;
  imageUrl: string;
  style: DiaryComicStyle;
  title?: string;
  cols?: 1 | 2;
  rows?: number;
  panels: string[];
  panelItems?: DiaryComicPanelDTO[];
  pages?: DiaryComicPageDTO[];
  prompt: string;
  source: 'seedream' | 'comic-svg';
  usedReference: boolean;
  createdAt: number;
}

export interface GenerateDiaryComicInputDTO {
  date?: string;
  /** 兼容旧字段（等价于 layout） */
  style?: DiaryComicLayout;
  layout?: DiaryComicLayout;
  regenerateDiary?: boolean;
  /** 用户在前端编辑/增补的当日日程时间线（按清晨→深夜排序） */
  scheduleEvents?: DiaryScheduleEventInputDTO[];
  /** true 时在现有漫画后追加新的一页（继续加格，不重画前面已画好的格子） */
  append?: boolean;
}

export interface DiaryDTO {
  id: number;
  date: string;
  content: string;
  mood: string;
  createdAt: number;
  comic?: DiaryComicDTO;
}

export interface FeedLogDTO {
  id: number;
  food: string;
  reply: string;
  createdAt: number;
}

export interface CommentCardDTO {
  id: string;
  author: string;
  chars: number;
  gist: string;
  quote: string;
  rawText: string;
  likes: number;
  score: number;
}

export interface CommentsFetchResult {
  mode: CommentSourceMode;
  fallbackUsed: boolean;
  sourceLabel: string;
  comments: CommentCardDTO[];
}

export interface ReplyCoachDTO {
  tension: string;
  matchedMemory?: string;
  prompts: string[];
  openerHint: string;
  antiTemplateNote: string;
}

export interface HotTopicCardDTO {
  title: string;
  url?: string;
  summary?: string;
  why: string;
  consensus: string;
  gap: string;
  angles: string[];
  source: 'live' | 'demo';
  searchRefs: Array<{ title: string; author: string; url: string; votes: number; excerpt?: string; topComments?: string[] }>;
}

export interface HotTopicSummaryDTO {
  title: string;
  url: string;
  summary: string;
  source: 'live' | 'demo';
}

export interface ZhihuSearchItemDTO {
  title: string;
  author: string;
  votes: number;
  comments: number;
  excerpt: string;
  url: string;
  contentType: string;
}

export interface ZhihuQuestionRecDTO {
  title: string;
  url: string;
}

export interface ZhihuQuestionAnswerDTO {
  contentToken: string;
  url: string;
  summary: string;
}

export interface ZhihuZhidaAnswerDTO {
  query: string;
  model: string;
  answer: string;
}

export interface ZhihuMeOverviewDTO {
  stats: {
    viewCount: number;
    likeCount: number;
    upvoteCount: number;
    commentCount: number;
    publishCount: number;
    followerCount: number;
    answerCount: number;
    articleCount: number;
  } | null;
  favorites: Array<{
    contentType: string;
    title: string;
    url: string;
    summary: string;
    authorName: string;
    likeCount: number;
    commentCount: number;
    favoriteCount: number;
    favlistTitle: string;
  }>;
  contents: Array<{
    contentType: string;
    title: string;
    url: string;
    likeCount: number;
    commentCount: number;
    summary: string;
  }>;
}

export type MaterialSourceKind = 'comment' | 'zhihu_search' | 'zhihu_answer' | 'hot_ref' | 'local_note' | 'basket' | 'user_thesis' | 'paste';

export interface MaterialDTO {
  id: string;
  cid: string;
  author: string;
  text: string;
  likes?: number;
  score: number;
  sourceKind?: MaterialSourceKind;
  title?: string;
  url?: string;
}

export interface ViewpointCardDTO {
  cid: string;
  author: string;
  stance: string;
  coreArgument: string;
  quote: string;
}

export interface ConflictPairDTO {
  topic: string;
  sideA: { cid: string; view: string };
  sideB: { cid: string; view: string };
  tension: string;
}

export interface StyleCardDTO {
  pov: string;
  sentenceStyle: string;
  opener: string;
  signatureWords: string[];
  toneNote: string;
  rawSummary: string;
}

export type DraftFramework = 'viewpoint' | 'retrospective' | 'comparison' | 'checklist';

export interface DraftBriefDTO {
  framework: DraftFramework;
  audience: string;
  thesis: string;
  boundary: string;
  counterpoint: string;
  goalAction: string;
  hasPersonalMaterial: boolean;
  privacyTerms: string[];
}

export interface DraftReviewScoresDTO {
  accuracy: number;
  viewpoint: number;
  usefulness: number;
  voice: number;
  readability: number;
}

export interface DraftReviewDTO {
  decision: 'pass' | 'revised' | 'needs_attention';
  averageScore: number;
  scores: DraftReviewScoresDTO;
  blockers: string[];
  suggestions: string[];
  aiStyleHints: string[];
  privacyAlerts: string[];
  revisedSectionIndexes: number[];
  source: 'llm' | 'heuristic';
}

export interface DraftSectionDTO {
  index: number;
  heading: string;
  content: string;
  citations: string[];
  violations: string[];
  uncitedSentences?: string[];
}

export type DraftStatus = 'researching' | 'drafting' | 'reviewed' | 'finalized';

export interface DraftRevisionDTO {
  id: string;
  createdAt: number;
  label: string;
  title: string;
  outline: string[];
  markdown: string;
  sections: DraftSectionDTO[];
}

export interface DraftCoverDTO {
  imageUrl: string;
  imageFile?: string;
  prompt: string;
  ratio: '16:9' | '3:4';
  source: 'seedream' | 'editorial-svg';
  createdAt: number;
}

export interface FullDraftDTO {
  id: string;
  title: string;
  outline: string[];
  sections: DraftSectionDTO[];
  markdown: string;
  violations: string[];
  uncitedSentences: string[];
  brief?: DraftBriefDTO;
  review?: DraftReviewDTO;
  materials?: MaterialDTO[];
  viewpointCards?: ViewpointCardDTO[];
  conflicts?: ConflictPairDTO[];
  oralAnswers?: Record<string, string>;
  styleCard?: StyleCardDTO;
  status?: DraftStatus;
  thesis?: string;
  researchSummary?: ZhihuDigestDTO;
  dynamicQuestions?: string[];
  revisions?: DraftRevisionDTO[];
  crossPosts?: Partial<Record<CrossPostPlatform, CrossPostResultDTO>>;
  cover?: DraftCoverDTO;
  updatedAt?: number;
}

export type DraftResearchSource = 'zhihu' | 'zhida' | 'local' | 'basket';

export interface DraftResearchInputDTO {
  topic?: string;
  thesis?: string;
  sources?: DraftResearchSource[];
  existingMaterials?: MaterialDTO[];
  maxItems?: number;
}

export interface DraftResearchResultDTO {
  query: string;
  thesis?: string;
  materials: MaterialDTO[];
  addedCount: number;
  sourceCounts: Record<DraftResearchSource, number>;
  digest?: ZhihuDigestDTO;
  viewpointCards: ViewpointCardDTO[];
  conflicts: ConflictPairDTO[];
  suggestedOutline: string[];
  recommendedFramework: DraftFramework;
  dynamicQuestions: string[];
  warnings: string[];
}

export interface ManualDraftEditInputDTO {
  draft: FullDraftDTO;
  title?: string;
  sections?: Array<{ index?: number; heading: string; content: string }>;
  materials?: MaterialDTO[];
  oralAnswers?: Record<string, string>;
  styleCard?: StyleCardDTO;
  label?: string;
  learnFromDiff?: boolean;
}

export interface GlobalReviseDraftInputDTO {
  draft: FullDraftDTO;
  instruction: string;
  materials?: MaterialDTO[];
  oralAnswers?: Record<string, string>;
  styleCard?: StyleCardDTO;
}

export interface DraftCoverInputDTO {
  draft?: FullDraftDTO;
  draftId?: string;
  title?: string;
  thesis?: string;
  ratio?: '16:9' | '3:4';
}

export type CleanDraftFormatMode = 'clean' | 'footnotes' | 'raw';

export type WritingRuleScope = 'global' | DraftFramework;

export interface WritingRuleDTO {
  id: string;
  key: string;
  rule: string;
  scope: WritingRuleScope;
  count: number;
  confirmed: boolean;
  hard: boolean;
  confidence: number;
  lastSeenAt: number;
  muted?: boolean;
  sampleInstruction?: string;
}

export interface WritingProfileDTO {
  styleCard?: StyleCardDTO;
  rules: WritingRuleDTO[];
  hardRules: WritingRuleDTO[];
  softHints: WritingRuleDTO[];
  updatedAt: number;
}

export type CrossPostPlatform = 'wechat' | 'xiaohongshu' | 'jike';

export interface CrossPostResultDTO {
  platform: CrossPostPlatform;
  platformLabel: string;
  title: string;
  content: string;
  tags: string[];
  wordCount: number;
  similarity: number;
  violations: string[];
  privacyAlerts: string[];
  passedGate: boolean;
  gateNotes: string[];
  source: 'llm' | 'heuristic';
}

export interface SkillDTO {
  name: string;
  description: string;
  whenToUse: string;
  tools: string[];
  loaded: boolean;
  source?: 'builtin' | 'custom';
}

export interface InstallSkillInputDTO {
  name: string;
  description: string;
  whenToUse: string;
  instructions: string;
}

export interface McpPresetDTO {
  id: string;
  label: string;
  badge: string;
  description: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  readOnly: boolean;
}

export interface McpServerDTO {
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  readOnly?: boolean;
  connected: boolean;
  tools: string[];
  blockedTools?: string[];
  error?: string;
}

export interface FocusSnapshotDTO {
  state: FocusState;
  score: number;
  manualDnd: boolean;
  shouldQuiet: boolean;
  category: AppCategory;
  reasons: string[];
  contentProtection: boolean;
  recent: Array<{ ts: number; category: AppCategory; state: FocusState; score: number; reason: string }>;
}

export interface InboxImageDTO {
  id: string;
  dataUrl: string;
  label: string;
  ts: number;
}

export interface VoicePresetDTO {
  id: string;
  label: string;
  gender: 'male' | 'female';
  style: string;
}

export interface AppStatusDTO {
  mode: 'electron' | 'web';
  skin: SkinId;
  demoMode: boolean;
  llmReady: boolean;
  llmModel: string;
  voiceReady: boolean;
  voiceState: string;
  voiceSpeaker: string;
  voicePresets: VoicePresetDTO[];
  audioMode: AudioMode;
  activeToolCount: number;
  maxTools: number;
  webUrl: string;
}

export interface JournalPayloadDTO {
  date: string;
  quote: string;
  quoteAuthor: string;
  diaryLine: string;
  mood: 'idle' | 'reading' | 'writing' | 'thinking' | 'celebrating' | 'eat' | 'sleeping';
  memoryNote: string;
  comic?: DiaryComicDTO;
}

export interface HoldingDTO {
  symbol: string;
  name: string;
  shares: number;
  cost: number;
}

export interface StockQuoteDTO {
  symbol: string;
  name: string;
  price: number;
  prevClose: number;
  change: number;
  changePct: number;
  direction: 'up' | 'down' | 'flat';
  updatedAt: number;
  stale?: boolean;
}

export interface HoldingValuationDTO extends HoldingDTO {
  quote?: StockQuoteDTO;
  marketValue?: number;
  pnl?: number;
  pnlPct?: number;
}

export interface StockAnomalyDTO {
  symbol: string;
  name: string;
  changePct: number;
  message: string;
}

export interface StockSnapshotDTO {
  holdings: HoldingValuationDTO[];
  anomalies: StockAnomalyDTO[];
  tradingHours: boolean;
  disclaimer: string;
  error?: string;
}

export type TradeSide = 'buy' | 'sell';
export type PlanStatus = 'draft' | 'active' | 'executed' | 'invalid';

export interface TradeTxDTO {
  id: number;
  symbol: string;
  name: string;
  side: TradeSide;
  date: string;
  price: number;
  qty: number;
  fee: number;
  pnl: number;
  reason: string;
  mood: string;
  createdAt: number;
}

export interface TradeReviewDTO {
  id: number;
  day: string;
  marketView: string;
  operations: string;
  positions: string;
  summary: string;
  satisfaction: number;
  mood: string;
  tags: string[];
  symbols: string[];
  updatedAt: number;
}

export interface TradePlanDTO {
  id: number;
  symbol: string;
  name: string;
  direction: TradeSide;
  triggerPrice: number;
  stopPrice: number;
  targetPosition: number;
  reason: string;
  day: string;
  status: PlanStatus;
  updatedAt: number;
}

export interface LedgerPositionDTO {
  symbol: string;
  name: string;
  qty: number;
  cost: number;
  price: number;
  market: number;
  weight: number;
  floatPnl: number;
  floatRate: number;
  realizedPnl: number;
  dayChangePct?: number;
  direction: 'up' | 'down' | 'flat';
}

export interface LedgerAttributionDTO {
  key: string;
  kind: 'mood' | 'tag';
  count: number;
  realized: number;
  wins: number;
  winRate: number;
}

export interface LedgerCurvePointDTO {
  day: string;
  value: number;
}

export interface LedgerSummaryDTO {
  totalAsset: number;
  totalMarket: number;
  totalCash: number;
  totalCost: number;
  floatPnl: number;
  floatRate: number;
  realizedPnl: number;
  winRate: number;
  profitFactor: number;
  tradeCount: number;
  closedCount: number;
  reviewCount: number;
  reviewCoverage: number;
  planExecuteRate: number;
  disciplineBreaks: number;
  avgHoldDays: number;
}

export interface LedgerSnapshotDTO {
  summary: LedgerSummaryDTO;
  positions: LedgerPositionDTO[];
  txs: TradeTxDTO[];
  reviews: TradeReviewDTO[];
  plans: TradePlanDTO[];
  attributions: LedgerAttributionDTO[];
  curve: LedgerCurvePointDTO[];
  heat: Record<string, number>;
  anomalies: StockAnomalyDTO[];
  tradingHours: boolean;
  disclaimer: string;
  quoteError?: string;
}

export interface RecordTradeInputDTO {
  symbol: string;
  name?: string;
  side: TradeSide;
  date?: string;
  price: number;
  qty: number;
  fee?: number;
  reason?: string;
  mood?: string;
}

export interface SaveTradeReviewInputDTO {
  day?: string;
  marketView: string;
  operations: string;
  positions: string;
  summary: string;
  satisfaction?: number;
  mood?: string;
  tags?: string[];
  symbols?: string[];
}

export interface SaveTradePlanInputDTO {
  symbol: string;
  name?: string;
  direction: TradeSide;
  triggerPrice: number;
  stopPrice: number;
  targetPosition?: number;
  reason: string;
  status?: PlanStatus;
}

export interface LedgerAiReviewDTO {
  summary: string;
  disclaimer: string;
  snapshot: LedgerSnapshotDTO;
}

export type ThsPresetId = 'ths-easyths' | 'ths-guling' | 'ths-moni' | 'ths-fuyao' | 'ths-demo';

export interface ThsMcpPresetDTO {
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

export interface DetectedThsToolsDTO {
  positionTool?: string;
  balanceTool?: string;
  filledOrdersTool?: string;
  settlementTool?: string;
  watchlistTool?: string;
}

export interface ThsPositionDiffDTO {
  symbol: string;
  name: string;
  localQty: number;
  remoteQty: number;
  deltaQty: number;
  remoteCost: number;
  remotePrice: number;
  action: 'add' | 'adjust' | 'reduce' | 'match';
}

export interface ThsSyncPreviewDTO {
  serverName: string;
  sourceLabel: string;
  detectedTools: DetectedThsToolsDTO;
  blockedWriteTools: string[];
  positions: Array<{ symbol: string; name: string; qty: number; cost: number; price?: number }>;
  trades: Array<{ externalId: string; symbol: string; name: string; side: TradeSide; date: string; price: number; qty: number; fee: number }>;
  newTradesCount: number;
  duplicateTradesCount: number;
  watchlist: string[];
  cash: number | null;
  localCash: number;
  diffs: ThsPositionDiffDTO[];
  warnings: string[];
  syncedAt: number;
}

export interface ThsSyncResultDTO {
  preview: ThsSyncPreviewDTO;
  applied: boolean;
  importedTrades: number;
  skippedTrades: number;
  adjustedPositions: number;
  cashUpdated: boolean;
  snapshot: LedgerSnapshotDTO;
}

export interface ThsMcpStatusDTO {
  presets: ThsMcpPresetDTO[];
  servers: McpServerDTO[];
}

export interface ThsMcpConnectInputDTO {
  presetId?: ThsPresetId;
  name?: string;
  transport?: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

export interface ThsMcpConnectResultDTO {
  ok: boolean;
  serverName: string;
  registeredTools: string[];
  blockedWriteTools: string[];
  detectedTools: DetectedThsToolsDTO;
  servers: McpServerDTO[];
  error?: string;
}

export interface DreamDTO {
  id: string;
  date: string;
  caption: string;
  prompt: string;
  imageDataUrl: string;
  source: 'seedream' | 'watercolor-svg';
  createdAt: number;
}

export interface BubbleActionDTO {
  id: string;
  label: string;
  emphasis?: 'primary' | 'subtle' | 'danger';
}

export type ProactiveCallScene = 'checkin' | 'promise' | 'note' | 'late-night' | 'stock-comfort';

export interface PetBubbleCallMetaDTO {
  briefId: string;
  scene: ProactiveCallScene;
  title: string;
  ringtone?: boolean;
  expiresAt?: number;
}

export interface PetBubbleDTO {
  id: string;
  text: string;
  kind: 'speech' | 'promise' | 'nudge' | 'call-invite';
  memoryId?: number;
  promptText?: string;
  ttlMs?: number;
  actions?: BubbleActionDTO[];
  callMeta?: PetBubbleCallMetaDTO;
}

export interface ProactiveCallTriggerResultDTO {
  dispatched: boolean;
  reason: string;
  scene?: ProactiveCallScene;
  bubble?: PetBubbleDTO;
}

export type DesktopCallPhase = 'incoming' | 'connecting' | 'listening' | 'speaking' | 'error';

export interface DesktopCallTranscriptDTO {
  role: 'user' | 'assistant';
  text: string;
  final: boolean;
}

export interface DesktopCallStateDTO {
  phase: DesktopCallPhase;
  bubble?: PetBubbleDTO;
  audioMode: AudioMode;
  micMuted: boolean;
  voiceSpeaker: string;
  voicePresets: VoicePresetDTO[];
  startedAt?: number;
  subtitle?: DesktopCallTranscriptDTO;
  detail?: string;
  /** 每次新来电或新起呼递增，用于重新触发「来电放大」入场动效 */
  seq: number;
}

export interface CursorSignalDTO {
  inside: boolean;
  localX?: number;
  localY?: number;
  forceSync?: boolean;
}

export interface StudioHandoffDTO {
  target: 'chat' | 'draft' | 'stock' | 'quicksearch';
  text: string;
  sourceNote?: string;
  stockSubTab?: 'overview' | 'positions' | 'trade' | 'review';
  quickSearchMode?: 'zhihu' | 'local';
  quickSearchResult?: QuickSearchResultDTO;
  sourceApp?: string;
}

export type SelectionActionKind =
  | 'zhihu_search'
  | 'local_search'
  | 'basket'
  | 'clip'
  | 'memory'
  | 'draft'
  | 'chat'
  | 'stock';

export type SelectionSourceKind = 'uia' | 'clipboard' | 'manual' | 'studio' | 'pet';

export type SelectionMacroStepKind =
  | 'zhihu_search'
  | 'local_search'
  | 'basket'
  | 'clip'
  | 'memory'
  | 'draft'
  | 'chat'
  | 'zhihu_digest';

export interface SelectionMacroDTO {
  id: string;
  name: string;
  description: string;
  steps: SelectionMacroStepKind[];
  silent: boolean;
  tag?: string;
  builtIn?: boolean;
}

export interface QuickSearchSettingsDTO {
  enabled: boolean;
  autoFloatTrigger: boolean;
  hotkey: string;
  captureHotkey: string;
  respectFocusQuiet: boolean;
  minChars: number;
  maxChars: number;
  excludedApps: string[];
  vaultDirs: string[];
  macros: SelectionMacroDTO[];
}

export interface ZhihuQuickHitDTO {
  title: string;
  author: string;
  contentType: string;
  contentId: string;
  excerpt: string;
  url: string;
  votes: number;
  comments: number;
  topComments: string[];
}

export interface ZhihuDigestDTO {
  query: string;
  consensus: string[];
  gaps: string[];
  counterQuestions: string[];
  oneLineVerdict: string;
  sourceCount: number;
  mode: 'llm' | 'heuristic';
  createdAt: number;
}

export interface BasketItemDTO {
  id: number;
  query: string;
  sourceApp: string;
  note: string;
  tags: string[];
  zhihuStatus: 'pending' | 'ready' | 'offline';
  zhihuSnapshot: ZhihuQuickHitDTO[];
  createdAt: number;
  updatedAt: number;
}

export interface SelectionMacroRunResultDTO {
  macroId: string;
  macroName: string;
  query: string;
  executedSteps: SelectionMacroStepKind[];
  searchResult?: QuickSearchResultDTO;
  basketItem?: BasketItemDTO;
  digest?: ZhihuDigestDTO;
  message: string;
}

export type LocalSearchSource = 'memory' | 'draft' | 'diary' | 'stock' | 'clip' | 'vault';

export interface LocalSearchHitDTO {
  source: LocalSearchSource;
  id: string;
  title: string;
  snippet: string;
  meta?: string;
  score: number;
  ts: number;
  filePath?: string;
  lineNumber?: number;
}

export interface LocalVaultStatusDTO {
  dirs: string[];
  indexedFiles: number;
  totalBytes: number;
  lastIndexedAt: number | null;
  watching: boolean;
  lastError?: string;
}

export interface SelectionRecordDTO {
  id: number;
  query: string;
  normalizedQuery: string;
  action: SelectionActionKind;
  sourceApp: string;
  captureMethod: SelectionSourceKind;
  zhihuHits: number;
  localHits: number;
  note: string;
  pinned: boolean;
  zhihuSnapshot: ZhihuQuickHitDTO[];
  createdAt: number;
  updatedAt: number;
}

export interface SelectionFrequencyDTO {
  normalizedQuery: string;
  displayQuery: string;
  count: number;
  lastUsedAt: number;
  lastAction: SelectionActionKind;
  sourceApps: string[];
  zhihuHits: number;
  localHits: number;
  pinned: boolean;
}

export interface SelectionStatsDTO {
  totalRecords: number;
  todayRecords: number;
  uniqueQueries: number;
  zhihuSearches: number;
  localSearches: number;
  estimatedMinutesSaved: number;
  topApps: Array<{ app: string; count: number }>;
}

export interface QuickSearchResultDTO {
  query: string;
  primaryMode: 'zhihu' | 'local';
  sourceApp: string;
  captureMethod: SelectionSourceKind;
  zhihu: {
    items: ZhihuQuickHitDTO[];
    source: 'live' | 'cache' | 'demo' | 'offline';
    error?: string;
  };
  local: {
    items: LocalSearchHitDTO[];
    counts: Record<LocalSearchSource, number>;
  };
  record: SelectionRecordDTO;
  elapsedMs: number;
}

export interface SelectionWatcherStatusDTO {
  active: boolean;
  mode: 'windows-uia' | 'hotkey-only' | 'web';
  hotkey: string;
  captureHotkey: string;
  hotkeyRegistered: boolean;
  captureHotkeyRegistered: boolean;
  lastError?: string;
}

export interface QuickSearchSnapshotDTO {
  settings: QuickSearchSettingsDTO;
  stats: SelectionStatsDTO;
  topKeywords: SelectionFrequencyDTO[];
  records: SelectionRecordDTO[];
  basket: BasketItemDTO[];
  macros: SelectionMacroDTO[];
  vault: LocalVaultStatusDTO;
  watcherStatus: SelectionWatcherStatusDTO;
}

export type QuickCaptureRouteKind = 'promise' | 'stock_review' | 'basket' | 'memory_note';

export interface QuickCaptureInputDTO {
  text: string;
  sourceApp?: string;
  forcedRoute?: QuickCaptureRouteKind;
}

export interface QuickCaptureResultDTO {
  ok: boolean;
  route: QuickCaptureRouteKind;
  routeLabel: string;
  summary: string;
  dueAt?: number | null;
  tags: string[];
  recordId?: number | string;
}

export interface MarkdownExportResultDTO {
  ok: boolean;
  exportDir: string;
  fileCount: number;
  counts: {
    memories: number;
    drafts: number;
    clips: number;
    basket: number;
    reviews: number;
    diary: number;
  };
  files: string[];
}

export interface CompanionSettingsDTO {
  enabled: boolean;
  dailyCap: number;
  quietFromHour: number;
  quietToHour: number;
  minIdleSec: number;
  maxIdleSec: number;
  callInviteEnabled: boolean;
  callDailyCap: number;
  callRingtone: boolean;
}

export interface CompanionRhythmSnapshotDTO {
  settings: CompanionSettingsDTO;
  sentToday: number;
  remainingToday: number;
  nextSlotAt: number | null;
  consecutiveDismissals: number;
  backedOff: boolean;
  lastGateReason: string;
  callsSentToday: number;
  callsRemainingToday: number;
  lastCallGateReason: string;
  voiceReady: boolean;
}

export interface StockCompanionSettingsDTO {
  enabled: boolean;
  dropThresholdPct: number;
  surgeThresholdPct: number;
  dailyCap: number;
}

export interface StockPulseSnapshotDTO {
  settings: StockCompanionSettingsDTO;
  sentToday: number;
  quietToday: boolean;
  topicMuted: boolean;
  tradingHours: boolean;
  weightedDayPct: number | null;
  moverName: string | null;
  moverPct: number | null;
  worstTrigger: string | null;
  lastReason: string;
  disclaimer: string;
}

export type ActivityCategory = 'chat' | 'writing' | 'search' | 'companion' | 'stock';
export type HeatmapMetric = 'all' | 'tokens' | 'focus' | ActivityCategory;
export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;
export type TokenOperationKind = 'chat' | 'complete' | 'vision' | 'image' | 'voice' | 'asr';

export interface ActivityDayEventDTO {
  ts: number;
  category: ActivityCategory;
  action: string;
  label: string;
  tokens?: number;
}

export interface DailyHeatmapCellDTO {
  date: string; // YYYY-MM-DD (local)
  weekday: number; // 0 = Sun .. 6 = Sat
  totalActivities: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  llmCalls: number;
  imageCalls: number;
  focusMinutes: number;
  workMinutes: number;
  meetingMinutes: number;
  activeMinutes: number;
  peakFocusScore: number;
  categories: Record<ActivityCategory, number>;
  activityLevel: HeatmapLevel;
  tokenLevel: HeatmapLevel;
  focusLevel: HeatmapLevel;
  categoryLevels: Record<ActivityCategory, HeatmapLevel>;
  topEvents: ActivityDayEventDTO[];
}

export interface ModelUsageStatDTO {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  avgDurationMs: number;
}

export interface HeatmapPeakDayDTO {
  date: string;
  value: number;
}

export interface ActivityHeatmapSummaryDTO {
  totalActivities: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  llmCalls: number;
  imageCalls: number;
  totalFocusMinutes: number;
  totalWorkMinutes: number;
  totalMeetingMinutes: number;
  totalActiveMinutes: number;
  activeDays: number;
  tokenActiveDays: number;
  focusActiveDays: number;
  currentStreak: number;
  bestStreak: number;
  tokenCurrentStreak: number;
  tokenBestStreak: number;
  focusCurrentStreak: number;
  focusBestStreak: number;
  avgDailyActivities: number;
  avgDailyTokens: number;
  avgDailyFocusMinutes: number;
  peakActivityDay: HeatmapPeakDayDTO | null;
  peakTokenDay: HeatmapPeakDayDTO | null;
  peakFocusDay: HeatmapPeakDayDTO | null;
  categoryTotals: Record<ActivityCategory, number>;
  models: ModelUsageStatDTO[];
}

export interface ActivityHeatmapSnapshotDTO {
  days: number;
  startDate: string;
  endDate: string;
  isDemo: boolean;
  hasRealTokens: boolean;
  hasRealFocus: boolean;
  cells: DailyHeatmapCellDTO[];
  summary: ActivityHeatmapSummaryDTO;
}

export interface ActivityHeatmapQueryDTO {
  days?: number;
  includeDemo?: boolean;
}
