/**
 * One step of an alpha fade that eases toward `target` and then stops changing.
 *
 * The renderer draws only when the scene changed (renderOnChange.ts), and any new
 * alpha value counts as a change. A plain exponential ease never reaches its
 * target: every tick moves the alpha a bit closer and so costs a full redraw,
 * for as long as the float can still represent the difference (thousands of
 * ticks). So the step lands exactly on the target once it is closer than
 * `SNAP_ALPHA`, below one 8-bit alpha step, where the jump cannot be seen.
 *
 * Time-based (`timeConstantMs`, the e-folding time): the fade looks the same at
 * 60 fps and on a device whose render loop is paced down to a frame a second
 * (framePacing.ts).
 */
export const SNAP_ALPHA = 0.002;

export function easeAlpha(current: number, target: number, deltaMs: number, timeConstantMs: number): number {
  if (current === target) return target;
  const k = 1 - Math.exp(-Math.max(0, deltaMs) / Math.max(1, timeConstantMs));
  const next = current + (target - current) * k;
  return Math.abs(target - next) < SNAP_ALPHA ? target : next;
}
