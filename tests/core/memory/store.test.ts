import { describe, it, expect } from 'vitest';
import { createMemoryStore, type Persist } from '../../../src/core/memory/store.js';

function memPersist(): Persist & { raw(): string | null } {
  let data: string | null = null;
  return {
    read: () => data,
    write: (s) => {
      data = s;
    },
    raw: () => data,
  };
}

const DAY = 24 * 60 * 60 * 1000;

describe('MemoryStore', () => {
  it('中文检索能命中（"辞职" 找到那条）', () => {
    const store = createMemoryStore({ persist: memPersist() });
    store.add({ kind: 'event', text: '你今天说想辞职，但还没跟家里讲' });
    store.add({ kind: 'note', text: '你养了一只叫团子的猫' });
    const hits = store.search('辞职');
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toContain('辞职');
  });

  it('muted 的条目不再出现在检索结果', () => {
    const store = createMemoryStore({ persist: memPersist() });
    const m = store.add({ kind: 'event', text: '你辞职那事，别再提了' });
    store.mute(m.id);
    expect(store.search('辞职')).toHaveLength(0);
    // 但 all() 仍能看到（面板要能显示"它忘了什么"）
    expect(store.all().find((i) => i.id === m.id)?.muted).toBe(true);
  });

  it('decay 只清掉超期条目，返回清理条数', () => {
    let now = 1_000 * DAY;
    const store = createMemoryStore({ persist: memPersist(), now: () => now });
    store.add({ kind: 'event', text: '很久以前的事' });
    now += 40 * DAY;
    store.add({ kind: 'event', text: '昨天的事' });
    expect(store.decay(30)).toBe(1);
    expect(store.all().map((i) => i.text)).toEqual(['昨天的事']);
  });

  it('重启后能从持久化读回', () => {
    const persist = memPersist();
    const a = createMemoryStore({ persist });
    a.add({ kind: 'promise', text: '这周把那篇回答写完' });
    const b = createMemoryStore({ persist });
    expect(b.all()).toHaveLength(1);
    expect(b.search('回答')[0].kind).toBe('promise');
  });

  it('空库检索返回空数组，不抛', () => {
    const store = createMemoryStore({ persist: memPersist() });
    expect(store.search('随便')).toEqual([]);
    expect(store.search('')).toEqual([]);
  });

  it('没有持久化适配器时也能在内存里工作', () => {
    const store = createMemoryStore();
    store.add({ kind: 'note', text: '无盘模式' });
    expect(store.all()).toHaveLength(1);
  });
});
