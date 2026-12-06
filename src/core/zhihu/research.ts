import type {
  BasketItemDTO, DraftResearchInputDTO, DraftResearchResultDTO, DraftResearchSource, ZhihuQuickHitDTO,
} from '../../shared/apiTypes.js';
import type { TextGenClient } from '../persona.js';
import type { ZhihuCli } from './cli.js';
import type { SqliteMemoryStore } from '../memory/sqliteStore.js';
import { basketItemsToDraftComments, type BasketStore } from '../quicksearch/basketStore.js';
import type { SelectionStore } from '../quicksearch/store.js';
import type { LocalVaultIndex } from '../quicksearch/localVault.js';
import { searchLocalCorpus } from '../quicksearch/engine.js';
import { summarizeZhihuHits } from '../quicksearch/digest.js';
import { analyzeMaterials, buildDynamicQuestions, curateDraftMaterials, recommendFramework } from './draftPipeline.js';

export interface DraftResearchDeps {
  zhihuCli: Pick<ZhihuCli, 'searchZhihu' | 'answerZhida'>;
  sqlite: Pick<SqliteMemoryStore, 'search' | 'listDrafts' | 'listDiary'>;
  selectionStore: Pick<SelectionStore, 'search'>;
  basketStore?: Pick<BasketStore, 'list'>;
  vault?: Pick<LocalVaultIndex, 'search'> | null;
  llm?: TextGenClient | null;
  demoMode?: boolean;
}

type MaterialInput = Parameters<typeof curateDraftMaterials>[0][number];
type SearchItem = Awaited<ReturnType<ZhihuCli['searchZhihu']>>[number];

function buildDemoResearchHits(query: string): ZhihuQuickHitDTO[] {
  return [
    {
      title: `${query}：先明确采用它的条件`,
      author: '示例作者甲',
      contentType: 'answer',
      contentId: `demo:${query}:conditions`,
      excerpt: `我支持在条件明确时尝试${query}。先写下想解决的问题，再用小范围尝试判断做法是否值得扩大。`,
      url: '',
      votes: 0,
      comments: 1,
      topComments: ['先和参与者约定停止试验的条件，再开始做。'],
    },
    {
      title: `${query}：容易忽略的成本`,
      author: '示例作者乙',
      contentType: 'answer',
      contentId: `demo:${query}:costs`,
      excerpt: `我反对把${query}当成通用做法。不同人的起点和能承担的成本有差异，短期顺利也不能替代对后续代价的判断。`,
      url: '',
      votes: 0,
      comments: 1,
      topComments: ['别忽略执行过程中需要额外协调的事情。'],
    },
  ];
}

function quickHit(item: SearchItem): ZhihuQuickHitDTO {
  return {
    title: item.Title,
    author: item.AuthorName,
    contentType: item.ContentType,
    contentId: String(item.ContentID),
    excerpt: item.ContentText.trim().slice(0, 700),
    url: item.Url,
    votes: item.VoteUpCount,
    comments: item.CommentCount,
    topComments: (item.CommentInfoList ?? []).map((comment) => comment.Content),
  };
}

function matchBasketItems(query: string, items: BasketItemDTO[]): BasketItemDTO[] {
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  const words = [...segmenter.segment(query.toLowerCase())]
    .filter(({ isWordLike, segment }) => isWordLike && segment.length > 1)
    .map(({ segment }) => segment);
  const sorted = [...items].sort((a, b) => b.createdAt - a.createdAt);
  const matches = sorted.filter((item) => {
    const text = [item.query, item.note, ...item.tags].join(' ').toLowerCase();
    return text.includes(query.toLowerCase()) || words.some((word) => text.includes(word));
  });
  return matches.length ? matches : sorted.slice(0, 2);
}

