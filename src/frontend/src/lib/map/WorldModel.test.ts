// Regression coverage for border-anchoring buildings (docs/design decision:
// "Border radius grows with longhouse level and with border-anchoring
// buildings (watchtower)"): a settlement's owned-tile silhouette should stop
// being a pure hex-radius disc once a tower claims ground around itself near
// the edge — this also exercises the border-rendering code path
// (HexMapRenderer's outerEdgesOf) against a non-convex shape, not just the
// perfect hexagon every other settlement in the demo produces.
import { describe, expect, it, vi } from 'vitest';
import { hexDistance, hexesInRadius, hexRing, neighbors, type AxialCoord } from '../hex/coords';
import { holderOfHexes, hexesOfDiscs, runsOf } from '../../test/claimHolders';
import { giantCoverage } from './giantTiles';
import { guardRange, placeCamps } from './campPlacement';
import { BOG_REACH } from './bogGenerator';
import { placeLakeProps } from './lakeProps';
import { FOG_SCOUT_RING, floodFillLandmass, PREVIEW_ISLAND_FLOOD_MAX_RADIUS, PREVIEW_ISLAND_RADIUS, WorldModel } from './WorldModel';
import { COMPACT_GENERATION, DEFAULT_GENERATION, GENERATION_V1, GENERATION_V2, peakPlanAt, enumerateIslands, soilAt, springMountainShapeAt } from './worldGenerator';
import type { BogTile, RiverTile, Settlement } from './types';
import { JOTNAR_OWNER_KEY } from './endgamePlacement';
import { claimRadiusForLevel } from './shoreline';
import { ownedAcrossEdges } from './realmBorders';
import {
  guidedBuildTarget,
  guidedTypesStarted,
  GUIDED_BUILD_TERRAIN,
  nextGuidedType,
  type GuidedBuildType,
  type GuidedQueueOrder,
} from './onboardingGuidance';
import { makePendingOrder } from '../hud/pendingBuild';

// A free grass hex with no river on it: the ground every ordinary building stands on (the catalogue's `allowedTerrain`, `riverBuildingAllowedHere`).
function isEmptyGrass(model: WorldModel, c: AxialCoord): boolean {
  return model.getTile(c.q, c.r).terrain === 'grass' && !model.getTile(c.q, c.r).buildingType && !model.getRiverTile(c.q, c.r);
}

function foundLandedSettlement(model: WorldModel) {
  const at = model.findLandfall({ q: 0, r: 0 });
  if (!at) throw new Error('no land found near origin for this seed — pick a different test seed');
  return { settlement: model.foundSettlement('p1', 'Tester', 'Testerhold', at), at };
}

// Any land hex at exactly the settlement's border radius — the only place a
// tower can be placed (placeBuilding rejects anything past the border) that
// can still push new ground beyond that radius.
function findLandBorderEdge(model: WorldModel, settlementCenter: AxialCoord, radius: number): AxialCoord {
  for (const c of hexesInRadius(settlementCenter, radius)) {
    if (hexDistance(settlementCenter, c) === radius && model.isLand(c.q, c.r)) return c;
  }
  throw new Error('no land border-edge hex found — pick a different test seed');
}

// Regression: findLandfall used to return the literal nearest land hex to
// the click, which for some seeds (see the old demo seed, 20260824 — the case
// that surfaced this after WorldGenerationOptions.IslandMinRadius/
// IslandMaxRadius grew) can be a lone tile at an island's tip: almost every
// hex in the settlement's own realm ends up sea. findLandfall now prefers a
// hex meeting the same quality bar the backend's own FindStartPositions
// enforces (Grass, >=1 Forest and >=2 Grass neighbours, no sea within two
// hexes) over the merely-nearest land hex.
describe('WorldModel.findLandfall', () => {
  it.each([1, 7, 42, 20260824, 20260826, 20260830, 20260831])(
    'prefers a start-quality hex over the merely-nearest land hex (seed %i)',
    (seed) => {
      const model = new WorldModel(seed);
      const at = model.findLandfall({ q: 0, r: 0 });
      if (!at) throw new Error(`no land found near origin for seed ${seed} — pick a different test seed`);

      const tile = model.getTile(at.q, at.r);
      expect(tile.terrain).toBe('grass');

      let forest = 0;
      let grass = 0;
      for (const n of neighbors(at)) {
        const t = model.getTile(n.q, n.r).terrain;
        if (t === 'forest') forest++;
        else if (t === 'grass') grass++;
      }
      expect(forest).toBeGreaterThanOrEqual(1);
      expect(grass).toBeGreaterThanOrEqual(2);

      for (const c of hexesInRadius(at, 2)) {
        expect(model.isLand(c.q, c.r)).toBe(true);
      }
    },
  );
});

// Regression: the landing-page "empty plot" preview used to show other
// players' already-existing buildings because `registerSettlement` painted
// a settlement's home tile unconditionally. Registration and territory
// painting are now separate steps so a caller can know about a settlement
// without rendering it.
describe('WorldModel.registerSettlement / claimTerritory', () => {
  it('registerSettlement alone paints nothing; claimTerritory paints, idempotently', () => {
    const model = new WorldModel();
    // A claim covers land and its coastal ring only: found on the nearest land, not at the origin's open sea.
    const land = model.findLandfall({ q: 0, r: 0 })!;
    const rival = model.registerSettlement({
      id: 'rival-1',
      ownerId: 'rival-1',
      ownerName: 'Astrid',
      name: "Astrid's realm",
      q: land.q,
      r: land.r,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'island-1',
    });

    expect(model.countBuildings(rival.id)).toBe(0);
    expect(model.claimedHexCount(rival.id)).toBe(0);
    expect(model.getTile(land.q, land.r).ownerId).toBeUndefined();

    model.claimTerritory(rival.id);
    const claimedAfterFirst = model.claimedHexCount(rival.id);
    expect(model.countBuildings(rival.id)).toBe(1);
    expect(claimedAfterFirst).toBeGreaterThan(0);
    expect(model.getTile(land.q, land.r).ownerId).toBe(rival.id);

    model.claimTerritory(rival.id);
    expect(model.countBuildings(rival.id)).toBe(1);
    expect(model.claimedHexCount(rival.id)).toBe(claimedAfterFirst);
  });

  it('claimTerritoryOnIsland only paints settlements on the given island', () => {
    const model = new WorldModel();
    // A claim covers land and its coastal ring only: found on the nearest land, not at the origin's open sea.
    const land = model.findLandfall({ q: 0, r: 0 })!;
    const home = model.registerSettlement({
      id: 'home-1',
      ownerId: 'home-1',
      ownerName: 'Ulf',
      name: "Ulf's realm",
      q: land.q,
      r: land.r,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'island-home',
    });
    const away = model.registerSettlement({
      id: 'away-1',
      ownerId: 'away-1',
      ownerName: 'Bjorn',
      name: "Bjorn's realm",
      q: 40,
      r: 40,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'island-away',
    });

    model.claimTerritoryOnIsland('island-home');

    expect(model.countBuildings(home.id)).toBe(1);
    expect(model.countBuildings(away.id)).toBe(0);
  });

  // Regression: the settlement poll (applyServerSnapshot) and the world-settlements
  // poll (claimTerritoryOnIsland -> claimTerritory) run side by side; claimTerritory
  // used to reset the home tile to level 1, so the own longhouse flipped between its
  // level-1 art and its real level every poll.
  it('claimTerritory keeps the longhouse level a live snapshot set', () => {
    const model = new WorldModel();
    const own = model.registerSettlement({
      id: 'own-1',
      ownerId: 'player-1',
      ownerName: 'Ulf',
      name: "Ulf's realm",
      q: 0,
      r: 0,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'island-home',
    });
    model.claimTerritory(own.id);

    const empty = { wood: 0, stone: 0, food: 0, iron: 0 };
    model.applyServerSnapshot(own.id, {
      level: 15,
      resources: empty,
      rates: empty,
      capacity: empty,
      buildings: [{ q: 0, r: 0, type: 'longhouse', level: 15 }],
    });
    expect(model.getTile(0, 0).buildingLevel).toBe(15);

    model.claimTerritoryOnIsland('island-home');
    expect(model.getTile(0, 0).buildingLevel).toBe(15);
  });

  // Regression: a rival's claim used to add its whole vision ring to the explored set, which lifted the hover, border and label
  // gating over ground the player never explored. Only the player's own settlements explore; a rival is seen through the server's fog.
  it('claimTerritory does not mark a rival\'s vision ring as explored, an own settlement\'s it does', () => {
    const model = new WorldModel();
    const empty = { wood: 0, stone: 0, food: 0, iron: 0 };
    const base = { ownerName: 'X', name: 'X', q: 0, r: 0, level: 1, resources: empty, rates: empty, foundedAt: 0, islandId: 'i' };
    const rival = model.registerSettlement({ ...base, id: 'rival-9', ownerId: 'rival-9', q: 60, r: 60 });
    const own = model.registerSettlement({ ...base, id: 'own-9', ownerId: 'player-9' });

    model.claimTerritory(rival.id);
    expect(model.isExplored(60, 60)).toBe(false);
    expect(model.isExplored(61, 60)).toBe(false);
    expect(model.getTile(60, 60).buildingType).toBe('longhouse');

    model.claimTerritory(own.id);
    expect(model.isExplored(0, 0)).toBe(true);
    expect(model.isExplored(1, 0)).toBe(true);
  });

  it('labels a settlement on the hex the server gave, on its centre without one', () => {
    const model = new WorldModel();
    const empty = { wood: 0, stone: 0, food: 0, iron: 0 };
    const base = { ownerName: 'X', name: 'X', level: 1, resources: empty, rates: empty, foundedAt: 0, islandId: 'i' };
    const seen = model.registerSettlement({ ...base, id: 'a', ownerId: 'a', q: 10, r: 4, labelAt: { q: 7, r: 4 } });
    const plain = model.registerSettlement({ ...base, id: 'b', ownerId: 'b', q: 20, r: 4 });

    expect(model.labelHexOf(seen)).toEqual({ q: 7, r: 4 });
    expect(model.labelHexOf(plain)).toEqual({ q: 20, r: 4 });
  });

  it('claimTerritory draws a rival longhouse at the level its summary reports', () => {
    const model = new WorldModel();
    const rival = model.registerSettlement({
      id: 'rival-7',
      ownerId: 'rival-7',
      ownerName: 'Astrid',
      name: "Astrid's realm",
      q: 0,
      r: 0,
      level: 7,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'island-1',
    });

    model.claimTerritory(rival.id);
    expect(model.getTile(0, 0).buildingType).toBe('longhouse');
    expect(model.getTile(0, 0).buildingLevel).toBe(7);
  });
});

// Regression coverage for the guided onboarding checklist (zip 6a follow-up):
// it needs to know *which* of the two guided buildings (farm, lumberjack) is
// standing, not just a count, so either can be ticked off no matter which one
// the player placed first.
describe('WorldModel.listPlacedBuildings', () => {
  it('lists the longhouse from founding, then each placed type once, in any build order', () => {
    const model = new WorldModel(20260824);
    const { settlement, at } = foundLandedSettlement(model);
    expect(model.listPlacedBuildings(settlement.id)).toEqual(['longhouse']);

    const radius = model.borderRadius(settlement);
    const spots = hexesInRadius(at, radius).filter(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    );
    if (spots.length < 2) throw new Error('not enough empty land in claim radius — pick a different test seed');

    // Storage house first, farm second — proving the list reflects what's built, in any order, not a fixed step.
    expect(model.placeBuilding(settlement.id, spots[0], 'storagehouse')).toBe(true);
    expect(new Set(model.listPlacedBuildings(settlement.id))).toEqual(new Set(['longhouse', 'storagehouse']));

    expect(model.placeBuilding(settlement.id, spots[1], 'farm')).toBe(true);
    expect(new Set(model.listPlacedBuildings(settlement.id))).toEqual(
      new Set(['longhouse', 'storagehouse', 'farm']),
    );
  });

  it('an unknown settlement id lists nothing', () => {
    const model = new WorldModel();
    expect(model.listPlacedBuildings('does-not-exist')).toEqual([]);
  });
});

describe('WorldModel border-anchoring (watchtower)', () => {
  it('a freshly placed (level-1) tower claims one extra ring of ground — Settlement.TowerClaimRadius(1) == 1', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    settlement.level = 3; // the first tower unlocks (and is allowed) at longhouse 3
    const radius = model.borderRadius(settlement);
    const edge = findLandBorderEdge(model, at, radius);

    expect(model.placeBuilding(settlement.id, edge, 'tower')).toBe(true);

    // One hex past the centre disc's own radius, in the tower's own
    // direction, is newly claimed — a level-1 tower's own satellite disc
    // now has radius 1 (one hex of reach per level, starting at level 1).
    const beyond = hexesInRadius(edge, 1).filter((c) => hexDistance(at, c) === radius + 1);
    expect(beyond.length).toBeGreaterThan(0);
    expect(beyond.some((c) => model.getTile(c.q, c.r).ownerId === settlement.id)).toBe(true);
  });

  it('refuses a new tower when the longhouse level allows none, and once the limit is reached (maxTowers)', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const spots = hexesInRadius(at, 3).filter(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    );
    expect(spots.length).toBeGreaterThan(3);

    // Longhouse 1-2: the Tower is not unlocked, no tower may stand.
    settlement.level = 2;
    expect(model.placeBuilding(settlement.id, spots[0], 'tower')).toBe(false);

    // Longhouse 3 allows exactly one.
    settlement.level = 3;
    expect(model.placeBuilding(settlement.id, spots[0], 'tower')).toBe(true);
    expect(model.placeBuilding(settlement.id, spots[1], 'tower')).toBe(false);
    expect(model.towerCoords(settlement.id)).toEqual([{ q: spots[0].q, r: spots[0].r }]);

    // Longhouse 7 allows a second; other buildings were never limited.
    settlement.level = 7;
    expect(model.placeBuilding(settlement.id, spots[1], 'tower')).toBe(true);
    expect(model.placeBuilding(settlement.id, spots[2], 'tower')).toBe(false);
    expect(model.placeBuilding(settlement.id, spots[2], 'farm')).toBe(true);
  });

  it('lets a settlement hold any number of storage houses and asks n maxed ones for the n-th Great Storehouse', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const spots = hexesInRadius(at, 3).filter(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    );
    expect(spots.length).toBeGreaterThan(6);

    settlement.level = 3; // widen the claim so the spots are reachable
    expect(model.storageHouses(settlement.id)).toEqual([]);
    const setLevel = (i: number, level: number) => {
      model.getTile(spots[i].q, spots[i].r).buildingLevel = level;
    };
    // Any number of storage houses, whatever their level.
    for (const i of [0, 1, 2]) expect(model.placeBuilding(settlement.id, spots[i], 'storagehouse')).toBe(true);
    // The 1st Great Storehouse needs 1 storage house at L25.
    expect(model.placeBuilding(settlement.id, spots[3], 'greatstorehouse')).toBe(false);
    setLevel(0, 25);
    expect(model.placeBuilding(settlement.id, spots[3], 'greatstorehouse')).toBe(true);
    // The 2nd needs 2 at L25.
    expect(model.placeBuilding(settlement.id, spots[4], 'greatstorehouse')).toBe(false);
    setLevel(1, 25);
    expect(model.placeBuilding(settlement.id, spots[4], 'greatstorehouse')).toBe(true);
    // The 3rd needs 3.
    expect(model.placeBuilding(settlement.id, spots[5], 'greatstorehouse')).toBe(false);
    setLevel(2, 25);
    expect(model.placeBuilding(settlement.id, spots[5], 'greatstorehouse')).toBe(true);
  });

  it('lets a settlement hold only one shrine in total, of any god', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const spots = hexesInRadius(at, 3).filter(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    );
    settlement.level = 3;

    expect(model.shrineCoords(settlement.id)).toEqual([]);
    expect(model.placeBuilding(settlement.id, spots[0], 'shrineofthor')).toBe(true);
    expect(model.shrineCoords(settlement.id)).toEqual([{ q: spots[0].q, r: spots[0].r }]);
    // neither another god's shrine nor a second one of the same god
    expect(model.placeBuilding(settlement.id, spots[1], 'shrineoffreyja')).toBe(false);
    expect(model.placeBuilding(settlement.id, spots[2], 'shrineofthor')).toBe(false);
    // other buildings are unaffected
    expect(model.placeBuilding(settlement.id, spots[1], 'farm')).toBe(true);
  });

  it("widens a settlement's vision discs by Odin's Ravens and shortens its builds with Wisdom", () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const spots = hexesInRadius(at, 3).filter(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    );
    settlement.level = 3;
    const before = model.visionDiscsFor(settlement)[0].radius;
    const exploredBefore = model.exploredRadius(settlement);
    expect(model.ravensRingsFor(settlement.id)).toBe(0);
    expect(model.wisdomFactor(settlement.id)).toBe(1);
    const signatureBefore = model.fogSignature();

    expect(model.placeBuilding(settlement.id, spots[0], 'odinstatue')).toBe(true);

    expect(model.odinLevel(settlement.id)).toBe(1);
    expect(model.ravensRingsFor(settlement.id)).toBe(2);
    expect(model.visionDiscsFor(settlement)[0].radius).toBe(before + 2);
    expect(model.exploredRadius(settlement)).toBe(exploredBefore + 2);
    expect(model.wisdomFactor(settlement.id)).toBeCloseTo(0.98, 9);
    expect(model.fogSignature()).not.toBe(signatureBefore);
    // it is the settlement's one shrine
    expect(model.placeBuilding(settlement.id, spots[1], 'shrineofthor')).toBe(false);

    model.getTile(spots[0].q, spots[0].r).buildingLevel = 4;
    expect(model.upgradeBuilding(settlement.id, spots[0])).toBe(true);
    expect(model.odinLevel(settlement.id)).toBe(5);
    expect(model.visionDiscsFor(settlement)[0].radius).toBe(before + 10);
    expect(model.wisdomFactor(settlement.id)).toBeCloseTo(0.9, 9);
  });

  it('reads the Odin level from a live snapshot, so Ravens follow the backend', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const snapshot = (buildings: { q: number; r: number; type: string; level: number }[]) => ({
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.capacity!,
      buildings,
    });

    model.applyServerSnapshot(settlement.id, snapshot([{ q: settlement.q + 1, r: settlement.r, type: 'odinstatue', level: 3 }]));
    expect(model.ravensRingsFor(settlement.id)).toBe(6);

    // a level-0 foundation stub grants nothing yet
    model.applyServerSnapshot(settlement.id, snapshot([{ q: settlement.q + 1, r: settlement.r, type: 'odinstatue', level: 0 }]));
    expect(model.ravensRingsFor(settlement.id)).toBe(0);
  });

  it('gives a beach camp (a beachcamp building, no Longhouse) the sight of a level-1 Longhouse, Ravens included', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    settlement.level = 0;
    const snapshot = (buildings: { q: number; r: number; type: string; level: number }[]) => ({
      level: 0,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.capacity!,
      buildings,
    });

    // a Longhouse-less settlement without a camp sees nothing
    model.applyServerSnapshot(settlement.id, snapshot([]));
    expect(model.visionDiscsFor(settlement)).toEqual([]);
    const signatureBefore = model.fogSignature();

    model.applyServerSnapshot(settlement.id, snapshot([{ q: settlement.q, r: settlement.r, type: 'beachcamp', level: 1 }]));
    expect(model.visionDiscsFor(settlement)).toEqual([{ q: settlement.q, r: settlement.r, radius: 2 }]);
    expect(model.exploredRadius(settlement)).toBe(2 + FOG_SCOUT_RING);
    expect(model.fogSignature()).not.toBe(signatureBefore);
  });

  it('gives a beach camp a claim of its own hex only (border radius 0), not the nothing of a destroyed Longhouse', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    settlement.level = 0;
    const snapshot = (buildings: { q: number; r: number; type: string; level: number }[]) => ({
      level: 0,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.capacity!,
      buildings,
    });

    model.applyServerSnapshot(settlement.id, snapshot([]));
    expect(model.borderRadius(settlement)).toBe(0);
    expect(model.claimDiscsOf(settlement.id)).toEqual([]);

    model.applyServerSnapshot(settlement.id, snapshot([{ q: settlement.q, r: settlement.r, type: 'beachcamp', level: 1 }]));
    expect(model.claimDiscsOf(settlement.id)).toEqual([{ q: settlement.q, r: settlement.r, radius: 0 }]);
    expect(model.claimedHexCount(settlement.id)).toBe(1);
  });

  it('refuses to place a tower outside the existing border, so it can only bump the shape outward, never teleport it', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    settlement.level = 3; // the tower limit must not be what refuses this
    const radius = model.borderRadius(settlement);
    const outside = findLandBorderEdge(model, at, radius + 3);

    expect(model.placeBuilding(settlement.id, outside, 'tower')).toBe(false);
    expect(model.getTile(outside.q, outside.r).ownerId).toBeUndefined();
  });

  // Regression: applyServerSnapshot (the live-mode poll path, not
  // placeBuilding's demo-only path) used to ignore Tower buildings
  // entirely — a settlement's realm border rendered as the longhouse's
  // centre disc alone no matter how many towers stood, even though the
  // backend's own claim (Settlement.Claims/ClaimDiscsFor) already counted
  // each Tower's satellite disc. That mismatch is what let the frontend
  // show a tile as "inside the realm" while the backend rejected building
  // there.
  it('applyServerSnapshot extends the claimed territory by a live Tower satellite disc, breaking the pure-hex border', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const towerAt = findLandBorderEdge(model, at, radius);

    // A level-4 tower's own satellite disc has radius 4 (TowerClaimRadius(4)
    // == 4), reaching well past the centre disc alone from a tower sitting
    // right on the border's own edge — checking only its inner radius-2 ring
    // below is a deliberately conservative subset of the true, larger disc.
    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.capacity ?? { wood: 0, stone: 0, food: 0, iron: 0 },
      buildings: [{ q: towerAt.q, r: towerAt.r, type: 'tower', level: 4 }],
    });

    const beyondCentreDisc = hexesInRadius(towerAt, 2).filter((c) => hexDistance(at, c) > radius);
    expect(beyondCentreDisc.length).toBeGreaterThan(0);
    const nowOwned = beyondCentreDisc.filter((c) => model.getTile(c.q, c.r).ownerId === settlement.id);
    expect(nowOwned.length).toBeGreaterThan(0);

    // The silhouette is no longer a pure hex-radius disc: some hexes past
    // the centre disc's radius (in the tower's direction) are owned, others
    // at the same distance elsewhere around the settlement are not.
    const untouchedFarSide = hexesInRadius(at, radius + 1).filter(
      (c) => hexDistance(at, c) === radius + 1 && !beyondCentreDisc.some((b) => b.q === c.q && b.r === c.r),
    );
    expect(untouchedFarSide.some((c) => model.getTile(c.q, c.r).ownerId !== settlement.id)).toBe(true);
  });
});

