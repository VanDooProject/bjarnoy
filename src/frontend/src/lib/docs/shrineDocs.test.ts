import { describe, expect, it } from 'vitest';
import { FAVOUR_LEVELS, SHRINE_GODS, favourAt } from './shrineDocs';
import { maxLevelFor, type BuildingKind } from '../map/buildingEconomy';
import catalogue from '../../data/building-catalogue.json';

describe('shrineDocs', () => {
  it('lists only buildings that are shrines in the catalogue, all with the same maximum level', () => {
    const types = new Set(catalogue.data.map((d) => d.type));
    for (const { type } of SHRINE_GODS) {
      expect(types.has(type), type).toBe(true);
      expect(maxLevelFor(type as BuildingKind), type).toBe(5);
    }
    expect(FAVOUR_LEVELS.at(-1)).toBe(5);
  });

  it('gives a war god +10% at level 1 growing by 3% a level to +22%', () => {
    expect(favourAt('shrineofthor', 1)).toEqual({ kind: 'percent', percent: 10 });
    expect(favourAt('shrineofthor', 3)).toEqual({ kind: 'percent', percent: 16 });
    expect(favourAt('shrineofnjord', 5)).toEqual({ kind: 'percent', percent: 22 });
  });

  it("gives Odin 2% off build times and 2 vision rings per level", () => {
    expect(favourAt('odinstatue', 1)).toEqual({ kind: 'odin', buildTimePercent: 2, visionRings: 2 });
    expect(favourAt('odinstatue', 5)).toEqual({ kind: 'odin', buildTimePercent: 10, visionRings: 10 });
  });
});
