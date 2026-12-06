/**
 * 隔离模拟数据 Web 演示服务：
 * 使用独立目录 `data-demo-preview/`（绝不污染真实 `data/`），自动写入模拟持仓账本、
 * 历史情绪归因、交易计划、共同记忆、到期承诺、喂饭记录、日记与梦境，并启动 WebBridge + SSE。
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createAppRuntime } from '../src/main/appRuntime.js';
import { startWebBridge } from '../src/main/webBridge.js';

const rootDir = process.cwd();
const dataDir = process.env.PET_DEMO_DATA ?? join(rootDir, 'data-demo-preview');
const port = Number(process.env.PET_WEB_PORT || 3721);
const host = process.env.PET_WEB_HOST || '127.0.0.1';

// 每次演示启动前重置隔离目录，保证模拟数据干净可复现
rmSync(dataDir, { recursive: true, force: true });

let push: ((channel: string, payload: unknown) => void) | null = null;

const runtime = createAppRuntime({
  rootDir,
  dataDir,
  env: {}, // 离线确定性模式：演示不依赖外部 Key，响应秒级稳定
  mode: 'web',
  callbacks: {
    log: (m) => console.log(`[demo] ${m}`),
    onSprite: (state) => push?.('sprite:set', state),
    onBubble: (text) => push?.('bubble:say', text),
    onRichBubble: (bubble) => push?.('bubble:card', bubble),
    onStudioHandoff: (payload) => push?.('studio:handoff', payload),
    onSkinChange: (skin) => push?.('pet:skin', skin),
    onAppEvent: (ev) => push?.('app:event', ev),
  },
});

// 1. 开启演示数据模式 & 持仓情绪陪伴
runtime.setDemoMode(true);
await runtime.updateStockCompanionSettings({
  enabled: true,
  dropThresholdPct: 3,
  surgeThresholdPct: 4,
  dailyCap: 3,
});

// 2. 注入模拟 FIFO 持仓账本 + 自设交易计划
runtime.seedSampleLedger();
runtime.saveTradePlan({
  symbol: 'sz300750',
  name: '宁德时代',
  direction: 'buy',
  triggerPrice: 215,
  stopPrice: 198,
  targetPosition: 25,
  reason: '回踩年线分批观察，破位不扛单',
});

// 3. 注入共同记忆、偏好、近期事件与一条已到期承诺（用于演示三按钮回访）
const now = Date.now();
const m1 = runtime.addMemory({
  kind: 'fact',
  subject: '黑客松参赛',
  content: '正在打磨知乎黑客松 S3 参赛项目，把股票持仓波动接入刘看山情感陪伴',
  importance: 5,
});
runtime.updateMemory(m1.id, { pinned: true });

const m2 = runtime.addMemory({
  kind: 'preference',
  subject: '复盘风格',
  content: '复盘喜欢摆客观事实和情绪归因，不喜欢鸡汤说教，也不允许荐股',
  importance: 4,
});
runtime.updateMemory(m2.id, { pinned: true });

runtime.addMemory({
  kind: 'event',
  subject: '昨晚调试',
  content: '昨晚把持仓情绪陪伴引擎与桌宠气泡闭环全部跑通',
  importance: 4,
});

runtime.addMemory({
  kind: 'promise',
  subject: '股票复盘回答',
  content: '这周把「普通人怎样管住追高的手」那篇知乎回答补完',
  importance: 5,
  dueAt: now - 3600_000,
});

// 4. 注入喂饭记录、今日一行日记与一幅水彩梦境
runtime.feedPet('新鲜北冰洋鳕鱼');
await runtime.generateTodayDiary();
await runtime.paintDream('雪原上飘着几艘折成 K 线波纹的淡蓝纸船');

const bridge = await startWebBridge({
  runtime,
  rendererDir: join(rootDir, 'dist', 'renderer'),
  spritesDir: join(rootDir, 'pet-sprites'),
  host,
  port,
  log: (m) => console.log(`[demo] ${m}`),
});
push = bridge.broadcast;

console.log(`DEMO_READY ${bridge.url}`);

process.on('SIGINT', async () => {
  await bridge.close();
  await runtime.close();
  process.exit(0);
});
