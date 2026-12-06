import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const modules = join(root, 'node_modules');
const outDir = resolve(root, 'dist', 'cloud-web');
const workerOutDir = resolve(root, 'dist', 'worker');

function copySprites(destination) {
  const source = join(root, 'pet-sprites');
  mkdirSync(destination, { recursive: true });
  for (const dir of ['anime', 'dreams', 'foods', 'covers', 'demo', 'audio']) {
    cpSync(join(source, dir), join(destination, dir), {
      recursive: true,
      filter: (path) => {
        const name = basename(path);
        const stat = lstatSync(path);
        return !name.startsWith('.') && (stat.isDirectory() || (stat.isFile()
          && (/\.(?:png|jpe?g|webp|gif|svg)$/i.test(name)
            || ((dir === 'demo' || dir === 'audio') && /\.mp3$/i.test(name))
            || (dir === 'covers' && /^(?:cover_3d_call|cover_3d_talk|cover_pixar)\.mp4$/i.test(name)))
          && !/^(?:_|kanshan_|layer_).*\.png$/i.test(name)));
      },
    });
  }
  for (const file of ['spritesheet.png', 'manifest.json', 'base48.png', 'props_back.png', 'props_front.png']) {
    cpSync(join(source, file), join(destination, file));
  }
}

console.log('1/3 Building Cloud Web frontend...');
execFileSync(process.execPath, [join(modules, 'vite/bin/vite.js'), 'build', '--config', 'vite.cloud-web.config.ts'], {
  cwd: root,
  stdio: 'inherit',
});

const indexPath = join(outDir, 'index.html');
const studioHtmlPath = join(outDir, 'studio.html');
if (!existsSync(indexPath) && existsSync(studioHtmlPath)) {
  renameSync(studioHtmlPath, indexPath);
}
const html = readFileSync(indexPath, 'utf8');
writeFileSync(
  indexPath,
  html.replace(/<title>[^<]*<\/title>/, '<title>刘看山 · 知乎桌面学伴</title>'),
  'utf8',
);

console.log('2/3 Copying pet-sprites into dist/cloud-web/pet-sprites...');
copySprites(join(outDir, 'pet-sprites'));

console.log('3/3 Bundling Cloudflare Worker (worker/index.ts -> dist/worker/index.js)...');
mkdirSync(workerOutDir, { recursive: true });
await esbuild({
  entryPoints: [join(root, 'worker', 'index.ts')],
  outfile: join(workerOutDir, 'index.js'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  conditions: ['workerd', 'worker', 'browser', 'import'],
  mainFields: ['module', 'main'],
  minify: false,
  sourcemap: false,
  logLevel: 'info',
});

console.log('Done! Cloud Web assets at dist/cloud-web and Worker bundle at dist/worker/index.js');
