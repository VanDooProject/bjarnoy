// The ground ring under the 3D troop figures (docs/design/ship-movement.md §4, "Troop figures"): a thin ellipse round the feet in
// the owner colour (realmColours.ts), solid while the army stands and dashed while it marches. It takes the place of the flag's
// colour, since the figures themselves are not tinted. Sizes are pixels of the 200 x 300 tile frame, like troopShade.ts.
import { FACE_SQUASH, type ShadeEllipse, type UnitFigureMeta } from './troopShade';

/** The ring's line width and opacity. */
export const TROOP_RING_WIDTH_PX = 2;
export const TROOP_RING_ALPHA = 0.9;
/** How far the ring reaches past the figures on either side, and its least half-width (a single figure). */
export const TROOP_RING_MARGIN_PX = 8;
export const TROOP_RING_MIN_RX = 16;
/** A marching army's dashes and the gaps between them, along the ring. */
export const TROOP_RING_DASH_PX = 7;
export const TROOP_RING_GAP_PX = 5;

/** The ring round the figures' feet: their half-width plus the margin, squashed like the top face. */
export function ringEllipse(meta: UnitFigureMeta): ShadeEllipse {
  const [x0, , x1] = meta.box;
  const rx = Math.max(TROOP_RING_MIN_RX, (x1 - x0) / 2 + TROOP_RING_MARGIN_PX);
  return { cx: meta.feet[0], cy: meta.feet[1], rx, ry: rx * FACE_SQUASH };
}

const RING_STEPS = 256;

/**
 * The dashes of an ellipse of radii `rx`, `ry` round (0, 0), as polylines: a whole number of dash + gap periods round it, each
 * dash `dash / (dash + gap)` of its period, measured along the ellipse so the dashes stay even where it curves tightest.
 */
export function ellipseDashes(rx: number, ry: number, dash = TROOP_RING_DASH_PX, gap = TROOP_RING_GAP_PX): [number, number][][] {
  const points: [number, number][] = [];
  const along = [0];
  for (let i = 0; i <= RING_STEPS; i++) {
    const a = (i / RING_STEPS) * 2 * Math.PI;
    points.push([rx * Math.cos(a), ry * Math.sin(a)]);
    if (i > 0) along.push(along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  }
  const perimeter = along[RING_STEPS]!;
  const count = Math.max(4, Math.round(perimeter / (dash + gap)));
  const period = perimeter / count;
  const on = (period * dash) / (dash + gap);
  const at = (s: number): [number, number] => {
    let i = 1;
    while (i < RING_STEPS && along[i]! < s) i++;
    const t = (s - along[i - 1]!) / (along[i]! - along[i - 1]!);
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    return [ax + (bx - ax) * t, ay + (by - ay) * t];
  };
  const dashes: [number, number][][] = [];
  for (let k = 0; k < count; k++) {
    const s0 = k * period;
    const s1 = s0 + on;
    const line: [number, number][] = [at(s0)];
    for (let i = 0; i <= RING_STEPS; i++) if (along[i]! > s0 && along[i]! < s1) line.push(points[i]!);
    line.push(at(s1));
    dashes.push(line);
  }
  return dashes;
}
