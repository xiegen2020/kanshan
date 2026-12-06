import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import type { AppRuntime } from './appRuntime.js';
import type { DiaryComicLayout, MemoryKind } from '../shared/apiTypes.js';
import { PERSONA } from '../core/persona.js';
import { buildSession, type SessionInput } from '../core/voice/bridge.js';
import { buildVoiceUrl, resolveVoiceAuth } from './voice.js';
import { startVoiceRelay, type Relay } from './voiceRelay.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function readBody(req: IncomingMessage, maxBytes = 12 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        reject(new Error('invalid json body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload ?? null));
}

function serveStatic(req: IncomingMessage, res: ServerResponse, baseDir: string, relPath: string): boolean {
  const safeBase = resolve(baseDir);
  const target = resolve(safeBase, normalize(relPath).replace(/^(\.\.[/\\])+/, ''));
  if (!target.startsWith(safeBase) || !existsSync(target)) {
    return false;
  }
  const stat = statSync(target);
  if (!stat.isFile()) {
    return false;
  }
  const ext = extname(target).toLowerCase();
  const mime = MIME[ext] ?? 'application/octet-stream';
  const total = stat.size;
  const isMedia = ext === '.mp4' || ext === '.webm' || ext === '.mp3' || ext === '.wav';
  const rangeHeader = req.headers.range;

  if (isMedia && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const [startRaw, endRaw] = rangeHeader.slice('bytes='.length).split('-');
    const start = startRaw ? Number.parseInt(startRaw, 10) : 0;
    const end = endRaw ? Math.min(total - 1, Number.parseInt(endRaw, 10)) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return true;
    }
    res.writeHead(206, {
      'Content-Type': mime,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Cache-Control': 'public, max-age=3600',
    });
    createReadStream(target, { start, end }).pipe(res);
    return true;
  }

  const headers: Record<string, string> = {
    'Content-Type': mime,
    'Content-Length': String(total),
  };
  if (isMedia) {
    headers['Accept-Ranges'] = 'bytes';
    headers['Cache-Control'] = 'public, max-age=3600';
  }
  res.writeHead(200, headers);
  if (isMedia) {
    createReadStream(target).pipe(res);
  } else {
    res.end(readFileSync(target));
  }
  return true;
}

export interface WebBridgeHandle {
  url: string;
  port: number;
  broadcast(channel: string, payload: unknown): void;
  close(): Promise<void>;
}

/**
 * 同构 Web 体验桥：
 * 把 AppRuntime 全部能力暴露成 /api/*，并静态托管 Vite 构建出的 dist/renderer/ 与 pet-sprites/。
 * 评委或无桌面环境直接在浏览器打开 http://127.0.0.1:3721 即可体验同一套完整工作台。
 */
