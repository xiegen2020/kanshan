import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const release = resolve(root, 'release');
const modules = join(root, 'node_modules');
const flags = process.argv.slice(2);
if (flags.some((flag) => flag !== '--web' && flag !== '--desktop')) {
  throw new Error('Usage: node scripts/package-offline.mjs [--web] [--desktop]');
}
const web = flags.length === 0 || flags.includes('--web');
const desktop = flags.length === 0 || flags.includes('--desktop');
if (process.platform !== 'win32' || (desktop && process.arch !== 'x64')) {
  throw new Error('Packaging requires Windows, with x64 Node.js and Windows x64 Electron for the desktop package.');
}

mkdirSync(release, { recursive: true });
if (realpathSync(release) !== join(realpathSync(root), 'release')) {
  throw new Error(`Release directory must be inside the workspace: ${release}`);
}

function checkOutputDir(dir) {
  if (dirname(dir) !== release || (existsSync(dir) && realpathSync(dir) !== dir)) {
    throw new Error(`Unexpected output directory: ${dir}`);
  }
}

function run(command, args, env = process.env) {
  execFileSync(command, args, { cwd: root, env, stdio: 'inherit' });
}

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

function writeWindowsText(path, lines) {
  writeFileSync(path, `${lines.join('\r\n')}\r\n`, 'utf8');
}

function zip(dir) {
  const archive = `${dir}.zip`;
  run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; Compress-Archive -LiteralPath $env:KANSHAN_ARCHIVE_SOURCE -DestinationPath $env:KANSHAN_ARCHIVE_PATH -Force",
  ], { ...process.env, KANSHAN_ARCHIVE_SOURCE: dir, KANSHAN_ARCHIVE_PATH: archive });
  return { dir, archive, size: statSync(archive).size };
}

function buildWeb() {
  const dir = join(release, 'kanshan-offline-web');
  checkOutputDir(dir);
  console.log('\nBuilding the static browser demo');
  run(process.execPath, [join(modules, 'vite/bin/vite.js'), 'build', '--config', 'vite.web-demo.config.ts']);

  const index = join(dir, 'index.html');
  if (!existsSync(index)) renameSync(join(dir, 'studio.html'), index);
  const html = readFileSync(index, 'utf8');
  writeFileSync(index, html.replace(/<title>[^<]*<\/title>/, '<title>刘看山 · 知乎桌面伙伴（浏览器离线体验版）</title>'));
  copySprites(join(dir, 'pet-sprites'));

  for (const file of ['preview.cjs', 'preview.ps1']) {
    cpSync(join(root, 'scripts/offline-web', file), join(dir, file));
  }
  writeWindowsText(join(dir, '启动浏览器Demo.cmd'), [
    '@echo off',
    'setlocal',
    'where node.exe >nul 2>&1',
    'if errorlevel 1 (',
    '  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0preview.ps1"',
    ') else (',
    '  node.exe "%~dp0preview.cjs"',
    ')',
    'if errorlevel 1 pause',
  ]);
  writeWindowsText(join(dir, 'README-部署说明.txt'), [
    '\uFEFF刘看山 · 知乎桌面伙伴（浏览器离线体验版）',
    '',
    'Windows 本地预览',
    '解压 ZIP，双击「启动浏览器Demo.cmd」。脚本会在 http://127.0.0.1:4173 启动静态预览并打开默认浏览器。',
    '有 Node.js 时使用 Node.js，否则使用 Windows PowerShell。关闭预览窗口即可停止服务。',
    '',
    '静态部署',
    '发布 index.html、assets/ 和 pet-sprites/，并保持相对路径。无需构建命令、后端、环境变量或 API 密钥。',
    'Cloudflare Pages：创建 Direct Upload 项目，上传上述文件和目录。',
    'https://developers.cloudflare.com/pages/get-started/direct-upload/',
    'GitHub Pages：将上述文件放在 Pages 发布目录的根目录，入口为 index.html。',
    'https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site',
    'Netlify：通过手动部署上传包含上述文件的目录。',
    'https://docs.netlify.com/start/quickstarts/netlify-drop-quickstart/',
    '知乎 AiWorks：先在任一静态托管平台部署上述文件，再在作品提交时填写公网体验链接。',
    '',
    '演示内容使用预置样本，语音通话为模拟。操作记录保存在当前浏览器，菜单中可重置离线演示。',
  ]);
  return zip(dir);
}

