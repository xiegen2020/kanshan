export interface CloudAuthState {
  enabled: boolean;
  loading: boolean;
  verified: boolean;
  tier?: 'turnstile' | 'code';
  requiresCode: boolean;
  turnstileEnabled: boolean;
  turnstileSiteKey?: string;
  turnstileAction: string;
  llmConfigured: boolean;
  llmModel: string;
  voiceConfigured: boolean;
  remaining: number;
  dailyLimit: number;
  globalRemaining: number;
  sessionLabel?: string;
  error?: string;
}

export interface VerificationPromptState {
  open: boolean;
  reason: string;
}

const isCloudRuntime = () =>
  typeof window !== 'undefined'
  && !(window as unknown as { pet?: unknown }).pet
  && import.meta.env.VITE_CLOUD_WEB === '1';

let state: CloudAuthState = {
  enabled: isCloudRuntime(),
  loading: isCloudRuntime(),
  verified: false,
  requiresCode: false,
  turnstileEnabled: false,
  turnstileAction: 'ai_unlock',
  llmConfigured: false,
  llmModel: 'doubao-seed-2-0-lite-260428',
  voiceConfigured: false,
  remaining: 0,
  dailyLimit: 15,
  globalRemaining: 2000,
};

const listeners = new Set<(snapshot: CloudAuthState) => void>();
const promptListeners = new Set<(prompt: VerificationPromptState) => void>();
let bootstrapped = false;
let sessionFallbackOptOut = false;
let promptState: VerificationPromptState = { open: false, reason: '' };
let pendingResolvers: Array<(outcome: 'verified' | 'fallback') => void> = [];

function notify() {
  const snap = { ...state };
  for (const fn of listeners) {
    try { fn(snap); } catch { /* ignore */ }
  }
}

function notifyPrompt() {
  const snap = { ...promptState };
  for (const fn of promptListeners) {
    try { fn(snap); } catch { /* ignore */ }
  }
}

function settlePending(outcome: 'verified' | 'fallback') {
  promptState = { open: false, reason: '' };
  notifyPrompt();
  const list = pendingResolvers.splice(0);
  for (const resolve of list) resolve(outcome);
}

function patchState(patch: Partial<CloudAuthState>) {
  state = { ...state, ...patch };
  notify();
}

export function getCloudAuthSnapshot(): CloudAuthState {
  return { ...state };
}

