import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Camera,
  Check,
  ChevronRight,
  Clipboard,
  Columns2,
  Copy,
  FileText,
  GitBranch,
  Headphones,
  Inbox,
  LoaderCircle,
  Mic,
  MicOff,
  PanelLeft,
  PanelLeftClose,
  PanelRight,
  Paperclip,
  Phone,
  PhoneOff,
  Radio,
  RotateCcw,
  Sparkles,
  Speaker,
  Square,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AudioMode, CrisisHelplineDTO, FullDraftDTO, InboxImageDTO, ToolCallTraceDTO, UserTurnRequest, VoicePresetDTO } from '../../shared/apiTypes';
import { KanshanRig, type KanshanMood } from '../components/KanshanRig';
import { CallPosterBackdrop } from '../components/CallPosterBackdrop';
import { api, assetUrl, copyText, errorMessage, fileDataUrl, isBrowserDesktopMode, isElectron } from '../lib/api';

type Attachment = { id: string; dataUrl: string; label: string };
type Message = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  source: 'text' | 'voice' | 'asr';
  images?: Attachment[];
  tools?: ToolCallTraceDTO[];
  offline?: boolean;
  crisis?: boolean;
  helplines?: CrisisHelplineDTO[];
};
const demoConversation: Message[] = [
  { id: -4, role: 'user', source: 'text', text: '看看我最近的评论区，有没有值得认真回的人？' },
  {
    id: -3, role: 'assistant', source: 'text', offline: true,
    text: '我会先回王小明。他写了 126 字，说 2021 年辞职时妈妈摔了一个碗，父母有一个月没跟他说话。他问的是：你当时怎么和家里说的？是不是也吵了一架？重来还会这样选吗？可以先接住那一个月的沉默，再把你怎么跟父母算医保和现金流讲清楚。',
    tools: [{ name: 'read_comments', args: '{"mode":"demo","k":1}', ok: true, result: [{ author: '王小明', chars: 126, quote: '你当时家里是怎么同意的？' }] }],
  },
  { id: -2, role: 'user', source: 'text', text: '帮我把这段回应拉成一篇草稿框架' },
  {
    id: -1, role: 'assistant', source: 'text', offline: true,
    text: '《离开大厂第一年，正面回王小明的三个问题》已存到草稿台。第一节写第一次跟家里谈时发生了什么，第二节算只有半年缓冲期怎么办，第三节放进留任者的经验。王小明的原话标作 [c3]，可以在已存草稿里继续补你自己的细节。',
    tools: [{ name: 'write_draft', args: '{"framework":"viewpoint"}', ok: true, result: { id: 'draft-offline-demo-1', title: '离开大厂第一年，正面回王小明的三个问题' } }],
  },
];
type ThreadMode = 'main' | 'side';
type CallLayout = 'voice-only' | 'side-by-side' | 'fullscreen';
type ChatPhase = 'idle' | 'thinking' | 'tool';
type StepStatus = 'running' | 'done' | 'error';
type ChatStep = {
  id: number;
  name: string;
  label: string;
  args?: string;
  status: StepStatus;
  startedAt: number;
  endedAt?: number;
};
type VoiceBgTask = { name: string; label: string; status: StepStatus; ts: number };
type Recognition = {
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type Press = {
  released: boolean;
  cancelled: boolean;
  finish?: () => void;
  cancel?: () => void;
};

const starters = [
  { label: '看看评论区', text: '看看评论区' },
  { label: '今天热榜有什么', text: '今天热榜有什么' },
  { label: '起草一篇回答', text: '帮我起草一篇回答' },
  { label: '看看我的持仓', text: '帮我看看今天的持仓波动' },
];

const toolHumanLabels: Record<string, string> = {
  read_comments: '翻了翻评论区',
  hot_topics: '带回了一条热榜',
  zhihu_search: '在知乎上搜了搜',
  zhihu_answer: '问了知乎直答',
  zhihu_question_recommend: '找了待答问题',
  zhihu_question_answers: '翻了问题高赞回答',
  zhihu_my_favorites: '看了你的知乎收藏',
  write_draft: '整理了草稿段落',
  draft_research: '跨库收集了写作资料',
  draft_analyze: '分析了草稿素材',
  draft_generate: '生成了草稿',
  draft_rewrite_section: '改写了草稿段落',
  draft_review: '完成了五维审稿',
  draft_cross_post: '改写了多平台版本',
  reply_coach: '梳理了回复切入点',
  see_image: '仔细看了图片',
  list_skills: '查看了可用技能',
  load_skill: '加载了扩展技能',
  unload_skill: '卸载了扩展技能',
  stock_snapshot: '瞄了眼实时行情',
};

function describeTool({ name }: Pick<ToolCallTraceDTO, 'name'>): string {
  if (name.startsWith('mcp__')) return `调用了 MCP 工具（${name.replace(/^mcp__/, '').replace(/__/g, ' · ')}）`;
  return toolHumanLabels[name] ?? `调用了 ${name}`;
}

const toolActivity: Record<string, string> = {
  read_comments: '正在翻看评论区…',
  hot_topics: '正在查看知乎热榜…',
  zhihu_search: '正在知乎上搜索…',
  zhihu_answer: '正在问知乎直答…',
  zhihu_question_recommend: '正在寻找待答问题…',
  zhihu_question_answers: '正在翻看高赞回答…',
  zhihu_my_favorites: '正在查看知乎收藏…',
  write_draft: '正在整理草稿段落…',
  draft_research: '正在收集知乎与本地资料…',
  draft_analyze: '正在分析草稿素材…',
  draft_generate: '正在生成草稿…',
  draft_rewrite_section: '正在改写草稿段落…',
  draft_review: '正在五维审稿修补…',
  draft_cross_post: '正在多平台真改写…',
};

const readingTools = new Set([
  'zhihu_search', 'hot_topics', 'read_comments', 'zhihu_answer', 'zhihu_question_recommend',
  'zhihu_question_answers', 'zhihu_my_favorites', 'draft_research',
]);
const writingTools = new Set(['write_draft', 'draft_analyze', 'draft_generate', 'draft_rewrite_section', 'draft_review', 'draft_cross_post']);
const spriteAnimations = {
  speaking: { interval: 260, frames: ['anime/calling_1.png', 'anime/calling_2.png', 'anime/calling_3.png'] },
  working: { interval: 650, frames: ['anime/working.png', 'anime/working_1.png', 'anime/working_2.png'] },
  celebrating: { interval: 280, frames: ['anime/celebrating_1.png', 'anime/celebrating_2.png', 'anime/celebrating_3.png'] },
};
const stageMoods = {
  idle: { sprite: 'anime/idle.png', label: '闲置待机', motion: 'breathe' },
  dozing: { sprite: 'anime/sleeping.png', label: '桌边小憩', motion: 'sleep' },
  attentive: { sprite: 'anime/thinking.png', label: '认真听你说', motion: 'breathe' },
  working: { sprite: 'working', label: '工位工作中', motion: 'typing' },
  reading: { sprite: 'anime/reading.png', label: '翻看知乎中', motion: 'sway' },
  writing: { sprite: 'anime/writing.png', label: '落字起草中', motion: 'typing' },
  celebrating: { sprite: 'celebrating', label: '搞定啦', motion: 'celebrate' },
};
const callLayouts: Array<{ id: CallLayout; label: string }> = [
  { id: 'voice-only', label: '纯语音' },
  { id: 'side-by-side', label: '并排' },
  { id: 'fullscreen', label: '全屏' },
];

function workMood(tool?: string) {
  if (tool && readingTools.has(tool)) return 'reading';
  if (tool && writingTools.has(tool)) return 'writing';
  return 'working';
}

function useSprite(sprite: string, active: boolean) {
  const animation = sprite === 'speaking' || sprite === 'working' || sprite === 'celebrating'
    ? spriteAnimations[sprite] : undefined;
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    setFrame(0);
    if (!animation || !active) return;
    const timer = window.setInterval(() => setFrame((index) => (index + 1) % animation.frames.length), animation.interval);
    return () => window.clearInterval(timer);
  }, [animation, active]);

  return animation ? animation.frames[frame] : sprite;
}

