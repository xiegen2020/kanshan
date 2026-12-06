import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import type {
  ActivityCategory,
  ActivityDayEventDTO,
  ActivityHeatmapSnapshotDTO,
  DailyHeatmapCellDTO,
  HeatmapLevel,
  HeatmapPeakDayDTO,
  ModelUsageStatDTO,
  TokenOperationKind,
} from '../../shared/apiTypes.js';

export const ACTIVITY_CATEGORIES: readonly ActivityCategory[] = [
  'chat',
  'writing',
  'search',
  'companion',
  'stock',
] as const;

export interface TokenUsageInput {
  model: string;
  operation: TokenOperationKind;
  category: ActivityCategory;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  durationMs?: number;
  ok?: boolean;
  now?: number;
}

export interface ActivityEventInput {
  category: ActivityCategory;
  action: string;
  label: string;
  weight?: number;
  refKey?: string;
  now?: number;
}

export interface BackfillActivityItem {
  ts: number;
  date?: string;
  category: ActivityCategory;
  action: string;
  label: string;
  weight?: number;
  refKey: string;
}

export interface FocusDeltaInput {
  focusSec?: number;
  workSec?: number;
  meetingSec?: number;
  activeSec?: number;
  score?: number;
  day?: string;
  now?: number;
}

export interface HeatmapBuildOptions {
  days?: number;
  nowMs?: number;
  backfill?: BackfillActivityItem[];
  demoMode?: boolean;
}

export interface ActivityStore {
  recordTokenUsage(input: TokenUsageInput): void;
  recordActivity(input: ActivityEventInput): void;
  recordFocusDelta(input: FocusDeltaInput): void;
  buildHeatmapSnapshot(opts?: HeatmapBuildOptions): ActivityHeatmapSnapshotDTO;
  clearAll(): void;
  close(): void;
}

type Row = Record<string, SQLOutputValue>;

const DAY_MS = 86_400_000;

