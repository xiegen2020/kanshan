import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import type { DiaryComicMeta } from '../diary/comicPainter.js';

export type MemoryKind = 'fact' | 'event' | 'promise' | 'boundary' | 'preference';

export interface MemoryRecord {
  id: number;
  kind: MemoryKind;
  subject: string;
  content: string;
  importance: number;
  confidence: number;
  happenedAt: string | null;
  dueAt: number | null;
  createdAt: number;
  updatedAt: number;
  lastHitAt: number | null;
  hitCount: number;
  pinned: boolean;
  status: 'active' | 'superseded' | 'archived';
}

export interface DiaryEntry {
  id: number;
  date: string;
  content: string;
  mood: string;
  createdAt: number;
  comic?: DiaryComicMeta;
}

export interface FeedLog {
  id: number;
  food: string;
  reply: string;
  createdAt: number;
}

export interface DraftRecord {
  id: string;
  title: string;
  markdown: string;
  materialsJson: string;
  answersJson: string;
  styleCard: string;
  metaJson?: string;
  updatedAt: number;
}

type MemoryInput = Pick<MemoryRecord, 'kind' | 'content'> & Partial<Pick<MemoryRecord,
  'subject' | 'importance' | 'confidence' | 'happenedAt' | 'dueAt' | 'pinned'
>> & { now?: number };
type MemoryPatch = Partial<Pick<MemoryRecord, 'content' | 'subject' | 'importance' | 'pinned' | 'status' | 'dueAt'>>;

