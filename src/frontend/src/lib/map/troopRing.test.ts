import { describe, expect, it } from 'vitest';
import { FACE_SQUASH } from './troopShade';
import { TROOP_RING_MARGIN_PX, TROOP_RING_MIN_RX, ellipseDashes, ringEllipse } from './troopRing';

describe('ringEllipse', () => {
  it('reaches the margin past the figures on either side, round their feet, squashed like the top face', () => {
    const ring = ringEllipse({ feet: [104, 190], box: [50, 120, 158, 192] });
    expect(ring).toEqual({ cx: 104, cy: 190, rx: 54 + TROOP_RING_MARGIN_PX, ry: (54 + TROOP_RING_MARGIN_PX) * FACE_SQUASH });
  });

  it('keeps a single figure inside a ring of the least size', () => {
    expect(ringEllipse({ feet: [100, 186], box: [96, 150, 104, 188] }).rx).toBe(TROOP_RING_MIN_RX);
  });
});

describe('ellipseDashes', () => {
  const rx = 60;
  const ry = 28;
  const length = (line: [number, number][]) => line.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - line[i]![0], y - line[i]![1]), 0);

  it('lays a whole number of even dashes on the ellipse, dash over dash plus gap of the way round', () => {
    const dashes = ellipseDashes(rx, ry, 7, 5);
    const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    expect(dashes).toHaveLength(Math.round(perimeter / 12));
    for (const line of dashes) {
      for (const [x, y] of line) expect((x / rx) ** 2 + (y / ry) ** 2).toBeCloseTo(1, 2);
    }
    const lengths = dashes.map(length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(0.1);
    expect(lengths.reduce((a, b) => a + b, 0) / perimeter).toBeCloseTo(7 / 12, 2);
  });

  it('keeps at least four dashes on a tiny ring', () => {
    expect(ellipseDashes(3, 1.5, 7, 5)).toHaveLength(4);
  });
});
