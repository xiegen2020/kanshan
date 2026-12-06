/**
 * 主动陪伴节律状态机（纯函数，无 IO）：
 * 把「桌面专注状态 + 勿扰时段 + 每日限量 + 轻度空闲窗口 + 连续婉拒退避 + 条目冷却」合并为统一门控，
 * 让刘看山只在真正不打扰的空隙轻敲桌边。
 */

export interface CompanionSettings {
  enabled: boolean;
  /** 每天最多主动开口次数（0–5） */
  dailyCap: number;
  /** 免打扰起始小时（0–23，如 23） */
  quietFromHour: number;
  /** 免打扰结束小时（0–23，如 8；与 quietFromHour 相等表示全天允许） */
  quietToHour: number;
  /** 触发前需要的最小系统空闲秒数（避免打断打字） */
  minIdleSec: number;
  /** 超过该空闲秒数视为离开电脑，不白发气泡 */
  maxIdleSec: number;
  /** 是否允许在高关怀场景主动发起实时语音来电邀约（需用户点接听才开麦） */
  callInviteEnabled: boolean;
  /** 每天最多自动来电邀约次数（0–3） */
  callDailyCap: number;
  /** 来电邀约时是否播放轻柔提示音 */
  callRingtone: boolean;
}

export interface CompanionLedger {
  dateKey: string;
  configSig: string;
  /** 当天尚未消费的计划触发时间戳（毫秒，升序） */
  plannedSlots: number[];
  sentCount: number;
  lastSentAt: number | null;
  /** 当天已发出的自动语音来电邀约次数 */
  callSentCount: number;
  /** 最近一次自动语音来电邀约时间戳 */
  lastCallAt: number | null;
  /** 连续点「先忙着」的次数；达到上限当天收手，主动回应清零 */
  consecutiveDismissals: number;
  /** 条目键 → 最近一次触发时间戳（防 48h 内反复提同一件事） */
  cooldowns: Record<string, number>;
}

export type ProactiveBlockReason =
  | 'disabled'
  | 'focus-quiet'
  | 'quiet-hours'
  | 'backed-off'
  | 'daily-cap'
  | 'ui-busy'
  | 'not-due'
  | 'user-active'
  | 'user-away';

export interface ProactiveGateContext {
  nowMs: number;
  settings: CompanionSettings;
  ledger: CompanionLedger;
  /** 来自 FocusMonitor.snapshot().shouldQuiet（全屏/会议/开麦/深度专注/手动勿扰） */
  focusQuiet: boolean;
  /** 工作室前台活跃或语音通话进行中 */
  uiBusy: boolean;
  idleSec: number;
}

export type ProactiveGateVerdict = { allow: true } | { allow: false; reason: ProactiveBlockReason };

export const DEFAULT_COMPANION_SETTINGS: CompanionSettings = {
  enabled: true,
  dailyCap: 2,
  quietFromHour: 23,
  quietToHour: 8,
  minIdleSec: 90,
  maxIdleSec: 45 * 60,
  callInviteEnabled: true,
  callDailyCap: 1,
  callRingtone: true,
};

export const MIN_SLOT_SPACING_MS = 2 * 3600_000;
export const DISMISS_BACKOFF_THRESHOLD = 2;
export const ITEM_COOLDOWN_MS = 48 * 3600_000;

export function formatLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function normalizeCompanionSettings(raw?: Partial<CompanionSettings> | null): CompanionSettings {
  const src = raw ?? {};
  const clampInt = (v: unknown, fallback: number, min: number, max: number) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
    return Math.min(max, Math.max(min, n));
  };
  const minIdleSec = clampInt(src.minIdleSec, DEFAULT_COMPANION_SETTINGS.minIdleSec, 15, 1800);
  const maxIdleSec = clampInt(src.maxIdleSec, DEFAULT_COMPANION_SETTINGS.maxIdleSec, minIdleSec + 60, 7200);
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_COMPANION_SETTINGS.enabled,
    dailyCap: clampInt(src.dailyCap, DEFAULT_COMPANION_SETTINGS.dailyCap, 0, 5),
    quietFromHour: clampInt(src.quietFromHour, DEFAULT_COMPANION_SETTINGS.quietFromHour, 0, 23),
    quietToHour: clampInt(src.quietToHour, DEFAULT_COMPANION_SETTINGS.quietToHour, 0, 23),
    minIdleSec,
    maxIdleSec,
    callInviteEnabled:
      typeof src.callInviteEnabled === 'boolean'
        ? src.callInviteEnabled
        : DEFAULT_COMPANION_SETTINGS.callInviteEnabled,
    callDailyCap: clampInt(src.callDailyCap, DEFAULT_COMPANION_SETTINGS.callDailyCap, 0, 3),
    callRingtone:
      typeof src.callRingtone === 'boolean' ? src.callRingtone : DEFAULT_COMPANION_SETTINGS.callRingtone,
  };
}

