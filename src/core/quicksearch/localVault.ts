import { lstatSync, readdirSync, readFileSync, realpathSync, watch, type FSWatcher, type Stats } from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import type { LocalSearchHitDTO, LocalVaultStatusDTO } from '../../shared/apiTypes.js';

export interface LocalVaultIndex {
  setDirs(dirs: string[]): LocalVaultStatusDTO;
  reindex(): LocalVaultStatusDTO;
  startWatching(): void;
  stopWatching(): void;
  search(query: string, limit?: number): LocalSearchHitDTO[];
  status(): LocalVaultStatusDTO;
  close(): void;
}

const extensions = new Set([
  '.md', '.markdown', '.txt', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json',
  '.yml', '.yaml', '.py', '.go', '.rs', '.css', '.html', '.sql', '.csv', '.toml',
]);
const ignoredDirs = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.obsidian', '.venv', '__pycache__',
  'coverage', '.cache',
]);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const lineBreak = /\r\n?|\n/;
const defaultLimit = 20;

const schema = `
  CREATE TABLE IF NOT EXISTS vault_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path TEXT UNIQUE NOT NULL,
    root_dir TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    title TEXT NOT NULL,
    mtime_ms REAL NOT NULL,
    size_bytes INTEGER NOT NULL,
    content TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS vault_files_fts USING fts5(
    title, content, rel_path, content='vault_files', content_rowid='id', tokenize='trigram'
  );

  CREATE TRIGGER IF NOT EXISTS vault_files_ai AFTER INSERT ON vault_files BEGIN
    INSERT INTO vault_files_fts(rowid, title, content, rel_path)
    VALUES (new.id, new.title, new.content, new.rel_path);
  END;
  CREATE TRIGGER IF NOT EXISTS vault_files_ad AFTER DELETE ON vault_files BEGIN
    INSERT INTO vault_files_fts(vault_files_fts, rowid, title, content, rel_path)
    VALUES ('delete', old.id, old.title, old.content, old.rel_path);
  END;
  CREATE TRIGGER IF NOT EXISTS vault_files_au AFTER UPDATE OF title, content, rel_path ON vault_files BEGIN
    INSERT INTO vault_files_fts(vault_files_fts, rowid, title, content, rel_path)
    VALUES ('delete', old.id, old.title, old.content, old.rel_path);
    INSERT INTO vault_files_fts(rowid, title, content, rel_path)
    VALUES (new.id, new.title, new.content, new.rel_path);
  END;
`;

type Row = Record<string, SQLOutputValue>;
type ScanScope = { root: string; path: string };

