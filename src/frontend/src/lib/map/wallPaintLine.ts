// Wall painting (premium, docs/design/quick-build.md): the wall line a Ctrl+drag (or a Shift+drag after a Shift+click pick) lays, as a pure model. `wallPaintPath` gives the
// hexes from the drag's start to the hex under the pointer, as one straight or two straights joined by one wide bend; `computeWallLine`
// judges them in order: each hex's fit comes from the caller (the build ring's own verdict, told which earlier hexes of the line already
// count as wall), the line's cost and queue room are added up here.
import { coordKey, type AxialCoord } from '../hex/coords';
import { resourceShortfall, RING_RESOURCE_KEYS, type RingCost, type RingStock } from './ringAvailability';

/** The six straight directions of the hex grid, in turning order: neighbouring entries are 60° apart. */
const DIRECTIONS: readonly AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

const cube = (c: AxialCoord) => [c.q, c.r, -c.q - c.r] as const;

/** The grid direction (index into the six) closest to the offset `d`, e.g. the drag's first move. */
export function nearestDirection(d: AxialCoord): number {
  const [x, y, z] = cube(d);
  let best = 0;
  let bestDot = -Infinity;
  DIRECTIONS.forEach((dir, i) => {
    const [a, b, c] = cube(dir);
    const dot = x * a + y * b + z * c;
    if (dot > bestDot) [best, bestDot] = [i, dot];
  });
  return best;
}

/** `d` as `a` steps along direction `i` plus `b` steps along the next one (`i + 1`), both counts zero or more. */
function splitOffset(d: AxialCoord): { i: number; a: number; b: number } {
  for (let i = 0; i < 6; i++) {
    const u = DIRECTIONS[i]!;
    const v = DIRECTIONS[(i + 1) % 6]!;
    // Solve d = a·u + b·v; neighbouring grid directions span the lattice with determinant ±1, so a and b are whole numbers.
    const det = u.q * v.r - u.r * v.q;
    const a = (d.q * v.r - d.r * v.q) / det;
    const b = (u.q * d.r - u.r * d.q) / det;
    if (a >= 0 && b >= 0) return { i, a, b };
  }
  return { i: 0, a: 0, b: 0 };
}

const circularGap = (x: number, y: number) => Math.min(Math.abs(x - y), 6 - Math.abs(x - y));

/**
 * The wall line from `start` to `end`: one straight when both lie on a straight line of the grid, else two straights along neighbouring
 * grid directions, joined by one wide bend. The first straight runs in `firstDirection` (the drag's first move) when it is one of the two,
 * else in the one of the two closest to it; without a first move, the longer straight comes first.
 */
export function wallPaintPath(start: AxialCoord, end: AxialCoord, firstDirection?: number): AxialCoord[] {
  const { i, a, b } = splitOffset({ q: end.q - start.q, r: end.r - start.r });
  const legs = [
    { dir: DIRECTIONS[i]!, index: i, steps: a },
    { dir: DIRECTIONS[(i + 1) % 6]!, index: (i + 1) % 6, steps: b },
  ];
  const firstIsSecond =
    firstDirection === undefined
      ? b > a
      : circularGap(legs[1]!.index, firstDirection) < circularGap(legs[0]!.index, firstDirection);
  if (firstIsSecond) legs.reverse();
  const path: AxialCoord[] = [{ q: start.q, r: start.r }];
  let at = path[0]!;
  for (const leg of legs) {
    for (let k = 0; k < leg.steps; k++) {
      at = { q: at.q + leg.dir.q, r: at.r + leg.dir.r };
      path.push(at);
    }
  }
  return path;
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
