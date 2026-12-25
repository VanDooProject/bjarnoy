// Pure playback math for a `buildings-anim` clip (see `atlas.ts`'s
// `AtlasClip`): which frame index to show at a given elapsed time, given
// the clip's own fps/playback/pause. Shared by every clip player so this
// exists in exactly one place — `AnimatedBuildingSprite.vue` (one sprite,
// driven by its own `setInterval`) and the Wasted Lands docs page's giant
// previews (`WastedIsland.vue`/`AnimatedGiant.vue`, several sprites sharing
// one clock — see `useAnimationClock.ts`).
//
// `pause` (seconds of extra dwell the atlas manifest tacks onto the end of
// its own cycle) is spent holding the loop's last frame — a pingpong clip's
// own cycle already ends back at frame 0 (it bounced there and is about to
// head into frame 1 of the next cycle), so its `pause` just delays that next
// upswing rather than holding a distinct "turnaround" frame.

/** The subset of `AtlasClip` this module's math needs, plus the clip's own resolved frame count in place of a frame-name array — kept structural so a caller with `frameRects` can pass a light view of it without importing `AtlasClip` itself. */
export interface ClipTiming {
  frameCount: number;
  fps: number;
  playback: 'loop' | 'pingpong';
  pause: number;
}

/** `ClipTiming` from a resolved clip (`findAtlasClip`'s/`resolveIslandClip`'s return shape) — the small adapter every call site would otherwise repeat. */
export function clipTimingOf(clip: {
  frameRects: unknown[];
  fps: number;
  playback: 'loop' | 'pingpong';
  pause: number;
}): ClipTiming {
  return {
    frameCount: clip.frameRects.length,
    fps: clip.fps,
    playback: clip.playback,
    pause: clip.pause,
  };
}

/** Total steps (frame-lengths) in one full cycle, including the held `pause` tail. */
function stepsPerCycle(clip: ClipTiming): number {
  const n = clip.frameCount;
  const pauseSteps = Math.round(clip.pause * clip.fps);
  return (clip.playback === 'pingpong' ? Math.max(1, n * 2 - 2) : n) + pauseSteps;
}

/** The frame index for a step already known to be within `[0, stepsPerCycle(clip))`. */
function frameIndexAtStep(clip: ClipTiming, step: number): number {
  const n = clip.frameCount;
  if (n === 0) return 0;
  if (clip.playback === 'pingpong') {
    const cycle = Math.max(1, n * 2 - 2);
    const s = step % cycle;
    return s < n ? s : cycle - s;
  }
  return Math.min(step, n - 1);
}

/**
 * The clip frame to show `elapsedMs` after playback started. `elapsedMs` is
 * floored to whole frame-steps at the clip's own fps (frames don't
 * interpolate) before being folded into the loop/pingpong cycle — the same
 * `position`/`frameIndexAt` math `AnimatedBuildingSprite.vue` used to keep
 * inline, now shared.
 */
export function clipFrameIndex(clip: ClipTiming, elapsedMs: number): number {
  if (clip.frameCount <= 0) return 0;
  const total = stepsPerCycle(clip);
  // The tolerance (a millionth of a frame) keeps float error in a sum of step lengths (2 x 1000/12 vs 1000/6) from flooring onto the
  // frame before.
  const step = Math.floor(elapsedMs / (1000 / clip.fps) + 1e-6) % total;
  return frameIndexAtStep(clip, step);
}

/**
 * One tick of a clip player that keeps its own clock (`HexMapRenderer`'s
 * per-hex top animations): adds `deltaMs` to `state.playedMs` and returns the
 * frame now due if it differs from `state.frame` (updating `state.frame`),
 * else `undefined` — so the caller only swaps a texture when one is due.
 * Goes through `clipFrameIndex`, so the clip's `pause` holds its last frame
 * between cycles here too.
 */
export function advanceClipFrame(
  clip: ClipTiming,
  state: { playedMs: number; frame: number },
  deltaMs: number,
): number | undefined {
  state.playedMs += deltaMs;
  const frame = clipFrameIndex(clip, state.playedMs);
  if (frame === state.frame) return undefined;
  state.frame = frame;
  return frame;
}

/**
 * The playback state a clip starts in on the shared global clock (`TileAnimClip.sharedClock`: the biome forests' wind
 * sway): `playedMs` is the clock's current time, not 0, so every tile of the family shows frame floor(t * fps) mod
 * frameCount at the same moment whenever it was spawned, and the gust wave is continuous across tiles. The caller then advances
 * every state by the same per-tick delta (`advanceClipFrame`), which keeps them in lockstep.
 */
