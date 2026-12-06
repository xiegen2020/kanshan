import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideOfflineChatTurn, DEMO_COMMENT_CARDS, DEMO_COMIC_REL_PATH, DEMO_HOT_TOPICS, DEMO_ME_OVERVIEW,
  DEMO_MEMORIES_SEED, DEMO_QUESTIONS, DEMO_RAW_COMMENTS, DEMO_ZHIHU_SEARCH_POOL,
} from '../../../src/core/offline/demoCatalog.js';
import { createAppRuntime } from '../../../src/main/appRuntime.js';
import type {
  AppStatusDTO,
  ActivityHeatmapSnapshotDTO,
  DiaryDTO,
  DreamDTO,
  FullDraftDTO,
  LedgerSnapshotDTO,
  McpServerDTO,
  MemoryDTO,
  ProactiveCallTriggerResultDTO,
  QuickSearchResultDTO,
  QuickSearchSnapshotDTO,
  SkillDTO,
  TurnResponse,
  WritingProfileDTO,
  ZhihuSearchItemDTO,
} from '../../../src/shared/apiTypes.js';

function expectDrafts(drafts: FullDraftDTO[]) {
  expect(drafts).toHaveLength(3);
  expect(drafts.map((draft) => draft.brief?.framework).sort()).toEqual(['comparison', 'retrospective', 'viewpoint']);
  for (const draft of drafts) {
    expect(draft.sections.length).toBeGreaterThanOrEqual(3);
    expect(draft.sections.every(({ citations }) => citations.length > 0)).toBe(true);
    expect(draft.viewpointCards?.length).toBeGreaterThan(1);
    expect(draft.conflicts?.length).toBeGreaterThan(0);
    expect(Object.keys(draft.review?.scores ?? {})).toHaveLength(5);
    expect(draft.styleCard?.opener).toBeTruthy();
  }
}

function expectLedger(ledger: LedgerSnapshotDTO) {
  expect(ledger.positions.map(({ symbol }) => symbol).sort()).toEqual(['hk00700', 'sh510300', 'sh600519', 'sz002594', 'sz300750']);
  expect(ledger.txs).toHaveLength(12);
  expect(new Set(ledger.txs.map(({ mood }) => mood))).toEqual(new Set(['冷静', '克制', '焦虑', '追高', '果断']));
  expect(ledger.txs.some((tx) => tx.side === 'sell' && tx.pnl < 0)).toBe(true);
  expect(ledger.txs.some((tx) => tx.side === 'sell' && tx.pnl > 0)).toBe(true);
  expect(ledger.reviews).toHaveLength(4);
  expect(ledger.plans.map(({ status }) => status).sort()).toEqual(['active', 'draft', 'executed']);
  expect(ledger.curve).toHaveLength(14);
  expect(Object.keys(ledger.heat)).toHaveLength(4);
  expect(ledger.curve.at(-1)?.value).toBeCloseTo(ledger.summary.totalAsset, 1);
}

it('ships a complete Zhihu catalog with traceable demo references', () => {
  expect(DEMO_RAW_COMMENTS).toHaveLength(8);
  expect(DEMO_COMMENT_CARDS).toHaveLength(8);
  expect(DEMO_COMMENT_CARDS[0]).toMatchObject({ author: '王小明', chars: 126 });
  expect(DEMO_ZHIHU_SEARCH_POOL).toHaveLength(12);
  expect(DEMO_QUESTIONS).toHaveLength(8);
  expect(DEMO_ME_OVERVIEW.contents).toHaveLength(6);
  expect(DEMO_ME_OVERVIEW.favorites).toHaveLength(6);
  expect(DEMO_HOT_TOPICS).toHaveLength(5);
  for (const topic of DEMO_HOT_TOPICS) {
    expect(topic.angles).toHaveLength(3);
    expect([topic.why, topic.consensus, topic.gap].every(Boolean)).toBe(true);
    expect(topic.searchRefs?.length).toBeGreaterThan(0);
    for (const ref of topic.searchRefs ?? []) expect(DEMO_ZHIHU_SEARCH_POOL.some(({ url }) => url === ref.url)).toBe(true);
  }
});

