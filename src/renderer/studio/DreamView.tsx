import { useEffect, useState } from 'react';
import { CloudMoon, Download, Sparkles, X } from 'lucide-react';
import type { DreamDTO } from '../../shared/apiTypes';
import { api, assetUrl, errorMessage } from '../lib/api';

export interface CuratedDreamArt {
  id: string;
  date: string;
  caption: string;
  imageRelPath: string;
  tag: string;
}

export const CURATED_DREAMS: CuratedDreamArt[] = [
  {
    id: 'curated-book-ice',
    date: '梦境册 · 01',
    caption: '昨晚刘看山梦见自己变成一本厚书，翻到最后一页，纸上只有一块正在融化的冰。',
    imageRelPath: 'dreams/dream-book-ice.png',
    tag: '绘本水粉',
  },
  {
    id: 'curated-silver-cod',
    date: '梦境册 · 02',
    caption: '昨晚刘看山梦见一条挂在云上的银色鳕鱼，游过留声机时掉下来几颗音符。',
    imageRelPath: 'dreams/dream-silver-cod.png',
    tag: '绘本水粉',
  },
  {
    id: 'curated-paper-boats',
    date: '梦境册 · 03',
    caption: '昨晚刘看山梦见自己轻轻飘起来，慢慢飞过一片安静发光的纸船海。',
    imageRelPath: 'dreams/dream-paper-boats.png',
    tag: '绘本水粉',
  },
];

export function resolveDreamImage(dream: DreamDTO): string {
  if (dream.source === 'seedream' && dream.imageDataUrl) return dream.imageDataUrl;
  let hash = 0;
  for (let i = 0; i < dream.id.length; i++) hash = (hash * 31 + dream.id.charCodeAt(i)) >>> 0;
  const pick = CURATED_DREAMS[hash % CURATED_DREAMS.length];
  return assetUrl(pick.imageRelPath);
}

export function DreamView() {
  const [dreams, setDreams] = useState<DreamDTO[]>([]);
  const [hint, setHint] = useState('');
  const [painting, setPainting] = useState(false);
  const [error, setError] = useState('');
  const [lightbox, setLightbox] = useState<{ src: string; caption: string; date: string } | null>(null);

  useEffect(() => {
    void api.listDreams().then(setDreams).catch(() => {});
  }, []);

  async function paint() {
    if (painting) return;
    setPainting(true);
    setError('');
    try {
      const dream = await api.paintDream(hint.trim() || undefined);
      setDreams((prev) => [dream, ...prev.filter((d) => d.id !== dream.id)]);
      setHint('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPainting(false);
    }
  }

  const galleryItems = [
    ...dreams.map((d) => ({
      id: d.id,
      date: d.date,
      caption: d.caption,
      src: resolveDreamImage(d),
      tag: d.source === 'seedream' ? 'Seedream 真生图' : '绘本水粉',
    })),
    ...CURATED_DREAMS.map((c) => ({
      id: c.id,
      date: c.date,
      caption: c.caption,
      src: assetUrl(c.imageRelPath),
      tag: c.tag,
    })),
  ];

  return (
    <section className="page-view" aria-labelledby="dream-heading">
      <header className="page-header">
        <div>
          <h1 id="dream-heading">刘看山的梦境画廊</h1>
          <p>AI 生图只用来画「它昨晚做的梦」，绝不画当天真实日记配图——真话留给手帐，梦本来就是假的。</p>
        </div>
        <span className="tag accent">绘本水粉 · 超现实梦境</span>
      </header>

      <div className="stack">
        <div className="dream-composer">
          <CloudMoon style={{ width: 18, height: 18, color: 'var(--blue)', flex: 'none', marginLeft: 4 }} />
          <input
            className="input"
            aria-label="梦境意象灵感"
            placeholder="给一个超现实意象灵感（可选，如：发光的纸船、云上的银色鳕鱼、留声机）"
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void paint();
            }}
          />
          <button
            type="button"
            className="button primary"
            style={{ flex: 'none', borderRadius: 10 }}
            disabled={painting}
            onClick={() => void paint()}
          >
            <Sparkles /> {painting ? '正在画梦…' : '画昨晚的梦'}
          </button>
        </div>
        {error && <p className="feedback error" role="alert">{error}</p>}
      </div>

      <div className="dream-grid">
        {galleryItems.map((item) => (
          <article key={item.id} className="card dream-card">
            <button
              type="button"
              className="dream-frame dream-frame-btn"
              aria-label={`放大欣赏：${item.caption}`}
              onClick={() => setLightbox({ src: item.src, caption: item.caption, date: item.date })}
            >
              <img src={item.src} alt={item.caption} loading="lazy" />
            </button>
            <div className="dream-body">
              <div className="inline" style={{ justifyContent: 'space-between' }}>
                <small className="muted tnum">{item.date}</small>
                <span className="tag">{item.tag}</span>
              </div>
              <p className="dream-caption">{item.caption}</p>
              <a className="button ghost align-start" href={item.src} download={`kanshan-${item.id}.png`}>
                <Download /> 保存梦境画
              </a>
            </div>
          </article>
        ))}
      </div>

      {lightbox && (
        <div
          className="dream-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="梦境画作预览"
          onClick={() => setLightbox(null)}
        >
          <div className="dream-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-button dream-lightbox-close"
              aria-label="关闭预览"
              onClick={() => setLightbox(null)}
            >
              <X />
            </button>
            <img src={lightbox.src} alt={lightbox.caption} />
            <div className="dream-lightbox-foot">
              <div>
                <small className="muted tnum">{lightbox.date}</small>
                <p>{lightbox.caption}</p>
              </div>
              <a className="button primary" href={lightbox.src} download="kanshan-dream.png">
                <Download /> 保存原图
              </a>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
