import { describe, expect, it } from 'vitest';
import type { BuildingPrerequisiteResponse } from '../../api/types';
import { buildingAllowedOnHex, newPlacementDisabled, isBogBoundBuilding, isWaterOnlyBuilding, tileIsBuildable, hexOccupant, soilAllowsBuilding, prerequisitesForSoil, formatBuildTime, formatMissingResources, scaledBuildSeconds, isWallBuilding, bridgeLock, longhouseLock, palisadeLock, riverBuildingAllowedHere, riverFitLock, shrineLimitLock, greatStorehouseLock, towerLimitLock } from './ringCatalogue';

describe('scaledBuildSeconds', () => {
  it('divides the catalogue time by the world speed factor and applies Odin\'s Wisdom', () => {
    expect(scaledBuildSeconds(600, 1, 1)).toBe(600);
    expect(scaledBuildSeconds(600, 1, 4)).toBe(150);
    expect(scaledBuildSeconds(600, 0.9, 2)).toBeCloseTo(270);
  });
});

describe('formatBuildTime', () => {
  it('renders the level-1 catalogue durations the way the design card shows them', () => {
    // BuildingCatalogue.cs: Producer 4 min, Tower 8 min, Longhouse 10, Shrine 12.
    expect(formatBuildTime(240)).toBe('4:00');
    expect(formatBuildTime(480)).toBe('8:00');
    expect(formatBuildTime(600)).toBe('10:00');
    expect(formatBuildTime(720)).toBe('12:00');
  });

  it('grows an hours field rather than showing 90 minutes', () => {
    // Duration(base, level) = base * 1.5^(level-1), so upgrades pass an hour
    // quickly — a shrine is already 1:31:00 at level 4.
    expect(formatBuildTime(3600)).toBe('1:00:00');
    expect(formatBuildTime(5460)).toBe('1:31:00');
  });

  it('pads seconds and floors a negative to zero', () => {
    expect(formatBuildTime(65)).toBe('1:05');
    expect(formatBuildTime(-10)).toBe('0:00');
  });
});

describe('longhouseLock', () => {
  it('locks a building the settlement has not levelled up to yet', () => {
    // The watchtower is RequiredLonghouseLevel 2 at level 1.
    expect(longhouseLock(2, 1)).toBe('Requires longhouse 2');
    expect(longhouseLock(3, 1)).toBe('Requires longhouse 3');
  });

  it('does not lock a building the settlement already qualifies for', () => {
    expect(longhouseLock(1, 1)).toBeUndefined();
    expect(longhouseLock(2, 3)).toBeUndefined();
  });

  it('does not lock a type with no catalogue entry at all', () => {
    // "hut" is demo-only and has no backend definition, so there is no gate to
    // report — it must not read as locked.
    expect(longhouseLock(undefined, 1)).toBeUndefined();
  });
});

describe('greatStorehouseLock', () => {
  it('states the requirement: the n-th Great Storehouse needs n Storehouses at level 25', () => {
    expect(greatStorehouseLock(0, [24])).toBe('Needs 1 Storehouse at level 25');
    expect(greatStorehouseLock(1, [25, 24])).toBe('Needs 2 Storehouses at level 25');
    expect(greatStorehouseLock(2, [25, 25, 1, 1])).toBe('Needs 3 Storehouses at level 25');
  });

  it('is open once enough Storehouses stand at level 25', () => {
    expect(greatStorehouseLock(0, [25])).toBeUndefined();
    expect(greatStorehouseLock(1, [25, 25])).toBeUndefined();
    expect(greatStorehouseLock(3, [25, 25, 25, 25, 1])).toBeUndefined();
  });
});

describe('towerLimitLock', () => {
  it('explains the limit once the realm holds as many towers as the limit allows', () => {
    expect(towerLimitLock(1, 1)).toBe('Tower limit reached (1/1) — level up the longhouse for more');
    expect(towerLimitLock(2, 2)).toBe('Tower limit reached (2/2) — level up the longhouse for more');
  });

  it('stays open while there is room', () => {
    expect(towerLimitLock(0, 1)).toBeUndefined();
    expect(towerLimitLock(1, 2)).toBeUndefined();
  });

  it('leaves the "longhouse too low" case to longhouseLock', () => {
    expect(towerLimitLock(0, 0)).toBeUndefined();
  });
});

