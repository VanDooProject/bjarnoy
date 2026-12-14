import { describe, expect, it } from 'vitest';
import introSmokeSource from './beats/IntroSmoke.vue?raw';
import { SMOKE_FOG_TILE, SMOKE_MAX_PX_PER_UNIT, smokeCanvasSize, textureShift, translationOf } from './smokeCanvas';

const TEXTURE = { color: '#806c5e', opacity: 0.75, offset: [60, 210] as [number, number] };

describe('smoke canvas', () => {
  // A loop whose end frame differs from its start frame makes the smoke jump at every restart.
  it('rises exactly one texture tile per loop, so the loop end matches its start', () => {
    const m = introSmokeSource.match(/@keyframes intro-smoke-rise \{[^}]*\}[^}]*translate\(0, (-?\d+)px\)/);
    expect(m).not.toBeNull();
    expect(Math.abs(Number(m![1]))).toBe(SMOKE_FOG_TILE);
    expect(textureShift(TEXTURE, SMOKE_FOG_TILE, 0)).toEqual(textureShift(TEXTURE, 0, 0));
  });

  it('moves the texture with the rise (up) and the lean (sideways), from its tile offset', () => {
    expect(textureShift(TEXTURE, 0, 0)).toEqual([60, 210]);
    expect(textureShift(TEXTURE, 10, 0)).toEqual([60, 200]);
    expect(textureShift(TEXTURE, 0, -110)).toEqual([462, 210]);
  });

  it('draws at half the screen resolution, never finer than the texture itself', () => {
    const box = { x: 0, y: 0, width: 800, height: 1000 };
    expect(smokeCanvasSize(box, 0.5)).toEqual({ width: 200, height: 250, pxPerUnit: 0.25 });
    expect(smokeCanvasSize(box, 4)).toEqual({ width: 800 * SMOKE_MAX_PX_PER_UNIT, height: 1000 * SMOKE_MAX_PX_PER_UNIT, pxPerUnit: SMOKE_MAX_PX_PER_UNIT });
    expect(smokeCanvasSize(box, 0)).toMatchObject({ width: 1, height: 1 });
  });

  it('reads the translation of a computed transform', () => {
    expect(translationOf('none')).toEqual([0, 0]);
    expect(translationOf('matrix(1, 0, 0, 1, -12.5, 40)')).toEqual([-12.5, 40]);
    expect(translationOf('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, -4, 0, 1)')).toEqual([3, -4]);
  });
});
