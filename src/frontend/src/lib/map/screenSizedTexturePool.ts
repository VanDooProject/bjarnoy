// Pixi's TexturePool (the source of every filter's offscreen render target) rounds each target up to powers of two. The
// fog's dark tier is a filter over the whole map (fog/FogDesaturateFilter.ts), so its target is the screen: a 1440x900
// view got a 2048x1024 target (1.6x the pixels), a 1920x1080 one a 2048x2048 target (2x), and at device pixel ratio 2 a
// 2880x1800 canvas a 4096x2048 one. Every pixel of that target is cleared, drawn with MSAA and resolved each frame.
//
// WebGL2 has no use for power-of-two render targets that are not mipmapped, so `installScreenSizedTexturePool` makes the
// pool hand out targets of exactly the requested pixel size. Mipmapped requests keep Pixi's own power-of-two sizing.
// Exact sizes mean a resize leaves the old size's targets unused in the pool; `evictScreenSizedTextures` frees them.
import { TexturePool, type Texture, type TexturePoolClass } from 'pixi.js';

/** The pool's private bookkeeping (TexturePool.mjs), read and written the way its own methods do. */
interface PoolInternals {
  _texturePool: Record<string, Texture[] | undefined>;
  _poolKeyHash: Record<number, string | number>;
}

const KEY_PREFIX = 'exact:';
const installed = new WeakSet<TexturePoolClass>();

/** The pixel size Pixi computes before rounding it up to a power of two. */
export function exactPixelSize(frameSize: number, resolution: number): number {
  return Math.ceil(frameSize * resolution - 1e-6);
}

/** Makes `pool` hand out non-mipmapped render textures at their exact pixel size. Installing twice does nothing. */
export function installScreenSizedTexturePool(pool: TexturePoolClass = TexturePool): void {
  if (installed.has(pool)) return;
  installed.add(pool);
  const internals = pool as unknown as PoolInternals;
  const powerOfTwo = pool.getOptimalTexture.bind(pool);
  const returnTexture = pool.returnTexture.bind(pool);

  pool.getOptimalTexture = (frameWidth, frameHeight, resolution = 1, antialias = false, autoGenerateMipmaps = false) => {
    if (autoGenerateMipmaps) return powerOfTwo(frameWidth, frameHeight, resolution, antialias, autoGenerateMipmaps);
    const pixelWidth = exactPixelSize(frameWidth, resolution);
    const pixelHeight = exactPixelSize(frameHeight, resolution);
    const key = `${KEY_PREFIX}${pixelWidth}x${pixelHeight}:${antialias ? 1 : 0}`;
    const texture = internals._texturePool[key]?.pop() ?? pool.createTexture(pixelWidth, pixelHeight, antialias, false);
    // The same fields Pixi's own getOptimalTexture sets on a pooled texture.
    texture.source._resolution = resolution;
    texture.source.width = pixelWidth / resolution;
    texture.source.height = pixelHeight / resolution;
    texture.source.pixelWidth = pixelWidth;
    texture.source.pixelHeight = pixelHeight;
    texture.frame.x = 0;
    texture.frame.y = 0;
    texture.frame.width = frameWidth;
    texture.frame.height = frameHeight;
    texture.updateUvs();
    internals._poolKeyHash[texture.uid] = key;
    return texture;
  };

  // A texture handed out before an eviction comes back to a bucket that no longer exists.
  pool.returnTexture = (renderTexture, resetStyle) => {
    const key = internals._poolKeyHash[renderTexture.uid];
    if (key !== undefined) internals._texturePool[key] ??= [];
    returnTexture(renderTexture, resetStyle);
  };
}

/** Destroys the idle exact-size textures in `pool` (call on resize: a target of the old size is never asked for again). */
export function evictScreenSizedTextures(pool: TexturePoolClass = TexturePool): void {
  const internals = pool as unknown as PoolInternals;
  for (const key of Object.keys(internals._texturePool)) {
    if (!key.startsWith(KEY_PREFIX)) continue;
    for (const texture of internals._texturePool[key] ?? []) texture.destroy(true);
    delete internals._texturePool[key];
  }
}