// Regression: the server derives the realm fresh from what stands
// (Settlement.ClaimDiscsFor), so a burnt or levelled-down Tower gives its
// ground back. The model used to only ever add `ownerId`, leaving the gold
// border around ground nobody claims any more.
describe('WorldModel realm shrinks when a tower falls', () => {
  type Hex = { q: number; r: number };
  const setup = () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const edge = hexRing(at, radius)[0];
    const snap = (buildings: { q: number; r: number; type: string; level: number }[]) =>
      model.applyServerSnapshot(settlement.id, {
        level: settlement.level,
        resources: settlement.resources,
        rates: settlement.rates,
        capacity: settlement.capacity ?? { wood: 0, stone: 0, food: 0, iron: 0 },
        buildings,
      });
    const owned = (c: Hex) => model.getTile(c.q, c.r).ownerId === settlement.id;
    // Ground a tower at `tower` of level `level` claims that the longhouse disc does not.
    const exclusive = (tower: Hex, level: number) =>
      hexesInRadius(tower, level).filter((c) => hexDistance(at, c) > radius);
    return { model, settlement, at, radius, edge, snap, owned, exclusive };
  };

  it('releases the ground only a vanished tower claimed, keeps what the longhouse disc covers', () => {
    const { at, radius, edge, snap, owned, exclusive } = setup();
    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 2 }]);
    const outer = exclusive(edge, 2).filter(owned);
    expect(outer.length).toBeGreaterThan(0);

    snap([]);

    expect(outer.some(owned)).toBe(false);
    for (const c of hexesInRadius(at, radius)) expect(owned(c)).toBe(true);
  });

  it('a building standing on a released hex keeps its owner', () => {
    const { edge, snap, owned, exclusive } = setup();
    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 2 }]);
    const outer = exclusive(edge, 2).filter(owned);
    const farmAt = outer[outer.length - 1];

    snap([{ q: farmAt.q, r: farmAt.r, type: 'farm', level: 1 }]);

    expect(owned(farmAt)).toBe(true);
    expect(outer.filter((c) => c.q !== farmAt.q || c.r !== farmAt.r).some(owned)).toBe(false);
  });

  it('a tower losing a level (2 to 1) releases only its outer ring', () => {
    const { edge, snap, owned, exclusive } = setup();
    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 2 }]);
    const ring2 = exclusive(edge, 2).filter((c) => hexDistance(edge, c) === 2);
    const inner = exclusive(edge, 1);
    expect(ring2.some(owned)).toBe(true);

    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 1 }]);

    expect(ring2.some(owned)).toBe(false);
    expect(inner.every(owned)).toBe(true);
  });

  it('demo razeBuilding of a tower shrinks the border', () => {
    const { model, settlement, at, owned } = setup();
    settlement.level = 3; // the first tower unlocks at longhouse 3, which also widens the disc
    const radius = model.borderRadius(settlement);
    const edge = findLandBorderEdge(model, at, radius);
    expect(model.placeBuilding(settlement.id, edge, 'tower')).toBe(true);
    const outer = hexesInRadius(edge, 1).filter((c) => hexDistance(at, c) > radius && owned(c));
    expect(outer.length).toBeGreaterThan(0);

    expect(model.razeBuilding(settlement.id, edge)).toBe(true);

    expect(outer.some(owned)).toBe(false);
    expect(owned(at)).toBe(true);
  });

  it('demo razeBuilding takes one level: a level-2 tower keeps standing at level 1 and releases only its outer ring', () => {
    const { model, settlement, edge, snap, owned, exclusive } = setup();
    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 2 }]);
    const ring2 = exclusive(edge, 2).filter((c) => hexDistance(edge, c) === 2);
    const inner = exclusive(edge, 1);
    expect(ring2.some(owned)).toBe(true);

    expect(model.razeBuilding(settlement.id, edge)).toBe(true);

    const tile = model.getTile(edge.q, edge.r);
    expect(tile.buildingType).toBe('tower');
    expect(tile.buildingLevel).toBe(1);
    expect(ring2.some(owned)).toBe(false);
    expect(inner.every(owned)).toBe(true);
  });

  it('demo razeBuilding removes the building only at level 1 and never touches the longhouse', () => {
    const { model, settlement, at, snap } = setup();
    const farm = hexRing(at, 1)[0];
    snap([{ q: farm.q, r: farm.r, type: 'farm', level: 2 }]);

    expect(model.razeBuilding(settlement.id, farm)).toBe(true);
    expect(model.getTile(farm.q, farm.r)).toMatchObject({ buildingType: 'farm', buildingLevel: 1 });
    expect(model.razeBuilding(settlement.id, farm)).toBe(true);
    expect(model.getTile(farm.q, farm.r).buildingType).toBeUndefined();

    expect(model.getTile(at.q, at.r).buildingType).toBe('longhouse');
    expect(model.razeBuilding(settlement.id, at)).toBe(false);
    expect(model.getTile(at.q, at.r).buildingType).toBe('longhouse');
  });

  it('explored ground stays explored after the realm shrinks', () => {
    const { model, edge, snap, exclusive } = setup();
    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 3 }]);
    const seen = exclusive(edge, 3).filter((c) => model.isExplored(c.q, c.r));
    expect(seen.length).toBeGreaterThan(0);

    snap([]);

    expect(seen.every((c) => model.isExplored(c.q, c.r))).toBe(true);
  });

  it("never clears a building hex another settlement owns", () => {
    const { model, edge, snap, owned, exclusive } = setup();
    const theirs = exclusive(edge, 2)[0];
    const tile = model.getTile(theirs.q, theirs.r);
    tile.ownerId = 'neighbour';
    tile.buildingType = 'farm';
    snap([{ q: edge.q, r: edge.r, type: 'tower', level: 2 }]);
    expect(owned(theirs)).toBe(false);

    snap([]);

    expect(model.getTile(theirs.q, theirs.r).ownerId).toBe('neighbour');
  });
});

describe('WorldModel applyServerSnapshot renders every backend building type', () => {
  it('places a lumberjack and a quarry from a snapshot, not just the pre-existing types', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const lumberjackCoord = { q: at.q + 1, r: at.r };
    const quarryCoord = { q: at.q, r: at.r + 1 };

    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [
        { q: lumberjackCoord.q, r: lumberjackCoord.r, type: 'lumberjack', level: 1 },
        { q: quarryCoord.q, r: quarryCoord.r, type: 'quarry', level: 1 },
      ],
    });

    expect(model.getTile(lumberjackCoord.q, lumberjackCoord.r).buildingType).toBe('lumberjack');
    expect(model.getTile(quarryCoord.q, quarryCoord.r).buildingType).toBe('quarry');
  });

  it('places a barracks, fishing hut and sawmill from a snapshot', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const coords = neighbors(at).slice(0, 3);

    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [
        { q: coords[0].q, r: coords[0].r, type: 'barracks', level: 1 },
        { q: coords[1].q, r: coords[1].r, type: 'fishinghut', level: 1 },
        { q: coords[2].q, r: coords[2].r, type: 'sawmill', level: 1 },
      ],
    });

    expect(model.getTile(coords[0].q, coords[0].r).buildingType).toBe('barracks');
    expect(model.getTile(coords[1].q, coords[1].r).buildingType).toBe('fishinghut');
    expect(model.getTile(coords[2].q, coords[2].r).buildingType).toBe('sawmill');
  });
});

// Issue #97: the backend now stakes a level-0 foundation for a brand-new
// building the instant it's queued (Settlement.Enqueue), rather than the
// frontend having to derive "under construction" from the separate build
// queue — so a snapshot's `buildings` array is the single source of truth
// for what should render on a hex, completed or not.
describe('WorldModel applyServerSnapshot renders under-construction buildings', () => {
  it('shows a queued buildings level-0 foundation, then its completed level, then clears it once cancelled/gone', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const coord = { q: at.q + 1, r: at.r };

    const snapshot = (buildings: { q: number; r: number; type: string; level: number }[]) => ({
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings,
    });

    model.applyServerSnapshot(settlement.id, snapshot([{ q: coord.q, r: coord.r, type: 'farm', level: 0 }]));
    let tile = model.getTile(coord.q, coord.r);
    expect(tile.buildingType).toBe('farm');
    expect(tile.buildingLevel).toBe(0);

    model.applyServerSnapshot(settlement.id, snapshot([{ q: coord.q, r: coord.r, type: 'farm', level: 1 }]));
    tile = model.getTile(coord.q, coord.r);
    expect(tile.buildingType).toBe('farm');
    expect(tile.buildingLevel).toBe(1);

    model.applyServerSnapshot(settlement.id, snapshot([]));
    tile = model.getTile(coord.q, coord.r);
    expect(tile.buildingType).toBeUndefined();
    expect(tile.buildingLevel).toBeUndefined();
  });
});

// The first owned hex matching `predicate`, or throws — same "pick a
// different seed if this starts failing" shape as findLandBorderEdge above.
function findOwnedHex(
  model: WorldModel,
  settlement: ReturnType<WorldModel['foundSettlement']>,
  radius: number,
  predicate: (c: AxialCoord) => boolean,
): AxialCoord {
  for (const c of hexesInRadius({ q: settlement.q, r: settlement.r }, radius)) {
    if (model.getTile(c.q, c.r).ownerId === settlement.id && predicate(c)) return c;
  }
  throw new Error('no matching owned hex found — pick a different test seed');
}

describe('WorldModel.applyServerSnapshot — merged fisher hut', () => {
  it('shows a stale stored fisherhut as a fishinghut', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const coord = neighbors(at)[0];

    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [{ q: coord.q, r: coord.r, type: 'fisherhut', level: 3 }],
    });

    const tile = model.getTile(coord.q, coord.r);
    expect(tile.buildingType).toBe('fishinghut');
    expect(tile.buildingLevel).toBe(3);
  });
});

describe('WorldModel.placeBuilding — fishing hut and sawmill', () => {
  it('places a fishing hut directly on a coastal-water hex, like the fishing hut/harbour', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    // A settlement's *founding* spot is guaranteed no sea within two hexes
    // (findLandfall/the backend's FindStartPositions both enforce this), so
    // a level-1 realm (claimRadiusForLevel(1) === 2) never actually reaches
    // the coast — levelling up first grows the claimed radius far enough to
    // reach real coastal water, same as a settlement would need to in play.
    settlement.level = 6;
    model.claimTerritory(settlement.id);
    const radius = model.borderRadius(settlement);
    const coastal = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).isCoastalWater === true);

    expect(model.placeBuilding(settlement.id, coastal, 'fishinghut')).toBe(true);
    expect(model.getTile(coastal.q, coastal.r).buildingType).toBe('fishinghut');
  });

  it('refuses a fishing hut on plain land, even a buildable Grass hex', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const grass = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === 'grass' && model.getTile(c.q, c.r).buildingType === undefined);

    expect(model.placeBuilding(settlement.id, grass, 'fishinghut')).toBe(false);
    expect(model.getTile(grass.q, grass.r).buildingType).toBeUndefined();
  });

  it('places a Shrine of Njörd on coastal water only, never on land', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    settlement.level = 6;
    model.claimTerritory(settlement.id);
    const radius = model.borderRadius(settlement);
    const grass = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === 'grass' && model.getTile(c.q, c.r).buildingType === undefined);
    const coastal = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).isCoastalWater === true);

    expect(model.placeBuilding(settlement.id, grass, 'shrineofnjord')).toBe(false);
    expect(model.getTile(grass.q, grass.r).buildingType).toBeUndefined();
    expect(model.placeBuilding(settlement.id, coastal, 'shrineofnjord')).toBe(true);
    expect(model.getTile(coastal.q, coastal.r).buildingType).toBe('shrineofnjord');
  });

  it('places a sawmill directly on a straight or bend river tile', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const grass = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === 'grass' && model.getTile(c.q, c.r).buildingType === undefined);
    model.setRiverTiles([riverTile(grass, 'bend')]);

    expect(model.placeBuilding(settlement.id, grass, 'sawmill')).toBe(true);
    expect(model.getTile(grass.q, grass.r).buildingType).toBe('sawmill');
  });

  it.each(['forest', 'sand'] as const)('places a sawmill on a river over %s: the river replaces the ground under it', (ground) => {
    // Regression: the mills were held to grass under the river, so a river over any other ground refused them.
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const hex = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === ground && model.getTile(c.q, c.r).buildingType === undefined);
    model.setRiverTiles([riverTile(hex, 'straight')]);

    expect(model.placeBuilding(settlement.id, hex, 'sawmill')).toBe(true);
    expect(model.getTile(hex.q, hex.r).buildingType).toBe('sawmill');
  });

  it('refuses a sawmill on plain grass with no river at all', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const grass = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === 'grass' && model.getTile(c.q, c.r).buildingType === undefined);

    expect(model.placeBuilding(settlement.id, grass, 'sawmill')).toBe(false);
    expect(model.getTile(grass.q, grass.r).buildingType).toBeUndefined();
  });

  it.each(['spring', 'confluence', 'mouth'] as const)(
    'refuses a sawmill on a %s river tile — only straight/bend have matching art',
    (shape) => {
      const model = new WorldModel(20260825);
      const { settlement } = foundLandedSettlement(model);
      const radius = model.borderRadius(settlement);
      const grass = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === 'grass' && model.getTile(c.q, c.r).buildingType === undefined);
      model.setRiverTiles([riverTile(grass, shape)]);

      expect(model.placeBuilding(settlement.id, grass, 'sawmill')).toBe(false);
      expect(model.getTile(grass.q, grass.r).buildingType).toBeUndefined();
    },
  );
});

describe('WorldModel.tick', () => {
  // Regression: tick() used to add rate*dtHours to each resource with no
  // upper bound, so a long-idle tab (or a big elapsed-time jump) could push
  // the HUD's displayed stock above the settlement's storage cap — visible
  // as a number like "3,760/3,750" that then snapped back down to the cap
  // on the next server sync. tick() must clamp to storageCapForDisplay, the
  // same cap the backend's ResourcePool.Adjust enforces.
  it('never lets a resource exceed the settlement storage cap, even after a large elapsed time', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const cap = model.storageCapForDisplay(settlement.id);
    settlement.resources.wood = cap.wood - 1;

    model.tick(performance.now() + 1000 * 60 * 60 * 24); // simulate a day of elapsed time

    expect(settlement.resources.wood).toBe(cap.wood);
    expect(settlement.resources.stone).toBeLessThanOrEqual(cap.stone);
    expect(settlement.resources.food).toBeLessThanOrEqual(cap.food);
    expect(settlement.resources.iron).toBeLessThanOrEqual(cap.iron);
  });
});

describe('WorldModel longhouse placement', () => {
  it('refuses to place a longhouse on an otherwise-buildable owned hex — founding is the only source of one', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const edge = findLandBorderEdge(model, at, radius);

    expect(model.placeBuilding(settlement.id, edge, 'longhouse')).toBe(false);
    expect(model.getTile(edge.q, edge.r).buildingType).toBeUndefined();
  });
});

// A minimal RiverTile, filling in only the shape this test cares about —
// setRiverTiles never looks at inDirections/outDirection.
function riverTile(at: AxialCoord, shape: RiverTile['shape']): RiverTile {
  return { q: at.q, r: at.r, shape, inDirections: [], outDirection: null };
}

describe('WorldModel.riverMouthHexKeys / riverRevision', () => {
  it('lists exactly the mouth tiles, of any width, and nothing else', () => {
    const model = new WorldModel(20260825);
    model.setRiverTiles([
      riverTile({ q: 1, r: 2 }, 'mouth'),
      { ...riverTile({ q: 3, r: 4 }, 'mouth'), width: 'stream' },
      riverTile({ q: 5, r: 6 }, 'straight'),
      riverTile({ q: 7, r: 8 }, 'bend'),
    ]);
    // Same packing as the bake worker's hexKey.
    const key = (q: number, r: number) => ((((q | 0) + 0x8000) << 16) | (((r | 0) + 0x8000) & 0xffff)) | 0;
    expect(model.riverMouthHexKeys().sort()).toEqual([key(1, 2), key(3, 4)].sort());
  });

  it('bumps riverRevision whenever the river set is replaced', () => {
    const model = new WorldModel(20260825);
    const before = model.riverRevision;
    model.setRiverTiles([riverTile({ q: 1, r: 2 }, 'mouth')]);
    expect(model.riverRevision).toBeGreaterThan(before);
    const after = model.riverRevision;
    model.setRiverTiles([]);
    expect(model.riverRevision).toBeGreaterThan(after);
    expect(model.riverMouthHexKeys()).toEqual([]);
  });
});

// Which art family/orientation a Sawmill/Crop Mill renders with is
// textures.ts's riverBuildingArtFor now (a pure function, unit-tested there
// against real in/out directions) — WorldModel no longer has its own
// sawmillArtVariantOf query for it.

describe('WorldModel.islandFootprint', () => {
  it('covers a whole production-size island, so its label clears the real bottom edge', () => {
    // About the footprint, not the mountains: version 1 keeps the scan of twelve production-size islands cheap.
    const model = new WorldModel(20260824, { ...DEFAULT_GENERATION, generationVersion: GENERATION_V1 });
    const islands = enumerateIslands({ seed: 20260824, generation: model.generation }, model.generation.worldRadius);
    const footprints = islands.slice(0, 12).map((island) => model.islandFootprint(island).length);
    // Islands are 1.5k-40k tiles; a footprint capped at a few hundred would put labels inside them.
    expect(Math.max(...footprints)).toBeGreaterThan(3000);
  });
});

describe('WorldModel.seaFacingDirectionOf', () => {
  // Found by search rather than pinned to coordinates: the first coastal land hex near the
  // nearest island to the origin with exactly one sea neighbour (and one with none).
  function findByNeighbourSeaCount(model: WorldModel, count: number): AxialCoord {
    const start = model.findLandfall({ q: 0, r: 0 });
    if (!start) throw new Error('no land in reach of the origin for this seed — pick a different test seed');
    for (let radius = 0; radius <= 200; radius++) {
      for (const c of hexRing(start, radius)) {
        if (!model.isLand(c.q, c.r)) continue;
        if (neighbors(c).filter((n) => !model.isLand(n.q, n.r)).length === count) return c;
      }
    }
    throw new Error(`no land hex with exactly ${count} sea neighbours found — pick a different test seed`);
  }

  it('finds the real sea neighbour of a coastal tile', () => {
    // Originally reproduced a real in-game bug where a mouth tile rendered a straight line
    // toward the inflow's geometric opposite instead of curving toward the actual sea
    // neighbour.
    const model = new WorldModel(783131215);
    const coastal = findByNeighbourSeaCount(model, 1);
    const seaIndex = neighbors(coastal).findIndex((n) => !model.isLand(n.q, n.r));
    expect(model.seaFacingDirectionOf(coastal)).toBe(['E', 'NE', 'NW', 'W', 'SW', 'SE'][seaIndex]);
  });

  it('returns null when no neighbour is sea', () => {
    const model = new WorldModel(783131215);
    expect(model.seaFacingDirectionOf(findByNeighbourSeaCount(model, 0))).toBeNull();
  });
});

describe('WorldModel.springShapeAt', () => {
  it('matches the standalone springMountainShapeAt for the same coordinate/seed', () => {
    // Regression coverage for a bug where the live map hardcoded every
    // Spring river tile to the 'corrie' shape — WorldModel now delegates to
    // the exact same seed-hash mirror of the backend's
    // TerrainSampler.SpringMountainShapeAt that generateTile/variantAt
    // already use elsewhere, rather than picking one shape for everything.
    const model = new WorldModel(783131215);
    for (const at of [
      { q: 0, r: 0 },
      { q: -70, r: -31 },
      { q: 12, r: -5 },
      { q: -3, r: 8 },
    ]) {
      const expected = springMountainShapeAt(at.q, at.r, { seed: model.seed, generation: model.generation });
      expect(model.springShapeAt(at)).toBe(expected === 2 ? 'saddleback' : 'corrie');
    }
  });

  it('actually uses both spring-capable shapes across coordinates, not just one', () => {
    const model = new WorldModel(783131215);
    const shapes = new Set<string>();
    for (let q = 0; q < 40; q++) {
      shapes.add(model.springShapeAt({ q, r: 0 }));
    }
    expect(shapes).toEqual(new Set(['corrie', 'saddleback']));
  });
});

// Scans a run of island centres for one whose soilAt (a pure hash — see
// worldGenerator.ts's own doc comment) is the requested crop, rather than a
// hardcoded coordinate — same "search, don't pin a magic value" reasoning
// SoilAt_produces_both_crops_over_a_sample_of_island_centres uses on the
// backend.
function findIslandCentreWithSoil(seed: number, soil: 'wheat' | 'pumpkin'): AxialCoord {
  for (let q = 0; q < 200; q++) {
    const centre = { q, r: 0 };
    if (soilAt(centre.q, centre.r, { seed, generation: DEFAULT_GENERATION }) === soil) return centre;
  }
  throw new Error(`no ${soil} island centre found in sample range for seed ${seed}`);
}

describe('WorldModel.soilForSettlement / soilAtIslandCentre', () => {
  it('soilAtIslandCentre matches the standalone soilAt for the same coordinate/seed', () => {
    const model = new WorldModel(11);
    for (const centre of [
      { q: 0, r: 0 },
      { q: 15, r: -8 },
      { q: -20, r: 4 },
    ]) {
      const expected = soilAt(centre.q, centre.r, { seed: model.seed, generation: model.generation });
      expect(model.soilAtIslandCentre(centre)).toBe(expected);
    }
  });

  it('soilForSettlement resolves through the settlement’s stored islandId against listIslands', () => {
    const model = new WorldModel(11);
    const centre = { q: 15, r: -8 };
    model.setIslands([{ id: 'isl-1', name: 'Testisle', q: centre.q, r: centre.r }]);
    const settlement = model.registerSettlement({
      id: 'stl-1',
      ownerId: 'p1',
      ownerName: 'Tester',
      name: 'Testerhold',
      q: 0,
      r: 0,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'isl-1',
    });

    expect(model.soilForSettlement(settlement.id)).toBe(model.soilAtIslandCentre(centre));
  });

  it('is undefined for a settlement with no islandId (a bare demo founding)', () => {
    const model = new WorldModel(11);
    const { settlement } = foundLandedSettlement(model);
    expect(model.soilForSettlement(settlement.id)).toBeUndefined();
  });

  it('is undefined when the islandId does not match any known island', () => {
    const model = new WorldModel(11);
    const settlement = model.registerSettlement({
      id: 'stl-2',
      ownerId: 'p1',
      ownerName: 'Tester',
      name: 'Testerhold',
      q: 0,
      r: 0,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
      islandId: 'does-not-exist',
    });

    expect(model.soilForSettlement(settlement.id)).toBeUndefined();
  });
});

