import type { ProactiveCallScene } from '../../shared/apiTypes';
import { assetUrl } from './api';

export interface RingtoneSpec {
  relPath: string;
  volume: number;
  gapMs: number;
  label: string;
}

const DEFAULT_RING: RingtoneSpec = {
  relPath: 'audio/ring-default.mp3',
  volume: 0.56,
  gapMs: 1100,
  label: 'Windows Ring01',
};

const GENTLE_RING: RingtoneSpec = {
  relPath: 'audio/ring-gentle.mp3',
  volume: 0.44,
  gapMs: 1400,
  label: 'Windows Ring06',
};

/**
 * 按来电场景挑选 Windows 内置铃声：
 * - late-night / stock-comfort：Windows Ring06（更轻缓、低刺激）
 * - 其余场景：Windows Ring01（经典清脆来电铃声）
 */
export function resolveRingtoneSpec(scene?: ProactiveCallScene): RingtoneSpec {
  if (scene === 'late-night' || scene === 'stock-comfort') return GENTLE_RING;
  return DEFAULT_RING;
}

let sharedCtx: AudioContext | null = null;
let audioPrimed = false;
let activeRingStop: (() => void) | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new AudioCtx();
    }
    if (sharedCtx.state === 'suspended') {
      void sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

/**
 * 首次用户交互时预热 Web Audio，避免浏览器端后台来电被自动播放策略吞音。
 */
export function primeCallAudio(): void {
  if (audioPrimed || typeof window === 'undefined') return;
  const unlock = () => {
    audioPrimed = true;
    getSharedAudioContext();
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
}

function playSineSequence(notes: ReadonlyArray<readonly [freq: number, offsetSec: number, durSec: number, gain: number]>): void {
  const ctx = getSharedAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime + 0.01;
    for (const [freq, offset, dur, peak] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(peak, now + offset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.02);
    }
  } catch {
    // autoplay blocked or audio device unavailable
  }
}

/**
 * 兜底轻提示音（纯 Web Audio 合成，音频文件不可用或单次轻提示时使用）。
 */
export function playGentleCallChime(): void {
  playSineSequence([
    [587.33, 0, 0.36, 0.045],
    [880.0, 0.16, 0.4, 0.045],
  ]);
}

/**
 * 接通 / 挂断瞬间的极短确认音效（不驻留、不干扰实时语音 VAD）。
 */
export function playCallCue(kind: 'connected' | 'hangup'): void {
  if (kind === 'connected') {
    playSineSequence([
      [523.25, 0, 0.14, 0.04],
      [783.99, 0.07, 0.22, 0.042],
    ]);
    return;
  }
  playSineSequence([
    [523.25, 0, 0.14, 0.036],
    [392.0, 0.08, 0.22, 0.034],
  ]);
}

function fadeOutAndStopAudio(audio: HTMLAudioElement): void {
  const startVol = audio.volume;
  if (audio.paused || startVol <= 0.01) {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // ignore
    }
    return;
  }
  const steps = 5;
  let step = 0;
  const fadeTimer = window.setInterval(() => {
    step += 1;
    const nextVol = Math.max(0, startVol * (1 - step / steps));
    try {
      audio.volume = nextVol;
      if (step >= steps) {
        window.clearInterval(fadeTimer);
        audio.pause();
        audio.currentTime = 0;
      }
    } catch {
      window.clearInterval(fadeTimer);
    }
  }, 22);
}

function startFallbackChimeLoop(intervalMs: number, maxRings: number): () => void {
  let count = 1;
  playGentleCallChime();
  if (maxRings <= 1) return () => {};

  const timer = window.setInterval(() => {
    if (count >= maxRings) {
      window.clearInterval(timer);
      return;
    }
    count += 1;
    playGentleCallChime();
  }, intervalMs);

  return () => window.clearInterval(timer);
}

export interface RingtoneLoopOptions {
  scene?: ProactiveCallScene;
  intervalMs?: number;
  maxRings?: number;
  volume?: number;
}

/**
 * 来电期间播放 Windows 自带铃声循环（完整播放每段旋律 + 自然停顿，停止时平滑淡出）。
 * 音频资源不可用时自动降级到 Web Audio 轻双音；同一时刻只允许一个响铃实例避免重响。
 */
export function startGentleRingtoneLoop(opts?: RingtoneLoopOptions): () => void {
  if (typeof window === 'undefined') return () => {};

  activeRingStop?.();
  activeRingStop = null;

  const spec = resolveRingtoneSpec(opts?.scene);
  const maxRings = Math.max(1, opts?.maxRings ?? 5);
  const gapMs = spec.gapMs;
  const fallbackIntervalMs = opts?.intervalMs ?? 3400;
  const volume = Math.max(0, Math.min(1, opts?.volume ?? spec.volume));

  let stopped = false;
  let ringsPlayed = 0;
  let gapTimer: number | undefined;
  let audio: HTMLAudioElement | null = null;
  let stopFallback: (() => void) | null = null;
  let gestureCleanup: (() => void) | null = null;

  const clearGestureRetry = () => {
    gestureCleanup?.();
    gestureCleanup = null;
  };

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (activeRingStop === cleanup) activeRingStop = null;
    if (gapTimer !== undefined) {
      window.clearTimeout(gapTimer);
      gapTimer = undefined;
    }
    clearGestureRetry();
    stopFallback?.();
    stopFallback = null;
    if (audio) {
      const target = audio;
      audio = null;
      target.onended = null;
      target.onerror = null;
      fadeOutAndStopAudio(target);
    }
  };

  activeRingStop = cleanup;

  const triggerFallback = () => {
    if (stopped || stopFallback) return;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // ignore
      }
      audio = null;
    }
    const remaining = Math.max(1, maxRings - ringsPlayed);
    stopFallback = startFallbackChimeLoop(fallbackIntervalMs, remaining);
  };

  if (typeof Audio === 'undefined') {
    triggerFallback();
    return cleanup;
  }

  const el = new Audio(assetUrl(spec.relPath));
  el.preload = 'auto';
  el.volume = volume;
  audio = el;

  const playOnce = () => {
    if (stopped || audio !== el) return;
    ringsPlayed += 1;
    try {
      el.currentTime = 0;
      el.volume = volume;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err: unknown) => {
          if (stopped || audio !== el) return;
          const name = (err as { name?: string } | null)?.name ?? '';
          if (name === 'NotAllowedError') {
            // 浏览器尚未获得用户手势：等用户任意点击/按键后自动续响（不降级覆盖）
            clearGestureRetry();
            const retry = () => {
              clearGestureRetry();
              if (stopped || audio !== el) return;
              ringsPlayed = Math.max(0, ringsPlayed - 1);
              playOnce();
            };
            window.addEventListener('pointerdown', retry, { capture: true, once: true });
            window.addEventListener('keydown', retry, { capture: true, once: true });
            gestureCleanup = () => {
              window.removeEventListener('pointerdown', retry, true);
              window.removeEventListener('keydown', retry, true);
            };
            return;
          }
          triggerFallback();
        });
      }
    } catch {
      triggerFallback();
    }
  };

  el.onended = () => {
    if (stopped || audio !== el) return;
    if (ringsPlayed >= maxRings) {
      cleanup();
      return;
    }
    gapTimer = window.setTimeout(() => {
      gapTimer = undefined;
      playOnce();
    }, gapMs);
  };

  el.onerror = () => {
    if (stopped || audio !== el) return;
    triggerFallback();
  };

  playOnce();
  return cleanup;
}