export function toLocalDateStr(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalDateStr(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map((n) => Number(n));
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

function emptyCategoryMap(): Record<ActivityCategory, number> {
  return { chat: 0, writing: 0, search: 0, companion: 0, stock: 0 };
}

function emptyCategoryLevels(): Record<ActivityCategory, HeatmapLevel> {
  return { chat: 0, writing: 0, search: 0, companion: 0, stock: 0 };
}

function clampNonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

function isValidCategory(value: unknown): value is ActivityCategory {
  return typeof value === 'string' && (ACTIVITY_CATEGORIES as readonly string[]).includes(value);
}

/**
 * 动态四档分位算法（L0..L4）：
 * - 0 恒为 L0
 * - 正值样本少（< 4 个不同值）时按自然阶梯兜底，避免首日单条记录就满黑或全淡
 * - 正值样本充足时用分位数（P25 / P50 / P75），对偶发单日巨量不敏感
 */
export function computeHeatLevels(values: number[], kind: 'activity' | 'token' | 'focus'): HeatmapLevel[] {
  const positives = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (!positives.length) return values.map(() => 0);

  const distinct = [...new Set(positives)];
  if (distinct.length < 4) {
    const thresholds = kind === 'token'
      ? [1_500, 6_000, 18_000]
      : kind === 'focus'
        ? [30, 90, 180]
        : [1, 3, 6];
    return values.map((v) => {
      if (v <= 0) return 0;
      if (v <= thresholds[0]) return 1;
      if (v <= thresholds[1]) return 2;
      if (v <= thresholds[2]) return 3;
      return 4;
    });
  }

  const quantile = (p: number) => {
    const idx = Math.min(positives.length - 1, Math.max(0, Math.floor((positives.length - 1) * p)));
    return positives[idx]!;
  };
  const q1 = quantile(0.25);
  const q2 = Math.max(q1, quantile(0.5));
  const q3 = Math.max(q2, quantile(0.75));

  return values.map((v) => {
    if (v <= 0) return 0;
    if (v <= q1) return 1;
    if (v <= q2) return 2;
    if (v <= q3) return 3;
    return 4;
  });
}

/**
 * 计算当前连续天数与历史最长连续天数。
 * 标准习惯：若今天尚未产生记录但昨天有记录，当前 streak 从昨天起算，避免清晨打开页面归零。
 */
export function computeStreaks(flags: boolean[]): { current: number; best: number } {
  let best = 0;
  let run = 0;
  for (const active of flags) {
    if (active) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 0;
    }
  }

  let current = 0;
  let i = flags.length - 1;
  if (i >= 0 && !flags[i]) i -= 1;
  while (i >= 0 && flags[i]) {
    current += 1;
    i -= 1;
  }
  return { current, best };
}

/** 轻量确定性 PRNG，仅在 demoMode 下合成逼真的演示热力图（绝不污染真实表） */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEMO_LABELS: Record<ActivityCategory, readonly string[]> = {
  chat: ['和刘看山聊评论区观点', '语音通话复盘思路', '截图问了一个问题'],
  writing: ['起草知乎回答初稿', '局部改写第三节语气', '做完编辑审稿并转写即刻'],
  search: ['划词知乎快搜行业词条', '囤料篮收集参考论点', '速记一条创作闪念'],
  companion: ['喂了北冰洋鳕鱼', '绘制今日四格日记漫画', '画了昨晚的北极狐梦境'],
  stock: ['记录一笔交易并核销批次', '完成收盘四段式复盘', '更新观察位交易计划'],
};

interface MutableDayBucket {
  date: string;
  weekday: number;
  totalActivities: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  llmCalls: number;
  imageCalls: number;
  focusSec: number;
  workSec: number;
  meetingSec: number;
  activeSec: number;
  peakFocusScore: number;
  categories: Record<ActivityCategory, number>;
  events: ActivityDayEventDTO[];
}

function secondsToMinutes(sec: number): number {
  if (sec <= 0) return 0;
  return Math.max(1, Math.round(sec / 60));
}

function buildDateRange(days: number, nowMs: number): string[] {
  const safeDays = Math.min(366, Math.max(14, Math.floor(days)));
  const endNoon = parseLocalDateStr(toLocalDateStr(nowMs)).getTime();
  const out: string[] = [];
  for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
    out.push(toLocalDateStr(endNoon - offset * DAY_MS));
  }
  return out;
}

const SCHEMA = `
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS token_usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    ts INTEGER NOT NULL,
    model TEXT NOT NULL,
    operation TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('chat','writing','search','companion','stock')),
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    ok INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_token_day ON token_usage_logs(day, ts DESC);
  CREATE INDEX IF NOT EXISTS idx_token_model ON token_usage_logs(model, day);

  CREATE TABLE IF NOT EXISTS activity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    ts INTEGER NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('chat','writing','search','companion','stock')),
    action TEXT NOT NULL,
    label TEXT NOT NULL,
    weight INTEGER NOT NULL DEFAULT 1,
    ref_key TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_act_day ON activity_events(day, ts DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_act_ref ON activity_events(ref_key) WHERE ref_key IS NOT NULL;

  CREATE TABLE IF NOT EXISTS daily_focus_stats (
    day TEXT PRIMARY KEY,
    focus_sec INTEGER NOT NULL DEFAULT 0,
    work_sec INTEGER NOT NULL DEFAULT 0,
    meeting_sec INTEGER NOT NULL DEFAULT 0,
    active_sec INTEGER NOT NULL DEFAULT 0,
    peak_score INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  );
`;

