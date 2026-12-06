import { describe, expect, it, vi } from 'vitest';
import {
  applyManualDraftEdit,
  analyzeMaterials,
  buildDynamicQuestions,
  computeDraftDiff,
  curateDraftMaterials,
  buildDraftBrief,
  detectAiStyleHints,
  extractPrivacyTerms,
  extractStyleCard,
  filterAndTagMaterials,
  FIVE_QUESTIONS,
  formatDraftForPublish,
  generateFullDraft,
  reviewAndPolishDraft,
  restoreDraftRevision,
  reviseDraftGlobally,
  rewriteDraftSection,
} from '../../../src/core/zhihu/draftPipeline.js';

const supporting = '我支持远程办公，因为少通勤给团队腾出了沟通时间。';
const opposing = '我反对远程办公，因为新人有问题时找不到人。';
const comments = [
  { id: 'pro', author: '小陈', text: supporting, likes: 95, ts: 0 },
  { id: 'con', author: '小周', text: opposing, likes: 1, ts: 0 },
];
const materials = filterAndTagMaterials(comments);
const title = '远程办公的取舍';
const outline = ['经历', '交锋', '留给读者的问题'];
const oralAnswers = { [FIVE_QUESTIONS[0]]: '我的立场变过', [FIVE_QUESTIONS[3]]: '不写公司名称' };

