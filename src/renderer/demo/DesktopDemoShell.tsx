import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowRight, ArrowUp, BookOpen, Bookmark, Check, Code2, Compass, Copy, Heart, KeyRound,
  LayoutGrid, Lock, MessageCircle, Minus, Moon, PenLine, Phone, PhoneIncoming, Search,
  ShieldCheck, Sparkles, Telescope, TrendingUp, Unlock, Volume2, Wallpaper, X,
} from 'lucide-react';
import { DEMO_CALL_DRAFT_ID } from '../../core/offline/demoCall';
import { DEMO_RAW_COMMENTS } from '../../core/offline/demoCatalog';
import { animeStateOf, ONCE_STATES } from '../../core/sprite/mapping';
import type { PetBubbleDTO, SelectionActionKind, SkinId } from '../../shared/apiTypes';
import { FeatureGuideModal, type GuideFeature } from '../components/FeatureGuideModal';
import { KanshanRig } from '../components/KanshanRig';
import { PixelSprite } from '../components/PixelSprite';
import { TurnstileWidget } from '../components/TurnstileWidget';
import { api, assetUrl, copyText, errorMessage, isCloudWeb, listenForPetUpdates, resetOfflineDemoState } from '../lib/api';
import {
  dismissVerificationPrompt,
  getCloudAuthSnapshot,
  logoutCloudAuth,
  openVerificationPrompt,
  subscribeCloudAuth,
  subscribeVerificationPrompt,
  verifyCloudCode,
  verifyCloudTurnstile,
  type CloudAuthState,
} from '../lib/cloudAuth';
import type { SimulatedDesktopScene } from '../lib/offlineDemoEngine';
import { playCallCue, primeCallAudio, startGentleRingtoneLoop } from '../lib/ringtone';
import { StudioApp, type StudioDesktopWindow, type StudioTab } from '../studio/StudioApp';
import { GUIDED_STEPS, type GuidedStepId } from './guidedTour';
import { SpotlightTourOverlay } from './SpotlightTourOverlay';
import './desktopDemo.css';

type Point = { x: number; y: number };
type SelectionPill = Point & { text: string };
type ShellMode = 'landing' | 'guided' | 'real';

const SOURCE_APP = '知乎阅读窗 · 浏览器桌面';
const CLOCK = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const ONE_SHOTS = new Set(ONCE_STATES);
const ACTIONS = [
  { label: '知乎快搜', action: 'zhihu_search', icon: Search },
  { label: '囤进素材篮', action: 'basket', icon: Bookmark },
  { label: '记一条记忆', action: 'memory', icon: PenLine },
  { label: '问刘看山', action: 'chat', icon: MessageCircle },
] as const;

const DESKTOP_SCENES: Array<{ id: SimulatedDesktopScene; label: string; icon: typeof BookOpen; hint: string }> = [
  { id: 'zhihu', label: '刷知乎', icon: BookOpen, hint: '浏览知乎讨论，随时划词查证与开聊' },
  { id: 'coding', label: '写代码专注', icon: Code2, hint: '专注工作态，刘看山自动静默不打扰' },
  { id: 'stock', label: '看盘波动', icon: TrendingUp, hint: '持仓波动期，温和情绪护栏待命' },
];

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(value, Math.max(low, high)));
}

