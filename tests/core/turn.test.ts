import { describe, it, expect, vi } from 'vitest';
import { handleTurn } from '../../src/core/turn.js';
import { createToolPool } from '../../src/core/tools/pool.js';
import { SkillRegistry } from '../../src/core/tools/skills.js';
import { createMemoryStore } from '../../src/core/memory/store.js';
import type { ArkClient, ChatMessage } from '../../src/core/net/ark.js';

function fakeArk(script: Array<{ content?: string; toolCalls?: { id: string; name: string; args: string }[] }>) {
  let i = 0;
  const seen: ChatMessage[][] = [];
  const seenTools: string[][] = [];
  const client: ArkClient = {
    async chat({ messages, tools }) {
      seen.push(structuredClone(messages));
      seenTools.push(tools?.map((tool) => tool.name) ?? []);
      const step = script[Math.min(i++, script.length - 1)];
      return { content: step.content ?? '', toolCalls: step.toolCalls ?? [] };
    },
  };
  return { client, seen, seenTools, calls: () => i };
}

function deps(script: Parameters<typeof fakeArk>[0]) {
  const pool = createToolPool();
  pool.register({
    name: 'read_comments',
    layer: 'L0',
    description: '读评论',
    schema: { type: 'object' },
    run: async () => [{ author: '王小明', chars: 120, gist: '他辞了但后悔了', quote: '你当时家里怎么同意的？' }],
  });
  const memory = createMemoryStore();
  const inst = fakeArk(script);
  const ark = Object.assign(inst.client, { seen: inst.seen, seenTools: inst.seenTools, calls: inst.calls });
  return { pool, memory, ark };
}

