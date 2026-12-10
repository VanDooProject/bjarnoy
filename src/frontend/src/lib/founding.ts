import type { RenownResponse } from '../api/types';
import { hexDistance, neighbors } from './hex/coords';
import type { Terrain } from './map/types';

/** Settlers that found a settlement together — mirrors `Founding.RequiredSettlers` in the backend. */
export const SETTLERS_PER_FOUNDING = 5;

/** Camp builders that set a beach camp up together (and are used up doing it) — mirrors `BeachCamp.RequiredBuilders` in the backend. */
export const CAMP_BUILDERS_PER_CAMP = 2;

/** What a beach camp costs, paid at set-out — mirrors `BeachCamp.Cost` in the backend. */
export const BEACH_CAMP_COST = { wood: 200, stone: 100, food: 0, iron: 0 } as const;

/**
 * What the camp builders of one army carry: every full set of `CAMP_BUILDERS_PER_CAMP` builders loads one camp cost into its loot
 * at set-out, whatever the army's mission (and a split of a field army takes one cost per full set with it). Mirrors the backend.
 */
export function campCostFor(builders: number): { wood: number; stone: number; food: number; iron: number } {
  const sets = Math.max(0, Math.floor(builders / CAMP_BUILDERS_PER_CAMP));
  return { wood: BEACH_CAMP_COST.wood * sets, stone: BEACH_CAMP_COST.stone * sets, food: 0, iron: 0 };
}

/** How long the army stands on the site before the camp is up, at world speed 1 — mirrors `BeachCamp.BuildDuration`. */
export const BEACH_CAMP_BUILD_SECONDS = 10 * 60;

/** Why the ring's "Set up camp" bubble is locked; see `campLock`. */
export type CampLock =
  | { reason: 'builders'; have: number; need: number }
  | { reason: 'resources'; cost: typeof BEACH_CAMP_COST };

/**
 * What stops a camp right now, or `null` when the army can go: the camp builders at home first, then the camp's cost against
 * what the settlement has free. Whether the site itself is fine is the ring's own filter (`isCampSite`).
 */
export function campLock(
  buildersAtHome: number,
  available: { wood: number; stone: number; food: number; iron: number },
): CampLock | null {
  if (buildersAtHome < CAMP_BUILDERS_PER_CAMP) {
    return { reason: 'builders', have: buildersAtHome, need: CAMP_BUILDERS_PER_CAMP };
  }
  if (available.wood < BEACH_CAMP_COST.wood || available.stone < BEACH_CAMP_COST.stone) {
    return { reason: 'resources', cost: BEACH_CAMP_COST };
  }
  return null;
}

/** Why the ring's "Send settlers" / "Land here" bubble is locked; see `foundingLock`. */
export type FoundingLock =
  | { reason: 'settlers'; have: number; need: number }
  | { reason: 'renown'; total: number; required: number }
  | { reason: 'renownUnknown' };

/**
 * What stops a founding right now, or `null` when the convoy can go. Settlers are checked first
 * (a missing convoy is the most direct blocker), then the account's renown, which the server
 * reports as `canFoundAnother`. Whether the target hex itself is foundable is `foundingOfferAt`'s part.
 */
export function foundingLock(
  settlersAtHome: number,
  renown: Pick<RenownResponse, 'total' | 'requiredForNextSettlement' | 'canFoundAnother'> | null,
): FoundingLock | null {
  if (settlersAtHome < SETTLERS_PER_FOUNDING) {
    return { reason: 'settlers', have: settlersAtHome, need: SETTLERS_PER_FOUNDING };
  }
  if (!renown) return { reason: 'renownUnknown' };
  if (!renown.canFoundAnother) {
    return { reason: 'renown', total: renown.total, required: renown.requiredForNextSettlement };
  }
  return null;
}

/**
 * A shoreline hex: land with at least one open-sea neighbour — mirrors `Shoreline.IsShoreline` in the backend.
 * Bog lakes (`lake`) are not sea. The ring offers "Land here" (a convoy that sails) on these, "Send settlers" elsewhere.
 */
