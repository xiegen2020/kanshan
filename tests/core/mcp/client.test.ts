import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  connectInMemory, connectStdio, connectStreamableHttp, createMcpManager,
  loadMcpConfig, registerMcpTools, saveMcpConfig, toolNameOf,
  type McpHandle, type McpServerConfig,
} from '../../../src/core/mcp/client.js';
import { createToolPool, MAX_ACTIVE_TOOLS } from '../../../src/core/tools/pool.js';

function makeServer(): McpServer {
  const server = new McpServer({ name: 'demo', version: '0.1.0' });
  server.registerTool(
    'echo',
    { description: '回显一段文本', inputSchema: { text: z.string() } },
    async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }),
  );
  server.registerTool(
    'list.positions',
    { description: '返回持仓', inputSchema: {} },
    async () => ({ content: [{ type: 'text', text: '[]' }] }),
  );
  return server;
}

describe('MCP 客户端（官方 SDK）', () => {
  let server: McpServer;
  let client: Awaited<ReturnType<typeof connectInMemory>>;

  beforeAll(async () => {
    server = makeServer();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = await connectInMemory(b, 'demo');
  });

  afterAll(async () => {
    await client.close();
    await server.close();
  });

  it('listTools 拿到服务端工具', async () => {
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['echo', 'list.positions']));
  });

  it('callTool 把结果里的文本内容拼出来', async () => {
    const out = await client.callTool('echo', { text: 'hi' });
    expect(out).toBe('echo:hi');
  });

  it('工具名转成 pool 允许的格式，并加 mcp__server__ 前缀', () => {
    expect(toolNameOf('demo', 'list.positions')).toBe('mcp__demo__list_positions');
    expect(toolNameOf('my server', 'a-b c')).toBe('mcp__my_server__a_b_c');
  });

  it('registerMcpTools 注册进工具池后能直接 invoke', async () => {
    const pool = createToolPool();
    await registerMcpTools(pool, client, 'demo');
    expect(pool.active().map((t) => t.name)).toContain('mcp__demo__echo');
    expect(await pool.invoke('mcp__demo__echo', { text: 'yo' })).toBe('echo:yo');
  });

  it('调用不存在的工具时抛错，由 turn 层转成 error 回灌', async () => {
    await expect(client.callTool('nope', {})).rejects.toThrow();
  });
});

