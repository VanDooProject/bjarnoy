// Shared by the settlement hover tooltip (HexMapRenderer.hoverInfoFor) and
// BuildingModal.vue's build/details screen, so both always show the exact
// same "current stats" for a tile instead of two formulas drifting apart.
import type { ResourceLine } from '../../api/types';
import { hexDistance, neighbors, type AxialCoord } from '../hex/coords';
import { isLakeFishingHut } from './placementRules';
import type { Terrain, Tile } from './types';

export type BuildingKind = NonNullable<Tile['buildingType']>;

export type BuildingOutput =
  | { kind: 'resourceRate'; resource: 'wood' | 'stone' | 'food' | 'iron'; amount: number }
  | { kind: 'populationCapacity'; amount: number }
  | { kind: 'storageCapacity'; amount: number }
  | { kind: 'visionRing'; amount: number; explored: number };

export type BuildingModifier =
  | { kind: 'borderAnchor' }
  | { kind: 'trainsLandTroops' }
  | { kind: 'trainsShips' }
  | { kind: 'trainsCivilians' }
  | { kind: 'coastal' }
  | { kind: 'shrineFavour'; percent: number; domain: 'landAttack' | 'food' | 'wood' | 'shipAttack' }
  | { kind: 'odinFavour'; buildTimePercent: number; visionRings: number }
  | { kind: 'radiusBoost'; percent: number; range: number; resource: 'wood' | 'food' | 'iron' }
  // The boost a producer receives from the mills of its own settlement within their range (`incomingRadiusBoostPercent`).
  | { kind: 'millBoost'; percent: number; source: 'sawmill' | 'cropmill' | 'hammerschmiede' }
  // A wall hex (docs/design/economy.md section 5): it blocks every land army; the gate lets the owner's through.
  | { kind: 'palisadeWall' }
  | { kind: 'palisadeGate' }
  // A bridge (docs/design/economy.md section 5): it opens a wide river to land armies, the better the higher its level.
  | { kind: 'bridge'; level: number };

/**
 * Structured (not pre-formatted) so callers in different render contexts —
 * HexTooltip.vue and BuildingModal.vue, both translated via useI18n — can
 * each turn the same numbers into their own display text, rather than
 * baking one locale's phrasing into the shared formula.
 */
export interface BuildingLevelStats {
  output?: BuildingOutput;
  modifier?: BuildingModifier;
  /** The mill boost the building receives (a `millBoost` modifier), shown next to `modifier`. */
  receivedBoost?: Extract<BuildingModifier, { kind: 'millBoost' }>;
}

/** The tower levels up to which sight grows one ring per level (`FogVisionRadii.TowerLinearSightLevels`). */
const TOWER_LINEAR_SIGHT_LEVELS = 5;

/**
 * Mirrors `FogVisionRadii.TowerBorderRadius`: a tower's own border radius, the base of its sight. One ring per level up to level 5,
 * then one more ring every third level (6 at level 8, 7 at level 11, 11 at levels 23 to 25).
 */
export function towerBorderRadius(level: number): number {
  return level <= TOWER_LINEAR_SIGHT_LEVELS
    ? Math.max(0, level)
    : TOWER_LINEAR_SIGHT_LEVELS + Math.floor((level - TOWER_LINEAR_SIGHT_LEVELS) / 3);
}

/** Mirrors `FogVisionRadii.TowerVisibleRadius`: a tower sees its border radius + 1 rings (line of sight). */
export function towerVisibleRadius(level: number): number {
  return towerBorderRadius(level) + 1;
}

/** Mirrors `FogVisionRadii.TowerExploredRadius`: a tower scouts (explores) its border radius + 3 rings (`ScoutRingHexes`). */
export function towerExploredRadius(level: number): number {
  return towerBorderRadius(level) + 3;
}

/**
 * Which resource a radius-boost building raises the output of within its
 * range (see `RADIUS_BOOST_TARGETS` for which buildings). Sawmill/CropMill have
 * no production of their own any more — this replaces it.
 */
