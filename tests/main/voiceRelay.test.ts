import { describe, it, expect, afterEach } from 'vitest';
import { WebSocketServer } from 'ws';
import { startVoiceRelay, buildRelayHeaders } from '../../src/main/voiceRelay.js';

let closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers) c();
  closers = [];
});

/** 假上游：记录收到的头部，原样回显消息 */
function startFakeUpstream() {
  return new Promise<{ port: number; seenHeaders: () => Record<string, string>; sawBinary: () => boolean; close: () => void }>((resolve) => {
    let headers: Record<string, string> = {};
    let binary = false;
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.on('connection', (ws, req) => {
      const r = req as { headers?: Record<string, string> };
      headers = r.headers ?? {};
      ws.on('message', (data: unknown, isBinary: boolean) => {
        if (isBinary) binary = true; // 服务端只吃文本帧，转发成二进制会被静默丢弃
        ws.send(typeof data === 'string' ? data : String(data));
      });
    });
    wss.on('listening', () => {
      const addr = wss.address() as { port: number };
      resolve({
        port: addr.port,
        seenHeaders: () => headers,
        sawBinary: () => binary,
        close: () => wss.close(),
      });
    });
  });
}

function connect(url: string) {
  const { WebSocket } = require('ws') as typeof import('ws');
  const ws = new WebSocket(url);
  return ws;
}

describe('buildRelayHeaders', () => {
  it('用 AppID + AccessToken + ResourceId 三件套', () => {
    expect(buildRelayHeaders({ appId: '123', accessToken: 'tok', resourceId: 'volc.speech.dialog' })).toEqual({
      'X-Api-App-ID': '123',
      'X-Api-Access-Key': 'tok',
      'X-Api-Resource-Id': 'volc.speech.dialog',
    });
  });

  it('resourceId 缺省用 dialog', () => {
    expect(buildRelayHeaders({ appId: '1', accessToken: 't' })['X-Api-Resource-Id']).toBe('volc.speech.dialog');
  });
});

describe('startVoiceRelay', () => {
  it('把客户端消息原样转发给上游，并带上鉴权头', async () => {
    const upstream = await startFakeUpstream();
    closers.push(upstream.close);

    const relay = await startVoiceRelay({
      upstreamUrl: `ws://127.0.0.1:${upstream.port}/probe`,
      auth: { appId: 'app', accessToken: 'tok' },
    });
    closers.push(() => void relay.close());

    const client = connect(relay.url);
    closers.push(() => client.terminate());

    const echoed = await new Promise<string>((resolve, reject) => {
      client.on('open', () => client.send(JSON.stringify({ type: 'session.create' })));
      client.on('message', (d: unknown) => resolve(String(d)));
      client.on('error', reject);
      setTimeout(() => reject(new Error('timeout')), 3000);
    });

    expect(echoed).toContain('session.create');
    expect(upstream.sawBinary()).toBe(false);
    expect(upstream.seenHeaders()['x-api-app-id']).toBe('app');
    expect(upstream.seenHeaders()['x-api-access-key']).toBe('tok');
  });

  it('上游拒连时客户端收到关闭，不会永远挂着', async () => {
    const relay = await startVoiceRelay({
      upstreamUrl: 'ws://127.0.0.1:1/nope',
      auth: { appId: 'a', accessToken: 'b' },
    });
    closers.push(() => void relay.close());

    const client = connect(relay.url);
    closers.push(() => client.terminate());

    const closed = await new Promise<boolean>((resolve) => {
      client.on('close', () => resolve(true));
      client.on('error', () => resolve(true));
      setTimeout(() => resolve(false), 4000);
    });
    expect(closed).toBe(true);
  });
});