describe('draft pipeline', () => {
  it('ranks materials by value, filters noise and assigns at most eight stable citation IDs', () => {
    const all = filterAndTagMaterials([
      ...comments, { id: 'noise', author: '路人', text: '感谢分享', likes: 100, ts: 0 },
      ...Array.from({ length: 9 }, (_, i) => ({
        id: String(i), author: '路人', text: '我在团队里遇到了需要同时照顾新人和远程同事的情况。', likes: i, ts: 0,
      })),
    ]);
    expect(all.map(({ cid }) => cid)).toEqual(['c01', 'c02', 'c03', 'c04', 'c05', 'c06', 'c07', 'c08']);
    expect(all[0]).toMatchObject({ id: 'pro', author: '小陈', likes: 95, text: supporting });
    expect(all[0].score).toBeCloseTo(0.35 * supporting.length / 800 + 0.30 + 0.20 * 0.95);
    expect(all.some(({ id }) => id === 'noise')).toBe(false);
  });

  it('extracts verified viewpoint quotes and pairs viewpoints before building an outline', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        viewpointCards: [
          { cid: 'c01', author: '假名', stance: '赞成', coreArgument: '有了沟通时间', quote: supporting },
          { cid: 'c02', stance: '反对', coreArgument: '现场不便', quote: '伪造的原文' },
        ],
      }))
      .mockResolvedValueOnce(JSON.stringify({
        conflicts: [{
          topic: '团队协作', sideA: { cid: 'c01', view: '沟通时间多' },
          sideB: { cid: 'c02', view: '新人提问难' }, tension: '谁更受益',
        }, {
          topic: '伪造引用', sideA: { cid: 'c01', view: '一方' },
          sideB: { cid: 'c99', view: '另一方' }, tension: '没有来源',
        }],
        suggestedOutline: outline,
      }));
    const result = await analyzeMaterials({ complete }, materials);
    expect(result.viewpointCards).toEqual([
      { cid: 'c01', author: '小陈', stance: '赞成', coreArgument: '有了沟通时间', quote: supporting },
      expect.objectContaining({ cid: 'c02', author: '小周', quote: opposing }),
    ]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].topic).toBe('团队协作');
    expect(result.suggestedOutline).toEqual(outline);
    expect(complete.mock.calls[1][0].prompt).toContain('有了沟通时间');
  });

  it('derives viewpoint, conflict and writing style locally when JSON is unusable', async () => {
    const llm = { complete: vi.fn().mockResolvedValue('bad JSON') };
    const result = await analyzeMaterials(llm, materials);
    expect(result.conflicts).toEqual([expect.objectContaining({
      topic: expect.stringMatching(/远程|办公/),
      sideA: expect.objectContaining({ cid: 'c01' }),
      sideB: expect.objectContaining({ cid: 'c02' }),
    })]);
    expect(result.suggestedOutline).toHaveLength(3);
    await expect(extractStyleCard(llm, ['我那天换了一条路。问了两遍。', '我觉得可以讲清楚。'])).resolves.toMatchObject({
      pov: '第一人称', sentenceStyle: '短句为主', opener: '从亲身经历切入',
    });
    const style = {
      pov: '第一人称', sentenceStyle: '短句', opener: '从细节开头',
      signatureWords: ['有点'], toneNote: '直接', rawSummary: '短句写细节',
    };
    await expect(extractStyleCard({ complete: vi.fn().mockResolvedValue(JSON.stringify(style)) }, ['我写过。'])).resolves.toEqual(style);
  });

  it('combines the exact oral interview with section drafts, enforcing citations and auditing banned copy', async () => {
    expect(FIVE_QUESTIONS).toEqual([
      '你在这件事上的真实立场是什么？有没有过动摇？',
      '你亲身经历过的一个具体场景（时间/地点/数字）？',
      '你最想说服的读者是谁？他现在相信什么？',
      '有没有不能写的：公司、人物、客户、数字？',
      '你希望读者读完做什么？',
    ]);
    const complete = vi.fn()
      .mockResolvedValueOnce(supporting + ' [c01] 2025 年有 9 家公司引入考核。')
      .mockResolvedValueOnce('全国实施过一次远程考核。 [c02]\n我想说的是团队去年已经扩张。\n'
        + opposing.replace('。', ' [c02]。'))
      .mockResolvedValueOnce('首先，团队已经增长了 300%。[c99]\n要不要先问问新人？');
    const styleCard = await extractStyleCard(null, ['我先讲经历。']);
    const draft = await generateFullDraft({ complete }, { title, outline, materials, oralAnswers, styleCard });
    expect(complete).toHaveBeenCalledTimes(3);
    expect(complete.mock.calls[0][0].prompt).toContain('我的立场变过');
    expect(complete.mock.calls[0][0].prompt).toContain('不写公司名称');
    expect(complete.mock.calls[0][0].prompt).toContain(styleCard.rawSummary);
    expect(draft.sections.map(({ citations }) => citations)).toEqual([['c01'], ['c02'], []]);
    expect(draft.markdown).toContain(supporting + ' [c01]');
    expect(draft.markdown).toContain(opposing + ' [c02]');
    expect(draft.markdown).toContain('要不要先问问新人？');
    expect(draft.markdown).not.toMatch(/全国实施|已经扩张|9 家|300%|\[c99\]/);
    expect(draft.uncitedSentences).toEqual([
      '2025 年有 9 家公司引入考核。', '我想说的是团队去年已经扩张。', '首先，团队已经增长了 300%。',
    ]);
    expect(draft.violations).toContain('首先');
  });

  it('rewrites only one section and refreshes its audits', async () => {
    const draft = await generateFullDraft({ complete: vi.fn()
      .mockResolvedValueOnce(supporting + ' [c01]\n有 10 万家公司正在迁移。')
      .mockResolvedValueOnce('综上所述，所有新人都遇到了这件事。')
      .mockResolvedValueOnce('接下来怎么帮新人？'),
    }, { title, outline, materials, oralAnswers });
    const complete = vi.fn().mockResolvedValue('我想直接说说新人怎么求助。\n' + opposing + ' [c02]');
    const revised = await rewriteDraftSection({ complete }, {
      draft, sectionIndex: 1, instruction: '第二段语气太软了', materials,
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].prompt).toContain('第二段语气太软了');
    expect(revised.id).toBe(draft.id);
    expect(revised.sections[0]).toBe(draft.sections[0]);
    expect(revised.sections[2]).toBe(draft.sections[2]);
    expect(revised.sections[1].content).toContain('我想直接说说');
    expect(revised.violations).not.toContain('综上所述');
    expect(revised.uncitedSentences).toEqual(['有 10 万家公司正在迁移。']);
    expect(revised.markdown).toContain('## 交锋\n\n我想直接说说');
    const offline = await rewriteDraftSection(null, { draft, sectionIndex: 1, instruction: '语气太软', materials });
    expect(offline.sections[1].content).toContain('我想直接问');
    expect(offline.sections[1].citations).toEqual(['c02']);
  });

  it('can outline a new draft from the interview and draft from evidence offline', async () => {
    const offline = await generateFullDraft(null, { title, outline: [], materials, oralAnswers });
    expect(offline.sections).toHaveLength(3);
    expect(offline.sections.every(({ citations }) => citations.length === 1)).toBe(true);
    expect(offline.uncitedSentences).toEqual([]);
    const complete = vi.fn().mockResolvedValueOnce(JSON.stringify({ outline }))
      .mockResolvedValue('要不要从亲身经历讲起？');
    const drafted = await generateFullDraft({ complete }, { title, outline: [], materials, oralAnswers });
    expect(drafted.outline).toEqual(outline);
    expect(complete).toHaveBeenCalledTimes(4);
    await expect(rewriteDraftSection(null, {
      draft: drafted, sectionIndex: 99, instruction: '改一下', materials,
    })).rejects.toThrow(RangeError);
  });

  it('preserves user oral experiences [uXX] alongside comments [cXX] and allows faithful paraphrases', async () => {
    const richOralAnswers = {
      [FIVE_QUESTIONS[0]]: '远程办公适合成熟协作团队，但前提是做好文档沉淀。',
      [FIVE_QUESTIONS[1]]: '2024 年 3 月我们在深圳做了两个月远程试点，新人提问响应时间涨了 2 倍。',
      [FIVE_QUESTIONS[3]]: '不写公司名称',
      [FIVE_QUESTIONS[4]]: '先盘点团队新人占比，再决定要不要放开远程。',
    };
    const complete = vi.fn()
      .mockResolvedValueOnce(
        '2024 年 3 月我们在深圳做了两个月远程试点，新人提问响应时间涨了 2 倍。[u01]\n'
        + '小陈提到少通勤给团队腾出了沟通时间。[c01]\n'
        + '小陈还说少通勤让效率暴涨了 500%。[c01]',
      )
      .mockResolvedValueOnce(
        '小周反对远程办公，认为新人有问题时找不到人。[c02]\n'
        + '但前提是团队里新人比例不能太高，否则沟通代价会失控。',
      )
      .mockResolvedValueOnce('先盘点团队新人占比，再决定要不要放开远程。');

    const draft = await generateFullDraft({ complete }, {
      title,
      outline,
      materials,
      oralAnswers: richOralAnswers,
    });

    expect(draft.brief?.hasPersonalMaterial).toBe(true);
    expect(draft.brief?.privacyTerms).toEqual([]);
    // 1) 用户带时间/地点/数字的亲身经历即使在导入评论素材后也被 [u01] 保留
    expect(draft.sections[0].content).toContain('2024 年 3 月我们在深圳做了两个月远程试点');
    expect(draft.sections[0].citations).toEqual(expect.arrayContaining(['u01', 'c01']));
    // 2) 允许忠实转述，但凭空塞入 500% 假数字仍被拒掉
    expect(draft.sections[0].content).toContain('少通勤给团队腾出了沟通时间。 [c01]');
    expect(draft.sections[0].content).not.toContain('500%');
    // 3) 即使模型漏标 [uXX]，与口述高度匹配的建议句也会自动补标保留
    expect(draft.sections[2].content).toContain('先盘点团队新人占比');
    expect(draft.sections[2].citations.some((cid) => cid.startsWith('u'))).toBe(true);
    expect(draft.review?.scores.accuracy).toBeGreaterThanOrEqual(4);
  });

  it('blocks fabricated personal scenes when Q2 is empty and catches named privacy terms from Q4', async () => {
    expect(extractPrivacyTerms('不要写字节跳动、老张、300万')).toEqual(['字节跳动', '老张', '300万']);
    expect(extractPrivacyTerms('不写公司名称')).toEqual([]);

    const brief = buildDraftBrief({
      title: '大厂远程制度对比',
      materials,
      oralAnswers: {
        [FIVE_QUESTIONS[3]]: '不要写星河科技、老张',
      },
    });
    expect(brief.framework).toBe('comparison');
    expect(brief.hasPersonalMaterial).toBe(false);
    expect(brief.privacyTerms).toEqual(['星河科技', '老张']);

    const complete = vi.fn()
      .mockResolvedValueOnce(
        '我有个朋友上周在咖啡馆跟我说远程很爽。\n'
        + '星河科技去年全面取消了远程办公。\n'
        + supporting + ' [c01]',
      )
      .mockResolvedValueOnce(opposing + ' [c02]')
      .mockResolvedValueOnce('要不要先看看团队的沟通成本？');

    const draft = await generateFullDraft({ complete }, {
      title: '大厂远程制度对比',
      outline,
      materials,
      oralAnswers: { [FIVE_QUESTIONS[3]]: '不要写星河科技、老张' },
    });

    expect(draft.markdown).not.toContain('我有个朋友');
    expect(draft.markdown).not.toContain('星河科技');
    expect(draft.review?.privacyAlerts.length).toBeGreaterThan(0);
    expect(draft.review?.blockers.some((b) => b.includes('隐私红线'))).toBe(true);
  });

  it('runs 5-dimension editorial review and auto-polishes sections with banned phrases', async () => {
    const complete = vi.fn()
      // 3 sections
      .mockResolvedValueOnce('首先，' + supporting + ' [c01]')
      .mockResolvedValueOnce(opposing + ' [c02]')
      .mockResolvedValueOnce('要不要先定一个月的试点观察期？')
      // 1 LLM review call
      .mockResolvedValueOnce(JSON.stringify({
        scores: { accuracy: 4, viewpoint: 4, usefulness: 4, voice: 3, readability: 3 },
        blockers: ['第 1 节包含禁用词“首先”'],
        suggestions: ['把第一句开头的“首先”去掉，直接亮明论据'],
        sectionFixes: [{ sectionIndex: 0, instruction: '去掉禁用词“首先”，保留原出处引用' }],
      }))
      // 1 auto-polish rewrite for section 0
      .mockResolvedValueOnce('前提是团队本身能做好异步文档，' + supporting + ' [c01]');

    const draft = await generateFullDraft({ complete }, {
      title,
      outline,
      materials,
      oralAnswers,
      enableLlmReview: true,
    });

    expect(complete).toHaveBeenCalledTimes(5);
    expect(draft.violations).toEqual([]);
    expect(draft.sections[0].content).not.toContain('首先');
    expect(draft.sections[0].content).toContain('[c01]');
    expect(draft.review?.decision).toBe('revised');
    expect(draft.review?.source).toBe('llm');
    expect(draft.review?.revisedSectionIndexes).toEqual([0]);
    expect(draft.review?.averageScore).toBeGreaterThanOrEqual(4);

    // Offline heuristic review still works cleanly without LLM
    const offlineReviewed = await reviewAndPolishDraft(null, { draft, materials, oralAnswers });
    expect(offlineReviewed.review?.source).toBe('heuristic');
    expect(detectAiStyleHints('不是技术不够，而是管理太差。不是员工偷懒，而是激励失灵。归根结底是制度问题。').length).toBeGreaterThanOrEqual(2);
  });
});