export async function startWebBridge(opts: {
  runtime: AppRuntime;
  rendererDir: string;
  spritesDir: string;
  port?: number;
  host?: string;
  log?: (msg: string) => void;
}): Promise<WebBridgeHandle> {
  const { runtime, rendererDir, spritesDir } = opts;
  const host = opts.host ?? '127.0.0.1';
  const requestedPort = opts.port ?? 3721;
  let voiceRelay: Relay | null = null;
  const sseClients = new Set<ServerResponse>();
  let activeCallInvite: { id: string; expiresAt: number; payload: unknown } | null = null;

  const broadcast = (channel: string, payload: unknown) => {
    if (channel === 'bubble:card' && payload && typeof payload === 'object') {
      const card = payload as { id?: string; kind?: string; ttlMs?: number; callMeta?: { expiresAt?: number } };
      if (card.kind === 'call-invite' && typeof card.id === 'string') {
        const expiresAt = card.callMeta?.expiresAt ?? (Date.now() + (card.ttlMs ?? 30_000));
        activeCallInvite = { id: card.id, expiresAt, payload };
      }
    }
    if (!sseClients.size) return;
    const frame = `event: ${channel}\ndata: ${JSON.stringify(payload ?? null)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const sseHeartbeat = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25_000);
  sseHeartbeat.unref?.();

  const server = createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? '/', `http://${host}`);
    const pathname = urlObj.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      if (pathname === '/api/events' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        if (activeCallInvite) {
          if (activeCallInvite.expiresAt > Date.now()) {
            res.write(`event: bubble:card\ndata: ${JSON.stringify(activeCallInvite.payload)}\n\n`);
          } else {
            activeCallInvite = null;
          }
        }
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (pathname.startsWith('/api/')) {
        const route = pathname.slice('/api/'.length);
        const body = method === 'POST' ? ((await readBody(req)) as Record<string, any>) : {};

        if (route === 'status' && method === 'GET') {
          return sendJson(res, 200, { ...runtime.getStatus(), mode: 'web' });
        }
        if (route === 'skin' && method === 'POST') {
          runtime.setSkin(body.skin === 'pixel' ? 'pixel' : 'anime');
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'demo-mode' && method === 'POST') {
          runtime.setDemoMode(Boolean(body.on));
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'turn' && method === 'POST') {
          try {
            const result = await runtime.submitTurn(body as never, (evt) => {
              broadcast('turn:progress', { channel: 'chat', ...evt, ts: Date.now() });
            });
            opts.log?.(
              `web turn text="${String(body.text ?? '').slice(0, 60)}" tools=[${result.toolCalls.map((t) => `${t.name}:${t.ok ? 'ok' : 'err'}`).join(',')}] reply="${result.reply.slice(0, 60)}"`,
            );
            return sendJson(res, 200, result);
          } finally {
            broadcast('turn:progress', { channel: 'chat', type: 'done', ts: Date.now() });
          }
        }
        if (route === 'voice/toggle' && method === 'POST') {
          runtime.toggleVoice();
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'voice/start' && method === 'POST') {
          const auth = resolveVoiceAuth(process.env, runtime.cfg);
          if (auth.mode === 'none') {
            return sendJson(res, 200, { ok: false, reason: '未配置豆包实时语音凭证（appId / accessToken）' });
          }
          const tools = runtime.pool.active().map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.schema,
          }));
          const voiceCtx = runtime.buildVoiceContext(
            typeof body.callBriefId === 'string' ? body.callBriefId : undefined,
          );
          const session = buildSession({
            instructions: voiceCtx.instructions || PERSONA,
            voice: runtime.cfg.voice?.voice ?? '',
            tools,
            model: runtime.cfg.voice?.model,
          } as SessionInput);
          let wsUrl: string;
          if (auth.mode === 'api-key') {
            wsUrl = buildVoiceUrl(auth.key);
          } else {
            voiceRelay = voiceRelay ?? (await startVoiceRelay({
              upstreamUrl: 'wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue',
              auth: { appId: auth.appId, accessToken: auth.accessToken, resourceId: auth.resourceId },
              log: opts.log,
            }));
            wsUrl = voiceRelay.url;
          }
          const audio = session.audio as { output?: { voice?: string } } | undefined;
          opts.log?.(
            `web voice/start ok auth=${auth.mode} tools=${tools.length} voice=${audio?.output?.voice ?? ''}${voiceCtx.openingPrompt ? ' proactive-call=1' : ''}`,
          );
          return sendJson(res, 200, {
            ok: true,
            url: wsUrl,
            session,
            ...(voiceCtx.openingPrompt ? { openingPrompt: voiceCtx.openingPrompt } : {}),
          });
        }
        if (route === 'voice/stop' && method === 'POST') {
          await voiceRelay?.close().catch(() => {});
          voiceRelay = null;
          runtime.setVoiceState('idle');
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'voice/state' && method === 'POST') {
          const nextState = String(body.state ?? 'idle');
          runtime.setVoiceState(nextState);
          if (body.detail) opts.log?.(`web voice-state ${nextState} ${String(body.detail).slice(0, 180)}`);
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'voice/tool-call' && method === 'POST') {
          const name = String(body.name ?? '');
          let args: unknown = {};
          try {
            args = body.args ? JSON.parse(String(body.args)) : {};
          } catch {
            return sendJson(res, 200, { ok: false, error: 'bad json args' });
          }
          broadcast('turn:progress', {
            channel: 'voice', type: 'tool_start', name, args: String(body.args ?? ''), ts: Date.now(),
          });
          let ok = false;
          try {
            const output = await runtime.pool.invoke(name, args);
            ok = true;
            opts.log?.(`web voice-tool ${name} ok`);
            return sendJson(res, 200, { ok: true, output });
          } catch (e) {
            const err = e instanceof Error ? e.message : String(e);
            opts.log?.(`web voice-tool ${name} fail ${err}`);
            return sendJson(res, 200, { ok: false, error: err });
          } finally {
            broadcast('turn:progress', { channel: 'voice', type: 'tool_end', name, ok, ts: Date.now() });
          }
        }
        if (route === 'voice/transcript' && method === 'POST') {
          const role = body.role === 'assistant' ? 'assistant' : 'user';
          const text = String(body.text ?? '');
          runtime.recordVoiceTranscript(role, text, Boolean(body.final));
          if (body.final && text.trim()) opts.log?.(`web voice ${role}: ${text.slice(0, 80)}`);
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'voice/mode' && method === 'POST') {
          runtime.setAudioMode(body.mode === 'headset' ? 'headset' : 'speaker');
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'voice/interrupt' && method === 'POST') {
          runtime.interruptVoice();
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'voice/speaker' && method === 'POST') {
          return sendJson(res, 200, runtime.setVoiceSpeaker(String(body.voiceId ?? '')));
        }
        if (route === 'asr/config' && method === 'GET') {
          return sendJson(res, 200, runtime.getAsrConfig());
        }
        if (route === 'asr/transcribe' && method === 'POST') {
          return sendJson(res, 200, await runtime.transcribeAudio(String(body.pcmBase64 ?? '')));
        }
        if (route === 'vision/attach' && method === 'POST') {
          return sendJson(res, 200, runtime.attachImage(body as never));
        }
        if (route === 'vision/clipboard' && method === 'POST') {
          return sendJson(res, 200, await runtime.captureClipboardImage());
        }
        if (route === 'vision/screenshot' && method === 'POST') {
          return sendJson(res, 200, await runtime.captureScreen());
        }
        if (route === 'vision/inbox' && method === 'GET') {
          return sendJson(res, 200, runtime.listInboxImages());
        }
        if (route === 'zhihu/comments' && method === 'POST') {
          return sendJson(res, 200, await runtime.fetchComments(body as never));
        }
        if (route === 'zhihu/comments/paste' && method === 'POST') {
          return sendJson(res, 200, await runtime.pasteComments(String(body.rawText ?? '')));
        }
        if (route === 'zhihu/reply-coach' && method === 'POST') {
          return sendJson(res, 200, await runtime.suggestReply(body as never));
        }
        if (route === 'zhihu/hot' && method === 'POST') {
          return sendJson(res, 200, await runtime.fetchHotTopic(body as never));
        }
        if (route === 'zhihu/hot/list' && method === 'POST') {
          return sendJson(res, 200, await runtime.fetchHotTopicList(body as never));
        }
        if (route === 'zhihu/search' && method === 'POST') {
          return sendJson(res, 200, await runtime.searchZhihu({ query: String(body.query ?? ''), count: body.count }));
        }
        if (route === 'zhihu/answer' && method === 'POST') {
          return sendJson(res, 200, await runtime.answerZhida({ query: String(body.query ?? ''), model: body.model }));
        }
        if (route === 'zhihu/question-recommend' && method === 'POST') {
          return sendJson(res, 200, await runtime.recommendZhihuQuestions(body));
        }
        if (route === 'zhihu/question-answers' && method === 'POST') {
          return sendJson(res, 200, await runtime.fetchZhihuQuestionAnswers({
            questionUrl: String(body.questionUrl ?? ''), limit: body.limit,
          }));
        }
        if (route === 'zhihu/me-overview' && method === 'GET') {
          return sendJson(res, 200, await runtime.fetchZhihuMeOverview());
        }
        if (route === 'draft/analyze' && method === 'POST') {
          return sendJson(res, 200, await runtime.analyzeDraftMaterials(body.comments ?? [], body.opts));
        }
        if (route === 'draft/research' && method === 'POST') {
          return sendJson(res, 200, await runtime.researchDraftTopic(body as never));
        }
        if (route === 'draft/manual-edit' && method === 'POST') {
          return sendJson(res, 200, runtime.saveManualDraftEdit(body as never));
        }
        if (route === 'draft/restore-revision' && method === 'POST') {
          return sendJson(res, 200, runtime.restoreDraftRevision(body.draftId, body.revisionId));
        }
        if (route === 'draft/global-revise' && method === 'POST') {
          return sendJson(res, 200, await runtime.reviseDraftGlobally(body as never));
        }
        if (route === 'draft/status' && method === 'POST') {
          return sendJson(res, 200, runtime.updateDraftStatus(body.draftId, body.status));
        }
        if (route === 'draft/delete' && method === 'POST') {
          return sendJson(res, 200, runtime.deleteDraft(body.draftId));
        }
        if (route === 'draft/cover' && method === 'POST') {
          return sendJson(res, 200, await runtime.generateDraftCover(body as never));
        }
        if (route === 'draft/format-publish' && method === 'POST') {
          return sendJson(res, 200, runtime.formatDraftForPublish(body as never));
        }
        if (route.startsWith('draft/cover/') && method === 'GET') {
          const fileName = decodeURIComponent(route.slice('draft/cover/'.length));
          const asset = runtime.readDraftCoverImage(fileName);
          if (!asset) return sendJson(res, 404, { error: 'draft cover not found' });
          res.writeHead(200, {
            'Content-Type': asset.mime,
            'Cache-Control': 'public, max-age=31536000, immutable',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(asset.buffer);
          return;
        }
        if (route === 'draft/style-card' && method === 'POST') {
          return sendJson(res, 200, await runtime.extractStyleCard(body.samples ?? []));
        }
        if (route === 'draft/generate' && method === 'POST') {
          return sendJson(res, 200, await runtime.generateDraft(body as never));
        }
        if (route === 'draft/rewrite' && method === 'POST') {
          return sendJson(res, 200, await runtime.rewriteDraftSection(body as never));
        }
        if (route === 'draft/review' && method === 'POST') {
          return sendJson(res, 200, await runtime.reviewDraft(body as never));
        }
        if (route === 'draft/profile' && method === 'GET') {
          const fw = urlObj.searchParams.get('framework') || undefined;
          return sendJson(res, 200, runtime.getWritingProfile(fw as never));
        }
        if (route === 'draft/rule-confirm' && method === 'POST') {
          return sendJson(res, 200, runtime.confirmWritingRule(String(body.ruleId ?? ''), Boolean(body.confirmed)));
        }
        if (route === 'draft/rule-mute' && method === 'POST') {
          return sendJson(res, 200, runtime.muteWritingRule(String(body.ruleId ?? '')));
        }
        if (route === 'draft/style-clear' && method === 'POST') {
          return sendJson(res, 200, runtime.clearSavedStyleCard());
        }
        if (route === 'draft/cross-post' && method === 'POST') {
          return sendJson(res, 200, await runtime.crossPostDraft(body as never));
        }
        if (route === 'draft/list' && method === 'GET') {
          return sendJson(res, 200, runtime.listDrafts());
        }
        if (route === 'memory/list' && method === 'GET') {
          const kind = urlObj.searchParams.get('kind') as MemoryKind | null;
          return sendJson(res, 200, runtime.listMemories(kind ?? undefined));
        }
        if (route === 'memory/add' && method === 'POST') {
          return sendJson(res, 200, runtime.addMemory(body as never));
        }
        if (route === 'memory/update' && method === 'POST') {
          return sendJson(res, 200, runtime.updateMemory(Number(body.id), body.patch ?? {}));
        }
        if (route === 'memory/remove' && method === 'POST') {
          return sendJson(res, 200, runtime.removeMemory(Number(body.id), Boolean(body.addBoundary)));
        }
        if (route === 'memory/mute' && method === 'POST') {
          return sendJson(res, 200, runtime.muteTopic(String(body.topic ?? ''), body.reason));
        }
        if (route === 'memory/clear' && method === 'POST') {
          runtime.clearMemories();
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'memory/notes' && method === 'GET') {
          return sendJson(res, 200, runtime.listPaperNotes());
        }
        if (route === 'memory/promises' && method === 'GET') {
          return sendJson(res, 200, runtime.listDuePromises());
        }
        if (route === 'diary/list' && method === 'GET') {
          return sendJson(res, 200, runtime.listDiary());
        }
        if (route === 'diary/schedule' && method === 'GET') {
          const dateParam = urlObj.searchParams.get('date') ?? undefined;
          return sendJson(res, 200, await runtime.getDailyScheduleTimeline(dateParam));
        }
        if (route === 'diary/generate' && method === 'POST') {
          return sendJson(res, 200, await runtime.generateTodayDiary());
        }
        if (route === 'diary/comic' && method === 'POST') {
          const toLayout = (v: unknown): DiaryComicLayout | undefined =>
            v === 'auto' || v === 'single-panel' || v === 'four-panel' || v === 'six-panel' || v === 'eight-panel'
              ? v
              : undefined;
          return sendJson(
            res,
            200,
            await runtime.generateDiaryComic({
              date: typeof body.date === 'string' ? body.date : undefined,
              layout: toLayout(body.layout),
              style: toLayout(body.style),
              regenerateDiary: Boolean(body.regenerateDiary),
              scheduleEvents: Array.isArray(body.scheduleEvents) ? body.scheduleEvents : undefined,
              append: Boolean(body.append),
            }),
          );
        }
        if (route.startsWith('diary/comic/') && method === 'GET') {
          const fileName = decodeURIComponent(route.slice('diary/comic/'.length));
          const asset = runtime.readDiaryComicImage(fileName);
          if (!asset) {
            return sendJson(res, 404, { error: 'diary comic not found' });
          }
          res.writeHead(200, {
            'Content-Type': asset.mime,
            'Cache-Control': 'public, max-age=31536000, immutable',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(asset.buffer);
          return;
        }
        if (route === 'feed' && method === 'POST') {
          return sendJson(res, 200, runtime.feedPet(String(body.food ?? '')));
        }
        if (route === 'feed/list' && method === 'GET') {
          return sendJson(res, 200, runtime.listFeeds());
        }
        if (route === 'journal' && method === 'GET') {
          return sendJson(res, 200, await runtime.getJournalPayload());
        }
        if (route === 'skills/list' && method === 'GET') {
          return sendJson(res, 200, runtime.listSkills());
        }
        if (route === 'skills/toggle' && method === 'POST') {
          return sendJson(res, 200, runtime.toggleSkill(String(body.name ?? ''), Boolean(body.load)));
        }
        if (route === 'skills/install' && method === 'POST') {
          return sendJson(res, 200, runtime.installSkill({
            name: body.name, description: body.description, whenToUse: body.whenToUse, instructions: body.instructions,
          }));
        }
        if (route === 'skills/remove' && method === 'POST') {
          return sendJson(res, 200, runtime.removeSkill(String(body.name ?? '')));
        }
        if (route === 'mcp/list' && method === 'GET') {
          return sendJson(res, 200, runtime.listMcpServers());
        }
        if (route === 'mcp/presets' && method === 'GET') {
          return sendJson(res, 200, runtime.listMcpPresets());
        }
        if (route === 'mcp/install-preset' && method === 'POST') {
          return sendJson(res, 200, await runtime.installMcpPreset(String(body.presetId ?? '')));
        }
        if (route === 'mcp/upsert' && method === 'POST') {
          return sendJson(res, 200, runtime.upsertMcpServer(body as never));
        }
        if (route === 'mcp/toggle' && method === 'POST') {
          return sendJson(res, 200, await runtime.toggleMcpServer(String(body.name ?? ''), Boolean(body.enable)));
        }
        if (route === 'mcp/remove' && method === 'POST') {
          return sendJson(res, 200, await runtime.removeMcpServer(String(body.name ?? '')));
        }
        if (route === 'focus' && method === 'GET') {
          return sendJson(res, 200, runtime.getFocusSnapshot());
        }
        if (route === 'focus/dnd' && method === 'POST') {
          return sendJson(res, 200, runtime.setManualDnd(Boolean(body.on)));
        }
        if (route === 'companion/snapshot' && method === 'GET') {
          return sendJson(res, 200, runtime.getCompanionSnapshot());
        }
        if (route === 'companion/update' && method === 'POST') {
          return sendJson(res, 200, runtime.updateCompanionSettings(body as never));
        }
        if (route === 'companion/trigger' && method === 'POST') {
          return sendJson(res, 200, runtime.triggerProactiveNudge({ manual: true }));
        }
        if (route === 'companion/trigger-call' && method === 'POST') {
          return sendJson(
            res,
            200,
            runtime.triggerProactiveCall({ manual: true, scene: body.scene ?? 'auto' }),
          );
        }
        if (route === 'companion/stock/snapshot' && method === 'GET') {
          return sendJson(res, 200, await runtime.getStockCompanionSnapshot());
        }
        if (route === 'companion/stock/update' && method === 'POST') {
          return sendJson(res, 200, await runtime.updateStockCompanionSettings(body as never));
        }
        if (route === 'companion/stock/trigger' && method === 'POST') {
          return sendJson(
            res,
            200,
            await runtime.checkStockCompanionPulse({ manualMode: body.mode ?? 'auto' }),
          );
        }
        if (route === 'bubble/action' && method === 'POST') {
          if (activeCallInvite && body.bubbleId === activeCallInvite.id) {
            activeCallInvite = null;
          }
          return sendJson(res, 200, runtime.handleBubbleAction(body as never));
        }
        if (route === 'pet/poke' && method === 'POST') {
          return sendJson(res, 200, runtime.pokePet());
        }
        if (route === 'stock/snapshot' && method === 'GET') {
          return sendJson(res, 200, await runtime.fetchStockSnapshot());
        }
        if (route === 'stock/upsert' && method === 'POST') {
          return sendJson(res, 200, runtime.upsertHolding(body as never));
        }
        if (route === 'stock/import-csv' && method === 'POST') {
          return sendJson(res, 200, runtime.importHoldingsCsv(String(body.csv ?? '')));
        }
        if (route === 'stock/remove' && method === 'POST') {
          return sendJson(res, 200, runtime.removeHolding(String(body.symbol ?? '')));
        }
        if (route === 'stock/review' && method === 'POST') {
          return sendJson(res, 200, await runtime.reviewStocks(body.riskProfile));
        }
        if (route === 'ledger/snapshot' && (method === 'GET' || method === 'POST')) {
          const refresh =
            method === 'GET'
              ? urlObj.searchParams.get('refresh') !== '0'
              : body.refreshQuotes !== false;
          return sendJson(res, 200, await runtime.getTradingLedger(refresh));
        }
        if (route === 'ledger/trade' && method === 'POST') {
          return sendJson(res, 200, runtime.recordTrade(body as never));
        }
        if (route === 'ledger/trade/delete' && method === 'POST') {
          return sendJson(res, 200, runtime.deleteTrade(Number(body.id)));
        }
        if (route === 'ledger/cash' && method === 'POST') {
          return sendJson(res, 200, runtime.setCashBalance(Number(body.cash)));
        }
        if (route === 'ledger/import-csv' && method === 'POST') {
          return sendJson(res, 200, runtime.importLedgerCsv(String(body.csv ?? '')));
        }
        if (route === 'ledger/review' && method === 'POST') {
          return sendJson(res, 200, runtime.saveTradeReview(body as never));
        }
        if (route === 'ledger/plan' && method === 'POST') {
          return sendJson(res, 200, runtime.saveTradePlan(body as never));
        }
        if (route === 'ledger/plan/status' && method === 'POST') {
          return sendJson(res, 200, runtime.updateTradePlanStatus(Number(body.id), body.status));
        }
        if (route === 'ledger/seed' && method === 'POST') {
          return sendJson(res, 200, runtime.seedSampleLedger());
        }
        if (route === 'ledger/share-text' && method === 'POST') {
          return sendJson(res, 200, runtime.formatShareReview(body.day));
        }
        if (route === 'ledger/ai-review' && method === 'POST') {
          return sendJson(res, 200, await runtime.reviewTradingLedger(body.riskProfile));
        }
        if (route === 'ledger/mcp/status' && method === 'GET') {
          return sendJson(res, 200, runtime.getThsMcpStatus());
        }
        if (route === 'ledger/mcp/connect' && method === 'POST') {
          return sendJson(res, 200, await runtime.connectThsMcp(body as never));
        }
        if (route === 'ledger/mcp/sync' && method === 'POST') {
          return sendJson(res, 200, await runtime.syncThsMcp(body as never));
        }
        if (route === 'dream/list' && method === 'GET') {
          return sendJson(res, 200, runtime.listDreams());
        }
        if (route === 'dream/paint' && method === 'POST') {
          return sendJson(res, 200, await runtime.paintDream(body.hint));
        }
        if (route === 'quicksearch/run' && method === 'POST') {
          return sendJson(res, 200, await runtime.quickSearch(body as never));
        }
        if (route === 'quicksearch/action' && method === 'POST') {
          return sendJson(res, 200, await runtime.executeSelectionAction(body as never));
        }
        if (route === 'quicksearch/snapshot' && (method === 'GET' || method === 'POST')) {
          const filter = method === 'GET'
            ? {
              query: urlObj.searchParams.get('query') ?? undefined,
              pinnedOnly: urlObj.searchParams.get('pinnedOnly') === '1',
            }
            : (body as never);
          return sendJson(res, 200, runtime.getQuickSearchSnapshot(filter));
        }
        if (route === 'quicksearch/settings' && method === 'POST') {
          return sendJson(res, 200, runtime.updateQuickSearchSettings(body as never));
        }
        if (route === 'quicksearch/record/update' && method === 'POST') {
          return sendJson(res, 200, runtime.updateSelectionRecord(Number(body.id), body.patch ?? {}));
        }
        if (route === 'quicksearch/record/remove' && method === 'POST') {
          return sendJson(res, 200, runtime.removeSelectionRecord(Number(body.id)));
        }
        if (route === 'quicksearch/record/clear' && method === 'POST') {
          runtime.clearSelectionRecords();
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'quicksearch/basket/add' && method === 'POST') {
          return sendJson(res, 200, runtime.addToBasket(body as never));
        }
        if (route === 'quicksearch/basket/update' && method === 'POST') {
          return sendJson(res, 200, runtime.updateBasketItem(Number(body.id), body.patch ?? {}));
        }
        if (route === 'quicksearch/basket/remove' && method === 'POST') {
          return sendJson(res, 200, runtime.removeBasketItem(Number(body.id)));
        }
        if (route === 'quicksearch/basket/clear' && method === 'POST') {
          runtime.clearBasket();
          return sendJson(res, 200, { ok: true });
        }
        if (route === 'quicksearch/basket/draft-comments' && method === 'POST') {
          return sendJson(res, 200, runtime.prepareBasketDraftComments(body.ids));
        }
        if (route === 'quicksearch/digest' && method === 'POST') {
          return sendJson(res, 200, await runtime.summarizeZhihuQuickHits(body as never));
        }
        if (route === 'quicksearch/macro/run' && method === 'POST') {
          return sendJson(res, 200, await runtime.runSelectionMacroById(body as never));
        }
        if (route === 'quicksearch/vault/reindex' && method === 'POST') {
          return sendJson(res, 200, runtime.reindexLocalVault());
        }
        if (route === 'quickcapture/submit' && method === 'POST') {
          return sendJson(res, 200, await runtime.submitQuickCapture(body as never));
        }
        if (route === 'export/markdown' && method === 'POST') {
          return sendJson(res, 200, await runtime.exportMarkdownArchive(body.outputDir));
        }
        if (route === 'telemetry/heatmap' && (method === 'GET' || method === 'POST')) {
          const daysRaw = method === 'GET' ? urlObj.searchParams.get('days') : body.days;
          const demoRaw = method === 'GET' ? urlObj.searchParams.get('includeDemo') : body.includeDemo;
          const days = daysRaw !== null && daysRaw !== undefined && daysRaw !== '' ? Number(daysRaw) : undefined;
          const includeDemo = demoRaw === undefined || demoRaw === null || demoRaw === ''
            ? undefined
            : demoRaw === true || demoRaw === '1' || demoRaw === 'true';
          return sendJson(res, 200, await runtime.getActivityHeatmap({
            ...(Number.isFinite(days) ? { days } : {}),
            ...(includeDemo !== undefined ? { includeDemo } : {}),
          }));
        }
        return sendJson(res, 404, { error: `unknown api route: ${route}` });
      }

      if (pathname.startsWith('/pet-sprites/')) {
        const rel = decodeURIComponent(pathname.slice('/pet-sprites/'.length));
        if (serveStatic(req, res, spritesDir, rel)) return;
      }

      const relRenderer =
        pathname === '/' || pathname === '/studio'
          ? 'studio.html'
          : pathname === '/pet'
            ? 'pet.html'
            : pathname === '/call'
              ? 'call.html'
              : decodeURIComponent(pathname.replace(/^\/+/, ''));
      if (serveStatic(req, res, rendererDir, relRenderer)) return;

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (e) {
      sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });

  const listenOn = (port: number) =>
    new Promise<number>((resolvePort, reject) => {
      const onErr = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        server.off('error', onErr);
        const addr = server.address() as { port: number };
        resolvePort(addr.port);
      };
      server.once('error', onErr);
      server.once('listening', onListen);
      server.listen(port, host);
    });

  let boundPort: number;
  try {
    boundPort = await listenOn(requestedPort);
  } catch {
    boundPort = await listenOn(0);
  }

  const url = `http://${host}:${boundPort}`;
  runtime.setWebUrl(url);
  opts.log?.(`web bridge listening on ${url}`);

  return {
    url,
    port: boundPort,
    broadcast,
    close: async () => {
      clearInterval(sseHeartbeat);
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await voiceRelay?.close().catch(() => {});
      voiceRelay = null;
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

/** 独立 CLI 入口辅助：不拉 Electron 也能单起 Web 版 */
export function defaultRendererDirs(rootDir: string) {
  return {
    rendererDir: join(rootDir, 'dist', 'renderer'),
    spritesDir: join(rootDir, 'pet-sprites'),
  };
}
