import { describe, expect, it } from 'vitest';
import {
  actionFrameIndex,
  actionScheduleFor,
  actionStart,
  advanceActionFrame,
  advanceClipFrame,
  clipFrameIndex,
  clipTimingOf,
  phasedStart,
  sharedClockPlayback,
  swayPeriodOffset,
  type ClipTiming,
} from './clipPlayback';

const loop: ClipTiming = { frameCount: 4, fps: 4, playback: 'loop', pause: 0 };
const loopWithPause: ClipTiming = {
  frameCount: 4,
  fps: 4,
  playback: 'loop',
  pause: 0.5,
}; // 2 extra steps
const pingpong: ClipTiming = {
  frameCount: 4,
  fps: 4,
  playback: 'pingpong',
  pause: 0,
}; // cycle = 6 steps: 0,1,2,3,2,1

describe('clipFrameIndex', () => {
  it('advances one frame per fps-period for a loop clip', () => {
    expect(clipFrameIndex(loop, 0)).toBe(0);
    expect(clipFrameIndex(loop, 250)).toBe(1);
    expect(clipFrameIndex(loop, 500)).toBe(2);
    expect(clipFrameIndex(loop, 750)).toBe(3);
  });

  it('wraps a loop clip back to frame 0 after a full cycle', () => {
    expect(clipFrameIndex(loop, 1000)).toBe(0);
    expect(clipFrameIndex(loop, 1250)).toBe(1);
  });

  it("holds the last frame during a loop clip's pause tail", () => {
    // 4 frames + 2 pause steps = 6-step cycle; steps 4 and 5 hold frame 3.
    expect(clipFrameIndex(loopWithPause, 4 * 250)).toBe(3);
    expect(clipFrameIndex(loopWithPause, 5 * 250)).toBe(3);
    // Then it wraps back to frame 0 for the next cycle.
    expect(clipFrameIndex(loopWithPause, 6 * 250)).toBe(0);
  });

  it('bounces a pingpong clip 0..n-1..1 and back to 0', () => {
    const steps = [0, 1, 2, 3, 4, 5, 6].map((s) => clipFrameIndex(pingpong, s * 250));
    expect(steps).toEqual([0, 1, 2, 3, 2, 1, 0]);
  });

  it('treats a single-frame clip as always frame 0', () => {
    const single: ClipTiming = {
      frameCount: 1,
      fps: 4,
      playback: 'loop',
      pause: 0,
    };
    expect(clipFrameIndex(single, 0)).toBe(0);
    expect(clipFrameIndex(single, 5000)).toBe(0);
  });

  it('never throws and returns 0 for an empty clip', () => {
    const empty: ClipTiming = {
      frameCount: 0,
      fps: 4,
      playback: 'loop',
      pause: 0,
    };
    expect(clipFrameIndex(empty, 1234)).toBe(0);
  });
});

describe('clipTimingOf', () => {
  it('adapts a resolved clip (frameRects array) into a ClipTiming', () => {
    const resolved = {
      frameRects: [1, 2, 3],
      fps: 8,
      playback: 'pingpong' as const,
      pause: 0.25,
    };
    expect(clipTimingOf(resolved)).toEqual({
      frameCount: 3,
      fps: 8,
      playback: 'pingpong',
      pause: 0.25,
    });
  });
});

// The map's own per-hex clip player (HexMapRenderer.advanceTopAnimations)
// ticks through advanceClipFrame. Before it did, it stepped frames at the
// clip's fps and wrapped straight back to frame 0, never reading `pause` -
// so a clip like the Tor shrine's lightning (8 frames at 12 fps, then an 8 s
// hold) struck every 0.67 s on the map instead of every ~8.7 s.
describe('advanceClipFrame', () => {
  const lightning: ClipTiming = { frameCount: 8, fps: 12, playback: 'loop', pause: 8 };
  const tickMs = 1000 / 60;

  /** Runs a 60 fps ticker for `ms` and returns the frame shown at the end, plus every frame change seen. */
  function play(clip: ClipTiming, ms: number, state = { playedMs: 0, frame: 0 }) {
    const changes: number[] = [];
    for (let t = 0; t < ms; t += tickMs) {
      const frame = advanceClipFrame(clip, state, tickMs);
      if (frame !== undefined) changes.push(frame);
    }
    return { state, changes };
  }

  it('plays the strike once, then holds its last frame for the pause', () => {
    const { state, changes } = play(lightning, 8000);
    expect(changes).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(state.frame).toBe(7);
  });

  it('starts the next strike only after the pause has run out', () => {
    // one cycle = 8 frames + 8 s * 12 fps = 104 steps = 8.667 s
    const { state, changes } = play(lightning, 8700);
    expect(changes).toEqual([1, 2, 3, 4, 5, 6, 7, 0]);
    expect(state.frame).toBe(0);
  });

  it('wraps straight round without a pause, as every clip did on the map before', () => {
    const { changes } = play({ ...lightning, pause: 0 }, 1000);
    expect(changes.slice(0, 9)).toEqual([1, 2, 3, 4, 5, 6, 7, 0, 1]);
  });

  it('only reports a frame when it changes, so the caller swaps a texture no more than once per frame', () => {
    const state = { playedMs: 0, frame: 0 };
    expect(advanceClipFrame(lightning, state, 10)).toBeUndefined();
    expect(advanceClipFrame(lightning, state, 80)).toBe(1);
    expect(advanceClipFrame(lightning, state, 1)).toBeUndefined();
  });
});

