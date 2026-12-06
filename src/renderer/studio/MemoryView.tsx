import { useEffect, useRef, useState } from 'react';
import { BookOpen, CalendarClock, Download, Fish, NotebookPen, Pin, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import type {
  DiaryComicDTO,
  DiaryComicLayout,
  DiaryDTO,
  DiaryScheduleEventDTO,
  FeedLogDTO,
  MemoryDTO,
  MemoryKind,
  TimePeriodLabel,
} from '../../shared/apiTypes';
import { api, assetUrl, downloadStitchedComicImages, errorMessage, publishPetUpdate } from '../lib/api';

const TIME_PERIOD_OPTIONS: readonly TimePeriodLabel[] = ['清晨', '上午', '中午', '下午', '傍晚', '晚上', '深夜'];
const TIME_PERIOD_ORDER: Record<TimePeriodLabel, number> = {
  清晨: 0, 上午: 1, 中午: 2, 下午: 3, 傍晚: 4, 晚上: 5, 深夜: 6,
};
const comicLayoutOptions: ReadonlyArray<{ id: DiaryComicLayout; short: string; label: string }> = [
  { id: 'auto', short: '自动', label: '按日程自适应' },
  { id: 'four-panel', short: '2×2', label: '2×2 四格漫画' },
  { id: 'six-panel', short: '2×3', label: '2×3 六格漫画' },
  { id: 'eight-panel', short: '2×4', label: '2×4 八格长漫' },
  { id: 'single-panel', short: '单格', label: '单格漫画' },
];
function describeComicStyle(comic: DiaryComicDTO): string {
  const count = comic.panelItems?.length ?? comic.panels.length;
  const rows = comic.rows ?? (comic.style === 'six-panel' ? 3 : comic.style === 'eight-panel' ? 4 : comic.style === 'single-panel' ? 1 : 2);
  const cols = comic.cols ?? (comic.style === 'single-panel' ? 1 : 2);
  const pages = comic.pages?.length ?? 1;
  if (comic.style === 'single-panel') return '单格漫画';
  return `${cols}×${rows} · ${count}格${pages > 1 ? `（${pages}页拼接）` : ''}`;
}
function comicPageUrls(comic: DiaryComicDTO): string[] {
  if (comic.pages?.length) return comic.pages.map((p) => p.imageUrl);
  return comic.imageUrl ? [comic.imageUrl] : [];
}
function previewAutoGridLabel(count: number): string {
  if (count <= 4) return '自动 → 2×2 四格';
  if (count <= 6) return '自动 → 2×3 六格';
  if (count <= 8) return '自动 → 2×4 八格（2页无缝拼）';
  if (count <= 10) return '自动 → 2×5 十格（2页无缝拼）';
  if (count <= 12) return '自动 → 2×6 十二格（2页无缝拼）';
  return `自动 → 2×${Math.ceil(count / 2)} 多页连载`;
}

const kinds: Record<MemoryKind, string> = {
  fact: '事实', event: '事件', promise: '承诺', boundary: '边界', preference: '偏好',
};
const moodLabels: Record<string, string> = {
  idle: '安静待机',
  reading: '翻阅评论',
  writing: '埋头起草',
  thinking: '琢磨复盘',
  celebrating: '舒心雀跃',
  eat: '吃鱼满足',
  sleeping: '夜深打盹',
};
const foods = [
  { name: '新鲜北冰洋鳕鱼', img: 'foods/arctic-cod.png' },
  { name: '冰镇小银鱼', img: 'foods/ice-minnow.png' },
  { name: '热牛奶', img: 'foods/warm-milk.png' },
];
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const emptyEntry = { kind: 'event' as MemoryKind, subject: '', content: '', due: '' };

function eventDate(memory: MemoryDTO) {
  const happenedAt = memory.happenedAt ? Date.parse(memory.happenedAt) : NaN;
  return Number.isNaN(happenedAt) ? memory.createdAt : happenedAt;
}

export function MemoryView() {
  const [memories, setMemories] = useState<MemoryDTO[]>([]);
  const [notes, setNotes] = useState<MemoryDTO[]>([]);
  const [promises, setPromises] = useState<MemoryDTO[]>([]);
  const [diary, setDiary] = useState<DiaryDTO[]>([]);
  const [feeds, setFeeds] = useState<FeedLogDTO[]>([]);
  const [schedule, setSchedule] = useState<DiaryScheduleEventDTO[]>([]);
  const [scheduleDraft, setScheduleDraft] = useState<{ period: TimePeriodLabel; text: string }>({ period: '下午', text: '' });
  const [scheduleDirty, setScheduleDirty] = useState(false);
  const [comicLayout, setComicLayout] = useState<DiaryComicLayout>('auto');
  const [paintingDate, setPaintingDate] = useState<string | null>(null);
  const [comicLightbox, setComicLightbox] = useState<DiaryDTO | null>(null);
  const [filter, setFilter] = useState<MemoryKind | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [entry, setEntry] = useState(emptyEntry);
  const [editing, setEditing] = useState<{ id: number; subject: string; content: string }>();
  const [deleting, setDeleting] = useState<{ id: number; boundary: boolean }>();
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const busy = useRef(false);
  const clearDialog = useRef<HTMLDialogElement>(null);

  async function run(label: string, action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    setError('');
    setNotice('');
    try { await action(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { busy.current = false; setPending(''); }
  }

  async function refreshMemories() {
    const [memoryResult, noteResult, promiseResult] = await Promise.allSettled([
      api.listMemories(), api.listPaperNotes(), api.listDuePromises(),
    ]);
    if (memoryResult.status === 'fulfilled') setMemories(memoryResult.value);
    if (noteResult.status === 'fulfilled') setNotes(noteResult.value);
    if (promiseResult.status === 'fulfilled') setPromises(promiseResult.value);
    const errors = [memoryResult, noteResult, promiseResult].flatMap((result) =>
      result.status === 'rejected' ? [errorMessage(result.reason)] : []);
    if (errors.length) throw new Error([...new Set(errors)].join(' · '));
  }

  async function load() {
    await run('正在读取共同记忆…', async () => {
      const results = await Promise.allSettled([
        refreshMemories(),
        api.listDiary().then(setDiary),
        api.listFeeds().then(setFeeds),
        api.getDailySchedule().then((items) => {
          setSchedule(items);
          setScheduleDirty(false);
        }),
      ]);
      const errors = results.flatMap((result) => result.status === 'rejected' ? [errorMessage(result.reason)] : []);
      if (errors.length) throw new Error([...new Set(errors)].join(' · '));
    });
  }

  useEffect(() => {
    void load();
    const off = api.onAppEvent((ev) => {
      if (ev === 'diary:updated') {
        void api.listDiary().then(setDiary).catch(() => {});
      } else if (ev === 'memory:updated') {
        void refreshMemories().catch(() => {});
      } else if (ev === 'feed:done') {
        void api.listFeeds().then(setFeeds).catch(() => {});
        void refreshMemories().catch(() => {});
      }
    });
    return () => off();
  }, []);

  function addScheduleItem() {
    const text = scheduleDraft.text.trim();
    if (!text) return;
    const nextItem: DiaryScheduleEventDTO = {
      id: `manual-${Date.now()}`,
      period: scheduleDraft.period,
      text,
      source: 'manual',
    };
    setSchedule((prev) =>
      [...prev, nextItem].sort((a, b) => TIME_PERIOD_ORDER[a.period] - TIME_PERIOD_ORDER[b.period]),
    );
    setScheduleDraft((cur) => ({ ...cur, text: '' }));
    setScheduleDirty(true);
  }

  function removeScheduleItem(id: string) {
    setSchedule((prev) => prev.filter((item) => item.id !== id));
    setScheduleDirty(true);
  }

  function refreshTodaySchedule() {
    void api.getDailySchedule().then((items) => {
      setSchedule(items);
      setScheduleDirty(false);
      setNotice(`已同步今日 ${items.length} 条日程时间线。`);
    }).catch((cause) => setError(errorMessage(cause)));
  }

  function feed(food: string) {
    void run('正在给刘看山递吃的…', async () => {
      const log = await api.feedPet(food);
      publishPetUpdate({ state: 'eat', reply: log.reply });
      setFeeds((current) => [log, ...current.filter((item) => item.id !== log.id)]);
      setNotice(log.reply);
      await refreshMemories();
    });
  }

  function writeDiary() {
    void run('刘看山正在写日记…', async () => {
      const next = await api.generateTodayDiary();
      setDiary((current) => [next, ...current.filter((item) => item.date !== next.date)]);
      setNotice('今天的一行已记下。');
    });
  }

  function paintDiaryComic(targetDate?: string, opts: { append?: boolean } = {}) {
    const layoutMeta = comicLayoutOptions.find((o) => o.id === comicLayout) ?? comicLayoutOptions[0];
    const label = opts.append
      ? `正在为 ${targetDate ?? '今天'} 追加续画新日程…`
      : targetDate
        ? `正在为 ${targetDate} 绘制${layoutMeta.label}…`
        : `正在绘制今日${layoutMeta.label}…`;
    setPaintingDate(targetDate ?? '__today__');
    void run(label, async () => {
      try {
        const useManualTimeline = !targetDate && (scheduleDirty || schedule.length > 0);
        const next = await api.generateDiaryComic({
          date: targetDate,
          layout: opts.append ? 'auto' : comicLayout,
          append: Boolean(opts.append),
          ...(useManualTimeline
            ? { scheduleEvents: schedule.map(({ period, text }) => ({ period, text })) }
            : {}),
        });
        setDiary((current) => [next, ...current.filter((item) => item.date !== next.date)]);
        setNotice(
          next.comic?.source === 'seedream'
            ? `${next.date} 的${describeComicStyle(next.comic)}已绘制完成。`
            : `${next.date} 的离线水墨漫画已生成（配置方舟 Key 可启用 Seedream 彩漫）。`,
        );
      } finally {
        setPaintingDate(null);
      }
    });
  }

  function saveComicImage(item: DiaryDTO) {
    if (!item.comic) return;
    const urls = comicPageUrls(item.comic);
    const ext = urls.length > 1 ? '.png' : (item.comic.imageFile.match(/\.[a-z0-9]+$/i)?.[0] ?? '.jpg');
    void downloadStitchedComicImages(urls, `kanshan-diary-comic-${item.date}${ext}`).catch((cause) => {
      setError(errorMessage(cause));
    });
  }

  function add() {
    if (!entry.subject.trim() || !entry.content.trim()) return;
    void run('正在记下这件事…', async () => {
      const dueAt = entry.kind === 'promise' && entry.due ? new Date(entry.due).getTime() : undefined;
      if (dueAt !== undefined && !Number.isFinite(dueAt)) throw new Error('请选择有效的截止时间。');
      const next = await api.addMemory({ kind: entry.kind, subject: entry.subject.trim(), content: entry.content.trim(), dueAt });
      setMemories((current) => [next, ...current.filter((item) => item.id !== next.id)]);
      setEntry(emptyEntry);
      setNotice('已记下。');
      await refreshMemories();
    });
  }

  function update(id: number, patch: Parameters<typeof api.updateMemory>[1]) {
    void run('正在更新记忆…', async () => {
      const next = await api.updateMemory(id, patch);
      if (!next) {
        await refreshMemories();
        throw new Error('找不到这条记忆。');
      }
      setMemories((current) => current.map((item) => item.id === id ? next : item));
      if ('content' in patch) setEditing(undefined);
      await refreshMemories();
    });
  }

  function remove() {
    if (!deleting) return;
    void run('正在删除这条记忆…', async () => {
      if (!await api.removeMemory(deleting.id, deleting.boundary)) {
        await refreshMemories();
        throw new Error('找不到这条记忆。');
      }
      setMemories((current) => current.filter((item) => item.id !== deleting.id));
      setDeleting(undefined);
      setNotice(deleting.boundary ? '记忆已删除。刘看山记下了以后别提。' : '记忆已删除。');
      await refreshMemories();
    });
  }

  function clear() {
    clearDialog.current?.close();
    void run('正在清空共同记忆…', async () => {
      await api.clearMemories();
      setMemories([]);
      setNotes([]);
      setPromises([]);
      setEditing(undefined);
      setDeleting(undefined);
      setNotice('已清空共同记忆。');
      await refreshMemories();
    });
  }

  const needle = searchQuery.trim().toLowerCase();
  const visible = memories
    .filter((item) => (filter === 'all' || item.kind === filter) && (!needle || item.subject.toLowerCase().includes(needle) || item.content.toLowerCase().includes(needle)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  const sortedNotes = [...notes].sort((a, b) => eventDate(b) - eventDate(a));
  const sortedPromises = [...promises].filter((item) => item.status === 'active')
    .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity));
  const sortedDiary = [...diary].sort((a, b) => b.date.localeCompare(a.date));
  const recentFeeds = [...feeds].sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
  const disabled = Boolean(pending);

  return <section className="page-view" aria-labelledby="memory-heading">
    <header className="page-header">
      <div><h1 id="memory-heading">共同记忆</h1><p>翻翻一起留下的纸条、承诺和每日一行。</p></div>
      <button className="button ghost" disabled={disabled} onClick={() => void load()}>刷新</button>
    </header>
    {pending && <p className="feedback" role="status">{pending}</p>}
    {error && <p className="feedback error" role="alert">{error}</p>}
    {notice && <p className="feedback" role="status">{notice}</p>}
    <div className="memory-layout">
      <section className="card stack">
        <h2><Fish />喂饭仪式</h2>
        <div className="food-grid">{foods.map(({ name, img }) => <button type="button" className="food-card" key={name}
          disabled={disabled} onClick={() => feed(name)}>
          <div className="food-thumb"><img src={assetUrl(img)} alt={name} /></div>
          <span>{name}</span>
        </button>)}</div>
        <h3>最近喂过的</h3>
        {!recentFeeds.length && <p className="muted">这里还没有喂饭记录。</p>}
        <ul className="ruled-list">{recentFeeds.map((item) => <li key={item.id}>
          <div className="section-header"><strong>{item.food}</strong><time dateTime={new Date(item.createdAt).toISOString()}>{dateTime.format(item.createdAt)}</time></div>
          <p>{item.reply}</p>
        </li>)}</ul>
      </section>
      <section className="card stack">
        <div className="section-header">
          <h2><BookOpen />它的日记与漫画</h2>
          <div className="inline" style={{ flexWrap: 'wrap' }}>
            <div className="segmented" aria-label="选择漫画版式">
              {comicLayoutOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.label}
                  aria-pressed={comicLayout === opt.id}
                  disabled={disabled}
                  onClick={() => setComicLayout(opt.id)}
                >{opt.short}</button>
              ))}
            </div>
            <button className="button ghost" disabled={disabled} onClick={writeDiary}>记下今天的一行</button>
            <button
              className="button primary"
              disabled={disabled}
              onClick={() => paintDiaryComic()}
            >
              <Sparkles />{paintingDate === '__today__' ? '绘制中…' : '按日程画今日漫画'}
            </button>
          </div>
        </div>
        <div className="diary-schedule-box">
          <div className="section-header">
            <span className="diary-schedule-title">
              <CalendarClock size={14} /> 今日日程时间线（{schedule.length} 条 · {comicLayout === 'auto' ? previewAutoGridLabel(schedule.length) : (comicLayoutOptions.find((o) => o.id === comicLayout)?.label ?? '')}）
            </span>
            <button type="button" className="button ghost diary-comic-btn" disabled={disabled} onClick={refreshTodaySchedule}>
              <RefreshCw />同步今日轨迹
            </button>
          </div>
          {schedule.length > 0 ? (
            <ul className="diary-schedule-list">
              {schedule.map((ev) => (
                <li key={ev.id} className="diary-schedule-item">
                  <span className="diary-panel-num">{ev.period}</span>
                  <span>{ev.text}</span>
                  <button
                    type="button"
                    className="diary-schedule-del"
                    aria-label={`移除日程 ${ev.text}`}
                    disabled={disabled}
                    onClick={() => removeScheduleItem(ev.id)}
                  ><X size={12} /></button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
              系统会自动汇总今日的对话、承诺、划词、草稿与喂饭；也可以在下方手动补充线下日程。
            </p>
          )}
          <form
            className="diary-schedule-form"
            onSubmit={(event) => {
              event.preventDefault();
              addScheduleItem();
            }}
          >
            <select
              aria-label="日程时段"
              value={scheduleDraft.period}
              disabled={disabled}
              onChange={(event) => setScheduleDraft((cur) => ({ ...cur, period: event.target.value as TimePeriodLabel }))}
            >
              {TIME_PERIOD_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <input
              className="input"
              aria-label="补充今日日程"
              placeholder="补充一条日程（如：咖啡馆看书、傍晚跑步…）"
              value={scheduleDraft.text}
              disabled={disabled}
              onChange={(event) => setScheduleDraft((cur) => ({ ...cur, text: event.target.value }))}
            />
            <button type="submit" className="button ghost" disabled={disabled || !scheduleDraft.text.trim()}>
              <Plus />加入
            </button>
          </form>
        </div>
        {!sortedDiary.length && <p className="muted">刘看山还没留下日记，点右上角可以直接写下今天并画成漫画。</p>}
        <ul className="ruled-list">{sortedDiary.map((item) => {
          const pages = item.comic ? comicPageUrls(item.comic) : [];
          const isGrid = item.comic ? item.comic.style !== 'single-panel' : false;
          return <li key={item.id} className="diary-item">
            <div className="section-header">
              <div className="inline">
                <time dateTime={item.date}>{item.date}</time>
                <span className="tag">{moodLabels[item.mood] ?? item.mood}</span>
              </div>
              <div className="inline">
                {item.comic && (
                  <button
                    type="button"
                    className="button ghost diary-comic-btn"
                    disabled={disabled}
                    title="保留已画好的格子，在后面无缝追加新日程"
                    onClick={() => paintDiaryComic(item.date, { append: true })}
                  >
                    <Plus />追加后续格
                  </button>
                )}
                <button
                  type="button"
                  className="button ghost diary-comic-btn"
                  disabled={disabled}
                  onClick={() => paintDiaryComic(item.date)}
                >
                  {item.comic ? <RefreshCw /> : <Sparkles />}
                  {paintingDate === item.date
                    ? '绘制中…'
                    : item.comic
                      ? '重画漫画'
                      : '画成漫画'}
                </button>
              </div>
            </div>
            <p className="diary-line">{item.content}</p>
            {item.comic && <div className="diary-comic-card">
              <button
                type="button"
                className="diary-comic-frame"
                aria-label={`放大查看 ${item.date} 的漫画日记`}
                onClick={() => setComicLightbox(item)}
              >
                <div className="diary-comic-pages">
                  {pages.map((src, pageIdx) => (
                    <img
                      key={`${item.date}-p${pageIdx}`}
                      src={src}
                      crossOrigin="anonymous"
                      alt={`${item.date} 刘看山漫画日记 第 ${pageIdx + 1} 页`}
                      loading="lazy"
                    />
                  ))}
                </div>
              </button>
              {(item.comic.panelItems?.length ?? item.comic.panels.length) > 0 && (
                <ol className={'diary-comic-captions' + (isGrid ? ' grid-2' : '')}>
                  {item.comic.panelItems?.length
                    ? item.comic.panelItems.map((panel) => (
                      <li key={panel.index}>
                        <span className="diary-panel-num">{String(panel.index).padStart(2, '0')} {panel.period}</span>
                        <span>{panel.text}</span>
                      </li>
                    ))
                    : item.comic.panels.map((caption, idx) => (
                      <li key={idx}>
                        {isGrid && <span className="diary-panel-num">{String(idx + 1).padStart(2, '0')}</span>}
                        <span>{caption}</span>
                      </li>
                    ))}
                </ol>
              )}
              <div className="diary-comic-meta">
                <div className="inline">
                  <span className="tag accent">{describeComicStyle(item.comic)}</span>
                  <span className="tag">{item.comic.source === 'seedream' ? 'Seedream 彩漫' : '水墨漫画兜底'}</span>
                  {item.comic.usedReference && <span className="tag">看山角色一致</span>}
                </div>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => saveComicImage(item)}
                >
                  <Download />{pages.length > 1 ? '拼接保存长漫' : '保存漫画'}
                </button>
              </div>
            </div>}
          </li>;
        })}</ul>
      </section>
      <section className="card stack">
        <h2><NotebookPen />纸条墙</h2>
        {!sortedNotes.length && <p className="muted">一起经历的事会留在这里。</p>}
        <ol className="ruled-list">{sortedNotes.map((note) => <li key={note.id}>
          <div className="section-header"><strong>{note.subject}</strong>
            <time dateTime={new Date(eventDate(note)).toISOString()}>{dateTime.format(eventDate(note))}</time>
          </div>
          <p className="preserve-lines">{note.content}</p>
        </li>)}</ol>
      </section>
      <section className="card stack">
        <h2>DDL 承诺</h2>
        {!sortedPromises.length && <p className="muted">没有进行中的承诺。</p>}
        <ol className="ruled-list">{sortedPromises.map((promise) => <li key={promise.id}>
          <div className="section-header"><strong>{promise.subject}</strong>
            {promise.dueAt !== null && <time className={promise.dueAt < Date.now() ? 'tag warning' : 'tag'}
              dateTime={new Date(promise.dueAt).toISOString()}>{dateTime.format(promise.dueAt)}</time>}
          </div>
          <p className="preserve-lines">{promise.content}</p>
        </li>)}</ol>
        <form className="stack promise-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
          <h3>添加承诺或记忆</h3>
          <div className="pair-grid">
            <label className="field">类型<select value={entry.kind} onChange={(event) => setEntry({ ...entry, kind: event.target.value as MemoryKind })}>
              {Object.entries(kinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
            </select></label>
            <label className="field">主题<input required value={entry.subject} onChange={(event) => setEntry({ ...entry, subject: event.target.value })} /></label>
          </div>
          <label className="field">内容<textarea required rows={2} value={entry.content} onChange={(event) => setEntry({ ...entry, content: event.target.value })} /></label>
          {entry.kind === 'promise' && <label className="field">截止时间<input type="datetime-local" value={entry.due}
            onChange={(event) => setEntry({ ...entry, due: event.target.value })} /></label>}
          <button className="button primary align-start" disabled={disabled || !entry.subject.trim() || !entry.content.trim()}><Plus />记下来</button>
        </form>
      </section>
    </div>
    <section className="card stack">
      <div className="section-header"><h2>它记得什么</h2>
        <button className="button danger" disabled={disabled || !memories.length} onClick={() => clearDialog.current?.showModal()}><Trash2 />全部清空</button>
      </div>
      <div className="section-header">
        <div className="segmented" aria-label="筛选记忆类型">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部</button>
          {(Object.keys(kinds) as MemoryKind[]).map((kind) => <button type="button" aria-pressed={filter === kind}
            key={kind} onClick={() => setFilter(kind)}>{kinds[kind]}</button>)}
        </div>
        <input
          className="input"
          style={{ width: 220 }}
          aria-label="搜索记忆"
          placeholder="筛选关键词…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>
      {!visible.length && <p className="muted">这里还没有记忆。</p>}
      <ul className="ruled-list">{visible.map((item) => <li key={item.id}>
        {editing?.id === item.id ? <form className="stack" onSubmit={(event) => {
          event.preventDefault();
          update(item.id, { subject: editing.subject.trim(), content: editing.content.trim() });
        }}>
          <label className="field">主题<input required value={editing.subject} onChange={(event) => setEditing({ ...editing, subject: event.target.value })} /></label>
          <label className="field">内容<textarea required rows={3} value={editing.content} onChange={(event) => setEditing({ ...editing, content: event.target.value })} /></label>
          <div className="inline">
            <button className="button primary" disabled={disabled || !editing.subject.trim() || !editing.content.trim()}>保存</button>
            <button type="button" className="button ghost" disabled={disabled} onClick={() => setEditing(undefined)}>取消</button>
          </div>
        </form> : <>
          <div className="section-header">
            <div className="inline"><strong>{item.subject}</strong><span className="tag">{kinds[item.kind]}</span></div>
            <time dateTime={new Date(item.updatedAt).toISOString()}>{dateTime.format(item.updatedAt)}</time>
          </div>
          <p className="preserve-lines">{item.content}</p>
          <div className="inline">
            <button className="button ghost" aria-pressed={item.pinned} disabled={disabled}
              onClick={() => update(item.id, { pinned: !item.pinned })}><Pin />{item.pinned ? '已置顶' : '置顶'}</button>
            <button className="button ghost" disabled={disabled} onClick={() => {
              setDeleting(undefined);
              setEditing({ id: item.id, subject: item.subject, content: item.content });
            }}>编辑</button>
            <button className="button danger" disabled={disabled} onClick={() => setDeleting({ id: item.id, boundary: false })}>删除</button>
          </div>
        </>}
        {deleting?.id === item.id && <div className="inset-card stack">
          <label className="checkbox-field"><input type="checkbox" checked={deleting.boundary} disabled={disabled}
            onChange={(event) => setDeleting({ id: item.id, boundary: event.target.checked })} />同时记为以后别提</label>
          <div className="inline">
            <button className="button danger" disabled={disabled} onClick={remove}>确认删除</button>
            <button className="button ghost" disabled={disabled} onClick={() => setDeleting(undefined)}>取消</button>
          </div>
        </div>}
      </li>)}</ul>
    </section>
    <dialog ref={clearDialog} className="confirm-dialog" aria-labelledby="clear-memory-heading">
      <div className="stack">
        <h2 id="clear-memory-heading">清空全部共同记忆？</h2>
        <p>这会删除所有类型的共同记忆，包括承诺和「以后别提」的边界。此操作无法撤销。</p>
        <div className="inline">
          <form method="dialog"><button className="button ghost" autoFocus>取消</button></form>
          <button className="button danger" onClick={clear}>确认全部清空</button>
        </div>
      </div>
    </dialog>
    {comicLightbox?.comic && (
      <div
        className="dream-lightbox"
        role="dialog"
        aria-modal="true"
        aria-label="日记漫画大图预览"
        onClick={() => setComicLightbox(null)}
      >
        <div className="dream-lightbox-card" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="icon-button dream-lightbox-close"
            aria-label="关闭预览"
            onClick={() => setComicLightbox(null)}
          >
            <X />
          </button>
          <div className="dream-lightbox-scroll">
            {comicPageUrls(comicLightbox.comic).map((src, pageIdx) => (
              <img
                key={`lb-${pageIdx}`}
                src={src}
                crossOrigin="anonymous"
                alt={`${comicLightbox.date} 刘看山漫画日记 第 ${pageIdx + 1} 页`}
              />
            ))}
          </div>
          <div className="dream-lightbox-foot">
            <div>
              <small className="muted tnum">
                {comicLightbox.date} · {describeComicStyle(comicLightbox.comic)}
              </small>
              <p>{comicLightbox.content}</p>
              {(comicLightbox.comic.panelItems?.length ?? comicLightbox.comic.panels.length) > 0 && (
                <ol className={'diary-comic-captions' + (comicLightbox.comic.style !== 'single-panel' ? ' grid-2' : '')}>
                  {comicLightbox.comic.panelItems?.length
                    ? comicLightbox.comic.panelItems.map((panel) => (
                      <li key={panel.index}>
                        <span className="diary-panel-num">{String(panel.index).padStart(2, '0')} {panel.period}</span>
                        <span>{panel.text}</span>
                      </li>
                    ))
                    : comicLightbox.comic.panels.map((caption, idx) => (
                      <li key={idx}>
                        {comicLightbox.comic?.style !== 'single-panel' && <span className="diary-panel-num">{String(idx + 1).padStart(2, '0')}</span>}
                        <span>{caption}</span>
                      </li>
                    ))}
                </ol>
              )}
            </div>
            <button
              type="button"
              className="button primary"
              style={{ flex: 'none' }}
              onClick={() => saveComicImage(comicLightbox)}
            >
              <Download />{comicPageUrls(comicLightbox.comic).length > 1 ? '拼接保存长漫' : '保存漫画'}
            </button>
          </div>
        </div>
      </div>
    )}
  </section>;
}
