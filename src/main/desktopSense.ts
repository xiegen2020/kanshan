import { powerMonitor, screen } from 'electron';
import { execFile } from 'node:child_process';
import { basename } from 'node:path';

export interface RawDesktopSample {
  ts: number;
  exe: string;
  /** 瞬时前景窗口标题（仅内存分类使用，不写日志不落盘） */
  title?: string;
  idleSec: number;
  isFullscreen: boolean;
  micInUse: boolean;
  qunsBusy: boolean;
}

interface ActiveWindowLike {
  initialize?: () => void;
  getActiveWindow?: () => {
    application?: string;
    title?: string;
    path?: string;
    bounds?: { x: number; y: number; width: number; height: number };
  };
}

let activeWinMod: ActiveWindowLike | null | undefined;

function loadActiveWindow(): ActiveWindowLike | null {
  if (activeWinMod !== undefined) return activeWinMod;
  try {
    // 使用开源 @paymoapp/active-window（MIT，预编译 Node-API），失败时安全降级
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@paymoapp/active-window') as { ActiveWindow?: ActiveWindowLike; default?: ActiveWindowLike } & ActiveWindowLike;
    const api = mod.ActiveWindow ?? mod.default ?? mod;
    api.initialize?.();
    activeWinMod = api;
  } catch {
    activeWinMod = null;
  }
  return activeWinMod;
}

let cachedMicInUse = false;
let lastMicCheckAt = 0;
let hintedWindow: { exe: string; title: string; ts: number } | null = null;

/** 由轻量 Win32 监听进程回填瞬时前景窗口（仅驻内存，不落盘） */
export function updateForegroundWindowHint(exe: string, title: string, ts = Date.now()): void {
  const cleanExe = exe.trim().toLowerCase();
  hintedWindow = {
    exe: cleanExe || 'unknown',
    title: title.trim().slice(0, 160),
    ts,
  };
}

/**
 * 查 Windows ConsentStore 麦克风占用（LastUsedTimeStop == 0）。
 * 节流 10s 异步查，不阻塞主进程，不读任何窗口标题或音频内容。
 */
function refreshMicUsageAsync(now: number): void {
  if (process.platform !== 'win32') return;
  if (now - lastMicCheckAt < 10_000) return;
  lastMicCheckAt = now;
  const script =
    "Get-ChildItem 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone' -Recurse -ErrorAction SilentlyContinue | ForEach-Object { try { $p = Get-ItemProperty $_.PSPath -ErrorAction Stop; if ($p.LastUsedTimeStart -gt 0 -and $p.LastUsedTimeStop -eq 0) { 'IN_USE' } } catch {} } | Select-Object -First 1";
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 2500, windowsHide: true },
    (err, stdout) => {
      if (!err) cachedMicInUse = stdout.includes('IN_USE');
    },
  );
}

/**
 * 采集一次桌面感知快照：
 * - 进程名仅留内存，不读窗口标题，不落盘
 * - 空闲时长用 Electron 内建 powerMonitor.getSystemIdleTime()
 * - 全屏用窗口边界对照所在显示器 bounds（±8px 容差）
 */
export function sampleDesktop(now = Date.now()): RawDesktopSample {
  const idleSec = (() => {
    try {
      return powerMonitor.getSystemIdleTime();
    } catch {
      return 0;
    }
  })();

  refreshMicUsageAsync(now);

  let exe = 'unknown';
  let title = '';
  let isFullscreen = false;

  const aw = loadActiveWindow();
  if (aw?.getActiveWindow) {
    try {
      const info = aw.getActiveWindow();
      const rawName = info?.path ? basename(info.path) : info?.application ?? '';
      if (rawName) exe = rawName.toLowerCase();
      if (typeof info?.title === 'string' && info.title.trim()) {
        title = info.title.trim().slice(0, 160);
      }

      if (info?.bounds && info.bounds.width > 0 && info.bounds.height > 0) {
        const b = info.bounds;
        const displays = screen.getAllDisplays();
        for (const d of displays) {
          const db = d.bounds;
          const coversW = b.width >= db.width - 16;
          const coversH = b.height >= db.height - 16;
          const nearOrigin = Math.abs(b.x - db.x) <= 16 && Math.abs(b.y - db.y) <= 16;
          if (coversW && coversH && nearOrigin) {
            isFullscreen = true;
            break;
          }
        }
      }
    } catch {
      // 锁屏/UAC/无桌面会话等场景安全忽略，绝不申请管理员权限
    }
  }

  // 若 @paymoapp/active-window 暂未读到标题或进程名，用 Win32 监听进程最近的瞬时窗口兜底
  if (hintedWindow && now - hintedWindow.ts <= 30_000) {
    if (exe === 'unknown' && hintedWindow.exe !== 'unknown') {
      exe = hintedWindow.exe;
    }
    if (!title && hintedWindow.title) {
      title = hintedWindow.title;
    }
  }

  return {
    ts: now,
    exe,
    ...(title ? { title } : {}),
    idleSec,
    isFullscreen,
    micInUse: cachedMicInUse,
    qunsBusy: false,
  };
}
