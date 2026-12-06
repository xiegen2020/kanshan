import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSqliteMemoryStore } from '../../../src/core/memory/sqliteStore.js';
import {
  buildSelectionMenuDescriptor,
  normalizeQuickSearchSettings,
  normalizeSelectionText,
  runQuickSearch,
  searchLocalCorpus,
  shouldSuppressSelectionTrigger,
} from '../../../src/core/quicksearch/engine.js';
import { createSelectionStore } from '../../../src/core/quicksearch/store.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zhihu-pet-qs-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('SelectionStore (SQLite FTS5 + 轨迹聚合)', () => {
  it('records trails, searches Chinese 2-char and FTS5 queries, aggregates top keywords and stats', () => {
    const dir = makeTempDir();
    const store = createSelectionStore(join(dir, 'quicksearch.sqlite'));
    const base = Date.now();

    const r1 = store.record({
      query: '量子计算',
      action: 'zhihu_search',
      sourceApp: 'msedge.exe',
      captureMethod: 'uia',
      zhihuHits: 5,
      localHits: 2,
      zhihuSnapshot: [
        {
          title: '量子计算的实用门槛在哪？',
          author: '答主甲',
          contentType: 'answer',
          contentId: '101',
          excerpt: '纠错码仍是核心瓶颈',
          url: 'https://www.zhihu.com/question/1/answer/101',
          votes: 880,
          comments: 40,
          topComments: ['写得很透彻'],
        },
      ],
      now: base - 3000,
    });

    const r2 = store.record({
      query: '  量子计算  ',
      action: 'local_search',
      sourceApp: 'code.exe',
      captureMethod: 'clipboard',
      zhihuHits: 5,
      localHits: 3,
      now: base - 1000,
    });

    const r3 = store.record({
      query: '茅台',
      action: 'clip',
      sourceApp: 'chrome.exe',
      captureMethod: 'uia',
      note: '消费龙头观察',
      now: base,
    });

    expect(r1.id).toBeGreaterThan(0);
    expect(r2.normalizedQuery).toBe('量子计算');
    expect(store.search('量子计算').length).toBe(2);
    expect(store.search('茅台').length).toBe(1);
    expect(store.search('消费龙头').length).toBe(1);

    const snap = store.getLatestSnapshot('量子计算');
    expect(snap).toHaveLength(1);
    expect(snap![0].title).toContain('量子计算');

    const pinned = store.update(r3.id, { pinned: true, note: '白酒观察笔记' });
    expect(pinned?.pinned).toBe(true);
    expect(pinned?.note).toBe('白酒观察笔记');

    const top = store.topKeywords(10);
    // 置顶的「茅台」优先，紧接着高频 2 次的「量子计算」
    expect(top[0].normalizedQuery).toBe('茅台');
    expect(top[1].normalizedQuery).toBe('量子计算');
    expect(top[1].count).toBe(2);
    expect(top[1].sourceApps).toEqual(expect.arrayContaining(['msedge.exe', 'code.exe']));

    const stats = store.stats(base);
    expect(stats.totalRecords).toBe(3);
    expect(stats.todayRecords).toBe(3);
    expect(stats.uniqueQueries).toBe(2);
    expect(stats.zhihuSearches).toBe(1);
    expect(stats.localSearches).toBe(1);
    expect(stats.estimatedMinutesSaved).toBeGreaterThan(0);

    expect(store.remove(r2.id)).toBe(true);
    expect(store.list().length).toBe(2);

    store.clearAll();
    expect(store.list()).toHaveLength(0);
    store.close();
  });
});

describe('Selection normalization & suppression guardrails', () => {
  it('filters punctuation noise, detects stock codes, and enforces quiet/excluded/dedupe rules', () => {
    expect(normalizeSelectionText('   ...?!  ')).toBeNull();
    expect(normalizeSelectionText('a', { minChars: 2 })).toBeNull();

    const stockSel = normalizeSelectionText('sh600519');
    expect(stockSel?.stockCode).toBe('600519');

    const settings = normalizeQuickSearchSettings();
    expect(
      shouldSuppressSelectionTrigger({
        settings,
        focusQuiet: true,
        sourceApp: 'chrome.exe',
        text: '测试划词',
      }),
    ).toMatchObject({ suppress: true, reason: 'focus-quiet' });

    expect(
      shouldSuppressSelectionTrigger({
        settings,
        focusQuiet: false,
        sourceApp: '1password.exe',
        text: '秘密词条',
      }),
    ).toMatchObject({ suppress: true, reason: 'excluded-app' });

    expect(
      shouldSuppressSelectionTrigger({
        settings,
        focusQuiet: false,
        sourceApp: 'electron.exe',
        text: '应用内划词',
      }),
    ).toMatchObject({ suppress: true, reason: 'self-app' });

    // 热键主动触发应穿透专注静默与排除表（用户显式按 Alt+Q）
    const hotkeyRes = shouldSuppressSelectionTrigger({
      settings,
      focusQuiet: true,
      sourceApp: 'code.exe',
      text: '显式热键查词',
      isHotkey: true,
    });
    expect(hotkeyRes.suppress).toBe(false);
    expect(hotkeyRes.normalized?.text).toBe('显式热键查词');

    // 2.5 秒内相同划词自动去重
    const now = Date.now();
    expect(
      shouldSuppressSelectionTrigger({
        settings,
        focusQuiet: false,
        sourceApp: 'chrome.exe',
        text: '重复词',
        lastText: '重复词',
        lastAt: now - 1000,
        nowMs: now,
      }),
    ).toMatchObject({ suppress: true, reason: 'dedupe' });
  });
});