const runtimeFiles = {
  minisearch: ['package.json', 'dist', 'LICENSE.txt'],
  '@paymoapp/active-window': ['package.json', 'dist', 'prebuilds/win32-x64', 'LICENSE'],
  'node-gyp-build': ['package.json', 'index.js', 'node-gyp-build.js', 'bin.js', 'build-test.js', 'optional.js', 'LICENSE'],
};

function copyRuntimeModules(appDir) {
  const requireFromApp = createRequire(join(appDir, 'package.json'));
  for (const [name, files] of Object.entries(runtimeFiles)) {
    const source = join(modules, name);
    const destination = join(appDir, 'node_modules', name);
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!Object.hasOwn(runtimeFiles, dependency)) {
          throw new Error(`Unexpected runtime dependency: ${name} -> ${dependency}`);
        }
      }
    }
    mkdirSync(destination, { recursive: true });
    for (const file of files) cpSync(join(source, file), join(destination, file), { recursive: true });
    if (!requireFromApp.resolve(name).startsWith(`${destination}\\`)) {
      throw new Error(`Runtime module did not resolve inside the package: ${name}`);
    }
  }
}

function buildDesktop() {
  const dir = join(release, 'kanshan-offline-desktop-win-x64');
  checkOutputDir(dir);
  console.log('\nBuilding the Windows x64 portable demo');

  const electronDist = join(modules, 'electron/dist');
  const electronExe = readFileSync(join(electronDist, 'electron.exe'));
  if (electronExe.readUInt16LE(electronExe.readUInt32LE(0x3c) + 4) !== 0x8664) {
    throw new Error('The installed Electron distribution is not Windows x64.');
  }
  const appDir = join(dir, 'resources/app');
  const buildDir = mkdtempSync(join(release, '.desktop-build-'));
  try {
    // A fresh build excludes stale output from earlier local builds.
    const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
    const dist = join(buildDir, 'dist');
    run(process.execPath, [npmCli, 'run', 'build'], { ...process.env, PET_BUILD_OUT_DIR: dist });
    checkOutputDir(dir);
    rmSync(dir, { recursive: true, force: true });
    cpSync(electronDist, dir, { recursive: true });
    renameSync(join(dir, 'electron.exe'), join(dir, 'KanshanPetDemo.exe'));
    rmSync(join(dir, 'resources/default_app.asar'), { force: true });
    cpSync(dist, join(appDir, 'dist'), { recursive: true });
  } finally {
    checkOutputDir(buildDir);
    rmSync(buildDir, { recursive: true, force: true });
  }
  writeFileSync(join(appDir, 'package.json'), `${JSON.stringify({
    name: 'zhihu-pet-offline-demo',
    version: '0.1.0',
    private: true,
    type: 'module',
    main: 'dist/main/index.cjs',
  }, null, 2)}\n`);
  writeFileSync(join(appDir, 'offline-demo.flag'), 'offline-demo=1\n');

  for (const file of ['comments.json', 'hot.json']) {
    cpSync(join(root, 'fixtures', file), join(appDir, 'fixtures', file));
  }
  const skills = join(root, 'skills');
  if (existsSync(skills)) {
    for (const entry of readdirSync(skills, { withFileTypes: true })) {
      const file = join(entry.name, 'SKILL.md');
      if (entry.isDirectory() && existsSync(join(skills, file))) {
        cpSync(join(skills, file), join(appDir, 'skills', file));
      }
    }
  }
  copySprites(join(appDir, 'pet-sprites'));
  copyRuntimeModules(appDir);
  writeWindowsText(join(dir, 'README-运行说明.txt'), [
    '\uFEFF刘看山 · 知乎桌面伙伴（Windows x64 便携离线体验版）',
    '',
    '完整解压 ZIP，然后双击 KanshanPetDemo.exe。桌宠和工作室会自动打开。',
    '首次运行会生成知乎、草稿、记忆、日记漫画和模拟持仓等示例，可试着对刘看山说「看看我的评论区」。',
    '随包提供 Electron 运行时。无需安装 Node.js，无需配置 API 密钥。',
    '运行时数据保存于 %APPDATA%\\zhihu-pet-offline-demo\\pet-offline-demo。',
  ]);
  return zip(dir);
}

const results = [];
if (web) results.push(buildWeb());
if (desktop) results.push(buildDesktop());
console.log('\nOffline demo packages');
for (const { dir, archive, size } of results) {
  console.log(`  ${dir}\n  ${archive} (${(size / 1_000_000).toFixed(2)} MB)`);
}
