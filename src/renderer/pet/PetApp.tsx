import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type RefObject,
} from 'react';
import { MessageCircle, PenLine, PhoneCall, Search, X, Zap } from 'lucide-react';
import { ONCE_STATES, animeStateOf, type AnimeStateId } from '../../core/sprite/mapping';
import type { PetBubbleDTO, SkinId } from '../../shared/apiTypes';
import { PixelSprite, pixelState } from '../components/PixelSprite';
import { KanshanRig, type KanshanMood } from '../components/KanshanRig';
import { api, fileDataUrl, isElectron, listenForPetUpdates } from '../lib/api';
import { playGentleCallChime } from '../lib/ringtone';
import {
  hitTestCanvasPixel,
  normalizeDroppedText,
  type DroppedTextPreview,
} from './alphaMask';

const onceStates = new Set(ONCE_STATES);
const darkThemeQuery = '(prefers-color-scheme: dark)';

type UiTheme = 'light' | 'dark';

function rigMoodOf(rawState: string, animeState: AnimeStateId): KanshanMood {
  if (rawState === 'talking') return 'speaking';
  return animeState;
}

function pointInElement(el: HTMLElement | null, x: number, y: number): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

function AnimeSprite({
  state,
  mood,
  gaze,
  wrapRef,
  hideFx,
}: {
  state: AnimeStateId;
  mood: KanshanMood;
  gaze: { x: number; y: number };
  wrapRef: RefObject<HTMLDivElement | null>;
  hideFx: boolean;
}) {
  return <>
    <div className="mover">
      <div ref={wrapRef} className="pet-breath">
        <KanshanRig
          mood={mood}
          gaze={gaze}
          compact={hideFx}
          interactiveHit
          className="pet-character"
          aria-label="刘看山"
        />
      </div>
    </div>
    {!hideFx && state === 'working' && (
      <div className="fx fx-working" aria-hidden="true">
        <span className="d"><i /><i /><i /></span>
      </div>
    )}
  </>;
}

