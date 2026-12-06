import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { MAX_ACTIVE_TOOLS, type ToolPool } from '../tools/pool.js';

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface McpHandle {
  serverName: string;
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** 清洗后撞名（list.positions vs list_positions）时加稳定短哈希，别静默覆盖 */
export function toolNameOf(serverName: string, toolName: string, disambiguate = false): string {
  const base = `mcp__${clean(serverName)}__${clean(toolName)}`;
  if (!disambiguate) return base;
  const h = createHash('sha1').update(toolName).digest('hex').slice(0, 4);
  return `${base}_${h}`;
}

/** 给同一 server 的工具分配不撞名的池内名字 */
export function assignToolNames(serverName: string, toolNames: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const t of toolNames) {
    let name = toolNameOf(serverName, t);
    if (used.has(name)) name = toolNameOf(serverName, t, true);
    while (used.has(name)) name = `${name}x`;
    used.add(name);
    out.set(t, name);
  }
  return out;
}

/** 把 MCP 的 content 数组压成模型能读的东西；图片/资源只留摘要，绝不塞 base64 进 prompt */
export function flattenContent(result: unknown): unknown {
  const content = (result as { content?: unknown[] })?.content;
  if (!Array.isArray(content)) return result;

  const parts: string[] = [];
  for (const c of content) {
    const item = c as { type?: string; text?: string; mimeType?: string; data?: string };
    if (typeof item.text === 'string') {
      parts.push(item.text);
    } else if (item.type === 'image') {
      const kb = Math.round(((item.data?.length ?? 0) * 3) / 4 / 1024);
      parts.push(`[image ${item.mimeType ?? 'unknown'} ${kb}KB]`);
    } else if (item.type) {
      parts.push(`[${item.type}]`);
    }
  }
  if (!parts.length) return result;

  const joined = parts.join('\n');
  try {
    return JSON.parse(joined);
  } catch {
    return joined;
  }
}

/** 分页取完所有工具：大 server 一页装不下，只取首页会静默截断 */
async function listAllTools(client: Client): Promise<McpToolInfo[]> {
  const all: McpToolInfo[] = [];
  let cursor: string | undefined;
  do {
    const res = await client.listTools(cursor ? { cursor } : undefined);
    for (const t of res.tools) {
      all.push({
        name: t.name,
        description: t.description ?? '',
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      });
    }
    cursor = res.nextCursor;
  } while (cursor);
  return all;
}

function wrap(client: Client, serverName: string): McpHandle {
  return {
    serverName,
    listTools: () => listAllTools(client),
    async callTool(name, args) {
      const res = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content?: unknown[];
        structuredContent?: unknown;
      };
      if (res.isError) {
        const flat = flattenContent(res);
        const msg = typeof flat === 'string' ? flat : JSON.stringify(flat);
        throw new Error(msg);
      }
      return res.structuredContent ?? flattenContent(res);
    },
    close: () => client.close(),
  };
}

/** 测试用：直接接一对内存传输，不起子进程 */
export async function connectInMemory(transport: Transport, serverName: string): Promise<McpHandle> {
  const client = new Client({ name: 'zhihu-pet', version: '0.1.0' }, { capabilities: {} });
  await client.connect(transport);
  return wrap(client, serverName);
}

/**
 * 生产用：拉 stdio 子进程。
 * env 基线用 SDK 的 getDefaultEnvironment()（只带 PATH/HOME 等必需项），
 * 不让 ARK_API_KEY 这类凭证泄漏给第三方 server。
 */
