import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, type Dirent } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import matter from 'gray-matter';
import type { ToolDef, ToolPool } from './pool.js';

export interface SkillManifest {
  name: string;
  description: string;
  whenToUse: string;
  tools: string[];
  instructions: string;
  filePath: string;
  loaded: boolean;
  source: 'builtin' | 'custom';
}

export class SkillRegistry {
  private readonly root: string;
  private readonly userRoot?: string;
  private readonly manifests = new Map<string, SkillManifest>();
  private readonly definitions = new Map<string, ToolDef[]>();
  private readonly active = new Map<string, { skill: SkillManifest; pool: ToolPool; tools: string[] }>();

  constructor(root = 'skills', userRoot?: string) {
    this.root = resolve(root);
    this.userRoot = userRoot ? resolve(userRoot) : undefined;
  }

  scan(): SkillManifest[] {
    this.manifests.clear();
    this.scanRoot(this.root, 'builtin');
    if (this.userRoot) this.scanRoot(this.userRoot, 'custom');
    return this.list();
  }

  private scanRoot(root: string, source: SkillManifest['source']): void {
    let directories: Dirent[];
    try {
      directories = readdirSync(root, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
      return;
    }

    for (const entry of directories.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const filePath = join(root, entry.name, 'SKILL.md');
      try {
        const markdown = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
        // Accept plain YAML fences so alternate gray-matter engines cannot run.
        if (!/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.test(markdown)) continue;
        const { data, content } = matter(markdown, { language: 'yaml' });
        const { name, description, when_to_use: whenToUse, tools } = data;
        if (typeof name !== 'string' || !name.trim() || this.manifests.has(name)
          || typeof description !== 'string' || typeof whenToUse !== 'string'
          || !Array.isArray(tools) || !tools.every((value) => typeof value === 'string')) continue;
        this.manifests.set(name, {
          name, description, whenToUse, tools, instructions: content.trim(), filePath, loaded: false, source,
        });
      } catch {
        // A missing or malformed SKILL.md should not hide the rest of the registry.
      }
    }
  }

  installCustomSkill(input: {
    name: string;
    description: string;
    whenToUse: string;
    instructions: string;
    tools?: string[];
  }): SkillManifest {
    if (!this.userRoot) throw new Error('未配置自定义技能目录');
    const { name, description, whenToUse, instructions, tools = [] } = input;
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(name)) throw new Error(`无效的技能名称：${name}`);
    this.scan();
    if (this.manifests.get(name)?.source === 'builtin') throw new Error(`不可覆盖内置技能：${name}`);

    const directory = join(this.userRoot, name);
    const filePath = join(directory, 'SKILL.md');
    const markdown = [
      '---',
      `name: ${JSON.stringify(name)}`,
      `description: ${JSON.stringify(description)}`,
      `when_to_use: ${JSON.stringify(whenToUse)}`,
      `tools: ${JSON.stringify(tools)}`,
      '---',
      '',
      instructions,
      '',
    ].join('\n');
    mkdirSync(directory, { recursive: true });
    writeFileSync(filePath, markdown, 'utf8');

    const installed = this.scan().find((skill) => skill.filePath === filePath && skill.source === 'custom');
    if (!installed) throw new Error(`无法读取已安装的自定义技能：${name}`);
    return installed;
  }

  removeCustomSkill(name: string, pool?: ToolPool): boolean {
    const manifest = this.manifests.get(name);
    if (manifest?.source === 'builtin') throw new Error(`内置技能不可删除：${name}`);
    if (!manifest) throw new Error(`未找到自定义技能：${name}`);

    const directory = dirname(manifest.filePath);
    if (dirname(directory) !== this.userRoot) throw new Error(`无效的自定义技能目录：${directory}`);
    const active = this.active.get(name);
    if (active && !this.unload(name, pool ?? active.pool)) throw new Error('Skill already loaded into another pool: ' + name);
    rmSync(directory, { recursive: true, force: true });
    this.scan();
    return true;
  }

  list(): SkillManifest[] {
    return [...this.manifests.values()].map((skill) => ({
      ...skill, tools: [...skill.tools], loaded: this.active.has(skill.name),
    }));
  }

  registerSkillTools(skillName: string, defs: ToolDef[]): void {
    this.definitions.set(skillName, defs.map((def) => ({ ...def, layer: 'L1' })));
  }

  load(name: string, pool: ToolPool): { skill: SkillManifest; registeredTools: string[] } {
    let active = this.active.get(name);
    if (active && active.pool !== pool) throw new Error('Skill already loaded into another pool: ' + name);
    if (!active) {
      const manifest = this.manifests.get(name);
      if (!manifest) throw new Error('Unknown skill: ' + name);
      const defs = this.definitions.get(name) ?? [];
      pool.loadSkill(name, defs);
      active = { skill: { ...manifest, loaded: true }, pool, tools: defs.map((def) => def.name) };
      this.active.set(name, active);
    }
    return {
      skill: { ...active.skill, tools: [...active.skill.tools] },
      registeredTools: [...active.tools],
    };
  }

  unload(name: string, pool: ToolPool): boolean {
    if (this.active.get(name)?.pool !== pool) return false;
    pool.unloadSkill(name);
    this.active.delete(name);
    return true;
  }

  getActiveInstructions(): string {
    return [...this.active.values()].map(({ skill }) => skill.instructions).filter(Boolean).join('\n\n');
  }

  createMetaTools(pool: ToolPool): ToolDef[] {
    const namedSkill = {
      type: 'object',
      properties: { name: { type: 'string', description: 'Name returned by list_skills' } },
      required: ['name'],
    };
    function nameFrom(args: unknown): string {
      const name = (args as { name?: unknown } | null)?.name;
      if (typeof name !== 'string' || !name.trim()) throw new Error('Skill name is required');
      return name;
    }

    return [
      {
        name: 'list_skills', layer: 'L0', description: '查看可用技能及适用场景',
        schema: { type: 'object', properties: {} },
        run: async () => this.list().map(({ name, description, whenToUse, tools, loaded }) => ({
          name, description, whenToUse, tools, loaded,
        })),
      },
      {
        name: 'load_skill', layer: 'L0', description: '加载指定技能和它的工具',
        schema: namedSkill,
        run: async (args) => this.load(nameFrom(args), pool),
      },
      {
        name: 'unload_skill', layer: 'L0', description: '卸载指定技能及其工具',
        schema: namedSkill,
        run: async (args) => this.unload(nameFrom(args), pool),
      },
    ];
  }
}
