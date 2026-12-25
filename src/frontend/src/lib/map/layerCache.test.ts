import { Container, type Renderer } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import {
  LAYER_CACHE_SINGLE_USE_CHANGES,
  LAYER_CACHE_ZOOM_RESHADE_MS,
  LayerCache,
  ReuseWatch,
  cacheMargin,
  cacheTextureSize,
  coveredWorldRect,
  rectInside,
  spritePlacement,
  viewportWorldRect,
  worldToTexturePixel,
  zoomNeedsShade,
  type WorldTransform,
} from './layerCache';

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
    expect(zoomNeedsShade(1, 1.1, true, LAYER_CACHE_ZOOM_RESHADE_MS - 1)).toBe(false);
    expect(zoomNeedsShade(1, 1.1, true, LAYER_CACHE_ZOOM_RESHADE_MS)).toBe(true);
  });
});

describe('LayerCache paths', () => {
  const frame = () => ({
    renderer: { render: vi.fn(), resolution: 1 } as unknown as Renderer,
    world: new Container(),
    viewport: { width: 800, height: 600 },
    nowMs: 0,
    draws: 0,
  });

  it('holds its nodes in the slot while the cache is off and shows the cached sprite while it is on', () => {
    const [a, b] = [new Container(), new Container()];
    let on = false;
    const cache = new LayerCache([a, b], [], () => on, 'linear');
    expect(a.parent).toBe(cache.slot);
    expect(cache.slot.children).toEqual([a, b]);

    const f = frame();
    cache.update(f);
    expect(cache.update(f)).toBe(false);
    expect(cache.shadeCount).toBe(0);

    // Switching on shades in the same update: the next draw never meets an empty slot.
    on = true;
    expect(cache.update(f)).toBe(true);
    expect(cache.shadeCount).toBe(1);
    expect(a.parent).not.toBe(cache.slot);
    expect(a.parent).toBe(b.parent);
    expect(cache.slot.children).toHaveLength(1);
    expect(cache.slot.children[0].visible).toBe(true);

    // Switching off puts the nodes back, in order, and asks for a draw.
    on = false;
    expect(cache.update(f)).toBe(true);
    expect(cache.slot.children).toEqual([a, b]);
    expect(cache.shadeCount).toBe(1);
  });

  it('shades nothing and shows nothing while every node is hidden', () => {
    const node = new Container();
    node.visible = false;
    const cache = new LayerCache([node], [], () => true, 'nearest');
    expect(cache.update(frame())).toBe(false);
    expect(cache.shadeCount).toBe(0);
    expect(cache.slot.children[0].visible).toBe(false);
  });
});

describe('ReuseWatch', () => {
  /** Drives the watch like the ticker: `draw` says whether the map draws on a tick, after the watch was asked. */
  function driver() {
    const watch = new ReuseWatch();
    const t: WorldTransform = { x: 0, y: 0, scale: 1 };
    let draws = 0;
    return (tick: { changed?: boolean; draw?: boolean; pan?: number } = {}) => {
      t.x += tick.pan ?? 0;
      const reused = watch.reused(t, tick.changed ?? false, draws);
      if (tick.draw ?? tick.changed) draws++;
      return reused;
    };
  }
  /** A map standing still whose water steps on every sixth tick, and draws only then. */
  function stand(tick: ReturnType<typeof driver>, steps: number): boolean {
    let reused = true;
    for (let i = 0; i < steps * 6; i++) reused = tick({ changed: i % 6 === 0 });
    return reused;
  }

  it('gives the cache up once every texture was drawn only once', () => {
    const tick = driver();
    tick({ pan: 5, draw: true });
    expect(stand(tick, LAYER_CACHE_SINGLE_USE_CHANGES - 1)).toBe(true);
    expect(stand(tick, 2)).toBe(false);
    expect(stand(tick, 20)).toBe(false);
  });

  it('takes the cache back on the tick the camera moves, and keeps it for the whole move', () => {
    const tick = driver();
    stand(tick, 10);
    for (let i = 0; i < 60; i++) expect(tick({ changed: i % 6 === 0, draw: true, pan: 3 })).toBe(true);
  });

  it('stays with direct drawing through single draws between the water steps', () => {
    const tick = driver();
    stand(tick, 10);
    for (let i = 0; i < 600; i++) expect(tick({ changed: i % 6 === 0, draw: i % 6 === 0 || i % 24 === 3 })).toBe(false);
  });

  it('takes the cache back once pictures keep being drawn more than once', () => {
    const tick = driver();
    stand(tick, 10);
    let reused = false;
    for (let i = 0; i < 60; i++) reused = tick({ changed: i % 6 === 0, draw: i % 2 === 0 });
    expect(reused).toBe(true);
  });

  it('takes the cache back once the water stands still and the map is drawn on', () => {
    const tick = driver();
    stand(tick, 10);
    let reused = false;
    for (let i = 0; i < 60; i++) reused = tick({ draw: i % 6 === 0 });
    expect(reused).toBe(true);
  });

  it('keeps the cache while something else draws the map between the water steps', () => {
    const tick = driver();
    for (let i = 0; i < 120; i++) expect(tick({ changed: i % 6 === 0, draw: i % 2 === 0 })).toBe(true);
  });

  it('keeps the cache for water that stands still', () => {
    const tick = driver();
    for (let i = 0; i < 120; i++) expect(tick({ draw: i % 6 === 0 })).toBe(true);
  });
});

describe('LayerCache with directWhenSingleUse', () => {
  it('draws moving water directly while the map stands still, and shades it again when the camera moves', () => {
    const uniforms = { uTime: 0 };
    const node = Object.assign(new Container(), { shader: { resources: { water: { _resourceType: 'uniformGroup', uniforms } } } });
    const cache = new LayerCache([node], [node] as never, () => true, 'nearest', () => false, true);
    const f = { renderer: { render: vi.fn(), resolution: 1 } as unknown as Renderer, world: new Container(), viewport: { width: 800, height: 600 }, nowMs: 0, draws: 0 };
    const step = () => {
      uniforms.uTime++;
      if (cache.update(f)) f.draws++;
    };
    for (let i = 0; i < 10; i++) step();
    expect(node.parent).toBe(cache.slot);
    expect(f.draws).toBe(10);
    const shades = cache.shadeCount;
    expect(shades).toBeLessThanOrEqual(LAYER_CACHE_SINGLE_USE_CHANGES);
    f.world.position.x = 7;
    step();
    expect(node.parent).not.toBe(cache.slot);
    expect(cache.shadeCount).toBe(shades + 1);
  });
});
