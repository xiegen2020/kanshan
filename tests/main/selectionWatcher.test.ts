import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSelectionWatcher, parseWatcherLine } from '../../src/main/selectionWatcher.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('selectionWatcher', () => {
  it('parses valid NDJSON events and ignores noisy lines', () => {
    expect(parseWatcherLine('')).toBeNull();
    expect(parseWatcherLine('WARNING: something')).toBeNull();
    expect(parseWatcherLine('{"type":"unknown"}')).toBeNull();
    expect(parseWatcherLine('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(
      parseWatcherLine('{"type":"selection","text":"知乎快搜","exe":"msedge.exe","method":"uia"}'),
    ).toEqual({
      type: 'selection',
      text: '知乎快搜',
      exe: 'msedge.exe',
      method: 'uia',
    });
    expect(
      parseWatcherLine('{"type":"capture_result","reqId":7,"text":"600519","exe":"code.exe","method":"clipboard"}'),
    ).toEqual({
      type: 'capture_result',
      reqId: 7,
      text: '600519',
      exe: 'code.exe',
      method: 'clipboard',
    });
    expect(parseWatcherLine('{"type":"typing"}')).toEqual({ type: 'typing' });
    expect(
      parseWatcherLine('{"type":"window","exe":"chrome.exe","title":"贵州茅台 K线 - 东方财富"}'),
    ).toEqual({
      type: 'window',
      exe: 'chrome.exe',
      title: '贵州茅台 K线 - 东方财富',
    });
  });

  it('compiles and boots real Windows UIA watcher helper cleanly without admin', async () => {
    if (process.platform !== 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'zhihu-pet-watcher-'));
    tempDirs.push(dir);
    const logs: string[] = [];
    const watcher = createSelectionWatcher({
      dataDir: dir,
      onSelection: () => {},
      onDismiss: () => {},
      log: (m) => logs.push(m),
    });

    watcher.start();
    const deadline = Date.now() + 8000;
    while (!watcher.isActive() && Date.now() < deadline) {
      if (watcher.lastError()) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    expect(watcher.lastError()).toBeUndefined();
    expect(watcher.isActive()).toBe(true);

    watcher.setAutoEnabled(false);
    watcher.setAutoEnabled(true);
    watcher.stop();
    await new Promise((r) => setTimeout(r, 200));
    expect(watcher.isActive()).toBe(false);
  }, 12_000);
});
