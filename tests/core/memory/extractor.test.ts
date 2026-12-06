import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextGenClient } from '../../../src/core/persona.js';
import { extractMemoriesP1, reconcileAndStore, shouldTriggerExtract } from '../../../src/core/memory/extractor.js';
import { createSqliteMemoryStore, type SqliteMemoryStore } from '../../../src/core/memory/sqliteStore.js';

const cat = {
  kind: 'fact', subject: '宠物', content: '用户养了一只三花猫', importance: 3, confidence: 0.95,
  happenedAt: '2026-12-05', supersedes: null,
} as const;
const rawCat = {
  kind: cat.kind, subject: cat.subject, content: cat.content, importance: cat.importance,
  confidence: cat.confidence, happened_at: cat.happenedAt, supersedes: null,
};

function makeClient(...responses: string[]) {
  const complete = vi.fn<TextGenClient['complete']>();
  for (const response of responses) complete.mockResolvedValueOnce(response);
  return { complete };
}

describe('P1 memory extraction', () => {
  it.each(['记住', '别忘了', '我答应', '别提', '不要提', '以后别问', '我叫', '我住', '答应', '约定', '这周', '明天', '下周'])(
    'triggers on %s immediately', (keyword) => {
      expect(shouldTriggerExtract(`好，${keyword}这件事`, 0)).toBe(true);
    },
  );

  it('batches ordinary conversation at six turns', () => {
    expect(shouldTriggerExtract('今天挺忙')).toBe(false);
    expect(shouldTriggerExtract('今天挺忙', 5)).toBe(false);
    expect(shouldTriggerExtract('今天挺忙', 6)).toBe(true);
  });

  it.each([
    JSON.stringify([rawCat]),
    JSON.stringify({ memories: [rawCat] }),
    `\`\`\`json\n${JSON.stringify([rawCat])}\n\`\`\``,
  ])('decodes a valid model response', async (response) => {
    const client = makeClient(response);
    expect(await extractMemoriesP1(client, {
      userText: '记住我养了一只猫', existingSummary: '用户喜欢猫', date: '2026-12-06',
    })).toEqual([cat]);
    expect(client.complete).toHaveBeenCalledTimes(1);
    expect(client.complete).toHaveBeenCalledWith(expect.objectContaining({
      temperature: 0, prompt: expect.stringContaining('2026-12-06'), system: expect.stringContaining('JSON'),
    }));
  });

  it('retries an invalid response once', async () => {
    const client = makeClient('no JSON', JSON.stringify({ memories: [rawCat] }));
    expect(await extractMemoriesP1(client, { userText: '记住' })).toEqual([cat]);
    expect(client.complete).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed fields and contains model failures', async () => {
    const client = makeClient(JSON.stringify([{ ...rawCat, importance: 6 }]));
    client.complete.mockRejectedValueOnce(new Error('model offline'));
    expect(await extractMemoriesP1(client, { userText: '记住' })).toEqual([]);
    expect(client.complete).toHaveBeenCalledTimes(2);
  });
});

describe('P2 memory reconciliation', () => {
  let store: SqliteMemoryStore;

  beforeEach(() => { store = createSqliteMemoryStore(':memory:'); });
  afterEach(() => { store.close(); });

  it('writes unmatched memories and applies a boundary before subsequent extraction items', async () => {
    const client = makeClient();
    store.add({ kind: 'event', content: '谈到旧工作' });
    const result = await reconcileAndStore(client, store, [
      { ...cat, kind: 'boundary', subject: '旧工作', content: '不要再提旧工作' },
      cat,
    ]);
    expect(result).toEqual({ added: 2, updated: 0, deleted: 0, skipped: 0 });
    expect(client.complete).not.toHaveBeenCalled();
    expect(store.list({ kind: 'fact' })).toMatchObject([{ content: cat.content, happenedAt: cat.happenedAt }]);
    expect(store.list({ kind: 'event', includeArchived: true })).toMatchObject([{ status: 'archived' }]);
    expect(store.list({ kind: 'boundary' })).toMatchObject([{ subject: '旧工作', pinned: true }]);
  });

  it('applies the P2 update and ignores a semantic duplicate', async () => {
    const old = store.add({ kind: 'fact', content: cat.content });
    const client = makeClient(
      JSON.stringify({ ops: [{ event: 'UPDATE', id: String(old.id), text: '用户养了一只三岁的三花猫' }] }),
      JSON.stringify({ ops: [{ event: 'NOOP' }] }),
    );
    expect(await reconcileAndStore(client, store, [cat])).toEqual({ added: 0, updated: 1, deleted: 0, skipped: 0 });
    expect(store.list()).toMatchObject([{ id: old.id, content: '用户养了一只三岁的三花猫' }]);
    expect(await reconcileAndStore(client, store, [{ ...cat, content: '三花猫' }]))
      .toEqual({ added: 0, updated: 0, deleted: 0, skipped: 1 });
    expect(client.complete).toHaveBeenCalledTimes(2);
    expect(client.complete).toHaveBeenCalledWith(expect.objectContaining({ temperature: 0 }));
  });

  it('supersedes a contradicted memory and records the replacement as a new row', async () => {
    const old = store.add({ kind: 'fact', content: '三花猫叫米粒' });
    const client = makeClient(`\`\`\`json\n${JSON.stringify({ ops: [
      { event: 'DELETE', id: old.id }, { event: 'ADD', text: '三花猫叫豆豆' },
    ] })}\n\`\`\``);
    expect(await reconcileAndStore(client, store, [{ ...cat, content: '三花猫' }]))
      .toEqual({ added: 1, updated: 0, deleted: 1, skipped: 0 });
    expect(store.list()).toMatchObject([{ content: '三花猫叫豆豆' }]);
    expect(store.list({ includeArchived: true }).find(({ id }) => id === old.id)?.status).toBe('superseded');
  });

  it('falls back to add when model output cannot be parsed', async () => {
    store.add({ kind: 'fact', content: '三花猫叫米粒' });
    const client = makeClient('bad JSON');
    expect(await reconcileAndStore(client, store, [{ ...cat, content: '三花猫' }]))
      .toEqual({ added: 1, updated: 0, deleted: 0, skipped: 0 });
    expect(store.list()).toHaveLength(2);
  });

  it('rejects a mixed operation batch targeting a memory outside the candidates', async () => {
    const similar = store.add({ kind: 'fact', content: '三花猫叫米粒' });
    const unrelated = store.add({ kind: 'promise', content: '明天去公园' });
    const client = makeClient(JSON.stringify({ ops: [
      { event: 'DELETE', id: similar.id }, { event: 'UPDATE', id: unrelated.id, text: '无关改动' },
    ] }));
    await reconcileAndStore(client, store, [{ ...cat, content: '三花猫' }]);
    expect(store.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: similar.id, status: 'active' }),
      expect.objectContaining({ id: unrelated.id, content: unrelated.content }),
    ]));
    expect(store.list()).toHaveLength(3);
  });
});