function readStat(path: string): Stats | undefined {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function normalizeDirs(dirs: string[]): string[] {
  const normalized = new Map<string, string>();
  for (const dir of dirs) {
    if (!dir.trim()) continue;
    let path = resolve(dir.trim());
    try {
      path = realpathSync.native(path);
    } catch {
      // A configured root can be temporarily unavailable.
    }
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    if (!normalized.has(key)) normalized.set(key, path);
  }
  return [...normalized.values()];
}

function isWithin(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function isIncluded(root: string, path: string): boolean {
  return isWithin(root, path) && !relative(root, path).split(sep).some(
    (part) => ignoredDirs.has(part.toLowerCase()),
  );
}

function scanRoots(dirs: string[]): string[] {
  // An overlapping mount shares the outer root's row and relative path.
  return dirs.filter((dir) => !dirs.some((other) => dir !== other && isIncluded(other, dir)));
}

function fileTitle(path: string, content: string): string {
  const ext = extname(path);
  if (ext.toLowerCase() === '.md' || ext.toLowerCase() === '.markdown') {
    let fence: string | undefined;
    for (const line of content.split(lineBreak)) {
      const marker = line.match(/^\uFEFF? {0,3}(~{3,}|\x60{3,})(.*)$/);
      if (fence) {
        if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) {
          fence = undefined;
        }
      } else if (marker) {
        fence = marker[1];
      } else {
        const title = line.match(/^\uFEFF? {0,3}#[\t ]+(.+)$/)?.[1]?.replace(/(?:^|[\t ])#+[\t ]*$/, '').trim();
        if (title) return title;
      }
    }
  }
  return basename(path, ext);
}

function literalPattern(term: string): RegExp {
  return new RegExp(term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'iu');
}

function cleanLine(line: string): string {
  return line.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function makeSnippet(line: string, offset: number): string {
  const chars = [...cleanLine(line)];
  if (chars.length <= 140) return chars.join('');
  const start = Math.max(0, [...cleanLine(line.slice(0, offset))].length - 35);
  const end = Math.min(start + 138, chars.length);
  return (start > 0 ? '…' : '') + chars.slice(start, end).join('') + (end < chars.length ? '…' : '');
}

function locateMatch(
  content: string, title: string, terms: RegExp[],
): Pick<LocalSearchHitDTO, 'lineNumber' | 'snippet'> {
  if (terms.length === 1) {
    const offset = content.search(terms[0]!);
    if (offset >= 0) {
      const precedingLines = content.slice(0, offset).split(lineBreak);
      const column = precedingLines.at(-1)!.length;
      const line = content.slice(offset - column).split(lineBreak, 1)[0]!;
      return { lineNumber: precedingLines.length, snippet: makeSnippet(line, column) };
    }
  }

  const lines = content.split(lineBreak);
  let bestLine = 0;
  let bestOffset = 0;
  let bestCount = 0;
  if (terms.length > 1) {
    for (const [index, line] of lines.entries()) {
      const offsets = terms.map((term) => line.search(term)).filter((offset) => offset >= 0);
      if (offsets.length <= bestCount) continue;
      bestLine = index;
      bestOffset = Math.min(...offsets);
      bestCount = offsets.length;
      if (bestCount === terms.length) break;
    }
  }
  return { lineNumber: bestLine + 1, snippet: makeSnippet(lines[bestLine]!.trim() ? lines[bestLine]! : title, bestOffset) };
}

export function createLocalVaultIndex(
  dbPath: string,
  opts: { maxFileBytes?: number; onChange?: () => void } = {},
): LocalVaultIndex {
  const maxFileBytes = opts.maxFileBytes ?? 512 * 1024;
  const db = new DatabaseSync(dbPath);
  let dirs: string[] = [];
  let lastIndexedAt: number | null = null;
  let lastError: string | undefined;
  let watching = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchers = new Map<string, FSWatcher>();
  const pending = new Map<string, ScanScope>();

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
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    transaction(() => {
      const hasFts = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'vault_files_fts'").get();
      db.exec(schema);
      if (!hasFts) db.exec("INSERT INTO vault_files_fts(vault_files_fts) VALUES ('rebuild')");
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const metadata = 'SELECT file_path, root_dir, rel_path, mtime_ms, size_bytes FROM vault_files';
  const allFiles = db.prepare(metadata);
  // The separator and its successor bound descendants without a LIKE wildcard scan.
  const afterSep = String.fromCharCode(sep.charCodeAt(0) + 1);
  const scopedFiles = db.prepare(metadata + ' WHERE file_path = ? OR (file_path >= ? AND file_path < ?)');
  const removeFile = db.prepare('DELETE FROM vault_files WHERE file_path = ?');
  const moveFile = db.prepare('UPDATE vault_files SET root_dir = ?, rel_path = ?, updated_at = ? WHERE file_path = ?');
  const saveFile = db.prepare(`
    INSERT INTO vault_files(file_path, root_dir, rel_path, title, mtime_ms, size_bytes, content, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(file_path) DO UPDATE SET root_dir = excluded.root_dir, rel_path = excluded.rel_path,
      title = excluded.title, mtime_ms = excluded.mtime_ms, size_bytes = excluded.size_bytes,
      content = excluded.content, updated_at = excluded.updated_at
  `);
  const totals = db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(size_bytes), 0) AS bytes FROM vault_files');
  const ftsSearch = db.prepare(`
    SELECT v.*, -bm25(vault_files_fts, 2.0, 1.2, 0.5) AS rank
    FROM vault_files_fts JOIN vault_files v ON v.id = vault_files_fts.rowid
    WHERE vault_files_fts MATCH ?
    ORDER BY rank DESC, v.mtime_ms DESC, v.id DESC LIMIT ?
  `);

  function refresh(scopes: ScanScope[], full: boolean): boolean {
    const now = Date.now();
    let changed = false;
    transaction(() => {
      const existing = new Map<string, Row>();
      if (full) {
        for (const row of allFiles.all()) existing.set(String(row.file_path), row);
      } else {
        for (const { path } of scopes) {
          const prefix = path.endsWith(sep) ? path : path + sep;
          for (const row of scopedFiles.all(path, prefix, prefix.slice(0, -1) + afterSep)) {
            existing.set(String(row.file_path), row);
          }
        }
      }

      function scan(root: string, path: string): void {
        const stat = readStat(path);
        if (stat?.isDirectory()) {
          let entries: string[];
          try {
            entries = readdirSync(path);
          } catch {
            return;
          }
          for (const name of entries) {
            if (!ignoredDirs.has(name.toLowerCase())) scan(root, resolve(path, name));
          }
          return;
        }
        if (root === path || !stat?.isFile() || stat.size > maxFileBytes || !extensions.has(extname(path).toLowerCase())) {
          return;
        }

        const current = existing.get(path);
        const relPath = relative(root, path);
        if (current?.mtime_ms === stat.mtimeMs && current.size_bytes === stat.size) {
          if (current.root_dir !== root || current.rel_path !== relPath) {
            moveFile.run(root, relPath, now, path);
            changed = true;
          }
        } else {
          let bytes: Buffer;
          try {
            bytes = readFileSync(path);
          } catch {
            return;
          }
          if (bytes.length > maxFileBytes || bytes.includes(0)) return;
          const content = bytes.toString('utf8');
          saveFile.run(path, root, relPath, fileTitle(path, content), stat.mtimeMs, bytes.length, content, now);
          changed = true;
        }
        existing.delete(path);
      }

      for (const { root, path } of scopes) {
        // A recursive event can name a file inside a directory that was replaced by a symlink.
        let ancestor = path;
        while (ancestor !== root) {
          ancestor = dirname(ancestor);
          if (!readStat(ancestor)?.isDirectory()) break;
        }
        if (ancestor === root && readStat(root)?.isDirectory()) scan(root, path);
      }
      for (const path of existing.keys()) {
        removeFile.run(path);
        changed = true;
      }
    });
    lastIndexedAt = now;
    return changed;
  }

  function recordError(error: unknown): void {
    lastError = error instanceof Error ? error.message : String(error);
  }

  function schedule(root: string, path: string): void {
    if (!watching || closed) return;
    pending.set(path, { root, path });
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const scopes = [...pending.values()].filter(({ root, path }) => {
        for (let parent = path; parent !== root;) {
          parent = dirname(parent);
          if (pending.has(parent)) return false;
        }
        return true;
      });
      pending.clear();
      try {
        if (refresh(scopes, false)) opts.onChange?.();
      } catch (error) {
        recordError(error);
      }
    }, 300);
  }

  function clearWatchers(): void {
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  }

  function rebuildWatchers(): void {
    clearWatchers();
    const roots = scanRoots(dirs);
    for (const dir of dirs) {
      if (!readStat(dir)?.isDirectory()) continue;
      const root = roots.find((candidate) => isIncluded(candidate, dir)) ?? dir;
      const listener = (event: string, filename: string | null) => {
        const filePath = filename ? resolve(dir, filename) : dir;
        if (!isIncluded(dir, filePath)) return;
        const path = resolve(root, relative(root, filePath));
        // A Windows rename can leave the old spelling pointing at the same file.
        // Read the parent directory to get its actual entries and discard stale names.
        const scope = process.platform === 'win32' && event === 'rename' && path !== root
          ? dirname(path)
          : path;
        schedule(root, scope);
      };
      let watcher: FSWatcher;
      try {
        watcher = watch(dir, { recursive: true }, listener);
      } catch {
        try {
          watcher = watch(dir, listener);
        } catch (error) {
          recordError(error);
          continue;
        }
      }
      watchers.set(dir, watcher);
      watcher.on('error', (error) => {
        if (watchers.get(dir) !== watcher) return;
        recordError(error);
        watchers.delete(dir);
        watcher.close();
        schedule(root, dir);
      });
    }
  }

  function status(): LocalVaultStatusDTO {
    const row = totals.get()!;
    return {
      dirs: [...dirs],
      indexedFiles: Number(row.files),
      totalBytes: Number(row.bytes),
      lastIndexedAt,
      watching,
      ...(lastError === undefined ? {} : { lastError }),
    };
  }

  function scanAll(nextDirs: string[]): void {
    lastError = undefined;
    try {
      refresh(scanRoots(nextDirs).map((root) => ({ root, path: root })), true);
      dirs = nextDirs;
    } catch (error) {
      recordError(error);
    }
  }

  function likeSearch(terms: string[], limit: number): Row[] {
    const patterns = terms.map((term) => '%' + term.replace(/[\\%_]/g, '\\$&') + '%');
    return db.prepare(`
      WITH terms(pattern) AS (VALUES ${terms.map(() => '(?)').join(', ')})
      SELECT v.*, COUNT(*) AS matched FROM vault_files v JOIN terms
        ON v.title LIKE terms.pattern ESCAPE '\\'
        OR v.content LIKE terms.pattern ESCAPE '\\'
        OR v.rel_path LIKE terms.pattern ESCAPE '\\'
      GROUP BY v.id ORDER BY matched DESC, v.mtime_ms DESC, v.id DESC LIMIT ?
    `).all(...patterns, limit);
  }

  return {
    setDirs(input) {
      scanAll(normalizeDirs(input));
      if (watching) rebuildWatchers();
      return status();
    },
    reindex() {
      scanAll(dirs);
      return status();
    },
    startWatching() {
      if (closed || watching) return;
      watching = true;
      rebuildWatchers();
    },
    stopWatching() {
      watching = false;
      clearWatchers();
    },
    search(rawQuery, limit = defaultLimit) {
      const query = rawQuery.trim();
      const count = Number.isFinite(limit) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(limit))) : defaultLimit;
      if (!query || query.includes('\0') || !count) return [];

      let terms = [query];
      let rows: Row[] = [];
      if ([...query].length >= 3) {
        rows = ftsSearch.all('"' + query.replaceAll('"', '""') + '"', count);
      }
      if (!rows.length) rows = likeSearch(terms, count);
      if (!rows.length) {
        const words = new Set<string>();
        for (const { segment, isWordLike } of segmenter.segment(query)) {
          if (isWordLike && [...segment].length >= 2) words.add(segment.toLowerCase());
          if (words.size >= 8) break;
        }
        if (words.size > 1) {
          terms = [...words];
          rows = likeSearch(terms, count);
        }
      }

      const patterns = terms.map(literalPattern);
      return rows.map((row) => {
        const title = String(row.title);
        const { lineNumber, snippet } = locateMatch(String(row.content), title, patterns);
        return {
          source: 'vault',
          id: 'vault:' + String(row.id),
          title,
          snippet,
          meta: String(row.rel_path) + ' · L' + lineNumber,
          filePath: String(row.file_path),
          lineNumber,
          score: terms.length === 1
            ? 0.9 + Math.min(0.1, Number(row.rank ?? 0) / 100)
            : 0.35 + 0.4 * Number(row.matched) / terms.length,
          ts: Number(row.mtime_ms),
        };
      });
    },
    status,
    close() {
      if (closed) return;
      watching = false;
      clearWatchers();
      db.close();
      closed = true;
    },
  };
}
