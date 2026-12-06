import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CloudMoon,
  Command,
  Compass,
  Fish,
  Headphones,
  Maximize2,
  MessageCircle,
  Minimize2,
  Minus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  PhoneCall,
  Plug,
  Power,
  Radio,
  Search,
  Shapes,
  Sparkles,
  Speaker,
  Square,
  Sun,
  Telescope,
  TrendingUp,
  Wallpaper,
  X,
  Zap,
} from 'lucide-react';
import { DEMO_CALL_DRAFT_ID } from '../../core/offline/demoCall';
import type { AppStatusDTO, FocusSnapshotDTO, PetBubbleDTO } from '../../shared/apiTypes';
import { api, assetUrl, errorMessage, isBrowserDesktopMode, isElectron, isOfflineWebDemo, publishPetUpdate, resetOfflineDemoState, type VoiceTranscript } from '../lib/api';
import { CALL_SIDEBAR_DEFAULT_WIDTH, clampCallSidebarWidth } from '../lib/callPresentation';
import { playCallCue, primeCallAudio, startGentleRingtoneLoop } from '../lib/ringtone';
import { FeatureGuideModal, type GuideFeature } from '../components/FeatureGuideModal';
import { WebCallSidebar } from '../components/WebCallSidebar';
import { AgentView } from './AgentView';
import { ChatView } from './ChatView';
import { DraftView, type DraftSeed } from './DraftView';
import { DreamView } from './DreamView';
import { IdeasView } from './IdeasView';
import { JournalView } from './JournalView';
import { MemoryView } from './MemoryView';
import { QuickSearchView, type QuickSearchHandoff } from './QuickSearchView';
import { StockView } from './StockView';
import { ZhihuView } from './ZhihuView';

export type StudioTab = 'ideas' | 'chat' | 'quicksearch' | 'draft' | 'zhihu' | 'memory' | 'journal' | 'dream' | 'stock' | 'agent';

type Tab = StudioTab;

interface SpaceMeta {
  id: Tab;
  label: string;
  desc: string;
  icon: typeof Sparkles;
  section: 'core' | 'extension';
}

const ALL_SPACES: SpaceMeta[] = [
  { id: 'ideas', label: '今日主场', desc: '知乎能力、学习闭环与情感陪伴总览', icon: Sparkles, section: 'core' },
  { id: 'zhihu', label: '知乎能力台', desc: '搜索、直答、热榜缺口、待答、收藏与评论来信', icon: Telescope, section: 'core' },
  { id: 'quicksearch', label: '划词学习', desc: '知乎高赞 × 本地笔记双源快搜与采料篮', icon: Search, section: 'core' },
  { id: 'draft', label: '边聊边写', desc: '观点卡、5 问口述、分节起草与 [cX] 引用审校', icon: PenLine, section: 'core' },
  { id: 'chat', label: '对话与通话', desc: '文字、多模态与实时语音共用同一记忆', icon: MessageCircle, section: 'core' },
  { id: 'memory', label: '情感陪伴', desc: '纸条墙、刘看山日记、约定与闭嘴边界', icon: BookOpen, section: 'core' },
  { id: 'journal', label: '手帐导出', desc: '纸纹排版与导出高清 PNG 分享卡', icon: Wallpaper, section: 'extension' },
  { id: 'dream', label: '梦境画廊', desc: 'Skill 扩展：超现实梦境画作', icon: CloudMoon, section: 'extension' },
  { id: 'stock', label: '持仓复盘', desc: 'Skill 扩展：情绪降温与 FIFO 复盘账本', icon: TrendingUp, section: 'extension' },
  { id: 'agent', label: '引擎室', desc: 'L1 技能、L2 MCP、专注感知与活动热力图', icon: Plug, section: 'extension' },
];

const THEME_STORAGE_KEY = 'kanshan:theme';
const RAIL_STORAGE_KEY = 'kanshan:rail-collapsed';
const CALL_SIDEBAR_WIDTH_KEY = 'kanshan:call-sidebar-width';
const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);
const commandShortcut = isMac ? '⌘K' : 'Ctrl+K';

const liveStates: Record<string, string> = {
  idle: '语音待机',
  connecting: '正在连线',
  listening: '正在聆听',
  speaking: '看山说话中',
  error: '语音异常',
};

const focusLabels: Record<string, string> = {
  focus: '专注静音中',
  normal: '正常陪伴',
  distracted: '有点走神',
  away: '暂时离开',
  dnd: '勿扰静音',
};

interface ActivityItem {
  id: number;
  text: string;
  ts: number;
}

function readStoredTheme(): 'light' | 'dark' {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // ignore
  }
  return isBrowserDesktopMode() && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStoredCallSidebarWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(CALL_SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw > 0) {
      return clampCallSidebarWidth(raw, typeof window !== 'undefined' ? window.innerWidth : undefined);
    }
  } catch {
    // ignore
  }
  return CALL_SIDEBAR_DEFAULT_WIDTH;
}

const clockFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

export interface StudioDesktopWindow {
  visible: boolean;
  maximized: boolean;
  forceExtensionsOpen?: boolean;
  onMinimize: () => void;
  onRestore: () => void;
  onMaximize: () => void;
  onClose: () => void;
  onGuideAction: (feature: GuideFeature) => void;
  onJumpRealExperience?: () => void;
  onTabChange?: (tab: StudioTab) => void;
  onCallToolTriggered?: () => void;
  callHost: HTMLElement | null;
  callRestoreRequest: number;
  navigation?: { tab: StudioTab; handoff?: QuickSearchHandoff; prompt?: string; focusDraftId?: string };
}

