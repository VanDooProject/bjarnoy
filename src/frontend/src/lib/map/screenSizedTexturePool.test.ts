import { afterEach, describe, expect, it } from 'vitest';
import { TexturePoolClass } from 'pixi.js';
import { exactPixelSize, installScreenSizedTexturePool, setScreenTarget } from './screenSizedTexturePool';

const owner = {};
let pool: TexturePoolClass;

function screen(pixelWidth: number, pixelHeight: number): void {
  pool = pool ?? new TexturePoolClass();
  installScreenSizedTexturePool(pool);
  setScreenTarget(owner, { pixelWidth, pixelHeight }, pool);
}

afterEach(() => {
  setScreenTarget(owner, null, pool);
  pool = new TexturePoolClass();
});

describe('screenSizedTexturePool', () => {
  it('hands out a target of the screen size at that exact pixel size, not rounded up to powers of two', () => {
    screen(2880, 1800);
    const t = pool.getOptimalTexture(1440, 900, 2, true);
    expect([t.source.pixelWidth, t.source.pixelHeight]).toEqual([2880, 1800]);
    expect([t.source.width, t.source.height]).toEqual([1440, 900]);
    expect([t.frame.width, t.frame.height]).toEqual([1440, 900]);
    expect(t.source.antialias).toBe(true);
  });

  it('keeps power-of-two sizing for every other size (text, masks) and for mipmapped targets', () => {
    screen(1440, 900);
    const label = pool.getOptimalTexture(100, 24, 2, false);
    expect([label.source.pixelWidth, label.source.pixelHeight]).toEqual([256, 64]);
    const mipmapped = pool.getOptimalTexture(1440, 900, 1, false, true);
    expect([mipmapped.source.pixelWidth, mipmapped.source.pixelHeight]).toEqual([2048, 1024]);
  });

  it('reuses a returned target of the same size and antialiasing', () => {
    screen(1440, 900);
    const a = pool.getOptimalTexture(1440, 900, 1, true);
    pool.returnTexture(a);
    expect(pool.getOptimalTexture(1440, 900, 1, false)).not.toBe(a);
    expect(pool.getOptimalTexture(1440, 900, 1, true)).toBe(a);
  });

  it('on a resize destroys the idle targets of the old size and still takes back one handed out before it', () => {
    screen(1440, 900);
    const idle = pool.getOptimalTexture(1440, 900, 1, true);
    const inUse = pool.getOptimalTexture(1440, 900, 1, true);
    pool.returnTexture(idle);
    screen(1200, 800);
    expect(idle.destroyed).toBe(true);
    expect(() => pool.returnTexture(inUse)).not.toThrow();
    const resized = pool.getOptimalTexture(1200, 800, 1, true);
    expect([resized.source.pixelWidth, resized.source.pixelHeight]).toEqual([1200, 800]);
  });

  it('rounds a fractional pixel size up like Pixi does', () => {
    expect(exactPixelSize(1440, 1.5)).toBe(2160);
    expect(exactPixelSize(1001, 1.5)).toBe(1502);
  });
});
