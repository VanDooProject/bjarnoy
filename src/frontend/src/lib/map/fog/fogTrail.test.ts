import { describe, expect, it } from 'vitest';
import { maskBounds } from './fogMaskLayout';
import { hexInWindow, nextTrailCrossingMs, type TrailLeg } from './fogTrail';

const T0 = Date.parse('2030-01-01T00:00:00Z');
const HOUR = 3_600_000;
/** A window around the origin: texels 0..64 in both directions (q 0..63 along r = 0). */
const WINDOW = maskBounds(0, 0, 64, 128);

/** A walk along r = 0 from q = `from`, one hex an hour, every edge crossed half an hour before the next centre. */
function walk(from: number, hexes: number, startedMs = T0): TrailLeg {
  const path = Array.from({ length: hexes }, (_, i) => ({ q: from + i, r: 0 }));
  const centres = path.map((_, i) => i);
  return {
    path,
    cumulativeHours: centres,
    edgeHours: centres.map((h) => (h === 0 ? 0 : h - 0.5)),
    departedAt: new Date(startedMs).toISOString(),
    arrivesAt: new Date(startedMs + (hexes - 1) * HOUR).toISOString(),
  };
}

describe('hexInWindow', () => {
  it('is a half-open texel box', () => {
    expect(hexInWindow(WINDOW, { q: 0, r: 0 })).toBe(true);
    expect(hexInWindow(WINDOW, { q: 63, r: 0 })).toBe(true);
    expect(hexInWindow(WINDOW, { q: 64, r: 0 })).toBe(false);
    expect(hexInWindow(WINDOW, { q: -1, r: 0 })).toBe(false);
  });
});

describe('nextTrailCrossingMs', () => {
  it('is the instant the army crosses into the next hex', () => {
    const leg = walk(10, 6);
    expect(nextTrailCrossingMs([leg], WINDOW, T0)).toBe(T0 + 0.5 * HOUR);
    expect(nextTrailCrossingMs([leg], WINDOW, T0 + 0.5 * HOUR)).toBe(T0 + 1.5 * HOUR);
    expect(nextTrailCrossingMs([leg], WINDOW, T0 + 2 * HOUR)).toBe(T0 + 2.5 * HOUR);
  });

  it('is null once the army has arrived', () => {
    expect(nextTrailCrossingMs([walk(10, 4)], WINDOW, T0 + 4 * HOUR)).toBeNull();
  });

  it('takes the earliest crossing of several armies', () => {
    const early = walk(10, 6, T0);
    const late = walk(20, 6, T0 + 0.25 * HOUR);
    expect(nextTrailCrossingMs([late, early], WINDOW, T0)).toBe(T0 + 0.5 * HOUR);
    expect(nextTrailCrossingMs([late, early], WINDOW, T0 + 0.5 * HOUR)).toBe(T0 + 0.75 * HOUR);
  });

  it('skips the hexes outside the window and finds the first one inside', () => {
    // Hexes 60..69: the window ends at q = 63, so after the fourth hex nothing is inside any more.
    const leg = walk(60, 10);
    expect(nextTrailCrossingMs([leg], WINDOW, T0 + 3 * HOUR)).toBeNull();
    const entering = walk(-3, 10);
    expect(nextTrailCrossingMs([entering], WINDOW, T0)).toBe(T0 + 2.5 * HOUR);
  });

  it('is null without a loaded window or without armies', () => {
    expect(nextTrailCrossingMs([walk(10, 6)], null, T0)).toBeNull();
    expect(nextTrailCrossingMs([], WINDOW, T0)).toBeNull();
  });

  it('falls back to an even schedule for a movement without hours', () => {
    const leg: TrailLeg = { path: [{ q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }], departedAt: new Date(T0).toISOString(), arrivesAt: new Date(T0 + 2 * HOUR).toISOString() };
    expect(nextTrailCrossingMs([leg], WINDOW, T0)).toBe(T0 + 0.5 * HOUR);
  });
});
