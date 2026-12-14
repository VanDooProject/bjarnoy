import { describe, expect, it } from 'vitest';
import { easeAlpha, SNAP_ALPHA } from './alphaEase';

/** Steps the fade until it stops changing; returns the ticks that changed it (each one a redraw) and the final alpha. */
function run(from: number, to: number, deltaMs: number, timeConstantMs: number) {
  let alpha = from;
  let changes = 0;
  for (let i = 0; i < 100_000; i++) {
    const next = easeAlpha(alpha, to, deltaMs, timeConstantMs);
    if (next === alpha) break;
    alpha = next;
    changes++;
  }
  return { alpha, changes };
}

describe('easeAlpha', () => {
  it('lands exactly on the target and then stops changing (a ring left open stops redrawing the map)', () => {
    expect(run(1, 0, 1000 / 60, 58)).toEqual({ alpha: 0, changes: expect.any(Number) });
    expect(run(1, 0, 1000 / 60, 58).changes).toBeLessThan(30);
    expect(run(0, 1, 1000 / 60, 250)).toEqual({ alpha: 1, changes: expect.any(Number) });
  });

  it('a paced loop (a frame a second) reaches the target in a few ticks rather than dozens', () => {
    expect(run(1, 0, 1000, 58)).toEqual({ alpha: 0, changes: 1 });
  });

  it('eases the same per frame at 60 fps as the 0.25-per-frame step it replaced', () => {
    expect(easeAlpha(1, 0, 1000 / 60, 58)).toBeCloseTo(0.75, 2);
  });

  it('only snaps where the jump is below one 8-bit alpha step', () => {
    expect(SNAP_ALPHA).toBeLessThan(1 / 255);
    expect(easeAlpha(0.0025, 0, 1000 / 60, 58)).toBe(0);
    expect(easeAlpha(0.01, 0, 1000 / 60, 58)).toBeGreaterThan(0);
  });

  it('holds still at the target', () => {
    expect(easeAlpha(0, 0, 16, 58)).toBe(0);
    expect(easeAlpha(1, 1, 16, 58)).toBe(1);
  });
});
