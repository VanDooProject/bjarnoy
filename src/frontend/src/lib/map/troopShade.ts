// The ground shade under the 3D troop figures (docs/design/ship-movement.md §4, "Troop figures"): the "soft, layered" treatment of
// 3D_assets' unit study (`scripts/review/unit_sheet.py`: `ground_pool`, `backdrop_shape`, `compose_layered`,
// `TREATMENTS["backdrop+pool-soft"]`). Two dark ellipses round a squad standing on a building or forest hex:
//
// - the pool, on the ground round the feet: drawn once as a layer of its own between the hex grounds and the tops, clipped to the
//   land hexes' top faces (so it crosses hex edges onto the neighbours' ground, under their buildings and trees), and again over
//   the squad's own hex's top (so it also lies on that hex's building);
// - the backdrop, behind the whole squad from its feet to its banner tops: drawn only over the squad's own hex's top, and faded out
//   within `BACKDROP_BAND_PX` of the hex outline (a top that covers its face with ground would otherwise end it in a hard line).
//
// Every pixel is shaded once: by the layer where the top is clear, by the second pass where it is not. All sizes here are pixels of
// the 200 x 300 tile frame the unit renders share with the tiles (TILE_ART_NATIVE_W wide); the renderer scales them like the art.

/** The shade's colour, #18120c: a warm near black, the palette's darkest earth. */
export const TROOP_SHADE_COLOR = 0x18120c;
/** The pool's strength at its core (150 of 255). */
export const POOL_ALPHA = 150 / 255;
/** The backdrop's strength at its core (135 of 255). */
export const BACKDROP_ALPHA = 135 / 255;
/** The share of each ellipse's radius over which it fades out (smoothstep), the core inside it at full strength. */
export const SHADE_FEATHER = 0.5;
/** How far down a squad on a building hex stands, in front of the building: its front spot. */
export const FRONT_SPOT_PX = 30;
/** How far inside the hex outline the backdrop is faded out, and how soft that fade is (± px round it). */
export const BACKDROP_BAND_PX = 18;
export const BACKDROP_BAND_SOFT_PX = 6;

/** The unit frame's anchor: where the hex centre at the unit's height lands (3D_assets docs/unit-models.md, "The sprite"). */
export const UNIT_ANCHOR = { x: 100, y: 186 } as const;
const FRAME_W = 200;
const FRAME_H = 300;
const FACE_Y = 140;
const FACE_H = 92;
/** How much the top face squashes a circle on the ground: its height over its width. */
export const FACE_SQUASH = FACE_H / FRAME_W;

/** A unit frame's figures (`bjarnoy.unit` in the atlas manifest): their box and the mean of each pixel column's lowest figure pixel. */
export interface UnitFigureMeta {
  /** [x, y]: the box's centre column and the feet line. */
  feet: [number, number];
  /** [x0, y0, x1, y1], exclusive of x1/y1 like PIL's getbbox. */
  box: [number, number, number, number];
}

/**
 * The figures of several frames drawn as one group, each frame moved by (dx, dy) frame px (a mixed army's triangle): one box round
 * all of them, its centre column, and their feet lines averaged by width (the mean of each column's lowest pixel, as for one frame).
 */
export function groupMeta(parts: ReadonlyArray<{ meta: UnitFigureMeta; dx: number; dy: number }>): UnitFigureMeta {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  let feetSum = 0;
  let widthSum = 0;
  for (const { meta, dx, dy } of parts) {
    const [bx0, by0, bx1, by1] = meta.box;
    x0 = Math.min(x0, bx0 + dx);
    y0 = Math.min(y0, by0 + dy);
    x1 = Math.max(x1, bx1 + dx);
    y1 = Math.max(y1, by1 + dy);
    feetSum += (meta.feet[1] + dy) * (bx1 - bx0);
    widthSum += bx1 - bx0;
  }
  return { feet: [(x0 + x1) / 2, feetSum / widthSum], box: [x0, y0, x1, y1] };
}

export interface ShadeEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** The pool round the feet: 2.7 times the figures' half-width (+5 px), between 60 and 100 px, squashed like the top face. */
export function poolEllipse(meta: UnitFigureMeta): ShadeEllipse {
  const [x0, , x1] = meta.box;
  const rx = Math.min(100, Math.max(60, ((x1 - x0) / 2 + 5) * 2.7));
  return { cx: meta.feet[0], cy: meta.feet[1], rx, ry: rx * FACE_SQUASH };
}