describe('phasedStart', () => {
  const wheel: ClipTiming = { frameCount: 8, fps: 10, playback: 'loop', pause: 0 };

  it('starts at frame 0 for h = 0 and is deterministic per h', () => {
    expect(phasedStart(wheel, 0)).toEqual({ playedMs: 0, frame: 0 });
    expect(phasedStart(wheel, 0.4)).toEqual(phasedStart(wheel, 0.4));
  });

  it('gives different tiles different start frames, consistent with clipFrameIndex', () => {
    const frames = [0.05, 0.2, 0.4, 0.6, 0.8, 0.99].map((h) => phasedStart(wheel, h).frame);
    expect(new Set(frames).size).toBeGreaterThan(4);
    for (const h of [0.3, 0.7]) {
      const s = phasedStart(wheel, h);
      expect(s.frame).toBe(clipFrameIndex(wheel, s.playedMs));
    }
  });

  it('spans the pause tail in the cycle (the start can land in the hold)', () => {
    const paused: ClipTiming = { ...wheel, pause: 0.4 }; // 4 hold steps, 12 total
    const s = phasedStart(paused, 0.99);
    expect(s.playedMs).toBeCloseTo(11 * 100);
    expect(s.frame).toBe(7);
  });

  it('covers the whole there-and-back cycle of a pingpong', () => {
    const pp: ClipTiming = { ...wheel, playback: 'pingpong' }; // 14 steps
    expect(phasedStart(pp, 0.99).frame).toBe(1);
    expect(phasedStart(pp, 0.5).frame).toBe(clipFrameIndex(pp, 700));
  });
});

describe('shared-clock sway phase with swayPeriodOffset', () => {
  const camp: ClipTiming = { frameCount: 48, fps: 8, playback: 'loop', pause: 0 };
  const forest: ClipTiming = { frameCount: 16, fps: 8, playback: 'loop', pause: 0 };
  const fpc = 4;
  const frameAt = (clip: ClipTiming, clockMs: number, col: number, offset: number) => {
    const s = sharedClockPlayback(clip, clockMs, fpc * col + offset);
    return advanceClipFrame(clip, s, 0) ?? s.frame;
  };

  it('keeps the tree phase (frame mod 16) equal to the forest at every clock time, while the full frame differs by a multiple of 16', () => {
    const kA = swayPeriodOffset(48, 16, 0.05);
    const kB = swayPeriodOffset(48, 16, 0.9);
    expect(kA).toBe(0);
    expect(kB).toBe(32);
    for (let t = 0; t < 12000; t += 137) {
      const a = frameAt(camp, t, 5, kA);
      const b = frameAt(camp, t, 5, kB);
      const f = frameAt(forest, t, 5, 0);
      expect(a % 16).toBe(f);
      expect(b % 16).toBe(f);
      expect((b - a + 48) % 16).toBe(0);
      expect(a).not.toBe(b);
    }
  });

  it('leaves the offset unchanged when the period equals the clip (forests) or does not divide it', () => {
    expect(swayPeriodOffset(16, 16, 0.9)).toBe(0);
    expect(swayPeriodOffset(48, 10, 0.9)).toBe(0);
    expect(swayPeriodOffset(48, undefined, 0.9)).toBe(0);
    expect(swayPeriodOffset(48, 0, 0.9)).toBe(0);
  });

  it('picks k in {0, 1, 2} for a 48-frame clip with period 16', () => {
    expect([0, 0.34, 0.67, 0.999].map((h) => swayPeriodOffset(48, 16, h))).toEqual([0, 16, 32, 32]);
  });
});

