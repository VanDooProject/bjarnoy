import { isoGridPosition } from '../hex/geometry';
import { routeProgressAt } from '../units/armyProgress';
import { TILE_H, TILE_W } from './HexMapRenderer';

/** The eight points of the compass as the player sees the map (north is up on screen). */
export type CompassHeading = 'north' | 'northEast' | 'east' | 'southEast' | 'south' | 'southWest' | 'west' | 'northWest';

const COMPASS: CompassHeading[] = ['north', 'northEast', 'east', 'southEast', 'south', 'southWest', 'west', 'northWest'];

/**
 * The way an army on `movement` is heading at `now`, read off the hex step it is on (the same step the renderer places its marker on,
 * `routeProgressAt`) as a compass direction of the drawn map. Null for an army that stands: no route left to walk.
 */
export function armyCompassHeading(
  movement: {
    path: readonly { q: number; r: number }[];
    cumulativeHours?: readonly number[];
    edgeHours?: readonly number[];
    departedAt: string;
    arrivesAt: string;
  },
  now: number,
): CompassHeading | null {
  const progress = routeProgressAt(movement.path, movement.cumulativeHours, movement.edgeHours, Date.parse(movement.departedAt), Date.parse(movement.arrivesAt), now);
  if (!progress || progress.arrived) return null;
  const from = isoGridPosition(progress.from, TILE_W, TILE_H);
  const to = isoGridPosition(progress.to, TILE_W, TILE_H);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return null;
  // Degrees clockwise from north (screen y points down).
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
