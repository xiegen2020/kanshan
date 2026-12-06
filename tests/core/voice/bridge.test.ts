import { describe, it, expect } from 'vitest';
import {
  DEFAULT_VOICE,
  VOICE_PRESETS,
  parseToolCalls,
  HalfDuplex,
  buildSession,
  buildToolResultEvent,
  sanitizeVoiceToolSchema,
  resolveVoiceSpeaker,
  spriteStateOf,
  extractTranscript,
} from '../../../src/core/voice/bridge.js';

describe('parseToolCalls', () => {
  it('单个调用', () => {
    const calls = parseToolCalls({
      type: 'response.function_call_arguments.done',
      items: [{ call_id: 'c1', name: 'read_comments', arguments: '{"k":1}' }],
    });
    expect(calls).toEqual([{ callId: 'c1', name: 'read_comments', args: '{"k":1}', badJson: false }]);
  });

  it('一次事件两个并行调用', () => {
    const calls = parseToolCalls({
      type: 'response.function_call_arguments.done',
      items: [
        { call_id: 'a', name: 'hot_topics', arguments: '{}' },
        { call_id: 'b', name: 'read_comments', arguments: '{"k":2}' },
      ],
    });
    expect(calls.map((c) => c.callId)).toEqual(['a', 'b']);
  });

  it('arguments 不是合法 JSON 时保留原串并标记', () => {
    const [c] = parseToolCalls({
      type: 'response.function_call_arguments.done',
      items: [{ call_id: 'x', name: 'write_draft', arguments: '{"outline": [' }],
    });
    expect(c.badJson).toBe(true);
    expect(c.args).toBe('{"outline": [');
  });

  it('缺 call_id 抛错（静默丢弃会导致模型装死）', () => {
    expect(() =>
      parseToolCalls({ type: 'response.function_call_arguments.done', items: [{ name: 'x', arguments: '{}' }] }),
    ).toThrow(/call_id/);
  });

  it('非工具事件与 delta 片段返回空数组', () => {
    expect(parseToolCalls({ type: 'response.output_text.delta', delta: '刘' })).toEqual([]);
    expect(parseToolCalls({ type: 'response.function_call_arguments.delta', delta: '{' })).toEqual([]);
  });
});

describe('HalfDuplex', () => {
  it('开始播放就 mute，重复事件不重复 mute', () => {
    const h = new HalfDuplex();
    expect(h.onPlaying(true)).toBe('mute');
    expect(h.onPlaying(true)).toBe('none');
  });

  it('播完 unmute', () => {
    const h = new HalfDuplex();
    h.onPlaying(true);
    expect(h.onPlaying(false)).toBe('unmute');
  });

  it('没在播放时收到 false 不动作', () => {
    expect(new HalfDuplex().onPlaying(false)).toBe('none');
  });

  it('播放中用户说话 → 打断；空闲时说话 → 不打断', () => {
    const h = new HalfDuplex();
    h.onPlaying(true);
    expect(h.onUserSpeechStart()).toBe('interrupt');
    h.onPlaying(false);
    expect(h.onUserSpeechStart()).toBe('none');
  });
});

describe('VOICE_PRESETS', () => {
  it('includes Yunzhou and Xiaotian as male voices', () => {
    const maleVoiceIds = VOICE_PRESETS.filter((preset) => preset.gender === 'male').map((preset) => preset.id);
    expect(maleVoiceIds).toContain('zh_male_yunzhou_jupiter_bigtts');
    expect(maleVoiceIds).toContain('zh_male_xiaotian_jupiter_bigtts');
  });
});

describe('resolveVoiceSpeaker', () => {
  it('trims an explicit voice', () => {
    expect(resolveVoiceSpeaker('  custom_voice\t')).toBe('custom_voice');
  });

  it.each([undefined, '', ' \t\n'])('uses the default for %j', (voice) => {
    expect(resolveVoiceSpeaker(voice)).toBe(DEFAULT_VOICE);
  });
});