export function isShorelineHex(coord: { q: number; r: number }, terrainOf: (q: number, r: number) => Terrain): boolean {
  const own = terrainOf(coord.q, coord.r);
  if (own === 'sea' || own === 'lake') return false;
  return neighbors(coord).some((n) => terrainOf(n.q, n.r) === 'sea');
}

/**
 * Whether a settlement may stand on this ground: grass or sand when the settlers come by land, sand only when they come by sea
 * (the convoy holds ships). Mirrors `Founding.GroundAllows` in the backend.
 */
export function foundingGroundAllows(terrain: Terrain, byFleet: boolean): boolean {
  return terrain === 'sand' || (!byFleet && terrain === 'grass');
}

/** What the ring offers on a free, unclaimed hex: "Land here" (a sand shore, by sea or land), "Settle here" (an own army stands on it) or "Send settlers". */
export type FoundingOfferKind = 'land-here' | 'settle-here' | 'send-settlers';

/**
 * Whether a hex lies inside any claim disc (every realm's Longhouse and tower discs, the player's own included; a settlement
 * centre counts as a radius-0 disc, so a ruin's centre is inside one too).
 */
export function isHexClaimed(coord: { q: number; r: number }, discs: Iterable<{ q: number; r: number; radius: number }>): boolean {
  for (const disc of discs) {
    if (hexDistance(coord, disc) <= disc.radius) return true;
  }
  return false;
}

/**
 * Whether nothing stands on a hex: no building of any player (a settlement centre is one), no wildlife camp. The occupancy part of
 * `BeachCamp.CheckSite` and `Founding.IsHexFoundable` in the backend, shared by `isCampSite` and `foundingOfferAt`.
 */
export function isHexFree(tile: { buildingType?: string; camp?: { removed?: boolean } }): boolean {
  if (tile.buildingType) return false;
  return !(tile.camp && !tile.camp.removed);
}

/**
 * The one decision "what founding bubble does this hex get", shared by the tile ring and the army ring. `null`: none, because
 * settlers cannot found there: a hex any realm claims (the player's own included), a hex with something on it, a river hex, a
 * giant, ground other than grass or sand. Otherwise the kind. "Land here" is only for a sand shore hex; a grass shore hex is founded
 * by land like any other grass. The server decides a hex inside a claim the client does not know about.
 */
export function foundingOfferAt(
  tile: { q: number; r: number; buildingType?: string; camp?: { removed?: boolean } },
  terrainOf: (q: number, r: number) => Terrain,
  riverAt: (coord: { q: number; r: number }) => unknown,
  giantAt: (coord: { q: number; r: number }) => unknown,
  claimDiscs: Iterable<{ q: number; r: number; radius: number }>,
  settlesHere: boolean,
): FoundingOfferKind | null {
  const terrain = terrainOf(tile.q, tile.r);
  if (riverAt(tile) || giantAt(tile) || !foundingGroundAllows(terrain, false)) return null;
  if (!isHexFree(tile) || isHexClaimed(tile, claimDiscs)) return null;
  const landHere = terrain === 'sand' && isShorelineHex(tile, terrainOf);
  return landHere ? 'land-here' : settlesHere ? 'settle-here' : 'send-settlers';
}

/**
 * Whether a hex can take a beach camp: sand on the shoreline, not a river hex, nothing standing on it (a building of any player,
 * a settlement centre, a wildlife camp) and not part of a giant — mirrors `BeachCamp.CheckSite`. There is no spacing rule: an enemy
 * realm is fine.
 */
export function isCampSite(
  tile: { q: number; r: number; terrain: Terrain; buildingType?: string; camp?: { removed?: boolean } },
  terrainOf: (q: number, r: number) => Terrain,
  giantAnchorAt: (coord: { q: number; r: number }) => unknown,
  riverAt: (coord: { q: number; r: number }) => unknown,
): boolean {
  if (riverAt(tile) || tile.terrain !== 'sand' || !isShorelineHex(tile, terrainOf)) return false;
  return isHexFree(tile) && !giantAnchorAt(tile);
}