export interface SqliteMemoryStore {
  add(input: MemoryInput): MemoryRecord;
  search(query: string, opts?: { limit?: number; now?: number }): MemoryRecord[];
  openingContext(limit?: number): MemoryRecord[];
  muteTopic(topic: string, reason?: string): MemoryRecord;
  list(opts?: { kind?: MemoryKind; includeArchived?: boolean }): MemoryRecord[];
  update(id: number, patch: MemoryPatch): MemoryRecord | null;
  remove(id: number, opts?: { addBoundary?: boolean }): boolean;
  clearAll(): void;
  decay(days?: number, now?: number): number;
  duePromises(now?: number): MemoryRecord[];
  paperNotes(limit?: number): MemoryRecord[];
  addDiary(entry: { date: string; content: string; mood?: string; now?: number }): DiaryEntry;
  getDiaryByDate(date: string): DiaryEntry | null;
  setDiaryComic(date: string, comic: DiaryComicMeta | null): DiaryEntry | null;
  listDiary(limit?: number): DiaryEntry[];
  recordFeed(food: string, reply: string, now?: number, options?: { remember?: boolean }): FeedLog;
  listFeeds(limit?: number): FeedLog[];
  saveDraft(d: DraftRecord): DraftRecord;
  listDrafts(): DraftRecord[];
  getDraft(id: string): DraftRecord | null;
  deleteDraft(id: string): boolean;
  getCache<T>(key: string, maxAgeMs: number, now?: number): T | null;
  setCache(key: string, payload: unknown, now?: number): void;
  close(): void;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('fact','event','promise','boundary','preference')),
    subject TEXT NOT NULL DEFAULT '用户',
    content TEXT NOT NULL,
    importance INTEGER NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
    confidence REAL NOT NULL DEFAULT 0.8,
    happened_at TEXT,
    due_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_hit_at INTEGER,
    hit_count INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','archived')),
    superseded_by INTEGER REFERENCES memories(id)
  );
  CREATE INDEX IF NOT EXISTS idx_mem_live ON memories(status, kind, importance DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_mem_live ON memories(kind, subject, content) WHERE status = 'active';

  CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
    content, subject, content='memories', content_rowid='id', tokenize='trigram'
  );
  CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, content, subject) VALUES (new.id, new.content, new.subject);
  END;
  CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, subject)
    VALUES ('delete', old.id, old.content, old.subject);
  END;
  CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, content, subject)
    VALUES ('delete', old.id, old.content, old.subject);
    INSERT INTO memories_fts(rowid, content, subject) VALUES (new.id, new.content, new.subject);
  END;

  CREATE TABLE IF NOT EXISTS diary_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL UNIQUE, content TEXT NOT NULL,
    mood TEXT NOT NULL DEFAULT 'calm', comic_json TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS feed_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, food TEXT NOT NULL, reply TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, markdown TEXT NOT NULL,
    materials_json TEXT NOT NULL DEFAULT '[]', answers_json TEXT NOT NULL DEFAULT '{}',
    style_card TEXT NOT NULL DEFAULT '', meta_json TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS zhihu_cache (
    cache_key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
`;

const DAY_MS = 86_400_000;
const DEFAULT_SUBJECT = '用户';
const RECALLABLE = "status = 'active' AND kind <> 'boundary'";
const OPENING = '(pinned = 1 OR importance >= 4)';
const HALF_LIFE_DAYS: Record<MemoryKind, number> = {
  boundary: 36_500, promise: 365, preference: 365, fact: 180, event: 30,
};
const PATCH_COLUMNS = {
  content: 'content', subject: 'subject', importance: 'importance', pinned: 'pinned', status: 'status', dueAt: 'due_at',
} as const satisfies Record<keyof MemoryPatch, string>;

type Row = Record<string, SQLOutputValue>;
const DIARY_FIELDS = 'id, date, content, mood, comic_json AS comicJson, created_at AS createdAt';

function parseDiaryComic(raw: unknown): DiaryComicMeta | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<DiaryComicMeta>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.imageFile !== 'string' || !parsed.imageFile) {
      return undefined;
    }
    const validStyles = new Set(['single-panel', 'four-panel', 'six-panel', 'eight-panel', 'multi-page']);
    const style = typeof parsed.style === 'string' && validStyles.has(parsed.style)
      ? (parsed.style as DiaryComicMeta['style'])
      : 'four-panel';
    return {
      imageFile: parsed.imageFile,
      style,
      ...(typeof parsed.title === 'string' && parsed.title ? { title: parsed.title } : {}),
      ...(parsed.cols === 1 || parsed.cols === 2 ? { cols: parsed.cols } : {}),
      ...(typeof parsed.rows === 'number' && parsed.rows > 0 ? { rows: parsed.rows } : {}),
      panels: Array.isArray(parsed.panels) ? parsed.panels.filter((p): p is string => typeof p === 'string') : [],
      ...(Array.isArray(parsed.panelItems) ? { panelItems: parsed.panelItems } : {}),
      ...(Array.isArray(parsed.pages) ? { pages: parsed.pages } : {}),
      prompt: typeof parsed.prompt === 'string' ? parsed.prompt : '',
      source: parsed.source === 'seedream' ? 'seedream' : 'comic-svg',
      usedReference: Boolean(parsed.usedReference),
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
    };
  } catch {
    return undefined;
  }
}

function readDiary(row: Row): DiaryEntry {
  const base: DiaryEntry = {
    id: row.id as number,
    date: row.date as string,
    content: row.content as string,
    mood: row.mood as string,
    createdAt: row.createdAt as number,
  };
  const comic = parseDiaryComic(row.comicJson);
  if (comic) base.comic = comic;
  return base;
}
const FEED_FIELDS = 'id, food, reply, created_at AS createdAt';
const DRAFT_FIELDS = `id, title, markdown, materials_json AS materialsJson, answers_json AS answersJson,
  style_card AS styleCard, meta_json AS metaJson, updated_at AS updatedAt`;

function readMemory(row: Row): MemoryRecord {
  return {
    id: row.id as number,
    kind: row.kind as MemoryKind,
    subject: row.subject as string,
    content: row.content as string,
    importance: row.importance as number,
    confidence: row.confidence as number,
    happenedAt: row.happened_at as string | null,
    dueAt: row.due_at as number | null,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    lastHitAt: row.last_hit_at as number | null,
    hitCount: row.hit_count as number,
    pinned: row.pinned === 1,
    status: row.status as MemoryRecord['status'],
  };
}

function recallScore(memory: MemoryRecord, relevance: number, now: number): number {
  const ageDays = Math.max(0, now - (memory.lastHitAt ?? memory.createdAt)) / DAY_MS;
  const halfLife = HALF_LIFE_DAYS[memory.kind];
  const recency = halfLife / (halfLife + ageDays);
  const importance = (memory.importance - 1) / 4;
  return 0.55 * relevance + 0.30 * importance + 0.15 * recency + (memory.pinned ? 0.25 : 0);
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
// Omit the words that express the boundary itself when extracting its topic.
const boundaryStopWords = new Set([
  '用户', '主动', '不要', '别再', '提起', '提及', '追问', '话题', '这个', '那个', '以后', '不想', '翻篇', '讨论',
  'the', 'and', 'or', 'to', 'do', 'not', 'never', 'mention', 'ask', 'about', 'this', 'that', 'topic', 'user', 'please',
]);

/** 自然语言长句检索时过滤纯虚词，保留实词去做多关键词召回 */
const searchStopWords = new Set([
  '用户', '刘看山', '今天', '昨天', '明天', '刚才', '现在', '最近', '我们', '自己', '这个', '那个', '什么', '怎么',
  '一下', '还是', '可以', '没有', '因为', '所以', '但是', '如果', '然后', '觉得', '感觉', '真的', '有点', '就是',
  '已经', '一直', '可能', '应该', '时候', '不要', '不想', '有没有', '是不是', '要不要', '帮我', '看看', '说说',
  '你说', '请问', '一下', '一个', '一些', '这么', '那么',
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'just', 'about', 'what', 'when',
]);

function extractSearchTokens(query: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const { segment, isWordLike } of segmenter.segment(normalized(query))) {
    if (!isWordLike) continue;
    const len = [...segment].length;
    if (len < 2 || searchStopWords.has(segment)) continue;
    // 跳过纯数字或纯符号噪声
    if (/^\d+$/.test(segment)) continue;
    if (!seen.has(segment)) {
      seen.add(segment);
      tokens.push(segment);
      if (tokens.length >= 8) break;
    }
  }
  return tokens;
}

function normalized(text: string): string {
  return text.normalize('NFKC').trim().toLowerCase();
}

function boundaryTerms(boundaries: Row[]): Set<string> {
  const terms = new Set<string>();
  for (const boundary of boundaries) {
    const subject = normalized(boundary.subject as string);
    if ([...subject].length >= 2) terms.add(subject);
    for (const { segment, isWordLike } of segmenter.segment(normalized(boundary.content as string))) {
      if (isWordLike && [...segment].length >= 2 && !boundaryStopWords.has(segment)) terms.add(segment);
    }
  }
  return terms;
}

function mentions(record: MemoryRecord, terms: Iterable<string>): boolean {
  const subject = normalized(record.subject);
  const content = normalized(record.content);
  for (const term of terms) {
    if (subject.includes(term) || content.includes(term)) return true;
  }
  return false;
}

function rowLimit(limit: number): number {
  return Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
}

export function createSqliteMemoryStore(dbPath: string): SqliteMemoryStore {
  const db = new DatabaseSync(dbPath);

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

  const rebuildFts = "INSERT INTO memories_fts(memories_fts) VALUES ('rebuild')";
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    transaction(() => {
      const hasFts = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memories_fts'").get();
      db.exec(SCHEMA);
      const draftColumns = db.prepare('PRAGMA table_info(drafts)').all() as Array<{ name?: unknown }>;
      if (!draftColumns.some((col) => col.name === 'meta_json')) {
        db.exec("ALTER TABLE drafts ADD COLUMN meta_json TEXT NOT NULL DEFAULT ''");
      }
      const diaryColumns = db.prepare('PRAGMA table_info(diary_entries)').all() as Array<{ name?: unknown }>;
      if (!diaryColumns.some((col) => col.name === 'comic_json')) {
        db.exec("ALTER TABLE diary_entries ADD COLUMN comic_json TEXT NOT NULL DEFAULT ''");
      }
      if (!hasFts) db.exec(rebuildFts);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function readBoundaryTerms(): Set<string> {
    return boundaryTerms(db.prepare(`
      SELECT subject, content FROM memories WHERE kind = 'boundary' AND status = 'active'
    `).all());
  }

  function add(input: MemoryInput): MemoryRecord {
    const now = input.now ?? Date.now();
    const pinned = input.kind === 'boundary' || input.kind === 'promise' || input.pinned === true;
    const row = db.prepare(`
      INSERT INTO memories(kind, subject, content, importance, confidence, happened_at, due_at, created_at, updated_at, pinned)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, subject, content) WHERE status = 'active' DO UPDATE SET updated_at = excluded.updated_at
      RETURNING *
    `).get(input.kind, input.subject ?? DEFAULT_SUBJECT, input.content, input.importance ?? 3, input.confidence ?? 0.8,
      input.happenedAt ?? null, input.dueAt ?? null, now, now, Number(pinned));
    return readMemory(row!);
  }

  function searchRows(query: string): Row[] {
    if (!query) return db.prepare(`SELECT * FROM memories WHERE ${RECALLABLE} AND ${OPENING}`).all();

    // FTS5 treats NUL as a terminator even inside a quoted phrase.
    if (query.includes('\0')) {
      return db.prepare(`SELECT *, 0.5 AS relevance FROM memories WHERE ${RECALLABLE}
        AND (instr(lower(content), lower(?)) > 0 OR instr(lower(subject), lower(?)) > 0)`
      ).all(query, query);
    }
    if ([...query].length >= 3) {
      const phrase = `"${query.replaceAll('"', '""')}"`;
      const hits = db.prepare(`
        SELECT m.*, -bm25(memories_fts, 1.0, 2.0) AS raw
        FROM memories_fts JOIN memories m ON m.id = memories_fts.rowid
        WHERE memories_fts MATCH ? AND m.status = 'active' AND m.kind <> 'boundary'
      `).all(phrase);
      if (hits.length > 0) return hits;
    }

    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const exactLike = db.prepare(`SELECT *, 0.5 AS relevance FROM memories WHERE ${RECALLABLE}
      AND (content LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')`
    ).all(pattern, pattern);
    if (exactLike.length > 0) return exactLike;

    // 长句自然语言兜底：用中文分词抽出实词（含 2 字高频词，如「老板」「辞职」「吵架」）做多词召回
    const tokens = extractSearchTokens(query);
    if (tokens.length === 0) return [];
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    for (const token of tokens) {
      const p = `%${token.replace(/[\\%_]/g, '\\$&')}%`;
      clauses.push("(lower(content) LIKE ? ESCAPE '\\' OR lower(subject) LIKE ? ESCAPE '\\')");
      params.push(p, p);
    }
    const candidates = db.prepare(
      `SELECT * FROM memories WHERE ${RECALLABLE} AND (${clauses.join(' OR ')})`,
    ).all(...params);

    const denom = Math.min(tokens.length, 3);
    return candidates.map((row) => {
      const contentNorm = normalized(String(row.content ?? ''));
      const subjectNorm = normalized(String(row.subject ?? ''));
      let weight = 0;
      for (const token of tokens) {
        if (subjectNorm.includes(token)) weight += 1.35;
        else if (contentNorm.includes(token)) weight += 1;
      }
      const relevance = Math.min(0.85, Math.max(0.25, (weight / denom) * 0.72));
      return { ...row, relevance };
    });
  }

  return {
    add,

    search(query, { limit = 8, now = Date.now() } = {}) {
      return transaction(() => {
        const terms = readBoundaryTerms();
        const ranked = [];
        for (const row of searchRows(query.trim())) {
          const memory = readMemory(row);
          if (mentions(memory, terms)) continue;
          const raw = row.raw as number | undefined;
          const relevance = raw === undefined ? Number(row.relevance ?? 0) : raw / (raw + 8);
          ranked.push({ memory, score: recallScore(memory, relevance, now) });
        }
        ranked.sort((a, b) => b.score - a.score || b.memory.updatedAt - a.memory.updatedAt || b.memory.id - a.memory.id);
        const hit = db.prepare('UPDATE memories SET last_hit_at = ?, hit_count = hit_count + 1 WHERE id = ?');
        return ranked.slice(0, rowLimit(limit)).map(({ memory }) => {
          hit.run(now, memory.id);
          return { ...memory, lastHitAt: now, hitCount: memory.hitCount + 1 };
        });
      });
    },

    openingContext(limit = 12) {
      const rows = db.prepare(`SELECT * FROM memories WHERE ${RECALLABLE} AND ${OPENING}
        ORDER BY pinned DESC, importance DESC, updated_at DESC, id DESC`).all();
      const terms = readBoundaryTerms();
      return rows.map(readMemory).filter((memory) => !mentions(memory, terms)).slice(0, rowLimit(limit));
    },

    muteTopic(topic, reason) {
      const subject = topic.trim();
      if (!subject) throw new TypeError('A boundary requires a topic');
      const now = Date.now();
      return transaction(() => {
        const boundary = add({ kind: 'boundary', subject, content: reason ?? subject, importance: 5, now });
        const candidates = db.prepare(`SELECT * FROM memories WHERE ${RECALLABLE}`).all();
        const archive = db.prepare("UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?");
        const term = normalized(subject);
        for (const candidate of candidates.map(readMemory)) {
          if (mentions(candidate, [term])) archive.run(now, candidate.id);
        }
        return boundary;
      });
    },

    list({ kind, includeArchived = false } = {}) {
      return db.prepare(`SELECT * FROM memories WHERE (? IS NULL OR kind = ?) AND (? OR status = 'active')
        ORDER BY updated_at DESC, id DESC`).all(kind ?? null, kind ?? null, Number(includeArchived)).map(readMemory);
    },

    update(id, patch) {
      const assignments: string[] = [];
      const values: SQLInputValue[] = [];
      for (const key of Object.keys(PATCH_COLUMNS) as Array<keyof MemoryPatch>) {
        const value = patch[key];
        if (value === undefined) continue;
        assignments.push(`${PATCH_COLUMNS[key]} = ?`);
        values.push(typeof value === 'boolean' ? Number(value) : value);
      }
      const row = assignments.length === 0
        ? db.prepare('SELECT * FROM memories WHERE id = ?').get(id)
        : db.prepare(`UPDATE memories SET ${assignments.join(', ')}, updated_at = ? WHERE id = ? RETURNING *`)
          .get(...values, Date.now(), id);
      return row ? readMemory(row) : null;
    },

    remove(id, { addBoundary = false } = {}) {
      return transaction(() => {
        const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
        if (!row) return false;
        const memory = readMemory(row);
        db.prepare('UPDATE memories SET superseded_by = NULL WHERE superseded_by = ?').run(id);
        db.prepare('DELETE FROM memories WHERE id = ?').run(id);
        if (addBoundary && memory.kind !== 'boundary') {
          // The default subject is a generic label, so use the deleted text as the topic.
          const subject = memory.subject === DEFAULT_SUBJECT ? memory.content : memory.subject;
          add({ kind: 'boundary', subject, content: memory.content, importance: 5 });
        }
        return true;
      });
    },

    clearAll() {
      transaction(() => db.exec(`DELETE FROM memories; ${rebuildFts}`));
    },

    decay(days = 30, now = Date.now()) {
      const result = db.prepare(`UPDATE memories SET status = 'archived', updated_at = ?
        WHERE status = 'active' AND pinned = 0 AND importance <= 2 AND COALESCE(last_hit_at, created_at) < ?`
      ).run(now, now - days * DAY_MS);
      return Number(result.changes);
    },

    duePromises(now = Date.now()) {
      const terms = readBoundaryTerms();
      return db.prepare(`SELECT * FROM memories WHERE status = 'active' AND kind = 'promise'
        AND ((due_at IS NOT NULL AND due_at <= ?) OR (created_at < ? AND last_hit_at IS NULL))
        ORDER BY due_at IS NULL, due_at, created_at, id`).all(now, now - 3 * DAY_MS)
        .map(readMemory)
        .filter((memory) => !mentions(memory, terms));
    },

    paperNotes(limit = 50) {
      // Feeding already writes an event, so the wall can read a single chronological stream.
      const terms = readBoundaryTerms();
      const cap = rowLimit(limit);
      return db.prepare(`SELECT * FROM memories WHERE status = 'active' AND kind IN ('event', 'promise')
        ORDER BY COALESCE(unixepoch(happened_at) * 1000, created_at) DESC, id DESC`
      ).all()
        .map(readMemory)
        .filter((memory) => !mentions(memory, terms))
        .slice(0, cap);
    },

    addDiary({ date, content, mood = 'calm', now = Date.now() }) {
      const row = db.prepare(`INSERT INTO diary_entries(date, content, mood, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(date) DO UPDATE SET content = excluded.content, mood = excluded.mood
        RETURNING ${DIARY_FIELDS}`).get(date, content, mood, now) as Row;
      return readDiary(row);
    },

    getDiaryByDate(date) {
      const row = db.prepare(`SELECT ${DIARY_FIELDS} FROM diary_entries WHERE date = ?`).get(date) as Row | undefined;
      return row ? readDiary(row) : null;
    },

    setDiaryComic(date, comic) {
      const serialized = comic ? JSON.stringify(comic) : '';
      const row = db.prepare(`UPDATE diary_entries SET comic_json = ? WHERE date = ?
        RETURNING ${DIARY_FIELDS}`).get(serialized, date) as Row | undefined;
      return row ? readDiary(row) : null;
    },

    listDiary(limit = 30) {
      return (db.prepare(`SELECT ${DIARY_FIELDS} FROM diary_entries ORDER BY date DESC LIMIT ?`)
        .all(rowLimit(limit)) as Row[]).map(readDiary);
    },

    recordFeed(food, reply, now = Date.now(), options) {
      return transaction(() => {
        const feed = db.prepare(`INSERT INTO feed_logs(food, reply, created_at) VALUES (?, ?, ?) RETURNING ${FEED_FIELDS}`)
          .get(food, reply, now) as unknown as FeedLog;
        if (options?.remember !== false) add({ kind: 'event', content: `用户喂刘看山吃了${food}`, now });
        return feed;
      });
    },

    listFeeds(limit = 30) {
      return db.prepare(`SELECT ${FEED_FIELDS} FROM feed_logs ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(rowLimit(limit)) as unknown as FeedLog[];
    },

    saveDraft(draft) {
      const metaJson = draft.metaJson ?? '';
      db.prepare(`INSERT INTO drafts(id, title, markdown, materials_json, answers_json, style_card, meta_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, markdown = excluded.markdown,
        materials_json = excluded.materials_json, answers_json = excluded.answers_json,
        style_card = excluded.style_card, meta_json = excluded.meta_json, updated_at = excluded.updated_at`
      ).run(draft.id, draft.title, draft.markdown, draft.materialsJson, draft.answersJson, draft.styleCard, metaJson, draft.updatedAt);
      return { ...draft };
    },

    listDrafts() {
      return (db.prepare(`SELECT ${DRAFT_FIELDS} FROM drafts ORDER BY updated_at DESC, id`).all() as unknown as DraftRecord[])
        .map((row) => {
          if (!row.metaJson) {
            const { metaJson: _, ...rest } = row;
            void _;
            return rest;
          }
          return row;
        });
    },

    getDraft(id) {
      const row = (db.prepare(`SELECT ${DRAFT_FIELDS} FROM drafts WHERE id = ?`).get(id) as unknown as DraftRecord) ?? null;
      if (row && !row.metaJson) {
        const { metaJson: _, ...rest } = row;
        void _;
        return rest;
      }
      return row;
    },

    deleteDraft(id) {
      return Number(db.prepare('DELETE FROM drafts WHERE id = ?').run(id).changes) > 0;
    },

    getCache<T>(key: string, maxAgeMs: number, now = Date.now()): T | null {
      const row = db.prepare('SELECT payload FROM zhihu_cache WHERE cache_key = ? AND updated_at >= ?')
        .get(key, now - maxAgeMs);
      if (!row) return null;
      try {
        return JSON.parse(row.payload as string) as T;
      } catch {
        return null;
      }
    },

    setCache(key, payload, now = Date.now()) {
      db.prepare(`INSERT INTO zhihu_cache(cache_key, payload, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`
      ).run(key, JSON.stringify(payload) ?? 'null', now);
    },

    close() {
      db.close();
    },
  };
}
