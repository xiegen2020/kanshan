import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteMemoryStore } from '../../../src/core/memory/sqliteStore.js';
import { handleTurn } from '../../../src/core/turn.js';
import { createToolPool } from '../../../src/core/tools/pool.js';
import { createMemoryStore } from '../../../src/core/memory/store.js';
import { PERSONA } from '../../../src/core/persona.js';
import {
  emptyDailyLifeRecord,
  pickPokeReaction,
  planDailyRituals,
  resolveCircadianPhase,
} from '../../../src/core/companion/dailyLife.js';
import { createAppRuntime } from '../../../src/main/appRuntime.js';

const tempDirs: string[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('emotional companionship fixes: memory recall & multi-turn continuity', () => {
  it('recalls memories from natural multi-word Chinese sentences via segmented keywords while honoring boundaries', () => {
    const store = createSqliteMemoryStore(':memory:');
    cleanups.push(() => store.close());

    const bossEvent = store.add({
      kind: 'event',
      subject: '工作',
      content: '今天开会被老板当众怼了，觉得很委屈',
      importance: 4,
    });
    store.add({
      kind: 'fact',
      subject: '宠物',
      content: '养了一只三岁橘猫叫豆豆',
      importance: 4,
    });

    // 整句与原记忆字面不同，但分词抽出「老板」应命中工作事件
    const hits = store.search('你说明天还要不要找老板谈谈？');
    expect(hits.map((h) => h.id)).toContain(bossEvent.id);

    // 加上边界后同样被硬拦截
    store.muteTopic('老板', '不想聊老板');
    expect(store.search('你说明天还要不要找老板谈谈？')).toEqual([]);
  });

  it('passes recent multi-turn history and core memories into handleTurn without muting unrelated pinned memories', async () => {
    const seenMessages: Array<Array<{ role: string; content?: string }>> = [];
    const ark = {
      async chat({ messages }: { messages: Array<{ role: string; content?: string }> }) {
        seenMessages.push(structuredClone(messages));
        return { content: '刘看山记得刚才说的事，明天先缓缓。', toolCalls: [] };
      },
    };
    const pool = createToolPool();
    const memory = createMemoryStore();
    const jobMem = memory.add({ kind: 'event', text: '辞职那事家里不太同意' });

    const res = await handleTurn(
      { source: 'text', text: '你说我明天还要不要去跟他说清楚？' },
      {
        ark,
        pool,
        memory,
        history: [
          { role: 'user', content: '今天开会被老板当众怼了，挺憋屈' },
          { role: 'assistant', content: '刘看山听见了，先缓口气。' },
        ],
        coreMemories: [{ id: 'core-1', text: '[fact] 养了一只橘猫叫豆豆' }],
      },
    );

    expect(res.reply).toContain('刘看山');
    const msgs = seenMessages[0];
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toContain('养了一只橘猫叫豆豆');
    expect(msgs[1]).toEqual({ role: 'user', content: '今天开会被老板当众怼了，挺憋屈' });
    expect(msgs[2]).toEqual({ role: 'assistant', content: '刘看山听见了，先缓口气。' });
    expect(msgs[3]).toEqual({ role: 'user', content: '你说我明天还要不要去跟他说清楚？' });

    // 说「辞职别提了」只屏蔽 query 命中的 jobMem，不误伤无关 coreMemories
    const mutedRes = await handleTurn(
      { source: 'text', text: '辞职那事别提了' },
      {
        ark,
        pool,
        memory,
        coreMemories: [{ id: 'core-1', text: '[fact] 养了一只橘猫叫豆豆' }],
      },
    );
    expect(mutedRes.usedMemoryIds).toEqual([jobMem.id]);
    expect(memory.all().find((m) => m.id === jobMem.id)?.muted).toBe(true);
  });

  it('persona keeps third-person discipline while guiding empathetic handling of emotional vents', () => {
    expect(PERSONA).toContain('第三人称');
    expect(PERSONA).toContain('倾诉');
    expect(PERSONA).toContain('不要急着讲道理');
  });
});

describe('emotional companionship fixes: circadian rituals, voice sync, and poke', () => {
  it('plans morning dream, evening diary (only with activity), and late-night care once per day', () => {
    const morning = new Date(2026, 11, 6, 8, 30, 0).getTime();
    expect(resolveCircadianPhase(morning)).toBe('morning');
    expect(
      planDailyRituals({
        nowMs: morning,
        record: emptyDailyLifeRecord(),
        focusQuiet: false,
        uiBusy: false,
        idleSec: 10,
        hasTodayActivity: false,
        hasTodayDream: false,
        hasTodayDiary: false,
      }),
    ).toEqual([{ kind: 'auto-dream', dateKey: '2026-12-06', notifyQuietly: true }]);

    const evening = new Date(2026, 11, 6, 21, 15, 0).getTime();
    expect(resolveCircadianPhase(evening)).toBe('evening');
    expect(
      planDailyRituals({
        nowMs: evening,
        record: { ...emptyDailyLifeRecord(), autoDreamDate: '2026-12-06' },
        focusQuiet: false,
        uiBusy: false,
        idleSec: 10,
        hasTodayActivity: true,
        hasTodayDream: true,
        hasTodayDiary: false,
      }),
    ).toEqual([{ kind: 'auto-diary', dateKey: '2026-12-06' }]);

    const lateNight = new Date(2026, 11, 6, 1, 20, 0).getTime();
    expect(resolveCircadianPhase(lateNight)).toBe('late-night');
    const nightTasks = planDailyRituals({
      nowMs: lateNight,
      record: emptyDailyLifeRecord(),
      focusQuiet: false,
      uiBusy: false,
      idleSec: 15,
      hasTodayActivity: false,
      hasTodayDream: false,
      hasTodayDiary: false,
    });
    expect(nightTasks).toHaveLength(1);
    expect(nightTasks[0].kind).toBe('late-night-care');

    // 专注/勿扰下深夜关怀不打扰
    expect(
      planDailyRituals({
        nowMs: lateNight,
        record: emptyDailyLifeRecord(),
        focusQuiet: true,
        uiBusy: false,
        idleSec: 15,
        hasTodayActivity: false,
        hasTodayDream: false,
        hasTodayDiary: false,
      }),
    ).toEqual([]);
  });

  it('produces strictly third-person poke reactions without cute particles across all phases', () => {
    const times = [
      new Date(2026, 11, 6, 1, 30, 0).getTime(),
      new Date(2026, 11, 6, 8, 30, 0).getTime(),
      new Date(2026, 11, 6, 14, 30, 0).getTime(),
      new Date(2026, 11, 6, 21, 30, 0).getTime(),
    ];
    for (const ts of times) {
      for (let i = 0; i < 4; i++) {
        const r = pickPokeReaction(ts, i);
        expect(r.reply).toContain('刘看山');
        expect(r.reply).not.toMatch(/我|[啦哦呀呢]/);
      }
    }
  });

  it('unifies voice transcripts into rolling dialogue history and executes idempotent daily rituals in runtime', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zhihu-pet-emotional-'));
    tempDirs.push(dir);
    const bubbles: string[] = [];
    const runtime = createAppRuntime({
      rootDir: process.cwd(),
      dataDir: dir,
      env: {},
      callbacks: {
        onBubble: (t) => bubbles.push(t),
      },
    });
    cleanups.push(() => runtime.close());

    // 语音最终字幕进入统一短期对话滑窗
    runtime.recordVoiceTranscript('user', '刚才语音聊到准备写一篇远程办公复盘', false);
    expect(runtime.getRecentDialogue()).toHaveLength(0);
    runtime.recordVoiceTranscript('user', '刚才语音聊到准备写一篇远程办公复盘', true);
    runtime.recordVoiceTranscript('assistant', '刘看山记下了，等下一起理大纲。', true);
    expect(runtime.getRecentDialogue()).toHaveLength(2);

    // 轻戳互动触发气泡与动作
    const poked = runtime.pokePet(new Date(2026, 11, 6, 14, 0, 0).getTime());
    expect(poked.reply).toContain('刘看山');
    expect(bubbles[bubbles.length - 1]).toBe(poked.reply);

    // 早间自动画梦执行一次，二次同日幂等跳过
    const morning = new Date(2026, 11, 6, 9, 0, 0).getTime();
    const firstRun = await runtime.runDailyLifeTick({ nowMs: morning, idleSec: 5, uiBusy: false });
    expect(firstRun).toEqual(['auto-dream']);
    expect(runtime.listDreams()).toHaveLength(1);
    const secondRun = await runtime.runDailyLifeTick({ nowMs: morning + 60_000, idleSec: 5, uiBusy: false });
    expect(secondRun).toEqual([]);
  });
});
