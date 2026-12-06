import type { MemoryKind, ToolCallTraceDTO, TurnResponse } from '../src/shared/apiTypes.js';

export interface KvNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface FetcherLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface WorkerEnv {
  ASSETS: FetcherLike;
  AUTH_KV?: KvNamespaceLike;
  ARK_API_KEY?: string;
  ARK_MODEL?: string;
  ARK_BASE_URL?: string;
  ACCESS_CODES?: string;
  SESSION_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_HOSTNAMES?: string;
  TURNSTILE_SECRET_KEY?: string;
  DAILY_GUEST_LIMIT?: string;
  DAILY_USER_LIMIT?: string;
  DAILY_GLOBAL_LIMIT?: string;
  DOUBAO_APP_ID?: string;
  DOUBAO_ACCESS_TOKEN?: string;
  DOUBAO_RESOURCE_ID?: string;
}

export interface CloudAuthStatusDTO {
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
}

export interface CloudMemoryOp {
  kind: MemoryKind;
  subject: string;
  content: string;
}

export interface CloudDraftOp {
  title?: string;
  note: string;
  citation?: string;
}

export interface CloudTurnContext {
  memories?: Array<{ kind: string; subject: string; content: string }>;
  boundaries?: string[];
  draftTitles?: string[];
  holdings?: Array<{ symbol: string; name: string; dayChangePct?: number; floatPnl?: number }>;
  recentMessages?: Array<{ role: 'user' | 'assistant'; text: string }>;
  activeStep?: string;
  callScene?: string;
}

export interface CloudTurnResult extends TurnResponse {
  remaining?: number;
  dailyLimit?: number;
  memoryOps?: CloudMemoryOp[];
  draftOps?: CloudDraftOp[];
  openTab?: 'zhihu' | 'draft' | 'memory' | 'stock' | 'journal';
  toolCalls: ToolCallTraceDTO[];
}