export function sharedClockPlayback(
  clip: ClipTiming,
  clockMs: number,
  frameOffset = 0,
): { playedMs: number; frame: number } {
  // `frameOffset` (whole frames; a sway clip's `framesPerColumn * column`, may be negative) shows the global frame that many steps behind,
  // wrapping in the clip's cycle (including a `pause` tail) like any other clip.
  if (frameOffset === 0) return { playedMs: clockMs, frame: clipFrameIndex(clip, clockMs) };
  const stepMs = 1000 / clip.fps;
  const cycleSteps = stepsPerCycle(clip);
  // Shift in whole frame-steps (not ms) so float error can't tip the floor onto the neighbouring frame; keep the sub-step remainder.
  const clockSteps = clockMs / stepMs;
  const whole = Math.floor(clockSteps + 1e-9);
  const shifted = (((whole - frameOffset) % cycleSteps) + cycleSteps) % cycleSteps;
  // Keep playedMs on the clock's own cycle count (>= 0, same magnitude) so `advanceClipFrame` continues it seamlessly.
  const cycles = Math.floor(whole / cycleSteps);
  const playedMs = (cycles * cycleSteps + shifted + Math.max(0, clockSteps - whole) + 1e-6) * stepMs;
  return { playedMs, frame: clipFrameIndex(clip, playedMs) };
}

/**
 * How far the shared clock is into the current frame of a clip with this fps. A clip that starts with this remainder changes its frame on
 * the same map steps as every other clip of its fps, whenever it was spawned. Started at a frame's beginning instead, a 6 fps clip spawned
 * on an odd 12 fps step would change on the steps between the others' changes, and the cached buildings texture be shaded on every step.
 */
function clockRemainderMs(clip: ClipTiming, clockMs: number): number {
  const stepMs = 1000 / clip.fps;
  return Math.max(0, clockMs / stepMs - wholeStepsAt(clip, clockMs)) * stepMs;
}

/** The whole frame-steps in `ms`, with the tolerance of `clipFrameIndex`. */
function wholeStepsAt(clip: ClipTiming, ms: number): number {
  return Math.floor(ms / (1000 / clip.fps) + 1e-6);
}

/**
 * The playback state a clip on its own clock (a building's wheel, a flag) starts in so identical tiles are out of phase: a start step
 * `floor(h * cycleSteps)` into the clip's full cycle (the `pause` tail and a pingpong's way back included). `h` in `[0, 1)` is the tile's hash;
 * `h = 0` is frame 0. `clockMs` is the shared clock, whose sub-frame remainder it takes over (`clockRemainderMs`).
 */
export function phasedStart(clip: ClipTiming, h: number, clockMs = 0): { playedMs: number; frame: number } {
  if (clip.frameCount <= 0) return { playedMs: 0, frame: 0 };
  const steps = Math.min(stepsPerCycle(clip) - 1, Math.max(0, Math.floor(h * stepsPerCycle(clip))));
  const playedMs = steps * (1000 / clip.fps) + clockRemainderMs(clip, clockMs);
  return { playedMs, frame: frameIndexAtStep(clip, steps) };
}

/**
 * Extra `sharedClockPlayback` frame offset that desyncs the content of a long shared-clock clip without breaking its gust phase: `k * swayPeriod`
 * with `k = floor(h * frameCount / swayPeriod)`. A whole number of sway periods leaves `frame mod swayPeriod` (the trees) untouched while
 * whatever runs on the full clip (a camp's animals, 48 frames over a 16-frame sway) lands elsewhere. No offset (0) unless `swayPeriod` is a
 * positive integer that divides `frameCount` into more than one period.
 */
export function swayPeriodOffset(frameCount: number, swayPeriod: number | undefined, h: number): number {
  if (!swayPeriod || !Number.isInteger(swayPeriod) || swayPeriod <= 0 || swayPeriod >= frameCount || frameCount % swayPeriod !== 0) return 0;
  const periods = frameCount / swayPeriod;
  return Math.min(periods - 1, Math.max(0, Math.floor(h * periods))) * swayPeriod;
}