describe('offline chat catalog', () => {
  it.each([
    ['看看我的评论区', 'read_comments', [{ author: '王小明', quote: '家里人是怎么同意的？' }], '王小明'],
    ['看今天热榜', 'hot_topics', { title: '大厂生活', gap: '留下来的人' }, '留下来的人'],
    ['写草稿：工作与生活', 'write_draft', { title: '工作与生活', sections: [{}] }, '共 1 节'],
    ['帮我看图', 'see_image', { description: '桌上的北极狐' }, '桌上的北极狐'],
  ])('routes %s to %s and summarizes its result', (prompt, tool, result, excerpt) => {
    const decision = decideOfflineChatTurn(prompt);
    expect(decision.toolCall?.name).toBe(tool);
    expect(JSON.parse(decision.toolCall!.args)).toEqual(expect.any(Object));
    expect(decideOfflineChatTurn(prompt, JSON.stringify(result))).toEqual({ content: expect.stringContaining(excerpt) });
  });

  it.each([
    ['嗨，你是谁？', '短尾巴北极狐'],
    ['今天加班好累', '陪你坐一会儿'],
    ['明天提醒我交稿', '小纸条'],
    ['别提了', '不再主动提起'],
    ['帮我看看持仓', '止损计划'],
    ['晚安', '明天见'],
  ])('answers the companion prompt %s', (prompt, excerpt) => {
    expect(decideOfflineChatTurn(prompt)).toEqual({ content: expect.stringContaining(excerpt) });
  });
});

describe('portable desktop demo runtime', () => {
  it('seeds a fresh workspace once and completes Zhihu, stock and chat flows locally', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'kanshan-offline-test-'));
    const fetch = vi.fn().mockRejectedValue(new Error('Network disabled in offline demo tests'));
    vi.stubGlobal('fetch', fetch);
    const opts = {
      rootDir: process.cwd(),
      dataDir,
      offlineDemo: true,
      env: { ARK_API_KEY: 'test-placeholder', DOUBAO_APP_ID: 'test-placeholder', DOUBAO_ACCESS_TOKEN: 'test-placeholder' },
    };
    let runtime: ReturnType<typeof createAppRuntime> | undefined;
    try {
      runtime = createAppRuntime(opts);
      expect(runtime.getStatus()).toMatchObject({ demoMode: true, voiceReady: false });
      expect(runtime.getAsrConfig()).toMatchObject({ ok: false });
      expect(runtime.llmInfo.apiKey).toBeNull();
      const initialMemories = runtime.listMemories();
      expect(initialMemories).toEqual(expect.arrayContaining(DEMO_MEMORIES_SEED.map(({ subject, kind }) =>
        expect.objectContaining({ subject, kind }),
      )));
      expect(initialMemories).toHaveLength(12);
      expect(initialMemories.filter((m) => m.kind === 'promise' && (m.dueAt ?? 0) > Date.now())).toHaveLength(3);
      expect(runtime.listFeeds()).toHaveLength(6);
      expectDrafts(runtime.listDrafts());
      expect(runtime.getWritingProfile().rules).toHaveLength(5);
      const diaries = runtime.listDiary();
      expect(diaries).toHaveLength(4);
      const comic = diaries[0]?.comic;
      expect(comic?.imageUrl).toMatch(/^data:image\/jpeg;base64,/);
      expect(comic?.panels).toHaveLength(6);
      expect(diaries.slice(1).every((diary) => diary.comic?.imageUrl.startsWith('data:image/svg+xml'))).toBe(true);
      expect(runtime.listDreams()).toHaveLength(3);
      expect((await runtime.paintDream('结冰的墨水')).source).toBe('watercolor-svg');
      const clips = runtime.getQuickSearchSnapshot();
      expect(clips.records).toHaveLength(6);
      expect(clips.basket).toHaveLength(5);
      expect(clips.settings.macros).toHaveLength(3);
      expect(runtime.listSkills()).toHaveLength(4);
      expect(runtime.listSkills().filter(({ loaded }) => loaded)).toHaveLength(3);
      expect(runtime.listMcpServers()).toEqual([expect.objectContaining({ readOnly: true }), expect.objectContaining({ readOnly: true })]);
      expect((await runtime.getActivityHeatmap({ days: 90 })).cells.filter((cell) => cell.totalActivities > 0).length).toBeGreaterThan(60);

      expect(await runtime.fetchComments({ mode: 'cli', limit: 1 })).toMatchObject({ comments: [expect.objectContaining({ author: expect.any(String) })] });
      expect(await runtime.fetchHotTopic({ preferDemo: false })).toMatchObject({ title: expect.any(String), gap: expect.any(String) });
      const hits = await runtime.searchZhihu({ query: '离开大厂', count: 2 });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].title).toContain('大厂');
      expect((await runtime.fetchStockSnapshot()).holdings).toEqual(expect.arrayContaining([
        expect.objectContaining({ symbol: 'sz300750', quote: expect.objectContaining({ price: expect.any(Number) }) }),
      ]));
      const ledger = await runtime.getTradingLedger();
      expectLedger(ledger);
      expect((await runtime.reviewTradingLedger()).snapshot.txs).toEqual(ledger.txs);
      await runtime.checkStockCompanionPulse({ manualMode: 'auto', refreshQuotes: true });
      expect(await runtime.installMcpPreset('fetch')).toMatchObject({ ok: false });

      const reply = await runtime.submitTurn({ source: 'text', text: '看看我的评论区' });
      expect(reply.reply).toContain('王小明');
      expect(reply.toolCalls).toEqual([expect.objectContaining({ name: 'read_comments', ok: true })]);
      const greeting = await runtime.submitTurn({ source: 'text', text: '你好' });
      expect(greeting.reply).toContain('短尾巴北极狐');
      expect(fetch).not.toHaveBeenCalled();

      const keptMemory = runtime.addMemory({ kind: 'event', subject: '重启测试', content: '这条纸条保留到下一次启动。' });
      const memoryIds = runtime.listMemories().map(({ id }) => id).sort((a, b) => a - b);
      await runtime.close();
      runtime = undefined;
      runtime = createAppRuntime(opts);
      expect(runtime.listMemories().map(({ id }) => id).sort((a, b) => a - b)).toEqual(memoryIds);
      expect(runtime.listMemories()).toContainEqual(expect.objectContaining({ id: keptMemory.id, subject: keptMemory.subject }));
    } finally {
      try {
        await runtime?.close();
      } finally {
        vi.unstubAllGlobals();
        rmSync(dataDir, { recursive: true, force: true });
      }
    }
  });
});

