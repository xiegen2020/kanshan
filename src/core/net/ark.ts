import type { ToolDef } from '../tools/pool.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  args: string;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
}

export class ArkError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'ArkError';
  }
}

export interface ArkOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

const DEFAULT_BASE = 'https://ark.cn-beijing.volces.com/api/v3';
const DEFAULT_MODEL = 'doubao-seed-1-6-250615';

interface ToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

/** 流式下 tool_calls 会按 index 分片到达，arguments 是字符串片段，必须拼完再 JSON.parse */
export function mergeToolCalls(deltas: ToolCallDelta[]): ToolCall[] {
  const byIndex = new Map<number, ToolCall>();
  for (const d of deltas) {
    const i = d.index ?? 0;
    const cur = byIndex.get(i) ?? { id: '', name: '', args: '' };
    if (d.id) cur.id = d.id;
    if (d.function?.name) cur.name = d.function.name;
    if (d.function?.arguments) cur.args += d.function.arguments;
    byIndex.set(i, cur);
  }
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

export function createArkClient(opts: ArkOptions) {
  const base = opts.baseUrl ?? DEFAULT_BASE;
  const model = opts.model ?? DEFAULT_MODEL;
  const doFetch = opts.fetchImpl ?? fetch;
  const maxRetries = opts.maxRetries ?? 1;
  const timeoutMs = opts.timeoutMs ?? 20_000;

  async function once(messages: ChatMessage[], tools: ToolDef[]): Promise<ChatResult> {
    const body: Record<string, unknown> = { model, messages };
    if (tools.length) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.schema },
      }));
    }

    // 没有超时 = 对端挂起时整轮无限等待（验收要求"不卡死"）
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) throw new ArkError(`ark http ${res.status}`, res.status);

    const data = (await res.json()) as {
      choices?: { message?: { content?: string; tool_calls?: ToolCallDelta[] } }[];
    };
    const msg = data.choices?.[0]?.message ?? {};
    const toolCalls = msg.tool_calls
      ? mergeToolCalls(msg.tool_calls.map((c, i) => ({ index: i, ...c })))
      : [];
    return { content: msg.content ?? '', toolCalls };
  }

  return {
    async chat(input: { messages: ChatMessage[]; tools?: ToolDef[] }): Promise<ChatResult> {
      if (!opts.apiKey) throw new ArkError('ark api key missing');
      const tools = input.tools ?? [];
      let lastErr: unknown;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          return await once(input.messages, tools);
        } catch (e) {
          lastErr = e;
          // 4xx 是请求本身有问题，重试没意义（400/401 一重试还是错）
          if (e instanceof ArkError && e.status !== undefined && e.status < 500) break;
        }
      }
      throw lastErr instanceof ArkError
        ? lastErr
        : new ArkError(lastErr instanceof Error ? lastErr.message : String(lastErr));
    },
  };
}

export type ArkClient = ReturnType<typeof createArkClient>;
