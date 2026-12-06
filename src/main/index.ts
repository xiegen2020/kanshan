import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Tray,
  nativeImage,
  screen,
  Menu,
  type MenuItemConstructorOptions,
  shell,
  session,
  globalShortcut,
} from 'electron';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateOf, toolState, ONCE_STATES } from '../core/sprite/mapping.js';
import {
  capturePetAnchor,
  clampWindowToArea,
  createCursorSync,
  defaultCornerPosition,
  resolveDesktopCallPosition,
  resolvePetPosition,
  type CursorSyncHandle,
  type DisplayArea,
} from '../core/pet/placement.js';
import type {
  DesktopCallPhase,
  DesktopCallStateDTO,
  DesktopCallTranscriptDTO,
  PetBubbleDTO,
  ProactiveCallScene,
  SelectionSourceKind,
  StudioHandoffDTO,
  TurnProgressEventDTO,
} from '../shared/apiTypes.js';
import {
  normalizeSelectionText,
  shouldSuppressSelectionTrigger,
  type SelectionMenuDescriptorItem,
} from '../core/quicksearch/engine.js';
import { buildSession } from '../core/voice/bridge.js';
import { PERSONA } from '../core/persona.js';
import { connectStdio, registerMcpTools, type McpHandle } from '../core/mcp/client.js';
import { registerVoiceIpc } from './voice.js';
import { createAppRuntime, type AppRuntime } from './appRuntime.js';
import { captureScreenWithConfirm, readClipboardImage } from './capture.js';
import { createActivityMirror, type MirroredActivity } from '../core/pet/activityMirror.js';
import { sampleDesktop, updateForegroundWindowHint } from './desktopSense.js';
import { createScheduler, type SchedulerHandle } from './scheduler.js';
import { createSelectionWatcher, type SelectionWatcherHandle } from './selectionWatcher.js';
import { startWebBridge, type WebBridgeHandle } from './webBridge.js';

const ROOT = app.getAppPath();
const OFFLINE_DEMO = process.env.PET_OFFLINE_DEMO === '1' || existsSync(join(ROOT, 'offline-demo.flag'));
const DATA = process.env.PET_DATA
  ?? join(app.getPath('userData'), OFFLINE_DEMO ? 'pet-offline-demo' : 'pet-data');
mkdirSync(DATA, { recursive: true });

