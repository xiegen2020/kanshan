import type { FocusMonitor, FocusSample, FocusSnapshot, FocusState } from '../core/focus/monitor.js';
import type { SqliteMemoryStore } from '../core/memory/sqliteStore.js';

export interface SchedulerDeps {
  focus: FocusMonitor;
  memory: SqliteMemoryStore;
  sampleDesktop: () => FocusSample;
  onFocusStateChange: (state: FocusState, snapshot: FocusSnapshot) => void;
  /** 每次采样同步回调给桌宠活动镜像（打字/炒股/看视频动作同步） */
  onDesktopSample?: (sample: FocusSample) => void;
  onRemind: (text: string) => void;
  /** 可选节律巡检钩子（接入主动陪伴门控与交互气泡后替代裸文本提醒） */
  onProactiveCheck?: (idleSec: number) => void;
  /** 可选每日活体仪式钩子（清晨自动画梦 / 晚间自动记日记 / 深夜轻关怀） */
  onDailyLifeTick?: (idleSec: number) => void;
  /** 可选持仓情绪陪伴轮询钩子（交易时段与收盘窗触发，每 3 分钟检查一次） */
  onStockPulseTick?: () => void;
  log?: (msg: string) => void;
  focusIntervalMs?: number;
  promiseIntervalMs?: number;
  proactiveIntervalMs?: number;
  stockIntervalMs?: number;
  startupDailyDelayMs?: number;
}

export interface SchedulerHandle {
  start(): void;
  stop(): void;
  checkPromisesNow(): string | null;
  lastIdleSec(): number;
}

export function createScheduler(deps: SchedulerDeps): SchedulerHandle {
  const focusInterval = deps.focusIntervalMs ?? 2000;
  const promiseInterval = deps.promiseIntervalMs ?? 5 * 60_000;
  const proactiveInterval = deps.proactiveIntervalMs ?? 60_000;
  const stockInterval = deps.stockIntervalMs ?? 3 * 60_000;
  let focusTimer: NodeJS.Timeout | null = null;
  let promiseTimer: NodeJS.Timeout | null = null;
  let proactiveTimer: NodeJS.Timeout | null = null;
  let stockTimer: NodeJS.Timeout | null = null;
  let startupDailyTimer: NodeJS.Timeout | null = null;
  let lastFocusState: FocusState = deps.focus.snapshot().state;
  let latestIdleSec = 0;
  const remindedPromiseIds = new Set<number>();

  function tickFocus() {
    try {
      const sample = deps.sampleDesktop();
      latestIdleSec = sample.idleSec;
      const snap = deps.focus.push(sample);
      if (snap.state !== lastFocusState) {
        lastFocusState = snap.state;
        deps.onFocusStateChange(snap.state, snap);
      }
      deps.onDesktopSample?.(sample);
    } catch (e) {
      deps.log?.(`focus sample failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function checkPromisesNow(): string | null {
    const snap = deps.focus.snapshot();
    if (snap.shouldQuiet) return null;
    const due = deps.memory.duePromises().filter((p) => !remindedPromiseIds.has(p.id));
    if (!due.length) return null;
    const first = due[0];
    remindedPromiseIds.add(first.id);
    const msg = `之前约好的「${first.content.slice(0, 28)}」，还做吗？不做刘看山就不惦记了。`;
    deps.onRemind(msg);
    deps.log?.(`promise reminded id=${first.id}`);
    return msg;
  }

  return {
    start() {
      if (focusTimer) return;
      // 启动先衰减 30 天前的低重要度旧记忆
      try {
        const archived = deps.memory.decay(30);
        if (archived > 0) deps.log?.(`memory decay archived=${archived}`);
      } catch (e) {
        deps.log?.(`memory decay error: ${e instanceof Error ? e.message : String(e)}`);
      }
      tickFocus();
      focusTimer = setInterval(tickFocus, focusInterval);
      if (deps.onProactiveCheck || deps.onDailyLifeTick) {
        proactiveTimer = setInterval(() => {
          try {
            deps.onProactiveCheck?.(latestIdleSec);
          } catch (e) {
            deps.log?.(`proactive check failed: ${e instanceof Error ? e.message : String(e)}`);
          }
          try {
            deps.onDailyLifeTick?.(latestIdleSec);
          } catch (e) {
            deps.log?.(`daily life tick failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }, proactiveInterval);
      } else {
        promiseTimer = setInterval(() => {
          checkPromisesNow();
        }, promiseInterval);
      }
      if (deps.onStockPulseTick) {
        stockTimer = setInterval(() => {
          try {
            deps.onStockPulseTick?.();
          } catch (e) {
            deps.log?.(`stock pulse tick failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }, stockInterval);
      }
      if (deps.onDailyLifeTick) {
        startupDailyTimer = setTimeout(() => {
          startupDailyTimer = null;
          try {
            deps.onDailyLifeTick?.(latestIdleSec);
          } catch (e) {
            deps.log?.(`startup daily life tick failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }, deps.startupDailyDelayMs ?? 12_000);
      }
    },
    stop() {
      if (focusTimer) clearInterval(focusTimer);
      if (promiseTimer) clearInterval(promiseTimer);
      if (proactiveTimer) clearInterval(proactiveTimer);
      if (stockTimer) clearInterval(stockTimer);
      if (startupDailyTimer) clearTimeout(startupDailyTimer);
      focusTimer = null;
      promiseTimer = null;
      proactiveTimer = null;
      stockTimer = null;
      startupDailyTimer = null;
    },
    checkPromisesNow,
    lastIdleSec: () => latestIdleSec,
  };
}
