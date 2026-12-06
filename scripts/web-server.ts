import { join } from 'node:path';
import { createAppRuntime } from '../src/main/appRuntime.js';
import { startWebBridge } from '../src/main/webBridge.js';

const rootDir = process.cwd();
const dataDir = process.env.PET_DATA ?? join(rootDir, 'data');
const port = Number(process.env.PET_WEB_PORT || 3721);
const host = process.env.PET_WEB_HOST || '127.0.0.1';

let push: ((channel: string, payload: unknown) => void) | null = null;

const runtime = createAppRuntime({
  rootDir,
  dataDir,
  env: process.env,
  mode: 'web',
  callbacks: {
    log: (m) => console.log(`[web] ${m}`),
    onSprite: (state) => push?.('sprite:set', state),
    onBubble: (text) => push?.('bubble:say', text),
    onRichBubble: (bubble) => push?.('bubble:card', bubble),
    onStudioHandoff: (payload) => push?.('studio:handoff', payload),
    onSkinChange: (skin) => push?.('pet:skin', skin),
    onAppEvent: (ev) => push?.('app:event', ev),
  },
});

const bridge = await startWebBridge({
  runtime,
  rendererDir: join(rootDir, 'dist', 'renderer'),
  spritesDir: join(rootDir, 'pet-sprites'),
  host,
  port,
  log: (m) => console.log(`[web] ${m}`),
});
push = bridge.broadcast;

void runtime.reconnectMcpServers().then((r) => {
  if (r.connected.length || r.failed.length) {
    console.log(`[web] mcp auto-reconnect ok=[${r.connected.join(',')}] fail=[${r.failed.map((f) => f.name).join(',')}]`);
  }
});

console.log(`刘看山 Web 体验版已启动: ${bridge.url}`);
process.on('SIGINT', async () => {
  await bridge.close();
  await runtime.close();
  process.exit(0);
});
