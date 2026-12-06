import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createAppRuntime } from '../../src/main/appRuntime.js';
import { startWebBridge } from '../../src/main/webBridge.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

async function startTestBridge() {
  const dataDir = mkdtempSync(join(tmpdir(), 'kanshan-web-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

  const onAppEvent = vi.fn();
  const runtime = createAppRuntime({
    rootDir: process.cwd(),
    dataDir,
    env: {}, // offline deterministic mode
    mode: 'web',
    callbacks: { onAppEvent },
  });
  cleanups.push(() => runtime.close());

  const bridge = await startWebBridge({
    runtime,
    rendererDir: join(process.cwd(), 'src', 'renderer'),
    spritesDir: join(process.cwd(), 'pet-sprites'),
    port: 0,
  });
  cleanups.push(() => bridge.close());

  const get = (path: string) => fetch(`${bridge.url}${path}`).then((r) => r.json());
  const post = (path: string, body: unknown) =>
    fetch(`${bridge.url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  return { bridge, runtime, dataDir, get, post, onAppEvent };
}

describe('AppRuntime + WebBridge end-to-end', () => {
  it('streams chat progress while a turn is running and when it finishes', async () => {
    const { bridge, runtime } = await startTestBridge();
    let finishModel!: () => void;
    const model = new Promise<Awaited<ReturnType<typeof runtime.ark.chat>>>((resolve) => {
      finishModel = () => resolve({ content: 'Hello from the model', toolCalls: [] });
    });
    vi.spyOn(runtime.ark, 'chat').mockReturnValueOnce(model);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2_000);
    let turn: Promise<Response> | undefined;
    try {
      const stream = await fetch(`${bridge.url}/api/events`, { signal: controller.signal });
      expect(stream.headers.get('content-type')).toContain('text/event-stream');
      const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      async function nextProgress() {
        while (true) {
          const end = buffer.indexOf('\n\n');
          if (end === -1) {
            const { value, done } = await reader.read();
            if (done) throw new Error('SSE closed before turn progress arrived');
            buffer += value;
            continue;
          }
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const prefix = 'event: turn:progress\ndata: ';
          if (frame.startsWith(prefix)) return JSON.parse(frame.slice(prefix.length));
        }
      }

      turn = fetch(`${bridge.url}/api/turn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'text', text: 'Hello' }),
      });
      expect(await nextProgress()).toEqual({ channel: 'chat', type: 'model_wait', ts: expect.any(Number) });
      finishModel();
      expect(await nextProgress()).toEqual({ channel: 'chat', type: 'done', ts: expect.any(Number) });
      expect(await (await turn).json()).toMatchObject({ reply: 'Hello from the model' });
    } finally {
      clearTimeout(timeout);
      controller.abort();
      finishModel();
      await turn?.catch(() => {});
    }
  });

  it('persists the selected speaker and uses it in the next voice session', async () => {
    vi.stubEnv('DOUBAO_APP_ID', '');
    vi.stubEnv('DOUBAO_SPEECH_KEY', 'test-key');
    const { dataDir, get, post, onAppEvent } = await startTestBridge();
    const voiceId = 'zh_female_vv_jupiter_bigtts';

    expect(await get('/api/status')).toMatchObject({
      voiceSpeaker: 'zh_male_yunzhou_jupiter_bigtts',
      voicePresets: expect.arrayContaining([expect.objectContaining({ id: voiceId, gender: 'female' })]),
    });
    expect(await post('/api/voice/speaker', { voiceId })).toEqual({ ok: true, voiceSpeaker: voiceId });
    expect(await get('/api/status')).toMatchObject({ voiceSpeaker: voiceId });
    expect(JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')).voice.voice).toBe(voiceId);
    expect(onAppEvent).toHaveBeenCalledWith('voice:speaker');
    expect(await post('/api/voice/start', {})).toMatchObject({
      ok: true,
      session: { audio: { output: { voice: voiceId } } },
    });
  });

  it('lists read-only MCP presets and installs the built-in tools demo', async () => {
    const { get, post, onAppEvent } = await startTestBridge();
    const presets = await get('/api/mcp/presets');
    expect(presets.map((preset: { id: string }) => preset.id)).toEqual(['demo', 'ths-demo', 'fetch', 'filesystem']);
    expect(presets.every((preset: { readOnly: boolean }) => preset.readOnly)).toBe(true);
    expect(presets[0]).toMatchObject({
      command: process.execPath,
      args: [join(process.cwd(), 'scripts', 'mcp-demo.mjs')],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(await post('/api/mcp/install-preset', { presetId: 'demo' })).toMatchObject({
      ok: true,
      servers: [expect.objectContaining({ name: 'demo', connected: true, readOnly: true })],
    });
    expect(onAppEvent).toHaveBeenCalledWith('mcp:changed');
  });

  it('installs, loads, and removes a custom skill while keeping built-in skills available', async () => {
    const { get, post, onAppEvent } = await startTestBridge();
    const name = 'web-test-skill';
    const installed = await post('/api/skills/install', {
      name,
      description: 'A custom skill for the web bridge test',
      whenToUse: 'When testing',
      instructions: 'Use a clear example.',
    });
    expect(installed).toMatchObject({
      ok: true,
      skills: expect.arrayContaining([
        expect.objectContaining({ name, source: 'custom', loaded: false }),
        expect.objectContaining({ name: 'zhihu-draft', source: 'builtin' }),
      ]),
    });
    expect(await post('/api/skills/toggle', { name, load: true })).toMatchObject({
      ok: true,
      skills: expect.arrayContaining([expect.objectContaining({ name, loaded: true })]),
    });
    const removed = await post('/api/skills/remove', { name });
    expect(removed.ok).toBe(true);
    expect(removed.skills).not.toContainEqual(expect.objectContaining({ name }));
    expect(await get('/api/skills/list')).toContainEqual(expect.objectContaining({ name: 'zhihu-draft', source: 'builtin' }));
    expect(onAppEvent).toHaveBeenCalledWith('tools:changed');
  });

  it('exposes status, memory CRUD, boundary mute, feed, diary, skills, comments paste, draft pipeline, and focus over HTTP', async () => {
    const { bridge, runtime, get, post } = await startTestBridge();

    const status = await get('/api/status');
    expect(status.mode).toBe('web');
    expect(status.skin).toBe('anime');
    expect(status.maxTools).toBe(20);

    // L1 Skills scan & load/unload
    const skills = await get('/api/skills/list');
    expect(skills.map((s: { name: string }) => s.name)).toContain('zhihu-draft');
    const loaded = await post('/api/skills/toggle', { name: 'zhihu-draft', load: true });
    expect(loaded.ok).toBe(true);
    expect(loaded.skills.find((s: { name: string }) => s.name === 'zhihu-draft').loaded).toBe(true);

    // Feed ritual + Diary + Diary Comic + Paper notes
    const fed = await post('/api/feed', { food: '新鲜北冰洋鳕鱼' });
    expect(fed.reply).toContain('刘看山');
    const diary = await post('/api/diary/generate', {});
    expect(diary.content).toContain('刘看山');
    const schedule = await get('/api/diary/schedule');
    expect(Array.isArray(schedule)).toBe(true);
    const diaryWithComic = await post('/api/diary/comic', {
      layout: 'six-panel',
      scheduleEvents: [
        { period: '上午', text: '翻看读者评论' },
        { period: '中午', text: '吃北冰洋鳕鱼' },
        { period: '下午', text: '写完新草稿' },
        { period: '傍晚', text: '去公园散步' },
        { period: '晚上', text: '整理灵感笔记' },
        { period: '深夜', text: '关灯休息' },
      ],
    });
    expect(diaryWithComic.comic?.style).toBe('six-panel');
    expect(diaryWithComic.comic?.panelItems).toHaveLength(6);
    expect(diaryWithComic.comic?.imageUrl).toMatch(/^\/api\/diary\/comic\//);
    const comicAssetRes = await fetch(`${bridge.url}${diaryWithComic.comic.imageUrl}`);
    expect(comicAssetRes.status).toBe(200);
    expect(comicAssetRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(comicAssetRes.headers.get('content-type')).toContain('image/');

    // Memory add + mute topic hard filter
    const mem = await post('/api/memory/add', { kind: 'fact', subject: '辞职', content: '去年辞职后很纠结' });
    expect(mem.id).toBeGreaterThan(0);
    await post('/api/memory/mute', { topic: '辞职', reason: '不再提起辞职' });
    const memories = await get('/api/memory/list');
    expect(memories.some((m: { kind: string; subject: string }) => m.kind === 'boundary' && m.subject === '辞职')).toBe(true);

    // Comments paste + Reply coach + Draft analyze & generate
    const pasted = await post('/api/zhihu/comments/paste', {
      rawText: '陈默：我也是裸辞半年，因为存款见底所以非常焦虑，你当时家里人到底是怎么同意的？\n\n路人：感谢分享',
    });
    expect(pasted.comments).toHaveLength(1);
    expect(pasted.comments[0].author).toBe('陈默');

    const coach = await post('/api/zhihu/reply-coach', { author: '陈默', text: pasted.comments[0].rawText });
    expect(coach.prompts.length).toBeGreaterThan(0);
    expect(coach.antiTemplateNote).toBeTruthy();

    const analyzed = await post('/api/draft/analyze', {
      comments: [{ id: '1', author: '陈默', text: pasted.comments[0].rawText, likes: 18 }],
    });
    expect(analyzed.materials).toHaveLength(1);
    expect(analyzed.recommendedFramework).toBeTruthy();
    const draft = await post('/api/draft/generate', {
      title: '关于辞职的真实记录',
      outline: analyzed.suggestedOutline,
      materials: analyzed.materials,
      oralAnswers: { q1: '我其实也动摇过三次' },
    });
    expect(draft.markdown).toContain('# 关于辞职的真实记录');
    expect(draft.review?.scores.accuracy).toBeGreaterThanOrEqual(1);

    // Rewrite preserves oralAnswers & materials in SQLite instead of overwriting with {}
    const styleCard = await post('/api/draft/style-card', { samples: ['我先讲真实经历。短句落笔。'] });
    expect(styleCard.rawSummary).toBeTruthy();

    const rewritten = await post('/api/draft/rewrite', {
      draft,
      sectionIndex: 0,
      instruction: '语气更直接一点',
      materials: analyzed.materials,
    });
    expect(rewritten.oralAnswers).toMatchObject({ q1: '我其实也动摇过三次' });
    // Repeating same rewrite preference promotes it into a hard writing rule
    await post('/api/draft/rewrite', {
      draft: rewritten,
      sectionIndex: 0,
      instruction: '还是太软了，语气直接一点',
      materials: analyzed.materials,
    });
    const writingProfile = await get('/api/draft/profile');
    expect(writingProfile.styleCard?.rawSummary).toBe(styleCard.rawSummary);
    expect(writingProfile.hardRules.some((r: { key: string }) => r.key === 'direct_tone')).toBe(true);
    const mutedProfile = await post('/api/draft/rule-mute', { ruleId: writingProfile.hardRules[0].id });
    expect(mutedProfile.hardRules.some((r: { id: string }) => r.id === writingProfile.hardRules[0].id)).toBe(false);

    const reviewed = await post('/api/draft/review', { draft: rewritten });
    expect(reviewed.review?.averageScore).toBeGreaterThanOrEqual(1);
    const crossPost = await post('/api/draft/cross-post', { draft: reviewed, platform: 'jike' });
    expect(crossPost.platform).toBe('jike');
    expect(crossPost.content).not.toMatch(/\[[cu]\d{2,}\]/);

    const savedDrafts = await get('/api/draft/list');
    expect(savedDrafts[0]).toMatchObject({
      id: draft.id,
      oralAnswers: { q1: '我其实也动摇过三次' },
      materials: [expect.objectContaining({ cid: 'c01' })],
    });

    // Focus DND toggle
    const dnd = await post('/api/focus/dnd', { on: true });
    expect(dnd.manualDnd).toBe(true);
    expect(dnd.shouldQuiet).toBe(true);

    // Hongbeifupan-inspired FIFO trading ledger over HTTP
    const seeded = await post('/api/ledger/seed', {});
    expect(seeded.positions).toHaveLength(2);
    expect(seeded.curve).toHaveLength(14);
    expect(seeded.attributions[0].realized).toBeLessThan(0);

    const addedTx = await post('/api/ledger/trade', {
      symbol: '600519',
      name: '贵州茅台',
      side: 'buy',
      price: 1500,
      qty: 5,
      fee: 5,
      mood: '有计划',
      reason: '回踩加仓',
    });
    expect(addedTx.positions.find((p: { symbol: string }) => p.symbol === 'sh600519').qty).toBe(15);

    const oversell = await fetch(`${bridge.url}/api/ledger/trade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: '600519', side: 'sell', price: 1520, qty: 999 }),
    });
    expect(oversell.status).toBe(500);

    const savedReview = await post('/api/ledger/review', {
      day: '2026-12-06',
      marketView: '缩量震荡',
      operations: '按计划低吸',
      positions: '半仓防守',
      summary: '不追高就能睡好觉',
      satisfaction: 5,
      mood: '平静',
      tags: ['按计划'],
      symbols: ['sh600519'],
    });
    expect(savedReview.reviews.some((r: { day: string }) => r.day === '2026-12-06')).toBe(true);

    const share = await post('/api/ledger/share-text', { day: '2026-12-06' });
    expect(share.text).toContain('不追高就能睡好觉');
    expect(share.text).not.toContain('86520');

    const savedPlan = await post('/api/ledger/plan', {
      symbol: '000001',
      name: '平安银行',
      direction: 'buy',
      triggerPrice: 11.5,
      stopPrice: 11.0,
      targetPosition: 15,
      reason: '等回踩支撑位',
    });
    const newPlan = savedPlan.plans.find((p: { reason: string }) => p.reason === '等回踩支撑位');
    expect(newPlan).toBeTruthy();
    const updatedPlan = await post('/api/ledger/plan/status', { id: newPlan.id, status: 'executed' });
    expect(updatedPlan.plans.find((p: { id: number }) => p.id === newPlan.id).status).toBe('executed');

    // Tonghuashun read-only MCP presets -> connect demo -> guardrail blocks write tools -> preview & apply sync
    const mcpStatus = await get('/api/ledger/mcp/status');
    expect(mcpStatus.presets.map((p: { id: string }) => p.id)).toEqual(
      expect.arrayContaining(['ths-demo', 'ths-easyths', 'ths-guling', 'ths-moni', 'ths-fuyao']),
    );
    const connected = await post('/api/ledger/mcp/connect', { presetId: 'ths-demo' });
    expect(connected.ok).toBe(true);
    expect(connected.blockedWriteTools).toEqual(expect.arrayContaining(['buy', 'sell', 'order_cancel']));
    expect(connected.detectedTools.positionTool).toBe('holding_query');

    const preview = await post('/api/ledger/mcp/sync', { serverName: 'ths-demo', apply: false });
    expect(preview.applied).toBe(false);
    expect(preview.preview.positions).toHaveLength(3);

    const applied = await post('/api/ledger/mcp/sync', { serverName: 'ths-demo', apply: true });
    expect(applied.applied).toBe(true);
    expect(applied.snapshot.summary.totalCash).toBe(64280.5);
    expect(applied.snapshot.positions.find((p: { symbol: string }) => p.symbol === 'sh601318')?.qty).toBe(300);

    // Quick Search (Zhihu #1 + Local full-corpus #2 + selection trail persistence) over HTTP
    await post('/api/demo-mode', { on: true });
    const qsRes = await post('/api/quicksearch/run', {
      query: '贵州茅台',
      primaryMode: 'zhihu',
      sourceApp: 'msedge.exe',
      captureMethod: 'uia',
    });
    expect(qsRes.primaryMode).toBe('zhihu');
    expect(qsRes.zhihu.items.length).toBeGreaterThan(0);
    expect(qsRes.local.counts.stock).toBeGreaterThan(0);
    expect(qsRes.record.sourceApp).toBe('msedge.exe');

    const clipAct = await post('/api/quicksearch/action', {
      query: '回踩支撑位观察',
      action: 'clip',
      sourceApp: 'code.exe',
      captureMethod: 'clipboard',
    });
    expect(clipAct.ok).toBe(true);
    expect(clipAct.record.pinned).toBe(true);

    const updatedRec = await post('/api/quicksearch/record/update', {
      id: qsRes.record.id,
      patch: { note: '白酒观察', pinned: true },
    });
    expect(updatedRec.note).toBe('白酒观察');

    const qsSnap = await post('/api/quicksearch/snapshot', {});
    expect(qsSnap.stats.totalRecords).toBe(2);
    expect(qsSnap.topKeywords.some((k: { normalizedQuery: string }) => k.normalizedQuery === '贵州茅台')).toBe(true);

    const updatedSettings = await post('/api/quicksearch/settings', { autoFloatTrigger: false, hotkey: 'Alt+S' });
    expect(updatedSettings.autoFloatTrigger).toBe(false);
    expect(updatedSettings.hotkey).toBe('Alt+S');

    const removed = await post('/api/quicksearch/record/remove', { id: clipAct.record.id });
    expect(removed).toBe(true);

    // #1 后台囤料篮 + 连招、#2 知乎3秒共识缺口卡、#3 本地外部笔记目录挂载、#6 极速闪念 + Markdown 导出
    const extraTmp = mkdtempSync(join(tmpdir(), 'kanshan-extra-'));
    cleanups.push(() => rmSync(extraTmp, { recursive: true, force: true }));
    const vaultDir = join(extraTmp, 'my-notes');
    mkdirSync(vaultDir, { recursive: true });
    writeFileSync(
      join(vaultDir, 'agent-notes.md'),
      '# Agent 本地工作流笔记\n\n第一段\n划词直达和静默囤料篮最省切换时间。\n',
      'utf8',
    );
    await post('/api/quicksearch/settings', { vaultDirs: [vaultDir] });
    const vaultStatus = await post('/api/quicksearch/vault/reindex', {});
    expect(vaultStatus.indexedFiles).toBe(1);

    const vaultSearch = await post('/api/quicksearch/run', {
      query: '静默囤料篮',
      primaryMode: 'local',
      sourceApp: 'studio',
    });
    expect(vaultSearch.local.counts.vault).toBe(1);
    expect(vaultSearch.local.items.find((h: { source: string }) => h.source === 'vault')?.lineNumber).toBe(4);

    const digest = await post('/api/quicksearch/digest', {
      query: '贵州茅台',
      hits: qsRes.zhihu.items,
    });
    expect(digest.consensus.length).toBeGreaterThan(0);
    expect(digest.gaps.length).toBeGreaterThan(0);
    expect(digest.counterQuestions).toHaveLength(3);
    expect(digest.oneLineVerdict).toContain('刘看山');

    const macroRes = await post('/api/quicksearch/macro/run', {
      macroId: 'macro-deep-angle',
      query: '本地知识库',
      sourceApp: 'msedge.exe',
    });
    expect(macroRes.executedSteps).toEqual(['zhihu_search', 'zhihu_digest']);
    expect(macroRes.digest?.counterQuestions.length).toBe(3);

    const basketAdd = await post('/api/quicksearch/basket/add', {
      query: '不打断心流的囤料',
      sourceApp: 'msedge.exe',
      backgroundZhihu: false,
    });
    expect(basketAdd.id).toBeGreaterThan(0);
    const basketComments = await post('/api/quicksearch/basket/draft-comments', {});
    expect(basketComments.length).toBeGreaterThan(0);

    const capPromise = await post('/api/quickcapture/submit', { text: '明天完成黑客松最终演示 #演示' });
    expect(capPromise.ok).toBe(true);
    expect(capPromise.route).toBe('promise');
    expect(capPromise.dueAt).toBeTypeOf('number');

    const capReview = await post('/api/quickcapture/submit', { text: '#复盘 600519 守住纪律不追高' });
    expect(capReview.route).toBe('stock_review');

    const exported = await post('/api/export/markdown', { outputDir: join(extraTmp, 'md-export') });
    expect(exported.ok).toBe(true);
    expect(exported.fileCount).toBeGreaterThanOrEqual(7);
    expect(exported.files).toContain('README.md');
    expect(exported.files).toContain('basket/material-basket.md');

    // Daily Activity, Focus Duration & Token Heatmap over HTTP (real aggregation + demo preview)
    const now = Date.now();
    // Simulate continuous coding focus samples (4 minutes in code.exe, 10s step)
    for (let i = 0; i <= 24; i += 1) {
      runtime.focus.push({
        ts: now - (24 - i) * 10_000,
        exe: 'code.exe',
        idleSec: 2,
        isFullscreen: false,
        micInUse: false,
        qunsBusy: false,
      });
    }

    const realHeatmap = await post('/api/telemetry/heatmap', { days: 30, includeDemo: false });
    expect(realHeatmap.days).toBe(30);
    expect(realHeatmap.isDemo).toBe(false);
    expect(realHeatmap.hasRealFocus).toBe(true);
    expect(realHeatmap.summary.totalFocusMinutes).toBeGreaterThan(0);
    expect(realHeatmap.summary.totalWorkMinutes).toBeGreaterThan(0);
    expect(realHeatmap.summary.totalActivities).toBeGreaterThanOrEqual(8);
    expect(realHeatmap.summary.categoryTotals.companion).toBeGreaterThan(0);
    expect(realHeatmap.summary.categoryTotals.writing).toBeGreaterThan(0);
    expect(realHeatmap.summary.categoryTotals.search).toBeGreaterThan(0);
    expect(realHeatmap.summary.categoryTotals.stock).toBeGreaterThan(0);
    const todayCell = realHeatmap.cells[realHeatmap.cells.length - 1];
    expect(todayCell.totalActivities).toBeGreaterThan(0);
    expect(todayCell.focusMinutes).toBeGreaterThan(0);

    const demoHeatmap = await get('/api/telemetry/heatmap?days=91&includeDemo=true');
    expect(demoHeatmap.days).toBe(91);
    expect(demoHeatmap.isDemo).toBe(true);
    expect(demoHeatmap.summary.totalTokens).toBeGreaterThan(0);
    expect(demoHeatmap.summary.totalFocusMinutes).toBeGreaterThan(0);
  });

  it('completes full end-to-end writing workflow over HTTP from hot list / thesis research through manual edit, revisions, cover, cross-post persistence, clean publish, and delete', async () => {
    const { bridge, get, post } = await startTestBridge();
    await post('/api/demo-mode', { on: true });

    // 1) Hot topic candidate list
    const hotList = await post('/api/zhihu/hot/list', { limit: 5, preferDemo: true });
    expect(Array.isArray(hotList)).toBe(true);
    expect(hotList.length).toBeGreaterThan(0);
    expect(hotList[0]).toMatchObject({ title: expect.any(String), source: 'demo' });

    // Seed memory & basket so multi-source research pulls local + basket + zhihu
    await post('/api/memory/add', { kind: 'fact', subject: '异步文档', content: '异步文档沉淀能让跨时区沟通减少一半返工。' });
    await post('/api/quicksearch/basket/add', { query: '异步文档与远程办公边界', sourceApp: 'studio', backgroundZhihu: false });

    // 2) Direct viewpoint -> multi-source research
    const research = await post('/api/draft/research', {
      topic: '异步文档',
      thesis: '远程办公成功的关键在于先建好异步文档习惯',
      sources: ['zhihu', 'local', 'basket'],
    });
    expect(research.materials.length).toBeGreaterThan(0);
    expect(research.addedCount).toBe(research.materials.length);
    expect(research.dynamicQuestions).toHaveLength(5);
    expect(research.digest?.consensus.length).toBeGreaterThan(0);

    // 3) Generate full draft with thesis & research metadata
    const draft = await post('/api/draft/generate', {
      title: '远程办公能不能跑顺，先看异步文档',
      thesis: research.thesis,
      outline: research.suggestedOutline,
      materials: research.materials,
      oralAnswers: { [research.dynamicQuestions[0]]: research.thesis },
      researchSummary: research.digest,
      dynamicQuestions: research.dynamicQuestions,
      viewpointCards: research.viewpointCards,
      conflicts: research.conflicts,
    });
    expect(draft.status).toBe('drafting');
    expect(draft.thesis).toBe(research.thesis);
    expect(draft.markdown).toContain('# 远程办公能不能跑顺，先看异步文档');

    // 4) Manual co-editing saves revision snapshot & learns from diff
    const edited = await post('/api/draft/manual-edit', {
      draft,
      title: '远程办公跑不顺，问题常出在没写异步文档',
      sections: [
        {
          index: 0,
          heading: '先亮观点',
          content: '先说结论。远程协作不能靠随时开会。写清文档。前提是团队愿意沉淀。',
        },
        ...draft.sections.slice(1).map((s: { index: number; heading: string; content: string }) => ({
          index: s.index,
          heading: s.heading,
          content: s.content,
        })),
      ],
      label: '手工精修第1节',
      learnFromDiff: true,
    });
    expect(edited.title).toBe('远程办公跑不顺，问题常出在没写异步文档');
    expect(edited.revisions?.length).toBe(1);
    expect(edited.revisions[0].title).toBe(draft.title);

    // 5) Restore revision rolls back title & keeps pre-restore snapshot
    const restored = await post('/api/draft/restore-revision', {
      draftId: edited.id,
      revisionId: edited.revisions[0].id,
    });
    expect(restored.title).toBe(draft.title);
    expect(restored.revisions?.length).toBe(2);

    // 6) Global revise + status transition
    const globallyRevised = await post('/api/draft/global-revise', {
      draft: restored,
      instruction: '全文更精简直接',
    });
    expect(globallyRevised.revisions?.length).toBe(3);

    const finalized = await post('/api/draft/status', { draftId: globallyRevised.id, status: 'finalized' });
    expect(finalized.status).toBe('finalized');

    // 7) Cover image generation & HTTP static asset serving
    const cover = await post('/api/draft/cover', { draftId: finalized.id, ratio: '16:9' });
    expect(cover.ratio).toBe('16:9');
    expect(cover.imageUrl).toMatch(/^\/api\/draft\/cover\//);
    const coverRes = await fetch(`${bridge.url}${cover.imageUrl}`);
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get('content-type')).toContain('image/');

    // 8) Cross-post persists inside draft metaJson
    const xhs = await post('/api/draft/cross-post', { draftId: finalized.id, platform: 'xiaohongshu' });
    expect(xhs.platform).toBe('xiaohongshu');
    const persistedList = await get('/api/draft/list');
    const persisted = persistedList.find((d: { id: string }) => d.id === finalized.id);
    expect(persisted?.status).toBe('finalized');
    expect(persisted?.cover?.imageUrl).toBe(cover.imageUrl);
    expect(persisted?.crossPosts?.xiaohongshu?.title).toBe(xhs.title);

    // 9) Clean & footnotes publish formatting strips internal [cXX]/[uXX]
    const cleanPub = await post('/api/draft/format-publish', { draftId: finalized.id, mode: 'clean' });
    expect(cleanPub.markdown).not.toMatch(/\[[cu]\d{2,}\]/);
    const footnotePub = await post('/api/draft/format-publish', { draftId: finalized.id, mode: 'footnotes' });
    expect(footnotePub.markdown).not.toMatch(/\[[cu]\d{2,}\]/);

    // 10) Delete draft cleanly removes it from storage
    const deleted = await post('/api/draft/delete', { draftId: finalized.id });
    expect(deleted).toBe(true);
    const afterDelete = await get('/api/draft/list');
    expect(afterDelete.some((d: { id: string }) => d.id === finalized.id)).toBe(false);
  });
});