describe('WorldModel.placeBuilding — farm soil gate', () => {
  it('refuses a new PumpkinFarm on a Wheat-soil island', () => {
    const model = new WorldModel(11);
    const { settlement, at } = foundLandedSettlement(model);
    const centre = findIslandCentreWithSoil(model.seed, 'wheat');
    settlement.islandId = 'isl-wheat';
    model.setIslands([{ id: 'isl-wheat', name: 'Wheatisle', q: centre.q, r: centre.r }]);

    const spot = hexesInRadius(at, model.borderRadius(settlement)).find(
      (c) => isEmptyGrass(model, c),
    );
    if (!spot) throw new Error('no empty land near founding — pick a different test seed');

    expect(model.placeBuilding(settlement.id, spot, 'pumpkinfarm')).toBe(false);
  });

  it('accepts a new PumpkinFarm on a Pumpkin-soil island', () => {
    const model = new WorldModel(11);
    const { settlement, at } = foundLandedSettlement(model);
    const centre = findIslandCentreWithSoil(model.seed, 'pumpkin');
    settlement.islandId = 'isl-pumpkin';
    model.setIslands([{ id: 'isl-pumpkin', name: 'Pumpkinisle', q: centre.q, r: centre.r }]);

    const spot = hexesInRadius(at, model.borderRadius(settlement)).find(
      (c) => isEmptyGrass(model, c),
    );
    if (!spot) throw new Error('no empty land near founding — pick a different test seed');

    expect(model.placeBuilding(settlement.id, spot, 'pumpkinfarm')).toBe(true);
  });

  it('accepts a new Farm on a Wheat-soil island', () => {
    const model = new WorldModel(11);
    const { settlement, at } = foundLandedSettlement(model);
    const centre = findIslandCentreWithSoil(model.seed, 'wheat');
    settlement.islandId = 'isl-wheat';
    model.setIslands([{ id: 'isl-wheat', name: 'Wheatisle', q: centre.q, r: centre.r }]);

    const spot = hexesInRadius(at, model.borderRadius(settlement)).find(
      (c) => isEmptyGrass(model, c),
    );
    if (!spot) throw new Error('no empty land near founding — pick a different test seed');

    expect(model.placeBuilding(settlement.id, spot, 'farm')).toBe(true);
  });

  it('refuses a new Farm on a Pumpkin-soil island', () => {
    const model = new WorldModel(11);
    const { settlement, at } = foundLandedSettlement(model);
    const centre = findIslandCentreWithSoil(model.seed, 'pumpkin');
    settlement.islandId = 'isl-pumpkin';
    model.setIslands([{ id: 'isl-pumpkin', name: 'Pumpkinisle', q: centre.q, r: centre.r }]);

    const spot = hexesInRadius(at, model.borderRadius(settlement)).find(
      (c) => isEmptyGrass(model, c),
    );
    if (!spot) throw new Error('no empty land near founding — pick a different test seed');

    expect(model.placeBuilding(settlement.id, spot, 'farm')).toBe(false);
  });

  it('allows PumpkinFarm when the settlement has no resolvable island (permissive default)', () => {
    const model = new WorldModel(11);
    const { settlement, at } = foundLandedSettlement(model);

    const spot = hexesInRadius(at, model.borderRadius(settlement)).find(
      (c) => isEmptyGrass(model, c),
    );
    if (!spot) throw new Error('no empty land near founding — pick a different test seed');

    expect(model.placeBuilding(settlement.id, spot, 'pumpkinfarm')).toBe(true);
  });
});

function key(c: AxialCoord): string {
  return `${c.q},${c.r}`;
}

// landing-page-defects.md L5: the pre-founding preview's old cull was a
// hexDistance disc, which draws whatever land falls inside it — including a
// second, unrelated island. `floodFillLandmass` is the membership half of
// the fix, tested here against a synthetic `isLand` predicate rather than a
// real world seed — same "pure logic, tested directly" reasoning
// HexMapRenderer.test.ts already applies to previewFitZoom/worldLayerOrder,
// and it sidesteps having to go hunting for a seed that happens to produce
// two islands in exactly the right places.
describe('floodFillLandmass', () => {
  it('returns only the previewed island — a second island within PREVIEW_ISLAND_RADIUS is excluded', () => {
    const center: AxialCoord = { q: 0, r: 0 };
    const previewedIsland = hexesInRadius(center, 2);
    // Centred 6 hexes away — within PREVIEW_ISLAND_RADIUS (7) of `center`,
    // so the old (pre-L5) disc rule would have drawn it too.
    const otherIslandCenter: AxialCoord = { q: 6, r: 0 };
    expect(hexDistance(center, otherIslandCenter)).toBeLessThanOrEqual(PREVIEW_ISLAND_RADIUS);
    const otherIsland = hexesInRadius(otherIslandCenter, 2);
    const land = new Set([...previewedIsland, ...otherIsland].map(key));

    // Confirms the bug this guards against: the old radius-disc rule (still
    // `previewIslandFallback`'s own safety-bound fallback, and still half
    // of `previewCropTiles`'s own intersection today) really does pull in
    // the other island for this layout when used alone, with no membership
    // check.
    const oldRuleTiles = hexesInRadius(center, PREVIEW_ISLAND_RADIUS).filter((c) => land.has(key(c)));
    expect(oldRuleTiles.some((c) => otherIsland.some((o) => o.q === c.q && o.r === c.r))).toBe(true);

    const tiles = floodFillLandmass(center, (c) => land.has(key(c)), PREVIEW_ISLAND_FLOOD_MAX_RADIUS)!;
    const tileKeys = new Set(tiles.map(key));
    for (const c of previewedIsland) expect(tileKeys.has(key(c))).toBe(true);
    for (const c of otherIsland) expect(tileKeys.has(key(c))).toBe(false);
  });

  it('is empty when the centre itself is not land', () => {
    expect(floodFillLandmass({ q: 0, r: 0 }, () => false, PREVIEW_ISLAND_FLOOD_MAX_RADIUS)).toEqual([]);
  });

  it('finds the whole landmass when it stays within the safety bound', () => {
    const center: AxialCoord = { q: 0, r: 0 };
    const island = new Set(hexesInRadius(center, 5).map(key));
    const tiles = floodFillLandmass(center, (c) => island.has(key(c)), PREVIEW_ISLAND_FLOOD_MAX_RADIUS)!;
    expect(tiles).toHaveLength(island.size);
  });

  it('returns null (rather than a silently truncated island) once a reachable tile would sit past the safety bound', () => {
    // An unbroken landmass everywhere is exactly the pathological case
    // PREVIEW_ISLAND_FLOOD_MAX_RADIUS exists to catch — see that constant's
    // own doc comment on WorldModel.ts.
    expect(floodFillLandmass({ q: 0, r: 0 }, () => true, PREVIEW_ISLAND_FLOOD_MAX_RADIUS)).toBeNull();
  });
});

describe('WorldModel.previewIslandTiles', () => {
  it('falls back to the old radius-disc rule when the flood fill hits its safety bound, instead of hanging or truncating silently', () => {
    const model = new WorldModel(1);
    // An unbroken landmass everywhere — the pathological case the safety
    // bound (PREVIEW_ISLAND_FLOOD_MAX_RADIUS) exists to catch. Overriding
    // the public `isLand` on this one instance (rather than hunting for a
    // real seed that happens to produce a 24+ hex landmass) keeps this test
    // fast and deterministic.
    model.isLand = () => true;
    const tiles = model.previewIslandTiles({ q: 0, r: 0 });
    const expected = hexesInRadius({ q: 0, r: 0 }, PREVIEW_ISLAND_RADIUS);
    expect(tiles).toHaveLength(expected.length);
  });

  it('caches its result per centre — a second call for the same centre does no further flood-filling', () => {
    const model = new WorldModel(1);
    let calls = 0;
    const realIsLand = model.isLand.bind(model);
    model.isLand = (q: number, r: number) => {
      calls++;
      return realIsLand(q, r);
    };
    const center = { q: 0, r: 0 };
    const first = model.previewIslandTiles(center);
    const callsAfterFirst = calls;
    expect(callsAfterFirst).toBeGreaterThan(0);
    const second = model.previewIslandTiles(center);
    expect(second).toBe(first); // same cached array, not just equal content
    expect(calls).toBe(callsAfterFirst);
  });
});

// landing-page-defects.md L4/L5's own corrected fix: `previewCropTiles` is
// what `rebuildTerrain`'s preview cull and `settlementCameraOrigin`'s L4
// camera fit actually use, and it is an INTERSECTION of two things that
// each get one part of the picture right on their own and wrong on their
// own:
//   - `previewIslandTiles` (landmass membership alone) correctly excludes a
//     foreign island, but places no bound on how big the previewed
//     island's own crop can be — an island can run to dozens of hexes,
//     which (an earlier draft of this fix found out the hard way, by
//     regressing it) is too big to read at any usable zoom beside the hero
//     column: previewFitZoom's own minZoom clamp (see its call site in
//     settlementCameraOrigin) then rescues an under-sized zoom back up
//     to minZoom, which re-introduces overflow past the viewport edge —
//     the exact bleed the coordinator's screenshot review caught.
//   - The old pre-L5 radius disc alone correctly bounds the crop's size,
//     but draws a foreign island's land within the same radius too.
// Both properties are asserted together below, and in the same test where
// it's meaningful (an island that is both foreign *and* oversized), since
// either bug alone can hide the other if only one is checked.
describe('WorldModel.previewCropTiles', () => {
  it('keeps the requested radius when the flood fill hits its safety bound, rather than the landing radius', () => {
    // A centre on an island that reaches past PREVIEW_ISLAND_FLOOD_MAX_RADIUS: the showcase frame's
    // 34-hex crop used to come back as the landing page's 7-hex disc.
    const model = new WorldModel(1);
    model.isLand = () => true;
    const center = { q: 0, r: 0 };
    expect(model.previewCropTiles(center, 34)).toHaveLength(hexesInRadius(center, 34).length);
    expect(model.previewCropTiles(center)).toHaveLength(hexesInRadius(center, PREVIEW_ISLAND_RADIUS).length);
  });

  it('excludes a foreign island within PREVIEW_ISLAND_RADIUS — the L5 property', () => {
    const model = new WorldModel(1);
    const center: AxialCoord = { q: 0, r: 0 };
    const otherIslandCenter: AxialCoord = { q: 6, r: 0 };
    expect(hexDistance(center, otherIslandCenter)).toBeLessThanOrEqual(PREVIEW_ISLAND_RADIUS);
    const previewedIsland = new Set(hexesInRadius(center, 2).map(key));
    const otherIsland = hexesInRadius(otherIslandCenter, 2);
    const land = new Set([...previewedIsland, ...otherIsland.map(key)]);
    model.isLand = (q: number, r: number) => land.has(key({ q, r }));

    const tiles = model.previewCropTiles(center);
    const tileKeys = new Set(tiles.map(key));
    for (const c of otherIsland) expect(tileKeys.has(key(c))).toBe(false);
    for (const k of previewedIsland) expect(tileKeys.has(k)).toBe(true);
  });

  it('never returns a tile beyond PREVIEW_ISLAND_RADIUS, even for an island that is actually much bigger — the L4 property', () => {
    const model = new WorldModel(1);
    // An unbroken landmass everywhere, same trick `previewIslandTiles`'s own
    // safety-bound test uses — stands in for a real island bigger than the
    // crop radius (WorldGenerationOptions allows islands well past 7 hexes
    // across) without needing to hunt for a specific seed.
    model.isLand = () => true;
    const center: AxialCoord = { q: 0, r: 0 };

    const tiles = model.previewCropTiles(center);
    for (const c of tiles) {
      expect(hexDistance(center, c)).toBeLessThanOrEqual(PREVIEW_ISLAND_RADIUS);
    }
    // The crop is capped, not merely "usually small" — it's exactly the
    // full disc when every tile in range is land, matching the mockup's
    // deliberately small framing (docs/design/img/but_building_on_map.png)
    // rather than "however big the connected landmass actually is".
    expect(tiles).toHaveLength(hexesInRadius(center, PREVIEW_ISLAND_RADIUS).length);
  });

  it('takes an optional wider radius, served from the same cached landmass without truncation', () => {
    const model = new WorldModel(1);
    const center: AxialCoord = { q: 0, r: 0 };
    // A finite island (an unbroken one would hit the flood-fill bound and fall back to the narrow radius).
    model.isLand = (q: number, r: number) => hexDistance(center, { q, r }) <= 30;
    const wide = 11;
    expect(PREVIEW_ISLAND_FLOOD_MAX_RADIUS).toBeGreaterThan(wide);
    // Narrow first, so a radius-keyed cache would hand the wide call a truncated set.
    expect(model.previewCropTiles(center)).toHaveLength(hexesInRadius(center, PREVIEW_ISLAND_RADIUS).length);
    expect(model.previewCropTiles(center, wide)).toHaveLength(hexesInRadius(center, wide).length);
  });

  it('both at once: a foreign, also-oversized island neither leaks in nor gets the crop drawn past its own radius', () => {
    const model = new WorldModel(1);
    const center: AxialCoord = { q: 0, r: 0 };
    // The previewed "island" and the foreign one are both unbroken
    // landmasses, separated only by one ring of sea at exactly
    // PREVIEW_ISLAND_RADIUS + 3 from `center` (comfortably past the crop
    // radius, so it can't leak in by radius alone either) — this is the
    // single scenario that would fail if either half of the intersection
    // were dropped.
    const seaRingDistance = PREVIEW_ISLAND_RADIUS + 3;
    model.isLand = (q: number, r: number) => hexDistance(center, { q, r }) !== seaRingDistance;

    const tiles = model.previewCropTiles(center);
    for (const c of tiles) {
      expect(hexDistance(center, c)).toBeLessThanOrEqual(PREVIEW_ISLAND_RADIUS);
    }
    // Nothing from beyond the sea ring (the "foreign" side) is included —
    // it's cut off by radius alone here, but see the first test in this
    // block for the case where radius alone would not have caught it.
    for (const c of tiles) {
      expect(hexDistance(center, c)).toBeLessThan(seaRingDistance);
    }
  });
});


// The app's demo seed until the island-density change (stores/world.ts's DEMO_SEED is now 20260905).
const DEMO_SEED = 20260824;

function foundLandedSettlementAt(model: WorldModel, seedHex: AxialCoord) {
  const at = model.findLandfall(seedHex);
  if (!at) throw new Error('no land found near this hex for this seed — pick a different test seed');
  return { settlement: model.foundSettlement('p1', 'Tester', 'Testerhold', at), at };
}

/**
 * Test-only stand-in for the removed `WorldModel.findGiantAnchor`: the
 * nearest hex to `home` `canPlaceGiant` would accept, searched outward
 * ring-by-ring. Giant placement v2 places giants through `placeGiantsForIsland`
 * (`giantPlacement.ts`'s `placeGiants`, which needs real Mountain/Grass/
 * Forest terrain and an island large enough to qualify) rather than "nearest
 * grass/forest clearing to home", so these `placeGiant`/`canPlaceGiant`
 * mechanics tests just need *some* valid anchor to exercise against — this
 * gives them one without depending on production code that no longer exists.
 */
function findValidGiantAnchor(
  model: WorldModel,
  home: AxialCoord,
  minRadius = 3,
  maxRadius = 40,
  accept: (anchor: AxialCoord) => boolean = () => true,
): AxialCoord | null {
  for (let radius = minRadius; radius <= maxRadius; radius++) {
    for (const c of hexRing(home, radius)) {
      if (model.canPlaceGiant(c) && accept(c)) return c;
    }
  }
  return null;
}

describe('WorldModel.placeGiant / canPlaceGiant', () => {
  it('accepts a valid anchor: tags all 7 covered hexes with the right family/anchor/part', () => {
    const model = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    const anchor = findValidGiantAnchor(model, at);
    expect(anchor).not.toBeNull();

    expect(model.canPlaceGiant(anchor!)).toBe(true);
    expect(model.placeGiant(anchor!, 'giantmountain')).toBe(true);

    for (const { coord, part } of giantCoverage(anchor!)) {
      const tile = model.getTile(coord.q, coord.r);
      expect(tile.giant).toBeDefined();
      expect(tile.giant!.family).toBe('giantmountain');
      expect(tile.giant!.anchor).toEqual(anchor);
      expect(tile.giant!.part).toBe(part);
      // Any covered hex is left as (or flattened to) grass — never forest,
      // so no tree top draws through the giant's own art.
      expect(tile.terrain).not.toBe('forest');
    }
  });

  it("every covered hex uses the anchor tile's own orientation when none is given", () => {
    const model = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    const anchor = findValidGiantAnchor(model, at)!;
    const expectedOrientation = model.getTile(anchor.q, anchor.r).orientation;

    model.placeGiant(anchor, 'giantmountain');

    for (const { coord } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).giant?.orientation).toBe(expectedOrientation);
    }
  });

  it("an explicit orientation overrides the anchor tile's own", () => {
    const model = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    const anchor = findValidGiantAnchor(model, at)!;

    model.placeGiant(anchor, 'giantmountain', 'W');

    for (const { coord } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).giant?.orientation).toBe('W');
    }
  });

  it('converts a covered Forest hex to Grass, in both the Tile and the pure terrain cache', () => {
    const model = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    const anchor = findValidGiantAnchor(model, at)!;
    const forestCovered = giantCoverage(anchor).find(
      (c) => model.getTile(c.coord.q, c.coord.r).terrain === 'forest',
    );
    // Not every seed/anchor combination covers a Forest hex — skip the
    // assertion (rather than fail the seed choice itself) if this one
    // happens not to.
    if (!forestCovered) return;

    model.placeGiant(anchor, 'giantmountain');

    expect(model.getTile(forestCovered.coord.q, forestCovered.coord.r).terrain).toBe('grass');
    // isLand()/terrainOf() (the pure terrain cache) must agree, not just the
    // materialised Tile — see placeGiant's own comment on why it updates both.
    expect(model.terrainOf(forestCovered.coord.q, forestCovered.coord.r)).toBe('grass');
  });

  it('rejects an anchor whose footprint includes sea', () => {
    const model = new WorldModel(DEMO_SEED);
    const anchor: AxialCoord = { q: 500, r: 500 };
    const seaNeighbour = neighbors(anchor)[0];
    // Force every covered hex to read as grass except one, which reads sea
    // — isolates "the footprint includes sea" as the only possible reason
    // this anchor gets rejected.
    model.terrainOf = (q: number, r: number) => (q === seaNeighbour.q && r === seaNeighbour.r ? 'sea' : 'grass');

    expect(model.canPlaceGiant(anchor)).toBe(false);
    expect(model.placeGiant(anchor, 'giantmountain')).toBe(false);
    expect(model.getTile(anchor.q, anchor.r).giant).toBeUndefined();
  });

  it('rejects an anchor whose footprint overlaps an existing building', () => {
    const model = new WorldModel(DEMO_SEED);
    const { settlement, at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    // A footprint with a hex (not the anchor itself) inside the fresh longhouse's own claim
    // disc (radius 2), to put a building on.
    const farmable = (a: AxialCoord) =>
      giantCoverage(a)
        .slice(1)
        .map((c) => c.coord)
        .filter((c) => hexDistance(at, c) <= 2);
    const anchor = findValidGiantAnchor(model, at, 3, 40, (a) => farmable(a).length > 0)!;
    expect(anchor).not.toBeNull();
    const buildOn = farmable(anchor)[0];
    // placeBuilding requires ownership — claim the hex directly rather than
    // growing the settlement's border out to reach it.
    model.getTile(buildOn.q, buildOn.r).ownerId = settlement.id;
    expect(model.placeBuilding(settlement.id, buildOn, 'reindeerherder')).toBe(true);

    expect(model.canPlaceGiant(anchor)).toBe(false);
    expect(model.placeGiant(anchor, 'giantmountain')).toBe(false);
    for (const { coord } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).giant).toBeUndefined();
    }
  });

  it('rejects an anchor that overlaps an already-placed giant', () => {
    const model = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    const firstAnchor = findValidGiantAnchor(model, at)!;
    expect(model.placeGiant(firstAnchor, 'giantmountain')).toBe(true);

    // The first giant's own anchor, re-tried, must be rejected (already
    // tagged) — and so must an anchor whose 7-hex footprint would overlap
    // it, e.g. one of its own covered neighbours.
    expect(model.canPlaceGiant(firstAnchor)).toBe(false);
    const overlappingAnchor = giantCoverage(firstAnchor)[1].coord;
    expect(model.canPlaceGiant(overlappingAnchor)).toBe(false);
    expect(model.placeGiant(overlappingAnchor, 'giantmountain')).toBe(false);
  });

  // Regression guard for the store's `foundStartingSettlement` call order
  // (stores/world.ts): the giant must be placed *before* `foundSettlement`
  // claims territory, or a footprint hex close enough to sit inside the
  // fresh longhouse's own centre disc would get claimed there and then
  // never un-claimed (claiming is one-way — see `claimedHexes`' own doc
  // comment). This mirrors that corrected order directly against
  // `WorldModel`, with no Pinia/store harness needed.
  it('placing the giant before founding (the store\'s corrected call order) leaves the demo giant entirely unclaimed', () => {
    const model = new WorldModel(DEMO_SEED);
    const at = model.findLandfall({ q: 0, r: 0 });
    if (!at) throw new Error('no land found near origin for this seed — pick a different test seed');
    const anchor = findValidGiantAnchor(model, at);
    expect(anchor).not.toBeNull();
    expect(model.placeGiant(anchor!, 'giantmountain')).toBe(true);

    model.foundSettlement('p1', 'Tester', 'Testerhold', at);

    // The chosen anchor sits well past a fresh level-1 longhouse's claim
    // radius of 2 — it used to straddle the home realm's border under the
    // old (no-giant-rule) claim logic. Under the giants territory rule a
    // claim that only partially
    // covers a giant's 7-hex footprint claims none of it, so every one of
    // the 7 must read back unowned.
    for (const { coord } of giantCoverage(anchor!)) {
      expect(model.getTile(coord.q, coord.r).ownerId).toBeUndefined();
    }
  });
});

// The giants territory rule's own integration into WorldModel's claiming
// methods (claimTerritory/upgradeBuilding/placeBuilding) — the rule itself
// (fully inside -> all 7 claimed; touching/partial/union-missing-one -> none
// claimed) is exhaustively covered against the shared golden fixture by
// territory.golden.test.ts; these tests only need to show WorldModel's own
// claiming call sites actually apply it, additively.
describe('WorldModel giants territory rule', () => {
  it('a giant only partially covered by the centre disc is entirely unclaimed, and becomes fully claimed once a longhouse level-up grows the disc enough to enclose it', () => {
    const model = new WorldModel();
    model.terrainOf = () => 'grass';
    const home: AxialCoord = { q: 0, r: 0 };
    const anchor: AxialCoord = { q: 2, r: 0 };
    // The giant must exist before the first claimTerritory (inside
    // foundSettlement) sees it — see the demo-founding test above for why.
    expect(model.placeGiant(anchor, 'giantmountain')).toBe(true);

    // Level 1's claim radius (claimRadiusForLevel: 2 + floor(level/2)) is 2,
    // which doesn't reach every one of this anchor's 7 footprint hexes
    // (the farthest sit at distance 3) — so nothing of the giant should be
    // claimed yet.
    const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', home);
    for (const { coord } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).ownerId).toBeUndefined();
    }

    // Levelling the longhouse to 2 grows the centre disc's radius to 3,
    // which now fully encloses the giant's footprint — claiming is one-way
    // (claimTerritory/upgradeBuilding only ever add ownerId), so this must
    // now claim all 7, not just the ones newly in range.
    expect(model.upgradeBuilding(settlement.id, home)).toBe(true);
    for (const { coord } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).ownerId).toBe(settlement.id);
    }
  });

  it('placeBuilding always refuses a giant hex, even one the settlement fully claims', () => {
    const model = new WorldModel();
    model.terrainOf = () => 'grass';
    const home: AxialCoord = { q: 0, r: 0 };
    const anchor: AxialCoord = { q: 2, r: 0 };
    model.placeGiant(anchor, 'giantmountain');
    const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', home);
    // Grow the centre disc to radius 3 (see the test above) so this giant
    // reads as fully claimed by the settlement.
    model.upgradeBuilding(settlement.id, home);
    const claimedGiantHex = giantCoverage(anchor)[1].coord;
    expect(model.getTile(claimedGiantHex.q, claimedGiantHex.r).ownerId).toBe(settlement.id);

    expect(model.placeBuilding(settlement.id, claimedGiantHex, 'farm')).toBe(false);
    expect(model.getTile(claimedGiantHex.q, claimedGiantHex.r).buildingType).toBeUndefined();
  });
});

