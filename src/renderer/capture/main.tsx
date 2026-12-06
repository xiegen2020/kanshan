import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BookOpen, CalendarClock, CornerDownLeft, Inbox, Sparkles, TrendingUp } from 'lucide-react';
import type { QuickCaptureResultDTO, QuickCaptureRouteKind } from '../../shared/apiTypes';

interface CaptureBridge {
  submitQuickCapture?: (input: {
    text: string;
    sourceApp?: string;
    forcedRoute?: QuickCaptureRouteKind;
  }) => Promise<QuickCaptureResultDTO>;
  captureDismiss?: () => void;
  onCaptureOpen?: (cb: (payload: { sourceApp?: string; seedText?: string }) => void) => () => void;
  onUiTheme?: (cb: (theme: 'light' | 'dark') => void) => () => void;
}

function getBridge(): CaptureBridge {
  return ((window as unknown as { pet?: CaptureBridge }).pet ?? {});
}

function inferPreviewRoute(text: string): QuickCaptureRouteKind {
  const s = text.trim();
  if (!s) return 'memory_note';
  if (/#(?:复盘|股|交易|持仓|行情)/i.test(s) || /(?:^|[^\d])(?:sh|sz|bj)?(?:60|00|30|68)\d{4}(?:[^\d]|$)/i.test(s)) {
    return 'stock_review';
  }
  if (/#(?:素材|囤料|选题|草稿|知乎)/i.test(s)) return 'basket';
  if (
    /#(?:ddl|提醒|承诺|待办)/i.test(s)
    || /(?:今晚|明天|后天|大后天|\d+天后|下周[一二三四五六日天]|本周[一二三四五六日天]|月底|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}日)/.test(s)
  ) {
    return 'promise';
  }
  return 'memory_note';
}

const ROUTES: Array<{ id: 'auto' | QuickCaptureRouteKind; label: string; icon: typeof Sparkles }> = [
  { id: 'auto', label: '自动识别', icon: Sparkles },
  { id: 'promise', label: 'DDL 承诺', icon: CalendarClock },
  { id: 'stock_review', label: '复盘手账', icon: TrendingUp },
  { id: 'basket', label: '囤料篮', icon: Inbox },
  { id: 'memory_note', label: '记忆纸条', icon: BookOpen },
];

const ROUTE_LABEL: Record<QuickCaptureRouteKind, string> = {
  promise: 'DDL 承诺提醒',
  stock_review: '交易复盘手账',
  basket: '草稿素材篮',
  memory_note: '共同记忆纸条',
};

function QuickCaptureBar() {
  const [text, setText] = useState('');
  const [routeMode, setRouteMode] = useState<'auto' | QuickCaptureRouteKind>('auto');
  const [sourceApp, setSourceApp] = useState('global');
  const [submitting, setSubmitting] = useState(false);
  const [doneBanner, setDoneBanner] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const bridge = getBridge();
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    let hasStudioTheme = false;
    const offTheme = bridge.onUiTheme?.((value) => {
      hasStudioTheme = true;
      setTheme(value);
    });
    const onThemeChange = (event: MediaQueryListEvent) => {
      if (!hasStudioTheme) setTheme(event.matches ? 'dark' : 'light');
    };
    colorScheme.addEventListener('change', onThemeChange);
    const off = bridge.onCaptureOpen?.((payload) => {
      setText(payload?.seedText ?? '');
      setSourceApp(payload?.sourceApp || 'global');
      setRouteMode('auto');
      setDoneBanner('');
      setSubmitting(false);
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        bridge.captureDismiss?.();
      }
    };
    window.addEventListener('keydown', onKey);
    window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      offTheme?.();
      colorScheme.removeEventListener('change', onThemeChange);
      off?.();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const effectiveRoute = useMemo<QuickCaptureRouteKind>(
    () => (routeMode === 'auto' ? inferPreviewRoute(text) : routeMode),
    [routeMode, text],
  );

  async function onSubmit() {
    const clean = text.trim();
    if (!clean || submitting) return;
    const bridge = getBridge();
    if (!bridge.submitQuickCapture) return;
    setSubmitting(true);
    try {
      const res = await bridge.submitQuickCapture({
        text: clean,
        sourceApp,
        forcedRoute: routeMode === 'auto' ? undefined : routeMode,
      });
      setDoneBanner(`已写入「${res.routeLabel}」：${res.summary}`);
      setText('');
      window.setTimeout(() => {
        setDoneBanner('');
        setSubmitting(false);
        bridge.captureDismiss?.();
      }, 520);
    } catch {
      setSubmitting(false);
    }
  }

  const bridge = getBridge();
  return (
    <div className="cap-shell" data-theme={theme}>
      <div className="cap-card">
        <form
          className="cap-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void onSubmit();
          }}
        >
          <span className="cap-badge">{ROUTE_LABEL[effectiveRoute]}</span>
          <input
            ref={inputRef}
            value={text}
            disabled={submitting}
            placeholder="记一句闪念… 支持「明天写完稿子」「#复盘 600519 低吸」「#素材 某观点」"
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className="cap-enter" disabled={submitting || !text.trim()} title="回车立即记下">
            <CornerDownLeft size={14} />
          </button>
          <button
            type="button"
            className="cap-close"
            aria-label="关闭极速闪念"
            title="关闭 (Esc)"
            onClick={() => bridge.captureDismiss?.()}
          >
            ×
          </button>
        </form>

        <div className="cap-footer">
          <div className="cap-routes" role="radiogroup" aria-label="分流目标">
            {ROUTES.map((item) => {
              const Icon = item.icon;
              const active = routeMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`cap-route-chip${active ? ' active' : ''}`}
                  onClick={() => {
                    setRouteMode(item.id);
                    inputRef.current?.focus();
                  }}
                >
                  <Icon size={12} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
          <span className="cap-hint">{doneBanner || 'Enter 记下 · Esc 取消'}</span>
        </div>
      </div>
    </div>
  );
}

