import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Headphones,
  MessageSquare,
  Mic,
  MicOff,
  PanelRightClose,
  Phone,
  PhoneCall,
  PhoneOff,
  Sparkles,
  Speaker,
  Square,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import type { AudioMode, DesktopCallPhase, PetBubbleDTO, VoicePresetDTO } from '../../shared/apiTypes';
import type { VoiceTranscript } from '../lib/api';
import { getDemoSpeechSource, subscribeDemoSpeechSource, type DemoSpeechSource } from '../lib/offlineSpeech';
import { CallPosterBackdrop } from './CallPosterBackdrop';
import {
  CALL_SIDEBAR_DEFAULT_WIDTH,
  CALL_SIDEBAR_MAX_WIDTH,
  CALL_SIDEBAR_MIN_WIDTH,
  callBackdropSpec,
  callSceneMeta,
  clampCallSidebarWidth,
  formatCallDuration,
  formatCallStateLabel,
  partitionCallActions,
  resolveCallBackdropMedia,
  resolveCallMotionMode,
} from '../lib/callPresentation';

export interface WebCallSidebarProps {
  incoming: { bubble: PetBubbleDTO; seq: number } | null;
  callSeq: number;
  width: number;
  resizing: boolean;
  voiceLive: boolean;
  voiceState: string;
  voiceBusy: boolean;
  audioMode: AudioMode;
  micMuted: boolean;
  voiceSpeaker: string;
  voicePresets: VoicePresetDTO[];
  startedAt: number | null;
  transcripts: VoiceTranscript[];
  callTools?: Array<{ name: string; ok: boolean }>;
  callReplyPending?: boolean;
  demoAudioMode?: boolean;
  onSendCallTurn?: (text: string) => void;
  onJumpRealExperience?: () => void;
  onChatTab: boolean;
  onWidthChange: (width: number) => void;
  onResizeStateChange: (resizing: boolean) => void;
  onResetWidth: () => void;
  onIncomingAction: (actionId: string) => void;
  onDismissIncoming: () => void;
  onCollapseActive: () => void;
  onToggleMic: () => void;
  onToggleAudioMode: () => void;
  onInterrupt: () => void;
  onHangup: () => void;
  onChangeSpeaker: (voiceId: string) => void;
  onOpenChatTab: () => void;
}

function toCallPhase(incoming: boolean, voiceState: string): DesktopCallPhase {
  if (incoming) return 'incoming';
  if (voiceState === 'connecting') return 'connecting';
  if (voiceState === 'speaking') return 'speaking';
  if (voiceState === 'error') return 'error';
  return 'listening';
}

