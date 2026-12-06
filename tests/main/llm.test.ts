import { describe, it, expect } from 'vitest';
import { resolveLlm, DEFAULT_MODEL } from '../../src/main/llm.js';

describe('resolveLlm', () => {
  it('env 优先于 config', () => {
    const r = resolveLlm({ ARK_API_KEY: 'envk', ARK_MODEL: 'm1' }, { llm: { apiKey: 'cfgk', model: 'm2' } });
    expect(r).toMatchObject({ apiKey: 'envk', model: 'm1', source: 'env' });
  });

  it('没有 env 时用 config，模型缺省用实测可用的默认值', () => {
    const r = resolveLlm({}, { llm: { apiKey: 'cfgk' } });
    expect(r).toMatchObject({ apiKey: 'cfgk', model: DEFAULT_MODEL, source: 'config' });
  });

  it('都没有就 none，让上层回落 fake 模型', () => {
    expect(resolveLlm({}, {})).toEqual({ apiKey: null, model: DEFAULT_MODEL, source: 'none' });
  });

  it('空字符串当没配，别把空 Key 当成有效凭证', () => {
    expect(resolveLlm({ ARK_API_KEY: '   ' }, { llm: { apiKey: '' } }).apiKey).toBeNull();
  });
});
