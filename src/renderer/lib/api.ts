import type {
  ActivityHeatmapQueryDTO, ActivityHeatmapSnapshotDTO,
  AppStatusDTO, AudioMode, BasketItemDTO, CommentSourceMode, CommentsFetchResult, CompanionRhythmSnapshotDTO,
  CompanionSettingsDTO, ConflictPairDTO, CrossPostPlatform, CrossPostResultDTO, CursorSignalDTO,
  DesktopCallStateDTO,
  CleanDraftFormatMode, DraftCoverDTO, DraftCoverInputDTO, DraftResearchInputDTO, DraftResearchResultDTO, DraftStatus,
  GlobalReviseDraftInputDTO, HotTopicSummaryDTO, ManualDraftEditInputDTO,
  DiaryDTO, DiaryScheduleEventDTO, DraftFramework, DreamDTO, FeedLogDTO, FocusSnapshotDTO, FullDraftDTO, GenerateDiaryComicInputDTO, HoldingDTO, HotTopicCardDTO, InboxImageDTO,
  InstallSkillInputDTO, JournalPayloadDTO, LedgerAiReviewDTO, LedgerSnapshotDTO, LocalVaultStatusDTO,
  MarkdownExportResultDTO, MaterialDTO, McpPresetDTO, McpServerDTO, MemoryDTO, MemoryKind,
  PetBubbleDTO, PlanStatus, ProactiveCallScene, ProactiveCallTriggerResultDTO, QuickCaptureInputDTO, QuickCaptureResultDTO, QuickSearchResultDTO,
  QuickSearchSettingsDTO, QuickSearchSnapshotDTO,
  RecordTradeInputDTO, ReplyCoachDTO, SaveTradePlanInputDTO, SaveTradeReviewInputDTO,
  SelectionActionKind, SelectionMacroRunResultDTO, SelectionRecordDTO, SelectionSourceKind,
  SkillDTO, SkinId, StockCompanionSettingsDTO, StockPulseSnapshotDTO, StockSnapshotDTO, StudioHandoffDTO, StyleCardDTO, ThsMcpConnectInputDTO, ThsMcpConnectResultDTO,
  ThsMcpStatusDTO, ThsSyncResultDTO, TurnProgressEventDTO, TurnResponse, UserTurnRequest, ViewpointCardDTO, WritingProfileDTO,
  ZhihuDigestDTO, ZhihuMeOverviewDTO, ZhihuQuestionAnswerDTO, ZhihuQuestionRecDTO, ZhihuQuickHitDTO, ZhihuSearchItemDTO, ZhihuZhidaAnswerDTO,
} from '../../shared/apiTypes';
import { evaluateCrisisGuard } from '../../core/safety/crisisGuard';
import { webVoice } from './webVoice';
import { ensureCloudHumanVerified, getCloudAuthSnapshot, updateCloudQuota } from './cloudAuth';
import {
  applyCloudDiaryContent,
  applyCloudSideEffects,
  buildCloudContextSnapshot,
  emitOfflineEvent,
  invokeOfflineApi,
  pushCallTranscript,
  resetOfflineDemoState,
  runLocalCallTurn,
  setSimulatedDesktopScene,
  subscribeOffline,
  type SimulatedDesktopScene,
} from './offlineDemoEngine';

export type VoiceTranscript = { role: 'user' | 'assistant'; text: string; final: boolean };
export type AppEvent = string | { type?: string; [key: string]: unknown };
type CommentsOptions = { mode?: CommentSourceMode; limit?: number };
type CommentInput = Pick<MaterialDTO, 'id' | 'author' | 'text' | 'likes' | 'sourceKind' | 'title' | 'url'> & { ts?: number };
type DraftAnalysisOptions = { existingMaterials?: MaterialDTO[]; append?: boolean; thesis?: string; title?: string };
type DraftAnalysis = {
  materials: MaterialDTO[];
  viewpointCards: ViewpointCardDTO[];
  conflicts: ConflictPairDTO[];
  suggestedOutline: string[];
  recommendedFramework?: DraftFramework;
  dynamicQuestions?: string[];
};
type DraftInput = {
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
  enableLlmReview?: boolean;
};
type RewriteInput = {
  draft: FullDraftDTO;
  sectionIndex: number;
  instruction: string;
  materials: MaterialDTO[];
  oralAnswers?: Record<string, string>;
  styleCard?: StyleCardDTO;
};
type ReviewInput = {
  draft: FullDraftDTO;
  materials?: MaterialDTO[];
  oralAnswers?: Record<string, string>;
  styleCard?: StyleCardDTO;
  autoPolish?: boolean;
};
type CrossPostInput = {
  draft?: FullDraftDTO;
  draftId?: string;
  platform: CrossPostPlatform;
};
type MemoryInput = { kind: MemoryKind; subject: string; content: string; importance?: number; dueAt?: number | null };
type MemoryPatch = Partial<Pick<MemoryDTO, 'content' | 'subject' | 'importance' | 'pinned'>>;
type McpConfig = Pick<McpServerDTO, 'name' | 'transport' | 'enabled' | 'command' | 'args' | 'env' | 'url' | 'headers' | 'readOnly'>;
type ImageCapture = { ok: boolean; cancelled?: boolean; image?: InboxImageDTO; error?: string };
type Point = { x: number; y: number };
type Unsubscribe = () => void;

const noop = () => {};
const bridge = () => typeof window === 'undefined'
  ? undefined
  : (window as unknown as { pet?: Record<string, unknown> }).pet;

export const isElectron = () => Boolean(bridge());

export const isCloudWeb = () =>
  !isElectron() && import.meta.env.VITE_CLOUD_WEB === '1';

export const isOfflineWebDemo = () =>
  !isElectron()
  && !isCloudWeb()
  && (import.meta.env.VITE_OFFLINE_DEMO === '1'
    || (typeof window !== 'undefined' && window.location.protocol === 'file:'));

export const isBrowserDesktopMode = () => isOfflineWebDemo() || isCloudWeb();

