// The fog the player sees is not only what their settlements see: every hex an army of theirs (or of a guildmate) walks over on its
// active leg is explored the moment it crosses into it (`ExploredAreaService`, `RealmSight`), so the mask changes at every edge crossing
// of such an army. The server does not publish an event for each of those (a world full of armies would make it a flood); the
// client knows the movement and the vision radius, so it knows when to ask again (`docs/plans/push-channel-phase3.md`, D2 = F1).
import type { AxialCoord } from '../../hex/coords';
import { edgeCrossingTimesMs } from '../../units/armyProgress';
import { toTexel, type MaskBounds } from './fogMaskLayout';

/** The active leg of an army as the wire carries it (own armies and the guildmates' stretches alike). */
export interface TrailLeg {
  path: readonly AxialCoord[];
  cumulativeHours?: readonly number[];
  edgeHours?: readonly number[];
  departedAt: string;
  arrivesAt: string;
}

/** Whether the hex lies inside the half-open texel box of the loaded fog window. */
export function hexInWindow(bounds: MaskBounds, hex: AxialCoord): boolean {
  const texel = toTexel(hex);
  return texel.u >= bounds.minU && texel.u < bounds.maxU && texel.v >= bounds.minV && texel.v < bounds.maxV;
}

/**
 * The next instant (ms, after `nowMs`) at which one of `legs` crosses into a hex inside the fog window, or null when none will. The
 * mask changes then, so the window is fetched again. A leg that has arrived, or whose remaining hexes are outside the window,
 * contributes nothing.
 */
export function nextTrailCrossingMs(legs: readonly TrailLeg[], bounds: MaskBounds | null, nowMs: number): number | null {
  if (!bounds) return null;
  let next: number | null = null;
  for (const leg of legs) {
    const times = edgeCrossingTimesMs(leg.path, leg.cumulativeHours, leg.edgeHours, Date.parse(leg.departedAt), Date.parse(leg.arrivesAt));
    for (let i = 1; i < times.length; i++) {
      if (!(times[i] > nowMs) || !hexInWindow(bounds, leg.path[i])) continue;
      if (next === null || times[i] < next) next = times[i];
      break;
    }
  }
  return next;
}
