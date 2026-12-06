import { MAX_ACTIVE_TOOLS } from '../tools/pool.js';

export interface VoiceToolCall {
  callId: string;
  name: string;
  args: string;
  badJson: boolean;
}

export type AudioMode = 'speaker' | 'headset';

function isValidJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/**
 * 从 Realtime 事件里认出工具调用。
 * 兼容两种形状：`{type, items:[...]}` 与 `{type, item:{...}}` —— SDK 会透传服务端原始帧。
 * 缺 call_id 必须抛：静默丢弃会让模型永远不接话，且不报错（最难查的坑）。
 */
export function parseToolCalls(evt: unknown): VoiceToolCall[] {
  const e = evt as { type?: string; items?: unknown[]; item?: unknown };
  if (!e || typeof e.type !== 'string') return [];
  if (!e.type.includes('function_call_arguments') || e.type.endsWith('.delta')) return [];

  const raw = e.items ?? (e.item ? [e.item] : []);
  const out: VoiceToolCall[] = [];
  for (const r of raw) {
    const item = r as { call_id?: string; name?: string; arguments?: string };
    if (!item.call_id) throw new Error('tool call missing call_id');
    const args = item.arguments ?? '{}';
    out.push({
      callId: item.call_id,
      name: item.name ?? '',
      args,
      badJson: !isValidJson(args),
    });
  }
  return out;
}

/**
 * 双档防自激策略：
 * - speaker（外放，默认）：播放期间屏蔽上行（SDK 上行替等长静音保活），播完恢复
 * - headset（耳机）：不 mute 上行，允许完整 barge-in 真打断
 */
export class HalfDuplex {
  private playing = false;
  private mode: AudioMode;

  constructor(mode: AudioMode = 'speaker') {
    this.mode = mode;
  }

  setMode(mode: AudioMode): void {
    this.mode = mode;
  }

  getMode(): AudioMode {
    return this.mode;
  }

  onPlaying(playing: boolean): 'mute' | 'unmute' | 'none' {
    if (playing === this.playing) return 'none';
    this.playing = playing;
    if (this.mode === 'headset') return 'none';
    return playing ? 'mute' : 'unmute';
  }

  onUserSpeechStart(): 'interrupt' | 'none' {
    return this.playing ? 'interrupt' : 'none';
  }

  get isPlaying(): boolean {
    return this.playing;
  }
}

export interface VoicePreset {
  id: string;
  label: string;
  gender: 'male' | 'female';
  style: string;
}

export const VOICE_PRESETS: readonly VoicePreset[] = [
  { id: 'zh_male_yunzhou_jupiter_bigtts', label: '云舟', gender: 'male', style: '沉稳清爽男声（推荐）' },
  { id: 'zh_male_xiaotian_jupiter_bigtts', label: '小天', gender: 'male', style: '年轻磁性男声' },
  { id: 'zh_male_m191_uranus_bigtts', label: '云舟 2.0', gender: 'male', style: '成熟稳重男声' },
  { id: 'zh_male_taocheng_uranus_bigtts', label: '小天 2.0', gender: 'male', style: '阳光青年男声' },
  { id: 'zh_female_vv_jupiter_bigtts', label: 'VV', gender: 'female', style: '活泼灵动女声' },
  { id: 'zh_female_xiaohe_jupiter_bigtts', label: '小禾', gender: 'female', style: '温和甜美女声' },
];

export const DEFAULT_VOICE = 'zh_male_yunzhou_jupiter_bigtts';

export function resolveVoiceSpeaker(voice?: string): string {
  return voice?.trim() || DEFAULT_VOICE;
}

const DEFAULT_MODEL = '1.2.6.0';
const PERSONA_HINT = '用第三人称说自己（"刘看山看到了"），不用"我"。';

export interface SessionInput {
  instructions: string;
  voice: string;
  tools: { name: string; description: string; parameters: unknown }[];
  /** 服务端必填；H0 用 session.created 回显确认可用值（SDK 示例是 1.2.6.0） */
  model?: string;
  /** 会话 id，缺省自动生成 */
  id?: string;
}

const VOICE_SCHEMA_KEYS = new Set([
  'type',
  'description',
  'properties',
  'required',
  'items',
  'enum',
  'additionalProperties',
]);

