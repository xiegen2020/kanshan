import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { basketItemsToDraftComments, createBasketStore } from '../../../src/core/quicksearch/basketStore.js';
import { summarizeZhihuHits } from '../../../src/core/quicksearch/digest.js';
import { BUILTIN_MACROS, normalizeMacros, runSelectionMacro } from '../../../src/core/quicksearch/macros.js';
import type {
  QuickSearchResultDTO,
  SelectionMacroDTO,
  SelectionMacroStepKind,
  ZhihuDigestDTO,
  ZhihuQuickHitDTO,
} from '../../../src/shared/apiTypes.js';

const query = '远程办公如何安排协作';
const hits: ZhihuQuickHitDTO[] = [
  {
    title: '工具选择', author: '答主甲', contentType: 'answer', contentId: '1',
    excerpt: '工具太多会打断注意力', url: 'https://www.zhihu.com/question/1/answer/1',
    votes: 2, comments: 0, topComments: [],
  },
  {
    title: '异步协作经验', author: '答主乙', contentType: 'answer', contentId: '2',
    excerpt: '异步文档可以减少重复会议', url: 'https://www.zhihu.com/question/1/answer/2',
    votes: 120, comments: 5, topComments: ['跨时区交接出了故障怎么办？'],
  },
  {
    title: '入职培训', author: '答主丙', contentType: 'answer', contentId: '3',
    excerpt: '固定答疑时段能降低新人提问成本', url: 'https://www.zhihu.com/question/1/answer/3',
    votes: 80, comments: 2, topComments: ['新人等待反馈的时间值得统计'],
  },
];

const modelCard = {
  consensus: ['异步文档减少重复会议', '集中答疑降低提问成本'],
  gaps: ['跨时区故障交接缺少案例', '缺少新人反馈时长的对照'],
  counterQuestions: ['应急时如何分工？', '文档需要多少维护时间？', '哪类团队更依赖同步沟通？'],
  oneLineVerdict: '先试异步文档，再量化交接成本。',
};

function expectPersona(card: ZhihuDigestDTO) {
  expect(card.oneLineVerdict).toMatch(/^刘看山/);
  const lines = [...card.consensus, ...card.gaps, ...card.counterQuestions, card.oneLineVerdict];
  expect(lines.every((line) => line.trim().length > 0 && !/[我啦哦呀]/.test(line))).toBe(true);
}

function macro(steps: SelectionMacroStepKind[]): SelectionMacroDTO {
  return { id: 'custom', name: '自定义连招', description: '', steps, silent: false };
}

function searchResult(primaryMode: 'zhihu' | 'local' = 'zhihu', source: QuickSearchResultDTO['zhihu']['source'] = 'live'): QuickSearchResultDTO {
  const items = source === 'offline' ? [] : hits;
  return {
    query, primaryMode, sourceApp: 'code.exe', captureMethod: 'manual', elapsedMs: 1,
    zhihu: { source, items },
    local: { items: [], counts: { memory: 0, draft: 0, diary: 0, stock: 0, clip: 0, vault: 0 } },
    record: {
      id: 1, query, normalizedQuery: query, action: primaryMode === 'zhihu' ? 'zhihu_search' : 'local_search',
      sourceApp: 'code.exe', captureMethod: 'manual', zhihuHits: items.length, localHits: 0,
      note: '', pinned: false, zhihuSnapshot: items, createdAt: 1, updatedAt: 1,
    },
  };
}

