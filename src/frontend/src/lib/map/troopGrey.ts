// The grey spot round the 3D troop figures (docs/design/ship-movement.md §4, "Troop figures"), from 3D_assets' unit study
// (`scripts/review/unit_sheet.py`: `circle_mask`, `top_grey_circle`): on a building or forest hex, the hex's own top and the ground
// faces lose their colour inside a soft circle round the army, so the figures keep the only colour there. The top is greyed and
// darkened to `GREY_TOP_VALUE`, the ground faces to `GREY_GROUND_VALUE`: the hex's own and its neighbours', so the edge of the hex
// does not cut the circle off (troopFigureLayer.ts draws both). The neighbours' tops keep their colour.
//
// All sizes here are pixels of the 200 x 300 tile frame the unit renders share with the tiles (TILE_ART_NATIVE_W wide); the renderer
// scales them like the art.

/** How bright the greyed top and the greyed ground face are, as a share of their grey (luminance) value. */
export const GREY_TOP_VALUE = 0.7;
export const GREY_GROUND_VALUE = 0.8;
/** The grey circle's radius: the figures' larger half-extent (half their width, or half their height feet to top) times the grow, plus the pad. */
export const GREY_CIRCLE_GROW = 1.2;
export const GREY_CIRCLE_PAD_PX = 10;
/** How far down the figures the circle's centre sits: this share of the way from their top to their feet. */
export const GREY_CIRCLE_CENTRE = 0.7;
/** The share of the circle's radius over which the grey fades out (smoothstep), the core inside it fully grey. */
export const GREY_CIRCLE_FEATHER = 0.35;
/** How far down a squad on a building hex stands, in front of the building: its front spot. */
export const FRONT_SPOT_PX = 30;

/** The unit frame's anchor: where the hex centre at the unit's height lands (3D_assets docs/unit-models.md, "The sprite"). */
export const UNIT_ANCHOR = { x: 100, y: 186 } as const;
const FRAME_W = 200;
const FACE_H = 92;
/** How much the top face squashes a circle on the ground: its height over its width. */
export const FACE_SQUASH = FACE_H / FRAME_W;

/** A unit frame's figures (`unitFrameMeta`): where they stand and the box round them. */
export interface UnitFigureMeta {
  /** [x, y]: where the figures stand (for a group, `groupMeta`: its box's centre column and the feet line). */
  feet: [number, number];
  /** [x0, y0, x1, y1], exclusive of x1/y1 like PIL's getbbox. */
  box: [number, number, number, number];
}

/**
 * A unit frame's figures: the box round them (the atlas's `bjarnoy.unit.box`), standing on the anchor. A squad's first figure and a
 * cart unit's first machine stand on the hex centre (3D_assets `unit_lib.LATTICE`, the first of `build_landunits.py`'s machine places),
 * and a bigger squad is grouped round it.
 */
export function unitFrameMeta(box: UnitFigureMeta['box']): UnitFigureMeta {
  return { feet: [UNIT_ANCHOR.x, UNIT_ANCHOR.y], box: [...box] };
}

/** An ellipse in frame pixels. */
export interface FrameEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/**
 * The figures of several frames drawn as one group, each frame moved by (dx, dy) frame px (a mixed army's triangle): one box round
 * all of them, its centre column, and their feet lines averaged by their boxes' widths.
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

/**
 * The grey circle round the figures, on screen (not squashed like the ground): centred on their box's middle column,
 * `GREY_CIRCLE_CENTRE` of the way down from their top to their feet, its radius their larger half-extent grown by `GREY_CIRCLE_GROW`
 * and `GREY_CIRCLE_PAD_PX`.
 */
export function greyCircle(meta: UnitFigureMeta): { cx: number; cy: number; r: number } {
  const [x0, y0, x1] = meta.box;
  const h = meta.feet[1] - y0;
  return { cx: (x0 + x1) / 2, cy: y0 + h * GREY_CIRCLE_CENTRE, r: Math.max((x1 - x0) / 2, h / 2) * GREY_CIRCLE_GROW + GREY_CIRCLE_PAD_PX };
}

function smoothstep(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** A soft disc's strength (0-1 of its core) at `d`, the distance from its centre as a share of its radius. */
export function discProfile(d: number, feather = GREY_CIRCLE_FEATHER): number {
  const inner = 1 - feather;
  if (d <= inner) return 1;
  return 1 - smoothstep((d - inner) / feather);
}

/** `discProfile` on a `size` x `size` square as 8-bit alpha: the grey circle's mask texture, stretched to its radius. */
export function discProfileAlpha(size: number, feather = GREY_CIRCLE_FEATHER): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r) / r;
      out[y * size + x] = Math.round(255 * discProfile(d, feather));
    }
  }
  return out;
}

/**
 * The 4 x 5 colour matrix (row by row, as Pixi's ColorMatrixFilter takes it) that turns a colour into its grey (Rec. 601 luminance,
 * as PIL's `grayscale`) at `value` of its brightness, alpha kept.
 */
export function greyMatrix(value: number): number[] {
  const [r, g, b] = [0.299 * value, 0.587 * value, 0.114 * value];
  return [r, g, b, 0, 0, r, g, b, 0, 0, r, g, b, 0, 0, 0, 0, 0, 1, 0];
}

/**
 * How strongly a squad's grey spot is drawn and how far it stands at the front spot while it walks a leg from hex `from` to hex `to`
 * (`t` 0-1 along it): both blend from one end's to the other's, so nothing pops when it crosses a hex edge. A standing squad is
 * `from === to`.
 */
export function legBlend(
  from: { greyed: boolean; frontSpot: boolean },
  to: { greyed: boolean; frontSpot: boolean },
  t: number,
): { grey: number; frontPx: number } {
  const lerp = (a: number, b: number) => a + (b - a) * Math.min(1, Math.max(0, t));
  return {
    grey: lerp(from.greyed ? 1 : 0, to.greyed ? 1 : 0),
    frontPx: lerp(from.frontSpot ? FRONT_SPOT_PX : 0, to.frontSpot ? FRONT_SPOT_PX : 0),
  };
}
