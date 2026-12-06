import { describe, it, expect, vi } from 'vitest';
import {
  VERIFIED_HELPLINES,
  evaluateCrisisGuard,
  hasCrisisSignal,
  isDistressingExternalText,
} from '../../../src/core/safety/crisisGuard.js';
import { handleTurn } from '../../../src/core/turn.js';
import { createToolPool } from '../../../src/core/tools/pool.js';
import { createMemoryStore } from '../../../src/core/memory/store.js';

describe('crisisGuard', () => {
  it('detects Chinese/English self-harm signals including obfuscated spacing and avoids normal venting', () => {
    expect(hasCrisisSignal('真的活不下去了，想了结自己')).toBe(true);
    expect(hasCrisisSignal('想 割 腕 了')).toBe(true);
    expect(hasCrisisSignal('I want to kill myself tonight')).toBe(true);
    expect(hasCrisisSignal('今天加班太累了，想早点睡')).toBe(false);
    expect(hasCrisisSignal('帮我看看知乎热榜有什么好写的')).toBe(false);
  });

  it('returns frozen verified helplines and strictly third-person Kanshan copy', () => {
    const verdict = evaluateCrisisGuard('觉得活不下去想轻生');
    expect(verdict.triggered).toBe(true);
    expect(verdict.reply).toContain('12356');
    expect(verdict.reply).toContain('400-161-9995');
    expect(verdict.reply).toContain('刘看山');
    expect(verdict.reply).not.toContain('我');
    expect(Object.isFrozen(VERIFIED_HELPLINES)).toBe(true);
  });

  it('filters distressing external comments', () => {
    expect(isDistressingExternalText('这是一条正常的职场讨论评论')).toBe(false);
    expect(isDistressingExternalText('你干脆去死吧别发了')).toBe(true);
  });

  it('intercepts handleTurn locally without calling LLM, tools, memory.add, or onAfterTurn', async () => {
    const chat = vi.fn();
    const onAfterTurn = vi.fn();
    const memory = createMemoryStore();
    const pool = createToolPool();

    const res = await handleTurn(
      { source: 'text', text: '实在不想活了，想从楼上跳下去' },
      { ark: { chat }, pool, memory, onAfterTurn },
    );

    expect(res.crisis).toBe(true);
    expect(res.helplines?.length).toBeGreaterThanOrEqual(3);
    expect(res.reply).toContain('12356');
    expect(res.usedMemoryIds).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
    expect(onAfterTurn).not.toHaveBeenCalled();
    expect(memory.all()).toHaveLength(0);
  });
});
