import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createToolPool, type ToolDef } from '../../../src/core/tools/pool.js';
import { SkillRegistry } from '../../../src/core/tools/skills.js';

const tool: ToolDef = {
  name: 'suggest_reply',
  layer: 'L0',
  description: 'Suggest a reply',
  schema: { type: 'object' },
  run: async () => 'suggestion',
};

let fixture: string | undefined;
afterEach(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

describe('L1 skill registry', () => {
  it('reads the real manifests and maps when_to_use', () => {
    const skills = new SkillRegistry('skills').scan();
    expect(skills.map((s) => s.name)).toEqual([
      'cross-post',
      'dream-painter',
      'reply-coach',
      'stock-watch',
      'zhihu-draft',
      'zhihu-hot-gap',
    ]);
    expect(skills.find((s) => s.name === 'cross-post')?.tools).toEqual(['draft_cross_post']);
    const coach = skills.find((s) => s.name === 'reply-coach');
    expect(coach).toMatchObject({
      whenToUse: expect.stringContaining('怎么回'),
      tools: ['suggest_reply'],
      instructions: expect.stringContaining('严禁'),
      filePath: expect.stringMatching(/reply-coach[/\\]SKILL\.md$/),
      loaded: false,
      source: 'builtin',
    });
    expect(skills.find((s) => s.name === 'zhihu-hot-gap')?.tools).toEqual([
      'zhihu_answer', 'zhihu_question_recommend', 'zhihu_question_answers', 'zhihu_my_favorites',
    ]);
  });

  it('ignores broken manifests and missing files while scanning', () => {
    fixture = mkdtempSync(join(tmpdir(), 'zhihu-skills-'));
    for (const [dir, body] of [
      ['good', '---\nname: good\ndescription: Ready\nwhen_to_use: When needed\ntools: []\n---\nInstructions'],
      ['broken', '---\nname: [\n---\nBad YAML'],
      ['wrong-type', '---\nname: wrong-type\ndescription: false\n---\nBody'],
      ['open-fence', '---\nname: open-fence\ndescription: Missing fence\nwhen_to_use: Never\ntools: []'],
      ['alternate-engine', '---json\n{"name":"other","description":"Other","when_to_use":"Never","tools":[]}\n---'],
      ['missing', ''],
    ]) {
      mkdirSync(join(fixture, dir));
      if (body) writeFileSync(join(fixture, dir, 'SKILL.md'), body);
    }
    expect(new SkillRegistry(fixture).scan().map((s) => s.name)).toEqual(['good']);
    expect(new SkillRegistry(join(fixture, 'absent')).scan()).toEqual([]);
  });

  it('loads registered definitions as L1 and exposes instructions until unload', async () => {
    const pool = createToolPool();
    const registry = new SkillRegistry('skills');
    registry.scan();
    registry.registerSkillTools('reply-coach', [tool]);

    expect(registry.getActiveInstructions()).toBe('');
    expect(registry.load('reply-coach', pool)).toMatchObject({
      skill: { name: 'reply-coach', loaded: true },
      registeredTools: ['suggest_reply'],
    });
    expect(pool.active()[0]?.layer).toBe('L1');
    expect(await pool.invoke('suggest_reply', {})).toBe('suggestion');
    expect(registry.scan().find((s) => s.name === 'reply-coach')?.loaded).toBe(true);
    expect(registry.load('reply-coach', pool).registeredTools).toEqual(['suggest_reply']);
    expect(registry.getActiveInstructions()).toContain('严禁');

    expect(registry.unload('reply-coach', pool)).toBe(true);
    expect(registry.unload('reply-coach', pool)).toBe(false);
    expect(pool.active()).toEqual([]);
    expect(registry.getActiveInstructions()).toBe('');
  });

  it('keeps a skill unloaded when its tools cannot be registered', () => {
    const pool = createToolPool();
    pool.register(tool);
    const registry = new SkillRegistry('skills');
    registry.scan();
    registry.registerSkillTools('reply-coach', [tool]);
    expect(() => registry.load('reply-coach', pool)).toThrow(/duplicate tool/);
    expect(registry.list()[0]?.loaded).toBe(false);
    expect(registry.getActiveInstructions()).toBe('');
  });

  it('offers invokable L0 tools for listing, loading and unloading skills', async () => {
    const pool = createToolPool();
    const registry = new SkillRegistry('skills');
    registry.scan();
    registry.registerSkillTools('reply-coach', [tool]);
    for (const def of registry.createMetaTools(pool)) {
      expect(def.layer).toBe('L0');
      pool.register(def);
    }

    expect(await pool.invoke('list_skills', {})).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'reply-coach', loaded: false }),
    ]));
    expect(await pool.invoke('load_skill', { name: 'reply-coach' })).toMatchObject({
      registeredTools: ['suggest_reply'],
    });
    expect(await pool.invoke('unload_skill', { name: 'reply-coach' })).toBe(true);
    await expect(pool.invoke('load_skill', { name: 'missing' })).rejects.toThrow(/missing/);
  });
});

