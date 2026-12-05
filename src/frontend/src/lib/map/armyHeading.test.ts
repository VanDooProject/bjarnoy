import { describe, expect, it } from 'vitest';
import { armyCompassHeading } from './armyHeading';
import { isoGridPosition } from '../hex/geometry';
import { TILE_H, TILE_W } from './HexMapRenderer';

const NOW = Date.parse('2026-01-01T01:00:00Z');

function moving(path: { q: number; r: number }[]) {
  return { path, cumulativeHours: path.map((_, i) => i * 4), edgeHours: path.map(() => 4), departedAt: '2026-01-01T00:00:00Z', arrivesAt: '2026-01-01T08:00:00Z' };
}

describe('armyCompassHeading', () => {
  it('reads the direction of the hex step on the drawn map, north up', () => {
    // From the same hex to each of its six neighbours: the compass word is the one of the step as drawn.
    const from = { q: 0, r: 0 };
    const neighbours = [
      { q: 1, r: 0 },
      { q: 1, r: -1 },
      { q: 0, r: -1 },
      { q: -1, r: 0 },
      { q: -1, r: 1 },
      { q: 0, r: 1 },
    ];
    for (const to of neighbours) {
      const a = isoGridPosition(from, TILE_W, TILE_H);
      const b = isoGridPosition(to, TILE_W, TILE_H);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const heading = armyCompassHeading(moving([from, to, { q: 9, r: 9 }]), NOW);
      if (Math.abs(dx) < 1e-9) expect(heading).toBe(dy < 0 ? 'north' : 'south');
      else if (dx > 0) expect(heading).toMatch(dy < 0 ? /^(north|northEast|east)$/ : /^(east|southEast|south)$/);
      else expect(heading).toMatch(dy < 0 ? /^(north|northWest|west)$/ : /^(west|southWest|south)$/);
    }
  });

  it('a step straight along the drawn row heads east or west', () => {
    // Two columns apart on the same row sit side by side on screen.
    expect(armyCompassHeading(moving([{ q: 0, r: 0 }, { q: 2, r: -1 }, { q: 9, r: 9 }]), NOW)).toBe('east');
    expect(armyCompassHeading(moving([{ q: 2, r: -1 }, { q: 0, r: 0 }, { q: 9, r: 9 }]), NOW)).toBe('west');
  });

  it('is null for an army that has no step left to walk', () => {
    expect(armyCompassHeading(moving([{ q: 3, r: 3 }]), NOW)).toBeNull();
    expect(armyCompassHeading(moving([{ q: 0, r: 0 }, { q: 2, r: -1 }]), Date.parse('2026-01-02T00:00:00Z'))).toBeNull();
  });
});
