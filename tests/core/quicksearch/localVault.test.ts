import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalVaultIndex, type LocalVaultIndex } from '../../../src/core/quicksearch/localVault.js';

describe('LocalVaultIndex', () => {
  let tempDir: string;
  let vaultDir: string;
  let dbPath: string;
  let index: LocalVaultIndex | undefined;

  beforeEach(() => {
    const tempRoot = process.env.TMPDIR || process.env.TEMP || process.env.TMP || '/tmp';
    tempDir = mkdtempSync(join(tempRoot, 'zhihu-pet-vault-'));
    vaultDir = join(tempDir, 'vault');
    dbPath = join(tempDir, 'vault.sqlite');
    mkdirSync(vaultDir);
  });

  afterEach(() => {
    index?.close();
    index = undefined;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('finds Chinese short and long phrases and opens the exact matching line', () => {
    const note = join(vaultDir, 'note.md');
    const code = join(vaultDir, 'index.ts');
    writeFileSync(note, '## 草稿\r\n# 研究笔记\r\n\r\n  量子计算记录  \r\n');
    writeFileSync(code, '// setup\n\nexport const label = "实时索引";\n');
    index = createLocalVaultIndex(dbPath);

    expect(index.setDirs([vaultDir, `${vaultDir}/.`])).toMatchObject({
      dirs: [vaultDir], indexedFiles: 2, lastIndexedAt: expect.any(Number),
    });
    const [shortHit] = index.search('量子');
    expect(shortHit).toMatchObject({
      source: 'vault', title: '研究笔记', filePath: note, lineNumber: 4,
      snippet: '量子计算记录', meta: 'note.md · L4',
    });
    expect(index.search('量子计算', 1)).toEqual([expect.objectContaining({
      id: shortHit!.id, filePath: note, lineNumber: 4,
    })]);
    expect(index.search('实时索引')).toEqual([expect.objectContaining({
      title: 'index', filePath: code, lineNumber: 3,
    })]);
  });

  it('recalls segmented Chinese queries and keeps a late match within the snippet', () => {
    const note = join(vaultDir, 'note.markdown');
    writeFileSync(note, `# 摘要\n磁盘布局\n${'x'.repeat(160)} 量子纠错；算法优化。\n`);
    index = createLocalVaultIndex(dbPath);
    index.setDirs([vaultDir]);

    const [hit] = index.search('如何优化量子纠错');
    expect(hit).toMatchObject({ filePath: note, lineNumber: 3 });
    expect(hit!.snippet).toContain('量子纠错');
    expect(hit!.snippet.length).toBeLessThanOrEqual(140);
  });

  it('ignores excluded folders, unsupported extensions, binary data and oversized files', () => {
    for (const dir of ['node_modules', '.git', '.obsidian']) {
      mkdirSync(join(vaultDir, dir));
      writeFileSync(join(vaultDir, dir, 'hidden.md'), 'ignoredToken');
    }
    writeFileSync(join(vaultDir, 'binary.txt'), 'ignoredToken\0content');
    writeFileSync(join(vaultDir, 'large.md'), `ignoredToken${'x'.repeat(512 * 1024)}`);
    writeFileSync(join(vaultDir, 'unsupported.exe'), 'ignoredToken');
    writeFileSync(join(vaultDir, 'kept.MD'), 'visibleToken');
    index = createLocalVaultIndex(dbPath);

    expect(index.setDirs([vaultDir])).toMatchObject({ indexedFiles: 1, totalBytes: 12 });
    expect(index.search('ignoredToken')).toEqual([]);
    expect(index.search('visibleToken')).toHaveLength(1);
  });

  it('rescans incrementally, preserves row IDs on update and removes deleted files', () => {
    const note = join(vaultDir, 'note.md');
    const originalTime = 1_700_000_000;
    writeFileSync(note, 'initialToken');
    utimesSync(note, originalTime, originalTime);
    index = createLocalVaultIndex(dbPath);
    index.setDirs([vaultDir]);
    const id = index.search('initialToken')[0]!.id;

    writeFileSync(note, 'updatedToken');
    utimesSync(note, originalTime, originalTime);
    index.reindex();
    expect(index.search('initialToken')).toHaveLength(1);
    expect(index.search('updatedToken')).toEqual([]);

    utimesSync(note, originalTime + 2, originalTime + 2);
    index.reindex();
    expect(index.search('initialToken')).toEqual([]);
    expect(index.search('updatedToken')).toEqual([expect.objectContaining({ id, lineNumber: 1 })]);

    rmSync(note);
    expect(index.reindex()).toMatchObject({ indexedFiles: 0, totalBytes: 0 });
    expect(index.search('updatedToken')).toEqual([]);
  });

  it('persists searchable rows across reopen and purges files from unmounted roots', () => {
    const secondDir = join(tempDir, 'second');
    mkdirSync(secondDir);
    writeFileSync(join(vaultDir, 'first.md'), 'firstToken');
    writeFileSync(join(secondDir, 'second.md'), 'secondToken');
    index = createLocalVaultIndex(dbPath);
    index.setDirs([vaultDir, secondDir]);
    const id = index.search('secondToken')[0]!.id;
    index.close();

    index = createLocalVaultIndex(dbPath);
    expect(index.search('secondToken')[0]?.id).toBe(id);
    expect(index.setDirs([secondDir])).toMatchObject({ dirs: [secondDir], indexedFiles: 1 });
    expect(index.search('firstToken')).toEqual([]);
    expect(index.search('secondToken')[0]?.id).toBe(id);
  });

  it.runIf(process.platform === 'win32')('updates the stored path when a watcher sees a case-only rename', async () => {
    const note = join(vaultDir, 'note.md');
    const renamed = join(vaultDir, 'Note.md');
    writeFileSync(note, 'renameToken');
    index = createLocalVaultIndex(dbPath);
    index.setDirs([vaultDir]);
    index.startWatching();

    renameSync(note, renamed);
    await vi.waitFor(() => expect(index!.search('renameToken')).toEqual([
      expect.objectContaining({ filePath: renamed }),
    ]), { timeout: 2_500 });
  });

  it('watches nested changes, rebuilds watchers on remount and releases them on stop and close', async () => {
    const onChange = vi.fn();
    const nested = join(vaultDir, 'nested');
    const note = join(nested, 'live.md');
    mkdirSync(nested);
    writeFileSync(note, 'beforeToken');
    index = createLocalVaultIndex(dbPath, { onChange });
    index.setDirs([vaultDir]);
    index.startWatching();
    expect(index.status().watching).toBe(true);

    writeFileSync(note, 'afterUpdateToken');
    await vi.waitFor(() => expect(index!.search('afterUpdateToken')).toHaveLength(1), { timeout: 2_500 });
    expect(onChange).toHaveBeenCalled();

    const moved = join(vaultDir, 'moved');
    renameSync(nested, moved);
    await vi.waitFor(() => expect(index!.search('afterUpdateToken')).toEqual([
      expect.objectContaining({ filePath: join(moved, 'live.md') }),
    ]), { timeout: 2_500 });

    const secondDir = join(tempDir, 'second');
    mkdirSync(secondDir);
    index.setDirs([secondDir]);
    const newNote = join(secondDir, 'new.md');
    writeFileSync(newNote, 'afterRemountToken');
    await vi.waitFor(() => expect(index!.search('afterRemountToken')).toHaveLength(1), { timeout: 2_500 });

    index.stopWatching();
    expect(index.status().watching).toBe(false);
    onChange.mockClear();
    writeFileSync(newNote, 'stoppedToken');
    await new Promise<void>((done) => setTimeout(done, 450));
    expect(index.search('stoppedToken')).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();

    index.startWatching();
    writeFileSync(newNote, 'closedToken');
    index.close();
    await new Promise<void>((done) => setTimeout(done, 450));
    expect(onChange).not.toHaveBeenCalled();
  }, 10_000);
});
