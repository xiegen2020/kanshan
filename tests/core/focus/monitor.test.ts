import { describe, expect, it } from 'vitest';
import { classifyExe, createFocusMonitor, type FocusSample } from '../../../src/core/focus/monitor.js';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function sample(ts: number, patch: Partial<FocusSample> = {}): FocusSample {
  return { ts, exe: 'Code.exe', idleSec: 0, isFullscreen: false, micInUse: false, qunsBusy: false, ...patch };
}

describe('desktop focus monitor', () => {
  it.each([
    ['C:\\Program Files\\Microsoft VS Code\\Code.EXE', 'work'],
    ['ms-teams.exe', 'meeting'], ['CptHost.exe', 'meeting'], ['wemeetapp.exe', 'meeting'],
    ['Feishu.exe', 'meeting'], ['DingTalk.exe', 'meeting'], ['Discord.exe', 'meeting'], ['webexmta.exe', 'meeting'],
    ['steam.exe', 'entertainment'], ['explorer.exe', 'system'], ['private-program.exe', 'unknown'],
  ])('classifies %s locally', (exe, category) => {
    expect(classifyExe(exe)).toBe(category);
  });

  it('requires two focus samples and holds focus until two samples score below 50', () => {
    const monitor = createFocusMonitor();
    expect(monitor.push(sample(0))).toMatchObject({ state: 'normal', score: 40, shouldQuiet: false });
    expect(monitor.push(sample(3 * MINUTE))).toMatchObject({ state: 'normal', score: 60 });
    expect(monitor.push(sample(3 * MINUTE + SECOND))).toMatchObject({ state: 'focus', score: 60, shouldQuiet: true });
    const profile = { idleSec: 60 };
    expect(monitor.push(sample(8 * MINUTE, profile))).toMatchObject({ state: 'focus', score: 55 });
    expect(monitor.push(sample(8 * MINUTE + SECOND, profile))).toMatchObject({ state: 'focus', score: 55 });
    const switched = { exe: 'other.exe', idleSec: 60 };
    expect(monitor.push(sample(8 * MINUTE + 2 * SECOND, switched))).toMatchObject({ state: 'focus', score: 15 });
    expect(monitor.push(sample(8 * MINUTE + 3 * SECOND, switched))).toMatchObject({ state: 'normal', score: 15 });
  });

  it('resets a pending transition when the next sample targets a different state', () => {
    const monitor = createFocusMonitor();
    expect(monitor.push(sample(0, { idleSec: 180 })).state).toBe('normal');
    expect(monitor.push(sample(SECOND, { idleSec: 601 })).state).toBe('normal');
    expect(monitor.push(sample(2 * SECOND, { idleSec: 600 })).state).toBe('normal');
    expect(monitor.push(sample(3 * SECOND, { idleSec: 180 })).state).toBe('distracted');
    expect(monitor.push(sample(4 * SECOND, { idleSec: 601 })).state).toBe('distracted');
    expect(monitor.push(sample(5 * SECOND, { idleSec: 601 }))).toMatchObject({ state: 'away', shouldQuiet: true });
  });

  it.each([{ qunsBusy: true }, { isFullscreen: true }, { micInUse: true }, { exe: 'Zoom.exe' }])(
    'suppresses %o immediately and waits for 30 clean seconds before confirming exit', (signal) => {
      const monitor = createFocusMonitor();
      expect(monitor.push(sample(0, signal))).toMatchObject({ state: 'normal', shouldQuiet: true });
      expect(monitor.push(sample(SECOND, signal))).toMatchObject({ state: 'dnd', shouldQuiet: true });
      monitor.push(sample(2 * SECOND));
      expect(monitor.push(sample(31 * SECOND)).state).toBe('dnd');
      expect(monitor.push(sample(32 * SECOND)).state).toBe('dnd');
      expect(monitor.push(sample(33 * SECOND))).toMatchObject({ state: 'normal', shouldQuiet: false });
    },
  );

  it('restarts the 30-second clean interval after renewed suppression', () => {
    const monitor = createFocusMonitor();
    monitor.push(sample(0, { micInUse: true }));
    monitor.push(sample(SECOND, { micInUse: true }));
    monitor.push(sample(2 * SECOND));
    monitor.push(sample(20 * SECOND, { micInUse: true }));
    monitor.push(sample(21 * SECOND));
    expect(monitor.push(sample(40 * SECOND)).state).toBe('dnd');
    expect(monitor.push(sample(41 * SECOND)).state).toBe('dnd');
  });

  it('toggles manual DND immediately and keeps an active hard suppression quiet', () => {
    const monitor = createFocusMonitor({ now: () => 12 });
    expect(monitor.setManualDnd(true)).toMatchObject({ manualDnd: true, state: 'dnd', shouldQuiet: true });
    expect(monitor.setManualDnd(false)).toMatchObject({ manualDnd: false, state: 'normal', shouldQuiet: false });
    monitor.push(sample(20, { isFullscreen: true }));
    monitor.setManualDnd(true);
    expect(monitor.setManualDnd(false)).toMatchObject({ manualDnd: false, shouldQuiet: true });
  });

  it('applies entertainment and switch penalties within the rolling window', () => {
    const monitor = createFocusMonitor();
    expect(monitor.push(sample(0, { exe: 'steam.exe' })).score).toBe(10);
    for (let i = 1; i <= 11; i++) monitor.push(sample(i * SECOND, { exe: `app-${i}.exe` }));
    expect(monitor.snapshot().score).toBe(25);
    expect(monitor.push(sample(12 * SECOND)).score).toBe(0);
    expect(monitor.push(sample(11 * MINUTE)).score).toBe(80);
  });

  it('uses only the most recent 20 samples for the 90-percent activity bonus', () => {
    const monitor = createFocusMonitor();
    for (let i = 0; i < 20; i++) monitor.push(sample(i * SECOND, { idleSec: i < 3 ? 60 : 0 }));
    expect(monitor.snapshot().score).toBe(15);
    expect(monitor.push(sample(20 * SECOND)).score).toBe(40);
  });

  it('keeps diagnostic output bounded and excludes process names from every field', () => {
    const monitor = createFocusMonitor();
    const secret = 'sensitive-client-name.exe';
    monitor.push(sample(0, { exe: secret }));
    expect(monitor.recentReasons()).toEqual([expect.objectContaining({ ts: 0, category: 'unknown', state: 'normal' })]);
    monitor.push(sample(11 * MINUTE, { exe: secret }));
    const reasons = monitor.recentReasons();
    expect(reasons).toEqual([expect.objectContaining({ ts: 11 * MINUTE, category: 'unknown' })]);
    expect(JSON.stringify({ snapshot: monitor.snapshot(), reasons })).not.toContain(secret);
  });
});