describe('MCP 边界情况', () => {
  it('清洗后撞名的工具不会互相覆盖', async () => {
    const server = new McpServer({ name: 'collide', version: '0.1.0' });
    for (const n of ['a-b', 'a_b']) {
      server.registerTool(n, { description: n, inputSchema: {} }, async () => ({
        content: [{ type: 'text', text: `from:${n}` }],
      }));
    }
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const h = await connectInMemory(b, 'collide');
    const pool = createToolPool();
    const r = await registerMcpTools(pool, h);
    expect(r.registered).toHaveLength(2);
    expect(new Set(r.registered).size).toBe(2);
    await server.close();
  });

  it('图片类内容只留摘要，绝不把 base64 塞进 prompt', async () => {
    const server = new McpServer({ name: 'img', version: '0.1.0' });
    server.registerTool('shot', { description: '截图', inputSchema: {} }, async () => ({
      content: [{ type: 'image', data: 'A'.repeat(4096), mimeType: 'image/png' }],
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const h = await connectInMemory(b, 'img');
    const out = (await h.callTool('shot', {})) as string;
    expect(out).toContain('image/png');
    expect(out.length).toBeLessThan(40);
    await server.close();
  });

  it('isError 时抛出的是可读文本，不是 [object Object]', async () => {
    const server = new McpServer({ name: 'err', version: '0.1.0' });
    server.registerTool('boom', { description: '报错', inputSchema: {} }, async () => ({
      isError: true,
      content: [{ type: 'text', text: '余额不足' }],
    }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const h = await connectInMemory(b, 'err');
    await expect(h.callTool('boom', {})).rejects.toThrow(/余额不足/);
    await server.close();
  });

  it('池子快满时只注册装得下的，并明确回报 skipped', async () => {
    const server = new McpServer({ name: 'big', version: '0.1.0' });
    for (let i = 0; i < 3; i++) {
      server.registerTool(`t${i}`, { description: `t${i}`, inputSchema: {} }, async () => ({
        content: [{ type: 'text', text: 'ok' }],
      }));
    }
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const h = await connectInMemory(b, 'big');

    const pool = createToolPool(MAX_ACTIVE_TOOLS);
    for (let i = 0; i < MAX_ACTIVE_TOOLS - 1; i++) {
      pool.register({ name: `base_${i}`, layer: 'L0', description: '', schema: { type: 'object' }, run: async () => 1 });
    }
    const r = await registerMcpTools(pool, h);
    expect(r.registered).toHaveLength(1);
    expect(r.skipped).toHaveLength(2);
    await server.close();
  });
});

describe('Streamable HTTP MCP client', () => {
  it('discovers and invokes tools over the HTTP transport with custom headers', async () => {
    const server = makeServer();
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => 'test-session',
      enableJsonResponse: true,
    });
    await server.connect(transport);
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const request = new Request(url, init);
      expect(request.url).toBe('https://mcp.example/mcp');
      expect(request.headers.get('authorization')).toBe('Bearer example');
      return transport.handleRequest(request);
    });
    vi.stubGlobal('fetch', fetch);
    let handle: McpHandle | undefined;
    try {
      handle = await connectStreamableHttp('remote', 'https://mcp.example/mcp', {
        Authorization: 'Bearer example',
      });
      expect(handle.serverName).toBe('remote');
      expect((await handle.listTools()).map((tool) => tool.name)).toEqual(['echo', 'list.positions']);
      expect(await handle.callTool('echo', { text: 'hello' })).toBe('echo:hello');
    } finally {
      await handle?.close();
      await server.close();
      vi.unstubAllGlobals();
    }
  });

  it('closes the HTTP transport if initialization fails', async () => {
    const close = vi.spyOn(StreamableHTTPClientTransport.prototype, 'close');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unavailable', { status: 503 })));
    try {
      await expect(connectStreamableHttp('remote', 'https://mcp.example/mcp')).rejects.toMatchObject({
        code: 503, message: expect.stringContaining('Unavailable'),
      });
      expect(close).toHaveBeenCalled();
    } finally {
      close.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('MCP configuration and manager', () => {
  const http: McpServerConfig = {
    name: 'remote', transport: 'http', enabled: false,
    url: 'https://mcp.example/mcp', headers: { Authorization: 'Bearer example' },
  };
  const stdio: McpServerConfig = {
    name: 'local', transport: 'stdio', enabled: true, command: 'node', args: ['mcp.js'],
  };
  let dir: string;
  let configPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zhihu-mcp-'));
    configPath = join(dir, 'settings', 'mcp.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function makeHandle(serverName: string) {
    return {
      serverName,
      listTools: vi.fn(async () => [{ name: 'echo', description: '', inputSchema: { type: 'object' } }]),
      callTool: vi.fn(async () => 'reply'),
      close: vi.fn(async () => {}),
    } satisfies McpHandle;
  }

  it('round-trips both transports and atomically replaces the complete config list', () => {
    expect(loadMcpConfig(configPath)).toEqual([]);
    saveMcpConfig(configPath, [http, stdio]);
    expect(loadMcpConfig(configPath)).toEqual([http, stdio]);
    saveMcpConfig(configPath, [stdio]);
    expect(loadMcpConfig(configPath)).toEqual([stdio]);
    expect(readdirSync(join(dir, 'settings'))).toEqual(['mcp.json']);
  });

  it('reports malformed stored configuration', () => {
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{"servers":[]}');
    expect(() => loadMcpConfig(broken)).toThrow();
  });

  it('persists upserts and wires both transports to their pool tools', async () => {
    const remote = makeHandle('remote');
    const local = makeHandle('local');
    const connectHttpFn = vi.fn<typeof connectStreamableHttp>().mockResolvedValue(remote);
    const connectStdioFn = vi.fn<typeof connectStdio>().mockResolvedValue(local);
    const pool = createToolPool();
    const manager = createMcpManager({ configPath, pool, connectHttpFn, connectStdioFn });
    manager.upsertConfig(http);
    manager.upsertConfig(stdio);
    const updated = { ...http, headers: { Authorization: 'Bearer updated' } };
    manager.upsertConfig(updated);
    expect(loadMcpConfig(configPath)).toEqual([updated, stdio]);

    const result = { registered: ['mcp__remote__echo'], skipped: [] };
    await expect(Promise.all([manager.enableServer('remote'), manager.enableServer('remote')]))
      .resolves.toEqual([result, result]);
    expect(connectHttpFn).toHaveBeenCalledExactlyOnceWith('remote', http.url, updated.headers);
    await expect(manager.enableServer('local')).resolves.toMatchObject({ registered: ['mcp__local__echo'] });
    expect(connectStdioFn).toHaveBeenCalledWith('local', 'node', ['mcp.js']);
    expect(manager.listConfigs()[0]).toMatchObject({ enabled: true, connected: true, tools: result.registered });
    expect(pool.active()[0]?.layer).toBe('L2');
    expect(await pool.invoke('mcp__remote__echo', {})).toBe('reply');

    await manager.disableServer('remote');
    expect(remote.close).toHaveBeenCalledTimes(1);
    expect(manager.listConfigs()[0]).toMatchObject({ enabled: false, connected: false, tools: [] });
    expect(loadMcpConfig(configPath)[0]?.enabled).toBe(false);
    expect(pool.active().map((tool) => tool.name)).toEqual(['mcp__local__echo']);

    await manager.removeConfig('local');
    expect(local.close).toHaveBeenCalledTimes(1);
    expect(loadMcpConfig(configPath)).toEqual([updated]);
    expect(pool.active()).toEqual([]);
  });

  it('reports registration failures, closes the handle and can retry', async () => {
    const first = makeHandle('remote');
    first.listTools.mockRejectedValueOnce(new Error('discovery unavailable'));
    const second = makeHandle('remote');
    const connectHttpFn = vi.fn<typeof connectStreamableHttp>()
      .mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const pool = createToolPool();
    const manager = createMcpManager({ configPath, pool, connectHttpFn });
    manager.upsertConfig(http);
    await expect(manager.enableServer('remote')).rejects.toThrow('discovery unavailable');
    expect(manager.listConfigs()[0]).toMatchObject({
      enabled: false, connected: false, tools: [], error: 'discovery unavailable',
    });
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(pool.active()).toEqual([]);

    await manager.enableServer('remote');
    expect(manager.listConfigs()[0]?.error).toBeUndefined();
    await manager.closeAll();
    expect(second.close).toHaveBeenCalledTimes(1);
    expect(manager.listConfigs()[0]).toMatchObject({ enabled: true, connected: false, tools: [] });
    expect(loadMcpConfig(configPath)[0]?.enabled).toBe(true);
    expect(pool.active()).toEqual([]);
  });

  it('reconnects enabled servers, skips disabled and connected servers, and reports individual failures', async () => {
    const broken = { ...http, name: 'broken', enabled: true };
    saveMcpConfig(configPath, [http, broken, stdio]);
    const connectHttpFn = vi.fn<typeof connectStreamableHttp>().mockRejectedValue(new Error('offline'));
    const connectStdioFn = vi.fn<typeof connectStdio>().mockImplementation(async () => makeHandle('local'));
    const pool = createToolPool();
    const manager = createMcpManager({ configPath, pool, connectHttpFn, connectStdioFn });
    const failed = [{ name: 'broken', error: 'offline' }];

    await expect(manager.connectEnabled()).resolves.toEqual({ connected: ['local'], failed });
    expect(pool.active().map((tool) => tool.name)).toEqual(['mcp__local__echo']);
    expect(connectHttpFn).toHaveBeenCalledExactlyOnceWith('broken', broken.url, broken.headers);
    await expect(manager.connectEnabled()).resolves.toEqual({ connected: [], failed });
    expect(connectStdioFn).toHaveBeenCalledTimes(1);
    await manager.closeAll();

    await expect(manager.connectEnabled()).resolves.toEqual({ connected: ['local'], failed });
    await manager.closeAll();
  });

  it('skips a server disabled by an operation already queued before reconnecting', async () => {
    saveMcpConfig(configPath, [stdio]);
    const connectStdioFn = vi.fn<typeof connectStdio>().mockResolvedValue(makeHandle('local'));
    const manager = createMcpManager({ configPath, pool: createToolPool(), connectStdioFn });

    const [, restored] = await Promise.all([manager.disableServer('local'), manager.connectEnabled()]);

    expect(restored).toEqual({ connected: [], failed: [] });
    expect(loadMcpConfig(configPath)).toEqual([{ ...stdio, enabled: false }]);
    expect(connectStdioFn).not.toHaveBeenCalled();
  });

  it('drops an in-flight connection when its config is replaced', async () => {
    const stale = makeHandle('remote');
    const next = makeHandle('remote');
    let finishConnection!: (handle: McpHandle) => void;
    const connection = new Promise<McpHandle>((resolve) => { finishConnection = resolve; });
    const connectHttpFn = vi.fn<typeof connectStreamableHttp>()
      .mockReturnValueOnce(connection)
      .mockResolvedValueOnce(next);
    const pool = createToolPool();
    const manager = createMcpManager({ configPath, pool, connectHttpFn });
    manager.upsertConfig(http);

    const enabling = manager.enableServer('remote');
    await vi.waitFor(() => expect(connectHttpFn).toHaveBeenCalledTimes(1));
    const updated = { ...http, url: 'https://mcp.example/new' };
    manager.upsertConfig(updated);
    finishConnection(stale);
    await expect(enabling).rejects.toThrow(/configuration changed/);
    expect(stale.close).toHaveBeenCalledTimes(1);
    expect(pool.active()).toEqual([]);
    expect(manager.listConfigs()).toEqual([{ ...updated, connected: false, tools: [] }]);

    await manager.enableServer('remote');
    expect(connectHttpFn).toHaveBeenLastCalledWith('remote', updated.url, updated.headers);
    await manager.closeAll();
  });
});
