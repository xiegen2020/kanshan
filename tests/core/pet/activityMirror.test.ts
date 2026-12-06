import { describe, expect, it } from 'vitest';
import { classifyWindowActivity, createActivityMirror } from '../../../src/core/pet/activityMirror.js';

describe('activityMirror', () => {
  it('classifies stock apps, browser stock tabs, video apps, video tabs, and work apps', () => {
    expect(classifyWindowActivity('hexin.exe')).toBe('trading');
    expect(classifyWindowActivity('C:\\Program Files\\EastMoney\\mainfree.exe')).toBe('trading');
    expect(classifyWindowActivity('msedge.exe', '贵州茅台(600519) K线图 - 东方财富网')).toBe('trading');
    expect(classifyWindowActivity('chrome.exe', 'NVDA - TradingView')).toBe('trading');
    expect(classifyWindowActivity('chrome.exe', '雪球 - 自选股行情')).toBe('trading');

    expect(classifyWindowActivity('bilibili.exe')).toBe('watching');
    expect(classifyWindowActivity('PotPlayerMini64.exe', 'movie.mkv')).toBe('watching');
    expect(classifyWindowActivity('chrome.exe', '【黑客松】桌面宠物演示_哔哩哔哩_bilibili')).toBe('watching');
    expect(classifyWindowActivity('msedge.exe', 'Lo-fi beats - YouTube')).toBe('watching');

    expect(classifyWindowActivity('Code.exe', 'PetApp.tsx - zhihu')).toBe('work-app');
    expect(classifyWindowActivity('WINWORD.EXE', '产品方案.docx')).toBe('work-app');
    expect(classifyWindowActivity('explorer.exe', '桌面')).toBe('other');
  });

  it('switches cleanly between typing(working), trading, watching, and idle with hysteresis', () => {
    const mirror = createActivityMirror({
      typingHoldMs: 4000,
      releaseGraceMs: 1500,
      workIdleMaxSec: 4,
    });

    const t0 = 10_000;
    // Typing anywhere immediately triggers working
    expect(mirror.update({ ts: t0, exe: 'chrome.exe', title: '知乎创作中心', idleSec: 0 })).toBe('idle');
    expect(mirror.recordTyping(t0 + 200)).toBe('working');
    // Holds working while within typingHoldMs
    expect(mirror.update({ ts: t0 + 3000, exe: 'chrome.exe', title: '知乎创作中心', idleSec: 2 })).toBe('working');
    // Stops typing and passes releaseGraceMs -> back to idle
    expect(mirror.update({ ts: t0 + 5000, exe: 'chrome.exe', title: '知乎创作中心', idleSec: 5 })).toBe('idle');

    // Opening 同花顺 -> trading, and typing a stock ticker keeps trading!
    expect(mirror.update({ ts: t0 + 6000, exe: 'hexin.exe', title: '同花顺', idleSec: 0 })).toBe('trading');
    expect(mirror.recordTyping(t0 + 6500)).toBe('trading');

    // Switching to Bilibili video while typing paused -> watching
    expect(mirror.update({ ts: t0 + 12_000, exe: 'chrome.exe', title: '测试视频 - bilibili', idleSec: 1 })).toBe('watching');
    // Typing a comment/danmaku temporarily mirrors working, then returns to watching after typing stops
    expect(mirror.recordTyping(t0 + 13_000)).toBe('working');
    expect(mirror.update({ ts: t0 + 18_000, exe: 'chrome.exe', title: '测试视频 - bilibili', idleSec: 5 })).toBe('watching');

    // Brief alt-tab to explorer stays debounced within releaseGraceMs, then settles to idle
    expect(mirror.update({ ts: t0 + 18_800, exe: 'explorer.exe', title: '桌面', idleSec: 1 })).toBe('watching');
    expect(mirror.update({ ts: t0 + 20_000, exe: 'explorer.exe', title: '桌面', idleSec: 2 })).toBe('idle');

    // Built-in Studio stock tab also triggers trading
    expect(mirror.update({ ts: t0 + 21_000, exe: 'electron.exe', title: '刘看山', idleSec: 0, studioTab: 'stock' })).toBe('trading');

    // Away (>180s idle) always yields to idle so sleep takes over
    expect(mirror.update({ ts: t0 + 22_000, exe: 'hexin.exe', title: '同花顺', idleSec: 200 })).toBe('idle');
  });
});
