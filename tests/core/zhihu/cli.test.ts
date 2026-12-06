import { afterEach, describe, expect, it, vi } from 'vitest';
import { createZhihuCli, ZhihuCliError } from '../../../src/core/zhihu/cli.js';

function envelope(items: unknown[], data: object = {}): string {
  return JSON.stringify({ Code: 0, Message: 'success', Data: { Items: items, ...data } });
}

const questionUrl = 'https://www.zhihu.com/question/1';
const answerUrl = `${questionUrl}/answer/2`;
const favorite = {
  ContentType: 'answer', Url: answerUrl, Title: 'Saved answer', Summary: 'Favorite summary',
  LikeCount: 4385, CommentCount: 463, FavoriteCount: 5554,
  Author: { Name: '熊一熊大肉包' }, Favlists: [{ Title: '我的收藏' }, { Title: 'Other list' }],
};
const normalizedFavorite = {
  ContentType: 'answer', Url: answerUrl, Title: 'Saved answer', Summary: 'Favorite summary',
  LikeCount: 4385, CommentCount: 463, FavoriteCount: 5554,
  AuthorName: '熊一熊大肉包', FavlistTitle: '我的收藏',
};
const statsResponse = JSON.stringify({
  Code: 0, Message: 'success', Data: {
    ContentType: 'all',
    Metrics: { ViewCount: 66, LikeCount: 3, UpvoteCount: 4, CommentCount: 5, CollectCount: 7, PublishCount: 8 },
    CreationCounts: { Answer: 2, Article: 6, Video: 0, Follower: 0 },
    Followers: { Total: 1 },
  },
});
const normalizedStats = {
  viewCount: 66, likeCount: 3, upvoteCount: 4, commentCount: 5,
  publishCount: 8, followerCount: 1, answerCount: 2, articleCount: 6,
};

function completion(content: unknown, model = 'zhida-fast-1p5'): string {
  return JSON.stringify({
    id: 'chatcmpl-fixture', object: 'chat.completion', created: 1737998811, model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  });
}

afterEach(() => vi.useRealTimers());

