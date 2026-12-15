// The map's tile size, in a module of its own so code that only measures positions (the island subscription, the store) can
// use it without loading the renderer and pixi.js.

/** Top-face height as a fraction of the tile width (92 / 200). */
export const TILE_ART_TOPFACE_H_FRAC = 92 / 200;

// One tile-art size for both views — see the module comment of HexMapRenderer.
export const TILE_W = 168;
export const TILE_H = TILE_W * TILE_ART_TOPFACE_H_FRAC;
