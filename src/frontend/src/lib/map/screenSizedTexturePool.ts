// Pixi's TexturePool (the source of every filter's offscreen render target) rounds each target up to powers of two. The
// fog's dark tier is a filter over the whole map (fog/FogDesaturateFilter.ts), so its target is the screen: a 1440x900
// view got a 2048x1024 target (1.6x the pixels), a 1920x1080 one a 2048x2048 target (2x), and at device pixel ratio 2 a
// 2880x1800 canvas a 4096x2048 one. Every pixel of that target is cleared, drawn with MSAA and resolved each frame.
//
// WebGL2 has no use for power-of-two render targets that are not mipmapped, so once `installScreenSizedTexturePool` has
// run, a request for exactly a registered screen's pixel size (`setScreenTarget`) gets a target of that size. Every other
// request (Pixi's text textures, masks, mipmapped targets) keeps Pixi's own power-of-two buckets, whose coarse sizes let
// textures of slightly different sizes share one pooled texture.
import { TexturePool, type Texture, type TexturePoolClass } from 'pixi.js';

/** The pool's private bookkeeping (TexturePool.mjs), read and written the way its own methods do. */
interface PoolInternals {
  _texturePool: Record<string, Texture[] | undefined>;
  _poolKeyHash: Record<number, string | number>;
}

const KEY_PREFIX = 'screen:';
const installed = new WeakSet<TexturePoolClass>();
/** Each owner's (a map renderer's) current canvas size in pixels, as `${width}x${height}`. */
const screens = new Map<object, string>();

/** The pixel size Pixi computes before rounding it up to a power of two. */
export function exactPixelSize(frameSize: number, resolution: number): number {
  return Math.ceil(frameSize * resolution - 1e-6);
}

function poolKey(size: string, antialias: boolean): string {
  return `${KEY_PREFIX}${size}:${antialias ? 1 : 0}`;
}

/** Makes `pool` hand out screen-sized targets at their exact pixel size. Installing twice does nothing. */
export function installScreenSizedTexturePool(pool: TexturePoolClass = TexturePool): void {
  if (installed.has(pool)) return;
  installed.add(pool);
  const internals = pool as unknown as PoolInternals;
  const powerOfTwo = pool.getOptimalTexture.bind(pool);
  const returnTexture = pool.returnTexture.bind(pool);

  pool.getOptimalTexture = (frameWidth, frameHeight, resolution = 1, antialias = false, autoGenerateMipmaps = false) => {
    const pixelWidth = exactPixelSize(frameWidth, resolution);
    const pixelHeight = exactPixelSize(frameHeight, resolution);
    const size = `${pixelWidth}x${pixelHeight}`;
    if (autoGenerateMipmaps || ![...screens.values()].includes(size)) {
      return powerOfTwo(frameWidth, frameHeight, resolution, antialias, autoGenerateMipmaps);
    }
    const key = poolKey(size, antialias);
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

  // A texture handed out before its size was dropped (setScreenTarget) comes back to a bucket that no longer exists.
  pool.returnTexture = (renderTexture, resetStyle) => {
    const key = internals._poolKeyHash[renderTexture.uid];
    if (key !== undefined) internals._texturePool[key] ??= [];
    returnTexture(renderTexture, resetStyle);
  };
}

/** Destroys the idle screen-sized textures whose size no owner uses any more. */
function evictUnusedScreenTextures(pool: TexturePoolClass): void {
  const internals = pool as unknown as PoolInternals;
  const kept = new Set([...screens.values()].flatMap((size) => [poolKey(size, false), poolKey(size, true)]));
  for (const key of Object.keys(internals._texturePool)) {
    if (!key.startsWith(KEY_PREFIX) || kept.has(key)) continue;
    for (const texture of internals._texturePool[key] ?? []) texture.destroy(true);
    delete internals._texturePool[key];
  }
}

/**
 * Registers `owner`'s canvas size in pixels (call on mount and every resize); `null` drops it (on destroy). A size no
 * owner uses any more has its idle targets destroyed: nothing asks for that size again.
 */
export function setScreenTarget(
  owner: object,
  size: { pixelWidth: number; pixelHeight: number } | null,
  pool: TexturePoolClass = TexturePool,
): void {
  if (size) screens.set(owner, `${size.pixelWidth}x${size.pixelHeight}`);
  else screens.delete(owner);
  evictUnusedScreenTextures(pool);
}