export function StudioApp({ desktop }: { desktop?: StudioDesktopWindow } = {}) {
  const embedded = Boolean(desktop);
  const visible = desktop?.visible ?? true;
  const navigation = desktop?.navigation;
  const callRestoreRequest = desktop?.callRestoreRequest;
  const [guideOpen, setGuideOpen] = useState(false);

  const [tab, setTab] = useState<Tab>('ideas');
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set(['ideas', 'chat']));
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(RAIL_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [theme, setTheme] = useState<'light' | 'dark'>(readStoredTheme);
  const [maximized, setMaximized] = useState(false);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');

  const [status, setStatus] = useState<AppStatusDTO>();
  const [focus, setFocus] = useState<FocusSnapshotDTO>();
  const [seed, setSeed] = useState<DraftSeed>();
  const [focusDraft, setFocusDraft] = useState<{ id: number; draftId: string }>();
  const [queuedPrompt, setQueuedPrompt] = useState<{ id: number; text: string }>();
  const [quickSearchHandoff, setQuickSearchHandoff] = useState<QuickSearchHandoff>();
  const [stockTabRequest, setStockTabRequest] = useState<{
    id: number;
    tab: 'overview' | 'positions' | 'trade' | 'review';
  }>();
  const [pending, setPending] = useState(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const [notice, setNotice] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [activities, setActivities] = useState<ActivityItem[]>(() => [
    { id: 1, text: '刘看山已就位，等待你的第一句话', ts: Date.now() },
  ]);
  const [webBubble, setWebBubble] = useState<PetBubbleDTO | null>(null);
  const [webSprite, setWebSprite] = useState<string>('idle');
  const [webCallInvite, setWebCallInvite] = useState<{ bubble: PetBubbleDTO; seq: number } | null>(null);
  const [webCallPanelDismissed, setWebCallPanelDismissed] = useState(false);
  const [webCallSeq, setWebCallSeq] = useState(0);
  const [webCallSidebarWidth, setWebCallSidebarWidth] = useState<number>(readStoredCallSidebarWidth);
  const [webCallSidebarResizing, setWebCallSidebarResizing] = useState(false);
  const [webCallStartedAt, setWebCallStartedAt] = useState<number | null>(null);
  const [webMicMuted, setWebMicMuted] = useState(false);
  const [webCallTranscripts, setWebCallTranscripts] = useState<VoiceTranscript[]>([]);
  const [webCallTools, setWebCallTools] = useState<Array<{ name: string; ok: boolean }>>([]);
  const [webCallReplyPending, setWebCallReplyPending] = useState(false);
  const webBubbleTimer = useRef<number | undefined>(undefined);
  const webCallTimer = useRef<number | undefined>(undefined);
  const stopWebRingtone = useRef<(() => void) | null>(null);
  const lastWebCallInviteId = useRef<string | null>(null);
  const prevVoiceLiveRef = useRef(false);

  const statusRevision = useRef(0);
  const focusRevision = useRef(0);
  const toolbarBusy = useRef(false);
  const main = useRef<HTMLElement>(null);
  const statusPopoverRef = useRef<HTMLDivElement>(null);
  const cmdDialogRef = useRef<HTMLDialogElement>(null);
  const cmdInputRef = useRef<HTMLInputElement>(null);
  const nextActivityId = useRef(2);

  function pushActivity(text: string) {
    setActivities((prev) => [{ id: nextActivityId.current++, text, ts: Date.now() }, ...prev].slice(0, 12));
  }

  function presentWebCallInvite(bubble: PetBubbleDTO) {
    if (lastWebCallInviteId.current === bubble.id) return;
    lastWebCallInviteId.current = bubble.id;
    window.clearTimeout(webCallTimer.current);
    stopWebRingtone.current?.();
    stopWebRingtone.current = null;
    setWebCallPanelDismissed(false);
    setWebCallSeq((s) => {
      const next = s + 1;
      setWebCallInvite({ bubble, seq: next });
      return next;
    });
    if (bubble.callMeta?.ringtone !== false) {
      stopWebRingtone.current = startGentleRingtoneLoop({
        scene: bubble.callMeta?.scene,
        maxRings: 5,
      });
    }
    const ttl = bubble.ttlMs ?? 30_000;
    webCallTimer.current = window.setTimeout(() => {
      stopWebRingtone.current?.();
      stopWebRingtone.current = null;
      setWebCallInvite((prev) => {
        if (prev?.bubble.id !== bubble.id) return prev;
        void api.handleBubbleAction({ bubbleId: bubble.id, actionId: 'call:missed' }).catch(() => {});
        return null;
      });
    }, ttl);
  }

  useEffect(() => {
    primeCallAudio();
    document.documentElement.dataset.theme = theme;
    if (isElectron()) api.setUiTheme(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    if (!isElectron()) return;
    let useInitialState = true;
    const unsubscribe = api.onStudioMaximized((value) => {
      useInitialState = false;
      setMaximized(value);
    });
    void api.isStudioMaximized().then((value) => {
      if (useInitialState) setMaximized(value);
    });
    return () => {
      useInitialState = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(RAIL_STORAGE_KEY, railCollapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [railCollapsed]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CALL_SIDEBAR_WIDTH_KEY, String(webCallSidebarWidth));
    } catch {
      // ignore
    }
  }, [webCallSidebarWidth]);

  useEffect(() => {
    if (isElectron()) return;
    const onResize = () => {
      setWebCallSidebarWidth((cur) => clampCallSidebarWidth(cur, window.innerWidth));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  async function refreshStatus() {
    const revision = ++statusRevision.current;
    try {
      const data = await api.getStatus();
      if (revision !== statusRevision.current) return;
      setStatus(data);
      setConnectionError('');
    } catch (error) {
      if (revision === statusRevision.current) setConnectionError(errorMessage(error));
    }
  }

  async function refreshFocus() {
    const revision = ++focusRevision.current;
    try {
      const snapshot = await api.getFocusSnapshot();
      if (revision === focusRevision.current) setFocus(snapshot);
    } catch {
      // Focus support optional in web mode
    }
  }

  useEffect(() => {
    void refreshStatus();
    void refreshFocus();
    const timer = window.setInterval(() => {
      if (!toolbarBusy.current) {
        void refreshStatus();
        void refreshFocus();
      }
    }, 3000);
    const offEvent = api.onAppEvent((ev) => {
      if (!toolbarBusy.current) {
        void refreshStatus();
        void refreshFocus();
      }
      if (typeof ev === 'string') {
        if (ev === 'turn:done') pushActivity('完成了一轮对话回复');
        else if (ev.startsWith('draft:')) pushActivity('更新了写作草稿');
        else if (ev === 'quicksearch:updated') pushActivity('记录了一条划词快搜轨迹');
        else if (ev === 'diary:updated') pushActivity('更新了今日日记与漫画');
        else if (ev === 'focus:changed') pushActivity('桌面专注状态发生变化');
      }
    });
    const offSkin = api.onSkinChange((skin) => {
      statusRevision.current++;
      setStatus((current) => (current ? { ...current, skin } : current));
    });
    const offHandoff = api.onStudioHandoff((payload) => {
      if (payload.target === 'quicksearch') {
        setQuickSearchHandoff({
          id: Date.now(),
          query: payload.text ?? '',
          mode: payload.quickSearchMode ?? 'zhihu',
          result: payload.quickSearchResult,
          sourceApp: payload.sourceApp,
        });
        if (payload.text?.trim()) {
          pushActivity(`划词知乎快搜「${payload.text.trim().slice(0, 14)}」`);
        }
        select('quicksearch');
        return;
      }
      if (payload.target === 'stock') {
        const sub = payload.stockSubTab ?? 'overview';
        setStockTabRequest({ id: Date.now(), tab: sub });
        pushActivity(
          sub === 'review' ? '从桌宠进入收盘复盘' : sub === 'trade' ? '从桌宠查看交易计划' : '从桌宠打开持仓总览',
        );
        select('stock');
        return;
      }
      const trimmed = payload.text?.trim();
      if (!trimmed) {
        if (payload.target === 'chat') select('chat');
        return;
      }
      if (payload.target === 'draft') {
        pushActivity('从桌宠接过了一段摘录，转入草稿台');
        openDraft({
          title: trimmed.split(/\r?\n/)[0].slice(0, 26) || '来自桌宠的一段文字',
          comments: [
            {
              id: `drop-${Date.now()}`,
              author: '摘录素材',
              text: trimmed,
              likes: 0,
            },
          ],
          sourceNote: payload.sourceNote ?? '来自桌宠拖入的文字',
        });
      } else {
        pushActivity('从桌宠接过了一段话，转入对话');
        quickChat(trimmed);
      }
    });
    const showWebBubble = (bubble: PetBubbleDTO) => {
      if (bubble.kind === 'call-invite') {
        presentWebCallInvite(bubble);
        return;
      }
      window.clearTimeout(webBubbleTimer.current);
      setWebBubble(bubble);
      const ttl = bubble.ttlMs ?? (bubble.actions?.length ? 90_000 : 8_000);
      webBubbleTimer.current = window.setTimeout(() => {
        setWebBubble((prev) => (prev?.id === bubble.id ? null : prev));
      }, ttl);
    };
    if (!embedded && isOfflineWebDemo()) {
      showWebBubble({
        id: 'offline-welcome',
        kind: 'speech',
        text: '刘看山在桌角。点点看山打个招呼，或点顶部「通话」听一通边聊边写来电。',
        ttlMs: 8_000,
      });
    }
    const offRich = !isElectron() && !embedded ? api.onRichBubble((b) => showWebBubble(b)) : () => {};
    const offSay = !isElectron() && !embedded
      ? api.onSay((text) => showWebBubble({ id: `say-${Date.now()}`, kind: 'speech', text, ttlMs: 8_000 }))
      : () => {};
    const offSprite = !isElectron() && !embedded ? api.onSpriteState((s) => setWebSprite(s)) : () => {};
    const offWebTranscript = !isElectron()
      ? api.onVoiceTranscript((ev) => {
          if (!ev.text.trim()) return;
          setWebCallTranscripts((prev) => {
            if (!ev.final && prev.length > 0 && prev[prev.length - 1].role === ev.role && !prev[prev.length - 1].final) {
              const next = [...prev];
              next[next.length - 1] = { ...ev, text: next[next.length - 1].text + ev.text };
              return next;
            }
            return [...prev, ev].slice(-12);
          });
        })
      : () => {};
    return () => {
      ++statusRevision.current;
      ++focusRevision.current;
      clearInterval(timer);
      window.clearTimeout(webBubbleTimer.current);
      window.clearTimeout(webCallTimer.current);
      stopWebRingtone.current?.();
      stopWebRingtone.current = null;
      offEvent();
      offSkin();
      offHandoff();
      offRich();
      offSay();
      offSprite();
      offWebTranscript();
    };
  }, []);

  // 点击外部或 Esc 关闭 Layer 2 状态弹层
  useEffect(() => {
    if (!statusOpen) return;
    const onPointer = (e: PointerEvent) => {
      if (!statusPopoverRef.current?.contains(e.target as Node)) setStatusOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStatusOpen(false);
    };
    window.addEventListener('pointerdown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [statusOpen]);

  useEffect(() => {
    if (!navigation) return;
    if (navigation.handoff) setQuickSearchHandoff(navigation.handoff);
    if (navigation.focusDraftId) setFocusDraft({ id: Date.now(), draftId: navigation.focusDraftId });
    if (navigation.prompt) quickChat(navigation.prompt);
    else select(navigation.tab);
  }, [navigation]);

  useEffect(() => {
    if (callRestoreRequest) setWebCallPanelDismissed(false);
  }, [callRestoreRequest]);

  // 全局 Cmd/Ctrl + K 呼出 Muse 命令面板
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openCommandPalette();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible]);

  function tryFeature(feature: GuideFeature) {
    if (desktop) {
      desktop.onGuideAction(feature);
      return;
    }
    if (feature === 'pet') {
      if (isElectron()) api.closeChat();
      else select('ideas');
      return;
    }
    if (feature === 'call' || feature === 'call-trigger' || feature === 'call-accept') {
      void change(async () => {
        const res = await api.triggerCompanionCall('checkin');
        if (!isElectron() && !embedded && res.bubble?.kind === 'call-invite') {
          presentWebCallInvite(res.bubble);
        }
      }, '触发了刘看山的主动来电');
      return;
    }
    const tabMap: Partial<Record<GuideFeature, StudioTab>> = {
      'call-zhihu': 'zhihu',
      'sync-focus': 'chat',
      'nav-memory': 'memory',
      'nav-stock': 'stock',
      'nav-journal': 'journal',
      'desk-reader': 'quicksearch',
      selection: 'quicksearch',
    };
    select(tabMap[feature] ?? (feature as StudioTab));
  }

  function openCommandPalette() {
    setCmdQuery('');
    setStatusOpen(false);
    cmdDialogRef.current?.showModal();
    window.setTimeout(() => cmdInputRef.current?.focus(), 30);
  }

  function closeCommandPalette() {
    cmdDialogRef.current?.close();
  }

  async function change(action: () => Promise<unknown>, activityLabel?: string) {
    if (toolbarBusy.current) return;
    toolbarBusy.current = true;
    setPending(true);
    setNotice('');
    ++statusRevision.current;
    ++focusRevision.current;
    try {
      await action();
      await refreshStatus();
      if (activityLabel) pushActivity(activityLabel);
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      toolbarBusy.current = false;
      setPending(false);
    }
  }

  function select(next: Tab) {
    setTab(next);
    setVisited((current) => (current.has(next) ? current : new Set(current).add(next)));
    if (ALL_SPACES.some((s) => s.id === next && s.section === 'extension')) {
      setExtensionsOpen(true);
    }
    desktop?.onTabChange?.(next);
    main.current?.scrollTo(0, 0);
  }

  function toggleStudioVoice(fromIdeas = false) {
    if (toolbarBusy.current) return;
    if (!voiceLive) {
      if (isElectron()) {
        select('chat');
      } else {
        setWebCallPanelDismissed(false);
        setWebCallSeq((s) => s + 1);
        if (isBrowserDesktopMode() || status?.llmModel === '纯离线演示引擎') {
          setFocusDraft({ id: Date.now(), draftId: DEMO_CALL_DRAFT_ID });
          select('draft');
        }
      }
      setVoiceStarting(true);
    }
    playCallCue(voiceLive ? 'hangup' : 'connected');
    const activity = voiceLive ? '挂断了实时语音' : fromIdeas ? '从今日主场发起了语音通话' : '接通了实时语音';
    void change(api.toggleVoice, activity).finally(() => setVoiceStarting(false));
  }

  function openDraft(nextSeed: DraftSeed) {
    setSeed(nextSeed);
    select('draft');
  }

  function quickChat(prompt: string) {
    setQueuedPrompt({ id: Date.now(), text: prompt });
    select('chat');
  }

  function setDnd(on: boolean) {
    void change(
      async () => setFocus(await api.setManualDnd(on)),
      on ? '开启了手动勿扰静音' : '恢复了正常陪伴',
    );
  }

  function quickFeedFromPalette() {
    closeCommandPalette();
    void change(async () => {
      const log = await api.feedPet('新鲜北冰洋鳕鱼');
      publishPetUpdate({ state: 'eat', reply: log.reply });
    }, '喂了刘看山一条北冰洋鳕鱼');
  }

  async function onWebBubbleAction(actionId: string, overrideBubble?: PetBubbleDTO) {
    const current = overrideBubble ?? webBubble;
    if (!current) return;
    if (overrideBubble) {
      window.clearTimeout(webCallTimer.current);
      stopWebRingtone.current?.();
      stopWebRingtone.current = null;
      setWebCallInvite(null);
    } else {
      window.clearTimeout(webBubbleTimer.current);
      setWebBubble(null);
    }
    try {
      const res = await api.handleBubbleAction({
        bubbleId: current.id,
        actionId,
        memoryId: current.memoryId,
        promptText: current.promptText,
      });
      if (res.startVoiceCall) {
        playCallCue('connected');
        setWebCallPanelDismissed(false);
        setWebCallSeq((s) => s + 1);
        if (res.callBriefId !== 'stock-comfort') {
          if (desktop && !visible) desktop.onRestore();
          setFocusDraft({ id: Date.now(), draftId: DEMO_CALL_DRAFT_ID });
          select('draft');
        }
        pushActivity('接听了刘看山的主动语音来电');
        setVoiceStarting(true);
        try {
          await api.startVoiceCall(res.callBriefId);
          await refreshStatus();
        } finally {
          setVoiceStarting(false);
        }
        return;
      }
      if (res.openedStudio) {
        select('chat');
        return;
      }
      if (res.reply) {
        setWebBubble({ id: `reply-${Date.now()}`, kind: 'speech', text: res.reply, ttlMs: 6_000 });
        webBubbleTimer.current = window.setTimeout(() => setWebBubble(null), 6_000);
      }
    } catch (err) {
      setNotice(errorMessage(err));
    }
  }

  function dismissWebCallInvite() {
    if (!webCallInvite) return;
    const closing = webCallInvite.bubble;
    window.clearTimeout(webCallTimer.current);
    stopWebRingtone.current?.();
    stopWebRingtone.current = null;
    setWebCallInvite(null);
    void api.handleBubbleAction({ bubbleId: closing.id, actionId: 'call:missed' }).catch(() => {});
  }

  async function toggleWebSidebarMic() {
    const next = !webMicMuted;
    setWebMicMuted(next);
    try {
      await api.setVoiceMicMuted(next);
    } catch (err) {
      setWebMicMuted(!next);
      setNotice(errorMessage(err));
    }
  }

  async function onWebPetPoke() {
    try {
      const res = await api.pokePet();
      setWebSprite(res.state);
      setWebBubble({ id: `poke-${Date.now()}`, kind: 'speech', text: res.reply, ttlMs: 7_000 });
      window.clearTimeout(webBubbleTimer.current);
      webBubbleTimer.current = window.setTimeout(() => setWebBubble(null), 7_000);
    } catch {
      // ignore
    }
  }

  const webAvatarImg =
    webSprite === 'celebrate'
      ? 'anime/celebrating.png'
      : webSprite === 'eat'
        ? 'anime/eat.png'
        : webSprite === 'sleep' || webSprite === 'sleepy'
          ? 'anime/sleeping.png'
          : webSprite === 'think' || webSprite === 'remind'
            ? 'anime/thinking.png'
            : webSprite === 'focus' || webSprite === 'work'
              ? 'anime/working.png'
              : 'anime/idle.png';

  const voiceState = voiceStarting ? 'connecting' : status?.voiceState ?? 'idle';
  const voiceLive = ['connecting', 'listening', 'speaking', 'active', 'running'].includes(voiceState);
  const showWebCallSidebar = !isElectron() && (Boolean(webCallInvite) || (voiceLive && !webCallPanelDismissed));
  const audioMode = status?.audioMode ?? 'speaker';

  useEffect(() => {
    if (isElectron()) return;
    const wasLive = prevVoiceLiveRef.current;
    prevVoiceLiveRef.current = voiceLive;
    if (voiceLive && !wasLive) {
      setWebCallPanelDismissed(false);
      setWebCallStartedAt(Date.now());
      setWebMicMuted(api.getVoiceMicMuted());
    } else if (!voiceLive && wasLive) {
      setWebCallStartedAt(null);
      setWebMicMuted(false);
      setWebCallTranscripts([]);
      setWebCallTools([]);
      setWebCallPanelDismissed(false);
    }
  }, [voiceLive]);
  const skin = status?.skin ?? 'anime';
  const currentSpace = ALL_SPACES.find((s) => s.id === tab) ?? ALL_SPACES[0];

  const coreSpaces = ALL_SPACES.filter((s) => s.section === 'core');
  const extensionSpaces = ALL_SPACES.filter((s) => s.section === 'extension');

  const statusTone = connectionError
    ? 'error'
    : voiceLive
      ? 'live'
      : focus?.manualDnd || focus?.state === 'focus'
        ? 'dnd'
        : status?.llmReady
          ? 'online'
          : 'idle';

  const layer1StatusText = connectionError
    ? '连接中断'
    : voiceLive
      ? liveStates[voiceState] ?? '通话中'
      : focus?.manualDnd
        ? '勿扰静音'
        : focus?.state === 'focus'
          ? '专注不打扰'
          : status?.llmReady
            ? '刘看山在听'
            : status
              ? '离线陪伴'
              : '正在连接';

  const cmdMatches = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    return ALL_SPACES.filter(
      (s) => !q || s.label.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q) || s.id.includes(q),
    );
  }, [cmdQuery]);

  const panel = (id: Tab, content: ReactNode) =>
    visited.has(id) && (
      <div id={'panel-' + id} className="tab-panel" hidden={tab !== id}>
        {content}
      </div>
    );

  const renderSpaceRow = (item: SpaceMeta) => {
    const Icon = item.icon;
    return (
      <div key={item.id} className="muse-space-row">
        <button
          className="muse-nav-btn"
          data-tour={`nav-${item.id}`}
          aria-current={tab === item.id ? 'page' : undefined}
          aria-controls={visited.has(item.id) ? 'panel-' + item.id : undefined}
          title={item.label}
          onClick={() => select(item.id)}
        >
          <Icon />
          <span>{item.label}</span>
        </button>
      </div>
    );
  };

  const shellStyle = showWebCallSidebar && !embedded
    ? ({ '--call-sidebar-w': `${webCallSidebarWidth}px` } as CSSProperties)
    : undefined;

  useEffect(() => {
    if (desktop?.forceExtensionsOpen) {
      setExtensionsOpen(true);
      setRailCollapsed(false);
    }
  }, [desktop?.forceExtensionsOpen]);

  async function handleCallTurn(text: string) {
    if (webCallReplyPending) return;
    setWebCallReplyPending(true);
    try {
      const result = await api.sendCallTurn(text, 'checkin');
      if (result.toolCalls.length) {
        setWebCallTools((prev) => [...prev, ...result.toolCalls.map((t) => ({ name: t.name, ok: t.ok }))].slice(-6));
      }
      if (result.openTab) {
        if (desktop && !visible) desktop.onRestore();
        if (result.openTab === 'draft') {
          setFocusDraft({ id: Date.now(), draftId: DEMO_CALL_DRAFT_ID });
        }
        select(result.openTab);
      }
      desktop?.onCallToolTriggered?.();
      pushActivity(result.toolCalls.length ? `通话中调用了 ${result.toolCalls.map((t) => t.name).join('、')}` : '通话中与刘看山交流了一句');
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setWebCallReplyPending(false);
    }
  }

  const callSidebar = showWebCallSidebar ? (
    <WebCallSidebar
          incoming={webCallInvite}
          callSeq={webCallSeq}
          width={webCallSidebarWidth}
          resizing={webCallSidebarResizing}
          voiceLive={voiceLive}
          voiceState={voiceState}
          voiceBusy={pending}
          audioMode={audioMode}
          micMuted={webMicMuted}
          voiceSpeaker={status?.voiceSpeaker ?? ''}
          voicePresets={status?.voicePresets ?? []}
          startedAt={webCallStartedAt}
          transcripts={webCallTranscripts}
          callTools={webCallTools}
          callReplyPending={webCallReplyPending}
          demoAudioMode={isBrowserDesktopMode()}
          onSendCallTurn={isBrowserDesktopMode() ? (line) => void handleCallTurn(line) : undefined}
          onJumpRealExperience={desktop?.onJumpRealExperience}
          onChatTab={tab === 'chat'}
          onWidthChange={setWebCallSidebarWidth}
          onResizeStateChange={setWebCallSidebarResizing}
          onResetWidth={() => setWebCallSidebarWidth(clampCallSidebarWidth(CALL_SIDEBAR_DEFAULT_WIDTH, window.innerWidth))}
          onIncomingAction={(actionId) => void onWebBubbleAction(actionId, webCallInvite?.bubble)}
          onDismissIncoming={dismissWebCallInvite}
          onCollapseActive={() => setWebCallPanelDismissed(true)}
          onToggleMic={() => void toggleWebSidebarMic()}
          onToggleAudioMode={() =>
            void change(
              () => api.setAudioMode(audioMode === 'speaker' ? 'headset' : 'speaker'),
              audioMode === 'speaker' ? '切换到耳机真打断模式' : '切换到外放防自激模式',
            )
          }
          onInterrupt={() => void change(api.interruptVoice, '打断了当前语音播报')}
          onHangup={() => toggleStudioVoice()}
          onChangeSpeaker={(voiceId) => {
            const picked = status?.voicePresets?.find((preset) => preset.id === voiceId);
            void change(async () => {
              await api.setVoiceSpeaker(voiceId);
            }, `切换通话音色为 ${picked?.label ?? voiceId}`);
          }}
          onOpenChatTab={() => { if (desktop && !visible) desktop.onRestore(); select('chat'); }}
        />
  ) : null;

  return (
    <div
      className={
        'muse-shell'
        + (railCollapsed ? ' rail-collapsed' : '')
        + (showWebCallSidebar && !embedded ? ' with-call-sidebar' : '')
        + (webCallSidebarResizing ? ' resizing-call-sidebar' : '')
      }
      style={shellStyle}
    >
      {/* 左侧 Muse 固定结构轨：伙伴身份 + 核心入口 + 可自定义固定的 Spaces + 引擎室 */}
      <aside className="muse-sidebar" aria-label="空间导航">
        <button
          type="button"
          className="muse-companion-card"
          onClick={() => select('ideas')}
          title="回到今日 Ideas"
        >
          <div className="muse-avatar-badge">
            <img
              src={assetUrl(voiceLive ? 'anime/calling.png' : focus?.manualDnd ? 'anime/working.png' : 'anime/idle.png')}
              alt=""
            />
            <span className={`muse-avatar-presence ${statusTone}`} />
          </div>
          <div className="muse-companion-meta">
            <strong>刘看山</strong>
            <small>{layer1StatusText}</small>
          </div>
        </button>

        <div className="muse-sidebar-scroll">
          <nav className="muse-nav-section" aria-label="核心主线">
            <div className="muse-nav-heading">
              <span>知乎 · 学习 · 陪伴</span>
            </div>
            {coreSpaces.map((item) => renderSpaceRow(item))}
          </nav>

          <nav className="muse-nav-section muse-ext-section" aria-label="扩展技能">
            <button
              type="button"
              className="muse-nav-collapse-btn"
              aria-expanded={extensionsOpen}
              onClick={() => setExtensionsOpen((open) => !open)}
            >
              <span>扩展技能 · Skill / MCP</span>
              <span className="muse-ext-meta">
                {!railCollapsed && <small>{extensionSpaces.length}</small>}
                {extensionsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {extensionsOpen && extensionSpaces.map((item) => renderSpaceRow(item))}
          </nav>
        </div>

        <div className="muse-sidebar-footer">
          <button
            type="button"
            className="muse-cmd-trigger"
            title={`快速跳转或发消息 (${commandShortcut})`}
            aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
            onClick={openCommandPalette}
          >
            <Command />
            <span>快速跳转</span>
            <kbd className="muse-kbd">{commandShortcut}</kbd>
          </button>
        </div>
      </aside>

      {/* 右侧主列：极简顶栏 + 主画布 */}
      <div className="muse-main-column">
        <header className="muse-topbar">
          <div className="muse-topbar-left">
            <button
              type="button"
              className="icon-button"
              aria-label={railCollapsed ? '展开侧栏' : '收起侧栏'}
              title={railCollapsed ? '展开侧栏' : '收起侧栏'}
              onClick={() => setRailCollapsed((v) => !v)}
            >
              {railCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
            </button>
            <div className="muse-crumb">
              <span>{currentSpace.label}</span>
              {status?.demoMode && <span className="muse-crumb-tag">演示模式</span>}
            </div>
          </div>

          <div className="muse-topbar-right" aria-label="工作室状态与语音">
            {/* Layer 1：安静的一眼态胶囊；点击展开 Layer 2 过程/设置/动态面板 */}
            <div className="muse-status-anchor" ref={statusPopoverRef}>
              <button
                type="button"
                className="muse-live-pill"
                aria-expanded={statusOpen}
                aria-haspopup="dialog"
                onClick={() => setStatusOpen((v) => !v)}
              >
                <span className={`status-dot ${statusTone}`} />
                <span>{layer1StatusText}</span>
                <ChevronDown />
              </button>

              {statusOpen && (
                <div className="muse-status-popover" role="dialog" aria-label="刘看山状态与近期动态">
                  <div className="muse-pop-section">
                    <div className="muse-pop-title">
                      <span>陪伴感知 · Layer 2</span>
                      <span className="tnum">{focus ? `${focus.score} / 100` : '未启用'}</span>
                    </div>
                    <div className="muse-focus-bar-wrap">
                      <div className="muse-focus-bar-head">
                        <strong>{focus ? focusLabels[focus.state] ?? '正常陪伴' : '桌面感知待机'}</strong>
                        <span className="muted" style={{ fontSize: '0.74rem' }}>
                          {focus?.shouldQuiet ? '当前保持安静' : '可自然回应'}
                        </span>
                      </div>
                      <div className="muse-focus-meter" aria-hidden="true">
                        <span style={{ transform: `scaleX(${Math.min(100, Math.max(4, focus?.score ?? 12)) / 100})` }} />
                      </div>
                    </div>
                  </div>

                  <div className="muse-pop-section">
                    <div className="muse-pop-title">
                      <span>快捷切换</span>
                    </div>
                    <div className="muse-pop-grid">
                      <button
                        type="button"
                        className="muse-toggle-tile"
                        aria-pressed={focus?.manualDnd ?? false}
                        disabled={pending || !focus}
                        onClick={() => setDnd(!focus?.manualDnd)}
                      >
                        <Moon />
                        <span>{focus?.manualDnd ? '已开启勿扰' : '手动勿扰'}</span>
                      </button>
                      <button
                        type="button"
                        className="muse-toggle-tile"
                        aria-pressed={audioMode === 'headset'}
                        disabled={pending || !status}
                        onClick={() =>
                          void change(
                            () => api.setAudioMode(audioMode === 'speaker' ? 'headset' : 'speaker'),
                            audioMode === 'speaker' ? '切换到耳机真打断模式' : '切换到外放防自激模式',
                          )
                        }
                      >
                        {audioMode === 'speaker' ? <Speaker /> : <Headphones />}
                        <span>{audioMode === 'speaker' ? '外放防自激' : '耳机真打断'}</span>
                      </button>
                      <button
                        type="button"
                        className="muse-toggle-tile"
                        aria-pressed={skin === 'pixel'}
                        disabled={pending || !status}
                        onClick={() =>
                          void change(async () => {
                            const next = skin === 'anime' ? 'pixel' : 'anime';
                            await api.setSkin(next);
                            setStatus((current) => (current ? { ...current, skin: next } : current));
                            publishPetUpdate({ skin: next });
                          }, skin === 'anime' ? '切换为像素刘看山' : '切换为二次元立绘')
                        }
                      >
                        <Shapes />
                        <span>{skin === 'anime' ? '二次元立绘' : '像素皮肤'}</span>
                      </button>
                      <button
                        type="button"
                        className="muse-toggle-tile"
                        aria-pressed={theme === 'dark'}
                        onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                      >
                        {theme === 'dark' ? <Sun /> : <Moon />}
                        <span>{theme === 'dark' ? '切回浅色' : '静谧深色'}</span>
                      </button>
                      <button
                        type="button"
                        className="muse-toggle-tile"
                        disabled={pending}
                        onClick={() => {
                          setStatusOpen(false);
                          void change(async () => {
                            const res = await api.triggerCompanionCall('auto');
                            if (!isElectron() && !embedded && res.bubble?.kind === 'call-invite') {
                              presentWebCallInvite(res.bubble);
                            }
                          }, '触发了一次刘看山语音来电');
                        }}
                      >
                        <PhoneCall />
                        <span>测试语音来电</span>
                      </button>
                      <button
                        type="button"
                        className="muse-toggle-tile"
                        aria-pressed={status?.demoMode ?? false}
                        disabled={pending || !status}
                        onClick={() => {
                          if (isBrowserDesktopMode()) {
                            resetOfflineDemoState();
                            setStatusOpen(false);
                            window.location.reload();
                            return;
                          }
                          void change(
                            () => api.setDemoMode(!status?.demoMode),
                            !status?.demoMode ? '开启了演示数据模式' : '切回真实账号数据源',
                          );
                        }}
                      >
                        <Radio />
                        <span>{isBrowserDesktopMode() ? '重置本地工作区' : status?.demoMode ? '演示数据已开' : '演示数据体验'}</span>
                      </button>
                    </div>
                    <label className="field" style={{ marginTop: 10 }}>
                      <span>通话音色</span>
                      <select
                        value={status?.voiceSpeaker ?? ''}
                        disabled={pending || !status?.voicePresets?.length}
                        aria-describedby={voiceLive ? 'muse-voice-speaker-hint' : undefined}
                        onChange={(event) => {
                          const nextVoice = event.currentTarget.value;
                          const picked = status?.voicePresets?.find((preset) => preset.id === nextVoice);
                          void change(async () => {
                            await api.setVoiceSpeaker(nextVoice);
                          }, `切换通话音色为 ${picked?.label ?? nextVoice}`);
                        }}
                      >
                        {!status?.voicePresets?.some((preset) => preset.id === status?.voiceSpeaker) && (
                          <option value={status?.voiceSpeaker ?? ''} disabled>
                            {status?.voiceSpeaker ? '自定义音色' : '未选择音色'}
                          </option>
                        )}
                        {(status?.voicePresets ?? []).map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label} · {preset.style}
                          </option>
                        ))}
                      </select>
                    </label>
                    {voiceLive && (
                      <small id="muse-voice-speaker-hint" className="muted" style={{ fontSize: '0.74rem' }}>
                        通话中切换将自动平滑重连生效。
                      </small>
                    )}
                  </div>

                  <div className="muse-pop-section">
                    <div className="muse-pop-title">
                      <span>最近动态 · Activity</span>
                    </div>
                    <ul className="muse-activity-list">
                      {activities.slice(0, 4).map((act) => (
                        <li key={act.id} className="muse-activity-item">
                          <span>{act.text}</span>
                          <time>{clockFmt.format(act.ts)}</time>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Layer 3 引擎室直达入口 */}
                  <div className="muse-pop-footer">
                    <span className="tnum">
                      活跃工具 {status ? `${status.activeToolCount} / ${status.maxTools}` : '—'}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        type="button"
                        className="button text-button"
                        onClick={() => {
                          setStatusOpen(false);
                          select('agent');
                        }}
                      >
                        进入引擎室 <ArrowRight />
                      </button>
                      {isElectron() && (
                        <button type="button" className="button text-button" onClick={api.quitApp}>
                          <Power /> 退出刘看山
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {!isElectron() && voiceLive && webCallPanelDismissed && (
              <button
                type="button"
                className="button ghost"
                style={{ minHeight: 32, padding: '0 10px', borderRadius: 999 }}
                onClick={() => {
                  setWebCallPanelDismissed(false);
                  setWebCallSeq((s) => s + 1);
                }}
              >
                <PhoneCall /> 展开通话栏
              </button>
            )}

            {tab !== 'chat' && voiceLive && (
              <button
                type="button"
                className="button ghost"
                style={{ minHeight: 32, padding: '0 10px', borderRadius: 999 }}
                disabled={pending}
                onClick={() => void change(api.interruptVoice, '打断了当前语音播报')}
              >
                <Square /> 打断
              </button>
            )}

            {tab !== 'chat' && (
              <button
                type="button"
                className={'muse-voice-btn' + (voiceLive ? ' live' : '')}
                aria-pressed={voiceLive}
                disabled={pending || (!status?.voiceReady && status?.llmModel !== '纯离线演示引擎')}
                title={status?.voiceReady ? '切换实时语音通话 (Alt+Shift+V)' : '实时语音未就绪'}
                onClick={() => toggleStudioVoice()}
              >
                <AudioLines />
                <span>{voiceLive ? liveStates[voiceState] ?? '通话中' : '通话'}</span>
              </button>
            )}

            {isElectron() && (
              <button
                type="button"
                className="icon-button"
                aria-label="极速闪念悬浮框"
                title="呼出极速闪念悬浮框 (Alt+N)"
                onClick={api.openQuickCaptureOverlay}
              >
                <Zap />
              </button>
            )}

            <button
              type="button"
              className="icon-button"
              aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
              title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun /> : <Moon />}
            </button>

            {(embedded || status?.llmModel === '纯离线演示引擎') && (
              <button type="button" className="button ghost feature-guide-trigger" onClick={() => setGuideOpen(true)}>
                <Compass size={16} /> 演示导览
              </button>
            )}

            {(isElectron() || desktop) && (
              <div className="window-buttons">
                <button type="button" className="icon-button" aria-label="最小化" title="最小化" onClick={desktop?.onMinimize ?? api.minimizeStudio}>
                  <Minus />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={(desktop?.maximized ?? maximized) ? '还原窗口' : '最大化窗口'}
                  title={maximized ? '还原窗口' : '最大化窗口'}
                  onClick={desktop?.onMaximize ?? (() => void api.toggleMaximizeStudio().then(setMaximized))}
                >
                  {(desktop?.maximized ?? maximized) ? <Minimize2 /> : <Maximize2 />}
                </button>
                <button
                  type="button"
                  className="icon-button window-close-btn"
                  aria-label="关闭到托盘"
                  title="关闭到托盘（刘看山桌宠保持常驻）"
                  onClick={desktop?.onClose ?? api.closeChat}
                >
                  <X />
                </button>
              </div>
            )}
          </div>
        </header>

        <main
          ref={main}
          className={'workspace' + (tab === 'chat' ? ' chat-workspace' : tab === 'ideas' ? ' ideas-workspace' : '')}
          onMouseUp={(event) => {
            if (!isElectron() || event.button !== 0) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest('input, textarea, select, button, [contenteditable="true"]')) return;
            window.setTimeout(() => {
              const sel = window.getSelection();
              const text = sel?.toString().trim() ?? '';
              if (!sel || sel.isCollapsed || text.length < 2 || !sel.rangeCount) return;
              const rect = sel.getRangeAt(0).getBoundingClientRect();
              if (rect.width < 4 || rect.height < 4) return;
              api.openSelectionPillAtRect({
                text,
                clientRect: {
                  x: Math.round(rect.left),
                  y: Math.round(rect.top),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                },
              });
            }, 35);
          }}
        >
          {(notice || connectionError) && (
            <div className="workspace-notice" role="alert">
              {notice || connectionError}
            </div>
          )}
          {panel(
            'ideas',
            <IdeasView
              status={status}
              focus={focus}
              onNavigate={(t) => select(t as Tab)}
              onOpenDraft={openDraft}
              onQuickChat={quickChat}
              onToggleVoice={() => {
                if (voiceLive) {
                  if (isElectron()) select('chat');
                  else {
                    setWebCallPanelDismissed(false);
                    setWebCallSeq((s) => s + 1);
                  }
                } else {
                  toggleStudioVoice(true);
                }
              }}
              onActivity={pushActivity}
            />,
          )}
          {panel(
            'chat',
            <ChatView
              active={visible && tab === 'chat'}
              offlineDemo={status?.llmModel === '纯离线演示引擎'}
              voiceLive={voiceLive}
              voiceState={voiceState}
              voiceReady={Boolean(status?.voiceReady || status?.llmModel === '纯离线演示引擎')}
              voiceBusy={pending}
              audioMode={audioMode}
              voiceSpeaker={status?.voiceSpeaker ?? ''}
              voicePresets={status?.voicePresets ?? []}
              externalCallSidebar={showWebCallSidebar}
              queuedPrompt={queuedPrompt}
              onOpenDraftTab={() => select('draft')}
              onToggleVoice={() => toggleStudioVoice()}
              onInterruptVoice={() => void change(api.interruptVoice, '打断了当前语音播报')}
              onToggleAudioMode={() =>
                void change(
                  () => api.setAudioMode(audioMode === 'speaker' ? 'headset' : 'speaker'),
                  audioMode === 'speaker' ? '切换到耳机真打断模式' : '切换到外放防自激模式',
                )
              }
              onChangeVoiceSpeaker={(voiceId) => {
                const picked = status?.voicePresets?.find((preset) => preset.id === voiceId);
                void change(async () => {
                  await api.setVoiceSpeaker(voiceId);
                }, `切换通话音色为 ${picked?.label ?? voiceId}`);
              }}
            />,
          )}
          {panel(
            'quicksearch',
            <QuickSearchView
              handoff={quickSearchHandoff}
              onOpenDraft={openDraft}
              onQuickChat={quickChat}
              onNavigate={(target) => select(target)}
            />,
          )}
          {panel('draft', <DraftView seed={seed} focusDraft={focusDraft} />)}
          {panel('zhihu', <ZhihuView demoMode={status?.demoMode ?? false} offlineDemo={embedded || status?.llmModel === '纯离线演示引擎'} onOpenDraft={openDraft} />)}
          {panel('memory', <MemoryView />)}
          {panel('journal', <JournalView active={tab === 'journal'} />)}
          {panel('dream', <DreamView />)}
          {panel('stock', <StockView requestedTab={stockTabRequest} />)}
          {panel(
            'agent',
            <AgentView
              focus={focus}
              dndPending={pending}
              onDnd={setDnd}
              status={status}
              onPoolChange={refreshStatus}
              onNavigate={(next) => select(next as Tab)}
            />,
          )}
        </main>
      </div>

      {/* 浏览器模式专用：右侧来电 / 实时通话栏（带「来电放大」入场动效） */}
      {callSidebar && (embedded ? (desktop?.callHost ? createPortal(callSidebar, desktop.callHost) : null) : callSidebar)}
      {guideOpen && <FeatureGuideModal onClose={() => setGuideOpen(false)} onTry={tryFeature} />}

      {/* Web 体验版右下角刘看山陪伴角（非来电常规气泡；右侧通话栏展开时自动避让） */}
      {!isElectron() && !embedded && !showWebCallSidebar && tab !== 'chat' && (
        <aside className="web-pet-dock" aria-label="刘看山桌面陪伴角">
          {webBubble && (
            <div
              className="web-pet-bubble"
              role="status"
              aria-live="polite"
            >
              <div className="web-pet-bubble-head">
                <strong className="web-pet-bubble-title">刘看山</strong>
                <button
                  type="button"
                  className="web-pet-close"
                  aria-label="收起气泡"
                  onClick={() => {
                    window.clearTimeout(webBubbleTimer.current);
                    setWebBubble(null);
                  }}
                >
                  ×
                </button>
              </div>
              <p className="web-pet-bubble-text">{webBubble.text}</p>
              {Boolean(webBubble.actions?.length) && (
                <div className="web-pet-bubble-actions">
                  {webBubble.actions!.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      className={`web-pet-act ${act.emphasis ?? 'subtle'}`}
                      onClick={() => void onWebBubbleAction(act.id)}
                    >
                      {act.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            className="web-pet-fab"
            title="双击轻戳刘看山"
            onDoubleClick={() => void onWebPetPoke()}
            onClick={() => {
              if (!webBubble) void onWebPetPoke();
            }}
          >
            <img src={assetUrl(webAvatarImg)} alt="刘看山" />
          </button>
        </aside>
      )}

      <dialog
        ref={cmdDialogRef}
        className="cmd-dialog"
        aria-label="快速跳转与操作"
        onClick={(e) => {
          if (e.target === cmdDialogRef.current) closeCommandPalette();
        }}
      >
        <div className="cmd-head">
          <Search />
          <input
            ref={cmdInputRef}
            value={cmdQuery}
            placeholder="跳去某个空间，或直接打字问刘看山…"
            onChange={(e) => setCmdQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && cmdQuery.trim()) {
                e.preventDefault();
                if (cmdMatches.length === 1) {
                  select(cmdMatches[0].id);
                  closeCommandPalette();
                } else {
                  const text = cmdQuery.trim();
                  closeCommandPalette();
                  quickChat(text);
                }
              }
            }}
          />
          <kbd className="muse-kbd">ESC</kbd>
        </div>
        <div className="cmd-list">
          {cmdQuery.trim() && (
            <>
              <button
                type="button"
                className="cmd-item active"
                onClick={() => {
                  const text = cmdQuery.trim();
                  closeCommandPalette();
                  setQuickSearchHandoff({ id: Date.now(), query: text, mode: 'zhihu', sourceApp: 'studio' });
                  select('quicksearch');
                }}
              >
                <Search />
                <span>知乎快搜 + 本地秒查：「{cmdQuery.trim()}」</span>
                <small>知乎优先</small>
              </button>
              <button
                type="button"
                className="cmd-item"
                onClick={() => {
                  const text = cmdQuery.trim();
                  closeCommandPalette();
                  quickChat(text);
                }}
              >
                <MessageCircle />
                <span>直接问刘看山：「{cmdQuery.trim()}」</span>
                <small>发起对话</small>
              </button>
            </>
          )}
          {cmdMatches.map((space) => {
            const Icon = space.icon;
            return (
              <button
                key={space.id}
                type="button"
                className="cmd-item"
                onClick={() => {
                  select(space.id);
                  closeCommandPalette();
                }}
              >
                <Icon />
                <span>{space.label}</span>
                <small>{space.desc}</small>
              </button>
            );
          })}
          {!cmdQuery.trim() && (
            <>
              <button type="button" className="cmd-item" onClick={quickFeedFromPalette}>
                <Fish />
                <span>喂一条新鲜北冰洋鳕鱼</span>
                <small>互动仪式</small>
              </button>
              <button
                type="button"
                className="cmd-item"
                onClick={() => {
                  setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
                  closeCommandPalette();
                }}
              >
                {theme === 'dark' ? <Sun /> : <Moon />}
                <span>切换为{theme === 'dark' ? '浅色清透' : '静谧深色'}外观</span>
                <small>主题</small>
              </button>
            </>
          )}
        </div>
      </dialog>
    </div>
  );
}