describe('static browser demo engine', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { origin: 'http://127.0.0.1:4173' },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      setTimeout,
      clearTimeout,
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network disabled in offline demo tests')));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ships the same seed coverage and runs a selection macro locally', async () => {
    const { invokeOfflineApi: invoke } = await import('../../../src/renderer/lib/offlineDemoEngine.js');
    expect(await invoke('listMemories')).toHaveLength(12);
    expect(await invoke('listFeeds')).toHaveLength(6);
    expectDrafts(await invoke<FullDraftDTO[]>('listDrafts'));
    expect((await invoke<WritingProfileDTO>('getWritingProfile')).rules).toHaveLength(5);
    const diaries = await invoke<DiaryDTO[]>('listDiary');
    expect(diaries).toHaveLength(4);
    expect(diaries.slice(1).every((diary) => diary.comic?.imageUrl.startsWith('data:image/svg+xml'))).toBe(true);
    expect((await invoke<DreamDTO[]>('listDreams')).map(({ imageDataUrl }) => imageDataUrl)).toEqual([
      './pet-sprites/dreams/dream-book-ice.png', './pet-sprites/dreams/dream-silver-cod.png', './pet-sprites/dreams/dream-paper-boats.png',
    ]);
    expect(await invoke('paintDream', { hint: '冰湖' })).toMatchObject({ source: 'watercolor-svg', imageDataUrl: expect.stringMatching(/^data:image\/svg\+xml/) });
    const clips = await invoke<QuickSearchSnapshotDTO>('getQuickSearchSnapshot');
    expect(clips.records).toHaveLength(6);
    expect(clips.records.every((clip) => clip.zhihuSnapshot.length > 0)).toBe(true);
    expect(clips.basket).toHaveLength(5);
    expect(clips.settings.macros).toHaveLength(3);
    expect(await invoke('runSelectionMacro', { macroId: 'macro-memory-clip', query: '今天的摘录' })).toMatchObject({ executedSteps: ['memory', 'basket'] });
    expect(await invoke('listMemories')).toHaveLength(13);
    expect((await invoke<QuickSearchSnapshotDTO>('getQuickSearchSnapshot')).basket).toHaveLength(6);
    const skills = await invoke<SkillDTO[]>('listSkills');
    expect(skills).toHaveLength(4);
    expect(skills.filter(({ loaded }) => loaded)).toHaveLength(3);
    expect((await invoke<McpServerDTO[]>('listMcpServers')).filter(({ readOnly }) => readOnly)).toHaveLength(2);
    expectLedger(await invoke<LedgerSnapshotDTO>('getTradingLedger'));
    const heatmap = await invoke<ActivityHeatmapSnapshotDTO>('getActivityHeatmap', { days: 90 });
    expect(heatmap.cells).toHaveLength(90);
    expect(heatmap.summary.activeDays).toBeGreaterThan(60);
  });

  it('exposes demo data and persists memory, search and trade changes across reloads', async () => {
    const { invokeOfflineApi } = await import('../../../src/renderer/lib/offlineDemoEngine.js');
    expect(await invokeOfflineApi<AppStatusDTO>('getStatus')).toMatchObject({ mode: 'web', demoMode: true, voiceReady: true });
    const [diary] = await invokeOfflineApi<DiaryDTO[]>('listDiary');
    expect(diary.comic?.imageUrl).toBe(`./pet-sprites/${DEMO_COMIC_REL_PATH}`);
    const hits = await invokeOfflineApi<ZhihuSearchItemDTO[]>('searchZhihu', { query: '离开大厂', count: 2 });
    expect(hits[0]?.title).toContain('大厂');
    const search = await invokeOfflineApi<QuickSearchResultDTO>('quickSearch', { query: '离开大厂', zhihuCount: 2 });
    expect(search.zhihu.source).toBe('demo');
    expect(search.zhihu.items.map(({ title }) => title)).toEqual(hits.map(({ title }) => title));

    const memory = await invokeOfflineApi<MemoryDTO>('addMemory', { kind: 'event', subject: '浏览器测试', content: '刷新后仍然存在。' });
    const seed = await invokeOfflineApi<LedgerSnapshotDTO>('getTradingLedger');
    const ledger = await invokeOfflineApi<LedgerSnapshotDTO>('recordTrade', { symbol: 'sz300750', side: 'buy', price: 250, qty: 1 });
    expect(ledger.txs).toHaveLength(seed.txs.length + 1);

    vi.resetModules();
    const reloaded = await import('../../../src/renderer/lib/offlineDemoEngine.js');
    expect(await reloaded.invokeOfflineApi<MemoryDTO[]>('listMemories')).toContainEqual(memory);
    expect((await reloaded.invokeOfflineApi<LedgerSnapshotDTO>('getTradingLedger')).txs).toEqual(ledger.txs);
    reloaded.resetOfflineDemoState();
    expect(await reloaded.invokeOfflineApi<MemoryDTO[]>('listMemories')).toHaveLength(DEMO_MEMORIES_SEED.length);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('streams a chat tool turn and simulates an incoming voice call with transcripts', async () => {
    const { invokeOfflineApi, subscribeOffline } = await import('../../../src/renderer/lib/offlineDemoEngine.js');
    const progress = vi.fn();
    const transcript = vi.fn();
    const offProgress = subscribeOffline('onTurnProgress', progress);
    const offTranscript = subscribeOffline('onVoiceTranscript', transcript);
    try {
      const turn = invokeOfflineApi<TurnResponse>('submitTurn', { source: 'text', text: '看看我的评论区' });
      await vi.advanceTimersByTimeAsync(560);
      expect(await turn).toMatchObject({ offline: true, reply: expect.stringContaining('王小明'), toolCalls: [{ name: 'read_comments', ok: true }] });
      expect(progress.mock.calls.map(([event]) => event.type)).toEqual(['model_wait', 'tool_start', 'tool_end', 'done']);

      const call = await invokeOfflineApi<ProactiveCallTriggerResultDTO>('triggerCompanionCall', { scene: 'auto' });
      expect(call).toMatchObject({ dispatched: true, bubble: { kind: 'call-invite' } });
      const accepted = await invokeOfflineApi<{ startVoiceCall: boolean; callBriefId: string }>('handleBubbleAction', {
        bubbleId: call.bubble?.id,
        actionId: 'call:accept',
      });
      expect(accepted.startVoiceCall).toBe(true);
      await invokeOfflineApi('startVoiceCall', undefined, [accepted.callBriefId]);
      expect((await invokeOfflineApi<AppStatusDTO>('getStatus')).voiceState).toBe('connecting');
      await vi.advanceTimersByTimeAsync(4_800);
      expect(transcript.mock.calls.map(([event]) => [event.role, event.final])).toEqual([['assistant', true], ['user', true]]);
      await invokeOfflineApi('toggleVoice');
      expect((await invokeOfflineApi<AppStatusDTO>('getStatus')).voiceState).toBe('idle');
      await vi.runAllTimersAsync();
      expect(transcript).toHaveBeenCalledTimes(2);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      offProgress();
      offTranscript();
    }
  });

  it('completes the full offline writing loop: hot list -> research -> write -> edit -> revise -> restore -> cover -> publish -> delete', async () => {
    const { invokeOfflineApi } = await import('../../../src/renderer/lib/offlineDemoEngine.js');
    const hotList = await invokeOfflineApi<Array<{ title: string; source: string }>>('fetchHotTopicList', { limit: 4 });
    expect(hotList.length).toBeGreaterThan(0);

    const research = await invokeOfflineApi<{
      query: string;
      thesis?: string;
      materials: Array<{ cid: string; text: string }>;
      dynamicQuestions: string[];
      suggestedOutline: string[];
    }>('researchDraftTopic', {
      topic: 'AI 编程提效',
      thesis: '先用小任务验证边界，再决定要不要全量切换',
      sources: ['zhihu', 'zhida', 'local', 'basket'],
    });
    expect(research.materials.length).toBeGreaterThan(0);
    expect(research.dynamicQuestions).toHaveLength(5);

    const draft = await invokeOfflineApi<FullDraftDTO>('generateDraft', {
      title: 'AI 编程提效的真实边界',
      thesis: research.thesis,
      materials: research.materials,
      outline: research.suggestedOutline,
      dynamicQuestions: research.dynamicQuestions,
      oralAnswers: { q1: '用过三个月', q2: '周五上线前核对了两个接口' },
      framework: 'comparison',
    });
    expect(draft.id).toBeTruthy();
    expect(draft.status).toBe('drafting');

    const edited = await invokeOfflineApi<FullDraftDTO>('saveManualDraftEdit', {
      draft,
      title: 'AI 编程提效：先划边界再提速',
      sections: draft.sections.map((section, idx) =>
        idx === 0 ? { ...section, content: `${section.content}\n其实团队先从小模块试最稳。` } : section,
      ),
      label: '手动精修第一节',
    });
    expect(edited.title).toBe('AI 编程提效：先划边界再提速');
    expect(edited.revisions?.length).toBeGreaterThanOrEqual(1);

    const revised = await invokeOfflineApi<FullDraftDTO>('reviseDraftGlobally', {
      draft: edited,
      instruction: '整体更克制，收紧开头',
    });
    expect(revised.revisions?.length).toBeGreaterThanOrEqual(2);

    const firstRevisionId = revised.revisions![0].id;
    const restored = await invokeOfflineApi<FullDraftDTO>('restoreDraftRevision', {
      draftId: draft.id,
      revisionId: firstRevisionId,
    });
    expect(restored.title).toBe('AI 编程提效的真实边界');

    const finalized = await invokeOfflineApi<FullDraftDTO>('updateDraftStatus', {
      draftId: draft.id,
      status: 'finalized',
    });
    expect(finalized.status).toBe('finalized');

    const cover = await invokeOfflineApi<{ imageUrl: string; source: string }>('generateDraftCover', {
      draftId: draft.id,
      title: finalized.title,
      ratio: '16:9',
    });
    expect(cover.source).toBe('editorial-svg');
    expect(cover.imageUrl).toMatch(/^data:image\/svg\+xml/);

    const clean = await invokeOfflineApi<{ title: string; mode: string; markdown: string }>('formatDraftForPublish', {
      draftId: draft.id,
      mode: 'clean',
    });
    expect(clean.markdown).not.toMatch(/\[[cu]\d+\]/);

    const xpost = await invokeOfflineApi<{ platform: string; title: string }>('crossPostDraft', {
      draftId: draft.id,
      platform: 'xiaohongshu',
    });
    expect(xpost.platform).toBe('xiaohongshu');
    const saved = (await invokeOfflineApi<FullDraftDTO[]>('listDrafts')).find((item) => item.id === draft.id);
    expect(saved?.crossPosts?.xiaohongshu?.title).toBe(xpost.title);

    const deleted = await invokeOfflineApi<boolean>('deleteDraft', { draftId: draft.id });
    expect(deleted).toBe(true);
    expect((await invokeOfflineApi<FullDraftDTO[]>('listDrafts')).some((item) => item.id === draft.id)).toBe(false);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