describe('riverBuildingAllowedHere on streams', () => {
  it('only offers the river buildings on river-width tiles, never on a stream or widening hex', () => {
    expect(riverBuildingAllowedHere('sawmill', 'straight', 'plain', 'river')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'straight', 'plain')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'straight', 'plain', 'stream')).toBe(false);
    expect(riverBuildingAllowedHere('cropmill', 'straight', 'plain', 'widen')).toBe(false);
    // Buildings with no river requirement are unaffected by the hex's width.
    expect(riverBuildingAllowedHere('farm', undefined, 'plain', undefined)).toBe(true);
  });
});

describe('riverBuildingAllowedHere', () => {
  it('excludes a sawmill from a hex with no river tile at all', () => {
    expect(riverBuildingAllowedHere('sawmill', undefined)).toBe(false);
  });

  it('allows a sawmill on a straight, bend, or tight (bend60) river hex', () => {
    expect(riverBuildingAllowedHere('sawmill', 'straight')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'bend')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'bend60')).toBe(true);
  });

  it('excludes a sawmill from a non-matching river shape', () => {
    expect(riverBuildingAllowedHere('sawmill', 'confluence')).toBe(false);
  });

  it('allows a sawmill on a straight/bend meander or island variant', () => {
    expect(riverBuildingAllowedHere('sawmill', 'straight', 'meander')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'straight', 'island')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'bend', 'meander')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'bend', 'island')).toBe(true);
  });

  it('allows a sawmill on a plain bend60 hex but excludes the loop variant', () => {
    expect(riverBuildingAllowedHere('sawmill', 'bend60', 'plain')).toBe(true);
    expect(riverBuildingAllowedHere('sawmill', 'bend60')).toBe(true); // default variant is 'plain'
    expect(riverBuildingAllowedHere('sawmill', 'bend60', 'loop')).toBe(false);
  });

  it('allows a crop mill on every straight river variant', () => {
    expect(riverBuildingAllowedHere('cropmill', 'straight', 'plain')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'straight', 'meander')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'straight', 'island')).toBe(true);
  });

  it('allows a crop mill on every bend river variant', () => {
    expect(riverBuildingAllowedHere('cropmill', 'bend', 'plain')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'bend', 'meander')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'bend', 'island')).toBe(true);
  });

  it('allows a crop mill on a straight or a bend river hex but not the tight bend, unlike the sawmill', () => {
    expect(riverBuildingAllowedHere('cropmill', 'straight')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'bend')).toBe(true);
    expect(riverBuildingAllowedHere('cropmill', 'bend60')).toBe(false);
    expect(riverBuildingAllowedHere('cropmill', undefined)).toBe(false);
  });

  it('locks a crop mill only on the tight bend, with the too-curved hint', () => {
    expect(riverFitLock('cropmill', 'straight')).toBeUndefined();
    expect(riverFitLock('cropmill', 'bend')).toBeUndefined();
    expect(riverFitLock('cropmill', 'bend', 'meander')).toBeUndefined();
    expect(riverFitLock('cropmill', 'bend60')).toContain('bends too much');
    expect(riverFitLock('sawmill', 'bend60', 'loop')).toContain('bends too much');
  });

  it('is a no-op for every other buildable type', () => {
    expect(riverBuildingAllowedHere('farm', undefined)).toBe(true);
    expect(riverBuildingAllowedHere('quarry', undefined)).toBe(true);
  });
});

