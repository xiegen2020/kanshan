import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Cpu,
  Download,
  Flame,
  Heart,
  MessageCircle,
  PenLine,
  RefreshCw,
  Search,
  Sparkles,
  Timer,
  TrendingUp,
} from 'lucide-react';
import { toPng } from 'html-to-image';
import kanshanIdleUrl from '../../../pet-sprites/anime/idle.png?url';
import type {
  ActivityCategory,
  ActivityHeatmapSnapshotDTO,
  DailyHeatmapCellDTO,
  HeatmapLevel,
  HeatmapMetric,
} from '../../shared/apiTypes';
import { api, errorMessage } from '../lib/api';

interface ActivityHeatmapCardProps {
  title?: string;
  subtitle?: string;
  defaultMetric?: HeatmapMetric;
  defaultDays?: 91 | 182 | 365;
  demoMode?: boolean;
  className?: string;
  compact?: boolean;
  onNavigate?: (tab: string) => void;
}

const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const RANGE_OPTIONS: Array<{ days: 91 | 182 | 365; label: string }> = [
  { days: 91, label: '90 天' },
  { days: 182, label: '半年' },
  { days: 365, label: '全年' },
];

const CATEGORY_META: Record<
  ActivityCategory,
  { label: string; short: string; tab: string; icon: typeof MessageCircle }
> = {
  chat: { label: '对话语音', short: '对话', tab: 'chat', icon: MessageCircle },
  writing: { label: '写作草稿', short: '写作', tab: 'draft', icon: PenLine },
  search: { label: '划词快搜', short: '快搜', tab: 'quicksearch', icon: Search },
  companion: { label: '陪伴记忆', short: '陪伴', tab: 'memory', icon: Heart },
  stock: { label: '持仓复盘', short: '复盘', tab: 'stock', icon: TrendingUp },
};

const METRIC_META: Record<
  HeatmapMetric,
  { label: string; shareTitle: string; unit: string; icon: typeof Activity; tone: string }
> = {
  all: { label: '全部活动', shareTitle: '每日陪伴与创作活动图谱', unit: '次', icon: Activity, tone: 'all' },
  tokens: { label: 'Token 消耗', shareTitle: '每日 Token 算力消耗图谱', unit: 'tokens', icon: Cpu, tone: 'tokens' },
  focus: { label: '专注时长', shareTitle: '每日桌面专注时长图谱', unit: '分钟', icon: Timer, tone: 'focus' },
  chat: { label: '对话语音', shareTitle: '每日对话与语音轨迹', unit: '次', icon: MessageCircle, tone: 'chat' },
  writing: { label: '写作草稿', shareTitle: '每日写作与草稿产出', unit: '次', icon: PenLine, tone: 'writing' },
  search: { label: '划词快搜', shareTitle: '每日划词与知识收集', unit: '次', icon: Search, tone: 'search' },
  companion: { label: '陪伴记忆', shareTitle: '每日陪伴与记忆留痕', unit: '次', icon: Heart, tone: 'companion' },
  stock: { label: '持仓复盘', shareTitle: '每日持仓与交易复盘', unit: '次', icon: TrendingUp, tone: 'stock' },
};

const METRIC_ORDER: HeatmapMetric[] = ['all', 'tokens', 'focus', 'chat', 'writing', 'search', 'companion', 'stock'];
const CATEGORY_ORDER: ActivityCategory[] = ['chat', 'writing', 'search', 'companion', 'stock'];

const timeFmt = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return String(Math.round(n));
}

function formatFullNumber(n: number): string {
  return Math.round(n).toLocaleString('zh-CN');
}

function formatFocusDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0m';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded}m`;
  if (rounded >= 600) return `${(rounded / 60).toFixed(1)}h`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatMetricValue(value: number, metric: HeatmapMetric): { main: string; unit: string } {
  if (metric === 'tokens') return { main: formatCompactTokens(value), unit: 'tokens' };
  if (metric === 'focus') {
    if (value <= 0) return { main: '0', unit: '分钟' };
    if (value < 60) return { main: String(Math.round(value)), unit: '分钟' };
    return { main: (value / 60).toFixed(1), unit: '小时' };
  }
  return { main: formatFullNumber(value), unit: '次' };
}

function cellMetricValue(cell: DailyHeatmapCellDTO, metric: HeatmapMetric): number {
  if (metric === 'all') return cell.totalActivities;
  if (metric === 'tokens') return cell.totalTokens;
  if (metric === 'focus') return cell.focusMinutes;
  return cell.categories[metric] ?? 0;
}

function cellMetricLevel(cell: DailyHeatmapCellDTO, metric: HeatmapMetric): HeatmapLevel {
  if (metric === 'all') return cell.activityLevel;
  if (metric === 'tokens') return cell.tokenLevel;
  if (metric === 'focus') return cell.focusLevel;
  return cell.categoryLevels[metric] ?? 0;
}

