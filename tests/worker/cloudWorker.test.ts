import { describe, expect, it, vi } from 'vitest';
import { GUIDED_STEPS } from '../../src/renderer/demo/guidedTour.js';
import { handleWorkerFetch } from '../../worker/index.js';
import type { KvNamespaceLike, WorkerEnv } from '../../worker/types.js';

function createMemoryKv(): KvNamespaceLike {
  const store = new Map<string, string>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function createEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    ASSETS: {
      fetch: async () => new Response('<html>static-ok</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    },
    AUTH_KV: createMemoryKv(),
    ARK_API_KEY: 'test-ark-key',
    ARK_MODEL: 'doubao-seed-2-0-lite-260428',
    ARK_BASE_URL: 'https://ark.cn-beijing.volces.com/api/v3',
    ACCESS_CODES: 'JUDGE2026,BACKUP99',
    SESSION_SECRET: 'super-secret-signing-key-for-tests-only',
    TURNSTILE_SITE_KEY: '0x4AAAAAAGi10BPK4OoqDQCK',
    TURNSTILE_HOSTNAMES: 'kanshan.juehuojue.com',
    TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    DAILY_GUEST_LIMIT: '2',
    DAILY_USER_LIMIT: '3',
    DAILY_GLOBAL_LIMIT: '5',
    ...overrides,
  };
}

function extractCookiePair(res: Response): string {
  const raw = res.headers.get('Set-Cookie') ?? '';
  return raw.split(';')[0] ?? '';
}

describe('guided tour order', () => {
  it('leads with proactive call spotlight on real controls and follows the product plan sequence', () => {
    expect(GUIDED_STEPS.map((s) => s.id)).toEqual([
      'call-trigger',
      'call-accept',
      'call-zhihu',
      'sync-focus',
      'nav-memory',
      'nav-stock',
      'nav-journal',
      'desk-reader',
    ]);
    expect(GUIDED_STEPS.every((s) => s.targetSelector.startsWith('[data-tour="'))).toBe(true);
    expect(GUIDED_STEPS[0].audioNote).toContain('TTS');
  });
});

describe('Cloudflare Worker API & Turnstile protection', () => {
  it('serves static assets for non-api routes and reports Turnstile readiness in auth status', async () => {
    const env = createEnv();
    const page = await handleWorkerFetch(new Request('https://kanshan.juehuojue.com/'), env);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('static-ok');

    const statusRes = await handleWorkerFetch(new Request('https://kanshan.juehuojue.com/api/auth/status'), env);
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      verified: false,
      requiresCode: false,
      turnstileEnabled: true,
      turnstileSiteKey: '0x4AAAAAAGi10BPK4OoqDQCK',
      turnstileAction: 'ai_unlock',
      llmConfigured: true,
    });
  });

  it('blocks all 4 token-spending endpoints when unverified without touching upstream LLM', async () => {
    const env = createEnv();
    const mockFetch = vi.fn<typeof fetch>();
    const endpoints = [
      ['/api/turn', { text: '你好' }],
      ['/api/call/reply', { text: '查热榜' }],
      ['/api/diary/generate', {}],
      ['/api/stock/review', {}],
    ] as const;

    for (const [path, payload] of endpoints) {
      const res = await handleWorkerFetch(
        new Request(`https://kanshan.juehuojue.com${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        env,
        undefined,
        mockFetch,
      );
      expect(res.status).toBe(401);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('verifies Turnstile with canonical siteverify (success + action + hostname) and fails closed on mismatch or replay', async () => {
    const env = createEnv();

    // 1) Action mismatch -> 403
    const badActionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, action: 'wrong_action', hostname: 'kanshan.juehuojue.com' }), { status: 200 }),
    );
    const r1 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.1' },
        body: JSON.stringify({ 'cf-turnstile-response': 'tok-1' }),
      }),
      env,
      undefined,
      badActionFetch,
    );
    expect(r1.status).toBe(403);

    // 2) Hostname mismatch (localhost rejected in production allowlist) -> 403
    const badHostFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, action: 'ai_unlock', hostname: 'localhost' }), { status: 200 }),
    );
    const r2 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.1' },
        body: JSON.stringify({ 'cf-turnstile-response': 'tok-2' }),
      }),
      env,
      undefined,
      badHostFetch,
    );
    expect(r2.status).toBe(403);

    // 3) Network failure -> fail closed 403
    const netErrFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('network down'));
    const r3 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.1' },
        body: JSON.stringify({ 'cf-turnstile-response': 'tok-3' }),
      }),
      env,
      undefined,
      netErrFetch,
    );
    expect(r3.status).toBe(403);

    // 4) Valid Turnstile -> 200 + HttpOnly Secure cookie (tier: turnstile, 12h)
    const okFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, action: 'ai_unlock', hostname: 'kanshan.juehuojue.com' }), { status: 200 }),
    );
    const r4 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.2' },
        body: JSON.stringify({ 'cf-turnstile-response': 'tok-valid' }),
      }),
      env,
      undefined,
      okFetch,
    );
    expect(r4.status).toBe(200);
    expect(r4.headers.get('Set-Cookie')).toContain('Max-Age=43200');
    expect(await r4.json()).toMatchObject({
      ok: true,
      status: { verified: true, tier: 'turnstile', remaining: 2, dailyLimit: 2 },
    });

    // 5) Replayed token rejected by siteverify -> 403
    const replayFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, 'error-codes': ['timeout-or-duplicate'] }), { status: 200 }),
    );
    const r5 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.2' },
        body: JSON.stringify({ 'cf-turnstile-response': 'tok-valid' }),
      }),
      env,
      undefined,
      replayFetch,
    );
    expect(r5.status).toBe(403);
  });

  it('enforces IP-level daily quota even if a guest clears cookies and re-verifies Turnstile', async () => {
    const env = createEnv({ DAILY_GUEST_LIMIT: '20', DAILY_GLOBAL_LIMIT: '100' });
    // ipLimit = max(guestLimit, 20) = 20; verify with DAILY_GUEST_LIMIT=1 vs 20? Better test ipLimit directly by setting DAILY_GUEST_LIMIT=20 and checking shared IP counter across two sessions.
    const kv = createMemoryKv();
    const sharedEnv = createEnv({ AUTH_KV: kv, DAILY_GUEST_LIMIT: '20', DAILY_GLOBAL_LIMIT: '100' });
    const siteverifyOk = () => new Response(
      JSON.stringify({ success: true, action: 'ai_unlock', hostname: 'kanshan.juehuojue.com' }),
      { status: 200 },
    );
    const llmOk = () => new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: '刘看山听见了。' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

    const v1 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
        body: JSON.stringify({ 'cf-turnstile-response': 't1' }),
      }),
      sharedEnv,
      undefined,
      vi.fn<typeof fetch>().mockResolvedValueOnce(siteverifyOk()),
    );
    const cookie1 = extractCookiePair(v1);

    // Spend 1 turn on session 1 from 203.0.113.9
    const t1 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', Cookie: cookie1 },
        body: JSON.stringify({ text: '你好' }),
      }),
      sharedEnv,
      undefined,
      vi.fn<typeof fetch>().mockResolvedValueOnce(llmOk()),
    );
    expect(t1.status).toBe(200);
    expect(await t1.json()).toMatchObject({ remaining: 19 });

    // Clear cookie & create a fresh Turnstile session from the SAME IP: remaining reflects prior IP usage (19, not 20!)
    const v2 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
        body: JSON.stringify({ 'cf-turnstile-response': 't2' }),
      }),
      sharedEnv,
      undefined,
      vi.fn<typeof fetch>().mockResolvedValueOnce(siteverifyOk()),
    );
    expect(v2.status).toBe(200);
    expect(await v2.json()).toMatchObject({
      ok: true,
      status: { verified: true, remaining: 19 },
    });
  });

  it('executes Zhihu tool calls during a cloud voice call and elevates quota with judge passcode', async () => {
    const env = createEnv({ DAILY_USER_LIMIT: '2' });
    const verifyRes = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'JUDGE2026' }),
      }),
      env,
    );
    expect(verifyRes.status).toBe(200);
    const cookie = extractCookiePair(verifyRes);

    const mockFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'tc-1', type: 'function', function: { name: 'hot_topics', arguments: '{"keywords":["大厂"]}' } },
                { id: 'tc-2', type: 'function', function: { name: 'write_draft', arguments: '{"note":"补记现金流与留任视角","citation":"c3"}' } },
              ],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '刘看山刚调了知乎热榜并把现金流视角写进草稿第一节，引用标作 [c3]。',
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          choices: [{
            message: { role: 'assistant', content: '刘看山在听，今天也稳稳陪着。' },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      );

    const callRes = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/call/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: '通话里帮我查下热榜并写进草稿' }),
      }),
      env,
      undefined,
      mockFetch,
    );
    expect(callRes.status).toBe(200);
    const callData = (await callRes.json()) as {
      reply: string;
      toolCalls: Array<{ name: string; ok: boolean }>;
      draftOps?: Array<{ note: string }>;
      remaining: number;
      openTab?: string;
    };
    expect(callData.reply).toContain('刘看山');
    expect(callData.toolCalls.map((t) => t.name)).toEqual(['hot_topics', 'write_draft']);
    expect(callData.draftOps?.[0]?.note).toContain('现金流');
    expect(callData.openTab).toBe('draft');
    expect(callData.remaining).toBe(1);

    const turn2 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: '你好' }),
      }),
      env,
      undefined,
      mockFetch,
    );
    expect(turn2.status).toBe(200);

    const turn3 = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: '再来一句' }),
      }),
      env,
      undefined,
      mockFetch,
    );
    expect(turn3.status).toBe(429);
  });

  it('intercepts crisis phrases before calling upstream LLM', async () => {
    const env = createEnv();
    const verifyRes = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'JUDGE2026' }),
      }),
      env,
    );
    const cookie = extractCookiePair(verifyRes);
    const mockFetch = vi.fn<typeof fetch>();

    const res = await handleWorkerFetch(
      new Request('https://kanshan.juehuojue.com/api/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ text: '我真的不想活了' }),
      }),
      env,
      undefined,
      mockFetch,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ crisis: true, reply: expect.stringContaining('12356') });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