/** The backdrop round the whole squad, feet to banner tops: 1.5 x its half-width and 1.3 x its half-height, plus 8 px. */
export function backdropEllipse(meta: UnitFigureMeta): ShadeEllipse {
  const [x0, y0, x1] = meta.box;
  const [cx, feet] = meta.feet;
  const h = feet - y0;
  return { cx, cy: y0 + h * 0.55, rx: ((x1 - x0) / 2) * 1.5 + 8, ry: (h / 2) * 1.3 + 8 };
}

function smoothstep(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** An ellipse's strength (0-1 of its core) at `d`, the distance from its centre as a share of its radius. */
export function ellipseProfile(d: number, feather = SHADE_FEATHER): number {
  const inner = 1 - feather;
  if (d <= inner) return 1;
  return 1 - smoothstep((d - inner) / feather);
}

/** The hex's top face in the frame: six corners, flat sides left and right. */
export const FACE_OUTLINE: readonly { x: number; y: number }[] = [
  { x: 0, y: FACE_Y + FACE_H / 2 },
  { x: 50, y: FACE_Y },
  { x: 150, y: FACE_Y },
  { x: 200, y: FACE_Y + FACE_H / 2 },
  { x: 150, y: FACE_Y + FACE_H },
  { x: 50, y: FACE_Y + FACE_H },
];

function insideFace(x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = FACE_OUTLINE.length - 1; i < FACE_OUTLINE.length; j = i++) {
    const a = FACE_OUTLINE[i]!;
    const b = FACE_OUTLINE[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distanceToFaceOutline(x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < FACE_OUTLINE.length; i++) {
    const a = FACE_OUTLINE[i]!;
    const b = FACE_OUTLINE[(i + 1) % FACE_OUTLINE.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)));
  }
  return best;
}

/**
 * How much of the backdrop a frame pixel keeps (0-1): all of it above the top face (the building), none at the face's outline,
 * fading in over `BACKDROP_BAND_SOFT_PX` either side of `BACKDROP_BAND_PX` inside it.
 */
export function backdropKeep(x: number, y: number): number {
  if (!insideFace(x, y)) return 1;
  const d = distanceToFaceOutline(x, y);
  return smoothstep((d - (BACKDROP_BAND_PX - BACKDROP_BAND_SOFT_PX)) / (2 * BACKDROP_BAND_SOFT_PX));
}

/** `backdropKeep` over the whole 200 x 300 frame as 8-bit alpha, row by row: the backdrop's mask texture. */
export function backdropKeepAlpha(): Uint8ClampedArray {
  const out = new Uint8ClampedArray(FRAME_W * FRAME_H);
  for (let y = 0; y < FRAME_H; y++) {
    for (let x = 0; x < FRAME_W; x++) out[y * FRAME_W + x] = Math.round(255 * backdropKeep(x + 0.5, y + 0.5));
  }
  return out;
}

/** `ellipseProfile` on a `size` x `size` square as 8-bit alpha: the texture both ellipses are drawn with, stretched to their radii. */
export function ellipseProfileAlpha(size: number, feather = SHADE_FEATHER): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r) / r;
      out[y * size + x] = Math.round(255 * ellipseProfile(d, feather));
    }
  }
  return out;
}

/**
 * How strongly a squad gets its shade and how far it stands at the front spot while it walks a leg from hex `from` to hex `to`
 * (`t` 0-1 along it): both blend from one end's to the other's, so nothing pops when it crosses a hex edge. A standing squad is
 * `from === to`.
 */
export function legBlend(
  from: { shaded: boolean; frontSpot: boolean },
  to: { shaded: boolean; frontSpot: boolean },
  t: number,
): { shade: number; frontPx: number } {
  const lerp = (a: number, b: number) => a + (b - a) * Math.min(1, Math.max(0, t));
  return {
    shade: lerp(from.shaded ? 1 : 0, to.shaded ? 1 : 0),
    frontPx: lerp(from.frontSpot ? FRONT_SPOT_PX : 0, to.frontSpot ? FRONT_SPOT_PX : 0),
  };
}
