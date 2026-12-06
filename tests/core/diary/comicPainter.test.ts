import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectImageMime } from '../../../src/core/ai/imageGen.js';
import {
  inferDiaryMood,
  normalizeJournalMood,
  paintDiaryComic,
  paintDiaryComicSequence,
  readDiaryComicImage,
  saveDiaryComicFile,
} from '../../../src/core/diary/comicPainter.js';
import {
  buildDailyScheduleTimeline,
  planComicGrid,
  resolveTimePeriod,
} from '../../../src/core/diary/schedule.js';
import { createSqliteMemoryStore } from '../../../src/core/memory/sqliteStore.js';
import { createAppRuntime } from '../../../src/main/appRuntime.js';

const tmpDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('diary comic painter & mood inference', () => {
  it('detects real image mime from base64 headers while keeping png fallback', () => {
    expect(detectImageMime('/9j/4AAQSkZJRg==')).toBe('image/jpeg');
    expect(detectImageMime('iVBORw0KGgoAAAANSUhEUg==')).toBe('image/png');
    expect(detectImageMime('UklGRhIAAABXRUJQ')).toBe('image/webp');
    expect(detectImageMime('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==')).toBe('image/gif');
    expect(detectImageMime('AAAA')).toBe('image/png');
  });

  it('infers and normalizes journal moods safely', () => {
    const noon = new Date(2026, 11, 6, 14, 0, 0).getTime();
    expect(inferDiaryMood({ content: '刘看山陪着改完两节草稿。', nowMs: noon })).toBe('writing');
    expect(inferDiaryMood({ content: '刘看山把知乎评论逐条念完。', nowMs: noon })).toBe('reading');
    expect(inferDiaryMood({ content: '今天持仓红得挺精神，顺手搞定目标。', nowMs: noon })).toBe('celebrating');
    expect(inferDiaryMood({ content: '刘看山在桌边默默复盘盘面波动。', nowMs: noon })).toBe('thinking');
    expect(inferDiaryMood({ content: '刘看山趴在任务栏边。', feeds: ['新鲜北冰洋鳕鱼'], nowMs: noon })).toBe('eat');
    expect(inferDiaryMood({ content: '夜深了，刘看山有点困。', nowMs: noon })).toBe('sleeping');

    expect(normalizeJournalMood('happy')).toBe('celebrating');
    expect(normalizeJournalMood('calm')).toBe('idle');
    expect(normalizeJournalMood('unknown-state')).toBe('idle');
    expect(normalizeJournalMood('writing')).toBe('writing');
  });

  it('paints 4-panel Seedream comic with character reference image and falls back cleanly when ref rejected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'diary-ref-'));
    tmpDirs.push(dir);
    const refPath = join(dir, 'idle.png');
    writeFileSync(refPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));

    const llm = {
      complete: vi.fn().mockResolvedValue(
        JSON.stringify({
          title: '看山摸鱼记',
          panels: [
            { period: '清晨', text: '早起桌灯刚亮', sfx: '滴答', scene: 'Morning desk lamp glowing' },
            { period: '上午', text: '陪着看完长评论', sfx: '哗啦', scene: 'Reading long comments on monitor' },
            { period: '中午', text: '中午加餐北冰洋鳕鱼', sfx: '咔嚓', scene: 'Eating arctic cod fish happily' },
            { period: '晚上', text: '夜里把灵感折好', sfx: '静默', scene: 'Folding paper notes quietly at night' },
          ],
        }),
      ),
    };

    const mockFetchWithRef = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ b64_json: '/9j/4AAQSkZJRgABAQAAAQABAAD/' }] }),
    });

    const painted = await paintDiaryComic({
      date: '2026-12-06',
      diaryContent: '刘看山陪着看完一条长评论，晚上一起收了尾。',
      mood: 'reading',
      notes: ['读完长评论'],
      feeds: ['新鲜北冰洋鳕鱼'],
      style: 'four-panel',
      llm,
      arkApiKey: 'test-key',
      referenceImagePath: refPath,
      fetchFn: mockFetchWithRef as unknown as typeof fetch,
    });

    expect(painted.source).toBe('seedream');
    expect(painted.usedReference).toBe(true);
    expect(painted.mime).toBe('image/jpeg');
    expect(painted.ext).toBe('.jpg');
    expect(painted.panels).toEqual([
      '清晨 · 早起桌灯刚亮',
      '上午 · 陪着看完长评论',
      '中午 · 中午加餐北冰洋鳕鱼',
      '晚上 · 夜里把灵感折好',
    ]);

    const sentBody = JSON.parse(String(mockFetchWithRef.mock.calls[0]?.[1]?.body));
    expect(sentBody.image).toMatch(/^data:image\/png;base64,/);
    expect(sentBody.size).toBe('1728x2304');
    expect(sentBody.watermark).toBe(false);

    // 若接口拒绝 image 字段，则自动回退到无参考图纯文生图（单格 4:3 横版）
    const mockFetchRejectRef = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { image?: string };
      if (body.image) return { ok: false, status: 400 };
      return {
        ok: true,
        json: async () => ({ data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUg==' }] }),
      };
    });
    const fallbackRef = await paintDiaryComic({
      date: '2026-12-06',
      diaryContent: '刘看山安静趴在桌边。',
      style: 'single-panel',
      arkApiKey: 'test-key',
      referenceImagePath: refPath,
      fetchFn: mockFetchRejectRef as unknown as typeof fetch,
    });
    expect(fallbackRef.source).toBe('seedream');
    expect(fallbackRef.usedReference).toBe(false);
    expect(fallbackRef.mime).toBe('image/png');
    expect(fallbackRef.ext).toBe('.png');
    expect(fallbackRef.panels).toHaveLength(1);
    const singleSentBody = JSON.parse(String(mockFetchRejectRef.mock.calls[0]?.[1]?.body));
    expect(singleSentBody.size).toBe('2304x1728');
  });

  it('renders offline comic SVG for both 4-panel and single-panel layouts and guards file storage', async () => {
    const fourPanel = await paintDiaryComic({
      date: '2026-12-06',
      diaryContent: '刘看山把今天的话折好放进口袋。',
      mood: 'writing',
      style: 'four-panel',
    });
    expect(fourPanel.source).toBe('comic-svg');
    expect(fourPanel.ext).toBe('.svg');
    expect(fourPanel.panels).toHaveLength(4);
    expect(fourPanel.buffer.toString('utf8')).toContain('KANSHAN 4-KOMA');

    const singlePanel = await paintDiaryComic({
      date: '2026-12-06',
      diaryContent: '刘看山把今天的话折好放进口袋。',
      mood: 'idle',
      style: 'single-panel',
    });
    expect(singlePanel.source).toBe('comic-svg');
    expect(singlePanel.panels).toHaveLength(1);
    expect(singlePanel.buffer.toString('utf8')).toContain('漫画日记');

    const dir = mkdtempSync(join(tmpdir(), 'diary-comics-'));
    tmpDirs.push(dir);
    const meta1 = saveDiaryComicFile(dir, '2026-12-06', fourPanel);
    expect(existsSync(join(dir, meta1.imageFile))).toBe(true);
    expect(readDiaryComicImage(dir, meta1.imageFile)?.mime).toBe('image/svg+xml');
    expect(readDiaryComicImage(dir, '../evil.svg')).toBeNull();

    // 重画同日漫画自动替换清理旧文件
    const meta2 = saveDiaryComicFile(dir, '2026-12-06', { ...singlePanel, createdAt: meta1.createdAt + 10 }, meta1.imageFile);
    expect(existsSync(join(dir, meta2.imageFile))).toBe(true);
    expect(existsSync(join(dir, meta1.imageFile))).toBe(false);
  });

  it('persists comic metadata in sqlite and keeps comic intact when diary text is revised', () => {
    const dir = mkdtempSync(join(tmpdir(), 'diary-sqlite-'));
    tmpDirs.push(dir);
    const store = createSqliteMemoryStore(join(dir, 'pet.sqlite'));
    cleanups.push(() => store.close());

    store.addDiary({ date: '2026-12-06', content: '初稿日记', mood: 'writing' });
    const withComic = store.setDiaryComic('2026-12-06', {
      imageFile: '2026-12-06-four-panel-1.svg',
      style: 'four-panel',
      panels: ['一', '二', '三', '四'],
      prompt: 'prompt',
      source: 'comic-svg',
      usedReference: false,
      createdAt: 1000,
    });
    expect(withComic?.comic?.imageFile).toBe('2026-12-06-four-panel-1.svg');

    // 更新正文不覆盖已有漫画
    const revised = store.addDiary({ date: '2026-12-06', content: '修订日记', mood: 'reading' });
    expect(revised.content).toBe('修订日记');
    expect(revised.comic?.imageFile).toBe('2026-12-06-four-panel-1.svg');
    expect(store.getDiaryByDate('2026-12-06')?.comic?.panels).toEqual(['一', '二', '三', '四']);
  });

  it('integrates diary comic generation, journal date accuracy, L0 tool, and evening auto-diary in AppRuntime', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'diary-runtime-'));
    tmpDirs.push(dir);
    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dir,
      env: {},
    });
    cleanups.push(() => runtime.close());

    // 插入昨天日记，确认今天的手帐不会错用昨天日记
    runtime.sqlite.addDiary({ date: '2020-01-01', content: '2020 年的旧日记不应该混入今天', mood: 'calm' });
    const journalBefore = await runtime.getJournalPayload();
    expect(journalBefore.diaryLine).not.toContain('2020 年的旧日记');
    expect(journalBefore.comic).toBeUndefined();

    // 一键画今日漫画（未先写日记也会自动先补写今日日记）
    const generated = await runtime.generateDiaryComic({ style: 'four-panel' });
    expect(generated.comic?.style).toBe('four-panel');
    expect(generated.comic?.imageUrl).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(generated.comic?.panels).toHaveLength(4);

    // 手帐页立刻带出今日日记与漫画
    const journalAfter = await runtime.getJournalPayload();
    expect(journalAfter.diaryLine).toBe(generated.content);
    expect(journalAfter.comic?.imageFile).toBe(generated.comic?.imageFile);

    // L0 工具 diary_comic 可直接调用切换成单格漫画
    const toolRes = (await runtime.pool.invoke('diary_comic', { style: 'single-panel' })) as {
      style: string;
      panels: string[];
    };
    expect(toolRes.style).toBe('single-panel');
    expect(toolRes.panels).toHaveLength(1);

    // 晚间自动仪式：有今日互动时自动写日记并补画漫画
    const dirAuto = mkdtempSync(join(tmpdir(), 'diary-auto-'));
    tmpDirs.push(dirAuto);
    const runtimeAuto = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dirAuto,
      env: {},
    });
    cleanups.push(() => runtimeAuto.close());
    runtimeAuto.feedPet('新鲜北冰洋鳕鱼');
    const now = new Date();
    const eveningToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 21, 0, 0).getTime();
    const tasks = await runtimeAuto.runDailyLifeTick({ nowMs: eveningToday, idleSec: 10, uiBusy: false });
    expect(tasks).toContain('auto-diary');
    const diaries = runtimeAuto.listDiary();
    expect(diaries).toHaveLength(1);
    expect(diaries[0].comic?.style).toBe('four-panel');
  });

  it('aggregates multi-source daily schedule in chronological time periods and adapts grid 2x2 / 2x3 / 2x4 / append', async () => {
    const day = '2026-12-06';
    const ts = (h: number, m: number) => new Date(2026, 11, 6, h, m, 0).getTime();

    expect(resolveTimePeriod(ts(7, 10))).toBe('清晨');
    expect(resolveTimePeriod(ts(10, 0))).toBe('上午');
    expect(resolveTimePeriod(ts(12, 20))).toBe('中午');
    expect(resolveTimePeriod(ts(15, 0))).toBe('下午');
    expect(resolveTimePeriod(ts(18, 10))).toBe('傍晚');
    expect(resolveTimePeriod(ts(21, 0))).toBe('晚上');
    expect(resolveTimePeriod(ts(23, 30))).toBe('深夜');

    const timeline = buildDailyScheduleTimeline({
      date: day,
      memories: [
        { id: 1, kind: 'promise', content: '交黑客松终稿', createdAt: ts(8, 0), dueAt: ts(20, 0) },
        { id: 2, kind: 'event', content: '用户喂刘看山吃了北冰洋鳕鱼', createdAt: ts(12, 15) }, // 应去重
      ],
      feeds: [{ id: 1, food: '北冰洋鳕鱼', createdAt: ts(12, 15) }],
      searches: [{ id: 1, query: 'Seedream 尺寸参数', action: 'zhihu_search', createdAt: ts(9, 30) }],
      drafts: [{ id: 'd1', title: '陪伴式桌宠复盘', updatedAt: ts(16, 20) }],
      stockReviews: [{ day, summary: '节奏稳住没乱追', updatedAt: ts(15, 30) }],
      customEvents: [
        { period: '清晨', text: '煮一杯手冲咖啡' },
        { period: '傍晚', text: '楼下快走半小时' },
      ],
    });

    expect(timeline.map((e) => e.period)).toEqual(['清晨', '上午', '中午', '下午', '下午', '傍晚', '晚上']);
    expect(timeline.some((e) => e.text.includes('用户喂刘看山吃了'))).toBe(false);

    // 动态网格规划：4 / 6 / 8 / 10 / 12 格
    expect(planComicGrid({ eventCount: 3, layout: 'auto' })).toMatchObject({ layoutStyle: 'four-panel', totalRows: 2, totalPanels: 4 });
    expect(planComicGrid({ eventCount: 6, layout: 'auto' })).toMatchObject({ layoutStyle: 'six-panel', totalRows: 3, totalPanels: 6 });
    const grid8 = planComicGrid({ eventCount: 8, layout: 'auto' });
    expect(grid8).toMatchObject({ layoutStyle: 'eight-panel', totalRows: 4, totalPanels: 8 });
    expect(grid8.pages).toHaveLength(2);
    expect(grid8.pages[1]).toMatchObject({ isContinuation: true, startNumber: 5 });
    expect(planComicGrid({ eventCount: 10, layout: 'auto' })).toMatchObject({ layoutStyle: 'multi-page', totalRows: 5, totalPanels: 10 });

    // 验证 2×3 发起 1536x2304 请求 & 2×4 拆两页且第 2 页无主标题
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ b64_json: '/9j/4AAQSkZJRg==' }] }),
    });
    const seq6 = await paintDiaryComicSequence({
      date: day,
      diaryContent: '刘看山忙了一整天。',
      scheduleEvents: timeline.slice(0, 6),
      layout: 'six-panel',
      arkApiKey: 'key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(seq6.style).toBe('six-panel');
    expect(seq6.pages).toHaveLength(1);
    expect(seq6.panelItems).toHaveLength(6);
    expect(JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body)).size).toBe('1536x2304');

    mockFetch.mockClear();
    const seq8 = await paintDiaryComicSequence({
      date: day,
      diaryContent: '刘看山忙了一整天。',
      scheduleEvents: timeline,
      layout: 'eight-panel',
      arkApiKey: 'key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(seq8.style).toBe('eight-panel');
    expect(seq8.pages).toHaveLength(2);
    expect(seq8.panelItems.map((p) => p.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(seq8.pages[1].prompt).toContain('NO top title banner');

    // AppRuntime 端到端：2×3 后再 append 追加 4 格 → 变成 2×5（10 格、2 页），旧页保留在盘上
    const dir = mkdtempSync(join(tmpdir(), 'diary-append-'));
    tmpDirs.push(dir);
    const runtime = createAppRuntime({ rootDir: process.cwd(), dataDir: dir, env: {} });
    cleanups.push(() => runtime.close());

    const first = await runtime.generateDiaryComic({
      layout: 'six-panel',
      scheduleEvents: [
        { period: '清晨', text: '煮咖啡' },
        { period: '上午', text: '查文档' },
        { period: '中午', text: '吃鳕鱼' },
        { period: '下午', text: '写草稿' },
        { period: '傍晚', text: '散步' },
        { period: '晚上', text: '复盘' },
      ],
    });
    expect(first.comic?.style).toBe('six-panel');
    expect(first.comic?.pages).toHaveLength(1);
    const page1File = first.comic!.pages![0].imageFile;

    const appended = await runtime.generateDiaryComic({
      append: true,
      layout: 'four-panel',
      scheduleEvents: [
        { period: '晚上', text: '又改了一版大纲' },
        { period: '深夜', text: '关灯早睡' },
      ],
    });
    expect(appended.comic?.style).toBe('multi-page');
    expect(appended.comic?.rows).toBe(5);
    expect(appended.comic?.pages).toHaveLength(2);
    expect(appended.comic?.pages?.[0].imageFile).toBe(page1File);
    expect(appended.comic?.panelItems?.map((p) => p.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(existsSync(join(dir, 'diary-comics', page1File))).toBe(true);
    expect(existsSync(join(dir, 'diary-comics', appended.comic!.pages![1].imageFile))).toBe(true);
  });
});
