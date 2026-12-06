import {
  SESSION_COOKIE_NAME,
  TURNSTILE_UNLOCK_ACTION,
  buildClearSessionCookie,
  buildSessionCookie,
  checkAuthRateLimit,
  consumeQuota,
  getQuotaLimits,
  matchAccessCode,
  parseAccessCodes,
  parseExpectedHostnames,
  peekQuota,
  readCookie,
  recordAuthFailure,
  sessionTtlForTier,
  signSessionToken,
  verifySessionToken,
  verifyTurnstileToken,
  type SessionClaims,
} from './auth.js';
import { runCloudDiaryGenerate, runCloudLlmTurn, runCloudStockReview } from './llm.js';
import type { CloudAuthStatusDTO, CloudTurnContext, ExecutionContextLike, WorkerEnv } from './types.js';

const MAX_JSON_BODY_BYTES = 128 * 1024;
const DOUBAO_SPEECH_UPSTREAM = 'https://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue';

function json(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

async function readBoundedJson(request: Request): Promise<Record<string, unknown>> {
  const lenHeader = request.headers.get('content-length');
  if (lenHeader && Number.parseInt(lenHeader, 10) > MAX_JSON_BODY_BYTES) {
    throw new Error('PAYLOAD_TOO_LARGE');
  }
  const text = await request.text();
  if (text.length > MAX_JSON_BODY_BYTES) {
    throw new Error('PAYLOAD_TOO_LARGE');
  }
  if (!text.trim()) return {};
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_JSON');
  }
  return parsed as Record<string, unknown>;
}

function getClientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP')
    ?? request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
    ?? 'unknown';
}

function isSecureRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return true;
  }
}

async function resolveSession(request: Request, env: WorkerEnv): Promise<SessionClaims | null> {
  const secret = env.SESSION_SECRET?.trim();
  if (!secret) return null;
  const raw = readCookie(request, SESSION_COOKIE_NAME);
  if (!raw) return null;
  return verifySessionToken(raw, secret);
}

async function buildAuthStatus(env: WorkerEnv, session: SessionClaims | null, ip: string | null): Promise<CloudAuthStatusDTO> {
  const allowedCodes = parseAccessCodes(env.ACCESS_CODES);
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY?.trim() || undefined;
  const turnstileEnabled = Boolean(
    turnstileSiteKey
    && env.TURNSTILE_SECRET_KEY?.trim()
    && parseExpectedHostnames(env.TURNSTILE_HOSTNAMES).size > 0,
  );
  const effectiveTier = session?.tier ?? (turnstileEnabled ? 'turnstile' : 'code');
  const limits = getQuotaLimits(env, effectiveTier);
  const quota = await peekQuota(env.AUTH_KV, session?.sub ?? null, ip, limits);
  return {
    verified: Boolean(session),
    tier: session?.tier,
    requiresCode: !turnstileEnabled && allowedCodes.length > 0,
    turnstileEnabled,
    turnstileSiteKey: turnstileEnabled ? turnstileSiteKey : undefined,
    turnstileAction: TURNSTILE_UNLOCK_ACTION,
    llmConfigured: Boolean(env.ARK_API_KEY?.trim()),
    llmModel: env.ARK_MODEL?.trim() || 'doubao-seed-2-0-lite-260428',
    voiceConfigured: Boolean(env.DOUBAO_APP_ID?.trim() && env.DOUBAO_ACCESS_TOKEN?.trim()),
    remaining: session ? quota.remaining : 0,
    dailyLimit: limits.userLimit,
    globalRemaining: quota.globalRemaining,
    sessionLabel: session?.label,
  };
}

