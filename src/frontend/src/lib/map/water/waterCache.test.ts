import { describe, expect, it } from 'vitest';
import {
  WATER_CACHE_ZOOM_RESHADE_MS,
  cacheMargin,
  cacheTextureSize,
  coveredWorldRect,
  rectInside,
  spritePlacement,
  viewportWorldRect,
  worldToTexturePixel,
  zoomNeedsShade,
  type WorldTransform,
} from './waterCache';

describe('water cache geometry', () => {
  it('uses 10% of the longer viewport side as margin on each side', () => {
    expect(cacheMargin(1440, 900)).toBe(144);
    expect(cacheMargin(390, 844)).toBe(84);
    expect(cacheTextureSize(1440, 900)).toEqual({ width: 1728, height: 1188 });
  });

  it('covers the viewport at the shaded camera', () => {
    const t: WorldTransform = { x: 300, y: -120, scale: 1.7 };
    const covered = coveredWorldRect(t, 1000, 600);
    expect(rectInside(viewportWorldRect(t, 1000, 600), covered)).toBe(true);
  });

  it('stays covered on a pan inside the margin and not past it', () => {
    const shaded: WorldTransform = { x: 0, y: 0, scale: 2 };
    const covered = coveredWorldRect(shaded, 1000, 600);
    // Panning by 99 screen px (the margin is 100) moves the content left by 99px.
    expect(rectInside(viewportWorldRect({ ...shaded, x: -99 }, 1000, 600), covered)).toBe(true);
    expect(rectInside(viewportWorldRect({ ...shaded, x: -101 }, 1000, 600), covered)).toBe(false);
    expect(rectInside(viewportWorldRect({ ...shaded, y: 101 }, 1000, 600), covered)).toBe(false);
  });

  it('is no longer covered after a zoom out that shows more than the margin', () => {
    const shaded: WorldTransform = { x: 500, y: 300, scale: 2 };
    const covered = coveredWorldRect(shaded, 1000, 600);
    const zoomedOut: WorldTransform = { x: 500, y: 300, scale: 1.5 };
    expect(rectInside(viewportWorldRect(zoomedOut, 1000, 600), covered)).toBe(false);
  });

  it('places the sprite so a texture pixel lands on its device pixel at shade time', () => {
    const t: WorldTransform = { x: 123.4, y: -56.7, scale: 1.25 };
    const [w, h, res] = [1000, 600, 2];
    const p = spritePlacement(t, w, h);
    const margin = cacheMargin(w, h);
    // The sprite's top-left, drawn under the world container, is at screen (-margin, -margin).
    expect(p.x * t.scale + t.x).toBeCloseTo(-margin, 9);
    expect(p.y * t.scale + t.y).toBeCloseTo(-margin, 9);
    // The sprite maps one texture CSS px to one screen CSS px.
    expect(p.scale * t.scale).toBeCloseTo(1, 9);
    // World -> texture pixel -> sprite -> screen round trip.
    const world = { x: 40, y: 75 };
    const px = worldToTexturePixel(t, w, h, res, world.x, world.y);
    const screenX = (p.x + (px.x / res) * p.scale) * t.scale + t.x;
    const screenY = (p.y + (px.y / res) * p.scale) * t.scale + t.y;
    expect(screenX).toBeCloseTo(world.x * t.scale + t.x, 9);
    expect(screenY).toBeCloseTo(world.y * t.scale + t.y, 9);
  });
});

describe('zoomNeedsShade', () => {
  it('never shades while the zoom is unchanged', () => {
    expect(zoomNeedsShade(1, 1, false, 10_000)).toBe(false);
    expect(zoomNeedsShade(1, 1, true, 10_000)).toBe(false);
  });

  it('shades once the zoom has settled', () => {
    expect(zoomNeedsShade(1, 1.4, false, 0)).toBe(true);
  });

  it('shades at most every 100 ms while the zoom keeps changing', () => {
    expect(zoomNeedsShade(1, 1.1, true, WATER_CACHE_ZOOM_RESHADE_MS - 1)).toBe(false);
    expect(zoomNeedsShade(1, 1.1, true, WATER_CACHE_ZOOM_RESHADE_MS)).toBe(true);
  });
});
