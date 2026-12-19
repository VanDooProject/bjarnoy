// Axial hex-coordinate math (flat-top orientation), shared by the world map
// and the settlement view so both read as the same lattice at different zoom
// (see docs/design/zip-brainstorms.md and prototypes/village_view/README.md).

export interface AxialCoord {
  q: number;
  r: number;
}

export interface OffsetCoord {
  col: number;
  row: number;
}

export function key(q: number, r: number): string {
  return `${q},${r}`;
}

export function coordKey(c: AxialCoord): string {
  return key(c.q, c.r);
}

export function parseKey(k: string): AxialCoord {
  const [q, r] = k.split(',').map(Number);
  return { q, r };
}

// Odd-q offset <-> axial, matching the legacy renderer's convention.
export function axialToOddQ(c: AxialCoord): OffsetCoord {
  const col = c.q;
  const row = c.r + (c.q - (c.q & 1)) / 2;
  return { col, row };
}

export function oddQToAxial(o: OffsetCoord): AxialCoord {
  const q = o.col;
  const r = o.row - (o.col - (o.col & 1)) / 2;
  return { q, r };
}

export const NEIGHBOR_DIRS: AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export function neighbors(c: AxialCoord): AxialCoord[] {
  return NEIGHBOR_DIRS.map((d) => ({ q: c.q + d.q, r: c.r + d.r }));
}

export function hexDistance(a: AxialCoord, b: AxialCoord): number {
  const aq = a.q, ar = a.r, as = -a.q - a.r;
  const bq = b.q, br = b.r, bs = -b.q - b.r;
  return Math.max(Math.abs(aq - bq), Math.abs(ar - br), Math.abs(as - bs));
}

/**
 * The straight hex line from `a` to `b`, both ends included (`hexDistance + 1` hexes; just `[a]` when they are the same hex): cube
 * lerp, each sample rounded to the nearest hex. Both ends are nudged by a fixed 1e-6 so a sample never lands on a rounding tie. The
 * C# twin is `HexCoord.Line`; both round with floor(x + 0.5) so the two agree bit for bit.
 */
export function hexLine(a: AxialCoord, b: AxialCoord): AxialCoord[] {
  const n = hexDistance(a, b);
  if (n === 0) return [{ q: a.q, r: a.r }];
  const aq = a.q + 1e-6, ar = a.r + 1e-6, as = -a.q - a.r - 2e-6;
  const bq = b.q + 1e-6, br = b.r + 1e-6, bs = -b.q - b.r - 2e-6;
  const line: AxialCoord[] = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    const fq = aq + (bq - aq) * t;
    const fr = ar + (br - ar) * t;
    const fs = as + (bs - as) * t;
    let q = Math.floor(fq + 0.5);
    let r = Math.floor(fr + 0.5);
    const s = Math.floor(fs + 0.5);
    const dq = Math.abs(q - fq);
    const dr = Math.abs(r - fr);
    const ds = Math.abs(s - fs);
    if (dq > dr && dq > ds) q = -r - s;
    else if (dr > ds) r = -q - s;
    line.push({ q: q + 0, r: r + 0 });
  }
  return line;
}

/**
 * Straight-line distance between two hex centres, in hex-spacing units — the
 * round metric, as opposed to `hexDistance`'s step count.
 *
 * The two differ in *shape*, not just precision, and that matters wherever a
 * distance is rendered rather than counted. A `hexDistance` disk is a
 * hexagon: its six axis directions reach ~15% further from the centre than
 * the directions between them (a displacement of d steps is d wide along an
 * axis and 0.866·d between axes). Every contour of a hexDistance field
 * therefore has six corners, which is exactly what a fog ramp built on it
 * shows once it is soft enough to see the shape of — noise can scramble a
 * contour, but not a bias that points the same six ways everywhere.
 *
 * Gameplay reach stays `hexDistance` — how far a thing extends is counted in
 * hexes, and always has been. This is for the fog mask's ramp, where the
 * question is "how far away does this *look*".
 *
 * Never larger than `hexDistance` for the same pair, and never smaller than
 * √3/2 of it, so a hexDistance-based prune around a euclidean query is
 * always safe if it is widened by 2/√3.
 */
export function hexEuclideanDistance(a: AxialCoord, b: AxialCoord): number {
  // Axial -> cartesian at unit centre spacing: adjacent hexes land exactly 1
  // apart, so the result is directly comparable with a hexDistance radius.
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  const x = dq + dr / 2;
  const y = dr * (Math.sqrt(3) / 2);
  return Math.sqrt(x * x + y * y);
}

// All hexes within `radius` of `center`, closest ring first — cheap enough to
// call for the small radii settlements use (border growth, fog reveal).
export function hexesInRadius(center: AxialCoord, radius: number): AxialCoord[] {
  const out: AxialCoord[] = [];
  for (let dq = -radius; dq <= radius; dq++) {
    const rMin = Math.max(-radius, -dq - radius);
    const rMax = Math.min(radius, -dq + radius);
    for (let dr = rMin; dr <= rMax; dr++) {
      out.push({ q: center.q + dq, r: center.r + dr });
    }
  }
  return out;
}

/**
 * The hexes at exactly `radius` steps from `center`, in a fixed order (starting due
 * east-ish and walking round). `hexesInRadius` returns whole discs, which is
 * quadratic when called for every radius in turn; scanning outward ring by ring is
 * linear in the area covered.
 */
export function hexRing(center: AxialCoord, radius: number): AxialCoord[] {
  if (radius === 0) return [{ q: center.q, r: center.r }];
  const out: AxialCoord[] = [];
  // Start at the corner `radius` steps in direction 4 (-1, +1), then walk the six sides.
  let q = center.q - radius;
  let r = center.r + radius;
  const sides = [
    { q: 1, r: 0 },
    { q: 1, r: -1 },
    { q: 0, r: -1 },
    { q: -1, r: 0 },
    { q: -1, r: 1 },
    { q: 0, r: 1 },
  ];
  for (const side of sides) {
    for (let step = 0; step < radius; step++) {
      out.push({ q, r });
      q += side.q;
      r += side.r;
    }
  }
  return out;
}
