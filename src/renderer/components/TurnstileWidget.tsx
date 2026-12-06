import { useEffect, useRef, useState } from 'react';

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: 'light' | 'dark' | 'auto';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: (code?: string) => void;
    },
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptLoader: Promise<TurnstileApi> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Turnstile requires a browser environment'));
  }
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptLoader) return scriptLoader;

  scriptLoader = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="${TURNSTILE_SCRIPT_SRC}"]`);
    const finish = () => {
      if (window.turnstile) resolve(window.turnstile);
      else {
        scriptLoader = null;
        reject(new Error('Turnstile 脚本已加载但未初始化'));
      }
    };
    const fail = () => {
      scriptLoader = null;
      reject(new Error('无法加载 Cloudflare Turnstile 验证组件，请检查网络或代理'));
    };

    if (existing) {
      existing.addEventListener('load', finish, { once: true });
      existing.addEventListener('error', fail, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', finish, { once: true });
    script.addEventListener('error', fail, { once: true });
    document.head.appendChild(script);
  });
  return scriptLoader;
}

export function TurnstileWidget({
  sitekey,
  action = 'ai_unlock',
  resetKey = 0,
  onToken,
  onExpired,
  onError,
}: {
  sitekey: string;
  action?: string;
  resetKey?: number;
  onToken: (token: string) => void;
  onExpired?: () => void;
  onError?: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const callbacksRef = useRef({ onToken, onExpired, onError });
  callbacksRef.current = { onToken, onExpired, onError };
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoadError('');

    void loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return;
        const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        const widgetId = turnstile.render(containerRef.current, {
          sitekey,
          action,
          theme,
          callback: (token) => callbacksRef.current.onToken(token),
          'expired-callback': () => {
            if (widgetIdRef.current) {
              try { turnstile.reset(widgetIdRef.current); } catch { /* ignore */ }
            }
            callbacksRef.current.onExpired?.();
          },
          'error-callback': (code) => {
            callbacksRef.current.onError?.(code ? `人机验证异常（${code}），请重试` : '人机验证加载异常，请重试');
          },
        });
        widgetIdRef.current = widgetId;
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '人机验证组件加载失败';
        setLoadError(msg);
        callbacksRef.current.onError?.(msg);
      });

    return () => {
      cancelled = true;
      const id = widgetIdRef.current;
      widgetIdRef.current = null;
      if (id && window.turnstile) {
        try { window.turnstile.remove(id); } catch { /* ignore */ }
      }
    };
  }, [sitekey, action]);

  useEffect(() => {
    if (!resetKey || !widgetIdRef.current || !window.turnstile) return;
    try {
      window.turnstile.reset(widgetIdRef.current);
    } catch {
      // ignore reset errors if already removed
    }
  }, [resetKey]);

  return (
    <div className="demo-turnstile-wrap">
      <div ref={containerRef} />
      {loadError && <p className="demo-auth-err" role="alert">{loadError}</p>}
    </div>
  );
}
