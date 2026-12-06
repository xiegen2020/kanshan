import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportWorkspaceToMarkdown } from '../../../src/core/export/markdownExport.js';
import { parseChineseDueAt, parseQuickCapture } from '../../../src/core/quickcapture/router.js';
import type { DraftRecord } from '../../../src/core/memory/sqliteStore.js';
import type { MemoryDTO, ZhihuQuickHitDTO } from '../../../src/shared/apiTypes.js';

const nowMs = new Date(2026, 11, 30, 14).getTime();
const localTime = (year: number, month: number, day: number, hour = 20) => (
  new Date(year, month - 1, day, hour).getTime()
);

describe('parseChineseDueAt', () => {
  it.each([
    ['今晚交稿', localTime(2026, 12, 30, 21)],
    ['明天交稿', localTime(2026, 12, 31)],
    ['后天交稿', localTime(2027, 1, 1)],
    ['大后天交稿', localTime(2027, 1, 2)],
    ['3天后交稿', localTime(2027, 1, 2)],
    ['下周一交稿', localTime(2027, 1, 4)],
    ['下周五交稿', localTime(2027, 1, 8)],
    ['下周日交稿', localTime(2027, 1, 10)],
    ['本周五交稿', localTime(2027, 1, 1)],
    ['月底交稿', localTime(2026, 12, 31)],
    ['交稿日为 2027-02-05', localTime(2027, 2, 5)],
    ['1月05日交稿', localTime(2027, 1, 5)],
    ['12月31日交稿', localTime(2026, 12, 31)],
    ['2月29日交稿', localTime(2028, 2, 29)],
    ['2027-02-29 是无效日期', null],
    ['4月31日是无效日期', null],
    ['整理采访稿', null],
  ])('解析 %s', (text, expected) => {
    expect(parseChineseDueAt(text, nowMs)).toBe(expected);
  });
});

describe('parseQuickCapture', () => {
  it.each([
    ['#复盘 #素材 #提醒：明天回顾交易', 'stock_review'],
    ['今天买入600519', 'stock_review'],
    ['今天卖 600519', 'stock_review'],
    ['sh600519 尾盘放量', 'stock_review'],
    ['加仓000001，观察300750', 'stock_review'],
    ['#素材 #待办 明天收集知乎案例', 'basket'],
    ['整理社区案例 #知乎', 'basket'],
    ['#DDL 记得交稿', 'promise'],
    ['下周五把稿子给同事', 'promise'],
    ['记下今天散步时想到的故事', 'memory_note'],
    ['会议编号是 600519', 'memory_note'],
    ['买入订单号 6005198', 'memory_note'],
    ['买入订单号 123456', 'memory_note'],
  ])('自动分流 %s', (text, route) => {
    expect(parseQuickCapture(text, { nowMs }).route).toBe(route);
  });

  it('保留原文、正文中的标签、归一化代码与到期时间', () => {
    const raw = '  #复盘：#持仓 今天减仓 SH600519、600519、sz000001，明天再看 #长线 #Trade-log2 #2026  ';
    expect(parseQuickCapture(raw, { nowMs })).toEqual({
      raw,
      cleanText: '今天减仓 SH600519、600519、sz000001，明天再看 #长线 #Trade-log2 #2026',
      route: 'stock_review',
      routeLabel: '交易复盘手账',
      tags: ['复盘', '持仓', '长线', 'Trade-log2', '2026'],
      symbols: ['600519', '000001'],
      dueAt: localTime(2026, 12, 31),
    });
  });

  it('使用 forcedRoute 覆盖自动结果', () => {
    expect(parseQuickCapture('#交易 明天买入 300750', { nowMs, forcedRoute: 'memory_note' }))
      .toMatchObject({ route: 'memory_note', routeLabel: '共同记忆纸条', cleanText: '明天买入 300750' });
  });

  it('保留开头的普通标签并返回空的到期时间', () => {
    expect(parseQuickCapture('#草稿-灵感 观察一些现象', { nowMs }))
      .toMatchObject({ route: 'memory_note', cleanText: '#草稿-灵感 观察一些现象', dueAt: null });
  });
});

