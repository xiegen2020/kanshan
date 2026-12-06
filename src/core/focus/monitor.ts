export type AppCategory = 'work' | 'meeting' | 'entertainment' | 'system' | 'unknown';
export type FocusState = 'focus' | 'normal' | 'distracted' | 'away' | 'dnd';

export interface FocusSample {
  ts: number;
  exe: string;
  /** 仅留内存的瞬时前景窗口标题（用于活动镜像，不落盘不写日志） */
  title?: string;
  idleSec: number;
  isFullscreen: boolean;
  micInUse: boolean;
  qunsBusy: boolean;
}

export interface FocusSnapshot {
  state: FocusState;
  score: number;
  manualDnd: boolean;
  shouldQuiet: boolean;
  category: AppCategory;
  reasons: string[];
}

interface FocusReason {
  ts: number;
  category: AppCategory;
  state: FocusState;
  score: number;
  reason: string;
}

export interface FocusMonitor {
  push(sample: FocusSample): FocusSnapshot;
  setManualDnd(on: boolean): FocusSnapshot;
  snapshot(): FocusSnapshot;
  recentReasons(): FocusReason[];
}

const MINUTE_MS = 60_000;
const WINDOW_MS = 10 * MINUTE_MS;
const CLEAN_MS = 30_000;
const CONFIRM_COUNT = 2;

const APPS: ReadonlyMap<string, AppCategory> = new Map([
  ['code', 'work'], ['code - insiders', 'work'], ['cursor', 'work'], ['devenv', 'work'], ['idea64', 'work'],
  ['webstorm64', 'work'], ['pycharm64', 'work'], ['notepad', 'work'], ['notepad++', 'work'],
  ['winword', 'work'], ['excel', 'work'], ['powerpnt', 'work'], ['wps', 'work'], ['obsidian', 'work'],
  ['chrome', 'work'], ['msedge', 'work'], ['firefox', 'work'],
  ['ms-teams', 'meeting'], ['teams', 'meeting'], ['zoom', 'meeting'], ['cpthost', 'meeting'],
  ['wemeetapp', 'meeting'], ['feishu', 'meeting'], ['dingtalk', 'meeting'], ['discord', 'meeting'],
  ['webexmta', 'meeting'],
  ['steam', 'entertainment'], ['steamwebhelper', 'entertainment'], ['epicgameslauncher', 'entertainment'],
  ['league of legends', 'entertainment'], ['valorant-win64-shipping', 'entertainment'], ['minecraft', 'entertainment'],
  ['spotify', 'entertainment'], ['vlc', 'entertainment'], ['bilibili', 'entertainment'], ['douyin', 'entertainment'],
  ['explorer', 'system'], ['taskmgr', 'system'], ['systemsettings', 'system'], ['searchhost', 'system'],
  ['shellexperiencehost', 'system'], ['applicationframehost', 'system'], ['lockapp', 'system'],
]);

function executableName(exe: string): string {
  return exe.trim().toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
}

export function classifyExe(exe: string): AppCategory {
  return APPS.get(executableName(exe)) ?? 'unknown';
}

