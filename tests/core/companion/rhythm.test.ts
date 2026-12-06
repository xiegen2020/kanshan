import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_COMPANION_SETTINGS,
  MIN_SLOT_SPACING_MS,
  allocateDailySlots,
  applyNudgeFeedback,
  createEmptyLedger,
  evaluateProactiveGate,
  isQuietHour,
  markNudgeDispatched,
  syncLedgerForDay,
} from '../../../src/core/companion/rhythm.js';
import { createAppRuntime } from '../../../src/main/appRuntime.js';

const tempDirs: string[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('companion rhythm pure state machine', () => {
  it('handles overnight and daytime quiet hour spans accurately', () => {
    expect(isQuietHour(23, 23, 8)).toBe(true);
    expect(isQuietHour(3, 23, 8)).toBe(true);
    expect(isQuietHour(8, 23, 8)).toBe(false);
    expect(isQuietHour(14, 23, 8)).toBe(false);
    expect(isQuietHour(13, 12, 14)).toBe(true);
    expect(isQuietHour(10, 9, 9)).toBe(false);
  });

  it('allocates spaced daily slots inside non-quiet active hours', () => {
    const morning = new Date(2026, 11, 6, 9, 0, 0).getTime();
    const slots = allocateDailySlots({
      nowMs: morning,
      targetCount: 3,
      quietFromHour: 23,
      quietToHour: 8,
      rng: () => 0.5,
    });
    expect(slots).toHaveLength(3);
    for (let i = 0; i < slots.length; i++) {
      expect(isQuietHour(new Date(slots[i]).getHours(), 23, 8)).toBe(false);
      if (i > 0) expect(slots[i] - slots[i - 1]).toBeGreaterThanOrEqual(MIN_SLOT_SPACING_MS);
    }
  });

  it('enforces focus-quiet, active typing, away, daily cap, and 2-dismissal backoff', () => {
    const noon = new Date(2026, 11, 6, 12, 0, 0).getTime();
    const settings = { ...DEFAULT_COMPANION_SETTINGS, dailyCap: 2, minIdleSec: 90, maxIdleSec: 2700 };
    const ledger = {
      ...syncLedgerForDay(createEmptyLedger(), settings, noon, () => 0),
      plannedSlots: [noon - 1000, noon + 3 * 3600_000],
    };

    expect(
      evaluateProactiveGate({ nowMs: noon, settings, ledger, focusQuiet: true, uiBusy: false, idleSec: 120 }),
    ).toEqual({ allow: false, reason: 'focus-quiet' });

    expect(
      evaluateProactiveGate({ nowMs: noon, settings, ledger, focusQuiet: false, uiBusy: false, idleSec: 10 }),
    ).toEqual({ allow: false, reason: 'user-active' });

    expect(
      evaluateProactiveGate({ nowMs: noon, settings, ledger, focusQuiet: false, uiBusy: false, idleSec: 3600 }),
    ).toEqual({ allow: false, reason: 'user-away' });

    expect(
      evaluateProactiveGate({ nowMs: noon, settings, ledger, focusQuiet: false, uiBusy: false, idleSec: 180 }),
    ).toEqual({ allow: true });

    const dismissedTwice = applyNudgeFeedback(applyNudgeFeedback(ledger, 'dismiss'), 'dismiss');
    expect(
      evaluateProactiveGate({ nowMs: noon, settings, ledger: dismissedTwice, focusQuiet: false, uiBusy: false, idleSec: 180 }),
    ).toEqual({ allow: false, reason: 'backed-off' });

    const reengaged = applyNudgeFeedback(dismissedTwice, 'engage');
    expect(reengaged.consecutiveDismissals).toBe(0);

    const afterManual = markNudgeDispatched(ledger, noon, 'promise:1', true);
    expect(afterManual.sentCount).toBe(0);
    const afterAuto = markNudgeDispatched(ledger, noon, 'promise:1', false);
    expect(afterAuto.sentCount).toBe(1);
  });
});

describe('runtime interactive revisit bubbles & actions', () => {
  it('dispatches due promise bubble and supports done / snooze / mute actions cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhihu-pet-companion-'));
    tempDirs.push(dir);
    const received: Array<{ id: string; text: string; kind: string }> = [];
    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dir,
      env: {},
      callbacks: {
        onRichBubble: (b) => received.push({ id: b.id, text: b.text, kind: b.kind }),
      },
    });
    cleanups.push(() => runtime.close());

    const now = Date.now();
    const p1 = runtime.sqlite.add({
      kind: 'promise',
      subject: '长回答',
      content: '把远程办公那篇回答补完',
      dueAt: now - 60_000,
      now: now - 3600_000,
    });

    const manual = runtime.triggerProactiveNudge({ manual: true, nowMs: now });
    expect(manual.dispatched).toBe(true);
    expect(manual.bubble?.kind).toBe('promise');
    expect(manual.bubble?.text).not.toContain('我');
    expect(manual.bubble?.actions?.map((a) => a.id)).toEqual(['promise:done', 'promise:snooze', 'promise:mute']);
    expect(received).toHaveLength(1);

    // Snooze shifts dueAt +3 days
    const snoozeRes = runtime.handleBubbleAction({
      bubbleId: manual.bubble!.id,
      actionId: 'promise:snooze',
      memoryId: p1.id,
    });
    expect(snoozeRes.ok).toBe(true);
    expect(snoozeRes.reply).toContain('刘看山');
    expect(runtime.sqlite.duePromises(now)).toHaveLength(0);

    // Mute removes memory & writes boundary
    const p2 = runtime.sqlite.add({
      kind: 'promise',
      subject: '考证',
      content: '这周末刷两套考证题',
      dueAt: now - 10_000,
      now: now - 3600_000,
    });
    const muteRes = runtime.handleBubbleAction({
      bubbleId: 'promise-2',
      actionId: 'promise:mute',
      memoryId: p2.id,
    });
    expect(muteRes.ok).toBe(true);
    expect(runtime.sqlite.list({ kind: 'boundary' }).some((b) => b.subject.includes('考证'))).toBe(true);

    // Done archives the promise
    const doneRes = runtime.handleBubbleAction({
      bubbleId: 'promise-1',
      actionId: 'promise:done',
      memoryId: p1.id,
    });
    expect(doneRes.ok).toBe(true);
    expect(runtime.sqlite.list({ kind: 'promise' })).toHaveLength(0);
  });
});
