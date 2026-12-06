import { describe, expect, it, vi } from 'vitest';
import { fetchHotTopicList } from '../../../src/core/zhihu/hotTopics.js';
import { paintDraftCover } from '../../../src/core/zhihu/coverPainter.js';
import { researchTopicForDraft, type DraftResearchDeps } from '../../../src/core/zhihu/research.js';

const article = {
  Title: '远程办公如何起步',
  ContentType: 'answer',
  ContentID: '42',
  ContentText: '先把试点结果记在共享文档里，再讨论远程办公的适用范围。'.repeat(40),
  Url: 'https://example.com/answer/42',
  CommentCount: 1,
  VoteUpCount: 18,
  AuthorName: '答主',
  CommentInfoList: [{ Content: '还要留出新人求助的时间。' }],
};

function researchDeps(): DraftResearchDeps {
  return {
    zhihuCli: {
      searchZhihu: vi.fn().mockResolvedValue([article]),
      answerZhida: vi.fn().mockResolvedValue({ query: '远程办公', model: 'mock', answer: '先约定试点的回顾时间。' }),
    },
    sqlite: { search: vi.fn().mockReturnValue([]), listDrafts: vi.fn().mockReturnValue([]), listDiary: vi.fn().mockReturnValue([]) },
    selectionStore: { search: vi.fn().mockReturnValue([]) },
    vault: {
      search: vi.fn().mockReturnValue([{ source: 'vault', id: 'note', title: '远程办公', snippet: '标出求助渠道', score: 1, ts: 10 }]),
    },
    basketStore: { list: vi.fn().mockResolvedValue([
      { id: 1, query: '远程办公', sourceApp: 'test', note: '保留退出机制', tags: [], zhihuStatus: 'offline', zhihuSnapshot: [],
        createdAt: 2, updatedAt: 2 },
      { id: 2, query: '晚饭准备', sourceApp: 'test', note: '买好食材', tags: [], zhihuStatus: 'offline', zhihuSnapshot: [],
        createdAt: 3, updatedAt: 3 },
    ]) },
  };
}

describe('draft research', () => {
  it('starts independent sources concurrently, collects excerpts and hot comments, and appends by citation ID', async () => {
    const deps = researchDeps();
    type SearchHits = Awaited<ReturnType<DraftResearchDeps['zhihuCli']['searchZhihu']>>;
    let finishZhihu!: (hits: SearchHits) => void;
    const pendingZhihu = new Promise<SearchHits>((resolve) => { finishZhihu = resolve; });
    vi.mocked(deps.zhihuCli.searchZhihu).mockReturnValueOnce(pendingZhihu);
    const research = researchTopicForDraft(deps, {
      topic: ' 远程办公 ', thesis: '适合先试点', existingMaterials: [
        { id: 'original', cid: 'c08', text: '先约定试点的回顾时间。', author: '口述', score: 1, sourceKind: 'paste' },
      ],
    });
    expect(deps.zhihuCli.searchZhihu).toHaveBeenCalledWith('远程办公', 6);
    expect(deps.zhihuCli.answerZhida).toHaveBeenCalledWith('远程办公');
    expect(deps.sqlite.search).toHaveBeenCalled();
    expect(deps.basketStore?.list).toHaveBeenCalled();
    finishZhihu([article]);
    const result = await research;
    expect(result).toMatchObject({
      query: '远程办公', thesis: '适合先试点', addedCount: 4,
      sourceCounts: { zhihu: 2, zhida: 0, local: 1, basket: 1 },
      digest: { sourceCount: 1, query: '远程办公' }, warnings: [],
    });
    expect(result.materials.map(({ cid }) => cid)).toEqual(['c08', 'c09', 'c10', 'c11', 'c12']);
    expect(result.materials[1].text).toHaveLength(700);
    expect(result.materials.map(({ text }) => text).join('\n')).not.toContain('买好食材');
    expect(result.dynamicQuestions[0]).toContain('适合先试点');
    expect(result.viewpointCards).toHaveLength(5);

    const repeated = await researchTopicForDraft(deps, { topic: result.query, existingMaterials: result.materials });
    expect(repeated.addedCount).toBe(0);
    expect(repeated.materials).toEqual(result.materials);
  });

  it('keeps other sources when one fails and supports demo mode with a custom material limit', async () => {
    const deps = researchDeps();
    vi.mocked(deps.zhihuCli.searchZhihu).mockRejectedValue(new Error('搜索暂不可用'));
    const result = await researchTopicForDraft(deps, { topic: '远程办公', sources: ['zhihu', 'zhida'] });
    expect(result.warnings).toEqual(['zhihu：搜索暂不可用']);
    expect(result.sourceCounts).toMatchObject({ zhihu: 0, zhida: 1 });
    expect(result.digest).toBeUndefined();
    vi.mocked(deps.zhihuCli.searchZhihu).mockClear();
    vi.mocked(deps.zhihuCli.answerZhida!).mockClear();
    const demo = await researchTopicForDraft({ ...deps, demoMode: true }, { thesis: '先做试点', maxItems: 2 });
    expect(demo.materials).toHaveLength(2);
    expect(demo.digest?.sourceCount).toBe(2);
    expect(deps.zhihuCli.searchZhihu).not.toHaveBeenCalled();
    expect(deps.zhihuCli.answerZhida).not.toHaveBeenCalled();
    await expect(researchTopicForDraft(deps, { topic: '  ' })).rejects.toThrow('请先输入选题关键词或你的观点');
  });
});

describe('hot topics and draft covers', () => {
  it('returns hot topics through the offline fallback and prioritizes keyword matches', async () => {
    const failingCli = { hot: vi.fn().mockRejectedValue(new Error('cli unavailable')) } as unknown as Parameters<typeof fetchHotTopicList>[0]['cli'];
    const result = await fetchHotTopicList({ cli: failingCli });
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: expect.any(String), source: 'demo' }),
    ]));
    expect(failingCli?.hot).toHaveBeenCalled();

    const preferred = await fetchHotTopicList({}, { preferDemo: true, limit: 3 });
    expect(preferred.length).toBeGreaterThan(0);
    expect(preferred.length).toBeLessThanOrEqual(3);
    expect(preferred.every((item) => item.source === 'demo')).toBe(true);
  });

  it('uses Seedream when an image is returned and falls back to an editorial SVG when it fails', async () => {
    const url = 'https://example.com/cover.png';
    const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (request) => {
      if (String(request) === url) return new Response(image, { headers: { 'Content-Type': 'image/png' } });
      return Response.json({ data: [{ url, b64_json: image.toString('base64') }] });
    });
    const input = { title: '远程办公的取舍', thesis: '先做试点', ratio: '16:9' as const, arkApiKey: 'mock-key', fetchFn };
    const online = await paintDraftCover(input);
    expect(online).toMatchObject({ source: 'seedream', ratio: '16:9', mime: 'image/png', buffer: image });
    expect(fetchFn).toHaveBeenCalled();
    fetchFn.mockRejectedValue(new Error('offline'));
    const offline = await paintDraftCover(input);
    expect(offline).toMatchObject({ source: 'editorial-svg', ratio: '16:9', mime: 'image/svg+xml' });
    expect(offline.buffer.toString('utf8')).toContain('<svg');
    expect(offline.prompt).toBeTruthy();
  });
});
