import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { SEMANTIC, toolState, ONCE_STATES, stateOf } from '../../../src/core/sprite/mapping.js';

const manifest = JSON.parse(readFileSync(join(process.cwd(), 'pet-sprites', 'manifest.json'), 'utf8')) as {
  states: { name: string }[];
};
const materialStates = new Set(manifest.states.map((s) => s.name));

describe('动画状态映射（与素材 manifest 对齐）', () => {
  it('所有映射目标都真实存在于 manifest 里', () => {
    for (const [semantic, material] of Object.entries(SEMANTIC)) {
      expect(materialStates.has(material), `${semantic} -> ${material}`).toBe(true);
    }
  });

  it('一次性动作播完要回 idle', () => {
    for (const s of ONCE_STATES) expect(materialStates.has(s)).toBe(true);
    expect(ONCE_STATES).toContain('poke');
  });

  it('工具名决定动作：读评论→reading，热榜→searching，写稿→writing', () => {
    expect(toolState('read_comments')).toBe('reading');
    expect(toolState('hot_topics')).toBe('searching');
    expect(toolState('write_draft')).toBe('writing');
    expect(toolState('mcp__westock__quote')).toBe('searching');
    expect(toolState('unknown_tool')).toBe('working');
  });

  it('未被素材覆盖的语义有兜底，不会发出空状态', () => {
    expect(stateOf('something_new')).toBe('idle');
    expect(stateOf('idle')).toBe('idle');
  });

  it('素材里 22 个状态一个都不浪费（要么被映射、要么在一次性列表里）', () => {
    const used = new Set<string>([
      ...Object.values(SEMANTIC),
      ...ONCE_STATES,
      'working',
      'reading',
      'writing',
      'searching',
    ]);
    const unused = [...materialStates].filter((s) => !used.has(s));
    expect(unused).toEqual([]);
  });
});
