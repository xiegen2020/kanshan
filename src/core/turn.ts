import type { ArkClient, ChatMessage } from './net/ark.js';
import { ArkError } from './net/ark.js';
import type { MemoryStore } from './memory/store.js';
import type { ToolPool } from './tools/pool.js';
import { PERSONA } from './persona.js';
import { evaluateCrisisGuard, type CrisisHelpline } from './safety/crisisGuard.js';

export { PERSONA };

export type Source = 'text' | 'voice' | 'asr';

export interface UserTurn {
  source: Source;
  text: string;
  images?: string[];
}

export interface ToolCallTrace {
  name: string;
  args: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface TurnResult {
  reply: string;
  toolCalls: ToolCallTrace[];
  usedMemoryIds: string[];
  offline?: boolean;
  crisis?: boolean;
  helplines?: CrisisHelpline[];
}

export type ProgressEvent =
  | { type: 'model_wait' }
  | { type: 'tool_start'; name: string }
  | { type: 'tool_end'; name: string; ok: boolean };

export interface TurnMemoryAdapter {
  search(query: string, k?: number): Array<{ id: string; text: string }>;
  mute(id: string, topicHint?: string): void;
  add(input: { kind: 'event' | 'promise' | 'pref' | 'note'; text: string }): void;
}

export interface DialogueTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface TurnDeps {
  ark: ArkClient;
  pool: ToolPool;
  memory: MemoryStore | TurnMemoryAdapter;
  /** 近期多轮对话滑窗（文本 / ASR / 实时语音同源，避免跨轮失忆） */
  history?: DialogueTurn[];
  /** 常驻核心记忆（置顶 / 高重要度事实与偏好，单独注入避免被「别提了」误伤） */
  coreMemories?: Array<{ id: string; text: string }>;
  extraSystemPrompt?: string;
  getExtraSystemPrompt?: () => string;
  maxToolRounds?: number;
  onProgress?: (e: ProgressEvent) => void;
  /** 可选异步钩子（如 P1/P2 LLM 长期记忆抽取，不阻塞回复） */
  onAfterTurn?: (turn: UserTurn, reply: string) => void;
}

const PROMISE_RE = /答应|约定|这周|明天|下周|别忘了|记得帮我/;
const EVENT_RE = /我妈|我爸|老板|辞职|公司|吵架|摔了|分手|考试|那次|那天|当时|委屈|失眠|加班|面试|搬家|升职/;
const MUTE_RE = /别再提|别提了|以后别提|别再说了|不要提/;

export function buildSystem(
  recalled: { text: string }[],
  extra?: string,
  coreMemories: { text: string }[] = [],
): string {
  const parts = [PERSONA];
  if (extra?.trim()) {
    parts.push(`当前已加载技能说明：\n${extra.trim()}`);
  }
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const item of [...recalled, ...coreMemories]) {
    if (!item.text || seen.has(item.text)) continue;
    seen.add(item.text);
    merged.push(`- ${item.text}`);
  }
  if (merged.length) {
    parts.push(`你记得（只在自然相关时提起，绝不机械复述全部）：\n${merged.join('\n')}`);
  }
  return parts.join('\n\n');
}

function isTransportError(e: unknown): boolean {
  if (e instanceof ArkError) return e.status === undefined || e.status >= 500;
  return /network|fetch|timeout|abort|ECONN|ENOTFOUND/i.test(String(e));
}

/** 规格 §4 第 5 步：只有触发记忆规则才落库，别把每句寒暄都灌进检索池 */
export function shouldRemember(text: string): 'promise' | 'event' | null {
  if (PROMISE_RE.test(text)) return 'promise';
  if (EVENT_RE.test(text) || text.length >= 20) return 'event';
  return null;
}

/** 回灌给模型时必须用 OpenAI 协议格式，否则真实方舟第二轮 400（只有 fake 能跑） */
function toProtocolToolCalls(calls: { id: string; name: string; args: string }[]) {
  return calls.map((c) => ({
    id: c.id,
    type: 'function',
    function: { name: c.name, arguments: c.args || '{}' },
  }));
}

