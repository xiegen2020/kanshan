import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import type {
  SelectionActionKind,
  SelectionFrequencyDTO,
  SelectionRecordDTO,
  SelectionSourceKind,
  SelectionStatsDTO,
  ZhihuQuickHitDTO,
} from '../../shared/apiTypes.js';

export interface SelectionRecordInput {
  query: string;
  action: SelectionActionKind;
  sourceApp?: string;
  captureMethod?: SelectionSourceKind;
  zhihuHits?: number;
  localHits?: number;
  note?: string;
  pinned?: boolean;
  zhihuSnapshot?: ZhihuQuickHitDTO[];
  now?: number;
}

export interface SelectionListOptions {
  limit?: number;
  action?: SelectionActionKind;
  query?: string;
  pinnedOnly?: boolean;
  sourceApp?: string;
}

export interface SelectionStore {
  record(input: SelectionRecordInput): SelectionRecordDTO;
  list(opts?: SelectionListOptions): SelectionRecordDTO[];
  search(query: string, opts?: { limit?: number; excludeId?: number }): SelectionRecordDTO[];
  getLatestSnapshot(query: string): ZhihuQuickHitDTO[] | null;
  getById(id: number): SelectionRecordDTO | null;
  update(id: number, patch: Partial<Pick<SelectionRecordDTO, 'note' | 'pinned'>>): SelectionRecordDTO | null;
  remove(id: number): boolean;
  clearAll(): void;
  topKeywords(limit?: number): SelectionFrequencyDTO[];
  stats(nowMs?: number): SelectionStatsDTO;
  close(): void;
}

