import { describe, expect, it, vi } from 'vitest';
import type { ZhihuCli, ZhihuContentItem } from '../../../src/core/zhihu/cli.js';
import { createCommentManager, parsePastedComments } from '../../../src/core/zhihu/comments.js';

function cliStub() {
  return {
    meContents: vi.fn<ZhihuCli['meContents']>().mockResolvedValue([]),
    meComments: vi.fn<ZhihuCli['meComments']>().mockResolvedValue([]),
    hot: vi.fn<ZhihuCli['hot']>(),
    searchZhihu: vi.fn<ZhihuCli['searchZhihu']>(),
  };
}

function item(Url: string, CommentCount: number): ZhihuContentItem {
  return { Url, CommentCount, ContentType: 'article', CreatedAt: 0, LikeCount: 0, FavoriteCount: 0, Title: '', Summary: '' };
}

const useful = '因为读者的处境不一样，所以我想问问你当时有没有考虑过家里的意见？';

describe('Zhihu comment sources', () => {
  it('parses copied author styles and plain paragraphs while dropping interface noise', () => {
    const comments = parsePastedComments([
      '小周：' + useful, '赞同 12', '回复', 'IP 属地：北京', '2026-12-06 13:04', '',
      '小陈:', '', '我那次遇到的是另一种处境。', '第一句话还不足以说明经过。', '昨天 08:00', '',
      '这里是一段没有署名的评论。', '', '另外一段没有署名的评论。', '', '回复',
    ].join('\r\n'));
    expect(comments.map(({ author, text }) => [author, text])).toEqual([
      ['小周', useful],
      ['小陈', '我那次遇到的是另一种处境。\n第一句话还不足以说明经过。'],
      ['读者A', '这里是一段没有署名的评论。'],
      ['读者B', '另外一段没有署名的评论。'],
    ]);
    expect(new Set(comments.map(({ id }) => id)).size).toBe(comments.length);
  });

  it('looks up commented content first and reports the most valuable person by default', async () => {
    const cli = cliStub();
    cli.meContents.mockResolvedValue([item('quiet', 0), item('active', 4)]);
    cli.meComments.mockResolvedValue([
      { id: '1', author: '读者甲', text: '这里写的是读者亲身碰见的具体情况。', likes: 0, ts: 0 },
      { id: '2', author: '读者乙', text: useful, likes: 50, ts: 0 },
      { id: '3', author: '读者丙', text: '谢谢分享', likes: 99, ts: 0 },
    ]);
    const manager = createCommentManager({ cli });
    const result = await manager.fetchBestComments();
    expect(cli.meContents).toHaveBeenCalledExactlyOnceWith(20);
    expect(cli.meComments).toHaveBeenCalledExactlyOnceWith('active');
    expect(result).toEqual({
      mode: 'cli', fallbackUsed: false, sourceLabel: '知乎创作者评论',
      comments: [expect.objectContaining({ id: '2', author: '读者乙', rawText: useful, likes: 50, score: expect.any(Number) })],
    });
    expect((await manager.fetchBestComments({ limit: 5 })).comments.map(({ id }) => id)).toEqual(['2', '1']);
  });

  it('labels demo data on an empty account and tries up to three zero-count posts', async () => {
    const cli = cliStub();
    cli.meContents.mockResolvedValue(['a', 'b', 'c', 'd'].map((url) => item(url, 0)));
    const result = await createCommentManager({ cli }).fetchBestComments();
    expect(cli.meComments.mock.calls).toEqual([['a'], ['b'], ['c']]);
    expect(result).toEqual({
      mode: 'demo', fallbackUsed: true, sourceLabel: '示例数据（当前账号暂无评论）',
      comments: [expect.objectContaining({ author: '王小明' })],
    });
  });

  it('uses pasted comments when a direct CLI query fails or yields only boilerplate', async () => {
    const cli = cliStub();
    cli.meComments.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([
      { id: '1', author: '路人', text: '感谢分享', likes: 0, ts: 0 },
    ]);
    const manager = createCommentManager({ cli });
    manager.setPastedComments('小周：' + useful)[0].author = '改过的副本';
    const one = await manager.fetchBestComments({ contentUrl: 'direct' });
    expect(one).toMatchObject({ mode: 'paste', fallbackUsed: true, sourceLabel: expect.stringContaining('暂不可用') });
    expect(one.comments[0].author).toBe('小周');
    const two = await manager.fetchBestComments({ contentUrl: 'direct' });
    expect(two).toMatchObject({ mode: 'paste', fallbackUsed: true, sourceLabel: expect.stringContaining('暂无可推荐') });
    expect(cli.meContents).not.toHaveBeenCalled();
    expect(await manager.fetchBestComments({ mode: 'paste' })).toMatchObject({ mode: 'paste', fallbackUsed: false });
    expect(await manager.fetchBestComments({ mode: 'demo', limit: 0 })).toEqual({
      mode: 'demo', fallbackUsed: false, sourceLabel: '示例数据', comments: [],
    });
  });
});
