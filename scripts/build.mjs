import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const outDir = resolve(process.env.PET_BUILD_OUT_DIR || 'dist');
const mainDir = resolve(outDir, 'main');
const rendererDir = resolve(outDir, 'renderer');
mkdirSync(mainDir, { recursive: true });
mkdirSync(rendererDir, { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'minisearch', 'node:sqlite', '@paymoapp/active-window'],
  logLevel: 'info',
};

await Promise.all([
  build({ ...common, entryPoints: ['src/main/index.ts'], outfile: resolve(mainDir, 'index.cjs') }),
  build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: resolve(mainDir, 'preload.cjs') }),
  // 渲染端实时语音 + ASR 桥：浏览器包，打成 IIFE 直接挂在 pet/studio 页面
  build({
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    entryPoints: ['src/renderer/voice.ts'],
    outfile: resolve(rendererDir, 'voice.js'),
    logLevel: 'info',
  }),
]);

// 如果 React 渲染器入口已就绪，则执行 Vite 构建
if (existsSync(resolve('src/renderer/studio.html')) && existsSync(resolve('src/renderer/studio/main.tsx'))) {
  const viteBin = resolve('node_modules/vite/bin/vite.js');
  execFileSync(process.execPath, [viteBin, 'build', '--outDir', rendererDir], { stdio: 'inherit' });
}
