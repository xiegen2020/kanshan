import { describe, it, expect, vi } from 'vitest';
import {
  capturePetAnchor,
  createCursorSync,
  resolveDesktopCallPosition,
  resolvePetPosition,
  type CursorSignal,
  type DisplayArea,
} from '../../../src/core/pet/placement.js';
import {
  buildAlphaGridFromRgba,
  normalizeDroppedText,
  testAlphaGrid,
} from '../../../src/renderer/pet/alphaMask.js';

const PRIMARY: DisplayArea = { id: 1, x: 0, y: 0, width: 1920, height: 1040 };
const SECONDARY: DisplayArea = { id: 2, x: 1920, y: 0, width: 2560, height: 1400 };
const WIN_SIZE = { width: 280, height: 312 };

describe('pet placement & multi-monitor anchor', () => {
  it('captures relative anchor and restores across resolution scaling on same display', () => {
    const anchor = capturePetAnchor({ x: 1920 + 2280, y: 1088, ...WIN_SIZE }, SECONDARY);
    expect(anchor.displayId).toBe(2);
    expect(anchor.relX).toBeCloseTo(1, 3);
    expect(anchor.relY).toBeCloseTo(1, 3);

    const resizedSecondary: DisplayArea = { id: 2, x: 1920, y: 0, width: 1600, height: 900 };
    const restored = resolvePetPosition(anchor, WIN_SIZE, [PRIMARY, resizedSecondary], PRIMARY);
    expect(restored).toEqual({ x: 1920 + 1600 - WIN_SIZE.width, y: 900 - WIN_SIZE.height });
  });

  it('falls back to primary bottom-right corner when saved monitor is unplugged', () => {
    const anchor = capturePetAnchor({ x: 3000, y: 500, ...WIN_SIZE }, SECONDARY);
    const restored = resolvePetPosition(anchor, WIN_SIZE, [PRIMARY], PRIMARY);
    expect(restored).toEqual({
      x: PRIMARY.width - WIN_SIZE.width - 20,
      y: PRIMARY.height - WIN_SIZE.height - 20,
    });
  });

  it('still honors legacy x/y anchor when inside a connected display', () => {
    const restored = resolvePetPosition({ x: 120, y: 140 }, WIN_SIZE, [PRIMARY], PRIMARY);
    expect(restored).toEqual({ x: 120, y: 140 });
  });

  it('treats default {-1, -1} unplaced sentinel as primary bottom-right corner', () => {
    const restored = resolvePetPosition({ x: -1, y: -1 }, WIN_SIZE, [PRIMARY], PRIMARY);
    expect(restored).toEqual({
      x: PRIMARY.width - WIN_SIZE.width - 20,
      y: PRIMARY.height - WIN_SIZE.height - 20,
    });
  });

  it('preserves negative-coordinate secondary displays even when displayId changes', () => {
    const topLeftSecondary: DisplayArea = { id: 9, x: -1920, y: -1070, width: 1920, height: 1032 };
    const anchor = capturePetAnchor({ x: -300, y: -370, ...WIN_SIZE }, topLeftSecondary, WIN_SIZE);
    expect(anchor.x).toBe(-300);
    expect(anchor.y).toBe(-370);

    // Same display after Windows reassigns displayId on wake/reconnect
    const reassignedSecondary: DisplayArea = { ...topLeftSecondary, id: 99 };
    const restored = resolvePetPosition(anchor, WIN_SIZE, [PRIMARY, reassignedSecondary], PRIMARY);
    expect(restored).toEqual({ x: -300, y: -370 });

    // Unplugged secondary monitor falls back cleanly to primary bottom-right
    const unplugged = resolvePetPosition(anchor, WIN_SIZE, [PRIMARY], PRIMARY);
    expect(unplugged).toEqual({
      x: PRIMARY.width - WIN_SIZE.width - 20,
      y: PRIMARY.height - WIN_SIZE.height - 20,
    });
  });

  it('uses canonical window size when capturing anchor from DPI-drifted bounds', () => {
    const driftedBounds = { x: 1620, y: 708, width: 312, height: 344 };
    const anchor = capturePetAnchor(driftedBounds, PRIMARY, WIN_SIZE);
    expect(anchor.x).toBe(1620);
    expect(anchor.y).toBe(708);
    expect(anchor.relX).toBeCloseTo((1620 - PRIMARY.x) / (PRIMARY.width - WIN_SIZE.width), 5);
    expect(anchor.relY).toBeCloseTo((708 - PRIMARY.y) / (PRIMARY.height - WIN_SIZE.height), 5);
  });

  it('positions desktop phone call window beside right-anchored pet and clamps within work area', () => {
    const callSize = { width: 348, height: 616 };
    const rightPet = { x: 1620, y: 708, width: 280, height: 312 };
    const besideRight = resolveDesktopCallPosition(callSize, PRIMARY, rightPet);
    expect(besideRight).toEqual({ x: 1620 - 348 - 12, y: 708 + 312 - 616 });

    const leftPet = { x: 40, y: 700, width: 280, height: 312 };
    const fallbackRightCorner = resolveDesktopCallPosition(callSize, PRIMARY, leftPet);
    expect(fallbackRightCorner).toEqual({ x: 1920 - 348 - 20, y: 1040 - 616 - 20 });

    const tinyArea: DisplayArea = { id: 3, x: 0, y: 0, width: 640, height: 640 };
    const clamped = resolveDesktopCallPosition(callSize, tinyArea, { x: 350, y: 320, width: 280, height: 312 });
    expect(clamped.x).toBeGreaterThanOrEqual(tinyArea.x);
    expect(clamped.x + callSize.width).toBeLessThanOrEqual(tinyArea.width);
    expect(clamped.y).toBeGreaterThanOrEqual(tinyArea.y);
    expect(clamped.y + callSize.height).toBeLessThanOrEqual(tinyArea.height);
  });
});

