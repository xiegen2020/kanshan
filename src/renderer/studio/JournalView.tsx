import { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, Sparkles } from 'lucide-react';
import { toPng } from 'html-to-image';
import celebrating from '../../../pet-sprites/anime/celebrating.png?url';
import eat from '../../../pet-sprites/anime/eat.png?url';
import idle from '../../../pet-sprites/anime/idle.png?url';
import reading from '../../../pet-sprites/anime/reading.png?url';
import sleeping from '../../../pet-sprites/anime/sleeping.png?url';
import thinking from '../../../pet-sprites/anime/thinking.png?url';
import writing from '../../../pet-sprites/anime/writing.png?url';
import type { DiaryComicLayout, JournalPayloadDTO } from '../../shared/apiTypes';
import { api, errorMessage } from '../lib/api';

const illustrations = {
  idle: { label: '待机', url: idle },
  reading: { label: '读评论', url: reading },
  writing: { label: '写草稿', url: writing },
  thinking: { label: '思考', url: thinking },
  celebrating: { label: '庆祝', url: celebrating },
  eat: { label: '吃鳕鱼', url: eat },
  sleeping: { label: '睡觉', url: sleeping },
};
type Mood = JournalPayloadDTO['mood'];
type JournalEdits = Partial<Pick<JournalPayloadDTO, 'quote' | 'quoteAuthor' | 'memoryNote' | 'mood'>>;

