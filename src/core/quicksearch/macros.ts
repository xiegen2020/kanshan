import type {
  BasketItemDTO,
  QuickSearchResultDTO,
  SelectionMacroDTO,
  SelectionMacroRunResultDTO,
  SelectionMacroStepKind,
  ZhihuDigestDTO,
  ZhihuQuickHitDTO,
} from '../../shared/apiTypes.js';
import type { BasketStore } from './basketStore.js';
import { summarizeZhihuHits } from './digest.js';

export const BUILTIN_MACROS: SelectionMacroDTO[] = [
  {
    id: 'macro-silent-research', name: '静默调研囤料',
    description: '保存划词，并在后台补上知乎搜索结果。',
    steps: ['basket', 'zhihu_search'], silent: true, tag: '调研', builtIn: true,
  },
  {
    id: 'macro-deep-angle', name: '知乎快搜 + 共识缺口卡',
    description: '搜索知乎并提炼高赞观点、讨论盲区和反方追问。',
    steps: ['zhihu_search', 'zhihu_digest'], silent: false, builtIn: true,
  },
  {
    id: 'macro-memory-clip', name: '存记忆 + 囤进素材篮',
    description: '将划词写入共同记忆，并保留为草稿素材。',
    steps: ['memory', 'basket'], silent: true, tag: '灵感', builtIn: true,
  },
];

const VALID_STEPS = new Set<SelectionMacroStepKind>([
  'zhihu_search', 'local_search', 'basket', 'clip', 'memory', 'draft', 'chat', 'zhihu_digest',
]);

export function normalizeMacros(raw?: SelectionMacroDTO[]): SelectionMacroDTO[] {
  const builtInIds = new Set(BUILTIN_MACROS.map(({ id }) => id));
  const normalized = new Map<string, SelectionMacroDTO>();
  for (const candidate of Array.isArray(raw) ? raw : []) {
    if (typeof candidate?.id !== 'string' || typeof candidate.name !== 'string' || !Array.isArray(candidate.steps)) continue;
    const id = candidate.id.trim();
    const name = candidate.name.trim();
    const steps = candidate.steps.filter((step) => VALID_STEPS.has(step));
    if (!id || !name || !steps.length || normalized.has(id)) continue;

    const tag = typeof candidate.tag === 'string' ? candidate.tag.trim() : '';
    normalized.set(id, {
      id, name, steps, silent: candidate.silent === true,
      description: typeof candidate.description === 'string' ? candidate.description.trim() : '',
      ...(tag ? { tag } : {}),
      ...(builtInIds.has(id) ? { builtIn: true } : {}),
    });
  }
  for (const builtIn of BUILTIN_MACROS) {
    if (!normalized.has(builtIn.id)) normalized.set(builtIn.id, { ...builtIn, steps: [...builtIn.steps] });
  }
  return [...normalized.values()];
}

interface MacroContext {
  query: string;
  sourceApp: string;
  silent: boolean;
  searchResult?: QuickSearchResultDTO;
  basketItem?: BasketItemDTO;
  digest?: ZhihuDigestDTO;
}

type MaybePromise<T> = T | Promise<T>;
type BasketInput = Parameters<BasketStore['add']>[0];
type SnapshotPatch = Parameters<BasketStore['updateZhihu']>[1];

export interface SelectionMacroHandlers {
  zhihuSearch?(context: MacroContext): MaybePromise<QuickSearchResultDTO>;
  localSearch?(context: MacroContext): MaybePromise<QuickSearchResultDTO>;
  addToBasket?(input: BasketInput & MacroContext): MaybePromise<BasketItemDTO>;
  updateBasketZhihu?(id: number, patch: SnapshotPatch): MaybePromise<BasketItemDTO | null>;
  clip?(context: MacroContext): unknown;
  addMemory?(context: MacroContext): unknown;
  sendToDraft?(context: MacroContext): unknown;
  sendToChat?(context: MacroContext): unknown;
  summarizeZhihu?(input: MacroContext & { hits: ZhihuQuickHitDTO[] }): MaybePromise<ZhihuDigestDTO>;
}