describe('action loop schedule', () => {
  // The lumberjack's felling: 64 frames at 6 fps with a 4 s pause = 88 steps a cycle, 22 steps of jitter room.
  const felling: ClipTiming = { frameCount: 64, fps: 6, playback: 'loop', pause: 4 };
  const stepMs = 1000 / 6;
  const framesOver = (schedule: ReturnType<typeof actionScheduleFor>, slots: number) =>
    Array.from({ length: slots * 110 }, (_, step) => actionFrameIndex(felling, schedule, (step + 0.5) * stepMs));

  it('plays every frame of a cycle in order once a slot starts it, and idles on frame 0 around it', () => {
    const frames = framesOver(actionScheduleFor(felling, 0, 7), 1);
    const first = frames.indexOf(1) - 1;
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(22);
    expect(frames.slice(first, first + 64)).toEqual(Array.from({ length: 64 }, (_, i) => i));
    expect(frames.slice(0, first).every((f) => f === 0)).toBe(true);
  });

  it('with no idle chance plays a cycle in every slot; with the largest it skips some', () => {
    const played = (h: number) => {
      const frames = framesOver(actionScheduleFor(felling, h, 11), 40);
      return Array.from({ length: 40 }, (_, k) => frames.slice(k * 110, (k + 1) * 110).some((f) => f > 0)).filter(Boolean).length;
    };
    expect(played(0)).toBe(40);
    expect(played(0.999)).toBeLessThan(35);
    expect(played(0.999)).toBeGreaterThan(5);
  });

  it('delays the cycle by a different amount from slot to slot and building to building', () => {
    const leads = (seed: number) => {
      const frames = framesOver(actionScheduleFor(felling, 0, seed), 6);
      return Array.from({ length: 6 }, (_, k) => frames.slice(k * 110, (k + 1) * 110).indexOf(1));
    };
    expect(new Set(leads(3)).size).toBeGreaterThan(1);
    expect(leads(3)).not.toEqual(leads(4));
  });

  it('starts each building at its own point of its first slot', () => {
    const schedule = actionScheduleFor(felling, 0, 5);
    expect(actionStart(felling, schedule, 0).playedMs).toBe(0);
    expect(actionStart(felling, schedule, 0.5).playedMs).toBeCloseTo(55 * stepMs);
  });

  it('holds frame 0 and does not advance while held, then carries on where it stopped', () => {
    const schedule = actionScheduleFor(felling, 0, 9);
    const state = actionStart(felling, schedule, 0.3);
    const playedMs = state.playedMs;
    advanceActionFrame(felling, schedule, state, 5000, true);
    expect(state.frame).toBe(0);
    expect(state.playedMs).toBe(playedMs);
    advanceActionFrame(felling, schedule, state, stepMs, false);
    expect(state.frame).toBe(actionFrameIndex(felling, schedule, playedMs + stepMs));
  });
});

// The map's cached buildings texture is shaded on every step on which any clip changes its frame.
describe('clips spawned at different times', () => {
  const STEP_MS = 1000 / 12;
  const wheel: ClipTiming = { frameCount: 8, fps: 6, playback: 'loop', pause: 0 };
  const sway: ClipTiming = { frameCount: 16, fps: 6, playback: 'loop', pause: 0 };
  const felling: ClipTiming = { frameCount: 64, fps: 6, playback: 'loop', pause: 4 };
  const schedule = { idleChance: 0, jitterSteps: 0, seed: 1 };

  it.each([0, 0.4, 1, 2, 3, 1001])('change their frames on the same 12 fps steps as the shared clock (spawned %d steps in)', (spawnedAt) => {
    let clock = spawnedAt * STEP_MS;
    const trees = sharedClockPlayback(sway, clock);
    const wheels = [0, 0.3, 0.7].map((h) => phasedStart(wheel, h, clock));
    const action = actionStart(felling, schedule, 0.2, clock);
    let treeSteps = 0;
    for (let i = 0; i < 600; i++) {
      clock += STEP_MS;
      const moved = advanceClipFrame(sway, trees, STEP_MS) !== undefined;
      if (moved) treeSteps++;
      for (const w of wheels) expect(advanceClipFrame(wheel, w, STEP_MS) !== undefined).toBe(moved);
      if (advanceActionFrame(felling, schedule, action, STEP_MS, false) !== undefined) expect(moved).toBe(true);
    }
    expect(treeSteps).toBe(300);
  });

  it('keeps a held action loop in step, on the frame it was held at', () => {
    for (const heldSteps of [1, 2, 7]) {
      let clock = 5 * STEP_MS;
      const trees = sharedClockPlayback(sway, clock);
      const action = actionStart(felling, schedule, 0.2, clock);
      const heldAt = Math.floor(action.playedMs / (1000 / 6) + 1e-6);
      for (let i = 0; i < heldSteps; i++) {
        clock += STEP_MS;
        advanceClipFrame(sway, trees, STEP_MS);
        advanceActionFrame(felling, schedule, action, STEP_MS, true);
        expect(Math.floor(action.playedMs / (1000 / 6) + 1e-6)).toBe(heldAt);
      }
      let actionSteps = 0;
      for (let i = 0; i < 100; i++) {
        const moved = advanceClipFrame(sway, trees, STEP_MS) !== undefined;
        // The first frame after the hold replaces the idle frame 0, whatever the step.
        if (advanceActionFrame(felling, schedule, action, STEP_MS, false) !== undefined && i > 0) {
          actionSteps++;
          expect(moved).toBe(true);
        }
      }
      expect(actionSteps).toBeGreaterThan(20);
    }
  });
});
