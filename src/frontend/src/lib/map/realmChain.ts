// The chain rule — a client-side mirror of the backend's
// `Bjarnoy.Domain.Buildings.ConnectedRealm` (see that file's doc comment and
// docs/design/economy.md section 5, "Towers have to be chained to a
// longhouse"). A tower claims its ground only while it is CONNECTED: it stands
// on ground claimed by one of the player's longhouses, or by a tower that is
// itself connected. All of one player's settlements on one island are resolved
// together, so a chain reached by a longhouse from either end stays connected
// when a tower in the middle falls.
//
// Pure and unit-testable with plain data (`realmChain.test.ts`); every
// consumer of a tower's connection or vision reads the answer from here.
// With a server the realm is the one it resolved (`realmFromDiscs`, the discs
// of `SettlementResponse.realm`); without one the model resolves every realm
// together with the first-claim rule of `realmClaims.ts` and reads each realm's
// view from that. `resolveRealm` is that rule for one realm alone.
import type { AxialCoord } from '../hex/coords';
import type { ClaimDisc } from './shoreline';
import { resolveClaims } from './realmClaims';

/** One settlement as the chain rule sees it: its longhouse hex and level, and its standing towers (level 1 or more). */
export interface RealmSettlementInput {
  id: string;
  q: number;
  r: number;
  level: number;
  /** A beach camp: a `beachcamp` stands at its centre; its centre claim is its own hex (`centreClaimDiscs`). */
  isBeachCamp?: boolean;
  towers: ReadonlyArray<{ q: number; r: number; level: number }>;
}

/** The result of `resolveRealm`: which towers are connected and which discs the realm covers. */
export interface ConnectedRealm {
  /** Every connected disc of the player's settlements on the island (longhouse discs and connected towers' discs). */
  allDiscs: ClaimDisc[];
  /** The connected discs one settlement contributes: its longhouse disc first (none when its Longhouse is destroyed), then its connected towers' discs. */
  discsOf(settlementId: string): ClaimDisc[];
  /** Whether the standing tower (level 1 or more) of `settlementId` on `at` is connected. */
  isTowerConnected(settlementId: string, at: AxialCoord): boolean;
  /** Whether the realm HOLDS `at` (the claims resolve: first claim, not just inside a disc). */
  holds(at: AxialCoord): boolean;
  /** Number of distinct hexes of `towerHexes` (standing towers and queued tower orders) the realm holds — the ones that count against the tower limit (the backend's `Holds`). */
  countConnected(towerHexes: Iterable<AxialCoord>): number;
}

/**
 * Resolves one player's settlements on one island alone (no other realm contests its ground): the first-claim rule of
 * `realmClaims.ts` with one realm, which is the chain rule — a tower connects while a path of hexes the realm holds leads from a
 * longhouse to it. Pass only settlements of ONE player on ONE island. Demo mode and the docs example maps resolve all realms
 * together through `resolveClaims` and read each realm's view (`realmFromDiscs`) from that.
 */
export function resolveRealm(
  settlements: readonly RealmSettlementInput[],
  isClaimable: (c: AxialCoord) => boolean,
): ConnectedRealm {
  const resolution = resolveClaims([{ key: 'realm', settlements }], [], 0, () => null, isClaimable);
  return realmFromDiscs(
    settlements.map((s) => ({ settlementId: s.id, discs: resolution.discsOf(s.id) })),
    (at) => resolution.holds('realm', at),
  );
}

/**
 * The realm the server resolved: each member's connected discs, longhouse disc first (none when its Longhouse is destroyed),
 * then one per connected tower. A tower is connected when a disc of the realm is centred on its hex (a tower never stands on a
 * longhouse's hex, and one hex holds one tower). Which member the disc belongs to does not matter: the oldest member of a
 * linked realm reads every member's buildings as its own (`SettlementResponse.buildings`), while the server lists each tower's
 * disc under the member that built it. `holds` answers whether the realm holds a hex (the claims resolve).
 */
export function realmFromDiscs(
  members: ReadonlyArray<{ settlementId: string; discs: readonly ClaimDisc[] }>,
  holds: (at: AxialCoord) => boolean,
): ConnectedRealm {
  const discsBySettlement = new Map<string, ClaimDisc[]>();
  const reached: ClaimDisc[] = [];
  for (const m of members) {
    discsBySettlement.set(m.settlementId, m.discs.map((d) => ({ q: d.q, r: d.r, radius: d.radius })));
    reached.push(...(discsBySettlement.get(m.settlementId) ?? []));
  }
  return buildRealm(
    reached,
    discsBySettlement,
    (_id, at) => reached.some((d) => d.q === at.q && d.r === at.r),
    holds,
  );
}

/** The `ConnectedRealm` over resolved discs — the one place `holds`, `countConnected` and `discsOf` are built. */
function buildRealm(
  reached: ClaimDisc[],
  discsBySettlement: ReadonlyMap<string, ClaimDisc[]>,
  isTowerConnected: (settlementId: string, at: AxialCoord) => boolean,
  holds: (at: AxialCoord) => boolean,
): ConnectedRealm {
  return {
    allDiscs: reached,
    discsOf: (id) => discsBySettlement.get(id) ?? [],
    isTowerConnected,
    holds,
    countConnected(towerHexes) {
      const seen = new Set<string>();
      for (const h of towerHexes) {
        const key = `${h.q},${h.r}`;
        if (seen.has(key)) continue;
        if (holds(h)) seen.add(key);
      }
      return seen.size;
    },
  };
}