export { resetOfflineDemoState };

export function assetUrl(relPath: string): string {
  if (isCloudWeb()) return '/pet-sprites/' + relPath;
  if (isOfflineWebDemo()) return './pet-sprites/' + relPath;
  return (typeof window !== 'undefined' && window.location.protocol === 'file:'
    ? '../../pet-sprites/' : '/pet-sprites/') + relPath;
}

const cloudHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];
function rememberCloudTurn(userText: string, assistantText: string): void {
  if (userText.trim()) cloudHistory.push({ role: 'user', text: userText.trim().slice(0, 600) });
  if (assistantText.trim()) cloudHistory.push({ role: 'assistant', text: assistantText.trim().slice(0, 600) });
  while (cloudHistory.length > 10) cloudHistory.shift();
}

export type CloudCallTurnResult = {
  reply: string;
  toolCalls: TurnResponse['toolCalls'];
  openTab?: 'zhihu' | 'draft' | 'memory' | 'stock' | 'journal';
  offline: boolean;
};

async function runCloudTurn(req: UserTurnRequest): Promise<TurnResponse> {
  const text = String(req.text ?? '').trim();
  const crisis = evaluateCrisisGuard(text);
  if (crisis.triggered) {
    return {
      reply: crisis.reply,
      toolCalls: [],
      usedMemoryIds: [],
      offline: false,
      crisis: true,
      helplines: [...crisis.helplines],
    };
  }

  const gate = await ensureCloudHumanVerified('发送文字消息调用云端大模型前，请先完成 1 次人机验证');
  const auth = getCloudAuthSnapshot();
  if (gate !== 'verified' || !auth.verified || !auth.llmConfigured || auth.remaining <= 0) {
    const localRes = await invokeOfflineApi<TurnResponse>('submitTurn', req as unknown as Record<string, unknown>, [req]);
    rememberCloudTurn(text, localRes.reply);
    return localRes;
  }

  emitOfflineEvent('onSpriteState', 'thinking');
  emitOfflineEvent('onTurnProgress', { channel: 'chat', type: 'model_wait', ts: Date.now() });

  try {
    const res = await fetch('/api/turn', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        context: {
          ...buildCloudContextSnapshot(),
          recentMessages: cloudHistory.slice(-8),
        },
      }),
    });
    if (!res.ok) {
      if (res.status === 429) updateCloudQuota(0);
      const localRes = await invokeOfflineApi<TurnResponse>('submitTurn', req as unknown as Record<string, unknown>, [req]);
      rememberCloudTurn(text, localRes.reply);
      return localRes;
    }
    const data = (await res.json()) as TurnResponse & {
      remaining?: number;
      dailyLimit?: number;
      memoryOps?: Array<{ kind: MemoryKind; subject: string; content: string }>;
      draftOps?: Array<{ title?: string; note: string; citation?: string }>;
    };

    for (const tc of data.toolCalls ?? []) {
      const sprite = tc.name === 'write_draft' ? 'writing' : tc.name === 'hot_topics' || tc.name === 'zhihu_search' ? 'searching' : 'reading';
      emitOfflineEvent('onSpriteState', sprite);
      emitOfflineEvent('onTurnProgress', { channel: 'chat', type: 'tool_start', name: tc.name, args: tc.args, ts: Date.now() });
      emitOfflineEvent('onTurnProgress', { channel: 'chat', type: 'tool_end', name: tc.name, ok: tc.ok, ts: Date.now() });
    }

    applyCloudSideEffects({ memoryOps: data.memoryOps, draftOps: data.draftOps });
    updateCloudQuota(data.remaining, data.dailyLimit);
    rememberCloudTurn(text, data.reply);

    emitOfflineEvent('onTurnProgress', { channel: 'chat', type: 'done', ts: Date.now() });
    emitOfflineEvent('onSpriteState', 'idle');
    emitOfflineEvent('onSay', data.reply);
    emitOfflineEvent('onAppEvent', 'status:changed');
    return {
      reply: data.reply,
      toolCalls: data.toolCalls ?? [],
      usedMemoryIds: data.usedMemoryIds ?? [],
      offline: false,
      crisis: data.crisis,
      helplines: data.helplines,
    };
  } catch {
    const localRes = await invokeOfflineApi<TurnResponse>('submitTurn', req as unknown as Record<string, unknown>, [req]);
    rememberCloudTurn(text, localRes.reply);
    return localRes;
  }
}

/** 通用图片下载（兼容 data: URL 与跨源本地 WebBridge HTTP 图片） */
export async function downloadImageUrl(src: string, filename: string): Promise<void> {
  let href = src;
  let objectUrl: string | null = null;
  if (!src.startsWith('data:')) {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`下载图片失败（${res.status}）`);
    const blob = await res.blob();
    objectUrl = URL.createObjectURL(blob);
    href = objectUrl;
  }
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl!), 1500);
  }
}

/** 将多页漫画无缝垂直拼接成一整张高清长图导出（单页直接原样下载） */
export async function downloadStitchedComicImages(urls: string[], filename: string): Promise<void> {
  const valid = urls.filter(Boolean);
  if (!valid.length) return;
  if (valid.length === 1) {
    await downloadImageUrl(valid[0], filename);
    return;
  }

  const loadImage = (src: string) =>
    new Promise<HTMLImageElement>((resolveImg, rejectImg) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolveImg(img);
      img.onerror = () => rejectImg(new Error('加载漫画分镜页失败'));
      img.src = src;
    });

  const images = await Promise.all(valid.map(loadImage));
  const targetWidth = Math.max(...images.map((i) => i.naturalWidth || 1024));
  const scaledHeights = images.map((i) => Math.round(((i.naturalHeight || 1024) * targetWidth) / (i.naturalWidth || targetWidth)));
  const totalHeight = scaledHeights.reduce((sum, h) => sum + h, 0);

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = totalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 拼接长图');

  ctx.fillStyle = '#faf5eb';
  ctx.fillRect(0, 0, targetWidth, totalHeight);
  let y = 0;
  for (let i = 0; i < images.length; i++) {
    ctx.drawImage(images[i], 0, y, targetWidth, scaledHeights[i]);
    y += scaledHeights[i];
  }

  const dataUrl = canvas.toDataURL('image/png');
  await downloadImageUrl(dataUrl, filename.replace(/\.[a-z0-9]+$/i, '.png'));
}

