import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  Clock,
  Download,
  ExternalLink,
  FileCode2,
  Flame,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Inbox,
  MessageCircle,
  PenLine,
  Pin,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  LocalSearchSource,
  MarkdownExportResultDTO,
  QuickCaptureResultDTO,
  QuickSearchResultDTO,
  QuickSearchSnapshotDTO,
  SelectionActionKind,
  SelectionRecordDTO,
  ZhihuDigestDTO,
  ZhihuQuickHitDTO,
} from '../../shared/apiTypes';
import { api, errorMessage, isElectron } from '../lib/api';
import type { DraftSeed } from './DraftView';

export interface QuickSearchHandoff {
  id: number;
  query: string;
  mode?: 'zhihu' | 'local';
  result?: QuickSearchResultDTO;
  sourceApp?: string;
}

const ACTION_LABELS: Record<SelectionActionKind, string> = {
  zhihu_search: '知乎快搜',
  local_search: '本地秒搜',
  basket: '囤料篮',
  clip: '静默摘录',
  memory: '共同记忆',
  draft: '草稿素材',
  chat: '问刘看山',
  stock: '持仓复盘',
};

const LOCAL_SOURCE_LABELS: Record<LocalSearchSource, string> = {
  vault: '本地笔记目录',
  memory: '共同记忆',
  draft: '草稿台',
  diary: '看山日记',
  stock: '持仓复盘',
  clip: '历史摘录',
};

const ZHIHU_SOURCE_META: Record<QuickSearchResultDTO['zhihu']['source'], { label: string; cls: string }> = {
  live: { label: '实时知乎', cls: 'tag accent' },
  cache: { label: '离线快照', cls: 'tag' },
  demo: { label: '示例数据', cls: 'tag warning' },
  offline: { label: '离线降级', cls: 'tag warning' },
};

const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatAppName(app: string): string {
  if (!app || app === 'unknown') return '全局';
  if (app === 'studio') return '工作室';
  if (app === 'capture') return '闪念框';
  return app.replace(/\.exe$/i, '');
}