describe('draft editing and export', () => {
  it('keeps short sourced notes and appends only new materials after the highest citation number', () => {
    const batch = [
      { id: 'thesis', author: '作者', text: '先做试点', sourceKind: 'user_thesis' },
      { id: 'local', author: '笔记', text: '  拆开  验证  ', sourceKind: 'local_note' },
      { id: 'short-comment', author: '读者', text: '先做试点', sourceKind: 'comment' },
      { id: 'ad', author: '广告', text: '加我微信进群', sourceKind: 'paste' },
    ] as const;
    const first = curateDraftMaterials([...batch]);
    expect(first.map(({ cid, text }) => [cid, text])).toEqual([['c01', '先做试点'], ['c02', '拆开 验证']]);
    const existing = [{ ...first[0], cid: 'c08' }, first[1]];
    const appended = curateDraftMaterials([
      { ...batch[0], text: '按反馈迭代' },
      { ...batch[1], id: 'copy', text: '拆开验证' },
      { id: 'new', author: '读者', text: '保留退路', sourceKind: 'paste' },
    ], existing);
    expect(appended.map(({ cid }) => cid)).toEqual(['c08', 'c02', 'c09']);
  });

  it('keeps natural argumentation, flags bad citations at section level and passes the preceding section tail', async () => {
    const argument = '先把各自承担的代价讲清楚，讨论才有继续的必要。';
    const complete = vi.fn()
      .mockResolvedValueOnce(argument + '\n全国推行过类似制度。[c01]')
      .mockResolvedValueOnce('讨论到这里，可以再问问谁承担风险。');
    const draft = await generateFullDraft({ complete }, { title, outline: outline.slice(0, 2), materials, oralAnswers });
    expect(draft.sections[0].content).toBe(argument);
    expect(draft.sections[0].uncitedSentences).toEqual(['全国推行过类似制度。']);
    expect(JSON.parse(complete.mock.calls[1][0].prompt).previousSections)
      .toEqual([{ heading: outline[0], tail: argument }]);
  });

  it('anchors a supplied thesis at u01 and keeps dynamic and custom answers in their intended slots', async () => {
    const thesis = '远程办公适合先做试点';
    const dynamicQuestions = buildDynamicQuestions({ title, thesis });
    const complete = vi.fn().mockResolvedValue(thesis + ' [u01]');
    const draft = await generateFullDraft({ complete }, {
      title, outline: ['观点'], materials: [], thesis, dynamicQuestions,
      oralAnswers: { [dynamicQuestions[2]]: '还在犹豫的主管', [FIVE_QUESTIONS[3]]: '不写项目名', 自定义场景: '   ' },
    });
    expect(dynamicQuestions).toHaveLength(5);
    expect(draft).toMatchObject({ thesis, status: 'drafting', dynamicQuestions, brief: { thesis, audience: '还在犹豫的主管' } });
    expect(draft.sections[0].citations).toEqual(['u01']);
    expect(JSON.parse(complete.mock.calls[0][0].prompt).oralEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ cid: 'u01', text: thesis }),
      expect.objectContaining({ text: '还在犹豫的主管' }),
    ]));
    const updated = await generateFullDraft(null, {
      title, outline: ['观点'], materials: [], thesis, dynamicQuestions,
      oralAnswers: {
        [dynamicQuestions[0]]: '只适合愿意做记录的人',
        q2: '周五试了异步讨论',
        [dynamicQuestions[2]]: '还在犹豫的主管',
        [dynamicQuestions[3]]: '不要写保密项目',
        自定义行动: '先问谁会负责记录',
      },
    });
    expect(updated.brief).toMatchObject({
      thesis: '只适合愿意做记录的人', hasPersonalMaterial: true, goalAction: '先问谁会负责记录', privacyTerms: ['保密项目'],
    });
  });

  it('snapshots manual edits and restores the earlier text with fresh audits', async () => {
    const draft = await generateFullDraft(null, { title, outline, materials, oralAnswers, status: 'reviewed' });
    const edited = applyManualDraftEdit({
      draft, title: '修订标题', label: '编辑前', nowMs: 100,
      sections: [{ index: 5, heading: '结论', content: '首先，我愿意先看清楚代价。 [c99]' }],
    });
    expect(edited).toMatchObject({
      title: '修订标题', updatedAt: 100, status: 'reviewed',
      sections: [{ index: 0, citations: ['c99'], violations: ['首先'] }],
    });
    expect(edited.brief).toBe(draft.brief);
    expect(edited.review?.blockers).toContain('含禁用词：首先');
    const revision = edited.revisions![0];
    expect(revision).toMatchObject({ title, label: '编辑前', createdAt: 100, markdown: draft.markdown });
    expect(revision.sections[0]).not.toBe(draft.sections[0]);
    const restored = restoreDraftRevision(edited, revision.id, 200);
    expect(restored).toMatchObject({ title, outline, markdown: draft.markdown, updatedAt: 200, violations: [] });
    expect(restored.revisions?.[1]).toMatchObject({ title: edited.title, markdown: edited.markdown });
    expect(() => restoreDraftRevision(restored, 'missing')).toThrow('找不到要恢复的草稿版本');
  });

  it('can revise the structure with a model and preserves sources when falling back offline', async () => {
    const draft = await generateFullDraft(null, { title, outline, materials, oralAnswers });
    const complete = vi.fn().mockResolvedValue(JSON.stringify({
      title: '先谈新人的求助成本',
      sections: [{ heading: '两种说法', content: opposing + ' [c02]\n去年有 5 家公司调查过。' }],
    }));
    const revised = await reviseDraftGlobally({ complete }, { draft, materials, instruction: '合并并改标题', nowMs: 120 });
    expect(revised).toMatchObject({
      title: '先谈新人的求助成本', outline: ['两种说法'], updatedAt: 120,
      uncitedSentences: ['去年有 5 家公司调查过。'],
      sections: [{ index: 0, citations: ['c02'] }],
    });
    expect(revised.markdown).not.toContain('5 家公司');
    expect(revised.revisions?.[0].markdown).toBe(draft.markdown);
    for (const llm of [null, { complete: vi.fn().mockResolvedValue('bad JSON') }]) {
      const offline = await reviseDraftGlobally(llm, { draft, materials, instruction: '精简各节' });
      expect(offline.sections.map(({ citations }) => citations)).toEqual(draft.sections.map(({ citations }) => citations));
      expect(offline.review?.source).toBe('heuristic');
    }
  });

  it('diffs by line and trims shared ranges in lengthy drafts', () => {
    expect(computeDraftDiff('首行\r\n旧段\r\n末行', '首行\n新段\n末行')).toEqual([
      { type: 'same', text: '首行' }, { type: 'remove', text: '旧段' },
      { type: 'add', text: '新段' }, { type: 'same', text: '末行' },
    ]);
    const prefix = Array.from({ length: 305 }, (_, index) => String(index)).join('\n');
    const diff = computeDraftDiff(prefix + '\n旧段\n末行', prefix + '\n新段\n末行');
    expect(diff.filter(({ type }) => type !== 'same')).toHaveLength(2);
    expect(diff.filter(({ type }) => type === 'same')).toHaveLength(306);
  });

  it('formats clean copy, numbered public sources and verbatim raw markdown', () => {
    const draft = {
      title, sections: [], materials: [{ ...materials[0], title: '支持者原文', url: 'https://example.com/pro' }, materials[1]],
      markdown: '# 远程办公\n\n反方 [c02] 。口述 [u01]。\n\n正方 [c01]。再看反方 [c02]。',
    };
    expect(formatDraftForPublish(draft, 'raw')).toBe(draft.markdown);
    expect(formatDraftForPublish(draft)).toBe('# 远程办公\n\n反方。口述。\n\n正方。再看反方。');
    const footnotes = formatDraftForPublish(draft, 'footnotes');
    expect(footnotes).toContain('反方 [1]。口述。\n\n正方 [2]。再看反方 [1]。');
    expect(footnotes).toContain('## 参考来源\n\n[1] 小周 · ' + opposing);
    expect(footnotes).toContain('[2] 小陈 · 支持者原文 · https://example.com/pro');
    expect(footnotes).not.toMatch(/\[[cu]\d+\]/);
  });
});
