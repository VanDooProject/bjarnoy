import { describe, expect, it } from 'vitest';
import { withActionLoop } from './actionClip';

describe('withActionLoop', () => {
  const action = { textures: ['a0', 'a1'], fps: 8, playback: 'loop' as const, pause: 6, rest: 'rest' };

  it('drops an action clip without a rest image: its parts-only frames cannot be drawn on their own', () => {
    const ambient = { textures: ['f0'], fps: 6, playback: 'loop' as const, pause: 0, rest: 'rest' };
    expect(withActionLoop(ambient, { ...action, rest: undefined })).toBe(ambient);
    expect(withActionLoop(undefined, { ...action, rest: undefined })).toBeUndefined();
  });

  it("keeps the ambient entry's own timing and rest, adding the action loop's", () => {
    const ambient = { textures: ['f0'], fps: 6, playback: 'loop' as const, pause: 0, rest: 'rest', sharedClock: true };
    expect(withActionLoop(ambient, action)).toEqual({
      ...ambient,
      action: { textures: ['a0', 'a1'], fps: 8, playback: 'loop', pause: 6 },
    });
  });
});