export function PetApp() {
  const [skin, setSkin] = useState<SkinId>('anime');
  const [theme, setTheme] = useState<UiTheme>(() => window.matchMedia(darkThemeQuery).matches ? 'dark' : 'light');
  const [action, setAction] = useState({ state: 'idle', base: 'idle', serial: 0 });
  const [bubble, setBubble] = useState<{ data: PetBubbleDTO | null; visible: boolean }>({ data: null, visible: false });
  const [dropHint, setDropHint] = useState<'none' | 'image' | 'text'>('none');
  const [textPreview, setTextPreview] = useState<DroppedTextPreview | null>(null);
  const [gaze, setGaze] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [callZoom, setCallZoom] = useState(false);

  const hitArea = useRef<HTMLButtonElement>(null);
  const animeWrapRef = useRef<HTMLDivElement | null>(null);
  const pixelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);

  const input = useRef<{ x: number; y: number; moved: boolean; startedAt: number } | null>(null);
  const hit = useRef(false);
  const lastSignalAt = useRef(0);
  const speechTimer = useRef(0);
  const stateTimer = useRef(0);
  const clickTimer = useRef(0);
  const eventRevision = useRef(0);
  const suppressPokeSayUntil = useRef(0);
  const busy = useRef(false);
  const skinRef = useRef<SkinId>(skin);
  const holdingInteractive = useRef(false);

  const state = animeStateOf(action.state);
  const rigMood = rigMoodOf(action.state, state);
  skinRef.current = skin;
  holdingInteractive.current = Boolean(textPreview);

  function showSpeech(text: string) {
    clearTimeout(speechTimer.current);
    if (!text) {
      setBubble({ data: null, visible: false });
      return;
    }
    const payload: PetBubbleDTO = {
      id: `speech-${Date.now()}`,
      kind: 'speech',
      text,
      ttlMs: Math.min(9000, 2500 + text.length * 60),
    };
    setBubble({ data: payload, visible: true });
    speechTimer.current = window.setTimeout(() => {
      setBubble((previous) => ({ ...previous, visible: false }));
    }, payload.ttlMs);
  }

  function showRichBubble(payload: PetBubbleDTO) {
    clearTimeout(speechTimer.current);
    setBubble({ data: payload, visible: true });
    if (payload.kind === 'call-invite' && payload.callMeta?.ringtone !== false) {
      playGentleCallChime();
    }
    const ttl = payload.ttlMs ?? (payload.actions?.length ? 80_000 : Math.min(9000, 2500 + payload.text.length * 60));
    speechTimer.current = window.setTimeout(() => {
      setBubble((previous) => {
        if (previous.data?.id !== payload.id) return previous;
        if (payload.kind === 'call-invite') {
          void api.handleBubbleAction({ bubbleId: payload.id, actionId: 'call:missed' }).catch(() => {});
        }
        return { ...previous, visible: false };
      });
    }, ttl);
  }

  function play(nextState: string) {
    clearTimeout(stateTimer.current);
    const once = onceStates.has(nextState);
    setAction((current) => ({
      state: nextState,
      base: once ? current.base : nextState,
      serial: current.serial + 1,
    }));
    if (once) {
      const spec = pixelState(nextState);
      stateTimer.current = window.setTimeout(() => {
        setAction((current) => ({ ...current, state: current.base }));
      }, nextState === 'eat' ? 3800 : Math.max(650, spec.frames * spec.fps * 1000));
    }
  }

  function updateHit(over: boolean, force = false) {
    if (!force && over === hit.current) return;
    hit.current = over;
    api.setHit(over);
  }

  function isOverCharacter(clientX: number, clientY: number): boolean {
    if (skinRef.current === 'pixel') {
      const canvas = pixelCanvasRef.current;
      if (canvas) return hitTestCanvasPixel(canvas, clientX, clientY);
    } else {
      if (typeof document.elementsFromPoint === 'function') {
        const hitEls = document.elementsFromPoint(clientX, clientY);
        if (hitEls.some((el) => el instanceof Element && Boolean(el.closest('[data-kanshan-hit="1"]')))) {
          return true;
        }
        if (animeWrapRef.current) return false;
      }
      if (animeWrapRef.current) {
        return pointInElement(animeWrapRef.current, clientX, clientY);
      }
    }
    return pointInElement(hitArea.current, clientX, clientY);
  }

  function isOverInteractive(clientX: number, clientY: number): boolean {
    if (input.current || holdingInteractive.current) return true;
    if (pointInElement(previewRef.current, clientX, clientY)) return true;
    if (bubble.visible && bubble.data?.actions?.length && pointInElement(bubbleRef.current, clientX, clientY)) {
      return true;
    }
    return isOverCharacter(clientX, clientY);
  }

  const interactiveRef = useRef(isOverInteractive);
  interactiveRef.current = isOverInteractive;

  useEffect(() => {
    const media = window.matchMedia(darkThemeQuery);
    const updateTheme = (event: MediaQueryListEvent) => setTheme(event.matches ? 'dark' : 'light');
    const bridge = (window as unknown as { pet?: { onUiTheme?: (cb: (theme: UiTheme) => void) => () => void } }).pet;
    media.addEventListener('change', updateTheme);
    const unsubscribe = bridge?.onUiTheme?.(setTheme);
    return () => {
      media.removeEventListener('change', updateTheme);
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    let skinRevision = 0;
    const updateSkin = (next: SkinId) => {
      skinRevision++;
      setSkin(next);
    };
    const refreshSkin = async () => {
      const revision = skinRevision;
      try {
        const status = await api.getStatus();
        if (mounted && revision === skinRevision) setSkin(status.skin);
      } catch {
        // The initial anime skin also works when the service is starting.
      }
    };
    const fromVoice = (event: Event) => showSpeech((event as CustomEvent<string>).detail);
    const unsubscribers = [
      api.onSkinChange(updateSkin),
      api.onSpriteState((nextState) => { eventRevision.current++; play(nextState); }),
      api.onSay((text) => {
        eventRevision.current++;
        if (text && Date.now() < suppressPokeSayUntil.current) return;
        showSpeech(text);
      }),
      api.onRichBubble((payload) => {
        eventRevision.current++;
        if (payload.kind === 'call-invite' && isElectron()) return;
        showRichBubble(payload);
      }),
      api.onPetCallZoom((active) => setCallZoom(Boolean(active))),
      listenForPetUpdates((event) => {
        if ('skin' in event) updateSkin(event.skin);
        else { play(event.state); showSpeech(event.reply); }
      }),
    ];
    window.addEventListener('pet:say', fromVoice);
    void refreshSkin();
    const interval = window.setInterval(refreshSkin, 4000);
    return () => {
      mounted = false;
      clearInterval(interval);
      clearTimeout(speechTimer.current);
      clearTimeout(stateTimer.current);
      unsubscribers.forEach((unsubscribe) => unsubscribe());
      window.removeEventListener('pet:say', fromVoice);
    };
  }, []);

  function openStudio() {
    if (isElectron()) api.petClick();
    else window.open('./studio.html', 'kanshan-studio');
  }

  async function triggerPetQuickMenu() {
    play('celebrating');
    suppressPokeSayUntil.current = Date.now() + 600;
    const revision = eventRevision.current;
    const reaction = await api.pokePet().catch(() => undefined);
    // The desktop poke can send its own sprite update before returning the reply.
    if (eventRevision.current !== revision) play('celebrating');
    showRichBubble({
      id: `pet-quick-${Date.now()}`,
      kind: 'nudge',
      ttlMs: 12000,
      text: reaction?.reply.trim() || '刘看山在，想做什么？',
      actions: [
        { id: 'pet:studio', label: '打开工作室', emphasis: 'primary' },
        { id: 'pet:capture', label: '极速闪念' },
        { id: 'pet:pill', label: '划词快搜' },
        { id: 'pet:voice', label: '语音通话' },
      ],
    });
  }

  function closeTextPreview() {
    setTextPreview(null);
    if (isElectron()) api.setPetFocusable(false);
  }

  useEffect(() => {
    if (!textPreview) return;
    if (isElectron()) api.setPetFocusable(true);
    updateHit(true);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeTextPreview();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [textPreview]);

  useEffect(() => {
    function updateGaze(clientX: number, clientY: number) {
      const rect = animeWrapRef.current?.getBoundingClientRect();
      const cx = rect && rect.width > 0 ? rect.left + rect.width * 0.5 : window.innerWidth * 0.5;
      const cy = rect && rect.height > 0 ? rect.top + rect.height * 0.42 : window.innerHeight * 0.58;
      const nx = Math.max(-1, Math.min(1, (clientX - cx) / 110));
      const ny = Math.max(-1, Math.min(1, (clientY - cy) / 110));
      setGaze((prev) => (Math.abs(prev.x - nx) < 0.04 && Math.abs(prev.y - ny) < 0.04 ? prev : { x: nx, y: ny }));
    }

    function evaluatePoint(clientX: number, clientY: number, force = false) {
      lastSignalAt.current = performance.now();
      updateHit(interactiveRef.current(clientX, clientY), force);
      updateGaze(clientX, clientY);
    }

    function move(event: globalThis.MouseEvent) {
      const drag = input.current;
      if (drag) {
        drag.moved ||= Math.hypot(event.screenX - drag.x, event.screenY - drag.y) > 4;
        if (drag.moved) {
          if (clickTimer.current) {
            clearTimeout(clickTimer.current);
            clickTimer.current = 0;
          }
          api.dragMove({ x: event.screenX, y: event.screenY });
        }
      }
      evaluatePoint(event.clientX, event.clientY);
    }

    function end(event: globalThis.MouseEvent) {
      const drag = input.current;
      if (!drag || event.button !== 0) return;
      input.current = null;
      api.dragEnd();
      evaluatePoint(event.clientX, event.clientY, true);
      if (!drag.moved && performance.now() - drag.startedAt < 550) {
        if (clickTimer.current) {
          clearTimeout(clickTimer.current);
          clickTimer.current = 0;
          play('celebrating');
          openStudio();
        } else {
          clickTimer.current = window.setTimeout(() => {
            clickTimer.current = 0;
            void triggerPetQuickMenu();
          }, 220);
        }
      }
    }

    function leave() {
      if (!input.current && !holdingInteractive.current) updateHit(false);
      setGaze({ x: 0, y: 0 });
    }

    function blur() {
      if (input.current) api.dragEnd();
      input.current = null;
      if (holdingInteractive.current) {
        setTextPreview(null);
        if (isElectron()) api.setPetFocusable(false);
      }
      updateHit(false);
    }

    const offCursor = api.onCursorSignal((signal) => {
      const force = Boolean(signal.forceSync);
      if (force && input.current) {
        input.current = null;
      }
      if (signal.inside && typeof signal.localX === 'number' && typeof signal.localY === 'number') {
        evaluatePoint(signal.localX, signal.localY, force);
      } else if (!input.current && !holdingInteractive.current) {
        updateHit(false, force);
        setGaze((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
      }
    });

    // 若较长时间既无系统 mousemove 也无主进程光标心跳，自动恢复穿透，防透明窗口卡住鼠标
    const guardTimer = window.setInterval(() => {
      if (!hit.current || input.current || holdingInteractive.current) return;
      if (performance.now() - lastSignalAt.current > 1500) {
        updateHit(false);
      }
    }, 500);

    window.addEventListener('mousemove', move);
    document.documentElement.addEventListener('mouseleave', leave);
    window.addEventListener('mouseup', end);
    window.addEventListener('blur', blur);
    return () => {
      offCursor();
      clearInterval(guardTimer);
      clearTimeout(clickTimer.current);
      window.removeEventListener('mousemove', move);
      document.documentElement.removeEventListener('mouseleave', leave);
      window.removeEventListener('mouseup', end);
      window.removeEventListener('blur', blur);
      blur();
    };
  }, []);

  function start(event: MouseEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    const { clientX, clientY } = event;
    if (bubble.visible && pointInElement(bubbleRef.current, clientX, clientY)) return;
    if (pointInElement(previewRef.current, clientX, clientY)) return;
    if (!isOverCharacter(clientX, clientY)) return;
    const point = { x: event.screenX, y: event.screenY };
    input.current = { ...point, moved: false, startedAt: performance.now() };
    api.dragStart(point);
  }

  async function onBubbleButton(actionId: string) {
    const active = bubble.data;
    if (!active) return;
    clearTimeout(speechTimer.current);
    setBubble({ data: null, visible: false });
    switch (actionId) {
      case 'pet:studio':
        openStudio();
        return;
      case 'pet:capture':
        if (isElectron()) api.openQuickCaptureOverlay();
        else openStudio();
        return;
      case 'pet:pill': {
        const bridge = (window as unknown as { pet?: { openSelectionPill?: () => void } }).pet;
        if (bridge?.openSelectionPill) bridge.openSelectionPill();
        else openStudio();
        return;
      }
      case 'pet:voice':
        void api.toggleVoice().catch(() => {});
        return;
    }
    try {
      const res = await api.handleBubbleAction({
        bubbleId: active.id,
        actionId,
        memoryId: active.memoryId,
        promptText: active.promptText,
      });
      if (res.reply) showSpeech(res.reply);
    } catch {
      showSpeech('刘看山刚才没记稳，可以在工作室里再看一眼。');
    }
  }

  function submitTextHandoff(target: 'chat' | 'draft') {
    if (!textPreview) return;
    const snippet = textPreview.text;
    closeTextPreview();
    if (isElectron()) {
      api.handoffToStudio({
        target,
        text: snippet,
        sourceNote: `拖给刘看山的一段文字（${textPreview.originalChars} 字）`,
      });
    } else {
      window.open('./studio.html', 'kanshan-studio');
    }
  }

  async function drop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDropHint('none');

    const file = Array.from(event.dataTransfer.files).find((item) => item.type.startsWith('image/'));
    if (file) {
      if (busy.current) return;
      busy.current = true;
      try {
        const dataUrl = await fileDataUrl(file);
        await api.attachImage({ dataUrl, label: file.name });
        showSpeech('刘看山接住图了，这就看。');
        play('reading');
        const revision = eventRevision.current;
        const result = await api.submitTurn({ source: 'text', text: '看看这张图', images: [dataUrl] });
        if (eventRevision.current === revision) {
          showSpeech(result.reply);
          play('idle');
        }
      } catch {
        showSpeech('刘看山没能读完这张图，可以再试一次。');
        play('idle');
      } finally {
        busy.current = false;
      }
      return;
    }

    const plain = event.dataTransfer.getData('text/plain');
    const preview = normalizeDroppedText(plain);
    if (preview) {
      setBubble({ data: null, visible: false });
      setTextPreview(preview);
      return;
    }

    showSpeech('刘看山目前只认图片或文字。');
  }

  const isCallZoomed = callZoom || state === 'calling' || action.state === 'talking' || (bubble.visible && bubble.data?.kind === 'call-invite');
  const stageClass = [
    'pet-stage',
    `s-${state}`,
    isCallZoomed ? 'is-calling' : '',
    dropHint === 'image' ? 'image-over' : '',
    dropHint === 'text' ? 'text-over' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return <main className={stageClass} data-theme={theme}>
    {skin === 'anime'
      ? <AnimeSprite state={state} mood={rigMood} gaze={gaze} wrapRef={animeWrapRef} hideFx={bubble.visible || Boolean(textPreview)} />
      : <PixelSprite key={action.serial} state={action.state} base={action.base} canvasRef={pixelCanvasRef} />}

    {!textPreview && (
      <div
        ref={bubbleRef}
        role={bubble.data?.actions?.length ? 'dialog' : 'status'}
        className={`pet-bubble${bubble.visible && bubble.data ? ' show' : ''}${bubble.data?.actions?.length ? ' interactive' : ''}${bubble.data?.kind === 'call-invite' ? ' call-invite' : ''}`}
        onMouseEnter={() => updateHit(true, true)}
      >
        {bubble.data?.kind === 'call-invite' && (
          <div className="pet-call-head">
            <span className="pet-call-dot" aria-hidden="true" />
            <PhoneCall size={12} />
            <strong>{bubble.data.callMeta?.title || '刘看山打来语音'}</strong>
          </div>
        )}
        <p className="pet-bubble-copy">{bubble.data?.text ?? ''}</p>
        {bubble.visible && bubble.data?.actions?.length ? (
          <div className="pet-bubble-actions">
            {bubble.data.actions.map((item) => {
              const isVoiceAction = item.id === 'call:accept' || item.id === 'pet:voice';
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`pet-bubble-btn${item.emphasis ? ` ${item.emphasis}` : ''}${isVoiceAction ? ' call-accept' : ''}`}
                  onClick={() => void onBubbleButton(item.id)}
                >
                  {isVoiceAction && <PhoneCall size={11} aria-hidden="true" />}
                  {item.id === 'pet:capture' && <Zap size={11} aria-hidden="true" />}
                  {item.id === 'pet:pill' && <Search size={11} aria-hidden="true" />}
                  {item.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    )}

    {textPreview && (
      <div ref={previewRef} className="pet-drop-card" role="dialog" aria-label="文字预览">
        <div className="pet-drop-head">
          <strong>刘看山接住一段文字</strong>
          <span>{textPreview.originalChars} 字</span>
          <button
            type="button"
            className="pet-drop-close"
            aria-label="关闭文字预览"
            onClick={closeTextPreview}
          >
            <X size={13} />
          </button>
        </div>
        <p className="pet-drop-excerpt">{textPreview.text}</p>
        <p className="pet-drop-note">
          {textPreview.truncated ? '超过 2000 字仅保留前段；确认前不会发送。' : '确认前不会发送到任何地方。'}
        </p>
        <div className="pet-drop-actions">
          <button type="button" className="pet-bubble-btn primary" onClick={() => submitTextHandoff('chat')}>
            <MessageCircle size={12} /> 去聊聊
          </button>
          <button type="button" className="pet-bubble-btn" onClick={() => submitTextHandoff('draft')}>
            <PenLine size={12} /> 进草稿台
          </button>
        </div>
      </div>
    )}

    <button
      ref={hitArea}
      className="pet-hit"
      type="button"
      aria-label="打开刘看山快捷菜单"
      aria-haspopup="dialog"
      onMouseDown={start}
      onClick={(event) => { if (!event.detail) void triggerPetQuickMenu(); }}
      onContextMenu={(event) => {
        if (isElectron()) {
          event.preventDefault();
          if (isOverCharacter(event.clientX, event.clientY)) api.petMenu();
        }
      }}
      onDragOver={(event) => {
        const types = Array.from(event.dataTransfer.types);
        if (types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDropHint('image');
        } else if (types.includes('text/plain')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDropHint('text');
        }
      }}
      onDragLeave={() => setDropHint('none')}
      onDrop={(event) => void drop(event)}
    />
  </main>;
}
