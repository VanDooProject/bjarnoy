// What a selected tower of the player's own shows: the ground it claims, how far it sees and scouts, and the defence it gives, plus
// what its next level adds. The same radii the fog and the claim use (`towerClaimRadiusForLevel`, `towerVisibleRadius`,
// `towerExploredRadius`, Odin's Ravens on top), so the overlay and the card never show more than the game gives. A tower that is cut
// off from the realm's longhouses claims and sees nothing (`realmChain.ts`), so it has no area.
import { hexDistance, hexesInRadius, type AxialCoord } from '../hex/coords';
import { TOWER_DEFENCE_PERCENT_PER_LEVEL } from '../docs/shipDocs';
import { maxLevelFor, towerExploredRadius, towerVisibleRadius } from './buildingEconomy';
import { towerClaimRadiusForLevel } from './shoreline';
import type { Tile } from './types';

/** What the world tells about the tower's realm. */
export interface TowerAreaContext {
  /** Whether the owner is one of the player's own settlements. */
  isOwn(ownerId: string | null | undefined): boolean;
  /** Whether the tower of `settlementId` on `at` is connected to a longhouse. */
  isConnected(settlementId: string, at: AxialCoord): boolean;
  /** Odin's Ravens: the extra rings of vision of the tower of `settlementId` on `at` (its own member's, in a linked realm). */
  ravensRings(settlementId: string, at: AxialCoord): number;
}

/** What the next level changes: the numbers it reaches, and which of them grow. */
export interface TowerNextLevel {
  level: number;
  defencePercent: number;
  claimRadius: number;
  visionRadius: number;
  /** The claim reaches one more ring at this level. */
  claimGrows: boolean;
  /** The sight reaches at least one more ring at this level. */
  visionGrows: boolean;
}

export interface TowerArea {
  coord: AxialCoord;
  level: number;
  /** Connected to a longhouse: only a connected tower claims and sees. */
  connected: boolean;
  claimRadius: number;
  /** Line of sight, Odin's Ravens included. */
  visionRadius: number;
  /** Scouted rings, Odin's Ravens included. */
  exploredRadius: number;
  defencePercent: number;
  /** Every hex of the claim, the tower's own hex excluded. Empty when cut off. */
  claim: AxialCoord[];
  /** Every hex of the line of sight, the tower's own hex included. Empty when cut off. */
  vision: AxialCoord[];
  /** Null at the top level. */
  next: TowerNextLevel | null;
}

/** The numbers of a tower of `level` with `ravens` extra rings of vision. */
function numbersAt(level: number, ravens: number) {
  return {
    claimRadius: towerClaimRadiusForLevel(level),
    visionRadius: towerVisibleRadius(level) + ravens,
    exploredRadius: towerExploredRadius(level) + ravens,
    defencePercent: level * TOWER_DEFENCE_PERCENT_PER_LEVEL,
  };
}

/** The area of the tower on `tile` at `coord`, or null when it is no standing tower of the player's own. */
export function towerAreaFor(coord: AxialCoord, tile: Tile | null | undefined, context: TowerAreaContext): TowerArea | null {
  if (tile?.buildingType !== 'tower' || !tile.ownerId || !context.isOwn(tile.ownerId)) return null;
  const level = tile.buildingLevel ?? 0;
  if (level < 1) return null;
  const ravens = context.ravensRings(tile.ownerId, coord);
  const connected = context.isConnected(tile.ownerId, coord);
  const now = numbersAt(level, ravens);
  const max = maxLevelFor('tower');
  let next: TowerNextLevel | null = null;
  if (level < max) {
    const after = numbersAt(level + 1, ravens);
    next = {
      level: level + 1,
      defencePercent: after.defencePercent,
      claimRadius: after.claimRadius,
      visionRadius: after.visionRadius,
      claimGrows: after.claimRadius > now.claimRadius,
      visionGrows: after.visionRadius > now.visionRadius,
    };
  }
  return {
    coord,
    level,
    connected,
    ...now,
    claim: connected ? hexesInRadius(coord, now.claimRadius).filter((c) => hexDistance(coord, c) >= 1) : [],
    vision: connected ? hexesInRadius(coord, now.visionRadius) : [],
    next,
  };
}