describe('QuickSearch engine (Zhihu #1 + Local corpus #2 + native menu)', () => {
  it('puts Zhihu search first, searches all local sources respecting boundary mute, and falls back to snapshot offline', async () => {
    const dir = makeTempDir();
    const sqlite = createSqliteMemoryStore(join(dir, 'pet.sqlite'));
    const selectionStore = createSelectionStore(join(dir, 'quicksearch.sqlite'));

    sqlite.add({ kind: 'fact', subject: '项目', content: '正在研究 AI Agent 工作流编排', importance: 4 });
    sqlite.add({ kind: 'event', subject: '前任', content: 'AI Agent 吵架记录', importance: 3 });
    sqlite.muteTopic('前任', '别提了');
    sqlite.addDiary({ date: '2026-12-06', content: '今天一起折腾了 AI Agent 划词功能。', mood: 'happy' });
    sqlite.saveDraft({
      id: 'd-1',
      title: '为什么 AI Agent 不该抢用户控制权',
      markdown: '真正省时间的 AI Agent 应该像快捷键和右键菜单一样顺手。',
      materialsJson: '[]',
      answersJson: '{}',
      styleCard: '',
      updatedAt: Date.now(),
    });

    const localOnly = searchLocalCorpus('AI Agent', {
      sqlite,
      selectionStore,
      holdings: [{ symbol: '600519', name: '贵州茅台', shares: 100, cost: 1500 }],
    });
    // boundary 屏蔽的前任记录不能出现
    expect(localOnly.items.some((i) => i.snippet.includes('吵架'))).toBe(false);
    expect(localOnly.counts.memory).toBe(1);
    expect(localOnly.counts.draft).toBe(1);
    expect(localOnly.counts.diary).toBe(1);

    const searchZhihu = vi.fn().mockResolvedValue([
      {
        Title: '2026 年 AI Agent 桌面助手怎么设计才不鸡肋？',
        ContentType: 'answer',
        ContentID: '9001',
        ContentText: '把划词直达和本地轨迹沉淀做好，比花哨对话更省时间。',
        Url: 'https://www.zhihu.com/question/999/answer/9001',
        CommentCount: 55,
        VoteUpCount: 1520,
        AuthorName: '工程答主',
        CommentInfoList: [{ Content: '非常认同右键式效率' }],
      },
    ]);

    const res = await runQuickSearch({
      query: 'AI Agent',
      sourceApp: 'msedge.exe',
      captureMethod: 'uia',
      zhihuCli: { searchZhihu },
      sqlite,
      selectionStore,
    });

    expect(res.primaryMode).toBe('zhihu');
    expect(res.zhihu.source).toBe('live');
    expect(res.zhihu.items).toHaveLength(1);
    expect(res.zhihu.items[0].votes).toBe(1520);
    expect(res.local.items.length).toBeGreaterThanOrEqual(3);
    expect(res.record.zhihuHits).toBe(1);
    expect(res.record.sourceApp).toBe('msedge.exe');

    // 模拟断网，自动命中历史快照 cache
    const offlineCli = { searchZhihu: vi.fn().mockRejectedValue(new Error('network down')) };
    const cachedRes = await runQuickSearch({
      query: 'AI Agent',
      sourceApp: 'code.exe',
      captureMethod: 'clipboard',
      zhihuCli: offlineCli,
      sqlite,
      selectionStore,
    });
    expect(cachedRes.zhihu.source).toBe('cache');
    expect(cachedRes.zhihu.items).toHaveLength(1);

    // 验证右键菜单排序：知乎快搜必须在第一位，本地全库秒搜第二位，识别股票代码时出现持仓项
    const menu = buildSelectionMenuDescriptor({
      selectedText: '600519',
      topKeywords: selectionStore.topKeywords(5),
      autoFloatEnabled: true,
      holdingNames: ['贵州茅台'],
    });
    expect(menu[0].id).toBe('zhihu_search');
    expect(menu[0].label).toContain('知乎快搜');
    expect(menu[1].id).toBe('local_search');
    expect(menu.some((m) => m.id === 'stock')).toBe(true);
    expect(menu.some((m) => m.id === 'recent_top')).toBe(true);

    selectionStore.close();
    sqlite.close();
  });
});