describe('exportWorkspaceToMarkdown', () => {
  it('写入全部模块、可解析的 frontmatter、安全且唯一的草稿路径以及准确清单', () => {
    const tempDir = mkdtempSync(join(process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? '/tmp', 'capture-export-'));
    try {
      const outputDir = join(tempDir, 'vault');
      const updatedAt = nowMs;
      const createdAt = nowMs - 1000;
      const exportedAt = new Date(nowMs).toISOString();
      const memory: MemoryDTO = {
        id: 1, kind: 'fact', subject: '采访', content: '工作室周末开放', importance: 4, confidence: 1,
        happenedAt: null, dueAt: null, createdAt, updatedAt, lastHitAt: null, hitCount: 0,
        pinned: true, status: 'active',
      };
      const draft: DraftRecord = {
        id: 'draft:1', title: 'A<>:"/\\|?*B', markdown: '第一份正文\n\n保留 **Markdown**。',
        materialsJson: '[]', answersJson: '[]', styleCard: '', updatedAt,
      };
      const hit: ZhihuQuickHitDTO = {
        title: '知乎案例（有依据）', author: '作者甲', contentType: 'answer', contentId: '2',
        excerpt: '用访谈记录验证假设', url: 'https://www.zhihu.com/question/1/answer/2',
        votes: 365, comments: 2, topComments: [],
      };
      const result = exportWorkspaceToMarkdown({
        outputDir, nowMs, memories: [memory],
        drafts: [
          draft,
          { ...draft, id: 'draft:2', title: 'a<>:"/\\|?*b', markdown: '第二份正文' },
          { ...draft, id: 'draft:3', title: 'CON.notes', markdown: '第三份正文' },
        ],
        clips: [
          { id: 1, query: '较早原词', normalizedQuery: '较早原词', action: 'clip', sourceApp: 'Editor',
            captureMethod: 'manual', zhihuHits: 0, localHits: 0, note: '', pinned: false,
            zhihuSnapshot: [], createdAt, updatedAt },
          { id: 2, query: '最近选中的原词', normalizedQuery: '最近原词', action: 'zhihu_search', sourceApp: 'Browser',
            captureMethod: 'clipboard', zhihuHits: 1, localHits: 0, note: '保留原文', pinned: true,
            zhihuSnapshot: [hit], createdAt: nowMs, updatedAt },
        ],
        basket: [{ id: 1, query: '采访写作素材', sourceApp: 'Browser', note: '写作时引用', tags: ['写作', 'topic-2'],
          zhihuStatus: 'ready', zhihuSnapshot: [hit], createdAt, updatedAt }],
        reviews: [{ id: 1, day: '2026-12-30', marketView: '盘面缩量', operations: '减仓', positions: '两成',
          summary: '继续观察', satisfaction: 4, mood: '平静', tags: ['纪律'], symbols: ['600519'], updatedAt }],
        diary: [{ id: 1, date: '2026-12-30', content: '刘看山收好今天的纸条。', mood: '开心', createdAt }],
      });

      const fixedFiles = ['README.md', 'memories/memories.md', 'clips/selection-trails.md',
        'basket/material-basket.md', 'stock-reviews/reviews.md', 'diary/kanshan-diary.md'];
      const draftNames = readdirSync(join(outputDir, 'drafts'));
      expect(draftNames).toHaveLength(3);
      expect(new Set(draftNames.map((name) => name.toLowerCase())).size).toBe(3);
      for (const name of draftNames) {
        expect(name).toMatch(/^[^<>:"/\\|?*]+\.md$/);
        expect(name).not.toMatch(/^CON\./i);
      }
      const allPaths = [...fixedFiles, ...draftNames.map((name) => `drafts/${name}`)];
      expect(result).toEqual({
        ok: true, exportDir: outputDir, fileCount: 9,
        counts: { memories: 1, drafts: 3, clips: 2, basket: 1, reviews: 1, diary: 1 },
        files: expect.arrayContaining(allPaths),
      });
      expect(result.files).toHaveLength(9);

      const documents = new Map(allPaths.map((path) => [path, readFileSync(join(outputDir, path), 'utf8')]));
      for (const markdown of documents.values()) {
        expect(markdown).toMatch(/^---\n(?:[^\n]+\n)+---\n\n/);
        expect(markdown).toContain(`exportedAt: "${exportedAt}"\n`);
        const title = markdown.match(/^title: (".*")$/m)?.[1];
        expect(title).toBeDefined();
        expect(typeof JSON.parse(title!)).toBe('string');
      }
      const readme = documents.get('README.md')!;
      expect(readme).toContain(exportedAt);
      for (const path of allPaths.slice(1)) expect(readme).toContain(path);

      const memories = documents.get('memories/memories.md')!;
      for (const kind of ['fact', 'event', 'promise', 'preference', 'boundary']) expect(memories).toContain(kind);
      for (const value of [memory.content, '重要度', new Date(createdAt).toISOString(), '置顶']) {
        expect(memories).toContain(value);
      }

      const drafts = draftNames.map((name) => documents.get(`drafts/${name}`)!);
      expect(drafts.some((markdown) => markdown.includes(draft.markdown) && markdown.includes('id: "draft:1"')
        && markdown.includes(`title: ${JSON.stringify(draft.title)}`))).toBe(true);
      expect(drafts.some((markdown) => markdown.includes('第二份正文'))).toBe(true);
      expect(drafts.some((markdown) => markdown.includes('第三份正文'))).toBe(true);

      const clips = documents.get('clips/selection-trails.md')!;
      expect(clips.indexOf('最近选中的原词')).toBeLessThan(clips.indexOf('较早原词'));
      for (const value of ['Browser', 'zhihu_search', '保留原文', '收藏', '365', hit.url]) expect(clips).toContain(value);
      const basket = documents.get('basket/material-basket.md')!;
      for (const value of ['采访写作素材', '写作', 'topic-2', hit.excerpt, hit.url]) expect(basket).toContain(value);
      const review = documents.get('stock-reviews/reviews.md')!;
      for (const value of ['盘面缩量', '减仓', '继续观察', '平静', '纪律', '600519', '不构成投资建议']) {
        expect(review).toContain(value);
      }
      expect(documents.get('diary/kanshan-diary.md')).toContain('2026-12-30');
      expect(documents.get('diary/kanshan-diary.md')).toContain('刘看山收好今天的纸条。');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('保留已有的同名草稿且清单仅计入本次导出的文件', () => {
    const tempDir = mkdtempSync(join(process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? '/tmp', 'capture-export-'));
    try {
      mkdirSync(join(tempDir, 'drafts'));
      const existingDraft = join(tempDir, 'drafts', 'ideas.md');
      writeFileSync(existingDraft, '我在仓库里手写的内容', 'utf8');
      const result = exportWorkspaceToMarkdown({
        outputDir: tempDir, nowMs, memories: [], clips: [], basket: [], reviews: [], diary: [],
        drafts: [{ id: 'new', title: 'ideas', markdown: '导出的内容', materialsJson: '[]', answersJson: '[]',
          styleCard: '', updatedAt: nowMs }],
      });
      expect(readFileSync(existingDraft, 'utf8')).toBe('我在仓库里手写的内容');
      expect(result.files).not.toContain('drafts/ideas.md');
      expect(result.fileCount).toBe(7);
      const exportedDraft = result.files.find((path) => path.startsWith('drafts/'))!;
      expect(readFileSync(join(tempDir, exportedDraft), 'utf8')).toContain('导出的内容');
      expect(readFileSync(join(tempDir, 'README.md'), 'utf8')).toContain(`](${exportedDraft})`);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