describe('basket store', () => {
  it('persists rows, orders by creation time and id, and supports removal and clearing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhihu-pet-basket-'));
    const path = join(dir, 'basket.sqlite');
    try {
      const store = createBasketStore(path);
      try {
        const first = store.add({ query, sourceApp: 'code.exe', now: 10 });
        const second = store.add({ query: '另一条资料', now: 10, zhihuStatus: 'ready', zhihuSnapshot: hits });
        const older = store.add({ query: '早期资料', now: 5 });
        expect(first).toMatchObject({
          query, sourceApp: 'code.exe', zhihuStatus: 'pending', zhihuSnapshot: [],
          note: '', tags: [], createdAt: 10, updatedAt: 10,
        });
        expect(store.getById(second.id)).toEqual(second);
        expect(store.list().map(({ id }) => id)).toEqual([second.id, first.id, older.id]);
        expect(store.list(1)).toEqual([second]);
        expect(store.list(0)).toEqual([]);
        expect(store.count()).toBe(3);
        expect(store.remove(older.id)).toBe(true);
        expect(store.remove(older.id)).toBe(false);
        expect(store.getById(older.id)).toBeNull();
      } finally {
        store.close();
      }

      const reopened = createBasketStore(path);
      try {
        expect(reopened.list()[0].zhihuSnapshot).toEqual(hits);
        expect(reopened.count()).toBe(2);
        reopened.clear();
        expect(reopened.count()).toBe(0);
        expect(reopened.list()).toEqual([]);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('updates notes, tags and search status independently', () => {
    const store = createBasketStore(':memory:');
    try {
      const item = store.add({ query, note: '对照团队规模', tags: ['调研'], now: 0 });
      const tagged = store.update(item.id, { tags: ['协作', '待核实'] });
      expect(tagged).toMatchObject({ note: '对照团队规模', tags: ['协作', '待核实'], createdAt: 0 });
      expect(tagged!.updatedAt).toBeGreaterThan(0);
      const ready = store.updateZhihu(item.id, { status: 'ready', snapshot: hits });
      expect(ready).toMatchObject({ zhihuStatus: 'ready', zhihuSnapshot: hits, tags: ['协作', '待核实'] });
      expect(store.update(item.id, {})).toEqual(ready);
      expect(store.update(item.id, { note: '', tags: [] })).toMatchObject({ note: '', tags: [], zhihuSnapshot: hits });
      expect(store.updateZhihu(item.id, { status: 'offline', snapshot: [] })).toMatchObject({ zhihuStatus: 'offline', zhihuSnapshot: [] });
      expect(store.update(-1, { note: '' })).toBeNull();
      expect(store.updateZhihu(-1, { status: 'offline', snapshot: [] })).toBeNull();
    } finally {
      store.close();
    }
  });

  it('exports the original selection and its two highest-voted source summaries', () => {
    const store = createBasketStore(':memory:');
    try {
      const item = store.add({ query, note: '复查跨时区样本', tags: ['调研', '协作'], zhihuSnapshot: hits });
      const comments = basketItemsToDraftComments([item]);
      expect(comments).toHaveLength(3);
      expect(comments[0].text).toContain(query);
      expect(comments[0].text).toContain('复查跨时区样本');
      expect(comments[0].text).toContain('调研');
      expect(comments[0].text).toContain('协作');
      expect(comments.slice(1)).toEqual([
        expect.objectContaining({ author: '答主乙', text: expect.stringContaining(hits[1].excerpt), likes: 120 }),
        expect.objectContaining({ author: '答主丙', text: expect.stringContaining(hits[2].excerpt), likes: 80 }),
      ]);
      expect(new Set(comments.map(({ id }) => id)).size).toBe(3);
      expect(item.zhihuSnapshot).toEqual(hits);
      expect(basketItemsToDraftComments([])).toEqual([]);
    } finally {
      store.close();
    }
  });
});

describe('知乎压缩卡', () => {
  it.each([JSON.stringify(modelCard), `\x60\x60\x60json\n${JSON.stringify(modelCard)}\n\x60\x60\x60`])('accepts strict JSON with or without Markdown fences', async (response) => {
    const complete = vi.fn(async () => response);
    const result = await summarizeZhihuHits({ query, hits, llm: { complete }, now: 42 });
    expect(result).toMatchObject({ query, sourceCount: 3, createdAt: 42, mode: 'llm', consensus: modelCard.consensus, gaps: modelCard.gaps, counterQuestions: modelCard.counterQuestions });
    expect(result.oneLineVerdict).toContain(modelCard.oneLineVerdict);
    expect(complete).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      system: expect.stringContaining('第三人称'),
      prompt: expect.stringContaining(hits[1].topComments[0]),
    }));
    expectPersona(result);
  });

  it.each([
    ['invalid JSON', '暂时无法返回'],
    ['wrong field types', JSON.stringify({ ...modelCard, gaps: [3] })],
    ['empty field', JSON.stringify({ ...modelCard, gaps: [' '] })],
    ['first person and cutesy fillers', JSON.stringify({ ...modelCard, oneLineVerdict: '我看完啦，回去试试哦呀。' })],
  ])('falls back for %s', async (_case, response) => {
    const result = await summarizeZhihuHits({ query, hits, llm: { complete: async () => response } });
    expect(result.mode).toBe('heuristic');
    expectPersona(result);
  });

  it('uses high-vote evidence and hot comments when the model is absent or rejects', async () => {
    const direct = await summarizeZhihuHits({ query, hits, llm: null, now: 42 });
    const rejected = await summarizeZhihuHits({ query, hits, now: 42, llm: { async complete() { throw new Error('offline'); } } });
    expect(rejected).toEqual(direct);
    expect(direct).toMatchObject({ sourceCount: 3, mode: 'heuristic' });
    expect(direct.consensus.length).toBeGreaterThanOrEqual(2);
    expect(direct.consensus.length).toBeLessThanOrEqual(3);
    expect(direct.gaps.length).toBeGreaterThanOrEqual(2);
    expect(direct.gaps.length).toBeLessThanOrEqual(3);
    expect(direct.counterQuestions).toHaveLength(3);
    expect(direct.consensus[0]).toContain(hits[1].excerpt);
    expect(direct.gaps.join(' ')).toContain('跨时区交接');
    expectPersona(direct);
  });

  it('produces a usable card without claiming consensus from empty or sparse evidence', async () => {
    const complete = vi.fn(async () => JSON.stringify(modelCard));
    const empty = await summarizeZhihuHits({ query, hits: [], llm: { complete } });
    expect(complete).not.toHaveBeenCalled();
    expect(empty).toMatchObject({ query, sourceCount: 0, mode: 'heuristic' });
    expect(empty.consensus).toHaveLength(2);
    expect(empty.consensus.join(' ')).toContain('不足');
    expect(empty.counterQuestions).toHaveLength(3);
    expectPersona(empty);

    const sparse = await summarizeZhihuHits({ query, hits: [{ ...hits[1], excerpt: '我靠异步文档减少会议呀' }] });
    expect(sparse.consensus.join(' ')).toContain('异步文档减少会议');
    expectPersona(sparse);
  });

  it('falls back within three seconds when the model hangs', async () => {
    vi.useFakeTimers();
    try {
      const pending = summarizeZhihuHits({ query, hits, llm: { complete: () => new Promise(() => {}) } });
      await vi.advanceTimersByTimeAsync(3_000);
      expect((await pending).mode).toBe('heuristic');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('划词连招', () => {
  it('merges built-ins, preserves custom steps in order, and removes invalid steps and duplicate ids', () => {
    const normalized = normalizeMacros([
      macro(['local_search', 'unsupported' as SelectionMacroStepKind, 'draft']),
      macro(['clip']),
      { ...macro(['invalid' as SelectionMacroStepKind]), id: 'invalid' },
    ]);
    expect(normalized.filter(({ id }) => id === 'custom')).toEqual([expect.objectContaining({ steps: ['local_search', 'draft'] })]);
    expect(normalized.some(({ id }) => id === 'invalid')).toBe(false);
    expect(normalizeMacros([])).toEqual(normalizeMacros());
    expect(normalized).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'macro-silent-research', steps: ['basket', 'zhihu_search'], silent: true, tag: '调研', builtIn: true }),
      expect.objectContaining({ id: 'macro-deep-angle', steps: ['zhihu_search', 'zhihu_digest'], silent: false, builtIn: true }),
      expect.objectContaining({ id: 'macro-memory-clip', steps: ['memory', 'basket'], silent: true, tag: '灵感', builtIn: true }),
    ]));
  });

  it.each(['live', 'cache', 'offline', 'reject'] as const)('saves a pending basket entry and writes back %s search status', async (source) => {
    const store = createBasketStore(':memory:');
    try {
      const selected = BUILTIN_MACROS.find(({ id }) => id === 'macro-silent-research')!;
      const result = await runSelectionMacro({
        macro: selected, query: ` ${query} `, sourceApp: 'code.exe',
        handlers: {
          addToBasket: store.add,
          updateBasketZhihu: store.updateZhihu,
          async zhihuSearch(context) {
            expect(context).toMatchObject({ query, sourceApp: 'code.exe', silent: true });
            expect(store.list()).toEqual([expect.objectContaining({ query, tags: ['调研'], zhihuStatus: 'pending' })]);
            if (source === 'reject') throw new Error('知乎服务不可用');
            return searchResult('zhihu', source);
          },
        },
      });
      const ready = source === 'live' || source === 'cache';
      expect(result).toMatchObject({
        macroId: selected.id, macroName: selected.name, query,
        executedSteps: source === 'reject' ? ['basket'] : ['basket', 'zhihu_search'],
        basketItem: { zhihuStatus: ready ? 'ready' : 'offline', zhihuSnapshot: ready ? hits : [] },
      });
      expect(store.list()).toEqual([result.basketItem]);
    } finally {
      store.close();
    }
  });

  it('forwards Zhihu results to the digest and carries the results to later steps', async () => {
    const selected = BUILTIN_MACROS.find(({ id }) => id === 'macro-deep-angle')!;
    const zhihu = searchResult();
    const local = searchResult('local', 'offline');
    const order: string[] = [];
    const result = await runSelectionMacro({
      macro: { ...selected, steps: ['zhihu_search', 'local_search', 'zhihu_digest', 'clip', 'draft', 'chat'] }, query,
      handlers: {
        async zhihuSearch() { order.push('zhihu'); return zhihu; },
        async localSearch() { order.push('local'); return local; },
        async summarizeZhihu({ query: digestQuery, hits: digestHits }) {
          order.push('digest');
          expect(digestQuery).toBe(query);
          expect(digestHits).toEqual(hits);
          return summarizeZhihuHits({ query: digestQuery, hits: digestHits });
        },
        async clip() { order.push('clip'); },
        async sendToDraft(context) {
          order.push('draft');
          expect(context).toMatchObject({ searchResult: local, digest: { sourceCount: 3 }, silent: false });
        },
        async sendToChat() { order.push('chat'); },
      },
    });
    expect(order).toEqual(['zhihu', 'local', 'digest', 'clip', 'draft', 'chat']);
    expect(result.executedSteps).toEqual(['zhihu_search', 'local_search', 'zhihu_digest', 'clip', 'draft', 'chat']);
    expect(result.searchResult).toEqual(local);
    expect(result.digest?.consensus[0]).toContain(hits[1].excerpt);
  });

  it('awaits memory before saving the basket and skips absent handlers', async () => {
    const store = createBasketStore(':memory:');
    try {
      let remembered = '';
      const selected = BUILTIN_MACROS.find(({ id }) => id === 'macro-memory-clip')!;
      const result = await runSelectionMacro({
        macro: { ...selected, steps: ['memory', 'basket', 'clip'] }, query,
        handlers: {
          async addMemory(context) { await Promise.resolve(); remembered = context.query; },
          async addToBasket(input) {
            expect(remembered).toBe(query);
            return store.add(input);
          },
        },
      });
      expect(result.executedSteps).toEqual(['memory', 'basket']);
      expect(result.basketItem).toMatchObject({ tags: ['灵感'] });
    } finally {
      store.close();
    }
  });

  it('stores an existing snapshot directly when search precedes the basket step', async () => {
    const store = createBasketStore(':memory:');
    try {
      const result = await runSelectionMacro({
        macro: macro(['zhihu_search', 'basket', 'zhihu_digest']), query,
        handlers: { zhihuSearch: async () => searchResult(), addToBasket: store.add },
      });
      expect(result.basketItem).toMatchObject({ zhihuStatus: 'ready', zhihuSnapshot: hits });
      expect(result.digest).toMatchObject({ sourceCount: 3, mode: 'heuristic' });
    } finally {
      store.close();
    }
  });
});