describe('WorldModel.setGiants (live mode)', () => {
  it('tags all 7 covered hexes from a server giant, idempotently', () => {
    const model = new WorldModel();
    model.terrainOf = () => 'grass';
    const anchor: AxialCoord = { q: 5, r: 5 };

    model.setGiants([{ family: 'giantmountain', anchor, orientation: 'E' }]);
    for (const { coord, part } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).giant).toEqual({
        family: 'giantmountain',
        anchor,
        part,
        orientation: 'E',
      });
    }
    expect(model.giantAnchorAt(anchor)).toEqual(anchor);

    // A second call with the same giant must not re-touch or duplicate it.
    model.setGiants([{ family: 'giantmountain', anchor, orientation: 'E' }]);
    for (const { coord, part } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).giant).toEqual({
        family: 'giantmountain',
        anchor,
        part,
        orientation: 'E',
      });
    }
  });

  it('flattens a covered Forest hex to Grass, same as placeGiant', () => {
    // Mirrors WorldModel.placeGiant's own equivalent test (above): finds a
    // real seeded anchor whose footprint happens to cover a Forest hex,
    // rather than forcing one via an overridden `terrainOf` — overriding it
    // entirely (as the other setGiants tests in this block do) would bypass
    // the very terrain cache (`WorldModel.terrain`) this test needs to
    // observe getting updated in step with the materialised `Tile`.
    const model = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(model, { q: 0, r: 0 });
    const anchor = findValidGiantAnchor(model, at)!;
    const forestCovered = giantCoverage(anchor).find(
      (c) => model.getTile(c.coord.q, c.coord.r).terrain === 'forest',
    );
    if (!forestCovered) return;

    model.setGiants([{ family: 'giantmountain', anchor, orientation: 'E' }]);

    expect(model.getTile(forestCovered.coord.q, forestCovered.coord.r).terrain).toBe('grass');
    expect(model.terrainOf(forestCovered.coord.q, forestCovered.coord.r)).toBe('grass');
  });

  it('tags without materialising a tile, so a world-wide tagging builds no terrain', () => {
    // Materialising a mountain-island hex of a version-2 world builds that island's whole peak plan; tagging every
    // island's giants on a world switch used to do that for the whole world at once.
    const model = new WorldModel(DEMO_SEED, { ...DEFAULT_GENERATION, generationVersion: GENERATION_V2 });
    const materialised = () => (model as unknown as { tiles: Map<string, unknown> }).tiles.size;
    const anchor: AxialCoord = { q: 5, r: 5 };
    model.setGiants([{ family: 'giantmountain', anchor, orientation: 'E' }]);
    model.setCamps([{ family: 'wolfden', coord: { q: 30, r: 4 }, level: 2, orientation: 'SE' }]);
    expect(materialised()).toBe(0);

    // The tags still reach the tiles once they are materialised.
    expect(model.giantAnchorAt(anchor)).toEqual(anchor);
    for (const { coord, part } of giantCoverage(anchor)) {
      expect(model.getTile(coord.q, coord.r).giant).toEqual({ family: 'giantmountain', anchor, part, orientation: 'E' });
    }
    expect(model.getTile(30, 4).camp).toMatchObject({ family: 'wolfden', level: 2 });
  });

  it('a giant tagged before its Forest hex is materialised flattens it the same as one tagged after', () => {
    const before = new WorldModel(DEMO_SEED);
    const { at } = foundLandedSettlementAt(before, { q: 0, r: 0 });
    const anchor = findValidGiantAnchor(before, at)!;
    const forestCovered = giantCoverage(anchor).find((c) => before.getTile(c.coord.q, c.coord.r).terrain === 'forest');
    expect(forestCovered).toBeDefined();
    const { q, r } = forestCovered!.coord;
    before.setGiants([{ family: 'giantmountain', anchor, orientation: 'E' }]);

    const lazy = new WorldModel(DEMO_SEED);
    lazy.setGiants([{ family: 'giantmountain', anchor, orientation: 'E' }]);
    expect(lazy.terrainOf(q, r)).toBe('grass');
    expect(lazy.getTile(q, r)).toEqual(before.getTile(q, r));
  });

  it('never clobbers a hex already tagged by a different giant\'s anchor', () => {
    const model = new WorldModel();
    model.terrainOf = () => 'grass';
    const anchorA: AxialCoord = { q: 0, r: 0 };
    model.setGiants([{ family: 'giantmountain', anchor: anchorA, orientation: 'E' }]);

    // A second giant whose own anchor happens to land on one of the first
    // giant's already-tagged footprint hexes (shouldn't happen for the
    // backend's own giants, which never overlap — this is a defensive
    // guard, not an expected shape).
    const overlappingAnchor = giantCoverage(anchorA)[1].coord;
    model.setGiants([{ family: 'giantmountain', anchor: overlappingAnchor, orientation: 'W' }]);

    const tile = model.getTile(overlappingAnchor.q, overlappingAnchor.r);
    expect(tile.giant?.anchor).toEqual(anchorA);
    expect(tile.giant?.orientation).toBe('E');
  });
});

describe('placeGiantsForIsland (demo giant placement v2)', () => {
  // The old demo seed's nearest island to the origin: big enough (hundreds of tiles) to
  // get mountain giants. The anchors are read back off the model rather than pinned.
  const DEMO_SEED = 20260824;

  function giantAnchorsNear(model: WorldModel, near: AxialCoord): AxialCoord[] {
    const anchors = new Map<string, AxialCoord>();
    for (const c of hexesInRadius(near, 150)) {
      const anchor = model.giantAnchorAt(c);
      if (anchor) anchors.set(`${anchor.q},${anchor.r}`, anchor);
    }
    return [...anchors.values()];
  }

  it('tags a mountain giant even though its footprint is Mountain terrain', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);
    const anchors = giantAnchorsNear(model, near);
    expect(anchors.length).toBeGreaterThan(0);
    let sawMountainFootprint = false;
    for (const anchor of anchors) {
      const tags = giantCoverage(anchor).map(({ coord }) => model.getTile(coord.q, coord.r).giant?.family);
      const family = tags[0];
      expect(family).toBeDefined();
      expect(tags.every((f) => f === family)).toBe(true);
      if (family === 'giantmountain') sawMountainFootprint = true;
    }
    expect(sawMountainFootprint).toBe(true);
  });

  it('keeps the landfall clear of every placed giant', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);
    const anchors = giantAnchorsNear(model, near);
    expect(anchors.length).toBeGreaterThan(0);
    const at = model.findLandfall(near);
    expect(at).not.toBeNull();
    for (const anchor of anchors) expect(hexDistance(at!, anchor)).toBeGreaterThanOrEqual(5);
  });

  it('places the island’s whale roads on open sea 6 to 10 hexes off its coast, with no guard range', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);
    const roads = hexesInRadius(near, 80).flatMap((c) => {
      const camp = model.campAt(c);
      return camp?.family === 'whaleroad' ? [{ coord: c, camp }] : [];
    });
    expect(roads.length).toBeGreaterThan(0);
    const land = hexesInRadius(near, 120).filter((c) => model.isLand(c.q, c.r));
    for (const { coord, camp } of roads) {
      expect(camp.guardRange).toBe(0);
      expect(model.terrainOf(coord.q, coord.r)).toBe('sea');
      const shore = Math.min(...land.map((l) => hexDistance(l, coord)));
      expect(shore).toBeGreaterThanOrEqual(6);
      expect(shore).toBeLessThanOrEqual(10);
    }
  });

  it('places an island’s giants once, however many times it is visited', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);
    const before = giantAnchorsNear(model, near);
    model.placeGiantsForIsland({ q: near.q + 1, r: near.r }, DEMO_SEED);
    expect(giantAnchorsNear(model, near)).toEqual(before);
  });
});

describe('WorldModel wildlife camps', () => {
  const DEMO_SEED = 20260824;

  it('setCamps tags the hex, derives strength and guard range from the family table, and is idempotent', () => {
    const model = new WorldModel();
    model.terrainOf = () => 'grass';
    const coord: AxialCoord = { q: 3, r: 4 };

    model.setCamps([{ family: 'wolfden', coord, level: 4, orientation: 'SE' }]);
    expect(model.getTile(3, 4).camp).toEqual({ family: 'wolfden', level: 4, orientation: 'SE', strong: true, guardRange: 6 });
    expect(model.campAt(coord)).toMatchObject({ family: 'wolfden', q: 3, r: 4 });

    model.setCamps([{ family: 'sealhaulout', coord: { q: 9, r: 9 }, level: 5, orientation: 'E' }]);
    expect(model.getTile(9, 9).camp).toEqual({ family: 'sealhaulout', level: 5, orientation: 'E', strong: false, guardRange: 3 });

    // A second call for a hex that already has a camp leaves it alone.
    model.setCamps([{ family: 'boarwallow', coord, level: 1, orientation: 'W' }]);
    expect(model.getTile(3, 4).camp?.family).toBe('wolfden');
  });

  it('fords lists the bear rapids camps only, cleared or not', () => {
    const model = new WorldModel();
    model.terrainOf = () => 'grass';
    model.setCamps([
      { family: 'bearrapids', coord: { q: 3, r: 4 }, level: 2, orientation: 'SE' },
      { family: 'otterslide', coord: { q: 5, r: 4 }, level: 2, orientation: 'SE' },
      { family: 'wolfden', coord: { q: 7, r: 4 }, level: 2, orientation: 'SE' },
    ]);
    expect([...model.fords()]).toEqual(['3,4']);
  });

  it('setCamps gives a whale road (a water camp) no guard range and no start-position exclusion', () => {
    const model = new WorldModel(1);
    model.setCamps([{ family: 'whaleroad', coord: { q: 3, r: 4 }, level: 5, orientation: 'SE' }]);
    expect(model.getTile(3, 4).camp).toEqual({ family: 'whaleroad', level: 5, orientation: 'SE', strong: true, guardRange: 0 });
  });

  it('a camp hex is not buildable', () => {
    // Control: a model with no camp, to find a hex the farm can go on...
    const control = new WorldModel(DEMO_SEED);
    const { settlement: controlSettlement, at } = foundLandedSettlement(control);
    const candidate = hexesInRadius(at, 3).find(
      (c) => hexDistance(at, c) >= 2 && control.placeBuilding(controlSettlement.id, c, 'farm'),
    );
    expect(candidate).toBeDefined();

    // ...and the same hex in an identical model, with a camp on it, is refused.
    const model = new WorldModel(DEMO_SEED);
    const { settlement } = foundLandedSettlement(model);
    model.setCamps([{ family: 'wolfden', coord: candidate!, level: 2, orientation: 'SE' }]);
    expect(model.placeBuilding(settlement.id, candidate!, 'farm')).toBe(false);
    expect(model.getTile(candidate!.q, candidate!.r).buildingType).toBeUndefined();
  });

  describe('live camp state', () => {
    const state = (q: number, r: number, over: Record<string, unknown> = {}) => ({
      q,
      r,
      family: 'wolfden',
      orientation: 'SE',
      level: 2,
      effectiveLevel: 3,
      strong: true,
      guardRange: 4,
      garrison: { young: 5, adult: 12, alpha: 2 },
      fullGarrison: { young: 5, adult: 12, alpha: 2 },
      empty: false,
      calmUntil: null,
      aggressive: true,
      clears: 10,
      removed: false,
      leftover: { wood: 0, stone: 0, food: 0, iron: 0 },
      ...over,
    });

    function buildableCandidate() {
      const control = new WorldModel(DEMO_SEED);
      const { settlement, at } = foundLandedSettlement(control);
      const candidate = hexesInRadius(at, 3).find(
        (c) => hexDistance(at, c) >= 2 && control.placeBuilding(settlement.id, c, 'farm'),
      );
      expect(candidate).toBeDefined();
      return candidate!;
    }

    it('setCampStates on a camp whose tile is not materialised yet reaches the tile once it is', () => {
      const model = new WorldModel(DEMO_SEED);
      model.setCamps([{ family: 'wolfden', coord: { q: 3, r: 4 }, level: 2, orientation: 'SE' }]);
      expect(model.setCampStates([state(3, 4, { empty: true })])).toBe(true);
      expect((model as unknown as { tiles: Map<string, unknown> }).tiles.size).toBe(0);
      expect(model.getTile(3, 4).camp).toMatchObject({ family: 'wolfden', empty: true, effectiveLevel: 3 });
    });

    it('setCampStates merges by q,r, reports a change once, and ignores hexes without a camp', () => {
      const model = new WorldModel(DEMO_SEED);
      model.setCamps([{ family: 'wolfden', coord: { q: 3, r: 4 }, level: 2, orientation: 'SE' }]);
      expect(model.setCampStates([state(3, 4), state(50, 50)])).toBe(true);
      expect(model.getTile(3, 4).camp).toMatchObject({ effectiveLevel: 3, clears: 10, empty: false, family: 'wolfden' });
      expect(model.campAt({ q: 3, r: 4 })?.effectiveLevel).toBe(3);
      expect(model.getTile(50, 50).camp).toBeUndefined();
      // The same state again changes nothing, so no redraw is forced.
      expect(model.setCampStates([state(3, 4)])).toBe(false);
      expect(model.setCampStates([state(3, 4, { empty: true })])).toBe(true);
    });

    it('a cleared (empty) camp hex is buildable; a guarded one and Fenrir\'s brood are not', () => {
      const candidate = buildableCandidate();

      const guarded = new WorldModel(DEMO_SEED);
      const g = foundLandedSettlement(guarded);
      guarded.setCamps([{ family: 'wolfden', coord: candidate, level: 2, orientation: 'SE' }]);
      guarded.setCampStates([state(candidate.q, candidate.r)]);
      expect(guarded.placeBuilding(g.settlement.id, candidate, 'farm')).toBe(false);

      const cleared = new WorldModel(DEMO_SEED);
      const c = foundLandedSettlement(cleared);
      cleared.setCamps([{ family: 'wolfden', coord: candidate, level: 2, orientation: 'SE' }]);
      cleared.setCampStates([state(candidate.q, candidate.r, { empty: true })]);
      expect(cleared.placeBuilding(c.settlement.id, candidate, 'farm')).toBe(true);

      const fenrir = new WorldModel(DEMO_SEED);
      const f = foundLandedSettlement(fenrir);
      fenrir.setCamps([{ family: 'fenrirbrood', coord: candidate, level: 2, orientation: 'SE' }]);
      fenrir.setCampStates([state(candidate.q, candidate.r, { family: 'fenrirbrood', empty: true })]);
      expect(fenrir.placeBuilding(f.settlement.id, candidate, 'farm')).toBe(false);
    });

    it('a camp marked removed keeps its tag but stays out of the way of a building', () => {
      const model = new WorldModel(DEMO_SEED);
      model.setCamps([{ family: 'wolfden', coord: { q: 3, r: 4 }, level: 2, orientation: 'SE' }]);
      model.setCampStates([state(3, 4, { empty: true, removed: true })]);
      expect(model.getTile(3, 4).camp?.removed).toBe(true);
      expect(model.camps()).toHaveLength(1);
    });
  });

  it('findLandfall never lands on a river hex, wide or not (mirrors WorldGenerator.FindStartPositions)', () => {
    const spot = new WorldModel(DEMO_SEED).findLandfall({ q: 0, r: 0 })!;

    for (const width of ['river', 'stream'] as const) {
      const model = new WorldModel(DEMO_SEED);
      model.setRiverTiles([{ q: spot.q, r: spot.r, shape: 'straight', inDirections: [], outDirection: null, width }]);
      const at = model.findLandfall({ q: 0, r: 0 })!;
      expect(at).not.toBeNull();
      expect(model.getRiverTile(at.q, at.r)).toBeUndefined();
      expect(at).not.toEqual(spot);
    }
  });

  it('a river neighbour counts as neither forest nor grass for a start spot (mirrors WorldGenerator.FindStartPositions)', () => {
    const isGoodStart = (model: WorldModel, at: { q: number; r: number }) =>
      (model as unknown as { isGoodStartCandidate(at: { q: number; r: number }): boolean }).isGoodStartCandidate(at);
    const spot = new WorldModel(DEMO_SEED).findLandfall({ q: 0, r: 0 })!;
    const model = new WorldModel(DEMO_SEED);
    expect(isGoodStart(model, spot)).toBe(true);

    // A river over every forest neighbour replaces the forest: the spot has no forest neighbour left.
    const forest = neighbors(spot).filter((n) => model.getTile(n.q, n.r).terrain === 'forest');
    expect(forest.length).toBeGreaterThan(0);
    model.setRiverTiles(forest.map((n) => ({ q: n.q, r: n.r, shape: 'straight' as const, inDirections: [], outDirection: null, width: 'stream' as const })));
    expect(isGoodStart(model, spot)).toBe(false);
  });

  it('findLandfall keeps out of a strong camp\'s guard range plus the margin, but not a weak camp\'s', () => {
    const model = new WorldModel(DEMO_SEED);
    const spot = model.findLandfall({ q: 0, r: 0 })!;

    model.setCamps([{ family: 'sealhaulout', coord: spot, level: 5, orientation: 'SE' }]);
    expect(model.findLandfall({ q: 0, r: 0 })).toEqual(spot);

    const strongModel = new WorldModel(DEMO_SEED);
    strongModel.setCamps([{ family: 'wolfden', coord: spot, level: 3, orientation: 'SE' }]);
    const away = strongModel.findLandfall({ q: 0, r: 0 })!;
    expect(hexDistance(away, spot)).toBeGreaterThan(guardRange(3, 'strong') + 2);
  });

  it('demo mode places an island\'s camps with the shared core, clear of giants, once', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);

    const island = floodFillLandmass(near, (c) => model.isLand(c.q, c.r), 400)!;
    const camps = island.map((c) => ({ c, camp: model.campAt(c) })).filter((x) => x.camp);
    expect(camps.length).toBeGreaterThan(0);
    for (const { c } of camps) expect(model.giantAnchorAt(c)).toBeNull();

    expect(camps.length).toBeLessThanOrEqual(24);

    const before = camps.map((x) => `${x.c.q},${x.c.r},${x.camp!.family},${x.camp!.level}`).sort();
    model.placeGiantsForIsland({ q: near.q + 1, r: near.r }, DEMO_SEED);
    const after = island
      .map((c) => ({ c, camp: model.campAt(c) }))
      .filter((x) => x.camp)
      .map((x) => `${x.c.q},${x.c.r},${x.camp!.family},${x.camp!.level}`)
      .sort();
    expect(after).toEqual(before);

    // And the landfall now keeps away from every strong one.
    const landfall = model.findLandfall(near)!;
    for (const { c, camp } of camps) {
      if (camp!.strong) expect(hexDistance(landfall, c)).toBeGreaterThan(camp!.guardRange + 2);
    }
  });

  it('placeCamps is deterministic and never puts two camps closer than the minimum spacing', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    const island = floodFillLandmass(near, (c) => model.isLand(c.q, c.r), 400)!;
    const run = () => placeCamps(island, (c) => model.terrainOf(c.q, c.r), [], [], DEMO_SEED, 7);
    expect(run()).toEqual(run());
    const camps = run();
    for (let i = 0; i < camps.length; i++) {
      for (let j = i + 1; j < camps.length; j++) expect(hexDistance(camps[i].coord, camps[j].coord)).toBeGreaterThanOrEqual(6);
    }
  });
});

describe('WorldModel wasted-island reveal', () => {
  // Seed 40 has a small wasted island nearest the origin around cell (-1, 1) (found by
  // scanning the wasted island cells after the island-density change). (-81, 256) is a wasted-forest hex whose 6
  // neighbours are also wasted land (fully interior); (-83, 256) is plain open sea that
  // borders wasted land.
  const WASTED_SEED = 40;
  const wastedForest = { q: -81, r: 256 };
  const seaBorderingWasted = { q: -83, r: 256 };

  it('hides a wasted hex as sea before the reveal', () => {
    const model = new WorldModel(WASTED_SEED);
    expect(model.isWastedRevealed()).toBe(false);
    expect(model.terrainOf(wastedForest.q, wastedForest.r)).toBe('sea');
    expect(model.isLand(wastedForest.q, wastedForest.r)).toBe(false);
    const tile = model.getTile(wastedForest.q, wastedForest.r);
    expect(tile.terrain).toBe('sea');
    expect(tile.wasted).toBeUndefined();
  });

  it('materialises wasted land, with the wasted flag, once revealed', () => {
    const model = new WorldModel(WASTED_SEED);
    model.setWastedRevealed(true);
    expect(model.isWastedRevealed()).toBe(true);
    expect(model.terrainOf(wastedForest.q, wastedForest.r)).toBe('forest');
    expect(model.isLand(wastedForest.q, wastedForest.r)).toBe(true);
    const tile = model.getTile(wastedForest.q, wastedForest.r);
    expect(tile.terrain).toBe('forest');
    expect(tile.wasted).toBe(true);
  });

  it('tags sea bordering wasted land as wasted (for the blacksandcoast art) once revealed', () => {
    const model = new WorldModel(WASTED_SEED);
    model.setWastedRevealed(true);
    const tile = model.getTile(seaBorderingWasted.q, seaBorderingWasted.r);
    expect(tile.terrain).toBe('sea');
    expect(tile.isCoastalWater).toBe(true);
    expect(tile.wasted).toBe(true);
  });

  it('never tags a green terrain hex as wasted, before or after reveal', () => {
    const model = new WorldModel(WASTED_SEED);
    // Plain land, nowhere near any wasted island.
    model.getTile(0, 0);
    model.setWastedRevealed(true);
    const tile = model.getTile(0, 0);
    expect(tile.wasted).toBeUndefined();
  });

  it('invalidates the terrain/tile caches when the reveal flips', () => {
    const model = new WorldModel(WASTED_SEED);
    // Materialise the hex's sea answer into both caches first.
    expect(model.terrainOf(wastedForest.q, wastedForest.r)).toBe('sea');
    expect(model.getTile(wastedForest.q, wastedForest.r).terrain).toBe('sea');

    model.setWastedRevealed(true);
    expect(model.terrainOf(wastedForest.q, wastedForest.r)).toBe('forest');
    expect(model.getTile(wastedForest.q, wastedForest.r).terrain).toBe('forest');

    model.setWastedRevealed(false);
    expect(model.terrainOf(wastedForest.q, wastedForest.r)).toBe('sea');
    expect(model.getTile(wastedForest.q, wastedForest.r).terrain).toBe('sea');
  });

  it('answers isWastedLandAt from the current reveal state after a flip', () => {
    const model = new WorldModel(WASTED_SEED);
    model.setWastedRevealed(true);
    expect(model.isWastedLandAt(wastedForest.q, wastedForest.r)).toBe(true);
    expect(model.isWastedLandAt(0, 0)).toBe(false);

    model.setWastedRevealed(false);
    expect(model.isWastedLandAt(wastedForest.q, wastedForest.r)).toBe(false);

    model.setWastedRevealed(true);
    expect(model.isWastedLandAt(wastedForest.q, wastedForest.r)).toBe(true);
  });

  it('never wipes green-island state (buildings, ownership, giant tags) on reveal', () => {
    // Seed 20260824 (the app's demo seed until the island-density change): the landfall nearest the origin, and a
    // giant-placeable anchor near it whose footprint includes a Forest hex (found by
    // scanning canPlaceGiant), so this also covers tagGiantHex's Forest->Grass flattening
    // surviving a reveal.
    const model = new WorldModel(20260824);
    const landfall = model.findLandfall({ q: 0, r: 0 })!;
    const settlement = model.foundSettlement('owner-1', 'Owner', 'Home', landfall);

    // A claimed, non-giant, non-longhouse hex next to home to build a hut on.
    const buildAt = neighbors(settlement).find((n) => model.placeBuilding(settlement.id, n, 'reindeerherder'))!;
    expect(buildAt).toBeDefined();

    const giantAnchor = findValidGiantAnchor(model, landfall, 3, 40, (a) =>
      giantCoverage(a).some((c) => model.getTile(c.coord.q, c.coord.r).terrain === 'forest'),
    )!;
    expect(giantAnchor).not.toBeNull();
    const footprint = giantCoverage(giantAnchor).map((c) => c.coord);
    const forestHex = footprint.find((c) => model.getTile(c.q, c.r).terrain === 'forest');
    expect(forestHex).toBeDefined();
    expect(model.placeGiant(giantAnchor, 'giantmountain')).toBe(true);

    model.setWastedRevealed(true);

    // Building + ownership survive.
    const built = model.getTile(buildAt.q, buildAt.r);
    expect(built.buildingType).toBe('reindeerherder');
    expect(built.ownerId).toBe(settlement.id);
    const home = model.getTile(settlement.q, settlement.r);
    expect(home.buildingType).toBe('longhouse');
    expect(home.ownerId).toBe(settlement.id);

    // The giant's tag survives on all 7 covered hexes, and giantAnchorByHex
    // (read via giantAnchorAt) still agrees with it.
    for (const coord of footprint) {
      const tile = model.getTile(coord.q, coord.r);
      expect(tile.giant?.anchor).toEqual(giantAnchor);
      expect(tile.giant?.family).toBe('giantmountain');
      expect(model.giantAnchorAt(coord)).toEqual(giantAnchor);
    }

    // The Forest->Grass flattening tagGiantHex wrote survives too (reverting
    // to Forest would put a tree top back through the giant's own art).
    expect(model.getTile(forestHex!.q, forestHex!.r).terrain).toBe('grass');
  });

  it('is a no-op when set to its current value (cache stays warm)', () => {
    const model = new WorldModel(WASTED_SEED);
    const before = model.getTile(0, 0).terrain;
    model.setWastedRevealed(false);
    // Same answer either way — a fresh materialisation would agree too, so
    // this only checks the call didn't throw/behave oddly, not cache identity.
    expect(model.getTile(0, 0).terrain).toBe(before);
  });

  it('revealWastedIslands (demo debug hook) reveals and places giants on a nearby wasted island', () => {
    const model = new WorldModel(WASTED_SEED);
    expect(model.isWastedRevealed()).toBe(false);

    const discovered = model.revealWastedIslands(WASTED_SEED, wastedForest, 5);

    expect(model.isWastedRevealed()).toBe(true);
    expect(discovered.length).toBeGreaterThan(0);
    expect(model.getTile(wastedForest.q, wastedForest.r).terrain).toBe('forest');
  });
});