describe('soilAllowsBuilding', () => {
  it('only allows pumpkinfarm on pumpkin soil', () => {
    expect(soilAllowsBuilding('pumpkinfarm', 'pumpkin')).toBe(true);
    expect(soilAllowsBuilding('pumpkinfarm', 'wheat')).toBe(false);
  });

  it('is permissive when the soil is unresolvable (undefined)', () => {
    expect(soilAllowsBuilding('pumpkinfarm', undefined)).toBe(true);
  });

  it('only allows farm on wheat soil', () => {
    expect(soilAllowsBuilding('farm', 'wheat')).toBe(true);
    expect(soilAllowsBuilding('farm', 'pumpkin')).toBe(false);
    expect(soilAllowsBuilding('farm', undefined)).toBe(true);
  });

  it('only allows the crop mill on wheat soil', () => {
    expect(soilAllowsBuilding('cropmill', 'wheat')).toBe(true);
    expect(soilAllowsBuilding('cropmill', 'pumpkin')).toBe(false);
    expect(soilAllowsBuilding('cropmill', undefined)).toBe(true);
  });

  it('is a no-op for every other buildable type', () => {
    expect(soilAllowsBuilding('quarry', 'wheat')).toBe(true);
    expect(soilAllowsBuilding('sawmill', 'pumpkin')).toBe(true);
    expect(soilAllowsBuilding('meadery', 'pumpkin')).toBe(true);
  });
});

describe('prerequisitesForSoil', () => {
  const freyja: BuildingPrerequisiteResponse[] = [
    { type: 'cropmill', level: 5, soil: 'wheat' },
    { type: 'pumpkinfarm', level: 15, soil: 'pumpkin' },
  ];

  it('keeps the untagged prerequisites and the ones tagged with the island soil', () => {
    expect(prerequisitesForSoil(freyja, 'pumpkin')).toEqual([{ type: 'pumpkinfarm', level: 15, soil: 'pumpkin' }]);
    expect(prerequisitesForSoil(freyja, 'wheat')).toEqual([{ type: 'cropmill', level: 5, soil: 'wheat' }]);
    expect(prerequisitesForSoil([{ type: 'harbour', level: 10, soil: null }, ...freyja], 'pumpkin').map((p) => p.type)).toEqual([
      'harbour',
      'pumpkinfarm',
    ]);
  });

  it('applies only the untagged ones when the soil is unknown', () => {
    expect(prerequisitesForSoil(freyja, undefined)).toEqual([]);
    expect(prerequisitesForSoil([{ type: 'farm', level: 3 }, ...freyja], undefined)).toEqual([{ type: 'farm', level: 3 }]);
    expect(prerequisitesForSoil(undefined, 'wheat')).toEqual([]);
  });
});

describe('formatMissingResources', () => {
  it('lists only the shortfall, not the full cost', () => {
    const cost = { wood: 100, stone: 50, food: 0, iron: 0 };
    const stock = { wood: 60, stone: 50, food: 200, iron: 10 };
    expect(formatMissingResources(cost, stock)).toBe('40 Wood');
  });

  it('lists every short resource, in wood/stone/food/iron order', () => {
    const cost = { wood: 100, stone: 50, food: 30, iron: 10 };
    const stock = { wood: 0, stone: 0, food: 0, iron: 0 };
    expect(formatMissingResources(cost, stock)).toBe('100 Wood, 50 Brick, 30 Food, 10 Iron');
  });

  it('is empty when the stock already covers the cost', () => {
    const cost = { wood: 10, stone: 10, food: 10, iron: 10 };
    const stock = { wood: 10, stone: 10, food: 10, iron: 10 };
    expect(formatMissingResources(cost, stock)).toBe('');
  });
});

describe('isWaterOnlyBuilding / tileIsBuildable', () => {
  it.each(['fishinghut', 'harbour', 'shrineofnjord'])('treats %s as a coastal-water building', (type) => {
    expect(isWaterOnlyBuilding(type)).toBe(true);
    expect(tileIsBuildable({ terrain: 'sea', buildingType: type })).toBe(true);
  });

  it('does not treat land buildings or the removed fisherhut as water buildings', () => {
    expect(isWaterOnlyBuilding('farm')).toBe(false);
    expect(isWaterOnlyBuilding('fisherhut')).toBe(false);
    expect(isWaterOnlyBuilding(undefined)).toBe(false);
  });

  it('keeps empty open water and land-building-on-sea unbuildable, land always buildable', () => {
    expect(tileIsBuildable({ terrain: 'sea' })).toBe(false);
    expect(tileIsBuildable({ terrain: 'sea', buildingType: 'farm' })).toBe(false);
    expect(tileIsBuildable({ terrain: 'grass' })).toBe(true);
  });
});