export async function connectStdio(
  serverName: string,
  command: string,
  args: string[] = [],
  env?: Record<string, string>,
): Promise<McpHandle> {
  const transport = new StdioClientTransport({
    command,
    args,
    env: { ...getDefaultEnvironment(), ...(env ?? {}) },
  });
  const client = new Client({ name: 'zhihu-pet', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
  } catch (e) {
    await transport.close().catch(() => {});
    throw e;
  }
  return wrap(client, serverName);
}

export interface RegisterResult {
  registered: string[];
  skipped: string[];
  blocked?: string[];
}

export interface RegisterMcpOptions {
  readOnly?: boolean;
  allowedTools?: string[];
  blockedTools?: string[];
}

const SAFE_READ_TOOL_RE =
  /(^|[_.-])(query|list|get|read|fetch|search|info|detail|history|filled|active|positions?|holdings?|balance|funds?|assets?|account|settlement|watchlist|quote|kline|timeshare|wencai|news|report|meta)($|[_.-])/i;

const DANGEROUS_WRITE_TOOL_RE =
  /(^|[_.-])(buy|sell|cancel|order_cancel|cancel_order|place_order|submit_order|create_order|withdraw|transfer|reverse_repo|reverse_repo_buy|trade_buy|trade_sell|rh_trade_buy|rh_trade_sell|confirm_external_cancel|close_position|liquidate|execute_trade)($|[_.-])/i;

const DANGEROUS_WRITE_DESC_RE =
  /(买入下单|卖出下单|实盘下单|模拟下单|提交委托|撤销委托|撤单|国债逆回购买入|清仓卖出|市价买入|限价买入|市价卖出|限价卖出)/;

/**
 * 物理级只读护栏：判定某个 MCP 工具是否属于资金/下单/撤单类危险写操作。
 * 对纯查询类工具（如 order_query / orders_filled / holding_query / balance）绝不误伤。
 */
export function isBlockedWriteTool(toolName: string, description = ''): boolean {
  const cleanName = toolName.trim().toLowerCase();
  if (DANGEROUS_WRITE_TOOL_RE.test(cleanName)) return true;
  if (SAFE_READ_TOOL_RE.test(cleanName)) return false;
  return DANGEROUS_WRITE_DESC_RE.test(description);
}

/**
 * 把某个 MCP server 的工具批量注册进池（L2）。
 * 池子有 20 个硬上限：装不下就只取前 N 个并明确回报 skipped，别整体失败。
 * 开启 readOnly 时，在进入 ToolPool 前物理剔除所有买卖/撤单/资金写工具。
 */
export async function registerMcpTools(
  pool: ToolPool,
  handle: McpHandle,
  skill = handle.serverName,
  opts?: RegisterMcpOptions,
): Promise<RegisterResult> {
  const allTools = await handle.listTools();
  const allowedSet = opts?.allowedTools?.length ? new Set(opts.allowedTools) : null;
  const blockedSet = opts?.blockedTools?.length ? new Set(opts.blockedTools) : null;

  const tools: McpToolInfo[] = [];
  const blocked: string[] = [];
  for (const t of allTools) {
    const explicitlyBlocked = blockedSet?.has(t.name) ?? false;
    const notAllowed = allowedSet ? !allowedSet.has(t.name) : false;
    const writeBlocked = Boolean(opts?.readOnly) && isBlockedWriteTool(t.name, t.description);
    if (explicitlyBlocked || notAllowed || writeBlocked) {
      blocked.push(t.name);
      continue;
    }
    tools.push(t);
  }

  const names = assignToolNames(
    handle.serverName,
    tools.map((t) => t.name),
  );

  const available = Math.max(0, MAX_ACTIVE_TOOLS - pool.active().length);
  const take = tools.slice(0, available);
  const skipped = tools.slice(available).map((t) => t.name);

  if (!take.length && tools.length > 0) {
    throw new Error(
      `MCP ${handle.serverName} 有 ${tools.length} 个工具，但池子已满（上限 ${MAX_ACTIVE_TOOLS}），先卸载其他技能`,
    );
  }

  if (take.length) {
    pool.loadSkill(
      skill,
      take.map((t) => ({
        name: names.get(t.name)!,
        layer: 'L2' as const,
        description: t.description || `${handle.serverName} 的 ${t.name}`,
        schema: t.inputSchema as never,
        run: (args: unknown) => handle.callTool(t.name, (args ?? {}) as Record<string, unknown>),
      })),
    );
  }

  return {
    registered: take.map((t) => names.get(t.name)!),
    skipped,
    ...(blocked.length ? { blocked } : {}),
  };
}

export async function connectStreamableHttp(
  serverName: string,
  url: string,
  headers?: Record<string, string>,
): Promise<McpHandle> {
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
  const client = new Client({ name: 'zhihu-pet', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
  } catch (error) {
    await transport.close().catch(() => {});
    throw error;
  }
  return wrap(client, serverName);
}

const serverConfigSchema = z.object({
  name: z.string().min(1),
  transport: z.enum(['stdio', 'http']),
  enabled: z.boolean(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  readOnly: z.boolean().optional(),
  allowedTools: z.array(z.string()).optional(),
  blockedTools: z.array(z.string()).optional(),
});
const configListSchema = z.array(serverConfigSchema);

export type McpServerConfig = z.infer<typeof serverConfigSchema>;

export function loadMcpConfig(filePath: string): McpServerConfig[] {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return configListSchema.parse(JSON.parse(content));
}

export function saveMcpConfig(filePath: string, list: McpServerConfig[]): void {
  const content = JSON.stringify(configListSchema.parse(list), null, 2) + '\n';
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = filePath + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmpPath, content, { flag: 'wx', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (error) {
    try { rmSync(tmpPath, { force: true }); } catch { /* Keep the original error. */ }
    throw error;
  }
}

export function createMcpManager(opts: {
  configPath: string;
  pool: ToolPool;
  connectStdioFn?: typeof connectStdio;
  connectHttpFn?: typeof connectStreamableHttp;
}) {
  const { configPath, pool, connectStdioFn = connectStdio, connectHttpFn = connectStreamableHttp } = opts;
  let configs = new Map(loadMcpConfig(configPath).map((config) => [config.name, config]));
  const connections = new Map<
    string,
    { config: McpServerConfig; handle: McpHandle; result: RegisterResult; rawTools: McpToolInfo[] }
  >();
  const errors = new Map<string, string>();
  let pending: Promise<unknown> = Promise.resolve();

  // Registration and teardown share a pool, so wait for the previous operation to settle.
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = pending.then(operation, operation);
    pending = next;
    return next;
  }

  const skillName = (name: string) => 'mcp:' + name;

  function persist(name: string, config?: McpServerConfig): void {
    const next = new Map(configs);
    if (config) next.set(name, config);
    else next.delete(name);
    saveMcpConfig(configPath, [...next.values()]);
    configs = next;
    errors.delete(name);
  }

  function requireConfig(name: string): McpServerConfig {
    const config = configs.get(name);
    if (!config) throw new Error('Unknown MCP server: ' + name);
    return config;
  }

  async function open(config: McpServerConfig): Promise<McpHandle> {
    if (config.transport === 'stdio') {
      if (!config.command?.trim()) throw new Error('MCP stdio command is required');
      return config.env && Object.keys(config.env).length
        ? connectStdioFn(config.name, config.command, config.args ?? [], config.env)
        : connectStdioFn(config.name, config.command, config.args ?? []);
    }
    if (!config.url?.trim()) throw new Error('MCP HTTP URL is required');
    return connectHttpFn(config.name, config.url, config.headers);
  }

  async function disconnect(name: string): Promise<void> {
    const connection = connections.get(name);
    if (!connection) return;
    connections.delete(name);
    pool.unloadSkill(skillName(name));
    await connection.handle.close();
  }

  async function enableServer(name: string): Promise<RegisterResult> {
    const config = requireConfig(name);
    const current = connections.get(name);
    if (current?.config === config) return structuredClone(current.result);
    let handle: McpHandle | undefined;
    let result: RegisterResult | undefined;
    try {
      await disconnect(name);
      handle = await open(config);
      if (configs.get(name) !== config) throw new Error('MCP configuration changed during connection');
      const rawTools = await handle.listTools();
      result = await registerMcpTools(
        pool,
        { ...handle, listTools: async () => rawTools },
        skillName(name),
        {
          readOnly: config.readOnly,
          allowedTools: config.allowedTools,
          blockedTools: config.blockedTools,
        },
      );
      if (configs.get(name) !== config) throw new Error('MCP configuration changed during connection');

      const enabled = config.enabled ? config : { ...config, enabled: true };
      if (enabled !== config) persist(name, enabled);
      errors.delete(name);
      connections.set(name, { config: enabled, handle, result, rawTools });
      return structuredClone(result);
    } catch (error) {
      if (result) pool.unloadSkill(skillName(name));
      if (handle) await handle.close().catch(() => {});
      if (configs.get(name) === config) {
        errors.set(name, error instanceof Error ? error.message : String(error));
      }
      throw error;
    }
  }

  return {
    listConfigs(): Array<
      McpServerConfig & { connected: boolean; tools: string[]; blockedTools?: string[]; error?: string }
    > {
      return [...configs.values()].map((config) => {
        const connection = connections.get(config.name);
        const error = errors.get(config.name);
        const blocked = connection?.result.blocked ?? [];
        return {
          ...structuredClone(config),
          connected: connection !== undefined,
          tools: connection ? [...connection.result.registered] : [],
          ...(blocked.length ? { blockedTools: [...blocked] } : {}),
          ...(error === undefined ? {} : { error }),
        };
      });
    },

    listServerRawTools(name: string): McpToolInfo[] {
      const connection = connections.get(name);
      return connection ? structuredClone(connection.rawTools) : [];
    },

    getBlockedTools(name: string): string[] {
      const connection = connections.get(name);
      return connection?.result.blocked ? [...connection.result.blocked] : [];
    },

    async callServerTool(name: string, rawToolName: string, args: Record<string, unknown> = {}): Promise<unknown> {
      const connection = connections.get(name);
      if (!connection) throw new Error(`MCP 服务器「${name}」尚未连接`);
      const toolInfo = connection.rawTools.find((t) => t.name === rawToolName);
      if (
        (connection.config.readOnly && isBlockedWriteTool(rawToolName, toolInfo?.description ?? '')) ||
        connection.config.blockedTools?.includes(rawToolName) ||
        (connection.config.allowedTools?.length && !connection.config.allowedTools.includes(rawToolName))
      ) {
        throw new Error(`只读护栏已拦截危险工具：${rawToolName}`);
      }
      return connection.handle.callTool(rawToolName, args);
    },

    upsertConfig(config: McpServerConfig): void {
      const validated = serverConfigSchema.parse(config);
      persist(validated.name, validated);
    },

    removeConfig(name: string): Promise<void> {
      return enqueue(async () => {
        if (!configs.has(name)) return;
        persist(name);
        await disconnect(name);
      });
    },

    enableServer(name: string): Promise<RegisterResult> {
      return enqueue(() => enableServer(name));
    },

    connectEnabled(): Promise<{ connected: string[]; failed: Array<{ name: string; error: string }> }> {
      return enqueue(async () => {
        const connected: string[] = [];
        const failed: Array<{ name: string; error: string }> = [];
        for (const { name } of configs.values()) {
          if (!configs.get(name)?.enabled || connections.has(name)) continue;
          try {
            await enableServer(name);
            connected.push(name);
          } catch (error) {
            failed.push({ name, error: error instanceof Error ? error.message : String(error) });
          }
        }
        return { connected, failed };
      });
    },

    disableServer(name: string): Promise<void> {
      return enqueue(async () => {
        const config = requireConfig(name);
        persist(name, { ...config, enabled: false });
        await disconnect(name);
      });
    },

    closeAll(): Promise<void> {
      return enqueue(async () => {
        const outcomes = await Promise.allSettled([...connections.keys()].map(disconnect));
        const failures = outcomes.flatMap((outcome) => outcome.status === 'rejected' ? [outcome.reason] : []);
        if (failures.length) throw new AggregateError(failures, 'Failed to close MCP servers');
      });
    },
  };
}