export const RADIUS_BOOST_RESOURCE: Partial<Record<BuildingKind, 'wood' | 'food' | 'iron'>> = {
  sawmill: 'wood',
  cropmill: 'food',
  // Raises the bog-ore works within range (BuildingCatalogue.RadiusBoostTargets).
  hammerschmiede: 'iron',
};

/**
 * Which building types a radius-boost building raises, mirroring
 * `BuildingCatalogue.cs`'s `RadiusBoostTargets`. Crop Mill grinds grain, so it
 * boosts Farm only — Pumpkin Farm is a different crop and is not boosted.
 */
export const RADIUS_BOOST_TARGETS: Partial<Record<BuildingKind, readonly BuildingKind[]>> = {
  sawmill: ['lumberjack'],
  cropmill: ['farm'],
  hammerschmiede: ['bogoreworks'],
};

/** The level the mills (Sawmill, Crop Mill) top out at — where their boost reaches +100%. */
const RADIUS_BOOST_MAX_LEVEL = 20;

/** Mirrors `BuildingCatalogue.RadiusBoostPercent`: linear from 5% at level 1 to 100% at level 20. */
export function radiusBoostPercent(level: number): number {
  const clamped = Math.min(Math.max(level, 1), RADIUS_BOOST_MAX_LEVEL);
  return 5 + (clamped - 1) * (95 / (RADIUS_BOOST_MAX_LEVEL - 1));
}

/** Mirrors `BuildingCatalogue.RadiusBoostRange`: 1 ring at levels 1-4, +1 ring every 4 levels after (5 at 17-20). */
export function radiusBoostRange(level: number): number {
  const clamped = Math.min(Math.max(level, 1), RADIUS_BOOST_MAX_LEVEL);
  return 1 + Math.floor((clamped - 1) / 4);
}

/** The widest range any radius booster reaches (`radiusBoostRange` at its top level). */
const RADIUS_BOOST_MAX_RANGE = radiusBoostRange(RADIUS_BOOST_MAX_LEVEL);

/**
 * Whether a building takes part in a radius boost (as the mill or as the boosted building): it stands (level 1+), inside the
 * realm, and belongs to `owner`'s settlement. The one rule `incomingRadiusBoostPercent` and the mill reach overlay share.
 */
export function takesPartInRadiusBoost(tile: Pick<Tile, 'buildingLevel' | 'buildingOutsideRealm' | 'ownerId'>, owner: string | undefined): boolean {
  return (tile.buildingLevel ?? 0) >= 1 && !tile.buildingOutsideRealm && tile.ownerId === owner;
}

/** A mill that raises a building, and its own share of the boost. */
export interface BoostingMill {
  coord: AxialCoord;
  type: 'sawmill' | 'cropmill' | 'hammerschmiede';
  level: number;
  percent: number;
}

/**
 * Every functioning booster of the same settlement (same `ownerId`) within its level's range of `tile` whose targets contain
 * `type`, strongest first, then nearest. The one rule the map overlay, the tooltip and `incomingRadiusBoostPercent` share.
 */
export function boostingMillsFor(
  type: BuildingKind,
  tile: AxialCoord & { ownerId?: string },
  getTile: (q: number, r: number) => Tile,
): BoostingMill[] {
  if (!Object.values(RADIUS_BOOST_TARGETS).some((targets) => targets?.includes(type))) return [];
  const owner = tile.ownerId ?? getTile(tile.q, tile.r).ownerId;
  const found: (BoostingMill & { distance: number })[] = [];
  for (let dq = -RADIUS_BOOST_MAX_RANGE; dq <= RADIUS_BOOST_MAX_RANGE; dq++) {
    for (let dr = -RADIUS_BOOST_MAX_RANGE; dr <= RADIUS_BOOST_MAX_RANGE; dr++) {
      const c = { q: tile.q + dq, r: tile.r + dr };
      const distance = hexDistance(tile, c);
      if (distance < 1 || distance > RADIUS_BOOST_MAX_RANGE) continue;
      const other = getTile(c.q, c.r);
      if (!other.buildingType || !RADIUS_BOOST_TARGETS[other.buildingType]?.includes(type)) continue;
      if (!takesPartInRadiusBoost(other, owner)) continue;
      const level = other.buildingLevel ?? 0;
      if (distance > radiusBoostRange(level)) continue;
      found.push({ coord: c, type: other.buildingType as BoostingMill['type'], level, percent: radiusBoostPercent(level), distance });
    }
  }
  found.sort((a, b) => b.percent - a.percent || a.distance - b.distance);
  return found.map(({ distance: _distance, ...mill }) => mill);
}