export function createActivityStore(dbPath: string): ActivityStore {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(SCHEMA);
  } catch (error) {
    db.close();
    throw error;
  }

  function recordTokenUsage(input: TokenUsageInput): void {
    const now = input.now ?? Date.now();
    const day = toLocalDateStr(now);
    const inputTokens = clampNonNegativeInt(input.inputTokens);
    const outputTokens = clampNonNegativeInt(input.outputTokens);
    const cachedTokens = clampNonNegativeInt(input.cachedTokens);
    const reasoningTokens = clampNonNegativeInt(input.reasoningTokens);
    const totalTokens = Math.max(
      clampNonNegativeInt(input.totalTokens),
      inputTokens + outputTokens,
    );
    const durationMs = clampNonNegativeInt(input.durationMs);
    const model = input.model.trim() || 'unknown';
    const category: ActivityCategory = isValidCategory(input.category) ? input.category : 'chat';
    db.prepare(`
      INSERT INTO token_usage_logs (
        day, ts, model, operation, category,
        input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens,
        duration_ms, ok
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      day,
      now,
      model,
      input.operation,
      category,
      inputTokens,
      outputTokens,
      cachedTokens,
      reasoningTokens,
      totalTokens,
      durationMs,
      input.ok === false ? 0 : 1,
    );
  }

  function recordActivity(input: ActivityEventInput): void {
    const now = input.now ?? Date.now();
    const day = toLocalDateStr(now);
    const category: ActivityCategory = isValidCategory(input.category) ? input.category : 'companion';
    const weight = Math.max(1, clampNonNegativeInt(input.weight ?? 1));
    const label = input.label.trim().slice(0, 120) || input.action;
    const refKey = input.refKey?.trim() || null;

    if (refKey) {
      db.prepare(`
        INSERT INTO activity_events (day, ts, category, action, label, weight, ref_key)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(ref_key) WHERE ref_key IS NOT NULL DO UPDATE SET
          ts = max(activity_events.ts, excluded.ts),
          label = excluded.label
      `).run(day, now, category, input.action, label, weight, refKey);
      return;
    }

    db.prepare(`
      INSERT INTO activity_events (day, ts, category, action, label, weight, ref_key)
      VALUES (?, ?, ?, ?, ?, ?, NULL)
    `).run(day, now, category, input.action, label, weight);
  }

  function recordFocusDelta(input: FocusDeltaInput): void {
    const focusSec = clampNonNegativeInt(input.focusSec);
    const workSec = clampNonNegativeInt(input.workSec);
    const meetingSec = clampNonNegativeInt(input.meetingSec);
    const activeSec = clampNonNegativeInt(input.activeSec);
    const score = Math.min(100, clampNonNegativeInt(input.score));
    if (focusSec === 0 && workSec === 0 && meetingSec === 0 && activeSec === 0) return;

    const now = input.now ?? Date.now();
    const day = input.day && /^\d{4}-\d{2}-\d{2}$/.test(input.day) ? input.day : toLocalDateStr(now);
    db.prepare(`
      INSERT INTO daily_focus_stats (day, focus_sec, work_sec, meeting_sec, active_sec, peak_score, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET
        focus_sec = daily_focus_stats.focus_sec + excluded.focus_sec,
        work_sec = daily_focus_stats.work_sec + excluded.work_sec,
        meeting_sec = daily_focus_stats.meeting_sec + excluded.meeting_sec,
        active_sec = daily_focus_stats.active_sec + excluded.active_sec,
        peak_score = max(daily_focus_stats.peak_score, excluded.peak_score),
        updated_at = max(daily_focus_stats.updated_at, excluded.updated_at)
    `).run(day, focusSec, workSec, meetingSec, activeSec, score, now);
  }

  function buildHeatmapSnapshot(opts: HeatmapBuildOptions = {}): ActivityHeatmapSnapshotDTO {
    const nowMs = opts.nowMs ?? Date.now();
    const dates = buildDateRange(opts.days ?? 182, nowMs);
    const startDate = dates[0]!;
    const endDate = dates[dates.length - 1]!;

    const buckets = new Map<string, MutableDayBucket>();
    for (const date of dates) {
      buckets.set(date, {
        date,
        weekday: parseLocalDateStr(date).getDay(),
        totalActivities: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        reasoningTokens: 0,
        llmCalls: 0,
        imageCalls: 0,
        focusSec: 0,
        workSec: 0,
        meetingSec: 0,
        activeSec: 0,
        peakFocusScore: 0,
        categories: emptyCategoryMap(),
        events: [],
      });
    }

    const focusRows = db.prepare(`
      SELECT day, focus_sec, work_sec, meeting_sec, active_sec, peak_score
      FROM daily_focus_stats
      WHERE day >= ? AND day <= ?
    `).all(startDate, endDate) as Row[];

    let hasRealFocus = false;
    for (const row of focusRows) {
      const bucket = buckets.get(String(row.day));
      if (!bucket) continue;
      const focusSec = Number(row.focus_sec) || 0;
      const workSec = Number(row.work_sec) || 0;
      const meetingSec = Number(row.meeting_sec) || 0;
      const activeSec = Number(row.active_sec) || 0;
      const peakScore = Number(row.peak_score) || 0;
      if (focusSec > 0 || activeSec > 0) hasRealFocus = true;
      bucket.focusSec += focusSec;
      bucket.workSec += workSec;
      bucket.meetingSec += meetingSec;
      bucket.activeSec += activeSec;
      bucket.peakFocusScore = Math.max(bucket.peakFocusScore, peakScore);
    }

    const tokenRows = db.prepare(`
      SELECT day, ts, model, operation, category,
             input_tokens, output_tokens, cached_tokens, reasoning_tokens, total_tokens, duration_ms
      FROM token_usage_logs
      WHERE day >= ? AND day <= ?
      ORDER BY ts DESC
    `).all(startDate, endDate) as Row[];

    const modelMap = new Map<string, {
      model: string;
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cachedTokens: number;
      reasoningTokens: number;
      totalTokens: number;
      durationSum: number;
    }>();

    let hasRealTokens = false;

    for (const row of tokenRows) {
      const day = String(row.day);
      const bucket = buckets.get(day);
      if (!bucket) continue;
      const inTok = Number(row.input_tokens) || 0;
      const outTok = Number(row.output_tokens) || 0;
      const cacheTok = Number(row.cached_tokens) || 0;
      const reasonTok = Number(row.reasoning_tokens) || 0;
      const totTok = Number(row.total_tokens) || (inTok + outTok);
      const dur = Number(row.duration_ms) || 0;
      const op = String(row.operation);
      const model = String(row.model || 'unknown');

      if (totTok > 0) hasRealTokens = true;

      bucket.inputTokens += inTok;
      bucket.outputTokens += outTok;
      bucket.cachedTokens += cacheTok;
      bucket.reasoningTokens += reasonTok;
      bucket.totalTokens += totTok;
      if (op === 'image') bucket.imageCalls += 1;
      else bucket.llmCalls += 1;

      const stat = modelMap.get(model) ?? {
        model,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        durationSum: 0,
      };
      stat.calls += 1;
      stat.inputTokens += inTok;
      stat.outputTokens += outTok;
      stat.cachedTokens += cacheTok;
      stat.reasoningTokens += reasonTok;
      stat.totalTokens += totTok;
      stat.durationSum += dur;
      modelMap.set(model, stat);
    }

    const eventRows = db.prepare(`
      SELECT day, ts, category, action, label, weight, ref_key
      FROM activity_events
      WHERE day >= ? AND day <= ?
      ORDER BY ts DESC
    `).all(startDate, endDate) as Row[];

    const seenRefKeys = new Set<string>();

    for (const row of eventRows) {
      const day = String(row.day);
      const bucket = buckets.get(day);
      if (!bucket) continue;
      const refKey = typeof row.ref_key === 'string' && row.ref_key ? row.ref_key : null;
      if (refKey) seenRefKeys.add(refKey);
      const category = isValidCategory(row.category) ? row.category : 'companion';
      const weight = Math.max(1, Number(row.weight) || 1);
      bucket.totalActivities += weight;
      bucket.categories[category] += weight;
      bucket.events.push({
        ts: Number(row.ts) || 0,
        category,
        action: String(row.action),
        label: String(row.label),
      });
    }

    // 合并历史持久化数据回溯（按 refKey 去重，避免历史库与新遥测表重复计数）
    for (const item of opts.backfill ?? []) {
      if (!item.refKey || seenRefKeys.has(item.refKey)) continue;
      const day = item.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : toLocalDateStr(item.ts);
      const bucket = buckets.get(day);
      if (!bucket) continue;
      seenRefKeys.add(item.refKey);
      const weight = Math.max(1, clampNonNegativeInt(item.weight ?? 1));
      bucket.totalActivities += weight;
      bucket.categories[item.category] += weight;
      bucket.events.push({
        ts: item.ts,
        category: item.category,
        action: item.action,
        label: item.label,
      });
    }

    // 若开启演示模式且真实数据极少，则合成确定性多维热力数据以便完整预览与展示
    const isDemo = Boolean(opts.demoMode);
    if (isDemo) {
      const rand = mulberry32(20261206);
      const demoModels = [
        { name: 'doubao-seed-2-0-lite-260428', share: 0.78 },
        { name: 'doubao-seed-2-0-pro-260428', share: 0.22 },
      ];
      dates.forEach((date, idx) => {
        const bucket = buckets.get(date)!;
        const isRecent = idx >= dates.length - 12;
        const isWeekend = bucket.weekday === 0 || bucket.weekday === 6;
        // 最近 8 天维持连续 streak，其余日期按自然工作/周末节奏分布
        const activeChance = idx >= dates.length - 8 ? 1 : isRecent ? 0.85 : isWeekend ? 0.56 : 0.74;
        if (rand() > activeChance) return;

        // 偶尔出现创作/复盘高峰日，还原真实 Codex / 工作台密度起伏
        const burst = rand() < 0.14 ? 2.4 : rand() < 0.35 ? 1.45 : 1;
        const chatN = Math.max(0, Math.round((isWeekend ? 1.4 : 2.8) * burst * (0.4 + rand())));
        const writeN = Math.max(0, Math.round((isWeekend ? 1.8 : 1.3) * burst * (rand() < 0.65 ? rand() + 0.3 : 0)));
        const searchN = Math.max(0, Math.round((isWeekend ? 0.9 : 2.6) * burst * (0.3 + rand())));
        const compN = Math.max(1, Math.round((1.2 + rand() * 1.6) * (isWeekend ? 1.3 : 1)));
        const stockN = isWeekend ? (rand() < 0.25 ? 1 : 0) : Math.max(0, Math.round(1.6 * (rand() < 0.65 ? rand() + 0.2 : 0)));

        const addedMap: Record<ActivityCategory, number> = {
          chat: chatN,
          writing: writeN,
          search: searchN,
          companion: compN,
          stock: stockN,
        };
        const dayAddedActivities = chatN + writeN + searchN + compN + stockN;
        if (dayAddedActivities <= 0) return;

        // 如果某天已有真实活动，保留真实记录并叠加示例背景；若无则填入示例
        const baseTs = parseLocalDateStr(date).getTime();
        for (const cat of ACTIVITY_CATEGORIES) {
          const n = addedMap[cat];
          if (n <= 0) continue;
          bucket.categories[cat] += n;
          bucket.totalActivities += n;
          if (bucket.events.length < 8) {
            const labels = DEMO_LABELS[cat];
            bucket.events.push({
              ts: baseTs + Math.floor((rand() - 0.3) * 6 * 3600_000),
              category: cat,
              action: `demo_${cat}`,
              label: labels[Math.floor(rand() * labels.length)]!,
            });
          }
        }

        const calls = Math.max(1, chatN + writeN * 2 + Math.ceil(searchN * 0.5) + (stockN > 0 ? 1 : 0));
        const inputTok = Math.round(calls * (980 + rand() * 1850) * burst);
        const outputTok = Math.round(calls * (420 + rand() * 960) * burst);
        const cachedTok = Math.round(inputTok * (0.18 + rand() * 0.32));
        const totalTok = inputTok + outputTok;
        const imgCalls = rand() < 0.22 ? 1 : 0;

        bucket.llmCalls += calls;
        bucket.imageCalls += imgCalls;
        bucket.inputTokens += inputTok;
        bucket.outputTokens += outputTok;
        bucket.cachedTokens += cachedTok;
        bucket.totalTokens += totalTok;

        // 合成与写作/对话/工作日自然相关的桌面专注时长（秒）
        const focusMin = Math.round(((isWeekend ? 40 : 95) + rand() * (isWeekend ? 90 : 140)) * Math.min(1.6, burst));
        const workMin = Math.round(focusMin * (1.2 + rand() * 0.45));
        const meetingMin = isWeekend ? 0 : rand() < 0.55 ? Math.round(15 + rand() * 65) : 0;
        const activeMin = workMin + meetingMin + Math.round(20 + rand() * 45);
        bucket.focusSec += focusMin * 60;
        bucket.workSec += workMin * 60;
        bucket.meetingSec += meetingMin * 60;
        bucket.activeSec += activeMin * 60;
        bucket.peakFocusScore = Math.max(bucket.peakFocusScore, Math.min(98, Math.round(62 + rand() * 34)));

        for (const dm of demoModels) {
          const mCalls = Math.max(1, Math.round(calls * dm.share));
          const mIn = Math.round(inputTok * dm.share);
          const mOut = Math.round(outputTok * dm.share);
          const mCache = Math.round(cachedTok * dm.share);
          const stat = modelMap.get(dm.name) ?? {
            model: dm.name,
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            totalTokens: 0,
            durationSum: 0,
          };
          stat.calls += mCalls;
          stat.inputTokens += mIn;
          stat.outputTokens += mOut;
          stat.cachedTokens += mCache;
          stat.totalTokens += mIn + mOut;
          stat.durationSum += mCalls * (dm.share > 0.5 ? 1150 : 2100);
          modelMap.set(dm.name, stat);
        }
      });
    }

    const orderedBuckets = dates.map((d) => buckets.get(d)!);
    const activityLevels = computeHeatLevels(orderedBuckets.map((b) => b.totalActivities), 'activity');
    const tokenLevels = computeHeatLevels(orderedBuckets.map((b) => b.totalTokens), 'token');
    const focusLevels = computeHeatLevels(orderedBuckets.map((b) => secondsToMinutes(b.focusSec)), 'focus');
    const perCategoryLevels: Record<ActivityCategory, HeatmapLevel[]> = {
      chat: computeHeatLevels(orderedBuckets.map((b) => b.categories.chat), 'activity'),
      writing: computeHeatLevels(orderedBuckets.map((b) => b.categories.writing), 'activity'),
      search: computeHeatLevels(orderedBuckets.map((b) => b.categories.search), 'activity'),
      companion: computeHeatLevels(orderedBuckets.map((b) => b.categories.companion), 'activity'),
      stock: computeHeatLevels(orderedBuckets.map((b) => b.categories.stock), 'activity'),
    };

    const categoryTotals = emptyCategoryMap();
    let totalActivities = 0;
    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedTokens = 0;
    let reasoningTokens = 0;
    let llmCalls = 0;
    let imageCalls = 0;
    let totalFocusMinutes = 0;
    let totalWorkMinutes = 0;
    let totalMeetingMinutes = 0;
    let totalActiveMinutes = 0;
    let activeDays = 0;
    let tokenActiveDays = 0;
    let focusActiveDays = 0;
    let peakActivityDay: HeatmapPeakDayDTO | null = null;
    let peakTokenDay: HeatmapPeakDayDTO | null = null;
    let peakFocusDay: HeatmapPeakDayDTO | null = null;

    const cells: DailyHeatmapCellDTO[] = orderedBuckets.map((b, i) => {
      const focusMinutes = secondsToMinutes(b.focusSec);
      const workMinutes = secondsToMinutes(b.workSec);
      const meetingMinutes = secondsToMinutes(b.meetingSec);
      const activeMinutes = secondsToMinutes(b.activeSec);

      totalActivities += b.totalActivities;
      totalTokens += b.totalTokens;
      inputTokens += b.inputTokens;
      outputTokens += b.outputTokens;
      cachedTokens += b.cachedTokens;
      reasoningTokens += b.reasoningTokens;
      llmCalls += b.llmCalls;
      imageCalls += b.imageCalls;
      totalFocusMinutes += focusMinutes;
      totalWorkMinutes += workMinutes;
      totalMeetingMinutes += meetingMinutes;
      totalActiveMinutes += activeMinutes;

      if (b.totalActivities > 0) {
        activeDays += 1;
        if (!peakActivityDay || b.totalActivities > peakActivityDay.value) {
          peakActivityDay = { date: b.date, value: b.totalActivities };
        }
      }
      if (b.totalTokens > 0) {
        tokenActiveDays += 1;
        if (!peakTokenDay || b.totalTokens > peakTokenDay.value) {
          peakTokenDay = { date: b.date, value: b.totalTokens };
        }
      }
      if (focusMinutes > 0) {
        focusActiveDays += 1;
        if (!peakFocusDay || focusMinutes > peakFocusDay.value) {
          peakFocusDay = { date: b.date, value: focusMinutes };
        }
      }

      const catLevels = emptyCategoryLevels();
      for (const cat of ACTIVITY_CATEGORIES) {
        categoryTotals[cat] += b.categories[cat];
        catLevels[cat] = perCategoryLevels[cat][i]!;
      }

      const topEvents = [...b.events].sort((a, c) => c.ts - a.ts).slice(0, 10);

      return {
        date: b.date,
        weekday: b.weekday,
        totalActivities: b.totalActivities,
        totalTokens: b.totalTokens,
        inputTokens: b.inputTokens,
        outputTokens: b.outputTokens,
        cachedTokens: b.cachedTokens,
        reasoningTokens: b.reasoningTokens,
        llmCalls: b.llmCalls,
        imageCalls: b.imageCalls,
        focusMinutes,
        workMinutes,
        meetingMinutes,
        activeMinutes,
        peakFocusScore: b.peakFocusScore,
        categories: { ...b.categories },
        activityLevel: activityLevels[i]!,
        tokenLevel: tokenLevels[i]!,
        focusLevel: focusLevels[i]!,
        categoryLevels: catLevels,
        topEvents,
      };
    });

    const activityStreaks = computeStreaks(cells.map((c) => c.totalActivities > 0));
    const tokenStreaks = computeStreaks(cells.map((c) => c.totalTokens > 0));
    const focusStreaks = computeStreaks(cells.map((c) => c.focusMinutes > 0));

    const models: ModelUsageStatDTO[] = [...modelMap.values()]
      .map((m) => ({
        model: m.model,
        calls: m.calls,
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
        cachedTokens: m.cachedTokens,
        reasoningTokens: m.reasoningTokens,
        totalTokens: m.totalTokens,
        avgDurationMs: m.calls > 0 ? Math.round(m.durationSum / m.calls) : 0,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls);

    return {
      days: dates.length,
      startDate,
      endDate,
      isDemo,
      hasRealTokens,
      hasRealFocus,
      cells,
      summary: {
        totalActivities,
        totalTokens,
        inputTokens,
        outputTokens,
        cachedTokens,
        reasoningTokens,
        llmCalls,
        imageCalls,
        totalFocusMinutes,
        totalWorkMinutes,
        totalMeetingMinutes,
        totalActiveMinutes,
        activeDays,
        tokenActiveDays,
        focusActiveDays,
        currentStreak: activityStreaks.current,
        bestStreak: activityStreaks.best,
        tokenCurrentStreak: tokenStreaks.current,
        tokenBestStreak: tokenStreaks.best,
        focusCurrentStreak: focusStreaks.current,
        focusBestStreak: focusStreaks.best,
        avgDailyActivities: activeDays > 0 ? Number((totalActivities / activeDays).toFixed(1)) : 0,
        avgDailyTokens: tokenActiveDays > 0 ? Math.round(totalTokens / tokenActiveDays) : 0,
        avgDailyFocusMinutes: focusActiveDays > 0 ? Math.round(totalFocusMinutes / focusActiveDays) : 0,
        peakActivityDay,
        peakTokenDay,
        peakFocusDay,
        categoryTotals,
        models,
      },
    };
  }

  return {
    recordTokenUsage,
    recordActivity,
    recordFocusDelta,
    buildHeatmapSnapshot,
    clearAll() {
      db.exec('DELETE FROM token_usage_logs; DELETE FROM activity_events; DELETE FROM daily_focus_stats;');
    },
    close() {
      db.close();
    },
  };
}