export async function handleTurn(turn: UserTurn, deps: TurnDeps): Promise<TurnResult> {
  const { ark, pool, memory, onProgress, extraSystemPrompt, onAfterTurn } = deps;
  const maxRounds = deps.maxToolRounds ?? 5;

  // 危机安全护栏：命中高危自伤/轻生表达时本地前置拦截，不调模型、不入记忆、不走工具
  const crisis = evaluateCrisisGuard(turn.text);
  if (crisis.triggered) {
    return {
      reply: crisis.reply,
      toolCalls: [],
      usedMemoryIds: [],
      crisis: true,
      helplines: [...crisis.helplines],
    };
  }

  const recalled = memory.search(turn.text, 5);
  const usedMemoryIds = recalled.map((r) => String(r.id));

  // 闭嘴的权力：说"别提了"就把它刚才提过的那几条标记为 muted/boundary，之后检索硬过滤
  if (MUTE_RE.test(turn.text)) {
    const cleanedTopic = turn.text
      .replace(MUTE_RE, '')
      .replace(/[，。！？\s的这那事儿]+/g, '')
      .replace(/[了啦吧呀啊嘛]+$/g, '')
      .trim();
    if (usedMemoryIds.length) {
      for (const id of usedMemoryIds) (memory as TurnMemoryAdapter).mute(id, cleanedTopic || undefined);
    } else if (cleanedTopic) {
      (memory as TurnMemoryAdapter).mute('', cleanedTopic);
    }
    return { reply: '刘看山不提了。', toolCalls: [], usedMemoryIds };
  }

  const userMsg: ChatMessage & { images?: string[] } = {
    role: 'user',
    content: turn.text,
    ...(turn.images?.length ? { images: turn.images } : {}),
  };

  const historyMsgs: ChatMessage[] = (deps.history ?? [])
    .filter((m) => m.content.trim().length > 0)
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content }));

  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystem(recalled, extraSystemPrompt, deps.coreMemories) },
    ...historyMsgs,
    userMsg,
  ];

  const traces: ToolCallTrace[] = [];
  let reply = '';

  try {
    for (let round = 0; round < maxRounds; round++) {
      onProgress?.({ type: 'model_wait' });
      if (deps.getExtraSystemPrompt) {
        messages[0] = { role: 'system', content: buildSystem(recalled, deps.getExtraSystemPrompt(), deps.coreMemories) };
      }
      const res = await ark.chat({ messages, tools: pool.active() });

      if (!res.toolCalls.length) {
        reply = res.content;
        break;
      }

      messages.push({
        role: 'assistant',
        content: res.content,
        tool_calls: toProtocolToolCalls(res.toolCalls),
      } as ChatMessage);

      for (const call of res.toolCalls) {
        onProgress?.({ type: 'tool_start', name: call.name });
        let args: unknown = {};
        let parseError: string | undefined;
        try {
          args = call.args ? JSON.parse(call.args) : {};
        } catch {
          parseError = `bad json args: ${call.args}`;
        }

        if (parseError) {
          traces.push({ name: call.name, args: call.args, ok: false, error: parseError });
          onProgress?.({ type: 'tool_end', name: call.name, ok: false });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ error: parseError }),
          } as ChatMessage);
          continue;
        }

        try {
          const result = await pool.invoke(call.name, args);
          traces.push({ name: call.name, args: call.args, ok: true, result });
          onProgress?.({ type: 'tool_end', name: call.name, ok: true });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(result ?? null),
          } as ChatMessage);
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          traces.push({ name: call.name, args: call.args, ok: false, error });
          onProgress?.({ type: 'tool_end', name: call.name, ok: false });
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error }) } as ChatMessage);
        }
      }
    }

    if (!reply) {
      const lastOk = [...traces].reverse().find((t) => t.ok);
      reply = lastOk ? '刘看山查到了，先说到这儿。' : '刘看山没查到，等下再试。';
    }
  } catch (e) {
    // 只有"传输层挂了"才降级；编程错误照常抛，别被一句"网络不通"掩盖
    if (!isTransportError(e)) throw e;
    return { reply: '网络不通，先说这个。', toolCalls: traces, usedMemoryIds, offline: true };
  }

  const kind = shouldRemember(turn.text);
  if (kind) memory.add({ kind, text: turn.text.slice(0, 120) });

  try {
    onAfterTurn?.(turn, reply);
  } catch {
    // 异步抽取钩子失败不影响主回复
  }

  return { reply, toolCalls: traces, usedMemoryIds };
}
