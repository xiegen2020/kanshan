/**
 * 桌宠窗口定位、多屏相对坐标锚定与主进程光标同步兜底（纯函数，无 Electron 依赖）。
 */

export interface ScreenBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayArea extends ScreenBox {
  id: number;
}

export interface PetAnchor {
  x: number;
  y: number;
  displayId?: number;
  /** 窗口左上角在目标显示器可移动范围内的归一化位置 [0, 1] */
  relX?: number;
  relY?: number;
}

export interface WindowSize {
  width: number;
  height: number;
}

export interface CursorSignal {
  inside: boolean;
  localX?: number;
  localY?: number;
  forceSync?: boolean;
}

const DEFAULT_MARGIN = 20;
const STATIONARY_KEEPALIVE_MS = 450;

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, val));
}

export function clampWindowToArea(
  pos: { x: number; y: number },
  size: WindowSize,
  area: ScreenBox,
): { x: number; y: number } {
  return {
    x: Math.round(clamp(pos.x, area.x, area.x + area.width - size.width)),
    y: Math.round(clamp(pos.y, area.y, area.y + area.height - size.height)),
  };
}

export function defaultCornerPosition(size: WindowSize, primary: ScreenBox): { x: number; y: number } {
  return clampWindowToArea(
    {
      x: primary.x + primary.width - size.width - DEFAULT_MARGIN,
      y: primary.y + primary.height - size.height - DEFAULT_MARGIN,
    },
    size,
    primary,
  );
}

/**
 * 桌面来电手机弹窗定位：
 * - 若桌宠停靠在屏幕右半边且左侧有足够空间，则紧贴桌宠左侧弹出（不遮挡桌宠放大动画）；
 * - 否则稳妥贴靠工作区右下角；所有坐标严格限制在当前显示器工作区内。
 */
export function resolveDesktopCallPosition(
  size: WindowSize,
  area: ScreenBox,
  petBounds?: ScreenBox | null,
): { x: number; y: number } {
  const margin = 20;
  const gap = 12;
  const defaultX = area.x + area.width - size.width - margin;
  const defaultY = area.y + area.height - size.height - margin;

  if (petBounds) {
    const petCenterX = petBounds.x + petBounds.width / 2;
    const areaMidX = area.x + area.width / 2;
    if (petCenterX >= areaMidX) {
      const leftOfPet = petBounds.x - size.width - gap;
      if (leftOfPet >= area.x + margin) {
        const alignedY = petBounds.y + petBounds.height - size.height;
        return clampWindowToArea({ x: leftOfPet, y: alignedY }, size, area);
      }
    }
  }

  return clampWindowToArea({ x: defaultX, y: defaultY }, size, area);
}

/** 把当前窗口矩形编码成支持多屏与 DPI 缩放变化的相对锚点（同时兼容旧版绝对坐标） */
export function capturePetAnchor(
  bounds: ScreenBox,
  display: DisplayArea,
  canonicalSize?: WindowSize,
): PetAnchor {
  const size = canonicalSize ?? { width: bounds.width, height: bounds.height };
  const clamped = clampWindowToArea(bounds, size, display);
  const spanX = display.width - size.width;
  const spanY = display.height - size.height;
  return {
    x: clamped.x,
    y: clamped.y,
    displayId: display.id,
    relX: spanX > 0 ? clamp((clamped.x - display.x) / spanX, 0, 1) : 0,
    relY: spanY > 0 ? clamp((clamped.y - display.y) / spanY, 0, 1) : 0,
  };
}

function areaContainsCenter(bounds: ScreenBox, area: ScreenBox): boolean {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  return cx >= area.x && cx <= area.x + area.width && cy >= area.y && cy <= area.y + area.height;
}

function isUnplacedSentinel(anchor: PetAnchor): boolean {
  return (
    anchor.x === -1
    && anchor.y === -1
    && anchor.displayId === undefined
    && anchor.relX === undefined
    && anchor.relY === undefined
  );
}

