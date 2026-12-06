import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileSpreadsheet,
  Flame,
  NotebookPen,
  Plug,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Target,
  Trash2,
  TrendingUp,
  Wallet,
  XCircle,
} from 'lucide-react';
import type {
  LedgerCurvePointDTO,
  LedgerSnapshotDTO,
  McpServerDTO,
  PlanStatus,
  ThsMcpConnectResultDTO,
  ThsMcpPresetDTO,
  ThsPresetId,
  ThsSyncPreviewDTO,
  TradeSide,
} from '../../shared/apiTypes';
import { api, assetUrl, copyText, errorMessage } from '../lib/api';

const MOODS = ['果断', '有计划', '平静', '贪婪', '恐惧', '侥幸', '后悔'] as const;
const REVIEW_TAGS = [
  '按计划',
  '追高',
  '止盈早',
  '止损晚',
  '重仓',
  '轻仓',
  '空仓',
  '打板',
  '低吸',
  '情绪化',
] as const;

type SubTab = 'overview' | 'positions' | 'trade' | 'review';

function todayIso(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function fmtMoney(n: number, signed = false): string {
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (!signed) return `${n < 0 ? '-' : ''}¥${formatted}`;
  if (n > 0) return `+¥${formatted}`;
  if (n < 0) return `-¥${formatted}`;
  return `¥${formatted}`;
}

function fmtCompactMoney(n: number): string {
  if (Math.abs(n) >= 100_000) return `¥${(n / 10_000).toFixed(2)}万`;
  return `¥${n.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`;
}

function fmtPct(rate: number, signed = false): string {
  const pct = rate * 100;
  if (!signed) return `${pct.toFixed(1)}%`;
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
}

function dirClass(val: number): string {
  if (val > 0) return 'quote-up';
  if (val < 0) return 'quote-down';
  return 'quote-flat';
}

function EquityCurveChart({ points }: { points: LedgerCurvePointDTO[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chart = useMemo(() => {
    const w = 620;
    const h = 196;
    const padL = 62;
    const padR = 16;
    const padT = 18;
    const padB = 28;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    if (!points.length) {
      return { w, h, padL, padR, padT, padB, coords: [], linePath: '', areaPath: '', ticks: [] as Array<{ y: number; label: string }> };
    }

    const vals = points.map((p) => p.value);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const span = rawMax - rawMin;
    const padVal = span > 0 ? span * 0.16 : Math.max(100, Math.abs(rawMax) * 0.03);
    const min = Math.max(0, rawMin - padVal);
    const max = rawMax + padVal;
    const denom = Math.max(1, max - min);

    const coords = points.map((p, i) => {
      const x = points.length === 1 ? padL + innerW / 2 : padL + (i / (points.length - 1)) * innerW;
      const y = padT + (1 - (p.value - min) / denom) * innerH;
      return { ...p, x, y };
    });

    // 平滑二次贝塞尔路径，贴合红奶油手账的柔和曲线感
    let linePath = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
    for (let i = 1; i < coords.length; i++) {
      const prev = coords[i - 1];
      const cur = coords[i];
      const mx = ((prev.x + cur.x) / 2).toFixed(1);
      const my = ((prev.y + cur.y) / 2).toFixed(1);
      if (i === 1) {
        linePath += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)}, ${mx} ${my}`;
      } else {
        linePath += ` T ${mx} ${my}`;
      }
      if (i === coords.length - 1) {
        linePath += ` T ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
      }
    }
    if (coords.length === 1) {
      linePath = `M ${padL} ${coords[0].y.toFixed(1)} L ${w - padR} ${coords[0].y.toFixed(1)}`;
    }

    const baseY = padT + innerH;
    const firstX = coords[0].x.toFixed(1);
    const lastX = coords[coords.length - 1].x.toFixed(1);
    const areaPath = `${linePath} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;

    const ticks = [0, 0.5, 1].map((t) => {
      const v = max - t * (max - min);
      const y = padT + t * innerH;
      return { y, label: fmtCompactMoney(v) };
    });

    return { w, h, padL, padR, padT, padB, coords, linePath, areaPath, ticks };
  }, [points]);

  if (!points.length) {
    return (
      <div className="hb-empty-chart">
        <p className="muted">录入成交记录或点击「填入示例账本」后，这里会绘制 14 日总资产曲线。</p>
      </div>
    );
  }

  const active = chart.coords[hoverIdx ?? chart.coords.length - 1];
  const first = points[0];
  const last = points[points.length - 1];
  const delta = last.value - first.value;
  const deltaPct = first.value > 0 ? delta / first.value : 0;

  return (
    <div className="hb-curve-wrap">
      <div className="hb-curve-meta">
        <span className="hb-curve-readout">
          <strong>{active.day.slice(5)}</strong>
          <span className="tnum">{fmtMoney(active.value)}</span>
        </span>
        <span className={`hb-curve-delta ${dirClass(delta)}`}>
          14日区间 {fmtMoney(delta, true)} ({fmtPct(deltaPct, true)})
        </span>
      </div>
      <svg
        className="hb-curve-svg"
        viewBox={`0 0 ${chart.w} ${chart.h}`}
        role="img"
        aria-label="14日总资产净值曲线"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="hbAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hb-crimson)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--hb-crimson)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {chart.ticks.map((t, i) => (
          <g key={i}>
            <line
              x1={chart.padL}
              x2={chart.w - chart.padR}
              y1={t.y}
              y2={t.y}
              stroke="var(--hb-grid-line)"
              strokeDasharray="3 4"
            />
            <text x={chart.padL - 8} y={t.y + 4} textAnchor="end" className="hb-axis-text">
              {t.label}
            </text>
          </g>
        ))}

        <path d={chart.areaPath} fill="url(#hbAreaGrad)" />
        <path
          d={chart.linePath}
          fill="none"
          stroke="var(--hb-crimson)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {chart.coords.map((pt, idx) => {
          const isActive = idx === (hoverIdx ?? chart.coords.length - 1);
          return (
            <g key={pt.day} onMouseEnter={() => setHoverIdx(idx)} style={{ cursor: 'pointer' }}>
              <rect
                x={pt.x - 18}
                y={chart.padT}
                width={36}
                height={chart.h - chart.padT - chart.padB}
                fill="transparent"
              />
              {isActive && (
                <>
                  <line
                    x1={pt.x}
                    x2={pt.x}
                    y1={chart.padT}
                    y2={chart.h - chart.padB}
                    stroke="var(--hb-crimson)"
                    strokeOpacity="0.28"
                    strokeDasharray="2 3"
                  />
                  <circle cx={pt.x} cy={pt.y} r="7" fill="var(--hb-crimson)" fillOpacity="0.18" />
                  <circle cx={pt.x} cy={pt.y} r="3.8" fill="var(--hb-paper)" stroke="var(--hb-crimson)" strokeWidth="2.4" />
                </>
              )}
            </g>
          );
        })}

        {[0, Math.floor((chart.coords.length - 1) / 2), chart.coords.length - 1]
          .filter((v, i, a) => a.indexOf(v) === i)
          .map((idx) => {
            const pt = chart.coords[idx];
            return (
              <text key={pt.day} x={pt.x} y={chart.h - 7} textAnchor="middle" className="hb-axis-text">
                {pt.day.slice(5)}
              </text>
            );
          })}
      </svg>
    </div>
  );
}

export function StockView({ requestedTab }: { requestedTab?: { id: number; tab: SubTab } } = {}) {
  const [tab, setTab] = useState<SubTab>(requestedTab?.tab ?? 'overview');
  const [snap, setSnap] = useState<LedgerSnapshotDTO>();
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // AI 客观复盘
  const [riskProfile, setRiskProfile] = useState('稳健');
  const [aiReview, setAiReview] = useState<{ summary: string; disclaimer: string }>();

  // 持仓现金与 CSV
  const [cashInput, setCashInput] = useState('');
  const [showCsv, setShowCsv] = useState(false);
  const [csvText, setCsvText] = useState('');

  // 同花顺 MCP 只读同步
  const [showMcpPanel, setShowMcpPanel] = useState(false);
  const [mcpPresets, setMcpPresets] = useState<ThsMcpPresetDTO[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerDTO[]>([]);
  const [presetId, setPresetId] = useState<ThsPresetId>('ths-demo');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpApiKey, setMcpApiKey] = useState('');
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpConnectRes, setMcpConnectRes] = useState<ThsMcpConnectResultDTO>();
  const [mcpPreview, setMcpPreview] = useState<ThsSyncPreviewDTO>();

  // 记一笔表单
  const [txSide, setTxSide] = useState<TradeSide>('buy');
  const [txSymbol, setTxSymbol] = useState('');
  const [txName, setTxName] = useState('');
  const [txDate, setTxDate] = useState(todayIso);
  const [txPrice, setTxPrice] = useState('');
  const [txQty, setTxQty] = useState('100');
  const [txFee, setTxFee] = useState('5');
  const [txMood, setTxMood] = useState<string>('有计划');
  const [txReason, setTxReason] = useState('');

  // 四段式复盘表单
  const [revDay, setRevDay] = useState(todayIso);
  const [revMarket, setRevMarket] = useState('');
  const [revOps, setRevOps] = useState('');
  const [revPos, setRevPos] = useState('');
  const [revSummary, setRevSummary] = useState('');
  const [revSat, setRevSat] = useState(4);
  const [revMood, setRevMood] = useState<string>('平静');
  const [revTags, setRevTags] = useState<string[]>(['按计划']);
  const [revSymbols, setRevSymbols] = useState<string[]>([]);

  // 交易计划表单
  const [planSymbol, setPlanSymbol] = useState('');
  const [planName, setPlanName] = useState('');
  const [planDir, setPlanDir] = useState<TradeSide>('buy');
  const [planTrigger, setPlanTrigger] = useState('');
  const [planStop, setPlanStop] = useState('');
  const [planWeight, setPlanWeight] = useState('20');
  const [planReason, setPlanReason] = useState('');

  function flash(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200);
  }

  function hydrateFromSnapshot(next: LedgerSnapshotDTO) {
    setSnap(next);
    setCashInput(String(next.summary.totalCash));
  }

  async function refresh(withQuotes = true) {
    setBusy(true);
    setError('');
    try {
      const next = await api.getTradingLedger(withQuotes);
      hydrateFromSnapshot(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function selectPreset(p: ThsMcpPresetDTO, existingServers: McpServerDTO[] = mcpServers) {
    setPresetId(p.id);
    const saved = existingServers.find((s) => s.name === p.id);
    setMcpCommand(saved?.command ?? p.command ?? '');
    setMcpArgs((saved?.args ?? p.args ?? []).join('\n'));
    setMcpUrl(saved?.url ?? p.url ?? '');
    setMcpApiKey(saved?.headers?.['X-api-key'] ?? p.headers?.['X-api-key'] ?? '');
    setMcpPreview(undefined);
  }

  async function refreshMcpStatus() {
    try {
      const st = await api.getThsMcpStatus();
      setMcpPresets(st.presets);
      setMcpServers(st.servers);
      if (st.presets.length) {
        const cur = st.presets.find((p) => p.id === presetId) ?? st.presets[0];
        selectPreset(cur, st.servers);
      }
    } catch {
      // ignore initial mcp load errors
    }
  }

  useEffect(() => {
    void refresh(true);
    void refreshMcpStatus();
  }, []);

  useEffect(() => {
    if (!requestedTab) return;
    setTab(requestedTab.tab);
    if (requestedTab.tab === 'review') {
      loadReviewIntoForm(todayIso());
    }
  }, [requestedTab?.id]);

  async function handleConnectThsMcp() {
    const preset = mcpPresets.find((p) => p.id === presetId);
    if (!preset) return;
    setMcpBusy(true);
    setError('');
    try {
      const args = mcpArgs
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const headers = mcpApiKey.trim() ? { 'X-api-key': mcpApiKey.trim() } : undefined;
      const res = await api.connectThsMcp({
        presetId: preset.id,
        name: preset.id,
        transport: preset.transport,
        ...(preset.transport === 'stdio' ? { command: mcpCommand.trim(), args } : { url: mcpUrl.trim(), headers }),
      });
      setMcpConnectRes(res);
      setMcpServers(res.servers);
      if (!res.ok) {
        setError(res.error || '同花顺 MCP 连接失败');
      } else {
        const blockedNote = res.blockedWriteTools.length
          ? `，只读护栏已屏蔽 ${res.blockedWriteTools.length} 个写工具 (${res.blockedWriteTools.join(', ')})`
          : '，已开启只读护栏';
        flash(`已连接 ${preset.label}${blockedNote}`);
        if (preset.supportsPositions) {
          const prev = await api.syncThsMcp({ serverName: res.serverName, apply: false });
          setMcpPreview(prev.preview);
        }
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleSyncThsMcp(apply: boolean) {
    setMcpBusy(true);
    setError('');
    try {
      const res = await api.syncThsMcp({ serverName: presetId, apply });
      setMcpPreview(res.preview);
      if (apply) {
        const live = await api.getTradingLedger(true).catch(() => res.snapshot);
        hydrateFromSnapshot(live);
        flash(
          `只读同步完成：新增 ${res.importedTrades} 笔成交，对账 ${res.adjustedPositions} 只持仓${res.cashUpdated ? '，可用现金已校准' : ''}。`,
        );
      } else {
        flash(`已拉取同花顺只读快照：共 ${res.preview.positions.length} 只持仓，${res.preview.newTradesCount} 笔新成交待确认。`);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setMcpBusy(false);
    }
  }

  // 选中已有日期的复盘时自动回填表单
  function loadReviewIntoForm(day: string) {
    setRevDay(day);
    const existing = snap?.reviews.find((r) => r.day === day);
    if (existing) {
      setRevMarket(existing.marketView);
      setRevOps(existing.operations);
      setRevPos(existing.positions);
      setRevSummary(existing.summary);
      setRevSat(existing.satisfaction);
      setRevMood(existing.mood || '平静');
      setRevTags(existing.tags);
      setRevSymbols(existing.symbols);
    } else {
      setRevMarket('');
      setRevOps('');
      setRevPos('');
      setRevSummary('');
      setRevSat(4);
      setRevMood('平静');
      setRevTags([]);
      setRevSymbols([]);
    }
  }

  async function handleSeedSample() {
    setBusy(true);
    setError('');
    try {
      await api.seedSampleLedger();
      const live = await api.getTradingLedger(true);
      hydrateFromSnapshot(live);
      flash('已填入鸿伴示例账本，并拉取了最新腾讯行情。');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordTrade(e: React.FormEvent) {
    e.preventDefault();
    if (!txSymbol.trim()) return;
    setError('');
    try {
      const next = await api.recordTrade({
        symbol: txSymbol.trim(),
        name: txName.trim() || undefined,
        side: txSide,
        date: txDate || todayIso(),
        price: Number(txPrice),
        qty: Number(txQty),
        fee: Number(txFee) || 0,
        mood: txMood,
        reason: txReason.trim(),
      });
      hydrateFromSnapshot(next);
      setTxPrice('');
      setTxReason('');
      flash(`已记入${txSide === 'buy' ? '买入' : '卖出'}成交，FIFO 持仓与净值曲线已重算。`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleDeleteTrade(id: number) {
    setError('');
    try {
      const next = await api.deleteTrade(id);
      hydrateFromSnapshot(next);
      flash('已撤回该笔成交并重算 FIFO 批次。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleSaveCash(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const next = await api.setCashBalance(Number(cashInput));
      hydrateFromSnapshot(next);
      flash('可用现金余额已更新。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleImportCsv() {
    if (!csvText.trim()) return;
    setError('');
    try {
      await api.importLedgerCsv(csvText);
      const next = await api.getTradingLedger(true);
      hydrateFromSnapshot(next);
      setCsvText('');
      setShowCsv(false);
      flash('已批量导入 CSV 期初持仓并刷新行情。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleSaveReview(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const next = await api.saveTradeReview({
        day: revDay || todayIso(),
        marketView: revMarket,
        operations: revOps,
        positions: revPos,
        summary: revSummary,
        satisfaction: revSat,
        mood: revMood,
        tags: revTags,
        symbols: revSymbols,
      });
      hydrateFromSnapshot(next);
      flash(`已保存 ${revDay} 复盘手账，归因统计与热力条已更新。`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleCopyShareReview(day?: string) {
    setError('');
    try {
      const res = await api.formatShareReview(day);
      if (!res.text) {
        flash('还没有可分享的复盘笔记。');
        return;
      }
      await copyText(res.text);
      flash('已复制纯文本复盘（自动隐藏现金与账户资金金额）。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleSavePlan(e: React.FormEvent) {
    e.preventDefault();
    if (!planSymbol.trim()) return;
    setError('');
    try {
      const next = await api.saveTradePlan({
        symbol: planSymbol.trim(),
        name: planName.trim() || undefined,
        direction: planDir,
        triggerPrice: Number(planTrigger) || 0,
        stopPrice: Number(planStop) || 0,
        targetPosition: Number(planWeight) || 0,
        reason: planReason.trim(),
      });
      hydrateFromSnapshot(next);
      setPlanSymbol('');
      setPlanName('');
      setPlanTrigger('');
      setPlanStop('');
      setPlanReason('');
      flash('交易计划已入账，盘中按纪律执行。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handlePlanStatus(id: number, status: PlanStatus) {
    setError('');
    try {
      const next = await api.updateTradePlanStatus(id, status);
      hydrateFromSnapshot(next);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleAiReview() {
    setReviewing(true);
    setError('');
    try {
      const res = await api.reviewTradingLedger(riskProfile);
      setAiReview({ summary: res.summary, disclaimer: res.disclaimer });
      hydrateFromSnapshot(res.snapshot);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setReviewing(false);
    }
  }

  function toggleTag(tag: string) {
    setRevTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  }

  function toggleSymbol(sym: string) {
    setRevSymbols((prev) => (prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym]));
  }

  const summary = snap?.summary;
  const latestReview = snap?.reviews[0];
  const maxAttrAbs = Math.max(1, ...(snap?.attributions.map((a) => Math.abs(a.realized)) ?? [1]));
  const knownSymbols = useMemo(() => {
    const map = new Map<string, string>();
    snap?.positions.forEach((p) => map.set(p.symbol, p.name));
    snap?.txs.forEach((t) => {
      if (!map.has(t.symbol)) map.set(t.symbol, t.name);
    });
    return [...map.entries()];
  }, [snap]);

  const heatDays = useMemo(() => {
    const days = Object.keys(snap?.heat ?? {}).sort();
    return days.slice(-14);
  }, [snap?.heat]);

  return (
    <section className="page-view hb-page" aria-labelledby="stock-heading">
      {/* 红奶油手账顶栏 Hero（参照鸿伴复盘视觉语言） */}
      <header className="hb-hero">
        <div className="hb-hero-copy">
          <div className="hb-eyebrow-row">
            <span className="hb-badge">红奶油交易手账 · FIFO 账本</span>
            <span className="hb-status-pill">
              {snap?.tradingHours ? '交易时段 · 腾讯实时快照' : '休市 · 显示最新收盘'}
            </span>
          </div>
          <h1 id="stock-heading">今天，也记下一点进步</h1>
          <p className="hb-hero-sub">
            把每一笔买卖、情绪与复盘留给明天的自己；刘看山替你算 FIFO 批次与情绪出血点，绝不接券商、绝不荐股。
          </p>
          <div className="hb-hero-actions">
            <button
              className="button hb-cta"
              onClick={() => {
                loadReviewIntoForm(todayIso());
                setTab('review');
              }}
            >
              <NotebookPen /> 写今日复盘
            </button>
            <button className="button hb-ghost" onClick={() => setTab('trade')}>
              <Plus /> 记一笔成交
            </button>
            <button className="button hb-ghost" disabled={busy} onClick={() => void refresh(true)}>
              <RefreshCw className={busy ? 'spin' : ''} /> 刷新行情
            </button>
            <button
              className="button hb-ghost"
              onClick={() => {
                setTab('positions');
                setShowMcpPanel(true);
              }}
            >
              <Plug /> 同花顺 MCP 同步
            </button>
            <button className="button hb-ghost" disabled={busy} onClick={() => void handleSeedSample()}>
              <Sparkles /> {snap?.txs.length ? '重置示例账本' : '填入示例账本'}
            </button>
          </div>
        </div>
        <div className="hb-hero-art" aria-hidden="true">
          <div className="hb-hero-halo" />
          <img src={assetUrl('anime/writing.png')} alt="" />
        </div>
      </header>

      {/* 四分栏切换（概览 / 持仓与行情 / 记一笔与流水 / 复盘与计划） */}
      <nav className="hb-tabs" role="tablist" aria-label="交易复盘账本分区">
        <button role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
          <BarChart3 /> 概览与归因
        </button>
        <button role="tab" aria-selected={tab === 'positions'} className={tab === 'positions' ? 'active' : ''} onClick={() => setTab('positions')}>
          <TrendingUp /> 持仓与行情 {snap?.positions.length ? `(${snap.positions.length})` : ''}
        </button>
        <button role="tab" aria-selected={tab === 'trade'} className={tab === 'trade' ? 'active' : ''} onClick={() => setTab('trade')}>
          <Plus /> 记一笔与流水 {snap?.txs.length ? `(${snap.txs.length})` : ''}
        </button>
        <button role="tab" aria-selected={tab === 'review'} className={tab === 'review' ? 'active' : ''} onClick={() => setTab('review')}>
          <BookOpen /> 复盘与计划 {snap?.reviews.length ? `(${snap.reviews.length})` : ''}
        </button>
      </nav>

      {toast && <p className="hb-toast" role="status"><Check /> {toast}</p>}
      {error && <p className="feedback error" role="alert">{error}</p>}
      {snap?.quoteError && <p className="feedback warning" role="status">腾讯行情拉取异常（已保留账本最新价格）：{snap.quoteError}</p>}

      {Boolean(snap?.anomalies.length) && (
        <div className="hb-card hb-anomaly">
          <div className="inline">
            <AlertTriangle />
            <strong>今日异动提醒（波动 ≥ 3%）</strong>
          </div>
          <div className="stack" style={{ marginTop: 6 }}>
            {snap!.anomalies.map((a) => (
              <p key={a.symbol} className={a.changePct > 0 ? 'quote-up' : 'quote-down'} style={{ margin: 0 }}>
                {a.message}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* ==================== TAB 1: 概览与情绪归因 ==================== */}
      {tab === 'overview' && (
        <div className="hb-section-stack">
          {/* 总资产大字卡片 + 14日净值曲线 */}
          <div className="hb-card hb-asset-card">
            <div className="hb-asset-head">
              <div>
                <small className="hb-kicker">账户总资产（持仓市值 + 可用现金）</small>
                <div className="hb-asset-value tnum">
                  {summary ? fmtMoney(summary.totalAsset) : '¥0.00'}
                </div>
                <div className="hb-asset-subline">
                  <span>
                    浮动盈亏{' '}
                    <strong className={dirClass(summary?.floatPnl ?? 0)}>
                      {summary ? `${fmtMoney(summary.floatPnl, true)} (${fmtPct(summary.floatRate, true)})` : '¥0.00'}
                    </strong>
                  </span>
                  <span>
                    已实现盈亏{' '}
                    <strong className={dirClass(summary?.realizedPnl ?? 0)}>
                      {summary ? fmtMoney(summary.realizedPnl, true) : '¥0.00'}
                    </strong>
                  </span>
                  <span className="muted">
                    持仓 {summary ? fmtMoney(summary.totalMarket) : '¥0.00'} · 现金 {summary ? fmtMoney(summary.totalCash) : '¥0.00'}
                  </span>
                </div>
              </div>
              <div className="hb-ai-bar">
                <select
                  className="input"
                  style={{ width: 'auto' }}
                  value={riskProfile}
                  onChange={(e) => setRiskProfile(e.target.value)}
                  aria-label="复盘风险口径"
                >
                  <option value="保守">保守口径</option>
                  <option value="稳健">稳健口径</option>
                  <option value="进取">进取口径</option>
                </select>
                <button
                  className="button hb-cta"
                  disabled={reviewing || (!snap?.positions.length && !snap?.txs.length)}
                  onClick={() => void handleAiReview()}
                >
                  <Sparkles /> {reviewing ? '刘看山复盘中…' : '刘看山客观复盘'}
                </button>
              </div>
            </div>

            <EquityCurveChart points={snap?.curve ?? []} />

            {aiReview && (
              <div className="hb-ai-reply">
                <div className="hb-ai-reply-head">
                  <strong>刘看山的账本客观复盘</strong>
                  <span className="hb-badge-soft">只看事实与纪律，不荐股</span>
                </div>
                <p className="preserve-lines">{aiReview.summary}</p>
                <small className="muted">{aiReview.disclaimer}</small>
              </div>
            )}
          </div>

          {/* 四大纪律 KPI（胜率 / 盈亏比 / 复盘覆盖率 / 计划执行率） */}
          <div className="hb-kpi-grid">
            <div className="hb-kpi-tile">
              <small>平仓胜率（FIFO）</small>
              <strong className="tnum">{summary ? fmtPct(summary.winRate) : '0.0%'}</strong>
              <span className="muted">已平仓 {summary?.closedCount ?? 0} 笔 · 均持 {summary?.avgHoldDays ?? 0} 天</span>
            </div>
            <div className="hb-kpi-tile">
              <small>盈亏比（Profit Factor）</small>
              <strong className="tnum">
                {summary ? (summary.profitFactor >= 99 ? '∞' : summary.profitFactor.toFixed(2)) : '0.00'}
              </strong>
              <span className="muted">总盈利 ÷ 总亏损</span>
            </div>
            <div className="hb-kpi-tile">
              <small>复盘覆盖率</small>
              <strong className="tnum">{summary ? fmtPct(summary.reviewCoverage) : '0.0%'}</strong>
              <span className="muted">已写 {summary?.reviewCount ?? 0} 篇日复盘</span>
            </div>
            <div className="hb-kpi-tile">
              <small>计划执行率</small>
              <strong className="tnum">{summary ? fmtPct(summary.planExecuteRate) : '0.0%'}</strong>
              <span className={summary?.disciplineBreaks ? 'quote-down' : 'muted'}>
                纪律违约 {summary?.disciplineBreaks ?? 0} 次
              </span>
            </div>
          </div>

          {/* 情绪与行为归因（最亏排最前） + 最近复盘卡片 */}
          <div className="hb-two-col">
            <div className="hb-card stack">
              <div className="section-header">
                <div>
                  <h2><Flame /> 情绪与行为盈亏归因</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                    按已实现盈亏从最亏排到最赚，一眼看清哪种心态或动作在悄悄出血。
                  </p>
                </div>
              </div>
              {snap?.attributions.length ? (
                <ul className="hb-attr-list">
                  {snap.attributions.map((a, idx) => {
                    const widthPct = Math.max(8, Math.round((Math.abs(a.realized) / maxAttrAbs) * 100));
                    const isLoss = a.realized < 0;
                    return (
                      <li key={`${a.kind}-${a.key}`} className="hb-attr-row">
                        <div className="hb-attr-top">
                          <span className="inline" style={{ gap: 6 }}>
                            <span className={`hb-kind-pill ${a.kind}`}>{a.kind === 'mood' ? '情绪' : '行为'}</span>
                            <strong>{a.key}</strong>
                            {idx === 0 && isLoss && <span className="hb-bleed-tag">头号出血点</span>}
                          </span>
                          <span className={`tnum ${dirClass(a.realized)}`}>
                            {fmtMoney(a.realized, true)}
                          </span>
                        </div>
                        <div className="hb-attr-bar-track">
                          <div
                            className={`hb-attr-bar-fill ${isLoss ? 'loss' : 'gain'}`}
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                        <div className="hb-attr-sub muted">
                          <span>{a.count} 笔关联平仓</span>
                          <span>胜率 {fmtPct(a.winRate)}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="muted">还没有卖出平仓记录。记一笔卖出或点上方「填入示例账本」即可看到归因排行。</p>
              )}
            </div>

            <div className="hb-card stack">
              <div className="section-header">
                <h2><BookOpen /> 最近一篇日复盘</h2>
                <div className="inline">
                  {latestReview && (
                    <button
                      className="button hb-ghost"
                      onClick={() => void handleCopyShareReview(latestReview.day)}
                      title="自动脱敏，不暴露账户现金与总资产"
                    >
                      <ClipboardCopy /> 无资金分享
                    </button>
                  )}
                  <button
                    className="button hb-ghost"
                    onClick={() => {
                      loadReviewIntoForm(latestReview?.day ?? todayIso());
                      setTab('review');
                    }}
                  >
                    写 / 改复盘
                  </button>
                </div>
              </div>

              {latestReview ? (
                <div className="hb-review-preview">
                  <div className="hb-review-meta">
                    <strong>{latestReview.day}</strong>
                    <span className="hb-stars" aria-label={`满意度 ${latestReview.satisfaction} 分`}>
                      {Array.from({ length: 5 }, (_, i) => (
                        <Star key={i} className={i < latestReview.satisfaction ? 'filled' : ''} />
                      ))}
                    </span>
                    <span className="hb-badge-soft">心情：{latestReview.mood}</span>
                  </div>
                  <div className="hb-review-tags">
                    {latestReview.tags.map((t) => (
                      <span key={t} className="tag">{t}</span>
                    ))}
                  </div>
                  <dl className="hb-review-dl">
                    {latestReview.marketView && (
                      <>
                        <dt>盘面</dt>
                        <dd>{latestReview.marketView}</dd>
                      </>
                    )}
                    {latestReview.operations && (
                      <>
                        <dt>操作</dt>
                        <dd>{latestReview.operations}</dd>
                      </>
                    )}
                    {latestReview.summary && (
                      <>
                        <dt>总结</dt>
                        <dd><strong>{latestReview.summary}</strong></dd>
                      </>
                    )}
                  </dl>
                </div>
              ) : (
                <p className="muted">今天还没有落笔复盘。点上方「写今日复盘」，把盘面和执行感受留给明天的自己。</p>
              )}

              {/* 14 日复盘热力条 */}
              {heatDays.length > 0 && (
                <div className="hb-heat-box">
                  <div className="hb-heat-head">
                    <small className="muted">近期复盘热力（点格子写该日复盘）</small>
                    <small className="muted">浅→深：无 / 有交易 / 已复盘 / 交易+复盘</small>
                  </div>
                  <div className="hb-heat-strip">
                    {heatDays.map((day) => {
                      const lv = snap?.heat[day] ?? 0;
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`hb-heat-cell lv-${lv}`}
                          title={`${day} · 热力档位 ${lv}`}
                          onClick={() => {
                            loadReviewIntoForm(day);
                            setTab('review');
                          }}
                        >
                          <span>{day.slice(8)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: 持仓与行情 ==================== */}
      {tab === 'positions' && (
        <div className="hb-section-stack">
          <div className="hb-card hb-toolbar-card">
            <form className="hb-cash-form" onSubmit={(e) => void handleSaveCash(e)}>
              <label className="hb-inline-label" htmlFor="hb-cash-input">
                <Wallet /> 可用现金余额（元）
              </label>
              <input
                id="hb-cash-input"
                className="input tnum"
                style={{ maxWidth: 180 }}
                type="number"
                min="0"
                step="0.01"
                value={cashInput}
                onChange={(e) => setCashInput(e.target.value)}
              />
              <button type="submit" className="button hb-cta">更新现金</button>
            </form>
            <div className="inline">
              <button
                className={`button ${showMcpPanel ? 'hb-cta' : 'hb-ghost'}`}
                onClick={() => setShowMcpPanel((v) => !v)}
              >
                <Plug /> 同花顺 MCP 只读同步
              </button>
              <button className="button hb-ghost" onClick={() => setShowCsv((v) => !v)}>
                <FileSpreadsheet /> CSV 批量导入期初持仓
              </button>
              <button className="button hb-ghost" onClick={() => setTab('trade')}>
                <Plus /> 去记一笔买卖
              </button>
            </div>
          </div>

          {showMcpPanel && (() => {
            const activePreset = mcpPresets.find((p) => p.id === presetId);
            const activeServer = mcpServers.find((s) => s.name === presetId);
            const blockedList = activeServer?.blockedTools ?? mcpConnectRes?.blockedWriteTools ?? [];
            return (
              <div className="hb-card hb-mcp-panel stack">
                <div className="section-header">
                  <div>
                    <h2><Plug /> 连接同花顺 MCP（只读持仓与交割单同步）</h2>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                      支持 EasyTHS (xiadan.exe)、Guling 股灵、网页模拟盘、官方「扶摇」行情及内置演示 MCP。
                    </p>
                  </div>
                  <span className={`tag ${activeServer?.connected ? 'success' : ''}`}>
                    {activeServer?.connected ? `已连接 · ${activeServer.tools.length} 个只读工具` : '未连接'}
                  </span>
                </div>

                {/* 物理级只读护栏提示条 */}
                <div className="hb-shield-strip">
                  <ShieldCheck />
                  <span>
                    <strong>物理级只读护栏已锁定：</strong>连接同花顺 MCP 时自动拦截并剔除{' '}
                    <code>buy / sell / cancel / order_cancel</code> 等一切写操作工具，绝不进入 AI 工具池，绝不覆盖手写复盘与情绪标签。
                  </span>
                </div>

                {/* 5 套预设模板选择器 */}
                <div className="hb-preset-grid">
                  {mcpPresets.map((p) => {
                    const srv = mcpServers.find((s) => s.name === p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`hb-preset-card ${presetId === p.id ? 'active' : ''}`}
                        onClick={() => selectPreset(p)}
                      >
                        <div className="hb-preset-head">
                          <strong>{p.label}</strong>
                          <span className="hb-badge-soft">{srv?.connected ? '已连' : p.badge}</span>
                        </div>
                        <small className="muted">{p.description}</small>
                      </button>
                    );
                  })}
                </div>

                {activePreset && (
                  <div className="hb-mcp-form stack">
                    <p className="muted" style={{ margin: 0, fontSize: '0.78rem' }}>
                      接入提示：{activePreset.setupHint}
                    </p>
                    {activePreset.transport === 'stdio' ? (
                      <div className="pair-grid">
                        <label className="field">
                          可执行命令（Stdio）
                          <input className="input" value={mcpCommand} onChange={(e) => setMcpCommand(e.target.value)} />
                        </label>
                        <label className="field">
                          启动参数（每行一个）
                          <textarea className="textarea" rows={2} value={mcpArgs} onChange={(e) => setMcpArgs(e.target.value)} />
                        </label>
                      </div>
                    ) : (
                      <div className="pair-grid">
                        <label className="field">
                          Streamable HTTP 地址
                          <input className="input" value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} />
                        </label>
                        <label className="field">
                          API Key（可选，写入 X-api-key 请求头）
                          <input
                            className="input"
                            type="password"
                            placeholder="如扶摇 API Key"
                            value={mcpApiKey}
                            onChange={(e) => setMcpApiKey(e.target.value)}
                          />
                        </label>
                      </div>
                    )}

                    <div className="inline">
                      <button
                        type="button"
                        className="button hb-cta"
                        disabled={mcpBusy}
                        onClick={() => void handleConnectThsMcp()}
                      >
                        <Plug /> {mcpBusy ? '连接校验中…' : activeServer?.connected ? '重新连接并校验' : '连接并校验只读护栏'}
                      </button>
                      {activePreset.supportsPositions && activeServer?.connected && (
                        <button
                          type="button"
                          className="button hb-ghost"
                          disabled={mcpBusy}
                          onClick={() => void handleSyncThsMcp(false)}
                        >
                          <RefreshCw className={mcpBusy ? 'spin' : ''} /> 预览同花顺差异
                        </button>
                      )}
                      {mcpPreview && (
                        <button
                          type="button"
                          className="button hb-cta"
                          disabled={mcpBusy}
                          onClick={() => void handleSyncThsMcp(true)}
                        >
                          <Check /> 确认只读同步到账本
                        </button>
                      )}
                    </div>

                    {blockedList.length > 0 && (
                      <div className="hb-blocked-bar">
                        <ShieldAlert />
                        <span>已物理拦截 {blockedList.length} 个危险写工具：</span>
                        {blockedList.map((b) => (
                          <code key={b} className="tag">{b}</code>
                        ))}
                      </div>
                    )}

                    {mcpPreview && (
                      <div className="hb-diff-box stack">
                        <div className="section-header">
                          <strong>只读同步差异预览（{mcpPreview.sourceLabel}）</strong>
                          <span className="muted tnum" style={{ fontSize: '0.78rem' }}>
                            可用资金：{fmtMoney(mcpPreview.localCash)} → {mcpPreview.cash !== null ? fmtMoney(mcpPreview.cash) : '未返回'}
                            {' · '}新成交 {mcpPreview.newTradesCount} 笔（已去重 {mcpPreview.duplicateTradesCount} 笔）
                          </span>
                        </div>
                        {mcpPreview.warnings.length > 0 && (
                          <p className="feedback warning" style={{ margin: 0 }}>{mcpPreview.warnings.join('；')}</p>
                        )}
                        {mcpPreview.diffs.length > 0 ? (
                          <div className="stock-table-wrap">
                            <table className="stock-table">
                              <thead>
                                <tr>
                                  <th>标的</th>
                                  <th>本地持仓</th>
                                  <th>同花顺持仓</th>
                                  <th>差额</th>
                                  <th>参考成本 / 现价</th>
                                  <th>同步动作</th>
                                </tr>
                              </thead>
                              <tbody>
                                {mcpPreview.diffs.map((d) => (
                                  <tr key={d.symbol}>
                                    <td>
                                      <strong>{d.name}</strong>
                                      <small className="muted" style={{ display: 'block' }}>{d.symbol}</small>
                                    </td>
                                    <td className="tnum">{d.localQty} 股</td>
                                    <td className="tnum"><strong>{d.remoteQty} 股</strong></td>
                                    <td className={`tnum ${dirClass(d.deltaQty)}`}>
                                      {d.deltaQty > 0 ? `+${d.deltaQty}` : d.deltaQty}
                                    </td>
                                    <td className="tnum">¥{d.remoteCost.toFixed(2)} / ¥{d.remotePrice.toFixed(2)}</td>
                                    <td>
                                      <span className={`tag ${d.action === 'match' ? 'success' : 'accent'}`}>
                                        {d.action === 'add' ? '新增建账' : d.action === 'adjust' ? '补齐增量' : d.action === 'reduce' ? '减量校准' : '已一致'}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="muted" style={{ margin: 0 }}>远程未返回持仓列表。</p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {showCsv && (
            <div className="hb-card stack">
              <h3>粘贴 CSV 期初持仓（每行：代码,名称,股数,成本价）</h3>
              <textarea
                className="textarea"
                rows={4}
                placeholder={'600519,贵州茅台,10,1480\n000001,平安银行,1000,11.4'}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
              />
              <div className="inline">
                <button className="button hb-cta" onClick={() => void handleImportCsv()}>导入并重算 FIFO</button>
                <button className="button hb-ghost" onClick={() => setShowCsv(false)}>取消</button>
              </div>
            </div>
          )}

          <div className="hb-card stack">
            <div className="section-header">
              <h2>当前 FIFO 聚合持仓（涨红跌绿）</h2>
              <span className="muted" style={{ fontSize: '0.8rem' }}>
                持仓市值 {summary ? fmtMoney(summary.totalMarket) : '¥0.00'} · 占总资产{' '}
                {summary && summary.totalAsset > 0 ? fmtPct(summary.totalMarket / summary.totalAsset) : '0.0%'}
              </span>
            </div>

            {snap?.positions.length ? (
              <div className="stock-table-wrap">
                <table className="stock-table">
                  <thead>
                    <tr>
                      <th>标的</th>
                      <th>持仓 / FIFO均价</th>
                      <th>现价</th>
                      <th>今日涨跌</th>
                      <th>仓位占比</th>
                      <th>浮动盈亏</th>
                      <th>累计已实现</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap.positions.map((p) => (
                      <tr key={p.symbol}>
                        <td>
                          <strong>{p.name}</strong>
                          <small className="muted" style={{ display: 'block' }}>{p.symbol}</small>
                        </td>
                        <td>
                          <div>{p.qty} 股</div>
                          <small className="muted">成本 ¥{p.cost.toFixed(2)}</small>
                        </td>
                        <td>¥{p.price.toFixed(2)}</td>
                        <td className={`quote-${p.direction}`}>
                          {p.dayChangePct !== undefined
                            ? `${p.dayChangePct > 0 ? '+' : ''}${p.dayChangePct.toFixed(2)}%`
                            : '账本价'}
                        </td>
                        <td>
                          <div className="hb-weight-cell">
                            <span className="tnum">{fmtPct(p.weight)}</span>
                            <div className="hb-weight-bar">
                              <span style={{ width: `${Math.min(100, Math.round(p.weight * 100))}%` }} />
                            </div>
                          </div>
                        </td>
                        <td className={dirClass(p.floatPnl)}>
                          <div>{fmtMoney(p.floatPnl, true)}</div>
                          <small>{fmtPct(p.floatRate, true)}</small>
                        </td>
                        <td className={dirClass(p.realizedPnl)}>
                          {fmtMoney(p.realizedPnl, true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">当前无在手持仓。去「记一笔与流水」录入买入，或点上方「填入示例账本」体验完整 FIFO 账本。</p>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: 记一笔与流水 ==================== */}
      {tab === 'trade' && (
        <div className="hb-section-stack">
          <form className="hb-card stack" onSubmit={(e) => void handleRecordTrade(e)}>
            <div className="section-header">
              <h2><Plus /> 记一笔成交（FIFO 先进先出自动核销，严格防超卖）</h2>
              <div className="segmented" role="group" aria-label="买卖方向">
                <button type="button" aria-pressed={txSide === 'buy'} onClick={() => setTxSide('buy')}>
                  买入建仓 / 加仓
                </button>
                <button type="button" aria-pressed={txSide === 'sell'} onClick={() => setTxSide('sell')}>
                  卖出减仓 / 止盈止损
                </button>
              </div>
            </div>

            <div className="hb-trade-grid">
              <label className="field">
                股票代码
                <input
                  className="input"
                  required
                  placeholder="如 600519 / 000001 / 00700"
                  value={txSymbol}
                  onChange={(e) => setTxSymbol(e.target.value)}
                />
              </label>
              <label className="field">
                标的名称（可留空）
                <input
                  className="input"
                  placeholder="如 贵州茅台"
                  value={txName}
                  onChange={(e) => setTxName(e.target.value)}
                />
              </label>
              <label className="field">
                成交日期
                <input
                  className="input"
                  type="date"
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                />
              </label>
              <label className="field">
                成交价（元）
                <input
                  className="input tnum"
                  required
                  type="number"
                  min="0.001"
                  step="any"
                  placeholder="1500.00"
                  value={txPrice}
                  onChange={(e) => setTxPrice(e.target.value)}
                />
              </label>
              <label className="field">
                成交股数
                <input
                  className="input tnum"
                  required
                  type="number"
                  min="1"
                  step="1"
                  value={txQty}
                  onChange={(e) => setTxQty(e.target.value)}
                />
              </label>
              <label className="field">
                手续费 / 印花税（元）
                <input
                  className="input tnum"
                  type="number"
                  min="0"
                  step="0.01"
                  value={txFee}
                  onChange={(e) => setTxFee(e.target.value)}
                />
              </label>
            </div>

            <div className="field">
              <span>下单时的真实情绪（写入情绪归因统计）</span>
              <div className="hb-chip-group">
                {MOODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`button chip ${txMood === m ? 'hb-chip-on' : ''}`}
                    aria-pressed={txMood === m}
                    onClick={() => setTxMood(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <label className="field">
              交易理由 / 触发信号
              <input
                className="input"
                placeholder="例如：回踩 20 日均线且成交量缩量，按原计划建第一笔"
                value={txReason}
                onChange={(e) => setTxReason(e.target.value)}
              />
            </label>

            <div className="inline">
              <button type="submit" className="button hb-cta">
                {txSide === 'buy' ? '记录买入' : '记录卖出（自动算 FIFO 盈亏）'}
              </button>
            </div>
          </form>

          <div className="hb-card stack">
            <div className="section-header">
              <h2>成交流水记录（共 {snap?.txs.length ?? 0} 笔）</h2>
              <span className="muted" style={{ fontSize: '0.78rem' }}>删除历史成交会自动重放 FIFO 批次与现金</span>
            </div>
            {snap?.txs.length ? (
              <div className="stock-table-wrap">
                <table className="stock-table">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>标的</th>
                      <th>方向</th>
                      <th>价格 × 数量</th>
                      <th>情绪</th>
                      <th>FIFO 已实现</th>
                      <th>理由</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {[...snap.txs].reverse().map((t) => (
                      <tr key={t.id}>
                        <td className="tnum">{t.date}</td>
                        <td>
                          <strong>{t.name}</strong>
                          <small className="muted" style={{ display: 'block' }}>{t.symbol}</small>
                        </td>
                        <td>
                          <span className={`hb-side-pill ${t.side}`}>
                            {t.side === 'buy' ? '买入' : '卖出'}
                          </span>
                        </td>
                        <td className="tnum">¥{t.price.toFixed(2)} × {t.qty}</td>
                        <td><span className="hb-badge-soft">{t.mood}</span></td>
                        <td className={t.side === 'sell' ? dirClass(t.pnl) : 'muted'}>
                          {t.side === 'sell' ? fmtMoney(t.pnl, true) : '—'}
                        </td>
                        <td className="muted" style={{ maxWidth: 220 }}>{t.reason || '—'}</td>
                        <td>
                          <button
                            className="icon-button"
                            aria-label={`撤销 ${t.name} ${t.date}`}
                            onClick={() => void handleDeleteTrade(t.id)}
                          >
                            <Trash2 />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">还没有任何成交记录。</p>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 4: 四段式复盘手账 + 交易计划纪律 ==================== */}
      {tab === 'review' && (
        <div className="hb-review-layout">
          {/* 左：四段式复盘笔记 */}
          <form className="hb-card stack" onSubmit={(e) => void handleSaveReview(e)}>
            <div className="section-header">
              <h2><NotebookPen /> 四段式每日复盘手账</h2>
              <div className="inline">
                <input
                  className="input tnum"
                  style={{ width: 145 }}
                  type="date"
                  value={revDay}
                  onChange={(e) => loadReviewIntoForm(e.target.value)}
                />
                <button
                  type="button"
                  className="button hb-ghost"
                  onClick={() => void handleCopyShareReview(revDay)}
                >
                  <ClipboardCopy /> 复制分享（无资金）
                </button>
              </div>
            </div>

            <div className="hb-sat-row">
              <span className="muted">今日执行满意度：</span>
              <div className="hb-star-picker" role="radiogroup" aria-label="执行满意度">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`hb-star-btn ${n <= revSat ? 'on' : ''}`}
                    aria-label={`${n} 分`}
                    onClick={() => setRevSat(n)}
                  >
                    <Star />
                  </button>
                ))}
              </div>
              <span className="muted" style={{ marginLeft: 'auto' }}>情绪：</span>
              <select
                className="input"
                style={{ width: 'auto' }}
                value={revMood}
                onChange={(e) => setRevMood(e.target.value)}
              >
                {MOODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>

            <div className="field">
              <span>行为标签（用于统计哪种操作最赚/最亏）</span>
              <div className="hb-chip-group">
                {REVIEW_TAGS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`button chip ${revTags.includes(t) ? 'hb-chip-on' : ''}`}
                    aria-pressed={revTags.includes(t)}
                    onClick={() => toggleTag(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {knownSymbols.length > 0 && (
              <div className="field">
                <span>关联标的</span>
                <div className="hb-chip-group">
                  {knownSymbols.map(([sym, nm]) => (
                    <button
                      key={sym}
                      type="button"
                      className={`button chip ${revSymbols.includes(sym) ? 'hb-chip-on' : ''}`}
                      aria-pressed={revSymbols.includes(sym)}
                      onClick={() => toggleSymbol(sym)}
                    >
                      {nm} ({sym})
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label className="field">
              1. 盘面观察
              <textarea
                className="textarea"
                rows={2}
                placeholder="指数节奏、主线轮动、成交额与市场情绪温度…"
                value={revMarket}
                onChange={(e) => setRevMarket(e.target.value)}
              />
            </label>
            <label className="field">
              2. 操作拆解
              <textarea
                className="textarea"
                rows={2}
                placeholder="今天哪笔做得干净，哪笔是冲动偏离了原计划？"
                value={revOps}
                onChange={(e) => setRevOps(e.target.value)}
              />
            </label>
            <label className="field">
              3. 持仓审视
              <textarea
                className="textarea"
                rows={2}
                placeholder="当前总仓位、单票集中度与应对预案…"
                value={revPos}
                onChange={(e) => setRevPos(e.target.value)}
              />
            </label>
            <label className="field">
              4. 留给明天的一句话
              <textarea
                className="textarea"
                rows={2}
                placeholder="明天开盘前最需要提醒自己的那条纪律…"
                value={revSummary}
                onChange={(e) => setRevSummary(e.target.value)}
              />
            </label>

            <div className="inline">
              <button type="submit" className="button hb-cta">保存今日复盘</button>
            </div>
          </form>

          {/* 右：交易计划纪律本 + 历史复盘列表 */}
          <div className="hb-section-stack">
            <form className="hb-card stack" onSubmit={(e) => void handleSavePlan(e)}>
              <div className="section-header">
                <h2><Target /> 盘前交易计划（纪律追踪）</h2>
                <span className="hb-badge-soft">
                  执行率 {summary ? fmtPct(summary.planExecuteRate) : '0.0%'}
                </span>
              </div>
              <div className="hb-plan-grid">
                <input
                  className="input"
                  required
                  placeholder="代码如 000001"
                  value={planSymbol}
                  onChange={(e) => setPlanSymbol(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="名称"
                  value={planName}
                  onChange={(e) => setPlanName(e.target.value)}
                />
                <select
                  className="input"
                  value={planDir}
                  onChange={(e) => setPlanDir(e.target.value as TradeSide)}
                >
                  <option value="buy">计划买入</option>
                  <option value="sell">计划卖出</option>
                </select>
                <input
                  className="input tnum"
                  type="number"
                  step="any"
                  placeholder="触发价"
                  value={planTrigger}
                  onChange={(e) => setPlanTrigger(e.target.value)}
                />
                <input
                  className="input tnum"
                  type="number"
                  step="any"
                  placeholder="止损/失效价"
                  value={planStop}
                  onChange={(e) => setPlanStop(e.target.value)}
                />
                <input
                  className="input tnum"
                  type="number"
                  min="0"
                  max="100"
                  placeholder="目标仓位%"
                  value={planWeight}
                  onChange={(e) => setPlanWeight(e.target.value)}
                />
              </div>
              <input
                className="input"
                placeholder="触发条件与撤退纪律（写清楚再进场）"
                value={planReason}
                onChange={(e) => setPlanReason(e.target.value)}
              />
              <div className="inline">
                <button type="submit" className="button hb-cta"><Plus /> 添加计划</button>
              </div>

              {snap?.plans.length ? (
                <ul className="hb-plan-list">
                  {snap.plans.map((p) => (
                    <li key={p.id} className={`hb-plan-item status-${p.status}`}>
                      <div className="hb-plan-top">
                        <span className="inline" style={{ gap: 6 }}>
                          <span className={`hb-side-pill ${p.direction}`}>
                            {p.direction === 'buy' ? '买' : '卖'}
                          </span>
                          <strong>{p.name}</strong>
                          <small className="muted">{p.symbol}</small>
                        </span>
                        <span className="tnum muted" style={{ fontSize: '0.76rem' }}>
                          触发 ¥{p.triggerPrice} · 止损 ¥{p.stopPrice} · 仓位 {p.targetPosition}%
                        </span>
                      </div>
                      {p.reason && <p className="hb-plan-reason">{p.reason}</p>}
                      <div className="hb-plan-actions">
                        <button
                          type="button"
                          className={`button chip ${p.status === 'active' ? 'hb-chip-on' : ''}`}
                          onClick={() => void handlePlanStatus(p.id, 'active')}
                        >
                          进行中
                        </button>
                        <button
                          type="button"
                          className={`button chip ${p.status === 'executed' ? 'hb-chip-ok' : ''}`}
                          onClick={() => void handlePlanStatus(p.id, 'executed')}
                        >
                          <CheckCircle2 /> 按计划执行
                        </button>
                        <button
                          type="button"
                          className={`button chip ${p.status === 'invalid' ? 'hb-chip-bad' : ''}`}
                          onClick={() => void handlePlanStatus(p.id, 'invalid')}
                        >
                          <XCircle /> 违约 / 失效
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">还没有盘前交易计划。把触发价与止损位先写下来，盘中就不容易手抖。</p>
              )}
            </form>

            {/* 历史复盘目录 */}
            <div className="hb-card stack">
              <h3>历史复盘记录（{snap?.reviews.length ?? 0} 篇）</h3>
              {snap?.reviews.length ? (
                <ul className="ruled-list">
                  {snap.reviews.map((r) => (
                    <li key={r.id}>
                      <div className="hb-plan-top">
                        <button
                          type="button"
                          className="button text-button"
                          onClick={() => loadReviewIntoForm(r.day)}
                        >
                          <strong>{r.day}</strong> · {r.mood} · {'★'.repeat(r.satisfaction)}
                        </button>
                        <button
                          type="button"
                          className="button chip"
                          onClick={() => void handleCopyShareReview(r.day)}
                        >
                          复制分享
                        </button>
                      </div>
                      <p className="muted" style={{ margin: 0, fontSize: '0.82rem' }}>
                        {r.summary || r.operations || r.marketView}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">暂无历史复盘。</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 合规底栏 */}
      <footer className="hb-disclaimer">
        <ShieldCheck />
        <span>{snap?.disclaimer ?? '以上仅作客观行情与持仓陈述，不构成投资建议。'}</span>
      </footer>
    </section>
  );
}