describe('tileIsBuildable on a wildlife camp hex', () => {
  it('refuses a guarded camp, accepts a cleared one, never Fenrir\'s brood', () => {
    expect(tileIsBuildable({ terrain: 'grass', camp: { family: 'wolfden' } })).toBe(false);
    expect(tileIsBuildable({ terrain: 'grass', camp: { family: 'wolfden', empty: false } })).toBe(false);
    expect(tileIsBuildable({ terrain: 'grass', camp: { family: 'wolfden', empty: true } })).toBe(true);
    expect(tileIsBuildable({ terrain: 'sand', camp: { family: 'fenrirbrood', empty: true } })).toBe(false);
  });
});

describe('shrineLimitLock', () => {
  it('locks every shrine once the settlement holds one, whichever god', () => {
    expect(shrineLimitLock(1)).toBe('Your realm already has a shrine');
    expect(shrineLimitLock(2)).toBe('Your realm already has a shrine');
  });

  it('never locks the first shrine', () => {
    expect(shrineLimitLock(0)).toBeUndefined();
  });
});

// Mirrors BogBuildingTests.cs in the domain tests: where each bog building may stand (BuildingDefinition.AllowsHex).
describe('buildingAllowedOnHex', () => {
  it('asks nothing of the ground under a river building: the river replaces it', () => {
    // Regression: the mills were held to grass under the river, so a river over forest, sand or mountain never offered them.
    // The river decides (`riverBuildingAllowedHere`); a hex without a river tile still takes none of them.
    for (const type of ['sawmill', 'cropmill', 'bridge']) {
      for (const terrain of ['grass', 'forest', 'sand', 'mountain']) expect(buildingAllowedOnHex(type, { terrain }), `${type} on ${terrain}`).toBe(true);
      expect(riverBuildingAllowedHere(type, undefined), `${type} without a river`).toBe(false);
    }
  });

  const ALL_KINDS = ['bog', 'lake', 'inlet', 'shore', 'half', 'mouth', 'creek', 'creekspring'] as const;
  const bogHex = (kind: (typeof ALL_KINDS)[number]) => ({ terrain: kind === 'lake' ? 'lake' : 'bog', bog: { kind } });

  it.each(['claybrickworks', 'bogoreworks'])('%s stands on plain moss only', (type) => {
    expect(buildingAllowedOnHex(type, bogHex('bog'))).toBe(true);
    for (const kind of ALL_KINDS.filter((k) => k !== 'bog')) {
      expect(buildingAllowedOnHex(type, bogHex(kind)), `${type} on ${kind}`).toBe(false);
    }
    expect(buildingAllowedOnHex(type, { terrain: 'grass' })).toBe(false);
    expect(buildingAllowedOnHex(type, { terrain: 'bog' })).toBe(false); // bog kind unknown
  });

  it('the Tower stands on grass, sand, forest and plain moss, like the wall but never on water', () => {
    for (const terrain of ['grass', 'sand', 'forest']) expect(buildingAllowedOnHex('tower', { terrain }), terrain).toBe(true);
    expect(buildingAllowedOnHex('tower', bogHex('bog'))).toBe(true);
    for (const kind of ALL_KINDS.filter((k) => k !== 'bog')) {
      expect(buildingAllowedOnHex('tower', bogHex(kind)), `on ${kind}`).toBe(false);
    }
    expect(buildingAllowedOnHex('tower', { terrain: 'bog' })).toBe(false); // bog kind unknown
    expect(buildingAllowedOnHex('tower', { terrain: 'mountain' })).toBe(false);
    expect(buildingAllowedOnHex('tower', { terrain: 'sea', isCoastalWater: true })).toBe(false);
  });

  it('the Hammer Forge stands on a creek and nothing else', () => {
    expect(buildingAllowedOnHex('hammerschmiede', bogHex('creek'))).toBe(true);
    for (const kind of ALL_KINDS.filter((k) => k !== 'creek')) {
      expect(buildingAllowedOnHex('hammerschmiede', bogHex(kind)), `on ${kind}`).toBe(false);
    }
    expect(buildingAllowedOnHex('hammerschmiede', { terrain: 'grass' })).toBe(false);
    expect(buildingAllowedOnHex('hammerschmiede', { terrain: 'sea', isCoastalWater: true })).toBe(false);
  });

  it('the Fishing Hut keeps the coast and also stands on a lake inlet, shore and half shore, nowhere else on the bog', () => {
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'sea', isCoastalWater: true })).toBe(true);
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'sea', isCoastalWater: false })).toBe(false);
    expect(buildingAllowedOnHex('fishinghut', bogHex('half'))).toBe(true);
    expect(buildingAllowedOnHex('fishinghut', bogHex('shore'))).toBe(true);
    expect(buildingAllowedOnHex('fishinghut', bogHex('inlet'))).toBe(true);
    for (const kind of ALL_KINDS.filter((k) => k !== 'half' && k !== 'shore' && k !== 'inlet')) {
      expect(buildingAllowedOnHex('fishinghut', bogHex(kind)), `on ${kind}`).toBe(false);
    }
    // A coastal hut on land is not a thing: grass is not water (the caller filters non-coastal terrain separately).
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'grass' })).toBe(false);
  });

  it('only the Fishing Hut stands on an inland-lake hex, and only one beside land', () => {
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'inlandlake', isCoastalWater: true })).toBe(true);
    for (const type of ['harbour', 'shrineofnjord', 'palisade', 'palisadegate', 'farm', 'tower']) {
      expect(buildingAllowedOnHex(type, { terrain: 'inlandlake', isCoastalWater: true }), type).toBe(false);
    }
    // An interior inland-lake hex takes nothing, the Fishing Hut included.
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'inlandlake' })).toBe(false);
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'inlandlake', isCoastalWater: false })).toBe(false);
  });

  it('is not buildable as an empty inland-lake hex', () => {
    expect(tileIsBuildable({ terrain: 'inlandlake' })).toBe(false);
  });

  it('the other water buildings never stand on the bog', () => {
    for (const type of ['harbour', 'shrineofnjord']) {
      expect(buildingAllowedOnHex(type, { terrain: 'sea', isCoastalWater: true })).toBe(true);
      for (const kind of ALL_KINDS) expect(buildingAllowedOnHex(type, bogHex(kind)), `${type} on ${kind}`).toBe(false);
    }
  });

  it('nothing at all stands on a lake, and no grass building stands on any bog hex', () => {
    for (const type of ['farm', 'tower', 'storagehouse', 'lumberjack', 'quarry', 'townsquare', 'sawmill', 'fishinghut', 'bogoreworks', 'claybrickworks']) {
      expect(buildingAllowedOnHex(type, bogHex('lake')), `${type} on a lake`).toBe(false);
    }
    for (const type of ['farm', 'storagehouse', 'lumberjack', 'quarry', 'townsquare', 'smithy', 'barracks', 'meadery', 'longhouse']) {
      for (const kind of ALL_KINDS) expect(buildingAllowedOnHex(type, bogHex(kind)), `${type} on ${kind}`).toBe(false);
    }
  });

  it('is unchanged for the buildings on grass, forest, mountain and sand', () => {
    expect(buildingAllowedOnHex('farm', { terrain: 'grass' })).toBe(true);
    expect(buildingAllowedOnHex('lumberjack', { terrain: 'forest' })).toBe(true);
    expect(buildingAllowedOnHex('quarry', { terrain: 'mountain' })).toBe(true);
    expect(buildingAllowedOnHex('tower', { terrain: 'sand' })).toBe(true);
    expect(buildingAllowedOnHex('farm', { terrain: 'sea', isCoastalWater: true })).toBe(false);
  });

  it('names the bog-bound buildings and tells a lake hut from a coastal one', () => {
    expect(['claybrickworks', 'bogoreworks', 'hammerschmiede'].every(isBogBoundBuilding)).toBe(true);
    expect(isBogBoundBuilding('fishinghut')).toBe(false);
  });
});

