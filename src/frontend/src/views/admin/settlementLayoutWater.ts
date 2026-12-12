import { isoTopPoints, type Point } from '../../lib/hex/geometry';
import { TILE_ORIENTATIONS, type TileOrientation } from '../../lib/map/types';

// Water geometry for the admin settlement editor: where a river, creek or lake shore sits inside one hex's top face,
// in the same tile-relative coordinates as `isoTopPoints` (add the tile's top-left to place it).

function indexOfDirection(direction: string): number {
  const index = TILE_ORIENTATIONS.indexOf(direction as TileOrientation);
  if (index < 0) throw new Error(`Unknown direction "${direction}"`);
  return index;
}

/** Polygon edge a direction's border with its neighbour lies on: `(3 - d) mod 6` (see `lib/map/types.ts`). */
function edgeIndexOf(direction: string): number {
  return (3 - indexOfDirection(direction) + 6) % 6;
}

/** The hex edge shared with the neighbour in `direction`, from polygon point i to point (i + 1) mod 6. */
export function edgeOf(direction: string, w: number, h: number): [Point, Point] {
  const points = isoTopPoints(w, h);
  const i = edgeIndexOf(direction);
  return [points[i]!, points[(i + 1) % 6]!];
}

export function edgeMidpoint(direction: string, w: number, h: number): Point {
  const [a, b] = edgeOf(direction, w, h);
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function hexCentre(w: number, h: number): Point {
  return { x: w / 2, y: h / 2 };
}

/**
 * The part of the hex that touches a lake: the centre plus the vertices of the contiguous run of water edges, in
 * polygon order (k edges give the centre and k + 1 vertices). One edge is a sixth of the hex, a half shore three.
 */
export function shoreWedgePoints(waterEdges: readonly string[], w: number, h: number): Point[] {
  const edges = new Set(waterEdges.map(edgeIndexOf));
  if (edges.size === 0 || edges.size >= 6) return [];

  // The run starts at the water edge whose predecessor is dry.
  let start = 0;
  for (const e of edges) {
    if (!edges.has((e + 5) % 6)) start = e;
  }

  const points = isoTopPoints(w, h);
  const wedge: Point[] = [hexCentre(w, h)];
  for (let k = 0; k < edges.size; k++) wedge.push(points[(start + k) % 6]!);
  wedge.push(points[(start + edges.size) % 6]!);
  return wedge;
}

/** SVG path data of the water's course through the hex: edge midpoint to centre per in-direction, centre to edge for the out. */
export function riverPath(
  inDirections: readonly string[],
  outDirection: string | null,
  w: number,
  h: number,
): string {
  const c = hexCentre(w, h);
  const fmt = (p: Point) => `${p.x.toFixed(2)} ${p.y.toFixed(2)}`;
  const segments = inDirections.map((d) => `M ${fmt(edgeMidpoint(d, w, h))} L ${fmt(c)}`);
  if (outDirection) segments.push(`M ${fmt(c)} L ${fmt(edgeMidpoint(outDirection, w, h))}`);
  return segments.join(' ');
}

/** Stroke width of a river tile (and, as `stream`, of a bog creek) relative to the tile width. */
export function riverStrokeWidth(width: string | undefined, tileW: number): number {
  switch (width) {
    case 'stream':
      return tileW * 0.06;
    case 'widen':
    case 'riverstream':
      return tileW * 0.1;
    default:
      return tileW * 0.14;
  }
}

/** Bog kinds whose hex borders a lake (`BogTileResponse.waterEdges` is the shore). */
const SHORE_KINDS: ReadonlySet<string> = new Set(['inlet', 'shore', 'half', 'mouth']);

export function hasShore(kind: string): boolean {
  return SHORE_KINDS.has(kind);
}