/**
 * How one building plays its action loop on the map (3D_assets README "Two loops"): its cycles run in slots of the cycle plus
 * `jitterSteps` frame-steps, each slot starting the cycle a random 0..`jitterSteps` steps late, and a random `idleChance` share of
 * the slots skipped. The idle steps show frame 0, which the art authors as the idle pose. `seed` drives the per-slot draws.
 */
export interface ActionSchedule {
  idleChance: number;
  jitterSteps: number;
  seed: number;
}

/** Largest share of a building's action cycles spent idle; each building draws its own share in `[0, MAX_ACTION_IDLE_CHANCE)`. */
export const MAX_ACTION_IDLE_CHANCE = 0.5;
/** Largest per-cycle delay of an action cycle, as a share of the cycle. */
export const ACTION_JITTER_SHARE = 0.25;

/** A building's `ActionSchedule` from two hashes in `[0, 1)`: `h` sets how often it idles, `seed` (an integer) its per-cycle draws. */
export function actionScheduleFor(clip: ClipTiming, h: number, seed: number): ActionSchedule {
  return {
    idleChance: Math.min(Math.max(h, 0), 1) * MAX_ACTION_IDLE_CHANCE,
    jitterSteps: Math.round(stepsPerCycle(clip) * ACTION_JITTER_SHARE),
    seed: seed | 0,
  };
}

/** A deterministic value in `[0, 1)` for slot `slot` of `seed` (draw `salt`). */
function slotDraw(seed: number, slot: number, salt: number): number {
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(slot + 1, 0xc2b2ae35) ^ Math.imul(salt + 1, 0x27d4eb2f);
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d);
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39);
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

/** Frame-steps in one slot of `schedule`: the clip's cycle (pause included) plus its jitter room. */
function stepsPerSlot(clip: ClipTiming, schedule: ActionSchedule): number {
  return stepsPerCycle(clip) + schedule.jitterSteps;
}

/** The action frame to show `elapsedMs` into `schedule`: frame 0 in a skipped slot and before or after the slot's cycle. */
export function actionFrameIndex(clip: ClipTiming, schedule: ActionSchedule, elapsedMs: number): number {
  if (clip.frameCount <= 0) return 0;
  const slotSteps = stepsPerSlot(clip, schedule);
  // The same tolerance as in `clipFrameIndex`.
  const step = Math.floor(elapsedMs / (1000 / clip.fps) + 1e-6);
  const slot = Math.floor(step / slotSteps);
  if (slotDraw(schedule.seed, slot, 0) < schedule.idleChance) return 0;
  const lead = Math.floor(slotDraw(schedule.seed, slot, 1) * (schedule.jitterSteps + 1));
  const s = step - slot * slotSteps - lead;
  return s < 0 || s >= stepsPerCycle(clip) ? 0 : frameIndexAtStep(clip, s);
}

/**
 * `advanceClipFrame` for an action loop on its `schedule`: adds `deltaMs` and returns the frame now due if it changed. A held loop
 * (`held`, e.g. the building stands outside its realm) stays on its frame-step and shows frame 0; only the sub-frame remainder runs on, so
 * a released loop still changes its frame with the others (`clockRemainderMs`).
 */
export function advanceActionFrame(
  clip: ClipTiming,
  schedule: ActionSchedule,
  state: { playedMs: number; frame: number },
  deltaMs: number,
  held: boolean,
): number | undefined {
  const heldSteps = wholeStepsAt(clip, state.playedMs);
  state.playedMs += deltaMs;
  if (held) state.playedMs -= (wholeStepsAt(clip, state.playedMs) - heldSteps) * (1000 / clip.fps);
  const frame = held ? 0 : actionFrameIndex(clip, schedule, state.playedMs);
  if (frame === state.frame) return undefined;
  state.frame = frame;
  return frame;
}

/** Where a building's action loop starts: `h` in `[0, 1)` of the way into its first slot, so neighbouring buildings do not start in step. `clockMs` as in `phasedStart`. */
export function actionStart(clip: ClipTiming, schedule: ActionSchedule, h: number, clockMs = 0): { playedMs: number; frame: number } {
  if (clip.frameCount <= 0) return { playedMs: 0, frame: 0 };
  const slotSteps = stepsPerSlot(clip, schedule);
  const playedMs = Math.min(slotSteps - 1, Math.max(0, Math.floor(h * slotSteps))) * (1000 / clip.fps) + clockRemainderMs(clip, clockMs);
  return { playedMs, frame: actionFrameIndex(clip, schedule, playedMs) };
}
