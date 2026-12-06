import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight, BookOpen, ChevronDown, Compass, Monitor, PenLine, PhoneCall,
  Sparkles, Telescope, TrendingUp, Wallpaper, X,
} from 'lucide-react';
import { GUIDED_STEPS, type GuidedStepId } from '../demo/guidedTour';
import './featureGuide.css';

const STEP_ICONS: Record<GuidedStepId, typeof Sparkles> = {
  'call-trigger': PhoneCall,
  'call-accept': PhoneCall,
  'call-zhihu': Telescope,
  'sync-focus': Sparkles,
  'nav-memory': BookOpen,
  'nav-stock': TrendingUp,
  'nav-journal': Wallpaper,
  'desk-reader': Monitor,
};

export type GuideFeature =
  | GuidedStepId
  | 'zhihu'
  | 'selection'
  | 'call'
  | 'memory'
  | 'pet'
  | 'draft'
  | 'journal'
  | 'dream'
  | 'stock'
  | 'agent';

const STORAGE_KEY = 'kanshan:feature-guide:v4:tried';

function readTried(): GuidedStepId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    const valid = GUIDED_STEPS.map(({ id }) => id);
    return Array.isArray(saved) ? valid.filter((id) => saved.includes(id)) : [];
  } catch {
    return [];
  }
}

export function FeatureGuideModal({ onClose, onTry }: { onClose: () => void; onTry: (feature: GuideFeature) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tried, setTried] = useState(readTried);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function check(id: GuidedStepId, value: boolean) {
    const next = value ? [...new Set([...tried, id])] : tried.filter((entry) => entry !== id);
    setTried(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }

  function jump(target: GuideFeature, markId?: GuidedStepId) {
    if (markId) check(markId, true);
    onClose();
    onTry(target);
  }

  return (
    <dialog ref={dialog} className="feature-guide" aria-labelledby="feature-guide-heading"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="feature-guide-inner">
        <header>
          <div className="feature-guide-icon"><Compass size={22} /></div>
          <div>
            <h2 id="feature-guide-heading">功能地图 · 8 步引导与快捷直达</h2>
            <p>点任意一项可直接跳到该真实入口体验（已完成 {tried.length}/{GUIDED_STEPS.length}）</p>
          </div>
          <button type="button" className="icon-button" aria-label="关闭导览" onClick={onClose}><X size={18} /></button>
        </header>
        <div className="feature-guide-list">
          {GUIDED_STEPS.map((step) => {
            const Icon = STEP_ICONS[step.id];
            return (
              <article key={step.id}>
                <Icon size={18} aria-hidden="true" />
                <div>
                  <span className="feature-guide-badge">{step.badge}</span>
                  <h3>{step.title}</h3>
                  <p>{step.summary}</p>
                  {step.id === 'call-zhihu' && (
                    <button className="feature-guide-link" type="button" onClick={() => jump('draft', step.id)}>
                      <PenLine size={12} /> 直接查看带 [c3] 引用的草稿台 <ArrowRight size={12} />
                    </button>
                  )}
                </div>
                <div className="feature-guide-actions">
                  <button type="button" onClick={() => jump(step.id, step.id)}>聚光灯带看 <ArrowRight size={14} /></button>
                  <label>
                    <input
                      type="checkbox"
                      checked={tried.includes(step.id)}
                      onChange={(event) => check(step.id, event.target.checked)}
                      aria-label={`已体验 ${step.title}`}
                    />
                    已体验
                  </label>
                </div>
              </article>
            );
          })}
        </div>
        <details className="feature-guide-extensions">
          <summary>
            <span>更多自由探索入口（知乎 7 项能力台 · 梦境画廊 · MCP 引擎室）</span>
            <ChevronDown size={15} />
          </summary>
          <div className="feature-guide-ext-links">
            <button type="button" onClick={() => jump('zhihu')}>知乎 7 项能力台</button>
            <button type="button" onClick={() => jump('dream')}>梦境画廊</button>
            <button type="button" onClick={() => jump('agent')}>引擎室（Skill · MCP · 专注感知）</button>
          </div>
        </details>
        <footer>
          <p><strong>合规与隐私底线</strong> · 知乎接口只读不代发、发布权 100% 归人；炒股模块绝不荐股；桌面感知本地运行不读窗口标题、不截屏上传。</p>
        </footer>
      </div>
    </dialog>
  );
}