export async function handleWorkerFetch(
  request: Request,
  env: WorkerEnv,
  _ctx?: ExecutionContextLike,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (!pathname.startsWith('/api/')) {
    return env.ASSETS.fetch(request);
  }

  const route = pathname.slice('/api/'.length);

  try {
    if (route === 'health' && method === 'GET') {
      return json({
        ok: true,
        service: 'kanshan-demo',
        llmConfigured: Boolean(env.ARK_API_KEY?.trim()),
        turnstileConfigured: Boolean(env.TURNSTILE_SITE_KEY?.trim() && env.TURNSTILE_SECRET_KEY?.trim()),
        authConfigured: Boolean(env.SESSION_SECRET?.trim()),
        ts: Date.now(),
      });
    }

    if (route === 'auth/status' && method === 'GET') {
      const session = await resolveSession(request, env);
      return json(await buildAuthStatus(env, session, getClientIp(request)));
    }

    if (route === 'auth/logout' && method === 'POST') {
      return json(
        { ok: true },
        200,
        { 'Set-Cookie': buildClearSessionCookie(isSecureRequest(request)) },
      );
    }

    if (route === 'auth/verify' && method === 'POST') {
      const ip = getClientIp(request);
      const rate = await checkAuthRateLimit(env.AUTH_KV, ip);
      if (!rate.allowed) {
        console.log(JSON.stringify({ event: 'auth_rate_limited', ip }));
        return json({ ok: false, error: '尝试次数过多，请一小时后再试。' }, 429);
      }

      const secret = env.SESSION_SECRET?.trim();
      if (!secret) {
        return json({ ok: false, error: '服务端尚未配置 SESSION_SECRET。' }, 503);
      }

      const body = await readBoundedJson(request);
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const rawTurnstile = typeof body['cf-turnstile-response'] === 'string'
        ? body['cf-turnstile-response'].trim()
        : typeof body.turnstileToken === 'string'
          ? body.turnstileToken.trim()
          : '';
      const allowedCodes = parseAccessCodes(env.ACCESS_CODES);

      let tier: 'code' | 'turnstile' = 'turnstile';
      let label = '人机已验证';

      if (code) {
        const matched = await matchAccessCode(code, allowedCodes);
        if (!matched.ok) {
          await recordAuthFailure(env.AUTH_KV, ip);
          console.log(JSON.stringify({ event: 'auth_failed', reason: 'bad_code' }));
          return json({ ok: false, error: '评委/体验口令不正确，请检查后再试。' }, 401);
        }
        label = matched.label ?? 'judge';
        tier = 'code';
      } else if (rawTurnstile) {
        const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim() ?? '';
        const expectedHostnames = parseExpectedHostnames(env.TURNSTILE_HOSTNAMES);
        const verdict = await verifyTurnstileToken({
          token: rawTurnstile,
          secret: turnstileSecret,
          ip,
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          expectedHostnames,
          fetchImpl,
        });
        if (!verdict.ok) {
          await recordAuthFailure(env.AUTH_KV, ip);
          console.log(JSON.stringify({
            event: 'turnstile_failed',
            reason: verdict.reason,
            errorCodes: verdict.errorCodes,
          }));
          return json({ ok: false, error: '人机验证未通过或已过期，请重新验证。' }, 403);
        }
        label = '真人验证';
        tier = 'turnstile';
      } else {
        return json({ ok: false, error: '请先完成人机验证或输入评委提额码。' }, 400);
      }

      const sub = crypto.randomUUID();
      const ttl = sessionTtlForTier(tier);
      const token = await signSessionToken({ sub, label, tier }, secret);
      const nowSec = Math.floor(Date.now() / 1000);
      const claims: SessionClaims = {
        sub,
        label,
        tier,
        iat: nowSec,
        exp: nowSec + ttl,
      };
      const status = await buildAuthStatus(env, claims, ip);
      console.log(JSON.stringify({ event: 'auth_verified', tier, label }));
      return json(
        { ok: true, status },
        200,
        { 'Set-Cookie': buildSessionCookie(token, isSecureRequest(request), ttl) },
      );
    }

    // Authenticated cloud AI endpoints
    if (
      (route === 'turn' || route === 'call/reply' || route === 'diary/generate' || route === 'stock/review')
      && method === 'POST'
    ) {
      const session = await resolveSession(request, env);
      if (!session) {
        return json(
          { error: '请先完成人机验证再使用云端真实 AI。', code: 'AUTH_REQUIRED' },
          401,
        );
      }
      if (!env.ARK_API_KEY?.trim()) {
        return json(
          { error: '云端 LLM 密钥（ARK_API_KEY）尚未绑定。', code: 'LLM_NOT_CONFIGURED' },
          503,
        );
      }

      const ip = getClientIp(request);
      const limits = getQuotaLimits(env, session.tier);
      const quota = await consumeQuota(env.AUTH_KV, session.sub, ip, limits);
      if (!quota.allowed) {
        console.log(JSON.stringify({ event: 'quota_exceeded', reason: quota.reason, tier: session.tier }));
        return json(
          {
            error: quota.reason === 'global_limit'
              ? '今日站点云端体验总额度已满，已自动切回本地演示引擎。'
              : quota.reason === 'ip_limit'
                ? '当前网络今日免费人机体验次数已达上限，可输入评委码提额或使用本地演示引擎。'
                : '你今日的云端 AI 体验次数已用完，已自动切回本地演示引擎。',
            code: 'QUOTA_EXCEEDED',
            remaining: quota.remaining,
            dailyLimit: limits.userLimit,
          },
          429,
        );
      }

      const body = await readBoundedJson(request);
      const context = (body.context && typeof body.context === 'object')
        ? (body.context as CloudTurnContext)
        : undefined;

      if (route === 'turn' || route === 'call/reply') {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) {
          return json({ error: '输入内容不能为空。' }, 400);
        }
        const mode = route === 'call/reply' ? 'call' : 'chat';
        const result = await runCloudLlmTurn(env, { text, mode, context }, fetchImpl);
        console.log(JSON.stringify({
          event: 'llm_turn',
          mode,
          tools: result.toolCalls.map((t) => t.name),
          remaining: quota.remaining,
        }));
        return json({
          ...result,
          remaining: quota.remaining,
          dailyLimit: limits.userLimit,
        });
      }

      if (route === 'diary/generate') {
        const diary = await runCloudDiaryGenerate(env, context, fetchImpl);
        console.log(JSON.stringify({ event: 'llm_diary', remaining: quota.remaining }));
        return json({ ...diary, remaining: quota.remaining, dailyLimit: limits.userLimit });
      }

      if (route === 'stock/review') {
        const riskProfile = typeof body.riskProfile === 'string' ? body.riskProfile : undefined;
        const review = await runCloudStockReview(env, context, riskProfile, fetchImpl);
        console.log(JSON.stringify({ event: 'llm_stock_review', remaining: quota.remaining }));
        return json({ ...review, remaining: quota.remaining, dailyLimit: limits.userLimit });
      }
    }

    if (route === 'voice/ws' && method === 'GET') {
      const session = await resolveSession(request, env);
      if (!session) {
        return json({ error: '未验证会话无法建立语音通道。', code: 'AUTH_REQUIRED' }, 401);
      }
      const appId = env.DOUBAO_APP_ID?.trim();
      const accessToken = env.DOUBAO_ACCESS_TOKEN?.trim();
      if (!appId || !accessToken) {
        return json({ error: '尚未配置豆包实时语音凭证。', code: 'VOICE_NOT_CONFIGURED' }, 503);
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return json({ error: 'Expected WebSocket upgrade' }, 426);
      }
      const upstreamHeaders = new Headers({
        Upgrade: 'websocket',
        'X-Api-App-ID': appId,
        'X-Api-Access-Key': accessToken,
        'X-Api-Resource-Id': env.DOUBAO_RESOURCE_ID?.trim() || 'volc.speech.dialog',
      });
      return fetchImpl(DOUBAO_SPEECH_UPSTREAM, { headers: upstreamHeaders });
    }

    return json({ error: `Unknown API route: /api/${route}` }, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === 'PAYLOAD_TOO_LARGE') {
      return json({ error: '请求体过大。' }, 413);
    }
    if (message === 'INVALID_JSON' || err instanceof SyntaxError) {
      return json({ error: 'JSON 格式错误。' }, 400);
    }
    console.error(JSON.stringify({ event: 'api_error', route, error: message }));
    return json({ error: '云端服务暂时波动，请稍后重试。', code: 'UPSTREAM_ERROR' }, 502);
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContextLike): Promise<Response> {
    return handleWorkerFetch(request, env, ctx);
  },
};