async function call<T>(method: string, path: string, payload?: object, args: unknown[] = []): Promise<T> {
  const pet = bridge();
  if (pet) {
    const invoke = pet[method];
    if (typeof invoke !== 'function') throw new Error(`桌面服务尚未提供 ${method}。`);
    return await invoke.apply(pet, args) as T;
  }
  if (isOfflineWebDemo() || isCloudWeb()) {
    return await invokeOfflineApi<T>(method, payload as Record<string, unknown> | undefined, args);
  }
  const response = await fetch('/api/' + path, payload === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body: { error?: string; message?: string } | null = await response.json().catch(() => null);
    throw new Error(body?.error || body?.message || `服务请求失败（${response.status}）`);
  }
  if (response.status === 204) return undefined as T;
  const body = await response.text();
  return (body.trim() ? JSON.parse(body) : undefined) as T;
}

function windowAction(method: string, ...args: unknown[]) {
  const pet = bridge();
  const action = pet?.[method];
  if (typeof action === 'function') action.apply(pet, args);
}

const SSE_CHANNEL_BY_METHOD: Record<string, string> = {
  onTurnProgress: 'turn:progress',
  onSpriteState: 'sprite:set',
  onSay: 'bubble:say',
  onRichBubble: 'bubble:card',
  onStudioHandoff: 'studio:handoff',
  onSkinChange: 'pet:skin',
  onAppEvent: 'app:event',
};

let sharedEventSource: EventSource | null = null;
const localRichBubbleListeners = new Set<(payload: PetBubbleDTO) => void>();
function getWebEventSource(): EventSource | null {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return null;
  if (!sharedEventSource) {
    sharedEventSource = new EventSource('/api/events');
  }
  return sharedEventSource;
}

function subscribe<T>(method: string, listener: (event: T) => void): Unsubscribe {
  let active = true;
  const pet = bridge();
  const register = pet?.[method];
  if (typeof register === 'function') {
    const cleanup: unknown = register.call(pet, (event: T) => {
      if (active) listener(event);
    });
    return () => {
      active = false;
      if (typeof cleanup === 'function') cleanup();
    };
  }
  if (isOfflineWebDemo() || isCloudWeb()) {
    if (
      method === 'onSpriteState'
      || method === 'onSay'
      || method === 'onRichBubble'
      || method === 'onStudioHandoff'
      || method === 'onSkinChange'
      || method === 'onTurnProgress'
      || method === 'onAppEvent'
      || method === 'onVoiceTranscript'
    ) {
      return subscribeOffline(method, (event) => {
        if (active) listener(event as T);
      });
    }
    return noop;
  }
  const channel = SSE_CHANNEL_BY_METHOD[method];
  const es = channel ? getWebEventSource() : null;
  if (!es || !channel) return noop;
  const handler = (ev: MessageEvent<string>) => {
    if (!active) return;
    try {
      listener(JSON.parse(ev.data) as T);
    } catch {
      // ignore malformed SSE payload
    }
  };
  es.addEventListener(channel, handler as EventListener);
  return () => {
    active = false;
    es.removeEventListener(channel, handler as EventListener);
  };
}

