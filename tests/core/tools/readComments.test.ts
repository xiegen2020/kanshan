import { describe, it, expect } from 'vitest';
import { readComments, MockCommentSource, type CommentSource } from '../../../src/core/tools/readComments.js';

const source = new MockCommentSource();

describe('readComments · 报人不报数', () => {
  it('挡掉「感谢分享」「学到了」「mark」和 15 字以下的短评', async () => {
    const all = await source.list('art-1');
    const brief = await readComments(source, 'art-1', 10);
    const keptAuthors = brief.map((b) => b.author);
    expect(keptAuthors).not.toContain('匿名用户');
    expect(keptAuthors).not.toContain('路过的猫');
    expect(keptAuthors).not.toContain('短评选手');
    expect(all.length).toBe(5);
  });

  it('长评论排第一，输出人、字数、要点、原话', async () => {
    const brief = await readComments(source, 'art-1');
    const top = brief[0];
    expect(top.author).toBe('王小明');
    expect(top.chars).toBeGreaterThan(100);
    expect(top.quote).toMatch(/怎么同意|吵架|重来/);
    expect(top.gist.length).toBeLessThanOrEqual(60);
  });

  it('输出里不出现「条」「条评论」这类报数措辞', async () => {
    const brief = await readComments(source, 'art-1', 10);
    for (const b of brief) {
      expect(JSON.stringify(b)).not.toMatch(/条评论|你有\d+条/);
    }
  });

  it('引述句去掉「所以/那么」这类连接词开头', async () => {
    const brief = await readComments(source, 'art-1');
    expect(brief[0].quote.startsWith('所以')).toBe(false);
    expect(brief[0].quote).toMatch(/^你当时家里是怎么同意的/);
  });

  it('长句里夹套话也挡掉（不只看整句全等）', async () => {
    const src: CommentSource = {
      list: async () => [
        { id: 'x1', author: '套话侠', text: '感谢分享，学到了很多，这三点写得好，尤其是第二点关于复盘的', likes: 5, ts: 1 },
      ],
    };
    expect(await readComments(src, 'art-1')).toHaveLength(0);
  });

  it('长评论里偶然出现「学到了」不会被误杀', async () => {
    const src: CommentSource = {
      list: async () => [
        {
          id: 'x2',
          author: '认真读者',
          text: '因为你说过复盘要写具体动作，我学到了也试了三个月，结果是把每周的会议砍掉了一半，但留下的人开始抱怨信息不同步，你觉得这个度应该怎么把握？',
          likes: 30,
          ts: 1,
        },
      ],
    };
    expect(await readComments(src, 'art-1')).toHaveLength(1);
  });

  it('给空列表返回空数组，不抛异常', async () => {
    const empty: CommentSource = { list: async () => [] };
    expect(await readComments(empty, 'art-1')).toEqual([]);
  });

  it('适配器抛错时向上抛，由工具层转成 error 文本', async () => {
    const broken: CommentSource = {
      list: async () => {
        throw new Error('network down');
      },
    };
    await expect(readComments(broken, 'art-1')).rejects.toThrow(/network down/);
  });
});