/**
 * Seeduplex（Go JSONSchema）只认基础 JSON Schema 字段，且 additionalProperties 必须是 bool；
 * 对象型 additionalProperties（如 write_draft.oral_answers）或 MCP 的 $schema 会直接导致 55000000 建连失败。
 */
export function sanitizeVoiceToolSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(src)) {
    if (!VOICE_SCHEMA_KEYS.has(key) || value === undefined) continue;
    if (key === 'additionalProperties') {
      out[key] = typeof value === 'boolean' ? value : true;
    } else if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(value as Record<string, unknown>)) {
        props[propName] = sanitizeVoiceToolSchema(propSchema);
      }
      out[key] = props;
    } else if (key === 'items' && value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitizeVoiceToolSchema(value);
    } else {
      out[key] = value;
    }
  }
  if (!out.type) out.type = 'object';
  return out;
}

export interface VoiceToolResultItem {
  callId: string;
  output: string;
}

/**
 * Seeduplex FC 结果回传载荷（官方文档：conversation.item.create + items[] + role:'tool' + content:[{type:'input_text', text}]）。
 * OpenAI Realtime 的 singular item / function_call_output 会被 Seeduplex 静默忽略导致模型失声。
 */
export function buildToolResultEvent(results: readonly VoiceToolResultItem[]): {
  type: 'conversation.item.create';
  items: Array<{
    call_id: string;
    role: 'tool';
    content: Array<{ type: 'input_text'; text: string }>;
  }>;
} {
  return {
    type: 'conversation.item.create',
    items: results.map((r) => ({
      call_id: r.callId,
      role: 'tool' as const,
      content: [{ type: 'input_text' as const, text: r.output }],
    })),
  };
}

/** session.update / start 的载荷：Seeduplex 要求扁平 tools 结构 {type:'function', name, description, parameters} */
export function buildSession(input: SessionInput): Record<string, unknown> {
  if (input.tools.length > MAX_ACTIVE_TOOLS) {
    throw new Error(`tool limit exceeded: ${input.tools.length} > ${MAX_ACTIVE_TOOLS}`);
  }
  const instructions = input.instructions.includes('第三人称')
    ? input.instructions
    : `${input.instructions}\n${PERSONA_HINT}`;

  const session: Record<string, unknown> = {
    id: input.id ?? `pet-${Date.now()}`,
    instructions,
    audio: {
      input: { format: { type: 'pcm', rate: 16000 } },
      output: { format: { type: 'pcm_s16le', rate: 24000 }, voice: resolveVoiceSpeaker(input.voice) },
    },
    tools: input.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: sanitizeVoiceToolSchema(t.parameters),
    })),
  };
  session.model = input.model || DEFAULT_MODEL;
  return session;
}

/** 语音事件 → 精灵语义状态；null 表示"别动状态" */
export function spriteStateOf(evt: unknown): string | null {
  const type = (evt as { type?: string })?.type;
  if (!type) return null;
  if (type === 'conversation.item.input_audio_transcription.started') return 'calling';
  if (type === 'response.output_audio.started') return 'talking';
  if (type === 'response.done') return 'idle';
  if (type === 'error') return 'error';
  return null;
}

export interface VoiceTranscriptEvent {
  role: 'user' | 'assistant';
  text: string;
  final: boolean;
}

/** 从 Seeduplex 下行事件中提取用户转写与模型回复文本，供字幕与对话历史同步 */
export function extractTranscript(evt: unknown): VoiceTranscriptEvent | null {
  const e = evt as { type?: string; transcript?: string; delta?: string; text?: string };
  if (!e || typeof e.type !== 'string') return null;
  if (e.type === 'conversation.item.input_audio_transcription.completed') {
    const text = (e.transcript ?? e.text ?? '').trim();
    return text ? { role: 'user', text, final: true } : null;
  }
  if (e.type === 'response.output_text.done') {
    const text = (e.text ?? '').trim();
    return text ? { role: 'assistant', text, final: true } : null;
  }
  if (e.type === 'response.output_text.delta' && e.delta) {
    return { role: 'assistant', text: e.delta, final: false };
  }
  return null;
}