const log = (msg: string) => {
  try {
    appendFileSync(join(DATA, 'app.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* 日志失败不影响主流程 */
  }
};

process.on('uncaughtException', (err) => log(`uncaughtException ${err.stack ?? err.message}`));
process.on('unhandledRejection', (reason) => log(`unhandledRejection ${String(reason)}`));

const PET_WIN_SIZE = { width: 280, height: 312 };
const PILL_WIN_EMPTY_SIZE = { width: 176, height: 42 };
const PILL_WIN_PREVIEW_SIZE = { width: 276, height: 42 };
const CAPTURE_WIN_SIZE = { width: 600, height: 136 };
const CALL_WIN_SIZE = { width: 384, height: 668 };

interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SelectionPillPayload {
  text: string;
  sourceApp: string;
  captureMethod: SelectionSourceKind | 'hotkey';
  rect?: SelectionRect;
  rectIsDip?: boolean;
}

let petWin: BrowserWindow | null = null;
let pillWin: BrowserWindow | null = null;
let selectionFrameWin: BrowserWindow | null = null;
let captureWin: BrowserWindow | null = null;
let callWin: BrowserWindow | null = null;
let callWinReady = false;
let desktopCallState: DesktopCallStateDTO | null = null;
let desktopCallSeq = 0;
let desktopCallDismissedForSession = false;
let desktopCallHideTimer: NodeJS.Timeout | null = null;
let callStartedAt: number | undefined;
let voiceMicMuted = false;
let lastCallSubtitle: DesktopCallTranscriptDTO | undefined;
let studioWin: BrowserWindow | null = null;
let currentTheme: 'light' | 'dark' = 'light';
let studioReady = false;
let pendingHandoff: StudioHandoffDTO | null = null;
let trayRef: Tray | null = null;
let scheduler: SchedulerHandle | null = null;
let selectionWatcher: SelectionWatcherHandle | null = null;
let webBridge: WebBridgeHandle | null = null;
let cursorSync: CursorSyncHandle | null = null;
let cursorTimer: NodeJS.Timeout | null = null;
let petSettleTimer: NodeJS.Timeout | null = null;
let dragWatchdogTimer: NodeJS.Timeout | null = null;
let pillHideTimer: NodeJS.Timeout | null = null;
let frameHideTimer: NodeJS.Timeout | null = null;
let petReadingForPill = false;
let pillOpenedAt = 0;
let captureOpenedAt = 0;
let activeQuickHotkey = '';
let quickHotkeyRegistered = false;
let activeCaptureHotkey = '';
let captureHotkeyRegistered = false;
let lastAutoSelection: { text: string; at: number } | null = null;
let activePillSelection: SelectionPillPayload | null = null;
let menuPopupOpen = false;
let petMenuOpen = false;
const extraMcpHandles: McpHandle[] = [];

let idleTimer: NodeJS.Timeout | null = null;
let dragging: { dx: number; dy: number; moved: boolean } | null = null;
let lastDragAt = 0;
let voiceRunning = false;
let sleeping = false;
let quitting = false;
let runtimeSpriteBusy = false;
let transientSpriteUntil = 0;
let lastMirroredSprite: MirroredActivity = 'idle';
const activityMirror = createActivityMirror();
const TRANSIENT_SPRITES = new Set(['eat', 'celebrating', 'done', 'surprised', 'reminding', 'poke']);

function listDisplayAreas(): { all: DisplayArea[]; primary: DisplayArea } {
  const all = screen.getAllDisplays().map((d) => ({ id: d.id, ...d.workArea }));
  const p = screen.getPrimaryDisplay();
  const primary: DisplayArea = { id: p.id, ...p.workArea };
  return { all, primary };
}

function cancelPetSettleTimer(): void {
  if (petSettleTimer) {
    clearTimeout(petSettleTimer);
    petSettleTimer = null;
  }
}

/**
 * Windows 分数 DPI（如 150%）下无边框透明窗口每次 setPosition() 都会叠加 +1px 宽高膨胀，
 * 跨不同 DPI 显示器单次 setBounds() 也会因 WM_DPICHANGED 被缩放比例拉大/缩小。
 * 统一使用显式宽高 setBounds + 即时漂移二补，确保窗口坐标与尺寸始终锁死在目标值。
 */
function setWindowBoundsFixed(
  win: BrowserWindow,
  x: number,
  y: number,
  size: { width: number; height: number },
  opts?: { allowResizableFallback?: boolean },
): void {
  if (win.isDestroyed()) return;
  const target = { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height };
  const needsRetry = () => {
    const b = win.getBounds();
    return (
      Math.abs(b.x - target.x) > 2
      || Math.abs(b.y - target.y) > 2
      || Math.abs(b.width - target.width) > 2
      || Math.abs(b.height - target.height) > 2
    );
  };
  win.setBounds(target);
  if (needsRetry()) {
    if (opts?.allowResizableFallback && !win.isResizable()) {
      win.setResizable(true);
      win.setBounds(target);
      win.setResizable(false);
    } else {
      win.setBounds(target);
    }
  }
}

function movePetWindow(
  x: number,
  y: number,
  opts?: { settleCrossDpi?: boolean; ensureTop?: boolean; win?: BrowserWindow },
): void {
  const win = opts?.win ?? petWin;
  if (!win || win.isDestroyed()) return;
  cancelPetSettleTimer();
  const tx = Math.round(x);
  const ty = Math.round(y);
  setWindowBoundsFixed(win, tx, ty, PET_WIN_SIZE, {
    allowResizableFallback: Boolean(opts?.settleCrossDpi),
  });
  if (opts?.settleCrossDpi) {
    petSettleTimer = setTimeout(() => {
      petSettleTimer = null;
      if (win.isDestroyed() || dragging) return;
      setWindowBoundsFixed(win, tx, ty, PET_WIN_SIZE, { allowResizableFallback: true });
      if (opts.ensureTop && !menuPopupOpen && !petMenuOpen) {
        win.setAlwaysOnTop(true);
        win.setSkipTaskbar(true);
      }
      cursorSync?.forceSync();
    }, 60);
  }
}

function say(materialState: string): void {
  petWin?.webContents.send('sprite:set', materialState);
}

function applyMirroredActivity(next: MirroredActivity, force = false): void {
  if (process.env.PET_STATE) return;
  if (sleeping || voiceRunning || Boolean(desktopCallState) || runtimeSpriteBusy) return;
  if (Date.now() < transientSpriteUntil) return;
  if (!force && next === lastMirroredSprite) return;
  lastMirroredSprite = next;
  say(next);
  webBridge?.broadcast('sprite:set', next);
}

function handleRuntimeSprite(semantic: string): void {
  const material = stateOf(semantic);
  if (material === 'idle') {
    runtimeSpriteBusy = false;
    const mirrored = activityMirror.current();
    lastMirroredSprite = mirrored;
    say(mirrored);
    webBridge?.broadcast('sprite:set', mirrored);
    return;
  }
  if (TRANSIENT_SPRITES.has(material)) {
    runtimeSpriteBusy = false;
    transientSpriteUntil = Date.now() + 3400;
    say(material);
    return;
  }
  runtimeSpriteBusy = true;
  say(material);
}

function bubble(text: string, opts?: { respectQuiet?: boolean }): void {
  if (opts?.respectQuiet && runtime.focus.snapshot().shouldQuiet) return;
  petWin?.webContents.send('bubble:say', text);
  webBridge?.broadcast('bubble:say', text);
}

function buildDesktopCallState(
  phase: DesktopCallPhase,
  overrides: Partial<Pick<DesktopCallStateDTO, 'bubble' | 'detail'>> = {},
): DesktopCallStateDTO {
  const status = runtime.getStatus();
  return {
    phase,
    bubble: overrides.bubble,
    audioMode: status.audioMode,
    micMuted: voiceMicMuted,
    voiceSpeaker: status.voiceSpeaker,
    voicePresets: status.voicePresets,
    startedAt: callStartedAt,
    subtitle: lastCallSubtitle,
    detail: overrides.detail,
    seq: desktopCallSeq,
  };
}

function showDesktopCallWindow(state: DesktopCallStateDTO, reposition = true): void {
  if (desktopCallHideTimer) {
    clearTimeout(desktopCallHideTimer);
    desktopCallHideTimer = null;
  }
  desktopCallState = state;
  petWin?.webContents.send('pet:callZoom', true);

  const win = callWin;
  if (!win || win.isDestroyed()) return;

  if (reposition || !win.isVisible()) {
    const petBounds = petWin && !petWin.isDestroyed() && petWin.isVisible() ? petWin.getBounds() : null;
    const hostDisplay = petBounds
      ? screen.getDisplayMatching({ x: petBounds.x, y: petBounds.y, ...PET_WIN_SIZE })
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const pos = resolveDesktopCallPosition(
      CALL_WIN_SIZE,
      hostDisplay.workArea,
      petBounds ? { x: petBounds.x, y: petBounds.y, ...PET_WIN_SIZE } : null,
    );
    setWindowBoundsFixed(win, pos.x, pos.y, CALL_WIN_SIZE, { allowResizableFallback: true });
  }

  if (callWinReady) {
    win.webContents.send('ui:theme', currentTheme);
    win.webContents.send('call:state', state);
  }
  win.setAlwaysOnTop(true, 'screen-saver');
  if (!win.isVisible()) {
    win.showInactive();
  }
  win.moveTop();
}

function closeDesktopCallWindow(animate = true): void {
  if (desktopCallHideTimer) {
    clearTimeout(desktopCallHideTimer);
    desktopCallHideTimer = null;
  }
  desktopCallState = null;
  if (!voiceRunning) {
    petWin?.webContents.send('pet:callZoom', false);
  }
  const win = callWin;
  if (!win || win.isDestroyed() || !win.isVisible()) return;
  if (animate && callWinReady) {
    win.webContents.send('call:close');
    desktopCallHideTimer = setTimeout(() => {
      desktopCallHideTimer = null;
      if (!desktopCallState && !win.isDestroyed() && win.isVisible()) {
        win.hide();
      }
    }, 320);
  } else {
    win.hide();
  }
}

function syncActiveDesktopCall(): void {
  if (!desktopCallState || desktopCallDismissedForSession) return;
  if (!callWin || callWin.isDestroyed() || !callWin.isVisible()) return;
  const next = buildDesktopCallState(desktopCallState.phase, {
    bubble: desktopCallState.bubble,
    detail: desktopCallState.detail,
  });
  desktopCallState = next;
  if (callWinReady) callWin.webContents.send('call:state', next);
}

function richBubble(payload: PetBubbleDTO): void {
  if (payload.kind === 'call-invite') {
    desktopCallSeq += 1;
    desktopCallDismissedForSession = false;
    lastCallSubtitle = undefined;
    showDesktopCallWindow(buildDesktopCallState('incoming', { bubble: payload }), true);
    webBridge?.broadcast('bubble:card', payload);
    return;
  }
  petWin?.webContents.send('bubble:card', payload);
  webBridge?.broadcast('bubble:card', payload);
}

function handoffToStudio(payload: StudioHandoffDTO): void {
  showStudio();
  if (studioWin && !studioWin.isDestroyed() && studioReady) {
    studioWin.webContents.send('studio:handoff', payload);
  } else {
    pendingHandoff = payload;
  }
}

function broadcastEvent(type: string): void {
  studioWin?.webContents.send('app:event', type);
  petWin?.webContents.send('app:event', type);
  webBridge?.broadcast('app:event', type);
}

const runtime: AppRuntime = createAppRuntime({
  rootDir: ROOT,
  dataDir: DATA,
  env: process.env,
  mode: 'electron',
  offlineDemo: OFFLINE_DEMO,
  callbacks: {
    log,
    onSprite: (semantic) => handleRuntimeSprite(semantic),
    onBubble: (text) => bubble(text),
    onRichBubble: (payload) => richBubble(payload),
    onStudioHandoff: (payload) => handoffToStudio(payload),
    onSkinChange: (skin) => {
      petWin?.webContents.send('pet:skin', skin);
      studioWin?.webContents.send('pet:skin', skin);
    },
    onToolsChanged: () => {
      try {
        const sessionObj = buildSession({
          instructions: PERSONA,
          voice: runtime.cfg.voice?.voice ?? '',
          tools: runtime.pool.active().map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.schema,
          })),
          model: runtime.cfg.voice?.model,
        });
        petWin?.webContents.send('voice:syncTools', sessionObj);
      } catch (e) {
        log(`voice syncTools skip: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    onAppEvent: broadcastEvent,
    onToggleVoice: () => petWin?.webContents.send('voice:toggle'),
    onStartVoiceCall: (brief) => petWin?.webContents.send('voice:startCall', { callBriefId: brief.id }),
    onVoiceMode: (mode) => {
      petWin?.webContents.send('voice:mode', mode);
      syncActiveDesktopCall();
    },
    onVoiceSpeakerChange: (voice) => {
      petWin?.webContents.send('voice:speaker', voice);
      syncActiveDesktopCall();
    },
    onVoiceInterrupt: () => petWin?.webContents.send('voice:interrupt'),
    onQuickSearchSettingsChanged: (settings) => {
      selectionWatcher?.setAutoEnabled(settings.enabled && settings.autoFloatTrigger);
      if (!settings.enabled || !settings.autoFloatTrigger) hideSelectionPill();
      registerQuickSearchHotkey(settings.enabled ? settings.hotkey : '');
      registerCaptureHotkey(settings.enabled ? settings.captureHotkey : '');
    },
    getSelectionWatcherStatus: () => {
      const settings = runtime.getQuickSearchSettings();
      const active = Boolean(selectionWatcher?.isActive());
      return {
        active,
        mode: active ? 'windows-uia' : 'hotkey-only',
        hotkey: settings.hotkey,
        captureHotkey: settings.captureHotkey,
        hotkeyRegistered: quickHotkeyRegistered,
        captureHotkeyRegistered,
        ...(selectionWatcher?.lastError() ? { lastError: selectionWatcher.lastError() } : {}),
      };
    },
    captureClipboard: async () => {
      const img = await readClipboardImage();
      return img ? { ok: true, image: { dataUrl: img.dataUrl, label: img.label } } : { ok: false, error: '剪贴板里没有图片' };
    },
    captureScreen: async () => {
      const res = await captureScreenWithConfirm(studioWin ?? petWin);
      if (res.cancelled) return { ok: false, cancelled: true };
      if (!res.ok || !res.image) return { ok: false, error: res.error };
      return { ok: true, image: { dataUrl: res.image.dataUrl, label: res.image.label } };
    },
  },
});

function createPetWindow(): BrowserWindow {
  const { all, primary } = listDisplayAreas();
  const { x, y } = resolvePetPosition(runtime.cfg.pet, PET_WIN_SIZE, all, primary);

  const win = new BrowserWindow({
    width: PET_WIN_SIZE.width,
    height: PET_WIN_SIZE.height,
    x,
    y,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    webPreferences: { preload: join(ROOT, 'dist/main/preload.cjs'), contextIsolation: true },
  });

  // 默认关闭 contentProtection（防远程桌面/录屏下隐身）；右键菜单可随时一键开启共享屏幕隐身
  runtime.setContentProtectionFlag(false);

  const builtPet = join(ROOT, 'dist/renderer/pet.html');
  win.loadFile(existsSync(builtPet) ? builtPet : join(ROOT, 'src/renderer/pet.html'));
  win.webContents.on('did-finish-load', () => win.webContents.send('ui:theme', currentTheme));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log(`pet did-fail-load ${code} ${desc} ${url}`));
  win.webContents.on('render-process-gone', (_e, details) => log(`pet render-gone ${details.reason}`));
  win.once('ready-to-show', () => {
    movePetWindow(x, y, { settleCrossDpi: true, ensureTop: true, win });
    win.showInactive();
    win.setSkipTaskbar(true);
    log(`pet ready-to-show visible=${win.isVisible()} bounds=${JSON.stringify(win.getBounds())}`);
    win.webContents.send('pet:skin', runtime.cfg.skin ?? 'anime');
    win.webContents.send('voice:mode', runtime.cfg.audioMode ?? 'speaker');
  });
  win.setIgnoreMouseEvents(true, { forward: true });

  cursorSync = createCursorSync({
    getCursor: () => screen.getCursorScreenPoint(),
    getBounds: () => (!win.isDestroyed() && win.isVisible() ? win.getBounds() : null),
    isSuspended: () => Boolean(dragging),
    emit: (signal) => {
      if (!win.isDestroyed()) win.webContents.send('pet:cursor', signal);
    },
  });
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = setInterval(() => cursorSync?.poll(), 50);
  win.on('closed', () => {
    cancelPetSettleTimer();
    if (cursorTimer) clearInterval(cursorTimer);
    cursorTimer = null;
    cursorSync = null;
  });

  return win;
}

function reclampPetWindow(): void {
  if (!petWin || petWin.isDestroyed()) return;
  const { all, primary } = listDisplayAreas();
  const next = resolvePetPosition(runtime.cfg.pet, PET_WIN_SIZE, all, primary);
  movePetWindow(next.x, next.y, { settleCrossDpi: true, ensureTop: true });
  cursorSync?.forceSync();
  if (callWin && !callWin.isDestroyed() && callWin.isVisible()) {
    const b = callWin.getBounds();
    const display = screen.getDisplayMatching({ x: b.x, y: b.y, ...CALL_WIN_SIZE });
    const clamped = clampWindowToArea(b, CALL_WIN_SIZE, display.workArea);
    setWindowBoundsFixed(callWin, clamped.x, clamped.y, CALL_WIN_SIZE, { allowResizableFallback: true });
  }
}

function resetPetPosition(mode: 'primary' | 'current-display' = 'primary'): void {
  if (!petWin || petWin.isDestroyed()) return;
  dragging = null;
  const { primary } = listDisplayAreas();
  let targetDisplay = primary;
  if (mode === 'current-display') {
    const raw = petWin.getBounds();
    const matched = screen.getDisplayMatching({ x: raw.x, y: raw.y, ...PET_WIN_SIZE });
    targetDisplay = { id: matched.id, ...matched.workArea };
  }
  const pos = defaultCornerPosition(PET_WIN_SIZE, targetDisplay);
  if (petWin.isMinimized()) petWin.restore();
  if (!petWin.isVisible()) petWin.showInactive();
  movePetWindow(pos.x, pos.y, { settleCrossDpi: true, ensureTop: true });
  petWin.setAlwaysOnTop(true);
  petWin.moveTop();
  petWin.setSkipTaskbar(true);
  runtime.cfg.pet = capturePetAnchor({ ...pos, ...PET_WIN_SIZE }, targetDisplay, PET_WIN_SIZE);
  runtime.saveConfig();

  const cursor = screen.getCursorScreenPoint();
  const bounds = petWin.getBounds();
  const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width
    && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height;
  if (!inside) petWin.setIgnoreMouseEvents(true, { forward: true });
  cursorSync?.forceSync();

  if (callWin && !callWin.isDestroyed() && callWin.isVisible()) {
    const callPos = resolveDesktopCallPosition(CALL_WIN_SIZE, targetDisplay, { ...pos, ...PET_WIN_SIZE });
    setWindowBoundsFixed(callWin, callPos.x, callPos.y, CALL_WIN_SIZE, { allowResizableFallback: true });
  }
  log(`pet reset mode=${mode} target=${JSON.stringify(pos)} actual=${JSON.stringify(petWin.getBounds())}`);
}

function createStudioWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 860,
    minHeight: 580,
    show: false,
    frame: false,
    resizable: true,
    backgroundColor: currentTheme === 'dark' ? '#0f141c' : '#ffffff',
    webPreferences: { preload: join(ROOT, 'dist/main/preload.cjs'), contextIsolation: true },
  });

  const builtStudio = join(ROOT, 'dist/renderer/studio.html');
  win.loadFile(existsSync(builtStudio) ? builtStudio : join(ROOT, 'src/renderer/chat.html'));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log(`studio did-fail-load ${code} ${desc} ${url}`));
  win.webContents.on('render-process-gone', (_e, details) => log(`studio render-gone ${details.reason}`));
  win.once('ready-to-show', () => {
    if (!process.env.PET_NO_STUDIO) {
      win.center();
      win.show();
      win.focus();
      log(`studio ready-to-show visible=${win.isVisible()} bounds=${JSON.stringify(win.getBounds())}`);
    }
  });
  win.webContents.on('did-finish-load', () => {
    studioReady = true;
    if (pendingHandoff) {
      win.webContents.send('studio:handoff', pendingHandoff);
      pendingHandoff = null;
    }
  });
  win.on('hide', () => cursorSync?.forceSync());
  win.on('maximize', () => win.webContents.send('studio:maximized', true));
  win.on('unmaximize', () => win.webContents.send('studio:maximized', false));
  win.webContents.on('context-menu', (_e, params) => {
    const selected = normalizeSelectionText(params.selectionText ?? '', {
      minChars: 1,
      maxChars: runtime.getQuickSearchSettings().maxChars,
    });
    if (!selected && !params.isEditable) return;
    const menuItems: MenuItemConstructorOptions[] = [];
    if (selected) {
      menuItems.push(
        ...descriptorToElectronTemplate(runtime.getSelectionMenuDescriptor(selected.text), {
          sourceApp: 'studio',
          captureMethod: 'studio',
        }),
      );
      menuItems.push({ type: 'separator' }, { role: 'copy', label: '复制' });
    }
    if (params.isEditable) {
      if (selected) menuItems.push({ role: 'cut', label: '剪切' });
      menuItems.push({ role: 'paste', label: '粘贴' });
    }
    if (!menuItems.length) return;
    Menu.buildFromTemplate(menuItems).popup({ window: win });
  });
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  return win;
}

function showStudio(): void {
  if (!studioWin) return;
  if (studioWin.isMinimized()) studioWin.restore();
  studioWin.show();
  studioWin.focus();
}

function createPillWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: PILL_WIN_EMPTY_SIZE.width,
    height: PILL_WIN_EMPTY_SIZE.height,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    webPreferences: { preload: join(ROOT, 'dist/main/preload.cjs'), contextIsolation: true },
  });
  const builtPill = join(ROOT, 'dist/renderer/pill.html');
  win.loadFile(existsSync(builtPill) ? builtPill : join(ROOT, 'src/renderer/pill.html'));
  win.webContents.on('did-finish-load', () => win.webContents.send('ui:theme', currentTheme));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log(`pill did-fail-load ${code} ${desc} ${url}`));
  return win;
}

const SELECTION_FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none}
.wrap{width:100%;height:100%;padding:5px}
.box{position:relative;width:100%;height:100%;border-radius:10px;border:1.5px solid rgba(22,104,227,.72);background:rgba(22,104,227,.06);box-shadow:0 0 0 2px rgba(22,104,227,.14),0 6px 18px rgba(22,104,227,.12);opacity:0;transform:scale(.97);transition:opacity 180ms ease}
.box.show{animation:frameIn 220ms cubic-bezier(.22,1,.36,1) forwards,frameGlow 1.9s ease-in-out 220ms infinite}
.box[data-theme="dark"]{border-color:rgba(96,165,250,.82);background:rgba(59,130,246,.11);box-shadow:0 0 0 2px rgba(96,165,250,.2),0 6px 20px rgba(0,0,0,.3)}
.c{position:absolute;width:10px;height:10px;border:2.5px solid #1668e3;border-radius:2px}
.box[data-theme="dark"] .c{border-color:#60a5fa}
.tl{top:-2px;left:-2px;border-right:0;border-bottom:0;border-top-left-radius:8px}
.tr{top:-2px;right:-2px;border-left:0;border-bottom:0;border-top-right-radius:8px}
.bl{bottom:-2px;left:-2px;border-right:0;border-top:0;border-bottom-left-radius:8px}
.br{bottom:-2px;right:-2px;border-left:0;border-top:0;border-bottom-right-radius:8px}
@keyframes frameIn{from{opacity:0;transform:scale(.965)}to{opacity:1;transform:scale(1)}}
@keyframes frameGlow{0%,100%{box-shadow:0 0 0 2px rgba(22,104,227,.14),0 6px 18px rgba(22,104,227,.12)}50%{box-shadow:0 0 0 4px rgba(22,104,227,.22),0 8px 22px rgba(22,104,227,.2)}}
</style></head><body><div class="wrap"><div id="box" class="box"><i class="c tl"></i><i class="c tr"></i><i class="c bl"></i><i class="c br"></i></div></div>
<script>window.__pulseSelection=function(theme){var el=document.getElementById('box');if(!el)return;el.setAttribute('data-theme',theme==='dark'?'dark':'light');el.classList.remove('show');void el.offsetWidth;el.classList.add('show');};</script></body></html>`;

function createSelectionFrameWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 120,
    height: 44,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: false },
  });
  win.setIgnoreMouseEvents(true);
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SELECTION_FRAME_HTML)}`);
  return win;
}

function hideSelectionFrame(): void {
  if (frameHideTimer) {
    clearTimeout(frameHideTimer);
    frameHideTimer = null;
  }
  if (!selectionFrameWin || selectionFrameWin.isDestroyed()) return;
  if (selectionFrameWin.isVisible()) selectionFrameWin.hide();
}

function showSelectionFrame(dipRect: SelectionRect, durationMs = 3400): void {
  if (!selectionFrameWin || selectionFrameWin.isDestroyed()) return;
  const center = { x: Math.round(dipRect.x + dipRect.width / 2), y: Math.round(dipRect.y + dipRect.height / 2) };
  const wa = screen.getDisplayNearestPoint(center).workArea;
  const pad = 8;
  const rawW = Math.min(920, Math.max(44, Math.round(dipRect.width) + pad * 2));
  const rawH = Math.min(380, Math.max(30, Math.round(dipRect.height) + pad * 2));
  const x = Math.max(wa.x + 2, Math.min(wa.x + wa.width - rawW - 2, Math.round(dipRect.x) - pad));
  const y = Math.max(wa.y + 2, Math.min(wa.y + wa.height - rawH - 2, Math.round(dipRect.y) - pad));

  selectionFrameWin.setIgnoreMouseEvents(true);
  selectionFrameWin.setBounds({ x, y, width: rawW, height: rawH });
  void selectionFrameWin.webContents.executeJavaScript(`window.__pulseSelection && window.__pulseSelection(${JSON.stringify(currentTheme)})`).catch(() => {});
  selectionFrameWin.showInactive();
  selectionFrameWin.moveTop();
  selectionFrameWin.setAlwaysOnTop(true, 'screen-saver');

  if (frameHideTimer) clearTimeout(frameHideTimer);
  frameHideTimer = setTimeout(() => hideSelectionFrame(), durationMs);
}

function createCaptureWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: CAPTURE_WIN_SIZE.width,
    height: CAPTURE_WIN_SIZE.height,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    show: false,
    webPreferences: { preload: join(ROOT, 'dist/main/preload.cjs'), contextIsolation: true },
  });
  const builtCapture = join(ROOT, 'dist/renderer/capture.html');
  win.loadFile(existsSync(builtCapture) ? builtCapture : join(ROOT, 'src/renderer/capture.html'));
  win.webContents.on('did-finish-load', () => win.webContents.send('ui:theme', currentTheme));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log(`capture did-fail-load ${code} ${desc} ${url}`));
  win.on('blur', () => {
    if (Date.now() - captureOpenedAt < 450) return;
    if (!win.isDestroyed() && win.isVisible()) win.hide();
  });
  return win;
}

function createCallWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: CALL_WIN_SIZE.width,
    height: CALL_WIN_SIZE.height,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    show: false,
    webPreferences: { preload: join(ROOT, 'dist/main/preload.cjs'), contextIsolation: true },
  });
  const builtCall = join(ROOT, 'dist/renderer/call.html');
  win.loadFile(existsSync(builtCall) ? builtCall : join(ROOT, 'src/renderer/call.html'));
  win.webContents.on('did-finish-load', () => {
    callWinReady = true;
    win.webContents.send('ui:theme', currentTheme);
    if (desktopCallState) {
      win.webContents.send('call:state', desktopCallState);
    }
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => log(`call did-fail-load ${code} ${desc} ${url}`));
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  return win;
}

function showQuickCaptureOverlay(seedText = '', sourceApp = 'global'): void {
  const win = captureWin;
  if (!win || win.isDestroyed()) return;
  hideSelectionPill();
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const x = Math.round(wa.x + (wa.width - CAPTURE_WIN_SIZE.width) / 2);
  const y = Math.round(wa.y + Math.max(48, Math.min(wa.height * 0.22, wa.height - CAPTURE_WIN_SIZE.height - 40)));
  const openedAt = Date.now();
  captureOpenedAt = openedAt;
  win.setBounds({ x, y, width: CAPTURE_WIN_SIZE.width, height: CAPTURE_WIN_SIZE.height });
  win.webContents.send('ui:theme', currentTheme);
  win.webContents.send('capture:open', { sourceApp, seedText });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show();
  win.moveTop();
  win.focus();
  setTimeout(() => {
    if (captureOpenedAt === openedAt && !win.isDestroyed() && win.isVisible()) win.focus();
  }, 60);
}

function hideQuickCaptureOverlay(): void {
  if (!captureWin || captureWin.isDestroyed()) return;
  if (captureWin.isVisible()) captureWin.hide();
}

function hideSelectionPill(): void {
  if (pillHideTimer) {
    clearTimeout(pillHideTimer);
    pillHideTimer = null;
  }
  hideSelectionFrame();
  if (petReadingForPill) {
    petReadingForPill = false;
    if (!sleeping && !voiceRunning) say(stateOf('idle'));
  }
  if (!pillWin || pillWin.isDestroyed() || menuPopupOpen) return;
  if (pillWin.isVisible()) pillWin.hide();
}

async function readPillClipboardText(): Promise<string> {
  try {
    return (await clipboard.readText()).trim();
  } catch {
    return '';
  }
}

function resolveDipSelectionRect(rect?: SelectionRect, rectIsDip = false): SelectionRect | undefined {
  if (!rect || rect.width <= 0 || rect.height <= 0) return undefined;
  if (rectIsDip) return rect;
  try {
    return screen.screenToDipRect(null, {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  } catch {
    return rect;
  }
}

function showSelectionPill(payload: SelectionPillPayload, explicit = false): void {
  if (!pillWin || pillWin.isDestroyed() || menuPopupOpen) return;
  const single = payload.text.replace(/\s+/g, ' ').trim();
  const hasPreview = single.length > 0;
  const pillSize = hasPreview ? PILL_WIN_PREVIEW_SIZE : PILL_WIN_EMPTY_SIZE;
  const dipRect = resolveDipSelectionRect(payload.rect, Boolean(payload.rectIsDip));

  const cursor = screen.getCursorScreenPoint();
  const anchorPoint = dipRect
    ? { x: Math.round(dipRect.x + dipRect.width / 2), y: Math.round(dipRect.y) }
    : cursor;
  const wa = screen.getDisplayNearestPoint(anchorPoint).workArea;
  const right = wa.x + wa.width - pillSize.width - 8;
  const bottom = wa.y + wa.height - pillSize.height - 8;

  let x: number;
  let y: number;
  if (dipRect) {
    showSelectionFrame(dipRect, explicit ? 5200 : 3400);
    const idealX = dipRect.x + dipRect.width / 2 - pillSize.width / 2;
    const aboveY = dipRect.y - pillSize.height - 14;
    const belowY = dipRect.y + dipRect.height + 14;
    x = Math.max(wa.x + 8, Math.min(right, idealX));
    y = aboveY >= wa.y + 8 ? aboveY : Math.min(bottom, belowY);
  } else {
    hideSelectionFrame();
    const rawX = cursor.x + 12;
    const rawY = cursor.y - pillSize.height - 10;
    const centerAtTop = explicit && (rawX > right || rawY < wa.y + 8);
    x = centerAtTop ? wa.x + (wa.width - pillSize.width) / 2 : Math.max(wa.x + 8, Math.min(right, rawX));
    y = centerAtTop ? wa.y + 24 : Math.min(bottom, rawY >= wa.y + 8 ? rawY : cursor.y + 18);
  }

  activePillSelection = payload;
  pillOpenedAt = Date.now();
  const chars = [...single];
  const preview = chars.length > 9 ? `${chars.slice(0, 9).join('')}…` : single;

  pillWin.setOpacity(1);
  pillWin.setFocusable(false);
  pillWin.setBounds({ x: Math.round(x), y: Math.round(y), width: pillSize.width, height: pillSize.height });
  pillWin.webContents.send('ui:theme', currentTheme);
  pillWin.webContents.send('pill:data', { text: payload.text, preview, sourceApp: payload.sourceApp });
  pillWin.showInactive();
  pillWin.moveTop();
  pillWin.setAlwaysOnTop(true, 'screen-saver');

  if (!sleeping && !voiceRunning) {
    petReadingForPill = true;
    say('reading');
  }

  if (pillHideTimer) clearTimeout(pillHideTimer);
  pillHideTimer = setTimeout(() => hideSelectionPill(), explicit ? 9000 : 5200);
}

function descriptorToElectronTemplate(
  items: SelectionMenuDescriptorItem[],
  ctx: { sourceApp: string; captureMethod: SelectionSourceKind },
): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if (item.type === 'separator') return { type: 'separator' };
    if (item.type === 'submenu') {
      return {
        label: item.label ?? '',
        submenu: descriptorToElectronTemplate(item.submenu ?? [], ctx),
      };
    }
    return {
      label: item.label ?? '',
      enabled: item.enabled !== false,
      click: () => {
        if (item.id === 'open_quick_capture') {
          showQuickCaptureOverlay('', ctx.sourceApp);
          return;
        }
        if (item.id === 'open_studio_quicksearch') {
          handoffToStudio({ target: 'quicksearch', text: '' });
          return;
        }
        if (item.id === 'toggle_auto_float') {
          const cur = runtime.getQuickSearchSettings();
          runtime.updateQuickSearchSettings({ autoFloatTrigger: !cur.autoFloatTrigger });
          return;
        }
        if (item.macroId && item.query) {
          void runtime.runSelectionMacroById({
            macroId: item.macroId,
            query: item.query,
            sourceApp: ctx.sourceApp,
            captureMethod: ctx.captureMethod,
          }).catch((e) => log(`selection macro failed: ${e instanceof Error ? e.message : String(e)}`));
          return;
        }
        if (item.action && item.query) {
          void runtime.executeSelectionAction({
            query: item.query,
            action: item.action,
            sourceApp: ctx.sourceApp,
            captureMethod: ctx.captureMethod,
          }).catch((e) => log(`selection action failed: ${e instanceof Error ? e.message : String(e)}`));
        }
      },
    };
  });
}

function popupSelectionContextMenu(ctx: SelectionPillPayload): void {
  if (!pillWin || pillWin.isDestroyed() || menuPopupOpen) return;
  if (pillHideTimer) {
    clearTimeout(pillHideTimer);
    pillHideTimer = null;
  }

  const descriptor = runtime.getSelectionMenuDescriptor(ctx.text);
  const template = descriptorToElectronTemplate(descriptor, {
    sourceApp: ctx.sourceApp,
    captureMethod: ctx.captureMethod === 'hotkey' ? 'manual' : ctx.captureMethod,
  });
  const menu = Menu.buildFromTemplate(template);
  const cursor = screen.getCursorScreenPoint();

  menuPopupOpen = true;
  petWin?.setAlwaysOnTop(false);
  pillWin.setAlwaysOnTop(false);

  if (!pillWin.isVisible()) {
    pillWin.setOpacity(0);
    pillWin.setBounds({ x: Math.round(cursor.x), y: Math.round(cursor.y), width: 2, height: 2 });
  }
  pillWin.setFocusable(true);
  pillWin.show();
  pillWin.focus();

  menu.popup({
    window: pillWin,
    callback: () => {
      menuPopupOpen = false;
      if (pillWin && !pillWin.isDestroyed()) {
        pillWin.setFocusable(false);
        pillWin.hide();
        pillWin.setOpacity(1);
        pillWin.setAlwaysOnTop(true, 'screen-saver');
      }
      petWin?.setAlwaysOnTop(true);
      cursorSync?.forceSync();
    },
  });
}

async function triggerHotkeySelectionMenu(): Promise<void> {
  const settings = runtime.getQuickSearchSettings();
  if (!settings.enabled || menuPopupOpen) return;
  if (pillWin && !pillWin.isDestroyed() && pillWin.isVisible() && activePillSelection?.text) {
    popupSelectionContextMenu(activePillSelection);
    return;
  }
  hideSelectionPill();

  const captured = await (selectionWatcher?.captureNow(1200)
    ?? Promise.resolve({ text: '', exe: 'unknown', method: 'uia' as const }));
  const normalized = normalizeSelectionText(captured.text, {
    minChars: 1,
    maxChars: settings.maxChars,
  });

  log(`hotkey quicksearch capture method=${captured.method} app=${captured.exe} len=${normalized?.text.length ?? 0}`);
  const sourceApp = captured.exe || 'unknown';
  if (normalized?.text) {
    showSelectionPill({
      text: normalized.text,
      sourceApp,
      captureMethod: captured.method,
      ...('rect' in captured && captured.rect ? { rect: captured.rect } : {}),
    }, true);
    return;
  }
  const clipboardText = await readPillClipboardText();
  const length = [...clipboardText].length;
  if (length >= 2 && length <= 400) {
    showSelectionPill({ text: clipboardText, sourceApp, captureMethod: 'clipboard' }, true);
    return;
  }
  showSelectionPill({ text: '', sourceApp, captureMethod: 'hotkey' }, true);
}

function registerQuickSearchHotkey(accelerator: string): void {
  if (activeQuickHotkey) {
    try {
      globalShortcut.unregister(activeQuickHotkey);
    } catch {
      // ignore
    }
    activeQuickHotkey = '';
    quickHotkeyRegistered = false;
  }
  const next = accelerator.trim();
  if (!next) return;
  try {
    quickHotkeyRegistered = globalShortcut.register(next, () => {
      void triggerHotkeySelectionMenu();
    });
    if (quickHotkeyRegistered) {
      activeQuickHotkey = next;
      log(`global shortcut ${next} registered for selection quick-search`);
    } else {
      log(`global shortcut ${next} registration failed`);
    }
  } catch (e) {
    quickHotkeyRegistered = false;
    log(`global shortcut ${next} error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function registerCaptureHotkey(accelerator: string): void {
  if (activeCaptureHotkey) {
    try {
      globalShortcut.unregister(activeCaptureHotkey);
    } catch {
      // ignore
    }
    activeCaptureHotkey = '';
    captureHotkeyRegistered = false;
  }
  const next = accelerator.trim();
  if (!next) return;
  try {
    captureHotkeyRegistered = globalShortcut.register(next, () => {
      if (captureWin && !captureWin.isDestroyed() && captureWin.isVisible()) {
        hideQuickCaptureOverlay();
      } else {
        showQuickCaptureOverlay();
      }
    });
    if (captureHotkeyRegistered) {
      activeCaptureHotkey = next;
      log(`global shortcut ${next} registered for quick-capture overlay`);
    } else {
      log(`global shortcut ${next} registration failed`);
    }
  } catch (e) {
    captureHotkeyRegistered = false;
    log(`global shortcut ${next} error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function openFileInEditor(filePath: string, lineNumber?: number): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolveOpen) => {
    const clean = filePath.trim();
    if (!clean || !existsSync(clean)) {
      resolveOpen({ ok: false, error: '文件不存在' });
      return;
    }
    const target = typeof lineNumber === 'number' && lineNumber > 0 ? `${clean}:${lineNumber}` : clean;
    const child = spawn(process.platform === 'win32' ? 'code.cmd' : 'code', ['-g', target], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    let settled = false;
    child.on('error', () => {
      if (settled) return;
      settled = true;
      void shell.openPath(clean).then((err) => resolveOpen(err ? { ok: false, error: err } : { ok: true }));
    });
    child.on('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolveOpen({ ok: true });
    });
  });
}

function registerAllIpc(): void {
  ipcMain.handle('app:status', () => runtime.getStatus());
  ipcMain.handle('app:setSkin', (_e, skin: 'anime' | 'pixel') => runtime.setSkin(skin));
  ipcMain.handle('app:setDemoMode', (_e, on: boolean) => runtime.setDemoMode(on));

  ipcMain.handle('turn:submit', async (_e, turn) => {
    if (idleTimer) clearTimeout(idleTimer);
    say(stateOf('think'));
    try {
      const result = await runtime.submitTurn(turn, (evt) => {
        studioWin?.webContents.send('turn:progress', { channel: 'chat', ...evt, ts: Date.now() });
        if (evt.type === 'model_wait') say(stateOf('wait'));
        if (evt.type === 'tool_start') say(toolState(evt.name));
        if (evt.type === 'tool_end') say(stateOf('think'));
      });
      if (result.crisis) {
        // 命中危机护栏：桌宠保持安静克制，不在公共桌面气泡或外放语音里复述敏感内容
        say(stateOf('idle'));
        bubble('刘看山把可以直接联系的援助电话放在工作室里了。');
        log(`turn ${turn.source} crisis-guard triggered`);
        return result;
      }
      say(result.reply.includes('不提了') ? stateOf('mute') : stateOf('talk'));
      bubble(result.reply);
      petWin?.webContents.send('voice:say', result.reply);
      idleTimer = setTimeout(() => say(stateOf('idle')), Math.min(6000, 1200 + result.reply.length * 60));
      log(`turn ${turn.source} len=${String(turn.text ?? '').length} tools=${result.toolCalls.map((t) => t.name).join(',')}`);
      return result;
    } finally {
      studioWin?.webContents.send('turn:progress', { channel: 'chat', type: 'done', ts: Date.now() });
    }
  });

  ipcMain.handle('ui:toggleVoice', () => runtime.toggleVoice());
  ipcMain.handle('voice:setAudioMode', (_e, mode: 'speaker' | 'headset') => runtime.setAudioMode(mode));
  ipcMain.handle('voice:setSpeaker', (_e, voiceId: string) => runtime.setVoiceSpeaker(voiceId));
  ipcMain.handle('voice:setMicMuted', (_e, muted: boolean) => {
    voiceMicMuted = Boolean(muted);
    petWin?.webContents.send('voice:micMute', voiceMicMuted);
    syncActiveDesktopCall();
  });
  ipcMain.handle('call:getState', () => desktopCallState);
  ipcMain.on('call:dismiss', () => {
    if (desktopCallHideTimer) {
      clearTimeout(desktopCallHideTimer);
      desktopCallHideTimer = null;
    }
    if (voiceRunning) {
      desktopCallDismissedForSession = true;
    } else {
      desktopCallState = null;
      petWin?.webContents.send('pet:callZoom', false);
    }
    if (callWin && !callWin.isDestroyed() && callWin.isVisible()) {
      callWin.hide();
    }
  });
  ipcMain.on('call:openStudioChat', () => {
    handoffToStudio({ target: 'chat', text: '' });
  });
  ipcMain.on('voice:toolProgress', (event, progress: TurnProgressEventDTO) => {
    if (event.sender === petWin?.webContents) studioWin?.webContents.send('turn:progress', progress);
  });
  ipcMain.handle('voice:interrupt', () => runtime.interruptVoice());
  ipcMain.handle('asr:config', () => runtime.getAsrConfig());
  ipcMain.handle('asr:transcribe', (_e, pcmBase64: string) => runtime.transcribeAudio(pcmBase64));

  ipcMain.handle('vision:attach', (_e, input) => runtime.attachImage(input));
  ipcMain.handle('vision:clipboard', () => runtime.captureClipboardImage());
  ipcMain.handle('vision:screenshot', () => runtime.captureScreen());
  ipcMain.handle('vision:inbox', () => runtime.listInboxImages());

  ipcMain.handle('zhihu:comments', (_e, opts) => runtime.fetchComments(opts));
  ipcMain.handle('zhihu:commentsPaste', (_e, rawText: string) => runtime.pasteComments(rawText));
  ipcMain.handle('zhihu:replyCoach', (_e, input) => runtime.suggestReply(input));
  ipcMain.handle('zhihu:hot', (_e, opts) => runtime.fetchHotTopic(opts));
  ipcMain.handle('zhihu:hotList', (_e, opts) => runtime.fetchHotTopicList(opts));
  ipcMain.handle('zhihu:search', (_e, input) => runtime.searchZhihu(input));
  ipcMain.handle('zhihu:answer', (_e, input) => runtime.answerZhida(input));
  ipcMain.handle('zhihu:questionRecommend', (_e, input) => runtime.recommendZhihuQuestions(input));
  ipcMain.handle('zhihu:questionAnswers', (_e, input) => runtime.fetchZhihuQuestionAnswers(input));
  ipcMain.handle('zhihu:meOverview', () => runtime.fetchZhihuMeOverview());

  ipcMain.handle('draft:analyze', (_e, comments, opts) => runtime.analyzeDraftMaterials(comments, opts));
  ipcMain.handle('draft:research', (_e, input) => runtime.researchDraftTopic(input));
  ipcMain.handle('draft:manualEdit', (_e, input) => runtime.saveManualDraftEdit(input));
  ipcMain.handle('draft:restoreRevision', (_e, draftId, revisionId) => runtime.restoreDraftRevision(draftId, revisionId));
  ipcMain.handle('draft:globalRevise', (_e, input) => runtime.reviseDraftGlobally(input));
  ipcMain.handle('draft:status', (_e, draftId, status) => runtime.updateDraftStatus(draftId, status));
  ipcMain.handle('draft:delete', (_e, draftId) => runtime.deleteDraft(draftId));
  ipcMain.handle('draft:cover', (_e, input) => runtime.generateDraftCover(input));
  ipcMain.handle('draft:formatPublish', (_e, input) => runtime.formatDraftForPublish(input));
  ipcMain.handle('draft:styleCard', (_e, samples) => runtime.extractStyleCard(samples));
  ipcMain.handle('draft:generate', (_e, input) => runtime.generateDraft(input));
  ipcMain.handle('draft:rewrite', (_e, input) => runtime.rewriteDraftSection(input));
  ipcMain.handle('draft:review', (_e, input) => runtime.reviewDraft(input));
  ipcMain.handle('draft:profile', (_e, framework) => runtime.getWritingProfile(framework));
  ipcMain.handle('draft:ruleConfirm', (_e, ruleId: string, confirmed: boolean) => runtime.confirmWritingRule(ruleId, confirmed));
  ipcMain.handle('draft:ruleMute', (_e, ruleId: string) => runtime.muteWritingRule(ruleId));
  ipcMain.handle('draft:styleClear', () => runtime.clearSavedStyleCard());
  ipcMain.handle('draft:crossPost', (_e, input) => runtime.crossPostDraft(input));
  ipcMain.handle('draft:list', () => runtime.listDrafts());

  ipcMain.handle('memory:list', (_e, kind) => runtime.listMemories(kind));
  ipcMain.handle('memory:add', (_e, input) => runtime.addMemory(input));
  ipcMain.handle('memory:update', (_e, id: number, patch) => runtime.updateMemory(id, patch));
  ipcMain.handle('memory:remove', (_e, id: number, addBoundary?: boolean) => runtime.removeMemory(id, addBoundary));
  ipcMain.handle('memory:mute', (_e, topic: string, reason?: string) => runtime.muteTopic(topic, reason));
  ipcMain.handle('memory:clear', () => runtime.clearMemories());
  ipcMain.handle('memory:notes', () => runtime.listPaperNotes());
  ipcMain.handle('memory:promises', () => runtime.listDuePromises());

  ipcMain.handle('diary:list', () => runtime.listDiary());
  ipcMain.handle('diary:schedule', (_e, date?: string) => runtime.getDailyScheduleTimeline(date));
  ipcMain.handle('diary:generate', () => runtime.generateTodayDiary());
  ipcMain.handle('diary:comic', (_e, input) => runtime.generateDiaryComic(input));
  ipcMain.handle('feed:pet', (_e, food: string) => runtime.feedPet(food));
  ipcMain.handle('feed:list', () => runtime.listFeeds());
  ipcMain.handle('journal:payload', () => runtime.getJournalPayload());

  ipcMain.handle('skills:list', () => runtime.listSkills());
  ipcMain.handle('skills:toggle', (_e, name: string, load: boolean) => runtime.toggleSkill(name, load));
  ipcMain.handle('skills:install', (_e, input) => runtime.installSkill(input));
  ipcMain.handle('skills:remove', (_e, name: string) => runtime.removeSkill(name));
  ipcMain.handle('mcp:list', () => runtime.listMcpServers());
  ipcMain.handle('mcp:presets', () => runtime.listMcpPresets());
  ipcMain.handle('mcp:installPreset', (_e, presetId: string) => runtime.installMcpPreset(presetId));
  ipcMain.handle('mcp:upsert', (_e, cfg) => runtime.upsertMcpServer(cfg));
  ipcMain.handle('mcp:toggle', (_e, name: string, enable: boolean) => runtime.toggleMcpServer(name, enable));
  ipcMain.handle('mcp:remove', (_e, name: string) => runtime.removeMcpServer(name));
  ipcMain.handle('focus:snapshot', () => runtime.getFocusSnapshot());
  ipcMain.handle('focus:dnd', (_e, on: boolean) => runtime.setManualDnd(on));
  ipcMain.handle('companion:snapshot', () => runtime.getCompanionSnapshot());
  ipcMain.handle('companion:update', (_e, patch) => runtime.updateCompanionSettings(patch));
  ipcMain.handle('companion:trigger', () => runtime.triggerProactiveNudge({ manual: true }));
  ipcMain.handle('companion:triggerCall', (_e, scene?: 'auto' | ProactiveCallScene) =>
    runtime.triggerProactiveCall({ manual: true, scene: scene ?? 'auto' }));
  ipcMain.handle('companion:stockSnapshot', () => runtime.getStockCompanionSnapshot());
  ipcMain.handle('companion:stockUpdate', (_e, patch) => runtime.updateStockCompanionSettings(patch));
  ipcMain.handle('companion:stockTrigger', (_e, mode?: 'auto' | 'plan-hit' | 'drop-comfort' | 'surge-cool' | 'post-close') =>
    runtime.checkStockCompanionPulse({ manualMode: mode ?? 'auto' }));
  ipcMain.handle('bubble:action', (_e, input) => runtime.handleBubbleAction(input));
  ipcMain.handle('pet:poke', () => runtime.pokePet());

  ipcMain.handle('stock:snapshot', () => runtime.fetchStockSnapshot());
  ipcMain.handle('stock:upsert', (_e, input) => runtime.upsertHolding(input));
  ipcMain.handle('stock:importCsv', (_e, csv: string) => runtime.importHoldingsCsv(csv));
  ipcMain.handle('stock:remove', (_e, symbol: string) => runtime.removeHolding(symbol));
  ipcMain.handle('stock:review', (_e, riskProfile?: string) => runtime.reviewStocks(riskProfile));
  ipcMain.handle('ledger:snapshot', (_e, refreshQuotes?: boolean) => runtime.getTradingLedger(refreshQuotes !== false));
  ipcMain.handle('ledger:trade', (_e, input) => runtime.recordTrade(input));
  ipcMain.handle('ledger:tradeDelete', (_e, id: number) => runtime.deleteTrade(id));
  ipcMain.handle('ledger:cash', (_e, cash: number) => runtime.setCashBalance(cash));
  ipcMain.handle('ledger:importCsv', (_e, csv: string) => runtime.importLedgerCsv(csv));
  ipcMain.handle('ledger:review', (_e, input) => runtime.saveTradeReview(input));
  ipcMain.handle('ledger:plan', (_e, input) => runtime.saveTradePlan(input));
  ipcMain.handle('ledger:planStatus', (_e, id: number, status) => runtime.updateTradePlanStatus(id, status));
  ipcMain.handle('ledger:seed', () => runtime.seedSampleLedger());
  ipcMain.handle('ledger:shareText', (_e, day?: string) => runtime.formatShareReview(day));
  ipcMain.handle('ledger:aiReview', (_e, riskProfile?: string) => runtime.reviewTradingLedger(riskProfile));
  ipcMain.handle('ledger:mcpStatus', () => runtime.getThsMcpStatus());
  ipcMain.handle('ledger:mcpConnect', (_e, input) => runtime.connectThsMcp(input));
  ipcMain.handle('ledger:mcpSync', (_e, input) => runtime.syncThsMcp(input));
  ipcMain.handle('dream:list', () => runtime.listDreams());
  ipcMain.handle('dream:paint', (_e, hint?: string) => runtime.paintDream(hint));

  ipcMain.handle('quicksearch:run', (_e, input) => runtime.quickSearch(input));
  ipcMain.handle('quicksearch:action', (_e, input) => runtime.executeSelectionAction(input));
  ipcMain.handle('quicksearch:snapshot', (_e, filter) => runtime.getQuickSearchSnapshot(filter));
  ipcMain.handle('quicksearch:settings', (_e, patch) => runtime.updateQuickSearchSettings(patch));
  ipcMain.handle('quicksearch:recordUpdate', (_e, id: number, patch) => runtime.updateSelectionRecord(id, patch));
  ipcMain.handle('quicksearch:recordRemove', (_e, id: number) => runtime.removeSelectionRecord(id));
  ipcMain.handle('quicksearch:recordClear', () => runtime.clearSelectionRecords());
  ipcMain.handle('quicksearch:basketAdd', (_e, input) => runtime.addToBasket(input));
  ipcMain.handle('quicksearch:basketUpdate', (_e, id: number, patch) => runtime.updateBasketItem(id, patch));
  ipcMain.handle('quicksearch:basketRemove', (_e, id: number) => runtime.removeBasketItem(id));
  ipcMain.handle('quicksearch:basketClear', () => runtime.clearBasket());
  ipcMain.handle('quicksearch:basketDraftComments', (_e, ids?: number[]) => runtime.prepareBasketDraftComments(ids));
  ipcMain.handle('quicksearch:digest', (_e, input) => runtime.summarizeZhihuQuickHits(input));
  ipcMain.handle('quicksearch:macroRun', (_e, input) => runtime.runSelectionMacroById(input));
  ipcMain.handle('quicksearch:vaultReindex', () => runtime.reindexLocalVault());
  ipcMain.handle('quicksearch:vaultPickFolder', async () => {
    const picked = await dialog.showOpenDialog(studioWin ?? petWin ?? undefined!, {
      title: '选择要挂载的本地笔记或代码目录',
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true };
    return { canceled: false, path: picked.filePaths[0] };
  });
  ipcMain.handle('quicksearch:vaultOpenFile', (_e, filePath: string, lineNumber?: number) =>
    openFileInEditor(filePath, lineNumber));
  ipcMain.handle('quickcapture:submit', (_e, input) => runtime.submitQuickCapture(input));
  ipcMain.on('quickcapture:open', () => showQuickCaptureOverlay('', 'studio'));
  ipcMain.on('capture:dismiss', () => hideQuickCaptureOverlay());
  ipcMain.handle('export:markdown', (_e, outputDir?: string) => runtime.exportMarkdownArchive(outputDir));
  ipcMain.handle('telemetry:heatmap', (_e, query?: unknown) => runtime.getActivityHeatmap(query as never));
  ipcMain.handle('app:revealInFolder', (_e, targetPath: string) => {
    if (typeof targetPath === 'string' && targetPath.trim() && existsSync(targetPath)) {
      shell.showItemInFolder(targetPath);
    }
  });
  ipcMain.handle('app:openExternal', (_e, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
  });

  ipcMain.on('pill:open', async (_e, seedText?: string) => {
    const seed = typeof seedText === 'string' ? seedText.trim() : '';
    const text = seed || (await readPillClipboardText()).slice(0, 120);
    showSelectionPill({ text, sourceApp: 'studio', captureMethod: seed ? 'studio' : text ? 'clipboard' : 'hotkey' }, true);
  });

  ipcMain.on('pill:openAtRect', (_e, payload: { text?: string; clientRect?: SelectionRect }) => {
    const settings = runtime.getQuickSearchSettings();
    if (!settings.enabled || !settings.autoFloatTrigger) return;
    const normalized = normalizeSelectionText(String(payload?.text ?? ''), {
      minChars: settings.minChars,
      maxChars: settings.maxChars,
    });
    if (!normalized) return;
    const cr = payload?.clientRect;
    let dipRect: SelectionRect | undefined;
    if (studioWin && !studioWin.isDestroyed() && cr && cr.width > 0 && cr.height > 0) {
      const cb = studioWin.getContentBounds();
      dipRect = {
        x: Math.round(cb.x + cr.x),
        y: Math.round(cb.y + cr.y),
        width: Math.round(cr.width),
        height: Math.round(cr.height),
      };
    }
    showSelectionPill({
      text: normalized.text,
      sourceApp: 'studio',
      captureMethod: 'studio',
      ...(dipRect ? { rect: dipRect, rectIsDip: true } : {}),
    });
  });

  ipcMain.on('pill:zhihuSearch', () => {
    const sel = activePillSelection;
    hideSelectionPill();
    if (!sel?.text || sel.captureMethod === 'hotkey') {
      handoffToStudio({ target: 'quicksearch', text: '' });
      return;
    }
    void runtime.executeSelectionAction({
      query: sel.text,
      action: 'zhihu_search',
      sourceApp: sel.sourceApp,
      captureMethod: sel.captureMethod,
    }).catch((e) => log(`pill zhihu search failed: ${e instanceof Error ? e.message : String(e)}`));
  });

  ipcMain.on('pill:openMenu', () => {
    const sel = activePillSelection;
    popupSelectionContextMenu(sel?.text
      ? sel
      : { text: '', sourceApp: sel?.sourceApp || 'studio', captureMethod: 'hotkey' });
  });

  ipcMain.on('pill:dismiss', () => hideSelectionPill());

  ipcMain.handle('pet:manifest', () => {
    const p = join(ROOT, 'pet-sprites', 'manifest.json');
    try {
      return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
    } catch (e) {
      log(`manifest parse failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  });
  ipcMain.handle('pet:onceStates', () => ONCE_STATES);

  ipcMain.on('hit:update', (_e, { over }: { over: boolean }) => {
    if (dragging) return;
    petWin?.setIgnoreMouseEvents(!over, { forward: true });
  });

  ipcMain.on('pet:dragStart', () => {
    if (!petWin || petWin.isDestroyed()) return;
    cancelPetSettleTimer();
    const cursor = screen.getCursorScreenPoint();
    const b = petWin.getBounds();
    dragging = { dx: cursor.x - b.x, dy: cursor.y - b.y, moved: false };
    lastDragAt = Date.now();
    petWin.setIgnoreMouseEvents(false);
  });

  if (dragWatchdogTimer) clearInterval(dragWatchdogTimer);
  dragWatchdogTimer = setInterval(() => {
    if (!dragging || !petWin || petWin.isDestroyed()) return;
    if (Date.now() - lastDragAt < 2000) return;
    const c = screen.getCursorScreenPoint();
    const b = petWin.getBounds();
    const inside = c.x >= b.x && c.x <= b.x + b.width && c.y >= b.y && c.y <= b.y + b.height;
    if (!inside) {
      const wasMoved = dragging.moved;
      dragging = null;
      if (wasMoved) {
        const canonicalRect = { x: b.x, y: b.y, ...PET_WIN_SIZE };
        const display = screen.getDisplayMatching(canonicalRect);
        const anchor = capturePetAnchor(canonicalRect, { id: display.id, ...display.workArea }, PET_WIN_SIZE);
        movePetWindow(anchor.x, anchor.y, { settleCrossDpi: true });
        runtime.cfg.pet = anchor;
        runtime.saveConfig();
      }
      petWin.setIgnoreMouseEvents(true, { forward: true });
      cursorSync?.forceSync();
      log('drag auto-ended (cursor left window)');
    }
  }, 500);

  ipcMain.on('pet:dragMove', () => {
    if (!petWin || petWin.isDestroyed() || !dragging) return;
    dragging.moved = true;
    lastDragAt = Date.now();
    const cursor = screen.getCursorScreenPoint();
    movePetWindow(cursor.x - dragging.dx, cursor.y - dragging.dy);
  });

  ipcMain.on('pet:dragEnd', () => {
    const wasMoved = Boolean(dragging?.moved);
    dragging = null;
    if (petWin && !petWin.isDestroyed()) {
      if (wasMoved) {
        const rawBounds = petWin.getBounds();
        const canonicalRect = { x: rawBounds.x, y: rawBounds.y, ...PET_WIN_SIZE };
        const display = screen.getDisplayMatching(canonicalRect);
        const anchor = capturePetAnchor(canonicalRect, { id: display.id, ...display.workArea }, PET_WIN_SIZE);
        movePetWindow(anchor.x, anchor.y, { settleCrossDpi: true });
        runtime.cfg.pet = anchor;
        runtime.saveConfig();
      }
      const cursor = screen.getCursorScreenPoint();
      const bounds = petWin.getBounds();
      const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width
        && cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height;
      if (!inside) petWin.setIgnoreMouseEvents(true, { forward: true });
    }
    cursorSync?.forceSync();
  });

  ipcMain.on('pet:setFocusable', (_e, on: boolean) => {
    if (!petWin || petWin.isDestroyed()) return;
    petWin.setFocusable(Boolean(on));
    if (on) petWin.focus();
    else petWin.blur();
    petWin.setSkipTaskbar(true);
  });

  ipcMain.on('pet:resetPosition', () => resetPetPosition('primary'));
  ipcMain.on('studio:handoff', (_e, payload: StudioHandoffDTO) => handoffToStudio(payload));
  ipcMain.on('studio:minimize', () => studioWin?.minimize());
  ipcMain.handle('studio:toggleMaximize', () => {
    if (!studioWin || studioWin.isDestroyed()) return false;
    if (studioWin.isMaximized()) studioWin.unmaximize();
    else studioWin.maximize();
    return studioWin.isMaximized();
  });
  ipcMain.handle('studio:isMaximized', () => Boolean(studioWin && !studioWin.isDestroyed() && studioWin.isMaximized()));

  ipcMain.on('chat:hide', () => studioWin?.hide());
  ipcMain.on('chat:show', () => showStudio());
  ipcMain.on('pet:click', () => showStudio());
  ipcMain.on('ui:setTheme', (_e, theme: unknown) => {
    if (theme !== 'light' && theme !== 'dark') return;
    currentTheme = theme;
    if (studioWin && !studioWin.isDestroyed()) {
      studioWin.setBackgroundColor(theme === 'dark' ? '#0f141c' : '#ffffff');
    }
    for (const win of [pillWin, captureWin, petWin, callWin]) {
      if (win && !win.isDestroyed()) win.webContents.send('ui:theme', theme);
    }
  });
  ipcMain.on('ui:toggleSleep', () => {
    sleeping = !sleeping;
    say(sleeping ? stateOf('sleep') : stateOf('idle'));
  });
  ipcMain.on('ui:quit', () => {
    quitting = true;
    app.quit();
  });

  // 实时语音字幕透传到 Studio 对话流与桌面手机弹窗，并同步写入短期上下文（实现语音 ↔ 文本记忆互通）
  ipcMain.on('voice:transcript', (_e, payload: { role?: 'user' | 'assistant'; text?: string; final?: boolean }) => {
    studioWin?.webContents.send('voice:transcript', payload);
    if ((payload?.role === 'user' || payload?.role === 'assistant') && typeof payload.text === 'string') {
      const normalized: DesktopCallTranscriptDTO = {
        role: payload.role,
        text: payload.text,
        final: Boolean(payload.final),
      };
      if (normalized.text.trim()) {
        lastCallSubtitle = normalized;
        if (callWin && !callWin.isDestroyed() && callWin.isVisible()) {
          callWin.webContents.send('voice:transcript', normalized);
        }
      }
      runtime.recordVoiceTranscript(normalized.role, normalized.text, normalized.final);
    }
  });

  ipcMain.on('pet:menu', () => {
    if (!petWin || petWin.isDestroyed()) return;
    const dnd = runtime.focus.snapshot().manualDnd;
    const isAnime = (runtime.cfg.skin ?? 'anime') === 'anime';
    const { all, primary } = listDisplayAreas();
    const rawBounds = petWin.getBounds();
    const currentDisplay = screen.getDisplayMatching({ x: rawBounds.x, y: rawBounds.y, ...PET_WIN_SIZE });
    const onSecondaryDisplay = all.length > 1 && currentDisplay.id !== primary.id;
    const menu = Menu.buildFromTemplate([
      { label: '打开刘看山工作室', click: showStudio },
      { label: '打开划词知乎快搜', click: () => handoffToStudio({ target: 'quicksearch', text: '' }) },
      { label: `极速记一句闪念 (${runtime.getQuickSearchSettings().captureHotkey})`, click: () => showQuickCaptureOverlay('', 'pet') },
      { label: voiceRunning ? '关掉实时语音' : '打开实时语音', click: () => runtime.toggleVoice() },
      { label: '喂新鲜北冰洋鳕鱼', click: () => runtime.feedPet('新鲜北冰洋鳕鱼') },
      { label: '轻戳一下刘看山', click: () => runtime.pokePet() },
      { type: 'separator' },
      { label: isAnime ? '切换为像素皮肤' : '切换为二次元立绘', click: () => runtime.setSkin(isAnime ? 'pixel' : 'anime') },
      { label: dnd ? '关闭勿扰静音' : '开启勿扰静音', click: () => runtime.setManualDnd(!dnd) },
      {
        label: runtime.getFocusSnapshot().contentProtection ? '关闭共享屏幕隐身' : '开启共享屏幕隐身',
        click: () => {
          const next = !runtime.getFocusSnapshot().contentProtection;
          try {
            petWin?.setContentProtection(next);
            runtime.setContentProtectionFlag(next);
          } catch {}
        },
      },
      {
        label: sleeping ? '让它醒' : '让它睡',
        click: () => {
          sleeping = !sleeping;
          say(sleeping ? stateOf('sleep') : stateOf('idle'));
        },
      },
      {
        label: onSecondaryDisplay ? '归位到当前屏右下角' : '归位到右下角',
        click: () => resetPetPosition('current-display'),
      },
      ...(onSecondaryDisplay
        ? [
            {
              label: '重置回主屏右下角',
              click: () => resetPetPosition('primary'),
            },
          ]
        : []),
      {
        label: '让刘看山打个招呼',
        click: () => runtime.triggerProactiveNudge({ manual: true }),
      },
      {
        label: '让刘看山打来语音',
        click: () => runtime.triggerProactiveCall({ manual: true, scene: 'auto' }),
      },
      {
        label: '在浏览器打开 Web 体验版',
        click: () => {
          if (webBridge) void shell.openExternal(webBridge.url);
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]);
    // 弹原生菜单前临时取消置顶，防菜单被盖住（04 坑 9）
    petMenuOpen = true;
    petWin.setAlwaysOnTop(false);
    menu.popup({
      window: petWin,
      callback: () => {
        petMenuOpen = false;
        if (petWin && !petWin.isDestroyed()) {
          petWin.setAlwaysOnTop(true);
        }
        cursorSync?.forceSync();
      },
    });
  });
}

const gotLock = Boolean(process.env.PET_SHOT) || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 允许后台弹出的独立来电窗口直接播放铃声，避免首次主动来电被 Chromium 自动播放策略静音
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.on('second-instance', () => showStudio());

  app.whenReady().then(async () => {
    // 自动放行渲染进程麦克风和屏幕捕获权限请求
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'display-capture' || permission === 'clipboard-read');
    });

    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });

    registerAllIpc();
    petWin = createPetWindow();
    pillWin = createPillWindow();
    selectionFrameWin = createSelectionFrameWindow();
    captureWin = createCaptureWindow();
    callWin = createCallWindow();
    studioWin = createStudioWindow();

    // 启动 Windows 全局划词监听（优先读取 UIA，必要时使用剪贴板兜底）
    const qsSettings = runtime.getQuickSearchSettings();
    selectionWatcher = createSelectionWatcher({
      dataDir: DATA,
      log,
      onSelection: (ev) => {
        const settings = runtime.getQuickSearchSettings();
        const focusSnap = runtime.focus.snapshot();
        const quietForSelection = focusSnap.manualDnd || focusSnap.state === 'dnd' || focusSnap.category === 'meeting';
        const check = shouldSuppressSelectionTrigger({
          settings,
          focusQuiet: quietForSelection,
          sourceApp: ev.exe,
          text: ev.text,
          lastText: lastAutoSelection?.text,
          lastAt: lastAutoSelection?.at,
        });
        if (check.suppress || !check.normalized) return;
        lastAutoSelection = { text: check.normalized.text, at: Date.now() };
        showSelectionPill({
          text: check.normalized.text,
          sourceApp: ev.exe,
          captureMethod: ev.method,
          ...(ev.rect ? { rect: ev.rect } : {}),
        });
      },
      onDismiss: () => {
        if (!pillWin || pillWin.isDestroyed() || !pillWin.isVisible() || menuPopupOpen) return;
        if (Date.now() - pillOpenedAt < 280) return;
        const c = screen.getCursorScreenPoint();
        const b = pillWin.getBounds();
        const inside = c.x >= b.x - 6 && c.x <= b.x + b.width + 6 && c.y >= b.y - 6 && c.y <= b.y + b.height + 6;
        if (!inside) hideSelectionPill();
      },
      onTyping: () => {
        const next = activityMirror.recordTyping(Date.now());
        applyMirroredActivity(next);
      },
      onWindowChange: ({ exe, title }) => {
        const now = Date.now();
        updateForegroundWindowHint(exe, title, now);
        const next = activityMirror.update({ ts: now, exe, title, idleSec: 0 });
        applyMirroredActivity(next);
      },
    });
    if (!process.env.PET_SHOT) {
      selectionWatcher.setAutoEnabled(qsSettings.enabled && qsSettings.autoFloatTrigger);
      selectionWatcher.start();
    }

    registerVoiceIpc({
      ipcMain,
      pool: runtime.pool,
      env: process.env,
      cfg: runtime.cfg,
      offlineDemo: OFFLINE_DEMO,
      log,
      buildVoiceContext: (briefId) => runtime.buildVoiceContext(briefId),
      sendSprite: (semantic) => say(stateOf(semantic)),
      onStateChange: (st) => {
        const wasRunning = voiceRunning;
        runtime.setVoiceState(st);
        voiceRunning = st === 'listening' || st === 'speaking' || st === 'connecting';

        if (st === 'connecting' || st === 'listening' || st === 'speaking') {
          if (st === 'listening' || st === 'speaking') {
            callStartedAt ??= Date.now();
          }
          if (!wasRunning && !desktopCallDismissedForSession) {
            if (desktopCallState?.phase === 'incoming') {
              showDesktopCallWindow(buildDesktopCallState(st, { bubble: desktopCallState.bubble }), false);
            } else {
              desktopCallSeq += 1;
              lastCallSubtitle = undefined;
              showDesktopCallWindow(buildDesktopCallState(st), true);
            }
          } else if (desktopCallState && !desktopCallDismissedForSession) {
            showDesktopCallWindow(buildDesktopCallState(st, { bubble: desktopCallState.bubble }), false);
          }
          petWin?.webContents.send('pet:callZoom', true);
          return;
        }

        if (st === 'error') {
          callStartedAt = undefined;
          if (desktopCallState && !desktopCallDismissedForSession && desktopCallState.phase !== 'incoming') {
            showDesktopCallWindow(
              buildDesktopCallState('error', {
                bubble: desktopCallState.bubble,
                detail: '实时语音连线中断，可重试或改用文字聊',
              }),
              false,
            );
          }
          if (desktopCallState?.phase !== 'incoming') {
            petWin?.webContents.send('pet:callZoom', false);
          }
          return;
        }

        if (st === 'idle') {
          callStartedAt = undefined;
          voiceMicMuted = false;
          lastCallSubtitle = undefined;
          desktopCallDismissedForSession = false;
          if (desktopCallState?.phase !== 'incoming') {
            petWin?.webContents.send('pet:callZoom', false);
            closeDesktopCallWindow(true);
            applyMirroredActivity(activityMirror.current(), true);
          }
        }
      },
    });

    if (!OFFLINE_DEMO) {
      try {
        webBridge = await startWebBridge({
          runtime,
          rendererDir: join(ROOT, 'dist', 'renderer'),
          spritesDir: join(ROOT, 'pet-sprites'),
          port: Number(process.env.PET_WEB_PORT || 3721),
          log,
        });
      } catch (e) {
        log(`web bridge start failed: ${e instanceof Error ? e.message : String(e)}`);
      }

      void runtime.reconnectMcpServers().then(({ connected, failed }) => {
        if (connected.length || failed.length) {
          log(`startup MCP auto-reconnect ok=[${connected.join(',')}] fail=[${failed.map((f) => f.name).join(',')}]`);
        }
      }).catch((e) => log(`startup MCP auto-reconnect failed: ${e instanceof Error ? e.message : String(e)}`));
    }

    // 启动桌面专注感知、活动动作镜像（打字/炒股/看视频）与主动陪伴节律调度
    scheduler = createScheduler({
      focus: runtime.focus,
      memory: runtime.sqlite,
      sampleDesktop,
      focusIntervalMs: 1500,
      onDesktopSample: (sample) => {
        const next = activityMirror.update({
          ts: sample.ts,
          exe: sample.exe,
          title: sample.title,
          idleSec: sample.idleSec,
          isFullscreen: sample.isFullscreen,
        });
        applyMirroredActivity(next);
      },
      onFocusStateChange: (state) => {
        if (state === 'dnd') hideSelectionPill();
        if (process.env.PET_STATE) return;
        if (sleeping || voiceRunning || Boolean(desktopCallState) || runtimeSpriteBusy) return;
        const mirrored = activityMirror.current();
        if (state === 'away') {
          if (mirrored !== 'watching') say(stateOf('sleep'));
        } else if (state === 'distracted') {
          if (mirrored === 'idle') say(stateOf('sleepy'));
        } else if (mirrored !== 'idle') {
          applyMirroredActivity(mirrored, true);
        } else if (state === 'dnd' || state === 'focus') {
          say(stateOf('focus'));
        } else {
          say(stateOf('idle'));
        }
        broadcastEvent('focus:changed');
      },
      onRemind: (text) => {
        say(stateOf('remind'));
        bubble(text, { respectQuiet: true });
      },
      onProactiveCheck: (idleSec) => {
        if (sleeping) return;
        const uiBusy = Boolean(studioWin && !studioWin.isDestroyed() && studioWin.isVisible() && studioWin.isFocused());
        runtime.triggerProactiveNudge({ manual: false, idleSec, uiBusy });
      },
      onDailyLifeTick: (idleSec) => {
        if (sleeping) return;
        const uiBusy = Boolean(studioWin && !studioWin.isDestroyed() && studioWin.isVisible() && studioWin.isFocused());
        void runtime.runDailyLifeTick({ idleSec, uiBusy });
      },
      onStockPulseTick: () => {
        if (sleeping) return;
        const uiBusy = Boolean(studioWin && !studioWin.isDestroyed() && studioWin.isVisible() && studioWin.isFocused());
        void runtime.checkStockCompanionPulse({ uiBusy });
      },
      log,
    });
    scheduler.start();

    screen.on('display-metrics-changed', reclampPetWindow);
    screen.on('display-added', reclampPetWindow);
    screen.on('display-removed', reclampPetWindow);

    const trayPath = join(ROOT, 'pet-sprites', 'base48.png');
    const trayImg = existsSync(trayPath) ? nativeImage.createFromPath(trayPath) : nativeImage.createEmpty();
    trayRef = new Tray(trayImg);
    trayRef.setToolTip('刘看山 · 知乎桌面伙伴');
    trayRef.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开工作室', click: showStudio },
        { label: `划词知乎快搜 (${runtime.getQuickSearchSettings().hotkey})`, click: () => void triggerHotkeySelectionMenu() },
        { label: `极速记一句闪念 (${runtime.getQuickSearchSettings().captureHotkey})`, click: () => showQuickCaptureOverlay('', 'tray') },
        { label: '喂北冰洋鳕鱼', click: () => runtime.feedPet('新鲜北冰洋鳕鱼') },
        { label: '重置桌宠位置', click: () => resetPetPosition('primary') },
        { label: '浏览器打开 Web 版', click: () => webBridge && void shell.openExternal(webBridge.url) },
        { type: 'separator' },
        {
          label: '退出',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
    trayRef.on('click', showStudio);

    if (!globalShortcut.register('Alt+Shift+Space', showStudio)) log('global shortcut Alt+Shift+Space failed');
    globalShortcut.register('Alt+Shift+V', () => runtime.toggleVoice());
    if (qsSettings.enabled) {
      registerQuickSearchHotkey(qsSettings.hotkey);
      registerCaptureHotkey(qsSettings.captureHotkey);
    }

    app.on('will-quit', () => {
      log(`app will-quit quitting=${quitting}`);
      quitting = true;
      globalShortcut.unregisterAll();
      screen.removeListener('display-metrics-changed', reclampPetWindow);
      screen.removeListener('display-added', reclampPetWindow);
      screen.removeListener('display-removed', reclampPetWindow);
      cancelPetSettleTimer();
      if (cursorTimer) clearInterval(cursorTimer);
      cursorTimer = null;
      if (dragWatchdogTimer) clearInterval(dragWatchdogTimer);
      dragWatchdogTimer = null;
      if (pillHideTimer) clearTimeout(pillHideTimer);
      pillHideTimer = null;
      if (desktopCallHideTimer) clearTimeout(desktopCallHideTimer);
      desktopCallHideTimer = null;
      if (frameHideTimer) clearTimeout(frameHideTimer);
      frameHideTimer = null;
      selectionWatcher?.stop();
      scheduler?.stop();
      void webBridge?.close();
      for (const h of extraMcpHandles) void h.close().catch(() => {});
      void runtime.close();
    });

    if (!OFFLINE_DEMO && process.env.PET_MCP_DEMO) {
      connectStdio('demo', process.execPath, [join(ROOT, 'scripts', 'mcp-demo.mjs')], {
        ELECTRON_RUN_AS_NODE: '1',
      })
        .then(async (h) => {
          extraMcpHandles.push(h);
          const r = await registerMcpTools(runtime.pool, h);
          log(`mcp demo connected: ${r.registered.join(',')}`);
        })
        .catch((e) => log(`mcp demo failed: ${e instanceof Error ? e.message : String(e)}`));
    }

    log(`llm ${runtime.llmInfo.apiKey ? `real model=${runtime.llmInfo.model} key=${runtime.llmInfo.source}` : OFFLINE_DEMO ? 'offline-demo (pure local)' : 'fake (no ARK key)'}`);
    log('app ready');

    if ((!app.isPackaged || OFFLINE_DEMO) && !process.env.PET_NO_STUDIO) {
      setTimeout(() => {
        showStudio();
        if (OFFLINE_DEMO) {
          bubble('刘看山离线演示版就位啦！双击我可以互动，工作室里所有功能都已预置演示数据。', {
            respectQuiet: false,
          });
        }
      }, 600);
    }

    // 调试验收通道
    if (process.env.PET_VOICE_TEST) {
      setTimeout(() => runtime.toggleVoice(), 800);
    }
    if (process.env.PET_CALL_TEST) {
      setTimeout(() => runtime.triggerProactiveCall({ manual: true, scene: (process.env.PET_CALL_TEST === '1' ? 'auto' : process.env.PET_CALL_TEST) as 'auto' | ProactiveCallScene }), 900);
    }
    if (process.env.PET_STATE) {
      setTimeout(() => say(process.env.PET_STATE!), 500);
    }
    if (process.env.PET_SHOT) {
      const shotPath = process.env.PET_SHOT;
      setTimeout(async () => {
        const target =
          process.env.PET_SHOT_TARGET === 'studio'
            ? studioWin!
            : process.env.PET_SHOT_TARGET === 'call'
              ? callWin!
              : petWin!;
        const img = await target.capturePage();
        writeFileSync(shotPath, img.toPNG());
        log(`shot saved ${shotPath}`);
        quitting = true;
        app.quit();
      }, 2800);
    }
    if (process.env.PET_ASK) {
      const ask = process.env.PET_ASK;
      setTimeout(async () => {
        const r = await runtime.submitTurn({ source: 'text', text: ask });
        log(`ASK<${ask}> REPLY<${r.reply}> TOOLS<${r.toolCalls.map((t) => t.name).join(',')}>`);
        quitting = true;
        app.quit();
      }, 900);
    }
  });

  app.on('window-all-closed', () => {});
}
