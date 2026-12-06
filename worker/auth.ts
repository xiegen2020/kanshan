import type { KvNamespaceLike, WorkerEnv } from './types.js';

export const SESSION_COOKIE_NAME = 'kanshan_session';
export const TURNSTILE_UNLOCK_ACTION = 'ai_unlock';
const CODE_SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const TURNSTILE_SESSION_TTL_SEC = 12 * 60 * 60;
const AUTH_FAIL_WINDOW_SEC = 60 * 60;
const MAX_AUTH_FAILS_PER_HOUR = 15;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface SessionClaims {
  sub: string;
  label: string;
  tier: 'code' | 'turnstile';
  iat: number;
  exp: number;
}

export function parseAccessCodes(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[\r\n,;]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function parseExpectedHostnames(raw?: string): Set<string> {
  return new Set(
    String(raw ?? '')
      .split(/[\r\n,;]+/)
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host.length > 0),
  );
}

async function sha256(value: string): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return new Uint8Array(buf);
}

async function shortHashHex(value: string): Promise<string> {
  const digest = await sha256(value);
  return Array.from(digest.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function matchAccessCode(
  candidate: string,
  allowedCodes: string[],
): Promise<{ ok: boolean; label?: string }> {
  const trimmed = candidate.trim();
  if (!trimmed || allowedCodes.length === 0) return { ok: false };
  const candidateDigest = await sha256(trimmed);
  let matchedIndex = -1;
  for (let i = 0; i < allowedCodes.length; i++) {
    const allowedDigest = await sha256(allowedCodes[i]);
    if (constantTimeEqualBytes(candidateDigest, allowedDigest)) {
      matchedIndex = i;
    }
  }
  if (matchedIndex < 0) return { ok: false };
  const matched = allowedCodes[matchedIndex];
  const label = matched.length <= 4
    ? `code#${matchedIndex + 1}`
    : `${matched.slice(0, 2)}***${matched.slice(-2)}`;
  return { ok: true, label };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

export function sessionTtlForTier(tier: 'code' | 'turnstile'): number {
  return tier === 'turnstile' ? TURNSTILE_SESSION_TTL_SEC : CODE_SESSION_TTL_SEC;
}

export async function signSessionToken(
  claims: Omit<SessionClaims, 'iat' | 'exp'>,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const ttl = sessionTtlForTier(claims.tier);
  const payload: SessionClaims = {
    ...claims,
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const body = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(body)));
  return `${body}.${toBase64Url(sig)}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<SessionClaims | null> {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sigPart] = parts;
  const providedSig = fromBase64Url(sigPart);
  if (!providedSig) return null;
  const key = await importHmacKey(secret);
  const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(body)));
  if (!constantTimeEqualBytes(providedSig, expectedSig)) return null;
  const rawBytes = fromBase64Url(body);
  if (!rawBytes) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(rawBytes)) as Partial<SessionClaims>;
    if (!parsed.sub || !parsed.exp || typeof parsed.exp !== 'number') return null;
    if (parsed.exp <= nowSec) return null;
    return {
      sub: String(parsed.sub),
      label: String(parsed.label ?? 'human'),
      tier: parsed.tier === 'turnstile' ? 'turnstile' : 'code',
      iat: Number(parsed.iat ?? nowSec),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(token: string, isSecure: boolean, ttlSec = TURNSTILE_SESSION_TTL_SEC): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${ttlSec}`,
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}

export function buildClearSessionCookie(isSecure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}

export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number.parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function utcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getQuotaLimits(env: WorkerEnv, tier: 'code' | 'turnstile' = 'turnstile'): {
  userLimit: number;
  ipLimit: number;
  globalLimit: number;
} {
  const codeLimit = parsePositiveInt(env.DAILY_USER_LIMIT, 60);
  const guestLimit = parsePositiveInt(env.DAILY_GUEST_LIMIT, 15);
  const userLimit = tier === 'turnstile' ? guestLimit : codeLimit;
  const ipLimit = tier === 'turnstile' ? Math.max(guestLimit, 20) : Math.max(codeLimit * 3, 180);
  const globalLimit = parsePositiveInt(env.DAILY_GLOBAL_LIMIT, 2000);
  return { userLimit, ipLimit, globalLimit };
}

export async function peekQuota(
  kv: KvNamespaceLike | undefined,
  sessionId: string | null,
  ip: string | null,
  limits: { userLimit: number; ipLimit: number; globalLimit: number },
  day = utcDayKey(),
): Promise<{ remaining: number; globalRemaining: number }> {
  if (!kv) {
    return { remaining: limits.userLimit, globalRemaining: limits.globalLimit };
  }
  const ipKey = ip && ip !== 'unknown' ? `quota:ip:${day}:${await shortHashHex(ip)}` : null;
  const [userRaw, ipRaw, globalRaw] = await Promise.all([
    sessionId ? kv.get(`quota:u:${day}:${sessionId}`) : Promise.resolve('0'),
    ipKey ? kv.get(ipKey) : Promise.resolve('0'),
    kv.get(`quota:g:${day}`),
  ]);
  const usedUser = Number.parseInt(userRaw ?? '0', 10) || 0;
  const usedIp = Number.parseInt(ipRaw ?? '0', 10) || 0;
  const usedGlobal = Number.parseInt(globalRaw ?? '0', 10) || 0;
  const userLeft = Math.max(0, limits.userLimit - usedUser);
  const ipLeft = Math.max(0, limits.ipLimit - usedIp);
  return {
    remaining: Math.min(userLeft, ipLeft),
    globalRemaining: Math.max(0, limits.globalLimit - usedGlobal),
  };
}

export async function consumeQuota(
  kv: KvNamespaceLike | undefined,
  sessionId: string,
  ip: string | null,
  limits: { userLimit: number; ipLimit: number; globalLimit: number },
  day = utcDayKey(),
): Promise<{
  allowed: boolean;
  remaining: number;
  globalRemaining: number;
  reason?: 'user_limit' | 'ip_limit' | 'global_limit';
}> {
  if (!kv) {
    return { allowed: true, remaining: limits.userLimit - 1, globalRemaining: limits.globalLimit - 1 };
  }
  const userKey = `quota:u:${day}:${sessionId}`;
  const ipKey = ip && ip !== 'unknown' ? `quota:ip:${day}:${await shortHashHex(ip)}` : null;
  const globalKey = `quota:g:${day}`;
  const [userRaw, ipRaw, globalRaw] = await Promise.all([
    kv.get(userKey),
    ipKey ? kv.get(ipKey) : Promise.resolve('0'),
    kv.get(globalKey),
  ]);
  const usedUser = Number.parseInt(userRaw ?? '0', 10) || 0;
  const usedIp = Number.parseInt(ipRaw ?? '0', 10) || 0;
  const usedGlobal = Number.parseInt(globalRaw ?? '0', 10) || 0;

  if (usedGlobal >= limits.globalLimit) {
    return {
      allowed: false,
      remaining: Math.min(Math.max(0, limits.userLimit - usedUser), Math.max(0, limits.ipLimit - usedIp)),
      globalRemaining: 0,
      reason: 'global_limit',
    };
  }
  if (usedIp >= limits.ipLimit) {
    return {
      allowed: false,
      remaining: 0,
      globalRemaining: Math.max(0, limits.globalLimit - usedGlobal),
      reason: 'ip_limit',
    };
  }
  if (usedUser >= limits.userLimit) {
    return {
      allowed: false,
      remaining: 0,
      globalRemaining: Math.max(0, limits.globalLimit - usedGlobal),
      reason: 'user_limit',
    };
  }

  const nextUser = usedUser + 1;
  const nextIp = usedIp + 1;
  const nextGlobal = usedGlobal + 1;
  const writes = [
    kv.put(userKey, String(nextUser), { expirationTtl: 172_800 }),
    kv.put(globalKey, String(nextGlobal), { expirationTtl: 172_800 }),
  ];
  if (ipKey) writes.push(kv.put(ipKey, String(nextIp), { expirationTtl: 172_800 }));
  await Promise.all(writes);

  return {
    allowed: true,
    remaining: Math.min(Math.max(0, limits.userLimit - nextUser), Math.max(0, limits.ipLimit - nextIp)),
    globalRemaining: Math.max(0, limits.globalLimit - nextGlobal),
  };
}

export async function checkAuthRateLimit(
  kv: KvNamespaceLike | undefined,
  ip: string,
): Promise<{ allowed: boolean; attempts: number }> {
  if (!kv || !ip) return { allowed: true, attempts: 0 };
  const hourBucket = new Date().toISOString().slice(0, 13);
  const raw = await kv.get(`authfail:${hourBucket}:${await shortHashHex(ip)}`);
  const attempts = Number.parseInt(raw ?? '0', 10) || 0;
  return { allowed: attempts < MAX_AUTH_FAILS_PER_HOUR, attempts };
}

export async function recordAuthFailure(kv: KvNamespaceLike | undefined, ip: string): Promise<void> {
  if (!kv || !ip) return;
  const hourBucket = new Date().toISOString().slice(0, 13);
  const key = `authfail:${hourBucket}:${await shortHashHex(ip)}`;
  const current = Number.parseInt((await kv.get(key)) ?? '0', 10) || 0;
  await kv.put(key, String(current + 1), { expirationTtl: AUTH_FAIL_WINDOW_SEC });
}

export interface TurnstileSiteverifyVerdict {
  ok: boolean;
  reason?: string;
  errorCodes?: string[];
  hostname?: string;
  action?: string;
}

/**
 * Canonical Cloudflare Turnstile server-side Siteverify (fail-closed):
 * requires success === true, exact action match, and hostname in deployment allowlist.
 */
export async function verifyTurnstileToken(input: {
  token: string;
  secret: string;
  ip: string | null;
  expectedAction: string;
  expectedHostnames: Set<string>;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileSiteverifyVerdict> {
  const { token, secret, ip, expectedAction, expectedHostnames } = input;
  const fetchImpl = input.fetchImpl ?? fetch;

  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: 'invalid_token_format' };
  }
  if (!secret || expectedHostnames.size === 0) {
    return { ok: false, reason: 'misconfigured_server' };
  }

  let result: {
    success?: boolean;
    action?: string;
    hostname?: string;
    'error-codes'?: string[];
  };
  try {
    const body = new URLSearchParams({
      secret,
      response: token,
    });
    if (ip && ip !== 'unknown') {
      body.set('remoteip', ip);
    }
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body,
    });
    if (!res.ok) {
      return { ok: false, reason: `siteverify_http_${res.status}` };
    }
    result = (await res.json()) as typeof result;
  } catch {
    return { ok: false, reason: 'siteverify_network_error' };
  }

  const normalizedHost = typeof result.hostname === 'string' ? result.hostname.trim().toLowerCase() : '';
  if (!result.success) {
    return {
      ok: false,
      reason: 'siteverify_rejected',
      errorCodes: result['error-codes'] ?? [],
      hostname: normalizedHost,
      action: result.action,
    };
  }
  if (result.action !== expectedAction) {
    return {
      ok: false,
      reason: 'action_mismatch',
      hostname: normalizedHost,
      action: result.action,
    };
  }
  if (!expectedHostnames.has(normalizedHost)) {
    return {
      ok: false,
      reason: 'hostname_mismatch',
      hostname: normalizedHost,
      action: result.action,
    };
  }

  return { ok: true, hostname: normalizedHost, action: result.action };
}