describe('custom skills', () => {
  const input = {
    name: 'my-replies',
    description: 'Replies: "short" # preferred\nWith a second line',
    whenToUse: 'When asked \\ or quoted: "yes"',
    instructions: '# My replies\n\nKeep each reply under two sentences.',
  };

  function customRoot(): string {
    fixture = mkdtempSync(join(tmpdir(), 'zhihu-custom-skills-'));
    return join(fixture, 'custom');
  }

  it('scans both roots and keeps the builtin when names collide', () => {
    const userRoot = customRoot();
    for (const name of ['reply-coach', input.name]) {
      mkdirSync(join(userRoot, name), { recursive: true });
      writeFileSync(join(userRoot, name, 'SKILL.md'), [
        '---', `name: ${name}`, 'description: Custom reply', 'when_to_use: On request', 'tools: []', '---',
      ].join('\n'));
    }

    const skills = new SkillRegistry('skills', userRoot).scan();
    expect(skills.filter(({ name }) => name === 'reply-coach')).toEqual([
      expect.objectContaining({ source: 'builtin', tools: ['suggest_reply'] }),
    ]);
    expect(skills.find(({ name }) => name === input.name)).toMatchObject({ source: 'custom', loaded: false });
  });

  it('installs a custom manifest with quoted metadata and loads its instructions', () => {
    const userRoot = customRoot();
    const registry = new SkillRegistry('skills', userRoot);
    const installed = registry.installCustomSkill({ ...input, tools: ['suggest_reply'] });
    expect(installed).toEqual({
      ...input, source: 'custom', loaded: false, tools: ['suggest_reply'],
      filePath: join(userRoot, input.name, 'SKILL.md'),
    });

    const reopened = new SkillRegistry('skills', userRoot);
    reopened.scan();
    expect(reopened.load(input.name, createToolPool()).skill).toEqual({ ...installed, loaded: true });
    expect(reopened.getActiveInstructions()).toBe(input.instructions);
  });

  it('rejects installation without a user root, invalid names, and builtin overwrites', () => {
    expect(() => new SkillRegistry().installCustomSkill(input)).toThrow(/自定义技能目录/);
    const userRoot = customRoot();
    const registry = new SkillRegistry('skills', userRoot);
    expect(() => registry.installCustomSkill({ ...input, name: '../escape' })).toThrow(/技能名称/);
    expect(() => registry.installCustomSkill({ ...input, name: 'reply-coach' })).toThrow(/内置技能/);
    expect(existsSync(userRoot)).toBe(false);
  });

  it.each([true, false])('removes an installed skill and unloads it with an explicit pool: %s', (passPool) => {
    const userRoot = customRoot();
    const registry = new SkillRegistry('skills', userRoot);
    const pool = createToolPool();
    expect(registry.installCustomSkill(input).tools).toEqual([]);
    registry.registerSkillTools(input.name, [tool]);
    registry.load(input.name, pool);
    expect(() => registry.removeCustomSkill('reply-coach', pool)).toThrow('内置技能不可删除');

    expect(registry.removeCustomSkill(input.name, passPool ? pool : undefined)).toBe(true);
    expect(existsSync(join(userRoot, input.name))).toBe(false);
    expect(registry.list().some(({ name }) => name === input.name)).toBe(false);
    expect(pool.active()).toEqual([]);
    expect(registry.getActiveInstructions()).toBe('');
    expect(() => registry.removeCustomSkill(input.name)).toThrow('未找到自定义技能');
  });
});