describe('WorldModel frozen isles flag', () => {
  it('defaults to disabled and tracks setFrozenEnabled', () => {
    const model = new WorldModel(1);
    expect(model.isFrozenEnabled()).toBe(false);

    model.setFrozenEnabled(true);
    expect(model.isFrozenEnabled()).toBe(true);

    model.setFrozenEnabled(false);
    expect(model.isFrozenEnabled()).toBe(false);
  });
});

describe('WorldModel bogland', () => {
  const DEMO_SEED = 20260824;

  it('lays a bog over the seed terrain: bog moss is land, a lake is neither land nor sea, and tiles seen earlier follow', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    const moss = near;
    const lake = neighbors(near)[0]!;
    // Materialise both before the overlay lands: a tile already cached must be rewritten, not left on its seed terrain.
    const before = model.getTile(moss.q, moss.r);
    expect(before.bog).toBeUndefined();
    model.getTile(lake.q, lake.r);

    model.setBogTiles([
      { q: moss.q, r: moss.r, kind: 'inlet', inDirections: [], outDirection: null, waterEdges: ['E'] },
      { q: lake.q, r: lake.r, kind: 'lake', inDirections: [], outDirection: null, waterEdges: [] },
    ]);

    expect(model.terrainOf(moss.q, moss.r)).toBe('bog');
    expect(model.isLand(moss.q, moss.r)).toBe(true);
    expect(model.terrainOf(lake.q, lake.r)).toBe('lake');
    expect(model.isLand(lake.q, lake.r)).toBe(false);
    expect(model.getTile(moss.q, moss.r).bog?.kind).toBe('inlet');
    expect(model.getTile(lake.q, lake.r)).toMatchObject({ terrain: 'lake', isCoastalWater: false });
    expect(model.getBogTile(lake.q, lake.r)?.kind).toBe('lake');
    expect(model.listBogTiles()).toHaveLength(2);

    // A new call replaces the overlay: the hexes go back to what the seed says.
    model.setBogTiles([]);
    expect(model.getBogTile(lake.q, lake.r)).toBeUndefined();
    expect(model.terrainOf(moss.q, moss.r)).not.toBe('bog');
  });

  it('refuses to build on a lake', () => {
    // Pinned to version 1: the hex next to the landfall must be buildable land, which a v2 mountain there would not be.
    const model = new WorldModel(DEMO_SEED, { ...DEFAULT_GENERATION, generationVersion: GENERATION_V1 });
    const at = model.findLandfall({ q: 0, r: 0 })!;
    const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', at);
    const lake = neighbors(at)[0]!;
    model.setBogTiles([{ q: lake.q, r: lake.r, kind: 'lake', inDirections: [], outDirection: null, waterEdges: [] }]);
    expect(model.placeBuilding(settlement.id, lake, 'farm')).toBe(false);
    expect(model.placeBuilding(settlement.id, lake, 'fishinghut')).toBe(false);

    // The same hex is fine once it is land again: it was the lake that refused, not the claim or the terrain.
    model.setBogTiles([]);
    expect(model.placeBuilding(settlement.id, lake, 'farm')).toBe(true);
  });

  it('generates the home island’s bog with its rivers and keeps giants, camps and the landfall off it', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);

    const bog = model.listBogTiles();
    expect(bog.length).toBeGreaterThan(50);
    expect(bog.some((t) => t.kind === 'lake')).toBe(true);
    expect(bog.some((t) => t.kind === 'mouth')).toBe(true);

    for (const tile of bog) {
      const t = model.getTile(tile.q, tile.r);
      expect(t.terrain).toBe(tile.kind === 'lake' ? 'lake' : 'bog');
      expect(t.bog).toBe(tile);
      expect(t.giant, `giant on bog hex ${tile.q},${tile.r}`).toBeUndefined();
      if (t.camp) expect(tile.kind).toBe('bog');
    }

    const landfall = model.findLandfall(near)!;
    expect(model.getBogTile(landfall.q, landfall.r)).toBeUndefined();
    expect(model.getTile(landfall.q, landfall.r).terrain).toBe('grass');
  });

  // docs/design/bog.md, "Decisions": a landing spot needs plain bog moss within BOG_REACH hexes
  // (WorldGenerator.FindStartPositions, the same rule on the server).
  it('lands on a hex with plain bog in reach once the island is generated', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);

    const plainBog = model.listBogTiles().filter((t) => t.kind === 'bog');
    expect(plainBog.length).toBeGreaterThan(0);

    const landfall = model.findLandfall(near)!;
    expect(model.hasPlainBogInReach(landfall)).toBe(true);
    expect(plainBog.some((b) => hexDistance(b, landfall) <= BOG_REACH)).toBe(true);
  });

  it('counts only plain moss as bog in reach, and stops exactly at the reach', () => {
    const model = new WorldModel(DEMO_SEED);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, DEMO_SEED);
    const plainBog = model.listBogTiles().filter((t) => t.kind === 'bog');
    const target = plainBog[0]!;

    // Keep only one plain moss hex and a lake/creek elsewhere: only the moss hex's surroundings are in reach.
    const notPlain = model.listBogTiles().find((t) => t.kind !== 'bog' && hexDistance(t, target) > 3 * BOG_REACH);
    model.setBogTiles([target, ...(notPlain ? [notPlain] : [])]);
    const exactly = hexRing(target, BOG_REACH)[0]!;
    const beyond = hexRing(target, BOG_REACH + 1)[0]!;
    expect(model.hasPlainBogInReach(exactly)).toBe(true);
    expect(model.hasPlainBogInReach(beyond)).toBe(false);
    if (notPlain) expect(model.hasPlainBogInReach(notPlain)).toBe(false);
  });

  // `WorldGenerationOptions.Compact` sets BogReach 0: the rule is off, so a landing spot needs no bog (the backend keeps it too).
  it('keeps a landing spot with no plain bog nearby on a compact world (bogReach 0 switches the rule off)', () => {
    const compact = new WorldModel(DEMO_SEED, COMPACT_GENERATION);
    const near = compact.findLandfall({ q: 0, r: 0 })!;
    compact.placeGiantsForIsland(near, DEMO_SEED);
    compact.setBogTiles([]);
    expect(compact.hasPlainBogInReach(near)).toBe(true);
    expect(compact.findLandfall(near)).not.toBeNull();

    // The same empty bog on a default world has none in reach.
    const normal = new WorldModel(DEMO_SEED);
    const at = normal.findLandfall({ q: 0, r: 0 })!;
    normal.placeGiantsForIsland(at, DEMO_SEED);
    normal.setBogTiles([]);
    expect(normal.hasPlainBogInReach(at)).toBe(false);
  });

  it('does not apply the bog rule before any island is generated (no bog is known yet)', () => {
    const model = new WorldModel(DEMO_SEED);
    expect(model.hasPlainBogInReach({ q: 0, r: 0 })).toBe(true);
  });
});

// The bog buildings (docs/design/bog.md, "Buildings"): where each may be placed, and the lake decorations they ask for.
describe('WorldModel inland lakes', () => {
  const DEMO_SEED = 20260824;

  /** Two coastal-water hexes of the seed (open sea beside land) near the demo landfall: the overlay turns them into lakes beside the same land. */
  function lakeAround(model: WorldModel) {
    const at = model.findLandfall({ q: 0, r: 0 })!;
    const lake = hexesInRadius(at, 14).filter((c) => model.terrainOf(c.q, c.r) === 'sea' && model.getTile(c.q, c.r).isCoastalWater === true).slice(0, 2);
    expect(lake).toHaveLength(2);
    return { at, lake };
  }

  it('reads an inland lake as water that is neither land, sea nor a bog lake, with a coastal tile beside land', () => {
    const model = new WorldModel(DEMO_SEED);
    const { lake } = lakeAround(model);
    const hex = lake[0]!;
    expect(model.getTile(hex.q, hex.r).terrain).toBe('sea'); // materialised before the overlay: must be rewritten in place
    const revision = model.overlayRevision;

    model.setInlandLakeTiles(lake);

    expect(model.overlayRevision).toBeGreaterThan(revision);
    expect(model.terrainOf(hex.q, hex.r)).toBe('inlandlake');
    expect(model.isLand(hex.q, hex.r)).toBe(false);
    expect(model.isLandOrLake(hex.q, hex.r)).toBe(false);
    expect(model.isSea(hex.q, hex.r)).toBe(false);
    expect(model.getTile(hex.q, hex.r)).toMatchObject({ terrain: 'inlandlake', isCoastalWater: true });
  });

  it('replaces the lakes on a new call: the hexes go back to what the seed says', () => {
    const model = new WorldModel(DEMO_SEED);
    const { lake } = lakeAround(model);
    const hex = lake[0]!;
    model.setInlandLakeTiles(lake);
    model.setInlandLakeTiles([]);
    expect(model.terrainOf(hex.q, hex.r)).toBe('sea');
    expect(model.getTile(hex.q, hex.r).terrain).toBe('sea');
  });

  it('keeps an inland lake and a bog lake after the wasted islands are revealed (the cache sweep re-derives them)', () => {
    const model = new WorldModel(DEMO_SEED);
    const { lake } = lakeAround(model);
    const [inland, bogLake] = lake;
    model.setBogTiles([{ q: bogLake!.q, r: bogLake!.r, kind: 'lake', inDirections: [], outDirection: null, waterEdges: [] }]);
    model.setInlandLakeTiles([inland!]);
    model.getTile(inland!.q, inland!.r);
    model.getTile(bogLake!.q, bogLake!.r);

    model.setWastedRevealed(true);

    expect(model.terrainOf(inland!.q, inland!.r)).toBe('inlandlake');
    expect(model.getTile(inland!.q, inland!.r).terrain).toBe('inlandlake');
    expect(model.terrainOf(bogLake!.q, bogLake!.r)).toBe('lake');
    expect(model.getTile(bogLake!.q, bogLake!.r).terrain).toBe('lake');
  });

  it('draws a ship-free lake: it is not an open-sea hex for the shore rules', () => {
    const model = new WorldModel(DEMO_SEED);
    const { lake } = lakeAround(model);
    model.setInlandLakeTiles(lake);
    expect(lake.every((c) => !model.isSea(c.q, c.r))).toBe(true);
  });

  it('places a Fishing Hut on an inland-lake shore, and refuses a Harbour and any other building there', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    settlement.level = 6;
    model.claimTerritory(settlement.id);
    const radius = model.borderRadius(settlement);
    // A coastal-water hex of the seed: the overlay turns it into an inland lake that still borders the same land.
    const shore = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).isCoastalWater === true);
    model.setInlandLakeTiles([shore]);

    expect(model.getTile(shore.q, shore.r)).toMatchObject({ terrain: 'inlandlake', isCoastalWater: true });
    expect(model.placeBuilding(settlement.id, shore, 'harbour')).toBe(false);
    expect(model.placeBuilding(settlement.id, shore, 'shrineofnjord')).toBe(false);
    expect(model.placeBuilding(settlement.id, shore, 'farm')).toBe(false);
    expect(model.placeBuilding(settlement.id, shore, 'fishinghut')).toBe(true);
    expect(model.getTile(shore.q, shore.r).buildingType).toBe('fishinghut');
  });

  it('generates a demo island’s inland lakes: they are water, not sea, and not in the way of the island’s land', () => {
    let found = 0;
    for (const seed of [1, 2, 3, 4]) {
      const model = new WorldModel(seed);
      for (const island of enumerateIslands({ seed, generation: model.generation }, 400).slice(0, 4)) {
        model.placeGiantsForIsland(island, seed);
        for (const c of hexesInRadius(island, 30)) {
          if (model.terrainOf(c.q, c.r) !== 'inlandlake') continue;
          found++;
          expect(model.isLand(c.q, c.r)).toBe(false);
          expect(model.isSea(c.q, c.r)).toBe(false);
        }
      }
    }
    expect(found).toBeGreaterThan(0);
  }, 60_000);

  it('adds a demo island’s inland lakes only after giants and camps are placed, which see that water as sea like the backend', () => {
    let lakesSeen = 0;
    for (const seed of [1, 2, 3, 4]) {
      const model = new WorldModel(seed);
      const events: string[] = [];
      const lakeHexes = (island: { q: number; r: number }) =>
        hexesInRadius(island, 30).filter((c) => model.terrainOf(c.q, c.r) === 'inlandlake');
      let current = { q: 0, r: 0 };
      for (const hook of ['setGiants', 'setCamps'] as const) {
        const original = model[hook].bind(model) as (...args: unknown[]) => unknown;
        vi.spyOn(model, hook).mockImplementation((...args: unknown[]) => {
          events.push(`${hook}:${lakeHexes(current).length}`);
          return original(...args) as never;
        });
      }
      for (const island of enumerateIslands({ seed, generation: model.generation }, 400).slice(0, 4)) {
        current = island;
        events.length = 0;
        model.placeGiantsForIsland(island, seed);
        // Generation saw enclosed water as sea: no inland lake existed yet when giants and camps were set.
        expect(events.every((e) => e.endsWith(':0')), events.join(',')).toBe(true);
        lakesSeen += lakeHexes(island).length;
      }
    }
    expect(lakesSeen).toBeGreaterThan(0);
  }, 60_000);
});

describe('WorldModel bog buildings', () => {
  const bogTile = (
    q: number,
    r: number,
    kind: BogTile['kind'],
    inDirections: BogTile['inDirections'] = [],
    outDirection: BogTile['outDirection'] = null,
    waterEdges: BogTile['waterEdges'] = [],
  ): BogTile => ({ q, r, kind, inDirections, outDirection, waterEdges });

  /** A settlement of the given level with one bog hex of every kind laid out in its claim, and a lake beyond. */
  function bogSettlement(level = 3, seed = DEMO_SEED) {
    const model = new WorldModel(seed);
    const at = model.findLandfall({ q: 0, r: 0 })!;
    const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', at);
    settlement.level = level;
    model.claimTerritory(settlement.id);
    const ring = hexRing(at, 2);
    const hex = (i: number) => ring[i]!;
    const tiles: BogTile[] = [
      bogTile(hex(0).q, hex(0).r, 'bog'),
      bogTile(hex(1).q, hex(1).r, 'creek', ['W'], 'E'),
      bogTile(hex(2).q, hex(2).r, 'half', [], null, ['E', 'NE', 'NW']),
      bogTile(hex(3).q, hex(3).r, 'shore', [], null, ['E', 'NE']),
      bogTile(hex(4).q, hex(4).r, 'mouth', ['W'], 'E', ['E']),
      bogTile(hex(5).q, hex(5).r, 'creekspring', [], 'E'),
      bogTile(hex(6).q, hex(6).r, 'inlet', [], null, ['E']),
      bogTile(hex(7).q, hex(7).r, 'lake'),
    ];
    model.setBogTiles(tiles);
    return { model, settlement, at, hex };
  }

  it('places the Clay Brickworks and the bog-ore works on plain moss only', () => {
    for (const type of ['claybrickworks', 'bogoreworks'] as const) {
      const { model, settlement, hex } = bogSettlement();
      expect(model.placeBuilding(settlement.id, hex(3), type), `${type} on a shore`).toBe(false);
      expect(model.placeBuilding(settlement.id, hex(1), type), `${type} on a creek`).toBe(false);
      expect(model.placeBuilding(settlement.id, hex(4), type), `${type} on a mouth`).toBe(false);
      expect(model.placeBuilding(settlement.id, hex(5), type), `${type} on a spring`).toBe(false);
      expect(model.placeBuilding(settlement.id, hex(6), type), `${type} on an inlet`).toBe(false);
      expect(model.placeBuilding(settlement.id, hex(7), type), `${type} on a lake`).toBe(false);
      expect(model.placeBuilding(settlement.id, hex(0), type), `${type} on plain moss`).toBe(true);
    }
  });

  it('places the Hammer Forge on a creek only', () => {
    const { model, settlement, hex } = bogSettlement();
    for (const i of [0, 2, 3, 4, 5, 6, 7]) {
      expect(model.placeBuilding(settlement.id, hex(i), 'hammerschmiede'), `hex ${i}`).toBe(false);
    }
    expect(model.placeBuilding(settlement.id, hex(1), 'hammerschmiede')).toBe(true);
    expect(model.getTile(hex(1).q, hex(1).r).buildingType).toBe('hammerschmiede');
  });

  it('places the Fishing Hut on a lake inlet, shore or half shore, and on no other bog hex', () => {
    const { model, settlement, hex } = bogSettlement();
    for (const i of [0, 1, 4, 5, 7]) {
      expect(model.placeBuilding(settlement.id, hex(i), 'fishinghut'), `hex ${i}`).toBe(false);
    }
    expect(model.placeBuilding(settlement.id, hex(2), 'fishinghut')).toBe(true);
    expect(model.placeBuilding(settlement.id, hex(3), 'fishinghut')).toBe(true);
    expect(model.placeBuilding(settlement.id, hex(6), 'fishinghut')).toBe(true);
  });

  it('refuses every grass building on bog ground (the PR3 open point)', () => {
    const { model, settlement, hex } = bogSettlement();
    for (const type of ['farm', 'storagehouse', 'townsquare', 'meadery', 'barracks', 'smithy', 'lumberjack', 'quarry'] as const) {
      for (const i of [0, 1, 2, 3, 4, 5, 6]) {
        expect(model.placeBuilding(settlement.id, hex(i), type), `${type} on hex ${i}`).toBe(false);
      }
    }
  });

  it('places a tower on plain moss but on no other bog hex', () => {
    const { model, settlement, hex } = bogSettlement();
    for (const i of [1, 2, 3, 4, 5, 6, 7]) {
      expect(model.placeBuilding(settlement.id, hex(i), 'tower'), `tower on bog hex ${i}`).toBe(false);
    }
    expect(model.placeBuilding(settlement.id, hex(0), 'tower')).toBe(true);
    expect(model.getTile(hex(0).q, hex(0).r).buildingType).toBe('tower');
  });

  it('refuses a new quarry even on a mountain hex inside the realm (new placement is switched off)', () => {
    const model = new WorldModel(DEMO_SEED);
    const at = model.findLandfall({ q: 0, r: 0 })!;
    const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', at);
    const free = hexesInRadius(at, 2).find((c) => {
      const tile = model.getTile(c.q, c.r);
      return tile.terrain === 'grass' && !tile.buildingType && !tile.giant && !tile.camp;
    })!;
    expect(free).toBeDefined();
    model.getTile(free.q, free.r).terrain = 'mountain';
    expect(model.placeBuilding(settlement.id, free, 'quarry')).toBe(false);
    expect(model.getTile(free.q, free.r).buildingType).toBeUndefined();
  });

  it('no longer builds the Clay Brickworks on grass', () => {
    const model = new WorldModel(DEMO_SEED);
    const at = model.findLandfall({ q: 0, r: 0 })!;
    const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', at);
    const grass = hexesInRadius(at, 2).find((c) => model.getTile(c.q, c.r).terrain === 'grass' && !model.getTile(c.q, c.r).buildingType);
    expect(grass).toBeDefined();
    expect(model.placeBuilding(settlement.id, grass!, 'claybrickworks')).toBe(false);
    expect(model.placeBuilding(settlement.id, grass!, 'farm')).toBe(true);
  });

  describe('lake decorations', () => {
    /** A lake of radius 3 whose shore ring holds half-shore tiles; the settlement (LH 3, radius 3) claims the ring's near side. */
    function lakeWorld(seed: number, shoreKind: 'inlet' | 'shore' | 'half' = 'half') {
      const model = new WorldModel(seed);
      const at = model.findLandfall({ q: 0, r: 0 })!;
      const settlement = model.foundSettlement('p1', 'Tester', 'Testerhold', at);
      settlement.level = 3;
      model.claimTerritory(settlement.id);
      const centre = { q: at.q + 6, r: at.r };
      const lake = hexesInRadius(centre, 3).map((c) => bogTile(c.q, c.r, 'lake'));
      const shore = hexRing(centre, 4).map((c) => bogTile(c.q, c.r, shoreKind, [], null, shoreKind === 'half' ? ['E', 'NE', 'NW'] : shoreKind === 'shore' ? ['E', 'NE'] : ['E']));
      model.setBogTiles([...lake, ...shore]);
      const huts = shore.filter((s) => model.placeBuilding(settlement.id, s, 'fishinghut'));
      return { model, settlement, lake, shore, huts, centre };
    }

    it('shows the props the pure placement gives for the huts on the shore, and only on open-lake hexes', () => {
      let seen = 0;
      for (const seed of [1, 2, 3, 7, 42, DEMO_SEED]) {
        const { model, lake, huts } = lakeWorld(seed);
        if (huts.length === 0) continue;
        const expected = placeLakeProps(
          seed,
          lake,
          huts.map((h) => ({ q: h.q, r: h.r, type: 'fishinghut' as const })),
        );
        for (const l of lake) {
          expect(model.getTile(l.q, l.r).lakeProp, `seed ${seed} at ${l.q},${l.r}`).toBe(expected.get(`${l.q},${l.r}`));
          expect(model.lakePropAt(l.q, l.r)).toBe(expected.get(`${l.q},${l.r}`));
        }
        seen += expected.size;
      }
      expect(seen).toBeGreaterThan(0);
    });

    it('asks for props for a hut on a one- or two-edge shore just as for one on a half shore', () => {
      let seen = 0;
      for (const seed of [1, 2, 3, 7, 42, DEMO_SEED]) {
        for (const kind of ['inlet', 'shore'] as const) {
          const { model, lake, huts } = lakeWorld(seed, kind);
          if (huts.length === 0) continue;
          const expected = placeLakeProps(
            seed,
            lake,
            huts.map((h) => ({ q: h.q, r: h.r, type: 'fishinghut' as const })),
          );
          for (const l of lake) expect(model.getTile(l.q, l.r).lakeProp, `seed ${seed} at ${l.q},${l.r}`).toBe(expected.get(`${l.q},${l.r}`));
          seen += expected.size;
        }
      }
      expect(seen).toBeGreaterThan(0);
    });

    it('takes the props away again when the hut is torn down, and a bog-ore works far from the water asks for none', () => {
      for (const seed of [1, 2, 3, 7, 42, DEMO_SEED]) {
        const { model, settlement, lake, huts } = lakeWorld(seed);
        if (huts.length === 0) continue;
        const withProps = lake.filter((l) => model.getTile(l.q, l.r).lakeProp);
        if (withProps.length === 0) continue;

        for (const h of huts) model.razeBuilding(settlement.id, h);
        for (const l of lake) expect(model.getTile(l.q, l.r).lakeProp, `seed ${seed}`).toBeUndefined();
        return;
      }
      throw new Error('no seed put a prop on the lake');
    });

    it('never puts a prop on a plain lake with no building beside it', () => {
      const { model, lake } = lakeWorld(DEMO_SEED);
      const far = new WorldModel(DEMO_SEED);
      far.setBogTiles(lake);
      for (const l of lake) expect(far.getTile(l.q, l.r).lakeProp).toBeUndefined();
      expect(model.listBogTiles().length).toBeGreaterThan(0);
    });
  });
});