/** Mirrors the radius-boost part of `BuildingCatalogue.Totals`: the summed percent of `boostingMillsFor`. */
export function incomingRadiusBoostPercent(
  type: BuildingKind,
  tile: AxialCoord & { ownerId?: string },
  getTile: (q: number, r: number) => Tile,
): number {
  return boostingMillsFor(type, tile, getTile).reduce((sum, mill) => sum + mill.percent, 0);
}

/** The mill that boosts `type`, for the received-boost line. */
function boostSourceFor(type: BuildingKind): 'sawmill' | 'cropmill' | 'hammerschmiede' | undefined {
  return (['sawmill', 'cropmill', 'hammerschmiede'] as const).find((m) => RADIUS_BOOST_TARGETS[m]?.includes(type));
}

/**
 * Mirrors `BuildingCatalogue.MaxLevelFor` (docs/design/economy.md §4):
 * Longhouse 30; resource producers and Storage House 25; military/civic
 * buildings and the mills 20; Great Storehouse 10; Tower 25; shrines 5; Palisade and Palisade Gate 3; Bridge 4.
 * `hut` is demo-only (no backend entry) and gets the small-building ceiling.
 */
export function maxLevelFor(type: BuildingKind): number {
  switch (type) {
    case 'longhouse':
      return 30;
    case 'lumberjack':
    case 'quarry':
    case 'claybrickworks':
    case 'reindeerherder':
    case 'farm':
    case 'pumpkinfarm':
    case 'fishinghut':
    case 'bogoreworks':
    case 'storagehouse':
      return 25;
    case 'barracks':
    case 'archeryrange':
    case 'harbour':
    case 'shipyard':
    case 'townsquare':
    case 'cartworkshop':
    case 'druidhut':
    case 'smithy':
    case 'meadery':
    case 'sawmill':
    case 'cropmill':
    case 'hammerschmiede':
      return 20;
    case 'greatstorehouse':
    case 'hut':
      return 10;
    case 'tower':
      return 25;
    case 'shrineofthor':
    case 'shrineoffreyja':
    case 'shrineofullr':
    case 'shrineofnjord':
    case 'odinstatue':
      return 5;
    case 'palisade':
    case 'palisadegate':
      return 3;
    case 'bridge':
      return 4;
    case 'siegeworkshop':
      return 20;
    default:
      return 0;
  }
}

/**
 * Mirrors `BuildingCatalogue.MaxTowers`: how many towers a settlement with a
 * Longhouse at `longhouseLevel` may hold — none below LH 3, then
 * `1 + max(0, floor((LH − 5) / 2))` (1 for LH 3-6, 2 at LH 7, … 13 at LH 29-30).
 */
export function maxTowers(longhouseLevel: number): number {
  return longhouseLevel < 3 ? 0 : 1 + Math.max(0, Math.floor((longhouseLevel - 5) / 2));
}

/**
 * Every shrine building type — `BuildingCatalogue.GodOf(type) is not null`. A
 * settlement raises at most one of them in total
 * (`BuildRejection.SettlementAlreadyHasShrine`).
 */
export const SHRINE_BUILDING_TYPES: ReadonlySet<string> = new Set([
  'shrineofthor',
  'shrineoffreyja',
  'shrineofullr',
  'shrineofnjord',
  'odinstatue',
]);

/**
 * Mirrors `Settlement.BuildTimeFactor`: Odin's Wisdom takes 2% off every
 * build's duration per Odin Statue level (levels past 5 keep level 5's 10%).
 */
export function wisdomBuildTimeFactor(odinLevel: number): number {
  return 1 - 0.02 * Math.min(Math.max(odinLevel, 0), 5);
}

