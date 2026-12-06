import { describe, expect, it, vi } from 'vitest';
import { createSdkArkClient } from '../../../src/core/ai/client.js';
import { ArkError, type ArkClient } from '../../../src/core/net/ark.js';
import type { ToolDef } from '../../../src/core/tools/pool.js';

const image = 'data:image/png;base64,aW1hZ2U=';
const echo: ToolDef = {
  name: 'echo',
  layer: 'L0',
  description: 'Echo text',
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  run: async () => { throw new Error('Tool execution belongs to the caller'); },
};

function reply(message: Record<string, unknown>) {
  return Response.json({
    id: 'chat-1',
    model: 'doubao-seed-2-0-lite-260428',
    created: 1,
    choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  });
}

describe('Ark SDK adapter', () => {
  it('sends a multimodal user message to the default Ark chat endpoint', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      reply({ role: 'assistant', content: 'Some pixels' }),
    );
    const ark = createSdkArkClient({ apiKey: 'example', fetch });

    await expect(ark.chat({ messages: [{ role: 'user', content: 'What is this?', images: [image] }] }))
      .resolves.toEqual({ content: 'Some pixels', toolCalls: [] });

    const [url, request] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://ark.cn-beijing.volces.com/api/v3/chat/completions');
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer example');
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: 'doubao-seed-2-0-lite-260428',
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'What is this?' },
        { type: 'image_url', image_url: { url: image } },
      ] }],
    });
  });

  it('returns the model tool call for the caller to execute and sends its result as history', async () => {
    const call = { id: 'e1', type: 'function', function: { name: 'echo', arguments: '{"text":"hi"}' } };
    const run = vi.fn(echo.run);
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(reply({ role: 'assistant', content: null, tool_calls: [call] }))
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'Got it' }));
    const ark: ArkClient = createSdkArkClient({
      apiKey: 'example', fetch, baseURL: 'https://provider.example/v1/', model: 'custom',
    });

    const user = { role: 'user', content: 'Say hi' } as const;
    await expect(ark.chat({ messages: [user], tools: [{ ...echo, run }] }))
      .resolves.toEqual({ content: '', toolCalls: [{ id: 'e1', name: 'echo', args: '{"text":"hi"}' }] });
    expect(run).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, first] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://provider.example/v1/chat/completions');
    expect(JSON.parse(String(first?.body))).toMatchObject({
      model: 'custom',
      tools: [{ type: 'function', function: { name: 'echo', description: 'Echo text', parameters: echo.schema } }],
    });

    await expect(ark.chat({ messages: [
      user,
      { role: 'assistant', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'e1', content: '{"said":"hi"}' },
    ] })).resolves.toEqual({ content: 'Got it', toolCalls: [] });
    const second = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body));
    expect(second.messages.slice(1)).toMatchObject([
      { role: 'assistant', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'e1', content: '{"said":"hi"}' },
    ]);
  });

  it('uses the default Ark model without thinking for caller-managed tool turns', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      reply({ role: 'assistant', content: 'Ready' }),
    );
    const ark = createSdkArkClient({ apiKey: 'example', fetch });
    await ark.chat({ messages: [{ role: 'user', content: 'Say hi' }], tools: [echo] });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      thinking: { type: 'disabled' },
    });
  });

  it('preserves malformed model arguments for turn-level parsing and feedback', async () => {
    const call = { id: 'e1', type: 'function', function: { name: 'echo', arguments: '{bad' } };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(reply({ role: 'assistant', content: null, tool_calls: [call] }))
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'Repaired' }));
    const ark = createSdkArkClient({ apiKey: 'example', fetch });
    const user = { role: 'user', content: 'Say hi' } as const;

    await expect(ark.chat({ messages: [user], tools: [echo] })).resolves.toMatchObject({
      toolCalls: [{ id: 'e1', name: 'echo', args: '{bad' }],
    });
    await ark.chat({ messages: [
      user,
      { role: 'assistant', tool_calls: [call] },
      { role: 'tool', tool_call_id: 'e1', content: '{"error":"bad json"}' },
    ] });
    const second = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body));
    expect(JSON.parse(second.messages[1].tool_calls[0].function.arguments)).toBe('{bad');
    expect(second.messages[2]).toMatchObject({ role: 'tool', tool_call_id: 'e1', content: '{"error":"bad json"}' });
  });

  it('passes text settings and sends a question with a vision request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'A draft' }))
      .mockResolvedValueOnce(reply({ role: 'assistant', content: 'A fox' }));
    const ark = createSdkArkClient({ apiKey: 'example', fetch });
    await expect(ark.complete({ system: 'Short', prompt: 'Draft', temperature: 0.3, maxTokens: 80 }))
      .resolves.toBe('A draft');
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      temperature: 0.3, max_tokens: 80,
      messages: [{ role: 'system', content: 'Short' }, { role: 'user', content: 'Draft' }],
    });

    await expect(ark.describeImage({ imageDataUrl: image, question: 'Which animal?' })).resolves.toBe('A fox');
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toMatchObject({
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'Which animal?' },
        { type: 'image_url', image_url: { url: image } },
      ] }],
    });
  });

  it.each([401, 503])('preserves HTTP %i as the ArkError status', async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
      Response.json({ error: { message: 'Request rejected' } }, { status }));
    const ark = createSdkArkClient({ apiKey: 'example', fetch });
    const result = ark.complete({ prompt: 'Hello' });
    await expect(result).rejects.toBeInstanceOf(ArkError);
    await expect(result).rejects.toMatchObject({ status });
  });

  it('reports a network error without an HTTP status', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const ark = createSdkArkClient({ apiKey: 'example', fetch });
    const result = ark.chat({ messages: [{ role: 'user', content: 'Hello' }] });
    await expect(result).rejects.toBeInstanceOf(ArkError);
    await expect(result).rejects.toMatchObject({ status: undefined });
  });

  it('reports a missing API key without sending a request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const ark = createSdkArkClient({ apiKey: '', fetch });
    await expect(ark.complete({ prompt: 'Hello' })).rejects.toBeInstanceOf(ArkError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('emits normalized token usage via onUsage without changing return shapes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      reply({ role: 'assistant', content: 'Counted' }),
    );
    const onUsage = vi.fn();
    const ark = createSdkArkClient({ apiKey: 'example', model: 'doubao-test', fetch, onUsage });

    await expect(ark.chat({ messages: [{ role: 'user', content: 'Hi' }] }))
      .resolves.toEqual({ content: 'Counted', toolCalls: [] });

    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({
      model: 'doubao-test',
      operation: 'chat',
      inputTokens: 3,
      outputTokens: 4,
      totalTokens: 7,
      ok: true,
    }));
  });
});
