export type Layer = 'L0' | 'L1' | 'L2';

export interface JsonSchema {
  type: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [k: string]: unknown;
}

export interface ToolDef {
  name: string;
  layer: Layer;
  description: string;
  schema: JsonSchema;
  run(args: unknown): Promise<unknown>;
}

/** 超过这个数量就给模型挑工具造成负担，也拖慢首字 */
export const MAX_ACTIVE_TOOLS = 20;

/** 只允许 snake_case，段之间可再用 __ 分层：write_draft / mcp__westock__quote */
const NAME_RE = /^[a-z][a-z0-9]*(?:__?[a-z0-9]+)*$/;

export class ToolLimitError extends Error {
  constructor(message = 'tool limit exceeded') {
    super(message);
    this.name = 'ToolLimitError';
  }
}

export interface ToolPool {
  register(tool: ToolDef): void;
  loadSkill(skill: string, tools: ToolDef[]): void;
  unloadSkill(skill: string): void;
  active(): ToolDef[];
  invoke(name: string, args: unknown): Promise<unknown>;
  skillOf(name: string): string | undefined;
}

export function createToolPool(max = MAX_ACTIVE_TOOLS): ToolPool {
  const tools = new Map<string, ToolDef>();
  /** 工具名 -> 所属技能；L0 工具没有归属 */
  const owner = new Map<string, string>();

  function assertName(name: string): void {
    if (!NAME_RE.test(name)) throw new Error(`invalid tool name: ${name}`);
  }

  function register(tool: ToolDef): void {
    assertName(tool.name);
    if (tools.has(tool.name)) throw new Error(`duplicate tool: ${tool.name}`);
    if (tools.size + 1 > max) throw new ToolLimitError();
    tools.set(tool.name, tool);
  }

  return {
    register,

    loadSkill(skill, list) {
      if (!skill) throw new Error('invalid skill name');
      // 先整体校验再写入：中途抛错会留下"注册了一半"的脏状态
      const seen = new Set<string>();
      for (const t of list) {
        assertName(t.name);
        if (tools.has(t.name)) throw new Error(`duplicate tool: ${t.name}`);
        if (seen.has(t.name)) throw new Error(`duplicate tool in batch: ${t.name}`);
        seen.add(t.name);
      }
      if (tools.size + list.length > max) throw new ToolLimitError();
      for (const t of list) {
        tools.set(t.name, t); // 尊重调用方给的 layer（L1 技能 / L2 MCP）
        owner.set(t.name, skill);
      }
    },

    unloadSkill(skill) {
      for (const [name, by] of owner) {
        if (by === skill) {
          tools.delete(name);
          owner.delete(name);
        }
      }
    },

    active() {
      return [...tools.values()];
    },

    async invoke(name, args) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`unknown tool: ${name}`);
      return tool.run(args);
    },

    skillOf(name) {
      return owner.get(name);
    },
  };
}