describe('createCursorSync', () => {
  it('emits on enter, move, keep-alive heartbeat, leave, and suppresses while suspended', () => {
    let now = 1000;
    let cursor = { x: 10, y: 10 };
    let suspended = false;
    const signals: CursorSignal[] = [];

    const sync = createCursorSync({
      getCursor: () => cursor,
      getBounds: () => ({ x: 100, y: 100, width: 280, height: 312 }),
      isSuspended: () => suspended,
      emit: (s) => signals.push(s),
      now: () => now,
      keepAliveMs: 400,
    });

    // Outside initially: no noise
    sync.poll();
    expect(signals).toHaveLength(0);

    // Enters window
    cursor = { x: 150, y: 200 };
    sync.poll();
    expect(signals).toEqual([{ inside: true, localX: 50, localY: 100 }]);

    // Stationary before keepAliveMs: no duplicate emit
    now += 200;
    sync.poll();
    expect(signals).toHaveLength(1);

    // Stationary past keepAliveMs: emits heartbeat
    now += 250;
    sync.poll();
    expect(signals).toHaveLength(2);
    expect(signals[1]).toEqual({ inside: true, localX: 50, localY: 100 });

    // Suspended (e.g. dragging): emits leave once and pauses
    suspended = true;
    sync.poll();
    sync.poll();
    expect(signals).toHaveLength(3);
    expect(signals[2]).toEqual({ inside: false });

    // Resumed + forceSync pushes immediately with forceSync flag
    suspended = false;
    sync.forceSync();
    expect(signals[3]).toEqual({ inside: true, localX: 50, localY: 100, forceSync: true });
  });
});

describe('alpha hit grid & dropped text preview', () => {
  it('marks opaque pixels and dilates nearby radius while keeping distant transparent corners clickable-through', () => {
    const dim = 16;
    const rgba = new Uint8ClampedArray(dim * dim * 4);
    // Single opaque pixel at center (8, 8)
    const idx = (8 * dim + 8) * 4;
    rgba[idx + 3] = 255;

    const grid = buildAlphaGridFromRgba(rgba, dim, dim, 28, 2);
    expect(testAlphaGrid(grid, 8 / dim, 8 / dim)).toBe(true);
    expect(testAlphaGrid(grid, 9 / dim, 9 / dim)).toBe(true); // within radius 2
    expect(testAlphaGrid(grid, 0.05, 0.05)).toBe(false); // transparent top-left corner
  });

  it('normalizes whitespace and truncates dropped text over 2000 chars', () => {
    expect(normalizeDroppedText('   \n\t  ')).toBeNull();
    const ok = normalizeDroppedText('第一行  \r\n\r\n\r\n第二行');
    expect(ok).toEqual({ text: '第一行\n\n第二行', originalChars: 8, truncated: false });

    const long = normalizeDroppedText('知'.repeat(2100));
    expect(long?.truncated).toBe(true);
    expect(long?.originalChars).toBe(2100);
    expect(Array.from(long?.text ?? '').length).toBe(2000);
  });
});