describe('the wall in the ring menu', () => {
  it.each(['palisade', 'palisadegate'])('%s stands on plain bog moss and on no other bog hex', (type) => {
    expect(buildingAllowedOnHex(type, { terrain: 'bog', bog: { kind: 'bog' } })).toBe(true);
    for (const kind of ['shore', 'half', 'creek', 'mouth', 'inlet', 'creekspring'] as const) {
      expect(buildingAllowedOnHex(type, { terrain: 'bog', bog: { kind } })).toBe(false);
    }
    expect(buildingAllowedOnHex(type, { terrain: 'bog' })).toBe(false);
  });

  it.each(['palisade', 'palisadegate'])('%s stands on grass, forest and sand, never on mountain, lake or open sea', (type) => {
    for (const terrain of ['grass', 'forest', 'sand']) expect(buildingAllowedOnHex(type, { terrain })).toBe(true);
    for (const terrain of ['mountain', 'lake', 'sea']) expect(buildingAllowedOnHex(type, { terrain })).toBe(false);
  });

  it('lets the palisade, not the gate, end on a coastal-water hex (the sea end)', () => {
    expect(buildingAllowedOnHex('palisade', { terrain: 'sea', isCoastalWater: true })).toBe(true);
    expect(buildingAllowedOnHex('palisade', { terrain: 'sea', isCoastalWater: false })).toBe(false);
    expect(buildingAllowedOnHex('palisadegate', { terrain: 'sea', isCoastalWater: true })).toBe(false);
  });

  it('keeps an existing sea end inspectable (a wall on water is a buildable tile)', () => {
    expect(tileIsBuildable({ terrain: 'sea', buildingType: 'palisade' })).toBe(true);
    expect(tileIsBuildable({ terrain: 'sea' })).toBe(false);
    expect(isWallBuilding('palisadegate')).toBe(true);
    expect(isWallBuilding('tower')).toBe(false);
  });

  it('words every refusal a wall can get as a lock, and nothing when the hex is fine', () => {
    expect(palisadeLock({ ok: true })).toBeUndefined();
    expect(palisadeLock({ ok: false, reason: 'branch' })).toBe('A wall never branches: this hex would get three wall neighbours');
    expect(palisadeLock({ ok: false, reason: 'gateNotStraight' })).toBe('A gate only stands between two opposite wall hexes, in a straight wall');
    expect(palisadeLock({ ok: false, reason: 'river' })).toBe('No wall on a river');
    expect(palisadeLock({ ok: false, reason: 'seaEnd' })).toBe('The sea end needs exactly one land wall beside it');
    expect(palisadeLock({ ok: false, reason: 'notAllowedOnTerrain' })).toBe("A wall can't stand on this terrain");
  });
});

