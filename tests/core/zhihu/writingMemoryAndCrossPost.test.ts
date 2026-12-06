import { describe, expect, it, vi } from 'vitest';
import {
  buildWritingProfileSnapshot,
  confirmWritingRuleInData,
  emptyWritingProfileData,
  learnFromManualEditDiff,
  muteWritingRuleInData,
  recordRewriteLesson,
  summarizeWritingRules,
} from '../../../src/core/zhihu/writingMemory.js';

import { computeTextSimilarity, generateCrossPost } from '../../../src/core/zhihu/crossPost.js';
import { buildDraftBrief, filterAndTagMaterials, FIVE_QUESTIONS, generateFullDraft } from '../../../src/core/zhihu/draftPipeline.js';

describe('writingMemory flywheel', () => {
  it('keeps a single edit soft, promotes on 2nd repeat, decays over time, and respects scope + mute', () => {
    const t0 = Date.UTC(2026, 0, 1);
    let data = emptyWritingProfileData(t0);

    // 1st edit in viewpoint -> soft hint only (never hard on first sight)
    const first = recordRewriteLesson(data, { instruction: '这一节语气太软了，直接一点', framework: 'viewpoint', nowMs: t0 });
    expect(first.learned).toMatchObject({ key: 'direct_tone', scope: 'viewpoint', count: 1, hard: false });
    expect(first.promotedToHard).toBe(false);
    data = first.data;

    // 2nd repeat in same scope -> promoted to hard rule
    const second = recordRewriteLesson(data, { instruction: '再强硬明确一点', framework: 'viewpoint', nowMs: t0 + 3600_000 });
    expect(second.learned).toMatchObject({ key: 'direct_tone', scope: 'viewpoint', count: 2, hard: true });
    expect(second.promotedToHard).toBe(true);
    data = second.data;

    // Scope isolation: viewpoint rule applies to viewpoint, not checklist
    const forViewpoint = buildWritingProfileSnapshot(data, 'viewpoint', t0 + 3600_000);
    const forChecklist = buildWritingProfileSnapshot(data, 'checklist', t0 + 3600_000);
    expect(forViewpoint.hardRules.map((r) => r.key)).toContain('direct_tone');
    expect(forChecklist.hardRules.map((r) => r.key)).not.toContain('direct_tone');

    // Explicit "以后都..." promotes immediately with global scope
    const explicit = recordRewriteLesson(data, { instruction: '以后都别用反问开头', framework: 'checklist', nowMs: t0 + 7200_000 });
    expect(explicit.learned).toMatchObject({ key: 'no_rhetorical_opener', scope: 'global', confirmed: true, hard: true });
    data = explicit.data;
    expect(buildWritingProfileSnapshot(data, 'checklist', t0 + 7200_000).hardRules.map((r) => r.key)).toContain('no_rhetorical_opener');

    // Time decay: unconfirmed 1-count soft rule expires after 40 days (confidence < 2)
    const singleSoft = recordRewriteLesson(data, { instruction: '句子再拆短一点', framework: 'viewpoint', nowMs: t0 });
    const after40Days = summarizeWritingRules(singleSoft.data.rules, { framework: 'viewpoint', nowMs: t0 + 40 * 86_400_000 });
    expect(after40Days.rules.some((r) => r.key === 'shorter_sentences')).toBe(false);

    // Confirm / mute lifecycle (muted rule stays muted even if similar edit happens later)
    const muted = muteWritingRuleInData(data, 'viewpoint:direct_tone', t0 + 86_400_000);
    expect(muted.mutedRule?.key).toBe('direct_tone');
    const afterMute = recordRewriteLesson(muted.data, { instruction: '语气更直接一点', framework: 'viewpoint', nowMs: t0 + 2 * 86_400_000 });
    expect(afterMute.learned).toBeNull();
    expect(buildWritingProfileSnapshot(afterMute.data, 'viewpoint', t0 + 2 * 86_400_000).hardRules.map((r) => r.key))
      .not.toContain('direct_tone');

    // Manual unconfirm / confirm
    const unconfirmed = confirmWritingRuleInData(data, 'global:no_rhetorical_opener', false, t0 + 86_400_000);
    expect(unconfirmed.rules.find((r) => r.id === 'global:no_rhetorical_opener')?.confirmed).toBe(false);
  });
});

