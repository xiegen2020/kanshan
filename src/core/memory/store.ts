import MiniSearch from 'minisearch';

export type MemoryKind = 'event' | 'promise' | 'pref' | 'note';

export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  text: string;
  ts: number;
  muted: boolean;
}

/** 可注入的持久化：测试用内存，生产用 JSON 文件 */
export interface Persist {
  read(): string | null;
  write(s: string): void;
}

export interface MemoryStore {
  add(item: { kind: MemoryKind; text: string }): MemoryItem;
  search(q: string, k?: number): MemoryItem[];
  mute(id: string): void;
  decay(days: number): number;
  all(): MemoryItem[];
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * MiniSearch 默认按空白切词，中文整句会变成一个 token（搜"辞职"命中 0）。
 * 这里对中文按「单字 + 二元组」切，英文/数字按词切。
 */
export function cjkTokenize(text: string): string[] {
  const out: string[] = [];
  const runs = text.toLowerCase().match(/[\u4e00-\u9fa5]+|[a-z0-9]+/g) ?? [];
  for (const run of runs) {
    if (/^[a-z0-9]+$/.test(run)) {
      out.push(run);
      continue;
    }
    for (let i = 0; i < run.length; i++) {
      out.push(run[i]);
      if (i + 1 < run.length) out.push(run.slice(i, i + 2));
    }
  }
  return out;
}

export function createMemoryStore(opts: { persist?: Persist; now?: () => number } = {}): MemoryStore {
  const now = opts.now ?? (() => Date.now());
  const persist = opts.persist;
  let items: MemoryItem[] = [];
  let seq = 0;

  const index = new MiniSearch<MemoryItem>({
    fields: ['text'],
    storeFields: ['text', 'kind', 'ts', 'muted'],
    tokenize: cjkTokenize,
    searchOptions: { prefix: true, fuzzy: 0.2, combineWith: 'OR', tokenize: cjkTokenize },
  });

  function rebuild(list: MemoryItem[]): void {
    index.removeAll();
    index.addAll(list.map((i) => ({ ...i, id: i.id })));
  }

  function flush(): void {
    persist?.write(JSON.stringify(items));
  }

  if (persist) {
    const raw = persist.read();
    if (raw) {
      try {
        items = JSON.parse(raw) as MemoryItem[];
        seq = items.length;
      } catch {
        items = [];
      }
    }
  }
  rebuild(items);

  return {
    add({ kind, text }) {
      const item: MemoryItem = {
        id: `m${++seq}_${now()}`,
        kind,
        text: text.trim(),
        ts: now(),
        muted: false,
      };
      items.push(item);
      index.add(item);
      flush();
      return item;
    },

    search(q, k = 5) {
      const query = q.trim();
      if (!query) return [];
      const mutedIds = new Set(items.filter((i) => i.muted).map((i) => i.id));
      return index
        .search(query)
        .filter((r) => !mutedIds.has(String(r.id)))
        .slice(0, k)
        .map((r) => items.find((i) => i.id === String(r.id))!)
        .filter(Boolean);
    },

    mute(id) {
      const item = items.find((i) => i.id === id);
      if (!item || item.muted) return;
      item.muted = true;
      rebuild(items);
      flush();
    },

    decay(days) {
      const cutoff = now() - days * DAY;
      const before = items.length;
      items = items.filter((i) => i.ts >= cutoff);
      const removed = before - items.length;
      if (removed) {
        rebuild(items);
        flush();
      }
      return removed;
    },

    all() {
      return [...items];
    },
  };
}
