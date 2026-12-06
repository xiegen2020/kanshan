import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import type { BasketItemDTO, ZhihuQuickHitDTO } from '../../shared/apiTypes.js';

export interface BasketStore {
  add(input: {
    query: string;
    sourceApp?: string;
    note?: string;
    tags?: string[];
    zhihuStatus?: BasketItemDTO['zhihuStatus'];
    zhihuSnapshot?: ZhihuQuickHitDTO[];
    now?: number;
  }): BasketItemDTO;
  updateZhihu(id: number, patch: { status: BasketItemDTO['zhihuStatus']; snapshot: ZhihuQuickHitDTO[] }): BasketItemDTO | null;
  update(id: number, patch: { note?: string; tags?: string[] }): BasketItemDTO | null;
  list(limit?: number): BasketItemDTO[];
  getById(id: number): BasketItemDTO | null;
  remove(id: number): boolean;
  clear(): void;
  count(): number;
  close(): void;
}

type Row = Record<string, SQLOutputValue>;

function readArray<T>(value: SQLOutputValue): T[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readItem(row: Row): BasketItemDTO {
  return {
    id: Number(row.id),
    query: String(row.query),
    sourceApp: String(row.source_app),
    note: String(row.note),
    tags: readArray<string>(row.tags_json),
    zhihuStatus: row.zhihu_status as BasketItemDTO['zhihuStatus'],
    zhihuSnapshot: readArray<ZhihuQuickHitDTO>(row.zhihu_snapshot_json),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function createBasketStore(dbPath: string): BasketStore {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS basket_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        query TEXT NOT NULL,
        source_app TEXT NOT NULL DEFAULT 'unknown',
        note TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        zhihu_status TEXT NOT NULL DEFAULT 'pending' CHECK (zhihu_status IN ('pending', 'ready', 'offline')),
        zhihu_snapshot_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_basket_created ON basket_items(created_at DESC, id DESC);
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  function getById(id: number): BasketItemDTO | null {
    const row = db.prepare('SELECT * FROM basket_items WHERE id = ?').get(id);
    return row ? readItem(row) : null;
  }

  return {
    add(input) {
      const query = input.query.trim();
      if (!query) throw new TypeError('Basket item requires a non-empty query');
      const now = input.now ?? Date.now();
      const row = db.prepare(`
        INSERT INTO basket_items (
          query, source_app, note, tags_json, zhihu_status, zhihu_snapshot_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING *
      `).get(
        query, input.sourceApp?.trim() || 'unknown', input.note ?? '', JSON.stringify(input.tags ?? []),
        input.zhihuStatus ?? 'pending', JSON.stringify(input.zhihuSnapshot ?? []), now, now,
      );
      return readItem(row!);
    },
    updateZhihu(id, { status, snapshot }) {
      const row = db.prepare(`
        UPDATE basket_items
        SET zhihu_status = ?, zhihu_snapshot_json = ?, updated_at = max(updated_at, ?)
        WHERE id = ? RETURNING *
      `).get(status, JSON.stringify(snapshot), Date.now(), id);
      return row ? readItem(row) : null;
    },
    update(id, { note, tags }) {
      if (note === undefined && tags === undefined) return getById(id);
      const row = db.prepare(`
        UPDATE basket_items
        SET note = coalesce(?, note), tags_json = coalesce(?, tags_json), updated_at = max(updated_at, ?)
        WHERE id = ? RETURNING *
      `).get(note ?? null, tags === undefined ? null : JSON.stringify(tags), Date.now(), id);
      return row ? readItem(row) : null;
    },
    list(limit) {
      const rowLimit = limit === undefined || !Number.isFinite(limit)
        ? -1
        : Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(limit)));
      return db.prepare('SELECT * FROM basket_items ORDER BY created_at DESC, id DESC LIMIT ?')
        .all(rowLimit).map(readItem);
    },
    getById,
    remove(id) {
      return Number(db.prepare('DELETE FROM basket_items WHERE id = ?').run(id).changes) > 0;
    },
    clear() {
      db.exec('DELETE FROM basket_items');
    },
    count() {
      return Number(db.prepare('SELECT count(*) AS total FROM basket_items').get()?.total ?? 0);
    },
    close() {
      db.close();
    },
  };
}

export function basketItemsToDraftComments(items: BasketItemDTO[]): Array<{ id: string; author: string; text: string; likes: number }> {
  return items.flatMap((item) => {
    const id = `basket-${item.id}`;
    const lines = [item.query];
    if (item.note.trim()) lines.push(`备注：${item.note}`);
    if (item.tags.length) lines.push(`标签：${item.tags.join('、')}`);

    const sources = [...item.zhihuSnapshot].sort((a, b) => b.votes - a.votes).slice(0, 2);
    return [
      { id, author: '用户', text: lines.join('\n'), likes: 0 },
      ...sources.map((hit, index) => ({
        id: `${id}-zhihu-${index + 1}`,
        author: hit.author.trim() || '知乎答主',
        text: [hit.title.trim(), hit.excerpt.trim()].filter(Boolean).join('\n'),
        likes: hit.votes,
      })),
    ];
  });
}