describe('crossPost multi-platform rewrite', () => {
  it('rewrites drafts offline across wechat/xiaohongshu/jike and retries when LLM output copies too closely', async () => {
    const materials = filterAndTagMaterials([
      { id: '1', author: '小陈', text: '我支持远程办公，因为少通勤给团队腾出了沟通时间。', likes: 50, ts: 0 },
      { id: '2', author: '小周', text: '我反对远程办公，因为新人有问题时找不到人。', likes: 20, ts: 0 },
    ]);
    const oralAnswers = {
      [FIVE_QUESTIONS[0]]: '远程办公只适合文档成熟的团队。',
      [FIVE_QUESTIONS[3]]: '不要写星河科技',
      [FIVE_QUESTIONS[4]]: '先看新人占比再决定。',
    };
    const draft = await generateFullDraft(null, {
      title: '远程办公到底值不值得推',
      outline: [],
      materials,
      oralAnswers,
    });
    draft.brief = buildDraftBrief({ title: draft.title, materials, oralAnswers });

    // Offline fallback works for all 3 platforms without leaking citation brackets
    for (const platform of ['wechat', 'xiaohongshu', 'jike'] as const) {
      const res = await generateCrossPost(null, { draft, platform });
      expect(res.source).toBe('heuristic');
      expect(res.content).not.toMatch(/\[[cu]\d{2,}\]/);
      expect(res.wordCount).toBeGreaterThan(20);
      expect(res.tags.length).toBeGreaterThan(0);
    }

    // Online retry gate: 1st attempt copies source verbatim (high similarity + banned word), 2nd rewrites cleanly
    const complete = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        title: draft.title,
        content: '首先，' + draft.markdown,
        tags: ['远程办公'],
      }))
      .mockResolvedValueOnce(JSON.stringify({
        title: '远程办公别跟风，先看团队有没有跨过这条线',
        content: '想推行混合办公，先别急着看通勤省下多少小时。\n\n• 成熟成员靠异步文档能跑得很顺，但刚入职的新人卡壳时常常找不到答疑出口。\n• 真正决定成败的不是考勤工具，而是团队新人占比与文档颗粒度。\n\n你们团队现在最难远程化的环节是哪一块？',
        tags: ['远程办公', '团队管理', '职场复盘'],
      }));

    const xhs = await generateCrossPost({ complete }, {
      draft,
      platform: 'xiaohongshu',
      hardRules: ['语气更直接，减少铺垫'],
    });
    expect(complete).toHaveBeenCalledTimes(2);
    expect(xhs.source).toBe('llm');
    expect(xhs.passedGate).toBe(true);
    expect(xhs.violations).toEqual([]);
    expect(xhs.similarity).toBeLessThanOrEqual(0.65);

    // Privacy gate triggers if confidential entity leaks into cross-post
    const leakyLlm = {
      complete: vi.fn().mockResolvedValue(JSON.stringify({
        title: '星河科技为什么取消远程',
        content: '星河科技试完后发现新人带教成本太高，最后全员回办公室了。',
        tags: ['职场'],
      })),
    };
    const leaky = await generateCrossPost(leakyLlm, { draft, platform: 'jike' });
    expect(leaky.passedGate).toBe(false);
    expect(leaky.privacyAlerts.some((a) => a.includes('星河科技'))).toBe(true);
    expect(computeTextSimilarity('同一段话完全一样', '同一段话完全一样')).toBe(1);
  });
});

describe('manual edit writing lessons', () => {
  it('learns shorter sentences, direct openings, plain wording and boundaries, with promotion and mute', () => {
    const nowMs = Date.UTC(2026, 0, 1);
    const before = '难道远程办公就一定适合每一个正在寻找更灵活的协作方式的办公室吗？\n'
      + '综上所述，从某种意义上说，这种日常协作方式需要每位参与者在工作开始之前一起确定何时交流并提前做好记录。';
    const after = '远程办公可以试试。\n先约好何时沟通。\n写下决定。\n前提是有人答疑。';
    const input = { before, after, framework: 'viewpoint' as const, nowMs };
    const keys = ['shorter_sentences', 'no_rhetorical_opener', 'more_colloquial', 'add_boundary'];

    const first = learnFromManualEditDiff(emptyWritingProfileData(nowMs), input);
    const firstProfile = buildWritingProfileSnapshot(first.data, 'viewpoint', nowMs);
    expect(firstProfile.hardRules).toEqual([]);
    expect(firstProfile.softHints.map(({ key }) => key)).toEqual(expect.arrayContaining(keys));

    const second = learnFromManualEditDiff(first.data, { ...input, nowMs: nowMs + 100 });
    const secondProfile = buildWritingProfileSnapshot(second.data, 'viewpoint', nowMs + 100);
    expect(secondProfile.hardRules.map(({ key }) => key)).toEqual(expect.arrayContaining(keys));
    const openerRule = secondProfile.hardRules.find(({ key }) => key === 'no_rhetorical_opener')!;
    const muted = muteWritingRuleInData(second.data, openerRule.id, nowMs + 200);
    expect(muted.mutedRule?.key).toBe('no_rhetorical_opener');
    const repeated = learnFromManualEditDiff(muted.data, { ...input, nowMs: nowMs + 300 });
    expect(buildWritingProfileSnapshot(repeated.data, 'viewpoint', nowMs + 300).hardRules.map(({ key }) => key))
      .not.toContain('no_rhetorical_opener');
  });
});
