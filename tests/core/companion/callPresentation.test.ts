import { describe, it, expect } from 'vitest';
import { buildProactiveCallInvite } from '../../../src/core/companion/proactiveCall.js';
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
  resolveCallRigMood,
} from '../../../src/renderer/lib/callPresentation.js';

describe('callPresentation helpers', () => {
  it('resolves scene metadata for all proactive scenes and default voice call', () => {
    expect(callSceneMeta('promise').badge).toBe('记着的事');
    expect(callSceneMeta('late-night').tone).toBe('indigo');
    expect(callSceneMeta('stock-comfort').tone).toBe('amber');
    expect(callSceneMeta('note').badge).toBe('旧纸条');
    expect(callSceneMeta('checkin').badge).toBe('桌边问候');
    expect(callSceneMeta(undefined).badge).toBe('实时语音');
    expect(callBackdropSpec('checkin')).toMatchObject({
      relPath: 'covers/cover_3d_call.png',
      listenRelPath: 'covers/cover_3d_listen.png',
      videoRelPath: 'covers/cover_3d_call.mp4',
      talkVideoRelPath: 'covers/cover_3d_talk.mp4',
      isDarkTop: false,
    });
    expect(callBackdropSpec('late-night')).toMatchObject({
      relPath: 'covers/cover_pixar.png',
      listenRelPath: 'covers/cover_pixar.png',
      videoRelPath: 'covers/cover_pixar.mp4',
      talkVideoRelPath: 'covers/cover_pixar.mp4',
      isDarkTop: true,
    });

    // Motion state switching: active on ringing/speaking, completely still while listening to user
    expect(resolveCallMotionMode('incoming')).toBe('ringing');
    expect(resolveCallMotionMode('speaking')).toBe('speaking');
    expect(resolveCallMotionMode('listening')).toBe('listening');
    expect(resolveCallMotionMode('connecting')).toBe('listening');
    expect(resolveCallMotionMode('error')).toBe('listening');

    const daySpec = callBackdropSpec('checkin');
    expect(resolveCallBackdropMedia(daySpec, 'ringing')).toEqual({
      imageRelPath: 'covers/cover_3d_call.png',
      videoRelPath: 'covers/cover_3d_call.mp4',
      animate: true,
    });
    expect(resolveCallBackdropMedia(daySpec, 'speaking')).toEqual({
      imageRelPath: 'covers/cover_3d_listen.png',
      videoRelPath: 'covers/cover_3d_talk.mp4',
      animate: true,
    });
    expect(resolveCallBackdropMedia(daySpec, 'listening')).toEqual({
      imageRelPath: 'covers/cover_3d_listen.png',
      videoRelPath: 'covers/cover_3d_talk.mp4',
      animate: false,
    });
  });

  it('partitions accept, decline, and quick secondary actions from call invites', () => {
    const now = new Date(2026, 11, 6, 20, 0, 0).getTime();
    const { bubble } = buildProactiveCallInvite({
      scene: 'promise',
      nowMs: now,
      ringtone: true,
      memoryId: 7,
      snippet: '完成桌面来电体验优化',
    });

    const parts = partitionCallActions(bubble.actions);
    expect(parts.accept.id).toBe('call:accept');
    expect(parts.decline.id).toBe('call:decline');
    expect(parts.secondary.map((a) => a.id)).toEqual(['promise:done']);

    const fallback = partitionCallActions(undefined);
    expect(fallback.accept.id).toBe('call:accept');
    expect(fallback.decline.id).toBe('call:decline');
    expect(fallback.secondary).toEqual([]);
  });

  it('maps call phase and mute state to KanshanRig mood, labels, and mm:ss duration', () => {
    expect(resolveCallRigMood('incoming', false)).toBe('calling');
    expect(resolveCallRigMood('connecting', false)).toBe('thinking');
    expect(resolveCallRigMood('speaking', false)).toBe('speaking');
    expect(resolveCallRigMood('listening', true)).toBe('muted');
    expect(resolveCallRigMood('listening', false)).toBe('calling');

    expect(formatCallStateLabel('incoming', false)).toContain('来电');
    expect(formatCallStateLabel('speaking', false)).toContain('说话');
    expect(formatCallStateLabel('listening', true)).toContain('静音');

    expect(formatCallDuration(0)).toBe('00:00');
    expect(formatCallDuration(65_400)).toBe('01:05');
    expect(formatCallDuration(-500)).toBe('00:00');
  });

  it('clamps browser right call sidebar width within min/max and viewport safety bounds', () => {
    expect(clampCallSidebarWidth(Number.NaN, 1440)).toBe(CALL_SIDEBAR_DEFAULT_WIDTH);
    expect(clampCallSidebarWidth(180, 1440)).toBe(CALL_SIDEBAR_MIN_WIDTH);
    expect(clampCallSidebarWidth(700, 1440)).toBe(CALL_SIDEBAR_MAX_WIDTH);
    expect(clampCallSidebarWidth(440, 1440)).toBe(440);
    // On a tighter 840px viewport, leave at least 460px for the workspace (max 380px)
    expect(clampCallSidebarWidth(500, 840)).toBe(380);
  });
});
