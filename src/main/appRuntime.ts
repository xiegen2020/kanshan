import { AsyncLocalStorage } from 'node:async_hooks';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { WebSocket } from 'ws';
import type {
  ActivityCategory,
  ActivityHeatmapQueryDTO,
  ActivityHeatmapSnapshotDTO,
  AppStatusDTO,
  AudioMode,
  CleanDraftFormatMode,
  CommentSourceMode,
  CommentsFetchResult,
  CompanionRhythmSnapshotDTO,
  CompanionSettingsDTO,
  ConflictPairDTO,
  CrossPostPlatform,
  CrossPostResultDTO,
  DiaryComicDTO,
  DiaryComicLayout,
  DiaryComicPageDTO,
  DiaryDTO,
  DiaryScheduleEventDTO,
  DiaryScheduleEventInputDTO,
  DraftBriefDTO,
  DraftCoverDTO,
  DraftCoverInputDTO,
  DraftFramework,
  DraftResearchInputDTO,
  DraftResearchResultDTO,
  DraftRevisionDTO,
  DraftReviewDTO,
  DraftStatus,
  FeedLogDTO,
  FocusSnapshotDTO,
  FullDraftDTO,
  GenerateDiaryComicInputDTO,
  GlobalReviseDraftInputDTO,
  HotTopicCardDTO,
  HotTopicSummaryDTO,
  InboxImageDTO,
  InstallSkillInputDTO,
  JournalPayloadDTO,
  ManualDraftEditInputDTO,
  MaterialDTO,
  MaterialSourceKind,
  McpPresetDTO,
  McpServerDTO,
  MemoryDTO,
  MemoryKind,
  PetBubbleDTO,
  ProactiveCallScene,
  ProactiveCallTriggerResultDTO,
  BasketItemDTO,
  LocalVaultStatusDTO,
  MarkdownExportResultDTO,
  QuickCaptureInputDTO,
  QuickCaptureResultDTO,
  QuickSearchResultDTO,
  QuickSearchSettingsDTO,
  QuickSearchSnapshotDTO,
  ReplyCoachDTO,
  SelectionActionKind,
  SelectionMacroRunResultDTO,
  SelectionRecordDTO,
  SelectionSourceKind,
  SelectionWatcherStatusDTO,
  SkillDTO,
  SkinId,
  StockCompanionSettingsDTO,
  StockPulseSnapshotDTO,
  StudioHandoffDTO,
  StyleCardDTO,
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
} from '../shared/apiTypes.js';
import type { PetAnchor } from '../core/pet/placement.js';
import {
  DISMISS_BACKOFF_THRESHOLD,
  applyNudgeFeedback,
  createEmptyLedger,
  evaluateProactiveGate,
  isItemCoolingDown,
  markNudgeDispatched,
  nextScheduledTime,
  normalizeCompanionSettings,
  sanitizeLedger,
  syncLedgerForDay,
  type CompanionLedger,
  type CompanionSettings,
} from '../core/companion/rhythm.js';
import {
  buildProactiveCallInvite,
  buildVoiceSessionInstructions,
  evaluateProactiveCallGate,
  markCallInviteDispatched,
  type VoiceCallBrief,
} from '../core/companion/proactiveCall.js';
import { createSdkArkClient, type SdkArkClient } from '../core/ai/client.js';
import { extToMime, mimeToExt } from '../core/ai/imageGen.js';
import type { ArkClient } from '../core/net/ark.js';
import { createSqliteMemoryStore, type DiaryEntry, type SqliteMemoryStore } from '../core/memory/sqliteStore.js';
import {
  inferDiaryMood,
  normalizeJournalMood,
  renderDiaryComicFallbackSvg,
  paintDiaryComicSequence,
  readDiaryComicDataUrl,
  readDiaryComicImage,
  saveDiaryComicSequence,
  type DiaryComicMeta,
} from '../core/diary/comicPainter.js';
import {
  buildDailyScheduleTimeline,
  type DiaryScheduleEvent,
} from '../core/diary/schedule.js';
import { extractMemoriesP1, reconcileAndStore, shouldTriggerExtract } from '../core/memory/extractor.js';
import { createFocusMonitor, type FocusMonitor } from '../core/focus/monitor.js';
import { createToolPool, MAX_ACTIVE_TOOLS, type ToolPool } from '../core/tools/pool.js';
import { SkillRegistry } from '../core/tools/skills.js';
import { ImageInbox, createSeeImageTool } from '../core/tools/vision.js';
import { createMcpManager, type McpServerConfig } from '../core/mcp/client.js';
import { createZhihuCli, type ZhihuCli } from '../core/zhihu/cli.js';
import {
  DEMO_COMIC_REL_PATH,
  DEMO_COMMENT_CARDS,
  DEMO_FEEDS_SEED,
  DEMO_HOT_TOPICS,
  DEMO_MEMORIES_SEED,
  DEMO_ME_OVERVIEW,
  DEMO_QUESTIONS,
  DEMO_RAW_COMMENTS,
  DEMO_STYLE_CARD,
  buildDemoQuestionAnswers,
  buildDemoZhidaAnswer,
  decideOfflineChatTurn,
  getDemoStockQuotes,
  pickDemoHotTopic,
  searchDemoZhihu,
} from '../core/offline/demoCatalog.js';
import { DEMO_DIARIES, DEMO_DREAMS, DEMO_HOLDINGS, DEMO_MCP_SERVERS, DEMO_SKILL_NAMES,
  buildDemoDrafts, demoActivity, demoClips, demoDay, demoLedgerSeed, demoWritingRules,
} from '../core/offline/demoWorkspace.js';
import { createCommentManager } from '../core/zhihu/comments.js';
import { DEMO_CALL_DRAFT_ID, DEMO_CALL_DRAFT_SAVED, updateDemoCallDraft } from '../core/offline/demoCall.js';
import { fetchHotTopicCard, fetchHotTopicList } from '../core/zhihu/hotTopics.js';
import {
  analyzeMaterials,
  applyManualDraftEdit,
  appendDraftRevision,
  buildDraftBrief,
  buildDynamicQuestions,
  buildOralEvidence,
  createDraftRevision,
  curateDraftMaterials,
  extractStyleCard,
  filterAndTagMaterials,
  formatDraftForPublish as formatCleanDraft,
  generateFullDraft,
  inspectDraftLocally,
  restoreDraftRevision as restoreRevisionInDraft,
  reviewAndPolishDraft,
  reviseDraftGlobally,
  rewriteDraftSection,
} from '../core/zhihu/draftPipeline.js';
import {
  buildWritingProfileSnapshot,
  confirmWritingRuleInData,
  emptyWritingProfileData,
  learnFromManualEditDiff,
  muteWritingRuleInData,
  recordRewriteLesson,
  sanitizeWritingProfileData,
  type WritingProfileStoreData,
} from '../core/zhihu/writingMemory.js';
import { generateCrossPost } from '../core/zhihu/crossPost.js';
import { paintDraftCover } from '../core/zhihu/coverPainter.js';
import { researchTopicForDraft } from '../core/zhihu/research.js';
import { PERSONA, findBannedPhrases } from '../core/persona.js';
import { suggestReplyAngle } from '../core/tools/replyCoach.js';
import { handleTurn, type DialogueTurn, type ProgressEvent, type TurnMemoryAdapter } from '../core/turn.js';
import {
  emptyDailyLifeRecord,
  pickPokeReaction,
  planDailyRituals,
  resolveCircadianPhase,
  sanitizeDailyLifeRecord,
  type DailyLifeRecord,
} from '../core/companion/dailyLife.js';
import {
  createEmptyStockPulseState,
  evaluateStockPulse,
  markStockPulseSent,
  markStockQuietToday,
  normalizeStockCompanionSettings,
  sanitizeStockPulseState,
  summarizePortfolioClimate,
  syncStockPulseState,
  type StockCompanionSettings,
  type StockPulseState,
} from '../core/companion/stockPulse.js';
import {
  ASR_ENDPOINT,
  buildAsrHeaders,
  decodeAsrServerFrame,
  encodeAudioChunk,
  encodeFullClientRequest,
} from '../core/voice/asr.js';
import {
  STOCK_DISCLAIMER,
  createHoldingsStore,
  detectAnomalies,
  fetchTencentQuotes,
  isTradingHours,
  reviewPortfolio,
  valuateHoldings,
  type StockQuote,
} from '../core/stock/portfolio.js';
import {
  createTradingLedgerStore,
  reviewTradingLedgerWithLlm,
  type PlanStatus,
  type TradeSide,
} from '../core/stock/journalLedger.js';
import {
  buildThsPresets,
  detectThsToolMapping,
  presetToServerConfig,
  syncThsMcpToLedger,
  type ThsPresetId,
} from '../core/stock/mcpSync.js';
import { createDreamStore, paintKanshanDream } from '../core/dream/painter.js';
import {
  createActivityStore,
  toLocalDateStr,
  type ActivityStore,
  type BackfillActivityItem,
} from '../core/telemetry/activityStore.js';
import { exportWorkspaceToMarkdown } from '../core/export/markdownExport.js';
import { parseQuickCapture } from '../core/quickcapture/router.js';
import { basketItemsToDraftComments, createBasketStore, type BasketStore } from '../core/quicksearch/basketStore.js';
import { summarizeZhihuHits } from '../core/quicksearch/digest.js';
import {
  buildSelectionMenuDescriptor,
  normalizeQuickSearchSettings,
  runQuickSearch,
} from '../core/quicksearch/engine.js';
import { createLocalVaultIndex, type LocalVaultIndex } from '../core/quicksearch/localVault.js';
import { normalizeMacros, runSelectionMacro } from '../core/quicksearch/macros.js';
import { createSelectionStore, type SelectionStore } from '../core/quicksearch/store.js';
import { VOICE_PRESETS, resolveVoiceSpeaker } from '../core/voice/bridge.js';
import { resolveLlm } from './llm.js';
import { resolveVoiceAuth } from './voice.js';

export interface AppConfig {
  pet: PetAnchor;
  skin?: SkinId;
  demoMode?: boolean;
  audioMode?: AudioMode;
  companion?: Partial<CompanionSettings>;
  stockCompanion?: Partial<StockCompanionSettings>;
  quickSearch?: Partial<QuickSearchSettingsDTO>;
  voice?: { key?: string; appId?: string; accessToken?: string; resourceId?: string; model?: string; voice?: string };
  llm?: { apiKey?: string; model?: string };
}

export interface RuntimeCallbacks {
  onSprite?: (semanticOrState: string) => void;
  onBubble?: (text: string) => void;
  onRichBubble?: (bubble: PetBubbleDTO) => void;
  onStudioHandoff?: (handoff: StudioHandoffDTO) => void;
  onSkinChange?: (skin: SkinId) => void;
  onToolsChanged?: () => void;
  onAppEvent?: (type: string) => void;
  onToggleVoice?: () => void;
  onStartVoiceCall?: (brief: VoiceCallBrief) => void;
  onVoiceMode?: (mode: AudioMode) => void;
  onVoiceSpeakerChange?: (voice: string) => void;
  onVoiceInterrupt?: () => void;
  onQuickSearchSettingsChanged?: (settings: QuickSearchSettingsDTO) => void;
  getSelectionWatcherStatus?: () => SelectionWatcherStatusDTO;
  captureClipboard?: () => Promise<{ ok: boolean; image?: { dataUrl: string; label: string }; error?: string }>;
  captureScreen?: () => Promise<{ ok: boolean; cancelled?: boolean; image?: { dataUrl: string; label: string }; error?: string }>;
  log?: (msg: string) => void;
}

function createFakeArk(
  getComments: () => Promise<CommentsFetchResult>,
  getHot: () => Promise<HotTopicCardDTO>,
): ArkClient {
  return {
    async chat({ messages }) {
      const last = messages[messages.length - 1];
      const userMsgs = messages.filter((m) => m.role === 'user');
      const latestUserText = (userMsgs[userMsgs.length - 1]?.content ?? '').trim();
      const toolMsg = [...messages].reverse().find((m) => m.role === 'tool');

      if (toolMsg && last.role === 'tool') {
        const decision = decideOfflineChatTurn(latestUserText, toolMsg.content ?? '{}');
        return { content: decision.content, toolCalls: [] };
      }

      const decision = decideOfflineChatTurn(latestUserText);
      if (decision.toolCall) {
        if (decision.toolCall.name === 'read_comments') {
          await getComments().catch(() => null);
        } else if (decision.toolCall.name === 'hot_topics') {
          await getHot().catch(() => null);
        }
        return {
          content: '',
          toolCalls: [{ id: `c${Date.now()}`, name: decision.toolCall.name, args: decision.toolCall.args }],
        };
      }
      return { content: decision.content, toolCalls: [] };
    },
  };
}

function createOfflineDemoZhihuCli(): ZhihuCli {
  return {
    async meContents(limit = 10) {
      return DEMO_ME_OVERVIEW.contents.slice(0, limit).map((c, idx) => ({
        ContentType: (c.contentType === 'answer' || c.contentType === 'question' ? c.contentType : 'article') as 'answer' | 'question' | 'article',
        Url: c.url,
        CreatedAt: Date.now() - (idx + 1) * 86_400_000,
        LikeCount: c.likeCount,
        CommentCount: c.commentCount,
        FavoriteCount: Math.round(c.likeCount * 0.4),
        Title: c.title,
        Summary: c.summary,
      }));
    },
    async meComments(_contentUrl, limit = 20) {
      return DEMO_RAW_COMMENTS.slice(0, limit).map((c) => ({ ...c }));
    },
    async hot(limit = 10) {
      return DEMO_HOT_TOPICS.slice(0, limit).map((h) => ({
        Title: h.title,
        Url: h.url ?? 'https://www.zhihu.com/hot',
        ThumbnailUrl: '',
        Summary: h.summary ?? h.why,
      }));
    },
    async searchZhihu(query, count = 5) {
      return searchDemoZhihu(query, count).map((item, idx) => ({
        Title: item.title,
        ContentType: item.contentType,
        ContentID: `demo-${idx + 1}`,
        ContentText: item.excerpt,
        Url: item.url,
        CommentCount: item.comments,
        VoteUpCount: item.votes,
        AuthorName: item.author,
        CommentInfoList: [{ Content: '王小明：能不能展开说说最关键的那一步是怎么做决定的？' }],
      }));
    },
    async questionRecommend(_query, count = 5) {
      return DEMO_QUESTIONS.slice(0, count).map((q) => ({ Title: q.title, Url: q.url }));
    },
    async questionAnswers(questionUrl, limit = 5) {
      return buildDemoQuestionAnswers(questionUrl, limit).map((a) => ({
        ContentToken: a.contentToken,
        Url: a.url,
        Summary: a.summary,
      }));
    },
    async answerZhida(query, model = 'zhida-fast-1p5') {
      return buildDemoZhidaAnswer(query, model);
    },
    async meFavoritesRecent(limit = 10) {
      return DEMO_ME_OVERVIEW.favorites.slice(0, limit).map((f) => ({
        ContentType: f.contentType,
        Title: f.title,
        Url: f.url,
        Summary: f.summary,
        AuthorName: f.authorName,
        LikeCount: f.likeCount,
        CommentCount: f.commentCount,
        FavoriteCount: f.favoriteCount,
        FavlistTitle: f.favlistTitle,
      }));
    },
    async meStats() {
      return DEMO_ME_OVERVIEW.stats!;
    },
    async meOverview() {
      return {
        stats: DEMO_ME_OVERVIEW.stats,
        favorites: DEMO_ME_OVERVIEW.favorites.map((f) => ({
          ContentType: f.contentType,
          Title: f.title,
          Url: f.url,
          Summary: f.summary,
          AuthorName: f.authorName,
          LikeCount: f.likeCount,
          CommentCount: f.commentCount,
          FavoriteCount: f.favoriteCount,
          FavlistTitle: f.favlistTitle,
        })),
        contents: DEMO_ME_OVERVIEW.contents.map((c, idx) => ({
          ContentType: (c.contentType === 'answer' || c.contentType === 'question' ? c.contentType : 'article') as 'answer' | 'question' | 'article',
          Url: c.url,
          CreatedAt: Date.now() - (idx + 1) * 86_400_000,
          LikeCount: c.likeCount,
          CommentCount: c.commentCount,
          FavoriteCount: Math.round(c.likeCount * 0.4),
          Title: c.title,
          Summary: c.summary,
        })),
      };
    },
  };
}

const FEED_REPLIES: Record<string, string> = {
  新鲜北冰洋鳕鱼: '是新鲜的北冰洋鳕鱼，刘看山吃得很认真。',
  冰镇小银鱼: '冰冰凉的，刘看山留着慢慢吃。',
  热牛奶: '有点烫鼻子，刘看山先吹两口。',
};