export function subscribeCloudAuth(listener: (snapshot: CloudAuthState) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function subscribeVerificationPrompt(listener: (prompt: VerificationPromptState) => void): () => void {
  promptListeners.add(listener);
  return () => { promptListeners.delete(listener); };
}

export function openVerificationPrompt(reason = '完成人机验证即可免费解锁云端真实 AI'): void {
  sessionFallbackOptOut = false;
  promptState = { open: true, reason };
  notifyPrompt();
}

export function dismissVerificationPrompt(useLocalFallbackForSession = false): void {
  if (useLocalFallbackForSession) sessionFallbackOptOut = true;
  settlePending('fallback');
}

/**
 * 在真正消耗云端 Token 的调用前触发：
 * - 已验证或未配置云端 LLM：直接返回
 * - 未验证且本会话未选择跳过：拉起 Turnstile 人机验证弹窗，验证通过后自动续跑原请求
 */
export async function ensureCloudHumanVerified(reason: string): Promise<'verified' | 'fallback'> {
  if (!isCloudRuntime()) return 'fallback';
  if (state.loading) {
    await refreshCloudAuth();
  }
  if (!state.llmConfigured) return 'fallback';
  if (state.verified) return state.remaining > 0 ? 'verified' : 'fallback';
  if (sessionFallbackOptOut) return 'fallback';

  return new Promise<'verified' | 'fallback'>((resolve) => {
    pendingResolvers.push(resolve);
    promptState = { open: true, reason };
    notifyPrompt();
  });
}

export function updateCloudQuota(remaining?: number, dailyLimit?: number): void {
  if (typeof remaining !== 'number' && typeof dailyLimit !== 'number') return;
  patchState({
    ...(typeof remaining === 'number' ? { remaining: Math.max(0, remaining) } : {}),
    ...(typeof dailyLimit === 'number' ? { dailyLimit } : {}),
  });
}

function applyServerStatus(data: Partial<CloudAuthState>) {
  patchState({
    enabled: true,
    loading: false,
    verified: Boolean(data.verified),
    tier: data.tier,
    requiresCode: Boolean(data.requiresCode),
    turnstileEnabled: Boolean(data.turnstileEnabled),
    turnstileSiteKey: data.turnstileSiteKey,
    turnstileAction: data.turnstileAction || 'ai_unlock',
    llmConfigured: Boolean(data.llmConfigured),
    llmModel: data.llmModel || state.llmModel,
    voiceConfigured: Boolean(data.voiceConfigured),
    remaining: typeof data.remaining === 'number' ? data.remaining : state.remaining,
    dailyLimit: typeof data.dailyLimit === 'number' ? data.dailyLimit : state.dailyLimit,
    globalRemaining: typeof data.globalRemaining === 'number' ? data.globalRemaining : state.globalRemaining,
    sessionLabel: data.sessionLabel,
    error: undefined,
  });
}

export async function refreshCloudAuth(): Promise<CloudAuthState> {
  if (!isCloudRuntime()) return getCloudAuthSnapshot();
  patchState({ loading: true, error: undefined });
  try {
    const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as Partial<CloudAuthState>;
    applyServerStatus(data);
  } catch (err) {
    patchState({
      loading: false,
      error: err instanceof Error ? err.message : '无法连接云端鉴权服务',
    });
  }
  return getCloudAuthSnapshot();
}

export async function verifyCloudTurnstile(token: string): Promise<{ ok: boolean; error?: string; state: CloudAuthState }> {
  if (!isCloudRuntime()) {
    return { ok: false, error: '当前不是云端部署环境', state: getCloudAuthSnapshot() };
  }
  const trimmed = token.trim();
  if (!trimmed) {
    return { ok: false, error: '人机验证票据为空，请重试', state: getCloudAuthSnapshot() };
  }
  patchState({ loading: true, error: undefined });
  try {
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 'cf-turnstile-response': trimmed }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      status?: Partial<CloudAuthState>;
    };
    if (!res.ok || !data.ok) {
      const msg = data.error || `人机验证未通过（${res.status}）`;
      patchState({ loading: false, error: msg });
      return { ok: false, error: msg, state: getCloudAuthSnapshot() };
    }
    sessionFallbackOptOut = false;
    applyServerStatus({ ...data.status, verified: true });
    settlePending('verified');
    return { ok: true, state: getCloudAuthSnapshot() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '网络请求失败';
    patchState({ loading: false, error: msg });
    return { ok: false, error: msg, state: getCloudAuthSnapshot() };
  }
}

export async function verifyCloudCode(code: string): Promise<{ ok: boolean; error?: string; state: CloudAuthState }> {
  if (!isCloudRuntime()) {
    return { ok: false, error: '当前不是云端部署环境', state: getCloudAuthSnapshot() };
  }
  const trimmed = code.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入评委/体验口令', state: getCloudAuthSnapshot() };
  }
  patchState({ loading: true, error: undefined });
  try {
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: trimmed }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      status?: Partial<CloudAuthState>;
    };
    if (!res.ok || !data.ok) {
      const msg = data.error || `验证失败（${res.status}）`;
      patchState({ loading: false, error: msg });
      return { ok: false, error: msg, state: getCloudAuthSnapshot() };
    }
    sessionFallbackOptOut = false;
    applyServerStatus({ ...data.status, verified: true });
    settlePending('verified');
    return { ok: true, state: getCloudAuthSnapshot() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '网络请求失败';
    patchState({ loading: false, error: msg });
    return { ok: false, error: msg, state: getCloudAuthSnapshot() };
  }
}

export async function logoutCloudAuth(): Promise<CloudAuthState> {
  if (!isCloudRuntime()) return getCloudAuthSnapshot();
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  patchState({ verified: false, tier: undefined, remaining: 0, sessionLabel: undefined, error: undefined });
  return getCloudAuthSnapshot();
}

export function bootstrapCloudAuth(): void {
  if (bootstrapped || !isCloudRuntime()) return;
  bootstrapped = true;
  try {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code')?.trim();
    if (code) {
      url.searchParams.delete('code');
      window.history.replaceState({}, '', url.pathname + (url.search ? url.search : '') + url.hash);
      void verifyCloudCode(code);
      return;
    }
  } catch {
    // ignore URL parse error
  }
  void refreshCloudAuth();
}