/**
 * Mirrors `Settlement.VisionBonusRings`: Odin's Ravens add two rings of fog
 * vision per Odin Statue level (10 at level 5) to the settlement's claim, its
 * towers and its travelling armies.
 */
export function ravensRings(odinLevel: number): number {
  return 2 * Math.min(Math.max(odinLevel, 0), 5);
}

/** Mirrors `BuildingCatalogue.GreatStorehouseStorageHouseLevel`: the Storage House level a Great Storehouse asks for. */
export const GREAT_STOREHOUSE_STORAGE_HOUSE_LEVEL = 25;

/**
 * Mirrors the count rule in `Settlement.PlanBuild`: a new Great Storehouse needs one more Storage House at level 25 than
 * the Great Storehouses already held (standing plus queued) — the n-th one needs n maxed Storage Houses.
 */
export function greatStorehouseStorageHousesNeeded(greatStorehousesHeld: number): number {
  return Math.max(greatStorehousesHeld, 0) + 1;
}

/** Mirrors `BuildingCatalogue.BogOreWorksIronAtLevelOne`: iron per hour a level-1 bog-ore works adds. */
export const BOG_ORE_WORKS_IRON_AT_LEVEL_ONE = 4;

/** Mirrors `BuildingCatalogue.ProductionFor`: each level adds `I1 · 1.20^(level−1)`, so a level's total output is `I1 · (1.20^L − 1) / 0.20`. */
function producerOutput(incrementAtLevelOne: number, level: number, multiplier = 1): number {
  return Math.round(incrementAtLevelOne * ((Math.pow(1.2, level) - 1) / 0.2) * multiplier);
}

/** Mirrors `BuildingCatalogue.GeometricCapacity`: `c1 · (g^L − 1) / (g − 1)` per resource. */
function geometricCapacity(c1: number, growth: number, level: number): number {
  return Math.round((c1 * (Math.pow(growth, level) - 1)) / (growth - 1));
}

export function scaleOutput(output: BuildingOutput, speedFactor: number): BuildingOutput {
  return output.kind === 'resourceRate' ? { ...output, amount: Math.round(output.amount * speedFactor) } : output;
}

/**
 * What an upgrade adds, split for the ring card: the output's gain over the current level (`gain`) and the new total.
 * Both are per hour and already scaled by the world's speed factor, like the server's production (`SettlementService`).
 * Only a resource rate has a gain; any other output (storage, vision, ...) comes back as `null`.
 */
export function upgradeRateGain(
  current: BuildingOutput | undefined,
  next: BuildingOutput | undefined,
  speedFactor: number,
): { gain: BuildingOutput; total: number } | null {
  if (current?.kind !== 'resourceRate' || next?.kind !== 'resourceRate' || current.resource !== next.resource) return null;
  const cur = scaleOutput(current, speedFactor) as typeof current;
  const nxt = scaleOutput(next, speedFactor) as typeof next;
  return { gain: { ...nxt, amount: nxt.amount - cur.amount }, total: nxt.amount };
}

/**
 * `buildingStatsFor` for a building standing on `tile`: reads whether it is a lake Fishing Hut and the mill boost it
 * receives off the map. One helper for the hover card, the building modal and the ring menu, so they can't drift apart.
 */
export function buildingStatsAt(
  type: BuildingKind,
  level: number,
  tile: AxialCoord & { bog?: Tile['bog']; ownerId?: string },
  getTile: (q: number, r: number) => Tile,
): BuildingLevelStats {
  const { onLake, radiusBoostPercent } = boostContextAt(type, tile, getTile);
  return buildingStatsFor(type, level, onLake, radiusBoostPercent);
}

/** The map-dependent inputs of `buildingStatsFor` for a building of `type` standing on `tile`. */
export function boostContextAt(
  type: BuildingKind,
  tile: AxialCoord & { bog?: Tile['bog']; ownerId?: string },
  getTile: (q: number, r: number) => Tile,
): { onLake: boolean; radiusBoostPercent: number } {
  return {
    onLake: isLakeFishingHut({ buildingType: type, bog: tile.bog }),
    radiusBoostPercent: incomingRadiusBoostPercent(type, tile, getTile),
  };
}

