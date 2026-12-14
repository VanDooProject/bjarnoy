import { neighbors, type AxialCoord } from '../hex/coords';

/**
 * What a realm's claim discs can cover (docs/design/combat.md): an island's land and its coastal ring, the water hexes with at least one
 * land neighbour. Open sea is never claimed, held or drawn. Mirrors the backend's `ClaimGround.FromTerrain` (`IClaimGround`).
 */
export function isClaimableGround(c: AxialCoord, isLand: (q: number, r: number) => boolean): boolean {
  return isLand(c.q, c.r) || neighbors(c).some((n) => isLand(n.q, n.r));
}
