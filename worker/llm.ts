import { PERSONA } from '../src/core/persona.js';
import { evaluateCrisisGuard } from '../src/core/safety/crisisGuard.js';
import {
  DEMO_COMMENT_CARDS,
  DEMO_HOT_TOPICS,
  buildDemoZhidaAnswer,
  getDemoStockQuotes,
  pickDemoHotTopic,
  searchDemoZhihu,
} from '../src/core/offline/demoCatalog.js';
import type { MemoryKind, ToolCallTraceDTO } from '../src/shared/apiTypes.js';
import type { CloudDraftOp, CloudMemoryOp, CloudTurnContext, CloudTurnResult, WorkerEnv } from './types.js';

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }>;
  error?: { message?: string };
}

const DEFAULT_MODEL = 'doubao-seed-2-0-lite-260428';
const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';

const CLOUD_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'zhihu_search',
      description: '在知乎站内搜索高赞讨论、回答与多元观点，返回标题、作者、赞同数与核心摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词或问题' },
          count: { type: 'number', description: '返回条数（1-5）' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'hot_topics',
      description: '获取今日知乎热榜选题，包含讨论共识、尚未写透的反方缺口和三个写作切入角度。',
      parameters: {
        type: 'object',
        properties: {
          keywords: {
            type: 'array',
            items: { type: 'string' },
            description: '可选关键词过滤',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_comments',
      description: '读取用户最近收到的知乎读者长评论（报人不报数，如王小明 [c3]、在深圳改方案的林深 [c6] 等）。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '读取条数（1-4）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'zhihu_answer',
      description: '调用知乎直答，对复杂问题做分视角结构化整理。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要向知乎直答提出的问题' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_draft',
      description: '把通话或对话里刚刚确认的观点、细节和原文引用（如 [c3]）实时写入草稿台。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '草稿标题（可选）' },
          note: { type: 'string', description: '要补记到草稿里的核心内容' },
          citation: { type: 'string', description: '引用锚点，如 c3 / c6' },
        },
        required: ['note'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stock_snapshot',
      description: '读取用户当前的模拟持仓、涨跌幅与盘前止损纪律，用于情绪降温与纪律核对（绝不荐股）。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description: '把用户提到的重要事实、约定提醒（promise）或明确不想再聊的闭嘴边界（boundary）记到纸条墙。',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['fact', 'event', 'promise', 'boundary', 'preference'],
            description: '记忆类型；用户说"别提/不想聊/忘掉"时必须用 boundary',
          },
          subject: { type: 'string', description: '简短主题（2-12字）' },
          content: { type: 'string', description: '记忆内容' },
        },
        required: ['kind', 'subject', 'content'],
      },
    },
  },
] as const;

function resolveModel(env: WorkerEnv): string {
  return env.ARK_MODEL?.trim() || DEFAULT_MODEL;
}