function toSnapshot(zhihu?: QuickSearchResultDTO['zhihu']): SnapshotPatch {
  if (!zhihu || zhihu.source === 'offline') return { status: 'offline', snapshot: [] };
  return { status: 'ready', snapshot: zhihu.items };
}

export async function runSelectionMacro(input: {
  macro: SelectionMacroDTO;
  query: string;
  sourceApp?: string;
  handlers: SelectionMacroHandlers;
}): Promise<SelectionMacroRunResultDTO> {
  const { macro, handlers } = input;
  const query = input.query.trim();
  const sourceApp = input.sourceApp?.trim() || 'unknown';
  const executedSteps: SelectionMacroStepKind[] = [];
  const result = { macroId: macro.id, macroName: macro.name, query, executedSteps };
  if (!query) return { ...result, message: '没有读到选中的文字' };

  const context: MacroContext = { query, sourceApp, silent: macro.silent };
  const pendingBasketIds: number[] = [];
  let snapshot: SnapshotPatch | undefined;
  let zhihuSearchFailed = false;

  async function saveSnapshot(patch: SnapshotPatch) {
    snapshot = patch;
    if (!handlers.updateBasketZhihu) return;
    for (const id of pendingBasketIds) {
      const updated = await handlers.updateBasketZhihu(id, patch);
      if (id === context.basketItem?.id) context.basketItem = updated ?? undefined;
    }
    pendingBasketIds.length = 0;
  }

  const actions = {
    clip: handlers.clip,
    memory: handlers.addMemory,
    draft: handlers.sendToDraft,
    chat: handlers.sendToChat,
  };

  for (const step of macro.steps) {
    switch (step) {
      case 'zhihu_search': {
        if (!handlers.zhihuSearch) continue;
        let searchResult: QuickSearchResultDTO;
        try {
          searchResult = await handlers.zhihuSearch({ ...context });
        } catch {
          zhihuSearchFailed = true;
          await saveSnapshot(toSnapshot());
          continue;
        }
        context.searchResult = searchResult;
        await saveSnapshot(toSnapshot(searchResult.zhihu));
        break;
      }
      case 'local_search':
        if (!handlers.localSearch) continue;
        context.searchResult = await handlers.localSearch({ ...context });
        if (!snapshot && context.searchResult.zhihu.source !== 'offline') {
          await saveSnapshot(toSnapshot(context.searchResult.zhihu));
        }
        break;
      case 'basket': {
        if (!handlers.addToBasket) continue;
        const item = await handlers.addToBasket({
          ...context,
          ...(macro.tag ? { tags: [macro.tag] } : {}),
          zhihuStatus: snapshot?.status ?? 'pending',
          zhihuSnapshot: snapshot?.snapshot ?? [],
        });
        context.basketItem = item;
        if (item.zhihuStatus === 'pending') pendingBasketIds.push(item.id);
        break;
      }
      case 'zhihu_digest': {
        const digestInput = { ...context, hits: snapshot?.snapshot ?? [] };
        context.digest = await (handlers.summarizeZhihu
          ? handlers.summarizeZhihu(digestInput)
          : summarizeZhihuHits(digestInput));
        break;
      }
      case 'clip':
      case 'memory':
      case 'draft':
      case 'chat': {
        const handler = actions[step];
        if (!handler) continue;
        await handler({ ...context });
        break;
      }
      default:
        continue;
    }
    executedSteps.push(step);
  }

  const { searchResult, basketItem, digest } = context;
  const message = zhihuSearchFailed || snapshot?.status === 'offline'
    ? '知乎搜索暂不可用。'
    : executedSteps.length ? `刘看山已执行「${macro.name}」。` : '没有可执行的连招步骤。';
  return { ...result, searchResult, basketItem, digest, message };
}
