import { useEffect, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CheckCircle2, Compass, Sparkles, Volume2, X } from 'lucide-react';
import type { GuidedStepSpec } from './guidedTour';

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

type ArrowSide = 'top' | 'bottom' | 'left' | 'right';

function clamp(v: number, low: number, high: number): number {
  return Math.max(low, Math.min(v, Math.max(low, high)));
}

function queryVisibleRect(selector: string, fallbackSelector?: string): RectBox | null {
  const find = (sel?: string): RectBox | null => {
    if (!sel) return null;
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return null;
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  };
  return find(selector) ?? find(fallbackSelector);
}

function resolveSide(rect: RectBox, preferred: ArrowSide | undefined, vw: number, vh: number): ArrowSide {
  const spaceTop = rect.top;
  const spaceBottom = vh - (rect.top + rect.height);
  const spaceLeft = rect.left;
  const spaceRight = vw - (rect.left + rect.width);

  const fits = (side: ArrowSide) => {
    if (side === 'top') return spaceTop >= 210;
    if (side === 'bottom') return spaceBottom >= 210;
    if (side === 'left') return spaceLeft >= 340;
    return spaceRight >= 340;
  };
  if (preferred && fits(preferred)) return preferred;
  const ranked: ArrowSide[] = ['right', 'left', 'top', 'bottom'];
  ranked.sort((a, b) => {
    const map = { top: spaceTop, bottom: spaceBottom, left: spaceLeft, right: spaceRight };
    return map[b] - map[a];
  });
  return ranked[0];
}

