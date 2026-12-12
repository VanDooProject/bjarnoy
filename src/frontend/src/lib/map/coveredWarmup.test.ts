import { describe, expect, it } from 'vitest';
import { CoveredWarmup } from './coveredWarmup';

function setup(covered = true) {
  const state = { covered, renders: 0, draws: true, nextId: 1, frames: new Map<number, () => void>() };
  const warmup = new CoveredWarmup({
    isCovered: () => state.covered,
    render: () => {
      state.renders++;
      return state.draws;
    },
    requestFrame: (cb) => {
      const id = state.nextId++;
      state.frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      state.frames.delete(id);
    },
  });
  const runFrames = () => {
    const cbs = [...state.frames.values()];
    state.frames.clear();
    cbs.forEach((cb) => cb());
  };
  return { state, warmup, runFrames };
}

describe('CoveredWarmup', () => {
  it('renders once on the next frame while covered', () => {
    const { state, warmup, runFrames } = setup();
    warmup.request();
    expect(state.renders).toBe(0);
    runFrames();
    expect(state.renders).toBe(1);
  });

  it('coalesces several requests before the frame into one render', () => {
    const { state, warmup, runFrames } = setup();
    warmup.request();
    warmup.request();
    warmup.request();
    expect(state.frames.size).toBe(1);
    runFrames();
    expect(state.renders).toBe(1);
  });

  it('schedules no frame when not covered', () => {
    const { state, warmup } = setup(false);
    warmup.request();
    expect(state.frames.size).toBe(0);
  });

  it('does not render when uncovered before the frame fires', () => {
    const { state, warmup, runFrames } = setup();
    warmup.request();
    state.covered = false;
    runFrames();
    expect(state.renders).toBe(0);
  });

  it('does not render after cancel()', () => {
    const { state, warmup, runFrames } = setup();
    warmup.request();
    warmup.cancel();
    runFrames();
    expect(state.renders).toBe(0);
  });

  it('schedules another frame for a request after a frame ran', () => {
    const { state, warmup, runFrames } = setup();
    warmup.request();
    runFrames();
    warmup.request();
    expect(state.frames.size).toBe(1);
    runFrames();
    expect(state.renders).toBe(2);
  });

  it('retries on the next frame when the render drew nothing, until it draws', () => {
    const { state, warmup, runFrames } = setup();
    state.draws = false;
    warmup.request();
    runFrames();
    runFrames();
    expect(state.renders).toBe(2);
    state.draws = true;
    runFrames();
    expect(state.renders).toBe(3);
    runFrames();
    expect(state.renders).toBe(3);
  });

  it('stops retrying once the cover lifts', () => {
    const { state, warmup, runFrames } = setup();
    state.draws = false;
    warmup.request();
    runFrames();
    state.covered = false;
    runFrames();
    expect(state.renders).toBe(1);
    expect(state.frames.size).toBe(0);
  });
});
