import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeHeatLevels,
  computeStreaks,
  createActivityStore,
  toLocalDateStr,
} from '../../../src/core/telemetry/activityStore.js';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) {
    cleanups.pop()!();
  }
});

function createTempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'kanshan-telemetry-'));
  const store = createActivityStore(join(dir, 'telemetry.sqlite'));
  cleanups.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

describe('activityStore & heatmap aggregation', () => {
  it('computes quantile heat levels and respects sparse fallback thresholds', () => {
    expect(computeHeatLevels([0, 0, 0], 'activity')).toEqual([0, 0, 0]);
    expect(computeHeatLevels([0, 1, 2, 7], 'activity')).toEqual([0, 1, 2, 4]);
    expect(computeHeatLevels([0, 1000, 5000, 12000, 30000], 'token')).toEqual([0, 1, 2, 3, 4]);
  });

  it('computes current streak from yesterday when today has no activity yet', () => {
    expect(computeStreaks([false, true, true, true, false])).toEqual({ current: 3, best: 3 });
    expect(computeStreaks([true, true, false, true, true])).toEqual({ current: 2, best: 2 });
    expect(computeStreaks([true, true, true, false, false])).toEqual({ current: 0, best: 3 });
  });

  it('records daily token usage and activities, aggregates by model, and deduplicates backfill via refKey', () => {
    const store = createTempStore();
    const baseMs = new Date(2026, 11, 6, 15, 0, 0).getTime(); // 2026-12-06 15:00 local
    const dayMs = 86_400_000;
    const yesterdayMs = baseMs - dayMs;
    const twoDaysAgoMs = baseMs - 2 * dayMs;

    store.recordTokenUsage({
      model: 'doubao-seed-2-0-lite-260428',
      operation: 'chat',
      category: 'chat',
      inputTokens: 1200,
      outputTokens: 450,
      cachedTokens: 300,
      totalTokens: 1650,
      durationMs: 900,
      now: baseMs,
    });
    store.recordTokenUsage({
      model: 'doubao-seed-2-0-pro-260428',
      operation: 'complete',
      category: 'writing',
      inputTokens: 3000,
      outputTokens: 1500,
      totalTokens: 4500,
      durationMs: 2100,
      now: yesterdayMs,
    });
    store.recordTokenUsage({
      model: 'doubao-seedream',
      operation: 'image',
      category: 'companion',
      totalTokens: 0,
      now: baseMs,
    });

    store.recordActivity({
      category: 'companion',
      action: 'feed_pet',
      label: '投喂刘看山：新鲜北冰洋鳕鱼',
      refKey: 'feed:1',
      now: baseMs,
    });
    store.recordActivity({
      category: 'writing',
      action: 'draft_generate',
      label: '起草草稿：复盘方法',
      refKey: 'draft:d1',
      now: yesterdayMs,
    });

    const snap = store.buildHeatmapSnapshot({
      days: 14,
      nowMs: baseMs,
      backfill: [
        // 重复的 refKey 不应二次累加
        {
          ts: baseMs,
          category: 'companion',
          action: 'feed_pet',
          label: '重复投喂',
          refKey: 'feed:1',
        },
        // 新的历史回溯记录应并入两日前
        {
          ts: twoDaysAgoMs,
          category: 'stock',
          action: 'stock_review',
          label: '历史收盘复盘',
          refKey: 'review:2026-12-04',
        },
      ],
    });

    expect(snap.days).toBe(14);
    expect(snap.isDemo).toBe(false);
    expect(snap.hasRealTokens).toBe(true);
    expect(snap.summary.totalActivities).toBe(3);
    expect(snap.summary.totalTokens).toBe(6150);
    expect(snap.summary.inputTokens).toBe(4200);
    expect(snap.summary.outputTokens).toBe(1950);
    expect(snap.summary.cachedTokens).toBe(300);
    expect(snap.summary.llmCalls).toBe(2);
    expect(snap.summary.imageCalls).toBe(1);
    expect(snap.summary.currentStreak).toBe(3);
    expect(snap.summary.bestStreak).toBe(3);
    expect(snap.summary.tokenCurrentStreak).toBe(2);
    expect(snap.summary.peakTokenDay).toEqual({
      date: toLocalDateStr(yesterdayMs),
      value: 4500,
    });
    expect(snap.summary.models[0]).toMatchObject({
      model: 'doubao-seed-2-0-pro-260428',
      totalTokens: 4500,
      calls: 1,
    });
  });

  it('produces deterministic preview data when demoMode is enabled without writing to SQLite', () => {
    const store = createTempStore();
    const baseMs = new Date(2026, 11, 6, 15, 0, 0).getTime();

    const demo1 = store.buildHeatmapSnapshot({ days: 91, nowMs: baseMs, demoMode: true });
    const demo2 = store.buildHeatmapSnapshot({ days: 91, nowMs: baseMs, demoMode: true });
    expect(demo1.isDemo).toBe(true);
    expect(demo1.summary.totalTokens).toBeGreaterThan(0);
    expect(demo1.summary.totalActivities).toBeGreaterThan(0);
    expect(demo1.summary.currentStreak).toBeGreaterThanOrEqual(8);
    expect(demo1.summary.totalTokens).toBe(demo2.summary.totalTokens);

    // Real mode remains completely clean
    const real = store.buildHeatmapSnapshot({ days: 91, nowMs: baseMs, demoMode: false });
    expect(real.isDemo).toBe(false);
    expect(real.summary.totalTokens).toBe(0);
    expect(real.summary.totalActivities).toBe(0);
    expect(real.summary.totalFocusMinutes).toBe(0);
    expect(demo1.summary.totalFocusMinutes).toBeGreaterThan(0);
  });

  it('aggregates daily focus, work, and meeting durations with streak and peak tracking', () => {
    const store = createTempStore();
    const baseMs = new Date(2026, 11, 6, 15, 0, 0).getTime();
    const dayMs = 86_400_000;
    const yesterdayMs = baseMs - dayMs;

    store.recordFocusDelta({ focusSec: 2400, workSec: 3000, meetingSec: 600, activeSec: 3600, score: 78, now: baseMs });
    store.recordFocusDelta({ focusSec: 1200, workSec: 1500, meetingSec: 0, activeSec: 1800, score: 88, now: baseMs });
    store.recordFocusDelta({ focusSec: 5400, workSec: 6000, meetingSec: 1800, activeSec: 7800, score: 92, now: yesterdayMs });

    const snap = store.buildHeatmapSnapshot({ days: 7, nowMs: baseMs });
    expect(snap.hasRealFocus).toBe(true);
    expect(snap.summary.totalFocusMinutes).toBe(150);
    expect(snap.summary.totalWorkMinutes).toBe(175);
    expect(snap.summary.totalMeetingMinutes).toBe(40);
    expect(snap.summary.focusCurrentStreak).toBe(2);
    expect(snap.summary.focusBestStreak).toBe(2);
    expect(snap.summary.peakFocusDay).toEqual({
      date: toLocalDateStr(yesterdayMs),
      value: 90,
    });
    const todayCell = snap.cells[snap.cells.length - 1]!;
    expect(todayCell.focusMinutes).toBe(60);
    expect(todayCell.peakFocusScore).toBe(88);
    expect(todayCell.focusLevel).toBeGreaterThan(0);
  });
});