export function createFocusMonitor({ now = Date.now }: { now?: () => number } = {}): FocusMonitor {
  let autoState: FocusState = 'normal';
  let pending: FocusState | null = null;
  let confirmations = 0;
  let manualDnd = false;
  let hardSuppressed = false;
  let cleanSince: number | null = null;
  let category: AppCategory = 'unknown';
  let score = 0;
  let reasons: string[] = [];
  let lastTimestamp: number | null = null;
  let lastExe: string | null = null;
  let foregroundSince = 0;
  let window: Array<{ ts: number; idleSec: number; switched: boolean }> = [];
  let history: FocusReason[] = [];

  function snapshot(): FocusSnapshot {
    const state = manualDnd ? 'dnd' : autoState;
    return {
      state, score, manualDnd, category,
      shouldQuiet: hardSuppressed || state === 'dnd' || state === 'focus' || state === 'away',
      reasons: manualDnd ? ['manual-dnd', ...reasons] : [...reasons],
    };
  }

  function log(ts: number): FocusSnapshot {
    const current = snapshot();
    history = history.filter((entry) => entry.ts >= ts - WINDOW_MS);
    history.push({ ts, category, state: current.state, score, reason: current.reasons.join(', ') || current.state });
    return current;
  }

  function confirm(target: FocusState): void {
    if (target === autoState) {
      pending = null;
      confirmations = 0;
      return;
    }
    if (target !== pending) {
      pending = target;
      confirmations = 0;
    }
    confirmations++;
    if (confirmations >= CONFIRM_COUNT) {
      autoState = target;
      pending = null;
      confirmations = 0;
    }
  }

  function calculateScore(ts: number, idleSec: number): number {
    let total = 0;
    const continuous = ts - foregroundSince;
    const latest = window.slice(-20);
    const active = latest.filter((sample) => sample.idleSec < 60).length;
    const switches = window.filter((sample) => sample.switched).length;

    if (continuous >= 8 * MINUTE_MS) {
      total += 40;
      reasons.push('same-app-8-minutes');
    } else if (continuous >= 3 * MINUTE_MS) {
      total += 20;
      reasons.push('same-app-3-minutes');
    }
    if (active * 10 >= latest.length * 9) {
      total += 25;
      reasons.push('recent-activity');
    }
    if (switches <= 2) {
      total += 15;
      reasons.push('few-app-switches');
    } else if (switches >= 12) {
      total -= 25;
      reasons.push('frequent-app-switches');
    }
    if (category === 'entertainment') {
      total -= 30;
      reasons.push('entertainment');
    }
    if (idleSec > 180) {
      total -= 40;
      reasons.push('idle-over-3-minutes');
    }
    return Math.max(0, Math.min(100, total));
  }

  function targetState(ts: number, idleSec: number): FocusState {
    if (hardSuppressed) {
      cleanSince = null;
      return 'dnd';
    }
    if (autoState === 'dnd') {
      cleanSince ??= ts;
      if (ts - cleanSince < CLEAN_MS) {
        reasons.push('dnd-cooldown');
        return 'dnd';
      }
    }
    if (idleSec > 600) {
      reasons.push('idle-over-10-minutes');
      return 'away';
    }
    if (idleSec >= 180) {
      reasons.push('idle-at-least-3-minutes');
      return 'distracted';
    }
    return score >= (autoState === 'focus' ? 50 : 60) ? 'focus' : 'normal';
  }

  return {
    push({ ts, exe, idleSec, isFullscreen, micInUse, qunsBusy }) {
      if (lastTimestamp !== null && ts < lastTimestamp) return snapshot();
      lastTimestamp = ts;
      const name = executableName(exe);
      category = APPS.get(name) ?? 'unknown';
      const switched = lastExe !== null && lastExe !== name;
      if (lastExe === null || switched) foregroundSince = ts;
      lastExe = name;
      window = window.filter((sample) => sample.ts >= ts - WINDOW_MS);
      window.push({ ts, idleSec, switched });

      reasons = [];
      if (qunsBusy) reasons.push('system-busy');
      if (isFullscreen) reasons.push('fullscreen');
      if (micInUse) reasons.push('microphone-in-use');
      if (category === 'meeting') reasons.push('meeting');
      hardSuppressed = reasons.length > 0;
      score = hardSuppressed ? 0 : calculateScore(ts, idleSec);
      confirm(targetState(ts, idleSec));
      return log(ts);
    },

    setManualDnd(on) {
      if (manualDnd === on) return snapshot();
      manualDnd = on;
      return log(lastTimestamp === null ? now() : Math.max(lastTimestamp, now()));
    },

    snapshot,

    recentReasons() {
      return history.map((entry) => ({ ...entry }));
    },
  };
}
