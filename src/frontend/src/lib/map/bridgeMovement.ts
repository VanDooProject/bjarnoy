// How the world's standing bridges open a wide river to a land army: `PathRestrictions.bridgeCost` for one army owner. The TS twin of
// Bjarnoy.Domain's Movement/BridgeIndex.cs; the shared golden (river-pathing-golden.json) holds the two to the same routes.
//
// A wide river is impassable to land armies; a bridge on it (level 1 or more, a foundation does not open anything) makes it enterable:
// level 1 (causeway) costs 1 + CAUSEWAY_CROSSING_COST, level 2 (footbridge) 1 + FOOTBRIDGE_CROSSING_COST, level 3 (king's bridge)
// 1 + KINGS_BRIDGE_CROSSING_COST, all for every army (the ground under the river never sets the price); level 4 (guarded bridge) the same for its owner's armies and their friends (the same
// guild, or guilds at peace, like a palisade gate) and impassable for everyone else. Streams and fleets are unaffected.
//
// A ford (a bear rapids hex, the twin of BridgeIndex's `fords`) opens its wide river at the stream price 1 + riverCrossingCost for every
// army; a standing bridge on the ford hex wins over it (its own price, a guarded one's refusal included).
import { coordKey } from '../hex/coords';
import type { PathRestrictions } from './hexPath';

/** Extra cost, on top of the base 1.0 step, of crossing a wide river over a level-1 bridge: HexPathfinder.CausewayCrossingCost. */
export const CAUSEWAY_CROSSING_COST = 5.0;
/** Extra cost, on top of the base 1.0 step, of crossing a wide river over a level-2 bridge: HexPathfinder.FootbridgeCrossingCost. */
export const FOOTBRIDGE_CROSSING_COST = 3.0;
/** Extra cost, on top of the base 1.0 step, of crossing a wide river over a level-3 or level-4 bridge: HexPathfinder.KingsBridgeCrossingCost. */
export const KINGS_BRIDGE_CROSSING_COST = 0.5;
/** The highest bridge level: the guarded one that only its owner and their friends cross. */
export const GUARDED_BRIDGE_LEVEL = 4;

/** One standing bridge hex (level 1 or more) and whose it is (the same opaque owner key `PalisadeWall.owner` uses). */
export interface StandingBridge {
  level: number;
  owner: string;
  /** The hex lies outside its owner's realm: the bridge has no function and is open to every army, a guarded one included. */
  outsideRealm?: boolean;
}

export type StandingBridges = ReadonlyMap<string, StandingBridge>;

/**
 * What an army of `ownerKey` pays to enter the wide-river hex `c` over its bridge, or `null` when there is no bridge or it is a guarded
 * one the army may not cross.
 */
export function bridgeCrossingCost(
  bridge: StandingBridge | undefined,
  ownerKey: string,
  friendOwners: ReadonlySet<string> = new Set(),
): number | null {
  if (!bridge || bridge.level < 1) return null;
  switch (bridge.level) {
    case 1:
      return 1.0 + CAUSEWAY_CROSSING_COST;
    case 2:
      return 1.0 + FOOTBRIDGE_CROSSING_COST;
    case 3:
      return 1.0 + KINGS_BRIDGE_CROSSING_COST;
    default:
      return bridge.outsideRealm === true || bridge.owner === ownerKey || friendOwners.has(bridge.owner)
        ? 1.0 + KINGS_BRIDGE_CROSSING_COST
        : null;
  }
}

/** The world's ford hexes (bear rapids camps) with the stream crossing price a ford costs on top of the base step (`MovementRules.riverCrossingCost`). */
export interface Fords {
  hexes: ReadonlySet<string>;
  riverCrossingCost: number;
}

/** The `bridgeCost` restriction for an army of `ownerKey`, or `undefined` when no bridge stands and no ford lies. */
export function bridgeRestrictions(
  bridges: StandingBridges,
  ownerKey: string,
  friendOwners: ReadonlySet<string> = new Set(),
  fords?: Fords,
): Pick<PathRestrictions, 'bridgeCost'> | undefined {
  const hasFords = fords !== undefined && fords.hexes.size > 0;
  if (bridges.size === 0 && !hasFords) return undefined;
  return {
    bridgeCost: (c) => {
      const key = coordKey(c);
      const bridge = bridges.get(key);
      if (bridge) return bridgeCrossingCost(bridge, ownerKey, friendOwners);
      return hasFords && fords.hexes.has(key) ? 1.0 + fords.riverCrossingCost : null;
    },
  };
}