export function createEmptyLedger(dateKey = ''): CompanionLedger {
  return {
    dateKey,
    configSig: '',
    plannedSlots: [],
    sentCount: 0,
    lastSentAt: null,
    callSentCount: 0,
    lastCallAt: null,
    consecutiveDismissals: 0,
    cooldowns: {},
  };
}

export function sanitizeLedger(raw: unknown): CompanionLedger {
  if (!raw || typeof raw !== 'object') return createEmptyLedger();
  const s = raw as Partial<CompanionLedger>;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const cooldowns: Record<string, number> = {};
  if (s.cooldowns && typeof s.cooldowns === 'object') {
    for (const [k, v] of Object.entries(s.cooldowns).slice(-200)) {
      const ts = num(v);
      if (ts !== null) cooldowns[k] = ts;
    }
  }
  return {
    dateKey: typeof s.dateKey === 'string' ? s.dateKey : '',
    configSig: typeof s.configSig === 'string' ? s.configSig : '',
    plannedSlots: Array.isArray(s.plannedSlots)
      ? s.plannedSlots.filter((x): x is number => num(x) !== null).slice(0, 5).sort((a, b) => a - b)
      : [],
    sentCount: Math.max(0, Math.min(20, Math.round(num(s.sentCount) ?? 0))),
    lastSentAt: num(s.lastSentAt),
    callSentCount: Math.max(0, Math.min(10, Math.round(num(s.callSentCount) ?? 0))),
    lastCallAt: num(s.lastCallAt),
    consecutiveDismissals: Math.max(0, Math.min(10, Math.round(num(s.consecutiveDismissals) ?? 0))),
    cooldowns,
  };
}

/** 判定当前本地小时是否落入免打扰时段（支持 23 → 8 跨午夜区间） */
export function isQuietHour(hour: number, quietFromHour: number, quietToHour: number): boolean {
  if (quietFromHour === quietToHour) return false;
  return quietFromHour < quietToHour
    ? hour >= quietFromHour && hour < quietToHour
    : hour >= quietFromHour || hour < quietToHour;
}

/** 收集当天剩时间内不在免打扰时段里的连续时间段 [startMs, endMs] */
function collectUsableSegments(
  nowMs: number,
  earliestMs: number,
  quietFromHour: number,
  quietToHour: number,
): Array<[number, number]> {
  const base = new Date(nowMs);
  const y = base.getFullYear();
  const m = base.getMonth();
  const day = base.getDate();
  const floorMs = Math.max(nowMs, earliestMs);

  const segments: Array<[number, number]> = [];
  for (let h = 0; h < 24; h++) {
    if (isQuietHour(h, quietFromHour, quietToHour)) continue;
    const segStart = Math.max(floorMs, new Date(y, m, day, h, 0, 0, 0).getTime());
    const segEnd = new Date(y, m, day, h + 1, 0, 0, 0).getTime();
    if (segEnd <= segStart) continue;
    const prev = segments[segments.length - 1];
    if (prev && prev[1] === segStart) prev[1] = segEnd;
    else segments.push([segStart, segEnd]);
  }
  return segments;
}

/**
 * 分层抖动排窗：把可用时段压缩成线性轴，按目标次数切分等距桶并在桶内随机抖动，
 * 保证每两个触发点之间至少间隔 spacingMs，分布更贴近早/午/晚自然陪伴节奏。
 */
export function allocateDailySlots(opts: {
  nowMs: number;
  targetCount: number;
  quietFromHour: number;
  quietToHour: number;
  rng?: () => number;
  spacingMs?: number;
  notBeforeMs?: number;
}): number[] {
  const spacing = opts.spacingMs ?? MIN_SLOT_SPACING_MS;
  const rng = opts.rng ?? Math.random;
  const segments = collectUsableSegments(
    opts.nowMs,
    opts.notBeforeMs ?? opts.nowMs,
    opts.quietFromHour,
    opts.quietToHour,
  );
  const totalSpan = segments.reduce((sum, [a, b]) => sum + (b - a), 0);
  if (opts.targetCount <= 0 || totalSpan <= 0) return [];

  let count = opts.targetCount;
  while (count > 1 && (count - 1) * spacing >= totalSpan) count -= 1;

  const slack = Math.max(0, totalSpan - 1 - (count - 1) * spacing);
  const bucket = count > 0 ? slack / count : 0;

  const linearOffsets: number[] = [];
  for (let i = 0; i < count; i++) {
    const jitter = Math.floor((i + rng()) * bucket);
    linearOffsets.push(Math.min(totalSpan - 1, jitter + i * spacing));
  }

  return linearOffsets.map((offset) => {
    let rem = offset;
    for (const [a, b] of segments) {
      const len = b - a;
      if (rem < len) return a + rem;
      rem -= len;
    }
    return segments[segments.length - 1][1] - 1;
  });
}

function signatureOf(dateKey: string, s: CompanionSettings): string {
  return `${dateKey}#${s.dailyCap}#${s.quietFromHour}-${s.quietToHour}`;
}