export function downloadTextFile(filename: string, text: string, mime = 'text/markdown;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export const api = {
  getStatus: async (): Promise<AppStatusDTO> => {
    const base = await call<AppStatusDTO>('getStatus', 'status');
    if (!isCloudWeb()) return base;
    const auth = getCloudAuthSnapshot();
    const liveCloud = auth.verified && auth.llmConfigured && auth.remaining > 0;
    return {
      ...base,
      demoMode: !liveCloud,
      llmReady: true,
      llmModel: liveCloud
        ? `${auth.llmModel} · ${auth.tier === 'code' ? '评委高额' : '真人已验'}（剩 ${auth.remaining}/${auth.dailyLimit}）`
        : auth.verified && !auth.llmConfigured
          ? '人机已验证 · 等待绑定 ARK_API_KEY（本地引擎兜底）'
          : '完成人机验证即可免费解锁云端真 AI',
    };
  },
  setSkin: (skin: SkinId) => call<void>('setSkin', 'skin', { skin }, [skin]),
  setDemoMode: (on: boolean) => call<void>('setDemoMode', 'demo-mode', { on }, [on]),
  submitTurn: async (req: UserTurnRequest): Promise<TurnResponse> => {
    if (isCloudWeb()) return runCloudTurn(req);
    return call<TurnResponse>('submitTurn', 'turn', req, [req]);
  },
  sendCallTurn: async (text: string, scene = 'checkin'): Promise<CloudCallTurnResult> => {
    const trimmed = text.trim();
    if (!trimmed) return { reply: '', toolCalls: [], offline: true };
    pushCallTranscript('user', trimmed, { speak: false });

    if (isCloudWeb()) {
      const gate = await ensureCloudHumanVerified('通话中调用知乎与云端大模型前，请先完成 1 次人机验证');
      const auth = getCloudAuthSnapshot();
      if (gate === 'verified' && auth.verified && auth.llmConfigured && auth.remaining > 0) {
        emitOfflineEvent('onSpriteState', 'searching');
        try {
          const res = await fetch('/api/call/reply', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: trimmed,
              context: {
                ...buildCloudContextSnapshot(`通话互动 · ${scene}`),
                callScene: scene,
                recentMessages: cloudHistory.slice(-8),
              },
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as {
              reply: string;
              toolCalls?: TurnResponse['toolCalls'];
              openTab?: CloudCallTurnResult['openTab'];
              remaining?: number;
              dailyLimit?: number;
              memoryOps?: Array<{ kind: MemoryKind; subject: string; content: string }>;
              draftOps?: Array<{ title?: string; note: string; citation?: string }>;
            };
            for (const tc of data.toolCalls ?? []) {
              emitOfflineEvent('onTurnProgress', { channel: 'voice', type: 'tool_start', name: tc.name, args: tc.args, ts: Date.now() });
              emitOfflineEvent('onTurnProgress', { channel: 'voice', type: 'tool_end', name: tc.name, ok: tc.ok, ts: Date.now() });
            }
            emitOfflineEvent('onTurnProgress', { channel: 'voice', type: 'done', ts: Date.now() });
            applyCloudSideEffects({ memoryOps: data.memoryOps, draftOps: data.draftOps });
            updateCloudQuota(data.remaining, data.dailyLimit);
            rememberCloudTurn(trimmed, data.reply);
            pushCallTranscript('assistant', data.reply, { speak: true });
            emitOfflineEvent('onAppEvent', 'status:changed');
            return {
              reply: data.reply,
              toolCalls: data.toolCalls ?? [],
              openTab: data.openTab,
              offline: false,
            };
          }
          if (res.status === 429) updateCloudQuota(0);
        } catch {
          // graceful fallback below
        }
      }
    }

    const local = await runLocalCallTurn(trimmed);
    rememberCloudTurn(trimmed, local.reply);
    return { ...local, offline: true };
  },
  setDesktopScene: async (scene: SimulatedDesktopScene): Promise<FocusSnapshotDTO> => {
    if (isBrowserDesktopMode()) return setSimulatedDesktopScene(scene);
    return call<FocusSnapshotDTO>('getFocusSnapshot', 'focus');
  },
  toggleVoice: async () => {
    if (isElectron() || isBrowserDesktopMode()) return call<void>('toggleVoice', 'voice/toggle', {});
    await webVoice.toggle();
  },
  startVoiceCall: async (callBriefId?: string) => {
    if (isBrowserDesktopMode()) {
      await call<void>('startVoiceCall', 'voice/start', { callBriefId }, [callBriefId]);
      return;
    }
    if (!isElectron()) await webVoice.startCall(callBriefId);
  },
  setAudioMode: async (mode: AudioMode) => {
    await call<void>('setAudioMode', 'voice/mode', { mode }, [mode]);
    if (!isElectron() && !isBrowserDesktopMode()) webVoice.setMode(mode);
  },
  setVoiceSpeaker: async (voiceId: string) => {
    const result = await call<{ ok: boolean; voiceSpeaker: string }>('setVoiceSpeaker', 'voice/speaker', { voiceId }, [voiceId]);
    if (result.ok && !isElectron() && !isBrowserDesktopMode()) await webVoice.restartIfActive();
    return result;
  },
  setVoiceMicMuted: async (muted: boolean) => {
    if (isElectron() || isBrowserDesktopMode()) return call<void>('setVoiceMicMuted', 'voice/mic-mute', { muted }, [muted]);
    webVoice.setMicMuted(muted);
  },
  getVoiceMicMuted: (): boolean => isElectron() || isBrowserDesktopMode() ? false : webVoice.isMicMuted(),
  interruptVoice: async () => {
    if (isElectron() || isBrowserDesktopMode()) return call<void>('interruptVoice', 'voice/interrupt', {});
    webVoice.interrupt();
  },
  getAsrConfig: () => call<{ ok: boolean; url?: string; reason?: string }>('getAsrConfig', 'asr/config'),
  transcribeAudio: (pcmBase64: string) => call<{ ok: boolean; text?: string; error?: string }>(
    'transcribeAudio', 'asr/transcribe', { pcmBase64 }, [pcmBase64]),
  attachImage: (input: { dataUrl: string; label?: string }) => call<InboxImageDTO>('attachImage', 'vision/attach', input, [input]),
  captureClipboardImage: () => call<Omit<ImageCapture, 'cancelled'>>('captureClipboardImage', 'vision/clipboard', {}),
  captureScreen: () => call<ImageCapture>('captureScreen', 'vision/screenshot', {}),
  listInboxImages: () => call<InboxImageDTO[]>('listInboxImages', 'vision/inbox'),
  fetchComments: (opts?: CommentsOptions) => call<CommentsFetchResult>('fetchComments', 'zhihu/comments', opts ?? {}, [opts]),
  pasteComments: (rawText: string) => call<CommentsFetchResult>('pasteComments', 'zhihu/comments/paste', { rawText }, [rawText]),
  suggestReply: (input: { author: string; text: string }) => call<ReplyCoachDTO>('suggestReply', 'zhihu/reply-coach', input, [input]),
  fetchHotTopic: (opts?: { keywords?: string[]; preferDemo?: boolean }) =>
    call<HotTopicCardDTO>('fetchHotTopic', 'zhihu/hot', opts ?? {}, [opts]),
  fetchHotTopicList: (opts?: { keywords?: string[]; limit?: number; preferDemo?: boolean }) =>
    call<HotTopicSummaryDTO[]>('fetchHotTopicList', 'zhihu/hot/list', opts ?? {}, [opts]),
  searchZhihu: (input: { query: string; count?: number }) =>
    call<ZhihuSearchItemDTO[]>('searchZhihu', 'zhihu/search', input, [input]),
  answerZhida: (input: { query: string; model?: 'zhida-fast-1p5' | 'zhida-thinking-1p5' }) =>
    call<ZhihuZhidaAnswerDTO>('answerZhida', 'zhihu/answer', input, [input]),
  recommendZhihuQuestions: (input?: { query?: string; count?: number }) =>
    call<ZhihuQuestionRecDTO[]>('recommendZhihuQuestions', 'zhihu/question-recommend', input ?? {}, [input]),
  fetchZhihuQuestionAnswers: (input: { questionUrl: string; limit?: number }) =>
    call<ZhihuQuestionAnswerDTO[]>('fetchZhihuQuestionAnswers', 'zhihu/question-answers', input, [input]),
  fetchZhihuMeOverview: () => call<ZhihuMeOverviewDTO>('fetchZhihuMeOverview', 'zhihu/me-overview'),
  analyzeDraftMaterials: (comments: CommentInput[], opts?: DraftAnalysisOptions) =>
    call<DraftAnalysis>('analyzeDraftMaterials', 'draft/analyze', { comments, opts }, [comments, opts]),
  researchDraftTopic: (input: DraftResearchInputDTO) =>
    call<DraftResearchResultDTO>('researchDraftTopic', 'draft/research', input, [input]),
  saveManualDraftEdit: (input: ManualDraftEditInputDTO) =>
    call<FullDraftDTO>('saveManualDraftEdit', 'draft/manual-edit', input, [input]),
  restoreDraftRevision: (draftId: string, revisionId: string) =>
    call<FullDraftDTO>('restoreDraftRevision', 'draft/restore-revision', { draftId, revisionId }, [draftId, revisionId]),
  reviseDraftGlobally: (input: GlobalReviseDraftInputDTO) =>
    call<FullDraftDTO>('reviseDraftGlobally', 'draft/global-revise', input, [input]),
  updateDraftStatus: (draftId: string, status: DraftStatus) =>
    call<FullDraftDTO>('updateDraftStatus', 'draft/status', { draftId, status }, [draftId, status]),
  deleteDraft: (draftId: string) => call<boolean>('deleteDraft', 'draft/delete', { draftId }, [draftId]),
  generateDraftCover: (input: DraftCoverInputDTO) =>
    call<DraftCoverDTO>('generateDraftCover', 'draft/cover', input, [input]),
  formatDraftForPublish: (input: { draft?: FullDraftDTO; draftId?: string; mode?: CleanDraftFormatMode }) =>
    call<{ title: string; mode: CleanDraftFormatMode; markdown: string }>('formatDraftForPublish', 'draft/format-publish', input, [input]),
  extractStyleCard: (samples: string[]) => call<StyleCardDTO>('extractStyleCard', 'draft/style-card', { samples }, [samples]),
  generateDraft: (input: DraftInput) => call<FullDraftDTO>('generateDraft', 'draft/generate', input, [input]),
  rewriteDraftSection: (input: RewriteInput) => call<FullDraftDTO>('rewriteDraftSection', 'draft/rewrite', input, [input]),
  reviewDraft: (input: ReviewInput) => call<FullDraftDTO>('reviewDraft', 'draft/review', input, [input]),
  getWritingProfile: (framework?: DraftFramework) =>
    call<WritingProfileDTO>('getWritingProfile', framework ? 'draft/profile?framework=' + encodeURIComponent(framework) : 'draft/profile', undefined, [framework]),
  confirmWritingRule: (ruleId: string, confirmed: boolean) =>
    call<WritingProfileDTO>('confirmWritingRule', 'draft/rule-confirm', { ruleId, confirmed }, [ruleId, confirmed]),
  muteWritingRule: (ruleId: string) =>
    call<WritingProfileDTO>('muteWritingRule', 'draft/rule-mute', { ruleId }, [ruleId]),
  clearSavedStyleCard: () =>
    call<WritingProfileDTO>('clearSavedStyleCard', 'draft/style-clear', {}),
  crossPostDraft: (input: CrossPostInput) =>
    call<CrossPostResultDTO>('crossPostDraft', 'draft/cross-post', input, [input]),
  listDrafts: () => call<FullDraftDTO[]>('listDrafts', 'draft/list'),
  listMemories: (kind?: MemoryKind) => call<MemoryDTO[]>('listMemories', kind ? 'memory/list?kind=' + encodeURIComponent(kind) : 'memory/list', undefined, [kind]),
  addMemory: (input: MemoryInput) => call<MemoryDTO>('addMemory', 'memory/add', input, [input]),
  updateMemory: (id: number, patch: MemoryPatch) => call<MemoryDTO | null>('updateMemory', 'memory/update', { id, patch }, [id, patch]),
  removeMemory: (id: number, addBoundary?: boolean) => call<boolean>('removeMemory', 'memory/remove', { id, addBoundary }, [id, addBoundary]),
  muteTopic: (topic: string, reason?: string) => call<MemoryDTO>('muteTopic', 'memory/mute', { topic, reason }, [topic, reason]),
  clearMemories: () => call<void>('clearMemories', 'memory/clear', {}),
  listPaperNotes: () => call<MemoryDTO[]>('listPaperNotes', 'memory/notes'),
  listDuePromises: () => call<MemoryDTO[]>('listDuePromises', 'memory/promises'),
  listDiary: () => call<DiaryDTO[]>('listDiary', 'diary/list'),
  getDailySchedule: (date?: string) => call<DiaryScheduleEventDTO[]>(
    'getDailySchedule',
    date ? 'diary/schedule?date=' + encodeURIComponent(date) : 'diary/schedule',
    undefined,
    [date],
  ),
  generateTodayDiary: async (): Promise<DiaryDTO> => {
    if (isCloudWeb()) {
      const gate = await ensureCloudHumanVerified('使用云端大模型生成今日看山日记前，请先完成 1 次人机验证');
      const auth = getCloudAuthSnapshot();
      if (gate === 'verified' && auth.verified && auth.llmConfigured && auth.remaining > 0) {
        try {
          const res = await fetch('/api/diary/generate', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ context: buildCloudContextSnapshot('每日日记') }),
          });
          if (res.ok) {
            const data = (await res.json()) as { content?: string; mood?: string; remaining?: number; dailyLimit?: number };
            updateCloudQuota(data.remaining, data.dailyLimit);
            if (data.content) return applyCloudDiaryContent(data.content, data.mood || '平静');
          }
        } catch {
          // fallback to local diary
        }
      }
    }
    return call<DiaryDTO>('generateTodayDiary', 'diary/generate', {});
  },
  generateDiaryComic: (input: GenerateDiaryComicInputDTO = {}) => call<DiaryDTO>('generateDiaryComic', 'diary/comic', input, [input]),
  feedPet: (food: string) => call<FeedLogDTO>('feedPet', 'feed', { food }, [food]),
  listFeeds: () => call<FeedLogDTO[]>('listFeeds', 'feed/list'),
  getJournalPayload: () => call<JournalPayloadDTO>('getJournalPayload', 'journal'),
  listSkills: () => call<SkillDTO[]>('listSkills', 'skills/list'),
  toggleSkill: (name: string, load: boolean) => call<{ ok: boolean; error?: string; skills: SkillDTO[] }>(
    'toggleSkill', 'skills/toggle', { name, load }, [name, load]),
  installSkill: (input: InstallSkillInputDTO) => call<{ ok: boolean; error?: string; skills: SkillDTO[] }>(
    'installSkill', 'skills/install', input, [input]),
  removeSkill: (name: string) => call<{ ok: boolean; error?: string; skills: SkillDTO[] }>(
    'removeSkill', 'skills/remove', { name }, [name]),
  listMcpServers: () => call<McpServerDTO[]>('listMcpServers', 'mcp/list'),
  listMcpPresets: () => call<McpPresetDTO[]>('listMcpPresets', 'mcp/presets'),
  installMcpPreset: (presetId: string) => call<{ ok: boolean; error?: string; servers: McpServerDTO[] }>(
    'installMcpPreset', 'mcp/install-preset', { presetId }, [presetId]),
  upsertMcpServer: (cfg: McpConfig) => call<McpServerDTO[]>('upsertMcpServer', 'mcp/upsert', cfg, [cfg]),
  toggleMcpServer: (name: string, enable: boolean) => call<{ ok: boolean; error?: string; servers: McpServerDTO[] }>(
    'toggleMcpServer', 'mcp/toggle', { name, enable }, [name, enable]),
  removeMcpServer: (name: string) => call<McpServerDTO[]>('removeMcpServer', 'mcp/remove', { name }, [name]),
  getFocusSnapshot: () => call<FocusSnapshotDTO>('getFocusSnapshot', 'focus'),
  setManualDnd: (on: boolean) => call<FocusSnapshotDTO>('setManualDnd', 'focus/dnd', { on }, [on]),
  getCompanionSnapshot: () => call<CompanionRhythmSnapshotDTO>('getCompanionSnapshot', 'companion/snapshot'),
  updateCompanionSettings: (patch: Partial<CompanionSettingsDTO>) =>
    call<CompanionRhythmSnapshotDTO>('updateCompanionSettings', 'companion/update', patch, [patch]),
  triggerCompanionNudge: () =>
    call<{ dispatched: boolean; reason: string; bubble?: PetBubbleDTO }>('triggerCompanionNudge', 'companion/trigger', {}),
  triggerCompanionCall: async (scene: 'auto' | ProactiveCallScene = 'auto') => {
    const res = await call<ProactiveCallTriggerResultDTO>('triggerCompanionCall', 'companion/trigger-call', { scene }, [scene]);
    if (!isElectron() && res.bubble?.kind === 'call-invite') {
      for (const listener of localRichBubbleListeners) listener(res.bubble);
    }
    return res;
  },
  getStockCompanionSnapshot: () => call<StockPulseSnapshotDTO>('getStockCompanionSnapshot', 'companion/stock/snapshot'),
  updateStockCompanionSettings: (patch: Partial<StockCompanionSettingsDTO>) =>
    call<StockPulseSnapshotDTO>('updateStockCompanionSettings', 'companion/stock/update', patch, [patch]),
  triggerStockCompanionPulse: (mode: 'auto' | 'plan-hit' | 'drop-comfort' | 'surge-cool' | 'post-close' = 'auto') =>
    call<{ dispatched: boolean; reason: string; kind?: string; bubble?: PetBubbleDTO }>(
      'triggerStockCompanionPulse',
      'companion/stock/trigger',
      { mode },
      [mode],
    ),
  handleBubbleAction: (input: { bubbleId: string; actionId: string; memoryId?: number; promptText?: string }) =>
    call<{
      ok: boolean;
      reply?: string;
      openedStudio?: boolean;
      startVoiceCall?: boolean;
      callBriefId?: string;
    }>('handleBubbleAction', 'bubble/action', input, [input]),
  pokePet: () => call<{ state: string; reply: string }>('pokePet', 'pet/poke', {}),
  fetchStockSnapshot: () => call<StockSnapshotDTO>('fetchStockSnapshot', 'stock/snapshot'),
  upsertHolding: (input: { symbol: string; name?: string; shares: number; cost: number }) =>
    call<HoldingDTO[]>('upsertHolding', 'stock/upsert', input, [input]),
  importHoldingsCsv: (csv: string) => call<HoldingDTO[]>('importHoldingsCsv', 'stock/import-csv', { csv }, [csv]),
  removeHolding: (symbol: string) => call<HoldingDTO[]>('removeHolding', 'stock/remove', { symbol }, [symbol]),
  reviewStocks: (riskProfile?: string) =>
    call<{ summary: string; disclaimer: string; snapshot: StockSnapshotDTO }>('reviewStocks', 'stock/review', { riskProfile }, [riskProfile]),
  getTradingLedger: (refreshQuotes = true) =>
    call<LedgerSnapshotDTO>('getTradingLedger', 'ledger/snapshot', { refreshQuotes }, [refreshQuotes]),
  recordTrade: (input: RecordTradeInputDTO) =>
    call<LedgerSnapshotDTO>('recordTrade', 'ledger/trade', input, [input]),
  deleteTrade: (id: number) =>
    call<LedgerSnapshotDTO>('deleteTrade', 'ledger/trade/delete', { id }, [id]),
  setCashBalance: (cash: number) =>
    call<LedgerSnapshotDTO>('setCashBalance', 'ledger/cash', { cash }, [cash]),
  importLedgerCsv: (csv: string) =>
    call<LedgerSnapshotDTO>('importLedgerCsv', 'ledger/import-csv', { csv }, [csv]),
  saveTradeReview: (input: SaveTradeReviewInputDTO) =>
    call<LedgerSnapshotDTO>('saveTradeReview', 'ledger/review', input, [input]),
  saveTradePlan: (input: SaveTradePlanInputDTO) =>
    call<LedgerSnapshotDTO>('saveTradePlan', 'ledger/plan', input, [input]),
  updateTradePlanStatus: (id: number, status: PlanStatus) =>
    call<LedgerSnapshotDTO>('updateTradePlanStatus', 'ledger/plan/status', { id, status }, [id, status]),
  seedSampleLedger: () =>
    call<LedgerSnapshotDTO>('seedSampleLedger', 'ledger/seed', {}),
  formatShareReview: (day?: string) =>
    call<{ text: string }>('formatShareReview', 'ledger/share-text', { day }, [day]),
  reviewTradingLedger: async (riskProfile?: string): Promise<LedgerAiReviewDTO> => {
    const local = await call<LedgerAiReviewDTO>('reviewTradingLedger', 'ledger/ai-review', { riskProfile }, [riskProfile]);
    if (isCloudWeb()) {
      const gate = await ensureCloudHumanVerified('使用云端大模型生成持仓情绪复盘前，请先完成 1 次人机验证');
      const auth = getCloudAuthSnapshot();
      if (gate === 'verified' && auth.verified && auth.llmConfigured && auth.remaining > 0) {
        try {
          const res = await fetch('/api/stock/review', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ riskProfile, context: buildCloudContextSnapshot('炒股陪伴') }),
          });
          if (res.ok) {
            const data = (await res.json()) as { summary?: string; remaining?: number; dailyLimit?: number };
            updateCloudQuota(data.remaining, data.dailyLimit);
            if (data.summary) return { ...local, summary: data.summary };
          }
        } catch {
          // fallback to local review
        }
      }
    }
    return local;
  },
  getThsMcpStatus: () =>
    call<ThsMcpStatusDTO>('getThsMcpStatus', 'ledger/mcp/status'),
  connectThsMcp: (input: ThsMcpConnectInputDTO) =>
    call<ThsMcpConnectResultDTO>('connectThsMcp', 'ledger/mcp/connect', input, [input]),
  syncThsMcp: (input: { serverName: string; apply?: boolean }) =>
    call<ThsSyncResultDTO>('syncThsMcp', 'ledger/mcp/sync', input, [input]),
  listDreams: () => call<DreamDTO[]>('listDreams', 'dream/list'),
  paintDream: (hint?: string) => call<DreamDTO>('paintDream', 'dream/paint', { hint }, [hint]),
  quickSearch: (input: {
    query: string;
    primaryMode?: 'zhihu' | 'local';
    sourceApp?: string;
    captureMethod?: SelectionSourceKind;
    skipRecord?: boolean;
    zhihuCount?: number;
  }) => call<QuickSearchResultDTO>('quickSearch', 'quicksearch/run', input, [input]),
  executeSelectionAction: (input: {
    query: string;
    action: SelectionActionKind;
    sourceApp?: string;
    captureMethod?: SelectionSourceKind;
    note?: string;
  }) => call<{ ok: boolean; record?: SelectionRecordDTO; searchResult?: QuickSearchResultDTO; message?: string }>(
    'executeSelectionAction',
    'quicksearch/action',
    input,
    [input],
  ),
  getQuickSearchSnapshot: (filter?: { query?: string; action?: SelectionActionKind; pinnedOnly?: boolean; limit?: number }) =>
    call<QuickSearchSnapshotDTO>('getQuickSearchSnapshot', 'quicksearch/snapshot', filter ?? {}, [filter]),
  updateQuickSearchSettings: (patch: Partial<QuickSearchSettingsDTO>) =>
    call<QuickSearchSettingsDTO>('updateQuickSearchSettings', 'quicksearch/settings', patch, [patch]),
  updateSelectionRecord: (id: number, patch: Partial<Pick<SelectionRecordDTO, 'note' | 'pinned'>>) =>
    call<SelectionRecordDTO | null>('updateSelectionRecord', 'quicksearch/record/update', { id, patch }, [id, patch]),
  removeSelectionRecord: (id: number) =>
    call<boolean>('removeSelectionRecord', 'quicksearch/record/remove', { id }, [id]),
  clearSelectionRecords: () => call<void>('clearSelectionRecords', 'quicksearch/record/clear', {}),
  addToBasket: (input: { query: string; sourceApp?: string; note?: string; tags?: string[]; backgroundZhihu?: boolean }) =>
    call<BasketItemDTO>('addToBasket', 'quicksearch/basket/add', input, [input]),
  updateBasketItem: (id: number, patch: { note?: string; tags?: string[] }) =>
    call<BasketItemDTO | null>('updateBasketItem', 'quicksearch/basket/update', { id, patch }, [id, patch]),
  removeBasketItem: (id: number) => call<boolean>('removeBasketItem', 'quicksearch/basket/remove', { id }, [id]),
  clearBasket: () => call<void>('clearBasket', 'quicksearch/basket/clear', {}),
  prepareBasketDraftComments: (ids?: number[]) =>
    call<Array<{ id: string; author: string; text: string; likes: number }>>(
      'prepareBasketDraftComments',
      'quicksearch/basket/draft-comments',
      { ids },
      [ids],
    ),
  summarizeZhihuHits: (input: { query: string; hits: ZhihuQuickHitDTO[] }) =>
    call<ZhihuDigestDTO>('summarizeZhihuHits', 'quicksearch/digest', input, [input]),
  runSelectionMacro: (input: { macroId: string; query: string; sourceApp?: string; captureMethod?: SelectionSourceKind }) =>
    call<SelectionMacroRunResultDTO>('runSelectionMacro', 'quicksearch/macro/run', input, [input]),
  reindexLocalVault: () => call<LocalVaultStatusDTO>('reindexLocalVault', 'quicksearch/vault/reindex', {}),
  pickVaultFolder: (): Promise<{ canceled: boolean; path?: string }> =>
    isElectron()
      ? call<{ canceled: boolean; path?: string }>('pickVaultFolder', '', undefined, [])
      : Promise.resolve({ canceled: true }),
  openVaultFile: (filePath: string, lineNumber?: number) =>
    isElectron()
      ? call<{ ok: boolean; error?: string }>('openVaultFile', '', undefined, [filePath, lineNumber])
      : Promise.resolve({ ok: false, error: '仅桌面端支持直接跳编辑器打开文件' }),
  submitQuickCapture: (input: QuickCaptureInputDTO) =>
    call<QuickCaptureResultDTO>('submitQuickCapture', 'quickcapture/submit', input, [input]),
  openQuickCaptureOverlay: () => windowAction('openQuickCaptureOverlay'),
  openSelectionPill: (seedText?: string) => windowAction('openSelectionPill', seedText),
  openSelectionPillAtRect: (payload: { text: string; clientRect?: { x: number; y: number; width: number; height: number } }) =>
    windowAction('openSelectionPillAtRect', payload),
  exportMarkdownArchive: (outputDir?: string) =>
    call<MarkdownExportResultDTO>('exportMarkdownArchive', 'export/markdown', { outputDir }, [outputDir]),
  getActivityHeatmap: (query: ActivityHeatmapQueryDTO = {}) =>
    call<ActivityHeatmapSnapshotDTO>('getActivityHeatmap', 'telemetry/heatmap', query, [query]),
  revealInFolder: (targetPath: string) =>
    isElectron()
      ? call<void>('revealInFolder', '', undefined, [targetPath])
      : Promise.resolve(),
  openExternalUrl: async (url: string) => {
    if (!/^https?:\/\//i.test(url)) return;
    if (isElectron()) {
      await call<void>('openExternalUrl', '', undefined, [url]);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },
  setHit: (over: boolean) => windowAction('setHit', over),
  setPetFocusable: (on: boolean) => windowAction('setPetFocusable', on),
  resetPetPosition: () => windowAction('resetPetPosition'),
  handoffToStudio: (payload: StudioHandoffDTO) => windowAction('handoffToStudio', payload),
  dragStart: (point: Point) => windowAction('dragStart', point),
  dragMove: (point: Point) => windowAction('dragMove', point),
  dragEnd: () => windowAction('dragEnd'),
  petMenu: () => windowAction('petMenu'),
  petClick: () => windowAction('petClick'),
  closeChat: () => windowAction('closeChat'),
  minimizeStudio: () => windowAction('minimizeStudio'),
  toggleMaximizeStudio: async (): Promise<boolean> => isElectron() ? call<boolean>('toggleMaximizeStudio', '') : false,
  isStudioMaximized: async (): Promise<boolean> => isElectron() ? call<boolean>('isStudioMaximized', '') : false,
  onStudioMaximized: (cb: (maximized: boolean) => void) => subscribe('onStudioMaximized', cb),
  setUiTheme: (theme: 'light' | 'dark') => windowAction('setUiTheme', theme),
  onUiTheme: (cb: (theme: 'light' | 'dark') => void) => subscribe('onUiTheme', cb),
  togglePetSleep: () => windowAction('togglePetSleep'),
  quitApp: () => windowAction('quitApp'),
  onSpriteState: (cb: (state: string) => void) => subscribe('onSpriteState', cb),
  onSay: (cb: (text: string) => void) => subscribe('onSay', cb),
  onRichBubble: (cb: (payload: PetBubbleDTO) => void) => {
    const offSse = subscribe('onRichBubble', cb);
    if (isElectron()) return offSse;
    localRichBubbleListeners.add(cb);
    return () => {
      offSse();
      localRichBubbleListeners.delete(cb);
    };
  },
  onCursorSignal: (cb: (signal: CursorSignalDTO) => void) => subscribe('onCursorSignal', cb),
  onStudioHandoff: (cb: (payload: StudioHandoffDTO) => void) => subscribe('onStudioHandoff', cb),
  onSkinChange: (cb: (skin: SkinId) => void) => subscribe('onSkinChange', cb),
  onTurnProgress: (cb: (event: TurnProgressEventDTO) => void) => subscribe('onTurnProgress', cb),
  getDesktopCallState: () => isElectron()
    ? call<DesktopCallStateDTO | null>('getDesktopCallState', '')
    : Promise.resolve(null),
  dismissDesktopCall: () => windowAction('dismissDesktopCall'),
  openStudioChatFromCall: () => windowAction('openStudioChatFromCall'),
  onDesktopCallState: (cb: (state: DesktopCallStateDTO) => void) => subscribe('onDesktopCallState', cb),
  onDesktopCallClose: (cb: () => void) => subscribe('onDesktopCallClose', () => cb()),
  onPetCallZoom: (cb: (active: boolean) => void) => subscribe('onPetCallZoom', cb),
  onVoiceTranscript: (cb: (event: VoiceTranscript) => void) =>
    isElectron() || isBrowserDesktopMode() ? subscribe('onVoiceTranscript', cb) : webVoice.subscribeTranscript(cb),
  onAppEvent: (cb: (event: AppEvent) => void) => {
    const unsubscribe = subscribe('onAppEvent', cb);
    if (isElectron() || isBrowserDesktopMode()) return unsubscribe;
    const unsubscribeVoice = webVoice.subscribeAppEvent(cb);
    return () => {
      unsubscribe();
      unsubscribeVoice();
    };
  },
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function fileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败。'));
    reader.readAsDataURL(file);
  });
}

export async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}

const petUpdateChannel = 'kanshan-pet-updates';
type PetUpdate = { skin: SkinId } | { state: 'eat'; reply: string };

export function publishPetUpdate(update: PetUpdate): void {
  if (isElectron() || typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(petUpdateChannel);
  channel.postMessage(update);
  channel.close();
}

export function listenForPetUpdates(listener: (update: PetUpdate) => void): Unsubscribe {
  if (isElectron() || typeof BroadcastChannel === 'undefined') return noop;
  const channel = new BroadcastChannel(petUpdateChannel);
  channel.onmessage = (event: MessageEvent<PetUpdate>) => listener(event.data);
  return () => channel.close();
}