export function SpotlightTourOverlay({
  step,
  totalSteps,
  inspecting,
  onNext,
  onSkipStep,
  onExitToReal,
  onJumpRealExperience,
}: {
  step: GuidedStepSpec;
  totalSteps: number;
  inspecting: boolean;
  onNext: () => void;
  onSkipStep: () => void;
  onExitToReal: () => void;
  onJumpRealExperience: () => void;
}) {
  const [rect, setRect] = useState<RectBox | null>(null);
  const [nudgeTick, setNudgeTick] = useState(0);

  useEffect(() => {
    if (inspecting) {
      setRect(null);
      return;
    }
    let raf = 0;
    const measure = () => {
      const next = queryVisibleRect(step.targetSelector, step.fallbackSelector);
      setRect((prev) => {
        if (!next && !prev) return prev;
        if (
          next && prev
          && Math.abs(next.top - prev.top) < 1
          && Math.abs(next.left - prev.left) < 1
          && Math.abs(next.width - prev.width) < 1
          && Math.abs(next.height - prev.height) < 1
        ) {
          return prev;
        }
        return next;
      });
      raf = window.requestAnimationFrame(measure);
    };
    raf = window.requestAnimationFrame(measure);
    return () => window.cancelAnimationFrame(raf);
  }, [step.targetSelector, step.fallbackSelector, inspecting]);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const pad = 7;

  // 刚点完真实入口后的“自由浏览当前页”状态：完全撤掉遮罩，仅放一条极简底部继续条
  if (inspecting) {
    return (
      <>
        <div className="tour-top-ribbon" role="region" aria-label="演示引导进度">
          <span className="tour-ribbon-badge"><Compass size={14} /> 演示模式 · 第 {step.index}/{totalSteps} 步（{step.shortLabel}）</span>
          <button type="button" className="tour-ribbon-exit" onClick={onExitToReal}>
            <Sparkles size={13} /> 退出引导 · 进入真实体验
          </button>
        </div>

        <aside className="tour-inspect-bar" role="status" aria-live="polite">
          <div className="tour-inspect-copy">
            <CheckCircle2 size={18} />
            <span>{step.inspectPrompt || '已打开真实功能入口，浏览完点击右侧继续下一步。'}</span>
          </div>
          <div className="tour-inspect-actions">
            {step.id === 'call-zhihu' && (
              <button type="button" className="tour-ghost-btn" onClick={onJumpRealExperience}>
                去真实体验说明
              </button>
            )}
            <button type="button" className="tour-primary-btn" onClick={onNext}>
              {step.index < totalSteps ? `继续第 ${step.index + 1} 步` : '完成演示 · 进真实体验'} <ArrowRight size={15} />
            </button>
          </div>
        </aside>
      </>
    );
  }

  const cut = rect
    ? {
        top: Math.max(0, rect.top - pad),
        left: Math.max(0, rect.left - pad),
        right: Math.min(vw, rect.left + rect.width + pad),
        bottom: Math.min(vh, rect.top + rect.height + pad),
      }
    : null;

  const side: ArrowSide = rect ? resolveSide(rect, step.preferredSide, vw, vh) : 'bottom';
  const cardWidth = Math.min(350, vw - 24);
  const cardHeight = 230;

  let cardStyle: React.CSSProperties = {
    left: clamp((vw - cardWidth) / 2, 12, vw - cardWidth - 12),
    top: clamp(vh / 2 - 110, 64, vh - cardHeight - 20),
    width: cardWidth,
  };

  if (cut) {
    const cx = (cut.left + cut.right) / 2;
    const cy = (cut.top + cut.bottom) / 2;
    if (side === 'top') {
      cardStyle = {
        left: clamp(cx - cardWidth / 2, 12, vw - cardWidth - 12),
        bottom: Math.max(12, vh - cut.top + 48),
        width: cardWidth,
      };
    } else if (side === 'bottom') {
      cardStyle = {
        left: clamp(cx - cardWidth / 2, 12, vw - cardWidth - 12),
        top: Math.min(vh - cardHeight - 12, cut.bottom + 48),
        width: cardWidth,
      };
    } else if (side === 'left') {
      cardStyle = {
        right: Math.max(12, vw - cut.left + 52),
        top: clamp(cy - cardHeight / 2, 60, vh - cardHeight - 16),
        width: cardWidth,
      };
    } else {
      cardStyle = {
        left: Math.min(vw - cardWidth - 12, cut.right + 52),
        top: clamp(cy - cardHeight / 2, 60, vh - cardHeight - 16),
        width: cardWidth,
      };
    }
  }

  // 独立大箭头坐标：紧贴在镂空框边缘指向目标中心
  let arrowStyle: React.CSSProperties | undefined;
  let ArrowIcon = ArrowDown;
  if (cut) {
    const cx = (cut.left + cut.right) / 2;
    const cy = (cut.top + cut.bottom) / 2;
    if (side === 'top') {
      ArrowIcon = ArrowDown;
      arrowStyle = { left: clamp(cx - 20, 14, vw - 54), top: Math.max(52, cut.top - 44) };
    } else if (side === 'bottom') {
      ArrowIcon = ArrowUp;
      arrowStyle = { left: clamp(cx - 20, 14, vw - 54), top: Math.min(vh - 54, cut.bottom + 6) };
    } else if (side === 'left') {
      ArrowIcon = ArrowRight;
      arrowStyle = { left: Math.max(8, cut.left - 46), top: clamp(cy - 20, 56, vh - 56) };
    } else {
      ArrowIcon = ArrowLeft;
      arrowStyle = { left: Math.min(vw - 48, cut.right + 6), top: clamp(cy - 20, 56, vh - 56) };
    }
  }

  function blockClick(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setNudgeTick((t) => t + 1);
  }

  const isLastStep = step.index === totalSteps;

  return (
    <div className="tour-layer" aria-label="交互式聚光灯引导">
      {/* 4 块真实遮罩板：只留目标元素为 100% 镂空可点击区域，其它区域点击被拦截 */}
      {cut ? (
        <>
          <div className="tour-blocker" style={{ top: 0, left: 0, right: 0, height: cut.top }} onMouseDown={blockClick} onClick={blockClick} />
          <div className="tour-blocker" style={{ top: cut.bottom, left: 0, right: 0, bottom: 0 }} onMouseDown={blockClick} onClick={blockClick} />
          <div className="tour-blocker" style={{ top: cut.top, left: 0, width: cut.left, height: Math.max(0, cut.bottom - cut.top) }} onMouseDown={blockClick} onClick={blockClick} />
          <div className="tour-blocker" style={{ top: cut.top, left: cut.right, right: 0, height: Math.max(0, cut.bottom - cut.top) }} onMouseDown={blockClick} onClick={blockClick} />
          <div
            key={`ring-${step.id}-${nudgeTick}`}
            className={`tour-spotlight-ring${nudgeTick > 0 ? ' is-nudged' : ''}`}
            style={{
              top: cut.top,
              left: cut.left,
              width: Math.max(0, cut.right - cut.left),
              height: Math.max(0, cut.bottom - cut.top),
            }}
          />
        </>
      ) : (
        <div className="tour-blocker" style={{ inset: 0 }} onMouseDown={blockClick} onClick={blockClick} />
      )}

      {/* 醒目跳动大箭头：直指真实目标控件 */}
      {arrowStyle && (
        <div className={`tour-arrow-beacon side-${side}`} style={arrowStyle} aria-hidden="true">
          <ArrowIcon size={24} strokeWidth={3} />
        </div>
      )}

      {/* 顶部极简进度控制条（防卡死，可随时退到真实体验） */}
      <div className="tour-top-ribbon" role="region" aria-label="演示引导进度">
        <span className="tour-ribbon-badge">
          <Compass size={14} /> 演示模式 · 第 {step.index} / {totalSteps} 步 · {step.shortLabel}
        </span>
        <div className="tour-ribbon-actions">
          <button type="button" className="tour-ribbon-skip" onClick={onSkipStep}>
            {isLastStep ? '完成引导' : '跳过本步'}
          </button>
          <button type="button" className="tour-ribbon-exit" onClick={onExitToReal}>
            <X size={13} /> 退出进真实体验
          </button>
        </div>
      </div>

      {/* 紧贴箭头的简洁引导气泡 */}
      <aside className="tour-callout" style={cardStyle} role="dialog" aria-labelledby="tour-callout-title">
        <span className="tour-callout-badge">{step.badge}</span>
        <h3 id="tour-callout-title">{step.title}</h3>
        <p className="tour-callout-summary">{step.summary}</p>
        {step.audioNote && (
          <div className="tour-callout-audio">
            <Volume2 size={13} />
            <span>{step.audioNote}</span>
            <button type="button" onClick={onJumpRealExperience}>去真实体验</button>
          </div>
        )}
        <div className="tour-callout-foot">
          <strong className="tour-callout-action-hint">{step.instruction}</strong>
          {isLastStep && (
            <button type="button" className="tour-primary-btn" onClick={onExitToReal}>
              完成演示 · 进入真实体验 <ArrowRight size={14} />
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