describe('createZhihuCli', () => {
  it('reads real contents, hot and search envelopes and uses --count for search', async () => {
    const article = {
      ContentType: 'answer', Url: 'https://www.zhihu.com/question/1/answer/2', CreatedAt: 1737998811,
      LikeCount: 0, CommentCount: 3, FavoriteCount: 1, Title: '真问题', Summary: '摘要',
    };
    const topic = { Title: '真问题', Url: 'https://www.zhihu.com/question/1', ThumbnailUrl: '', Summary: '热榜摘要' };
    const answer = {
      Title: '真问题', ContentType: 'Answer', ContentID: '2', ContentText: '回答正文', Url: article.Url,
      AuthorName: '阿白', CommentCount: 3, VoteUpCount: 26, CommentInfoList: [{ Content: '我有一个问题' }],
    };
    const exec = vi.fn()
      .mockResolvedValueOnce({ stdout: envelope([article], { Paging: { IsEnd: false, Totals: 19 } }) })
      .mockResolvedValueOnce(envelope([topic], { Total: 1 }))
      .mockResolvedValueOnce(envelope([answer]));
    const cli = createZhihuCli({ binPath: 'fixture-cli.exe', exec });
    await expect(cli.meContents(8)).resolves.toEqual([article]);
    await expect(cli.hot(20)).resolves.toEqual([topic]);
    await expect(cli.searchZhihu('真问题', 5)).resolves.toEqual([answer]);
    expect(exec.mock.calls).toEqual([
      ['fixture-cli.exe', ['me', 'contents', '--limit', '8'], { timeout: 12_000, windowsHide: true }],
      ['fixture-cli.exe', ['hot', '--limit', '20'], { timeout: 12_000, windowsHide: true }],
      ['fixture-cli.exe', ['search', 'zhihu', '--query', '真问题', '--count', '5'], { timeout: 12_000, windowsHide: true }],
    ]);
  });

  it('flattens nested replies and normalizes flexible keys and timestamps', async () => {
    const exec = vi.fn().mockResolvedValue(envelope([{
      Id: 8, Author: { Name: '阿白' }, Content: '主评论', LikeCount: 4, CreatedAt: 1737998811,
      ChildComments: [{
        CommentId: '9', AuthorName: '小林', Text: '第一层回复', VoteCount: '2', CreateTime: 1737998812000,
        Replies: [{ Id: '10', Author: '小周', Content: '第二层回复', CreateTime: '2026-01-01T00:00:00Z' }],
      }],
    }], { Paging: { IsEnd: true } }));
    const cli = createZhihuCli({ exec, timeoutMs: 950 });
    await expect(cli.meComments('https://www.zhihu.com/question/1', 6)).resolves.toEqual([
      { id: '8', author: '阿白', text: '主评论', likes: 4, ts: 1737998811000 },
      { id: '9', author: '小林', text: '第一层回复', likes: 2, ts: 1737998812000, isReply: true, replyTo: '8' },
      { id: '10', author: '小周', text: '第二层回复', likes: 0, ts: Date.parse('2026-01-01T00:00:00Z'), isReply: true, replyTo: '9' },
    ]);
    expect(exec).toHaveBeenCalledWith(expect.any(String),
      ['me', 'comments', '--content-url', 'https://www.zhihu.com/question/1', '--limit', '6'],
      { timeout: 950, windowsHide: true });
  });

  it('shares concurrent calls and caches empty comment results until 30 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const exec = vi.fn().mockResolvedValue(envelope([]));
    const cli = createZhihuCli({ exec });
    const url = 'https://www.zhihu.com/question/1';
    await Promise.all([cli.meComments(url), cli.meComments(url)]);
    vi.setSystemTime(30 * 60_000 - 1);
    await expect(cli.meComments(url)).resolves.toEqual([]);
    expect(exec).toHaveBeenCalledTimes(1);
    vi.setSystemTime(30 * 60_000);
    await cli.meComments(url);
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('reads the injected cache with the quota-specific TTL', async () => {
    const exec = vi.fn();
    const get = vi.fn().mockReturnValue([]);
    const set = vi.fn();
    const cli = createZhihuCli({ exec, cache: { get, set } });
    await cli.meComments('url');
    await cli.meContents();
    await cli.hot();
    await cli.searchZhihu('话题');
    expect(get.mock.calls.map(([, ttl]) => ttl)).toEqual([30, 15, 20, 15].map((min) => min * 60_000));
    expect(exec).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('normalizes failed commands and malformed envelopes and retries afterward', async () => {
    const exec = vi.fn()
      .mockRejectedValueOnce(new Error('spawn failure'))
      .mockResolvedValueOnce('unexpected text')
      .mockResolvedValueOnce('{"Data":{"Items":[]}}')
      .mockResolvedValueOnce('{"Code":0,"Data":{}}')
      .mockResolvedValueOnce('{"Code":510,"Message":"quota"}')
      .mockResolvedValueOnce(envelope([]));
    const cli = createZhihuCli({ exec });
    for (let attempt = 0; attempt < 4; attempt++) {
      await expect(cli.hot()).rejects.toBeInstanceOf(ZhihuCliError);
    }
    await expect(cli.hot()).rejects.toMatchObject({ name: 'ZhihuCliError', code: 510 });
    await expect(cli.hot()).resolves.toEqual([]);
  });

  it('recommends questions with an optional trimmed query and configurable count', async () => {
    const exec = vi.fn().mockResolvedValue(envelope([
      { Title: ' A question ', Url: questionUrl, Extra: 'ignored' }, null, { Title: 'Missing URL' },
    ]));
    const cli = createZhihuCli({ exec });
    const expected = [{ Title: 'A question', Url: questionUrl }];

    await expect(cli.questionRecommend()).resolves.toEqual(expected);
    await expect(cli.questionRecommend(' \t ')).resolves.toEqual(expected);
    await expect(cli.questionRecommend('  remote work  ', 3)).resolves.toEqual(expected);
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      ['question', 'recommend', '--count', '5'],
      ['question', 'recommend', '--query', 'remote work', '--count', '3'],
    ]);
  });

  it('reads answers for a question and strips HTML, entities and sticker codes from summaries', async () => {
    const exec = vi.fn().mockResolvedValue(envelope([
      { ContentType: 'answer', ContentToken: '2044123456789012345', Url: answerUrl, Summary: '<p>A &amp; B<br>[doge]</p>' },
      null,
    ]));
    const cli = createZhihuCli({ exec });

    await expect(cli.questionAnswers(questionUrl)).resolves.toEqual([
      { ContentToken: '2044123456789012345', Url: answerUrl, Summary: 'A & B\n🐶' },
    ]);
    await cli.questionAnswers(questionUrl, 2);
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      ['question', 'answers', '--question-url', questionUrl, '--limit', '5'],
      ['question', 'answers', '--question-url', questionUrl, '--limit', '2'],
    ]);
  });

  it('reads Zhida completions and uses the query and model as cache inputs', async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce({ stdout: '\uFEFF' + completion('First line\n\nSecond line') })
      .mockResolvedValueOnce(completion('Longer answer', 'zhida-thinking-1p5'))
      .mockResolvedValueOnce(completion('Different query'));
    const cli = createZhihuCli({ binPath: 'fixture-cli.exe', exec, timeoutMs: 950 });

    const expected = { query: 'remote work', model: 'zhida-fast-1p5', answer: 'First line\n\nSecond line' };
    await expect(cli.answerZhida('remote work')).resolves.toEqual(expected);
    await expect(cli.answerZhida('remote work', 'zhida-fast-1p5')).resolves.toEqual(expected);
    await expect(cli.answerZhida('remote work', 'zhida-thinking-1p5')).resolves.toEqual({
      query: 'remote work', model: 'zhida-thinking-1p5', answer: 'Longer answer',
    });
    await expect(cli.answerZhida('other query')).resolves.toMatchObject({ answer: 'Different query' });
    expect(exec.mock.calls).toEqual([
      ['fixture-cli.exe', ['answer', '--query', 'remote work', '--model', 'zhida-fast-1p5', '--output', 'json'],
        { timeout: 30_000, windowsHide: true }],
      ['fixture-cli.exe', ['answer', '--query', 'remote work', '--model', 'zhida-thinking-1p5', '--output', 'json'],
        { timeout: 30_000, windowsHide: true }],
      ['fixture-cli.exe', ['answer', '--query', 'other query', '--model', 'zhida-fast-1p5', '--output', 'json'],
        { timeout: 30_000, windowsHide: true }],
    ]);
  });

  it('rejects invalid or empty Zhida completions and retries with a longer configured timeout', async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce('incomplete JSON')
      .mockResolvedValueOnce('{"choices":[]}')
      .mockResolvedValueOnce(completion(' \n '))
      .mockResolvedValueOnce(completion(null))
      .mockResolvedValueOnce(completion('Recovered'));
    const cli = createZhihuCli({ exec, timeoutMs: 45_000 });

    await expect(cli.answerZhida('query')).rejects.toMatchObject({
      name: 'ZhihuCliError', message: 'Invalid JSON from zhihu-cli answer', cause: expect.any(SyntaxError),
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(cli.answerZhida('query')).rejects.toBeInstanceOf(ZhihuCliError);
    }
    await expect(cli.answerZhida('query')).resolves.toMatchObject({ answer: 'Recovered' });
    expect(exec.mock.calls.map(([, , options]) => options.timeout)).toEqual(Array(5).fill(45_000));
  });

  it('reads recent favorites and extracts nested author and collection names', async () => {
    const exec = vi.fn().mockResolvedValue(envelope([
      favorite, { ContentType: 'article', Url: 'https://zhuanlan.zhihu.com/p/3', LikeCount: '2', Favlists: [] },
    ]));
    const cli = createZhihuCli({ exec });

    await expect(cli.meFavoritesRecent()).resolves.toEqual([
      normalizedFavorite,
      {
        ContentType: 'article', Url: 'https://zhuanlan.zhihu.com/p/3', Title: '', Summary: '', AuthorName: '',
        LikeCount: 2, CommentCount: 0, FavoriteCount: 0, FavlistTitle: '',
      },
    ]);
    await cli.meFavoritesRecent(4);
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      ['me', 'favorites', 'recent', '--limit', '8'],
      ['me', 'favorites', 'recent', '--limit', '4'],
    ]);
  });

  it('reads creator stats from Data and preserves command errors', async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce('{"Code":510,"Message":"quota"}')
      .mockResolvedValueOnce('{"Code":0,"Data":null}')
      .mockResolvedValueOnce(statsResponse);
    const cli = createZhihuCli({ exec });

    await expect(cli.meStats()).rejects.toMatchObject({
      name: 'ZhihuCliError', code: 510, message: 'zhihu-cli me stats returned 510: quota',
    });
    await expect(cli.meStats()).rejects.toThrow('Missing Data from zhihu-cli me stats');
    await expect(cli.meStats()).resolves.toEqual(normalizedStats);
    expect(exec).toHaveBeenLastCalledWith(expect.any(String), ['me', 'stats'], { timeout: 12_000, windowsHide: true });
  });

  it('caches all five new CLI commands for 15 minutes and shares concurrent reads', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const exec = vi.fn(async (_bin: string, args: string[]) => {
      if (args[0] === 'answer') return completion('Cached answer');
      if (args[1] === 'stats') return statsResponse;
      return envelope([]);
    });
    const cli = createZhihuCli({ exec });
    const readAll = () => Promise.all([
      cli.questionRecommend(), cli.questionAnswers(questionUrl), cli.answerZhida('query'),
      cli.meFavoritesRecent(), cli.meStats(),
    ]);

    await Promise.all([readAll(), readAll()]);
    expect(exec).toHaveBeenCalledTimes(5);
    vi.setSystemTime(15 * 60_000 - 1);
    await readAll();
    expect(exec).toHaveBeenCalledTimes(5);
    vi.setSystemTime(15 * 60_000);
    await readAll();
    expect(exec).toHaveBeenCalledTimes(10);
  });

  it.each(['none', 'stats', 'favorites', 'contents', 'all'])('builds the account overview when %s fail', async (failed) => {
    const content = {
      ContentType: 'article', Url: 'https://zhuanlan.zhihu.com/p/3', CreatedAt: 0, Title: 'Published article',
      Summary: '', LikeCount: 0, CommentCount: 0, FavoriteCount: 0,
    };
    const responses = { stats: statsResponse, favorites: envelope([favorite]), contents: envelope([content]) };
    const exec = vi.fn(async (_bin: string, args: string[]) => {
      const source = args[1] as keyof typeof responses;
      if (failed === source || failed === 'all') throw new Error('offline');
      return responses[source];
    });
    const cli = createZhihuCli({ exec });

    const overview = cli.meOverview();
    expect(exec.mock.calls.map(([, args]) => args)).toEqual([
      ['me', 'stats'], ['me', 'favorites', 'recent', '--limit', '8'], ['me', 'contents', '--limit', '10'],
    ]);
    await expect(overview).resolves.toEqual({
      stats: failed === 'stats' || failed === 'all' ? null : normalizedStats,
      favorites: failed === 'favorites' || failed === 'all' ? [] : [normalizedFavorite],
      contents: failed === 'contents' || failed === 'all' ? [] : [content],
    });
  });
});
