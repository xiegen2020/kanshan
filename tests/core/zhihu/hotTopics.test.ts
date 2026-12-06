import { describe, expect, it, vi } from 'vitest';
import { fetchHotTopicCard } from '../../../src/core/zhihu/hotTopics.js';
import type { ZhihuCli, ZhihuSearchItem } from '../../../src/core/zhihu/cli.js';

const title = '远程工作团队应该如何衡量交付进度以及避免把在线时长误当成果';

function answer(AuthorName: string, VoteUpCount: number): ZhihuSearchItem {
  return {
    AuthorName, VoteUpCount, Title: title, Url: 'https://www.zhihu.com/answer/' + VoteUpCount,
    ContentType: 'Answer', ContentID: String(VoteUpCount), ContentText: '用交付结果衡量，在线时长仅作参考。',
    CommentCount: 1, CommentInfoList: [{ Content: '新人团队怎么办？' }],
  };
}

function cliStub() {
  return {
    meContents: vi.fn<ZhihuCli['meContents']>(),
    meComments: vi.fn<ZhihuCli['meComments']>(),
    hot: vi.fn<ZhihuCli['hot']>().mockResolvedValue([
      { Title: '不相关的榜首', Url: 'hot-1', Summary: '', ThumbnailUrl: '' },
      { Title: title, Url: 'hot-2', Summary: '团队讨论如何考核', ThumbnailUrl: '' },
    ]),
    searchZhihu: vi.fn<ZhihuCli['searchZhihu']>().mockResolvedValue([answer('小张', 2), answer('小陈', 45)]),
  };
}

describe('fetchHotTopicCard', () => {
  it('matches keywords and synthesizes a specific search gap from answer text and comments', async () => {
    const cli = cliStub();
    const complete = vi.fn().mockResolvedValue(JSON.stringify({
      why: '团队正讨论远程考核', consensus: '搜索结果偏向交付结果',
      gap: '新人交付周期如何衡量', angles: ['对比试用期', '谈跨时区协作', '写一次交付复盘'],
    }));
    const result = await fetchHotTopicCard({ cli, llm: { complete } }, { keywords: [' 远程工作 '] });
    expect(cli.hot).toHaveBeenCalledExactlyOnceWith(20);
    expect(cli.searchZhihu).toHaveBeenCalledExactlyOnceWith(title.slice(0, 24), 5);
    expect(complete.mock.calls[0][0].prompt).toContain('新人团队怎么办');
    expect(result).toMatchObject({ source: 'live', title, gap: '新人交付周期如何衡量', angles: expect.arrayContaining(['谈跨时区协作']) });
    expect(result.searchRefs.map(({ author, votes }) => [author, votes])).toEqual([['小陈', 45], ['小张', 2]]);
  });

  it('uses the top topic and grounded heuristics when the model output is malformed', async () => {
    const card = await fetchHotTopicCard({
      cli: cliStub(), llm: { complete: vi.fn().mockResolvedValue('not JSON') },
    }, { keywords: ['没有命中的词'] });
    expect(card).toMatchObject({ source: 'live', title: '不相关的榜首', consensus: expect.stringContaining('小陈') });
    expect(card.gap).toContain('在哪些条件下成立');
    expect(card.angles).toHaveLength(3);
  });

  it('labels the fixture in demo mode and when hot topic search fails', async () => {
    const cli = cliStub();
    const demo = await fetchHotTopicCard({ cli }, { preferDemo: true });
    expect(cli.hot).not.toHaveBeenCalled();
    expect(demo).toMatchObject({ source: 'demo', searchRefs: [], gap: expect.any(String) });
    cli.searchZhihu.mockRejectedValueOnce(new Error('offline'));
    await expect(fetchHotTopicCard({ cli })).resolves.toEqual(demo);
  });
});
