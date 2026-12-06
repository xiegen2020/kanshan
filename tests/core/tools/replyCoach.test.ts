import { describe, expect, it, vi } from 'vitest';
import { suggestReplyAngle } from '../../../src/core/tools/replyCoach.js';

const memory = '那次我辞职以后，家里人反对，我妈摔了一个碗。';
const input = {
  commentAuthor: '小周',
  commentText: '我也辞职了，但我后悔了。你当时家里人是怎么同意你辞职的？',
  memories: [{ kind: 'todo', content: '下个月要交插画。' }, { kind: 'story', content: memory }],
};

describe('suggestReplyAngle', () => {
  it('surfaces the real question and recalls the most relevant memory offline', async () => {
    const result = await suggestReplyAngle({}, input);
    expect(result.tension).toContain('家里人是怎么同意');
    expect(result.matchedMemory).toBe(memory);
    expect(result.prompts).toEqual([expect.stringMatching(/^刘看山.*摔了一个碗.*？$/)]);
    expect(result.openerHint).toContain('你当时怎么判断');
    expect(JSON.stringify(result)).not.toMatch(/感谢.*分享/);
  });

  it('does not connect an unrelated memory and still asks in third person', async () => {
    const result = await suggestReplyAngle({ llm: null }, {
      commentAuthor: '路人', commentText: '为什么海水结冰之后盐度会变化？', memories: input.memories,
    });
    expect(result.matchedMemory).toBeUndefined();
    expect(result.tension).toContain('盐度');
    expect(result.prompts[0]).toMatch(/^刘看山.*？$/);
  });

  it('accepts a coaching angle from the LLM with a supplied memory', async () => {
    const complete = vi.fn().mockResolvedValue(JSON.stringify({
      tension: '读者想知道家人从反对走到同意的转折', matchedMemory: memory,
      prompts: ['刘看山想听当时怎么和好的？'], openerHint: '从碗摔下去的那一刻讲起。',
    }));
    const result = await suggestReplyAngle({ llm: { complete } }, input);
    expect(complete.mock.calls[0][0].prompt).toContain('小周');
    expect(result).toMatchObject({ tension: expect.stringContaining('转折'), matchedMemory: memory, openerHint: '从碗摔下去的那一刻讲起。' });
  });

  it('rejects a reply template even in an otherwise valid coach response', async () => {
    const complete = vi.fn().mockResolvedValue(JSON.stringify({
      tension: '家人态度', prompts: ['刘看山想问你怎么说的？'], openerHint: '感谢你的真诚分享，我完全理解你的心情。',
    }));
    const offline = await suggestReplyAngle({}, input);
    await expect(suggestReplyAngle({ llm: { complete } }, input)).resolves.toEqual(offline);
    complete.mockResolvedValueOnce(JSON.stringify({
      tension: '家人态度', matchedMemory: '不存在的记忆',
      prompts: ['刘看山想问你怎么说的？'], openerHint: '从你当时的行动开始。',
    }));
    await expect(suggestReplyAngle({ llm: { complete } }, input)).resolves.toEqual(offline);
  });
});
