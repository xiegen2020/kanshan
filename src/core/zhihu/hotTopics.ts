import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { HotTopicSummaryDTO } from '../../shared/apiTypes.js';
import type { TextGenClient } from '../persona.js';
import { hotTopics } from '../tools/hotTopics.js';
import { createZhihuCli, type ZhihuCli, type ZhihuHotItem, type ZhihuSearchItem } from './cli.js';
import { sanitizeZhihuText } from './textClean.js';

export interface HotTopicCard {
  title: string;
  url?: string;
  summary?: string;
  why: string;
  consensus: string;
  gap: string;
  angles: string[];
  source: 'live' | 'demo';
  searchRefs: Array<{ title: string; author: string; url: string; votes: number; excerpt?: string; topComments?: string[] }>;
}

function normalizeKeywords(keywords: string[] = []): string[] {
  return keywords.map((keyword) => keyword.trim().toLowerCase()).filter(Boolean);
}

function matchesKeywords(title: string, summary: string, keywords: string[]): boolean {
  const text = (title + '\n' + summary).toLowerCase();
  return keywords.some((keyword) => text.includes(keyword));
}

const synthesisSchema = z.object({
  why: z.string().trim().min(1),
  consensus: z.string().trim().min(1),
  gap: z.string().trim().min(1),
  angles: z.array(z.string().trim().min(1)).min(1).max(3),
});

function heuristics(topic: ZhihuHotItem, answers: ZhihuSearchItem[]): z.infer<typeof synthesisSchema> {
  const topAnswer = answers.find((answer) => answer.ContentText.trim());
  const excerpt = topAnswer
    ? sanitizeZhihuText(topAnswer.ContentText, { stripHtml: true }).replace(/\s+/g, ' ').slice(0, 100)
    : '';
  return {
    why: topic.Summary || '这条话题已上知乎热榜，热度成因暂不明确。',
    consensus: excerpt
      ? '当前高赞结果里，' + (topAnswer?.AuthorName || '有位作者') + '提到「' + excerpt + '」。是否有共识还需要更多回答。'
      : '现有搜索结果不足以判断有哪些共同观点。',
    gap: topAnswer
      ? '可接着「' + topAnswer.Title + '」追问：它的判断在哪些条件下成立？搜索摘要不足以确认全文的讨论范围。'
      : '可先找一段和「' + topic.Title + '」直接相关的经历，看看话题里的判断在什么条件下成立。',
    angles: ['写一次自己的实际经历，交代当时的条件', '找一个反例，看高赞观点在哪些情况下不成立', '从受影响的另一方出发，写清双方各自的取舍'],
  };
}

async function synthesize(llm: TextGenClient, topic: ZhihuHotItem, answers: ZhihuSearchItem[]) {
  const text = await llm.complete({
    system: '你为知乎创作者做热榜选题卡。只根据热榜和搜索样本归纳，区分一个人的观点和共识。缺少证据时直说。只输出 JSON。',
    prompt: '输出 {"why":"为什么值得关注","consensus":"高赞结果里的共同观点","gap":"样本中尚未充分讨论的具体问题","angles":["三个不同的可写角度"]}。\n'
      + JSON.stringify({
        topic,
        answers: answers.map(({ Title, ContentText, AuthorName, VoteUpCount, CommentInfoList }) => ({
          Title, ContentText: ContentText.slice(0, 1800), AuthorName, VoteUpCount,
          comments: CommentInfoList.slice(0, 3).map(({ Content }) => Content.slice(0, 200)),
        })),
      }),
    temperature: 0.2,
    maxTokens: 650,
  });
  return synthesisSchema.parse(JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')));
}

export async function fetchHotTopicCard(
  deps: { cli?: ZhihuCli; llm?: TextGenClient; fallbackPath?: string },
  opts: { keywords?: string[]; preferDemo?: boolean } = {},
): Promise<HotTopicCard> {
  async function demo(): Promise<HotTopicCard> {
    return { ...await hotTopics(deps.fallbackPath), source: 'demo', searchRefs: [] };
  }

  if (opts.preferDemo) return demo();
  const cli = deps.cli ?? createZhihuCli();
  const keywords = normalizeKeywords(opts.keywords);

  let topic: ZhihuHotItem;
  let answers: ZhihuSearchItem[];
  try {
    const topics = await cli.hot(20);
    if (!topics.length) return demo();
    topic = topics.find((item) =>
      matchesKeywords(item.Title, item.Summary, keywords),
    ) ?? topics[0];
    answers = (await cli.searchZhihu(topic.Title.slice(0, 24), 5))
      .slice().sort((a, b) => b.VoteUpCount - a.VoteUpCount);
  } catch {
    return demo();
  }

  const synthesis = deps.llm
    ? await synthesize(deps.llm, topic, answers).catch(() => heuristics(topic, answers))
    : heuristics(topic, answers);
  return {
    title: topic.Title,
    url: topic.Url || undefined,
    summary: topic.Summary || undefined,
    ...synthesis,
    source: 'live',
    searchRefs: answers.map((answer) => ({
      title: answer.Title,
      author: answer.AuthorName,
      url: answer.Url,
      votes: answer.VoteUpCount,
      excerpt: sanitizeZhihuText(answer.ContentText, { stripHtml: true }).replace(/\s+/g, ' ').slice(0, 700),
      topComments: answer.CommentInfoList.slice(0, 3).map(({ Content }) => Content.slice(0, 220)),
    })),
  };
}

export async function fetchHotTopicList(
  deps: { cli?: ZhihuCli; fallbackPath?: string },
  opts: { keywords?: string[]; limit?: number; preferDemo?: boolean } = {},
): Promise<HotTopicSummaryDTO[]> {
  const limit = Math.max(0, Math.trunc(opts.limit ?? 10));
  const keywords = normalizeKeywords(opts.keywords);
  let list: HotTopicSummaryDTO[] = [];

  if (!opts.preferDemo) {
    try {
      const topics = await (deps.cli ?? createZhihuCli()).hot(Math.max(limit, 15));
      list = topics.map(({ Title, Url, Summary }) => ({
        title: Title,
        url: Url,
        summary: Summary,
        source: 'live',
      }));
    } catch {
      // 热榜不可用时继续读取演示数据。
    }
  }

  if (!list.length) {
    const raw = await readFile(deps.fallbackPath ?? join(process.cwd(), 'fixtures', 'hot.json'), 'utf8');
    const topics = JSON.parse(raw) as Array<{ title: string; url?: string; summary?: string; why?: string }>;
    list = topics.map(({ title, url, summary, why }) => ({
      title,
      url: url ?? '',
      summary: summary ?? why ?? '',
      source: 'demo',
    }));
  }

  if (keywords.length) {
    const matches: HotTopicSummaryDTO[] = [];
    const rest: HotTopicSummaryDTO[] = [];
    for (const topic of list) {
      (matchesKeywords(topic.title, topic.summary, keywords) ? matches : rest).push(topic);
    }
    list = [...matches, ...rest];
  }
  return list.slice(0, limit);
}