/** Whether any of `tile`'s six direct neighbours is one of `terrains`. */
export function isNearAnyOf(tile: AxialCoord, terrains: Terrain[], getTile: (q: number, r: number) => Tile): boolean {
  return neighbors(tile).some((c) => terrains.includes(getTile(c.q, c.r).terrain));
}

/**
 * Per-type/level output. None of this is tracked per-building anywhere (the
 * backend/WorldModel only know a settlement's *aggregate* rates, not a
 * single building's own output) so these are derived deterministically from
 * the building's type/level/neighbours purely for display — see HoverInfo's
 * doc comment in HexMapRenderer.ts for the full rationale.
 */
export function buildingStatsFor(
  type: BuildingKind,
  level: number,
  onLake = false,
  millBoostPercent = 0,
): BuildingLevelStats {
  const stats = buildingStatsWithoutMillBoost(type, level, onLake, millBoostPercent);
  const source = boostSourceFor(type);
  if (millBoostPercent > 0 && source) {
    stats.receivedBoost = { kind: 'millBoost', percent: Math.round(millBoostPercent), source };
  }
  return stats;
}

function buildingStatsWithoutMillBoost(
  type: BuildingKind,
  level: number,
  onLake: boolean,
  millBoostPercent: number,
): BuildingLevelStats {
  const millFactor = 1 + millBoostPercent / 100;
  switch (type) {
    // No building's output depends on the terrain around it. The herder is the starting food building; from LH 4
    // an island grows either Farm (Wheat soil) or PumpkinFarm (Pumpkin soil,
    // see ringCatalogue.ts's soilAllowsBuilding), which yields more.
    case 'reindeerherder':
      return { output: { kind: 'resourceRate', resource: 'food', amount: producerOutput(8, level) } };
    case 'farm':
      return { output: { kind: 'resourceRate', resource: 'food', amount: producerOutput(12, level, millFactor) } };
    case 'hut':
      return { output: { kind: 'populationCapacity', amount: level * 5 } };
    case 'tower':
      return {
        output: { kind: 'visionRing', amount: towerVisibleRadius(level), explored: towerExploredRadius(level) },
        modifier: { kind: 'borderAnchor' },
      };
    // No production/storage of its own — trains the land combat/siege
    // roster. No combat bonus (deferred), unlike
    // Tower, which is why this reads the same as Tower's own "no output"
    // shape rather than inventing a stat line with nothing behind it.
    case 'archeryrange':
    // The Siege Workshop trains the battering ram, the other half of the siege roster.
    case 'siegeworkshop':
      return { modifier: { kind: 'trainsLandTroops' } };
    case 'harbour':
    case 'shipyard':
      return { modifier: { kind: 'trainsShips' } };
    // Trains the land army's core line (Thrall/Spearman/Axeman/Berserker) in
    // place of the Longhouse — the same "trainsLandTroops" shape as Archery
    // Range above, which trains the rest of the roster (see
    // UnitCatalogue's doc comment on the backend for the exact split).
    case 'barracks':
      return { modifier: { kind: 'trainsLandTroops' } };
    // No production of its own — boosts every Lumberjack within its level's
    // range instead (see radiusBoostPercent/radiusBoostRange above).
    case 'sawmill':
      return {
        modifier: {
          kind: 'radiusBoost',
          percent: Math.round(radiusBoostPercent(level)),
          range: radiusBoostRange(level),
          resource: 'wood',
        },
      };
    // Mirrors BuildingCatalogue.cs's Longhouse(level): Uniform(250) * level.
    case 'longhouse':
      return { output: { kind: 'storageCapacity', amount: level * 250 } };
    // Mirrors BuildingCatalogue.cs's StorageHouse(level): 300 * (1.22^L - 1) / 0.22 per resource.
    case 'storagehouse':
      return { output: { kind: 'storageCapacity', amount: geometricCapacity(300, 1.22, level) } };
    // Mirrors BuildingCatalogue.cs's GreatStorehouse(level): 50000 * (1.25^L - 1) / 0.25 per resource.
    case 'greatstorehouse':
      return { output: { kind: 'storageCapacity', amount: geometricCapacity(50000, 1.25, level) } };
    case 'pumpkinfarm':
      return { output: { kind: 'resourceRate', resource: 'food', amount: producerOutput(13, level) } };
    // A Sawmill in range raises it (millFactor).
    case 'lumberjack':
      return { output: { kind: 'resourceRate', resource: 'wood', amount: producerOutput(8, level, millFactor) } };
    case 'quarry':
      return { output: { kind: 'resourceRate', resource: 'stone', amount: producerOutput(8, level) } };
    // Placed on coastal water itself (BuildingCatalogue.cs's FishingHut), not merely built near it; a hut on a bog
    // lake's inlet, shore or half shore stands on lake water, not the coast.
    case 'fishinghut':
      return {
        output: { kind: 'resourceRate', resource: 'food', amount: producerOutput(16, level) },
        modifier: onLake ? undefined : { kind: 'coastal' },
      };
    // Iron, from bog moss only; raised by the Hammer Forge. P1 is BuildingCatalogue.BogOreWorksIronAtLevelOne, tuned in the Economy lab.
    case 'bogoreworks':
      return {
        output: { kind: 'resourceRate', resource: 'iron', amount: producerOutput(BOG_ORE_WORKS_IRON_AT_LEVEL_ONE, level, millFactor) },
      };
    // No production of its own: raises every bog-ore works within range, like the Sawmill raises Lumberjacks.
    case 'hammerschmiede':
      return {
        modifier: {
          kind: 'radiusBoost',
          percent: Math.round(radiusBoostPercent(level)),
          range: radiusBoostRange(level),
          resource: 'iron',
        },
      };
    // Mirrors ShrineCatalogue.Favour.cs: +10% at level 1, +3%/level after,
    // capped at level 5 (+22%) so slotted runes always have headroom.
    case 'shrineofthor':
    case 'shrineoffreyja':
    case 'shrineofullr':
    case 'shrineofnjord': {
      const favour = Math.round((0.10 + 0.03 * (Math.min(level, 5) - 1)) * 100);
      const domain =
        type === 'shrineofthor'
          ? 'landAttack'
          : type === 'shrineoffreyja'
            ? 'food'
            : type === 'shrineofullr'
              ? 'wood'
              : 'shipAttack';
      return { modifier: { kind: 'shrineFavour', percent: favour, domain } };
    }
    // Mirrors ShrineCatalogue.Favour(Odin): Wisdom takes 2% off every build per
    // level, Ravens adds two rings of vision per level (levels past 5 keep the
    // level-5 favour).
    case 'odinstatue':
      return {
        modifier: {
          kind: 'odinFavour',
          buildTimePercent: Math.round((1 - wisdomBuildTimeFactor(level)) * 100),
          visionRings: ravensRings(level),
        },
      };
    // No production or storage of its own yet — its mead is meant for a
    // future morale-boost mechanic, same "no output" shape as townsquare/
    // druidhut below (see BuildingCatalogue.cs's Meadery doc comment).
    case 'meadery':
      return {};
    // No production of its own — boosts every Farm (not PumpkinFarm, see
    // RADIUS_BOOST_TARGETS) within range instead, same shape as Sawmill above.
    case 'cropmill':
      return {
        modifier: {
          kind: 'radiusBoost',
          percent: Math.round(radiusBoostPercent(level)),
          range: radiusBoostRange(level),
          resource: 'food',
        },
      };
    case 'claybrickworks':
      return { output: { kind: 'resourceRate', resource: 'stone', amount: producerOutput(8, level) } };
    // The Weaponsmith (display name; the type stays `smithy`): no production
    // or storage of its own, a troop-upgrade building only — same "no output"
    // shape as meadery above (see BuildingCatalogue.cs's Smithy doc comment).
    case 'smithy':
      return {};
    // Mirrors BuildingCatalogue.cs's CartWorkshop(level): purely a training
    // gate for the civilian roster it took over from the longhouse
    // (Provisioner/Settler) — no storage or production of its own.
    case 'cartworkshop':
      return { modifier: { kind: 'trainsCivilians' } };
    // A wall hex: no production, it stops land armies (the gate lets only its owner's through).
    case 'palisade':
      return { modifier: { kind: 'palisadeWall' } };
    case 'palisadegate':
      return { modifier: { kind: 'palisadeGate' } };
    // A bridge on a wide river: no production, it lets land armies over (the better the higher the level; BridgeIndex.cs).
    case 'bridge':
      return { modifier: { kind: 'bridge', level } };
    // No production or storage of its own yet — see BuildingType.TownSquare/
    // DruidHut's own doc comments on the backend (a future civic/rune
    // mechanic), same "no output" shape as the default case below.
    case 'townsquare':
    case 'druidhut':
      return {};
    default:
      return {};
  }
}