export function WebCallSidebar({
  incoming,
  callSeq,
  width,
  resizing,
  voiceLive,
  voiceState,
  voiceBusy,
  audioMode,
  micMuted,
  voiceSpeaker,
  voicePresets,
  startedAt,
  transcripts,
  callTools = [],
  callReplyPending = false,
  demoAudioMode = false,
  onSendCallTurn,
  onJumpRealExperience,
  onChatTab,
  onWidthChange,
  onResizeStateChange,
  onResetWidth,
  onIncomingAction,
  onDismissIncoming,
  onCollapseActive,
  onToggleMic,
  onToggleAudioMode,
  onInterrupt,
  onHangup,
  onChangeSpeaker,
  onOpenChatTab,
}: WebCallSidebarProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [callInput, setCallInput] = useState('');
  const [speechListening, setSpeechListening] = useState(false);
  const [speechSource, setSpeechSource] = useState<DemoSpeechSource>(getDemoSpeechSource);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const speechRef = useRef<{ stop: () => void } | null>(null);

  useEffect(() => subscribeDemoSpeechSource(setSpeechSource), []);

  const CALL_TOOL_LABELS: Record<string, string> = {
    hot_topics: '知乎热榜',
    zhihu_search: '知乎搜索',
    read_comments: '读者评论',
    zhihu_answer: '知乎直答',
    write_draft: '实时落草稿',
    stock_snapshot: '持仓纪律',
    save_memory: '记入纸条',
  };

  function submitCallLine(rawText?: string) {
    const line = (rawText ?? callInput).trim();
    if (!line || !onSendCallTurn || callReplyPending) return;
    if (!rawText) setCallInput('');
    onSendCallTurn(line);
  }

  function startBrowserSpeechOnce() {
    if (!onSendCallTurn || callReplyPending) return;
    if (speechListening) {
      speechRef.current?.stop();
      setSpeechListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.onresult = (event) => {
      const spoken = event.results?.[0]?.[0]?.transcript?.trim();
      if (spoken) submitCallLine(spoken);
    };
    rec.onerror = () => setSpeechListening(false);
    rec.onend = () => {
      speechRef.current = null;
      setSpeechListening(false);
    };
    speechRef.current = rec;
    setSpeechListening(true);
    try {
      rec.start();
    } catch {
      setSpeechListening(false);
    }
  }
  const isIncoming = Boolean(incoming);
  const bubble = incoming?.bubble;
  const phase = toCallPhase(isIncoming, voiceState);
  const sceneMeta = useMemo(() => callSceneMeta(bubble?.callMeta?.scene), [bubble?.callMeta?.scene]);
  const backdrop = useMemo(() => callBackdropSpec(bubble?.callMeta?.scene), [bubble?.callMeta?.scene]);
  const motionMode = resolveCallMotionMode(phase);
  const media = useMemo(() => resolveCallBackdropMedia(backdrop, motionMode), [backdrop, motionMode]);
  const actions = useMemo(() => partitionCallActions(bubble?.actions), [bubble?.actions]);
  const stateLabel = formatCallStateLabel(phase, micMuted);

  useEffect(() => {
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [isIncoming, voiceLive, callSeq]);

  const totalTtl = bubble?.ttlMs ?? 30_000;
  const expiresAt = bubble?.callMeta?.expiresAt ?? (nowMs + totalTtl);
  const remainMs = Math.max(0, expiresAt - nowMs);
  const remainSec = Math.ceil(remainMs / 1000);
  const remainRatio = Math.max(0, Math.min(1, remainMs / Math.max(1000, totalTtl)));

  const durationText = startedAt ? formatCallDuration(nowMs - startedAt) : '00:00';
  const isSpeaking = phase === 'speaking';
  const isConnecting = phase === 'connecting';
  const waveState = isSpeaking ? 'speaking' : isConnecting ? 'connecting' : micMuted ? 'muted' : 'listening';
  const animKey = isIncoming ? `in-${incoming!.seq}` : `call-${callSeq}`;

  function startResize(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startWidth: width };
    onResizeStateChange(true);
  }

  function moveResize(e: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const delta = drag.startX - e.clientX;
    onWidthChange(clampCallSidebarWidth(drag.startWidth + delta, window.innerWidth));
  }

  function endResize(e: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    onResizeStateChange(false);
  }

  function keyResize(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onWidthChange(clampCallSidebarWidth(width + 16, window.innerWidth));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onWidthChange(clampCallSidebarWidth(width - 16, window.innerWidth));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onResetWidth();
    }
  }

  function onBodyPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (resizing || !media.animate) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
    const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2));
    e.currentTarget.style.setProperty('--px', nx.toFixed(3));
    e.currentTarget.style.setProperty('--py', ny.toFixed(3));
  }

  function onBodyPointerLeave(e: PointerEvent<HTMLDivElement>) {
    e.currentTarget.style.setProperty('--px', '0');
    e.currentTarget.style.setProperty('--py', '0');
  }

  return (
    <aside
      className={`web-call-sidebar poster-sidebar${resizing ? ' resizing' : ''}`}
      data-phase={phase}
      data-tone={sceneMeta.tone}
      data-backdrop={backdrop.isDarkTop ? 'dark' : 'light'}
      aria-label={isIncoming ? '刘看山语音来电侧栏' : '刘看山实时通话侧栏'}
    >
      <div
        className="web-call-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整右侧通话栏宽度"
        aria-valuemin={CALL_SIDEBAR_MIN_WIDTH}
        aria-valuemax={CALL_SIDEBAR_MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        title={`拖拽调宽（双击恢复 ${CALL_SIDEBAR_DEFAULT_WIDTH}px）`}
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={onResetWidth}
        onKeyDown={keyResize}
      />

      <header className="web-call-side-head">
        <div className="web-call-side-status">
          <span className={`web-call-status-dot ${isIncoming ? 'ringing' : isSpeaking ? 'speaking' : 'live'}`} />
          <strong>{isIncoming ? '语音来电' : '实时通话'}</strong>
          <span className="web-call-side-timer tnum">
            {isIncoming ? `${remainSec}s` : isConnecting ? '连线中' : durationText}
          </span>
        </div>
        <button
          type="button"
          className="icon-button"
          title={isIncoming ? '暂不接听并收起' : '收起右侧通话栏（保持通话）'}
          aria-label={isIncoming ? '收起来电侧栏' : '收起通话侧栏'}
          onClick={isIncoming ? onDismissIncoming : onCollapseActive}
        >
          {isIncoming ? <X /> : <PanelRightClose />}
        </button>
      </header>

      <div
        key={animKey}
        className="web-call-side-body poster-body call-zoom-enter"
        onPointerMove={onBodyPointerMove}
        onPointerLeave={onBodyPointerLeave}
      >
        {/* 全幅 3D 海报：来电响铃与刘看山说话时动，用户说话/倾听时完全静止专注听 */}
        <CallPosterBackdrop
          imageRelPath={media.imageRelPath}
          videoRelPath={media.videoRelPath}
          animate={media.animate}
          focalPosition={backdrop.focalPosition}
          className={`web-call-poster-bg${motionMode === 'ringing' ? ' ringing' : ''}${motionMode === 'speaking' ? ' speaking' : ''}`}
        >
          <div className="web-call-poster-top-scrim" />
          <div className="web-call-poster-bottom-scrim" />
        </CallPosterBackdrop>

        {isIncoming && (
          <div className="web-call-ttl-track" aria-hidden="true">
            <span style={{ transform: `scaleX(${remainRatio})` }} />
          </div>
        )}

        {/* 上部海报主标题区 */}
        <div className="web-call-hero poster-hero">
          <span className="web-call-scene-pill">
            <PhoneCall size={12} aria-hidden="true" />
            {isIncoming ? sceneMeta.badge : '实时语音'}
          </span>
          <h2 className="web-call-title">{bubble?.callMeta?.title || '刘看山'}</h2>
          <p className="web-call-sub">{isIncoming ? sceneMeta.subtitle : stateLabel}</p>
        </div>

        {/* 中部自然留空：完整露出 3D 刘看山举听筒主体 */}
        <div className="web-call-poster-spacer" aria-hidden="true" />

        {/* 底部悬浮玻璃信息与操控坞 */}
        <div className="web-call-bottom-dock">
          {demoAudioMode && (
            <div className="web-call-demo-notice poster-glass" role="note" aria-label="演示语音说明与真实体验入口">
              <div className="web-call-demo-notice-copy">
                <strong>
                  <Volume2 size={13} aria-hidden="true" />
                  {speechSource === 'doubao-clip'
                    ? '演示语音 · 豆包「云舟」原声录制片段'
                    : speechSource === 'machine-tts'
                      ? '演示语音 · 当前为机器 TTS 播报'
                      : '演示语音 · 豆包原声示范 / 机器 TTS'}
                </strong>
                <span>演示部分动态回复采用机器 TTS；想体验更自然的实时双向打断语音，请前往真实体验使用。</span>
              </div>
              {onJumpRealExperience && (
                <button type="button" className="web-call-real-jump" onClick={onJumpRealExperience}>
                  去真实体验 <ArrowRight size={12} />
                </button>
              )}
            </div>
          )}

          {isIncoming ? (
            <>
              <div className="web-call-message poster-glass">
                <p>{bubble?.text || '刘看山打来一通语音电话，方便接听吗？'}</p>
              </div>

              {actions.secondary.length > 0 && (
                <div className="web-call-quick-row">
                  {actions.secondary.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      className={`web-call-quick-btn poster-pill${act.emphasis === 'danger' ? ' danger' : ''}`}
                      disabled={voiceBusy}
                      onClick={() => onIncomingAction(act.id)}
                    >
                      {act.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="web-call-incoming-actions">
                <button
                  type="button"
                  className="web-call-cta decline"
                  disabled={voiceBusy}
                  onClick={() => onIncomingAction(actions.decline.id)}
                >
                  <PhoneOff size={16} />
                  <span>{actions.decline.label}</span>
                </button>
                <button
                  type="button"
                  data-tour="call-accept-sidebar"
                  className="web-call-cta accept"
                  disabled={voiceBusy}
                  onClick={() => onIncomingAction(actions.accept.id)}
                >
                  <Phone size={16} />
                  <span>{actions.accept.label}</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="web-call-wave-row poster-glass">
                <div className="muse-voice-wave" data-state={waveState} aria-hidden="true">
                  <i /><i /><i /><i /><i />
                </div>
                <span>
                  {micMuted
                    ? '麦克风已静音'
                    : audioMode === 'headset'
                      ? '耳机真打断 · 随时可插话'
                      : '外放防自激 · 播完继续听'}
                </span>
              </div>

              {voicePresets.length > 0 && (
                <label className="web-call-speaker-field poster-speaker">
                  <span>通话音色</span>
                  <select
                    value={voiceSpeaker}
                    disabled={voiceBusy}
                    onChange={(e) => onChangeSpeaker(e.currentTarget.value)}
                  >
                    {!voicePresets.some((p) => p.id === voiceSpeaker) && (
                      <option value={voiceSpeaker} disabled>
                        {voiceSpeaker ? '自定义音色' : '默认音色'}
                      </option>
                    )}
                    {voicePresets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label} · {preset.gender === 'male' ? '男声' : '女声'}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {callTools.length > 0 && (
                <div className="web-call-tool-strip poster-glass" aria-label="通话中已调用的知乎与工具能力">
                  <Wrench size={12} aria-hidden="true" />
                  <span>通话中已调用</span>
                  {callTools.slice(-4).map((tool, i) => (
                    <em key={`${tool.name}-${i}`}>{CALL_TOOL_LABELS[tool.name] ?? tool.name}</em>
                  ))}
                </div>
              )}

              <div className="web-call-transcript poster-glass" role="log" aria-label="实时语音字幕">
                {transcripts.length > 0 ? (
                  transcripts.slice(-5).map((item, idx) => (
                    <p key={`${idx}-${item.role}`} className={`web-call-line ${item.role}`}>
                      <small>{item.role === 'user' ? '你' : '刘看山'}</small>
                      <span>{item.text}</span>
                    </p>
                  ))
                ) : (
                  <p className="web-call-line empty">实时字幕将在这里同步显示，你可以继续浏览左侧空间。</p>
                )}
              </div>

              {onSendCallTurn && (
                <div className="web-call-interactive poster-glass">
                  <div className="web-call-quick-prompts">
                    <button
                      type="button"
                      data-tour="call-zhihu-btn"
                      disabled={callReplyPending}
                      onClick={() => submitCallLine('帮我在电话里调一下知乎热榜和王小明的评论，把核心缺口写进草稿第一节')}
                    >
                      <Sparkles size={12} /> 通话中调知乎 & 落草稿
                    </button>
                    <button
                      type="button"
                      disabled={callReplyPending}
                      onClick={() => submitCallLine('帮我顺便核对一下今天的持仓止损纪律')}
                    >
                      核对持仓计划
                    </button>
                  </div>
                  <form
                    className="web-call-input-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitCallLine();
                    }}
                  >
                    <input
                      type="text"
                      value={callInput}
                      disabled={callReplyPending}
                      placeholder={callReplyPending ? '刘看山正在调用知乎并回复…' : '没开麦也可直接说话/打字插话…'}
                      onChange={(e) => setCallInput(e.currentTarget.value)}
                    />
                    {typeof window !== 'undefined' && Boolean((window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition) && (
                      <button
                        type="button"
                        className={`web-call-mic-btn${speechListening ? ' active' : ''}`}
                        title={speechListening ? '停止语音识别' : '点一下直接开口说话'}
                        aria-label="语音输入"
                        disabled={callReplyPending}
                        onClick={startBrowserSpeechOnce}
                      >
                        <Mic size={14} />
                      </button>
                    )}
                    <button
                      type="submit"
                      className="web-call-send-btn"
                      aria-label="发送通话插话"
                      disabled={callReplyPending || !callInput.trim()}
                    >
                      <ArrowUp size={14} />
                    </button>
                  </form>
                </div>
              )}

              <div className="web-call-controls">
                <div className="web-call-ctrl-grid">
                  <button
                    type="button"
                    className={`muse-ctrl-btn poster-ctrl${micMuted ? ' active' : ''}`}
                    aria-pressed={micMuted}
                    disabled={isConnecting}
                    onClick={onToggleMic}
                  >
                    {micMuted ? <MicOff /> : <Mic />}
                    <span>{micMuted ? '已静音' : '静音'}</span>
                  </button>
                  <button
                    type="button"
                    className={`muse-ctrl-btn poster-ctrl${audioMode === 'headset' ? ' active' : ''}`}
                    aria-pressed={audioMode === 'headset'}
                    disabled={voiceBusy}
                    onClick={onToggleAudioMode}
                  >
                    {audioMode === 'headset' ? <Headphones /> : <Speaker />}
                    <span>{audioMode === 'headset' ? '耳机' : '外放'}</span>
                  </button>
                  <button
                    type="button"
                    className="muse-ctrl-btn poster-ctrl interrupt"
                    disabled={!isSpeaking || voiceBusy}
                    onClick={onInterrupt}
                  >
                    <Square />
                    <span>打断</span>
                  </button>
                  {!onChatTab && (
                    <button
                      type="button"
                      className="muse-ctrl-btn poster-ctrl"
                      onClick={onOpenChatTab}
                    >
                      <MessageSquare />
                      <span>去对话页</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  className="web-call-hangup-btn"
                  disabled={voiceBusy}
                  onClick={onHangup}
                >
                  <PhoneOff size={16} />
                  <span>挂断通话</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </aside>
  );
}
