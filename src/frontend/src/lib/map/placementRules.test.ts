import { afterEach, describe, expect, it } from 'vitest';
import catalogue from '../../data/building-catalogue.json';
import type { BuildingDefinitionResponse } from '../../api/types';
import { categoriesFor } from '../../composables/useBuildRing';
import { buildingAllowedOnHex, isBogBoundBuilding, isWaterOnlyBuilding, newPlacementDisabled, riverBuildingAllowedHere } from './ringCatalogue';
import { isLakeFishingHut, lakeFishingHutArt, placementRuleFor, setPlacementRules } from './placementRules';
import type { Tile } from './types';

const SNAPSHOT = catalogue.data as unknown as BuildingDefinitionResponse[];
const types = (tile: Partial<Tile>) => categoriesFor(tile as Tile, undefined).flatMap((c) => c.buildings.map((b) => b.type));

// The suite's setup registers the snapshot; every test here that swaps the rules puts it back.
afterEach(() => setPlacementRules(SNAPSHOT));

describe('the lake Fishing Hut', () => {
  it('picks its art family by the bog kind it stands on, and stands on exactly the kinds the catalogue names', () => {
    expect(lakeFishingHutArt('inlet')).toEqual({ key: 'fisherhutinlet', family: 'fisherhut_inlet' });
    expect(lakeFishingHutArt('shore')).toEqual({ key: 'fisherhutlakeshore', family: 'fisherhut_lakeshore' });
    expect(lakeFishingHutArt('half')).toEqual({ key: 'fisherhutlake', family: 'fisherhut_lake' });
    expect(lakeFishingHutArt('mouth')).toBeUndefined();
    for (const kind of ['inlet', 'shore', 'half']) expect(isLakeFishingHut({ buildingType: 'fishinghut', bog: { kind } }), kind).toBe(true);
    for (const kind of ['bog', 'lake', 'mouth', 'creek', 'creekspring']) expect(isLakeFishingHut({ buildingType: 'fishinghut', bog: { kind } }), kind).toBe(false);
  });
});

describe('the placement rules come from the building catalogue', () => {
  it('registers the level-1 entry of every catalogue building, plus the demo-only hut', () => {
    expect(placementRuleFor('tower')).toMatchObject({ category: 'defense', alsoOnBogKinds: ['bog'] });
    expect(placementRuleFor('hammerschmiede')).toMatchObject({ requiresBogKinds: ['creek'] });
    expect(placementRuleFor('fishinghut')).toMatchObject({ requiresCoastalWater: true, lakeShoreKinds: ['half', 'inlet', 'shore'] });
    expect(placementRuleFor('sawmill')).toMatchObject({ requiresRiverShapes: ['bend', 'bend60', 'straight'], excludedRiverVariants: ['loop'] });
    expect(placementRuleFor('hut')).toMatchObject({ category: null, allowedTerrain: ['grass'] });
    expect(placementRuleFor('nonsense')).toBeUndefined();
  });

  it('refuses everything until a catalogue has been registered', () => {
    setPlacementRules([]);
    expect(buildingAllowedOnHex('farm', { terrain: 'grass' })).toBe(false);
    expect(types({ terrain: 'grass' })).toEqual([]);
  });

  it('follows a changed terrain rule with no client change: a smithy the catalogue allows on sand is offered there', () => {
    expect(types({ terrain: 'sand' })).not.toContain('smithy');
    setPlacementRules(SNAPSHOT.map((d) => (d.type === 'smithy' ? { ...d, allowedTerrain: ['grass', 'sand'] } : d)));
    expect(buildingAllowedOnHex('smithy', { terrain: 'sand' })).toBe(true);
    expect(types({ terrain: 'sand' })).toContain('smithy');
  });

  it('lists a building the catalogue adds in its ring category and order, with no client change', () => {
    const farm = SNAPSHOT.find((d) => d.type === 'farm' && d.level === 1)!;
    setPlacementRules([...SNAPSHOT, { ...farm, type: 'newfarm', ringCategory: 'resource', ringOrder: -1 }]);
    const resource = categoriesFor({ terrain: 'grass' } as Tile, undefined).find((c) => c.id === 'resource')!;
    expect(resource.buildings[0].type).toBe('newfarm');
  });

  it('orders the categories (resource first, ships after military) and the buildings by the catalogue\'s ring order', () => {
    expect(categoriesFor({ terrain: 'grass' } as Tile, undefined).map((c) => c.id)).toEqual(['resource', 'military', 'logistics', 'defense', 'religion']);
    expect(categoriesFor({ terrain: 'sea', isCoastalWater: true } as Tile, undefined).map((c) => c.id)).toEqual(['resource', 'ships', 'defense', 'religion']);
    expect(categoriesFor({ terrain: 'grass' } as Tile, undefined).find((c) => c.id === 'military')!.buildings.map((b) => b.type)).toEqual([
      'archeryrange',
      'siegeworkshop',
      'barracks',
      'smithy',
    ]);
  });

  it('keeps off the ring what the catalogue switches off, and shows the sea only its own buildings', () => {
    expect(newPlacementDisabled('quarry')).toBe(true);
    expect(types({ terrain: 'mountain' })).toEqual([]);
    expect(types({ terrain: 'sea', isCoastalWater: true }).sort()).toEqual(['fishinghut', 'harbour', 'palisade', 'shipyard', 'shrineofnjord']);
  });

  it('answers the bog, water and river questions from the same rules', () => {
    expect(isBogBoundBuilding('claybrickworks')).toBe(true);
    expect(isBogBoundBuilding('farm')).toBe(false);
    expect(isWaterOnlyBuilding('harbour')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'straight')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'bend')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'bend60')).toBe(false);
    expect(riverBuildingAllowedHere('sawmill', 'bend60', 'loop')).toBe(false);
  });
});