export function QuickSearchView({
  handoff,
  onOpenDraft,
  onQuickChat,
  onNavigate,
}: {
  handoff?: QuickSearchHandoff;
  onOpenDraft: (seed: DraftSeed) => void;
  onQuickChat: (prompt: string) => void;
  onNavigate: (tab: 'memory' | 'draft' | 'stock' | 'chat') => void;
}) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<QuickSearchResultDTO | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [feedback, setFeedback] = useState('');

  // #2 知乎 3 秒共识 vs 缺口 AI 压缩卡
  const [digest, setDigest] = useState<ZhihuDigestDTO | null>(null);
  const [digestLoading, setDigestLoading] = useState(false);

  // #6 极速闪念（Web 内联 / 桌面直唤浮窗）+ Markdown 导出
  const [inlineCaptureOpen, setInlineCaptureOpen] = useState(false);
  const [captureInput, setCaptureInput] = useState('');
  const [captureResult, setCaptureResult] = useState<QuickCaptureResultDTO | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportInfo, setExportInfo] = useState<MarkdownExportResultDTO | null>(null);

  // 轨迹、囤料篮、目录挂载状态
  const [snapshot, setSnapshot] = useState<QuickSearchSnapshotDTO | null>(null);
  const [localFilter, setLocalFilter] = useState<'all' | LocalSearchSource>('all');
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyAction, setHistoryAction] = useState<'all' | SelectionActionKind>('all');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  // 设置与本地挂载表单
  const [hotkeyInput, setHotkeyInput] = useState('Alt+Q');
  const [captureHotkeyInput, setCaptureHotkeyInput] = useState('Alt+N');
  const [excludedInput, setExcludedInput] = useState('');
  const [vaultDirInput, setVaultDirInput] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [reindexingVault, setReindexingVault] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastHandoffId = useRef<number>(0);

  async function refreshSnapshot(filter?: {
    query?: string;
    action?: SelectionActionKind;
    pinnedOnly?: boolean;
  }) {
    try {
      const next = await api.getQuickSearchSnapshot({
        query: filter?.query ?? (historyQuery.trim() || undefined),
        action: filter?.action ?? (historyAction === 'all' ? undefined : historyAction),
        pinnedOnly: filter?.pinnedOnly ?? pinnedOnly,
        limit: 80,
      });
      setSnapshot(next);
      setHotkeyInput(next.settings.hotkey);
      setCaptureHotkeyInput(next.settings.captureHotkey);
      setExcludedInput(next.settings.excludedApps.join(', '));
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  useEffect(() => {
    void refreshSnapshot();
    const off = api.onAppEvent((ev) => {
      if (ev === 'quicksearch:updated' || ev === 'quicksearch:changed') {
        void refreshSnapshot();
      }
    });
    return () => off();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshSnapshot({
        query: historyQuery.trim() || undefined,
        action: historyAction === 'all' ? undefined : historyAction,
        pinnedOnly,
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [historyQuery, historyAction, pinnedOnly]);

  useEffect(() => {
    if (!handoff || handoff.id === lastHandoffId.current) return;
    lastHandoffId.current = handoff.id;
    setFeedback('');
    setSearchError('');
    setDigest(null);
    if (handoff.result) {
      setQuery(handoff.result.query);
      setResult(handoff.result);
      setLocalFilter('all');
      void refreshSnapshot();
      return;
    }
    if (handoff.query.trim()) {
      setQuery(handoff.query);
      void runSearch(handoff.query, handoff.mode ?? 'zhihu', handoff.sourceApp ?? 'studio');
    } else {
      window.setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [handoff]);

  async function runSearch(rawQuery: string, primaryMode: 'zhihu' | 'local' = 'zhihu', sourceApp = 'studio') {
    const q = rawQuery.trim();
    if (!q || searching) return;
    setSearching(true);
    setSearchError('');
    setFeedback('');
    setDigest(null);
    setLocalFilter('all');
    try {
      const next = await api.quickSearch({
        query: q,
        primaryMode,
        sourceApp,
        captureMethod: 'manual',
      });
      setResult(next);
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    } finally {
      setSearching(false);
    }
  }

  async function runDigest() {
    if (!result || digestLoading) return;
    setDigestLoading(true);
    setSearchError('');
    try {
      const card = await api.summarizeZhihuHits({
        query: result.query,
        hits: result.zhihu.items,
      });
      setDigest(card);
    } catch (err) {
      setSearchError(errorMessage(err));
    } finally {
      setDigestLoading(false);
    }
  }

  async function runMacro(macroId: string) {
    const q = (query.trim() || result?.query || '').trim();
    if (!q) {
      setSearchError('请先输入或选中要执行连招的词条');
      return;
    }
    setSearchError('');
    setFeedback('');
    try {
      const res = await api.runSelectionMacro({
        macroId,
        query: q,
        sourceApp: result?.sourceApp || 'studio',
        captureMethod: 'studio',
      });
      if (res.searchResult) setResult(res.searchResult);
      if (res.digest) setDigest(res.digest);
      setFeedback(res.message);
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  async function quickAction(action: SelectionActionKind, text: string) {
    const clean = text.trim();
    if (!clean) return;
    try {
      const res = await api.executeSelectionAction({
        query: clean,
        action,
        sourceApp: result?.sourceApp || 'studio',
        captureMethod: 'studio',
      });
      if (res.message) setFeedback(res.message);
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  function sendZhihuHitToDraft(hit: ZhihuQuickHitDTO) {
    onOpenDraft({
      title: hit.title.slice(0, 32),
      comments: [
        {
          id: `qs-${hit.contentId || Date.now()}`,
          author: hit.author,
          text: [hit.title, hit.excerpt, ...hit.topComments.slice(0, 2).map((c) => `热评：${c}`)].filter(Boolean).join('\n'),
          likes: hit.votes,
          sourceKind: 'zhihu_search',
          title: hit.title,
          url: hit.url,
        },
      ],
      sourceNote: `来自划词知乎快搜「${result?.query ?? query}」`,
    });
  }

  function sendDigestToDraft() {
    if (!result || !digest) return;
    onOpenDraft({
      title: result.query.slice(0, 32),
      thesis: digest.gaps[0] || digest.oneLineVerdict,
      digest,
      comments: result.zhihu.items.slice(0, 6).map((hit, idx) => ({
        id: `qs-digest-${hit.contentId || idx}-${Date.now()}`,
        author: hit.author || '知乎答主',
        text: [hit.title, hit.excerpt, ...hit.topComments.slice(0, 1)].filter(Boolean).join('\n'),
        likes: hit.votes,
        sourceKind: 'zhihu_search' as const,
        title: hit.title,
        url: hit.url,
      })),
      sourceNote: `来自知乎快搜共识缺口卡「${result.query}」`,
    });
  }

  function sendLocalHitToDraft(hit: QuickSearchResultDTO['local']['items'][number]) {
    onOpenDraft({
      title: (result?.query || hit.title).slice(0, 32),
      comments: [
        {
          id: `local-${hit.source}-${hit.id}-${Date.now()}`,
          author: LOCAL_SOURCE_LABELS[hit.source],
          text: `${hit.title}\n${hit.snippet}`,
          likes: 0,
          sourceKind: 'local_note',
          title: hit.title,
        },
      ],
      sourceNote: `来自${LOCAL_SOURCE_LABELS[hit.source]} · ${hit.title}`,
    });
  }

  async function flushBasketToDraft(ids?: number[]) {
    try {
      const comments = await api.prepareBasketDraftComments(ids);
      if (!comments.length) {
        setFeedback('囤料篮里还没有素材');
        return;
      }
      onOpenDraft({
        title: (snapshot?.basket[0]?.query ?? '囤料篮素材整合').slice(0, 28),
        comments,
        sourceNote: `来自后台囤料篮（共 ${comments.length} 条素材与知乎佐证）`,
      });
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  function mergeSelectedClipsToDraft() {
    if (!snapshot || !selectedIds.length) return;
    const picked = snapshot.records.filter((r) => selectedIds.includes(r.id));
    if (!picked.length) return;
    onOpenDraft({
      title: picked[0].query.slice(0, 26),
      comments: picked.map((rec) => ({
        id: `clip-${rec.id}`,
        author: `${formatAppName(rec.sourceApp)} 摘录`,
        text: rec.note ? `${rec.query}\n（备注：${rec.note}）` : rec.query,
        likes: rec.zhihuHits,
      })),
      sourceNote: `合并了 ${picked.length} 条划词记录`,
    });
    setSelectedIds([]);
  }

  async function addVaultDir(dirPath: string) {
    const clean = dirPath.trim();
    if (!clean || !snapshot) return;
    const nextDirs = Array.from(new Set([...snapshot.settings.vaultDirs, clean]));
    setVaultDirInput('');
    await updateSetting({ vaultDirs: nextDirs });
  }

  async function pickVaultFolder() {
    const picked = await api.pickVaultFolder();
    if (!picked.canceled && picked.path) {
      await addVaultDir(picked.path);
    }
  }

  async function removeVaultDir(dirPath: string) {
    if (!snapshot) return;
    const nextDirs = snapshot.settings.vaultDirs.filter((d) => d !== dirPath);
    await updateSetting({ vaultDirs: nextDirs });
  }

  async function reindexVault() {
    setReindexingVault(true);
    setSearchError('');
    try {
      const status = await api.reindexLocalVault();
      setFeedback(`本地目录增量重扫完成：已索引 ${status.indexedFiles} 个文件`);
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    } finally {
      setReindexingVault(false);
    }
  }

  async function submitInlineCapture() {
    const clean = captureInput.trim();
    if (!clean) return;
    setSearchError('');
    try {
      const res = await api.submitQuickCapture({ text: clean, sourceApp: 'studio' });
      setCaptureResult(res);
      setCaptureInput('');
      setFeedback(`已自动分流至「${res.routeLabel}」`);
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  async function exportMarkdown() {
    setExporting(true);
    setSearchError('');
    try {
      const res = await api.exportMarkdownArchive();
      setExportInfo(res);
      setFeedback(`已导出 ${res.fileCount} 份标准 Markdown 文档`);
    } catch (err) {
      setSearchError(errorMessage(err));
    } finally {
      setExporting(false);
    }
  }

  async function togglePin(rec: SelectionRecordDTO) {
    try {
      await api.updateSelectionRecord(rec.id, { pinned: !rec.pinned });
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  async function saveNote(id: number) {
    try {
      await api.updateSelectionRecord(id, { note: noteDraft });
      setEditingNoteId(null);
      setNoteDraft('');
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  async function removeRecord(id: number) {
    try {
      await api.removeSelectionRecord(id);
      setSelectedIds((prev) => prev.filter((item) => item !== id));
      await refreshSnapshot();
    } catch (err) {
      setSearchError(errorMessage(err));
    }
  }

  async function updateSetting(patch: Partial<QuickSearchSnapshotDTO['settings']>) {
    setSavingSettings(true);
    try {
      await api.updateQuickSearchSettings(patch);
      await refreshSnapshot();
      setFeedback('划词与索引设置已保存');
    } catch (err) {
      setSearchError(errorMessage(err));
    } finally {
      setSavingSettings(false);
    }
  }

  const filteredLocalHits = useMemo(() => {
    if (!result) return [];
    if (localFilter === 'all') return result.local.items;
    return result.local.items.filter((item) => item.source === localFilter);
  }, [result, localFilter]);

  const watcher = snapshot?.watcherStatus;
  const stats = snapshot?.stats;
  const basket = snapshot?.basket ?? [];
  const macros = snapshot?.macros ?? [];
  const vault = snapshot?.vault;
  const hotkey = snapshot?.settings.hotkey ?? 'Alt+Q';

  return (
    <section className="page-view qs-view" aria-labelledby="qs-heading">
      <header className="page-header qs-header">
        <div>
          <h1 id="qs-heading">划词快搜与轨迹</h1>
          <p>
            划词松手或按 <kbd className="muse-kbd">{hotkey}</kbd> 呼出浮条。点击「知乎快搜」直接搜索，或展开菜单秒查本地全库和挂载笔记。
          </p>
        </div>
        <div className="qs-header-tools">
          <button
            type="button"
            className="button ghost sm"
            title={`呼出极速 1 行闪念框 (${snapshot?.settings.captureHotkey ?? 'Alt+N'})`}
            onClick={() => {
              if (isElectron()) api.openQuickCaptureOverlay();
              else setInlineCaptureOpen((v) => !v);
            }}
          >
            <Zap size={13} /> 极速闪念 ({snapshot?.settings.captureHotkey ?? 'Alt+N'})
          </button>
          {isElectron() && (
            <button
              type="button"
              className="button ghost sm"
              onClick={() => api.openSelectionPill(query.trim() || undefined)}
            >
              <Search size={13} /> 划词浮条 ({hotkey})
            </button>
          )}
          <button
            type="button"
            className="button ghost sm"
            disabled={exporting}
            onClick={() => void exportMarkdown()}
          >
            <Download size={13} /> {exporting ? '导出中…' : '导出 Markdown'}
          </button>
          <div className="qs-watcher-badge">
            <span className={`status-dot ${watcher?.active ? 'online' : watcher?.hotkeyRegistered ? 'dnd' : 'idle'}`} />
            <span>
              {watcher?.mode === 'web'
                ? 'Web 同构模式'
                : watcher?.active
                  ? `UIA 监听中 · ${watcher.hotkey}`
                  : watcher?.hotkeyRegistered
                    ? `热键就绪 · ${watcher.hotkey}`
                    : '监听待机'}
            </span>
          </div>
        </div>
      </header>

      {/* Web 端内联极速闪念条（Electron 端直接弹全屏置顶 1 行浮框） */}
      {inlineCaptureOpen && (
        <form
          className="card qs-inline-capture"
          onSubmit={(e) => {
            e.preventDefault();
            void submitInlineCapture();
          }}
        >
          <Zap size={15} className="qs-search-icon" />
          <input
            value={captureInput}
            placeholder="记一句闪念：如「明天交复盘稿」「#复盘 600519 回踩低吸」「#素材 AI Agent 工作流」…"
            onChange={(e) => setCaptureInput(e.target.value)}
          />
          <button type="submit" className="button primary sm" disabled={!captureInput.trim()}>
            自动分流记下
          </button>
          {captureResult && <span className="tag accent">{captureResult.routeLabel}</span>}
        </form>
      )}

      {/* Markdown 导出结果横幅 */}
      {exportInfo && (
        <div className="card qs-export-banner">
          <div>
            <strong>Markdown 仓库已导出（{exportInfo.fileCount} 份文件）</strong>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
              记忆 {exportInfo.counts.memories} · 草稿 {exportInfo.counts.drafts} · 划词 {exportInfo.counts.clips} · 囤料篮 {exportInfo.counts.basket} · 复盘 {exportInfo.counts.reviews} · 日记 {exportInfo.counts.diary} → <code>{exportInfo.exportDir}</code>
            </p>
          </div>
          {isElectron() && (
            <button
              type="button"
              className="button ghost sm"
              onClick={() => void api.revealInFolder(exportInfo.exportDir)}
            >
              <FolderOpen size={13} /> 打开文件夹
            </button>
          )}
        </div>
      )}

      {/* 搜索主栏 + 连招快捷条 + 效率统计 */}
      <div className="card qs-hero-card">
        <form
          className="qs-search-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query, 'zhihu');
          }}
        >
          <Search className="qs-search-icon" />
          <input
            ref={searchInputRef}
            value={query}
            placeholder="输入或粘贴关键词，回车立即跑「知乎快搜 + 本地全库 + 挂载笔记目录」…"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="button primary" disabled={searching || !query.trim()}>
            {searching ? '搜索中…' : '知乎快搜'}
          </button>
          <button
            type="button"
            className="button ghost"
            disabled={searching || !query.trim()}
            onClick={() => void runSearch(query, 'local')}
          >
            本地优先
          </button>
          <button
            type="button"
            className="button ghost"
            disabled={!query.trim()}
            title="静默囤进素材篮并在后台补知乎佐证"
            onClick={() => void quickAction('basket', query)}
          >
            <Inbox size={14} /> 囤料
          </button>
        </form>

        {/* 一键连招快捷栏 */}
        {macros.length > 0 && (
          <div className="qs-macro-bar">
            <span className="muted" style={{ fontSize: '0.74rem' }}>一键连招：</span>
            {macros.map((m) => (
              <button
                key={m.id}
                type="button"
                className="qs-chip"
                title={m.description}
                disabled={!(query.trim() || result?.query)}
                onClick={() => void runMacro(m.id)}
              >
                <Zap size={11} /> {m.name}
              </button>
            ))}
          </div>
        )}

        {stats && (
          <div className="qs-stats-row">
            <span className="qs-stat-pill">
              <Clock size={13} />
              累计轨迹 <strong className="tnum">{stats.totalRecords}</strong>
            </span>
            <span className="qs-stat-pill">
              囤料篮 <strong className="tnum">{basket.length}</strong> 条
            </span>
            <span className="qs-stat-pill">
              <FileCode2 size={13} />
              挂载文件 <strong className="tnum">{vault?.indexedFiles ?? 0}</strong>
            </span>
            <span className="qs-stat-pill accent">
              <Sparkles size={13} />
              约省 <strong className="tnum">{stats.estimatedMinutesSaved}</strong> 分钟切换
            </span>
            {stats.topApps.slice(0, 3).map((item) => (
              <span key={item.app} className="qs-stat-pill muted-pill">
                {formatAppName(item.app)} · {item.count}
              </span>
            ))}
          </div>
        )}

        {searchError && <p role="alert" className="feedback error">{searchError}</p>}
        {feedback && <p role="status" className="feedback ok">{feedback}</p>}
      </div>

      {/* 主双栏：左侧结果（知乎第一位 + 共识缺口卡 + 本地含外挂笔记），右侧囤料篮 + 高频词 + 历史轨迹 + 挂载/触发设置 */}
      <div className="qs-grid">
        <div className="qs-results-col stack">
          {!result && (
            <div className="card qs-empty-hero">
              <h2>选中任何文字，右键式一秒直达</h2>
              <p className="muted">
                在浏览器、VS Code、PDF 或文档里划选词句后，点光标旁的「知乎快搜」浮条。按
                <strong> {hotkey} </strong>
                可呼出浮条，有选词时再按一次可展开菜单。随时按 <strong>{snapshot?.settings.captureHotkey ?? 'Alt+N'}</strong> 记一句闪念自动归类。
              </p>
              <div className="qs-quick-tips">
                <div className="qs-tip-chip"><strong>1. 知乎快搜 + 共识缺口</strong><span>高赞压缩 + 反方切口 3 秒出卡</span></div>
                <div className="qs-tip-chip"><strong>2. 本地全库 + 笔记目录</strong><span>同步搜记忆/草稿/持仓与本机 .md 代码</span></div>
                <div className="qs-tip-chip"><strong>3. 静默囤料 + 连招</strong><span>后台攒满知乎佐证，一键灌进草稿台</span></div>
              </div>
            </div>
          )}

          {result && (
            <>
              {/* 第一位：知乎快搜结果 */}
              <section
                className={`card stack qs-result-card${result.primaryMode === 'zhihu' ? ' primary-focus' : ''}`}
                aria-labelledby="qs-zhihu-title"
              >
                <div className="section-header">
                  <div className="qs-section-title-group">
                    <span className="qs-rank-badge">第一位</span>
                    <h2 id="qs-zhihu-title">知乎快搜 · 「{result.query}」</h2>
                    <span className={ZHIHU_SOURCE_META[result.zhihu.source].cls}>
                      {ZHIHU_SOURCE_META[result.zhihu.source].label}
                    </span>
                    <span className="muted tnum" style={{ fontSize: '0.75rem' }}>{result.elapsedMs}ms</span>
                  </div>
                  <div className="qs-inline-actions">
                    <button
                      type="button"
                      className="button primary sm"
                      disabled={digestLoading}
                      onClick={() => void runDigest()}
                    >
                      <Sparkles size={13} /> {digestLoading ? '提炼中…' : '3秒共识 vs 缺口'}
                    </button>
                    <button
                      type="button"
                      className="button ghost sm"
                      onClick={() => void quickAction('basket', result.query)}
                    >
                      <Inbox size={13} /> 囤料篮
                    </button>
                    <button
                      type="button"
                      className="button ghost sm"
                      onClick={() => void quickAction('clip', result.query)}
                    >
                      <Bookmark size={13} /> 记摘录
                    </button>
                    <button
                      type="button"
                      className="button ghost sm"
                      onClick={() => void quickAction('memory', result.query)}
                    >
                      <BookOpen size={13} /> 存记忆
                    </button>
                  </div>
                </div>

                {/* #2 知乎 3 秒共识 vs 缺口压缩卡 */}
                {digest && (
                  <div className="qs-digest-card" aria-label="知乎共识与缺口压缩卡">
                    <div className="qs-digest-head">
                      <strong><Sparkles size={14} /> 刘看山 3 秒共识 vs 缺口卡</strong>
                      <div className="qs-inline-actions">
                        <span className={digest.mode === 'llm' ? 'tag accent' : 'tag'}>
                          {digest.mode === 'llm' ? 'AI 压缩' : '本地规则提炼'} · {digest.sourceCount} 条来源
                        </span>
                        <button type="button" className="button ghost sm" onClick={sendDigestToDraft}>
                          <PenLine size={12} /> 带入草稿台
                        </button>
                      </div>
                    </div>
                    <p className="qs-digest-verdict">{digest.oneLineVerdict}</p>
                    <div className="qs-digest-cols">
                      <div>
                        <h4>高赞共识</h4>
                        <ul>{digest.consensus.map((c, i) => <li key={i}>{c}</li>)}</ul>
                      </div>
                      <div>
                        <h4>讨论盲区 / 缺口</h4>
                        <ul>{digest.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
                      </div>
                    </div>
                    <div className="qs-digest-questions">
                      <h4>可直接带走的 3 个反方追问（点一下即开聊）</h4>
                      <div className="qs-kw-cloud">
                        {digest.counterQuestions.map((q, i) => (
                          <button
                            key={i}
                            type="button"
                            className="qs-kw-pill"
                            onClick={() => onQuickChat(`围绕「${digest.query}」，请帮刘看山从这个反方问题切入展开：\n${q}`)}
                          >
                            <MessageCircle size={11} />
                            <span>{q}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {result.zhihu.error && (
                  <p className="muted" style={{ fontSize: '0.82rem' }}>
                    知乎实时查询提示：{result.zhihu.error}
                    {result.zhihu.source === 'cache' ? '（已自动命中上次本地缓存快照）' : ''}
                  </p>
                )}

                {result.zhihu.items.length === 0 ? (
                  <div className="qs-empty-box">
                    <p className="muted">知乎暂无直接命中或当前处于离线状态。</p>
                    <button
                      type="button"
                      className="button ghost sm"
                      onClick={() =>
                        void api.openExternalUrl(`https://www.zhihu.com/search?type=content&q=${encodeURIComponent(result.query)}`)}
                    >
                      <ExternalLink size={13} /> 在浏览器打开知乎搜索
                    </button>
                  </div>
                ) : (
                  <div className="qs-zhihu-list">
                    {result.zhihu.items.map((hit, idx) => (
                      <article key={`${hit.contentId || idx}-${hit.title}`} className="qs-zhihu-item">
                        <div className="qs-zhihu-head">
                          <button
                            type="button"
                            className="qs-zhihu-link"
                            onClick={() => hit.url && void api.openExternalUrl(hit.url)}
                            title="在浏览器打开知乎原文"
                          >
                            <strong>{hit.title}</strong>
                            <ExternalLink size={13} />
                          </button>
                          <div className="qs-zhihu-meta tnum">
                            <span>{hit.author}</span>
                            <span>{hit.votes} 赞</span>
                            <span>{hit.comments} 评</span>
                          </div>
                        </div>
                        {hit.excerpt && <p className="qs-zhihu-excerpt">{hit.excerpt}</p>}
                        {hit.topComments.length > 0 && (
                          <p className="qs-zhihu-comment">热评：{hit.topComments[0]}</p>
                        )}
                        <div className="qs-item-actions">
                          {hit.url && (
                            <button
                              type="button"
                              className="button text-button"
                              onClick={() => void api.openExternalUrl(hit.url)}
                            >
                              <ExternalLink size={12} /> 原文
                            </button>
                          )}
                          <button
                            type="button"
                            className="button text-button"
                            onClick={() => sendZhihuHitToDraft(hit)}
                          >
                            <PenLine size={12} /> 塞进草稿素材
                          </button>
                          <button
                            type="button"
                            className="button text-button"
                            onClick={() =>
                              onQuickChat(`结合这条知乎高赞「${hit.title}」（${hit.excerpt.slice(0, 120)}），给刘看山一个不一样的反方切口`)}
                          >
                            <MessageCircle size={12} /> 聊这个切口
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              {/* 第二位：本地全库秒搜命中（含外部挂载笔记目录） */}
              <section
                className={`card stack qs-result-card${result.primaryMode === 'local' ? ' primary-focus' : ''}`}
                aria-labelledby="qs-local-title"
              >
                <div className="section-header">
                  <div className="qs-section-title-group">
                    <span className="qs-rank-badge secondary">第二位</span>
                    <h2 id="qs-local-title">本地全库 + 挂载笔记命中</h2>
                    <span className="tag tnum">{result.local.items.length} 条</span>
                  </div>
                </div>

                <div className="qs-filter-chips" role="tablist" aria-label="本地来源筛选">
                  <button
                    type="button"
                    className={`qs-chip${localFilter === 'all' ? ' active' : ''}`}
                    onClick={() => setLocalFilter('all')}
                  >
                    全部 ({result.local.items.length})
                  </button>
                  {(Object.keys(LOCAL_SOURCE_LABELS) as LocalSearchSource[]).map((src) => (
                    <button
                      key={src}
                      type="button"
                      className={`qs-chip${localFilter === src ? ' active' : ''}`}
                      onClick={() => setLocalFilter(src)}
                    >
                      {LOCAL_SOURCE_LABELS[src]} ({result.local.counts[src] ?? 0})
                    </button>
                  ))}
                </div>

                {filteredLocalHits.length === 0 ? (
                  <p className="muted" style={{ fontSize: '0.84rem' }}>
                    本地记忆、草稿、日记、持仓和已挂载笔记目录里还没有命中「{result.query}」。
                  </p>
                ) : (
                  <div className="qs-local-list">
                    {filteredLocalHits.map((hit) => (
                      <article key={hit.id} className="qs-local-item">
                        <div className="qs-local-head">
                          <span className={hit.source === 'vault' ? 'tag accent' : 'tag'}>
                            {LOCAL_SOURCE_LABELS[hit.source]}
                          </span>
                          <strong>{hit.title}</strong>
                          {hit.meta && <span className="muted" style={{ fontSize: '0.75rem' }}>{hit.meta}</span>}
                        </div>
                        <p className="qs-local-snippet">{hit.snippet}</p>
                        <div className="qs-local-foot">
                          <time className="muted tnum">{hit.ts ? timeFmt.format(hit.ts) : ''}</time>
                          <div className="qs-item-actions">
                            <button
                              type="button"
                              className="button text-button"
                              onClick={() => sendLocalHitToDraft(hit)}
                            >
                              <PenLine size={12} /> 塞进草稿素材
                            </button>
                            {hit.source === 'vault' && hit.filePath && (
                              <button
                                type="button"
                                className="button text-button"
                                onClick={() => void api.openVaultFile(hit.filePath!, hit.lineNumber)}
                              >
                                <FileCode2 size={12} /> 跳编辑器打开{hit.lineNumber ? ` (L${hit.lineNumber})` : ''}
                              </button>
                            )}
                            {hit.source === 'memory' && (
                              <button type="button" className="button text-button" onClick={() => onNavigate('memory')}>
                                去共同记忆
                              </button>
                            )}
                            {hit.source === 'draft' && (
                              <button type="button" className="button text-button" onClick={() => onNavigate('draft')}>
                                去草稿台
                              </button>
                            )}
                            {hit.source === 'stock' && (
                              <button type="button" className="button text-button" onClick={() => onNavigate('stock')}>
                                去持仓复盘
                              </button>
                            )}
                            {hit.source === 'clip' && (
                              <button
                                type="button"
                                className="button text-button"
                                onClick={() => {
                                  const q = hit.title.replace(/…$/, '');
                                  setQuery(q);
                                  void runSearch(q, 'zhihu');
                                }}
                              >
                                复搜知乎
                              </button>
                            )}
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        {/* 右栏：#1 后台囤料篮 + 高频词 + 轨迹流 + #3 笔记目录挂载与设置 */}
        <aside className="qs-side-col stack">
          {/* #1 后台静默囤料篮 */}
          <section className="card stack" aria-labelledby="qs-basket-heading">
            <div className="section-header">
              <h2 id="qs-basket-heading"><Inbox size={15} /> 后台静默囤料篮</h2>
              <div className="qs-inline-actions">
                {basket.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="button primary sm"
                      onClick={() => void flushBasketToDraft()}
                    >
                      <PenLine size={12} /> 全部进草稿 ({basket.length})
                    </button>
                    <button
                      type="button"
                      className="button ghost sm"
                      title="清空囤料篮"
                      onClick={() => void api.clearBasket().then(() => refreshSnapshot())}
                    >
                      清空
                    </button>
                  </>
                )}
              </div>
            </div>
            {basket.length === 0 ? (
              <p className="muted" style={{ fontSize: '0.8rem' }}>
                右键选「囤进素材篮」可不切窗口攒素材并后台预查知乎，刷完资料回来一键送草稿台。
              </p>
            ) : (
              <div className="qs-basket-list">
                {basket.slice(0, 12).map((item) => (
                  <article key={item.id} className="qs-basket-row">
                    <div className="qs-basket-top">
                      <button
                        type="button"
                        className="qs-record-query"
                        onClick={() => {
                          setQuery(item.query);
                          void runSearch(item.query, 'zhihu');
                        }}
                      >
                        {item.query}
                      </button>
                      <button
                        type="button"
                        className="button text-button danger"
                        aria-label="移出囤料篮"
                        onClick={() => void api.removeBasketItem(item.id).then(() => refreshSnapshot())}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    <div className="qs-record-meta">
                      <span className={item.zhihuStatus === 'ready' ? 'tag accent' : 'tag'}>
                        {item.zhihuStatus === 'ready'
                          ? `已附 ${item.zhihuSnapshot.length} 条知乎佐证`
                          : item.zhihuStatus === 'pending'
                            ? '后台搜知乎中…'
                            : '离线暂存'}
                      </span>
                      <span className="qs-app-tag">{formatAppName(item.sourceApp)}</span>
                      {item.tags.map((t) => <span key={t} className="qs-app-tag">#{t}</span>)}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* 高频词快捷栏 */}
          <section className="card stack" aria-labelledby="qs-top-heading">
            <div className="section-header">
              <h2 id="qs-top-heading"><Flame size={15} /> 高频与置顶划词</h2>
              <span className="muted tnum" style={{ fontSize: '0.75rem' }}>
                {snapshot?.topKeywords.length ?? 0} 个
              </span>
            </div>
            {!snapshot?.topKeywords.length ? (
              <p className="muted" style={{ fontSize: '0.82rem' }}>还没有划词记录，划一次词或搜一次就会自动聚合到这里。</p>
            ) : (
              <div className="qs-kw-cloud">
                {snapshot.topKeywords.map((kw) => (
                  <button
                    key={kw.normalizedQuery}
                    type="button"
                    className={`qs-kw-pill${kw.pinned ? ' pinned' : ''}`}
                    title={`出现 ${kw.count} 次 · 来源：${kw.sourceApps.map(formatAppName).join(' / ') || '全局'}`}
                    onClick={() => {
                      setQuery(kw.displayQuery);
                      void runSearch(kw.displayQuery, 'zhihu');
                    }}
                  >
                    {kw.pinned && <Pin size={11} />}
                    <span>{kw.displayQuery.length > 16 ? `${kw.displayQuery.slice(0, 16)}…` : kw.displayQuery}</span>
                    <em className="tnum">{kw.count}</em>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* 完整划词轨迹记录流 */}
          <section className="card stack" aria-labelledby="qs-history-heading">
            <div className="section-header">
              <h2 id="qs-history-heading"><FolderSearch size={15} /> 划词记录流</h2>
              <button
                type="button"
                className={`qs-chip${pinnedOnly ? ' active' : ''}`}
                onClick={() => setPinnedOnly((v) => !v)}
              >
                <Pin size={11} /> 仅看收藏
              </button>
            </div>

            <div className="qs-history-filters">
              <input
                value={historyQuery}
                placeholder="筛选历史词条、备注或来源软件…"
                onChange={(e) => setHistoryQuery(e.target.value)}
              />
              <select
                aria-label="按动作筛选"
                value={historyAction}
                onChange={(e) => setHistoryAction(e.target.value as 'all' | SelectionActionKind)}
              >
                <option value="all">全部动作</option>
                {(Object.keys(ACTION_LABELS) as SelectionActionKind[]).map((k) => (
                  <option key={k} value={k}>{ACTION_LABELS[k]}</option>
                ))}
              </select>
            </div>

            {selectedIds.length > 0 && (
              <div className="qs-batch-bar">
                <span>已勾选 <strong className="tnum">{selectedIds.length}</strong> 条摘录</span>
                <div className="qs-inline-actions">
                  <button type="button" className="button primary sm" onClick={mergeSelectedClipsToDraft}>
                    <PenLine size={12} /> 合并进草稿台
                  </button>
                  <button type="button" className="button ghost sm" onClick={() => setSelectedIds([])}>
                    取消
                  </button>
                </div>
              </div>
            )}

            <div className="qs-record-list">
              {!snapshot?.records.length ? (
                <p className="muted" style={{ fontSize: '0.82rem' }}>暂无符合条件的划词记录。</p>
              ) : (
                snapshot.records.map((rec) => {
                  const checked = selectedIds.includes(rec.id);
                  return (
                    <article key={rec.id} className={`qs-record-row${rec.pinned ? ' pinned' : ''}`}>
                      <div className="qs-record-top">
                        <label className="qs-check-wrap">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedIds((prev) =>
                                checked ? prev.filter((id) => id !== rec.id) : [...prev, rec.id])}
                          />
                          <button
                            type="button"
                            className="qs-record-query"
                            onClick={() => {
                              setQuery(rec.query);
                              void runSearch(rec.query, 'zhihu');
                            }}
                          >
                            {rec.query}
                          </button>
                        </label>
                      </div>

                      <div className="qs-record-meta">
                        <span className="tag">{ACTION_LABELS[rec.action]}</span>
                        <span className="qs-app-tag">{formatAppName(rec.sourceApp)}</span>
                        {(rec.zhihuHits > 0 || rec.localHits > 0) && (
                          <span className="muted tnum">知乎 {rec.zhihuHits} · 本地 {rec.localHits}</span>
                        )}
                        <time className="muted tnum">{timeFmt.format(rec.createdAt)}</time>
                      </div>

                      {editingNoteId === rec.id ? (
                        <form
                          className="qs-note-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void saveNote(rec.id);
                          }}
                        >
                          <input
                            value={noteDraft}
                            placeholder="补一句笔记或标签…"
                            autoFocus
                            onChange={(e) => setNoteDraft(e.target.value)}
                          />
                          <button type="submit" className="button primary sm">保存</button>
                          <button type="button" className="button ghost sm" onClick={() => setEditingNoteId(null)}>取消</button>
                        </form>
                      ) : (
                        rec.note && <p className="qs-record-note">{rec.note}</p>
                      )}

                      <div className="qs-record-actions">
                        <button
                          type="button"
                          className="button text-button"
                          onClick={() => {
                            setQuery(rec.query);
                            void runSearch(rec.query, 'zhihu');
                          }}
                        >
                          知乎复搜
                        </button>
                        <button
                          type="button"
                          className="button text-button"
                          onClick={() => {
                            setEditingNoteId(rec.id);
                            setNoteDraft(rec.note);
                          }}
                        >
                          {rec.note ? '改备注' : '加备注'}
                        </button>
                        <button
                          type="button"
                          className="button text-button"
                          onClick={() => void togglePin(rec)}
                        >
                          {rec.pinned ? '取消收藏' : '收藏'}
                        </button>
                        <button
                          type="button"
                          className="button text-button danger"
                          aria-label="删除记录"
                          onClick={() => void removeRecord(rec.id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </section>

          {/* #3 本地外部笔记/代码目录挂载（FTS5 增量索引） */}
          {snapshot && (
            <section className="card stack" aria-labelledby="qs-vault-heading">
              <div className="section-header">
                <h2 id="qs-vault-heading"><FolderOpen size={15} /> 本地笔记目录挂载</h2>
                <button
                  type="button"
                  className="button ghost sm"
                  disabled={reindexingVault || !snapshot.settings.vaultDirs.length}
                  onClick={() => void reindexVault()}
                >
                  <RefreshCw size={12} /> {reindexingVault ? '扫描中…' : '增量重扫'}
                </button>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: '0.78rem' }}>
                挂载 Obsidian / Markdown 笔记或代码目录，自动建 FTS5 中文索引并监听改动；已索引 <strong className="tnum">{vault?.indexedFiles ?? 0}</strong> 个文件{vault?.watching ? '（实时监听中）' : ''}。
              </p>

              <div className="qs-vault-add">
                <input
                  value={vaultDirInput}
                  placeholder="粘贴目录绝对路径，如 D:\Notes 或 E:\Vault"
                  onChange={(e) => setVaultDirInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && vaultDirInput.trim()) {
                      e.preventDefault();
                      void addVaultDir(vaultDirInput);
                    }
                  }}
                />
                <button
                  type="button"
                  className="button ghost sm"
                  disabled={!vaultDirInput.trim() || savingSettings}
                  onClick={() => void addVaultDir(vaultDirInput)}
                >
                  添加
                </button>
                {isElectron() && (
                  <button
                    type="button"
                    className="button primary sm"
                    disabled={savingSettings}
                    onClick={() => void pickVaultFolder()}
                  >
                    <FolderPlus size={12} /> 选择目录
                  </button>
                )}
              </div>

              {snapshot.settings.vaultDirs.length > 0 && (
                <ul className="qs-vault-dir-list">
                  {snapshot.settings.vaultDirs.map((dir) => (
                    <li key={dir} className="qs-vault-dir-item">
                      <code title={dir}>{dir}</code>
                      <button
                        type="button"
                        className="button text-button danger"
                        aria-label={`移除目录 ${dir}`}
                        onClick={() => void removeVaultDir(dir)}
                      >
                        移除
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* 划词触发与护栏设置 */}
          {snapshot && (
            <details className="card qs-settings-card">
              <summary className="qs-settings-summary">
                <span><Settings2 size={14} /> 划词触发、热键与隐私护栏设置</span>
              </summary>
              <div className="stack" style={{ marginTop: 12 }}>
                <label className="qs-switch-row">
                  <input
                    type="checkbox"
                    checked={snapshot.settings.enabled}
                    disabled={savingSettings}
                    onChange={(e) => void updateSetting({ enabled: e.target.checked })}
                  />
                  <span>启用全局划词快搜与快捷键</span>
                </label>
                <label className="qs-switch-row">
                  <input
                    type="checkbox"
                    checked={snapshot.settings.autoFloatTrigger}
                    disabled={savingSettings || !snapshot.settings.enabled}
                    onChange={(e) => void updateSetting({ autoFloatTrigger: e.target.checked })}
                  />
                  <span>划词松手自动弹出光标旁浮条（UIA 零剪贴板污染）</span>
                </label>
                <label className="qs-switch-row">
                  <input
                    type="checkbox"
                    checked={snapshot.settings.respectFocusQuiet}
                    disabled={savingSettings}
                    onChange={(e) => void updateSetting({ respectFocusQuiet: e.target.checked })}
                  />
                  <span>全屏 / 开会 / 勿扰时自动静默不弹浮条</span>
                </label>

                <label className="field">
                  <span>全局划词右键菜单快捷键</span>
                  <input
                    value={hotkeyInput}
                    placeholder="例如 Alt+Q"
                    onChange={(e) => setHotkeyInput(e.target.value)}
                  />
                </label>

                <label className="field">
                  <span>全局 1 行极速闪念框快捷键</span>
                  <input
                    value={captureHotkeyInput}
                    placeholder="例如 Alt+N"
                    onChange={(e) => setCaptureHotkeyInput(e.target.value)}
                  />
                </label>

                <label className="field">
                  <span>不弹浮条的排除进程（逗号分隔）</span>
                  <input
                    value={excludedInput}
                    placeholder="keepass.exe, 1password.exe, mstsc.exe"
                    onChange={(e) => setExcludedInput(e.target.value)}
                  />
                </label>

                <div className="qs-inline-actions" style={{ justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="button primary sm"
                    disabled={savingSettings}
                    onClick={() =>
                      void updateSetting({
                        hotkey: hotkeyInput.trim() || 'Alt+Q',
                        captureHotkey: captureHotkeyInput.trim() || 'Alt+N',
                        excludedApps: excludedInput
                          .split(/[,，\s]+/)
                          .map((s) => s.trim().toLowerCase())
                          .filter(Boolean),
                      })}
                  >
                    保存触发设置
                  </button>
                  <button
                    type="button"
                    className="button ghost sm"
                    onClick={() => {
                      if (window.confirm('确认清空所有划词快搜记录？共同记忆、草稿与囤料篮不受影响。')) {
                        void api.clearSelectionRecords().then(() => refreshSnapshot());
                      }
                    }}
                  >
                    清空历史轨迹
                  </button>
                </div>
              </div>
            </details>
          )}
        </aside>
      </div>
    </section>
  );
}