function resolveBaseUrl(env: WorkerEnv): string {
  return (env.ARK_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function buildSystemPrompt(mode: 'chat' | 'call', context?: CloudTurnContext): string {
  const parts: string[] = [PERSONA];

  if (mode === 'call') {
    parts.push(
      '当前状态：你正在和用户进行实时语音通话。回复必须口语自然、简短（1~2 句，最多 55 字），绝不用 Markdown 列表或长段落。',
      '如果用户在电话里让你查知乎热榜、搜索知乎高赞、翻评论区、问知乎直答或把刚说的内容记进草稿，请立刻调用对应工具再口语化汇报核心结论。',
    );
  } else {
    parts.push(
      '当前状态：你作为桌面学伴刘看山在用户的知乎工作台里对话。结合对话主线自然回应；涉及知乎搜索/热榜/评论/直答/草稿/持仓复盘/记住约定或闭嘴边界时，主动调用对应工具，绝不编造数据。',
    );
  }

  parts.push(
    '炒股陪伴铁律：A 股习惯涨红跌绿，只做情绪降温与对照用户的盘前计划复盘，绝不推荐任何股票或预测涨跌。',
  );

  if (context?.boundaries?.length) {
    parts.push(`用户明确设定的闭嘴边界（绝对不要主动提起、追问或围绕这些话题展开）：${context.boundaries.slice(0, 8).join('；')}`);
  }
  if (context?.memories?.length) {
    const lines = context.memories
      .slice(0, 8)
      .map((m) => `[${m.kind}] ${m.subject}: ${m.content}`)
      .join('\n');
    parts.push(`你们的共同记忆纸条：\n${lines}`);
  }
  if (context?.draftTitles?.length) {
    parts.push(`草稿台当前已有草稿：${context.draftTitles.slice(0, 5).join('、')}`);
  }
  if (context?.holdings?.length) {
    const stockSummary = context.holdings
      .slice(0, 6)
      .map((h) => `${h.name}(${h.symbol}${typeof h.dayChangePct === 'number' ? `, 今日${h.dayChangePct >= 0 ? '+' : ''}${h.dayChangePct}%` : ''})`)
      .join('；');
    parts.push(`用户模拟持仓参考：${stockSummary}`);
  }
  if (context?.activeStep) {
    parts.push(`当前用户正在体验的功能环节：${context.activeStep}`);
  }
  return parts.join('\n\n');
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function executeCloudTool(
  name: string,
  args: Record<string, unknown>,
  context: CloudTurnContext | undefined,
  memoryOps: CloudMemoryOp[],
  draftOps: CloudDraftOp[],
): { result: unknown; openTab?: CloudTurnResult['openTab'] } {
  switch (name) {
    case 'zhihu_search': {
      const query = String(args.query ?? '').trim() || '离开大厂';
      const count = Math.min(5, Math.max(1, Number(args.count ?? 3) || 3));
      const items = searchDemoZhihu(query, count);
      return {
        result: items.map((item) => ({
          title: item.title,
          author: item.author,
          votes: item.votes,
          excerpt: item.excerpt,
          url: item.url,
        })),
        openTab: 'zhihu',
      };
    }
    case 'hot_topics': {
      const keywords = Array.isArray(args.keywords) ? args.keywords.map(String) : undefined;
      const topic = pickDemoHotTopic(keywords) ?? DEMO_HOT_TOPICS[0];
      return {
        result: {
          title: topic.title,
          why: topic.why,
          consensus: topic.consensus,
          gap: topic.gap,
          angles: topic.angles,
        },
        openTab: 'zhihu',
      };
    }
    case 'read_comments': {
      const limit = Math.min(4, Math.max(1, Number(args.limit ?? 2) || 2));
      return {
        result: DEMO_COMMENT_CARDS.slice(0, limit).map((c) => ({
          id: c.id,
          author: c.author,
          chars: c.chars,
          gist: c.gist,
          quote: c.quote,
          likes: c.likes,
        })),
        openTab: 'zhihu',
      };
    }
    case 'zhihu_answer': {
      const query = String(args.query ?? '').trim() || '离开大厂前要算清哪几笔账';
      return {
        result: buildDemoZhidaAnswer(query),
        openTab: 'zhihu',
      };
    }
    case 'write_draft': {
      const note = String(args.note ?? '').trim();
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
      const citation = typeof args.citation === 'string' && args.citation.trim() ? args.citation.trim() : 'c3';
      if (note) {
        draftOps.push({ title, note, citation });
      }
      return {
        result: {
          ok: true,
          savedTo: 'draft-offline-demo-1',
          title: title ?? '离开大厂第一年，正面回王小明的三个问题',
          citation: `[${citation.replace(/^\[|\]$/g, '')}]`,
          note,
        },
        openTab: 'draft',
      };
    }
    case 'stock_snapshot': {
      const symbols = context?.holdings?.length
        ? context.holdings.map((h) => h.symbol)
        : ['sz300750', 'hk00700', 'sh600519', 'sh510300', 'sz002594'];
      const quotes = getDemoStockQuotes(symbols);
      return {
        result: {
          quotes,
          disciplineReminder: '昨晚盘前计划：宁德时代跌破 245 才减半仓，当前仍在其上方；腾讯控股按定投纪律执行。仅作情绪降温与纪律核对，不构成投资建议。',
        },
        openTab: 'stock',
      };
    }
    case 'save_memory': {
      const rawKind = String(args.kind ?? 'event');
      const allowedKinds: MemoryKind[] = ['fact', 'event', 'promise', 'boundary', 'preference'];
      const kind: MemoryKind = allowedKinds.includes(rawKind as MemoryKind) ? (rawKind as MemoryKind) : 'event';
      const subject = String(args.subject ?? '共同记忆').trim().slice(0, 24);
      const content = String(args.content ?? '').trim().slice(0, 200);
      if (content) {
        memoryOps.push({ kind, subject, content });
      }
      return {
        result: { ok: true, saved: { kind, subject, content } },
        openTab: 'memory',
      };
    }
    default:
      return { result: { error: `unknown tool: ${name}` } };
  }
}

async function callArkChat(
  env: WorkerEnv,
  messages: OpenAiMessage[],
  opts: { tools?: typeof CLOUD_TOOLS; maxTokens?: number; temperature?: number },
  fetchImpl: typeof fetch,
): Promise<OpenAiChatResponse> {
  const apiKey = env.ARK_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('LLM_NOT_CONFIGURED');
  }
  const url = `${resolveBaseUrl(env)}/chat/completions`;
  const payload: Record<string, unknown> = {
    model: resolveModel(env),
    messages,
    temperature: opts.temperature ?? 0.6,
    max_tokens: opts.maxTokens ?? 520,
    thinking: { type: 'disabled' },
  };
  if (opts.tools) {
    payload.tools = opts.tools;
    payload.tool_choice = 'auto';
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Ark HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }
  return (await res.json()) as OpenAiChatResponse;
}

export async function runCloudLlmTurn(
  env: WorkerEnv,
  input: {
    text: string;
    mode: 'chat' | 'call';
    context?: CloudTurnContext;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<CloudTurnResult> {
  const text = input.text.trim();
  const crisis = evaluateCrisisGuard(text);
  if (crisis.triggered) {
    return {
      reply: crisis.reply,
      toolCalls: [],
      usedMemoryIds: [],
      offline: false,
      crisis: true,
      helplines: [...crisis.helplines],
    };
  }

  const messages: OpenAiMessage[] = [
    { role: 'system', content: buildSystemPrompt(input.mode, input.context) },
  ];

  const recent = (input.context?.recentMessages ?? []).slice(-8);
  for (const item of recent) {
    if (!item.text?.trim()) continue;
    messages.push({
      role: item.role === 'assistant' ? 'assistant' : 'user',
      content: item.text.slice(0, 600),
    });
  }
  messages.push({ role: 'user', content: text.slice(0, 1200) });

  const toolCalls: ToolCallTraceDTO[] = [];
  const memoryOps: CloudMemoryOp[] = [];
  const draftOps: CloudDraftOp[] = [];
  let openTab: CloudTurnResult['openTab'];
  let finalReply = '';

  for (let round = 0; round < 3; round++) {
    const resp = await callArkChat(
      env,
      messages,
      {
        tools: CLOUD_TOOLS,
        maxTokens: input.mode === 'call' ? 220 : 520,
        temperature: input.mode === 'call' ? 0.55 : 0.65,
      },
      fetchImpl,
    );
    const msg = resp.choices?.[0]?.message;
    const calls = msg?.tool_calls ?? [];

    if (!calls.length) {
      finalReply = (msg?.content ?? '').trim();
      break;
    }

    messages.push({
      role: 'assistant',
      content: msg?.content ?? '',
      tool_calls: calls,
    });

    for (const tc of calls) {
      const fnName = tc.function.name;
      const parsedArgs = safeParseArgs(tc.function.arguments);
      const exec = executeCloudTool(fnName, parsedArgs, input.context, memoryOps, draftOps);
      if (exec.openTab) openTab = exec.openTab;
      toolCalls.push({
        name: fnName,
        args: tc.function.arguments || '{}',
        ok: true,
        result: exec.result,
      });
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(exec.result),
      });
    }
  }

  if (!finalReply) {
    const fallbackResp = await callArkChat(
      env,
      messages,
      { maxTokens: input.mode === 'call' ? 180 : 400, temperature: 0.55 },
      fetchImpl,
    );
    finalReply = (fallbackResp.choices?.[0]?.message?.content ?? '').trim()
      || '刘看山听见了，刚刚整理的结果已经放在工作台里。';
  }

  return {
    reply: finalReply,
    toolCalls,
    usedMemoryIds: [],
    offline: false,
    memoryOps: memoryOps.length ? memoryOps : undefined,
    draftOps: draftOps.length ? draftOps : undefined,
    openTab,
  };
}

export async function runCloudDiaryGenerate(
  env: WorkerEnv,
  context: CloudTurnContext | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<{ content: string; mood: string }> {
  const promptLines = [
    '请以刘看山（一只短尾巴北极狐）的第三人称视角，写一篇今天 90~130 字的观察小日记。',
    '要求：绝不用"我"，不用卖萌语气词，不编造未发生的事实，平实温暖地记录桌边陪伴的片刻。',
  ];
  if (context?.memories?.length) {
    promptLines.push(`最近共同记忆：${context.memories.slice(0, 5).map((m) => `${m.subject}（${m.content}）`).join('；')}`);
  }
  if (context?.draftTitles?.length) {
    promptLines.push(`正在打磨的知乎草稿：${context.draftTitles.slice(0, 3).join('、')}`);
  }
  if (context?.holdings?.length) {
    promptLines.push(`今天留意过的持仓复盘：${context.holdings.slice(0, 3).map((h) => h.name).join('、')}`);
  }
  promptLines.push('请只输出日记正文，不要标题和日期前缀。');

  const resp = await callArkChat(
    env,
    [
      { role: 'system', content: PERSONA },
      { role: 'user', content: promptLines.join('\n') },
    ],
    { maxTokens: 260, temperature: 0.7 },
    fetchImpl,
  );
  const content = (resp.choices?.[0]?.message?.content ?? '').trim()
    || '今天刘看山在桌角陪着整理了知乎评论与草稿，也顺手核对了一遍盘前纪律。桌上的灯亮了很久，刘看山把短尾巴收好，安静坐在一旁。';
  const mood = /松了口气|安心|踏实|温暖/.test(content) ? '踏实' : /紧张|波动|焦虑/.test(content) ? '克制' : '平静';
  return { content, mood };
}

export async function runCloudStockReview(
  env: WorkerEnv,
  context: CloudTurnContext | undefined,
  riskProfile: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<{ summary: string }> {
  const holdingText = (context?.holdings ?? [])
    .map((h) => `${h.name}(${h.symbol}) 当日${typeof h.dayChangePct === 'number' ? `${h.dayChangePct >= 0 ? '+' : ''}${h.dayChangePct}%` : '平'} 浮盈亏${typeof h.floatPnl === 'number' ? h.floatPnl : 0}`)
    .join('；');

  const prompt = [
    `风险偏好：${riskProfile || '稳健克制'}`,
    `当前模拟持仓：${holdingText || '宁德时代、腾讯控股、贵州茅台、沪深300ETF、比亚迪'}`,
    '请以刘看山第三人称视角写一段 120~180 字的收盘情绪降温与纪律复盘。',
    '硬性要求：1) 严格不荐股、不预测明天涨跌、不给买卖指令；2) 聚焦仓位纪律、盘前计划执行度与情绪波动提醒；3) 遵循 A 股涨红跌绿表达习惯。',
  ].join('\n');

  const resp = await callArkChat(
    env,
    [
      { role: 'system', content: PERSONA },
      { role: 'user', content: prompt },
    ],
    { maxTokens: 320, temperature: 0.5 },
    fetchImpl,
  );
  const summary = (resp.choices?.[0]?.message?.content ?? '').trim()
    || '刘看山对照了你的盘前计划：今天波动集中在新能源方向，但价格仍在止损线上方。先合上分时图喘口气，按昨晚写好的纪律执行比临时加减仓更稳。';
  return { summary };
}
