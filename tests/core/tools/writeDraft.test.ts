import { describe, it, expect } from 'vitest';
import { writeDraft, findViolations } from '../../../src/core/tools/writeDraft.js';
import type { ArkClient } from '../../../src/core/net/ark.js';

const arkOf = (text: string): ArkClient => ({
  chat: async () => ({ content: text, toolCalls: [] }),
});

describe('findViolations · AI 味禁用词', () => {
  it('抓到公文腔与套话', () => {
    const v = findViolations('首先，综上所述，我们要形成闭环。赋能每一个创作者。');
    expect(v).toEqual(expect.arrayContaining(['首先', '综上所述', '闭环', '赋能']));
  });

  it('正常口语不误报', () => {
    expect(findViolations('我妈当时摔了一个碗，我就没再说话。')).toEqual([]);
  });
});

describe('writeDraft', () => {
  it('按大纲分节起草，拼成 markdown', async () => {
    const res = await writeDraft(arkOf('这一节写完了。'), { outline: ['开头', '中间'] });
    expect(res.markdown).toContain('## 开头');
    expect(res.markdown).toContain('## 中间');
  });

  it('生成内容里有禁用词时，violations 非空', async () => {
    const res = await writeDraft(arkOf('首先我们要赋能创作者，形成闭环。'), { outline: ['开头'] });
    expect(res.violations.length).toBeGreaterThan(0);
  });

  it('干净内容 violations 为空', async () => {
    const res = await writeDraft(arkOf('他当时没说话，只是把碗放回桌上。'), { outline: ['一'] });
    expect(res.violations).toEqual([]);
  });

  it('空大纲抛错，不静默返回空稿', async () => {
    await expect(writeDraft(arkOf('x'), { outline: [] })).rejects.toThrow(/outline/);
  });
});
