/**
 * 基于透明通道的桌宠命中网格：
 * 把角色图片采样为紧凑的二维占位图并适度外扩，确保透明背景穿透、角色实体（含耳朵与尾巴边缘）稳定响应点击与拖拽。
 */

export interface AlphaHitGrid {
  cols: number;
  rows: number;
  cells: Uint8Array;
}

const DEFAULT_GRID_DIM = 64;
const DEFAULT_ALPHA_THRESHOLD = 28;
const DEFAULT_DILATE_RADIUS = 2;

const gridCache = new Map<string, AlphaHitGrid>();

/** 纯函数：从 RGBA 像素数组生成带边缘膨胀的命中网格（可在 Node/Vitest 直接单测） */
export function buildAlphaGridFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  cols: number,
  rows: number,
  alphaThreshold = DEFAULT_ALPHA_THRESHOLD,
  dilateRadius = DEFAULT_DILATE_RADIUS,
): AlphaHitGrid {
  const raw = new Uint8Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) {
    raw[i] = rgba[i * 4 + 3] >= alphaThreshold ? 1 : 0;
  }
  if (dilateRadius <= 0) {
    return { cols, rows, cells: raw };
  }

  const expanded = new Uint8Array(cols * rows);
  const r2 = dilateRadius * dilateRadius;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!raw[y * cols + x]) continue;
      const yMin = Math.max(0, y - dilateRadius);
      const yMax = Math.min(rows - 1, y + dilateRadius);
      const xMin = Math.max(0, x - dilateRadius);
      const xMax = Math.min(cols - 1, x + dilateRadius);
      for (let ny = yMin; ny <= yMax; ny++) {
        const dy = ny - y;
        for (let nx = xMin; nx <= xMax; nx++) {
          const dx = nx - x;
          if (dx * dx + dy * dy <= r2) {
            expanded[ny * cols + nx] = 1;
          }
        }
      }
    }
  }
  return { cols, rows, cells: expanded };
}

/** 归一化坐标 (0..1, 0..1) 命中测试 */
export function testAlphaGrid(grid: AlphaHitGrid, normX: number, normY: number): boolean {
  if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return false;
  const x = Math.min(grid.cols - 1, Math.max(0, Math.floor(normX * grid.cols)));
  const y = Math.min(grid.rows - 1, Math.max(0, Math.floor(normY * grid.rows)));
  return grid.cells[y * grid.cols + x] === 1;
}

/** 浏览器端从已加载的立绘图像采样并缓存命中网格 */
export function getOrBuildImageAlphaGrid(img: HTMLImageElement | null, cacheKey: string): AlphaHitGrid | null {
  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  const cached = gridCache.get(cacheKey);
  if (cached) return cached;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = DEFAULT_GRID_DIM;
    canvas.height = DEFAULT_GRID_DIM;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, DEFAULT_GRID_DIM, DEFAULT_GRID_DIM);
    ctx.drawImage(img, 0, 0, DEFAULT_GRID_DIM, DEFAULT_GRID_DIM);
    const data = ctx.getImageData(0, 0, DEFAULT_GRID_DIM, DEFAULT_GRID_DIM).data;
    const grid = buildAlphaGridFromRgba(data, DEFAULT_GRID_DIM, DEFAULT_GRID_DIM);
    gridCache.set(cacheKey, grid);
    return grid;
  } catch {
    return null;
  }
}

/** 像素皮肤画布直接读渲染像素通道（48×48），支持当前帧透明穿透 */
export function hitTestCanvasPixel(
  canvas: HTMLCanvasElement | null,
  clientX: number,
  clientY: number,
  radiusPx = 3,
): boolean {
  if (!canvas) return false;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;
  const cx = Math.floor(((clientX - rect.left) / rect.width) * canvas.width);
  const cy = Math.floor(((clientY - rect.top) / rect.height) * canvas.height);
  const x0 = Math.max(0, cx - radiusPx);
  const y0 = Math.max(0, cy - radiusPx);
  const w = Math.min(canvas.width - x0, radiusPx * 2 + 1);
  const h = Math.min(canvas.height - y0, radiusPx * 2 + 1);
  if (w <= 0 || h <= 0) return false;

  try {
    const pixels = ctx.getImageData(x0, y0, w, h).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] >= DEFAULT_ALPHA_THRESHOLD) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export interface DroppedTextPreview {
  text: string;
  originalChars: number;
  truncated: boolean;
}

const MAX_DROPPED_TEXT_CHARS = 2000;

/** 清洗拖到桌宠身上的纯文本，限制长度并保留段落换行 */
export function normalizeDroppedText(raw: string): DroppedTextPreview | null {
  const cleaned = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) return null;
  const chars = Array.from(cleaned);
  if (chars.length <= MAX_DROPPED_TEXT_CHARS) {
    return { text: cleaned, originalChars: chars.length, truncated: false };
  }
  return {
    text: chars.slice(0, MAX_DROPPED_TEXT_CHARS).join(''),
    originalChars: chars.length,
    truncated: true,
  };
}