function formatSeconds(ms: number) {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

function VoiceWave({ state }: { state: string }) {
  return (
    <div className="muse-voice-wave" data-state={state} aria-hidden="true">
      <i /><i /><i /><i /><i />
    </div>
  );
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'done') return <Check size={14} role="img" aria-label="已完成" />;
  if (status === 'error') return <AlertCircle size={14} role="img" aria-label="未完成" />;
  return <span className="muse-step-dot" role="img" aria-label="进行中" />;
}

function ToolArguments({ tools }: { tools: Array<{ name: string; args?: string; error?: string }> }) {
  return (
    <details className="muse-working-raw">
      <summary>查看底层调用参数</summary>
      {tools.map((tool, index) => (
        <div key={index} className="tool-trace-item">
          <code>{tool.name}</code>
          <pre>{tool.args ?? '暂无参数'}</pre>
          {tool.error && <span>{tool.error}</span>}
        </div>
      ))}
    </details>
  );
}

function encodePcm(chunks: Float32Array[], inputRate: number) {
  const sampleCount = chunks.reduce((total, samples) => total + samples.length, 0);
  const source = new Float32Array(sampleCount);
  let offset = 0;
  for (const samples of chunks) {
    source.set(samples, offset);
    offset += samples.length;
  }
  const ratio = inputRate / 16000;
  const length = Math.floor(sampleCount / ratio);
  const pcm = new DataView(new ArrayBuffer(length * 2));
  for (let index = 0; index < length; index++) {
    const start = Math.floor(index * ratio);
    const end = Math.min(sampleCount, Math.max(start + 1, Math.floor((index + 1) * ratio)));
    let sum = 0;
    for (let sample = start; sample < end; sample++) sum += source[sample];
    const value = Math.max(-1, Math.min(1, sum / (end - start)));
    pcm.setInt16(index * 2, value * (value < 0 ? 32768 : 32767), true);
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

export function ChatView({
  active,
  voiceLive,
  voiceState = voiceLive ? 'listening' : 'idle',
  voiceReady = true,
  voiceBusy = false,
  audioMode: suppliedAudioMode = 'speaker',
  voiceSpeaker: suppliedVoiceSpeaker = '',
  voicePresets = [],
  externalCallSidebar = false,
  offlineDemo = false,
  queuedPrompt,
  onOpenDraftTab,
  onToggleVoice,
  onInterruptVoice,
  onToggleAudioMode,
  onChangeVoiceSpeaker,
}: {
  active: boolean;
  voiceLive: boolean;
  voiceState?: string;
  voiceReady?: boolean;
  voiceBusy?: boolean;
  audioMode?: AudioMode;
  voiceSpeaker?: string;
  voicePresets?: VoicePresetDTO[];
  externalCallSidebar?: boolean;
  offlineDemo?: boolean;
  queuedPrompt?: { id: number; text: string };
  onOpenDraftTab?: () => void;
  onToggleVoice?: () => void;
  onInterruptVoice?: () => void;
  onToggleAudioMode?: () => void;
  onChangeVoiceSpeaker?: (voiceId: string) => void;
}) {
  const [thread, setThread] = useState<ThreadMode>('main');
  const [mainMessages, setMainMessages] = useState<Message[]>(() => isBrowserDesktopMode() || offlineDemo ? demoConversation : []);
  useEffect(() => {
    if (offlineDemo) setMainMessages((messages) => messages.length ? messages : demoConversation);
  }, [offlineDemo]);
  const [sideMessages, setSideMessages] = useState<Message[]>([]);
  const [liveText, setLiveText] = useState<{ user: string; assistant: string }>({ user: '', assistant: '' });
  const [lastVoiceMessage, setLastVoiceMessage] = useState<Pick<Message, 'role' | 'text'>>();
  const [callLayout, setCallLayout] = useState<CallLayout>('side-by-side');
  const [micMuted, setMicMuted] = useState(false);
  const [localAudioMode, setLocalAudioMode] = useState<AudioMode>();
  const [localVoiceSpeaker, setLocalVoiceSpeaker] = useState<string>();
  const [voiceError, setVoiceError] = useState('');
  const [voiceBgTask, setVoiceBgTask] = useState<VoiceBgTask | null>(null);
  const [stageOpen, setStageOpen] = useState(true);
  const [userActivityMs, setUserActivityMs] = useState(Date.now);
  const [isDozing, setIsDozing] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [composerRecentlyTyped, setComposerRecentlyTyped] = useState(false);
  const [celebration, setCelebration] = useState<{ kind: 'turn' | 'poke'; until: number }>();
  const [pokeBubble, setPokeBubble] = useState('');
  const [stageGaze, setStageGaze] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const stageAvatarRef = useRef<HTMLDivElement | null>(null);
  const gazeRaf = useRef(0);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [inbox, setInbox] = useState<InboxImageDTO[] | null>(null);
  const [showArtifact, setShowArtifact] = useState(false);
  const [artifactPinnedByUser, setArtifactPinnedByUser] = useState(false);
  const [latestDraft, setLatestDraft] = useState<FullDraftDTO | null>(null);
  const [copiedArtifact, setCopiedArtifact] = useState(false);
  const lastQueuedId = useRef(0);
  const [pending, setPending] = useState(false);
  const [chatSteps, setChatSteps] = useState<ChatStep[]>([]);
  const [chatPhase, setChatPhase] = useState<ChatPhase>('idle');
  const [workStartMs, setWorkStartMs] = useState(0);
  const [thinkingSince, setThinkingSince] = useState(0);
  const [workThread, setWorkThread] = useState<ThreadMode>('main');
  const [now, setNow] = useState(0);
  const [workExpanded, setWorkExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dropOver, setDropOver] = useState(false);
  const [recording, setRecording] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const [muted, setMuted] = useState<Set<number>>(() => new Set());
  const [muting, setMuting] = useState<number>();
  const [menu, setMenu] = useState<{ id: number; x: number; y: number }>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const workDetailsId = useId();
  const nextId = useRef(0);
  const nextStepId = useRef(0);
  const voiceTaskTimer = useRef<number | undefined>(undefined);
  const pokeBubbleTimer = useRef<number | undefined>(undefined);
  const pokeRevision = useRef(0);
  const micRevision = useRef(0);
  const sending = useRef(false);
  const addingRef = useRef(false);
  const forcedSpeech = useRef(false);
  const press = useRef<Press | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const streamEnd = useRef<HTMLDivElement>(null);
  const voiceText = useRef({ user: '', assistant: '' });

  const messages = thread === 'main' ? mainMessages : sideMessages;
  const hasComposerText = Boolean(text.trim());
  const justFinished = Boolean(celebration);

  function append(message: Omit<Message, 'id'>, target: ThreadMode = thread) {
    const next = { ...message, id: ++nextId.current };
    if (target === 'side') setSideMessages((current) => [...current, next]);
    else setMainMessages((current) => [...current, next]);
  }

  useEffect(
    () =>
      api.onVoiceTranscript((event) => {
        if (event.final) {
          const result = event.text.trim() || voiceText.current[event.role];
          voiceText.current[event.role] = '';
          if (result) {
            setLastVoiceMessage({ role: event.role, text: result });
            append({ role: event.role, text: result, source: 'voice' }, 'main');
          }
        } else {
          voiceText.current[event.role] += event.text;
        }
        setLiveText({ ...voiceText.current });
      }),
    [],
  );

  useEffect(() => {
    if (active) streamEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [messages, liveText, pending, active, chatSteps.length, chatPhase, callLayout, stageOpen]);

  useEffect(() => {
    if (!active || voiceLive || pending || justFinished || hasComposerText || isDozing) return;
    const remaining = Math.max(0, 45_000 - (Date.now() - userActivityMs));
    const timer = window.setTimeout(() => setIsDozing(true), remaining);
    return () => window.clearTimeout(timer);
  }, [active, voiceLive, pending, justFinished, hasComposerText, isDozing, userActivityMs]);

  useEffect(() => {
    if (!composerRecentlyTyped) return;
    const timer = window.setTimeout(() => setComposerRecentlyTyped(false), 1800);
    return () => window.clearTimeout(timer);
  }, [composerRecentlyTyped, text]);

  useEffect(() => {
    if (!celebration) return;
    const timer = window.setTimeout(() => setCelebration(undefined), Math.max(0, celebration.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [celebration]);

  useEffect(() => () => {
    ++pokeRevision.current;
    window.clearTimeout(pokeBubbleTimer.current);
  }, []);

  useEffect(() => {
    ++micRevision.current;
    if (voiceLive) {
      setMicMuted(api.getVoiceMicMuted());
      return api.onAppEvent((event) => {
        const type = typeof event === 'string' ? event : event.type;
        if (type === 'voice:mute' || (type === 'voice:state' && !isElectron())) {
          setMicMuted(typeof event !== 'string' && typeof event.muted === 'boolean' ? event.muted : api.getVoiceMicMuted());
        }
      });
    }
    voiceText.current = { user: '', assistant: '' };
    setLiveText(voiceText.current);
    setLastVoiceMessage(undefined);
    setMicMuted(false);
    setVoiceBgTask(null);
  }, [voiceLive]);

  useEffect(() => {
    let currentVoiceTask: VoiceBgTask | null = null;
    const unsubscribe = api.onTurnProgress((ev) => {
      const name = ev.name;
      if (ev.channel === 'chat') {
        if (!sending.current) return;
        if (ev.type === 'model_wait') {
          setThinkingSince(ev.ts);
          setChatPhase('thinking');
        } else if (ev.type === 'tool_start' && name) {
          const step: ChatStep = {
            id: ++nextStepId.current,
            name,
            label: describeTool({ name }),
            args: ev.args,
            status: 'running',
            startedAt: ev.ts,
          };
          setChatPhase('tool');
          setChatSteps((steps) => [...steps, step]);
        } else if (ev.type === 'tool_end' && name) {
          setChatSteps((steps) => {
            for (let index = steps.length - 1; index >= 0; index--) {
              const step = steps[index];
              if (step.name !== name || step.status !== 'running' || step.startedAt > ev.ts) continue;
              const next = [...steps];
              next[index] = { ...step, status: ev.ok === false ? 'error' : 'done', endedAt: ev.ts };
              return next;
            }
            return steps;
          });
        } else if (ev.type === 'done') {
          setChatPhase('idle');
          setChatSteps((steps) => steps.map((step) => (
            step.status === 'running' ? { ...step, status: 'done', endedAt: ev.ts } : step
          )));
        }
        return;
      }

      if (!voiceLive || !name) return;
      if (ev.type === 'tool_start') {
        window.clearTimeout(voiceTaskTimer.current);
        currentVoiceTask = { name, label: describeTool({ name }), status: 'running', ts: ev.ts };
        setVoiceBgTask(currentVoiceTask);
      } else if (
        ev.type === 'tool_end' && currentVoiceTask?.name === name &&
        currentVoiceTask.status === 'running' && ev.ts >= currentVoiceTask.ts
      ) {
        currentVoiceTask = { ...currentVoiceTask, status: ev.ok === false ? 'error' : 'done', ts: ev.ts };
        setVoiceBgTask(currentVoiceTask);
        voiceTaskTimer.current = window.setTimeout(() => {
          currentVoiceTask = null;
          setVoiceBgTask(null);
        }, 4000);
      }
    });
    return () => {
      unsubscribe();
      window.clearTimeout(voiceTaskTimer.current);
    };
  }, [voiceLive]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [pending]);

  useEffect(() => {
    if (!inbox) return;
    const refresh = () => void api.listInboxImages().then(setInbox).catch(() => {});
    window.addEventListener('focus', refresh);
    const unsubscribe = api.onAppEvent(refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [inbox !== null]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(undefined);
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', escape);
    };
  }, [menu]);

  useEffect(() => {
    if (!active || voiceLive) cancelRecording();
    const cancel = () => cancelRecording();
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [active, voiceLive]);

  function markUserActivity() {
    setUserActivityMs(Date.now());
    setIsDozing(false);
  }

  async function pokeCharacter() {
    if (voiceLive || pending || sending.current) return;
    markUserActivity();
    setCelebration({ kind: 'poke', until: Date.now() + 1800 });
    const revision = ++pokeRevision.current;
    window.clearTimeout(pokeBubbleTimer.current);
    setPokeBubble('');
    const result = await api.pokePet().catch(() => ({ reply: '我在这儿。' }));
    if (revision !== pokeRevision.current) return;
    setPokeBubble(result.reply);
    pokeBubbleTimer.current = window.setTimeout(() => setPokeBubble(''), 4500);
  }

  async function send(
    value: string,
    source: UserTurnRequest['source'],
    images: Attachment[] = [],
    target: ThreadMode = thread,
  ): Promise<boolean> {
    const clean = value.trim() || (images.length ? '看看这张图' : '');
    if (sending.current || !clean) return false;
    markUserActivity();
    setCelebration(undefined);
    sending.current = true;
    const startedAt = Date.now();
    setWorkStartMs(startedAt);
    setNow(startedAt);
    setThinkingSince(startedAt);
    setWorkThread(target);
    setChatSteps([]);
    setChatPhase('thinking');
    setWorkExpanded(false);
    setPending(true);
    setNotice('');
    setError('');
    append({ role: 'user', text: clean, source, images }, target);
    try {
      const result = await api.submitTurn({
        source,
        text: clean,
        images: images.length ? images.map((item) => item.dataUrl) : undefined,
      });
      append({
        role: 'assistant',
        text: result.reply,
        tools: result.toolCalls,
        offline: result.offline,
        crisis: result.crisis,
        helplines: result.helplines,
        source,
      }, target);
      if (result.toolCalls.length > 0) setCelebration({ kind: 'turn', until: Date.now() + 2200 });
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      sending.current = false;
      setChatPhase('idle');
      setPending(false);
    }
  }

  async function sendComposer(value = text) {
    if (addingRef.current || recording !== 'idle') return;
    if (await send(value, 'text', attachments, thread)) {
      setText((current) => (current === value ? '' : current));
      setAttachments((current) => current.filter((item) => !attachments.some((used) => used.id === item.id)));
    }
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void sendComposer();
    }
  }

  function addAttachment(image: InboxImageDTO) {
    setAttachments((current) => (current.some((item) => item.id === image.id) ? current : [...current, image]));
  }

  async function withAttachment(task: () => Promise<void>) {
    if (addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    setError('');
    try {
      await task();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  }

  async function attachFile(file: File) {
    const dataUrl = await fileDataUrl(file);
    addAttachment(await api.attachImage({ dataUrl, label: file.name || '粘贴图片' }));
  }

  function attachFiles(files: File[]) {
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    void withAttachment(async () => {
      for (const file of images) await attachFile(file);
    });
  }

  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    attachFiles(files);
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDropOver(false);
    attachFiles(Array.from(event.dataTransfer.files));
  }

  async function clipboard() {
    await withAttachment(async () => {
      const capture = await api.captureClipboardImage().catch(() => undefined);
      if (capture?.ok && capture.image) {
        addAttachment(capture.image);
        return;
      }
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read().catch(() => []);
        for (const item of items) {
          const type = item.types.find((entry) => entry.startsWith('image/'));
          if (type) {
            await attachFile(new File([await item.getType(type)], '剪贴板图片', { type }));
            return;
          }
        }
      }
      throw new Error(capture?.error || '剪贴板里没有可读取的图片。');
    });
  }

  async function screenshot() {
    await withAttachment(async () => {
      const result = await api.captureScreen();
      if (result.cancelled) return;
      if (!result.ok || !result.image) throw new Error(result.error || '刘看山未能截取屏幕。');
      addAttachment(result.image);
    });
  }

  async function toggleInbox() {
    if (inbox) {
      setInbox(null);
      return;
    }
    setError('');
    try {
      setInbox(await api.listInboxImages());
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function mute(message: Message) {
    setMenu(undefined);
    if (muting !== undefined || muted.has(message.id)) return;
    setError('');
    setMuting(message.id);
    try {
      await api.muteTopic(message.text, '对话中标记为以后别提');
      setMuted((current) => new Set(current).add(message.id));
      setNotice('这件事刘看山不再主动提。');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setMuting(undefined);
    }
  }

  function cancelRecording() {
    const session = press.current;
    if (!session) return;
    session.cancelled = true;
    press.current = null;
    session.cancel?.();
    setRecording('idle');
  }

  function stopRecording() {
    const session = press.current;
    if (!session || session.released) return;
    session.released = true;
    session.finish?.();
  }

  async function startRecording() {
    if (press.current || recording !== 'idle' || sending.current || voiceLive) return;
    const session: Press = { released: false, cancelled: false };
    press.current = session;
    setError('');
    setNotice('');
    setRecording('starting');

    const done = () => {
      if (press.current !== session) return;
      press.current = null;
      setRecording('idle');
    };
    const accept = async (transcript: string) => {
      if (session.cancelled) return;
      if (transcript.trim()) await send(transcript, 'asr', [], thread);
      else setError('刘看山没听清，可以再说一次。');
      done();
    };
    const browser = window as unknown as {
      SpeechRecognition?: new () => Recognition;
      webkitSpeechRecognition?: new () => Recognition;
    };
    const SpeechRecognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;

    function startBrowserRecognition() {
      if (!SpeechRecognition) throw new Error('语音转写未就绪，可以先用文字对话。');
      if (session.released || session.cancelled) {
        done();
        return;
      }
      const recognizer = new SpeechRecognition();
      let transcript = '';
      let failed = false;
      recognizer.lang = 'zh-CN';
      recognizer.onresult = (event) => {
        transcript = Array.from(event.results)
          .map((result) => result[0]?.transcript ?? '')
          .join('');
      };
      recognizer.onerror = (event) => {
        failed = true;
        if (!session.cancelled) setError('浏览器语音识别失败（' + event.error + '）。');
      };
      recognizer.onend = () => {
        if (failed) done();
        else void accept(transcript);
      };
      session.finish = () => {
        setRecording('transcribing');
        recognizer.stop();
      };
      session.cancel = () => recognizer.abort();
      recognizer.start();
      setRecording('recording');
    }

    try {
      const config = forcedSpeech.current ? undefined : await api.getAsrConfig().catch(() => undefined);
      if (session.cancelled || session.released) {
        done();
        return;
      }
      if ((!config?.ok && SpeechRecognition) || !navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
        startBrowserRecognition();
        return;
      }
      const media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      const stopTracks = () => media.getTracks().forEach((track) => track.stop());
      if (session.cancelled || session.released) {
        stopTracks();
        done();
        return;
      }
      session.cancel = stopTracks;
      const context = new AudioContext();
      const source = context.createMediaStreamSource(media);
      const processor = context.createScriptProcessor(2048, 1, 1);
      const silent = context.createGain();
      silent.gain.value = 0;
      const chunks: Float32Array[] = [];
      const closeAudio = () => {
        stopTracks();
        processor.disconnect();
        source.disconnect();
        silent.disconnect();
        void context.close().catch(() => {});
      };
      session.cancel = closeAudio;
      const timeout = window.setTimeout(() => stopRecording(), 60_000);
      session.cancel = () => {
        clearTimeout(timeout);
        closeAudio();
      };
      processor.onaudioprocess = (event) => chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      source.connect(processor);
      processor.connect(silent);
      silent.connect(context.destination);
      session.finish = () => {
        clearTimeout(timeout);
        closeAudio();
        session.cancel = undefined;
        if (!chunks.length) {
          done();
          return;
        }
        setRecording('transcribing');
        void (async () => {
          try {
            const result = await api.transcribeAudio(encodePcm(chunks, context.sampleRate));
            if (!result.ok) throw new Error(result.error || '刘看山没听清，可以再说一次。');
            await accept(result.text ?? '');
          } catch (cause) {
            if (!session.cancelled) {
              forcedSpeech.current = Boolean(SpeechRecognition);
              setError(errorMessage(cause) + (SpeechRecognition ? ' 再次按住可用浏览器转写。' : ''));
            }
            done();
          }
        })();
      };
      await context.resume();
      if (!session.released && !session.cancelled) setRecording('recording');
    } catch (cause) {
      session.cancel?.();
      if (!session.cancelled && !session.released && SpeechRecognition) {
        try {
          startBrowserRecognition();
          return;
        } catch {
          /* Show the microphone error below. */
        }
      }
      if (!session.cancelled) setError(errorMessage(cause));
      done();
    }
  }

  function pressPointer(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    void startRecording();
  }

  // 加载草稿：有真实草稿时自动展开右侧 Live Artifact（除非用户手动收起）
  useEffect(() => {
    if (!active) return;
    const loadDraft = () =>
      void api
        .listDrafts()
        .then((list) => {
          const head = list[0] ?? null;
          setLatestDraft(head);
          if (head && !artifactPinnedByUser) setShowArtifact(true);
        })
        .catch(() => {});
    loadDraft();
    const off = api.onAppEvent((ev) => {
      if (typeof ev === 'string' && (ev.startsWith('draft:') || ev === 'turn:done')) loadDraft();
    });
    return off;
  }, [active, artifactPinnedByUser]);

  useEffect(() => {
    if (!pending && queuedPrompt && queuedPrompt.id !== lastQueuedId.current) {
      lastQueuedId.current = queuedPrompt.id;
      setThread('main');
      void send(queuedPrompt.text, 'text', [], 'main');
    }
  }, [pending, queuedPrompt]);

  const audioMode = localAudioMode ?? suppliedAudioMode;
  const voiceSpeaker = localVoiceSpeaker ?? suppliedVoiceSpeaker;
  const currentSpeaker = voicePresets.find((preset) => preset.id === voiceSpeaker);
  const currentSpeakerLabel = currentSpeaker?.label ?? (voiceSpeaker ? '自定义音色' : '默认音色');
  const stageSpeakerLabel = currentSpeaker
    ? `${currentSpeakerLabel} · ${currentSpeaker.gender === 'male' ? '男声' : '女声'}`
    : currentSpeakerLabel;

  function runVoiceAction(action?: () => void, fallback?: () => Promise<unknown>) {
    setVoiceError('');
    if (action) action();
    else if (fallback) void fallback().catch((cause) => setVoiceError(errorMessage(cause)));
  }

  function toggleCall() {
    runVoiceAction(onToggleVoice, api.toggleVoice);
  }

  function interrupt() {
    runVoiceAction(onInterruptVoice, api.interruptVoice);
  }

  function toggleAudioMode() {
    runVoiceAction(onToggleAudioMode, async () => {
      const next = audioMode === 'speaker' ? 'headset' : 'speaker';
      await api.setAudioMode(next);
      setLocalAudioMode(next);
    });
  }

  function changeSpeaker(voiceId: string) {
    runVoiceAction(onChangeVoiceSpeaker && (() => onChangeVoiceSpeaker(voiceId)), async () => {
      const result = await api.setVoiceSpeaker(voiceId);
      if (!result.ok) throw new Error('未能切换通话音色。');
      setLocalVoiceSpeaker(result.voiceSpeaker);
    });
  }

  function toggleMic() {
    const revision = ++micRevision.current;
    const next = !micMuted;
    setVoiceError('');
    setMicMuted(next);
    void api.setVoiceMicMuted(next).catch((cause) => {
      if (revision !== micRevision.current) return;
      setMicMuted(!next);
      setVoiceError(errorMessage(cause));
    });
  }

  const activeChatStep = chatSteps.find((step) => step.status === 'running');
  const showThinkingStep = chatPhase === 'thinking' && !activeChatStep && (workExpanded || chatSteps.length > 0);
  const activeVoiceTool = voiceBgTask?.status === 'running' ? voiceBgTask.name : undefined;
  const workingHeadline = activeChatStep
    ? toolActivity[activeChatStep.name] ?? '正在调用工具…'
    : chatSteps.length && chatPhase === 'thinking' ? '正在整理回复…' : '正在整理思路…';
  const workingSubline = chatSteps.length
    ? `${chatSteps.filter((step) => step.status !== 'running').length} / ${chatSteps.length} 项工具调用已结束`
    : '等待模型回复';
  const workingMood = workMood(activeChatStep?.name);
  const restingMood = justFinished ? 'celebrating'
    : hasComposerText || (composerFocused && composerRecentlyTyped) ? 'attentive'
    : isDozing ? 'dozing' : 'idle';
  const stageMood = pending ? workingMood : restingMood;
  const { motion: stageMotionClass } = stageMoods[stageMood];
  const stageModeLabel = stageMood === 'celebrating' && celebration?.kind === 'poke' ? '互动回应' : stageMoods[stageMood].label;
  const stageRigMood: KanshanMood = stageMood === 'dozing' ? 'sleeping' : stageMood === 'attentive' ? 'thinking' : stageMood;
  const elapsedSec = formatSeconds(now - workStartMs);
  const restingCopy = {
    celebrating: celebration?.kind === 'poke'
      ? { title: '嘿，我在这儿', subtitle: '收到你的招呼啦' }
      : { title: '搞定，都放在右边了', subtitle: '可以接着聊' },
    attentive: { title: '在看你打字…', subtitle: '准备好就按 Enter 发送' },
    dozing: { title: '在桌边打盹中', subtitle: '点一下它或敲字就能叫醒' },
    idle: { title: '刘看山在桌边', subtitle: '闲置待机 · 点一下轻戳打招呼' },
  }[restingMood];
  const stageTitle = pending ? workingHeadline : restingCopy.title;
  const stageSubtitle = pending ? `已用 ${elapsedSec}s · ${chatSteps.length} 个步骤` : restingCopy.subtitle;
  const stageToggleLabel = stageOpen ? '收起陪伴舞台' : '展开陪伴舞台';
  const speaking = voiceState === 'speaking';
  const connecting = voiceState === 'connecting';
  const waveState = speaking ? 'speaking' : activeVoiceTool || pending ? 'working' : connecting ? 'connecting' : micMuted ? 'muted' : 'listening';
  const voiceStateText = {
    speaking: '看山说话中',
    working: '后台处理中',
    connecting: '连接中…',
    muted: '麦克风已静音',
    listening: '正在聆听',
  }[waveState];
  const voiceRigMood: KanshanMood = {
    speaking: 'speaking' as const,
    working: (activeVoiceTool ? 'working' : workingMood) as KanshanMood,
    connecting: 'thinking' as const,
    muted: 'muted' as const,
    listening: 'calling' as const,
  }[waveState];
  const currentRigMood: KanshanMood = voiceLive ? voiceRigMood : stageRigMood;
  const presenceTone = voiceLive ? waveState : pending ? 'working' : 'idle';
  const presenceStatusText = voiceLive
    ? `${voiceStateText} · ${currentSpeakerLabel}`
    : pending ? workingHeadline : thread === 'side' ? 'Side Chat · 独立分支' : '在听你说';
  const showPersistentStage = voiceLive
    ? (!externalCallSidebar && callLayout === 'side-by-side')
    : (!externalCallSidebar && stageOpen);
  const voiceFullscreen = voiceLive && !externalCallSidebar && callLayout === 'fullscreen';
  const stageLayout = voiceLive ? `${callLayout} call-zoom-enter` : `side-by-side ${pending ? 'companion-working' : 'companion-idle'}`;
  const captions = liveText.user || liveText.assistant
    ? (['user', 'assistant'] as const).filter((role) => liveText[role]).map((role) => ({ role, text: liveText[role] }))
    : lastVoiceMessage ? [lastVoiceMessage] : [];
  const micLabel = micMuted ? '已静音' : '静音';
  const MicIcon = micMuted ? MicOff : Mic;
  const CallIcon = voiceLive ? PhoneOff : Phone;

  const contextMessage = menu && messages.find((item) => item.id === menu.id);
  const latestToolOutput = [...messages].reverse().find((m) => m.tools?.length)?.tools?.[0];

  useEffect(() => () => {
    if (gazeRaf.current) cancelAnimationFrame(gazeRaf.current);
  }, []);

  function trackStageGaze(event: PointerEvent<HTMLDivElement>) {
    if (!showPersistentStage && !voiceFullscreen) return;
    const { clientX, clientY } = event;
    if (gazeRaf.current) return;
    gazeRaf.current = requestAnimationFrame(() => {
      gazeRaf.current = 0;
      const rect = stageAvatarRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.44;
      const nx = Math.max(-1, Math.min(1, (clientX - cx) / 260));
      const ny = Math.max(-1, Math.min(1, (clientY - cy) / 220));
      setStageGaze((prev) => (Math.abs(prev.x - nx) < 0.04 && Math.abs(prev.y - ny) < 0.04 ? prev : { x: nx, y: ny }));
    });
  }

  return (
    <div
      className={'muse-chat-layout' + (showArtifact ? ' with-artifact' : '')}
      onPointerMove={trackStageGaze}
      onPointerLeave={() => setStageGaze({ x: 0, y: 0 })}
    >
      <section className="chat-view" aria-label="与刘看山对话">
        <header className="muse-chat-header">
          <div className="muse-chat-presence">
            <div className="muse-presence-avatar">
              <KanshanRig mood={currentRigMood} compact aria-label="" />
              <span className={`muse-presence-dot ${presenceTone}`} />
            </div>
            <div className="muse-presence-meta">
              <strong>刘看山</strong>
              <span className="muse-presence-status">{presenceStatusText}</span>
            </div>
          </div>
          <div className="muse-chat-header-controls">
            <div className="segmented" role="group" aria-label="会话分支">
              <button
                type="button"
                aria-pressed={thread === 'main'}
                onClick={() => setThread('main')}
              >
                主对话
              </button>
              <button
                type="button"
                aria-pressed={thread === 'side'}
                onClick={() => setThread('side')}
              >
                <GitBranch /> Side Chat{sideMessages.length ? ` · ${sideMessages.length}` : ''}
              </button>
            </div>
            {thread === 'side' && sideMessages.length > 0 && (
              <button
                type="button"
                className="muse-header-icon-btn"
                title="清空侧聊"
                aria-label="清空侧聊"
                onClick={() => setSideMessages([])}
              >
                <RotateCcw />
              </button>
            )}
            {!voiceLive && (
              <button
                type="button"
                className="muse-header-icon-btn"
                title={stageToggleLabel}
                aria-label="陪伴舞台"
                aria-pressed={stageOpen}
                onClick={() => setStageOpen((open) => !open)}
              >
                <PanelLeft />
              </button>
            )}
            <button
              type="button"
              className="muse-header-icon-btn"
              title="图片收件箱"
              aria-label="图片收件箱"
              aria-expanded={Boolean(inbox)}
              onClick={() => void toggleInbox()}
            >
              <Inbox />
            </button>
            <button
              type="button"
              className="muse-header-icon-btn"
              title="实时产物"
              aria-label="实时产物"
              aria-pressed={showArtifact}
              onClick={() => {
                setArtifactPinnedByUser(true);
                setShowArtifact((v) => !v);
              }}
            >
              <PanelRight />
              {latestDraft && <span className="muse-dot-indicator" aria-hidden="true" />}
            </button>
            <button
              type="button"
              className={'muse-call-trigger' + (voiceLive ? ' live' : '')}
              aria-pressed={voiceLive}
              title={!voiceLive && !voiceReady ? '实时语音未就绪' : undefined}
              disabled={voiceBusy || (!voiceLive && !voiceReady)}
              onClick={toggleCall}
            >
              <CallIcon />
              <span>{voiceLive ? '挂断' : '通话'}</span>
            </button>
          </div>
        </header>

        {voiceLive && !externalCallSidebar && callLayout === 'voice-only' && (
          <section className="muse-voice-bar" aria-label="实时语音通话">
            <KanshanRig mood={voiceRigMood} compact className="muse-voice-mini-avatar" aria-label="" />
            <div className="muse-voice-bar-meta">
              <strong>{voiceStateText}</strong>
              {voiceBgTask && (
                <span className="muse-voice-bg-pill" data-status={voiceBgTask.status}>
                  <StepIcon status={voiceBgTask.status} /> {voiceBgTask.label}
                </span>
              )}
            </div>
            <VoiceWave state={waveState} />
            <div className="muse-voice-bar-actions">
              <button type="button" className="muse-header-icon-btn" aria-label={micMuted ? '取消静音' : '静音'} title={micLabel} aria-pressed={micMuted} disabled={connecting} onClick={toggleMic}>
                <MicIcon />
              </button>
              {speaking && (
                <button type="button" className="muse-header-icon-btn" aria-label="打断" title="打断" disabled={voiceBusy} onClick={interrupt}>
                  <Square />
                </button>
              )}
              <button type="button" className="muse-header-icon-btn" aria-label="并排显示" title="并排显示" onClick={() => setCallLayout('side-by-side')}>
                <Columns2 />
              </button>
              <button type="button" className="muse-hangup-btn" aria-label="挂断" title="挂断" disabled={voiceBusy} onClick={toggleCall}>
                <PhoneOff /> <span>挂断</span>
              </button>
            </div>
          </section>
        )}

        {voiceError && <p className="feedback error" role="alert">{voiceError}</p>}

        {inbox && (
          <div className="inbox-tray" aria-label="图片收件箱">
            {inbox.length ? (
              inbox.map((image) => (
                <button
                  type="button"
                  key={image.id}
                  className="thumbnail"
                  onClick={() => addAttachment(image)}
                  title={'添加 ' + image.label}
                >
                  <img src={image.dataUrl} alt={image.label} />
                  <span>{image.label}</span>
                </button>
              ))
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                刘看山还没收到图片，可直接拖图到下方输入框或桌宠身上。
              </p>
            )}
          </div>
        )}

        <div className={'muse-chat-body' + (showPersistentStage ? ' voice-split' : '') + (voiceFullscreen ? ' voice-full' : '')}>
          {(showPersistentStage || voiceFullscreen) && (
            <section className={'muse-voice-stage ' + stageLayout + (voiceLive ? ' has-call-poster' : '')} aria-label={voiceLive ? '实时语音通话舞台' : '刘看山陪伴舞台'}>
              {voiceLive ? (
                <>
                  <CallPosterBackdrop
                    imageRelPath="covers/cover_3d_listen.png"
                    videoRelPath="covers/cover_3d_talk.mp4"
                    animate={speaking}
                    className={`muse-voice-poster-bg${speaking ? ' speaking' : ''}`}
                  >
                    <div className="muse-voice-poster-scrim" />
                  </CallPosterBackdrop>
                  <div className="muse-voice-stage-top">
                    <div className="muse-voice-modes segmented" role="group" aria-label="通话布局">
                      {callLayouts.map((layout) => (
                        <button
                          key={layout.id}
                          type="button"
                          aria-pressed={callLayout === layout.id}
                          onClick={() => setCallLayout(layout.id)}
                        >
                          {layout.label}
                        </button>
                      ))}
                    </div>
                    <select
                      className="muse-voice-speaker-select"
                      aria-label="通话音色"
                      value={voiceSpeaker}
                      disabled={voiceBusy || !voicePresets.length}
                      onChange={(event) => changeSpeaker(event.currentTarget.value)}
                    >
                      {!currentSpeaker && <option value={voiceSpeaker} disabled>{currentSpeakerLabel}</option>}
                      {voicePresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label} · {preset.gender === 'male' ? '男声' : '女声'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="muse-voice-stage-center poster-center">
                    <strong className="muse-voice-state-label" role="status">{waveState === 'muted' ? '通话中' : voiceStateText}</strong>
                    <span className="muse-voice-state-sub">
                      {micMuted
                        ? '麦克风已静音'
                        : audioMode === 'headset' ? '耳机真打断 · 随时可插话' : '外放防自激 · 播完继续听'}
                    </span>
                    <VoiceWave state={waveState} />
                    {voiceBgTask && (
                      <div className="muse-voice-bg-task" data-status={voiceBgTask.status} role="status">
                        {voiceBgTask.status === 'running'
                          ? <LoaderCircle className="spin" size={14} aria-hidden="true" />
                          : <StepIcon status={voiceBgTask.status} />}
                        <span>后台处理 · {voiceBgTask.label}</span>
                      </div>
                    )}
                    {voiceFullscreen && (
                      <div className="muse-voice-caption-box" aria-label="实时字幕" role="log">
                        {captions.map(({ role, text: caption }) => (
                          <p key={role}><small>{role === 'user' ? '你' : '刘看山'}</small> {caption}</p>
                        ))}
                        {!captions.length && <p>实时字幕将在这里显示</p>}
                      </div>
                    )}
                  </div>
                  <div className="muse-voice-controls">
                    <button
                      type="button"
                      className={'muse-ctrl-btn' + (micMuted ? ' active' : '')}
                      aria-pressed={micMuted}
                      disabled={connecting}
                      onClick={toggleMic}
                    >
                      <MicIcon /> <span>{micLabel}</span>
                    </button>
                    <button
                      type="button"
                      className={'muse-ctrl-btn' + (audioMode === 'headset' ? ' active' : '')}
                      aria-pressed={audioMode === 'headset'}
                      disabled={voiceBusy}
                      onClick={toggleAudioMode}
                    >
                      {audioMode === 'headset' ? <Headphones /> : <Speaker />}
                      <span>{audioMode === 'headset' ? '耳机' : '外放'}</span>
                    </button>
                    <button type="button" className="muse-ctrl-btn interrupt" disabled={!speaking || voiceBusy} onClick={interrupt}>
                      <Square /> <span>打断</span>
                    </button>
                    <button type="button" className="muse-ctrl-btn hangup" disabled={voiceBusy} onClick={toggleCall}>
                      <PhoneOff /> <span>挂断</span>
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="muse-voice-stage-top">
                    <span className="muse-stage-mode-pill" data-mood={stageMood}>{stageModeLabel}</span>
                    <button
                      type="button"
                      className="muse-header-icon-btn"
                      title="收起陪伴舞台"
                      aria-label="收起陪伴舞台"
                      onClick={() => setStageOpen(false)}
                    >
                      <PanelLeftClose />
                    </button>
                  </div>
                  <div className="muse-voice-stage-center" ref={stageAvatarRef}>
                    <button
                      type="button"
                      className={'muse-voice-avatar-wrap' + (pending ? '' : ' interactive')}
                      data-state={stageMood}
                      data-motion={stageMotionClass}
                      aria-label="戳一下刘看山"
                      aria-disabled={pending}
                      onClick={() => void pokeCharacter()}
                    >
                      <span className="muse-voice-halo" aria-hidden="true" />
                      <KanshanRig mood={stageRigMood} gaze={stageGaze} className="muse-voice-avatar-img" aria-label="刘看山" />
                    </button>
                    {!pending && pokeBubble && <div className="muse-stage-speech" role="status">{pokeBubble}</div>}
                    <h3 className="muse-voice-state-label">{stageTitle}</h3>
                    <p className="muse-voice-state-sub">{stageSubtitle}</p>
                    {pending && (
                      <div className="muse-stage-work-log">
                        <ul className="muse-step-list" aria-label="最近工作步骤">
                          {chatSteps.slice(-3).map((step) => (
                            <li key={step.id} data-status={step.status}>
                              <StepIcon status={step.status} />
                              <span>{step.label}</span>
                              <span className="muse-step-time tnum">{formatSeconds((step.endedAt ?? now) - step.startedAt)}s</span>
                            </li>
                          ))}
                          {!chatSteps.length && (
                            <li data-status="running">
                              <StepIcon status="running" />
                              <span>{workingHeadline}</span>
                              <span className="muse-step-time tnum">{elapsedSec}s</span>
                            </li>
                          )}
                        </ul>
                      </div>
                    )}
                  </div>
                  <div className="muse-stage-footer">
                    <button
                      type="button"
                      className="muse-stage-call-btn"
                      disabled={voiceBusy || !voiceReady}
                      title={voiceReady ? undefined : '实时语音未就绪'}
                      onClick={toggleCall}
                    >
                      <Phone size={15} /> <span>发起通话</span> <small>{stageSpeakerLabel}</small>
                    </button>
                    <button type="button" className="muse-stage-poke-btn" disabled={pending} onClick={() => void pokeCharacter()}>
                      <Sparkles size={14} /> 戳一下
                    </button>
                  </div>
                </>
              )}
            </section>
          )}

          {!voiceFullscreen && (
            <div className="muse-chat-main-col">
              <div className="message-stream" aria-label="对话记录" role="log">
                <div className="message-stream-inner">
                  {!messages.length && (thread === 'side' || (!liveText.assistant && !liveText.user)) && (
                    <div className="chat-welcome">
                      {!showPersistentStage && (
                        <KanshanRig
                          mood={thread === 'side' ? 'thinking' : 'idle'}
                          className="chat-welcome-rig"
                          aria-label=""
                        />
                      )}
                      <h2>{thread === 'side' ? '临时 Side Chat' : '刘看山在。'}</h2>
                      <p>
                        {thread === 'side'
                          ? '单独聊一个点子，或查一件事。'
                          : '聊聊、发张图，或请刘看山起草一篇回答。'}
                      </p>
                      <div className="chat-welcome-starters" aria-label="快速开场">
                        {starters.map((starter) => (
                          <button
                            type="button"
                            className="button chip"
                            key={starter.label}
                            disabled={pending || adding || recording !== 'idle'}
                            onClick={() => void sendComposer(starter.text)}
                          >
                            {starter.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {messages.map((message) => (
                    <article
                      key={message.id}
                      className={'message ' + message.role + (message.crisis ? ' crisis' : '')}
                      onContextMenu={
                        message.role === 'assistant' && !muted.has(message.id)
                          ? (event) => {
                              event.preventDefault();
                              setMenu({
                                id: message.id,
                                x: Math.max(8, Math.min(event.clientX, window.innerWidth - 186)),
                                y: Math.max(8, Math.min(event.clientY, window.innerHeight - 56)),
                              });
                            }
                          : undefined
                      }
                    >
                      <header>
                        <strong>{message.role === 'assistant' ? '刘看山' : '你'}</strong>
                        {message.source !== 'text' && (
                          <span className="subtle-label">{message.source === 'voice' ? '实时语音' : '语音转写'}</span>
                        )}
                        {message.offline && <span className="subtle-label">离线回复</span>}
                      </header>
                      {Boolean(message.images?.length) && (
                        <div className="message-images">
                          {message.images?.map((image) => (
                            <img key={image.id} src={image.dataUrl} alt={image.label} />
                          ))}
                        </div>
                      )}
                      {message.role === 'assistant' && message.source !== 'voice'
                        ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>
                        : <p>{message.text}</p>}

                      {Boolean(message.helplines?.length) && (
                        <ul className="crisis-helplines" aria-label="援助热线">
                          {message.helplines?.map((helpline) => (
                            <li key={helpline.label + helpline.number}>
                              <div>
                                <strong>{helpline.label}</strong>
                                <small>{helpline.note}</small>
                              </div>
                              <span>
                                {helpline.number.split('/').map((number, index) => (
                                  <span key={number}>
                                    {index > 0 && ' / '}
                                    <a href={`tel:${number.replace(/[^\d+]/g, '')}`}>{number.trim()}</a>
                                  </span>
                                ))}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {message.tools && message.tools.length > 0 && (
                        <details className="tool-disclosure">
                          <summary>
                            <Wrench style={{ width: 13, height: 13 }} />
                            <span>刘看山{message.tools.map(describeTool).join('，')}</span>
                            <ChevronRight style={{ width: 13, height: 13, marginInlineStart: 'auto' }} />
                          </summary>
                          <div className="tool-disclosure-body">
                            <ul className="muse-step-list">
                              {message.tools.map((tool, index) => (
                                <li key={index} data-status={tool.ok ? 'done' : 'error'}>
                                  <StepIcon status={tool.ok ? 'done' : 'error'} />
                                  <span>{describeTool(tool)}</span>
                                </li>
                              ))}
                            </ul>
                            <ToolArguments tools={message.tools} />
                          </div>
                        </details>
                      )}

                      {message.role === 'assistant' && (
                        <div className="message-footer">
                          <button
                            type="button"
                            className="button text-button mute-action"
                            disabled={muted.has(message.id) || muting !== undefined}
                            onClick={() => void mute(message)}
                          >
                            <VolumeX />
                            {muted.has(message.id) ? '已记下边界' : '以后别提这个'}
                          </button>
                        </div>
                      )}
                    </article>
                  ))}

                  {thread === 'main' &&
                    (['user', 'assistant'] as const).map(
                      (role) =>
                        liveText[role] && (
                          <article key={role} className={'message ' + role}>
                            <header>
                              <strong>{role === 'user' ? '你' : '刘看山'}</strong>
                              <span className="subtle-label">
                                <Radio /> 实时字幕
                              </span>
                            </header>
                            <p>{liveText[role]}</p>
                          </article>
                        ),
                    )}

                  {pending && workThread === thread && (
                    <div className="muse-working-card">
                      <button
                        type="button"
                        className="muse-working-head"
                        aria-expanded={workExpanded}
                        aria-controls={chatSteps.length ? workDetailsId : undefined}
                        onClick={() => setWorkExpanded((expanded) => !expanded)}
                      >
                        <KanshanRig mood={stageRigMood} compact className="muse-working-avatar" aria-label="" />
                        <div className="muse-working-summary">
                          <strong>{workingHeadline}</strong>
                          <span>{workingSubline}</span>
                        </div>
                        <span className="muse-working-elapsed tnum" aria-hidden="true">{elapsedSec}s</span>
                        <ChevronRight className={'muse-working-chevron' + (workExpanded ? ' open' : '')} />
                      </button>
                      {(workExpanded || chatSteps.length > 0) && (
                        <div className="muse-working-steps">
                          <ul className="muse-step-list">
                            {chatSteps.map((step) => (
                              <li key={step.id} data-status={step.status}>
                                <StepIcon status={step.status} />
                                <span>{step.label}</span>
                                <span className="muse-step-time tnum" aria-hidden="true">{formatSeconds((step.endedAt ?? now) - step.startedAt)}s</span>
                              </li>
                            ))}
                            {showThinkingStep && (
                              <li data-status="running">
                                <StepIcon status="running" />
                                <span>正在整理回复…</span>
                                <span className="muse-step-time tnum" aria-hidden="true">{formatSeconds(now - thinkingSince)}s</span>
                              </li>
                            )}
                          </ul>
                          <div id={workDetailsId} hidden={!workExpanded || !chatSteps.length}>
                            {chatSteps.length > 0 && <ToolArguments tools={chatSteps} />}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  <div ref={streamEnd} />
                </div>
              </div>

              {/* 悬浮圆角对话输入底座 */}
              <div className="composer-dock">
                <div className="composer-dock-inner">
                  {(error || notice) && (
                    <p className={error ? 'feedback error' : 'feedback'} role={error ? 'alert' : 'status'}>
                      {error || notice}
                    </p>
                  )}
                  <form
                    className={dropOver ? 'composer drop-over' : 'composer'}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void sendComposer();
                    }}
                    onDragOver={(event) => {
                      if (event.dataTransfer.types.includes('Files')) {
                        event.preventDefault();
                        setDropOver(true);
                      }
                    }}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(false);
                    }}
                    onDrop={drop}
                  >
                    {attachments.length > 0 && (
                      <div className="attachment-list">
                        {attachments.map((image) => (
                          <div key={image.id} className="attachment">
                            <img src={image.dataUrl} alt={image.label} />
                            <span>{image.label}</span>
                            <button
                              className="icon-button"
                              type="button"
                              aria-label={'移除 ' + image.label}
                              onClick={() => setAttachments((current) => current.filter((entry) => entry.id !== image.id))}
                            >
                              <X />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <textarea
                      ref={input}
                      aria-label="给刘看山留言"
                      placeholder={thread === 'side' ? '在 Side Chat 里随口问一句…' : '和刘看山聊聊，拖入图片或直接说…'}
                      value={text}
                      onChange={(event) => {
                        markUserActivity();
                        setComposerRecentlyTyped(true);
                        setText(event.target.value);
                      }}
                      onFocus={() => {
                        markUserActivity();
                        setComposerFocused(true);
                      }}
                      onBlur={() => {
                        setComposerFocused(false);
                        setComposerRecentlyTyped(false);
                      }}
                      onKeyDown={handleKey}
                      onPaste={paste}
                      rows={2}
                    />
                    <div className="composer-controls">
                      <div className="inline">
                        <input
                          hidden
                          ref={fileInput}
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={(event) => {
                            attachFiles(Array.from(event.target.files ?? []));
                            event.target.value = '';
                          }}
                        />
                        <button
                          type="button"
                          className="composer-tool-btn"
                          aria-label="添加图片"
                          title="从本地选图"
                          disabled={adding}
                          onClick={() => fileInput.current?.click()}
                        >
                          <Paperclip />
                        </button>
                        <button
                          type="button"
                          className="composer-tool-btn"
                          title="读取剪贴板里的图片"
                          disabled={adding}
                          onClick={() => void clipboard()}
                        >
                          <Clipboard /> 剪贴板
                        </button>
                        <button
                          type="button"
                          className="composer-tool-btn"
                          title="二次确认后截屏给刘看山看"
                          disabled={adding}
                          onClick={() => void screenshot()}
                        >
                          <Camera /> 截屏
                        </button>
                        <button
                          type="button"
                          className="composer-tool-btn hold-button"
                          aria-pressed={recording !== 'idle'}
                          title={voiceLive ? '关闭实时语音后可按住说话' : '按住录音，松开发送'}
                          disabled={pending || voiceLive || recording === 'transcribing'}
                          onPointerDown={pressPointer}
                          onPointerUp={stopRecording}
                          onPointerCancel={cancelRecording}
                          onLostPointerCapture={stopRecording}
                          onKeyDown={(event) => {
                            if (event.key === ' ' || event.key === 'Enter') {
                              event.preventDefault();
                              if (!event.repeat) void startRecording();
                            }
                          }}
                          onKeyUp={(event) => {
                            if (event.key === ' ' || event.key === 'Enter') {
                              event.preventDefault();
                              stopRecording();
                            }
                          }}
                        >
                          <Mic />
                          {recording === 'recording'
                            ? '松开发送'
                            : recording === 'starting'
                              ? '打开麦克风…'
                              : recording === 'transcribing'
                                ? '转写中…'
                                : '按住说'}
                        </button>
                      </div>
                      <button
                        type="submit"
                        className="button primary send-button"
                        aria-label="发送"
                        disabled={pending || adding || recording !== 'idle' || (!text.trim() && !attachments.length)}
                      >
                        <ArrowUp />
                      </button>
                    </div>
                  </form>
                  <p className="composer-hint">
                    <span>支持粘贴或拖入图片 · 右键看山回复可设「以后别提」</span>
                    <span>Enter 发送 · Shift+Enter 换行</span>
                  </p>
                </div>
              </div>

            </div>
          )}
        </div>

        {!voiceFullscreen && menu && contextMessage && (
          <div
            className="context-menu"
            style={{ left: menu.x, top: menu.y }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button type="button" className="button ghost" autoFocus onClick={() => void mute(contextMessage)}>
              <VolumeX /> 以后别提这个
            </button>
          </div>
        )}
      </section>

      {showArtifact && (
        <aside className="muse-artifact-pane" aria-label="实时产物画布">
          <div className="muse-artifact-head">
            <div className="inline">
              <FileText />
              <strong style={{ fontSize: '0.86rem' }}>实时产物</strong>
            </div>
            <div className="inline">
              {latestDraft && (
                <button
                  type="button"
                  className="button ghost"
                  style={{ minHeight: 28, padding: '0 9px', fontSize: '0.76rem' }}
                  title="自动去掉 [cXX]/[uXX] 内部标注，可直接粘贴到知乎"
                  onClick={() => {
                    void api
                      .formatDraftForPublish({ draft: latestDraft, mode: 'clean' })
                      .then((res) => copyText(res.markdown))
                      .catch(() => copyText(latestDraft.markdown.replace(/[ \t]*\[(?:[cu]\d+)\]/gi, '')))
                      .then(() => {
                        setCopiedArtifact(true);
                        window.setTimeout(() => setCopiedArtifact(false), 1800);
                      });
                  }}
                >
                  <Copy /> {copiedArtifact ? '已复制纯净版' : '复制纯净版'}
                </button>
              )}
              {onOpenDraftTab && (
                <button
                  type="button"
                  className="button chip"
                  style={{ minHeight: 28, padding: '0 10px', fontSize: '0.75rem' }}
                  onClick={onOpenDraftTab}
                >
                  完整草稿台
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label="收起产物栏"
                onClick={() => {
                  setArtifactPinnedByUser(true);
                  setShowArtifact(false);
                }}
              >
                <X />
              </button>
            </div>
          </div>

          <div className="muse-artifact-body">
            {latestDraft ? (
              <div className="muse-artifact-doc muse-artifact-markdown">
                <div className="inline" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                  <span className="tag accent">最新草稿</span>
                  <small className="muted">发布权 100% 在你</small>
                </div>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{latestDraft.markdown}</ReactMarkdown>
              </div>
            ) : (
              <div className="muse-artifact-empty">
                <img src={assetUrl('anime/writing.png')} alt="" />
                <h3>边聊边落字</h3>
                <p className="muted" style={{ fontSize: '0.82rem', maxWidth: '28ch' }}>
                  说一句「帮我起草一篇回答」，草稿会实时落在这里，随时可以打断说“第二段改一下”。
                </p>
              </div>
            )}

            {latestToolOutput && (
              <div className="inset-card" style={{ marginTop: 12 }}>
                <small className="muted">最近一次能力调用 · {describeTool(latestToolOutput)}</small>
                <p className="preserve-lines" style={{ fontSize: '0.77rem', margin: '6px 0 0' }}>
                  {typeof latestToolOutput.result === 'string'
                    ? latestToolOutput.result.slice(0, 220)
                    : JSON.stringify(latestToolOutput.result ?? latestToolOutput.error ?? '', null, 2).slice(0, 260)}
                </p>
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