/** Cost growth per level: ×1.30 unless the building has its own. Mirrors BuildingCatalogue.cs's CostFactor calls. */
const COST_GROWTH: Partial<Record<BuildingKind, number>> = {
  longhouse: 1.34,
  smithy: 1.486,
  siegeworkshop: 1.379,
  sawmill: 1.313,
  cropmill: 1.313,
  hammerschmiede: 1.313,
  shrineofthor: 2.14,
  shrineoffreyja: 2.14,
  shrineofullr: 2.14,
  shrineofnjord: 2.14,
  odinstatue: 2.14,
  storagehouse: 1.2,
  greatstorehouse: 1.23,
  meadery: 1.3,
  druidhut: 1.619,
};

/** Cost growth per level of `type`. */
export function costGrowthOf(type: BuildingKind | string): number {
  return (COST_GROWTH as Partial<Record<string, number>>)[type] ?? 1.3;
}

function costFactor(type: BuildingKind, level: number): number {
  // The Longhouse grows x1.34 up to level 10 and x1.60 per level from level 11 on.
  if (type === 'longhouse') return Math.pow(1.34, Math.min(level, 10) - 1) * Math.pow(1.6, Math.max(level - 10, 0));
  return Math.pow(costGrowthOf(type), level - 1) * producerEarlyDiscount(type, level);
}