function todayDateStr(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function createAppRuntime(opts: {
  rootDir: string;
  dataDir: string;
  env?: Record<string, string | undefined>;
  mode?: 'electron' | 'web';
  offlineDemo?: boolean;
  callbacks?: RuntimeCallbacks;
}) {
  const { rootDir, dataDir } = opts;
  const env = opts.env ?? process.env;
  const offlineDemo = Boolean(
    opts.offlineDemo
    || env.PET_OFFLINE_DEMO === '1'
    || existsSync(join(rootDir, 'offline-demo.flag')),
  );
  const offlineMcpMessage = '离线演示使用本地样本，无法连接 MCP 服务。';
  const cb = opts.callbacks ?? {};
  const log = cb.log ?? (() => {});

  mkdirSync(dataDir, { recursive: true });
  const configPath = join(dataDir, 'config.json');
  const dbPath = join(dataDir, 'pet.sqlite');
  const mcpConfigPath = join(dataDir, 'mcp-servers.json');
  const holdingsStore = createHoldingsStore(join(dataDir, 'holdings.json'));
  const tradingLedger = createTradingLedgerStore(join(dataDir, 'trade-ledger.json'));
  const dreamStore = createDreamStore(join(dataDir, 'dreams.json'));
  const diaryComicsDir = join(dataDir, 'diary-comics');
  const draftCoversDir = join(dataDir, 'draft-covers');
  const selectionStore: SelectionStore = createSelectionStore(join(dataDir, 'quicksearch.sqlite'));
  const basketStore: BasketStore = createBasketStore(join(dataDir, 'basket.sqlite'));
  const localVault: LocalVaultIndex = createLocalVaultIndex(join(dataDir, 'vault.sqlite'), {
    onChange: () => cb.onAppEvent?.('quicksearch:changed'),
  });
  let lastQuotes: StockQuote[] = [];

  function loadConfig(): AppConfig {
    const fallback: AppConfig = {
      pet: { x: -1, y: -1 },
      skin: 'anime',
      demoMode: offlineDemo,
      audioMode: 'speaker',
      companion: normalizeCompanionSettings(),
      stockCompanion: normalizeStockCompanionSettings(),
      quickSearch: normalizeQuickSearchSettings(),
    };
    if (!existsSync(configPath)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<AppConfig>;
      return {
        pet: {
          x: parsed.pet?.x ?? -1,
          y: parsed.pet?.y ?? -1,
          ...(typeof parsed.pet?.displayId === 'number' ? { displayId: parsed.pet.displayId } : {}),
          ...(typeof parsed.pet?.relX === 'number' ? { relX: parsed.pet.relX } : {}),
          ...(typeof parsed.pet?.relY === 'number' ? { relY: parsed.pet.relY } : {}),
        },
        skin: parsed.skin === 'pixel' ? 'pixel' : 'anime',
        demoMode: Boolean(parsed.demoMode),
        audioMode: parsed.audioMode === 'headset' ? 'headset' : 'speaker',
        companion: normalizeCompanionSettings(parsed.companion),
        stockCompanion: normalizeStockCompanionSettings(parsed.stockCompanion),
        quickSearch: normalizeQuickSearchSettings(parsed.quickSearch),
        voice: parsed.voice,
        llm: parsed.llm,
      };
    } catch {
      log('config corrupt, fallback to defaults');
      return fallback;
    }
  }

  const cfg: AppConfig = loadConfig();

  const initialVaultDirs = normalizeQuickSearchSettings(cfg.quickSearch).vaultDirs;
  if (initialVaultDirs.length) {
    try {
      localVault.setDirs(initialVaultDirs);
      localVault.startWatching();
    } catch (e) {
      log(`local vault init failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function saveConfig(): void {
    const tmp = `${configPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    renameSync(tmp, configPath);
  }

  const sqlite: SqliteMemoryStore = createSqliteMemoryStore(dbPath);
  const activityStore: ActivityStore = createActivityStore(join(dataDir, 'telemetry.sqlite'));
  const telemetryCategoryContext = new AsyncLocalStorage<ActivityCategory>();

  function withTelemetryCategory<T>(category: ActivityCategory, fn: () => T): T {
    return telemetryCategoryContext.run(category, fn);
  }

  function trackActivity(
    category: ActivityCategory,
    action: string,
    label: string,
    extra?: { weight?: number; refKey?: string; now?: number },
  ): void {
    try {
      activityStore.recordActivity({
        category,
        action,
        label,
        weight: extra?.weight,
        refKey: extra?.refKey,
        now: extra?.now,
      });
      cb.onAppEvent?.('telemetry:updated');
    } catch {
      // Telemetry failures must never disrupt runtime actions.
    }
  }

  const rawFocus: FocusMonitor = createFocusMonitor();
  let lastFocusSampleTs: number | null = null;
  const focusBuffer = {
    day: '',
    focusSec: 0,
    workSec: 0,
    meetingSec: 0,
    activeSec: 0,
    peakScore: 0,
    lastTs: 0,
  };

  function flushFocusBuffer(): void {
    if (
      !focusBuffer.day
      || (focusBuffer.focusSec <= 0
        && focusBuffer.workSec <= 0
        && focusBuffer.meetingSec <= 0
        && focusBuffer.activeSec <= 0)
    ) {
      return;
    }
    try {
      activityStore.recordFocusDelta({
        day: focusBuffer.day,
        focusSec: focusBuffer.focusSec,
        workSec: focusBuffer.workSec,
        meetingSec: focusBuffer.meetingSec,
        activeSec: focusBuffer.activeSec,
        score: focusBuffer.peakScore,
        now: focusBuffer.lastTs || Date.now(),
      });
    } catch {
      // Telemetry failures must never disrupt focus sampling.
    } finally {
      focusBuffer.focusSec = 0;
      focusBuffer.workSec = 0;
      focusBuffer.meetingSec = 0;
      focusBuffer.activeSec = 0;
      focusBuffer.peakScore = 0;
    }
  }

  const focus: FocusMonitor = {
    push(sample) {
      const snap = rawFocus.push(sample);
      const prevTs = lastFocusSampleTs;
      lastFocusSampleTs = sample.ts;
      if (prevTs !== null && sample.ts > prevTs) {
        // 超过 15 秒视为休眠/挂起间隙，不把挂起时长计入专注
        const deltaSec = Math.min(15, Math.round((sample.ts - prevTs) / 1000));
        if (deltaSec > 0 && sample.idleSec < 180 && snap.state !== 'away' && snap.state !== 'distracted') {
          const day = toLocalDateStr(sample.ts);
          if (focusBuffer.day && focusBuffer.day !== day) {
            flushFocusBuffer();
          }
          focusBuffer.day = day;
          focusBuffer.lastTs = sample.ts;
          focusBuffer.activeSec += deltaSec;
          if (snap.category === 'work') focusBuffer.workSec += deltaSec;
          if (snap.category === 'meeting') focusBuffer.meetingSec += deltaSec;
          const isDeepFocus =
            snap.state === 'focus'
            || (snap.manualDnd && snap.category !== 'entertainment')
            || (snap.category === 'work' && snap.score >= 45);
          if (isDeepFocus) focusBuffer.focusSec += deltaSec;
          if (snap.score > focusBuffer.peakScore) focusBuffer.peakScore = snap.score;
          if (focusBuffer.activeSec >= 30 || focusBuffer.focusSec >= 30) {
            flushFocusBuffer();
          }
        }
      }
      return snap;
    },
    setManualDnd(on) {
      return rawFocus.setManualDnd(on);
    },
    snapshot() {
      return rawFocus.snapshot();
    },
    recentReasons() {
      return rawFocus.recentReasons();
    },
  };
  const pool: ToolPool = createToolPool(MAX_ACTIVE_TOOLS);
  const inbox = new ImageInbox();
  const inboxMeta = new Map<string, number>();

  const llmInfo = offlineDemo
    ? { apiKey: null, model: 'offline-demo', source: 'none' as const }
    : resolveLlm(env, cfg as unknown as { llm?: { apiKey?: string; model?: string } });
  const sdkArk: SdkArkClient | null = !offlineDemo && llmInfo.apiKey
    ? createSdkArkClient({
        apiKey: llmInfo.apiKey,
        model: llmInfo.model,
        onUsage: (ev) => {
          try {
            activityStore.recordTokenUsage({
              model: ev.model,
              operation: ev.operation,
              category: telemetryCategoryContext.getStore() ?? 'chat',
              inputTokens: ev.inputTokens,
              outputTokens: ev.outputTokens,
              cachedTokens: ev.cachedTokens,
              reasoningTokens: ev.reasoningTokens,
              totalTokens: ev.totalTokens,
              durationMs: ev.durationMs,
              ok: ev.ok,
            });
            cb.onAppEvent?.('telemetry:updated');
          } catch {
            // ignore telemetry errors
          }
        },
      })
    : null;

  const zhihuCli: ZhihuCli = offlineDemo
    ? createOfflineDemoZhihuCli()
    : createZhihuCli({
        cache: {
          get: <T,>(k: string, maxAgeMs: number) => sqlite.getCache<T>(k, maxAgeMs),
          set: (k: string, v: unknown) => sqlite.setCache(k, v),
        },
      });

  const commentManager = createCommentManager({
    cli: zhihuCli,
    demoFixturePath: join(rootDir, 'fixtures', 'comments.json'),
  });

  let voiceState = 'idle';
  let webUrl = offlineDemo ? '' : 'http://127.0.0.1:3721';
  let webBridgeBound = false;
  let turnsSinceExtract = 0;
  let contentProtection = true;
  let lastCompanionGateReason = 'idle';
  let lastCallGateReason = 'idle';
  let pokeCounter = 0;
  let lastActivityDate = '';
  const pendingCallBriefs = new Map<string, VoiceCallBrief>();
  let activeCallBrief: VoiceCallBrief | null = null;
  const CALL_BRIEF_TTL_MS = 5 * 60_000;

  function isVoiceReady(): boolean {
    if (offlineDemo) return false;
    return resolveVoiceAuth(env, cfg).mode !== 'none';
  }

  function isVoiceActive(): boolean {
    return ['connecting', 'listening', 'speaking'].includes(voiceState);
  }

  function storeCallBrief(brief: VoiceCallBrief, nowMs = Date.now()): void {
    for (const [id, existing] of pendingCallBriefs) {
      if (nowMs - existing.createdAt > CALL_BRIEF_TTL_MS) pendingCallBriefs.delete(id);
    }
    pendingCallBriefs.set(brief.id, brief);
  }

  function buildVoiceContext(briefId?: string): {
    instructions: string;
    openingPrompt?: string;
    brief?: VoiceCallBrief;
  } {
    const resolvedBrief =
      (briefId ? pendingCallBriefs.get(briefId) : undefined) ??
      (briefId && activeCallBrief?.id === briefId ? activeCallBrief : undefined) ??
      (!briefId ? activeCallBrief : undefined) ??
      null;
    if (resolvedBrief) {
      pendingCallBriefs.delete(resolvedBrief.id);
      if (activeCallBrief?.id === resolvedBrief.id) activeCallBrief = null;
    }

    pruneDialogue();
    const coreMemories = sqlite
      .openingContext(6)
      .map((m) => `[${m.kind}] ${m.content}`);
    const boundaries = sqlite
      .list({ kind: 'boundary' })
      .map((b) => (b.subject === b.content ? b.content : `${b.subject}（${b.content}）`));

    const instructions = buildVoiceSessionInstructions({
      persona: PERSONA,
      coreMemories,
      boundaries,
      recentDialogue: recentDialogue.map(({ role, content }) => ({ role, content })),
      callBrief: resolvedBrief,
    });
    return {
      instructions,
      ...(resolvedBrief ? { openingPrompt: resolvedBrief.openingPrompt, brief: resolvedBrief } : {}),
    };
  }
  const recentDialogue: Array<DialogueTurn & { ts: number }> = [];
  const DIALOGUE_MAX_ITEMS = 12;
  const DIALOGUE_TTL_MS = 2 * 3600_000;

  function pruneDialogue(nowMs = Date.now()): void {
    const cutoff = nowMs - DIALOGUE_TTL_MS;
    while (recentDialogue.length && recentDialogue[0].ts < cutoff) {
      recentDialogue.shift();
    }
    if (recentDialogue.length > DIALOGUE_MAX_ITEMS) {
      recentDialogue.splice(0, recentDialogue.length - DIALOGUE_MAX_ITEMS);
    }
  }

  function appendDialogue(role: 'user' | 'assistant', content: string, nowMs = Date.now()): void {
    const trimmed = content.trim().slice(0, 320);
    if (!trimmed) return;
    pruneDialogue(nowMs);
    const prev = recentDialogue[recentDialogue.length - 1];
    if (prev && prev.role === role && prev.content === trimmed) return;
    recentDialogue.push({ role, content: trimmed, ts: nowMs });
    if (recentDialogue.length > DIALOGUE_MAX_ITEMS) {
      recentDialogue.splice(0, recentDialogue.length - DIALOGUE_MAX_ITEMS);
    }
    lastActivityDate = todayDateStr();
  }

  function recordVoiceTranscript(role: 'user' | 'assistant', text: string, final: boolean): void {
    if (!final) return;
    appendDialogue(role, text);
    if (offlineDemo && role === 'assistant' && text === DEMO_CALL_DRAFT_SAVED) {
      const previous = sqlite.listDrafts().find(({ id }) => id === DEMO_CALL_DRAFT_ID);
      const draft = updateDemoCallDraft(previous ? toDraftDto(previous) : undefined);
      persistDraft(draft, draft.materials ?? [], draft.oralAnswers ?? {}, draft.styleCard);
      cb.onAppEvent?.('draft:saved');
    }
    if (role === 'user' && text.trim()) {
      trackActivity('chat', 'voice_turn', `语音对话：${text.trim().slice(0, 26)}`);
    }
  }

  const DAILY_LIFE_CACHE_KEY = 'companion:daily-life';
  let dailyLifeRecord: DailyLifeRecord = sanitizeDailyLifeRecord(
    sqlite.getCache<unknown>(DAILY_LIFE_CACHE_KEY, 365 * 86_400_000) ?? emptyDailyLifeRecord(),
  );

  function saveDailyLife(next: DailyLifeRecord): void {
    dailyLifeRecord = next;
    try {
      sqlite.setCache(DAILY_LIFE_CACHE_KEY, next);
    } catch (e) {
      log(`daily life cache save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function hasTodayActivity(dateKey: string): boolean {
    if (lastActivityDate === dateKey) return true;
    const todayPrefix = dateKey;
    const latestFeed = sqlite.listFeeds(1)[0];
    if (latestFeed) {
      const d = new Date(latestFeed.createdAt);
      const feedDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (feedDay === todayPrefix) return true;
    }
    const latestNote = sqlite.paperNotes(1)[0];
    if (latestNote) {
      const d = new Date(latestNote.createdAt);
      const noteDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (noteDay === todayPrefix) return true;
    }
    return false;
  }

  async function runDailyLifeTick(opts: {
    nowMs?: number;
    idleSec?: number;
    uiBusy?: boolean;
  } = {}): Promise<string[]> {
    const nowMs = opts.nowMs ?? Date.now();
    const d = new Date(nowMs);
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const hasTodayDream = dreamStore.list().some((item) => item.date === dateKey);
    const hasTodayDiary = sqlite.listDiary(1).some((entry) => entry.date === dateKey);
    const voiceActive = ['connecting', 'listening', 'speaking'].includes(voiceState);

    const tasks = planDailyRituals({
      nowMs,
      record: dailyLifeRecord,
      focusQuiet: focus.snapshot().shouldQuiet,
      uiBusy: Boolean(opts.uiBusy) || voiceActive,
      idleSec: opts.idleSec ?? 0,
      hasTodayActivity: hasTodayActivity(dateKey),
      hasTodayDream,
      hasTodayDiary,
    });

    const executed: string[] = [];
    for (const task of tasks) {
      if (task.kind === 'auto-dream') {
        saveDailyLife({ ...dailyLifeRecord, autoDreamDate: task.dateKey });
        executed.push('auto-dream');
        try {
          const dream = await paintKanshanDream({
            llm: sdkArk,
            arkApiKey: llmInfo.apiKey ?? undefined,
          });
          dreamStore.add(dream);
          cb.onAppEvent?.('dream:painted');
          if (task.notifyQuietly) {
            cb.onSprite?.('greet');
            cb.onBubble?.('昨晚刘看山做了个梦，已经收进梦境画廊了。');
          }
          log(`daily-life auto-dream painted source=${dream.source}`);
        } catch (e) {
          log(`daily-life auto-dream failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else if (task.kind === 'auto-diary') {
        saveDailyLife({ ...dailyLifeRecord, autoDiaryDate: task.dateKey });
        executed.push('auto-diary');
        try {
          const entry = await generateTodayDiary();
          log(`daily-life auto-diary saved date=${task.dateKey}`);
          if (!entry.comic) {
            const withComic = await generateDiaryComic({
              date: entry.date,
              layout: 'auto',
              quiet: true,
            });
            log(`daily-life auto-diary-comic painted date=${entry.date} source=${withComic.comic?.source ?? 'none'}`);
          }
        } catch (e) {
          log(`daily-life auto-diary failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else if (task.kind === 'late-night-care') {
        const companionSettings = currentCompanionSettings();
        if (!companionSettings.enabled) continue;
        saveDailyLife({ ...dailyLifeRecord, lateNightCareDate: task.dateKey });
        executed.push('late-night-care');
        const ledger = ensureSyncedLedger(nowMs);
        const callVerdict = evaluateProactiveCallGate({
          nowMs,
          settings: companionSettings,
          ledger,
          voiceReady: isVoiceReady(),
          voiceActive: isVoiceActive(),
          focusQuiet: focus.snapshot().shouldQuiet,
          uiBusy: Boolean(opts.uiBusy) || isVoiceActive(),
          allowQuietHours: true,
        });
        if (callVerdict.allow) {
          const { bubble, brief, itemKey } = buildProactiveCallInvite({
            scene: 'late-night',
            nowMs,
            ringtone: companionSettings.callRingtone,
          });
          storeCallBrief(brief, nowMs);
          persistLedger(markCallInviteDispatched(ledger, nowMs, itemKey, false, false));
          lastCallGateReason = 'call:late-night';
          cb.onSprite?.('call');
          if (cb.onRichBubble) cb.onRichBubble(bubble);
          else cb.onBubble?.(bubble.text);
          cb.onAppEvent?.('companion:changed');
          log(`daily-life late-night-call invited date=${task.dateKey}`);
        } else {
          lastCallGateReason = callVerdict.reason;
          cb.onSprite?.('sleepy');
          if (cb.onRichBubble) {
            cb.onRichBubble({
              id: `late-night-${nowMs}`,
              kind: 'nudge',
              text: task.text,
              ttlMs: 45_000,
              actions: [
                { id: 'call:sleep', label: '这就去睡', emphasis: 'primary' },
                { id: 'nudge:dismiss', label: '再收尾一会', emphasis: 'subtle' },
              ],
            });
          } else {
            cb.onBubble?.(task.text);
          }
          log(`daily-life late-night-care sent date=${task.dateKey}`);
        }
      }
    }
    return executed;
  }

  function pokePet(nowMs = Date.now()): { state: string; reply: string } {
    const reaction = pickPokeReaction(nowMs, pokeCounter++);
    cb.onSprite?.(reaction.semantic);
    cb.onBubble?.(reaction.reply);
    trackActivity('companion', 'poke_pet', '轻轻戳了一下刘看山', { now: nowMs });
    return { state: reaction.semantic, reply: reaction.reply };
  }

  const LEDGER_CACHE_KEY = 'companion:ledger';
  const LEDGER_TTL_MS = 365 * 86_400_000;
  let companionLedger: CompanionLedger = sanitizeLedger(
    sqlite.getCache<unknown>(LEDGER_CACHE_KEY, LEDGER_TTL_MS) ?? createEmptyLedger(),
  );

  function currentCompanionSettings(): CompanionSettings {
    return normalizeCompanionSettings(cfg.companion);
  }

  function persistLedger(next: CompanionLedger): void {
    companionLedger = next;
    try {
      sqlite.setCache(LEDGER_CACHE_KEY, next);
    } catch (e) {
      log(`companion ledger save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function ensureSyncedLedger(nowMs = Date.now()): CompanionLedger {
    const synced = syncLedgerForDay(companionLedger, currentCompanionSettings(), nowMs);
    if (synced !== companionLedger) persistLedger(synced);
    return synced;
  }

  function getCompanionSnapshot(nowMs = Date.now()): CompanionRhythmSnapshotDTO {
    const settings = currentCompanionSettings();
    const ledger = ensureSyncedLedger(nowMs);
    return {
      settings,
      sentToday: ledger.sentCount,
      remainingToday: Math.max(0, settings.dailyCap - ledger.sentCount),
      nextSlotAt: nextScheduledTime(ledger),
      consecutiveDismissals: ledger.consecutiveDismissals,
      backedOff: ledger.consecutiveDismissals >= DISMISS_BACKOFF_THRESHOLD,
      lastGateReason: lastCompanionGateReason,
      callsSentToday: ledger.callSentCount,
      callsRemainingToday: Math.max(0, settings.callDailyCap - ledger.callSentCount),
      lastCallGateReason,
      voiceReady: isVoiceReady(),
    };
  }

  function updateCompanionSettings(patch: Partial<CompanionSettingsDTO>): CompanionRhythmSnapshotDTO {
    cfg.companion = normalizeCompanionSettings({ ...currentCompanionSettings(), ...patch });
    saveConfig();
    ensureSyncedLedger(Date.now());
    cb.onAppEvent?.('companion:changed');
    return getCompanionSnapshot();
  }

  function isFeedSystemNote(content: string): boolean {
    return /^用户喂刘看山吃了/.test(content.trim());
  }

  function buildProactiveBubble(nowMs: number, manual: boolean): {
    bubble: PetBubbleDTO;
    itemKey: string;
    chosenPromise?: MemoryDTO;
  } {
    const duePromises = sqlite.duePromises(nowMs);
    const chosenPromise =
      duePromises.find((p) => !isItemCoolingDown(companionLedger, `promise:${p.id}`, nowMs)) ??
      (manual ? duePromises[0] : undefined);

    if (chosenPromise) {
      const snippet = chosenPromise.content.trim().slice(0, 26);
      return {
        itemKey: `promise:${chosenPromise.id}`,
        chosenPromise,
        bubble: {
          id: `promise-${chosenPromise.id}`,
          kind: 'promise',
          memoryId: chosenPromise.id,
          text: `之前约好的「${snippet}」，这会儿还惦记吗？`,
          ttlMs: 90_000,
          actions: [
            { id: 'promise:done', label: '已搞定', emphasis: 'primary' },
            { id: 'promise:snooze', label: '过几天再问', emphasis: 'subtle' },
            { id: 'promise:mute', label: '以后别提', emphasis: 'danger' },
          ],
        },
      };
    }

    const notes = sqlite.paperNotes(12).filter((n) => !isFeedSystemNote(n.content));
    const chosenNote =
      notes.find((n) => !isItemCoolingDown(companionLedger, `note:${n.id}`, nowMs)) ??
      (manual ? notes[0] : undefined);

    if (chosenNote) {
      const snippet = chosenNote.content.trim().slice(0, 24);
      return {
        itemKey: `note:${chosenNote.id}`,
        bubble: {
          id: `nudge-note-${chosenNote.id}`,
          kind: 'nudge',
          memoryId: chosenNote.id,
          text: `刘看山翻到之前的纸条：「${snippet}」，今天有新想法吗？`,
          promptText: `接着上次聊的「${chosenNote.content.slice(0, 80)}」，帮刘看山看看今天能不能往下写`,
          ttlMs: 75_000,
          actions: [
            { id: 'nudge:open', label: '聊聊这个', emphasis: 'primary' },
            { id: 'nudge:dismiss', label: '先忙着', emphasis: 'subtle' },
          ],
        },
      };
    }

    return {
      itemKey: 'general:hot-checkin',
      bubble: {
        id: `nudge-general-${nowMs}`,
        kind: 'nudge',
        text: '刘看山在桌边歇了一会儿，要不要翻一条今天的热榜聊聊？',
        promptText: '今天热榜有什么值得写的话题？',
        ttlMs: 75_000,
        actions: [
          { id: 'nudge:open', label: '看看热榜', emphasis: 'primary' },
          { id: 'nudge:dismiss', label: '先忙着', emphasis: 'subtle' },
        ],
      },
    };
  }

  function triggerProactiveCall(input: {
    manual?: boolean;
    scene?: 'auto' | ProactiveCallScene;
    idleSec?: number;
    uiBusy?: boolean;
    nowMs?: number;
    consumeSlot?: boolean;
    stockTargetName?: string;
    stockDropPctAbs?: number;
    stockWorstTrigger?: string | null;
  } = {}): ProactiveCallTriggerResultDTO {
    const nowMs = input.nowMs ?? Date.now();
    const manual = Boolean(input.manual);
    const settings = currentCompanionSettings();
    const ledger = ensureSyncedLedger(nowMs);
    const requestedScene = input.scene ?? 'auto';
    const allowQuietHours = requestedScene === 'late-night';

    if (!manual) {
      const verdict = evaluateProactiveCallGate({
        nowMs,
        settings,
        ledger,
        voiceReady: isVoiceReady(),
        voiceActive: isVoiceActive(),
        focusQuiet: focus.snapshot().shouldQuiet,
        uiBusy: Boolean(input.uiBusy) || isVoiceActive(),
        allowQuietHours,
      });
      if (!verdict.allow) {
        lastCallGateReason = verdict.reason;
        return { dispatched: false, reason: verdict.reason };
      }
    }

    const duePromises = sqlite.duePromises(nowMs);
    const chosenPromise =
      duePromises.find((p) => !isItemCoolingDown(ledger, `promise:${p.id}`, nowMs)) ??
      (manual ? duePromises[0] : undefined);
    const notes = sqlite.paperNotes(12).filter((n) => !isFeedSystemNote(n.content));
    const chosenNote =
      notes.find((n) => !isItemCoolingDown(ledger, `note:${n.id}`, nowMs)) ??
      (manual ? notes[0] : undefined);

    let resolvedScene: ProactiveCallScene;
    if (requestedScene === 'auto') {
      if (chosenPromise) resolvedScene = 'promise';
      else if (resolveCircadianPhase(nowMs) === 'late-night') resolvedScene = 'late-night';
      else if (chosenNote) resolvedScene = 'note';
      else resolvedScene = 'checkin';
    } else {
      resolvedScene = requestedScene;
    }

    const { bubble, brief, itemKey } = buildProactiveCallInvite({
      scene: resolvedScene,
      nowMs,
      ringtone: settings.callRingtone,
      memoryId: resolvedScene === 'promise' ? chosenPromise?.id : resolvedScene === 'note' ? chosenNote?.id : undefined,
      snippet: resolvedScene === 'promise' ? chosenPromise?.content : resolvedScene === 'note' ? chosenNote?.content : undefined,
      fullText: resolvedScene === 'promise' ? chosenPromise?.content : resolvedScene === 'note' ? chosenNote?.content : undefined,
      stockTargetName: input.stockTargetName,
      stockDropPctAbs: input.stockDropPctAbs,
      stockWorstTrigger: input.stockWorstTrigger,
    });

    storeCallBrief(brief, nowMs);
    persistLedger(markCallInviteDispatched(ledger, nowMs, itemKey, manual, Boolean(input.consumeSlot)));
    lastCallGateReason = manual ? 'manual-call' : `call:${brief.scene}`;
    if (input.consumeSlot && !manual) {
      lastCompanionGateReason = 'dispatched-call';
    }
    cb.onSprite?.('call');
    if (cb.onRichBubble) cb.onRichBubble(bubble);
    else cb.onBubble?.(bubble.text);
    cb.onAppEvent?.('companion:changed');
    log(`proactive call ${manual ? 'manual' : 'auto'} scene=${brief.scene} key=${itemKey}`);
    return { dispatched: true, reason: lastCallGateReason, scene: brief.scene, bubble };
  }

  function triggerProactiveNudge(input: {
    manual?: boolean;
    idleSec?: number;
    uiBusy?: boolean;
    nowMs?: number;
  } = {}): { dispatched: boolean; reason: string; bubble?: PetBubbleDTO } {
    const nowMs = input.nowMs ?? Date.now();
    const manual = Boolean(input.manual);
    const settings = currentCompanionSettings();
    const ledger = ensureSyncedLedger(nowMs);
    const voiceActive = isVoiceActive();

    if (!manual) {
      const verdict = evaluateProactiveGate({
        nowMs,
        settings,
        ledger,
        focusQuiet: focus.snapshot().shouldQuiet,
        uiBusy: Boolean(input.uiBusy) || voiceActive,
        idleSec: input.idleSec ?? 0,
      });
      if (!verdict.allow) {
        lastCompanionGateReason = verdict.reason;
        return { dispatched: false, reason: verdict.reason };
      }
    }

    const { bubble, itemKey, chosenPromise } = buildProactiveBubble(nowMs, manual);

    // 高优先到期约定且实时语音就绪时，自动升级为可接听的语音来电邀约（仍需用户点接听才开麦）
    if (!manual && chosenPromise && (chosenPromise.dueAt !== null || chosenPromise.importance >= 4)) {
      const callVerdict = evaluateProactiveCallGate({
        nowMs,
        settings,
        ledger,
        voiceReady: isVoiceReady(),
        voiceActive,
        focusQuiet: focus.snapshot().shouldQuiet,
        uiBusy: Boolean(input.uiBusy) || voiceActive,
      });
      if (callVerdict.allow) {
        const callRes = triggerProactiveCall({
          manual: false,
          scene: 'promise',
          idleSec: input.idleSec,
          uiBusy: input.uiBusy,
          nowMs,
          consumeSlot: true,
        });
        if (callRes.dispatched && callRes.bubble) {
          return { dispatched: true, reason: 'dispatched-call', bubble: callRes.bubble };
        }
      } else {
        lastCallGateReason = callVerdict.reason;
      }
    }

    persistLedger(markNudgeDispatched(ledger, nowMs, itemKey, manual));
    lastCompanionGateReason = manual ? 'manual' : 'dispatched';
    cb.onSprite?.(bubble.kind === 'promise' ? 'remind' : 'greet');
    if (cb.onRichBubble) cb.onRichBubble(bubble);
    else cb.onBubble?.(bubble.text);
    cb.onAppEvent?.('companion:changed');
    log(`proactive nudge ${manual ? 'manual' : 'auto'} kind=${bubble.kind} key=${itemKey}`);
    return { dispatched: true, reason: lastCompanionGateReason, bubble };
  }

  const STOCK_PULSE_CACHE_KEY = 'companion:stock-pulse';
  const STOCK_TOPIC_RE = /股票|行情|持仓|炒股|大盘|a股|基金|股民/i;
  let lastStockPulseReason = 'idle';
  let stockPulseState: StockPulseState = sanitizeStockPulseState(
    sqlite.getCache<unknown>(STOCK_PULSE_CACHE_KEY, 365 * 86_400_000) ?? createEmptyStockPulseState(),
  );

  function currentStockCompanionSettings(): StockCompanionSettings {
    return normalizeStockCompanionSettings(cfg.stockCompanion);
  }

  function persistStockPulseState(next: StockPulseState): void {
    stockPulseState = next;
    try {
      sqlite.setCache(STOCK_PULSE_CACHE_KEY, next);
    } catch (e) {
      log(`stock pulse state save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function isStockTopicMuted(): boolean {
    return sqlite
      .list({ kind: 'boundary' })
      .some((b) => STOCK_TOPIC_RE.test(b.subject) || STOCK_TOPIC_RE.test(b.content));
  }

  async function resolvePortfolioForCompanion(refreshQuotes: boolean) {
    const ledgerSnap = await getTradingLedger(refreshQuotes);
    if (ledgerSnap.positions.length || ledgerSnap.txs.length) {
      return {
        positions: ledgerSnap.positions,
        plans: ledgerSnap.plans,
        attributions: ledgerSnap.attributions,
        reviews: ledgerSnap.reviews,
        txs: ledgerSnap.txs,
      };
    }
    const holdings = holdingsStore.list();
    if (!holdings.length) {
      return { positions: [], plans: [], attributions: [], reviews: [], txs: [] };
    }
    if (refreshQuotes) {
      if (offlineDemo) {
        lastQuotes = getDemoStockQuotes(holdings.map((h) => h.symbol));
      } else {
        try {
          lastQuotes = await fetchTencentQuotes(holdings.map((h) => h.symbol));
        } catch {
          // fall back to lastQuotes
        }
      }
    }
    const valued = valuateHoldings(holdings, lastQuotes);
    const totalMarket = valued.reduce((s, h) => s + (h.marketValue ?? h.cost * h.shares), 0);
    const positions = valued.map((h) => {
      const price = h.quote?.price ?? h.cost;
      const market = h.marketValue ?? Number((price * h.shares).toFixed(2));
      return {
        symbol: h.symbol,
        name: h.name,
        qty: h.shares,
        cost: h.cost,
        price,
        market,
        weight: totalMarket > 0 ? market / totalMarket : 0,
        floatPnl: h.pnl ?? 0,
        floatRate: h.pnlPct !== undefined ? h.pnlPct / 100 : 0,
        realizedPnl: 0,
        dayChangePct: h.quote?.changePct,
        direction: h.quote?.direction ?? ('flat' as const),
      };
    });
    return { positions, plans: [], attributions: [], reviews: [], txs: [] };
  }

  async function getStockCompanionSnapshot(nowMs = Date.now()): Promise<StockPulseSnapshotDTO> {
    const settings = currentStockCompanionSettings();
    const synced = syncStockPulseState(stockPulseState, nowMs);
    if (synced !== stockPulseState) persistStockPulseState(synced);
    const data = await resolvePortfolioForCompanion(false);
    const climate = summarizePortfolioClimate(data.positions, data.attributions);
    return {
      settings,
      sentToday: synced.sentCount,
      quietToday: synced.quietDate === synced.dateKey,
      topicMuted: isStockTopicMuted(),
      tradingHours: isTradingHours(new Date(nowMs)),
      weightedDayPct: climate.weightedDayPct,
      moverName: climate.mover?.name ?? null,
      moverPct: climate.mover?.dayChangePct ?? null,
      worstTrigger: climate.worstTrigger?.key ?? null,
      lastReason: lastStockPulseReason,
      disclaimer: STOCK_DISCLAIMER,
    };
  }

  async function updateStockCompanionSettings(
    patch: Partial<StockCompanionSettingsDTO>,
  ): Promise<StockPulseSnapshotDTO> {
    cfg.stockCompanion = normalizeStockCompanionSettings({ ...currentStockCompanionSettings(), ...patch });
    saveConfig();
    cb.onAppEvent?.('companion:changed');
    return getStockCompanionSnapshot();
  }

  async function checkStockCompanionPulse(input: {
    manualMode?: 'auto' | 'plan-hit' | 'drop-comfort' | 'surge-cool' | 'post-close';
    uiBusy?: boolean;
    nowMs?: number;
    refreshQuotes?: boolean;
  } = {}): Promise<{ dispatched: boolean; reason: string; kind?: string; bubble?: PetBubbleDTO }> {
    const nowMs = input.nowMs ?? Date.now();
    const manual = Boolean(input.manualMode);
    const settings = currentStockCompanionSettings();
    const synced = syncStockPulseState(stockPulseState, nowMs);
    if (synced !== stockPulseState) persistStockPulseState(synced);

    const voiceActive = ['connecting', 'listening', 'speaking'].includes(voiceState);
    const topicMuted = isStockTopicMuted();

    // 非手动模式下先做零网络前置拦截，非交易/收盘窗或勿扰时不拉行情
    if (!manual) {
      if (!settings.enabled || settings.dailyCap <= 0) {
        lastStockPulseReason = 'disabled';
        return { dispatched: false, reason: 'disabled' };
      }
      if (topicMuted) {
        lastStockPulseReason = 'boundary-muted';
        return { dispatched: false, reason: 'boundary-muted' };
      }
      if (synced.quietDate === synced.dateKey) {
        lastStockPulseReason = 'quiet-today';
        return { dispatched: false, reason: 'quiet-today' };
      }
      if (focus.snapshot().shouldQuiet) {
        lastStockPulseReason = 'focus-quiet';
        return { dispatched: false, reason: 'focus-quiet' };
      }
      if (Boolean(input.uiBusy) || voiceActive) {
        lastStockPulseReason = 'ui-busy';
        return { dispatched: false, reason: 'ui-busy' };
      }
    }

    const shouldRefresh = input.refreshQuotes ?? (manual || isTradingHours(new Date(nowMs)));
    const data = await resolvePortfolioForCompanion(shouldRefresh);
    const today = synced.dateKey;
    const decision = evaluateStockPulse({
      nowMs,
      settings,
      state: synced,
      positions: data.positions,
      plans: data.plans,
      attributions: data.attributions,
      hasTodayReview: data.reviews.some((r) => r.day === today),
      hasTodayTrade: data.txs.some((t) => t.date === today),
      focusQuiet: focus.snapshot().shouldQuiet,
      uiBusy: Boolean(input.uiBusy) || voiceActive,
      topicMuted,
      manualMode: input.manualMode,
    });

    lastStockPulseReason = decision.reason;
    if (!decision.trigger || !decision.bubble) {
      return { dispatched: false, reason: decision.reason };
    }

    persistStockPulseState(markStockPulseSent(synced, nowMs, decision, manual));

    // 自动吃面安抚且实时语音就绪时，可升级为可接听的语音安抚来电（严禁资金额与荐股）
    let outBubble = decision.bubble;
    let outSprite: string = decision.sprite ?? 'idle';
    if (!manual && decision.kind === 'drop-comfort') {
      const companionSettings = currentCompanionSettings();
      const ledger = ensureSyncedLedger(nowMs);
      const callVerdict = evaluateProactiveCallGate({
        nowMs,
        settings: companionSettings,
        ledger,
        voiceReady: isVoiceReady(),
        voiceActive,
        focusQuiet: focus.snapshot().shouldQuiet,
        uiBusy: Boolean(input.uiBusy) || voiceActive,
      });
      if (callVerdict.allow) {
        const climate = summarizePortfolioClimate(data.positions, data.attributions);
        const targetPos =
          data.positions.find((p) => decision.signalKey === `drop:${p.symbol}`) ??
          climate.mover;
        const targetName =
          decision.signalKey === 'drop:portfolio' ? '整体持仓' : (targetPos?.name ?? '持仓标的');
        const dropPctAbs =
          decision.signalKey === 'drop:portfolio'
            ? Math.abs(climate.weightedDayPct ?? 3)
            : Math.abs(targetPos?.dayChangePct ?? 3.5);
        const invite = buildProactiveCallInvite({
          scene: 'stock-comfort',
          nowMs,
          ringtone: companionSettings.callRingtone,
          stockTargetName: targetName,
          stockDropPctAbs: dropPctAbs,
          stockWorstTrigger: climate.worstTrigger?.key ?? null,
        });
        storeCallBrief(invite.brief, nowMs);
        persistLedger(markCallInviteDispatched(ledger, nowMs, invite.itemKey, false, false));
        lastCallGateReason = 'call:stock-comfort';
        outBubble = invite.bubble;
        outSprite = 'call';
      } else {
        lastCallGateReason = callVerdict.reason;
      }
    }

    cb.onSprite?.(outSprite);
    if (cb.onRichBubble) cb.onRichBubble(outBubble);
    else cb.onBubble?.(outBubble.text);
    cb.onAppEvent?.('companion:changed');
    log(`stock pulse ${manual ? 'manual' : 'auto'} kind=${decision.kind} key=${decision.signalKey}`);
    return { dispatched: true, reason: decision.reason, kind: decision.kind, bubble: outBubble };
  }

  function handleBubbleAction(input: {
    bubbleId: string;
    actionId: string;
    memoryId?: number;
    promptText?: string;
  }): { ok: boolean; reply?: string; openedStudio?: boolean; startVoiceCall?: boolean; callBriefId?: string } {
    const nowMs = Date.now();
    const ledger = ensureSyncedLedger(nowMs);

    if (input.actionId === 'call:accept') {
      const brief = pendingCallBriefs.get(input.bubbleId) ?? null;
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      if (!offlineDemo && !isVoiceReady()) {
        pendingCallBriefs.delete(input.bubbleId);
        cb.onAppEvent?.('companion:changed');
        cb.onStudioHandoff?.({
          target: 'chat',
          text: brief?.fallbackChatText || input.promptText?.trim() || '刘看山刚才想打来语音，先用文字聊两句',
        });
        return { ok: true, openedStudio: true, reply: '还没配实时语音凭证，刘看山先转成文字陪着聊。' };
      }

      if (brief) {
        activeCallBrief = brief;
      }
      cb.onSprite?.('call');
      if (brief) {
        cb.onStartVoiceCall?.(brief);
      } else {
        cb.onToggleVoice?.();
      }
      cb.onAppEvent?.('companion:changed');
      log(`proactive call accepted id=${input.bubbleId} scene=${brief?.scene ?? 'generic'}`);
      return {
        ok: true,
        startVoiceCall: true,
        callBriefId: brief?.id,
        reply: '正在接通刘看山语音…',
      };
    }

    if (input.actionId === 'call:decline') {
      pendingCallBriefs.delete(input.bubbleId);
      persistLedger(applyNudgeFeedback(ledger, 'dismiss'));
      lastCallGateReason = 'call-declined';
      cb.onSprite?.('idle');
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '好，刘看山先不打扰，有空再聊。' };
    }

    if (input.actionId === 'call:sleep') {
      pendingCallBriefs.delete(input.bubbleId);
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      cb.onSprite?.('sleep');
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '晚安，刘看山也缩回任务栏边睡了。' };
    }

    if (input.actionId === 'call:missed') {
      pendingCallBriefs.delete(input.bubbleId);
      lastCallGateReason = 'call-missed';
      if (!isVoiceActive()) cb.onSprite?.('idle');
      cb.onAppEvent?.('companion:changed');
      return { ok: true };
    }

    if (input.actionId === 'promise:done' && typeof input.memoryId === 'number') {
      sqlite.update(input.memoryId, { status: 'archived' });
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      cb.onSprite?.('celebrate');
      cb.onAppEvent?.('memory:updated');
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '刘看山把这条收进旧纸条了。' };
    }

    if (input.actionId === 'promise:snooze' && typeof input.memoryId === 'number') {
      sqlite.update(input.memoryId, { dueAt: nowMs + 3 * 86_400_000 });
      persistLedger(applyNudgeFeedback(ledger, 'snooze'));
      cb.onAppEvent?.('memory:updated');
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '好，三天后刘看山再轻声问一句。' };
    }

    if (input.actionId === 'promise:mute' && typeof input.memoryId === 'number') {
      sqlite.remove(input.memoryId, { addBoundary: true });
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      cb.onSprite?.('mute');
      cb.onAppEvent?.('memory:updated');
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '刘看山不提这件事了。' };
    }

    if (input.actionId === 'nudge:open') {
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      cb.onAppEvent?.('companion:changed');
      cb.onStudioHandoff?.({
        target: 'chat',
        text: input.promptText?.trim() || '帮我看看今天有什么值得聊的',
      });
      return { ok: true, openedStudio: true };
    }

    if (input.actionId === 'nudge:dismiss') {
      persistLedger(applyNudgeFeedback(ledger, 'dismiss'));
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '刘看山先在角落待着。' };
    }

    if (input.actionId === 'stock:chat-comfort') {
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      cb.onAppEvent?.('companion:changed');
      cb.onStudioHandoff?.({
        target: 'chat',
        text: input.promptText?.trim() || '今天持仓波动有点闷，刘看山陪着聊两句，不讲大道理',
      });
      return { ok: true, openedStudio: true };
    }

    if (
      input.actionId === 'stock:open-review' ||
      input.actionId === 'stock:open-trade' ||
      input.actionId === 'stock:open-overview'
    ) {
      persistLedger(applyNudgeFeedback(ledger, 'engage'));
      cb.onAppEvent?.('companion:changed');
      const stockSubTab =
        input.actionId === 'stock:open-review'
          ? 'review'
          : input.actionId === 'stock:open-trade'
            ? 'trade'
            : 'overview';
      cb.onStudioHandoff?.({ target: 'stock', text: '', stockSubTab });
      return { ok: true, openedStudio: true };
    }

    if (input.actionId === 'stock:quiet-today') {
      persistStockPulseState(markStockQuietToday(stockPulseState, nowMs));
      cb.onSprite?.('mute');
      cb.onAppEvent?.('companion:changed');
      return { ok: true, reply: '好，今天刘看山不提行情了。' };
    }

    return { ok: false };
  }

  const ark: ArkClient = sdkArk ?? createFakeArk(
    () => fetchComments({ mode: cfg.demoMode ? 'demo' : 'cli', limit: 1 }),
    () => fetchHotTopic({ preferDemo: cfg.demoMode }),
  );

  // ── L0 元工具注册（常驻 7 个，严格低于 20 上限） ──
  const skills = new SkillRegistry(join(rootDir, 'skills'), join(dataDir, 'skills'));
  skills.scan();

  const WRITING_PROFILE_CACHE_KEY = 'writing:profile:v1';
  const WRITING_PROFILE_TTL_MS = 3650 * 86_400_000;
  let writingProfileData: WritingProfileStoreData = sanitizeWritingProfileData(
    sqlite.getCache<unknown>(WRITING_PROFILE_CACHE_KEY, WRITING_PROFILE_TTL_MS) ?? emptyWritingProfileData(),
  );

  function saveWritingProfile(next: WritingProfileStoreData): void {
    writingProfileData = next;
    try {
      sqlite.setCache(WRITING_PROFILE_CACHE_KEY, next);
    } catch (e) {
      log(`writing profile save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    cb.onAppEvent?.('writing-profile:changed');
  }

  function getWritingProfile(framework?: DraftFramework): WritingProfileDTO {
    return buildWritingProfileSnapshot(writingProfileData, framework);
  }

  function getWritingRulesFor(framework?: DraftFramework): { hardRules: string[]; softHints: string[] } {
    const snap = buildWritingProfileSnapshot(writingProfileData, framework);
    return {
      hardRules: snap.hardRules.map((r) => r.rule),
      softHints: snap.softHints.map((r) => r.rule),
    };
  }

  function learnFromRewriteInstruction(instruction: string, framework?: DraftFramework): void {
    const { data, learned, promotedToHard } = recordRewriteLesson(writingProfileData, { instruction, framework });
    if (!learned) return;
    saveWritingProfile(data);
    if (promotedToHard) syncHardWritingPreference(learned);
  }

  function syncHardWritingPreference(rule: { scope: string; rule: string }): void {
    try {
      sqlite.add({
        kind: 'preference',
        subject: '写作风格',
        content: `长期写作偏好（${rule.scope === 'global' ? '全局' : rule.scope}）：${rule.rule}`,
        importance: 4,
      });
      cb.onAppEvent?.('memory:updated');
    } catch (e) {
      log(`writing preference memory sync failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  type DraftMaterialInput = Parameters<typeof curateDraftMaterials>[0][number];
  type DraftToolInput = {
    title?: string;
    outline?: string[];
    oral_answers?: Record<string, string>;
    framework?: DraftFramework;
    thesis?: string;
    materials?: Array<Omit<DraftMaterialInput, 'id' | 'author' | 'ts'> & { id?: string; author?: string }>;
    use_cached_materials?: boolean;
  };

  let lastDraftContext: {
    materials: MaterialDTO[];
    conflicts: ConflictPairDTO[];
    styleCard?: StyleCardDTO;
    thesis?: string;
    researchSummary?: ZhihuDigestDTO;
    dynamicQuestions?: string[];
    viewpointCards?: ViewpointCardDTO[];
  } = { materials: [], conflicts: [], ...(writingProfileData.styleCard ? { styleCard: writingProfileData.styleCard } : {}) };

  function mergeResearchMaterialsIntoContext(items: DraftMaterialInput[]): void {
    lastDraftContext.materials = curateDraftMaterials(items, lastDraftContext.materials);
  }

  async function researchDraftTopic(input: DraftResearchInputDTO): Promise<DraftResearchResultDTO> {
    const result = await withTelemetryCategory('writing', () => researchTopicForDraft({
      zhihuCli, sqlite, selectionStore, basketStore, vault: localVault, llm: sdkArk, demoMode: Boolean(cfg.demoMode),
    }, input));
    lastDraftContext = {
      ...lastDraftContext,
      materials: result.materials,
      thesis: result.thesis,
      researchSummary: result.digest,
      conflicts: result.conflicts,
      dynamicQuestions: result.dynamicQuestions,
      viewpointCards: result.viewpointCards,
    };
    trackActivity('writing', 'draft_research', `搜集草稿素材：${result.query}（新增 ${result.addedCount} 条）`);
    return result;
  }

  async function analyzeDraftMaterials(comments: DraftMaterialInput[], opts?: {
    existingMaterials?: MaterialDTO[];
    append?: boolean;
    thesis?: string;
    title?: string;
  }) {
    const pureComments = comments.every(({ sourceKind }) => !sourceKind || sourceKind === 'comment');
    // 保留旧版长评筛选的排序、数量与引用编号，再作为已编号素材交给素材池。
    const legacyComments = pureComments && !opts?.append
      ? filterAndTagMaterials(comments.map((comment) => ({ ...comment, likes: comment.likes ?? 0, ts: comment.ts ?? Date.now() })))
      : undefined;
    const materials = legacyComments
      ? curateDraftMaterials([], legacyComments)
      : curateDraftMaterials(comments, opts?.append ? opts.existingMaterials ?? lastDraftContext.materials : []);
    const analysis = await withTelemetryCategory('writing', () => analyzeMaterials(sdkArk, materials));
    const thesis = opts?.thesis ?? (opts?.append ? lastDraftContext.thesis : undefined);
    const researchSummary = opts?.append ? lastDraftContext.researchSummary : undefined;
    const dynamicQuestions = buildDynamicQuestions({
      title: opts?.title, thesis, conflicts: analysis.conflicts, materials, digest: researchSummary,
    });
    lastDraftContext = {
      ...lastDraftContext, materials, thesis, researchSummary, dynamicQuestions,
      conflicts: analysis.conflicts, viewpointCards: analysis.viewpointCards,
    };
    trackActivity('writing', 'draft_analyze', `分析 ${materials.length} 条观点素材`);
    return { materials, ...analysis, dynamicQuestions };
  }

  const draftToolProperties = {
    title: { type: 'string' },
    outline: { type: 'array', items: { type: 'string' } },
    oral_answers: { type: 'object', additionalProperties: { type: 'string' } },
    framework: { type: 'string', enum: ['viewpoint', 'retrospective', 'comparison', 'checklist'] },
    thesis: { type: 'string' },
    materials: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          author: { type: 'string' },
          text: { type: 'string' },
          sourceKind: {
            type: 'string',
            enum: [
              'comment', 'zhihu_search', 'zhihu_answer', 'hot_ref', 'local_note', 'basket', 'user_thesis', 'paste',
            ] satisfies MaterialSourceKind[],
          },
          title: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['text'],
      },
    },
    use_cached_materials: { type: 'boolean' },
  };

  async function generateDraftFromTool(args: unknown): Promise<FullDraftDTO> {
    const input = (args ?? {}) as DraftToolInput;
    const cached = input.use_cached_materials !== false && input.materials === undefined ? lastDraftContext : undefined;
    const thesis = input.thesis?.trim() || cached?.thesis;
    const title = input.title?.trim() || '未命名草稿';
    const oralAnswers = input.oral_answers ?? {};
    let materials = input.materials ? curateDraftMaterials(input.materials.map((item, index) => ({
      ...item,
      id: item.id || item.url || `provided:${index + 1}`,
      author: item.author || '用户提供',
      sourceKind: item.sourceKind ?? 'paste',
    }))) : cached?.materials ?? [];
    if (cached && !materials.length && !thesis && !Object.values(oralAnswers).some((answer) => answer.trim())
      && /^(?:回应|回复|回)评论[。！!？?]?$/u.test(title)) {
      const res = await commentManager.fetchBestComments({ mode: cfg.demoMode ? 'demo' : 'cli', limit: 6 });
      materials = filterAndTagMaterials(
        res.comments.map((comment) => ({ id: comment.id, author: comment.author, text: comment.rawText, likes: comment.likes, ts: Date.now() })),
      );
      lastDraftContext.materials = materials;
    }
    return generateDraft({
      title, thesis, materials, oralAnswers, outline: input.outline ?? [], framework: input.framework,
      styleCard: lastDraftContext.styleCard,
      conflicts: cached?.conflicts,
      researchSummary: cached?.researchSummary,
      dynamicQuestions: input.thesis?.trim() && thesis !== cached?.thesis
        ? buildDynamicQuestions({ title, thesis, materials, conflicts: cached?.conflicts, digest: cached?.researchSummary })
        : cached?.dynamicQuestions,
      viewpointCards: cached?.viewpointCards,
    });
  }

  // 为每个 L1 技能注册真实可按需装载的工具实现
  skills.registerSkillTools('zhihu-draft', [
    {
      name: 'draft_research',
      layer: 'L1',
      description: '围绕选题或观点从知乎与本地收集证据，给出交锋、大纲和口述问题',
      schema: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          thesis: { type: 'string' },
          sources: { type: 'array', items: { type: 'string', enum: ['zhihu', 'zhida', 'local', 'basket'] } },
          append: { type: 'boolean' },
        },
      },
      run: async (args) => {
        const { topic, thesis, sources, append } = (args ?? {}) as DraftResearchInputDTO & { append?: boolean };
        const { query, addedCount, materials, digest, conflicts, suggestedOutline, dynamicQuestions } = await researchDraftTopic({
          topic, thesis: thesis ?? (append ? lastDraftContext.thesis : undefined), sources,
          existingMaterials: append ? lastDraftContext.materials : undefined,
        });
        return { query, addedCount, materialsCount: materials.length, digest, conflicts, suggestedOutline, dynamicQuestions };
      },
    },
    {
      name: 'draft_analyze',
      layer: 'L1',
      description: '对评论素材做价值筛选、观点卡抽取、交锋配对、推荐框架与建议大纲',
      schema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['cli', 'paste', 'demo'] },
          query: { type: 'string' },
          thesis: { type: 'string' },
          raw_materials: { type: 'string' },
        },
      },
      run: async (args) => {
        const { mode = cfg.demoMode ? 'demo' : 'cli', query, thesis, raw_materials: rawMaterials } = (args ?? {}) as {
          mode?: CommentSourceMode; query?: string; thesis?: string; raw_materials?: string;
        };
        if (query?.trim() || thesis?.trim()) return researchDraftTopic({ topic: query, thesis });
        if (rawMaterials !== undefined) {
          return analyzeDraftMaterials(rawMaterials.split(/\r?\n\s*\r?\n/).map((text, index) => ({
            id: `paste:${index + 1}`, author: '用户提供', text, sourceKind: 'paste',
          })));
        }
        const res = await commentManager.fetchBestComments({ mode, limit: 8 });
        return analyzeDraftMaterials(res.comments.map((c) => ({ id: c.id, author: c.author, text: c.rawText, likes: c.likes })));
      },
    },
    {
      name: 'draft_generate',
      layer: 'L1',
      description: '按大纲、评论素材 [cXX]、五问口述 [uXX] 与框架生成并五维自检 Markdown 草稿后落库',
      schema: {
        type: 'object',
        properties: draftToolProperties,
        required: ['title'],
      },
      run: generateDraftFromTool,
    },
    {
      name: 'draft_rewrite_section',
      layer: 'L1',
      description: '局部重写最近草稿中的指定章节（保留原有素材、五问口述与风格卡，并记录改稿偏好）',
      schema: {
        type: 'object',
        properties: {
          section_index: { type: 'integer' },
          instruction: { type: 'string' },
        },
        required: ['section_index', 'instruction'],
      },
      run: async (args) => {
        const a = args as { section_index: number; instruction: string };
        const drafts = listDrafts();
        if (!drafts.length) throw new Error('还没有正在写的草稿');
        const latest = drafts[0];
        return rewriteSavedDraftSection({
          draft: latest,
          sectionIndex: Math.max(0, a.section_index),
          instruction: a.instruction,
          materials: latest.materials ?? [],
          styleCard: latest.styleCard ?? lastDraftContext.styleCard,
        });
      },
    },
    {
      name: 'draft_review',
      layer: 'L1',
      description: '对最近草稿执行五维编辑审稿（准确/观点/有用/合声/好读）、隐私与亲历边界体检并自动修补阻断项',
      schema: {
        type: 'object',
        properties: {
          draft_id: { type: 'string' },
          auto_polish: { type: 'boolean' },
        },
      },
      run: async (args) => {
        const a = (args ?? {}) as { draft_id?: string; auto_polish?: boolean };
        const drafts = listDrafts();
        const target = a.draft_id ? drafts.find((d) => d.id === a.draft_id) : drafts[0];
        if (!target) throw new Error('还没有可审稿的草稿');
        return reviewDraft({
          draft: target,
          styleCard: target.styleCard ?? lastDraftContext.styleCard,
          autoPolish: a.auto_polish !== false,
        });
      },
    },
  ]);

  skills.registerSkillTools('cross-post', [
    {
      name: 'draft_cross_post',
      layer: 'L1',
      description: '将最近或指定知乎草稿内容级真改写为微信公众号、小红书图文笔记或即刻动态，并过相似度与禁用词/隐私双质量门',
      schema: {
        type: 'object',
        properties: {
          platform: { type: 'string', enum: ['wechat', 'xiaohongshu', 'jike'] },
          draft_id: { type: 'string' },
        },
        required: ['platform'],
      },
      run: async (args) => {
        const a = args as { platform: CrossPostPlatform; draft_id?: string };
        return crossPostDraft({ platform: a.platform, draftId: a.draft_id });
      },
    },
  ]);

  skills.registerSkillTools('zhihu-hot-gap', [
    {
      name: 'zhihu_answer',
      layer: 'L1',
      description: '使用知乎直答回答指定问题',
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          model: { type: 'string', enum: ['zhida-fast-1p5', 'zhida-thinking-1p5'] },
        },
        required: ['query'],
      },
      run: async (args) => {
        const { query, model } = args as { query: string; model?: 'zhida-fast-1p5' | 'zhida-thinking-1p5' };
        const result = await zhihuCli.answerZhida!(query, model);
        mergeResearchMaterialsIntoContext([{
          id: `zhida:${query}`, author: '知乎直答', title: query, text: result.answer, sourceKind: 'zhihu_answer',
        }]);
        return result;
      },
    },
    {
      name: 'zhihu_question_recommend',
      layer: 'L1',
      description: '推荐知乎上值得回答的问题，可按关键词筛选',
      schema: {
        type: 'object',
        properties: { query: { type: 'string' }, count: { type: 'integer', default: 5 } },
      },
      run: async (args) => {
        const { query, count = 5 } = (args ?? {}) as { query?: string; count?: number };
        return zhihuCli.questionRecommend!(query, count);
      },
    },
    {
      name: 'zhihu_question_answers',
      layer: 'L1',
      description: '读取指定知乎问题的回答摘要',
      schema: {
        type: 'object',
        properties: { question_url: { type: 'string' }, limit: { type: 'integer', default: 5 } },
        required: ['question_url'],
      },
      run: async (args) => {
        const { question_url, limit = 5 } = args as { question_url: string; limit?: number };
        return zhihuCli.questionAnswers!(question_url, limit);
      },
    },
    {
      name: 'zhihu_my_favorites',
      layer: 'L1',
      description: '查看本人最近的知乎收藏和创作概况',
      schema: { type: 'object', properties: {} },
      run: async () => {
        const { stats, favorites, contents } = await zhihuCli.meOverview!();
        return { stats, favorites: favorites.slice(0, 6), contentCount: contents.length };
      },
    },
  ]);

  skills.registerSkillTools('reply-coach', [
    {
      name: 'suggest_reply',
      layer: 'L1',
      description: '结合记忆帮用户找回想说的话，不给客服模板',
      schema: {
        type: 'object',
        properties: { author: { type: 'string' }, comment: { type: 'string' } },
        required: ['comment'],
      },
      run: async (args) => {
        const a = args as { author?: string; comment: string };
        return suggestReply({ author: a.author ?? '读者', text: a.comment });
      },
    },
  ]);

  skills.registerSkillTools('stock-watch', [
    {
      name: 'stock_quote',
      layer: 'L1',
      description: '读取本地 FIFO 交易账本、实时公开快照行情与情绪归因（涨红跌绿，不荐股）',
      schema: { type: 'object', properties: {} },
      run: async () => {
        const ledger = await getTradingLedger(true);
        if (ledger.positions.length || ledger.txs.length) return ledger;
        return fetchStockSnapshot();
      },
    },
    {
      name: 'stock_review',
      layer: 'L1',
      description: '结合 FIFO 持仓、胜率、情绪/行为归因与当日行情做客观复盘（不构成投资建议）',
      schema: { type: 'object', properties: { risk_profile: { type: 'string' } } },
      run: async (args) => {
        const riskProfile = (args as { risk_profile?: string })?.risk_profile;
        const ledger = await getTradingLedger(false);
        if (ledger.positions.length || ledger.txs.length) return reviewTradingLedger(riskProfile);
        return reviewStocks(riskProfile);
      },
    },
  ]);

  skills.registerSkillTools('dream-painter', [
    {
      name: 'dream_paint',
      layer: 'L1',
      description: '画一幅刘看山昨晚做的超现实梦境（不含当天真实事件）',
      schema: { type: 'object', properties: { hint: { type: 'string' } } },
      run: async (args) => paintDream((args as { hint?: string })?.hint),
    },
  ]);

  // L0 常驻工具
  pool.register({
    name: 'read_comments',
    layer: 'L0',
    description: '读取本人文章下的最新评论，过滤水评，一次只返回最有交锋的一条（报人不报数）',
    schema: {
      type: 'object',
      properties: {
        k: { type: 'integer' },
        mode: { type: 'string', enum: ['cli', 'paste', 'demo'] },
      },
    },
    run: async (args) => {
      const a = (args ?? {}) as { k?: number; mode?: CommentSourceMode };
      const res = await fetchComments({ mode: a.mode ?? (cfg.demoMode ? 'demo' : 'cli'), limit: a.k ?? 1 });
      return res.comments.map(({ author, chars, gist, quote }) => ({ author, chars, gist, quote }));
    },
  });

  pool.register({
    name: 'hot_topics',
    layer: 'L0',
    description: '出门带回一条知乎热榜话题卡（含为什么热、已有共识、缺口、可写角度）',
    schema: {
      type: 'object',
      properties: { keywords: { type: 'array', items: { type: 'string' } } },
    },
    run: async (args) => {
      const a = (args ?? {}) as { keywords?: string[] };
      const card = await fetchHotTopic({ keywords: a.keywords, preferDemo: cfg.demoMode });
      if (card.source === 'live') {
        mergeResearchMaterialsIntoContext(card.searchRefs.flatMap(({ title, author, url, votes, excerpt }, index) => excerpt ? [{
          id: url || `hot:${card.title}:${index}`, author, title, url, text: excerpt, likes: votes, sourceKind: 'hot_ref',
        }] : []));
      }
      return card;
    },
  });

  pool.register({
    name: 'zhihu_search',
    layer: 'L0',
    description: '在知乎站内搜索问题、高赞回答、文章和真实讨论；用户让你帮忙查、搜任何话题、人物、技术、事件或观点时直接调用它',
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '知乎搜索关键词，例如“大模型架构”“租房避坑”' },
        count: { type: 'integer', description: '返回条数，默认 3，最多 5' },
      },
      required: ['query'],
    },
    run: async (args) => {
      const a = (args ?? {}) as { query?: string; count?: number };
      const query = String(a.query ?? '').trim();
      if (!query) return { query: '', items: [], note: '缺少搜索关键词' };
      const count = Math.min(5, Math.max(1, Number(a.count) || 3));
      const items = await zhihuCli.searchZhihu(query, count);
      mergeResearchMaterialsIntoContext(items.map((item) => ({
        id: `zhihu:${item.ContentType}:${item.ContentID || item.Url}`,
        author: item.AuthorName, text: item.ContentText, likes: item.VoteUpCount,
        sourceKind: 'zhihu_search', title: item.Title, url: item.Url,
      })));
      cb.log?.(`zhihu_search query="${query}" hits=${items.length}`);
      return {
        query,
        hits: items.length,
        items: items.map((item) => ({
          title: item.Title,
          author: item.AuthorName,
          votes: item.VoteUpCount,
          comments: item.CommentCount,
          excerpt: item.ContentText.slice(0, 320),
          url: item.Url,
        })),
      };
    },
  });

  pool.register({
    name: 'write_draft',
    layer: 'L0',
    description: '按大纲分节起草带出处审计与五维自检的 Markdown 草稿并保存到草稿台',
    schema: {
      type: 'object',
      properties: draftToolProperties,
    },
    run: generateDraftFromTool,
  });

  pool.register(createSeeImageTool({ vision: sdkArk, inbox }));
  pool.register({
    name: 'diary_comic',
    layer: 'L0',
    description:
      '根据今天的日程时间线（按清晨/上午/中午/下午/傍晚/晚上/深夜顺序）和每日日记，生成刘看山漫画插画。支持 auto（按日程数自适应2×2/2×3/2×4及多页）、four-panel(2×2)、six-panel(2×3)、eight-panel(2×4)、single-panel(单格)，以及 append=true 追加后续新日程续页',
    schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '可选 YYYY-MM-DD，默认今天' },
        layout: {
          type: 'string',
          enum: ['auto', 'single-panel', 'four-panel', 'six-panel', 'eight-panel'],
          description: '漫画网格版式，默认 auto（按日程数自适应）',
        },
        style: {
          type: 'string',
          enum: ['auto', 'single-panel', 'four-panel', 'six-panel', 'eight-panel'],
          description: 'layout 的别名（兼容）',
        },
        append: { type: 'boolean', description: 'true 时保留旧页并在后面续画新日程' },
      },
    },
    run: async (args) => {
      const a = (args ?? {}) as {
        date?: string;
        layout?: DiaryComicLayout;
        style?: DiaryComicLayout;
        append?: boolean;
      };
      const res = await generateDiaryComic({
        date: a.date,
        layout: a.layout ?? a.style ?? 'auto',
        append: Boolean(a.append),
      });
      return {
        date: res.date,
        diary: res.content,
        mood: res.mood,
        style: res.comic?.style ?? 'four-panel',
        cols: res.comic?.cols ?? 2,
        rows: res.comic?.rows ?? 2,
        pageCount: res.comic?.pages?.length ?? 1,
        panels: res.comic?.panels ?? [],
        source: res.comic?.source ?? 'comic-svg',
        usedReference: Boolean(res.comic?.usedReference),
      };
    },
  });
  for (const meta of skills.createMetaTools(pool)) {
    pool.register(meta);
  }

  // L2 MCP 管理器（同时支持 Stdio 与 Streamable HTTP）
  const mcpManager = createMcpManager({
    configPath: mcpConfigPath,
    pool,
  });

  // 把 SQLite 记忆适配成 TurnMemoryAdapter 供 handleTurn 统一调用
  const turnMemory: TurnMemoryAdapter = {
    search(query: string, k = 5) {
      const items = query.trim() ? sqlite.search(query, { limit: k }) : sqlite.openingContext(k);
      return items.map((m) => ({ id: String(m.id), text: `[${m.kind}] ${m.content}` }));
    },
    mute(id: string, topicHint?: string) {
      const numId = Number(id);
      if (Number.isFinite(numId) && numId > 0) {
        const all = sqlite.list({ includeArchived: true });
        const found = all.find((m) => m.id === numId);
        if (found) {
          sqlite.muteTopic(found.subject !== '用户' ? found.subject : found.content.slice(0, 12), found.content);
          cb.onAppEvent?.('memory:updated');
          return;
        }
      }
      if (topicHint) {
        sqlite.muteTopic(topicHint, `用户要求不再提起「${topicHint}」`);
        cb.onAppEvent?.('memory:updated');
      }
    },
    add(input) {
      const kind: MemoryKind = input.kind === 'promise' ? 'promise' : input.kind === 'pref' ? 'preference' : 'event';
      sqlite.add({ kind, content: input.text, importance: kind === 'promise' ? 4 : 3 });
      cb.onAppEvent?.('memory:updated');
    },
  };

  function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
    if (!raw?.trim()) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  async function generateDraft(input: {
    title: string;
    outline: string[];
    materials: MaterialDTO[];
    oralAnswers: Record<string, string>;
    styleCard?: StyleCardDTO;
    conflicts?: ConflictPairDTO[];
    framework?: DraftFramework;
    enableLlmReview?: boolean;
    thesis?: string;
    researchSummary?: ZhihuDigestDTO;
    dynamicQuestions?: string[];
    viewpointCards?: ViewpointCardDTO[];
    status?: DraftStatus;
  }) {
    const styleCard = input.styleCard ?? writingProfileData.styleCard;
    const writingRules = getWritingRulesFor(input.framework);
    const draft = await withTelemetryCategory('writing', () =>
      generateFullDraft(sdkArk, {
        ...input,
        styleCard,
        writingRules,
        enableLlmReview: input.enableLlmReview ?? Boolean(sdkArk),
      }),
    );
    const saved = persistDraft(draft, input.materials, input.oralAnswers, styleCard);
    trackActivity('writing', 'draft_generate', `起草草稿：${draft.title.slice(0, 24)}`, { refKey: `draft:${draft.id}` });
    cb.onSprite?.('writing');
    cb.onAppEvent?.('draft:saved');
    return saved;
  }
  async function rewriteSavedDraftSection(input: {
    draft: FullDraftDTO;
    sectionIndex: number;
    instruction: string;
    materials: MaterialDTO[];
    oralAnswers?: Record<string, string>;
    styleCard?: StyleCardDTO;
  }) {
    const { draft, materials, oralAnswers, styleCard } = resolveDraftEditContext({
      ...input,
      materials: input.materials.length ? input.materials : undefined,
      oralAnswers: Object.keys(input.oralAnswers ?? {}).length ? input.oralAnswers : undefined,
    });
    const writingRules = getWritingRulesFor(draft.brief?.framework);
    const revisions = appendDraftRevision(draft.revisions, createDraftRevision(draft, '局部改写前'));

    const revised = await withTelemetryCategory('writing', () =>
      rewriteDraftSection(sdkArk, {
        draft,
        sectionIndex: input.sectionIndex,
        instruction: input.instruction,
        materials,
        oralAnswers,
        styleCard,
        brief: draft.brief,
        writingRules,
      }),
    );
    const saved = persistDraft({ ...revised, revisions }, materials, oralAnswers, styleCard);
    learnFromRewriteInstruction(input.instruction, draft.brief?.framework);
    trackActivity('writing', 'draft_rewrite', `局部改写第 ${input.sectionIndex + 1} 节：${draft.title.slice(0, 18)}`);
    cb.onAppEvent?.('draft:saved');
    return saved;
  }
  async function reviewDraft(input: {
    draft: FullDraftDTO;
    materials?: MaterialDTO[];
    oralAnswers?: Record<string, string>;
    styleCard?: StyleCardDTO;
    autoPolish?: boolean;
  }) {
    const { draft, materials, oralAnswers, styleCard } = resolveDraftEditContext({
      ...input,
      materials: input.materials?.length ? input.materials : undefined,
      oralAnswers: Object.keys(input.oralAnswers ?? {}).length ? input.oralAnswers : undefined,
    });
    const writingRules = getWritingRulesFor(draft.brief?.framework);

    const reviewed = await withTelemetryCategory('writing', () =>
      reviewAndPolishDraft(sdkArk, {
        draft,
        materials,
        oralAnswers,
        styleCard,
        conflicts: draft.conflicts,
        writingRules,
        autoPolish: input.autoPolish !== false,
      }),
    );
    if (reviewed.review?.revisedSectionIndexes.length) {
      reviewed.revisions = appendDraftRevision(draft.revisions, createDraftRevision(draft, '审稿修补前'));
    }
    const saved = persistDraft(reviewed, materials, oralAnswers, styleCard);
    trackActivity('writing', 'draft_review', `编辑审稿：${draft.title.slice(0, 22)}`);
    cb.onAppEvent?.('draft:saved');
    return saved;
  }

  function persistDraft(
    draft: FullDraftDTO,
    materials: MaterialDTO[],
    oralAnswers: Record<string, string>,
    styleCard?: StyleCardDTO,
  ): FullDraftDTO {
    const updatedAt = Date.now();
    sqlite.saveDraft({
      id: draft.id,
      title: draft.title,
      markdown: draft.markdown,
      materialsJson: JSON.stringify(materials),
      answersJson: JSON.stringify(oralAnswers),
      styleCard: styleCard ? JSON.stringify(styleCard) : '',
      metaJson: JSON.stringify({
        brief: draft.brief,
        review: draft.review,
        uncitedSentences: draft.uncitedSentences,
        viewpointCards: draft.viewpointCards,
        conflicts: draft.conflicts,
        status: draft.status,
        thesis: draft.thesis,
        researchSummary: draft.researchSummary,
        dynamicQuestions: draft.dynamicQuestions,
        revisions: draft.revisions,
        crossPosts: draft.crossPosts,
        cover: draft.cover,
      }),
      updatedAt,
    });
    return { ...draft, materials, oralAnswers, styleCard, updatedAt };
  }

  function toDraftDto(rec: ReturnType<SqliteMemoryStore['listDrafts']>[number]): FullDraftDTO {
    const materials = safeJsonParse<MaterialDTO[]>(rec.materialsJson, []);
    const oralAnswers = safeJsonParse<Record<string, string>>(rec.answersJson, {});
    const styleCard = safeJsonParse<StyleCardDTO | undefined>(rec.styleCard, undefined);
    const meta = safeJsonParse<{
      brief?: DraftBriefDTO;
      review?: DraftReviewDTO;
      uncitedSentences?: string[];
      viewpointCards?: FullDraftDTO['viewpointCards'];
      conflicts?: FullDraftDTO['conflicts'];
      status?: DraftStatus;
      thesis?: string;
      researchSummary?: ZhihuDigestDTO;
      dynamicQuestions?: string[];
      revisions?: DraftRevisionDTO[];
      crossPosts?: FullDraftDTO['crossPosts'];
      cover?: DraftCoverDTO;
    }>(rec.metaJson, {});

    const sections = rec.markdown
      .split(/\n(?=## )/)
      .filter((chunk) => chunk.startsWith('## '))
      .map((chunk, index) => {
        const [headLine, ...rest] = chunk.split('\n');
        const heading = headLine.replace(/^##\s*/, '').trim();
        const content = rest.join('\n').trim();
        const citations = [...new Set([...content.matchAll(offlineDemo ? /\[([cu]\d+)\]/gi : /\[([cu]\d{2,})\]/gi)].map((m) => m[1].toLowerCase()))];
        return {
          index,
          heading,
          content,
          citations,
          violations: findBannedPhrases(heading + '\n' + content),
        };
      });

    const violations = [...new Set([...findBannedPhrases(rec.markdown), ...sections.flatMap((s) => s.violations)])];
    const uncitedSentences = Array.isArray(meta.uncitedSentences) ? meta.uncitedSentences : [];
    const brief = meta.brief ?? buildDraftBrief({ title: rec.title, materials, oralAnswers });
    const oralEvidence = buildOralEvidence(oralAnswers, brief.privacyTerms);
    const review = meta.review ?? inspectDraftLocally({
      markdown: rec.markdown,
      sections,
      violations,
      uncitedSentences,
      brief,
      materials,
      oralEvidence,
      styleCard,
    });

    return {
      id: rec.id,
      title: rec.title,
      outline: sections.map((s) => s.heading),
      sections,
      markdown: rec.markdown,
      violations,
      uncitedSentences,
      brief,
      review,
      materials,
      oralAnswers,
      ...(styleCard ? { styleCard } : {}),
      ...(meta.viewpointCards ? { viewpointCards: meta.viewpointCards } : {}),
      ...(meta.conflicts ? { conflicts: meta.conflicts } : {}),
      status: meta.status,
      thesis: meta.thesis,
      researchSummary: meta.researchSummary,
      dynamicQuestions: meta.dynamicQuestions,
      revisions: meta.revisions,
      crossPosts: meta.crossPosts,
      cover: hydrateDraftCover(meta.cover),
      updatedAt: rec.updatedAt,
    };
  }

  function getSavedDraft(draftId: string): FullDraftDTO | undefined {
    const rec = sqlite.getDraft(draftId);
    return rec ? toDraftDto(rec) : undefined;
  }

  function requireSavedDraft(draftId: string): FullDraftDTO {
    const draft = getSavedDraft(draftId);
    if (!draft) throw new Error('找不到指定草稿');
    return draft;
  }

  function resolveDraftEditContext(input: {
    draft: FullDraftDTO;
    materials?: MaterialDTO[];
    oralAnswers?: Record<string, string>;
    styleCard?: StyleCardDTO;
  }) {
    const saved = getSavedDraft(input.draft.id);
    const draft = { ...saved, ...input.draft };
    draft.revisions = saved?.revisions ?? draft.revisions;
    draft.crossPosts = { ...draft.crossPosts, ...saved?.crossPosts };
    draft.cover = saved?.cover ?? draft.cover;
    const materials = input.materials ?? input.draft.materials ?? saved?.materials ?? [];
    const oralAnswers = input.oralAnswers ?? input.draft.oralAnswers ?? saved?.oralAnswers ?? {};
    const styleCard = input.styleCard ?? input.draft.styleCard ?? saved?.styleCard ?? writingProfileData.styleCard;
    return { draft, materials, oralAnswers, styleCard };
  }

  function saveManualDraftEdit(input: ManualDraftEditInputDTO): FullDraftDTO {
    const context = resolveDraftEditContext(input);
    const updated = applyManualDraftEdit({ ...input, ...context });
    const saved = persistDraft(updated, context.materials, context.oralAnswers, context.styleCard);
    if (input.learnFromDiff !== false) {
      const { data, learned, promotedToHard } = learnFromManualEditDiff(writingProfileData, {
        before: input.draft.markdown, after: saved.markdown, framework: saved.brief?.framework,
      });
      if (learned.length) saveWritingProfile(data);
      for (const rule of promotedToHard) syncHardWritingPreference(rule);
    }
    trackActivity('writing', 'draft_edit', `手工编辑草稿：${saved.title.slice(0, 24)}`, { refKey: `draft:${saved.id}` });
    cb.onAppEvent?.('draft:saved');
    return saved;
  }

  function restoreDraftRevision(draftId: string, revisionId: string): FullDraftDTO {
    const updated = restoreRevisionInDraft(requireSavedDraft(draftId), revisionId);
    const saved = persistDraft(updated, updated.materials ?? [], updated.oralAnswers ?? {}, updated.styleCard);
    cb.onAppEvent?.('draft:saved');
    return saved;
  }

  async function reviseSavedDraftGlobally(input: GlobalReviseDraftInputDTO): Promise<FullDraftDTO> {
    const context = resolveDraftEditContext(input);
    const framework = context.draft.brief?.framework;
    const updated = await withTelemetryCategory('writing', () => reviseDraftGlobally(sdkArk, {
      ...context, instruction: input.instruction, writingRules: getWritingRulesFor(framework),
    }));
    const saved = persistDraft(updated, context.materials, context.oralAnswers, context.styleCard);
    learnFromRewriteInstruction(input.instruction, framework);
    trackActivity('writing', 'draft_revise', `整篇修订草稿：${saved.title.slice(0, 24)}`, { refKey: `draft:${saved.id}` });
    cb.onAppEvent?.('draft:saved');
    return saved;
  }

  function updateDraftStatus(draftId: string, status: DraftStatus): FullDraftDTO {
    const draft = requireSavedDraft(draftId);
    const saved = persistDraft({ ...draft, status }, draft.materials ?? [], draft.oralAnswers ?? {}, draft.styleCard);
    cb.onAppEvent?.('draft:saved');
    return saved;
  }

  function deleteDraft(draftId: string): boolean {
    const deleted = sqlite.deleteDraft(draftId);
    if (deleted) cb.onAppEvent?.('draft:deleted');
    return deleted;
  }

  async function generateDraftCover(input: DraftCoverInputDTO): Promise<DraftCoverDTO> {
    const target = input.draft ?? (input.draftId ? requireSavedDraft(input.draftId) : undefined);
    const title = input.title?.trim() || target?.title || '未命名草稿';
    const thesis = input.thesis ?? target?.thesis ?? target?.brief?.thesis;
    const painted = await withTelemetryCategory('writing', () => paintDraftCover({
      title, thesis, ratio: input.ratio ?? '16:9', llm: sdkArk, arkApiKey: llmInfo.apiKey ?? undefined,
    }));
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 48) || 'draft';
    const createdAt = Date.now();
    const imageFile = `${slug}-${createdAt}${mimeToExt(painted.mime)}`;
    mkdirSync(draftCoversDir, { recursive: true });
    writeFileSync(join(draftCoversDir, imageFile), painted.buffer);
    const cover: DraftCoverDTO = {
      imageUrl: resolveDraftCoverUrl(imageFile) ?? `data:${painted.mime};base64,${painted.buffer.toString('base64')}`,
      imageFile, prompt: painted.prompt, ratio: painted.ratio, source: painted.source, createdAt,
    };
    if (target) {
      const draft = getSavedDraft(target.id) ?? target;
      persistDraft({ ...draft, cover }, draft.materials ?? [], draft.oralAnswers ?? {}, draft.styleCard);
      cb.onAppEvent?.('draft:saved');
    }
    trackActivity('writing', 'draft_cover', `生成草稿封面：${title.slice(0, 24)}`);
    return cover;
  }

  function formatDraftForPublish(input: { draft?: FullDraftDTO; draftId?: string; mode?: CleanDraftFormatMode }): {
    title: string; mode: CleanDraftFormatMode; markdown: string;
  } {
    const draft = input.draft ?? (input.draftId ? getSavedDraft(input.draftId) : listDrafts()[0]);
    if (!draft) throw new Error('还没有可排版的草稿');
    const mode = input.mode ?? 'clean';
    return { title: draft.title, mode, markdown: formatCleanDraft(draft, mode) };
  }

  async function crossPostDraft(input: {
    draft?: FullDraftDTO;
    draftId?: string;
    platform: CrossPostPlatform;
  }): Promise<CrossPostResultDTO> {
    const target = input.draft ?? (input.draftId ? getSavedDraft(input.draftId) : listDrafts()[0]);
    if (!target) throw new Error('还没有可改写的草稿');
    const styleCard = target.styleCard ?? lastDraftContext.styleCard ?? writingProfileData.styleCard;
    const { hardRules } = getWritingRulesFor(target.brief?.framework);
    const res = await withTelemetryCategory('writing', () =>
      generateCrossPost(sdkArk, {
        draft: target,
        platform: input.platform,
        styleCard,
        hardRules,
      }),
    );
    const rec = sqlite.getDraft(target.id);
    if (rec) {
      const meta = safeJsonParse<Partial<FullDraftDTO>>(rec.metaJson, {});
      const crossPosts = { ...target.crossPosts, ...meta.crossPosts, [input.platform]: res };
      sqlite.saveDraft({ ...rec, metaJson: JSON.stringify({ ...meta, crossPosts }), updatedAt: Date.now() });
      cb.onAppEvent?.('draft:saved');
    }
    trackActivity('writing', 'draft_crosspost', `多平台改写：${res.platformLabel} · ${target.title.slice(0, 20)}`);
    return res;
  }

  // ── 对外核心业务方法（IPC 与 WebBridge 共享） ──

  async function fetchComments(input?: { mode?: CommentSourceMode; limit?: number }): Promise<CommentsFetchResult> {
    const mode = input?.mode ?? (cfg.demoMode ? 'demo' : 'cli');
    if (offlineDemo && mode !== 'paste') return {
      mode: 'demo', fallbackUsed: false, sourceLabel: '预置知乎长评 · 纯离线演示',
      comments: DEMO_COMMENT_CARDS.slice(0, input?.limit ?? 5),
    };
    return commentManager.fetchBestComments({ mode, limit: input?.limit ?? 5 });
  }

  async function pasteComments(rawText: string): Promise<CommentsFetchResult> {
    commentManager.setPastedComments(rawText);
    return commentManager.fetchBestComments({ mode: 'paste', limit: 8 });
  }

  async function suggestReply(input: { author: string; text: string }): Promise<ReplyCoachDTO> {
    const memories = sqlite.search(input.text, { limit: 6 }).map((m) => ({ kind: m.kind, content: m.content }));
    const res = await withTelemetryCategory('writing', () =>
      suggestReplyAngle(
        { llm: sdkArk },
        { commentAuthor: input.author || '读者', commentText: input.text, memories },
      ),
    );
    trackActivity('writing', 'reply_coach', `构思回复 ${input.author || '读者'} 的评论`);
    return res;
  }

  async function fetchHotTopic(input?: { keywords?: string[]; preferDemo?: boolean }): Promise<HotTopicCardDTO> {
    if (offlineDemo) return pickDemoHotTopic(input?.keywords);
    return fetchHotTopicCard(
      { cli: zhihuCli, llm: sdkArk ?? undefined, fallbackPath: join(rootDir, 'fixtures', 'hot.json') },
      { keywords: input?.keywords, preferDemo: input?.preferDemo ?? cfg.demoMode },
    );
  }

  function listHotTopics(input?: { keywords?: string[]; limit?: number; preferDemo?: boolean }): Promise<HotTopicSummaryDTO[]> {
    return fetchHotTopicList(
      { cli: zhihuCli, fallbackPath: join(rootDir, 'fixtures', 'hot.json') },
      { ...input, preferDemo: offlineDemo || (input?.preferDemo ?? cfg.demoMode) },
    );
  }

  function attachImage(input: { dataUrl: string; label?: string }): InboxImageDTO {
    const img = inbox.push(input.dataUrl, input.label ?? '图片');
    const ts = Date.now();
    inboxMeta.set(img.id, ts);
    cb.onAppEvent?.('vision:inbox');
    return { id: img.id, dataUrl: img.dataUrl, label: img.label ?? '图片', ts };
  }

  function listInboxImages(): InboxImageDTO[] {
    return inbox.list().map((img) => ({
      id: img.id,
      dataUrl: img.dataUrl,
      label: img.label ?? '图片',
      ts: inboxMeta.get(img.id) ?? Date.now(),
    }));
  }

  async function submitTurn(req: UserTurnRequest, onProgress?: (e: ProgressEvent) => void): Promise<TurnResponse> {
    if (req.images?.length) {
      for (const dataUrl of req.images) {
        attachImage({ dataUrl, label: '对话附图' });
      }
    }

    pruneDialogue();
    const coreMemories = sqlite
      .openingContext(4)
      .map((m) => ({ id: String(m.id), text: `[${m.kind}] ${m.content}` }));

    // 隐性融入当日盘面气候（遵守边界与今日静音，绝不暴露账户资金金额）
    const nowDay = todayDateStr();
    if (!isStockTopicMuted() && stockPulseState.quietDate !== nowDay) {
      try {
        const stockData = await resolvePortfolioForCompanion(false);
        const climate = summarizePortfolioClimate(stockData.positions, stockData.attributions);
        if (climate.contextLine) {
          coreMemories.push({ id: 'stock-climate', text: climate.contextLine });
        }
      } catch {
        // 行情读取异常不影响正常对话
      }
    }

    const res = await handleTurn(req, {
      ark,
      pool,
      memory: turnMemory,
      history: recentDialogue.map(({ role, content }) => ({ role, content })),
      coreMemories,
      getExtraSystemPrompt: () => skills.getActiveInstructions(),
      onProgress,
      onAfterTurn: (turn) => {
        turnsSinceExtract += 1;
        if (!sdkArk || !shouldTriggerExtract(turn.text, turnsSinceExtract)) return;
        turnsSinceExtract = 0;
        const summary = sqlite
          .openingContext(8)
          .map((m) => `[${m.id}:${m.kind}] ${m.content}`)
          .join('\n');
        void extractMemoriesP1(sdkArk, { userText: turn.text, existingSummary: summary, date: todayDateStr() })
          .then((items) => (items.length ? reconcileAndStore(sdkArk, sqlite, items) : null))
          .then((r) => {
            if (r && (r.added || r.updated || r.deleted)) {
              log(`memory extracted +${r.added} ~${r.updated} -${r.deleted}`);
              cb.onAppEvent?.('memory:updated');
            }
          })
          .catch((e) => log(`memory extract failed: ${e instanceof Error ? e.message : String(e)}`));
      },
    });

    if (!res.crisis && !res.offline) {
      appendDialogue('user', req.text);
      appendDialogue('assistant', res.reply);
    }

    if (!res.crisis) {
      const snippet = req.text.trim().slice(0, 24) || '发了一张图片';
      trackActivity('chat', req.source === 'voice' || req.source === 'asr' ? 'voice_turn' : 'chat_turn', `对话：${snippet}`);
    }

    cb.onAppEvent?.('turn:done');
    return res;
  }

  /** #16 按住说话 ASR：走火山 SAUC v3 WebSocket 二进制协议，直接把 PCM16 转写为中文 */
  async function transcribeAudio(pcmBase64: string): Promise<{ ok: boolean; text?: string; error?: string }> {
    if (offlineDemo) return { ok: false, error: '离线演示请使用文字对话' };
    const auth = resolveVoiceAuth(env, cfg);
    if (auth.mode !== 'app-token') {
      return { ok: false, error: '未配置火山 AppID/AccessToken，请先用文字或浏览器语音识别' };
    }
    const pcm = Buffer.from(pcmBase64, 'base64');
    if (pcm.length < 320) {
      return { ok: false, error: '录音太短，刘看山没听清' };
    }

    const headers = buildAsrHeaders({ appId: auth.appId, accessToken: auth.accessToken });
    return new Promise((resolve) => {
      let settled = false;
      let latestText = '';
      const finish = (out: { ok: boolean; text?: string; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {}
        resolve(out);
      };

      const ws = new WebSocket(ASR_ENDPOINT, { headers });
      const timer = setTimeout(() => {
        if (latestText) finish({ ok: true, text: latestText });
        else finish({ ok: false, error: 'ASR 转写超时' });
      }, 10_000);

      ws.on('open', () => {
        try {
          ws.send(Buffer.from(encodeFullClientRequest({ rate: 16000 })));
          const CHUNK = 6400; // 200ms @ 16kHz 16-bit mono
          for (let offset = 0; offset < pcm.length; offset += CHUNK) {
            const end = Math.min(pcm.length, offset + CHUNK);
            const slice = pcm.subarray(offset, end);
            ws.send(Buffer.from(encodeAudioChunk(slice, end >= pcm.length)));
          }
        } catch (e) {
          finish({ ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      });

      ws.on('message', (data: unknown) => {
        try {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as Uint8Array);
          const parsed = decodeAsrServerFrame(new Uint8Array(buf));
          if (parsed.error) {
            finish({ ok: false, error: parsed.error });
            return;
          }
          if (parsed.text) latestText = parsed.text;
          if (parsed.isFinal) {
            finish(latestText ? { ok: true, text: latestText } : { ok: false, error: '未识别到有效语音' });
          }
        } catch (e) {
          log(`asr frame parse error: ${e instanceof Error ? e.message : String(e)}`);
        }
      });

      ws.on('error', (e) => finish({ ok: false, error: `ASR 连接失败: ${e.message}` }));
      ws.on('close', () => {
        if (latestText) finish({ ok: true, text: latestText });
        else finish({ ok: false, error: 'ASR 连接已关闭且未返回文本' });
      });
    });
  }

  function resolveComicImageUrl(fileName: string, preferDataUrl = false): string | null {
    const asset = readDiaryComicImage(diaryComicsDir, fileName);
    if (!asset) return null;
    const encodedName = encodeURIComponent(fileName);
    if (preferDataUrl) {
      return `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
    }
    if (opts.mode === 'web') {
      return `/api/diary/comic/${encodedName}`;
    }
    if (webBridgeBound) {
      return `${webUrl}/api/diary/comic/${encodedName}`;
    }
    return `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
  }

  function readDraftCoverImage(fileName: string): { buffer: Buffer; mime: string } | null {
    if (!fileName || fileName === '.' || /[/\\:\x00]/.test(fileName) || fileName.includes('..')) return null;
    try {
      return { buffer: readFileSync(join(draftCoversDir, fileName)), mime: extToMime(extname(fileName)) };
    } catch {
      return null;
    }
  }

  function resolveDraftCoverUrl(fileName: string, preferDataUrl = false): string | null {
    const asset = readDraftCoverImage(fileName);
    if (!asset) return null;
    const path = `/api/draft/cover/${encodeURIComponent(fileName)}`;
    if (!preferDataUrl && opts.mode === 'web') return path;
    if (!preferDataUrl && webBridgeBound) return `${webUrl}${path}`;
    return `data:${asset.mime};base64,${asset.buffer.toString('base64')}`;
  }

  function hydrateDraftCover(cover?: DraftCoverDTO): DraftCoverDTO | undefined {
    const imageUrl = cover?.imageFile ? resolveDraftCoverUrl(cover.imageFile) : null;
    return cover && imageUrl ? { ...cover, imageUrl } : cover;
  }

  function hydrateComic(meta: DiaryComicMeta | undefined, preferDataUrl = false): DiaryComicDTO | undefined {
    if (!meta?.imageFile) return undefined;
    const primaryUrl = resolveComicImageUrl(meta.imageFile, preferDataUrl);
    if (!primaryUrl) return undefined;

    let pages: DiaryComicPageDTO[] | undefined;
    if (meta.pages?.length) {
      const hydratedPages: DiaryComicPageDTO[] = [];
      for (const page of meta.pages) {
        const pageUrl = resolveComicImageUrl(page.imageFile, preferDataUrl);
        if (!pageUrl) continue;
        hydratedPages.push({
          ...page,
          imageUrl: pageUrl,
        });
      }
      if (hydratedPages.length) pages = hydratedPages;
    }

    const { pages: _rawPages, ...restMeta } = meta;
    return {
      ...restMeta,
      imageUrl: pages?.[0]?.imageUrl ?? primaryUrl,
      ...(pages ? { pages } : {}),
    };
  }

  function hydrateDiary(entry: DiaryEntry, preferDataUrl = false): DiaryDTO {
    const comic = hydrateComic(entry.comic, preferDataUrl);
    const dto: DiaryDTO = {
      id: entry.id,
      date: entry.date,
      content: entry.content,
      mood: entry.mood,
      createdAt: entry.createdAt,
    };
    if (comic) dto.comic = comic;
    return dto;
  }

  function formatDayKey(ms: number): string {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function collectDiaryMaterials(date: string): { noteList: string[]; feedList: string[] } {
    const allNotes = sqlite.paperNotes(12);
    const sameDayNotes = allNotes.filter((n) => formatDayKey(n.createdAt) === date);
    const noteList = (sameDayNotes.length ? sameDayNotes : allNotes).slice(0, 6).map((n) => n.content);

    const allFeeds = sqlite.listFeeds(8);
    const sameDayFeeds = allFeeds.filter((f) => formatDayKey(f.createdAt) === date);
    const feedList = (sameDayFeeds.length ? sameDayFeeds : allFeeds).slice(0, 3).map((f) => f.food);
    return { noteList, feedList };
  }

  async function resolveStockDiaryHint(date: string): Promise<string> {
    if (isStockTopicMuted() || stockPulseState.quietDate === date) return '';
    try {
      const stockData = await resolvePortfolioForCompanion(false);
      return summarizePortfolioClimate(stockData.positions, stockData.attributions).diaryHint ?? '';
    } catch {
      return '';
    }
  }

  async function getDailyScheduleTimeline(
    dateInput?: string,
    customEvents?: DiaryScheduleEventInputDTO[],
  ): Promise<DiaryScheduleEventDTO[]> {
    const today = todayDateStr();
    const date =
      typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())
        ? dateInput.trim()
        : today;

    const memories = sqlite
      .list({ includeArchived: false })
      .filter((m) => m.kind === 'event' || m.kind === 'promise');
    const feeds = sqlite.listFeeds(24);
    const searches = selectionStore.list({ limit: 40 });
    const drafts = sqlite.listDrafts();
    const stockHint = date === today ? await resolveStockDiaryHint(date) : '';
    const ledgerSnap = isStockTopicMuted()
      ? null
      : await tradingLedger.snapshot({ refreshQuotes: false }).catch(() => null);

    return buildDailyScheduleTimeline({
      date,
      memories,
      feeds,
      searches,
      drafts,
      stockReviews: ledgerSnap?.reviews ?? [],
      stockTxs: ledgerSnap?.txs ?? [],
      stockHint,
      dialogues: recentDialogue,
      customEvents,
    });
  }

  async function generateTodayDiary(): Promise<DiaryDTO> {
    const date = todayDateStr();
    const { noteList, feedList } = collectDiaryMaterials(date);
    const schedule = await getDailyScheduleTimeline(date);
    const scheduleSummary = schedule.slice(0, 8).map((ev) => `[${ev.period}] ${ev.text}`).join('；');
    const notes = scheduleSummary || noteList.join('；');
    const feeds = feedList.join('、');
    const stockDiaryHint = await resolveStockDiaryHint(date);
    let content = '';
    if (sdkArk) {
      try {
        content = (
          await withTelemetryCategory('companion', () =>
            sdkArk.complete({
              system:
                '你是知乎吉祥物刘看山（一只短尾巴北极狐）。写今天的一行日记：必须第三人称（“刘看山…”），不用“我”，不用卖萌语气词，35 字以内，克制、有画面感；即使提到盘面也不写具体金额和股票推荐。',
              prompt: `日期：${date}\n今日时间线：${notes || '一起在桌边待了一会儿'}\n吃过的东西：${feeds || '还没吃鱼'}${stockDiaryHint ? `\n今日盘面气氛：${stockDiaryHint}` : ''}\n只输出一行日记正文。`,
              temperature: 0.6,
              maxTokens: 80,
            }),
          )
        )
          .trim()
          .replace(/^["「『]+|["」』]+$/g, '');
      } catch {
        // fallback below
      }
    }
    if (!content) {
      content = stockDiaryHint
        ? `${date.slice(5)} ${stockDiaryHint}，刘看山安静趴在桌边。`
        : notes
          ? `${date.slice(5)} 今天陪她翻了字，刘看山把那段话折好放进口袋。`
          : `${date.slice(5)} 今天桌面很安静，刘看山趴在任务栏边看完了半段风。`;
    }
    const mood = inferDiaryMood({
      content,
      notes: [...noteList, ...schedule.map((e) => e.text)],
      feeds: feedList,
      stockHint: stockDiaryHint,
    });
    const entry = sqlite.addDiary({ date, content, mood });
    trackActivity('companion', 'diary_write', `记下每日一行：${content.slice(0, 24)}`, { refKey: `diary:${entry.date}` });
    cb.onAppEvent?.('diary:updated');
    return hydrateDiary(entry);
  }

  function normalizeComicLayout(raw?: string): DiaryComicLayout {
    switch (raw) {
      case 'single-panel':
      case 'four-panel':
      case 'six-panel':
      case 'eight-panel':
      case 'auto':
        return raw;
      default:
        return 'auto';
    }
  }

  async function generateDiaryComic(
    input: GenerateDiaryComicInputDTO & { quiet?: boolean } = {},
  ): Promise<DiaryDTO> {
    const today = todayDateStr();
    const date =
      typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date.trim())
        ? input.date.trim()
        : today;

    let entry = sqlite.getDiaryByDate(date);
    if (!entry || (input.regenerateDiary && date === today)) {
      if (date === today) {
        await generateTodayDiary();
        entry = sqlite.getDiaryByDate(date);
      }
    }
    if (!entry) {
      throw new Error(`找不到 ${date} 的日记记录，请先生成日记。`);
    }

    const canAppend = Boolean(input.append && entry.comic);
    const scheduleEvents: DiaryScheduleEvent[] = input.scheduleEvents?.length
      ? buildDailyScheduleTimeline({ date, customEvents: input.scheduleEvents })
      : await getDailyScheduleTimeline(date);

    const requestedLayout = normalizeComicLayout(input.layout ?? input.style);
    const effectiveLayout: DiaryComicLayout = canAppend
      ? (requestedLayout === 'auto'
        ? (scheduleEvents.length >= 5 ? 'six-panel' : 'four-panel')
        : requestedLayout)
      : requestedLayout;

    const existingCount = canAppend
      ? (entry.comic?.panelItems?.length ?? entry.comic?.panels.length ?? 0)
      : 0;
    const stockDiaryHint = date === today ? await resolveStockDiaryHint(date) : '';
    const mood = normalizeJournalMood(entry.mood);
    const moodSpritePath = join(rootDir, 'pet-sprites', 'anime', `${mood}.png`);
    const idleSpritePath = join(rootDir, 'pet-sprites', 'anime', 'idle.png');
    const referenceImagePath = existsSync(moodSpritePath)
      ? moodSpritePath
      : existsSync(idleSpritePath)
        ? idleSpritePath
        : undefined;

    const sequence = await withTelemetryCategory('companion', () =>
      paintDiaryComicSequence({
        date: entry.date,
        diaryContent: entry.content,
        mood,
        scheduleEvents,
        stockHint: stockDiaryHint,
        layout: effectiveLayout,
        startNumber: existingCount + 1,
        isContinuation: canAppend,
        existingTitle: canAppend ? entry.comic?.title : undefined,
        llm: sdkArk,
        arkApiKey: llmInfo.apiKey ?? undefined,
        referenceImagePath,
      }),
    );

    const meta = saveDiaryComicSequence(diaryComicsDir, entry.date, sequence, {
      existingComic: entry.comic,
      append: canAppend,
    });
    const updated = sqlite.setDiaryComic(entry.date, meta) ?? { ...entry, comic: meta };

    const seedreamPages = sequence.pages.filter((p) => p.source === 'seedream').length;
    for (let i = 0; i < seedreamPages; i++) {
      try {
        activityStore.recordTokenUsage({
          model: 'doubao-seedream',
          operation: 'image',
          category: 'companion',
          totalTokens: 0,
        });
      } catch {
        // ignore telemetry errors
      }
    }

    const panelCountLabel = meta.style === 'single-panel'
      ? '单格'
      : `${meta.cols ?? 2}×${meta.rows ?? 2}（${meta.panels.length}格）`;
    trackActivity(
      'companion',
      'diary_comic',
      `${canAppend ? '追加续画' : '绘制'}${panelCountLabel}日程漫画 (${entry.date})`,
      { refKey: `diary-comic:${entry.date}` },
    );
    if (!input.quiet) {
      cb.onSprite?.('celebrate');
      cb.onBubble?.(
        canAppend
          ? `后续日程已经续画到 ${entry.date} 的漫画里了，现在共 ${meta.panels.length} 格。`
          : `今天的 ${panelCountLabel} 日程漫画画好了，夹在共同记忆里。`,
      );
    }
    cb.onAppEvent?.('diary:updated');
    log(
      `diary comic painted date=${entry.date} style=${meta.style} pages=${meta.pages?.length ?? 1} panels=${meta.panels.length} append=${canAppend} source=${meta.source} ref=${meta.usedReference}`,
    );
    return hydrateDiary(updated);
  }

  function feedPet(food: string): FeedLogDTO {
    const cleanFood = food.trim() || '新鲜北冰洋鳕鱼';
    const reply = FEED_REPLIES[cleanFood] ?? `收到${cleanFood}，刘看山记住了。`;
    const record = sqlite.recordFeed(cleanFood, reply);
    trackActivity('companion', 'feed_pet', `投喂刘看山：${cleanFood}`, {
      refKey: `feed:${record.id}`,
      now: record.createdAt,
    });
    cb.onSprite?.('eat');
    cb.onBubble?.(reply);
    cb.onAppEvent?.('feed:done');
    return record;
  }

  async function getJournalPayload(): Promise<JournalPayloadDTO> {
    const date = todayDateStr();
    const todayDiary = sqlite.getDiaryByDate(date);
    const notes = sqlite.paperNotes(1);
    const commentsRes = await fetchComments({ mode: cfg.demoMode ? 'demo' : 'cli', limit: 1 }).catch(() => null);
    const topComment = commentsRes?.comments[0];
    const comic = todayDiary?.comic ? hydrateComic(todayDiary.comic, opts.mode !== 'web') : undefined;
    return {
      date,
      quote: topComment?.quote || '我也辞了，但后来很想问，当时家里人是怎么同意的？',
      quoteAuthor: topComment?.author || '知乎读者',
      diaryLine: todayDiary?.content || `${date.slice(5)} 今天有人写了很长的评论，刘看山陪着念完没打岔。`,
      mood: normalizeJournalMood(todayDiary?.mood ?? 'reading'),
      memoryNote: notes[0]?.content || '在桌边一起把没写完的话找了回来。',
      ...(comic ? { comic } : {}),
    };
  }

  function listDrafts(): FullDraftDTO[] {
    return sqlite.listDrafts().map(toDraftDto);
  }

  function getStatus(): AppStatusDTO {
    const voiceAuth = offlineDemo ? { mode: 'none' as const } : resolveVoiceAuth(env, cfg);
    return {
      mode: opts.mode ?? 'electron',
      skin: cfg.skin ?? 'anime',
      demoMode: offlineDemo ? true : Boolean(cfg.demoMode),
      llmReady: Boolean(sdkArk),
      llmModel: offlineDemo ? '纯离线演示引擎' : llmInfo.model,
      voiceReady: voiceAuth.mode !== 'none',
      voiceState,
      voiceSpeaker: resolveVoiceSpeaker(cfg.voice?.voice),
      voicePresets: [...VOICE_PRESETS],
      audioMode: cfg.audioMode ?? 'speaker',
      activeToolCount: pool.active().length,
      maxTools: MAX_ACTIVE_TOOLS,
      webUrl,
    };
  }

  function getFocusSnapshot(): FocusSnapshotDTO {
    const snap = focus.snapshot();
    return {
      ...snap,
      contentProtection,
      recent: focus.recentReasons().slice(-15),
    };
  }

  async function fetchStockSnapshot() {
    const holdings = holdingsStore.list();
    let error: string | undefined;
    if (holdings.length) {
      if (offlineDemo) {
        lastQuotes = getDemoStockQuotes(holdings.map((h) => h.symbol));
      } else {
        try {
          lastQuotes = await fetchTencentQuotes(holdings.map((h) => h.symbol));
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
          lastQuotes = lastQuotes.map((q) => ({ ...q, stale: true }));
        }
      }
    } else {
      lastQuotes = [];
    }
    const valued = valuateHoldings(holdings, lastQuotes);
    const anomalies = detectAnomalies(lastQuotes, 3);
    return {
      holdings: valued,
      anomalies,
      tradingHours: isTradingHours(),
      disclaimer: STOCK_DISCLAIMER,
      ...(error ? { error } : {}),
    };
  }

  async function reviewStocks(riskProfile?: string) {
    const snap = await fetchStockSnapshot();
    const res = await withTelemetryCategory('stock', () => reviewPortfolio(sdkArk, { holdings: snap.holdings, riskProfile }));
    trackActivity('stock', 'stock_ai_review', `AI 持仓复盘（${riskProfile || '稳健'}）`);
    return { ...res, snapshot: snap };
  }

  function offlineLedgerQuotes() {
    return getDemoStockQuotes(DEMO_HOLDINGS.map(({ symbol }) => symbol));
  }

  async function getTradingLedger(refreshQuotes = true) {
    if (offlineDemo) return tradingLedger.snapshotLocal(offlineLedgerQuotes());
    return tradingLedger.snapshot({ refreshQuotes });
  }

  async function reviewTradingLedger(riskProfile?: string) {
    const snap = await getTradingLedger();
    const res = await withTelemetryCategory('stock', () => reviewTradingLedgerWithLlm(sdkArk, snap, riskProfile));
    trackActivity('stock', 'ledger_ai_review', `AI 交易账本复盘（${riskProfile || '稳健'}）`);
    return { ...res, snapshot: snap };
  }

  const thsPresets = buildThsPresets(rootDir, process.execPath);

  function getThsMcpStatus() {
    return {
      presets: offlineDemo ? [] : thsPresets,
      servers: mcpManager.listConfigs(),
    };
  }

  async function connectThsMcp(input: {
    presetId?: ThsPresetId;
    name?: string;
    transport?: 'stdio' | 'http';
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
  }) {
    if (offlineDemo) {
      return {
        ok: false,
        serverName: input.name ?? input.presetId ?? 'ths-custom',
        registeredTools: [],
        blockedWriteTools: [],
        detectedTools: {},
        servers: mcpManager.listConfigs(),
        error: offlineMcpMessage,
      };
    }
    const preset = input.presetId ? thsPresets.find((p) => p.id === input.presetId) : undefined;
    const serverCfg: McpServerConfig = preset
      ? presetToServerConfig(preset, input)
      : {
          name: input.name?.trim() || 'ths-custom',
          transport: input.transport === 'http' ? 'http' : 'stdio',
          enabled: true,
          ...(input.command?.trim() ? { command: input.command.trim() } : {}),
          ...(input.args?.length ? { args: input.args } : {}),
          ...(input.url?.trim() ? { url: input.url.trim() } : {}),
          ...(input.headers && Object.keys(input.headers).length ? { headers: input.headers } : {}),
          ...(input.env && Object.keys(input.env).length ? { env: input.env } : {}),
          readOnly: true, // 同花顺通道强制开启物理级只读护栏
        };

    mcpManager.upsertConfig({ ...serverCfg, readOnly: true });
    try {
      const reg = await mcpManager.enableServer(serverCfg.name);
      const rawTools = mcpManager.listServerRawTools(serverCfg.name);
      const detectedTools = detectThsToolMapping(rawTools);
      cb.onToolsChanged?.();
      cb.onAppEvent?.('mcp:changed');
      return {
        ok: true,
        serverName: serverCfg.name,
        registeredTools: reg.registered,
        blockedWriteTools: reg.blocked ?? [],
        detectedTools,
        servers: mcpManager.listConfigs(),
      };
    } catch (e) {
      cb.onAppEvent?.('mcp:changed');
      return {
        ok: false,
        serverName: serverCfg.name,
        registeredTools: [],
        blockedWriteTools: [],
        detectedTools: {},
        servers: mcpManager.listConfigs(),
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async function syncThsMcp(input: { serverName: string; apply?: boolean }) {
    if (offlineDemo) throw new Error(offlineMcpMessage);
    const name = input.serverName.trim();
    const found = mcpManager.listConfigs().find((s) => s.name === name);
    if (!found) throw new Error(`未找到 MCP 服务器「${name}」，请先点击连接。`);
    if (!found.connected) {
      await mcpManager.enableServer(name);
      cb.onToolsChanged?.();
      cb.onAppEvent?.('mcp:changed');
    }
    const presetLabel = thsPresets.find((p) => p.id === name)?.label;
    const res = await syncThsMcpToLedger({
      serverName: name,
      sourceLabel: presetLabel || `同花顺 MCP (${name})`,
      rawTools: mcpManager.listServerRawTools(name),
      blockedWriteTools: mcpManager.getBlockedTools(name),
      callTool: (tool, args) => mcpManager.callServerTool(name, tool, args),
      ledger: tradingLedger,
      apply: Boolean(input.apply),
    });
    if (res.applied) {
      trackActivity('stock', 'ths_sync', `同花顺 MCP 同步（${res.importedTrades} 笔成交）`);
      cb.onAppEvent?.('ledger:updated');
    }
    return res;
  }

  async function paintDream(seedHint?: string) {
    const dream = await withTelemetryCategory('companion', () =>
      paintKanshanDream({
        llm: sdkArk,
        arkApiKey: llmInfo.apiKey ?? undefined,
        seedHint,
      }),
    );
    dreamStore.add(dream);
    if (dream.source === 'seedream') {
      try {
        activityStore.recordTokenUsage({
          model: 'doubao-seedream',
          operation: 'image',
          category: 'companion',
          totalTokens: 0,
        });
      } catch {
        // ignore telemetry errors
      }
    }
    trackActivity('companion', 'dream_paint', `绘制梦境：${dream.caption.slice(0, 24)}`, {
      refKey: `dream:${dream.id}`,
      now: dream.createdAt,
    });
    cb.onSprite?.('sleep');
    cb.onBubble?.(dream.caption);
    cb.onAppEvent?.('dream:painted');
    return dream;
  }

  function currentQuickSearchSettings(): QuickSearchSettingsDTO {
    return normalizeQuickSearchSettings(cfg.quickSearch);
  }

  function defaultWatcherStatus(): SelectionWatcherStatusDTO {
    const settings = currentQuickSearchSettings();
    if (cb.getSelectionWatcherStatus) return cb.getSelectionWatcherStatus();
    return {
      active: false,
      mode: opts.mode === 'electron' ? 'hotkey-only' : 'web',
      hotkey: settings.hotkey,
      captureHotkey: settings.captureHotkey,
      hotkeyRegistered: false,
      captureHotkeyRegistered: false,
    };
  }

  async function quickSearch(input: {
    query: string;
    primaryMode?: 'zhihu' | 'local';
    sourceApp?: string;
    captureMethod?: SelectionSourceKind;
    skipRecord?: boolean;
    zhihuCount?: number;
  }): Promise<QuickSearchResultDTO> {
    const ledgerSnap = await tradingLedger.snapshot({ refreshQuotes: false }).catch(() => null);
    const result = await runQuickSearch({
      query: input.query,
      primaryMode: input.primaryMode ?? 'zhihu',
      sourceApp: input.sourceApp,
      captureMethod: input.captureMethod,
      demoMode: Boolean(cfg.demoMode),
      skipRecord: input.skipRecord,
      zhihuCount: input.zhihuCount,
      zhihuCli,
      sqlite,
      selectionStore,
      holdings: holdingsStore.list(),
      ledger: ledgerSnap,
      vault: localVault,
    });
    lastActivityDate = todayDateStr();
    if (!input.skipRecord && result.record?.id) {
      trackActivity(
        'search',
        result.primaryMode === 'local' ? 'local_search' : 'zhihu_search',
        `${result.primaryMode === 'local' ? '本地快搜' : '知乎快搜'}：${result.query.slice(0, 24)}`,
        { refKey: `sel:${result.record.id}`, now: result.record.createdAt },
      );
    }
    cb.onAppEvent?.('quicksearch:updated');
    log(
      `quicksearch mode=${result.primaryMode} app=${result.sourceApp} zhihu=${result.zhihu.items.length}(${result.zhihu.source}) local=${result.local.items.length}(vault=${result.local.counts.vault}) ms=${result.elapsedMs}`,
    );
    return result;
  }

  function addToBasket(input: {
    query: string;
    sourceApp?: string;
    note?: string;
    tags?: string[];
    zhihuStatus?: BasketItemDTO['zhihuStatus'];
    zhihuSnapshot?: ZhihuQuickHitDTO[];
    backgroundZhihu?: boolean;
    silentNotify?: boolean;
  }): BasketItemDTO {
    const query = input.query.trim();
    if (!query) throw new Error('素材内容不能为空');
    const sourceApp = (input.sourceApp ?? 'unknown').trim().toLowerCase() || 'unknown';
    const item = basketStore.add({
      query,
      sourceApp,
      note: input.note,
      tags: input.tags,
      zhihuStatus: input.zhihuSnapshot?.length ? 'ready' : (input.zhihuStatus ?? 'pending'),
      zhihuSnapshot: input.zhihuSnapshot ?? [],
    });
    selectionStore.record({
      query,
      action: 'basket',
      sourceApp,
      captureMethod: sourceApp === 'studio' ? 'studio' : 'uia',
      note: input.note || (input.tags?.length ? input.tags.map((t) => `#${t}`).join(' ') : '囤进素材篮'),
    });
    lastActivityDate = todayDateStr();
    trackActivity('search', 'basket_add', `囤料篮收录：${query.slice(0, 24)}`, {
      refKey: `basket:${item.id}`,
      now: item.createdAt,
    });
    cb.onAppEvent?.('quicksearch:updated');
    if (input.silentNotify !== false) {
      cb.onSprite?.('celebrate');
      cb.onBubble?.(`刘看山收进素材篮了（共 ${basketStore.count()} 条），后台顺手帮你搜知乎。`);
    }

    if (input.backgroundZhihu !== false && !input.zhihuSnapshot?.length) {
      void (async () => {
        try {
          const res = await quickSearch({
            query,
            primaryMode: 'zhihu',
            sourceApp,
            skipRecord: true,
            zhihuCount: 5,
          });
          const status: BasketItemDTO['zhihuStatus'] = res.zhihu.source === 'offline' ? 'offline' : 'ready';
          basketStore.updateZhihu(item.id, { status, snapshot: res.zhihu.items });
          cb.onAppEvent?.('quicksearch:updated');
        } catch {
          try {
            basketStore.updateZhihu(item.id, { status: 'offline', snapshot: [] });
          } catch {
            // store may have closed during teardown
          }
        }
      })();
    }
    return item;
  }

  async function summarizeZhihuQuickHits(input: {
    query: string;
    hits: ZhihuQuickHitDTO[];
  }): Promise<ZhihuDigestDTO> {
    const digest = await withTelemetryCategory('search', () =>
      summarizeZhihuHits({
        query: input.query,
        hits: input.hits,
        llm: sdkArk,
      }),
    );
    trackActivity('search', 'zhihu_digest', `提炼知乎共识缺口卡：${input.query.slice(0, 22)}`);
    return digest;
  }

  async function runSelectionMacroById(input: {
    macroId: string;
    query: string;
    sourceApp?: string;
    captureMethod?: SelectionSourceKind;
  }): Promise<SelectionMacroRunResultDTO> {
    const settings = currentQuickSearchSettings();
    const macros = normalizeMacros(settings.macros);
    const macro = macros.find((m) => m.id === input.macroId);
    if (!macro) throw new Error(`未找到划词连招：${input.macroId}`);
    const sourceApp = (input.sourceApp ?? 'unknown').trim().toLowerCase() || 'unknown';
    const captureMethod = input.captureMethod ?? 'manual';

    const runResult = await runSelectionMacro({
      macro,
      query: input.query,
      sourceApp,
      handlers: {
        zhihuSearch: ({ query }) =>
          quickSearch({ query, primaryMode: 'zhihu', sourceApp, captureMethod }),
        localSearch: ({ query }) =>
          quickSearch({ query, primaryMode: 'local', sourceApp, captureMethod }),
        addToBasket: (payload) =>
          addToBasket({
            query: payload.query,
            sourceApp: payload.sourceApp,
            note: payload.note,
            tags: payload.tags,
            zhihuStatus: payload.zhihuStatus,
            zhihuSnapshot: payload.zhihuSnapshot,
            backgroundZhihu: false,
            silentNotify: false,
          }),
        updateBasketZhihu: (id, patch) => {
          const updated = basketStore.updateZhihu(id, patch);
          cb.onAppEvent?.('quicksearch:updated');
          return updated;
        },
        clip: ({ query }) =>
          selectionStore.record({
            query,
            action: 'clip',
            sourceApp,
            captureMethod,
            pinned: true,
          }),
        addMemory: ({ query }) => {
          sqlite.add({
            kind: 'fact',
            subject: sourceApp === 'unknown' ? '划词连招' : sourceApp.replace(/\.exe$/i, ''),
            content: query,
            importance: 4,
          });
          cb.onAppEvent?.('memory:updated');
        },
        sendToDraft: ({ query }) => {
          cb.onStudioHandoff?.({
            target: 'draft',
            text: query,
            sourceApp,
            sourceNote: `来自连招「${macro.name}」`,
          });
        },
        sendToChat: ({ query }) => {
          cb.onStudioHandoff?.({
            target: 'chat',
            text: `结合连招「${macro.name}」，聊聊这段：\n${query}`,
            sourceApp,
          });
        },
        summarizeZhihu: ({ query, hits }) => summarizeZhihuQuickHits({ query, hits }),
      },
    });

    cb.onAppEvent?.('quicksearch:updated');
    if (macro.silent) {
      cb.onSprite?.('celebrate');
      cb.onBubble?.(`刘看山静默跑完「${macro.name}」了。`);
    } else if (runResult.searchResult) {
      cb.onStudioHandoff?.({
        target: 'quicksearch',
        text: input.query,
        quickSearchMode: runResult.searchResult.primaryMode,
        quickSearchResult: runResult.searchResult,
        sourceApp,
        sourceNote: `来自连招「${macro.name}」`,
      });
    }
    return runResult;
  }

  async function submitQuickCapture(input: QuickCaptureInputDTO): Promise<QuickCaptureResultDTO> {
    const parsed = parseQuickCapture(input.text, { forcedRoute: input.forcedRoute });
    const body = parsed.cleanText.trim() || parsed.raw.trim();
    if (!body) throw new Error('请输入要记录的闪念内容');
    const sourceApp = (input.sourceApp ?? 'capture').trim().toLowerCase() || 'capture';

    if (parsed.route === 'promise') {
      const mem = sqlite.add({
        kind: 'promise',
        subject: parsed.tags[0] || '闪念承诺',
        content: body,
        importance: 4,
        dueAt: parsed.dueAt,
      });
      lastActivityDate = todayDateStr();
      cb.onSprite?.('remind');
      cb.onBubble?.(`刘看山记下这条约定了：「${body.slice(0, 18)}${body.length > 18 ? '…' : ''}」`);
      cb.onAppEvent?.('memory:updated');
      return {
        ok: true,
        route: 'promise',
        routeLabel: parsed.routeLabel,
        summary: body.slice(0, 36),
        dueAt: parsed.dueAt,
        tags: parsed.tags,
        recordId: mem.id,
      };
    }

    if (parsed.route === 'stock_review') {
      const today = todayDateStr();
      const snap = await tradingLedger.snapshot({ refreshQuotes: false });
      const existing = snap.reviews.find((r) => r.day === today);
      const nextSummary = existing?.summary ? `${existing.summary}\n${body}` : body;
      const mergedTags = Array.from(new Set([...(existing?.tags ?? []), ...parsed.tags]));
      const mergedSymbols = Array.from(new Set([...(existing?.symbols ?? []), ...parsed.symbols]));
      const updated = tradingLedger.saveReview({
        day: today,
        marketView: existing?.marketView ?? '',
        operations: existing?.operations ?? '',
        positions: existing?.positions ?? '',
        summary: nextSummary,
        satisfaction: existing?.satisfaction ?? 3,
        mood: existing?.mood ?? '平静',
        tags: mergedTags,
        symbols: mergedSymbols,
      });
      const latestRev = updated.reviews.find((r) => r.day === today);
      lastActivityDate = today;
      cb.onSprite?.('writing');
      cb.onBubble?.('刘看山已经把这句补进今天的复盘手账了。');
      cb.onAppEvent?.('ledger:updated');
      return {
        ok: true,
        route: 'stock_review',
        routeLabel: parsed.routeLabel,
        summary: body.slice(0, 36),
        dueAt: null,
        tags: mergedTags,
        recordId: latestRev?.id,
      };
    }

    if (parsed.route === 'basket') {
      const item = addToBasket({
        query: body,
        sourceApp,
        tags: parsed.tags,
        backgroundZhihu: true,
        silentNotify: true,
      });
      return {
        ok: true,
        route: 'basket',
        routeLabel: parsed.routeLabel,
        summary: body.slice(0, 36),
        dueAt: null,
        tags: parsed.tags,
        recordId: item.id,
      };
    }

    const mem = sqlite.add({
      kind: 'event',
      subject: parsed.tags[0] || '闪念纸条',
      content: body,
      importance: 3,
    });
    lastActivityDate = todayDateStr();
    cb.onSprite?.('celebrate');
    cb.onBubble?.('刘看山折进纸条墙里了。');
    cb.onAppEvent?.('memory:updated');
    return {
      ok: true,
      route: 'memory_note',
      routeLabel: parsed.routeLabel,
      summary: body.slice(0, 36),
      dueAt: null,
      tags: parsed.tags,
      recordId: mem.id,
    };
  }

  async function exportMarkdownArchive(outputDir?: string): Promise<MarkdownExportResultDTO> {
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const targetDir = outputDir?.trim() || join(dataDir, 'exports', `kanshan-markdown-${stamp}`);
    const ledgerSnap = await tradingLedger.snapshot({ refreshQuotes: false }).catch(() => null);
    const res = exportWorkspaceToMarkdown({
      outputDir: targetDir,
      memories: sqlite.list({ includeArchived: true }),
      drafts: sqlite.listDrafts(),
      clips: selectionStore.list({ limit: 500 }),
      basket: basketStore.list(500),
      reviews: ledgerSnap?.reviews ?? [],
      diary: sqlite.listDiary(365).map((entry) => hydrateDiary(entry)),
      nowMs: now.getTime(),
    });
    log(`markdown export dir=${res.exportDir} files=${res.fileCount}`);
    return res;
  }

  async function executeSelectionAction(input: {
    query: string;
    action: SelectionActionKind;
    sourceApp?: string;
    captureMethod?: SelectionSourceKind;
    note?: string;
  }): Promise<{ ok: boolean; record?: SelectionRecordDTO; searchResult?: QuickSearchResultDTO; basketItem?: BasketItemDTO; message?: string }> {
    const query = input.query.trim();
    if (!query) return { ok: false, message: '没有读到选中的文字' };
    const sourceApp = (input.sourceApp ?? 'unknown').trim().toLowerCase() || 'unknown';
    const captureMethod = input.captureMethod ?? 'manual';

    if (input.action === 'basket') {
      const basketItem = addToBasket({
        query,
        sourceApp,
        note: input.note,
        backgroundZhihu: true,
      });
      return { ok: true, basketItem, message: `已静默囤进素材篮（共 ${basketStore.count()} 条）` };
    }

    if (input.action === 'zhihu_search' || input.action === 'local_search') {
      const primaryMode = input.action === 'local_search' ? 'local' : 'zhihu';
      cb.onSprite?.('reading');
      const searchResult = await quickSearch({
        query,
        primaryMode,
        sourceApp,
        captureMethod,
      });
      cb.onStudioHandoff?.({
        target: 'quicksearch',
        text: query,
        quickSearchMode: primaryMode,
        quickSearchResult: searchResult,
        sourceApp,
        sourceNote: `来自 ${sourceApp} 的划词快搜`,
      });
      return { ok: true, record: searchResult.record, searchResult };
    }

    if (input.action === 'clip') {
      const record = selectionStore.record({
        query,
        action: 'clip',
        sourceApp,
        captureMethod,
        note: input.note,
        pinned: true,
      });
      lastActivityDate = todayDateStr();
      cb.onSprite?.('celebrate');
      cb.onBubble?.(`刘看山记下这条摘录了：「${query.slice(0, 18)}${query.length > 18 ? '…' : ''}」`);
      cb.onAppEvent?.('quicksearch:updated');
      return { ok: true, record, message: '已静默记录摘录' };
    }

    if (input.action === 'memory') {
      sqlite.add({
        kind: 'fact',
        subject: sourceApp === 'unknown' ? '划词摘录' : sourceApp.replace(/\.exe$/i, ''),
        content: query,
        importance: 4,
      });
      const record = selectionStore.record({
        query,
        action: 'memory',
        sourceApp,
        captureMethod,
        note: input.note || '已写入共同记忆',
        pinned: true,
      });
      lastActivityDate = todayDateStr();
      cb.onSprite?.('celebrate');
      cb.onBubble?.('刘看山把这段记进共同记忆里了。');
      cb.onAppEvent?.('memory:updated');
      cb.onAppEvent?.('quicksearch:updated');
      return { ok: true, record, message: '已写入共同记忆' };
    }

    if (input.action === 'draft') {
      const record = selectionStore.record({
        query,
        action: 'draft',
        sourceApp,
        captureMethod,
        note: input.note || '送入草稿台素材篮',
      });
      cb.onAppEvent?.('quicksearch:updated');
      cb.onStudioHandoff?.({
        target: 'draft',
        text: query,
        sourceApp,
        sourceNote: `来自 ${sourceApp} 的划词素材`,
      });
      return { ok: true, record };
    }

    if (input.action === 'chat') {
      const record = selectionStore.record({
        query,
        action: 'chat',
        sourceApp,
        captureMethod,
        note: input.note || '转交刘看山讨论',
      });
      cb.onAppEvent?.('quicksearch:updated');
      cb.onStudioHandoff?.({
        target: 'chat',
        text: `帮刘看山看看这段话并聊聊切入点：\n${query}`,
        sourceApp,
        sourceNote: `来自 ${sourceApp} 的划词`,
      });
      return { ok: true, record };
    }

    if (input.action === 'stock') {
      const record = selectionStore.record({
        query,
        action: 'stock',
        sourceApp,
        captureMethod,
        note: input.note || '直达持仓复盘',
      });
      cb.onAppEvent?.('quicksearch:updated');
      cb.onStudioHandoff?.({
        target: 'stock',
        text: query,
        stockSubTab: 'positions',
        sourceApp,
      });
      return { ok: true, record };
    }

    return { ok: false, message: `未知动作: ${String(input.action)}` };
  }

  function getQuickSearchSnapshot(filter?: {
    query?: string;
    action?: SelectionActionKind;
    pinnedOnly?: boolean;
    limit?: number;
  }): QuickSearchSnapshotDTO {
    const settings = currentQuickSearchSettings();
    return {
      settings,
      stats: selectionStore.stats(),
      topKeywords: selectionStore.topKeywords(16),
      records: selectionStore.list({
        limit: filter?.limit ?? 80,
        query: filter?.query,
        action: filter?.action,
        pinnedOnly: filter?.pinnedOnly,
      }),
      basket: basketStore.list(60),
      macros: normalizeMacros(settings.macros),
      vault: localVault.status(),
      watcherStatus: defaultWatcherStatus(),
    };
  }

  function updateQuickSearchSettings(patch: Partial<QuickSearchSettingsDTO>): QuickSearchSettingsDTO {
    const prev = currentQuickSearchSettings();
    const next = normalizeQuickSearchSettings({ ...prev, ...patch });
    cfg.quickSearch = next;
    saveConfig();
    if (patch.vaultDirs !== undefined) {
      try {
        localVault.setDirs(next.vaultDirs);
        if (next.vaultDirs.length) localVault.startWatching();
        else localVault.stopWatching();
      } catch (e) {
        log(`local vault update failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    cb.onQuickSearchSettingsChanged?.(next);
    cb.onAppEvent?.('quicksearch:changed');
    return next;
  }

  function reindexLocalVault(): LocalVaultStatusDTO {
    const status = localVault.reindex();
    cb.onAppEvent?.('quicksearch:changed');
    return status;
  }

  function updateBasketItem(id: number, patch: { note?: string; tags?: string[] }): BasketItemDTO | null {
    const updated = basketStore.update(id, patch);
    if (updated) cb.onAppEvent?.('quicksearch:updated');
    return updated;
  }

  function removeBasketItem(id: number): boolean {
    const ok = basketStore.remove(id);
    if (ok) cb.onAppEvent?.('quicksearch:updated');
    return ok;
  }

  function clearBasket(): void {
    basketStore.clear();
    cb.onAppEvent?.('quicksearch:updated');
  }

  function prepareBasketDraftComments(ids?: number[]) {
    const all = basketStore.list(60);
    const chosen = Array.isArray(ids) && ids.length
      ? all.filter((item) => ids.includes(item.id))
      : all;
    return basketItemsToDraftComments(chosen);
  }

  function updateSelectionRecord(
    id: number,
    patch: Partial<Pick<SelectionRecordDTO, 'note' | 'pinned'>>,
  ): SelectionRecordDTO | null {
    const row = selectionStore.update(id, patch);
    if (row) cb.onAppEvent?.('quicksearch:updated');
    return row;
  }

  function removeSelectionRecord(id: number): boolean {
    const ok = selectionStore.remove(id);
    if (ok) cb.onAppEvent?.('quicksearch:updated');
    return ok;
  }

  function clearSelectionRecords(): void {
    selectionStore.clearAll();
    cb.onAppEvent?.('quicksearch:updated');
  }

  function getSelectionMenuDescriptor(selectedText: string) {
    const settings = currentQuickSearchSettings();
    const holdingNames = holdingsStore.list().map((h) => h.name);
    return buildSelectionMenuDescriptor({
      selectedText,
      topKeywords: selectionStore.topKeywords(8),
      autoFloatEnabled: settings.autoFloatTrigger,
      holdingNames,
      macros: normalizeMacros(settings.macros),
      basketCount: basketStore.count(),
      captureHotkey: settings.captureHotkey,
    });
  }

  function seedOfflineDemoWorkspaceIfNeeded(): void {
    if (!offlineDemo) return;
    const SEED_KEY = 'offline-demo:seeded:v2';
    if (sqlite.getCache<boolean>(SEED_KEY, 3650 * 86_400_000)) return;
    try {
      const now = Date.now();
      const memorySubjects = new Set(sqlite.list({ includeArchived: true }).map(({ subject }) => subject));
      for (const m of DEMO_MEMORIES_SEED) {
        if (memorySubjects.has(m.subject)) continue;
        const rec = sqlite.add({ kind: m.kind, subject: m.subject, content: m.content, importance: m.importance, dueAt: m.dueAt, now });
        if (m.pinned) sqlite.update(rec.id, { pinned: true });
      }
      const feeds = sqlite.listFeeds(240);
      for (const [index, feed] of DEMO_FEEDS_SEED.entries()) {
        if (!feeds.some(({ food, reply }) => food === feed.food && reply === feed.reply)) {
          sqlite.recordFeed(feed.food, feed.reply, now - (index + 1) * 1800_000, { remember: false });
        }
      }
      const existingDiaries = new Set(sqlite.listDiary(365).map(({ date }) => date));
      mkdirSync(diaryComicsDir, { recursive: true });
      for (const [index, entry] of DEMO_DIARIES.entries()) {
        const date = demoDay(-index, now);
        if (existingDiaries.has(date)) continue;
        const createdAt = now - (index * 24 + 1) * 3600_000;
        const curated = index === 0 && existsSync(join(rootDir, 'pet-sprites', DEMO_COMIC_REL_PATH));
        const style = index === 0 ? 'six-panel' : 'four-panel';
        const panelItems = entry.panels.map((text, panel) => ({
          index: panel + 1,
          period: (panel === entry.panels.length - 1 ? '晚上' : panel < 2 ? '下午' : '傍晚') as '下午' | '傍晚' | '晚上',
          text: text.replace(/^\d+\s*\S+：/, ''),
        }));
        const imageFile = date + (curated ? '-offline.jpg' : '-offline.svg');
        const imagePath = join(diaryComicsDir, imageFile);
        if (curated) copyFileSync(join(rootDir, 'pet-sprites', DEMO_COMIC_REL_PATH), imagePath);
        else writeFileSync(imagePath, renderDiaryComicFallbackSvg({
          date, title: entry.comicTitle, panelItems, mood: normalizeJournalMood(entry.mood), pageStyle: style,
        }));
        const page = {
          imageFile, cols: 2 as const, rows: index === 0 ? 3 as const : 2 as const, panelItems,
          prompt: entry.comicTitle, source: curated ? 'seedream' as const : 'comic-svg' as const,
          usedReference: curated, createdAt,
        };
        sqlite.addDiary({ date, content: entry.content, mood: entry.mood, now: createdAt });
        sqlite.setDiaryComic(date, { ...page, style, title: entry.comicTitle, panels: entry.panels, pages: [page] });
      }
      for (const [index, { path, caption, prompt }] of DEMO_DREAMS.entries()) {
        const id = 'dream-demo-' + (index + 1);
        const imagePath = join(rootDir, 'pet-sprites', path);
        if (dreamStore.list().some((dream) => dream.id === id) || !existsSync(imagePath)) continue;
        dreamStore.add({
          id, date: demoDay(-index, now), caption, prompt, source: 'seedream',
          imageDataUrl: 'data:image/png;base64,' + readFileSync(imagePath).toString('base64'),
          createdAt: now - (index * 24 + 10) * 3600_000,
        });
      }
      const savedDrafts = new Map(sqlite.listDrafts().map((draft) => [draft.id, draft]));
      for (const draft of buildDemoDrafts()) {
        const previous = savedDrafts.get(draft.id);
        const legacySample = previous?.markdown.includes('把大厂当成免费算力、业务场景与人脉的练兵场');
        if (!previous || legacySample) persistDraft(draft, draft.materials ?? [], draft.oralAnswers ?? {}, draft.styleCard);
      }
      const ruleKeys = new Set(writingProfileData.rules.map(({ key }) => key));
      saveWritingProfile({
        ...writingProfileData,
        styleCard: writingProfileData.styleCard ?? DEMO_STYLE_CARD,
        rules: [...writingProfileData.rules, ...demoWritingRules(now).filter(({ key }) => !ruleKeys.has(key))],
        updatedAt: now,
      });

      const holdingSymbols = new Set(holdingsStore.list().map(({ symbol }) => symbol));
      for (const holding of DEMO_HOLDINGS) if (!holdingSymbols.has(holding.symbol)) holdingsStore.upsert(holding);
      for (const clip of demoClips(now)) {
        const { tags: _tags, ...record } = clip;
        if (!selectionStore.list({ query: clip.query }).some(({ query }) => query === clip.query)) {
          selectionStore.record({ ...record, action: 'zhihu_search', captureMethod: 'manual', zhihuHits: record.zhihuSnapshot.length });
        }
      }
      const basketQueries = new Set(basketStore.list().map(({ query }) => query));
      for (const clip of demoClips(now).slice(0, 5)) {
        if (!basketQueries.has(clip.query)) basketStore.add({ ...clip, zhihuStatus: 'ready' });
      }
      for (const server of DEMO_MCP_SERVERS) {
        if (!mcpManager.listConfigs().some(({ name }) => name === server.name)) {
          mcpManager.upsertConfig({ name: server.name, transport: 'stdio', enabled: false, readOnly: true, command: 'offline-demo' });
        }
      }
      const ledger = tradingLedger.snapshotLocal();
      const legacy = sqlite.getCache<boolean>('offline-demo:seeded:v1', 3650 * 86_400_000);
      const untouchedLegacyLedger = legacy && ledger.txs.length === 6
        && ledger.txs.every(({ id, createdAt }) => id === createdAt && id >= 1 && id <= 6)
        && ledger.summary.totalCash === 86_520
        && ledger.reviews.length === 2
        && ledger.reviews.some(({ summary }) => summary.startsWith('冲动追高几乎每次'))
        && ledger.reviews.some(({ summary }) => summary.startsWith('耐心等待，按计划执行'))
        && ledger.plans.length === 3
        && ledger.plans.every(({ id, status }) => ({ 12: 'executed', 13: 'invalid', 14: 'active' })[id] === status);
      if ((!ledger.txs.length && !ledger.reviews.length && !ledger.plans.length) || untouchedLegacyLedger) {
        tradingLedger.replaceWithSample(demoLedgerSeed(now), offlineLedgerQuotes());
      }
      sqlite.setCache(SEED_KEY, true);
      log('offline demo workspace seeded');
    } catch (e) {
      log('offline demo seed warning: ' + String(e));
    }
  }

  seedOfflineDemoWorkspaceIfNeeded();
  if (offlineDemo) {
    for (const name of DEMO_SKILL_NAMES.slice(0, 3)) {
      if (skills.list().some((skill) => skill.name === name)) skills.load(name, pool);
    }
  }

  return {
    cfg,
    saveConfig,
    sqlite,
    focus,
    pool,
    skills,
    mcpManager,
    inbox,
    llmInfo,
    sdkArk,
    ark,
    setVoiceState(s: string) {
      voiceState = s;
      cb.onAppEvent?.('voice:state');
    },
    setWebUrl(u: string) {
      webUrl = u;
      webBridgeBound = Boolean(u.trim());
    },
    setContentProtectionFlag(on: boolean) {
      contentProtection = on;
    },
    getStatus,
    setSkin(skin: SkinId) {
      cfg.skin = skin;
      saveConfig();
      cb.onSkinChange?.(skin);
      cb.onAppEvent?.('skin:changed');
    },
    setDemoMode(on: boolean) {
      cfg.demoMode = on;
      saveConfig();
      cb.onAppEvent?.('demo:changed');
    },
    setAudioMode(mode: AudioMode) {
      cfg.audioMode = mode;
      saveConfig();
      cb.onVoiceMode?.(mode);
      cb.onAppEvent?.('voice:mode');
    },
    setVoiceSpeaker(voiceId: string) {
      const resolved = resolveVoiceSpeaker(voiceId);
      cfg.voice = { ...cfg.voice, voice: resolved };
      saveConfig();
      cb.onVoiceSpeakerChange?.(resolved);
      cb.onAppEvent?.('voice:speaker');
      return { ok: true, voiceSpeaker: resolved };
    },
    toggleVoice() {
      cb.onToggleVoice?.();
    },
    interruptVoice() {
      cb.onVoiceInterrupt?.();
    },
    getAsrConfig() {
      const auth = offlineDemo ? { mode: 'none' as const } : resolveVoiceAuth(env, cfg);
      return auth.mode === 'app-token'
        ? { ok: true, url: ASR_ENDPOINT }
        : { ok: false, reason: 'no-app-token' };
    },
    transcribeAudio,
    submitTurn,
    attachImage,
    listInboxImages,
    async captureClipboardImage() {
      if (!cb.captureClipboard) {
        return { ok: false, error: 'Web 模式下请直接 Ctrl+V 粘贴或拖入图片' };
      }
      const res = await cb.captureClipboard();
      if (!res.ok || !res.image) return { ok: false, error: res.error ?? '剪贴板里没有图片' };
      return { ok: true, image: attachImage(res.image) };
    },
    async captureScreen() {
      if (!cb.captureScreen) {
        return { ok: false, error: '截屏确认仅在桌面端可用，Web 模式请直接拖入图片' };
      }
      const res = await cb.captureScreen();
      if (res.cancelled) return { ok: false, cancelled: true };
      if (!res.ok || !res.image) return { ok: false, error: res.error ?? '截屏失败' };
      return { ok: true, image: attachImage(res.image) };
    },
    fetchComments,
    pasteComments,
    suggestReply,
    fetchHotTopic,
    fetchHotTopicList: listHotTopics,
    async searchZhihu(input: { query: string; count?: number }): Promise<ZhihuSearchItemDTO[]> {
      const query = input.query.trim();
      if (!query) return [];
      const count = Math.min(10, Math.max(1, Math.trunc(input.count ?? 6) || 1));
      const items = await zhihuCli.searchZhihu(query, count);
      return items.map((item) => ({
        title: item.Title,
        author: item.AuthorName,
        votes: item.VoteUpCount,
        comments: item.CommentCount,
        excerpt: item.ContentText.slice(0, 320),
        url: item.Url,
        contentType: item.ContentType,
      }));
    },
    answerZhida(input: { query: string; model?: 'zhida-fast-1p5' | 'zhida-thinking-1p5' }): Promise<ZhihuZhidaAnswerDTO> {
      return zhihuCli.answerZhida!(input.query.trim(), input.model);
    },
    async recommendZhihuQuestions(input?: { query?: string; count?: number }): Promise<ZhihuQuestionRecDTO[]> {
      const questions = await zhihuCli.questionRecommend!(input?.query, input?.count);
      return questions.map(({ Title, Url }) => ({ title: Title, url: Url }));
    },
    async fetchZhihuQuestionAnswers(input: { questionUrl: string; limit?: number }): Promise<ZhihuQuestionAnswerDTO[]> {
      const answers = await zhihuCli.questionAnswers!(input.questionUrl.trim(), input.limit);
      return answers.map(({ ContentToken, Url, Summary }) => ({ contentToken: ContentToken, url: Url, summary: Summary }));
    },
    async fetchZhihuMeOverview(): Promise<ZhihuMeOverviewDTO> {
      const { stats, favorites, contents } = await zhihuCli.meOverview!();
      return {
        stats,
        favorites: favorites.map((item) => ({
          contentType: item.ContentType,
          title: item.Title,
          url: item.Url,
          summary: item.Summary,
          authorName: item.AuthorName,
          likeCount: item.LikeCount,
          commentCount: item.CommentCount,
          favoriteCount: item.FavoriteCount,
          favlistTitle: item.FavlistTitle,
        })),
        contents: contents.map((item) => ({
          contentType: item.ContentType,
          title: item.Title,
          url: item.Url,
          likeCount: item.LikeCount,
          commentCount: item.CommentCount,
          summary: item.Summary,
        })),
      };
    },
    analyzeDraftMaterials,
    async extractStyleCard(samples: string[]) {
      const card = await withTelemetryCategory('writing', () => extractStyleCard(sdkArk, samples));
      lastDraftContext = { ...lastDraftContext, styleCard: card };
      saveWritingProfile({ ...writingProfileData, styleCard: card, updatedAt: Date.now() });
      trackActivity('writing', 'style_card', '提炼个人写作风格卡');
      return card;
    },
    getWritingProfile,
    confirmWritingRule(ruleId: string, confirmed: boolean): WritingProfileDTO {
      const next = confirmWritingRuleInData(writingProfileData, ruleId, confirmed);
      saveWritingProfile(next);
      const target = next.rules.find((r) => r.id === ruleId);
      if (confirmed && target) {
        try {
          sqlite.add({
            kind: 'preference',
            subject: '写作风格',
            content: `长期写作偏好（${target.scope === 'global' ? '全局' : target.scope}）：${target.rule}`,
            importance: 4,
          });
          cb.onAppEvent?.('memory:updated');
        } catch {
          // ignore duplicate/sync failure
        }
      }
      return buildWritingProfileSnapshot(next);
    },
    muteWritingRule(ruleId: string): WritingProfileDTO {
      const { data: next, mutedRule } = muteWritingRuleInData(writingProfileData, ruleId);
      saveWritingProfile(next);
      if (mutedRule) {
        try {
          sqlite.muteTopic(`写作偏好:${mutedRule.key}`, `用户选择不再使用该写作偏好：${mutedRule.rule}`);
          cb.onAppEvent?.('memory:updated');
        } catch {
          // ignore boundary sync failure
        }
      }
      return buildWritingProfileSnapshot(next);
    },
    clearSavedStyleCard(): WritingProfileDTO {
      const { styleCard: _, ...rest } = writingProfileData;
      void _;
      const next: WritingProfileStoreData = { ...rest, version: 1, updatedAt: Date.now() };
      lastDraftContext.styleCard = undefined;
      saveWritingProfile(next);
      return buildWritingProfileSnapshot(next);
    },
    generateDraft,
    rewriteDraftSection: rewriteSavedDraftSection,
    reviewDraft,
    researchDraftTopic,
    saveManualDraftEdit,
    restoreDraftRevision,
    reviseDraftGlobally: reviseSavedDraftGlobally,
    updateDraftStatus,
    deleteDraft,
    generateDraftCover,
    readDraftCoverImage,
    formatDraftForPublish,
    crossPostDraft,
    listDrafts,
    listMemories(kind?: MemoryKind): MemoryDTO[] {
      return sqlite.list(kind ? { kind } : undefined);
    },
    addMemory(input: { kind: MemoryKind; subject: string; content: string; importance?: number; dueAt?: number | null }): MemoryDTO {
      const row = sqlite.add(input);
      trackActivity('companion', 'memory_add', `记下${input.kind === 'promise' ? '承诺' : '记忆'}：${row.subject.slice(0, 20)}`, {
        refKey: `mem:${row.id}`,
        now: row.createdAt,
      });
      cb.onAppEvent?.('memory:updated');
      return row;
    },
    updateMemory(id: number, patch: Partial<{ content: string; subject: string; importance: number; pinned: boolean }>): MemoryDTO | null {
      const row = sqlite.update(id, patch);
      cb.onAppEvent?.('memory:updated');
      return row;
    },
    removeMemory(id: number, addBoundary?: boolean): boolean {
      const ok = sqlite.remove(id, { addBoundary });
      cb.onAppEvent?.('memory:updated');
      return ok;
    },
    muteTopic(topic: string, reason?: string): MemoryDTO {
      const row = sqlite.muteTopic(topic, reason);
      cb.onSprite?.('mute');
      cb.onBubble?.('这事刘看山不问了。');
      cb.onAppEvent?.('memory:updated');
      return row;
    },
    clearMemories() {
      sqlite.clearAll();
      cb.onAppEvent?.('memory:updated');
    },
    listPaperNotes(): MemoryDTO[] {
      return sqlite.paperNotes(50);
    },
    listDuePromises(): MemoryDTO[] {
      return sqlite.duePromises();
    },
    listDiary(): DiaryDTO[] {
      return sqlite.listDiary(30).map((entry) => hydrateDiary(entry));
    },
    getDailyScheduleTimeline,
    generateTodayDiary,
    generateDiaryComic,
    readDiaryComicImage(fileName: string) {
      return readDiaryComicImage(diaryComicsDir, fileName);
    },
    readDiaryComicDataUrl(fileName: string) {
      return readDiaryComicDataUrl(diaryComicsDir, fileName);
    },
    feedPet,
    listFeeds(): FeedLogDTO[] {
      return sqlite.listFeeds(20);
    },
    getJournalPayload,
    listSkills(): SkillDTO[] {
      skills.scan();
      return skills.list().filter(({ name, source }) => !offlineDemo || source === 'custom' || DEMO_SKILL_NAMES.some((skill) => skill === name)).map(({ name, description, whenToUse, tools, loaded, source }) => ({
        name,
        description,
        whenToUse,
        tools,
        loaded,
        source,
      }));
    },
    toggleSkill(name: string, load: boolean): { ok: boolean; error?: string; skills: SkillDTO[] } {
      try {
        if (load) skills.load(name, pool);
        else skills.unload(name, pool);
        cb.onToolsChanged?.();
        cb.onAppEvent?.('tools:changed');
        return { ok: true, skills: this.listSkills() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e), skills: this.listSkills() };
      }
    },
    installSkill(input: InstallSkillInputDTO): { ok: boolean; error?: string; skills: SkillDTO[] } {
      try {
        skills.installCustomSkill(input);
        cb.onAppEvent?.('tools:changed');
        return { ok: true, skills: this.listSkills() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e), skills: this.listSkills() };
      }
    },
    removeSkill(name: string): { ok: boolean; error?: string; skills: SkillDTO[] } {
      try {
        skills.removeCustomSkill(name, pool);
        cb.onToolsChanged?.();
        cb.onAppEvent?.('tools:changed');
        return { ok: true, skills: this.listSkills() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e), skills: this.listSkills() };
      }
    },
    listMcpPresets(): McpPresetDTO[] {
      if (offlineDemo) return [];
      return [
        {
          id: 'demo',
          label: '内置工具演示 MCP',
          badge: '零依赖',
          description: '提供 echo 与 now 两个只读测试工具，用于秒验 L2 MCP 通道与对话调用。',
          transport: 'stdio',
          command: process.execPath,
          args: [join(rootDir, 'scripts', 'mcp-demo.mjs')],
          env: { ELECTRON_RUN_AS_NODE: '1' },
          readOnly: true,
        },
        {
          id: 'ths-demo',
          label: '同花顺只读护栏演示 MCP',
          badge: '护栏实测',
          description: '模拟持仓/资金/成交查询，同时带 buy/sell/order_cancel 诱饵工具用于现场验证物理只读拦截。',
          transport: 'stdio',
          command: process.execPath,
          args: [join(rootDir, 'scripts', 'mcp-ths-demo.mjs')],
          env: { ELECTRON_RUN_AS_NODE: '1' },
          readOnly: true,
        },
        {
          id: 'fetch',
          label: '网页抓取 MCP (uvx)',
          badge: '外部只读',
          description: '使用本机 uvx 启动官方 mcp-server-fetch，让刘看山能抓取指定网页正文。',
          transport: 'stdio',
          command: 'uvx',
          args: ['mcp-server-fetch'],
          readOnly: true,
        },
        {
          id: 'filesystem',
          label: '工作区目录 MCP (npx)',
          badge: '外部只读',
          description: '使用本机 npx 启动官方 filesystem MCP，限定在当前项目目录内读取文件。',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', rootDir],
          readOnly: true,
        },
      ];
    },
    async installMcpPreset(presetId: string): Promise<{ ok: boolean; error?: string; servers: McpServerDTO[] }> {
      if (offlineDemo) return { ok: false, error: offlineMcpMessage, servers: mcpManager.listConfigs() };
      const preset = this.listMcpPresets().find(({ id }) => id === presetId);
      if (!preset) return { ok: false, error: '未找到指定 MCP 预设', servers: mcpManager.listConfigs() };

      try {
        mcpManager.upsertConfig({
          name: preset.id,
          transport: preset.transport,
          enabled: true,
          command: preset.command,
          args: preset.args,
          env: preset.env,
          url: preset.url,
          headers: preset.headers,
          readOnly: preset.readOnly,
          // The generic read-only filter targets trading tools. Limit filesystem tools explicitly.
          allowedTools: preset.id === 'filesystem' ? [
            'read_file', 'read_text_file', 'read_media_file', 'read_multiple_files',
            'list_directory', 'list_directory_with_sizes', 'directory_tree', 'search_files',
            'get_file_info', 'list_allowed_directories',
          ] : undefined,
        });
        await mcpManager.enableServer(preset.id);
        cb.onToolsChanged?.();
        cb.onAppEvent?.('mcp:changed');
        return { ok: true, servers: mcpManager.listConfigs() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e), servers: mcpManager.listConfigs() };
      }
    },
    async reconnectMcpServers() {
      if (offlineDemo) return { connected: [], failed: [] };
      const res = await mcpManager.connectEnabled();
      if (res.connected.length || res.failed.length) {
        log(`mcp auto-reconnect ok=[${res.connected.join(',')}] fail=[${res.failed.map((f) => `${f.name}: ${f.error}`).join(',')}]`);
      }
      if (res.connected.length) {
        cb.onToolsChanged?.();
        cb.onAppEvent?.('mcp:changed');
      }
      return res;
    },
    listMcpServers(): McpServerDTO[] {
      return mcpManager.listConfigs().map((server) => {
        const demo = offlineDemo && DEMO_MCP_SERVERS.find(({ name }) => name === server.name);
        return demo ? { ...server, command: undefined, tools: demo.tools } : server;
      });
    },
    upsertMcpServer(serverCfg: McpServerConfig): McpServerDTO[] {
      mcpManager.upsertConfig(serverCfg);
      cb.onAppEvent?.('mcp:changed');
      return mcpManager.listConfigs();
    },
    async toggleMcpServer(name: string, enable: boolean): Promise<{ ok: boolean; error?: string; servers: McpServerDTO[] }> {
      if (offlineDemo && enable) return { ok: false, error: offlineMcpMessage, servers: mcpManager.listConfigs() };
      try {
        if (enable) await mcpManager.enableServer(name);
        else await mcpManager.disableServer(name);
        cb.onToolsChanged?.();
        cb.onAppEvent?.('mcp:changed');
        return { ok: true, servers: mcpManager.listConfigs() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e), servers: mcpManager.listConfigs() };
      }
    },
    async removeMcpServer(name: string): Promise<McpServerDTO[]> {
      await mcpManager.removeConfig(name);
      cb.onToolsChanged?.();
      cb.onAppEvent?.('mcp:changed');
      return mcpManager.listConfigs();
    },
    getFocusSnapshot,
    setManualDnd(on: boolean): FocusSnapshotDTO {
      focus.setManualDnd(on);
      cb.onSprite?.(on ? 'focus' : 'idle');
      cb.onAppEvent?.('focus:changed');
      return getFocusSnapshot();
    },
    getCompanionSnapshot,
    updateCompanionSettings,
    triggerProactiveNudge,
    triggerProactiveCall,
    buildVoiceContext,
    getStockCompanionSnapshot,
    updateStockCompanionSettings,
    checkStockCompanionPulse,
    handleBubbleAction,
    recordVoiceTranscript,
    getRecentDialogue: () => recentDialogue.map(({ role, content }) => ({ role, content })),
    runDailyLifeTick,
    pokePet,
    listHoldings: () => holdingsStore.list(),
    upsertHolding: (input: { symbol: string; name?: string; shares: number; cost: number }) => holdingsStore.upsert(input),
    importHoldingsCsv: (csv: string) => holdingsStore.importCsv(csv),
    removeHolding: (symbol: string) => holdingsStore.remove(symbol),
    fetchStockSnapshot,
    reviewStocks,
    getTradingLedger,
    recordTrade(input: {
      symbol: string;
      name?: string;
      side: TradeSide;
      date?: string;
      price: number;
      qty: number;
      fee?: number;
      reason?: string;
      mood?: string;
    }) {
      const snap = tradingLedger.recordTrade(input);
      const latest = snap.txs[0];
      trackActivity(
        'stock',
        'stock_trade',
        `${input.side === 'buy' ? '买入' : '卖出'} ${input.name || input.symbol}`,
        latest ? { refKey: `tx:${latest.id}`, now: latest.createdAt } : undefined,
      );
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    deleteTrade(id: number) {
      const snap = tradingLedger.deleteTrade(id);
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    setCashBalance(cash: number) {
      const snap = tradingLedger.setCash(cash);
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    importLedgerCsv(csv: string) {
      const snap = tradingLedger.importCsvHoldings(csv);
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    saveTradeReview(input: {
      day?: string;
      marketView: string;
      operations: string;
      positions: string;
      summary: string;
      satisfaction?: number;
      mood?: string;
      tags?: string[];
      symbols?: string[];
    }) {
      const snap = tradingLedger.saveReview(input);
      const day = input.day || todayDateStr();
      trackActivity('stock', 'stock_review', `收盘四段式复盘 (${day})`, { refKey: `review:${day}` });
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    saveTradePlan(input: {
      symbol: string;
      name?: string;
      direction: TradeSide;
      triggerPrice: number;
      stopPrice: number;
      targetPosition?: number;
      reason: string;
      status?: PlanStatus;
    }) {
      const snap = tradingLedger.savePlan(input);
      const latest = snap.plans[0];
      trackActivity(
        'stock',
        'stock_plan',
        `记录交易计划：${input.name || input.symbol}`,
        latest ? { refKey: `plan:${latest.id}`, now: latest.updatedAt } : undefined,
      );
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    updateTradePlanStatus(id: number, status: PlanStatus) {
      const snap = tradingLedger.updatePlanStatus(id, status);
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    seedSampleLedger() {
      const snap = offlineDemo
        ? tradingLedger.replaceWithSample(demoLedgerSeed(Date.now()), offlineLedgerQuotes())
        : tradingLedger.seedSample();
      cb.onAppEvent?.('ledger:updated');
      return snap;
    },
    formatShareReview(day?: string) {
      return { text: tradingLedger.formatReviewText(day) };
    },
    reviewTradingLedger,
    getThsMcpStatus,
    connectThsMcp,
    syncThsMcp,
    listDreams: () => dreamStore.list(),
    paintDream,
    selectionStore,
    basketStore,
    localVault,
    getQuickSearchSettings: currentQuickSearchSettings,
    updateQuickSearchSettings,
    quickSearch,
    executeSelectionAction,
    addToBasket,
    updateBasketItem,
    removeBasketItem,
    clearBasket,
    prepareBasketDraftComments,
    summarizeZhihuQuickHits,
    runSelectionMacroById,
    reindexLocalVault,
    submitQuickCapture,
    exportMarkdownArchive,
    getQuickSearchSnapshot,
    updateSelectionRecord,
    removeSelectionRecord,
    clearSelectionRecords,
    getSelectionMenuDescriptor,
    async getActivityHeatmap(query: ActivityHeatmapQueryDTO = {}): Promise<ActivityHeatmapSnapshotDTO> {
      flushFocusBuffer();
      const backfill: BackfillActivityItem[] = offlineDemo && query.includeDemo !== false ? demoActivity(Date.now()) : [];
      try {
        for (const mem of sqlite.list({ includeArchived: false })) {
          if (mem.content.startsWith('用户喂刘看山吃了')) continue;
          backfill.push({
            ts: mem.createdAt,
            category: 'companion',
            action: 'memory_add',
            label: `记忆：${mem.subject.slice(0, 22)}`,
            refKey: `mem:${mem.id}`,
          });
        }
        for (const d of sqlite.listDiary(365)) {
          backfill.push({
            ts: d.createdAt,
            date: d.date,
            category: 'companion',
            action: 'diary_write',
            label: `每日一行：${d.content.slice(0, 24)}`,
            refKey: `diary:${d.date}`,
          });
          if (d.comic) {
            backfill.push({
              ts: d.comic.createdAt || d.createdAt,
              date: d.date,
              category: 'companion',
              action: 'diary_comic',
              label: `日记漫画 (${d.date})`,
              refKey: `diary-comic:${d.date}`,
            });
          }
        }
        for (const feed of sqlite.listFeeds(240)) {
          backfill.push({
            ts: feed.createdAt,
            category: 'companion',
            action: 'feed_pet',
            label: `投喂刘看山：${feed.food}`,
            refKey: `feed:${feed.id}`,
          });
        }
        for (const draft of sqlite.listDrafts()) {
          backfill.push({
            ts: draft.updatedAt,
            category: 'writing',
            action: 'draft_generate',
            label: `草稿：${draft.title.slice(0, 24)}`,
            refKey: `draft:${draft.id}`,
          });
        }
        for (const sel of selectionStore.list({ limit: 500 })) {
          if (sel.action === 'basket') continue;
          backfill.push({
            ts: sel.createdAt,
            category: 'search',
            action: sel.action,
            label: `划词：${sel.query.slice(0, 24)}`,
            refKey: `sel:${sel.id}`,
          });
        }
        for (const basket of basketStore.list(240)) {
          backfill.push({
            ts: basket.createdAt,
            category: 'search',
            action: 'basket_add',
            label: `囤料篮：${basket.query.slice(0, 24)}`,
            refKey: `basket:${basket.id}`,
          });
        }
        for (const dream of dreamStore.list()) {
          backfill.push({
            ts: dream.createdAt,
            date: dream.date,
            category: 'companion',
            action: 'dream_paint',
            label: `梦境：${dream.caption.slice(0, 24)}`,
            refKey: `dream:${dream.id}`,
          });
        }
        const ledgerSnap = await tradingLedger.snapshot({ refreshQuotes: false }).catch(() => null);
        if (ledgerSnap) {
          for (const tx of ledgerSnap.txs) {
            backfill.push({
              ts: tx.createdAt,
              date: tx.date,
              category: 'stock',
              action: 'stock_trade',
              label: `${tx.side === 'buy' ? '买入' : '卖出'} ${tx.name || tx.symbol}`,
              refKey: `tx:${tx.id}`,
            });
          }
          for (const rev of ledgerSnap.reviews) {
            backfill.push({
              ts: rev.updatedAt,
              date: rev.day,
              category: 'stock',
              action: 'stock_review',
              label: `收盘复盘 (${rev.day})`,
              refKey: `review:${rev.day}`,
            });
          }
          for (const plan of ledgerSnap.plans) {
            backfill.push({
              ts: plan.updatedAt,
              date: plan.day,
              category: 'stock',
              action: 'stock_plan',
              label: `交易计划：${plan.name || plan.symbol}`,
              refKey: `plan:${plan.id}`,
            });
          }
        }
      } catch {
        // Historical backfill is best-effort and never blocks telemetry queries.
      }
      return activityStore.buildHeatmapSnapshot({
        days: query.days,
        backfill,
        demoMode: query.includeDemo ?? Boolean(cfg.demoMode),
      });
    },
    activityStore,
    async close() {
      flushFocusBuffer();
      await mcpManager.closeAll();
      localVault.close();
      basketStore.close();
      selectionStore.close();
      activityStore.close();
      sqlite.close();
    },
  };
}

export type AppRuntime = ReturnType<typeof createAppRuntime>;
