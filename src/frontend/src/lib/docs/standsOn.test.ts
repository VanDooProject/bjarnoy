import { describe, expect, it } from 'vitest';
import { standsOnLabel } from './standsOn';

describe('standsOnLabel', () => {
  it('names the river for a river building, whatever its ground list says', () => {
    expect(standsOnLabel({ requiresCoastalWater: false, requiresRiverShapes: ['straight'], allowedTerrain: [] })).toBe('River');
  });

  it('keeps coastal water, any land and the terrain list for the other buildings', () => {
    expect(standsOnLabel({ requiresCoastalWater: true, requiresRiverShapes: [], allowedTerrain: [] })).toBe('Shallow (coastal) water');
    expect(standsOnLabel({ requiresCoastalWater: false, requiresRiverShapes: [], allowedTerrain: [] })).toBe('Any buildable land');
    expect(standsOnLabel({ requiresCoastalWater: false, requiresRiverShapes: [], allowedTerrain: ['grass', 'forest'] })).toBe('Grassland, Forest');
  });
});
