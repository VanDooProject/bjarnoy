import { describe, expect, it } from 'vitest';
import { TexturePoolClass } from 'pixi.js';
import { evictScreenSizedTextures, exactPixelSize, installScreenSizedTexturePool } from './screenSizedTexturePool';

function pool(): TexturePoolClass {
  const p = new TexturePoolClass();
  installScreenSizedTexturePool(p);
  return p;
}

describe('screenSizedTexturePool', () => {
  it('hands out a render target at the exact pixel size, not rounded up to powers of two', () => {
    const t = pool().getOptimalTexture(1440, 900, 2, true);
    expect([t.source.pixelWidth, t.source.pixelHeight]).toEqual([2880, 1800]);
    expect([t.source.width, t.source.height]).toEqual([1440, 900]);
    expect([t.frame.width, t.frame.height]).toEqual([1440, 900]);
    expect(t.source.antialias).toBe(true);
  });

  it('keeps power-of-two sizing for mipmapped targets', () => {
    const t = pool().getOptimalTexture(1440, 900, 1, false, true);
    expect([t.source.pixelWidth, t.source.pixelHeight]).toEqual([2048, 1024]);
  });

  it('reuses a returned target of the same size and antialiasing', () => {
    const p = pool();
    const a = p.getOptimalTexture(1440, 900, 1, true);
    p.returnTexture(a);
    expect(p.getOptimalTexture(1440, 900, 1, false)).not.toBe(a);
    expect(p.getOptimalTexture(1440, 900, 1, true)).toBe(a);
  });

  it('destroys idle exact-size targets on eviction and still takes back one handed out before it', () => {
    const p = pool();
    const idle = p.getOptimalTexture(1440, 900, 1, true);
    const inUse = p.getOptimalTexture(1440, 900, 1, true);
    p.returnTexture(idle);
    evictScreenSizedTextures(p);
    expect(idle.destroyed).toBe(true);
    expect(() => p.returnTexture(inUse)).not.toThrow();
    expect(p.getOptimalTexture(1440, 900, 1, true)).toBe(inUse);
  });

  it('rounds a fractional pixel size up like Pixi does', () => {
    expect(exactPixelSize(1440, 1.5)).toBe(2160);
    expect(exactPixelSize(1001, 1.5)).toBe(1502);
  });
});
