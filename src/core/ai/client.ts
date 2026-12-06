import {
  APICallError, generateText, jsonSchema, RetryError, stepCountIs, tool, type ModelMessage,
} from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { ArkError, type ArkClient, type ChatMessage, type ChatResult } from '../net/ark.js';
import type { TextGenClient } from '../persona.js';
import type { ToolDef } from '../tools/pool.js';
import type { VisionClient } from '../tools/vision.js';

export type { VisionClient } from '../tools/vision.js';

export interface SdkChatMessage extends ChatMessage {
  images?: string[];
}

export interface SdkUsageEvent {
  model: string;
  operation: 'chat' | 'complete' | 'vision';
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  durationMs: number;
  ok: boolean;
}

export interface SdkArkClient extends ArkClient, TextGenClient, VisionClient {
  chat(input: { messages: SdkChatMessage[]; tools?: ToolDef[] }): Promise<ChatResult>;
}

type ProtocolToolCall = {
  id: string;
  function: { name: string; arguments: string };
};

function toModelMessages(messages: SdkChatMessage[]): ModelMessage[] {
  const toolNames = new Map<string, string>();
  return messages.map((message): ModelMessage => {
    const { role, content = '' } = message;
    switch (role) {
      case 'system':
        return { role, content };
      case 'user':
        return message.images?.length
          ? { role, content: [
            { type: 'text', text: content },
            ...message.images.map((url) => ({ type: 'file' as const, mediaType: 'image', data: new URL(url) })),
          ] }
          : { role, content };
      case 'assistant': {
        const calls = (message.tool_calls ?? []) as ProtocolToolCall[];
        if (!calls.length) return { role, content };
        return { role, content: [
          { type: 'text', text: content },
          ...calls.map((call) => {
            toolNames.set(call.id, call.function.name);
            return {
              type: 'tool-call' as const,
              toolCallId: call.id,
              toolName: call.function.name,
              input: call.function.arguments || '{}',
            };
          }),
        ] };
      }
      case 'tool': {
        const id = message.tool_call_id;
        const toolName = id && toolNames.get(id);
        if (!toolName) throw new Error('Ark tool result is missing a matching assistant tool call');
        return {
          role,
          content: [{
            type: 'tool-result',
            toolCallId: id,
            toolName,
            output: { type: 'text', value: content },
          }],
        };
      }
    }
  });
}

export function createSdkArkClient(opts: {
  apiKey: string;
  model?: string;
  baseURL?: string;
  fetch?: typeof fetch;
  onUsage?: (event: SdkUsageEvent) => void;
}): SdkArkClient {
  const modelId = opts.model ?? 'doubao-seed-2-0-lite-260428';
  const baseFetch = opts.fetch ?? globalThis.fetch;
  const arkFetch: typeof fetch = async (input, init) => {
    if (typeof init?.body === 'string') {
      try {
        const parsed = JSON.parse(init.body) as Record<string, unknown>;
        if (!('thinking' in parsed)) {
          parsed.thinking = { type: 'disabled' };
          return baseFetch(input, { ...init, body: JSON.stringify(parsed) });
        }
      } catch {
        // Non-JSON body passes through untouched.
      }
    }
    return baseFetch(input, init);
  };

  const provider = createOpenAICompatible({
    name: 'ark',
    apiKey: opts.apiKey,
    baseURL: opts.baseURL ?? 'https://ark.cn-beijing.volces.com/api/v3',
    fetch: arkFetch,
  });
  const model = provider.chatModel(modelId);

  function emitUsage(event: SdkUsageEvent): void {
    if (!opts.onUsage) return;
    try {
      opts.onUsage(event);
    } catch {
      // Telemetry callbacks must never break model inference.
    }
  }

  async function generate(
    operation: SdkUsageEvent['operation'],
    options: {
      messages: ModelMessage[];
      tools?: ReturnType<typeof toSdkTools>;
      temperature?: number;
      maxOutputTokens?: number;
    },
  ) {
    if (!opts.apiKey) throw new ArkError('ark api key missing');
    const startedAt = Date.now();
    try {
      const result = await generateText({
        model,
        ...options,
        allowSystemInMessages: true,
        stopWhen: stepCountIs(1),
        maxRetries: 1,
        timeout: { stepMs: 20_000 },
      });
      const usage = result.usage;
      const inputTokens = usage?.inputTokens ?? 0;
      const outputTokens = usage?.outputTokens ?? 0;
      const cachedTokens = usage?.inputTokenDetails?.cacheReadTokens ?? 0;
      const reasoningTokens = usage?.outputTokenDetails?.reasoningTokens ?? 0;
      const totalTokens = usage?.totalTokens ?? (inputTokens + outputTokens);
      emitUsage({
        model: modelId,
        operation,
        inputTokens,
        outputTokens,
        cachedTokens,
        reasoningTokens,
        totalTokens,
        durationMs: Math.max(0, Date.now() - startedAt),
        ok: true,
      });
      return result;
    } catch (error) {
      emitUsage({
        model: modelId,
        operation,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        durationMs: Math.max(0, Date.now() - startedAt),
        ok: false,
      });
      const cause = RetryError.isInstance(error) ? error.lastError : error;
      const status = APICallError.isInstance(cause) ? cause.statusCode : undefined;
      throw new ArkError(
        status === undefined ? (cause instanceof Error ? cause.message : String(cause)) : 'ark http ' + status,
        status,
      );
    }
  }

  return {
    async chat({ messages, tools = [] }) {
      const result = await generate('chat', { messages: toModelMessages(messages), tools: toSdkTools(tools) });
      return {
        content: result.text,
        toolCalls: result.toolCalls.map((call) => ({
          id: call.toolCallId,
          name: call.toolName,
          args: call.dynamic && call.invalid && typeof call.input === 'string'
            ? call.input
            : JSON.stringify(call.input ?? {}),
        })),
      };
    },
    async complete({ system, prompt, temperature, maxTokens }) {
      const messages: ModelMessage[] = [];
      if (system !== undefined) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: prompt });
      return (await generate('complete', { messages, temperature, maxOutputTokens: maxTokens })).text;
    },
    async describeImage({ imageDataUrl, question }) {
      const messages = toModelMessages([{ role: 'user', content: question, images: [imageDataUrl] }]);
      return (await generate('vision', { messages })).text;
    },
  };
}

function toSdkTools(defs: ToolDef[]) {
  return Object.fromEntries(defs.map(({ name, description, schema }) => [
    name,
    tool({ description, inputSchema: jsonSchema(schema as Parameters<typeof jsonSchema>[0]) }),
  ]));
}