// The palisade (docs/design/economy.md section 5): demo mode places walls and gates by the same rules as the server
// (Settlement.PlanBuild / PalisadeRules.CanPlace), and the model hands the renderer each wall hex's neighbours and the pathfinder the
// standing walls.
describe('WorldModel palisade and gate', () => {
  /** A settlement big enough to claim a good area, and a straight run of `length` free, river-free grass/forest/sand hexes inside it. */
  function walledSetting(length = 4) {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    settlement.level = 6;
    model.claimTerritory(settlement.id);
    const radius = model.borderRadius(settlement);
    const plain = (c: AxialCoord) => {
      const tile = model.getTile(c.q, c.r);
      return tile.ownerId === settlement.id && ['grass', 'forest', 'sand'].includes(tile.terrain) && !tile.buildingType && !model.getRiverTile(c.q, c.r);
    };
    for (const start of hexesInRadius(at, radius)) {
      for (let d = 0; d < 6; d++) {
        const step = neighbors({ q: 0, r: 0 })[d]!;
        const line = Array.from({ length }, (_, k) => ({ q: start.q + step.q * k, r: start.r + step.r * k }));
        if (line.every(plain)) return { model, settlement, at, line, step };
      }
    }
    throw new Error('no free straight run of land found — pick a different test seed');
  }

  it('places a line of wall hexes, each end joined to its neighbour', () => {
    const { model, settlement, line, step } = walledSetting(3);

    for (const hex of line) expect(model.placeBuilding(settlement.id, hex, 'palisade')).toBe(true);

    const middle = line[1]!;
    expect(model.getTile(middle.q, middle.r).buildingType).toBe('palisade');
    // The middle hex has exactly its two neighbours along the run, on opposite sides.
    const flags = model.wallNeighbourFlags(middle);
    expect(flags.filter(Boolean)).toHaveLength(2);
    const dir = neighbors({ q: 0, r: 0 }).findIndex((n) => n.q === step.q && n.r === step.r);
    expect(flags[dir]).toBe(true);
    expect(flags[(dir + 3) % 6]).toBe(true);
    // An end has one.
    expect(model.wallNeighbourFlags(line[0]!).filter(Boolean)).toHaveLength(1);
  });

  it('refuses a hex that would give a wall hex a third neighbour (walls never branch)', () => {
    const { model, settlement, line } = walledSetting(3);
    for (const hex of line) expect(model.placeBuilding(settlement.id, hex, 'palisade')).toBe(true);
    const middle = line[1]!;
    const side = neighbors(middle).find((n) => !line.some((l) => l.q === n.q && l.r === n.r) && model.getTile(n.q, n.r).terrain !== 'sea')!;

    expect(model.palisadePlacement(side, false)).toEqual({ ok: false, reason: 'branch' });
    expect(model.placeBuilding(settlement.id, side, 'palisade')).toBe(false);
    expect(model.getTile(side.q, side.r).buildingType).toBeUndefined();
  });

  it('places a gate only between two opposite wall hexes', () => {
    const { model, settlement, line } = walledSetting(3);
    const [a, middle, b] = line as [AxialCoord, AxialCoord, AxialCoord];

    // On its own, and beside one wall hex, there is no straight yet.
    expect(model.placeBuilding(settlement.id, middle, 'palisadegate')).toBe(false);
    expect(model.placeBuilding(settlement.id, a, 'palisade')).toBe(true);
    expect(model.palisadePlacement(middle, true)).toEqual({ ok: false, reason: 'gateNotStraight' });
    expect(model.placeBuilding(settlement.id, b, 'palisade')).toBe(true);

    expect(model.palisadePlacement(middle, true)).toEqual({ ok: true });
    expect(model.placeBuilding(settlement.id, middle, 'palisadegate')).toBe(true);
    expect(model.getTile(middle.q, middle.r).buildingType).toBe('palisadegate');
    // A gate counts as a wall hex for its neighbours.
    expect(model.wallNeighbourFlags(a).filter(Boolean)).toHaveLength(1);
  });

  it('refuses a gate on a bend', () => {
    const { model, settlement, line, step } = walledSetting(2);
    const [a, corner] = line as [AxialCoord, AxialCoord];
    // A third wall hex off the corner, at 60 degrees to the run: the corner would be a bend.
    const dir = neighbors({ q: 0, r: 0 }).findIndex((n) => n.q === step.q && n.r === step.r);
    const turn = neighbors(corner)[(dir + 1) % 6]!;
    if (model.getTile(turn.q, turn.r).ownerId !== settlement.id || model.getTile(turn.q, turn.r).terrain === 'mountain') throw new Error('pick another seed');

    expect(model.placeBuilding(settlement.id, a, 'palisade')).toBe(true);
    expect(model.placeBuilding(settlement.id, turn, 'palisade')).toBe(true);
    expect(model.palisadePlacement(corner, true)).toEqual({ ok: false, reason: 'gateNotStraight' });
    expect(model.palisadePlacement(corner, false)).toEqual({ ok: true });
  });

  it('refuses a wall on a river, a mountain, a bog and a lake, and on a hex outside the claim', () => {
    const { model, settlement, at, line } = walledSetting(3);
    const [river, bog, lake] = line as [AxialCoord, AxialCoord, AxialCoord];
    model.setRiverTiles([riverTile(river, 'straight')]);
    model.setBogTiles([
      { q: bog.q, r: bog.r, kind: 'shore', inDirections: [], outDirection: null, waterEdges: ['E'] },
      { q: lake.q, r: lake.r, kind: 'lake', inDirections: [], outDirection: null, waterEdges: [] },
    ]);
    const mountain = hexesInRadius(at, 40).find((c) => model.getTile(c.q, c.r).terrain === 'mountain');
    if (!mountain) throw new Error('no mountain near the settlement — pick a different test seed');

    expect(model.palisadePlacement(river, false)).toEqual({ ok: false, reason: 'river' });
    expect(model.placeBuilding(settlement.id, river, 'palisade')).toBe(false);
    for (const hex of [mountain, bog, lake]) {
      expect(model.palisadePlacement(hex, false)).toEqual({ ok: false, reason: 'notAllowedOnTerrain' });
    }
    expect(model.placeBuilding(settlement.id, bog, 'palisade')).toBe(false);
    expect(model.placeBuilding(settlement.id, { q: settlement.q + 40, r: settlement.r }, 'palisade')).toBe(false);
  });

  it('places a wall on plain bog moss and refuses a bog creek and shore', () => {
    const { model, settlement, line } = walledSetting(3);
    const [moss, creek, shore] = line as [AxialCoord, AxialCoord, AxialCoord];
    model.setBogTiles([
      { q: moss.q, r: moss.r, kind: 'bog', inDirections: [], outDirection: null, waterEdges: [] },
      { q: creek.q, r: creek.r, kind: 'creek', inDirections: ['W'], outDirection: 'E', waterEdges: [] },
      { q: shore.q, r: shore.r, kind: 'shore', inDirections: [], outDirection: null, waterEdges: ['E'] },
    ]);

    expect(model.palisadePlacement(moss, false)).toEqual({ ok: true });
    expect(model.placeBuilding(settlement.id, moss, 'palisade')).toBe(true);
    expect(model.getTile(moss.q, moss.r).buildingType).toBe('palisade');
    expect(model.palisadePlacement(creek, false)).toEqual({ ok: false, reason: 'notAllowedOnTerrain' });
    expect(model.palisadePlacement(shore, false)).toEqual({ ok: false, reason: 'notAllowedOnTerrain' });
    expect(model.placeBuilding(settlement.id, creek, 'palisade')).toBe(false);
  });

  it('counts queued wall orders as wall hexes when a new hex is judged', () => {
    const { model, line } = walledSetting(3);
    // Two orders in the queue, not standing: the third would complete a straight, not a branch...
    expect(model.palisadePlacement(line[1]!, false, [{ ...line[0]!, gate: false }, { ...line[2]!, gate: false }])).toEqual({ ok: true });
    // ... and a gate between two queued posts is accepted just like the server does.
    expect(model.palisadePlacement(line[1]!, true, [{ ...line[0]!, gate: false }, { ...line[2]!, gate: false }])).toEqual({ ok: true });
    expect(model.palisadePlacement(line[1]!, true, [{ ...line[0]!, gate: false }])).toEqual({ ok: false, reason: 'gateNotStraight' });
  });

  it('ends a wall in a sea end on a coastal-water hex, which takes no gate and exactly one land wall', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    settlement.level = 6;
    model.claimTerritory(settlement.id);
    const radius = model.borderRadius(settlement);
    const coastal = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).isCoastalWater === true);
    const shore = neighbors(coastal).find(
      (n) => model.getTile(n.q, n.r).ownerId === settlement.id && ['grass', 'sand', 'forest'].includes(model.getTile(n.q, n.r).terrain) && !model.getRiverTile(n.q, n.r),
    );
    if (!shore) throw new Error('no free shore hex beside the coastal water — pick a different test seed');

    // No land wall beside it yet: nothing to hang off.
    expect(model.palisadePlacement(coastal, false)).toEqual({ ok: false, reason: 'seaEnd' });
    expect(model.placeBuilding(settlement.id, shore, 'palisade')).toBe(true);
    expect(model.palisadePlacement(coastal, true)).toEqual({ ok: false, reason: 'notAllowedOnTerrain' });
    expect(model.palisadePlacement(coastal, false)).toEqual({ ok: true });
    expect(model.placeBuilding(settlement.id, coastal, 'palisade')).toBe(true);
    expect(model.getTile(coastal.q, coastal.r).terrain).toBe('sea');
  });

  it('marks a gate the server reports outside the realm, and clears it when the realm reaches it again', () => {
    const { model, settlement, line } = walledSetting(3);
    const snapshot = (outsideRealmSince: string | null) => ({
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [
        { q: line[0]!.q, r: line[0]!.r, type: 'palisade', level: 1 },
        { q: line[1]!.q, r: line[1]!.r, type: 'palisadegate', level: 2, outsideRealmSince },
      ],
    });
    const key = `${line[1]!.q},${line[1]!.r}`;

    model.applyServerSnapshot(settlement.id, snapshot('2026-11-01T10:00:00Z'));
    expect(model.standingPalisadeWalls().get(key)?.outsideRealm).toBe(true);
    expect(model.standingPalisadeWalls().get(`${line[0]!.q},${line[0]!.r}`)?.outsideRealm).toBeUndefined();

    model.applyServerSnapshot(settlement.id, snapshot(null));
    expect(model.standingPalisadeWalls().get(key)?.outsideRealm).toBeUndefined();
  });

  it('hands the pathfinder only standing walls (a level-0 foundation does not block), each with its owner', () => {
    const { model, settlement, line } = walledSetting(3);
    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [
        { q: line[0]!.q, r: line[0]!.r, type: 'palisade', level: 1 },
        { q: line[1]!.q, r: line[1]!.r, type: 'palisadegate', level: 2 },
        { q: line[2]!.q, r: line[2]!.r, type: 'palisade', level: 0 },
      ],
    });

    const standing = model.standingPalisadeWalls();
    expect([...standing.keys()].sort()).toEqual([line[0]!, line[1]!].map((c) => `${c.q},${c.r}`).sort());
    expect(standing.get(`${line[1]!.q},${line[1]!.r}`)).toEqual({ gate: true, owner: settlement.ownerId });
    // The foundation is still a wall hex for drawing: its neighbour joins it.
    expect(model.wallNeighbourFlags(line[1]!).filter(Boolean)).toHaveLength(2);
    expect(model.getTile(line[2]!.q, line[2]!.r).buildingLevel).toBe(0);
  });

  it('re-resolves a neighbour when a wall hex is razed', () => {
    const { model, settlement, line } = walledSetting(2);
    for (const hex of line) expect(model.placeBuilding(settlement.id, hex, 'palisade')).toBe(true);
    expect(model.wallNeighbourFlags(line[0]!).filter(Boolean)).toHaveLength(1);

    expect(model.razeBuilding(settlement.id, line[1]!)).toBe(true);

    expect(model.wallNeighbourFlags(line[0]!).filter(Boolean)).toHaveLength(0);
    expect(model.standingPalisadeWalls().size).toBe(1);
  });
});

describe('WorldModel Utgard walls and Jötun watchtowers', () => {
  const wall = (q: number, r: number, level: number, extra: { isGate?: boolean; piece?: 'straight180' | 'gate180' | 'end_coast' } = {}) => ({
    coord: { q, r },
    ring: 'inner' as const,
    piece: extra.piece ?? ('straight180' as const),
    dir: 'NW' as const,
    isGate: extra.isGate ?? false,
    level,
  });

  it('tags the hexes and reports a change only when something moved', () => {
    const model = new WorldModel(1);
    expect(model.setUtgardWalls([wall(5, 5, 2), wall(6, 5, 1)])).toBe(true);
    expect(model.getTile(5, 5).utgardWall).toEqual({ ring: 'inner', piece: 'straight180', dir: 'NW', isGate: false, level: 2 });
    expect(model.setUtgardWalls([wall(5, 5, 2)])).toBe(false);
    // A breach lowers the level on the same hex.
    expect(model.setUtgardWalls([wall(5, 5, 0)])).toBe(true);
    expect(model.getTile(5, 5).utgardWall?.level).toBe(0);

    expect(model.setJotunTowers([{ coord: { q: 9, r: 9 }, orientation: 'NE', level: 2 }])).toBe(true);
    expect(model.getTile(9, 9).jotunTower).toEqual({ orientation: 'NE', level: 2 });
    expect(model.setJotunTowers([{ coord: { q: 9, r: 9 }, orientation: 'NE', level: 2 }])).toBe(false);
  });

  it('hands the movement rules only standing walls, under the jötnar owner key, gates included', () => {
    const model = new WorldModel(1);
    model.setUtgardWalls([wall(5, 5, 2), wall(6, 5, 1, { isGate: true, piece: 'gate180' }), wall(7, 5, 0)]);

    const standing = model.standingPalisadeWalls();

    expect([...standing.keys()].sort()).toEqual(['5,5', '6,5']);
    expect(standing.get('5,5')).toEqual({ gate: false, owner: JOTNAR_OWNER_KEY });
    expect(standing.get('6,5')).toEqual({ gate: true, owner: JOTNAR_OWNER_KEY });
  });

  it('refuses to build on a wall (rubble included) or a watchtower hex, claimed or not', () => {
    const model = new WorldModel(20260825);
    const { settlement, at } = foundLandedSettlement(model);
    settlement.level = 6;
    model.claimTerritory(settlement.id);
    const free = hexesInRadius(at, model.borderRadius(settlement)).filter((c) => {
      const tile = model.getTile(c.q, c.r);
      return tile.ownerId === settlement.id && tile.terrain === 'grass' && !tile.buildingType && !model.getRiverTile(c.q, c.r);
    });
    const [onWall, onRubble, onTower, elsewhere] = free.slice(0, 4) as [AxialCoord, AxialCoord, AxialCoord, AxialCoord];
    model.setUtgardWalls([wall(onWall.q, onWall.r, 2), wall(onRubble.q, onRubble.r, 0)]);
    model.setJotunTowers([{ coord: onTower, orientation: 'SE', level: 2 }]);

    expect(model.placeBuilding(settlement.id, onWall, 'reindeerherder')).toBe(false);
    expect(model.placeBuilding(settlement.id, onRubble, 'reindeerherder')).toBe(false);
    expect(model.placeBuilding(settlement.id, onTower, 'reindeerherder')).toBe(false);
    expect(model.placeBuilding(settlement.id, elsewhere, 'reindeerherder')).toBe(true);
  });
});

describe('WorldModel bridge', () => {
  /** A settlement and one free owned grass hex to put a river on. */
  function bridgeSetting() {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const radius = model.borderRadius(settlement);
    const grass = findOwnedHex(model, settlement, radius, (c) => model.getTile(c.q, c.r).terrain === 'grass' && model.getTile(c.q, c.r).buildingType === undefined);
    return { model, settlement, grass };
  }
  const river = (at: AxialCoord, shape: RiverTile['shape'], width: RiverTile['width'], inDirections: RiverTile['inDirections'], outDirection: RiverTile['outDirection']): RiverTile => ({
    q: at.q, r: at.r, shape, width, inDirections, outDirection,
  });

  it.each(['straight', 'bend', 'bend60'] as const)('places a bridge on a wide %s river hex', (shape) => {
    const { model, settlement, grass } = bridgeSetting();
    model.setRiverTiles([river(grass, shape, 'river', ['W'], shape === 'straight' ? 'E' : 'SE')]);

    expect(model.bridgePlacement(grass)).toEqual({ ok: true });
    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(true);
    expect(model.getTile(grass.q, grass.r).buildingType).toBe('bridge');
  });

  it('refuses a bridge on a river hex that is not wide (a river that has only just begun)', () => {
    const { model, settlement, grass } = bridgeSetting();
    model.setRiverTiles([river(grass, 'straight', 'river', [], 'E')]);

    expect(model.bridgePlacement(grass)).toEqual({ ok: false, reason: 'notWide' });
    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(false);
    expect(model.getTile(grass.q, grass.r).buildingType).toBeUndefined();
  });

  it('refuses a bridge on a stream, whatever its shape', () => {
    const { model, settlement, grass } = bridgeSetting();
    model.setRiverTiles([river(grass, 'straight', 'stream', ['W'], 'E')]);

    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(false);
  });

  it.each(['spring', 'confluence', 'mouth'] as const)('refuses a bridge on a %s river tile', (shape) => {
    const { model, settlement, grass } = bridgeSetting();
    model.setRiverTiles([river(grass, shape, 'river', ['W', 'NW'], 'E')]);

    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(false);
  });

  it('refuses a bridge on dry land with no river', () => {
    const { model, settlement, grass } = bridgeSetting();

    expect(model.bridgePlacement(grass)).toEqual({ ok: false, reason: 'notWide' });
    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(false);
  });

  it('refuses a bridge on a wasted island', () => {
    const { model, settlement, grass } = bridgeSetting();
    model.setRiverTiles([river(grass, 'straight', 'river', ['W'], 'E')]);
    model.getTile(grass.q, grass.r).wasted = true;

    expect(model.bridgePlacement(grass)).toEqual({ ok: false, reason: 'wasted' });
    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(false);
  });

  it('hands the pathfinder only standing bridges (a level-0 foundation does not open the river), each with its level and owner', () => {
    const { model, settlement, grass } = bridgeSetting();
    const second = neighbors(grass)[0]!;
    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [
        { q: grass.q, r: grass.r, type: 'bridge', level: 3 },
        { q: second.q, r: second.r, type: 'bridge', level: 0 },
      ],
    });

    expect(model.getTile(second.q, second.r).buildingType).toBe('bridge');
    expect(model.getTile(second.q, second.r).buildingLevel).toBe(0);
    const standing = model.standingBridges();
    expect([...standing.keys()]).toEqual([`${grass.q},${grass.r}`]);
    expect(standing.get(`${grass.q},${grass.r}`)).toEqual({ level: 3, owner: settlement.ownerId });
  });

  it('a mill on the river is no bridge: its art shows a small one, but it opens nothing', () => {
    const { model, settlement, grass } = bridgeSetting();
    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [{ q: grass.q, r: grass.r, type: 'sawmill', level: 3 }],
    });

    expect(model.standingBridges().size).toBe(0);
  });

  it('forgets a bridge that is razed', () => {
    const { model, settlement, grass } = bridgeSetting();
    model.setRiverTiles([river(grass, 'straight', 'river', ['W'], 'E')]);
    expect(model.placeBuilding(settlement.id, grass, 'bridge')).toBe(true);
    expect(model.standingBridges().size).toBe(1);

    expect(model.razeBuilding(settlement.id, grass)).toBe(true);

    expect(model.standingBridges().size).toBe(0);
  });
});