/** 启动或显示器拓扑变更时还原桌宠坐标：优先还原对应屏幕相对位置，屏幕拔出则回到主屏右下角 */
export function resolvePetPosition(
  anchor: PetAnchor | undefined,
  size: WindowSize,
  displays: readonly DisplayArea[],
  primary: DisplayArea,
): { x: number; y: number } {
  if (!anchor || isUnplacedSentinel(anchor)) return defaultCornerPosition(size, primary);

  if (
    typeof anchor.displayId === 'number' &&
    typeof anchor.relX === 'number' &&
    typeof anchor.relY === 'number' &&
    Number.isFinite(anchor.relX) &&
    Number.isFinite(anchor.relY)
  ) {
    const matched = displays.find((d) => d.id === anchor.displayId);
    if (matched) {
      const spanX = Math.max(0, matched.width - size.width);
      const spanY = Math.max(0, matched.height - size.height);
      return clampWindowToArea(
        {
          x: matched.x + clamp(anchor.relX, 0, 1) * spanX,
          y: matched.y + clamp(anchor.relY, 0, 1) * spanY,
        },
        size,
        matched,
      );
    }
  }

  if (Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) {
    const rect: ScreenBox = { x: anchor.x, y: anchor.y, width: size.width, height: size.height };
    const host = displays.find((d) => areaContainsCenter(rect, d));
    if (host) return clampWindowToArea(rect, size, host);
  }

  return defaultCornerPosition(size, primary);
}

export interface CursorSyncDeps {
  getCursor: () => { x: number; y: number };
  getBounds: () => ScreenBox | null;
  isSuspended: () => boolean;
  emit: (signal: CursorSignal) => void;
  now?: () => number;
  keepAliveMs?: number;
}

export interface CursorSyncHandle {
  poll(): void;
  forceSync(): void;
}

/**
 * 透明窗口点击穿透的光标轮询兜底：
 * Windows 上全屏切换/失焦/原生弹窗后 Electron 的 forward mousemove 可能短暂失灵。
 * 主进程低开销读取屏幕光标并在窗口范围内定向推送局部坐标，静止停留时按心跳续传。
 */
export function createCursorSync(deps: CursorSyncDeps): CursorSyncHandle {
  const now = deps.now ?? Date.now;
  const keepAliveMs = deps.keepAliveMs ?? STATIONARY_KEEPALIVE_MS;

  let wasInside = false;
  let lastLocalX = Number.NaN;
  let lastLocalY = Number.NaN;
  let lastEmitAt = 0;

  function step(forceSync: boolean): void {
    const bounds = deps.getBounds();
    if (!bounds || deps.isSuspended()) {
      if (wasInside || forceSync) {
        deps.emit(forceSync ? { inside: false, forceSync: true } : { inside: false });
      }
      wasInside = false;
      lastLocalX = Number.NaN;
      lastLocalY = Number.NaN;
      return;
    }

    const pt = deps.getCursor();
    const localX = Math.round(pt.x - bounds.x);
    const localY = Math.round(pt.y - bounds.y);
    const inside = localX >= 0 && localY >= 0 && localX < bounds.width && localY < bounds.height;

    if (inside) {
      const ts = now();
      const moved = localX !== lastLocalX || localY !== lastLocalY;
      if (forceSync || !wasInside || moved || ts - lastEmitAt >= keepAliveMs) {
        deps.emit(
          forceSync
            ? { inside: true, localX, localY, forceSync: true }
            : { inside: true, localX, localY },
        );
        lastEmitAt = ts;
      }
      wasInside = true;
      lastLocalX = localX;
      lastLocalY = localY;
      return;
    }

    if (wasInside || forceSync) {
      deps.emit(forceSync ? { inside: false, forceSync: true } : { inside: false });
    }
    wasInside = false;
    lastLocalX = Number.NaN;
    lastLocalY = Number.NaN;
  }

  return {
    poll: () => step(false),
    forceSync: () => step(true),
  };
}
