// What a selected radius-boost mill (Sawmill, Crop Mill, Hammer Forge) reaches: the hexes inside its range and, among them, the
// buildings it boosts. The same rule as `incomingRadiusBoostPercent` (buildingEconomy.ts), so the overlay never shows a boost the
// economy does not give.
import { hexDistance, hexesInRadius, type AxialCoord } from '../hex/coords';
import { RADIUS_BOOST_TARGETS, radiusBoostPercent, radiusBoostRange, takesPartInRadiusBoost } from './buildingEconomy';
import type { Tile } from './types';

export interface MillReach {
  coord: AxialCoord;
  /** Every hex within `range` of the mill, the mill's own hex excluded. */
  reach: AxialCoord[];
  /** The reach hexes holding a building the mill boosts. */
  boosted: AxialCoord[];
  /** The boost each of them gets from this mill. */
  percent: number;
  range: number;
}

/** The reach of the mill on `tile` at `coord`, or null when it is no standing radius-boost mill. */
export function millReachFor(coord: AxialCoord, tile: Tile | null | undefined, getTile: (q: number, r: number) => Tile): MillReach | null {
  if (!tile?.buildingType) return null;
  const targets = RADIUS_BOOST_TARGETS[tile.buildingType];
  if (!targets || !takesPartInRadiusBoost(tile, tile.ownerId)) return null;
  const level = tile.buildingLevel ?? 0;
  const range = radiusBoostRange(level);
  const reach = hexesInRadius(coord, range).filter((c) => hexDistance(coord, c) >= 1);
  const boosted = reach.filter((c) => {
    const other = getTile(c.q, c.r);
    return !!other.buildingType && targets.includes(other.buildingType) && takesPartInRadiusBoost(other, tile.ownerId);
  });
  return { coord, reach, boosted, percent: radiusBoostPercent(level), range };
}
