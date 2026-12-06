/**
 * 语义事件 → 素材状态（支持像素 22 状态雪碧图 + 二次元 10 状态立绘双皮肤）。
 */
export const SEMANTIC = {
  boot: 'idle',
  idle: 'idle',
  greet: 'surprised',
  think: 'thinking',
  wait: 'waiting',
  talk: 'talking',
  done: 'done',
  celebrate: 'celebrating',
  error: 'error',
  sleepy: 'sleepy',
  sleep: 'sleeping',
  focus: 'focus',
  call: 'calling',
  eat: 'eat',
  mute: 'muted',
  remind: 'reminding',
  walk: 'walking',
  blink: 'blink',
} as const;

export type Semantic = keyof typeof SEMANTIC;

/** 播一遍就回 idle 的动作（素材里没有 loop 字段，策略放底层） */
export const ONCE_STATES = ['blink', 'poke', 'surprised', 'done', 'celebrating', 'muted', 'eat'];

const TOOL_STATE: Record<string, string> = {
  read_comments: 'reading',
  hot_topics: 'searching',
  zhihu_search: 'searching',
  write_draft: 'writing',
  draft_analyze: 'thinking',
  draft_generate: 'writing',
  draft_rewrite_section: 'writing',
  suggest_reply: 'thinking',
  see_image: 'reading',
  list_skills: 'searching',
  load_skill: 'working',
  unload_skill: 'working',
  stock_quote: 'searching',
  stock_review: 'thinking',
  dream_paint: 'sleeping',
  diary_comic: 'writing',
};

export function stateOf(semantic: string): string {
  // 兜底必须是 idle：兜成 working 会让看山一直"忙"，比不动更误导
  return (SEMANTIC as Record<string, string>)[semantic] ?? 'idle';
}

/** 工具执行时该放哪个动作：MCP 类工具一律 searching（它在"查东西"） */
export function toolState(toolName: string): string {
  if (TOOL_STATE[toolName]) return TOOL_STATE[toolName];
  if (toolName.startsWith('mcp__')) return 'searching';
  return 'working';
}

export type AnimeStateId =
  | 'idle'
  | 'calling'
  | 'working'
  | 'trading'
  | 'watching'
  | 'reading'
  | 'writing'
  | 'thinking'
  | 'eat'
  | 'sleeping'
  | 'celebrating'
  | 'muted';

export interface AnimeStateSpec {
  id: AnimeStateId;
  label: string;
  img: string;
  blinkImg?: string;
  frames?: string[];
  frameIntervalMs?: number;
}

export const ANIME_STATES: Record<AnimeStateId, AnimeStateSpec> = {
  idle: { id: 'idle', label: '待机', img: 'anime/idle.png' },
  calling: {
    id: 'calling',
    label: '打电话',
    img: 'anime/calling.png',
    frames: ['anime/calling_1.png', 'anime/calling_2.png', 'anime/calling_3.png'],
    frameIntervalMs: 260,
  },
  working: {
    id: 'working',
    label: '陪你工作',
    img: 'anime/working.png',
    frames: ['anime/working.png', 'anime/working_1.png', 'anime/working_2.png'],
    frameIntervalMs: 650,
  },
  trading: { id: 'trading', label: '陪你盯盘', img: 'anime/thinking.png' },
  watching: { id: 'watching', label: '陪你看视频', img: 'anime/reading.png' },
  reading: { id: 'reading', label: '看评论', img: 'anime/reading.png' },
  writing: { id: 'writing', label: '写草稿', img: 'anime/writing.png' },
  thinking: { id: 'thinking', label: '思考', img: 'anime/thinking.png' },
  eat: { id: 'eat', label: '吃鳕鱼', img: 'anime/eat.png' },
  sleeping: { id: 'sleeping', label: '睡觉', img: 'anime/sleeping.png' },
  celebrating: {
    id: 'celebrating',
    label: '开心',
    img: 'anime/celebrating.png',
    frames: ['anime/celebrating_1.png', 'anime/celebrating_2.png', 'anime/celebrating_3.png'],
    frameIntervalMs: 280,
  },
  muted: { id: 'muted', label: '闭嘴', img: 'anime/muted.png' },
};

const PIXEL_TO_ANIME: Record<string, AnimeStateId> = {
  idle: 'idle',
  blink: 'idle',
  walking: 'idle',
  poke: 'celebrating',
  surprised: 'celebrating',
  done: 'celebrating',
  celebrating: 'celebrating',
  calling: 'calling',
  talking: 'calling',
  reminding: 'calling',
  reading: 'reading',
  searching: 'reading',
  writing: 'writing',
  thinking: 'thinking',
  waiting: 'thinking',
  error: 'thinking',
  working: 'working',
  focus: 'working',
  trading: 'trading',
  watching: 'watching',
  eat: 'eat',
  sleeping: 'sleeping',
  sleepy: 'sleeping',
  muted: 'muted',
};

/** 把任意素材状态名映射到二次元立绘 10 态 */
export function animeStateOf(materialState: string): AnimeStateId {
  return PIXEL_TO_ANIME[materialState] ?? 'idle';
}
