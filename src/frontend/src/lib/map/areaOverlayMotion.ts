// Timing of the area overlay (HexMapRenderer.setAreaOverlay: a mill's reach, a tower's claim): a pure function of the elapsed time, so it is unit-testable and
// the renderer only draws what it returns.
//
// IN: the border draws from its bottom-most vertex up both sides at once and meets at the top; the tint and outlines fade in under
// it; each arrow (and the label) pops when the drawing line passes it. OUT: arrows and label pop away, the border pulls back to
// its start, tint and outlines fade out. Reduced motion (the HUD motion setting off): fades only.

export type AreaOverlayPhase = 'in' | 'out';

export interface AreaOverlayItem {
  /** How far along each half of the border (0..1) the line is when it passes this arrow's nearest boundary point. */
  at: number;
}

export interface AreaOverlayFrame {
  /** How much of each half of the border is drawn (0..1). */
  border: number;
  tintAlpha: number;
  outlineAlpha: number;
  arrows: { alpha: number; scale: number }[];
  label: { alpha: number; scale: number };
  /** The phase has run its full length: for OUT, the layer is cleared. */
  done: boolean;
}

export const BORDER_IN_MS = 660;
/** The border, tint and outline are in by now; the last pops settle a little after. */
export const IN_TOTAL_MS = 700;
export const OUT_TOTAL_MS = 350;
export const REDUCED_FADE_MS = 150;
/** The two halves meet near the end of the border draw; the label pops then. */
const LABEL_POP_AT_MS = 630;
const TINT_IN = [0, 240] as const;
const OUTLINE_IN = [120, 360] as const;
const POP_STEPS = [
  { ms: 72, to: 1.3 },
  { ms: 72, to: 0.92 },
  { ms: 60, to: 1 },
] as const;
const POP_TOTAL_MS = POP_STEPS.reduce((sum, s) => sum + s.ms, 0);
const OUT_POP_MS = 140;
const OUT_BORDER_MS = 300;
const OUT_FADE = [60, 300] as const;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const span = (t: number, [from, to]: readonly [number, number]) => clamp01((t - from) / (to - from));
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeIn = (t: number) => t * t;

/** The pop scale and alpha `sinceMs` after an item appeared: 0 -> 1.3 -> 0.92 -> 1, alpha up with the first step. */
function popIn(sinceMs: number): { alpha: number; scale: number } {
  if (sinceMs <= 0) return { alpha: 0, scale: 0 };
  if (sinceMs >= POP_TOTAL_MS) return { alpha: 1, scale: 1 };
  let from = 0;
  let rest = sinceMs;
  for (const step of POP_STEPS) {
    if (rest <= step.ms) {
      const k = rest / step.ms;
      const scale = from + (step.to - from) * k;
      return { alpha: sinceMs < POP_STEPS[0].ms ? k : 1, scale };
    }
    rest -= step.ms;
    from = step.to;
  }
  return { alpha: 1, scale: 1 };
}

/** The OUT pop: scale 1 -> 1.18 -> 0 over `OUT_POP_MS`, alpha to 0. */
function popOut(elapsedMs: number): { alpha: number; scale: number } {
  const k = clamp01(elapsedMs / OUT_POP_MS);
  const scale = k < 0.3 ? 1 + 0.18 * (k / 0.3) : 1.18 * (1 - (k - 0.3) / 0.7);
  return { alpha: 1 - k, scale };
}

/** When (ms into IN) the border line passes `fraction` of its half: the inverse of the ease-in-out. */
function borderReachedAt(fraction: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (easeInOut(mid) < fraction) lo = mid;
    else hi = mid;
  }
  return ((lo + hi) / 2) * BORDER_IN_MS;
}

/** Pop start of an item that appears when the drawing line reaches `fraction` of each half. */
const appearsAt = (fraction: number) => borderReachedAt(clamp01(fraction));

/**
 * The state `elapsedMs` into `phase`. `items` are the arrows in any order; the label pops when the two halves meet. With
 * `reduced` (HUD motion off) nothing is drawn or popped: everything fades over `REDUCED_FADE_MS`.
 */
export function areaOverlayFrame(elapsedMs: number, phase: AreaOverlayPhase, items: readonly AreaOverlayItem[], reduced = false): AreaOverlayFrame {
  const t = Math.max(0, elapsedMs);
  if (reduced) {
    const k = clamp01(t / REDUCED_FADE_MS);
    const a = phase === 'in' ? k : 1 - k;
    return {
      border: 1,
      tintAlpha: a,
      outlineAlpha: a,
      arrows: items.map(() => ({ alpha: a, scale: 1 })),
      label: { alpha: a, scale: 1 },
      done: k >= 1,
    };
  }
  if (phase === 'in') {
    return {
      border: easeInOut(clamp01(t / BORDER_IN_MS)),
      tintAlpha: span(t, TINT_IN),
      outlineAlpha: span(t, OUTLINE_IN),
      arrows: items.map((item) => popIn(t - appearsAt(item.at))),
      label: popIn(t - LABEL_POP_AT_MS),
      done: t >= Math.max(IN_TOTAL_MS, LABEL_POP_AT_MS + POP_TOTAL_MS, ...items.map((i) => appearsAt(i.at) + POP_TOTAL_MS)),
    };
  }
  const pop = popOut(t);
  const fade = 1 - span(t, OUT_FADE);
  return {
    border: 1 - easeIn(clamp01(t / OUT_BORDER_MS)),
    tintAlpha: fade,
    outlineAlpha: fade,
    arrows: items.map(() => pop),
    label: pop,
    done: t >= OUT_TOTAL_MS,
  };
}