describe('buildSession', () => {
  const tools = Array.from({ length: 3 }, (_, i) => ({
    name: `t_${i}`,
    description: 'x',
    parameters: { type: 'object' },
  }));

  it('工具超过 20 个直接抛错', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ name: `t_${i}`, description: '', parameters: {} }));
    expect(() => buildSession({ instructions: 'x', voice: 'v', tools: many })).toThrow(/tool limit/);
  });

  it('人设必须带第三人称约束', () => {
    const s = buildSession({ instructions: '你是刘看山', voice: 'v', tools }) as any;
    expect(s.instructions).toContain('第三人称');
    expect(s.model).toBe('1.2.6.0'); // 服务端必填，先给 SDK 示例值，H0 回显确认
    expect(String(s.id)).toMatch(/^pet-/);
  });

  it('语音缺省值与音频格式固定为 16k 上行 / 24k 下行', () => {
    const s = buildSession({ instructions: 'x', voice: '', tools }) as any;
    expect(s.audio.input.format).toEqual({ type: 'pcm', rate: 16000 });
    expect(s.audio.output.format).toEqual({ type: 'pcm_s16le', rate: 24000 });
    expect(s.audio.output.voice).toBe('zh_male_yunzhou_jupiter_bigtts');
  });

  it('preserves an explicit custom voice after trimming', () => {
    const session = buildSession({ instructions: 'x', voice: '  custom_voice  ', tools });
    expect(session).toMatchObject({ audio: { output: { voice: 'custom_voice' } } });
  });

  it('工具按 Seeduplex 扁平结构输出并清洗不兼容 JSON Schema 字段', () => {
    const s = buildSession({
      instructions: 'x',
      voice: 'v',
      tools: [
        {
          name: 'write_draft',
          description: '写草稿',
          parameters: {
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: {
              oral_answers: { type: 'object', additionalProperties: { type: 'string' } },
              count: { type: 'integer', default: 5 },
            },
            additionalProperties: false,
          },
        },
      ],
    }) as any;
    expect(s.tools[0]).toEqual({
      type: 'function',
      name: 'write_draft',
      description: '写草稿',
      parameters: {
        type: 'object',
        properties: {
          oral_answers: { type: 'object', additionalProperties: true },
          count: { type: 'integer' },
        },
        additionalProperties: false,
      },
    });
    expect(s.tools[0].function).toBeUndefined();
  });
});

describe('sanitizeVoiceToolSchema & buildToolResultEvent', () => {
  it('非法 schema 兜底为 object，数组 items 递归清洗', () => {
    expect(sanitizeVoiceToolSchema(null)).toEqual({ type: 'object', properties: {} });
    expect(
      sanitizeVoiceToolSchema({
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'object', additionalProperties: { type: 'number' } } },
        },
      }),
    ).toEqual({
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'object', additionalProperties: true } },
      },
    });
  });

  it('buildToolResultEvent 输出 Seeduplex 官方 items[] + role:tool + input_text 载荷', () => {
    expect(
      buildToolResultEvent([
        { callId: 'c1', output: '{"hits":1}' },
        { callId: 'c2', output: '{"error":"boom"}' },
      ]),
    ).toEqual({
      type: 'conversation.item.create',
      items: [
        { call_id: 'c1', role: 'tool', content: [{ type: 'input_text', text: '{"hits":1}' }] },
        { call_id: 'c2', role: 'tool', content: [{ type: 'input_text', text: '{"error":"boom"}' }] },
      ],
    });
  });
});

describe('spriteStateOf', () => {
  it('用户开始说话 → calling（在听，不是说话）', () => {
    expect(spriteStateOf({ type: 'conversation.item.input_audio_transcription.started' })).toBe('calling');
  });

  it('开始播放音频 → talking', () => {
    expect(spriteStateOf({ type: 'response.output_audio.started' })).toBe('talking');
  });

  it('response.done → idle', () => {
    expect(spriteStateOf({ type: 'response.done' })).toBe('idle');
  });

  it('error → error', () => {
    expect(spriteStateOf({ type: 'error' })).toBe('error');
  });

  it('未知事件 → null（不改状态）', () => {
    expect(spriteStateOf({ type: 'response.output_text.delta' })).toBeNull();
  });
});

describe('HalfDuplex 耳机模式与字幕提取', () => {
  it('headset 模式下播放不 mute，允许真打断', () => {
    const h = new HalfDuplex('headset');
    expect(h.onPlaying(true)).toBe('none');
    expect(h.onUserSpeechStart()).toBe('interrupt');
    expect(h.onPlaying(false)).toBe('none');
  });

  it('extractTranscript 提取用户转写与模型回复', () => {
    expect(
      extractTranscript({ type: 'conversation.item.input_audio_transcription.completed', transcript: '看看评论区' }),
    ).toEqual({ role: 'user', text: '看看评论区', final: true });
    expect(extractTranscript({ type: 'response.output_text.delta', delta: '刘看山' })).toEqual({
      role: 'assistant',
      text: '刘看山',
      final: false,
    });
    expect(extractTranscript({ type: 'response.output_text.done', text: '刘看山看到了。' })).toEqual({
      role: 'assistant',
      text: '刘看山看到了。',
      final: true,
    });
  });
});