/** Mirrors `BuildingCatalogue.ProducerEarlyDiscount`: levels 1-3 of a resource producer cost 60%, 75% and 90% of the formula. */
const EARLY_DISCOUNT_TYPES: ReadonlySet<string> = new Set([
  'lumberjack',
  'quarry',
  'claybrickworks',
  'reindeerherder',
  'farm',
  'pumpkinfarm',
  'fishinghut',
  'bogoreworks',
]);
/** The early-level price factors of the producers (levels 1-3). */
export const DEFAULT_EARLY_DISCOUNT: readonly [number, number, number] = [0.6, 0.75, 0.9];
const EARLY_DISCOUNT = DEFAULT_EARLY_DISCOUNT;

/** Whether `type` is a resource producer whose first levels are discounted. */
export const isEarlyDiscountType = (type: string): boolean => EARLY_DISCOUNT_TYPES.has(type);

export function producerEarlyDiscount(type: string, level: number): number {
  return EARLY_DISCOUNT_TYPES.has(type) && level <= EARLY_DISCOUNT.length ? EARLY_DISCOUNT[level - 1] : 1;
}

const line = (wood: number, stone: number, food: number): ResourceLine => ({ wood, stone, food, iron: 0 });

// Base (level-1) resource cost per type, mirroring BuildingCatalogue.cs's
// per-type builders. Buildings cost no iron. "hut" has no backend
// catalogue entry — it's demo-only, see SettlementView.vue's build() doc
// comment — so it's approximated at the Reindeer Herder cost.
const SHRINE_COST = line(475000, 505000, 150000);
const BASE_COST: Record<BuildingKind, ResourceLine> = {
  hut: line(52, 36, 7),
  reindeerherder: line(52, 36, 7),
  farm: line(57, 29, 9),
  pumpkinfarm: line(55, 33, 8),
  fishinghut: line(49, 39, 7),
  lumberjack: line(16, 49, 30),
  quarry: line(55, 8, 33),
  claybrickworks: line(52, 10, 33),
  bogoreworks: line(42, 34, 20),
  hammerschmiede: line(59000, 37500, 10500),
  longhouse: line(120, 100, 60),
  tower: line(140, 200, 30),
  shrineofthor: SHRINE_COST,
  shrineoffreyja: SHRINE_COST,
  shrineofullr: SHRINE_COST,
  shrineofnjord: SHRINE_COST,
  odinstatue: SHRINE_COST,
  storagehouse: line(90, 50, 0),
  greatstorehouse: line(4500, 3000, 0),
  archeryrange: line(470, 200, 58),
  siegeworkshop: line(26500, 13000, 2200),
  beachcamp: line(0, 0, 0),
  harbour: line(150, 37, 12),
  shipyard: line(410, 99, 33),
  barracks: line(100, 78, 43),
  sawmill: line(41500, 59500, 5950),
  meadery: line(860, 470, 230),
  cropmill: line(59500, 41500, 5950),
  smithy: line(4100, 5100, 1000),
  townsquare: line(120, 130, 44),
  druidhut: line(1050, 640, 780),
  cartworkshop: line(680, 230, 75),
  // One wall hex, plain or gate: BuildingCatalogue.PalisadeHex.
  palisade: line(540, 150, 40),
  palisadegate: line(540, 150, 40),
  // Level 1 of BuildingCatalogue.BridgeLevels (the catalogue holds every level's own cost; demo mode raises it level by level).
  bridge: line(120, 0, 20),
};

