import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSqliteMemoryStore, type SqliteMemoryStore } from '../../../src/core/memory/sqliteStore.js';

const DAY = 86_400_000;
let store: SqliteMemoryStore;

beforeEach(() => { store = createSqliteMemoryStore(':memory:'); });
afterEach(() => { store.close(); });

describe('SQLite memory recall', () => {
  it('finds one- and two-character CJK substrings in content and subject', () => {
    const memory = store.add({ kind: 'fact', subject: '宠物', content: '养了一只三花猫' });
    for (const query of ['猫', '三花', '宠物']) {
      expect(store.search(query).map(({ id }) => id)).toEqual([memory.id]);
    }
  });

  it('uses trigram relevance and gives subject matches extra weight', () => {
    const contentHit = store.add({ kind: 'fact', content: '夜跑公园', subject: '运动健身', now: 0 });
    const subjectHit = store.add({ kind: 'fact', content: '运动健身', subject: '夜跑公园', now: 0 });
    expect(store.search('夜跑公园', { now: 0 }).map(({ id }) => id)).toEqual([subjectHit.id, contentHit.id]);
  });

  it.each(['OR * " -', '%_\\', '%', '"', '"""'])('matches %s literally', (query) => {
    store.add({ kind: 'fact', content: 'unrelated' });
    const literal = store.add({ kind: 'fact', content: `命令 ${query} 结束` });
    expect(store.search(query).map(({ id }) => id)).toEqual([literal.id]);
  });

  it('hard-filters boundaries, matching both fields and boundary content tokens', () => {
    store.add({ kind: 'boundary', subject: '离婚', content: '不要提及体重或 Divorce', now: 0 });
    store.add({ kind: 'event', subject: '关于离婚', content: '今天聊过', importance: 5, now: 0 });
    store.add({ kind: 'fact', content: '讨论体重变化', importance: 5, now: 0 });
    store.add({ kind: 'fact', content: 'DIVORCE update', importance: 5, now: 0 });
    const safe = store.add({ kind: 'fact', content: '喜欢喝绿茶', importance: 4, now: 0 });
    expect(store.search('离婚')).toEqual([]);
    expect(store.search('体重')).toEqual([]);
    expect(store.search('update')).toEqual([]);
    expect(store.search('', { limit: 1, now: 0 }).map(({ id }) => id)).toEqual([safe.id]);
    expect(store.openingContext(1).map(({ id }) => id)).toEqual([safe.id]);
  });

  it('ranks equal LIKE matches by kind half-life and updates only returned hits', () => {
    const event = store.add({ kind: 'event', content: '见过海', now: 0 });
    const fact = store.add({ kind: 'fact', content: '喜欢海', now: 0 });
    const warm = store.search('海', { limit: 1, now: 30 * DAY });
    expect(warm).toMatchObject([{ id: fact.id, hitCount: 1, lastHitAt: 30 * DAY }]);
    expect(store.list().find(({ id }) => id === event.id)?.hitCount).toBe(0);
    const sameDay = store.add({ kind: 'event', content: '又看海', now: 27 * DAY });
    expect(store.search('海', { limit: 1, now: 30 * DAY })[0].id).not.toBe(sameDay.id);
  });

  it('includes pinned and high-importance active memories in empty recall', () => {
    const pinned = store.add({ kind: 'promise', content: '周末写信', importance: 1 });
    const important = store.add({ kind: 'fact', content: '喜欢书法', importance: 5 });
    store.add({ kind: 'fact', content: '普通条目' });
    const archived = store.add({ kind: 'fact', content: '历史条目', importance: 5 });
    store.update(archived.id, { status: 'archived' });
    expect(store.search(' ').map(({ id }) => id)).toEqual([important.id, pinned.id]);
    expect(store.openingContext().map(({ id }) => id)).toEqual([pinned.id, important.id]);
  });
});

