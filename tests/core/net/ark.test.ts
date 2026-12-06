import { describe, it, expect, vi } from 'vitest';
import { createArkClient, mergeToolCalls, ArkError } from '../../../src/core/net/ark.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const okChat = (content: string) => ({
  choices: [{ message: { role: 'assistant', content } }],
});

describe('mergeToolCalls · 流式分片聚合', () => {
  it('同一 index 的两片 arguments 拼接成一个调用', () => {
    const merged = mergeToolCalls([
      { index: 0, id: 'call_1', function: { name: 'read_comments', arguments: '{"cont' } },
      { index: 0, function: { arguments: 'entId":"a1"}' } },
    ]);
    expect(merged).toEqual([{ id: 'call_1', name: 'read_comments', args: '{"contentId":"a1"}' }]);
  });

  it('两个并行调用按 index 分开', () => {
    const merged = mergeToolCalls([
      { index: 0, id: 'c0', function: { name: 'hot_topics', arguments: '{}' } },
      { index: 1, id: 'c1', function: { name: 'read_comments', arguments: '{"k":3}' } },
    ]);
    expect(merged.map((m) => m.name)).toEqual(['hot_topics', 'read_comments']);
  });
});

describe('ArkClient', () => {
  it('正常返回 content 与 toolCalls', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_comments', arguments: '{"k":1}' } }],
            },
          },
        ],
      }),
    );
    const ark = createArkClient({ apiKey: 'k', fetchImpl });
    const res = await ark.chat({ messages: [{ role: 'user', content: '看看评论' }] });
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls[0]).toMatchObject({ id: 'c1', name: 'read_comments', args: '{"k":1}' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('HTTP 500 重试一次成功', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'boom' }, 500))
      .mockResolvedValueOnce(jsonResponse(okChat('重试好了')));
    const ark = createArkClient({ apiKey: 'k', fetchImpl });
    const res = await ark.chat({ messages: [{ role: 'user', content: 'hi' }] });
    expect(res.content).toBe('重试好了');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('两次都失败抛 ArkError', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'boom' }, 500));
    const ark = createArkClient({ apiKey: 'k', fetchImpl });
    await expect(ark.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toBeInstanceOf(ArkError);
  });

  it('没配 apiKey 时抛 ArkError，不发请求', async () => {
    const fetchImpl = vi.fn();
    const ark = createArkClient({ apiKey: '', fetchImpl });
    await expect(ark.chat({ messages: [] })).rejects.toThrow(/api key/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('4xx 不重试（重试也还是错）', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'bad request' }, 400));
    const ark = createArkClient({ apiKey: 'k', fetchImpl });
    await expect(ark.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toBeInstanceOf(ArkError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('超时会 abort 而不是无限挂起', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: any) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    ) as unknown as typeof fetch;
    const ark = createArkClient({ apiKey: 'k', fetchImpl, timeoutMs: 30, maxRetries: 0 });
    await expect(ark.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toBeInstanceOf(ArkError);
  });
});