/**
 * Mirrors `BuildingCatalogue.NiceRound`: a cost as a player reads it, per resource: below 100 to a whole number, 100 to 999 to the
 * nearest 10, and from four digits on to `5 · 10^(digits − 3)` (1,000-9,999 to 50, 10,000-99,999 to 500, ...).
 */
export function niceRound(value: number): number {
  if (value < 100) return Math.round(value);
  const digits = Math.floor(Math.log10(value)) + 1;
  const step = digits === 3 ? 10 : 5 * Math.pow(10, digits - 3);
  return Math.round(value / step) * step;
}

/**
 * Mirrors `BuildingCatalogue`'s brick-free levels: no stone at levels 1-10 of the Longhouse and 1-8 of the Lumberjack and
 * Reindeer Herder, then 25%, 50% and 75% of the stone on the next three levels and the full stone from the fourth on. The
 * Tower pays no stone at levels 1-5 and the full stone from level 6, no phasing in. The Clay Brickworks pays no stone at
 * level 1 and the full stone from level 2.
 */
const BRICK_FREE_LEVELS: Partial<Record<BuildingKind, { levels: number; phaseIn: boolean }>> = {
  longhouse: { levels: 10, phaseIn: true },
  tower: { levels: 5, phaseIn: false },
  lumberjack: { levels: 8, phaseIn: true },
  reindeerherder: { levels: 8, phaseIn: true },
  claybrickworks: { levels: 1, phaseIn: false },
};

/** The share (0..1) of the formula's stone that `type` pays at `level`, see `BRICK_FREE_LEVELS`. */
export function brickShareAt(type: string, level: number): number {
  const rule = BRICK_FREE_LEVELS[type as BuildingKind];
  if (!rule) return 1;
  const past = level - rule.levels;
  if (past <= 0) return 0;
  return rule.phaseIn && past <= 3 ? past * 0.25 : 1;
}

/** The undiscounted level-1 cost of `type` (`BuildingCatalogue`'s base, before the producers' early-level discount). */
export function levelOneBaseCost(type: BuildingKind): ResourceLine {
  return { ...BASE_COST[type] };
}

/** Resource cost to build `type` at `targetLevel` (1 for a fresh build, current level + 1 for an upgrade). */
export function buildingUpgradeCost(type: BuildingKind, targetLevel: number): ResourceLine {
  const base = BASE_COST[type];
  const factor = costFactor(type, targetLevel);
  return {
    wood: niceRound(base.wood * factor),
    stone: niceRound(base.stone * factor * brickShareAt(type, targetLevel)),
    food: niceRound(base.food * factor),
    iron: niceRound(base.iron * factor),
  };
}