export function DesktopDemoShell() {
  const cloudMode = isCloudWeb();
  const [mode, setMode] = useState<ShellMode>('landing');
  const [stepIndex, setStepIndex] = useState(0);
  const [inspecting, setInspecting] = useState(false);
  const [forceExtensionsOpen, setForceExtensionsOpen] = useState(false);

  const [cloudAuth, setCloudAuth] = useState<CloudAuthState>(getCloudAuthSnapshot);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [realExpModalOpen, setRealExpModalOpen] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [authReason, setAuthReason] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [passcode, setPasscode] = useState('');
  const [authMsg, setAuthMsg] = useState('');

  const [deskChatText, setDeskChatText] = useState('');
  const [deskChatBusy, setDeskChatBusy] = useState(false);
  const [desktopScene, setDesktopScene] = useState<SimulatedDesktopScene>('zhihu');

  const [studio, setStudio] = useState<'closed' | 'minimized' | 'open'>('closed');
  const [maximized, setMaximized] = useState(false);
  const [navigation, setNavigation] = useState<StudioDesktopWindow['navigation']>();
  const [callHost, setCallHost] = useState<HTMLDivElement | null>(null);
  const [callRestoreRequest, setCallRestoreRequest] = useState(0);
  const [guide, setGuide] = useState(false);
  const [reader, setReader] = useState(false);
  const [readingCue, setReadingCue] = useState(false);
  const [menu, setMenu] = useState<Point>();
  const [pill, setPill] = useState<SelectionPill>();
  const [skin, setSkin] = useState<SkinId>('anime');
  const [dnd, setDnd] = useState(false);
  const [time, setTime] = useState(Date.now);
  const [sprite, setSprite] = useState('idle');
  const [voiceState, setVoiceState] = useState('idle');
  const [bubble, setBubble] = useState<PetBubbleDTO>();
  const [position, setPosition] = useState<Point>();
  const [gaze, setGaze] = useState<Point>({ x: 0, y: 0 });

  const area = useRef<HTMLDivElement>(null);
  const pet = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const readingBody = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const bubbleTimer = useRef<number>(0);
  const spriteTimer = useRef<number>(0);
  const pokeTimer = useRef<number>(0);
  const ring = useRef<(() => void) | undefined>(undefined);
  const latestBubble = useRef<PetBubbleDTO | undefined>(undefined);
  const drag = useRef<{ pointer: number; start: Point; origin: Point; moved: boolean } | undefined>(undefined);

  const currentStep = GUIDED_STEPS[stepIndex] ?? GUIDED_STEPS[0];
  const inCall = !['idle', 'error'].includes(voiceState);

  function showBubble(next?: PetBubbleDTO) {
    window.clearTimeout(bubbleTimer.current);
    ring.current?.();
    ring.current = undefined;
    latestBubble.current = next;
    setBubble(next);
    if (!next) return;
    if (next.kind === 'call-invite' && next.callMeta?.ringtone !== false) {
      ring.current = startGentleRingtoneLoop({
        scene: next.callMeta?.scene,
        maxRings: 5,
      });
    }
    bubbleTimer.current = window.setTimeout(() => {
      showBubble();
      if (next.kind === 'call-invite') void api.handleBubbleAction({ bubbleId: next.id, actionId: 'call:missed' });
    }, next.ttlMs ?? 8_000);
  }

  function say(text: string) {
    if (latestBubble.current?.kind === 'call-invite') return;
    showBubble({ id: `desktop-speech-${Date.now()}`, kind: 'speech', text, ttlMs: Math.min(11_000, 3600 + text.length * 60) });
  }

  function animate(state: string) {
    window.clearTimeout(spriteTimer.current);
    setSprite(state);
    if (ONE_SHOTS.has(state) || ONE_SHOTS.has(animeStateOf(state))) {
      spriteTimer.current = window.setTimeout(() => setSprite(desktopScene === 'coding' ? 'working' : 'idle'), 2100);
    }
  }

  useEffect(() => {
    primeCallAudio();
    void api.getStatus().then((status) => { setSkin(status.skin); setVoiceState(status.voiceState); });
    void api.getFocusSnapshot().then((focus) => setDnd(focus.manualDnd));
    const timer = window.setInterval(() => setTime(Date.now()), 1000);
    const off = [
      subscribeCloudAuth(setCloudAuth),
      subscribeVerificationPrompt((prompt) => {
        setAuthModalOpen(prompt.open);
        setAuthReason(prompt.reason);
        if (prompt.open) {
          setAuthMsg('');
          setTurnstileResetKey((k) => k + 1);
        }
      }),
      api.onSkinChange(setSkin),
      api.onSpriteState(animate),
      api.onSay(say),
      api.onRichBubble((next) => { if (latestBubble.current?.id !== next.id) showBubble(next); }),
      listenForPetUpdates((event) => {
        if ('skin' in event) setSkin(event.skin);
        else {
          animate(event.state);
          if (event.reply) say(event.reply);
        }
      }),
      api.onAppEvent((event) => {
        if (event === 'focus:changed') void api.getFocusSnapshot().then((focus) => setDnd(focus.manualDnd));
        if (event === 'voice:state') void api.getStatus().then((status) => setVoiceState(status.voiceState));
      }),
    ];
    return () => {
      off.forEach((unsubscribe) => unsubscribe());
      window.clearInterval(timer);
      window.clearTimeout(bubbleTimer.current);
      window.clearTimeout(spriteTimer.current);
      window.clearTimeout(pokeTimer.current);
      ring.current?.();
    };
  }, []);

  useEffect(() => {
    function resize() {
      const bounds = area.current?.getBoundingClientRect();
      const petBounds = pet.current?.getBoundingClientRect();
      if (bounds && petBounds) setPosition((current) => current && ({
        x: clamp(current.x, 0, bounds.width - petBounds.width),
        y: clamp(current.y, 0, bounds.height - petBounds.height),
      }));
      setPill(undefined);
      setMenu(undefined);
    }
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector('button')?.focus();
    function dismiss(event: globalThis.PointerEvent | KeyboardEvent) {
      if (event instanceof KeyboardEvent && event.key === 'Escape') {
        setMenu(undefined);
        pet.current?.focus();
      } else if (event instanceof PointerEvent && !menuRef.current?.contains(event.target as Node)) {
        setMenu(undefined);
      }
    }
    window.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', dismiss);
    return () => {
      window.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', dismiss);
    };
  }, [menu]);

  function openStudio(tab?: StudioTab, focusDraftId?: string, prompt?: string) {
    if (tab || prompt) {
      setNavigation({
        tab: tab ?? 'chat',
        ...(focusDraftId ? { focusDraftId } : {}),
        ...(prompt ? { prompt } : {}),
      });
    }
    setPill(undefined);
    setStudio('open');
  }

  /** 为每一个聚光灯步骤准备必要的前置界面，确保箭头指到的真实控件 100% 在屏可见 */
  async function prepareGuidedStep(idx: number) {
    const spec = GUIDED_STEPS[idx];
    if (!spec) {
      setMode('real');
      setInspecting(false);
      return;
    }
    setInspecting(false);
    setStepIndex(idx);

    switch (spec.id) {
      case 'call-trigger':
        if (inCall) await api.toggleVoice();
        setStudio('closed');
        setReader(false);
        showBubble();
        break;
      case 'call-accept':
        setStudio('closed');
        if (latestBubble.current?.kind !== 'call-invite') {
          await api.triggerCompanionCall('checkin');
        }
        break;
      case 'call-zhihu':
        showBubble();
        openStudio('draft', DEMO_CALL_DRAFT_ID);
        if (!inCall) {
          await api.startVoiceCall('checkin');
        } else {
          setCallRestoreRequest((c) => c + 1);
        }
        break;
      case 'sync-focus':
        if (inCall) await api.toggleVoice();
        setStudio('closed');
        setReader(false);
        setDesktopScene('zhihu');
        await api.setDesktopScene('zhihu');
        break;
      case 'nav-memory':
        if (inCall) await api.toggleVoice();
        openStudio('ideas');
        setForceExtensionsOpen(false);
        break;
      case 'nav-stock':
        openStudio('memory');
        setForceExtensionsOpen(true);
        break;
      case 'nav-journal':
        openStudio('stock');
        setForceExtensionsOpen(true);
        break;
      case 'desk-reader':
        if (inCall) await api.toggleVoice();
        setStudio('closed');
        setReader(true);
        setReadingCue(true);
        break;
    }
  }

  function startGuidedTour(startIdx = 0) {
    setMode('guided');
    void prepareGuidedStep(startIdx);
  }

  function enterRealExperience(openTab?: StudioTab) {
    setMode('real');
    setInspecting(false);
    setReadingCue(false);
    if (openTab) openStudio(openTab);
    else setStudio('closed');
  }

  function advanceGuidedStep() {
    if (stepIndex + 1 >= GUIDED_STEPS.length) {
      enterRealExperience();
      say('演示引导全部完成！现在你已经摸清所有真实入口，可以自由体验了。');
      return;
    }
    void prepareGuidedStep(stepIndex + 1);
  }

  async function startCall(incoming: boolean, scene: 'checkin' | 'stock-comfort' = 'checkin') {
    if (voiceState !== 'idle' && voiceState !== 'error') {
      setCallRestoreRequest((current) => current + 1);
      return;
    }
    setPill(undefined);
    if (incoming) {
      await api.triggerCompanionCall(scene);
      if (mode === 'guided' && currentStep.id === 'call-trigger') {
        setStepIndex(1); // 立刻把聚光灯移到桌宠来电气泡的真实「接听」按钮
      }
    } else {
      showBubble();
      if (scene === 'stock-comfort') openStudio('stock');
      else openStudio('draft', DEMO_CALL_DRAFT_ID);
      await api.startVoiceCall(scene);
    }
  }

  function openReader(highlight = false) {
    setStudio((current) => current === 'open' ? 'minimized' : current);
    setReader(true);
    setReadingCue(highlight);
    if (highlight) window.requestAnimationFrame(() => readingBody.current?.focus({ preventScroll: true }));
  }

  async function switchDesktopScene(nextScene: SimulatedDesktopScene) {
    setDesktopScene(nextScene);
    await api.setDesktopScene(nextScene);
    if (nextScene === 'coding') {
      say('检测到专注写代码，刘看山已切到安静陪伴态，不会弹出打扰气泡。');
      if (mode === 'guided' && currentStep.id === 'sync-focus') {
        setInspecting(true);
      }
    } else if (nextScene === 'stock') {
      say('切换到看盘场景：刘看山会帮你盯住止损纪律，波动大时提醒你先喘口气。');
    } else {
      say('切回知乎阅读场景，选中左侧任意一句就能触发划词快搜和囤料。');
    }
  }

  async function sendDeskQuickChat(rawText?: string) {
    const text = (rawText ?? deskChatText).trim();
    if (!text || deskChatBusy) return;
    setDeskChatBusy(true);
    if (!rawText) setDeskChatText('');
    try {
      const res = await api.submitTurn({ source: 'text', text });
      say(res.reply);
    } catch (err) {
      say(errorMessage(err));
    } finally {
      setDeskChatBusy(false);
    }
  }

  function handleStudioTabChanged(tab: StudioTab) {
    if (mode !== 'guided' || inspecting) return;
    if (currentStep.id === 'nav-memory' && tab === 'memory') {
      void api.muteTopic('跳槽薪资', '演示模式设定的闭嘴边界，以后不再主动提起');
      setInspecting(true);
    } else if (currentStep.id === 'nav-stock' && tab === 'stock') {
      void api.triggerStockCompanionPulse('drop-comfort');
      setInspecting(true);
    } else if (currentStep.id === 'nav-journal' && tab === 'journal') {
      setInspecting(true);
    }
  }

  function handleStudioCallToolTriggered() {
    if (mode === 'guided' && currentStep.id === 'call-zhihu' && !inspecting) {
      setInspecting(true);
    }
  }

  function guideAction(feature: GuideFeature) {
    const idx = GUIDED_STEPS.findIndex((s) => s.id === feature);
    if (idx >= 0) {
      startGuidedTour(idx);
      return;
    }
    setMode('real');
    if (feature === 'pet' || feature === 'call') {
      setStudio((current) => current === 'open' ? 'minimized' : current);
      if (feature === 'call') run(() => startCall(true));
      else pet.current?.focus();
    } else if (feature === 'selection') {
      openReader(true);
    } else {
      openStudio(feature as StudioTab);
    }
  }

  function updateSelection() {
    const selection = window.getSelection();
    const body = readingBody.current;
    if (!body || !selection?.rangeCount || !selection.anchorNode || !selection.focusNode
      || !body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) {
      setPill(undefined);
      return;
    }
    const text = selection.toString().trim().replace(/\s+/g, ' ').slice(0, 120);
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (text.length < 2 || !rect.width) { setPill(undefined); return; }
    const width = window.innerWidth < 530 ? 248 : 406;
    setPill({
      text,
      x: clamp(rect.left, 8, window.innerWidth - width - 8),
      y: clamp(rect.top - 48, 56, window.innerHeight - 132),
    });
  }

  async function selectionAction(action: SelectionActionKind) {
    if (!pill) return;
    const query = pill.text;
    setPill(undefined);
    window.getSelection()?.removeAllRanges();
    const result = await api.executeSelectionAction({ query, action, sourceApp: SOURCE_APP, captureMethod: 'manual' });
    if (!result.ok) { say(result.message ?? '没有保存这段划词，请重试。'); return; }
    if (mode === 'guided' && currentStep.id === 'desk-reader') {
      setMode('real');
    }
    if (action === 'basket') { say('收进采料篮了。你接着读，刘看山替你夹好这一页。'); return; }
    if (action === 'memory') { openStudio('memory'); return; }
    if (action === 'chat') {
      setNavigation({ tab: 'chat', prompt: `帮我看看这段知乎摘录：${query}` });
    } else {
      setNavigation({ tab: 'quicksearch', handoff: { id: Date.now(), query, mode: 'zhihu', result: result.searchResult, sourceApp: SOURCE_APP } });
    }
    setStudio('open');
  }

  async function actOnBubble(actionId: string) {
    if (!bubble) return;
    const current = bubble;
    showBubble();
    const result = await api.handleBubbleAction({ bubbleId: current.id, actionId, promptText: current.promptText, memoryId: current.memoryId });
    if (result.startVoiceCall) {
      playCallCue('connected');
      if (result.callBriefId === 'stock-comfort') {
        openStudio('stock');
      } else {
        openStudio('draft', DEMO_CALL_DRAFT_ID);
      }
      await api.startVoiceCall(result.callBriefId);
      if (mode === 'guided' && currentStep.id === 'call-accept') {
        setStepIndex(2); // 立刻把聚光灯移到右侧通话侧栏的「通话中调知乎 & 落草稿」按钮
      }
    } else if (actionId === 'stock:review') {
      openStudio('stock');
    } else if (result.openedStudio) {
      openStudio('chat');
    } else if (result.reply) {
      say(result.reply);
    }
  }

  function closeAuthModal(useLocalFallbackForSession = false) {
    setAuthModalOpen(false);
    setAuthMsg('');
    dismissVerificationPrompt(useLocalFallbackForSession);
  }

  async function handleTurnstileToken(token: string) {
    setAuthMsg('');
    const res = await verifyCloudTurnstile(token);
    if (res.ok) {
      setAuthModalOpen(false);
      say(res.state.llmConfigured
        ? `人机验证通过，云端真实 AI 已解锁（今日可用 ${res.state.remaining} 次）。`
        : '人机验证已通过，待绑定 ARK_API_KEY 后将自动切换云端大模型。');
    } else {
      setAuthMsg(res.error ?? '人机验证未通过，请重新勾选验证');
      setTurnstileResetKey((k) => k + 1);
    }
  }

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthMsg('');
    const res = await verifyCloudCode(passcode);
    if (res.ok) {
      setPasscode('');
      setAuthModalOpen(false);
      say(res.state.llmConfigured
        ? `评委提额验证通过，云端真实 AI 已解锁（今日可用 ${res.state.remaining} 次）。`
        : '口令已通过验证，当前由本地引擎兜底，待绑定 ARK_API_KEY 后自动切云端大模型。');
    } else {
      setAuthMsg(res.error ?? '验证失败，请重试');
    }
  }

  function run(action: () => unknown) {
    try { void Promise.resolve(action()).catch((error) => say(errorMessage(error))); }
    catch (error) { say(errorMessage(error)); }
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !area.current) return;
    const frame = area.current.getBoundingClientRect();
    const bounds = event.currentTarget.getBoundingClientRect();
    drag.current = {
      pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin: { x: bounds.left - frame.left, y: bounds.top - frame.top }, moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPill(undefined);
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId || !area.current) return;
    const dx = event.clientX - current.start.x;
    const dy = event.clientY - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 5) return;
    current.moved = true;
    setPosition({
      x: clamp(current.origin.x + dx, 0, area.current.clientWidth - event.currentTarget.offsetWidth),
      y: clamp(current.origin.y + dy, 0, area.current.clientHeight - event.currentTarget.offsetHeight),
    });
  }

  function schedulePoke() {
    window.clearTimeout(pokeTimer.current);
    pokeTimer.current = window.setTimeout(() => {
      pokeTimer.current = 0;
      run(async () => {
        const reaction = await api.pokePet();
        animate(reaction.state);
        say(reaction.reply);
      });
    }, 250);
  }

  function toggleSkin() { return api.setSkin(skin === 'anime' ? 'pixel' : 'anime'); }
  function reset() {
    if (!window.confirm('重置浏览器中的演示进度和本地数据？')) return;
    resetOfflineDemoState();
    window.location.reload();
  }

  const desktopShortcuts = [
    { id: 'call', label: '给看山打电话', sub: '主动来电 / 语音共创', icon: Phone, onClick: () => run(() => startCall(true, 'checkin')) },
    { id: 'chat', label: '对话与工作台', sub: '真 AI 聊天 & 全功能', icon: MessageCircle, onClick: () => openStudio('chat') },
    { id: 'zhihu', label: '知乎能力台', sub: '热榜 / 搜索 / 直答 / 评论', icon: Telescope, onClick: () => openStudio('zhihu') },
    { id: 'reader', label: '划词阅读窗', sub: '选中文字秒查知乎', icon: BookOpen, onClick: () => openReader(true) },
    { id: 'memory', label: '情感记忆墙', sub: '纸条 / 闭嘴边界 / 护栏', icon: Heart, onClick: () => openStudio('memory') },
    { id: 'stock', label: '持仓情绪复盘', sub: 'FIFO 账本 / 情绪降温', icon: TrendingUp, onClick: () => openStudio('stock') },
    { id: 'journal', label: '每日日记漫画', sub: '第三人称日记 & 手帐', icon: Wallpaper, onClick: () => openStudio('journal') },
  ] as const;

  const menuItems: Array<[string, () => unknown]> = [
    ['打开工作台', () => openStudio('ideas')],
    ['和刘看山文字对话', () => openStudio('chat')],
    ['触发主动来电', () => startCall(true, 'checkin')],
    ['喂北冰洋鳕鱼', () => api.feedPet('新鲜北冰洋鳕鱼')],
    ['喂热牛奶', () => api.feedPet('热牛奶')],
    [`切换${skin === 'anime' ? '像素' : '二次元'}装扮`, toggleSkin],
    ['打开知乎划词窗', () => openReader(true)],
    ['重新开始聚光灯演示', () => startGuidedTour(0)],
    ['返回双入口首页', () => { setStudio('closed'); setMode('landing'); }],
    ['重置本地数据', reset],
  ];

  const visualState = bubble?.kind === 'call-invite' || inCall
    ? 'calling'
    : (dnd || desktopScene === 'coding') && sprite === 'idle'
      ? 'focus'
      : sprite;
  const pixelState = visualState === 'greet' || visualState === 'celebrating' ? 'done' : visualState;
  const petStyle = position ? { left: position.x, top: position.y, bottom: 'auto', right: 'auto' } : undefined;
  const petFrame = area.current?.clientWidth ?? window.innerWidth;
  const liveCloudReady = cloudMode && cloudAuth.verified && cloudAuth.llmConfigured && cloudAuth.remaining > 0;

  return (
    <div className="demo-desktop" role="region" aria-label="刘看山网页桌面" onPointerMove={(event) => {
      const bounds = pet.current?.getBoundingClientRect();
      if (bounds) setGaze({
        x: clamp((event.clientX - bounds.left - bounds.width / 2) / 170, -1, 1),
        y: clamp((event.clientY - bounds.top - bounds.height / 2) / 170, -1, 1),
      });
    }}>
      <div className="demo-desktop-area" ref={area} onPointerDown={(event) => {
        if (!(event.target as HTMLElement).closest('.demo-selection-pill, .demo-reader')) setPill(undefined);
      }}>
        {/* 真实模式下的右上角极简状态条（干净不遮任何内容） */}
        {mode === 'real' && (
          <header className="demo-real-hud" aria-label="模式与云端 AI 状态">
            <button type="button" className="demo-hud-chip" onClick={() => { setStudio('closed'); setMode('landing'); }}>
              入口首页
            </button>
            <button type="button" className="demo-hud-chip" onClick={() => startGuidedTour(0)}>
              <Compass size={13} /> 重看聚光灯引导
            </button>
            {cloudMode && (
              <button
                type="button"
                className={`demo-auth-pill${liveCloudReady ? ' live' : cloudAuth.verified ? ' verified' : ''}`}
                onClick={() => openVerificationPrompt(liveCloudReady ? '' : '完成人机验证即可免口令免费体验云端真实 AI')}
              >
                {liveCloudReady ? <Unlock size={13} /> : cloudAuth.verified ? <ShieldCheck size={13} /> : <Lock size={13} />}
                <span>
                  {liveCloudReady
                    ? `${cloudAuth.tier === 'code' ? '评委已解锁' : '真人已验证'} · 剩 ${cloudAuth.remaining}/${cloudAuth.dailyLimit}`
                    : cloudAuth.verified
                      ? '已验证 · 本地引擎'
                      : '人机验证解锁真 AI'}
                </span>
              </button>
            )}
          </header>
        )}

        {/* 桌面水印标题 */}
        <div className="demo-wallpaper-title">
          <div className="demo-wallpaper-mark"><Sparkles size={17} /></div>
          <div className="demo-wallpaper-copy">
            <strong>刘看山 · 知乎桌面居民</strong>
            <span>{mode === 'real' ? '真实体验桌面 · 点击左侧任意图标直达功能' : '懂边界、伴学习的知乎北极狐'}</span>
          </div>
        </div>

        {/* 真实桌面快捷图标栏：让每个真实入口一目了然，绝不迷路 */}
        {mode !== 'landing' && (
          <nav className="demo-desktop-icons" aria-label="桌面功能快捷入口">
            {desktopShortcuts.map(({ id, label, sub, icon: Icon, onClick }) => (
              <button key={id} type="button" className="demo-desktop-icon" onClick={onClick}>
                <span className="demo-desktop-icon-glyph"><Icon size={20} /></span>
                <strong>{label}</strong>
                <small>{sub}</small>
              </button>
            ))}
          </nav>
        )}

        {/* 左侧知乎阅读窗（划词快搜演示） */}
        {reader && mode !== 'landing' && (
          <section className={`demo-reader demo-window${readingCue ? ' reader-highlight' : ''}`} data-tour="desk-reader" aria-labelledby="demo-reading-title">
            <header className="demo-window-bar">
              <span className="demo-zhihu-icon">知</span><strong id="demo-reading-title">知乎讨论 · 桌面划词演示窗</strong>
              <button type="button" aria-label="最小化阅读窗" onClick={() => { setReader(false); setPill(undefined); }}><Minus size={16} /></button>
              <button type="button" aria-label="关闭阅读窗" onClick={() => { setReader(false); setPill(undefined); }}><X size={16} /></button>
            </header>
            <div className="demo-reading-hint"><Search size={15} /> 鼠标拖选下面任意一句 → 立刻弹出划词浮标：知乎快搜 · 囤素材篮 · 记记忆 · 问刘看山</div>
            <div className="demo-reading-body" ref={readingBody} tabIndex={0} aria-label="知乎讨论与读者评论"
              onPointerUp={() => window.requestAnimationFrame(updateSelection)}
              onKeyUp={(event) => { if (event.shiftKey || event.key === 'Shift') updateSelection(); }}
              onScroll={() => setPill(undefined)}>
              <article>
                <span className="demo-reading-kicker">职场 · 职业选择</span>
                <h1>离开大厂第一年，我把最难回答的三个问题写了下来</h1>
                <div className="demo-byline"><span>陈</span><div><strong>陈屿</strong><small>独立开发者 · 编辑于 12 月 4 日</small></div></div>
                <p>辞职那天我在地铁上写了三版给家里的消息，最后只发出一句：「周日回家吃饭，想跟你们商量件事。」我爸在饭桌上问的第一件事是，医保下个月怎么交。</p>
                <p>只有六个月现金流时，我会先用周末做一次有人付钱的交付，同时把房贷、医保续缴和老人复诊排到月份里。真正让我睡不着的，是当时我连哪一天需要停下来找工作都没写。</p>
                <p>朋友留在团队，把一场系统迁移做成了一套值班训练材料。年底我们交换笔记，发现我们在练同一件事：把一项经验讲到别人拿回去能用。</p>
                <p className="demo-reading-meta">赞同 860 · 92 条评论 · 支持直接划词体验</p>
              </article>
              <section className="demo-reading-comments" aria-label="读者评论">
                <h2>读者在聊什么</h2>
                {DEMO_RAW_COMMENTS.slice(0, 4).map((comment) => (
                  <article key={comment.id}><strong>{comment.author}</strong><p>{comment.text}</p><small>赞同 {comment.likes}</small></article>
                ))}
              </section>
            </div>
          </section>
        )}

        {/* 桌角快捷聊天栏（真实体验模式下直接在桌面开聊） */}
        {mode === 'real' && studio !== 'open' && !inCall && (
          <form
            className="demo-desk-chat"
            aria-label="在桌角直接和刘看山聊天"
            onSubmit={(e) => {
              e.preventDefault();
              void sendDeskQuickChat();
            }}
          >
            <input
              type="text"
              value={deskChatText}
              disabled={deskChatBusy}
              placeholder={liveCloudReady ? '直接和桌角刘看山聊一句（云端真 AI）…' : '直接和桌角刘看山聊一句（首次发消息触发 1 秒人机验证）…'}
              onChange={(e) => setDeskChatText(e.currentTarget.value)}
            />
            <button type="submit" disabled={deskChatBusy || !deskChatText.trim()} aria-label="发送给刘看山">
              <ArrowUp size={15} />
            </button>
            <button
              type="button"
              className="demo-desk-chat-expand"
              title="打开完整对话与通话页"
              onClick={() => openStudio('chat')}
            >
              <MessageCircle size={14} />
            </button>
          </form>
        )}

        {/* 活体刘看山桌宠 */}
        <div className="demo-pet-wrap" data-incoming={bubble?.kind === 'call-invite'} style={petStyle}>
          {bubble && mode !== 'landing' && (
            <aside key={bubble.id} className={`demo-pet-bubble${bubble.kind === 'call-invite' ? ' demo-incoming' : ''}${position && position.y < 220 ? ' below' : ''}`}
              style={position ? { '--bubble-left': `${clamp(55, 8 - position.x, petFrame - position.x - Math.min(282, petFrame - 16) - 8)}px` } as React.CSSProperties : undefined}
              role={bubble.kind === 'call-invite' ? 'region' : 'status'} aria-label={bubble.kind === 'call-invite' ? '刘看山的来电' : undefined}>
              {bubble.kind === 'call-invite' && <strong><PhoneIncoming size={16} /> 刘看山主动来电</strong>}
              <p>{bubble.text}</p>
              {bubble.actions?.length ? <div>{bubble.actions.map((action) => (
                <button
                  type="button"
                  key={action.id}
                  data-tour={action.id === 'call:accept' ? 'call-accept' : undefined}
                  className={action.emphasis === 'primary' ? 'demo-primary' : ''}
                  onClick={() => run(() => actOnBubble(action.id))}
                >
                  {action.label}
                </button>
              ))}</div> : null}
            </aside>
          )}
          <button ref={pet} type="button" className="demo-pet" data-tour="desk-pet" aria-label="刘看山桌宠" title="拖动刘看山 · 单击互动 · 双击打开工作室 · 右键菜单"
            onPointerDown={startDrag} onPointerMove={moveDrag}
            onPointerUp={(event) => {
              const current = drag.current;
              drag.current = undefined;
              if (!current?.moved && event.button === 0) {
                if (pokeTimer.current) {
                  window.clearTimeout(pokeTimer.current);
                  pokeTimer.current = 0;
                  openStudio('ideas');
                } else schedulePoke();
              }
            }}
            onPointerCancel={() => { drag.current = undefined; }}
            onClick={(event) => { if (event.detail === 0) schedulePoke(); }}
            onDoubleClick={() => { window.clearTimeout(pokeTimer.current); pokeTimer.current = 0; openStudio('ideas'); }}
            onContextMenu={(event) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}>
            {skin === 'anime' ? (
              <KanshanRig mood={visualState === 'talking' ? 'speaking' : animeStateOf(visualState)} gaze={gaze} aria-label="刘看山" />
            ) : <PixelSprite state={pixelState} base="idle" canvasRef={canvas} />}
          </button>
        </div>

        {/* 悬浮工作台窗口 */}
        <section className={`demo-studio-window demo-window${maximized ? ' is-maximized' : ''}${inCall || bubble?.kind === 'call-invite' ? ' has-call-open' : ''}`} aria-label="刘看山工作台" hidden={studio !== 'open' || mode === 'landing'}>
          <StudioApp desktop={{
            visible: studio === 'open' && mode !== 'landing',
            maximized,
            forceExtensionsOpen,
            navigation,
            callHost,
            callRestoreRequest,
            onRestore: () => openStudio(),
            onMinimize: () => setStudio('minimized'),
            onMaximize: () => setMaximized((current) => !current),
            onClose: () => { setStudio('closed'); setMaximized(false); },
            onGuideAction: guideAction,
            onJumpRealExperience: () => setRealExpModalOpen(true),
            onTabChange: handleStudioTabChanged,
            onCallToolTriggered: handleStudioCallToolTriggered,
          }} />
        </section>

        <div className="demo-call-overlay" ref={setCallHost} aria-label="实时语音通话" />

        {pill && <div className="demo-selection-pill" role="toolbar" aria-label="刘看山桌面划词浮标" style={{ left: pill.x, top: pill.y }}>
          {ACTIONS.map(({ label, action, icon: Icon }) => <button type="button" key={action} onPointerDown={(event) => event.preventDefault()} onClick={() => run(() => selectionAction(action))}><Icon size={15} /> {label}</button>)}
        </div>}

        {/* 首屏双入口选择页：彻底分开「演示模式」与「真实体验」 */}
        {mode === 'landing' && (
          <div className="demo-landing-overlay" role="dialog" aria-modal="true" aria-labelledby="demo-landing-title">
            <div className="demo-landing-shell">
              <div className="demo-landing-head">
                <span className="demo-landing-kicker"><Sparkles size={14} /> 知乎黑客松 S3 · 陪伴与交互</span>
                <h1 id="demo-landing-title">刘看山桌面伙伴</h1>
                <p>住进桌角的知乎北极狐——平时同频学习不打扰，需要倾诉或创作时主动给你打电话，边聊边查知乎写进草稿。</p>
              </div>

              <div className="demo-landing-cards">
                <article className="demo-entry-card is-primary">
                  <div className="demo-entry-top">
                    <span className="demo-entry-tag">入口一 · 推荐评委先看</span>
                    <Compass size={20} />
                  </div>
                  <h2>演示模式（聚光灯 + 箭头引导）</h2>
                  <p>
                    <strong>一步一高亮箭头，手把手带你亲手点遍真实按钮</strong>：从主动来电开始，依次点过通话调知乎、同步学习桌宠、情感记忆边界、炒股情绪复盘、每日日记漫画与桌面划词。
                  </p>
                  <ul>
                    <li><Volume2 size={13} /> 预设来电播报<strong>豆包「云舟 2.0」原声录制</strong>，动态插话用机器 TTS</li>
                    <li><Check size={13} /> 零门槛直接进，约 90 秒摸清全部真实入口位置</li>
                  </ul>
                  <button type="button" className="demo-primary demo-entry-btn" onClick={() => startGuidedTour(0)}>
                    进入演示模式（开始引导） <ArrowRight size={16} />
                  </button>
                </article>

                <article className="demo-entry-card">
                  <div className="demo-entry-top">
                    <span className="demo-entry-tag">入口二 · 自由操作</span>
                    <Sparkles size={20} />
                  </div>
                  <h2>真实体验（自由桌面 + 云端真 AI）</h2>
                  <p>
                    无任何遮罩和强制步骤，直接进入完整桌面：左侧排布全部真实功能快捷图标，右下角活体刘看山随时互动，工作台 10 大分区全部开放。
                  </p>
                  <ul>
                    <li><ShieldCheck size={13} /> 发聊天 / 通话调知乎 / 写日记过 1 秒人机验证即连云端豆包大模型</li>
                    <li><Phone size={13} /> 如需体验全双工真打断语音与 Windows 透明穿透，内附一键指引</li>
                  </ul>
                  <button type="button" className="demo-entry-btn demo-secondary-btn" onClick={() => enterRealExperience()}>
                    进入真实体验（自己随便玩） <ArrowRight size={16} />
                  </button>
                </article>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 底部桌面任务栏 */}
      <nav className="demo-taskbar" aria-label="桌面任务栏">
        <button type="button" title="开始菜单" aria-label="开始" onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu(menu ? undefined : { x: rect.left, y: rect.top - 360 });
        }}><LayoutGrid size={19} /></button>
        <button type="button" onClick={() => setGuide(true)}><Compass size={17} /><span>功能地图</span></button>
        <i aria-hidden="true" />
        <button type="button" data-tour="desk-studio-btn" aria-label="打开工作台" title="知乎能力与学习工作台" data-open={studio !== 'closed'} onClick={() => studio === 'open' ? setStudio('minimized') : openStudio('ideas')}><Sparkles size={17} /><span>工作台</span></button>
        <button type="button" data-tour="desk-reader-btn" title="知乎阅读窗（划词演示）" aria-label="知乎阅读窗" data-open={reader} onClick={() => openReader()}><BookOpen size={17} /><span>阅读窗</span></button>
        <button type="button" data-tour="desk-call-btn" title="触发刘看山主动来电" onClick={() => run(() => startCall(true, 'checkin'))}><Phone size={17} /><span>看山来电</span></button>

        <i aria-hidden="true" />
        <div className="demo-scene-group" role="group" aria-label="桌面专注场景模拟">
          {DESKTOP_SCENES.map(({ id, label, icon: Icon, hint }) => (
            <button
              key={id}
              type="button"
              data-tour={`desk-scene-${id}`}
              title={hint}
              aria-pressed={desktopScene === id}
              onClick={() => run(() => switchDesktopScene(id))}
            >
              <Icon size={14} /><span>{label}</span>
            </button>
          ))}
        </div>

        <div className="demo-tray">
          <button type="button" title="刘看山托盘菜单" aria-label="刘看山托盘菜单" onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left - 140, y: rect.top - 360 });
          }}><img src={assetUrl('anime/idle.png')} alt="" /></button>
          <button type="button" title="切换二次元与像素装扮" onClick={() => run(toggleSkin)}>{skin === 'anime' ? '二次元' : '像素'}</button>
          <button type="button" title="切换勿扰" aria-pressed={dnd} onClick={() => run(() => api.setManualDnd(!dnd))}><Moon size={15} /><span>{dnd ? '勿扰中' : '在线'}</span></button>
          <time dateTime={new Date(time).toISOString()}>{CLOCK.format(time)}</time>
        </div>
      </nav>

      {/* 演示模式：4 块真实镂空聚光灯遮罩 + 动态大箭头，只放行箭头指着的真实入口 */}
      {mode === 'guided' && !authModalOpen && !realExpModalOpen && (
        <SpotlightTourOverlay
          step={currentStep}
          totalSteps={GUIDED_STEPS.length}
          inspecting={inspecting}
          onNext={advanceGuidedStep}
          onSkipStep={advanceGuidedStep}
          onExitToReal={() => enterRealExperience()}
          onJumpRealExperience={() => setRealExpModalOpen(true)}
        />
      )}

      {menu && <div ref={menuRef} className="demo-context-menu" aria-label="刘看山桌面菜单"
        style={{ left: clamp(menu.x, 8, window.innerWidth - 220), top: clamp(menu.y, 8, window.innerHeight - 395) }}>
        {menuItems.map(([label, action]) => <button type="button" key={label} onClick={() => { setMenu(undefined); run(action); }}>{label}</button>)}
      </div>}

      {guide && <FeatureGuideModal onClose={() => setGuide(false)} onTry={guideAction} />}

      {/* 去真实体验跳转指引弹窗 */}
      {realExpModalOpen && (
        <div className="demo-auth-backdrop" role="dialog" aria-modal="true" aria-labelledby="demo-real-exp-title" onClick={(e) => {
          if (e.target === e.currentTarget) setRealExpModalOpen(false);
        }}>
          <div className="demo-auth-dialog demo-real-exp-dialog">
            <header>
              <strong id="demo-real-exp-title"><Sparkles size={16} /> 前往真实体验模式</strong>
              <button type="button" aria-label="关闭真实体验弹窗" onClick={() => setRealExpModalOpen(false)}><X size={16} /></button>
            </header>
            <div className="demo-auth-form">
              <p>
                演示模式中：预设来电台词为<strong>豆包「云舟 2.0」原声录制片段</strong>，动态自由插话由<strong>浏览器机器 TTS</strong> 播报。
                你可以按需选择以下两种真实体验方式：
              </p>

              <div className="demo-real-option">
                <strong>方式 1 · 立刻在本页进入「在线真实体验」</strong>
                <p>退出引导遮罩，直接访问全部真实入口；完成 1 秒 Turnstile 人机验证（或评委直通链接）即可开启真实豆包大模型对话、通话调知乎、真 AI 日记与持仓复盘。</p>
                <button
                  type="button"
                  className="demo-primary"
                  onClick={() => {
                    setRealExpModalOpen(false);
                    enterRealExperience('chat');
                    if (cloudMode && !cloudAuth.verified) {
                      openVerificationPrompt('完成 1 秒人机验证，立即在真实体验模式中启用云端大模型');
                    }
                  }}
                >
                  进入真实体验 & 开启真 AI <ArrowRight size={14} />
                </button>
              </div>

              <div className="demo-real-option">
                <strong>方式 2 · 本地完整版 / Windows 原生桌面版（真实全双工实时语音）</strong>
                <p>体验<strong>豆包 Seeduplex 真人级低延迟双向打断通话</strong>、Windows 透明像素穿透桌宠、全系统 <code>Alt+Q</code> 划词浮标与真实 <code>zhihu-cli</code> 接口：</p>
                <div className="demo-real-cmd">
                  <code>npm run web  # 浏览器完整实时版（含真双向语音）</code>
                  <button
                    type="button"
                    onClick={() => {
                      void copyText('npm run web').then(() => {
                        setCopiedCmd(true);
                        window.setTimeout(() => setCopiedCmd(false), 1800);
                      });
                    }}
                  >
                    {copiedCmd ? <Check size={13} /> : <Copy size={13} />} {copiedCmd ? '已复制' : '复制'}
                  </button>
                </div>
                <small>Windows 原生透明桌宠请运行 <code>npm start</code> 或打开便携包中的 <code>KanshanPetDemo.exe</code>。</small>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 云端真实 AI 人机验证（Cloudflare Turnstile + 评委提额码）弹窗 */}
      {authModalOpen && (
        <div className="demo-auth-backdrop" role="dialog" aria-modal="true" aria-labelledby="demo-auth-title" onClick={(e) => {
          if (e.target === e.currentTarget) closeAuthModal(false);
        }}>
          <div className="demo-auth-dialog">
            <header>
              <strong id="demo-auth-title"><ShieldCheck size={16} /> 人机验证 · 解锁云端真 AI</strong>
              <button type="button" aria-label="关闭验证窗" onClick={() => closeAuthModal(false)}><X size={16} /></button>
            </header>

            {cloudAuth.verified ? (
              <div className="demo-auth-status-box">
                <p className="demo-auth-ok">
                  <ShieldCheck size={16} />
                  <span>
                    {cloudAuth.llmConfigured
                      ? `已通过${cloudAuth.tier === 'code' ? '评委提额验证' : '真人人机验证'}，所有消耗 Token 的接口已放行`
                      : '验证已通过，等待服务端绑定 ARK_API_KEY 后自动启用云端模型'}
                  </span>
                </p>
                <dl>
                  <div><dt>当前模型</dt><dd>{cloudAuth.llmModel}</dd></div>
                  <div><dt>今日剩余额度</dt><dd>{cloudAuth.remaining} / {cloudAuth.dailyLimit} 次</dd></div>
                  <div><dt>会话级别</dt><dd>{cloudAuth.tier === 'code' ? `评委高额 (${cloudAuth.sessionLabel ?? '已验证'})` : '真人免口令会话 (12h)'}</dd></div>
                </dl>
                {cloudAuth.tier !== 'code' && (
                  <details className="demo-auth-code-details">
                    <summary><KeyRound size={13} /> 我有评委提额码（升至 60 次/天）</summary>
                    <form onSubmit={(e) => void handleAuthSubmit(e)} className="demo-auth-code-inline">
                      <input
                        type="password"
                        value={passcode}
                        placeholder="输入评委提额码"
                        onChange={(e) => setPasscode(e.currentTarget.value)}
                      />
                      <button type="submit" className="demo-primary" disabled={cloudAuth.loading || !passcode.trim()}>提额</button>
                    </form>
                  </details>
                )}
                {authMsg && <p className="demo-auth-err" role="alert">{authMsg}</p>}
                <div className="demo-auth-actions">
                  <button type="button" onClick={() => closeAuthModal(false)} className="demo-primary">继续体验</button>
                  <button type="button" onClick={() => void logoutCloudAuth().then(() => closeAuthModal(false))}>退出当前会话</button>
                </div>
              </div>
            ) : (
              <div className="demo-auth-form">
                <p>{authReason || '为防止脚本刷爆 Token，所有调用大模型的接口（对话、通话调知乎、日记、持仓复盘）均需先完成 1 次人机验证。验证通过后本次请求将自动继续。'}</p>

                {cloudAuth.turnstileEnabled && cloudAuth.turnstileSiteKey ? (
                  <TurnstileWidget
                    sitekey={cloudAuth.turnstileSiteKey}
                    action={cloudAuth.turnstileAction || 'ai_unlock'}
                    resetKey={turnstileResetKey}
                    onToken={(tok) => void handleTurnstileToken(tok)}
                    onExpired={() => setAuthMsg('验证已过期，请重新勾选人机验证')}
                    onError={(msg) => setAuthMsg(msg)}
                  />
                ) : (
                  <p className="demo-auth-hint">当前环境未启用 Turnstile 站点密钥，可使用下方口令解锁或先用本地引擎体验。</p>
                )}

                {authMsg && <p className="demo-auth-err" role="alert">{authMsg}</p>}

                <details className="demo-auth-code-details" open={!cloudAuth.turnstileEnabled}>
                  <summary><KeyRound size={13} /> 评委 / 内部提额口令（可选，免人机直通 60 次/天）</summary>
                  <form onSubmit={(e) => void handleAuthSubmit(e)} className="demo-auth-code-inline">
                    <input
                      type="password"
                      value={passcode}
                      placeholder="输入评委口令（URL 带 ?code= 可免输）"
                      onChange={(e) => setPasscode(e.currentTarget.value)}
                    />
                    <button type="submit" className="demo-primary" disabled={cloudAuth.loading || !passcode.trim()}>
                      {cloudAuth.loading ? '验证中…' : '口令解锁'}
                    </button>
                  </form>
                </details>

                <div className="demo-auth-actions">
                  <button type="button" onClick={() => closeAuthModal(true)}>
                    暂不验证，本次先用本地演示引擎
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
