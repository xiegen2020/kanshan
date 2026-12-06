import { describe, it, expect, vi, afterEach } from 'vitest';
import { createFocusMonitor } from '../../src/core/focus/monitor.js';
import { createSqliteMemoryStore } from '../../src/core/memory/sqliteStore.js';
import { createScheduler } from '../../src/main/scheduler.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe('createScheduler', () => {
  it('triggers due promise reminder once when not quiet and suppresses during manual DND', () => {
    let now = 1_700_000_000_000;
    const focus = createFocusMonitor({ now: () => now });
    const memory = createSqliteMemoryStore(':memory:');
    cleanups.push(() => memory.close());

    memory.add({
      kind: 'promise',
      subject: '回答',
      content: '这周把知乎长回答写完',
      dueAt: now - 60_000,
      now: now - 3600_000,
    });

    const onRemind = vi.fn();
    const onFocusStateChange = vi.fn();
    const sched = createScheduler({
      focus,
      memory,
      sampleDesktop: () => ({ ts: now, exe: 'code.exe', idleSec: 5, isFullscreen: false, micInUse: false, qunsBusy: false }),
      onFocusStateChange,
      onRemind,
      focusIntervalMs: 60_000,
      promiseIntervalMs: 60_000,
    });
    cleanups.push(() => sched.stop());

    // Manual DND blocks reminders
    focus.setManualDnd(true);
    expect(sched.checkPromisesNow()).toBeNull();
    expect(onRemind).not.toHaveBeenCalled();

    // Release DND -> reminds once, then deduplicates
    focus.setManualDnd(false);
    const msg = sched.checkPromisesNow();
    expect(msg).toContain('这周把知乎长回答写完');
    expect(msg).toContain('刘看山');
    expect(onRemind).toHaveBeenCalledTimes(1);
    expect(sched.checkPromisesNow()).toBeNull();
  });
});
