import { describe, expect, it } from 'vitest';
import { towerAreaFor, type TowerAreaContext } from './towerArea';
import { hexDistance } from '../hex/coords';
import { maxLevelFor, towerExploredRadius, towerVisibleRadius } from './buildingEconomy';
import type { Tile } from './types';

const at = { q: 2, r: -1 };
const tower = (level: number, extra: Partial<Tile> = {}): Tile => ({ ...at, terrain: 'grass', ownerId: 'me', buildingType: 'tower', buildingLevel: level, ...extra });
const context = (extra: Partial<TowerAreaContext> = {}): TowerAreaContext => ({
  isOwn: (id) => id === 'me',
  isConnected: () => true,
  ravensRings: () => 0,
  ...extra,
});

describe('towerAreaFor', () => {
  it('claims the rings of its level around the tower, its own hex excluded', () => {
    const area = towerAreaFor(at, tower(3), context())!;
    expect(area.claimRadius).toBe(3);
    expect(area.claim).toHaveLength(36);
    expect(area.claim.every((c) => hexDistance(at, c) >= 1 && hexDistance(at, c) <= 3)).toBe(true);
  });

  it('stops claiming further out after level 5 while the sight keeps growing', () => {
    const area = towerAreaFor(at, tower(8), context())!;
    expect(area.claimRadius).toBe(5);
    expect(area.visionRadius).toBe(towerVisibleRadius(8));
    expect(area.exploredRadius).toBe(towerExploredRadius(8));
    expect(area.defencePercent).toBe(8);
  });

  it('adds Odin\'s Ravens to the line of sight and the scouted rings', () => {
    const area = towerAreaFor(at, tower(4), context({ ravensRings: () => 4 }))!;
    expect(area.visionRadius).toBe(towerVisibleRadius(4) + 4);
    expect(area.exploredRadius).toBe(towerExploredRadius(4) + 4);
    expect(Math.max(...area.vision.map((c) => hexDistance(at, c)))).toBe(area.visionRadius);
  });

  it('has no area for a cut-off tower, but still reports its numbers', () => {
    const area = towerAreaFor(at, tower(4), context({ isConnected: () => false }))!;
    expect(area.connected).toBe(false);
    expect(area.claim).toEqual([]);
    expect(area.vision).toEqual([]);
    expect(area.claimRadius).toBe(4);
  });

  it('is nothing for a rival tower, another building or a level-0 tower', () => {
    expect(towerAreaFor(at, tower(4, { ownerId: 'rival' }), context())).toBeNull();
    expect(towerAreaFor(at, tower(4, { buildingType: 'farm' }), context())).toBeNull();
    expect(towerAreaFor(at, tower(0), context())).toBeNull();
    expect(towerAreaFor(at, null, context())).toBeNull();
  });

  it('names what the next level adds: defence only from 5 to 6, a new sight ring from 7 to 8', () => {
    const six = towerAreaFor(at, tower(5), context())!.next!;
    expect(six).toMatchObject({ level: 6, defencePercent: 6, claimGrows: false, visionGrows: false });
    const eight = towerAreaFor(at, tower(7), context())!.next!;
    expect(eight).toMatchObject({ level: 8, defencePercent: 8, visionGrows: true, visionRadius: towerVisibleRadius(8) });
  });

  it('grows the claim with each level up to 5', () => {
    expect(towerAreaFor(at, tower(2), context())!.next).toMatchObject({ claimGrows: true, claimRadius: 3, visionGrows: true });
  });

  it('has no next level at the top level', () => {
    expect(towerAreaFor(at, tower(maxLevelFor('tower')), context())!.next).toBeNull();
  });
});