describe('SQLite memory writes', () => {
  it('deduplicates exact active rows while preserving their original fields', () => {
    const memory = store.add({ kind: 'promise', content: '写回答', now: 10 });
    expect(store.add({ kind: 'promise', content: '写回答', importance: 5, now: 20 })).toEqual({
      ...memory, updatedAt: 20,
    });
    expect(memory).toMatchObject({ subject: '用户', pinned: true, createdAt: 10 });
    store.update(memory.id, { status: 'archived' });
    expect(store.add({ kind: 'promise', content: '写回答' }).id).not.toBe(memory.id);
  });

  it('maintains the trigram index on update, delete, clear, and subsequent inserts', () => {
    const memory = store.add({ kind: 'event', content: '三花猫' });
    expect(store.update(memory.id, { content: '布偶猫', subject: '领养记录', pinned: false, dueAt: null }))
      .toMatchObject({ content: '布偶猫', subject: '领养记录', pinned: false, dueAt: null });
    expect(store.search('三花猫')).toEqual([]);
    expect(store.search('布偶猫')[0].id).toBe(memory.id);
    expect(store.remove(memory.id)).toBe(true);
    expect(store.remove(memory.id)).toBe(false);
    expect(store.update(memory.id, { importance: 5 })).toBeNull();
    expect(store.search('布偶猫')).toEqual([]);
    store.add({ kind: 'fact', content: '橘猫领养' });
    store.clearAll();
    expect(store.list({ includeArchived: true })).toEqual([]);
    expect(store.search('橘猫领养')).toEqual([]);
    expect(store.add({ kind: 'fact', content: '橘猫领养' }).id).toBe(store.search('橘猫领养')[0].id);
  });

  it('archives exact topic mentions on mute and blocks new matches', () => {
    const memory = store.add({ kind: 'event', subject: '换工作', content: '聊过那个话题' });
    expect(store.muteTopic('换工作', '工作话题先翻篇')).toMatchObject({
      kind: 'boundary', subject: '换工作', importance: 5, pinned: true,
    });
    expect(store.list({ kind: 'event' })).toEqual([]);
    expect(store.list({ kind: 'event', includeArchived: true })).toMatchObject([{ id: memory.id, status: 'archived' }]);
    store.add({ kind: 'fact', content: '又想换工作', importance: 5 });
    expect(store.openingContext()).toEqual([]);
  });

  it('can turn a true deletion into a boundary without muting unrelated default subjects', () => {
    const memory = store.add({ kind: 'fact', content: '离职计划' });
    store.add({ kind: 'fact', content: '喜欢橘猫' });
    expect(store.remove(memory.id, { addBoundary: true })).toBe(true);
    expect(store.list({ includeArchived: true }).some(({ id }) => id === memory.id)).toBe(false);
    expect(store.list({ kind: 'boundary' })).toHaveLength(1);
    store.add({ kind: 'event', content: '又聊了离职计划' });
    expect(store.search('离职计划')).toEqual([]);
    expect(store.search('橘猫')).toHaveLength(1);
  });

  it('decays only low-importance unpinned memories past the last-use cutoff', () => {
    const stale = store.add({ kind: 'event', importance: 2, content: '过期记录', now: 0 });
    const recentHit = store.add({ kind: 'fact', importance: 2, content: '复习记录', now: 0 });
    store.add({ kind: 'promise', importance: 1, content: '固定记录', now: 0 });
    store.add({ kind: 'event', importance: 3, content: '重要记录', now: 0 });
    store.search('复习记录', { now: 35 * DAY });
    expect(store.decay(30, 40 * DAY)).toBe(1);
    expect(store.list({ includeArchived: true }).find(({ id }) => id === stale.id)?.status).toBe('archived');
    expect(store.list().map(({ id }) => id)).toContain(recentHit.id);
    expect(store.list()).toHaveLength(3);
  });

  it('returns due and old unheard promises while excluding inactive and recalled reminders', () => {
    const due = store.add({ kind: 'promise', content: '到期', dueAt: 5 * DAY, now: 3 * DAY });
    const unheard = store.add({ kind: 'promise', content: '旧承诺', now: 0 });
    const inactive = store.add({ kind: 'promise', content: '不再提醒', dueAt: 1, now: 0 });
    store.update(inactive.id, { status: 'archived' });
    store.add({ kind: 'promise', content: '未来承诺', dueAt: 6 * DAY, now: 4 * DAY });
    store.add({ kind: 'promise', content: '已提醒', now: 0 });
    store.search('已提醒', { now: DAY });
    expect(store.duePromises(5 * DAY).map(({ id }) => id)).toEqual([due.id, unheard.id]);
  });
});

describe('SQLite companion data', () => {
  it('includes feed events once in the recent paper notes', () => {
    store.add({ kind: 'fact', content: '常驻事实', now: 4 });
    store.add({ kind: 'event', content: '一起读书', now: 1 });
    store.add({ kind: 'promise', content: '一起散步', now: 2 });
    expect(store.recordFeed('苹果', '好吃', 3)).toMatchObject({ food: '苹果', reply: '好吃', createdAt: 3 });
    expect(store.listFeeds(1)).toHaveLength(1);
    expect(store.paperNotes().map(({ content }) => content)).toEqual(['用户喂刘看山吃了苹果', '一起散步', '一起读书']);
  });

  it('upserts diaries by date and orders them newest first', () => {
    const entry = store.addDiary({ date: '2026-12-06', content: '初稿', now: 100 });
    store.addDiary({ date: '2026-12-05', content: '早一天', now: 200 });
    expect(entry.mood).toBe('calm');
    const edited = store.addDiary({ date: '2026-12-06', content: '修订', mood: 'happy', now: 300 });
    expect(edited).toMatchObject({ id: entry.id, content: '修订', mood: 'happy', createdAt: 100 });
    expect(store.listDiary(1)).toEqual([edited]);
  });

  it('stores revised drafts and expires cached JSON at the requested age', () => {
    const draft = { id: 'a', title: '标题', markdown: '初稿', materialsJson: '[]', answersJson: '{}', styleCard: '', updatedAt: 1 };
    expect(store.saveDraft(draft)).toEqual(draft);
    const edited = store.saveDraft({ ...draft, markdown: '修订', updatedAt: 2 });
    expect(store.listDrafts()).toEqual([edited]);
    expect(store.getDraft('a')).toEqual(edited);
    expect(store.deleteDraft('a')).toBe(true);
    expect(store.getDraft('a')).toBeNull();
    expect(store.deleteDraft('a')).toBe(false);
    store.setCache('hot', { count: 1 }, 0);
    expect(store.getCache<{ count: number }>('hot', 10, 10)).toEqual({ count: 1 });
    expect(store.getCache('hot', 10, 11)).toBeNull();
    store.setCache('hot', ['fresh'], 12);
    expect(store.getCache('hot', 10, 13)).toEqual(['fresh']);
  });

  it('reopens an existing database with its trigram index intact', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sqlite-store-'));
    try {
      const path = join(dir, 'pet.sqlite');
      const first = createSqliteMemoryStore(path);
      try {
        first.add({ kind: 'event', content: '三花猫' });
      } finally {
        first.close();
      }
      const reopened = createSqliteMemoryStore(path);
      try {
        expect(reopened.search('三花猫')).toMatchObject([{ content: '三花猫', hitCount: 1 }]);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
