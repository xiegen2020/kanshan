import type { TextGenClient } from '../persona.js';
import type { SqliteMemoryStore, MemoryKind } from './sqliteStore.js';

export interface ExtractedMemory {
  kind: MemoryKind;
  subject: string;
  content: string;
  importance: number;
  confidence: number;
  happenedAt?: string | null;
  supersedes?: number | null;
}

const P1_SYSTEM = `# 角色
你是长期记忆抽取器。输入是用户与「桌宠角色」的一段对话，以及该用户已有的记忆摘要。
你的任务是抽取值得长期保留的记忆条目。

# 记忆类型（kind 只能取以下之一）
- fact 关于用户的稳定事实：身份、年龄、住址、工作/学校、健康状况、家人、宠物、长期喜好
- event 双方共同经历过的事：发生过的、有时间点的（“上周三一起去看了海”）
- promise 用户许下的承诺，或用户明确要求你记住的约定 / 待办 / 纪念日
- boundary 「别提这个」：用户明确表示不想被提起、不想被追问、不想被当成话题的内容
- preference 用户的交互偏好：称呼、语气、回复长度、称呼禁忌、害怕的东西

# 抽取规则
1. 只抽 role=user 明确说出的内容。不要抽角色的回复，不要替用户总结情绪，不要写“用户似乎很难过”。
2. 每条必须自包含：禁止出现“这个/那件事/他/她/上面说的/之前那个”。主语写全（用户 / 用户的母亲 / 用户养的猫“豆豆”）。
3. 只记录明确陈述，不推断、不引申、不合并两件事。“今天有点累”不抽。“我确诊了甲减，每天吃优甲乐”抽一条 fact。
4. boundary 优先级最高。遇到“别记 / 别问 / 不要再提 / 这事翻篇了 / 我不想聊这个 / 别拿这个开玩笑”，必须抽一条 boundary。
   importance=5，content 写清不要主动提起的事情和边界范围，subject 只写话题关键词（如“离婚”“体重”“前任”）。
5. 时间归一化：把“上周三”“前天”“去年冬天”换算成绝对日期，基准是 conversation_date。
6. 一条只讲一件事。同一件事不要拆成多条。
7. 与已有记忆语义重复的不输出。与已有记忆冲突的照常输出，并在 supersedes 填旧条目 id。
8. 宁缺勿滥。没有值得记的内容就输出 []。一次最多 6 条。

# importance（1–5 整数，按后果打分）
5 身份 / 健康 / 重大关系 / 承诺 / 屏蔽项
4 稳定偏好、长期计划、重要他人、纪念日
3 一般事实、值得回味的共同经历
2 短期状态、一次性小事
1 琐碎（一般不要输出）

# confidence（0.0–1.0）
用户明确陈述 ≥ 0.9。需要结合上下文才能确定 ≤ 0.7。任何推断 ≤ 0.5。

# 输出格式
只输出一个 JSON 数组，不要 markdown 代码块，不要任何解释文字。每个元素字段固定为：
{
  "kind": "fact|event|promise|boundary|preference",
  "subject": "主语或话题关键词，不超过 12 字",
  "content": "自包含的一句中文陈述，不超过 60 字",
  "importance": 1,
  "confidence": 0.0,
  "happened_at": "YYYY-MM-DD 或 null",
  "supersedes": null
}

# 示例
用户：我养了只猫叫豆豆，三岁了
角色：豆豆好可爱！
用户：对了，以后别问我体重的事，我不太想聊
角色：好，不问了。
输出：
[
  {"kind":"fact","subject":"宠物","content":"用户养了一只三岁的猫，名叫豆豆","importance":3,"confidence":0.95,"happened_at":null,"supersedes":null},
  {"kind":"boundary","subject":"体重","content":"不要主动提起或追问用户的体重，用户不想聊这个话题","importance":5,"confidence":0.95,"happened_at":null,"supersedes":null}
]

用户：今天地铁好挤
角色：辛苦啦
输出：[]`;

const P2_SYSTEM = `判断每条「新记忆」相对「已有记忆」该执行什么操作，只输出 JSON：
{"ops":[{"event":"ADD|UPDATE|DELETE|NOOP","id":"已有记忆id（UPDATE/DELETE 必填）","text":"合并后的新文本（ADD/UPDATE 必填）"}]}
规则：
- 语义重复 → NOOP
- 信息更完整/更准确 → UPDATE（保留旧信息中有价值的部分）
- 直接矛盾 → DELETE 旧条目，另起一条 ADD（保留历史）
- 只是“也不错”“好像”这类模糊语气 → ADD，不覆盖`;

const MEMORY_KINDS = new Set<unknown>(['fact', 'event', 'promise', 'boundary', 'preference']);
const TRIGGERS = /记住|别忘了|我答应|别提|不要提|以后别|我叫|我住|答应|约定|这周|明天|下周/;