export function JournalView({ active }: { active: boolean }) {
  const [payload, setPayload] = useState<JournalPayloadDTO>();
  const [edits, setEdits] = useState<JournalEdits & { date: string }>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [paintingComic, setPaintingComic] = useState(false);
  const [artMode, setArtMode] = useState<'comic' | 'illustration'>('illustration');
  const [loadError, setLoadError] = useState('');
  const [exportError, setExportError] = useState('');
  const [notice, setNotice] = useState('');
  const card = useRef<HTMLElement>(null);
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoading(true);
    setLoadError('');
    void api.getJournalPayload().then((next) => {
      if (current) {
        setPayload(next);
        setArtMode(next.comic ? 'comic' : 'illustration');
        setEdits((previous) => previous?.date === next.date ? previous : undefined);
      }
    }).catch((cause: unknown) => {
      if (current) setLoadError(errorMessage(cause));
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [active, refresh]);

  const journal = payload && { ...payload, ...edits };
  const illustration = journal && (illustrations[journal.mood] ?? illustrations.idle);
  const showComic = Boolean(journal?.comic && artMode === 'comic');

  async function generateComicInJournal(layout: DiaryComicLayout) {
    if (paintingComic || exporting) return;
    setPaintingComic(true);
    setExportError('');
    setNotice('');
    try {
      await api.generateDiaryComic({ layout });
      const next = await api.getJournalPayload();
      setPayload(next);
      if (next.comic) setArtMode('comic');
      setNotice(
        layout === 'single-panel'
          ? '今日单格日记漫画已嵌入纸页。'
          : layout === 'six-panel'
            ? '今日 2×3 六格日程漫画已嵌入纸页。'
            : '今日日程漫画已按时间线嵌入纸页。',
      );
    } catch (cause) {
      setExportError('生成日记漫画失败。' + errorMessage(cause));
    } finally {
      setPaintingComic(false);
    }
  }

  function edit(patch: JournalEdits) {
    if (!payload) return;
    setEdits((current) => ({ ...current, ...patch, date: payload.date }));
    setNotice('');
    setExportError('');
  }

  async function exportJournal() {
    if (!journal || !card.current || loading || exporting) return;
    const element = card.current;
    const width = element.getBoundingClientRect().width;
    setExporting(true);
    setExportError('');
    setNotice('');
    try {
      const imgs = Array.from(element.querySelectorAll('img'));
      await Promise.all(imgs.map((img) => img.decode().catch(() => {})));
      await document.fonts.ready;
      const png = await toPng(element, {
        backgroundColor: '#fbf4e6', pixelRatio: Math.max(3, 1800 / width), skipFonts: true,
      });
      const link = document.createElement('a');
      link.href = png;
      link.download = 'kanshan-journal-' + journal.date + '.png';
      document.body.append(link);
      try { link.click(); } finally { link.remove(); }
      setNotice('已发起 PNG 下载。');
    } catch (cause) {
      setExportError('无法导出手帐。' + errorMessage(cause));
    } finally { setExporting(false); }
  }

  return <section className="page-view" aria-labelledby="journal-heading">
    <header className="page-header">
      <div><h1 id="journal-heading">手帐页</h1><p>把读过的话和一起经历的事留在一张纸上。</p></div>
      <div className="inline">
        <button className="icon-button" title="刷新手帐" aria-label="刷新手帐" disabled={loading || exporting}
          onClick={() => setRefresh((value) => value + 1)}><RefreshCw /></button>
        <button className="button primary" disabled={!journal || loading || exporting} onClick={() => void exportJournal()}>
          <Download />{exporting ? '正在导出…' : '导出高清 PNG 手帐'}
        </button>
      </div>
    </header>
    {loading && <p className="feedback" role="status">正在整理手帐…</p>}
    {loadError && <p className="feedback error" role="alert">{loadError}</p>}
    {exportError && <p className="feedback error" role="alert">{exportError}</p>}
    {notice && <p className="feedback" role="status">{notice}</p>}
    {journal && illustration && <div className="journal-layout">
      <article className="paper-grain journal-paper" ref={card} aria-label="手帐预览">
        <header className="journal-masthead">
          <p>刘看山的手帐</p><time dateTime={journal.date}>{journal.date}</time>
        </header>
        {journal.quote && <figure className="journal-quote">
          <blockquote>{journal.quote}</blockquote>
          {journal.quoteAuthor && <figcaption>—— {journal.quoteAuthor}</figcaption>}
        </figure>}
        <div className="journal-story">
          {journal.diaryLine && <section><h2>刘看山的一行</h2><p>{journal.diaryLine}</p></section>}
          {journal.memoryNote && <section><h2>共同记下的事</h2><p>{journal.memoryNote}</p></section>}
        </div>
        {showComic && journal.comic ? (
          <figure className="journal-comic-box">
            <div className="journal-comic-pages">
              {(journal.comic.pages?.length ? journal.comic.pages.map((p) => p.imageUrl) : [journal.comic.imageUrl]).map((src, idx) => (
                <img
                  key={`jc-${idx}`}
                  ref={idx === 0 ? image : undefined}
                  className="journal-comic-img"
                  src={src}
                  crossOrigin="anonymous"
                  alt={`刘看山今日漫画 · ${journal.date} 第 ${idx + 1} 页`}
                />
              ))}
            </div>
            {(journal.comic.panelItems?.length ?? journal.comic.panels.length) > 0 && (
              <figcaption>
                <ol className={'journal-comic-captions' + (journal.comic.style !== 'single-panel' ? ' grid-2' : '')}>
                  {journal.comic.panelItems?.length
                    ? journal.comic.panelItems.map((panel) => (
                      <li key={panel.index}>
                        <strong>{String(panel.index).padStart(2, '0')} {panel.period}</strong>
                        <span>{panel.text}</span>
                      </li>
                    ))
                    : journal.comic.panels.map((line, idx) => (
                      <li key={idx}>
                        {journal.comic?.style !== 'single-panel' && <strong>{String(idx + 1).padStart(2, '0')}</strong>}
                        <span>{line}</span>
                      </li>
                    ))}
                </ol>
              </figcaption>
            )}
          </figure>
        ) : (
          <img ref={image} className="journal-illustration" src={illustration.url} alt={'刘看山 · ' + illustration.label} />
        )}
      </article>
      <section className="card stack">
        <h2>编辑手帐</h2>
        <div className="stack">
          <div className="section-header">
            <span className="muted" style={{ fontSize: '0.8rem', fontWeight: 600 }}>配图方式</span>
            {journal.comic && (
              <div className="segmented" aria-label="切换手帐配图方式">
                <button
                  type="button"
                  aria-pressed={artMode === 'comic'}
                  disabled={exporting || paintingComic}
                  onClick={() => setArtMode('comic')}
                >今日漫画</button>
                <button
                  type="button"
                  aria-pressed={artMode === 'illustration'}
                  disabled={exporting || paintingComic}
                  onClick={() => setArtMode('illustration')}
                >心情插画</button>
              </div>
            )}
          </div>
          <div className="inline" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className="button ghost"
              disabled={exporting || paintingComic}
              onClick={() => void generateComicInJournal('auto')}
            >
              <Sparkles />{paintingComic ? '正在画漫…' : journal.comic ? '按日程重画' : '按日程自动画漫'}
            </button>
            <button
              type="button"
              className="button ghost"
              disabled={exporting || paintingComic}
              onClick={() => void generateComicInJournal('six-panel')}
            >
              2×3 六格
            </button>
            <button
              type="button"
              className="button ghost"
              disabled={exporting || paintingComic}
              onClick={() => void generateComicInJournal('single-panel')}
            >
              单格漫
            </button>
          </div>
        </div>
        <label className="field">引用原文<textarea disabled={exporting} rows={5} value={journal.quote}
          onChange={(event) => edit({ quote: event.target.value })} /></label>
        <label className="field">引用署名<input disabled={exporting} value={journal.quoteAuthor}
          onChange={(event) => edit({ quoteAuthor: event.target.value })} /></label>
        <label className="field">共同记忆<textarea disabled={exporting} rows={3} value={journal.memoryNote}
          onChange={(event) => edit({ memoryNote: event.target.value })} /></label>
        <fieldset className="stack illustration-picker" disabled={exporting}>
          <legend>插画心情</legend>
          <div className="illustration-options">
            {(Object.keys(illustrations) as Mood[]).map((mood) => <label className="illustration-option" key={mood}>
              <input type="radio" name="journal-mood" value={mood} checked={journal.mood === mood} onChange={() => edit({ mood })} />
              <img src={illustrations[mood].url} alt="" loading="lazy" />
              <span>{illustrations[mood].label}</span>
            </label>)}
          </div>
        </fieldset>
        {edits && <button className="button ghost align-start" disabled={exporting} onClick={() => {
          setEdits(undefined);
          setExportError('');
          setNotice('');
        }}>恢复当天原稿</button>}
      </section>
    </div>}
  </section>;
}
