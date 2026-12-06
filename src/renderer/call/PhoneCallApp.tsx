import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Headphones,
  MessageSquare,
  Mic,
  MicOff,
  Minus,
  Phone,
  PhoneCall,
  PhoneOff,
  Speaker,
  Square,
  Wifi,
  X,
} from 'lucide-react';
import type { DesktopCallStateDTO, DesktopCallTranscriptDTO } from '../../shared/apiTypes';
import { api } from '../lib/api';
import { CallPosterBackdrop } from '../components/CallPosterBackdrop';
import {
  callBackdropSpec,
  callSceneMeta,
  formatCallDuration,
  formatCallStateLabel,
  partitionCallActions,
  resolveCallBackdropMedia,
  resolveCallMotionMode,
} from '../lib/callPresentation';
import { playCallCue, primeCallAudio, startGentleRingtoneLoop } from '../lib/ringtone';

type UiTheme = 'light' | 'dark';

const clockFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function PhoneCallApp() {
  const [theme, setTheme] = useState<UiTheme>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );
  const [callState, setCallState] = useState<DesktopCallStateDTO | null>(null);
  const [callRevealed, setCallRevealed] = useState(false);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [subtitle, setSubtitle] = useState<DesktopCallTranscriptDTO | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const revealTimer = useRef<number | undefined>(undefined);
  const expireTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const stopRingtone = useRef<(() => void) | null>(null);
  const lastSeq = useRef<number>(-1);
  const activeIncomingId = useRef<string | null>(null);

  function stopRing() {
    stopRingtone.current?.();
    stopRingtone.current = null;
  }

  function clearAllTimers() {
    window.clearTimeout(revealTimer.current);
    window.clearTimeout(expireTimer.current);
    window.clearTimeout(closeTimer.current);
    stopRing();
  }

  function scheduleClose(delayMs = 190) {
    setClosing(true);
    stopRing();
    window.clearTimeout(expireTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      api.dismissDesktopCall();
      setClosing(false);
    }, delayMs);
  }

  useEffect(() => {
    primeCallAudio();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    let hasStudioTheme = false;
    const onMedia = (ev: MediaQueryListEvent) => {
      if (!hasStudioTheme) setTheme(ev.matches ? 'dark' : 'light');
    };
    media.addEventListener('change', onMedia);
    const offTheme = api.onUiTheme((next) => {
      hasStudioTheme = true;
      setTheme(next);
    });
    const offState = api.onDesktopCallState((next) => {
      window.clearTimeout(closeTimer.current);
      setClosing(false);
      setCallState(next);
      if (next.subtitle) setSubtitle(next.subtitle);
      if (next.seq !== lastSeq.current) {
        lastSeq.current = next.seq;
        setBusy(false);
        setToast('');
        if (!next.subtitle) setSubtitle(null);
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (reduced) {
          setCallRevealed(true);
        } else {
          setCallRevealed(false);
          window.clearTimeout(revealTimer.current);
          revealTimer.current = window.setTimeout(() => setCallRevealed(true), 210);
        }
      }
    });
    const offClose = api.onDesktopCallClose(() => {
      activeIncomingId.current = null;
      scheduleClose(180);
    });
    const offTranscript = api.onVoiceTranscript((ev) => {
      if (ev.text?.trim()) setSubtitle(ev);
    });

    void api.getDesktopCallState().then((initial) => {
      if (!initial) return;
      lastSeq.current = initial.seq;
      setCallState(initial);
      if (initial.subtitle) setSubtitle(initial.subtitle);
      setCallRevealed(true);
    }).catch(() => {});

    return () => {
      clearAllTimers();
      media.removeEventListener('change', onMedia);
      offTheme();
      offState();
      offClose();
      offTranscript();
    };
  }, []);

  useEffect(() => {
    stopRing();
    window.clearTimeout(expireTimer.current);

    if (!callState || callState.phase !== 'incoming' || !callState.bubble) {
      activeIncomingId.current = null;
      return;
    }

    const bubble = callState.bubble;
    activeIncomingId.current = bubble.id;
    if (bubble.callMeta?.ringtone !== false) {
      stopRingtone.current = startGentleRingtoneLoop({
        scene: bubble.callMeta?.scene,
        maxRings: 5,
      });
    }

    const expiresAt = bubble.callMeta?.expiresAt ?? (Date.now() + (bubble.ttlMs ?? 30_000));
    const remainingMs = Math.max(1000, expiresAt - Date.now());
    expireTimer.current = window.setTimeout(() => {
      if (activeIncomingId.current !== bubble.id) return;
      activeIncomingId.current = null;
      void api.handleBubbleAction({ bubbleId: bubble.id, actionId: 'call:missed' }).catch(() => {});
      scheduleClose(200);
    }, remainingMs);

    return () => {
      stopRing();
      window.clearTimeout(expireTimer.current);
    };
  }, [callState?.phase, callState?.bubble?.id, callState?.seq]);

  useEffect(() => {
    if (!callState || closing) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [callState?.phase, callState?.seq, closing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!callState || busy || closing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (callState.phase === 'incoming' && callState.bubble) {
          void handleIncomingAction('call:decline');
        } else {
          scheduleClose(180);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [callState, busy, closing]);

  async function handleIncomingAction(actionId: string) {
    const bubble = callState?.bubble;
    if (!bubble || busy) return;
    setBusy(true);
    stopRing();
    window.clearTimeout(expireTimer.current);
    activeIncomingId.current = null;
    try {
      const res = await api.handleBubbleAction({
        bubbleId: bubble.id,
        actionId,
        memoryId: bubble.memoryId,
        promptText: bubble.promptText,
      });
      if (res.startVoiceCall) {
        playCallCue('connected');
        setBusy(false);
        setCallState((prev) => (prev ? { ...prev, phase: 'connecting' } : prev));
        return;
      }
      if (res.reply && !res.openedStudio) {
        setToast(res.reply);
        scheduleClose(820);
      } else if (res.reply && res.openedStudio) {
        setToast(res.reply);
        scheduleClose(640);
      } else {
        scheduleClose(180);
      }
    } catch {
      setToast('操作未完成，稍后再试');
      scheduleClose(700);
    }
  }

  async function toggleMic() {
    if (!callState || busy) return;
    const next = !callState.micMuted;
    setCallState((prev) => (prev ? { ...prev, micMuted: next } : prev));
    try {
      await api.setVoiceMicMuted(next);
    } catch {
      setCallState((prev) => (prev ? { ...prev, micMuted: !next } : prev));
    }
  }

  async function toggleAudioMode() {
    if (!callState || busy) return;
    const next = callState.audioMode === 'speaker' ? 'headset' : 'speaker';
    setCallState((prev) => (prev ? { ...prev, audioMode: next } : prev));
    try {
      await api.setAudioMode(next);
    } catch {
      setCallState((prev) => (prev ? { ...prev, audioMode: callState.audioMode } : prev));
    }
  }

  async function hangup() {
    if (busy) return;
    setBusy(true);
    playCallCue('hangup');
    try {
      await api.toggleVoice();
    } finally {
      scheduleClose(180);
    }
  }

  const phase = callState?.phase ?? 'incoming';
  const isIncoming = phase === 'incoming';
  const bubble = callState?.bubble;
  const sceneMeta = useMemo(() => callSceneMeta(bubble?.callMeta?.scene), [bubble?.callMeta?.scene]);
  const backdrop = useMemo(() => callBackdropSpec(bubble?.callMeta?.scene), [bubble?.callMeta?.scene]);
  const motionMode = resolveCallMotionMode(phase);
  const media = useMemo(() => resolveCallBackdropMedia(backdrop, motionMode), [backdrop, motionMode]);
  const actions = useMemo(() => partitionCallActions(bubble?.actions), [bubble?.actions]);
  const stateLabel = formatCallStateLabel(phase, Boolean(callState?.micMuted));

  const totalTtl = bubble?.ttlMs ?? 30_000;
  const expiresAt = bubble?.callMeta?.expiresAt ?? (nowMs + totalTtl);
  const remainMs = Math.max(0, expiresAt - nowMs);
  const remainSec = Math.ceil(remainMs / 1000);
  const remainRatio = Math.max(0, Math.min(1, remainMs / Math.max(1000, totalTtl)));

  const durationText = callState?.startedAt ? formatCallDuration(nowMs - callState.startedAt) : '00:00';
  const timeText = clockFmt.format(nowMs);
  const isSpeaking = phase === 'speaking';
  const isConnecting = phase === 'connecting';

  function onDevicePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!media.animate) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width - 0.5) * 2));
    const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height - 0.5) * 2));
    e.currentTarget.style.setProperty('--px', nx.toFixed(3));
    e.currentTarget.style.setProperty('--py', ny.toFixed(3));
  }

  function onDevicePointerLeave(e: ReactPointerEvent<HTMLDivElement>) {
    e.currentTarget.style.setProperty('--px', '0');
    e.currentTarget.style.setProperty('--py', '0');
  }

  if (!callState) {
    return <div className="phone-stage empty" data-theme={theme} />;
  }

  return (
    <div
      className={`phone-stage${closing ? ' closing' : ''}${callRevealed ? ' call-revealed' : ' waking'}`}
      data-theme={theme}
      data-phase={phase}
      data-tone={sceneMeta.tone}
      data-backdrop={backdrop.isDarkTop ? 'dark' : 'light'}
    >
      <div
        key={callState.seq}
        className={`phone-device${isIncoming && callRevealed ? ' ringing-vibrate' : ''}`}
        role="dialog"
        aria-label={isIncoming ? '刘看山语音来电' : '刘看山实时通话'}
        onPointerMove={onDevicePointerMove}
        onPointerLeave={onDevicePointerLeave}
      >
        {/* 手机侧边物理按键装饰 */}
        <span className="phone-side-btn mute" aria-hidden="true" />
        <span className="phone-side-btn vol-up" aria-hidden="true" />
        <span className="phone-side-btn vol-down" aria-hidden="true" />
        <span className="phone-side-btn power" aria-hidden="true" />

        <div className="phone-screen poster-screen">
          {/* 全屏 3D 海报背景：来电响铃与刘看山说话时动，用户说话/倾听时完全静止专注听 */}
          <CallPosterBackdrop
            imageRelPath={media.imageRelPath}
            videoRelPath={media.videoRelPath}
            animate={media.animate}
            focalPosition={backdrop.focalPosition}
            className={`phone-poster-bg${callRevealed ? ' revealed' : ''}${motionMode === 'ringing' ? ' ringing' : ''}${motionMode === 'speaking' ? ' speaking' : ''}`}
          >
            <div className="phone-poster-top-scrim" />
            <div className="phone-poster-bottom-scrim" />
          </CallPosterBackdrop>

          {/* 顶部系统状态栏（可拖拽移动整部桌面手机） */}
          <header className="phone-statusbar">
            <span className="phone-clock tnum">{timeText}</span>

            <div className={`phone-island${callRevealed ? ' expanded' : ''}`} aria-live="polite">
              <span className={`phone-island-dot ${isIncoming ? 'ringing' : isSpeaking ? 'speaking' : 'live'}`} />
              <span className="phone-island-label">
                {isIncoming ? `来电 · ${remainSec}s` : isConnecting ? '连线中' : durationText}
              </span>
            </div>

            <div className="phone-sys-right">
              <Wifi size={12} aria-hidden="true" />
              <button
                type="button"
                className="phone-win-dismiss"
                title={isIncoming ? '暂不接听并收起' : '收起手机浮窗（保持通话）'}
                aria-label={isIncoming ? '收起来电手机' : '收起手机浮窗'}
                onClick={() => {
                  if (isIncoming && bubble) {
                    void api.handleBubbleAction({ bubbleId: bubble.id, actionId: 'call:missed' }).catch(() => {});
                  }
                  scheduleClose(180);
                }}
              >
                {isIncoming ? <X size={12} /> : <Minus size={12} />}
              </button>
            </div>
          </header>

          {/* 阶段 1：手机刚弹出瞬间的轻锁屏唤醒态 */}
          {!callRevealed && (
            <div className="phone-wake-veil" aria-hidden="true">
              <span className="phone-wake-time tnum">{timeText}</span>
              <span className="phone-wake-hint">刘看山正在呼叫…</span>
            </div>
          )}

          {/* 阶段 2：全屏来电海报布局 —— 上部标题 / 中部完整无遮挡 3D 刘看山 / 底部磨砂控制坞 */}
          <div className={`phone-call-body poster-layout${callRevealed ? ' show' : ''}`}>
            {isIncoming && (
              <div className="phone-ttl-track" aria-hidden="true">
                <span style={{ transform: `scaleX(${remainRatio})` }} />
              </div>
            )}

            <div className="phone-caller-meta">
              <span className="phone-scene-pill">
                <PhoneCall size={11} aria-hidden="true" />
                {isIncoming ? sceneMeta.badge : '实时语音通话'}
              </span>
              <h1 className="phone-caller-name">{bubble?.callMeta?.title || '刘看山'}</h1>
              <p className="phone-caller-sub">
                {isIncoming ? sceneMeta.subtitle : stateLabel}
              </p>
            </div>

            {/* 中间视觉留空区：完整露出 3D 举听筒刘看山 + 极轻声波光环 */}
            <div className="phone-poster-spacer" aria-hidden="true">
              {(isIncoming || isSpeaking) && (
                <div className={`phone-ambient-rings${isSpeaking ? ' speaking' : ''}`}>
                  <span className="r1" />
                  <span className="r2" />
                </div>
              )}
            </div>

            {/* 底部悬浮玻璃信息与操作坞 */}
            <div className="phone-bottom-dock">
              {isIncoming ? (
                <div className="phone-message-card poster-glass">
                  <p>{bubble?.text || '刘看山打来一通语音电话，方便接听吗？'}</p>
                </div>
              ) : (
                <div className="phone-live-box poster-glass">
                  <div
                    className="muse-voice-wave phone-wave"
                    data-state={isSpeaking ? 'speaking' : isConnecting ? 'connecting' : callState.micMuted ? 'muted' : 'listening'}
                    aria-hidden="true"
                  >
                    <i /><i /><i /><i /><i />
                  </div>
                  <p className="phone-subtitle-line">
                    {subtitle?.text
                      ? <><strong>{subtitle.role === 'user' ? '你' : '刘看山'}：</strong>{subtitle.text}</>
                      : callState.detail
                        ? callState.detail
                        : callState.audioMode === 'headset'
                          ? '耳机真打断模式 · 随时可直接插话'
                          : '外放防自激模式 · 播完自动继续听'}
                  </p>
                </div>
              )}

              {toast && (
                <div className="phone-toast" role="status">
                  {toast}
                </div>
              )}

              {isIncoming ? (
                <footer className="phone-incoming-footer">
                  {actions.secondary.length > 0 && (
                    <div className="phone-quick-replies">
                      {actions.secondary.map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          className={`phone-quick-pill poster-pill${act.emphasis === 'danger' ? ' danger' : ''}`}
                          disabled={busy}
                          onClick={() => void handleIncomingAction(act.id)}
                        >
                          {act.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="phone-call-actions">
                    <div className="phone-round-wrap">
                      <button
                        type="button"
                        className="phone-round-btn decline"
                        disabled={busy}
                        aria-label={actions.decline.label}
                        onClick={() => void handleIncomingAction(actions.decline.id)}
                      >
                        <PhoneOff size={22} />
                      </button>
                      <span>{actions.decline.label}</span>
                    </div>
                    <div className="phone-round-wrap">
                      <button
                        type="button"
                        className="phone-round-btn accept"
                        disabled={busy}
                        aria-label={actions.accept.label}
                        onClick={() => void handleIncomingAction(actions.accept.id)}
                      >
                        <Phone size={22} />
                      </button>
                      <span>{actions.accept.label}</span>
                    </div>
                  </div>
                </footer>
              ) : (
                <footer className="phone-active-footer">
                  <div className="phone-ctrl-grid">
                    <button
                      type="button"
                      className={`phone-ctrl-tile poster-tile${callState.micMuted ? ' active' : ''}`}
                      aria-pressed={callState.micMuted}
                      disabled={isConnecting}
                      onClick={() => void toggleMic()}
                    >
                      {callState.micMuted ? <MicOff size={16} /> : <Mic size={16} />}
                      <span>{callState.micMuted ? '已静音' : '静音'}</span>
                    </button>
                    <button
                      type="button"
                      className={`phone-ctrl-tile poster-tile${callState.audioMode === 'headset' ? ' active' : ''}`}
                      aria-pressed={callState.audioMode === 'headset'}
                      onClick={() => void toggleAudioMode()}
                    >
                      {callState.audioMode === 'headset' ? <Headphones size={16} /> : <Speaker size={16} />}
                      <span>{callState.audioMode === 'headset' ? '耳机' : '外放'}</span>
                    </button>
                    <button
                      type="button"
                      className="phone-ctrl-tile poster-tile"
                      disabled={!isSpeaking}
                      onClick={() => void api.interruptVoice()}
                    >
                      <Square size={15} />
                      <span>打断</span>
                    </button>
                    <button
                      type="button"
                      className="phone-ctrl-tile poster-tile"
                      onClick={() => api.openStudioChatFromCall()}
                    >
                      <MessageSquare size={16} />
                      <span>工作室</span>
                    </button>
                  </div>
                  <div className="phone-hangup-row">
                    <button
                      type="button"
                      className="phone-round-btn decline"
                      disabled={busy}
                      aria-label="挂断通话"
                      onClick={() => void hangup()}
                    >
                      <PhoneOff size={22} />
                    </button>
                  </div>
                </footer>
              )}
            </div>
          </div>

          <div className="phone-home-indicator" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
