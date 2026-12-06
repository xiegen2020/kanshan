declare module 'ws' {
  export interface WebSocketOptions {
    headers?: Record<string, string>;
    [k: string]: unknown;
  }
  export class WebSocket {
    static readonly OPEN: number;
    static readonly CLOSED: number;
    constructor(url: string, options?: WebSocketOptions);
    readyState: number;
    on(event: 'open', cb: () => void): void;
    on(event: 'message', cb: (data: unknown, isBinary: boolean) => void): void;
    on(event: 'close', cb: (code: number, reason: Buffer) => void): void;
    on(event: 'error', cb: (err: Error) => void): void;
    send(data: unknown): void;
    close(): void;
    terminate(): void;
  }
  export class WebSocketServer {
    constructor(options: { host?: string; port?: number; server?: unknown });
    on(event: 'connection', cb: (ws: WebSocket, req: unknown) => void): void;
    on(event: 'listening', cb: () => void): void;
    on(event: 'error', cb: (err: Error) => void): void;
    address(): { port: number } | string | null;
    close(cb?: () => void): void;
    clients: Set<WebSocket>;
  }
  export default WebSocket;
}
