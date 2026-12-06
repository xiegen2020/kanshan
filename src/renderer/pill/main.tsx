import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, Search } from 'lucide-react';

interface PillBridge {
  pillQuickSearch?: () => void;
  pillOpenMenu?: () => void;
  pillDismiss?: () => void;
  onPillData?: (cb: (payload: { text: string; preview: string; sourceApp: string }) => void) => () => void;
  onUiTheme?: (cb: (theme: 'light' | 'dark') => void) => () => void;
}

function getBridge(): PillBridge {
  return ((window as unknown as { pet?: PillBridge }).pet ?? {});
}

function MiniKanshanIcon() {
  return (
    <svg className="pill-mascot" viewBox="0 0 28 28" aria-hidden="true">
      <path
        d="M 10.5 7.5 Q 14 6.8 17.5 7.6 C 18.8 5 20 3.2 21.3 3.2 C 22.8 3.2 23.6 6.8 23.8 11.5 C 24.4 17.8 22.4 24.5 14 24.5 C 5.6 24.5 3.6 17.8 4.2 11.5 C 4.4 6.8 5.2 3.2 6.7 3.2 C 8 3.2 9.2 5 10.5 7.5 Z"
        fill="#F4F1E7"
        stroke="#191C20"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <circle cx="9.6" cy="14" r="1.2" fill="#15181C" />
      <circle cx="18.8" cy="14" r="1.2" fill="#15181C" />
      <ellipse cx="14.4" cy="15.6" rx="3.4" ry="2.9" fill="#181C20" />
      <ellipse cx="15.1" cy="14.5" rx="0.9" ry="0.7" fill="#706F73" />
    </svg>
  );
}

function SelectionPill() {
  const [preview, setPreview] = useState('');
  const [pulseKey, setPulseKey] = useState(0);
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  );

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
    const off = bridge.onPillData?.((payload) => {
      setPreview(payload.text?.trim() ? payload.preview : '');
      setPulseKey((n) => n + 1);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') bridge.pillDismiss?.();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      offTheme?.();
      colorScheme.removeEventListener('change', onThemeChange);
      off?.();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const bridge = getBridge();

  return (
    <div
      key={pulseKey}
      className="pill-wrap"
      data-theme={theme}
      onContextMenu={(e) => {
        e.preventDefault();
        bridge.pillOpenMenu?.();
      }}
    >
      <button
        type="button"
        className="pill-main"
        title={preview ? `知乎快搜「${preview}」` : '知乎快搜'}
        onClick={() => bridge.pillQuickSearch?.()}
      >
        <MiniKanshanIcon />
        {preview && <span className="pill-quote">「{preview}」</span>}
        <span className="pill-action">
          <Search size={12.5} strokeWidth={2.5} />
          <span>知乎快搜</span>
        </span>
      </button>
      <span className="pill-sep" aria-hidden="true" />
      <button
        type="button"
        className="pill-more"
        aria-label="展开划词右键菜单"
        title="更多动作（本地秒搜 / 记摘录 / 存记忆 / 塞草稿）"
        onClick={() => bridge.pillOpenMenu?.()}
      >
        <ChevronDown size={14} strokeWidth={2.3} />
      </button>
    </div>
  );
}

const style = document.createElement('style');
style.textContent = `
  * { box-sizing: border-box; user-select: none; }
  html, body, #root {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font-family: "Inter", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
  }
  #root {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4px;
  }
  .pill-wrap {
    display: inline-flex;
    align-items: center;
    height: 32px;
    max-width: 100%;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.98);
    border: 1.5px solid rgba(22, 104, 227, 0.52);
    box-shadow: 0 0 0 2.5px rgba(22, 104, 227, 0.12), 0 5px 16px rgba(15, 23, 42, 0.18);
    overflow: hidden;
    color: #111418;
    animation: pillPop 170ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  @keyframes pillPop {
    from { opacity: 0; transform: translateY(4px) scale(0.95); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .pill-main {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 100%;
    min-width: 0;
    padding: 0 10px 0 8px;
    border: 0;
    background: transparent;
    color: #0f52ba;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .pill-main:hover {
    background: #edf4ff;
  }
  .pill-mascot {
    width: 18px;
    height: 18px;
    flex: none;
  }
  .pill-quote {
    color: #334155;
    font-weight: 500;
    max-width: 108px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill-action {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: #0f52ba;
    font-weight: 650;
    flex: none;
  }
  .pill-sep {
    width: 1px;
    height: 16px;
    background: rgba(17, 20, 24, 0.12);
    flex: none;
  }
  .pill-more {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 100%;
    border: 0;
    background: transparent;
    color: #4b5563;
    cursor: pointer;
    flex: none;
  }
  .pill-more:hover {
    background: #eff2f6;
    color: #111418;
  }
  .pill-wrap[data-theme="dark"] {
    background: rgba(18, 24, 34, 0.97);
    border-color: rgba(96, 165, 250, 0.62);
    box-shadow: 0 0 0 2.5px rgba(96, 165, 250, 0.16), 0 6px 18px rgba(0, 0, 0, 0.42);
    color: #eef3f9;
  }
  [data-theme="dark"] .pill-quote {
    color: #cbd5e1;
  }
  [data-theme="dark"] .pill-action {
    color: #7cc0ff;
  }
  [data-theme="dark"] .pill-main:hover,
  [data-theme="dark"] .pill-more:hover {
    background: rgba(96, 165, 250, 0.14);
  }
  [data-theme="dark"] .pill-sep {
    background: rgba(255, 255, 255, 0.14);
  }
  [data-theme="dark"] .pill-more {
    color: #b6c2d4;
  }
  [data-theme="dark"] .pill-more:hover {
    color: #eef3f9;
  }
`;
document.head.appendChild(style);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SelectionPill />
  </StrictMode>,
);
