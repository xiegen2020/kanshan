#!/usr/bin/env node
/**
 * 语音凭证体检：对 Seeduplex 端点做一次 WebSocket 握手，把真实 HTTP 状态与错误码打出来。
 * SDK 只会说 "failed to start"，看着像网络问题，实际多半是凭证方式不对。
 *
 * 用法：
 *   node scripts/voice-probe.mjs <api_key>
 *   node scripts/voice-probe.mjs <appid> <access_token>
 */
import WebSocket from 'ws';

const [a, b] = process.argv.slice(2);
if (!a) {
  console.error('用法：node scripts/voice-probe.mjs <api_key> | <appid> <access_token>');
  process.exit(2);
}

const HOST = 'openspeech.bytedance.com';
const PATHS = ['/api/v3/duplex/realtime/dialogue', '/api/v3/realtime/dialogue'];
const RESOURCE_IDS = ['volc.speech.dialog', 'volc.speech.realtime'];

function buildCases() {
  const cases = [];
  if (!b) {
    for (const p of PATHS) {
      cases.push({ name: `query api_key ${p}`, url: `wss://${HOST}${p}?api_key=${encodeURIComponent(a)}`, headers: {} });
      cases.push({ name: `header X-Api-Key ${p}`, url: `wss://${HOST}${p}`, headers: { 'X-Api-Key': a } });
    }
    return cases;
  }

  // appid + access token 的几种官方写法
  for (const p of PATHS) {
    cases.push({
      name: `query appid+token ${p}`,
      url: `wss://${HOST}${p}?appid=${encodeURIComponent(a)}&token=${encodeURIComponent(b)}`,
      headers: {},
    });
    for (const rid of RESOURCE_IDS) {
      cases.push({
        name: `hdr AppID/AccessKey ${rid}`,
        url: `wss://${HOST}${p}`,
        headers: { 'X-Api-App-ID': a, 'X-Api-Access-Key': b, 'X-Api-Resource-Id': rid },
      });
      cases.push({
        name: `hdr Bearer; token ${rid}`,
        url: `wss://${HOST}${p}`,
        headers: { 'X-Api-App-ID': a, Authorization: `Bearer; ${b}`, 'X-Api-Resource-Id': rid },
      });
    }
  }
  return cases;
}

function probe(c) {
  return new Promise((resolve) => {
    const ws = new WebSocket(c.url, { headers: c.headers });
    const done = (msg) => {
      try {
        ws.terminate();
      } catch {}
      resolve(msg);
    };
    const timer = setTimeout(() => done('TIMEOUT（8s 无响应）'), 8000);
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        clearTimeout(timer);
        done(`HTTP ${res.statusCode} ${body.slice(0, 180)}`);
      });
    });
    ws.on('open', () => {
      clearTimeout(timer);
      done('✅ 握手成功（这组凭证方式可用）');
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      done(`ERR ${e.message}`);
    });
  });
}

for (const c of buildCases()) {
  console.log(`${c.name.padEnd(34)} → ${await probe(c)}`);
}