function computeClientStreaks(flags: boolean[]): { current: number; best: number } {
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

/** 周一 = 0 .. 周日 = 6 */
function mondayIndex(jsWeekday: number): number {
  return (jsWeekday + 6) % 7;
}

interface HoverState {
  cell: DailyHeatmapCellDTO;
  x: number;
  y: number;
}

const REFRESH_EVENTS = new Set([
  'telemetry:updated',
  'turn:done',
  'draft:saved',
  'diary:updated',
  'memory:updated',
  'feed:done',
  'dream:painted',
  'ledger:updated',
  'quicksearch:updated',
  'focus:changed',
  'demo:changed',
]);

export function ActivityHeatmapCard({
  title = '每日活动与 Token 热力图',
  subtitle,
  defaultMetric = 'all',
  defaultDays = 182,
  demoMode,
  className = 'muse-space-card bento-span-12',
  compact = false,
  onNavigate,
}: ActivityHeatmapCardProps) {
  const [metric, setMetric] = useState<HeatmapMetric>(defaultMetric);
  const [days, setDays] = useState<91 | 182 | 365>(defaultDays);
  const [previewSample, setPreviewSample] = useState(false);
  const [snapshot, setSnapshot] = useState<ActivityHeatmapSnapshotDTO>();
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportToast, setExportToast] = useState('');
  const [error, setError] = useState('');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

  const reqSeq = useRef(0);
  const gridWrapRef = useRef<HTMLDivElement>(null);
  const exportStageRef = useRef<HTMLDivElement>(null);
  const exportAvatarRef = useRef<HTMLImageElement>(null);

  const loadSnapshot = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError('');
    try {
      const data = await api.getActivityHeatmap({
        days,
        ...(previewSample ? { includeDemo: true } : {}),
      });
      if (seq !== reqSeq.current) return;
      setSnapshot(data);
      setSelectedDate((prev) => {
        if (prev && data.cells.some((c) => c.date === prev)) return prev;
        const latestActive = [...data.cells]
          .reverse()
          .find((c) => c.totalActivities > 0 || c.totalTokens > 0 || c.focusMinutes > 0);
        return latestActive?.date ?? data.endDate;
      });
    } catch (cause) {
      if (seq === reqSeq.current) setError(errorMessage(cause));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [days, previewSample]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, demoMode]);

  useEffect(() => {
    let timer: number | undefined;
    const off = api.onAppEvent((ev) => {
      const type = typeof ev === 'string' ? ev : ev?.type;
      if (!type || !REFRESH_EVENTS.has(type)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void loadSnapshot();
      }, 280);
    });
    return () => {
      window.clearTimeout(timer);
      off();
    };
  }, [loadSnapshot]);

  // 初次渲染或切换范围后自动滚动到最右侧（最近日期）
  useEffect(() => {
    const el = gridWrapRef.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
  }, [snapshot?.days, snapshot?.endDate]);

  // 组装按周对齐的二维列矩阵（每列 7 行：周一..周日）以及月份标签
  const calendar = useMemo(() => {
    const cells = snapshot?.cells ?? [];
    if (!cells.length) {
      return {
        weeks: [] as Array<Array<DailyHeatmapCellDTO | null>>,
        monthLabels: [] as Array<{ col: number; text: string }>,
      };
    }

    const firstPad = mondayIndex(cells[0]!.weekday);
    const flat: Array<DailyHeatmapCellDTO | null> = [
      ...Array.from({ length: firstPad }, () => null),
      ...cells,
    ];
    while (flat.length % 7 !== 0) flat.push(null);

    const weeks: Array<Array<DailyHeatmapCellDTO | null>> = [];
    for (let i = 0; i < flat.length; i += 7) {
      weeks.push(flat.slice(i, i + 7));
    }

    const monthLabels: Array<{ col: number; text: string }> = [];
    let lastLabeledCol = -10;
    let prevMonth = '';
    let prevYear = '';
    weeks.forEach((week, col) => {
      const anchor = week.find((c) => c !== null);
      if (!anchor) return;
      const year = anchor.date.slice(0, 4);
      const month = anchor.date.slice(5, 7);
      const monthNum = Number(month);
      if (month !== prevMonth) {
        if (col - lastLabeledCol >= 3) {
          const text = prevYear && year !== prevYear ? `${year.slice(2)}/${monthNum}月` : `${monthNum}月`;
          monthLabels.push({ col, text });
          lastLabeledCol = col;
        }
        prevMonth = month;
        prevYear = year;
      }
    });

    return { weeks, monthLabels };
  }, [snapshot?.cells]);

  // 当前维度的实时 KPI（随 metric 秒级切换，无需重拉后端）
  const activeStats = useMemo(() => {
    const cells = snapshot?.cells ?? [];
    if (!cells.length) {
      return {
        total: 0,
        activeDays: 0,
        currentStreak: 0,
        bestStreak: 0,
        avgActive: 0,
        peak: null as { date: string; value: number } | null,
        todayValue: 0,
      };
    }
    let total = 0;
    let activeDays = 0;
    let peak: { date: string; value: number } | null = null;
    const flags: boolean[] = [];

    for (const cell of cells) {
      const val = cellMetricValue(cell, metric);
      total += val;
      const isAct = val > 0;
      flags.push(isAct);
      if (isAct) {
        activeDays += 1;
        if (!peak || val > peak.value) peak = { date: cell.date, value: val };
      }
    }

    const streaks = computeClientStreaks(flags);
    const todayValue = cellMetricValue(cells[cells.length - 1]!, metric);
    return {
      total,
      activeDays,
      currentStreak: streaks.current,
      bestStreak: streaks.best,
      avgActive: activeDays > 0 ? total / activeDays : 0,
      peak,
      todayValue,
    };
  }, [snapshot?.cells, metric]);

  const metricTotals = useMemo(() => {
    const s = snapshot?.summary;
    return {
      all: s?.totalActivities ?? 0,
      tokens: s?.totalTokens ?? 0,
      focus: s?.totalFocusMinutes ?? 0,
      chat: s?.categoryTotals.chat ?? 0,
      writing: s?.categoryTotals.writing ?? 0,
      search: s?.categoryTotals.search ?? 0,
      companion: s?.categoryTotals.companion ?? 0,
      stock: s?.categoryTotals.stock ?? 0,
    };
  }, [snapshot?.summary]);

  const selectedCell = useMemo(() => {
    if (!snapshot?.cells.length || !selectedDate) return null;
    return snapshot.cells.find((c) => c.date === selectedDate) ?? null;
  }, [snapshot?.cells, selectedDate]);

  const handleCellEnter = (cell: DailyHeatmapCellDTO, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const tooltipW = 256;
    const margin = 12;
    const rawX = rect.left + rect.width / 2;
    const clampedX = Math.min(window.innerWidth - tooltipW / 2 - margin, Math.max(tooltipW / 2 + margin, rawX));
    const placeBelow = rect.top < 160;
    const y = placeBelow ? rect.bottom + 10 : rect.top - 10;
    setHover({ cell, x: clampedX, y: placeBelow ? -y : y });
  };

  async function handleExportPng() {
    if (!snapshot || exporting) return;
    setExporting(true);
    setError('');
    setExportToast('');
    try {
      // 等待一帧让离屏高清分享卡完成挂载与布局
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
      if (exportAvatarRef.current) {
        await exportAvatarRef.current.decode().catch(() => {});
      }
      await document.fonts.ready;
      const el = exportStageRef.current;
      if (!el) throw new Error('未能准备好分享卡画布。');
      const isDark = document.documentElement.dataset.theme === 'dark';
      const png = await toPng(el, {
        backgroundColor: isDark ? '#181b20' : '#ffffff',
        pixelRatio: 2.5,
        skipFonts: true,
      });
      const link = document.createElement('a');
      link.href = png;
      link.download = `kanshan-heatmap-${metric}-${days}d-${snapshot.endDate}.png`;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
      setExportToast('已导出高清热力图分享卡 PNG');
      window.setTimeout(() => {
        setExportToast((cur) => (cur === '已导出高清热力图分享卡 PNG' ? '' : cur));
      }, 3600);
    } catch (cause) {
      setError('导出热力图分享卡失败：' + errorMessage(cause));
    } finally {
      setExporting(false);
    }
  }

  const summary = snapshot?.summary;
  const isEmptyReal = Boolean(
    snapshot
      && !snapshot.isDemo
      && summary
      && summary.totalActivities === 0
      && summary.totalTokens === 0
      && summary.totalFocusMinutes === 0,
  );
  const tone = METRIC_META[metric].tone;
  const metricInfo = METRIC_META[metric];
  const primaryDisplay = formatMetricValue(activeStats.total, metric);
  const rangeLabel = RANGE_OPTIONS.find((r) => r.days === days)?.label ?? `${days} 天`;
  const cellSizeClass = days === 91 ? 'size-lg' : days === 365 ? 'size-sm' : 'size-md';

  // 分享卡里根据周数精确反算方格尺寸，保证全年 53 周在 960px 画幅内完整展开不裁切
  const exportCellPx = useMemo(() => {
    const cols = Math.max(1, calendar.weeks.length);
    if (cols >= 48) return { cell: 12, gap: 3 };
    if (cols >= 22) return { cell: 24, gap: 4 };
    return { cell: 34, gap: 6 };
  }, [calendar.weeks.length]);

  const peakDisplay = activeStats.peak
    ? metric === 'tokens'
      ? { main: formatCompactTokens(activeStats.peak.value), unit: 'tok' }
      : metric === 'focus'
        ? { main: formatFocusDuration(activeStats.peak.value), unit: '' }
        : { main: formatFullNumber(activeStats.peak.value), unit: '次' }
    : null;

  return (
    <section
      className={`${className} hm-card${compact ? ' hm-compact' : ''}`}
      data-hm-tone={tone}
      aria-label={title}
    >
      <div className="hm-header">
        <div className="hm-title-wrap">
          <div className="hm-title-row">
            <span className="muse-card-label">
              <Flame /> {title}
            </span>
            {snapshot?.isDemo && (
              <span className="tag accent">
                {previewSample && !demoMode ? '示例预览' : '演示数据'}
              </span>
            )}
            {metric === 'tokens' && summary && summary.llmCalls > 0 && (
              <span className="tag tnum">{formatFullNumber(summary.llmCalls)} 次调用</span>
            )}
            {metric === 'focus' && summary && summary.focusActiveDays > 0 && (
              <span className="tag tnum">累计 {formatFocusDuration(summary.totalFocusMinutes)}</span>
            )}
          </div>
          {subtitle && <p className="hm-subtitle">{subtitle}</p>}
        </div>

        <div className="hm-controls">
          {!demoMode && (
            <button
              type="button"
              className="button ghost hm-preview-btn"
              aria-pressed={previewSample}
              title={previewSample ? '切回真实本地数据' : '叠加示例数据预览热力图'}
              onClick={() => setPreviewSample((v) => !v)}
            >
              <Sparkles />
              <span>{previewSample ? '看真实' : '预览示例'}</span>
            </button>
          )}
          <div className="segmented hm-range-seg" role="group" aria-label="时间跨度">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                aria-pressed={days === opt.days}
                onClick={() => setDays(opt.days)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="button ghost hm-preview-btn"
            disabled={!snapshot || loading || exporting}
            title="导出高清热力图分享卡 PNG"
            onClick={() => void handleExportPng()}
          >
            <Download />
            <span>{exporting ? '导出中…' : '存为卡片'}</span>
          </button>
          <button
            type="button"
            className="icon-button"
            title="刷新热力图"
            aria-label="刷新热力图"
            disabled={loading}
            onClick={() => void loadSnapshot()}
          >
            <RefreshCw className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      {/* 多维指标切换：活动 / Token 消耗 / 桌面专注时长 / 单模块 */}
      <div className="hm-metric-bar" role="tablist" aria-label="热力维度">
        {METRIC_ORDER.map((m) => {
          const meta = METRIC_META[m];
          const Icon = meta.icon;
          const total = metricTotals[m];
          const badge = m === 'tokens'
            ? formatCompactTokens(total)
            : m === 'focus'
              ? formatFocusDuration(total)
              : formatFullNumber(total);
          return (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={metric === m}
              className={`hm-metric-pill${metric === m ? ' active' : ''}`}
              data-pill-tone={meta.tone}
              onClick={() => setMetric(m)}
            >
              <Icon />
              <span>{meta.label}</span>
              <em className="tnum">{badge}</em>
            </button>
          );
        })}
      </div>

      {error && <p className="feedback error">{error}</p>}
      {exportToast && <p className="feedback" role="status">{exportToast}</p>}

      {/* 紧凑 4 格统计摘要带 */}
      <div className="hm-kpi-strip">
        <div className="hm-kpi-cell">
          <span className="hm-kpi-label">
            近 {days} 天{metricInfo.label}
          </span>
          <strong className="hm-kpi-value tnum">
            {primaryDisplay.main}
            <small>{primaryDisplay.unit}</small>
          </strong>
          <span className="hm-kpi-sub tnum">
            {metric === 'tokens' && summary
              ? `入 ${formatCompactTokens(summary.inputTokens)} · 出 ${formatCompactTokens(summary.outputTokens)}${summary.cachedTokens > 0 ? ` · 缓存 ${formatCompactTokens(summary.cachedTokens)}` : ''}`
              : metric === 'focus' && summary
                ? `工作 ${formatFocusDuration(summary.totalWorkMinutes)} · 会议 ${formatFocusDuration(summary.totalMeetingMinutes)} · 活跃日均 ${formatFocusDuration(activeStats.avgActive)}`
                : `活跃 ${activeStats.activeDays} / ${snapshot?.days ?? days} 天 · 活跃日均 ${activeStats.avgActive.toFixed(1)}`}
          </span>
        </div>

        <div className="hm-kpi-cell">
          <span className="hm-kpi-label">当前连续</span>
          <strong className="hm-kpi-value tnum">
            {activeStats.currentStreak}
            <small>天</small>
          </strong>
          <span className="hm-kpi-sub">
            {activeStats.todayValue > 0
              ? `今日已点亮（${
                metric === 'tokens'
                  ? formatCompactTokens(activeStats.todayValue)
                  : metric === 'focus'
                    ? formatFocusDuration(activeStats.todayValue)
                    : activeStats.todayValue
              }）`
              : activeStats.currentStreak > 0
                ? '今天动一下就能续上'
                : '今天还没有记录'}
          </span>
        </div>

        <div className="hm-kpi-cell">
          <span className="hm-kpi-label">最长连续</span>
          <strong className="hm-kpi-value tnum">
            {activeStats.bestStreak}
            <small>天</small>
          </strong>
          <span className="hm-kpi-sub tnum">
            活跃率 {snapshot?.days ? `${Math.round((activeStats.activeDays / snapshot.days) * 100)}%` : '0%'}
          </span>
        </div>

        <button
          type="button"
          className="hm-kpi-cell hm-kpi-clickable"
          disabled={!activeStats.peak}
          title={activeStats.peak ? `点击定位到峰值日 ${activeStats.peak.date}` : '暂无峰值日'}
          onClick={() => activeStats.peak && setSelectedDate(activeStats.peak.date)}
        >
          <span className="hm-kpi-label">单日峰值</span>
          <strong className="hm-kpi-value tnum">
            {peakDisplay ? peakDisplay.main : '—'}
            {peakDisplay?.unit && <small>{peakDisplay.unit}</small>}
          </strong>
          <span className="hm-kpi-sub tnum">
            {activeStats.peak ? `${activeStats.peak.date} · 点此定位` : '等待首次记录'}
          </span>
        </button>
      </div>

      {/* Codex / GitHub 风格 7×N 每日方格热力矩阵 */}
      <div className={`hm-matrix-shell ${cellSizeClass}`}>
        <div className="hm-weekdays" aria-hidden="true">
          <span>一</span>
          <span />
          <span>三</span>
          <span />
          <span>五</span>
          <span />
          <span>日</span>
        </div>

        <div className="hm-matrix-scroll" ref={gridWrapRef}>
          <div className="hm-matrix-inner">
            {/* 月份刻度行 */}
            <div
              className="hm-months-row"
              style={{ gridTemplateColumns: `repeat(${Math.max(1, calendar.weeks.length)}, var(--hm-cell))` }}
              aria-hidden="true"
            >
              {calendar.monthLabels.map((m) => (
                <span key={`${m.col}-${m.text}`} style={{ gridColumnStart: m.col + 1 }}>
                  {m.text}
                </span>
              ))}
            </div>

            {/* 周列 × 7 天方格 */}
            <div className="hm-weeks-grid" role="grid" aria-label={`${metricInfo.label}每日方格矩阵`}>
              {calendar.weeks.map((week, wIdx) => (
                <div key={wIdx} className="hm-week-col" role="row">
                  {week.map((cell, rIdx) => {
                    if (!cell) {
                      return <span key={`pad-${wIdx}-${rIdx}`} className="hm-cell pad" aria-hidden="true" />;
                    }
                    const level = cellMetricLevel(cell, metric);
                    const value = cellMetricValue(cell, metric);
                    const isSelected = selectedDate === cell.date;
                    const isToday = cell.date === snapshot?.endDate;
                    const ariaText = `${cell.date} ${WEEKDAY_CN[cell.weekday]}：${
                      metric === 'tokens'
                        ? `${formatFullNumber(value)} tokens`
                        : metric === 'focus'
                          ? `专注 ${formatFocusDuration(value)}`
                          : `${value} 次${metricInfo.label}`
                    }`;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        role="gridcell"
                        className={`hm-cell lv-${level}${isSelected ? ' selected' : ''}${isToday ? ' today' : ''}`}
                        aria-label={ariaText}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedDate(cell.date)}
                        onMouseEnter={(e) => handleCellEnter(cell, e.currentTarget)}
                        onFocus={(e) => handleCellEnter(cell, e.currentTarget)}
                        onMouseLeave={() => setHover(null)}
                        onBlur={() => setHover(null)}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 底部色阶图例与提示 */}
      <div className="hm-legend-bar">
        <span className="hm-legend-hint">
          {isEmptyReal
            ? '和刘看山聊一句、喂条鱼或划词快搜，今天的方格就会点亮；也可以点右上角「预览示例」看满载效果。'
            : metric === 'tokens' && snapshot && !snapshot.hasRealTokens && !snapshot.isDemo
              ? '已接入方舟真实 Token 采集；离线模式对话会计入「全部活动」，连上模型后自动记录每日 Token。'
              : metric === 'focus' && snapshot && !snapshot.hasRealFocus && !snapshot.isDemo
                ? '桌面端运行期间自动按分钟统计专注时长（进程名仅留内存、永不落盘），在桌面专注工作即自动点亮。'
                : '点击任意方格可下钻对照当日专注时长、Token 拆解与活动留痕。'}
        </span>
        <div className="hm-legend-scale" aria-label="热力色阶图例">
          <span>少</span>
          {([0, 1, 2, 3, 4] as const).map((lv) => (
            <span key={lv} className={`hm-cell static lv-${lv}`} aria-hidden="true" />
          ))}
          <span>多</span>
        </div>
      </div>

      {/* 选中日下钻明细区（活动 + Token + 桌面专注三对照） */}
      {selectedCell && (
        <div className="hm-day-detail">
          <div className="hm-day-head">
            <div className="hm-day-title">
              <strong className="tnum">{selectedCell.date}</strong>
              <span className="tag">{WEEKDAY_CN[selectedCell.weekday]}</span>
              {selectedCell.date === snapshot?.endDate && <span className="tag accent">今天</span>}
            </div>
            <div className="hm-day-badges tnum">
              <span>{selectedCell.totalActivities} 次活动</span>
              <span>·</span>
              <span>{formatCompactTokens(selectedCell.totalTokens)} tokens</span>
              {selectedCell.focusMinutes > 0 && (
                <>
                  <span>·</span>
                  <span>{formatFocusDuration(selectedCell.focusMinutes)} 专注</span>
                </>
              )}
              {selectedCell.llmCalls > 0 && (
                <>
                  <span>·</span>
                  <span>{selectedCell.llmCalls} 次模型</span>
                </>
              )}
              {selectedCell.imageCalls > 0 && (
                <>
                  <span>·</span>
                  <span>{selectedCell.imageCalls} 次生图</span>
                </>
              )}
            </div>
          </div>

          {selectedCell.totalActivities > 0 || selectedCell.totalTokens > 0 || selectedCell.focusMinutes > 0 ? (
            <div className="hm-day-body">
              <div className="hm-day-left">
                {/* 5 分类堆叠占比条 */}
                {selectedCell.totalActivities > 0 && (
                  <div className="hm-cat-bar" aria-label="当日各类活动占比">
                    {CATEGORY_ORDER.map((cat) => {
                      const n = selectedCell.categories[cat];
                      if (!n) return null;
                      const pct = (n / selectedCell.totalActivities) * 100;
                      return (
                        <span
                          key={cat}
                          className={`hm-cat-seg cat-${cat}`}
                          style={{ width: `${pct}%` }}
                          title={`${CATEGORY_META[cat].label}：${n} 次 (${Math.round(pct)}%)`}
                        />
                      );
                    })}
                  </div>
                )}

                <div className="hm-cat-chips">
                  {CATEGORY_ORDER.map((cat) => {
                    const n = selectedCell.categories[cat];
                    const meta = CATEGORY_META[cat];
                    const Icon = meta.icon;
                    return (
                      <button
                        key={cat}
                        type="button"
                        className={`hm-cat-chip cat-${cat}${n === 0 ? ' empty' : ''}`}
                        disabled={!onNavigate}
                        title={onNavigate ? `前往${meta.label}` : undefined}
                        onClick={() => onNavigate?.(meta.tab)}
                      >
                        <span className={`hm-cat-dot cat-${cat}`} />
                        <Icon />
                        <span>{meta.short}</span>
                        <strong className="tnum">{n}</strong>
                        {onNavigate && n > 0 && <ArrowUpRight className="hm-jump-icon" />}
                      </button>
                    );
                  })}
                </div>

                {/* 当日桌面专注拆解 */}
                {(selectedCell.focusMinutes > 0 || selectedCell.activeMinutes > 0 || metric === 'focus') && (
                  <div className="hm-token-breakdown hm-focus-breakdown tnum">
                    <div>
                      <small>深度专注</small>
                      <strong>{formatFocusDuration(selectedCell.focusMinutes)}</strong>
                    </div>
                    <div>
                      <small>工作应用</small>
                      <strong>{formatFocusDuration(selectedCell.workMinutes)}</strong>
                    </div>
                    <div>
                      <small>会议通话</small>
                      <strong>{formatFocusDuration(selectedCell.meetingMinutes)}</strong>
                    </div>
                    <div>
                      <small>峰值专注分</small>
                      <strong>{selectedCell.peakFocusScore > 0 ? `${selectedCell.peakFocusScore} / 100` : '—'}</strong>
                    </div>
                  </div>
                )}

                {/* 当日 Token 拆解 */}
                {(selectedCell.totalTokens > 0 || metric === 'tokens') && (
                  <div className="hm-token-breakdown tnum">
                    <div>
                      <small>输入 Input</small>
                      <strong>{formatFullNumber(selectedCell.inputTokens)}</strong>
                    </div>
                    <div>
                      <small>输出 Output</small>
                      <strong>{formatFullNumber(selectedCell.outputTokens)}</strong>
                    </div>
                    <div>
                      <small>缓存命中</small>
                      <strong>{formatFullNumber(selectedCell.cachedTokens)}</strong>
                    </div>
                    <div>
                      <small>推理 Reasoning</small>
                      <strong>{formatFullNumber(selectedCell.reasoningTokens)}</strong>
                    </div>
                  </div>
                )}
              </div>

              {/* 当日活动事件微时间线 */}
              <div className="hm-day-events">
                <div className="hm-day-events-head">当日留痕</div>
                {selectedCell.topEvents.length > 0 ? (
                  <ul className="hm-event-list">
                    {selectedCell.topEvents.slice(0, 5).map((ev, idx) => (
                      <li key={`${ev.ts}-${ev.action}-${idx}`}>
                        <span className={`hm-cat-dot cat-${ev.category}`} />
                        <span className="hm-event-label">{ev.label}</span>
                        <time className="tnum">{ev.ts > 0 ? timeFmt.format(ev.ts) : ''}</time>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted" style={{ fontSize: '0.76rem', margin: 0 }}>
                    当日仅有底层专注时长或 Token 遥测记录。
                  </p>
                )}
              </div>
            </div>
          ) : (
            <p className="muted" style={{ fontSize: '0.78rem', margin: 0 }}>
              {selectedCell.date} 这一天桌边很安静，没有记录到活动、Token 或桌面专注轨迹。
            </p>
          )}
        </div>
      )}

      {/* Token 维度下额外展示按模型算力分布条 */}
      {metric === 'tokens' && summary && summary.models.length > 0 && (
        <div className="hm-models-panel">
          <div className="hm-models-head">
            <span>按模型消耗分布</span>
            <span className="muted tnum">
              共 {summary.models.length} 个模型 · 总计 {formatFullNumber(summary.totalTokens)} tokens
            </span>
          </div>
          <ul className="hm-model-list">
            {summary.models.slice(0, 5).map((m) => {
              const share = summary.totalTokens > 0 ? (m.totalTokens / summary.totalTokens) * 100 : 0;
              return (
                <li key={m.model}>
                  <div className="hm-model-row">
                    <code>{m.model}</code>
                    <span className="hm-model-meta tnum">
                      {formatCompactTokens(m.totalTokens)} tok · {m.calls} 次
                      {m.avgDurationMs > 0 ? ` · ${m.avgDurationMs}ms` : ''}
                    </span>
                  </div>
                  <div className="hm-model-track" aria-hidden="true">
                    <span style={{ width: `${Math.max(share, m.calls > 0 ? 4 : 0)}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* 固定定位防裁切悬浮 Tooltip */}
      {hover && (
        <div
          className={`hm-tooltip${hover.y < 0 ? ' below' : ''}`}
          role="tooltip"
          style={{
            left: `${hover.x}px`,
            top: `${Math.abs(hover.y)}px`,
          }}
        >
          <div className="hm-tooltip-head">
            <strong className="tnum">{hover.cell.date}</strong>
            <span>{WEEKDAY_CN[hover.cell.weekday]}</span>
          </div>
          <div className="hm-tooltip-primary tnum">
            {metric === 'tokens' ? (
              <>
                <strong>{formatFullNumber(hover.cell.totalTokens)}</strong> tokens
                <small>
                  入 {formatCompactTokens(hover.cell.inputTokens)} / 出 {formatCompactTokens(hover.cell.outputTokens)} · {hover.cell.llmCalls} 次调用
                </small>
                {hover.cell.focusMinutes > 0 && (
                  <small>当日专注 {formatFocusDuration(hover.cell.focusMinutes)}</small>
                )}
              </>
            ) : metric === 'focus' ? (
              <>
                <strong>{formatFocusDuration(hover.cell.focusMinutes)}</strong> 深度专注
                <small>
                  工作 {formatFocusDuration(hover.cell.workMinutes)}
                  {hover.cell.meetingMinutes > 0 ? ` · 会议 ${formatFocusDuration(hover.cell.meetingMinutes)}` : ''}
                  {hover.cell.peakFocusScore > 0 ? ` · 峰值 ${hover.cell.peakFocusScore} 分` : ''}
                </small>
                {hover.cell.totalTokens > 0 && (
                  <small>当日算力 {formatCompactTokens(hover.cell.totalTokens)} tokens</small>
                )}
              </>
            ) : (
              <>
                <strong>{cellMetricValue(hover.cell, metric)}</strong> 次{metricInfo.label}
                {(hover.cell.totalTokens > 0 || hover.cell.focusMinutes > 0) && (
                  <small>
                    {[
                      hover.cell.totalTokens > 0 ? `${formatCompactTokens(hover.cell.totalTokens)} tok` : '',
                      hover.cell.focusMinutes > 0 ? `专注 ${formatFocusDuration(hover.cell.focusMinutes)}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                )}
              </>
            )}
          </div>
          {hover.cell.totalActivities > 0 && (
            <div className="hm-tooltip-cats tnum">
              {CATEGORY_ORDER.filter((c) => hover.cell.categories[c] > 0).map((c) => (
                <span key={c}>
                  <i className={`hm-cat-dot cat-${c}`} />
                  {CATEGORY_META[c].short} {hover.cell.categories[c]}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 离屏高清 PNG 分享卡画布（仅在导出瞬间按需挂载，无滚动条、全年 52 周完整无裁切） */}
      {exporting && snapshot && summary && (
        <div className="hm-export-offscreen" aria-hidden="true">
          <div
            ref={exportStageRef}
            className="hm-export-card hm-card"
            data-hm-tone={tone}
          >
            <div className="hm-export-head">
              <div className="hm-export-brand">
                <div className="hm-export-avatar">
                  <img ref={exportAvatarRef} src={kanshanIdleUrl} alt="" />
                </div>
                <div>
                  <div className="hm-export-title">{metricInfo.shareTitle}</div>
                  <div className="hm-export-range tnum">
                    {snapshot.startDate} — {snapshot.endDate} · 近{rangeLabel}
                    {snapshot.isDemo ? ' · 示例预览' : ''}
                  </div>
                </div>
              </div>
              <div className="hm-export-hero-badge tnum">
                <strong>{primaryDisplay.main}</strong>
                <span>{primaryDisplay.unit}</span>
              </div>
            </div>

            <div className="hm-export-kpis tnum">
              <div className="hm-kpi-cell">
                <span className="hm-kpi-label">活跃天数</span>
                <strong className="hm-kpi-value">
                  {activeStats.activeDays}
                  <small>/ {snapshot.days} 天</small>
                </strong>
              </div>
              <div className="hm-kpi-cell">
                <span className="hm-kpi-label">当前连续</span>
                <strong className="hm-kpi-value">
                  {activeStats.currentStreak}
                  <small>天</small>
                </strong>
              </div>
              <div className="hm-kpi-cell">
                <span className="hm-kpi-label">最长连续</span>
                <strong className="hm-kpi-value">
                  {activeStats.bestStreak}
                  <small>天</small>
                </strong>
              </div>
              <div className="hm-kpi-cell">
                <span className="hm-kpi-label">单日峰值</span>
                <strong className="hm-kpi-value">
                  {peakDisplay ? peakDisplay.main : '—'}
                  {peakDisplay?.unit && <small>{peakDisplay.unit}</small>}
                </strong>
                {activeStats.peak && <span className="hm-kpi-sub">{activeStats.peak.date}</span>}
              </div>
            </div>

            <div
              className="hm-export-matrix"
              style={
                {
                  '--hm-cell': `${exportCellPx.cell}px`,
                  '--hm-gap': `${exportCellPx.gap}px`,
                } as React.CSSProperties
              }
            >
              <div className="hm-weekdays">
                <span>一</span>
                <span />
                <span>三</span>
                <span />
                <span>五</span>
                <span />
                <span>日</span>
              </div>
              <div className="hm-matrix-inner">
                <div
                  className="hm-months-row"
                  style={{ gridTemplateColumns: `repeat(${Math.max(1, calendar.weeks.length)}, var(--hm-cell))` }}
                >
                  {calendar.monthLabels.map((m) => (
                    <span key={`ex-${m.col}-${m.text}`} style={{ gridColumnStart: m.col + 1 }}>
                      {m.text}
                    </span>
                  ))}
                </div>
                <div className="hm-weeks-grid">
                  {calendar.weeks.map((week, wIdx) => (
                    <div key={`ex-w-${wIdx}`} className="hm-week-col">
                      {week.map((cell, rIdx) => {
                        if (!cell) {
                          return <span key={`ex-pad-${wIdx}-${rIdx}`} className="hm-cell pad" />;
                        }
                        const lv = cellMetricLevel(cell, metric);
                        return <span key={`ex-${cell.date}`} className={`hm-cell lv-${lv}`} />;
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="hm-export-triad tnum">
              <div>
                <small>全空间活动</small>
                <strong>{formatFullNumber(summary.totalActivities)} 次</strong>
                <span>
                  对话 {summary.categoryTotals.chat} · 写作 {summary.categoryTotals.writing} · 快搜 {summary.categoryTotals.search}
                </span>
              </div>
              <div>
                <small>Token 算力消耗</small>
                <strong>{formatCompactTokens(summary.totalTokens)} tokens</strong>
                <span>
                  入 {formatCompactTokens(summary.inputTokens)} · 出 {formatCompactTokens(summary.outputTokens)}
                  {summary.models[0] ? ` · ${summary.models[0].model}` : ''}
                </span>
              </div>
              <div>
                <small>桌面深度专注</small>
                <strong>{formatFocusDuration(summary.totalFocusMinutes)}</strong>
                <span>
                  工作 {formatFocusDuration(summary.totalWorkMinutes)} · 会议 {formatFocusDuration(summary.totalMeetingMinutes)}
                </span>
              </div>
            </div>

            <div className="hm-export-foot">
              <span>刘看山工作室 · 本地记录，隐私不出本机</span>
              <div className="hm-legend-scale">
                <span>少</span>
                {([0, 1, 2, 3, 4] as const).map((lv) => (
                  <span key={`ex-lg-${lv}`} className={`hm-cell static lv-${lv}`} />
                ))}
                <span>多</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