describe('WorldModel.applyRivalBuildings', () => {
  const rivalBuilding = (q: number, r: number, over: Partial<{ type: string; level: number; ownerUserId: string | null }> = {}) => ({
    q, r, type: 'palisade', level: 2, settlementId: 'rival-1', ownerUserId: 'user-rival' as string | null, ...over,
  });

  it('puts the walls on their tiles like own walls, with the owner kept per hex', () => {
    const model = new WorldModel(20260825);
    model.applyRivalBuildings([rivalBuilding(5, 5), rivalBuilding(5, 6, { type: 'palisadegate', level: 1 }), rivalBuilding(5, 7, { ownerUserId: null })]);

    expect(model.getTile(5, 5)).toMatchObject({ buildingType: 'palisade', buildingLevel: 2, ownerId: 'rival-1' });
    expect(model.getTile(5, 6)).toMatchObject({ buildingType: 'palisadegate', buildingLevel: 1 });
    expect(model.rivalBuildingOwner(5, 5)).toBe('user-rival');
    expect(model.rivalBuildingOwner(5, 7)).toBeNull();
    expect(model.rivalBuildingOwner(9, 9)).toBeUndefined();
    // The piece a wall draws follows its wall neighbours, rival or not.
    expect(model.wallNeighbourFlags({ q: 5, r: 6 }).filter(Boolean)).toHaveLength(2);
  });

  it('places every building type of a rival, not just walls, and clears each one that is gone', () => {
    const model = new WorldModel(20260825);
    model.applyRivalBuildings([
      rivalBuilding(5, 5, { type: 'tower', level: 3 }),
      rivalBuilding(5, 6, { type: 'farm', level: 1 }),
      rivalBuilding(5, 7, { type: 'longhouse', level: 4 }),
    ]);

    expect(model.getTile(5, 5)).toMatchObject({ buildingType: 'tower', buildingLevel: 3, ownerId: 'rival-1' });
    expect(model.getTile(5, 6)).toMatchObject({ buildingType: 'farm', ownerId: 'rival-1' });
    expect(model.getTile(5, 7)).toMatchObject({ buildingType: 'longhouse', buildingLevel: 4 });
    expect(model.rivalBuildingOwner(5, 6)).toBe('user-rival');
    // Only walls are walls for the movement rules.
    expect(model.standingPalisadeWalls().size).toBe(0);

    model.applyRivalBuildings([rivalBuilding(5, 7, { type: 'longhouse', level: 4 })]);
    expect(model.getTile(5, 5).buildingType).toBeUndefined();
    expect(model.getTile(5, 6).buildingType).toBeUndefined();
    expect(model.getTile(5, 7).buildingType).toBe('longhouse');
  });

  it("a rival's cut-off tower (outsideRealm) claims no disc of its own, a connected one does", () => {
    const model = new WorldModel(20260825);
    const rival = model.registerSettlement({
      id: 'rival-1',
      ownerId: 'rival-1',
      ownerName: 'Rival',
      name: 'Rivalhold',
      q: 5,
      r: 5,
      level: 2,
      resources: { wood: 0, stone: 0, food: 0, brick: 0, iron: 0 } as never,
      rates: {} as never,
      foundedAt: 0,
    });
    model.applyRivalBuildings([
      rivalBuilding(9, 5, { type: 'tower', level: 1 }),
      { ...rivalBuilding(14, 5, { type: 'tower', level: 1 }), outsideRealm: true },
    ]);

    const centres = model.claimDiscsOf(rival.id).map((d) => `${d.q},${d.r}`);
    expect(centres).toContain('9,5');
    expect(centres).not.toContain('14,5');
  });

  it('replaces the previous set: moved walls follow and walls gone server-side disappear', () => {
    const model = new WorldModel(20260825);
    model.applyRivalBuildings([rivalBuilding(5, 5), rivalBuilding(5, 6)]);
    model.applyRivalBuildings([rivalBuilding(5, 6, { level: 3 })]);

    expect(model.getTile(5, 5).buildingType).toBeUndefined();
    expect(model.getTile(5, 5).buildingLevel).toBeUndefined();
    expect(model.rivalBuildingOwner(5, 5)).toBeUndefined();
    expect(model.getTile(5, 6).buildingLevel).toBe(3);
    expect([...model.standingPalisadeWalls().keys()]).toEqual(['5,6']);

    model.applyRivalBuildings([]);
    expect(model.standingPalisadeWalls().size).toBe(0);
  });

  it('keys a rival wall to its account (or its settlement when anonymous) for the route rules', () => {
    const model = new WorldModel(20260825);
    model.applyRivalBuildings([rivalBuilding(5, 5, { type: 'palisadegate' }), rivalBuilding(5, 6, { ownerUserId: null })]);

    const standing = model.standingPalisadeWalls();
    expect(standing.get('5,5')).toEqual({ gate: true, owner: 'user-rival' });
    expect(standing.get('5,6')).toEqual({ gate: false, owner: 'rival-1' });
  });

  it('never overwrites a hex one of the player\'s own settlements renders, nor clears it', () => {
    const model = new WorldModel(20260825);
    const { settlement } = foundLandedSettlement(model);
    const own = { q: settlement.q + 1, r: settlement.r };
    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.resources,
      buildings: [{ ...own, type: 'palisade', level: 1 }],
    });

    model.applyRivalBuildings([rivalBuilding(own.q, own.r), rivalBuilding(settlement.q, settlement.r, { type: 'longhouse' })], settlement.id);
    model.applyRivalBuildings([], settlement.id);

    expect(model.getTile(own.q, own.r)).toMatchObject({ buildingType: 'palisade', ownerId: settlement.id });
    expect(model.rivalBuildingOwner(own.q, own.r)).toBeUndefined();
  });

  // Regression: the buildings of the player's other settlements were only drawn after the player had opened (switched to) them.
  it('draws the buildings of an own settlement that was never opened, without treating them as a rival\'s', () => {
    const model = new WorldModel(20260825);
    const { settlement: opened } = foundLandedSettlement(model);
    const other = model.registerSettlement({
      id: 'own-2', ownerId: 'p1', ownerName: 'Tester', name: 'Second',
      q: opened.q + 40, r: opened.r, level: 1,
      resources: { ...opened.resources }, rates: { ...opened.rates },
      foundedAt: 0, realmId: 'own-2', islandId: opened.islandId,
    });
    const at = { q: other.q + 1, r: other.r };

    model.applyRivalBuildings([
      { ...at, type: 'palisade', level: 2, settlementId: other.id, ownerUserId: null },
    ]);

    expect(model.getTile(at.q, at.r)).toMatchObject({ buildingType: 'palisade', buildingLevel: 2, ownerId: other.id });
    // Own, not a rival's: no siege target, and routed as the player's own wall.
    expect(model.rivalBuildingOwner(at.q, at.r)).toBeUndefined();
    expect(model.standingPalisadeWalls().get(`${at.q},${at.r}`)?.owner).toBe('p1');

    model.applyRivalBuildings([]);
    expect(model.getTile(at.q, at.r).buildingType).toBeUndefined();
  });

  // Regression: a settlement opened once and then left kept its old buildings, because every ever-rendered hex was skipped.
  it('keeps updating an own settlement the player opened and then left', () => {
    const model = new WorldModel(20260825);
    const { settlement: left } = foundLandedSettlement(model);
    const at = { q: left.q + 1, r: left.r };
    model.applyServerSnapshot(left.id, {
      level: left.level, resources: left.resources, rates: left.rates, capacity: left.resources,
      buildings: [{ ...at, type: 'farm', level: 1 }],
    });

    model.applyRivalBuildings([{ ...at, type: 'farm', level: 3, settlementId: left.id, ownerUserId: null }], 'another-open-one');

    expect(model.getTile(at.q, at.r).buildingLevel).toBe(3);
  });
});

// The renderer caches each bog hex's edge geometry, which depends on its neighbours, and throws the cache away when
// this revision moves (HexMapRenderer.rebuildBogEdges) — so it must move whenever bog or giant hexes arrive.
describe('overlayRevision', () => {
  const bog: BogTile = { q: 3, r: 4, kind: 'bog', inDirections: [], outDirection: null, waterEdges: [] };

  it('moves when live bog tiles arrive or are replaced', () => {
    const model = new WorldModel();
    const before = model.overlayRevision;
    model.setBogTiles([bog]);
    const afterFirst = model.overlayRevision;
    expect(afterFirst).toBeGreaterThan(before);
    model.setBogTiles([]);
    expect(model.overlayRevision).toBeGreaterThan(afterFirst);
  });

  it('moves when a giant is placed', () => {
    const model = new WorldModel();
    const before = model.overlayRevision;
    model.setGiants([{ family: 'giantmountain', anchor: { q: 10, r: 10 }, orientation: 'SE' }]);
    expect(model.overlayRevision).toBeGreaterThan(before);
  });
});

// The chain rule (docs/design/economy.md section 5, "Towers have to be chained to a longhouse"; realmChain.ts mirrors the
// backend's ConnectedRealm): a tower claims and sees only while it is connected to one of the player's longhouses.
describe('WorldModel chained towers', () => {
  type Hex = { q: number; r: number };
  // Longhouse level 2 claims radius 3; a level-2 tower claims radius 2 (a straight line of towers every 2 hexes chains). Seed 1:
  // the landfall island runs straight east for 17 hexes, so the chain's discs stay on land and its coastal ring (open sea is never claimed).
  const setup = () => {
    const model = new WorldModel(1);
    const { settlement, at } = foundLandedSettlement(model);
    settlement.level = 2;
    const along = (k: number, from: Hex = at): Hex => ({ q: from.q + k, r: from.r });
    const snap = (target: { id: string; level: number; resources: typeof settlement.resources; rates: typeof settlement.rates }, towers: Hex[], level = 2) =>
      model.applyServerSnapshot(target.id, {
        level: target.level,
        resources: target.resources,
        rates: target.rates,
        capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
        buildings: towers.map((t) => ({ q: t.q, r: t.r, type: 'tower', level })),
      });
    const owner = (c: Hex) => model.getTile(c.q, c.r).ownerId;
    return { model, settlement, at, along, snap, owner };
  };

  it('a straight chain from the longhouse claims all the way out', () => {
    const { settlement, along, snap, owner } = setup();
    snap(settlement, [along(3), along(5), along(7)]);
    expect(owner(along(9))).toBe(settlement.id);
    expect(owner(along(10))).toBeUndefined();
  });

  it('a chain broken in the middle drops the far side and its vision', () => {
    const { model, settlement, along, snap, owner } = setup();
    snap(settlement, [along(3), along(5), along(7)]);
    expect(owner(along(9))).toBe(settlement.id);
    expect(model.visionDiscsFor(settlement)).toHaveLength(4);

    snap(settlement, [along(3), along(7)]);

    expect(owner(along(9))).toBeUndefined();
    expect(owner(along(8))).toBeUndefined();
    expect(owner(along(5))).toBe(settlement.id);
    expect(model.visionDiscsFor(settlement)).toHaveLength(2);
    expect(model.claimDiscsOf(settlement.id).some((d) => d.q === along(7).q)).toBe(false);
  });

  it('a tower cut off by a dropped link gets no border of its own, not even on its own hex', () => {
    const { model, settlement, along, snap } = setup();
    snap(settlement, [along(3), along(5), along(7)]);
    expect(model.realmBorderOwnerAt(along(7).q, along(7).r)).toBe(settlement.id);

    snap(settlement, [along(3), along(7)]); // the middle tower is gone: the far one is out of reach

    expect(model.realmBorderOwnerAt(along(7).q, along(7).r)).toBeUndefined();
    expect(model.realmBorderOwnerAt(along(5).q, along(5).r)).toBe(settlement.id);
  });

  it('reconnecting the chain claims the far side again', () => {
    const { settlement, along, snap, owner } = setup();
    snap(settlement, [along(3), along(7)]);
    expect(owner(along(9))).toBeUndefined();

    snap(settlement, [along(3), along(5), along(7)]);

    expect(owner(along(9))).toBe(settlement.id);
  });

  it("a second settlement of the same player on the island keeps a chain reached from the far end", () => {
    const { model, settlement, along, snap, owner } = setup();
    const second = model.registerSettlement({
      id: 'second',
      ownerId: settlement.ownerId,
      ownerName: settlement.ownerName,
      name: 'Second',
      q: along(10).q,
      r: along(10).r,
      level: 2,
      resources: settlement.resources,
      rates: settlement.rates,
      foundedAt: 0,
    });
    snap(settlement, [along(3)]);
    snap(second, [along(7)]); // the middle tower at 5 is gone: only the second longhouse reaches this one

    expect(model.claimDiscsOf(second.id).some((d) => d.q === along(7).q)).toBe(true);
    expect(owner(along(8))).toBe(second.id);
  });

  it("a broken link re-syncs the player's other settlement, whose tower was chained through it", () => {
    const { model, settlement, along, snap, owner } = setup();
    const second = model.registerSettlement({
      id: 'second',
      ownerId: settlement.ownerId,
      ownerName: settlement.ownerName,
      name: 'Second',
      q: along(20).q,
      r: along(20).r,
      level: 2,
      resources: settlement.resources,
      rates: settlement.rates,
      foundedAt: 0,
    });
    // The second settlement's tower at 5 stands on ground the first one's tower at 3 claims.
    snap(settlement, [along(3)]);
    snap(second, [along(5)]);
    expect(owner(along(7))).toBe(second.id);

    snap(settlement, []); // the first settlement's tower burns

    expect(owner(along(7))).toBeUndefined();
    expect(model.claimDiscsOf(second.id).some((d) => d.q === along(5).q)).toBe(false);
  });

  it("another player's longhouse never connects your towers", () => {
    const { model, settlement, along, snap, owner } = setup();
    const rival = model.registerSettlement({
      id: 'rival',
      ownerId: 'rival',
      ownerName: 'Rival',
      name: 'Rivalhold',
      q: along(8).q,
      r: along(8).r,
      level: 2,
      resources: settlement.resources,
      rates: settlement.rates,
      foundedAt: 0,
    });
    snap(settlement, [along(8)]); // stands next to the rival's longhouse, 8 hexes from our own

    expect(model.claimDiscsOf(settlement.id).some((d) => d.q === along(8).q)).toBe(false);
    expect(model.claimDiscsOf(rival.id)).toHaveLength(1);
    expect(owner(along(9))).not.toBe(settlement.id);
  });

  it('only connected towers count against the tower limit, and a build is allowed while one is cut off', () => {
    const { model, settlement, at, along, snap } = setup();
    settlement.level = 3; // allows exactly one tower
    snap(settlement, [along(7)]);
    expect(model.connectedTowerCount(settlement.id)).toBe(0);

    const spot = hexesInRadius(at, 3).find(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    )!;
    expect(model.placeBuilding(settlement.id, spot, 'tower')).toBe(true);
    expect(model.connectedTowerCount(settlement.id)).toBe(1);

    // Reconnected, the far tower counts again, even over the limit; nothing more can be built.
    snap(settlement, [spot, along(3), along(5), along(7)]);
    expect(model.connectedTowerCount(settlement.id)).toBe(4);
    const another = hexesInRadius(at, 3).find(
      (c) => (c.q !== at.q || c.r !== at.r) && isEmptyGrass(model, c),
    )!;
    expect(model.placeBuilding(settlement.id, another, 'tower')).toBe(false);
  });
});

// Live mode: the server sends the realm it resolved (SettlementResponse.realm); the model uses it instead of resolving locally.
describe('WorldModel server-resolved realm', () => {
  const setup = () => {
    const model = new WorldModel(20260825);
    const { settlement: a, at } = foundLandedSettlement(model);
    a.level = 2;
    const along = (k: number) => ({ q: at.q + k, r: at.r });
    // A different ownerId: local grouping can never link B to A, only the server's realm does.
    const b = model.registerSettlement({
      id: 'b',
      ownerId: 'other-owner-id',
      ownerName: a.ownerName,
      name: 'B',
      q: along(9).q,
      r: along(9).r,
      level: 2,
      resources: a.resources,
      rates: a.rates,
      foundedAt: 0,
    });
    const snap = (
      target: typeof a,
      towers: { q: number; r: number }[],
      realm?: { settlementId: string; discs: { q: number; r: number; radius: number }[] }[],
    ) =>
      model.applyServerSnapshot(target.id, {
        level: target.level,
        resources: target.resources,
        rates: target.rates,
        capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
        buildings: towers.map((t) => ({ q: t.q, r: t.r, type: 'tower', level: 2 })),
        // Nobody contests the ground here: a member holds every hex of its discs.
        realm: realm?.map((m) => ({ ...m, held: runsOf(hexesOfDiscs(m.discs)) })),
      });
    const owner = (c: { q: number; r: number }) => model.getTile(c.q, c.r).ownerId;
    // A land hex inside the disc of radius `radius` around `centre` but outside every other given disc.
    const landOnlyIn = (centre: { q: number; r: number }, radius: number, others: { q: number; r: number; radius: number }[]) =>
      hexesInRadius(centre, radius).find(
        (c) => model.isLand(c.q, c.r) && others.every((o) => hexDistance(o, c) > o.radius) && !model.getTile(c.q, c.r).buildingType,
      )!;
    return { model, a, b, at, along, snap, owner, landOnlyIn };
  };

  // The oldest member's read lists every member's buildings; `settlementId` says whose each one is. The server gives Ravens per member
  // (`RealmSight`: a member's own statue widens its own claim disc and its own towers), so the client must not pool them under the oldest.
  describe('per-member Odin Statue in a linked realm', () => {
    const linked = () => {
      const ctx = setup();
      const { a, b, at, along } = ctx;
      // The server lists each member's claim discs, a connected tower's own disc included: that is what makes a tower connected.
      // A's far tower disc reaches into B's home disc, so the two members form one connected realm.
      const aDiscs = [{ ...at, radius: 3 }, { ...along(1), radius: 2 }, { ...along(5), radius: 2 }];
      const bDiscs = [{ ...along(9), radius: 3 }, { ...along(8), radius: 2 }];
      const realm = [
        { settlementId: a.id, discs: aDiscs, held: runsOf(hexesOfDiscs(aDiscs)) },
        { settlementId: b.id, discs: bDiscs, held: runsOf(hexesOfDiscs(bDiscs)) },
      ];
      const apply = (buildings: { q: number; r: number; type: string; level: number; settlementId?: string }[]) =>
        ctx.model.applyServerSnapshot(a.id, {
          level: a.level,
          resources: a.resources,
          rates: a.rates,
          capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
          buildings,
          realm,
        });
      return { ...ctx, apply };
    };

    it("gives Ravens to the member that owns the statue, not to the oldest member", () => {
      const { model, a, b, along, apply } = linked();
      apply([{ ...along(8), type: 'odinstatue', level: 3, settlementId: b.id }]);
      expect(model.ravensRingsFor(b.id)).toBe(6);
      expect(model.ravensRingsFor(a.id)).toBe(0);
      // Wisdom keeps reading the whole read's highest statue (not changed here).
      expect(model.wisdomFactor(a.id)).toBeCloseTo(0.94, 9);
    });

    it("adds the oldest member's own statue to its own discs only, not to a newer member's tower", () => {
      const { model, a, b, along, apply } = linked();
      apply([
        { ...along(8), type: 'tower', level: 2, settlementId: b.id },
        { ...along(2), type: 'odinstatue', level: 3, settlementId: a.id },
        { ...along(1), type: 'tower', level: 2, settlementId: a.id },
      ]);
      expect(model.ravensRingsFor(a.id)).toBe(6);
      const radiusAt = (at: { q: number; r: number }) =>
        model.visionDiscsFor(a).find((d) => d.q === at.q && d.r === at.r)?.radius;
      expect(radiusAt(along(1))).toBe(2 + 6);
      expect(radiusAt(along(8))).toBe(2);
    });

    it("widens a newer member's tower by that member's own statue", () => {
      const { model, a, b, along, apply } = linked();
      apply([
        { ...along(8), type: 'tower', level: 2, settlementId: b.id },
        { ...along(10), type: 'odinstatue', level: 1, settlementId: b.id },
      ]);
      expect(model.visionDiscsFor(a).find((d) => d.q === along(8).q && d.r === along(8).r)?.radius).toBe(2 + 2);
      expect(model.towerRavensRings(a.id, along(8))).toBe(2);
    });

    it('drops a member\'s Ravens once its statue is gone from the list', () => {
      const { model, b, along, apply } = linked();
      apply([{ ...along(8), type: 'odinstatue', level: 3, settlementId: b.id }]);
      // Every member's longhouse is in the read, so the member is still listed once its statue is gone.
      apply([{ ...along(9), type: 'longhouse', level: 2, settlementId: b.id }]);
      expect(model.ravensRingsFor(b.id)).toBe(0);
    });

    it('still counts every member\'s shrine against the realm\'s one shrine (the server\'s rule)', () => {
      const { model, a, b, along, apply } = linked();
      apply([{ ...along(8), type: 'shrineofthor', level: 1, settlementId: b.id }]);
      expect(model.shrineCoords(a.id)).toEqual([{ q: along(8).q, r: along(8).r }]);
    });
  });

  it("claims a tower's ground for A when the server lists the tower's disc, and releases it once the realm drops it", () => {
    const { a, at, along, snap, owner, landOnlyIn } = setup();
    const home = { ...at, radius: 3 };
    const tower = { ...along(5), radius: 2 };
    const probe = landOnlyIn(tower, 2, [home]);
    snap(a, [along(5)]);
    expect(owner(probe)).toBeUndefined(); // locally the tower is cut off

    snap(a, [along(5)], [{ settlementId: a.id, discs: [home, tower] }]);
    expect(owner(probe)).toBe(a.id);

    snap(a, [along(5)], [{ settlementId: a.id, discs: [home] }]);
    expect(owner(probe)).toBeUndefined();
  });

  it("claims B's server-given connected disc for B, keeps it when B leaves the realm, and releases it on the next holders answer", () => {
    const { model, a, b, at, along, snap, owner, landOnlyIn } = setup();
    const aDisc = { ...at, radius: 3 };
    const bHome = { ...along(9), radius: 3 };
    // The disc geometry need not be a real chain: any land outside both longhouse discs works as B's connected tower.
    const towerHex = hexesInRadius(at, 12).find((c) => model.isLand(c.q, c.r) && hexDistance(c, at) > 3 && hexDistance(c, along(9)) > 3)!;
    const bTower = { ...towerHex, radius: 0 };
    const probe = landOnlyIn(bTower, 0, [aDisc, bHome]);

    snap(a, [], [
      { settlementId: a.id, discs: [aDisc] },
      { settlementId: b.id, discs: [bHome, bTower] },
    ]);
    expect(owner(probe)).toBe(b.id);
    expect(model.claimDiscsOf(b.id)).toEqual([bHome, bTower]);

    model.applyClaimHolders([holderOfHexes(a.id, hexesOfDiscs([aDisc])), holderOfHexes(b.id, hexesOfDiscs([bHome, bTower]))]);

    // B leaves the realm: its ground stays drawn as B's until the server names the holders again (no empty frame between).
    snap(a, [], [{ settlementId: a.id, discs: [aDisc] }]);
    expect(owner(probe)).toBe(b.id);
    expect(model.claimDiscsOf(b.id)).toEqual([{ ...bHome }]);

    model.applyClaimHolders([holderOfHexes(a.id, hexesOfDiscs([aDisc])), holderOfHexes(b.id, hexesOfDiscs([bHome]))]);
    expect(owner(probe)).toBeUndefined();
  });
});