describe('the bridge in the ring menu', () => {
  it('is offered on a straight, bend or bend60 river of river width, and on no other river or dry hex', () => {
    for (const shape of ['straight', 'bend', 'bend60']) expect(riverBuildingAllowedHere('bridge', shape, 'plain', 'river')).toBe(true);
    for (const shape of ['spring', 'confluence', 'mouth']) expect(riverBuildingAllowedHere('bridge', shape, 'plain', 'river')).toBe(false);
    expect(riverBuildingAllowedHere('bridge', undefined)).toBe(false);
    expect(riverBuildingAllowedHere('bridge', 'straight', 'plain', 'stream')).toBe(false);
  });

  it('takes every river art variant (the bridge swaps it for the plain channel), unlike the Sawmill on a loop', () => {
    for (const variant of ['plain', 'meander', 'island', 'loop'] as const) {
      expect(riverBuildingAllowedHere('bridge', 'bend60', variant, 'river')).toBe(true);
    }
    expect(riverBuildingAllowedHere('sawmill', 'bend60', 'loop', 'river')).toBe(false);
  });

  it('asks nothing of the land under its river, and never stands on bog or water', () => {
    for (const terrain of ['grass', 'forest', 'sand', 'mountain']) expect(buildingAllowedOnHex('bridge', { terrain })).toBe(true);
    for (const terrain of ['bog', 'lake', 'sea']) expect(buildingAllowedOnHex('bridge', { terrain })).toBe(false);
  });

  it('words the refusals a bridge can get as locks, and nothing when the hex is fine', () => {
    expect(bridgeLock({ ok: true })).toBeUndefined();
    expect(bridgeLock({ ok: false, reason: 'notWide' })).toBe('This river is no wide river: armies already wade across it');
    expect(bridgeLock({ ok: false, reason: 'wasted' })).toBe('No bridge on a wasted island');
  });
});

