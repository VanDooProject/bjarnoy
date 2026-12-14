// Pure geometry of the area overlay (HexMapRenderer.setAreaOverlay: a mill's reach, a tower's claim): the border loop split into its two halves from the
// bottom-most vertex, hand-cut dashes along a partial half, where each boosted building's arrow lies on the border (so it pops when
// the drawing line passes it), and which border edge carries the boost label.
import type { Point } from '../hex/geometry';

export interface BorderLoop {
  /** The closed loop, rotated to start at its bottom-most vertex (not repeated at the end). */
  points: Point[];
  /** Cumulative arc length at each point, `lengths[0] = 0`; `total` is the whole perimeter. */
  lengths: number[];
  total: number;
}

const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/** Rotates a loop to start at its bottom-most vertex (largest y, then smallest x) and measures it. */
export function borderLoopFrom(outline: readonly Point[]): BorderLoop {
  let start = 0;
  outline.forEach((p, i) => {
    const s = outline[start]!;
    if (p.y > s.y + 1e-6 || (Math.abs(p.y - s.y) <= 1e-6 && p.x < s.x)) start = i;
  });
  const points = [...outline.slice(start), ...outline.slice(0, start)];
  const lengths = [0];
  for (let i = 1; i <= points.length; i++) lengths.push(lengths[i - 1]! + dist(points[i - 1]!, points[i % points.length]!));
  return { points, lengths: lengths.slice(0, points.length), total: lengths[points.length]! };
}

/** One half of the border, from the start vertex either forward (`dir` 1) or backward (-1) to the antipodal point (half the perimeter). */
export function halfPolyline(loop: BorderLoop, dir: 1 | -1): Point[] {
  const n = loop.points.length;
  const half = loop.total / 2;
  const out: Point[] = [loop.points[0]!];
  let walked = 0;
  for (let step = 0; step < n; step++) {
    const a = loop.points[dir === 1 ? step % n : (n - step) % n]!;
    const b = loop.points[dir === 1 ? (step + 1) % n : (n - step - 1 + n) % n]!;
    const len = dist(a, b);
    if (walked + len >= half - 1e-9) {
      const k = len === 0 ? 0 : (half - walked) / len;
      out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
      return out;
    }
    walked += len;
    out.push(b);
  }
  return out;
}

/** The first `fraction` (0..1) of a polyline by length. */
export function polylineUpTo(poly: readonly Point[], fraction: number): Point[] {
  let total = 0;
  for (let i = 1; i < poly.length; i++) total += dist(poly[i - 1]!, poly[i]!);
  let left = total * Math.min(1, Math.max(0, fraction));
  const out: Point[] = poly.length ? [poly[0]!] : [];
  for (let i = 1; i < poly.length && left > 1e-9; i++) {
    const a = poly[i - 1]!;
    const b = poly[i]!;
    const len = dist(a, b);
    if (len <= left) {
      out.push(b);
      left -= len;
    } else {
      out.push({ x: a.x + ((b.x - a.x) * left) / len, y: a.y + ((b.y - a.y) * left) / len });
      left = 0;
    }
  }
  return out;
}

/** Cuts a polyline into dashes (`on` long, `off` apart), starting with a dash at its first point. Each dash is a short polyline. */
export function dashPolyline(poly: readonly Point[], on: number, off: number): Point[][] {
  const dashes: Point[][] = [];
  let current: Point[] | null = null;
  let drawing = true;
  let left = on;
  if (poly.length) current = [poly[0]!];
  for (let i = 1; i < poly.length; i++) {
    let a = poly[i - 1]!;
    const b = poly[i]!;
    let len = dist(a, b);
    while (len > 1e-9) {
      const take = Math.min(left, len);
      const p = { x: a.x + ((b.x - a.x) * take) / len, y: a.y + ((b.y - a.y) * take) / len };
      if (drawing && current) current.push(p);
      left -= take;
      len -= take;
      a = p;
      if (left <= 1e-9) {
        if (drawing && current) dashes.push(current);
        drawing = !drawing;
        left = drawing ? on : off;
        current = drawing ? [p] : null;
      }
    }
  }
  if (drawing && current && current.length > 1) dashes.push(current);
  return dashes;
}

/**
 * How far along its half of the border (0..1) the drawing line is when it passes the border point nearest to `p`:
 * both halves draw at once, so the fraction is the same whichever half the point lies on.
 */
export function borderFractionNear(loop: BorderLoop, p: Point): number {
  const n = loop.points.length;
  let best = Infinity;
  let bestArc = 0;
  for (let i = 0; i < n; i++) {
    const a = loop.points[i]!;
    const b = loop.points[(i + 1) % n]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const k = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    const d = Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k));
    if (d < best) {
      best = d;
      bestArc = loop.lengths[i]! + k * Math.sqrt(len2);
    }
  }
  const half = loop.total / 2;
  return half === 0 ? 0 : Math.min(1, (bestArc <= half ? bestArc : loop.total - bestArc) / half);
}

export interface LabelPlacement {
  /** Edge midpoint pushed outward by `offset`. */
  x: number;
  y: number;
  /** Rotation in radians, normalised to -90..90 degrees (never upside down). */
  rotation: number;
}

/**
 * The border edge that carries the boost label: of the edges within 35 degrees of horizontal, the one whose midpoint maximises
 * `x - 1.6 y` (the top-right flat edge). Null when no edge is that flat. The text centre sits `offset` outside the edge.
 */
export function labelPlacement(loop: BorderLoop, offset: number): LabelPlacement | null {
  const n = loop.points.length;
  const cx = loop.points.reduce((s, p) => s + p.x, 0) / n;
  const cy = loop.points.reduce((s, p) => s + p.y, 0) / n;
  let best: { score: number; a: Point; b: Point } | null = null;
  for (let i = 0; i < n; i++) {
    const a = loop.points[i]!;
    const b = loop.points[(i + 1) % n]!;
    let deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (deg > 90) deg -= 180;
    if (deg < -90) deg += 180;
    if (Math.abs(deg) > 35) continue;
    const score = (a.x + b.x) / 2 - 1.6 * ((a.y + b.y) / 2);
    if (!best || score > best.score) best = { score, a, b };
  }
  if (!best) return null;
  const { a, b } = best;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  let rotation = Math.atan2(b.y - a.y, b.x - a.x);
  if (rotation > Math.PI / 2) rotation -= Math.PI;
  if (rotation < -Math.PI / 2) rotation += Math.PI;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let nx = -(b.y - a.y) / len;
  let ny = (b.x - a.x) / len;
  if (nx * (mx - cx) + ny * (my - cy) < 0) {
    nx = -nx;
    ny = -ny;
  }
  return { x: mx + nx * offset, y: my + ny * offset, rotation };
}