export function shouldTriggerExtract(text: string, turnsSinceLastExtract = 0): boolean {
  return turnsSinceLastExtract >= 6 || TRIGGERS.test(text);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(raw: string): unknown {
  const text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return JSON.parse(fenced?.[1] ?? text);
}

function memoryId(value: unknown): number | null {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseMemory(value: unknown): ExtractedMemory {
  if (!isObject(value)) throw new TypeError('Expected a memory object');
  const { kind, subject, content, importance, confidence, happened_at: happenedAt = null, supersedes = null } = value;
  if (!MEMORY_KINDS.has(kind) || typeof subject !== 'string' || !subject.trim()
    || typeof content !== 'string' || !content.trim()
    || typeof importance !== 'number' || !Number.isInteger(importance) || importance < 1 || importance > 5
    || typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1
    || (happenedAt !== null && (typeof happenedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(happenedAt)))
    || (supersedes !== null && memoryId(supersedes) === null)) {
    throw new TypeError('Invalid memory fields');
  }
  return {
    kind: kind as MemoryKind, subject: subject.trim(), content: content.trim(), importance, confidence,
    happenedAt, supersedes: memoryId(supersedes),
  };
}

function localDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

export async function extractMemoriesP1(
  client: TextGenClient,
  { userText, existingSummary = '', date = localDate() }: { userText: string; existingSummary?: string; date?: string },
): Promise<ExtractedMemory[]> {
  const prompt = JSON.stringify({ conversation_date: date, existing_memories: existingSummary, conversation: [{ role: 'user', content: userText }] });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const decoded = parseJson(await client.complete({ system: P1_SYSTEM, prompt, temperature: 0 }));
      const items = isObject(decoded) ? decoded.memories : decoded;
      if (!Array.isArray(items)) throw new TypeError('Expected a memory array');
      return items.slice(0, 6).map(parseMemory);
    } catch {
      // A failed extraction must never interrupt the conversation.
    }
  }
  return [];
}

type ReconcileOp = { event: 'ADD'; text: string } | { event: 'UPDATE'; id: number; text: string }
  | { event: 'DELETE'; id: number } | { event: 'NOOP' };

function parseOps(raw: string, candidates: Set<number>): ReconcileOp[] {
  const decoded = parseJson(raw);
  if (!isObject(decoded) || !Array.isArray(decoded.ops)) throw new TypeError('Expected an ops array');

  const targets = new Set<number>();
  return decoded.ops.map((value: unknown) => {
    if (!isObject(value)) throw new TypeError('Expected an operation object');
    const { event, text } = value;
    if (event === 'NOOP') return { event };
    if (event === 'ADD' && typeof text === 'string' && text.trim()) return { event, text: text.trim() };
    const id = memoryId(value.id);
    if (id === null || !candidates.has(id) || targets.has(id)) throw new TypeError('Invalid operation target');
    targets.add(id);
    if (event === 'DELETE') return { event, id };
    if (event === 'UPDATE' && typeof text === 'string' && text.trim()) return { event, id, text: text.trim() };
    throw new TypeError('Invalid memory operation');
  });
}

export async function reconcileAndStore(
  client: TextGenClient,
  store: SqliteMemoryStore,
  extracted: ExtractedMemory[],
): Promise<{ added: number; updated: number; deleted: number; skipped: number }> {
  const result = { added: 0, updated: 0, deleted: 0, skipped: 0 };

  function add(item: ExtractedMemory): void {
    const existing = store.list({ kind: item.kind }).find(({ subject, content }) => subject === item.subject && content === item.content);
    const stored = store.add(item);
    if (stored.id === existing?.id) result.skipped++;
    else result.added++;
  }

  for (const item of extracted) {
    if (item.kind === 'boundary') {
      store.muteTopic(item.subject, item.content);
      result.added++;
      continue;
    }

    const similar = store.search(item.content, { limit: 5 });
    if (similar.length === 0) {
      add(item);
      continue;
    }

    const existing = similar.map(({ id, kind, subject, content }) => ({ id, kind, subject, content }));
    const prompt = JSON.stringify({ new_memory: item, existing_memories: existing });
    let ops: ReconcileOp[];
    try {
      const raw = await client.complete({ system: P2_SYSTEM, prompt, temperature: 0 });
      ops = parseOps(raw, new Set(similar.map(({ id }) => id)));
    } catch {
      add(item);
      continue;
    }

    if (ops.length === 0) result.skipped++;
    for (const op of ops) {
      if (op.event === 'ADD') {
        add({ ...item, content: op.text });
      } else if (op.event === 'NOOP') {
        result.skipped++;
      } else {
        // The model call yields control. A concurrent edit may have changed the suggested target.
        const active = store.list();
        const current = active.find(({ id }) => id === op.id);
        const original = similar.find(({ id }) => id === op.id);
        if (!current || current.content !== original?.content || current.subject !== original.subject) {
          result.skipped++;
        } else if (op.event === 'DELETE') {
          store.update(op.id, { status: 'superseded' });
          result.deleted++;
        } else if (active.some(({ kind, subject, content }) => kind === current.kind && subject === current.subject && content === op.text)) {
          result.skipped++;
        } else {
          store.update(op.id, { content: op.text });
          result.updated++;
        }
      }
    }
  }
  return result;
}
