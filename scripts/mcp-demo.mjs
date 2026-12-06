#!/usr/bin/env node
/** 本地 MCP server（官方 SDK），用来证明底层的 L2 通道真的能跑：stdio 子进程 + 工具调用 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'demo', version: '0.1.0' });

server.registerTool(
  'echo',
  { description: '回显一段文本，用于验证 MCP 链路', inputSchema: { text: z.string() } },
  async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }),
);

server.registerTool(
  'now',
  { description: '返回当前时间（ISO）', inputSchema: {} },
  async () => ({ content: [{ type: 'text', text: new Date().toISOString() }] }),
);

await server.connect(new StdioServerTransport());
