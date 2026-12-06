import { z } from 'zod';
import { BANNED_PHRASES, findBannedPhrases, type TextGenClient } from '../persona.js';
import type { DraftBrief, FullDraft, StyleCard } from './draftPipeline.js';

export type CrossPostPlatform = 'wechat' | 'xiaohongshu' | 'jike';

export interface CrossPostPlatformSpec {
  id: CrossPostPlatform;
  label: string;
  minChars: number;
  maxChars: number;
  tagRange: [number, number];
  maxSimilarity: number;
  brief: string;
}

export const CROSS_POST_SPECS: Record<CrossPostPlatform, CrossPostPlatformSpec> = {
  wechat: {
    id: 'wechat',
    label: '微信公众号',
    minChars: 500,
    maxChars: 2400,
    tagRange: [3, 5],
    maxSimilarity: 0.65,
    brief: '重构开头为读者情境或反常识引子，用 2-4 个有信息量的小标题推进，保留原稿核心判断、证据边界与反方，结尾给可带走的判断方法。禁止直接照搬知乎原段顺序。',
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    label: '小红书图文笔记',
    minChars: 180,
    maxChars: 900,
    tagRange: [3, 6],
    maxSimilarity: 0.65,
    brief: '标题短促有反差感（20 字内），开头 2 句直击痛点或核心结论，正文用短段 + 清单要点拆解，删掉知乎式长论证，保留真实依据和边界，结尾加一句轻松互动提问和 3-5 个话题标签。',
  },
  jike: {
    id: 'jike',
    label: '即刻动态',
    minChars: 80,
    maxChars: 380,
    tagRange: [1, 3],
    maxSimilarity: 0.65,
    brief: '单刀直入抛出最锐利的一个观察或反直觉判断，配 1-2 句核心依据和适用边界，最后留一句能引发评论区讨论的短问题。口语、凝练、无小标题。',
  },
};

export interface CrossPostResult {
  platform: CrossPostPlatform;
  platformLabel: string;
  title: string;
  content: string;
  tags: string[];
  wordCount: number;
  similarity: number;
  violations: string[];
  privacyAlerts: string[];
  passedGate: boolean;
  gateNotes: string[];
  source: 'llm' | 'heuristic';
}

const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });
const NONEMPTY = z.string().trim().min(1);
const crossPostSchema = z.object({
  title: NONEMPTY,
  content: NONEMPTY,
  tags: z.array(NONEMPTY).max(8).default([]),
});

function stripFence(text: string): string {
  return text.trim().replace(/^\x60{3}[a-z]*\s*|\s*\x60{3}$/gi, '');
}

