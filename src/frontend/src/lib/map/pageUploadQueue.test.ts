import { describe, expect, it } from 'vitest';
import type { TextureSource } from 'pixi.js';
import { createPageUploadQueue } from './pageUploadQueue';

const source = (destroyed = false) => ({ destroyed }) as TextureSource;

describe('createPageUploadQueue', () => {
  it('uploads one page per step, in arrival order', () => {
    const queue = createPageUploadQueue();
    const a = source();
    const b = source();
    queue.push(a);
    queue.push(b);
    const uploaded: TextureSource[] = [];
    expect(queue.step((s) => uploaded.push(s))).toBe(true);
    expect(uploaded).toEqual([a]);
    expect(queue.step((s) => uploaded.push(s))).toBe(true);
    expect(uploaded).toEqual([a, b]);
    expect(queue.step((s) => uploaded.push(s))).toBe(false);
  });

  it('skips a page that was unloaded before its turn and queues a page only once', () => {
    const queue = createPageUploadQueue();
    const gone = source(true);
    const live = source();
    queue.push(gone);
    queue.push(live);
    queue.push(live);
    expect(queue.size).toBe(2);
    const uploaded: TextureSource[] = [];
    queue.step((s) => uploaded.push(s));
    expect(uploaded).toEqual([live]);
    expect(queue.size).toBe(0);
  });
});