type Row = Record<string, SQLOutputValue>;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS selection_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    query TEXT NOT NULL,
    normalized_query TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('zhihu_search','local_search','basket','clip','memory','draft','chat','stock')),
    source_app TEXT NOT NULL DEFAULT 'unknown',
    capture_method TEXT NOT NULL DEFAULT 'manual' CHECK (capture_method IN ('uia','clipboard','manual','studio','pet')),
    zhihu_hits INTEGER NOT NULL DEFAULT 0,
    local_hits INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    zhihu_snapshot_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sel_created ON selection_records(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_sel_norm ON selection_records(normalized_query, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sel_action ON selection_records(action, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sel_pinned ON selection_records(pinned DESC, updated_at DESC);

  CREATE VIRTUAL TABLE IF NOT EXISTS selection_records_fts USING fts5(
    query, note, source_app, content='selection_records', content_rowid='id', tokenize='trigram'
  );

  CREATE TRIGGER IF NOT EXISTS selection_records_ai AFTER INSERT ON selection_records BEGIN
    INSERT INTO selection_records_fts(rowid, query, note, source_app)
    VALUES (new.id, new.query, new.note, new.source_app);
  END;
  CREATE TRIGGER IF NOT EXISTS selection_records_ad AFTER DELETE ON selection_records BEGIN
    INSERT INTO selection_records_fts(selection_records_fts, rowid, query, note, source_app)
    VALUES ('delete', old.id, old.query, old.note, old.source_app);
  END;
  CREATE TRIGGER IF NOT EXISTS selection_records_au AFTER UPDATE ON selection_records BEGIN
    INSERT INTO selection_records_fts(selection_records_fts, rowid, query, note, source_app)
    VALUES ('delete', old.id, old.query, old.note, old.source_app);
    INSERT INTO selection_records_fts(rowid, query, note, source_app)
    VALUES (new.id, new.query, new.note, new.source_app);
  END;
`;

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export function normalizeQueryKey(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseSnapshot(raw: SQLOutputValue): ZhihuQuickHitDTO[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ZhihuQuickHitDTO[]) : [];
  } catch {
    return [];
  }
}

function readRecord(row: Row): SelectionRecordDTO {
  return {
    id: Number(row.id),
    query: String(row.query ?? ''),
    normalizedQuery: String(row.normalized_query ?? ''),
    action: row.action as SelectionActionKind,
    sourceApp: String(row.source_app ?? 'unknown'),
    captureMethod: row.capture_method as SelectionSourceKind,
    zhihuHits: Number(row.zhihu_hits ?? 0),
    localHits: Number(row.local_hits ?? 0),
    note: String(row.note ?? ''),
    pinned: Number(row.pinned ?? 0) === 1,
    zhihuSnapshot: parseSnapshot(row.zhihu_snapshot_json),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function rowLimit(limit: number, fallback = 50): number {
  if (!Number.isFinite(limit)) return fallback;
  return Math.max(0, Math.min(500, Math.floor(limit)));
}

function extractTokens(query: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(normalizeQueryKey(query))) {
    if (!isWordLike) continue;
    if ([...segment].length < 2) continue;
    if (!seen.has(segment)) {
      seen.add(segment);
      out.push(segment);
      if (out.length >= 8) break;
    }
  }
  return out;
}

function compactSnapshot(items?: ZhihuQuickHitDTO[]): ZhihuQuickHitDTO[] {
  if (!Array.isArray(items) || !items.length) return [];
  return items.slice(0, 6).map((item) => ({
    title: item.title.slice(0, 120),
    author: item.author.slice(0, 48),
    contentType: item.contentType.slice(0, 24),
    contentId: item.contentId.slice(0, 48),
    excerpt: item.excerpt.slice(0, 260),
    url: item.url.slice(0, 300),
    votes: Math.max(0, Math.floor(item.votes || 0)),
    comments: Math.max(0, Math.floor(item.comments || 0)),
    topComments: (item.topComments ?? []).slice(0, 2).map((c) => c.slice(0, 140)),
  }));
}

function startOfDayMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function createSelectionStore(dbPath: string): SelectionStore {
  const db = new DatabaseSync(dbPath);
  const rebuildFts = "INSERT INTO selection_records_fts(selection_records_fts) VALUES ('rebuild')";

  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    transaction(() => {
      const hasFts = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'selection_records_fts'").get();
      db.exec(SCHEMA);
      if (!hasFts) db.exec(rebuildFts);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function searchRows(rawQuery: string, excludeId?: number): Row[] {
    const query = rawQuery.trim();
    if (!query) return [];
    const excludeClause = typeof excludeId === 'number' ? ' AND r.id <> ?' : '';
    const excludePlain = typeof excludeId === 'number' ? ' AND id <> ?' : '';
    const excludeParam: SQLInputValue[] = typeof excludeId === 'number' ? [excludeId] : [];

    if (!query.includes('\0') && [...query].length >= 3) {
      const phrase = `"${query.replaceAll('"', '""')}"`;
      try {
        const hits = db.prepare(`
          SELECT r.*, -bm25(selection_records_fts, 2.0, 1.2, 0.5) AS raw
          FROM selection_records_fts
          JOIN selection_records r ON r.id = selection_records_fts.rowid
          WHERE selection_records_fts MATCH ?${excludeClause}
          ORDER BY raw DESC, r.pinned DESC, r.created_at DESC
          LIMIT 40
        `).all(phrase, ...excludeParam);
        if (hits.length > 0) return hits;
      } catch {
        // Fallback to LIKE below when query has special syntax.
      }
    }

    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const exactLike = db.prepare(`
      SELECT *, 0.65 AS raw FROM selection_records
      WHERE (lower(query) LIKE lower(?) ESCAPE '\\' OR lower(note) LIKE lower(?) ESCAPE '\\' OR lower(source_app) LIKE lower(?) ESCAPE '\\')${excludePlain}
      ORDER BY pinned DESC, created_at DESC
      LIMIT 40
    `).all(pattern, pattern, pattern, ...excludeParam);
    if (exactLike.length > 0) return exactLike;

    const tokens = extractTokens(query);
    if (!tokens.length) return [];
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    for (const token of tokens) {
      const p = `%${token.replace(/[\\%_]/g, '\\$&')}%`;
      clauses.push("(lower(query) LIKE ? ESCAPE '\\' OR lower(note) LIKE ? ESCAPE '\\')");
      params.push(p, p);
    }
    return db.prepare(`
      SELECT *, 0.45 AS raw FROM selection_records
      WHERE (${clauses.join(' OR ')})${excludePlain}
      ORDER BY pinned DESC, created_at DESC
      LIMIT 40
    `).all(...params, ...excludeParam);
  }

  return {
    record(input) {
      const query = input.query.trim();
      if (!query) throw new TypeError('Selection record requires a non-empty query');
      const normalized = normalizeQueryKey(query);
      const now = input.now ?? Date.now();
      const sourceApp = (input.sourceApp ?? 'unknown').trim().toLowerCase() || 'unknown';
      const captureMethod = input.captureMethod ?? 'manual';
      const snapshot = compactSnapshot(input.zhihuSnapshot);

      const row = db.prepare(`
        INSERT INTO selection_records(
          query, normalized_query, action, source_app, capture_method,
          zhihu_hits, local_hits, note, pinned, zhihu_snapshot_json, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING *
      `).get(
        query,
        normalized,
        input.action,
        sourceApp,
        captureMethod,
        Math.max(0, Math.floor(input.zhihuHits ?? 0)),
        Math.max(0, Math.floor(input.localHits ?? 0)),
        (input.note ?? '').trim(),
        Number(Boolean(input.pinned)),
        JSON.stringify(snapshot),
        now,
        now,
      );
      return readRecord(row!);
    },

    list(opts = {}) {
      const limit = rowLimit(opts.limit ?? 80, 80);
      const q = opts.query?.trim();
      if (q) {
        const rows = searchRows(q);
        return rows
          .map(readRecord)
          .filter((r) => (!opts.action || r.action === opts.action)
            && (!opts.pinnedOnly || r.pinned)
            && (!opts.sourceApp || r.sourceApp === opts.sourceApp.toLowerCase()))
          .slice(0, limit);
      }

      const conditions: string[] = [];
      const params: SQLInputValue[] = [];
      if (opts.action) {
        conditions.push('action = ?');
        params.push(opts.action);
      }
      if (opts.pinnedOnly) {
        conditions.push('pinned = 1');
      }
      if (opts.sourceApp) {
        conditions.push('source_app = ?');
        params.push(opts.sourceApp.toLowerCase());
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      return db.prepare(`
        SELECT * FROM selection_records
        ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `).all(...params, limit).map(readRecord);
    },

    search(query, opts = {}) {
      const limit = rowLimit(opts.limit ?? 8, 8);
      return searchRows(query, opts.excludeId).slice(0, limit).map(readRecord);
    },

    getLatestSnapshot(query) {
      const key = normalizeQueryKey(query);
      if (!key) return null;
      const row = db.prepare(`
        SELECT zhihu_snapshot_json FROM selection_records
        WHERE normalized_query = ? AND zhihu_hits > 0 AND zhihu_snapshot_json <> '[]'
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `).get(key);
      if (!row) return null;
      const parsed = parseSnapshot(row.zhihu_snapshot_json);
      return parsed.length ? parsed : null;
    },

    getById(id) {
      const row = db.prepare('SELECT * FROM selection_records WHERE id = ?').get(id);
      return row ? readRecord(row) : null;
    },

    update(id, patch) {
      const sets: string[] = [];
      const params: SQLInputValue[] = [];
      if (patch.note !== undefined) {
        sets.push('note = ?');
        params.push(patch.note.trim());
      }
      if (patch.pinned !== undefined) {
        sets.push('pinned = ?');
        params.push(Number(Boolean(patch.pinned)));
      }
      if (!sets.length) {
        const existing = db.prepare('SELECT * FROM selection_records WHERE id = ?').get(id);
        return existing ? readRecord(existing) : null;
      }
      const row = db.prepare(`
        UPDATE selection_records
        SET ${sets.join(', ')}, updated_at = ?
        WHERE id = ?
        RETURNING *
      `).get(...params, Date.now(), id);
      return row ? readRecord(row) : null;
    },

    remove(id) {
      return Number(db.prepare('DELETE FROM selection_records WHERE id = ?').run(id).changes) > 0;
    },

    clearAll() {
      transaction(() => {
        db.exec(`DELETE FROM selection_records; ${rebuildFts}`);
      });
    },

    topKeywords(limit = 16) {
      const rows = db.prepare(`
        SELECT
          normalized_query,
          COUNT(*) AS cnt,
          MAX(created_at) AS last_used_at,
          MAX(pinned) AS any_pinned
        FROM selection_records
        GROUP BY normalized_query
        ORDER BY any_pinned DESC, cnt DESC, last_used_at DESC
        LIMIT ?
      `).all(rowLimit(limit, 16));

      const latestStmt = db.prepare(`
        SELECT query, action, zhihu_hits, local_hits
        FROM selection_records
        WHERE normalized_query = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `);
      const appsStmt = db.prepare(`
        SELECT DISTINCT source_app
        FROM selection_records
        WHERE normalized_query = ? AND source_app <> 'unknown'
        ORDER BY created_at DESC
        LIMIT 4
      `);

      return rows.map((row): SelectionFrequencyDTO => {
        const key = String(row.normalized_query);
        const latest = latestStmt.get(key) as Row | undefined;
        const apps = appsStmt.all(key).map((a) => String(a.source_app));
        return {
          normalizedQuery: key,
          displayQuery: String(latest?.query ?? key),
          count: Number(row.cnt ?? 0),
          lastUsedAt: Number(row.last_used_at ?? 0),
          lastAction: (latest?.action as SelectionActionKind) ?? 'zhihu_search',
          sourceApps: apps,
          zhihuHits: Number(latest?.zhihu_hits ?? 0),
          localHits: Number(latest?.local_hits ?? 0),
          pinned: Number(row.any_pinned ?? 0) === 1,
        };
      });
    },

    stats(nowMs = Date.now()) {
      const todayStart = startOfDayMs(nowMs);
      const summary = db.prepare(`
        SELECT
          COUNT(*) AS total_records,
          SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today_records,
          COUNT(DISTINCT normalized_query) AS unique_queries,
          SUM(CASE WHEN action = 'zhihu_search' THEN 1 ELSE 0 END) AS zhihu_searches,
          SUM(CASE WHEN action = 'local_search' THEN 1 ELSE 0 END) AS local_searches
        FROM selection_records
      `).get(todayStart) as Row;

      const appRows = db.prepare(`
        SELECT source_app, COUNT(*) AS cnt
        FROM selection_records
        WHERE source_app <> 'unknown'
        GROUP BY source_app
        ORDER BY cnt DESC
        LIMIT 6
      `).all();

      const total = Number(summary?.total_records ?? 0);
      // 每次划词快搜/记录约省去「切窗口+打开搜索+粘贴+记笔记」约 18 秒
      const estimatedMinutesSaved = Number(((total * 18) / 60).toFixed(1));

      return {
        totalRecords: total,
        todayRecords: Number(summary?.today_records ?? 0),
        uniqueQueries: Number(summary?.unique_queries ?? 0),
        zhihuSearches: Number(summary?.zhihu_searches ?? 0),
        localSearches: Number(summary?.local_searches ?? 0),
        estimatedMinutesSaved,
        topApps: appRows.map((r) => ({ app: String(r.source_app), count: Number(r.cnt ?? 0) })),
      };
    },

    close() {
      db.close();
    },
  };
}