function cleanSourceText(markdown: string): string {
  return markdown
    .replace(/\[[cu]\d{2,}\]/gi, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function charNgrams(text: string, n = 3): Set<string> {
  const normalized = text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
  const grams = new Set<string>();
  if (normalized.length < n) {
    if (normalized) grams.add(normalized);
    return grams;
  }
  for (let i = 0; i <= normalized.length - n; i++) {
    grams.add(normalized.slice(i, i + n));
  }
  return grams;
}

function wordSet(text: string): Set<string> {
  const set = new Set<string>();
  for (const { segment, isWordLike } of SEGMENTER.segment(text.toLowerCase())) {
    if (isWordLike && segment.length > 1) set.add(segment);
  }
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0;
  let intersect = 0;
  for (const item of a) if (b.has(item)) intersect++;
  const union = a.size + b.size - intersect;
  return union ? intersect / union : 0;
}

/** 计算与源稿的混合相似度（0~1），防“换皮洗稿” */
export function computeTextSimilarity(sourceText: string, targetText: string): number {
  const a = cleanSourceText(sourceText);
  const b = cleanSourceText(targetText);
  if (!a || !b) return 0;
  const wordSim = jaccard(wordSet(a), wordSet(b));
  const gramSim = jaccard(charNgrams(a, 3), charNgrams(b, 3));
  return Math.round((0.5 * wordSim + 0.5 * gramSim) * 100) / 100;
}

function countContentChars(text: string): number {
  return text.replace(/\s+/g, '').length;
}

function evaluateCrossPostGate(input: {
  sourceMarkdown: string;
  platform: CrossPostPlatform;
  title: string;
  content: string;
  privacyTerms: string[];
}): {
  wordCount: number;
  similarity: number;
  violations: string[];
  privacyAlerts: string[];
  passedGate: boolean;
  gateNotes: string[];
} {
  const spec = CROSS_POST_SPECS[input.platform];
  const full = `${input.title}\n${input.content}`;
  const wordCount = countContentChars(input.content);
  const similarity = computeTextSimilarity(input.sourceMarkdown, input.content);
  const violations = findBannedPhrases(full);
  const privacyAlerts = input.privacyTerms
    .filter((term) => full.includes(term))
    .map((term) => `改写稿包含保密词「${term}」`);

  const gateNotes: string[] = [];
  if (violations.length) gateNotes.push(`包含禁用词：${violations.join('、')}`);
  if (privacyAlerts.length) gateNotes.push(privacyAlerts.join('；'));
  if (similarity > spec.maxSimilarity) {
    gateNotes.push(`与知乎原稿相似度 ${(similarity * 100).toFixed(0)}% 偏高（目标 ≤ ${(spec.maxSimilarity * 100).toFixed(0)}%），建议进一步重构表达与顺序`);
  }
  if (wordCount > spec.maxChars) {
    gateNotes.push(`字数 ${wordCount} 偏长（${spec.label}建议 ≤ ${spec.maxChars} 字）`);
  }

  const passedGate = violations.length === 0 && privacyAlerts.length === 0 && similarity <= spec.maxSimilarity;
  return { wordCount, similarity, violations, privacyAlerts, passedGate, gateNotes };
}

function heuristicCrossPost(draft: FullDraft, platform: CrossPostPlatform, brief?: DraftBrief): {
  title: string;
  content: string;
  tags: string[];
} {
  const spec = CROSS_POST_SPECS[platform];
  const sections = draft.sections.map((s) => ({
    heading: s.heading,
    body: cleanSourceText(s.content),
  })).filter((s) => s.body);

  const thesis = brief?.thesis?.trim() || draft.title;
  const action = brief?.goalAction?.trim() || '如果你也在面对这个取舍，先按自己的边界对照一遍。';
  const corePoints = sections.map((s, idx) => `${idx + 1}. ${s.heading}：${s.body.slice(0, 72)}${s.body.length > 72 ? '…' : ''}`);
  const cleanTag = draft.title.replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 8) || '真实思考';

  if (platform === 'jike') {
    const first = sections[0]?.body.slice(0, 80) ?? thesis;
    const second = sections[1]?.body.slice(0, 70) ?? '';
    return {
      title: draft.title.slice(0, 24),
      content: [
        `聊「${draft.title}」，最关键的一条判断其实是：${thesis}`,
        first && first !== thesis ? `站在具体处境看，${first}` : '',
        second ? `另一面的代价也摆在台面上：${second}` : '',
        `你这边遇到过类似分歧吗？`,
      ].filter(Boolean).join('\n\n'),
      tags: [cleanTag, '思考笔记'],
    };
  }

  if (platform === 'xiaohongshu') {
    return {
      title: `${draft.title.slice(0, 14)}｜先看清边界再决定`,
      content: [
        `一句话先说结论：${thesis}`,
        '',
        ...corePoints.map((line) => `• ${line}`),
        '',
        `最后留一条自检：${action}`,
        '评论区说说你的选择，哪条最戳中你？',
      ].join('\n'),
      tags: [cleanTag, '真实复盘', '避坑指南', '思考分享'],
    };
  }

  // wechat
  return {
    title: `${draft.title}：别急着站队，先看清这几个前提`,
    content: [
      `很多时候我们在讨论「${draft.title}」，真正吵起来的不是结论，而是各自默认的前提不一样。`,
      '',
      ...sections.flatMap((s, idx) => [
        `### ${idx + 1}）${s.heading}`,
        `围绕这一点，值得把前提摊开来看：${s.body}`,
        '',
      ]),
      '### 写在最后',
      `结论只在对应边界内成立。${action}`,
    ].join('\n').trim(),
    tags: [cleanTag, '深度复盘', spec.label],
  };
}

export async function generateCrossPost(
  llm: TextGenClient | null,
  input: {
    draft: FullDraft;
    platform: CrossPostPlatform;
    styleCard?: StyleCard;
    hardRules?: string[];
  },
): Promise<CrossPostResult> {
  const { draft, platform, styleCard, hardRules = [] } = input;
  const spec = CROSS_POST_SPECS[platform];
  const brief = draft.brief;
  const privacyTerms = brief?.privacyTerms ?? [];

  let resultData: { title: string; content: string; tags: string[] } | null = null;
  let source: 'llm' | 'heuristic' = 'heuristic';

  if (llm) {
    const system = [
      `你要把一篇知乎草稿内容级真改写为「${spec.label}」版本。`,
      spec.brief,
      '铁律：',
      '1) 绝不新增源稿之外的事实、数字、人名、案例或虚构亲历；去掉正文里的 [cXX]/[uXX] 编号，用自然叙述交代来源。',
      '2) 重构开头、段落顺序和句式表达，不要复制粘贴源稿句子（与源稿文本相似度需低于 65%）。',
      `3) 严格遵守保密红线，绝不出现：${privacyTerms.length ? privacyTerms.join('、') : '（无特定保密词）'}。`,
      `4) 禁用词：${BANNED_PHRASES.join('、')}。`,
      hardRules.length ? `5) 作者长期写作偏好（必须遵守）：${hardRules.join('；')}。` : '',
      '只输出 JSON：{"title":"标题","content":"正文","tags":["标签"]}',
    ].filter(Boolean).join('\n');

    const basePayload = {
      platform: spec.label,
      wordRange: `${spec.minChars}-${spec.maxChars} 字`,
      sourceTitle: draft.title,
      sourceMarkdown: draft.markdown,
      brief,
      styleCard,
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const prompt = attempt === 0
          ? JSON.stringify(basePayload)
          : JSON.stringify({
              ...basePayload,
              retryFeedback: '上一版与源稿过于相似或包含禁用词/保密词。请彻底重构开头、拆分逻辑顺序并用更符合目标平台语感的原创新句表达。',
            });
        const text = await llm.complete({ system, prompt, temperature: attempt === 0 ? 0.45 : 0.6, maxTokens: 1600 });
        const parsed = crossPostSchema.parse(JSON.parse(stripFence(text)));
        resultData = {
          title: parsed.title,
          content: parsed.content.replace(/\[[cu]\d{2,}\]/gi, '').trim(),
          tags: parsed.tags.slice(0, spec.tagRange[1]),
        };
        source = 'llm';
        const gate = evaluateCrossPostGate({
          sourceMarkdown: draft.markdown,
          platform,
          title: resultData.title,
          content: resultData.content,
          privacyTerms,
        });
        if (gate.passedGate) break;
      } catch {
        break;
      }
    }
  }

  if (!resultData) {
    resultData = heuristicCrossPost(draft, platform, brief);
    source = 'heuristic';
  }

  const gate = evaluateCrossPostGate({
    sourceMarkdown: draft.markdown,
    platform,
    title: resultData.title,
    content: resultData.content,
    privacyTerms,
  });

  return {
    platform,
    platformLabel: spec.label,
    title: resultData.title,
    content: resultData.content,
    tags: resultData.tags,
    ...gate,
    source,
  };
}
