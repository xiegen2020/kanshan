import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveRingtoneSpec, startGentleRingtoneLoop } from '../../../src/renderer/lib/ringtone.js';

class MockAudio {
  static instances: MockAudio[] = [];
  src: string;
  preload = '';
  volume = 1;
  currentTime = 0;
  paused = true;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  playCalls = 0;
  pauseCalls = 0;
  nextPlayError: Error | null = null;

  constructor(src: string) {
    this.src = src;
    MockAudio.instances.push(this);
  }

  play(): Promise<void> {
    this.playCalls += 1;
    if (this.nextPlayError) {
      const err = this.nextPlayError;
      this.nextPlayError = null;
      return Promise.reject(err);
    }
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }
}

describe('Windows built-in call ringtone', () => {
  afterEach(() => {
    MockAudio.instances = [];
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('maps scenes to bundled Windows Ring01 / Ring06 mp3 files that exist on disk', () => {
    const day = resolveRingtoneSpec('checkin');
    const promise = resolveRingtoneSpec('promise');
    const night = resolveRingtoneSpec('late-night');
    const comfort = resolveRingtoneSpec('stock-comfort');

    expect(day.relPath).toBe('audio/ring-default.mp3');
    expect(promise.relPath).toBe('audio/ring-default.mp3');
    expect(night.relPath).toBe('audio/ring-gentle.mp3');
    expect(comfort.relPath).toBe('audio/ring-gentle.mp3');
    expect(night.volume).toBeLessThan(day.volume);

    for (const rel of [day.relPath, night.relPath]) {
      const fullPath = join(process.cwd(), 'pet-sprites', rel);
      expect(existsSync(fullPath)).toBe(true);
      expect(statSync(fullPath).size).toBeGreaterThan(10_000);
    }
  });

  it('plays, repeats after onended gap up to maxRings, deduplicates, and fades out on stop', () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<() => void>>();
    const mockWindow = {
      location: { protocol: 'http:' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    vi.stubGlobal('window', mockWindow);
    vi.stubGlobal('Audio', MockAudio);

    const stop1 = startGentleRingtoneLoop({ scene: 'checkin', maxRings: 2 });
    expect(MockAudio.instances).toHaveLength(1);
    const first = MockAudio.instances[0];
    expect(first.src).toContain('audio/ring-default.mp3');
    expect(first.playCalls).toBe(1);

    // Ends first phrase -> waits gapMs -> plays 2nd phrase
    first.onended?.();
    expect(first.playCalls).toBe(1);
    vi.advanceTimersByTime(resolveRingtoneSpec('checkin').gapMs);
    expect(first.playCalls).toBe(2);

    // Starting a second loop automatically stops/fades out the first
    const stop2 = startGentleRingtoneLoop({ scene: 'late-night', maxRings: 2 });
    expect(MockAudio.instances).toHaveLength(2);
    const second = MockAudio.instances[1];
    expect(second.src).toContain('audio/ring-gentle.mp3');
    vi.advanceTimersByTime(150);
    expect(first.paused).toBe(true);

    stop2();
    vi.advanceTimersByTime(150);
    expect(second.paused).toBe(true);
    stop1();
  });

  it('retries ringtone playback on first user gesture if autoplay was blocked', async () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockWindow = {
      location: { protocol: 'http:' },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    vi.stubGlobal('window', mockWindow);

    class BlockedOnceAudio extends MockAudio {
      constructor(src: string) {
        super(src);
        const err = new Error('blocked');
        err.name = 'NotAllowedError';
        this.nextPlayError = err;
      }
    }
    vi.stubGlobal('Audio', BlockedOnceAudio);

    const stop = startGentleRingtoneLoop({ scene: 'checkin', maxRings: 2 });
    await Promise.resolve();
    const audio = MockAudio.instances[0];
    expect(audio.playCalls).toBe(1);
    expect(listeners.get('pointerdown')?.size).toBe(1);

    // Simulate user clicking anywhere -> retries playback cleanly
    for (const fn of [...(listeners.get('pointerdown') ?? [])]) fn();
    await Promise.resolve();
    expect(audio.playCalls).toBe(2);
    expect(audio.paused).toBe(false);
    stop();
  });
});
