const { spawn } = require('node:child_process');
const { createReadStream } = require('node:fs');
const { stat } = require('node:fs/promises');
const { createServer } = require('node:http');
const { extname, join } = require('node:path');

const url = 'http://127.0.0.1:4173';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  let path;
  try {
    path = decodeURIComponent(new URL(req.url, url).pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (path === '/') path = '/index.html';
  if (path !== '/index.html' && !/^\/(?:assets|pet-sprites)(?:\/[\w.-]+)+$/.test(path)) {
    res.writeHead(404).end();
    return;
  }
  if (path.split('/').some((part) => part === '.' || part === '..')) {
    res.writeHead(404).end();
    return;
  }

  const file = join(__dirname, path.slice(1));
  const info = await stat(file).catch(() => null);
  const type = types[extname(file).toLowerCase()];
  if (!info?.isFile() || !type) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }
});

server.on('error', (error) => {
  console.error(`Could not start the demo on ${url}: ${error.message}`);
  process.exitCode = 1;
});
server.listen(4173, '127.0.0.1', () => {
  console.log(`Kanshan offline demo: ${url}\nClose this window to stop the preview.`);
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', windowsHide: true });
  browser.on('error', (error) => console.error(`Open ${url} in your browser: ${error.message}`));
  browser.unref();
});