/** 跨天清零计数与退避，或配置变化时重排当天剩余触发窗 */
export function syncLedgerForDay(
  ledger: CompanionLedger,
  settings: CompanionSettings,
  nowMs: number,
  rng: () => number = Math.random,
): CompanionLedger {
  const dateKey = formatLocalDateKey(nowMs);
  const sig = signatureOf(dateKey, settings);
  if (ledger.dateKey === dateKey && ledger.configSig === sig) return ledger;

  const isNewDay = ledger.dateKey !== dateKey;
  const nextSent = isNewDay ? 0 : ledger.sentCount;
  const nextCallSent = isNewDay ? 0 : ledger.callSentCount;
  const nextDismissals = isNewDay ? 0 : ledger.consecutiveDismissals;
  const remaining = Math.max(0, settings.dailyCap - nextSent);
  const notBeforeMs = ledger.lastSentAt !== null ? ledger.lastSentAt + MIN_SLOT_SPACING_MS : nowMs;

  const freshCooldowns: Record<string, number> = {};
  for (const [k, ts] of Object.entries(ledger.cooldowns)) {
    if (nowMs - ts < ITEM_COOLDOWN_MS) freshCooldowns[k] = ts;
  }

  return {
    dateKey,
    configSig: sig,
    sentCount: nextSent,
    lastSentAt: ledger.lastSentAt,
    callSentCount: nextCallSent,
    lastCallAt: ledger.lastCallAt,
    consecutiveDismissals: nextDismissals,
    cooldowns: freshCooldowns,
    plannedSlots: allocateDailySlots({
      nowMs,
      targetCount: remaining,
      quietFromHour: settings.quietFromHour,
      quietToHour: settings.quietToHour,
      rng,
      notBeforeMs,
    }),
  };
}

export function nextScheduledTime(ledger: CompanionLedger): number | null {
  if (!ledger.plannedSlots.length) return null;
  const spacingFloor = ledger.lastSentAt !== null ? ledger.lastSentAt + MIN_SLOT_SPACING_MS : 0;
  return Math.max(ledger.plannedSlots[0], spacingFloor);
}

/** 综合专注感知、勿扰时段、连续婉拒、空闲区间判断此刻是否适合主动冒泡 */
export function evaluateProactiveGate(ctx: ProactiveGateContext): ProactiveGateVerdict {
  const { settings, ledger, nowMs } = ctx;
  if (!settings.enabled || settings.dailyCap <= 0) return { allow: false, reason: 'disabled' };
  if (ctx.focusQuiet) return { allow: false, reason: 'focus-quiet' };
  if (isQuietHour(new Date(nowMs).getHours(), settings.quietFromHour, settings.quietToHour)) {
    return { allow: false, reason: 'quiet-hours' };
  }
  if (ledger.consecutiveDismissals >= DISMISS_BACKOFF_THRESHOLD) {
    return { allow: false, reason: 'backed-off' };
  }
  if (ledger.sentCount >= settings.dailyCap) return { allow: false, reason: 'daily-cap' };
  if (ctx.uiBusy) return { allow: false, reason: 'ui-busy' };

  const dueAt = nextScheduledTime(ledger);
  if (dueAt === null || nowMs < dueAt) return { allow: false, reason: 'not-due' };
  if (ctx.idleSec < settings.minIdleSec) return { allow: false, reason: 'user-active' };
  if (ctx.idleSec > settings.maxIdleSec) return { allow: false, reason: 'user-away' };
  return { allow: true };
}

export function isItemCoolingDown(ledger: CompanionLedger, itemKey: string, nowMs: number): boolean {
  const prev = ledger.cooldowns[itemKey];
  return prev !== undefined && nowMs - prev < ITEM_COOLDOWN_MS;
}

export function markNudgeDispatched(
  ledger: CompanionLedger,
  nowMs: number,
  itemKey: string | null,
  manual: boolean,
): CompanionLedger {
  const cooldowns = itemKey ? { ...ledger.cooldowns, [itemKey]: nowMs } : ledger.cooldowns;
  if (manual) {
    return { ...ledger, cooldowns };
  }
  const hitIndex = ledger.plannedSlots.findIndex((slot) => slot <= nowMs);
  const plannedSlots =
    hitIndex >= 0
      ? ledger.plannedSlots.filter((_, idx) => idx !== hitIndex)
      : ledger.plannedSlots.slice(1);
  return {
    ...ledger,
    plannedSlots,
    sentCount: ledger.sentCount + 1,
    lastSentAt: nowMs,
    cooldowns,
  };
}

export function applyNudgeFeedback(
  ledger: CompanionLedger,
  outcome: 'engage' | 'snooze' | 'dismiss',
): CompanionLedger {
  if (outcome === 'dismiss') {
    return { ...ledger, consecutiveDismissals: ledger.consecutiveDismissals + 1 };
  }
  if (outcome === 'engage') {
    return { ...ledger, consecutiveDismissals: 0 };
  }
  return ledger;
}