describe('newPlacementDisabled', () => {
  it('switches off new quarries only (BuildingCatalogue.NewPlacementDisabled), the terrain rule stays for the ones standing', () => {
    expect(newPlacementDisabled('quarry')).toBe(true);
    for (const type of ['lumberjack', 'claybrickworks', 'bogoreworks', 'farm', 'tower']) expect(newPlacementDisabled(type), type).toBe(false);
    expect(buildingAllowedOnHex('quarry', { terrain: 'mountain' })).toBe(true);
  });
});

describe('buildingAllowedOnHex — the catalogue\'s terrain per building', () => {
  it('puts the military buildings on grass only; sand takes the tower and the walls', () => {
    for (const type of ['siegeworkshop', 'barracks', 'archeryrange', 'smithy']) {
      expect(buildingAllowedOnHex(type, { terrain: 'grass' }), type).toBe(true);
      expect(buildingAllowedOnHex(type, { terrain: 'sand' }), type).toBe(false);
    }
    for (const type of ['tower', 'palisade', 'palisadegate']) expect(buildingAllowedOnHex(type, { terrain: 'sand' }), type).toBe(true);
  });

  it('keeps the lake Fishing Hut on a bog lake\'s inlet, shore and half shore only', () => {
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'bog', bog: { kind: 'half' } })).toBe(true);
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'bog', bog: { kind: 'shore' } })).toBe(true);
    expect(buildingAllowedOnHex('fishinghut', { terrain: 'bog', bog: { kind: 'inlet' } })).toBe(true);
    for (const kind of ['bog', 'lake', 'mouth', 'creek', 'creekspring'] as const) {
      expect(buildingAllowedOnHex('fishinghut', { terrain: 'bog', bog: { kind } }), kind).toBe(false);
    }
  });
});

describe('riverBuildingAllowedHere — no ordinary building on a river hex', () => {
  it('refuses everything but the river buildings and the bridge on a river tile of any width or shape', () => {
    for (const shape of ['straight', 'bend', 'bend60', 'spring', 'confluence', 'mouth']) {
      for (const width of ['river', 'stream', 'widen', 'riverstream']) {
        for (const type of ['farm', 'tower', 'storagehouse', 'palisade', 'palisadegate', 'smithy']) {
          expect(riverBuildingAllowedHere(type, shape, 'plain', width), `${type} on ${shape}/${width}`).toBe(false);
        }
      }
    }
    expect(riverBuildingAllowedHere('farm', undefined)).toBe(true);
    expect(riverBuildingAllowedHere('tower', undefined)).toBe(true);
  });

  it('gives a stream, a widening or a spring none of the river buildings either', () => {
    for (const width of ['stream', 'widen', 'riverstream']) {
      for (const type of ['sawmill', 'cropmill', 'bridge']) expect(riverBuildingAllowedHere(type, 'straight', 'plain', width), `${type}/${width}`).toBe(false);
    }
    expect(riverBuildingAllowedHere('sawmill', 'spring', 'plain', 'river')).toBe(false);
  });
});

describe('hexOccupant', () => {
  const camp = (family: string, empty?: boolean) => ({ camp: { family, empty } });
  it('names what holds a hex against every building', () => {
    expect(hexOccupant({})).toBeUndefined();
    expect(hexOccupant({ giant: {} })).toBe('giant');
    expect(hexOccupant(camp('wolfden'))).toBe('camp');
    expect(hexOccupant(camp('wolfden', true))).toBeUndefined();
    expect(hexOccupant(camp('fenrirbrood'))).toBe('fenrirBrood');
    expect(hexOccupant(camp('fenrirbrood', true))).toBe('fenrirBrood');
    expect(hexOccupant({ utgardWall: {} })).toBe('endgameSite');
    expect(hexOccupant({ jotunTower: {} })).toBe('endgameSite');
  });

  it('keeps the building modal off an empty giant or endgame hex, but not off a building standing there', () => {
    expect(tileIsBuildable({ terrain: 'grass', giant: {} })).toBe(false);
    expect(tileIsBuildable({ terrain: 'grass', jotunTower: {} })).toBe(false);
    expect(tileIsBuildable({ terrain: 'grass', camp: { family: 'wolfden', empty: true }, buildingType: 'farm' })).toBe(true);
  });
});
