// Wall painting (premium, docs/design/quick-build.md): the line a Ctrl+drag lays along hexes, as a pure model. The drag only
// collects hexes (`appendPaintHex`); `computeWallLine` judges them in order: each hex's fit comes from the caller (the build ring's own
// verdict, told which earlier hexes of the line already count as wall), the line's cost and queue room are added up here.
import { coordKey, hexLine, type AxialCoord } from '../hex/coords';
import { resourceShortfall, RING_RESOURCE_KEYS, type RingCost, type RingStock } from './ringAvailability';

/**
 * The hexes of a drag after the pointer reached `hex`: the hexes between the last one and `hex` are filled in along the straight hex
 * line, and a hex that is already in the path is not added twice. Returns the same array when nothing was added.
 */
export function appendPaintHex(path: readonly AxialCoord[], hex: AxialCoord): readonly AxialCoord[] {
  const last = path[path.length - 1];
  if (!last) return [{ q: hex.q, r: hex.r }];
  const seen = new Set(path.map(coordKey));
  const added = hexLine(last, hex).filter((c) => !seen.has(coordKey(c)));
  return added.length ? [...path, ...added] : path;
}

export interface WallLineHex {
  coord: AxialCoord;
  /** A wall goes here: it is ordered on confirm. A red hex (false) is left out. */
  fits: boolean;
}

export interface WallLine {
  /** The line's hexes in order, green and red; ends at `stoppedAt` when the line was stopped. */
  hexes: WallLineHex[];
  /** Index (into `hexes`) of the hex the line stopped at (stock or queue room ran out), or null. It is red. */
  stoppedAt: number | null;
  /** The green hexes' cost added up. */
  cost: RingCost;
  /** Number of green hexes. */
  count: number;
}

export interface WallLineInput {
  /** The hexes in drag order. A hex that appears twice counts once. */
  path: readonly AxialCoord[];
  /** Whether a wall fits `hex`, with `earlier` (the line's green hexes so far) counted as wall, and what it costs. */
  fit: (hex: AxialCoord, earlier: readonly AxialCoord[]) => { fits: boolean; cost?: RingCost };
  /** What can be spent now. */
  stock: RingStock;
  /** How many more orders the queue can take (free slots plus room in the waiting queue). */
  queueRoom: number;
}

/**
 * Judges the path hex by hex. A hex that does not fit is red and the line goes on after it. The first hex that fits but whose cost, added
 * to the green hexes before it, the stock cannot pay, or that the queue has no room for, is red and ends the line: nothing after it is
 * looked at.
 */
export function computeWallLine({ path, fit, stock, queueRoom }: WallLineInput): WallLine {
  const hexes: WallLineHex[] = [];
  const greens: AxialCoord[] = [];
  const cost: RingCost = {};
  const seen = new Set<string>();
  let stoppedAt: number | null = null;
  for (const coord of path) {
    const key = coordKey(coord);
    if (seen.has(key)) continue;
    seen.add(key);
    const verdict = fit(coord, greens);
    if (!verdict.fits) {
      hexes.push({ coord, fits: false });
      continue;
    }
    const next: RingCost = { ...cost };
    for (const k of RING_RESOURCE_KEYS) {
      const add = verdict.cost?.[k] ?? 0;
      if (add) next[k] = (next[k] ?? 0) + add;
    }
    if (greens.length + 1 > queueRoom || Object.keys(resourceShortfall(next, stock)).length > 0) {
      hexes.push({ coord, fits: false });
      stoppedAt = hexes.length - 1;
      break;
    }
    Object.assign(cost, next);
    greens.push(coord);
    hexes.push({ coord, fits: true });
  }
  return { hexes, stoppedAt, cost, count: greens.length };
}
