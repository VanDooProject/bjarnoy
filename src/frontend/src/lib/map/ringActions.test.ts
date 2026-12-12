import { describe, expect, it } from 'vitest';
import { lane1Arc } from './ringLayout';
import { bottomActionIndex, buildingEntryId, offersUpgradeAndRaze, primaryActionFirst } from './ringActions';

const ids = (list: { id: string }[]) => list.map((a) => a.id);

describe('primaryActionFirst', () => {
  it('puts Build or Upgrade first and keeps the order of the rest', () => {
    expect(ids(primaryActionFirst([{ id: 'hunt' }, { id: 'build' }, { id: 'send-army' }]))).toEqual(['build', 'hunt', 'send-army']);
    expect(ids(primaryActionFirst([{ id: 'raze' }, { id: 'train' }, { id: 'upgrade' }, { id: 'send-army' }]))).toEqual([
      'upgrade',
      'raze',
      'train',
      'send-army',
    ]);
  });

  it('leaves a ring without either untouched', () => {
    expect(ids(primaryActionFirst([{ id: 'hunt' }, { id: 'send-army' }]))).toEqual(['hunt', 'send-army']);
  });
});

describe('the first slot of the ring', () => {
  const area = { left: 0, top: 0, right: 1600, bottom: 900 };
  it('is straight above the tile at 12 o clock however many actions follow', () => {
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const [first] = lane1Arc(n, 800, 450, area)!;
      expect(first.x).toBeCloseTo(800);
      expect(first.y).toBeLessThan(450);
    }
  });
});

describe('buildingEntryId', () => {
  it('offers Train on unit buildings and Feasts on a finished Town Square only', () => {
    expect(buildingEntryId('barracks', 1)).toBe('train');
    expect(buildingEntryId('townsquare', 1)).toBe('feasts');
    expect(buildingEntryId('townsquare', 0)).toBeNull();
    expect(buildingEntryId('longhouse', 3)).toBeNull();
  });
});

describe('offersUpgradeAndRaze', () => {
  it('is false for a beach camp only: it has no levels and nothing to raze', () => {
    expect(offersUpgradeAndRaze('beachcamp')).toBe(false);
    expect(offersUpgradeAndRaze('longhouse')).toBe(true);
    expect(offersUpgradeAndRaze('farm')).toBe(true);
  });
});

describe('bottomActionIndex', () => {
  it('finds Send army, Attack or Send army here, and -1 without one', () => {
    expect(bottomActionIndex([{ id: 'build' }, { id: 'hunt' }, { id: 'send-army' }])).toBe(2);
    expect(bottomActionIndex([{ id: 'attack' }])).toBe(0);
    expect(bottomActionIndex([{ id: 'send-here' }, { id: 'tile' }])).toBe(0);
    expect(bottomActionIndex([{ id: 'upgrade' }, { id: 'raze' }])).toBe(-1);
  });
});

describe('Send army at 6 o\'clock', () => {
  const area = { left: 0, top: 0, right: 1600, bottom: 900 };
  it('sits straight below the tile at every ring size, Build or Upgrade staying straight above', () => {
    for (const n of [2, 3, 4, 5, 6, 7]) {
      const spots = lane1Arc(n, 800, 450, area, false, n - 1)!;
      expect(spots[0].ang).toBe(-90);
      expect(spots[n - 1].ang).toBe(90);
      // The rest fill the right half first, then the left, in order, never on a fixed spot.
      const rest = spots.slice(1, -1).map((s) => s.ang);
      expect(rest).toEqual([...rest].sort((a, b) => a - b));
      expect(rest.every((a) => a !== -90 && a !== 90)).toBe(true);
    }
  });

  it('keeps 12 o\'clock empty on a freeTop ring and stays below with Send army first', () => {
    for (const n of [1, 2, 3, 4]) {
      const spots = lane1Arc(n, 800, 450, area, true, 0)!;
      expect(spots[0].ang).toBe(90);
      expect(spots.some((s) => Math.abs(s.ang - -90) < 1e-9)).toBe(false);
    }
  });
});
