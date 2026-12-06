/**
 * 日常陪伴活体机制（纯函数，无 IO）：
 * - 时辰作息判断（清晨 / 白天 / 傍晚 / 深夜）
 * - 每日自动仪式规划：清晨自动画昨晚的梦、晚间有互动自动记今日一行日记、深夜活跃轻声提醒早点歇着
 * - 轻戳互动台词池（严格第三人称刘看山，无「我」、无卖萌语气词）
 */

import { formatLocalDateKey } from './rhythm.js';

export type CircadianPhase = 'late-night' | 'morning' | 'daytime' | 'evening';

export interface DailyLifeRecord {
  autoDreamDate: string | null;
  autoDiaryDate: string | null;
  lateNightCareDate: string | null;
}

export interface DailyRitualContext {
  nowMs: number;
  record: DailyLifeRecord;
  focusQuiet: boolean;
  uiBusy: boolean;
  idleSec: number;
  /** 今天是否已经有过对话、喂饭或新增纸条（有内容才在晚间自动记日记） */
  hasTodayActivity: boolean;
  hasTodayDream: boolean;
  hasTodayDiary: boolean;
}

export type DailyRitualTask =
  | { kind: 'auto-dream'; dateKey: string; notifyQuietly: boolean }
  | { kind: 'auto-diary'; dateKey: string }
  | { kind: 'late-night-care'; dateKey: string; text: string };

export interface PokeReaction {
  semantic: 'celebrate' | 'greet' | 'sleepy' | 'think';
  reply: string;
}

export function emptyDailyLifeRecord(): DailyLifeRecord {
  return { autoDreamDate: null, autoDiaryDate: null, lateNightCareDate: null };
}

export function sanitizeDailyLifeRecord(raw: unknown): DailyLifeRecord {
  if (!raw || typeof raw !== 'object') return emptyDailyLifeRecord();
  const r = raw as Partial<DailyLifeRecord>;
  const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  return {
    autoDreamDate: day(r.autoDreamDate),
    autoDiaryDate: day(r.autoDiaryDate),
    lateNightCareDate: day(r.lateNightCareDate),
  };
}

/** 按本地小时与分钟切分时辰作息 */
export function resolveCircadianPhase(nowMs: number): CircadianPhase {
  const d = new Date(nowMs);
  const mins = d.getHours() * 60 + d.getMinutes();
  if (mins >= 30 && mins < 5 * 60) return 'late-night';
  if (mins >= 6 * 60 && mins < 11 * 60) return 'morning';
  if (mins >= 20 * 60 + 30 || mins < 30) return 'evening';
  return 'daytime';
}

/** 规划当前时刻值得静默或轻声执行的每日仪式（每类每天至多执行一次） */
export function planDailyRituals(ctx: DailyRitualContext): DailyRitualTask[] {
  const dateKey = formatLocalDateKey(ctx.nowMs);
  const phase = resolveCircadianPhase(ctx.nowMs);
  const d = new Date(ctx.nowMs);
  const mins = d.getHours() * 60 + d.getMinutes();
  const tasks: DailyRitualTask[] = [];

  // 1. 白天/清晨首次启动自动画昨晚的梦（后台静默生成，仅在不专注且不忙时轻冒泡告知）
  if (
    phase !== 'late-night' &&
    !ctx.hasTodayDream &&
    ctx.record.autoDreamDate !== dateKey
  ) {
    tasks.push({
      kind: 'auto-dream',
      dateKey,
      notifyQuietly: !ctx.focusQuiet && !ctx.uiBusy,
    });
  }

  // 2. 晚间 20:30 以后，若今天有过互动且还没写日记，自动在后台补写今日一行
  if (
    mins >= 20 * 60 + 30 &&
    ctx.hasTodayActivity &&
    !ctx.hasTodayDiary &&
    ctx.record.autoDiaryDate !== dateKey
  ) {
    tasks.push({ kind: 'auto-diary', dateKey });
  }

  // 3. 深夜 00:30–04:30 仍在敲键盘，且未被专注/勿扰屏蔽，轻声提醒一次早点歇着
  if (
    phase === 'late-night' &&
    !ctx.focusQuiet &&
    !ctx.uiBusy &&
    ctx.idleSec < 120 &&
    ctx.record.lateNightCareDate !== dateKey
  ) {
    tasks.push({
      kind: 'late-night-care',
      dateKey,
      text: '夜很深了，刘看山有点睁不开眼。手头收个尾，早点歇着。',
    });
  }

  return tasks;
}

const POKE_POOLS: Record<CircadianPhase, readonly PokeReaction[]> = {
  'late-night': [
    { semantic: 'sleepy', reply: '刘看山困得耳朵都垂下来了，快去睡。' },
    { semantic: 'sleepy', reply: '夜深了，刘看山先缩在任务栏边眯一会儿。' },
  ],
  morning: [
    { semantic: 'greet', reply: '早。刘看山刚把昨晚的梦折好收起来。' },
    { semantic: 'celebrate', reply: '刘看山甩了甩短尾巴，今天慢慢来。' },
  ],
  daytime: [
    { semantic: 'celebrate', reply: '刘看山在，短尾巴晃了一下。' },
    { semantic: 'think', reply: '嗯？有想聊的话直接拖给刘看山就行。' },
    { semantic: 'greet', reply: '刘看山把茶杯往边上挪了半寸，听着。' },
  ],
  evening: [
    { semantic: 'greet', reply: '天黑了，刘看山还亮着桌边这盏灯。' },
    { semantic: 'celebrate', reply: '忙完这一阵，刘看山陪着歇两分钟。' },
  ],
};

/** 根据当前时辰返回克制的第三人称轻戳反应 */
export function pickPokeReaction(nowMs: number, counter: number): PokeReaction {
  const pool = POKE_POOLS[resolveCircadianPhase(nowMs)];
  const idx = Math.abs(Math.floor(counter)) % pool.length;
  return pool[idx];
}
