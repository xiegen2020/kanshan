import { WebSocket, WebSocketServer } from 'ws';

export interface RelayAuth {
  appId: string;
  accessToken: string;
  resourceId?: string;
}

/**
 * openspeech 的鉴权只认请求头（X-Api-App-ID / X-Api-Access-Key / X-Api-Resource-Id），
 * 而浏览器 WebSocket 不能自定义头 —— 所以在本机起一个中继：
 * 渲染端连本机 ws（无鉴权），主进程带头上游。
 */
export function buildRelayHeaders(auth: RelayAuth): Record<string, string> {
  return {
    'X-Api-App-ID': auth.appId,
    'X-Api-Access-Key': auth.accessToken,
    'X-Api-Resource-Id': auth.resourceId ?? 'volc.speech.dialog',
  };
}

/** ws 收到的是 Buffer，Seeduplex 服务端只认文本帧 JSON，必须转 string */
function asText(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  return String(data);
}

export interface RelayOptions {
  upstreamUrl: string;
  auth: RelayAuth;
  /** 可选自定义请求头（例如 SAUC v3 ASR 使用 X-Api-App-Key + X-Api-Connect-Id） */
  headers?: Record<string, string>;
  /** 默认 false（JSON 文本帧）；true 时原样转发二进制帧（用于 SAUC ASR） */
  binary?: boolean;
  /** 本机路由路径，默认 '/duplex' */
  path?: string;
  log?: (msg: string) => void;
}

export interface Relay {
  url: string;
  close(): Promise<void>;
}

export async function startVoiceRelay(opts: RelayOptions): Promise<Relay> {
  const headers = opts.headers ?? buildRelayHeaders(opts.auth);
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const sockets = new Set<WebSocket>();
  const binary = Boolean(opts.binary);

  wss.on('connection', (client) => {
    sockets.add(client);
    const upstream = new WebSocket(opts.upstreamUrl, { headers });
    sockets.add(upstream);
    const buffered: unknown[] = [];
    let upstreamOpen = false;

    upstream.on('open', () => {
      upstreamOpen = true;
      for (const m of buffered.splice(0)) upstream.send(m as string | Buffer);
      opts.log?.('relay upstream open');
    });
    upstream.on('message', (data) => {
      if (client.readyState !== WebSocket.OPEN) return;
      client.send(binary ? (data as Buffer) : asText(data));
    });
    upstream.on('close', (code) => {
      opts.log?.(`relay upstream closed ${code}`);
      try {
        client.close();
      } catch {}
    });
    upstream.on('error', (e) => {
      opts.log?.(`relay upstream error ${e.message}`);
      try {
        client.close();
      } catch {}
    });

    client.on('message', (data) => {
      const payload = binary ? (data as Buffer) : asText(data);
      if (upstreamOpen) upstream.send(payload);
      else buffered.push(payload);
    });
    client.on('close', () => {
      sockets.delete(client);
      try {
        upstream.close();
      } catch {}
      sockets.delete(upstream);
    });
    client.on('error', () => {
      try {
        upstream.terminate();
      } catch {}
    });
  });

  await new Promise<void>((resolve) => wss.on('listening', () => resolve()));
  const addr = wss.address() as { port: number };
  const route = opts.path ?? '/duplex';
  opts.log?.(`relay listening 127.0.0.1:${addr.port}${route} -> ${opts.upstreamUrl}`);

  return {
    url: `ws://127.0.0.1:${addr.port}${route}`,
    close: async () => {
      for (const s of sockets) {
        try {
          s.terminate();
        } catch {}
      }
      sockets.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
