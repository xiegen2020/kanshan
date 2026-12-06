import { describe, it, expect } from 'vitest';
import { createToolPool } from '../../../src/core/tools/pool.js';

const tool = (name: string, layer: 'L0' | 'L1' | 'L2' = 'L0') => ({
  name,
  layer,
  description: `${name} desc`,
  schema: { type: 'object', properties: {} },
  run: async () => name,
});

describe('ToolPool', () => {
  it('注册重名工具抛 duplicate tool', () => {
    const pool = createToolPool();
    pool.register(tool('read_comments'));
    expect(() => pool.register(tool('read_comments'))).toThrow(/duplicate tool/);
  });

  it('invoke 未注册工具抛 unknown tool', async () => {
    const pool = createToolPool();
    await expect(pool.invoke('nope', {})).rejects.toThrow(/unknown tool/);
  });

  it('工具名必须是 snake_case，允许 mcp__ 前缀', () => {
    const pool = createToolPool();
    expect(() => pool.register(tool('Bad-Name'))).toThrow(/invalid tool name/);
    expect(() => pool.register(tool('mcp__westock__quote'))).not.toThrow();
  });

  it('L1 技能叠加超过 20 个上限抛 tool limit', () => {
    const pool = createToolPool();
    for (let i = 0; i < 14; i++) pool.register(tool(`base_${i}`));
    pool.loadSkill('big', Array.from({ length: 6 }, (_, i) => tool(`big_${i}`, 'L1')));
    expect(() => pool.loadSkill('big2', [tool('one_more', 'L1')])).toThrow(/tool limit/);
  });

  it('卸载技能只移除该技能的工具，L0 保留', () => {
    const pool = createToolPool();
    pool.register(tool('read_comments'));
    pool.loadSkill('draft', [tool('write_draft', 'L1')]);
    expect(pool.active().length).toBe(2);
    pool.unloadSkill('draft');
    expect(pool.active().map((t) => t.name)).toEqual(['read_comments']);
  });

  it('register 直连也会受 20 上限约束', () => {
    const pool = createToolPool(3);
    pool.register(tool('a_1'));
    pool.register(tool('a_2'));
    pool.register(tool('a_3'));
    expect(() => pool.register(tool('a_4'))).toThrow(/tool limit/);
  });

  it('loadSkill 有重名时不留「注册了一半」的脏状态', () => {
    const pool = createToolPool();
    pool.register(tool('write_draft'));
    expect(() =>
      pool.loadSkill('draft', [tool('brand_new', 'L1'), tool('write_draft', 'L1')]),
    ).toThrow(/duplicate tool/);
    expect(pool.active().map((t) => t.name)).toEqual(['write_draft']);
  });

  it('invoke 把参数透传给工具并返回结果', async () => {
    const pool = createToolPool();
    pool.register({
      ...tool('echo'),
      run: async (args: unknown) => ({ got: args }),
    });
    expect(await pool.invoke('echo', { a: 1 })).toEqual({ got: { a: 1 } });
  });
});
