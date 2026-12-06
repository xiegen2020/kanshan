import { useEffect, type RefObject } from 'react';
import { ONCE_STATES } from '../../core/sprite/mapping';
import manifest from '../../../pet-sprites/manifest.json';
import { assetUrl } from '../lib/api';

const onceStates = new Set(ONCE_STATES);
const PIXEL_ALIAS: Record<string, string> = {
  trading: 'searching',
  watching: 'reading',
};
export const pixelState = (name: string) => {
  const target = PIXEL_ALIAS[name] ?? name;
  return manifest.states.find((state) => state.name === target) ?? manifest.states[0];
};

export function PixelSprite({
  state,
  base,
  canvasRef,
}: {
  state: string;
  base: string;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}) {
  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const sheet = new Image();
    const { grid } = manifest;
    let request = 0;
    let start: number | undefined;
    let lastFrame = -1;
    let lastState = '';
    let activeState = state;
    let nextBlink = 4000 + Math.random() * 3000;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function paint(now: number) {
      start ??= now;
      let spec = pixelState(activeState);
      let elapsed = now - start;
      if (onceStates.has(activeState) && elapsed >= spec.frames * spec.fps * 1000) {
        activeState = base;
        start = now;
        elapsed = 0;
        nextBlink = 4000 + Math.random() * 3000;
      } else if (activeState === 'idle' && elapsed >= nextBlink) {
        activeState = 'blink';
        start = now;
        elapsed = 0;
      }
      spec = pixelState(activeState);
      const index = reducedMotion ? 0 : Math.floor(elapsed / Math.max(40, spec.fps * 1000)) % spec.frames;
      if (ctx && (activeState !== lastState || index !== lastFrame)) {
        lastFrame = index;
        lastState = activeState;
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, grid, grid);
        ctx.drawImage(sheet, index * grid, spec.row * grid, grid, grid, 0, 0, grid, grid);
      }
      if (!reducedMotion) request = requestAnimationFrame(paint);
    }

    sheet.onload = () => { request = requestAnimationFrame(paint); };
    sheet.src = assetUrl('spritesheet.png');
    return () => {
      sheet.onload = null;
      cancelAnimationFrame(request);
    };
  }, [state, base, canvasRef]);

  return <canvas ref={canvasRef} className="pet-pixel" width={48} height={48} role="img" aria-label="像素刘看山" />;
}