const style = document.createElement('style');
style.textContent = `
  * { box-sizing: border-box; }
  html, body, #root {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font-family: "Inter", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  }
  .cap-shell {
    padding: 10px 12px;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: flex-start;
    justify-content: center;
  }
  .cap-card {
    width: 100%;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.97);
    border: 1px solid rgba(22, 104, 227, 0.24);
    box-shadow: 0 12px 36px rgba(15, 23, 42, 0.22), 0 2px 6px rgba(15, 23, 42, 0.08);
    padding: 10px 12px 9px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cap-input-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .cap-badge {
    flex: none;
    padding: 3px 9px;
    border-radius: 999px;
    background: #edf4ff;
    border: 1px solid rgba(22, 104, 227, 0.24);
    color: #0f52ba;
    font-size: 11px;
    font-weight: 650;
    white-space: nowrap;
  }
  .cap-input-row input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: #111418;
    font-size: 14px;
    line-height: 1.4;
  }
  .cap-enter,
  .cap-close {
    flex: none;
    width: 30px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .cap-enter {
    background: #1668e3;
    color: #fff;
  }
  .cap-enter:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .cap-close {
    background: #f1f4f8;
    color: #4b5563;
    font-size: 20px;
    line-height: 1;
  }
  .cap-close:hover {
    background: #e3e9f1;
    color: #111418;
  }
  .cap-close:focus-visible {
    outline: 2px solid #1668e3;
    outline-offset: 2px;
  }
  .cap-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-top: 1px solid rgba(17, 20, 24, 0.08);
    padding-top: 7px;
  }
  .cap-routes {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .cap-route-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid rgba(17, 20, 24, 0.09);
    background: #f7f8fa;
    color: #4b5563;
    font-size: 11px;
    cursor: pointer;
  }
  .cap-route-chip.active {
    background: #edf4ff;
    border-color: rgba(22, 104, 227, 0.28);
    color: #0f52ba;
    font-weight: 600;
  }
  .cap-hint {
    font-size: 11px;
    color: #6b7280;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 210px;
  }
  [data-theme="dark"] .cap-card {
    background: rgba(18, 24, 34, 0.97);
    border-color: rgba(96, 165, 250, 0.28);
    box-shadow: 0 14px 38px rgba(0, 0, 0, 0.48);
  }
  [data-theme="dark"] .cap-badge {
    background: rgba(37, 99, 235, 0.22);
    border-color: rgba(96, 165, 250, 0.34);
    color: #93c5fd;
  }
  [data-theme="dark"] .cap-input-row input {
    color: #f1f5f9;
  }
  [data-theme="dark"] .cap-input-row input::placeholder,
  [data-theme="dark"] .cap-hint {
    color: #8b9bb4;
  }
  [data-theme="dark"] .cap-close {
    background: #1e2736;
    color: #cbd5e1;
  }
  [data-theme="dark"] .cap-close:hover {
    background: #303c50;
    color: #f1f5f9;
  }
  [data-theme="dark"] .cap-close:focus-visible {
    outline-color: #93c5fd;
  }
  [data-theme="dark"] .cap-footer {
    border-color: rgba(255, 255, 255, 0.09);
  }
  [data-theme="dark"] .cap-route-chip {
    background: #1e2736;
    border-color: rgba(255, 255, 255, 0.09);
    color: #cbd5e1;
  }
  [data-theme="dark"] .cap-route-chip.active {
    background: #2563eb;
    border-color: rgba(96, 165, 250, 0.34);
    color: #f1f5f9;
  }
`;
document.head.appendChild(style);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QuickCaptureBar />
  </StrictMode>,
);