describe('handleTurn', () => {
  it('没有记忆时 system 里不出现「你记得」', async () => {
    const d = deps([{ content: '刘看山看到了。' }]);
    const r = await handleTurn({ source: 'text', text: '在吗' }, d);
    const system = d.ark.seen[0].find((m) => m.role === 'system')!.content ?? '';
    expect(system).not.toContain('你记得');
    expect(r.reply).toBe('刘看山看到了。');
  });

  it('有记忆时把命中条目拼进 system，并回报 usedMemoryIds', async () => {
    const d = deps([{ content: '嗯。' }]);
    const m = d.memory.add({ kind: 'event', text: '你说过辞职那事，你妈摔了一个碗' });
    const r = await handleTurn({ source: 'text', text: '我妈当时什么反应' }, d);
    const system = d.ark.seen[0].find((x) => x.role === 'system')!.content ?? '';
    expect(system).toContain('你记得');
    expect(system).toContain('摔了一个碗');
    expect(r.usedMemoryIds).toContain(m.id);
  });

  it('工具调用被执行，结果回灌后拿到最终文本', async () => {
    const d = deps([
      { toolCalls: [{ id: 'c1', name: 'read_comments', args: '{"k":1}' }] },
      { content: '有个叫王小明的，写了 120 字，问你当时家里怎么同意的。' },
    ]);
    const r = await handleTurn({ source: 'text', text: '看看评论区' }, d);
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].name).toBe('read_comments');
    expect(r.reply).toContain('王小明');
    const secondCall = d.ark.seen[1];
    expect(secondCall.some((m) => m.role === 'tool')).toBe(true);
  });

  it('工具抛错时不崩，错误作为 tool 结果回灌', async () => {
    const d = deps([{ toolCalls: [{ id: 'c9', name: 'nope_tool', args: '{}' }] }, { content: '查不到，先算了。' }]);
    const r = await handleTurn({ source: 'text', text: '查一下' }, d);
    expect(r.reply).toBe('查不到，先算了。');
    const toolMsg = d.ark.seen[1].find((m) => m.role === 'tool')!;
    expect(toolMsg.content).toMatch(/error|unknown tool/i);
  });

  it('discovers, loads, and uses a skill in one turn with its prompt and tools available after loading', async () => {
    const d = deps([
      { toolCalls: [{ id: 'list', name: 'list_skills', args: '{}' }] },
      { toolCalls: [{ id: 'load', name: 'load_skill', args: '{"name":"reply-coach"}' }] },
      { toolCalls: [{ id: 'use', name: 'suggest_reply', args: '{}' }] },
      { content: '可以这么回。' },
    ]);
    const registry = new SkillRegistry();
    registry.scan();
    registry.registerSkillTools('reply-coach', [{
      name: 'suggest_reply', layer: 'L1', description: 'Suggest a reply',
      schema: { type: 'object' }, run: async () => '建议回复',
    }]);
    for (const tool of registry.createMetaTools(d.pool)) d.pool.register(tool);

    const result = await handleTurn({ source: 'text', text: '怎么回这条评论' }, {
      ...d,
      coreMemories: [{ id: 'core', text: '用户喜欢简短回复。' }],
      getExtraSystemPrompt: () => registry.getActiveInstructions(),
    });

    expect(result.reply).toBe('可以这么回。');
    expect(result.toolCalls.map(({ name, ok }) => ({ name, ok }))).toEqual([
      { name: 'list_skills', ok: true },
      { name: 'load_skill', ok: true },
      { name: 'suggest_reply', ok: true },
    ]);
    expect(d.ark.calls()).toBe(4);
    const instructions = registry.getActiveInstructions();
    expect(instructions).not.toBe('');
    expect(d.ark.seen[1][0].content).not.toContain(instructions);
    expect(d.ark.seen[2][0]).toEqual({ role: 'system', content: expect.stringContaining(instructions) });
    expect(d.ark.seen[2][0].content).toContain('用户喜欢简短回复。');
    expect(d.ark.seenTools[1]).not.toContain('suggest_reply');
    expect(d.ark.seenTools[2]).toContain('suggest_reply');
  });

  it.each([[undefined, 5], [2, 2]])('caps tool rounds with limit %s at %s model calls', async (limit, calls) => {
    const d = deps(Array.from({ length: calls + 1 }, (_, i) => ({
      toolCalls: [{ id: `call-${i}`, name: 'read_comments', args: '{}' }],
    })));
    const r = await handleTurn({ source: 'text', text: '再来一次' }, { ...d, maxToolRounds: limit });
    expect(d.ark.calls()).toBe(calls);
    expect(r.reply).toBe('刘看山查到了，先说到这儿。');
  });

  it('模型不可用时返回兜底话术，不抛异常', async () => {
    const pool = createToolPool();
    const memory = createMemoryStore();
    const brokenArk: ArkClient = {
      chat: async () => {
        throw new Error('network down');
      },
    };
    const r = await handleTurn({ source: 'text', text: '在吗' }, { pool, memory, ark: brokenArk });
    expect(r.reply).toContain('网络');
    expect(r.offline).toBe(true);
  });

  it('听到约定时写进记忆（kind=promise）', async () => {
    const d = deps([{ content: '记下了。' }]);
    await handleTurn({ source: 'text', text: '这周得把那篇回答写完，我答应过的' }, d);
    expect(d.memory.all().some((i) => i.kind === 'promise')).toBe(true);
  });

  it('寒暄不写进记忆（规格：只有触发规则才落库）', async () => {
    const d = deps([{ content: '嗯。' }]);
    await handleTurn({ source: 'text', text: '在吗' }, d);
    expect(d.memory.all()).toHaveLength(0);
  });

  it('回灌的 assistant tool_calls 用 OpenAI 协议格式', async () => {
    const d = deps([
      { toolCalls: [{ id: 'c1', name: 'read_comments', args: '{"k":1}' }] },
      { content: '好了。' },
    ]);
    await handleTurn({ source: 'text', text: '看看评论区' }, d);
    const assistant = d.ark.seen[1].find((m) => m.role === 'assistant')!;
    const calls = assistant.tool_calls as Array<Record<string, any>>;
    expect(calls[0].type).toBe('function');
    expect(calls[0].function.name).toBe('read_comments');
    expect(calls[0].function.arguments).toBe('{"k":1}');
  });

  it('说「别提了」会把刚提到的记忆 mute，之后检索不到', async () => {
    const d = deps([{ content: '嗯。' }]);
    const m = d.memory.add({ kind: 'event', text: '你辞职那事，你妈摔了一个碗' });
    const r = await handleTurn({ source: 'text', text: '辞职那事别提了' }, d);
    expect(r.reply).toContain('不提');
    expect(r.usedMemoryIds).toContain(m.id);
    expect(d.memory.search('辞职')).toHaveLength(0);
    expect(d.memory.all().find((i) => i.id === m.id)?.muted).toBe(true);
  });
});