// Docs/design/economy.md, "A linked group is one realm": two of the player's settlements whose claims touch draw one border around
// both, not a line along the seam between them (or round a hex one of them owns inside the other's claim).
describe('WorldModel linked realm border', () => {
  const setup = () => {
    const model = new WorldModel(1);
    const { settlement: a, at } = foundLandedSettlement(model);
    a.level = 2;
    model.claimTerritory(a.id);
    const along = (k: number) => ({ q: at.q + k, r: at.r });
    // Longhouse level 2 claims radius 3, so B six hexes east touches A along along(3).
    const b = model.registerSettlement({ ...a, id: 'zz-linked-b', name: 'B', ...along(6), level: 2, foundedAt: a.foundedAt + 1 });
    model.claimTerritory(b.id);
    return { model, a, b, at, along };
  };
  const realmEdges = (model: WorldModel, c: { q: number; r: number }) =>
    ownedAcrossEdges({ realmBorderKeyAt: (q, r) => model.realmBorderKeyAt(q, r) }, c, model.realmBorderKeyAt(c.q, c.r)!);

  it('draws no line on the seam between two touching settlements of the player', () => {
    const { model, a, b, along } = setup();
    const aSide = along(3);
    const bSide = along(4);
    expect(model.realmBorderOwnerAt(aSide.q, aSide.r)).toBe(a.id);
    expect(model.realmBorderOwnerAt(bSide.q, bSide.r)).toBe(b.id);
    expect(model.realmBorderKeyAt(aSide.q, aSide.r)).toBe(model.realmBorderKeyAt(bSide.q, bSide.r));
    // Both hexes sit on the axis between the two longhouses, deep inside the joined realm: no outer edge at all.
    expect(realmEdges(model, aSide).every(Boolean)).toBe(true);
    expect(realmEdges(model, bSide).every(Boolean)).toBe(true);
    // The joined realm's far rim still has its outline.
    const rim = along(9);
    expect(model.realmBorderOwnerAt(rim.q, rim.r)).toBe(b.id);
    expect(realmEdges(model, rim).some((owned) => !owned)).toBe(true);
  });

  it('keeps the line between two settlements of the player on different islands whose claims meet', () => {
    const { model, a, b, along } = setup();
    a.islandId = 'island-a';
    b.islandId = 'island-b';
    expect(model.realmBorderKeyAt(along(3).q, along(3).r)).not.toBe(model.realmBorderKeyAt(along(4).q, along(4).r));
  });

  it("keeps a hex inside the realm when B's building stands on ground only A claims", () => {
    const { model, a, b, at } = setup();
    const ground = hexesInRadius(at, 1).find((c) => model.isLand(c.q, c.r) && !model.getTile(c.q, c.r).buildingType)!;
    model.applyServerSnapshot(b.id, {
      level: b.level,
      resources: b.resources,
      rates: b.rates,
      capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
      buildings: [{ q: ground.q, r: ground.r, type: 'farm', level: 1 }],
    });
    expect(model.getTile(ground.q, ground.r).ownerId).toBe(b.id);
    expect(model.realmBorderOwnerAt(ground.q, ground.r)).toBe(a.id);
    expect(realmEdges(model, ground).every(Boolean)).toBe(true);
  });
});

// A settlement whose Longhouse is destroyed (level 0) sees nothing around its centre (docs/design/skirmish/realm-takeover.md);
// the same decision as its claim (`longhouseDiscs`). Its towers keep their sight only while chained to another Longhouse.
describe('WorldModel destroyed Longhouse vision', () => {
  type Hex = { q: number; r: number };
  const snapTowers = (
    model: WorldModel,
    s: { id: string; level: number; resources: Settlement["resources"]; rates: Settlement["rates"] },
    towers: Hex[],
  ) =>
    model.applyServerSnapshot(s.id, {
      level: s.level,
      resources: s.resources,
      rates: s.rates,
      capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
      buildings: towers.map((t) => ({ q: t.q, r: t.r, type: 'tower', level: 2 })),
    });

  it('has no centre vision disc, no visible and no border hexes', () => {
    const model = new WorldModel(1);
    const { settlement } = foundLandedSettlement(model);
    expect(model.visionDiscsFor(settlement)).toHaveLength(1);
    expect(model.visibleHexes(settlement).size).toBeGreaterThan(0);

    settlement.level = 0;

    expect(model.borderRadius(settlement)).toBe(0);
    expect(model.visionDiscsFor(settlement)).toEqual([]);
    expect(model.visibleHexes(settlement).size).toBe(0);
  });

  it('a tower chained to another Longhouse of the player keeps its sight, an unchained one sees nothing', () => {
    const model = new WorldModel(1);
    const { settlement: razed, at } = foundLandedSettlement(model);
    const other = model.registerSettlement({ ...razed, id: 'other', q: at.q + 20, r: at.r, level: 2 });
    razed.level = 0;
    const chained = { q: other.q - 2, r: other.r };
    const lone = { q: at.q + 1, r: at.r };

    snapTowers(model, razed, [chained, lone]);

    expect(model.visionDiscsFor(razed).map((d) => `${d.q},${d.r}`)).toEqual([`${chained.q},${chained.r}`]);
  });
});

// The onboarding pointer (LandingView's nextGuidedTargetCoord, via `guidedBuildTarget`) aims at the nearest realm hex `hexTakesBuilding` accepts. It used
// to check only ownership and emptiness, so on a start whose nearest grass/forest hex is a river or guarded-camp hex (the world
// generator promises the terrain only) it pointed at a hex where the ring offers neither the Reindeer Herder nor the Lumberjack.
describe('WorldModel.hexTakesBuilding — the onboarding pointer target', () => {
  const SEED = 20260825;

  function pointerTarget(model: WorldModel, settlement: Settlement, type: GuidedBuildType, queue: readonly GuidedQueueOrder[] = []): AxialCoord | null {
    return guidedBuildTarget(model, { q: settlement.q, r: settlement.r }, claimRadiusForLevel(settlement.level), type, (owner) => owner === settlement.id, queue);
  }

  it.each(['reindeerherder', 'lumberjack'] as const)('the %s target skips a river hex and lands where it can be built', (type) => {
    const control = new WorldModel(SEED);
    const { settlement: controlSettlement } = foundLandedSettlement(control);
    const nearest = pointerTarget(control, controlSettlement, type);
    expect(nearest).not.toBeNull();
    expect(control.getTile(nearest!.q, nearest!.r).terrain).toBe(GUIDED_BUILD_TERRAIN[type]);

    const model = new WorldModel(SEED);
    const { settlement } = foundLandedSettlement(model);
    model.setRiverTiles([riverTile(nearest!, 'straight')]);
    expect(model.hexTakesBuilding(nearest!, type)).toBe(false);
    expect(model.placeBuilding(settlement.id, nearest!, type)).toBe(false);

    const target = pointerTarget(model, settlement, type);
    expect(target).not.toBeNull();
    expect(target).not.toEqual(nearest);
    expect(model.placeBuilding(settlement.id, target!, type)).toBe(true);
  });

  it('the reindeer herder target skips a guarded camp hex, and takes a cleared one', () => {
    const control = new WorldModel(SEED);
    const { settlement: controlSettlement } = foundLandedSettlement(control);
    const nearest = pointerTarget(control, controlSettlement, 'reindeerherder')!;

    const model = new WorldModel(SEED);
    const { settlement } = foundLandedSettlement(model);
    model.setCamps([{ family: 'wolfden', coord: nearest, level: 2, orientation: 'SE' }]);
    expect(model.hexTakesBuilding(nearest, 'reindeerherder')).toBe(false);
    const target = pointerTarget(model, settlement, 'reindeerherder');
    expect(target).not.toBeNull();
    expect(target).not.toEqual(nearest);
    expect(model.placeBuilding(settlement.id, target!, 'reindeerherder')).toBe(true);

    model.getTile(nearest.q, nearest.r).camp!.empty = true;
    expect(model.hexTakesBuilding(nearest, 'reindeerherder')).toBe(true);
    expect(pointerTarget(model, settlement, 'reindeerherder')).toEqual(nearest);
  });

  it('refuses a hex with a building already on it', () => {
    const model = new WorldModel(SEED);
    const { settlement } = foundLandedSettlement(model);
    const target = pointerTarget(model, settlement, 'reindeerherder')!;
    expect(model.placeBuilding(settlement.id, target, 'reindeerherder')).toBe(true);
    expect(model.hexTakesBuilding(target, 'reindeerherder')).toBe(false);
  });
  // Once the server confirms a new building it sends it as a level-0 foundation in the settlement snapshot: the checklist
  // counts it as placed (onboarding ticks and completes on queue) and the pointer no longer aims at its hex.
  it('counts a level-0 foundation from the server as placed and never aims at its hex', () => {
    const model = new WorldModel(SEED);
    const { settlement } = foundLandedSettlement(model);
    const herderHex = pointerTarget(model, settlement, 'reindeerherder')!;
    model.applyServerSnapshot(settlement.id, {
      level: settlement.level,
      resources: settlement.resources,
      rates: settlement.rates,
      capacity: settlement.capacity!,
      buildings: [
        { q: settlement.q, r: settlement.r, type: 'longhouse', level: 1 },
        { q: herderHex.q, r: herderHex.r, type: 'reindeerherder', level: 0 },
      ],
    });
    const placed = model.listPlacedBuildings(settlement.id);
    expect(placed).toContain('reindeerherder');
    expect(nextGuidedType(placed)).toBe('lumberjack');
    expect(pointerTarget(model, settlement, 'reindeerherder')).not.toEqual(herderHex);
  });

  // Until the server answers, a queued build is only an optimistic order in `hud.queue` (no foundation on the tile yet).
  // The pointer used to count it as not placed and its hex as free for that wait, so it stayed on the herder's hex.
  it('moves on to the Lumberjack once the Reindeer Herder is queued, and never aims at the queued hex', () => {
    const model = new WorldModel(SEED);
    const { settlement } = foundLandedSettlement(model);
    const placed = model.listPlacedBuildings(settlement.id);
    const herderHex = pointerTarget(model, settlement, 'reindeerherder')!;
    expect(nextGuidedType(guidedTypesStarted(placed, []))).toBe('reindeerherder');

    const queue = [makePendingOrder('reindeerherder', herderHex)];
    expect(nextGuidedType(guidedTypesStarted(placed, queue))).toBe('lumberjack');
    const herderAgain = pointerTarget(model, settlement, 'reindeerherder', queue);
    expect(herderAgain).not.toBeNull();
    expect(herderAgain).not.toEqual(herderHex);

    queue.push(makePendingOrder('lumberjack', pointerTarget(model, settlement, 'lumberjack', queue)!));
    expect(nextGuidedType(guidedTypesStarted(placed, queue))).toBeNull();
  });
});

describe('WorldModel: Naglfar, a camp drawn as a 7-hex giant tile', () => {
  const anchor = { q: 40, r: 40 };
  const camp = { family: 'naglfar', coord: anchor, level: 1, orientation: 'SE' as const };
  const stateOf = (empty: boolean) => ({
    q: anchor.q,
    r: anchor.r,
    family: 'naglfar',
    orientation: 'SE',
    level: 1,
    effectiveLevel: 1,
    strong: true,
    guardRange: 8,
    garrison: empty ? { young: 0, adult: 0, alpha: 0 } : { young: 0, adult: 100, alpha: 1 },
    fullGarrison: { young: 0, adult: 100, alpha: 1 },
    empty,
    calmUntil: null,
    aggressive: !empty,
    clears: 0,
    removed: false,
    leftover: { wood: 0, stone: 0, food: 0, iron: 0 },
  });

  it('tags all 7 footprint hexes as a naglfar giant of the anchor and resolves each to the one camp', () => {
    const model = new WorldModel(20260824);
    model.setCamps([camp]);
    for (const { coord, part } of giantCoverage(anchor)) {
      const tile = model.getTile(coord.q, coord.r);
      expect(tile.giant).toMatchObject({ family: 'naglfar', anchor, part, orientation: 'SE' });
      expect(model.campAt(coord)?.family).toBe('naglfar');
      expect(model.campAnchorAt(coord)).toEqual(anchor);
      expect(model.campTileOf(tile).camp?.family).toBe('naglfar');
    }
    expect(model.camps()).toHaveLength(1);
    expect(model.campAt({ q: anchor.q + 2, r: anchor.r })).toBeUndefined();
  });

  it('shows the crewed art level while it has crew and the beaten one once its garrison is empty', () => {
    const model = new WorldModel(20260824);
    model.setCamps([camp]);
    const outer = giantCoverage(anchor)[3].coord;
    expect(model.giantArtLevelAt(model.getTile(outer.q, outer.r))).toBe(1);
    model.setCampStates([stateOf(false)]);
    expect(model.giantArtLevelAt(model.getTile(outer.q, outer.r))).toBe(1);
    expect(model.setCampStates([stateOf(true)])).toBe(true);
    expect(model.giantArtLevelAt(model.getTile(outer.q, outer.r))).toBe(0);
    expect(model.giantArtLevelAt(model.getTile(anchor.q, anchor.r))).toBe(0);
  });

  it('guards 8 hexes from the anchor, and a plain giant keeps art level 0', () => {
    const model = new WorldModel(20260824);
    model.setCamps([camp]);
    expect(model.getTile(anchor.q, anchor.r).camp?.guardRange).toBe(8);
    model.setGiants([{ family: 'giantmountain', anchor: { q: 60, r: 60 }, orientation: 'SE' }]);
    expect(model.giantArtLevelAt(model.getTile(60, 60))).toBe(0);
    expect(model.campAt({ q: 60, r: 60 })).toBeUndefined();
  });
});

describe('WorldModel mountain style and peak placements', () => {
  it('starts singleTile and tracks setMountainStyle', () => {
    const model = new WorldModel();
    expect(model.getMountainStyle()).toBe('singleTile');
    model.setMountainStyle('peak');
    expect(model.getMountainStyle()).toBe('peak');
  });

  it('answers which piece covers a hex across islands, and nothing elsewhere', () => {
    const model = new WorldModel();
    model.addPeakPlacements([{ piece: 'peaksc_pair', anchor: { q: 1, r: 1 }, orientation: 'E', cells: [{ q: 1, r: 1 }, { q: 1, r: 2 }], exits: [] }]);
    model.addPeakPlacements([{ piece: 'peaksc_end_a', anchor: { q: 9, r: 0 }, orientation: 'W', cells: [{ q: 9, r: 0 }], exits: [] }]);
    expect(model.peakCoverageAt({ q: 1, r: 2 })).toMatchObject({ placement: { piece: 'peaksc_pair' }, hex: { q: 0, r: 1 } });
    expect(model.peakCoverageAt({ q: 9, r: 0 })?.placement.piece).toBe('peaksc_end_a');
    expect(model.peakCoverageAt({ q: 0, r: 0 })).toBeUndefined();
  });
});

describe('peak placements of a demo island', () => {
  const SEED = 20260824;

  it('covers every mountain hex of a version-2 island, and one island only once', () => {
    const generation = { ...DEFAULT_GENERATION, generationVersion: GENERATION_V2 };
    const model = new WorldModel(SEED, generation);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, SEED);
    const plan = peakPlanAt(near.q, near.r, { seed: SEED, generation })!;
    expect(plan.pieces.length).toBeGreaterThan(0);
    for (const piece of plan.pieces) {
      for (const [q, r] of piece.cells) {
        expect(model.terrainOf(q, r)).toBe('mountain');
        expect(model.peakCoverageAt({ q, r }), `${q},${r}`).toBeDefined();
      }
    }
    const before = model.peakCoverageAt({ q: plan.pieces[0]!.anchorQ, r: plan.pieces[0]!.anchorR });
    model.addPeakPlanAt(near);
    expect(model.peakCoverageAt({ q: plan.pieces[0]!.anchorQ, r: plan.pieces[0]!.anchorR })).toBe(before);
  });

  it('builds an island\'s placements on demand once its rivers are in (live mode), the first time a mountain hex is asked for', () => {
    const generation = { ...DEFAULT_GENERATION, generationVersion: GENERATION_V2 };
    const model = new WorldModel(SEED, generation);
    const near = model.findLandfall({ q: 0, r: 0 })!;
    const plan = peakPlanAt(near.q, near.r, { seed: SEED, generation })!;
    const [q, r] = plan.pieces[0]!.cells[0]!;
    expect(model.peakCoverageAt({ q, r })).toBeUndefined();
    model.addPeakPlansOnDemand();
    expect(model.peakCoverageAt(near)).toBeUndefined();
    expect(model.peakCoverageAt({ q, r })?.placement.cells).toContainEqual({ q, r });
  });

  it('has no peak coverage on a version-1 island', () => {
    const model = new WorldModel(SEED, { ...DEFAULT_GENERATION, generationVersion: GENERATION_V1 });
    const near = model.findLandfall({ q: 0, r: 0 })!;
    model.placeGiantsForIsland(near, SEED);
    for (const c of hexesInRadius(near, 60)) expect(model.peakCoverageAt(c)).toBeUndefined();
  });
});

// docs/design/economy.md section 5: a linked realm is run from its oldest member, whose read carries every member's buildings.
// The server lists a newer member's tower disc under that member, so the tower still counts as connected on the oldest's map.
describe('WorldModel linked realm towers', () => {
  it('reads a newer member\'s tower as connected, with its sight, in the oldest member\'s snapshot', () => {
    const model = new WorldModel(20260825);
    const { settlement: oldest, at } = foundLandedSettlement(model);
    oldest.level = 2;
    const member = 'linked-member';
    const memberCentre = { q: at.q + 6, r: at.r };
    const tower = { q: at.q + 9, r: at.r };
    model.applyServerSnapshot(oldest.id, {
      level: oldest.level,
      resources: oldest.resources,
      rates: oldest.rates,
      capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
      // The member's tower comes in the oldest member's list of buildings, without saying whose it is.
      buildings: [{ ...tower, type: 'tower', level: 3 }],
      realm: [
        { settlementId: oldest.id, discs: [{ ...at, radius: 3 }], held: runsOf(hexesOfDiscs([{ ...at, radius: 3 }])) },
        {
          settlementId: member,
          discs: [{ ...memberCentre, radius: 3 }, { ...tower, radius: 3 }],
          held: runsOf(hexesOfDiscs([{ ...memberCentre, radius: 3 }, { ...tower, radius: 3 }])),
        },
      ],
    });

    expect(model.getTile(tower.q, tower.r).ownerId).toBe(oldest.id);
    expect(model.isTowerConnected(oldest.id, tower)).toBe(true);
    expect(model.visionDiscsFor(oldest)).toContainEqual({ ...tower, radius: 3 });
  });
});

// docs/design/combat.md section 1: where two realms overlap the hex stays with the realm that claimed it first. The server decides
// (`claim-holders`, `realm[].held`); the map draws its answer, never "own wins" or "oldest settlement wins".
describe('WorldModel first claim (holders)', () => {
  const rivalAt = (model: WorldModel, id: string, q: number, r: number) =>
    model.registerSettlement({
      id,
      ownerId: id,
      ownerName: 'Rival',
      name: 'Rivalhold',
      q,
      r,
      level: 2,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: 0,
    });

  it('draws a hex both realms cover with the holder the server names, an own tower does not take it from the older rival', () => {
    const model = new WorldModel(20260825);
    const { settlement: own, at } = foundLandedSettlement(model);
    own.level = 2;
    const rival = rivalAt(model, '01900000-0000-7000-8000-0000000000aa', at.q + 5, at.r);
    const contested = { q: at.q + 3, r: at.r };
    // The player holds the ground up to two hexes out; the rival claimed the rest of its disc, the contested ring-3 hex included.
    const ownDisc = hexesOfDiscs([{ ...at, radius: 2 }]);
    const rivalDisc = hexesOfDiscs([{ q: at.q + 5, r: at.r, radius: 3 }]).filter((c) => hexDistance(at, c) > 2);

    model.applyServerSnapshot(own.id, {
      level: own.level,
      resources: own.resources,
      rates: own.rates,
      capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
      buildings: [],
      realm: [{ settlementId: own.id, discs: [{ ...at, radius: 3 }], held: runsOf(ownDisc) }],
    });
    model.applyClaimHolders([holderOfHexes(own.id, ownDisc), holderOfHexes(rival.id, rivalDisc)]);

    expect(model.holderOf(contested.q, contested.r)).toBe(rival.id);
    expect(model.realmBorderOwnerAt(contested.q, contested.r)).toBe(rival.id);
    expect(model.getTile(contested.q, contested.r).ownerId).toBe(rival.id);
    expect(model.claimedHexCount(own.id)).toBe(ownDisc.length);
    // The own ground next to it is still the player's.
    expect(model.realmBorderOwnerAt(at.q + 2, at.r)).toBe(own.id);
  });

  it('releases the ground a settlement no longer holds when the next answer drops it', () => {
    const model = new WorldModel(20260825);
    const { settlement: own, at } = foundLandedSettlement(model);
    const hexes = hexesOfDiscs([{ ...at, radius: 2 }]);
    model.applyClaimHolders([holderOfHexes(own.id, hexes)]);
    expect(model.holderOf(at.q + 2, at.r)).toBe(own.id);

    model.applyClaimHolders([holderOfHexes(own.id, hexes.filter((c) => !(c.q === at.q + 2 && c.r === at.r)))]);
    expect(model.holderOf(at.q + 2, at.r)).toBeUndefined();
    expect(model.getTile(at.q + 2, at.r).ownerId).toBeUndefined();

    model.applyClaimHolders([]);
    expect(model.holderOf(at.q, at.r)).toBeUndefined();
  });

  it('keeps an older rival\'s ground in demo mode too: the local resolution gives a contested hex to the realm that claimed it first', () => {
    const model = new WorldModel(20260825);
    const { settlement: own, at } = foundLandedSettlement(model);
    own.level = 2;
    model.claimTerritory(own.id);
    // A rival founded later with an overlapping disc: the hexes the player already holds stay the player's.
    const rival = rivalAt(model, 'zz-rival', at.q + 5, at.r);
    model.claimTerritory(rival.id);

    const contested = { q: at.q + 3, r: at.r };
    expect(model.holderOf(contested.q, contested.r)).toBe(own.id);
    expect(model.holderOf(at.q + 4, at.r)).toBe(rival.id);
  });

  it('moves a hex from one holder to the next: the previous holder no longer counts it and the tile belongs to the new holder', () => {
    const model = new WorldModel(20260825);
    const { settlement: own, at } = foundLandedSettlement(model);
    own.level = 2;
    const rival = rivalAt(model, '01900000-0000-7000-8000-0000000000bb', at.q + 5, at.r);
    const moving = { q: at.q + 3, r: at.r };
    const ownDisc = hexesOfDiscs([{ ...at, radius: 3 }]);

    // The own ground arrives with the snapshot (not through a holders answer), then an answer names only the rival.
    model.applyServerSnapshot(own.id, {
      level: own.level,
      resources: own.resources,
      rates: own.rates,
      capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
      buildings: [],
      realm: [{ settlementId: own.id, discs: [{ ...at, radius: 3 }], held: runsOf(ownDisc) }],
    });
    expect(model.holderOf(moving.q, moving.r)).toBe(own.id);
    expect(model.claimedHexCount(own.id)).toBe(ownDisc.length);

    model.applyClaimHolders([holderOfHexes(rival.id, [moving])]);
    expect(model.holderOf(moving.q, moving.r)).toBe(rival.id);
    expect(model.getTile(moving.q, moving.r).ownerId).toBe(rival.id);
    expect(model.claimedHexCount(own.id)).toBe(ownDisc.length - 1);
    expect(model.claimedHexCount(rival.id)).toBe(1);
  });

  it('counts only the tower hexes the realm holds against the tower limit, not every hex inside its discs', () => {
    const model = new WorldModel(20260825);
    const { settlement: own, at } = foundLandedSettlement(model);
    own.level = 2;
    const rival = rivalAt(model, '01900000-0000-7000-8000-0000000000cc', at.q + 5, at.r);
    const mine = { q: at.q + 2, r: at.r };
    const lost = { q: at.q + 3, r: at.r };
    const ownDisc = hexesOfDiscs([{ ...at, radius: 3 }]);
    model.applyServerSnapshot(own.id, {
      level: own.level,
      resources: own.resources,
      rates: own.rates,
      capacity: { wood: 0, stone: 0, food: 0, iron: 0 },
      buildings: [],
      realm: [{ settlementId: own.id, discs: [{ ...at, radius: 3 }], held: runsOf(ownDisc) }],
    });
    expect(model.connectedTowerCount(own.id, [mine, lost])).toBe(2);

    model.applyClaimHolders([holderOfHexes(rival.id, [lost]), holderOfHexes(own.id, ownDisc.filter((c) => !(c.q === lost.q && c.r === lost.r)))]);
    expect(model.connectedTowerCount(own.id, [mine, lost])).toBe(1);
  });
});