export async function researchTopicForDraft(deps: DraftResearchDeps, input: DraftResearchInputDTO): Promise<DraftResearchResultDTO> {
  const thesis = input.thesis?.trim() || undefined;
  const query = (input.topic?.trim() || thesis || '').slice(0, 48);
  if (!query) throw new Error('请先输入选题关键词或你的观点');
  const sources = new Set<DraftResearchSource>(input.sources ?? ['zhihu', 'zhida', 'local', 'basket']);
  let hits: ZhihuQuickHitDTO[] = [];
  let hotComments: MaterialInput[] = [];
  const collect: Record<DraftResearchSource, () => Promise<MaterialInput[]>> = {
    zhihu: async () => {
      hits = deps.demoMode ? buildDemoResearchHits(query) : (await deps.zhihuCli.searchZhihu(query, 6)).map(quickHit);
      hotComments = hits.flatMap((hit) => hit.topComments.map((text, index) => ({
        id: `zhihu:${hit.contentType}:${hit.contentId}:comment:${index}`,
        author: '知乎热评',
        title: hit.title,
        url: hit.url,
        text,
        sourceKind: 'zhihu_search',
      })));
      return hits.map((hit) => ({
        id: `zhihu:${hit.contentType}:${hit.contentId}`,
        author: hit.author,
        title: hit.title,
        url: hit.url,
        text: hit.excerpt,
        likes: hit.votes,
        sourceKind: 'zhihu_search',
      }));
    },
    zhida: async () => {
      if (deps.demoMode || !deps.zhihuCli.answerZhida) return [];
      const { answer } = await deps.zhihuCli.answerZhida(query);
      return [{ id: `zhida:${query}`, author: '知乎直答', title: query, text: answer, sourceKind: 'zhihu_answer' }];
    },
    local: async () => {
      const { items } = await searchLocalCorpus(query, {
        sqlite: deps.sqlite, selectionStore: deps.selectionStore, vault: deps.vault,
      });
      return items.filter(({ source }) => source === 'vault' || source === 'memory' || source === 'clip')
        .slice(0, 4).map((item) => ({
          id: `local:${item.source}:${item.id}`,
          author: '本地资料',
          title: item.title,
          text: item.snippet,
          ts: item.ts,
          sourceKind: 'local_note',
        }));
    },
    basket: async () => {
      if (!deps.basketStore) return [];
      const items = matchBasketItems(query, await deps.basketStore.list());
      return basketItemsToDraftComments(items).map((item) => ({ ...item, sourceKind: 'basket' }));
    },
  };
  const activeSources = [...sources];
  const settled = await Promise.allSettled(activeSources.map((source) => collect[source]()));
  const warnings: string[] = [];
  const collected = settled.flatMap((result, index) => {
    if (result.status === 'fulfilled') return result.value;
    const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
    warnings.push(`${activeSources[index]}：${message}`);
    return [];
  });
  const limit = Math.max(0, Math.min(12, input.maxItems ?? 12));
  const materials = curateDraftMaterials([...collected, ...hotComments], input.existingMaterials).slice(0, limit);
  const existingIds = new Set(input.existingMaterials?.map(({ id }) => id));
  const addedCount = materials.filter(({ id }) => !existingIds.has(id)).length;
  const sourceCounts: DraftResearchResultDTO['sourceCounts'] = { zhihu: 0, zhida: 0, local: 0, basket: 0 };
  const sourceByKind = { zhihu_search: 'zhihu', zhihu_answer: 'zhida', local_note: 'local', basket: 'basket' } as const;
  for (const { sourceKind } of materials) {
    if (sourceKind && sourceKind in sourceByKind) sourceCounts[sourceByKind[sourceKind as keyof typeof sourceByKind]]++;
  }
  const llm = deps.llm ?? null;
  const digest = hits.length ? await summarizeZhihuHits({ query, hits, llm }) : undefined;
  const analysis = await analyzeMaterials(llm, materials);
  const recommendedFramework = thesis ? recommendFramework({ title: query, conflicts: analysis.conflicts }) : analysis.recommendedFramework;
  const dynamicQuestions = buildDynamicQuestions({ title: query, thesis, conflicts: analysis.conflicts, materials, digest });
  return { query, thesis, materials, addedCount, sourceCounts, digest, ...analysis, recommendedFramework, dynamicQuestions, warnings };
}
