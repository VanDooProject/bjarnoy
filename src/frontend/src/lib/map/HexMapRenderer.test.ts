import { describe, expect, it, vi } from 'vitest';
import { IdleKeyedPool } from './idleKeyedPool';
import {
  MAX_ART_OVERHANG,
  REBUILD_MOVE_THRESHOLD,
  VISIBLE_RECT_MARGIN,
  armyMarkerColor,
  armyMarkerAt,
  armyMarkersAt,
  ArmyStaticCache,
  TILE_H,
  TILE_W,
  cartWorldPoint,
  type ArmyStaticView,
  armyTapStopsHere,
  armyTapSwallowed,
  armyVisionEntryOf,
  grantsArmyVision,
  type ArmyOverlayData,
  type ArmyOverlayMarker,
  previewGroundCoords,
  attentionPulseFrame,
  clampAnimationDeltaMs,
  CullRetry,
  cullThrottleRemainingMs,
  fadeAlphaAt,
  hoverSubjectFor,
  isIslandNearViewport,
  islandLabelAnchor,
  islandLabelHidden,
  isWaypointTap,
  wheelPassesToPage,
  gestureZoomFactor,
  wheelZoomFactor,
  landfallBurstFrames,
  loadProgressFraction,
  plotRippleFrames,
  previewDrawRadius,
  previewFitZoom,
  previewRefitNeeded,
  confineCamera,
  worldConfineFrame,
  previewIslandBounds,
  READY_LOAD_STATE,
  sameTerrainEntries,
  startTextureLoad,
  terrainTitleFor,
  waypointGrabRadiusPx,
  worldLayerOrder,
  realmWashAlpha,
  type MapLoadState,
  type TextureLoadDeps,
  clientToCanvasPoint,
  waterMaskTerrainFor,
  worldGiantOutline,
  worldHexFill,
  worldCampMarkers,
  worldHorgrMarkers,
  worldPawHalfSize,
  worldRiverColor,
  fittingWallGhostKeys,
  ghostWallNeighbourFlags,
} from './HexMapRenderer';
import { GIANT_MAX_NATIVE_H } from './giantTiles';
import { StaticWorldModel } from './StaticWorldModel';
import { PREVIEW_ISLAND_RADIUS } from './WorldModel';
import type { CartShipment, RiverTile, Tile } from './types';
import { palisadeArtFor, type TileAnimClip, type TileTextures } from './textures';
import type { Texture } from 'pixi.js';
import { coordKey, hexesInRadius, neighbors, type AxialCoord } from '../hex/coords';
import { isoGridPosition, isoPixelToAxial } from '../hex/geometry';

// Regression coverage for a reported bug: a river mouth's hover tooltip
// read "Shore" (its underlying sand terrain) instead of naming the river
// actually drawn there — terrainTitleFor is the tooltip's title logic,
// extracted out of HexMapRenderer.hoverInfoFor (which is otherwise
// untestable without a real canvas/Pixi renderer) so this one rule can be
// checked directly.

function tileOf(terrain: Tile['terrain']): Tile {
  return { q: 0, r: 0, terrain };
}

const river: RiverTile = { q: 0, r: 0, shape: 'mouth', inDirections: ['NE'], outDirection: null };

// Regression: a drag that held still after a fast move dropped its last
// throttled cull and nothing re-queued it until pointerup.
describe('cullThrottleRemainingMs', () => {
  it('never delays a cull outside a camera gesture', () => {
    expect(cullThrottleRemainingMs(false, 1010, 1000)).toBe(0);
  });

  it('returns the rest of the window right after a rebuild', () => {
    expect(cullThrottleRemainingMs(true, 1040, 1000, 150)).toBe(110);
  });

  it('is 0 once the window has passed, so the retried cull runs', () => {
    expect(cullThrottleRemainingMs(true, 1150, 1000, 150)).toBe(0);
    expect(cullThrottleRemainingMs(true, 5000, 1000, 150)).toBe(0);
  });

});

describe('CullRetry', () => {
  it('runs a dropped cull once the window has passed, with no further event', () => {
    vi.useFakeTimers();
    try {
      const retry = new CullRetry();
      const run = vi.fn();
      retry.queue(110, run);
      vi.advanceTimersByTime(109);
      expect(run).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps only one retry pending, and allows a new one after it ran', () => {
    vi.useFakeTimers();
    try {
      const retry = new CullRetry();
      const first = vi.fn();
      const second = vi.fn();
      retry.queue(100, first);
      retry.queue(50, second);
      vi.advanceTimersByTime(200);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
      retry.queue(10, second);
      vi.advanceTimersByTime(10);
      expect(second).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancel drops the pending retry (destroy)', () => {
    vi.useFakeTimers();
    try {
      const retry = new CullRetry();
      const run = vi.fn();
      retry.queue(100, run);
      retry.cancel();
      vi.advanceTimersByTime(500);
      expect(run).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('clampAnimationDeltaMs', () => {
  it('passes ordinary frame deltas through unchanged', () => {
    expect(clampAnimationDeltaMs(16.7)).toBeCloseTo(16.7);
    expect(clampAnimationDeltaMs(0)).toBe(0);
  });

  it('caps a huge delta (e.g. the first tick after a backgrounded tab resumes)', () => {
    expect(clampAnimationDeltaMs(60_000)).toBe(100);
  });

  it('honours a custom cap', () => {
    expect(clampAnimationDeltaMs(500, 50)).toBe(50);
    expect(clampAnimationDeltaMs(10, 50)).toBe(10);
  });
});

describe('terrainTitleFor', () => {
  it('names the underlying terrain when there is no river', () => {
    expect(terrainTitleFor(tileOf('sand'), undefined)).toEqual({ terrain: 'sand', isRiver: false, wasted: false });
    expect(terrainTitleFor(tileOf('grass'), undefined)).toEqual({ terrain: 'grass', isRiver: false, wasted: false });
  });

  it('flags the river instead of the underlying terrain when one is present — even on sand (the reported case)', () => {
    expect(terrainTitleFor(tileOf('sand'), river)).toEqual({ terrain: 'sand', isRiver: true, wasted: false });
  });

  it('flags the river regardless of which terrain it sits on', () => {
    for (const terrain of ['sea', 'sand', 'grass', 'forest', 'mountain'] as const) {
      expect(terrainTitleFor(tileOf(terrain), river)).toEqual({ terrain, isRiver: true, wasted: false });
    }
  });
});

// The regression test for the whole of docs/design/water-shader.md §3.
// Layering is the hard part of the water feature and getting it wrong fails
// silently — water over the tall art, or under the islands it is supposed to
// lap against, both just look like a bad shader rather than a bug. Asserted on
// the pure ordering function rather than a mounted renderer for the same reason
// terrainTitleFor is extracted: `world`'s real children need a canvas and a
// Pixi Application, and this is our stack, not a third-party library.
describe('worldLayerOrder', () => {
  const indexIn = (mode: 'world' | 'settlement', name: string) => worldLayerOrder(mode).indexOf(name as never);

  it('puts the water mesh under the island polygons in world mode', () => {
    // §3.2: open sea hexes are not drawn in world mode (the sea is the SeaBackdrop
    // quad under `world`), so the mesh covers a plain backdrop and the
    // opaque terrainFlat hexes cover it wherever there is land.
    expect(worldLayerOrder('world')[0]).toBe('water');
    expect(indexIn('world', 'water')).toBeLessThan(indexIn('world', 'terrainFlat'));
  });

  it('puts the water mesh above the ground art and below the tall art in settlement mode', () => {
    // §3.3. The second half is what keeps a magictower's spire out of the
    // water: anything routed to terrainTop draws above the mesh by
    // construction, whatever the art's height (see legacyTileSplit.ts).
    expect(indexIn('settlement', 'ground')).toBeLessThan(indexIn('settlement', 'water'));
    expect(indexIn('settlement', 'water')).toBeLessThan(indexIn('settlement', 'top'));
  });

  it('draws the hover outline under the water mesh in settlement mode, the pinned highlight and reach wash over it', () => {
    // The shore foam and crest lines cover the hover like anything else lying in the water; signals stay on top.
    expect(indexIn('settlement', 'terrainFlat')).toBeLessThan(indexIn('settlement', 'hover'));
    expect(indexIn('settlement', 'hover')).toBeLessThan(indexIn('settlement', 'water'));
    expect(indexIn('settlement', 'water')).toBeLessThan(indexIn('settlement', 'highlight'));
    expect(indexIn('settlement', 'water')).toBeLessThan(indexIn('settlement', 'range'));
  });

  it('draws the area overlay right after the range wash and under the pinned highlight in both modes', () => {
    for (const mode of ['world', 'settlement'] as const) {
      expect(indexIn(mode, 'areaOverlay')).toBe(indexIn(mode, 'range') + 1);
      expect(indexIn(mode, 'areaOverlay')).toBeLessThan(indexIn(mode, 'highlight'));
    }
  });

  it('draws the quick build ghost last: above the ground art, the water and the pinned highlight', () => {
    for (const mode of ['world', 'settlement'] as const) {
      expect(indexIn(mode, 'buildGhost')).toBe(worldLayerOrder(mode).length - 1);
    }
  });

  it('has one water slot, which holds the sea and the river flow together (LayerCache)', () => {
    for (const mode of ['world', 'settlement'] as const) {
      expect(worldLayerOrder(mode).filter((name) => name === 'water')).toHaveLength(1);
      expect(indexIn(mode, 'riverFlow')).toBe(-1);
    }
  });

  it('has no slot of its own for the bog lake gust: it shades with the water', () => {
    // The gust is a mesh in the water slot's cache; the bog edge fringe is cut out of its mask instead of the gust sitting under it.
    for (const mode of ['world', 'settlement'] as const) expect(indexIn(mode, 'bogLake')).toBe(-1);
  });

  it('keeps the foam’s inward bleed clipped by real land geometry', () => {
    // §3.5: the foam band is allowed to run slightly onto land (the mask's G
    // channel), and in *both* views the land art draws above the mesh, so that
    // bleed is clipped for free rather than needing shader work.
    for (const mode of ['world', 'settlement'] as const) {
      const land = mode === 'world' ? 'terrainFlat' : 'top';
      expect(indexIn(mode, 'water')).toBeLessThan(indexIn(mode, land));
    }
  });

  it('never splits terrainBase into sea and land halves', () => {
    // The wrong answer an earlier draft of the plan reached, kept as an
    // assertion because it is not obviously wrong: every tile in the pack,
    // water included, has a 68px skirt, and a land tile's skirt reaches into
    // the top face of the water hex diagonally in front of it. Grouping all
    // the sea before all the land breaks that occlusion along every shore —
    // which is exactly where the foam is. In settlement mode terrainBase is
    // one node of the cached ground slot ('ground'), in world mode its own entry.
    expect(worldLayerOrder('world').filter((name) => name === 'terrainBase')).toHaveLength(1);
    expect(worldLayerOrder('settlement').filter((name) => name === 'ground')).toHaveLength(1);
    expect(worldLayerOrder('settlement')).not.toContain('terrainBase');
  });

  it('contains every layer exactly once in both modes', () => {
    // World mode gets one extra layer, 'rivers' (the vector-line river
    // strokes) — settlement mode draws rivers as sprite tile art baked into
    // terrainBase/terrainTop instead (riverTexturesFor), so it never adds
    // 'rivers' to its own order.
    const expectedLength = { world: 14, settlement: 10 } as const;
    for (const mode of ['world', 'settlement'] as const) {
      const order = worldLayerOrder(mode);
      expect(new Set(order).size).toBe(order.length);
      expect(order).toHaveLength(expectedLength[mode]);
    }
  });

  it('draws the bog/grass edge with the ground art, under everything else in settlement mode', () => {
    // bogEdge.ts: the border only touches the ground, so the water mesh, realm
    // borders, hover outline and every topping (reeds, trees, buildings) draw over it.
    // In settlement mode it shares the cached ground slot with terrainBase, bog edges on top; world mode lists it right after terrainBase.
    expect(worldLayerOrder('settlement')).not.toContain('bogEdges');
    expect(indexIn('world', 'bogEdges')).toBe(indexIn('world', 'terrainBase') + 1);
    for (const above of ['water', 'hover', 'top']) {
      expect(indexIn('settlement', 'ground')).toBeLessThan(indexIn('settlement', above));
    }
  });

  it('draws the realm wash right before the borders in world mode', () => {
    expect(indexIn('world', 'realmWash')).toBeGreaterThanOrEqual(0);
    expect(indexIn('world', 'realmWash')).toBe(indexIn('world', 'borders') - 1);
  });

  it('has one top slot above the water in settlement mode, holding the realm wash, borders and buildings', () => {
    // LayerCache: shaded into one texture. World mode lists the three directly.
    const order = worldLayerOrder('settlement');
    expect(order.filter((name) => name === 'top')).toHaveLength(1);
    for (const node of ['realmWash', 'borders', 'terrainTop']) expect(order).not.toContain(node);
    expect(order[indexIn('settlement', 'water') + 1]).toBe('top');
    expect(indexIn('settlement', 'top')).toBeLessThan(indexIn('settlement', 'range'));
    expect(worldLayerOrder('world')).not.toContain('top');
  });

  it('draws rivers above the terrain fill and below realm borders in world mode', () => {
    expect(indexIn('world', 'terrainFlat')).toBeLessThan(indexIn('world', 'rivers'));
    expect(indexIn('world', 'rivers')).toBeLessThan(indexIn('world', 'borders'));
  });
});

// hoverSubjectFor resolves which HoverSubject a tile shows, from the tile's
// own fields alone — the giant-tile precedence (its opaque art fully covers
// the ground terrain, so `tile.giant` must win over both `buildingType` and
// the plain terrain title) is the part worth locking down, since a giant
// currently never carries a `buildingType` but nothing stops that changing.
describe('hoverSubjectFor', () => {
  const giant = { family: 'giantmountain' as const, anchor: { q: 0, r: 0 }, part: 'C' as const, orientation: 'SE' as const };

  it('returns the giant subject, with its family, for a tile that belongs to a giant', () => {
    const tile = { ...tileOf('grass'), giant };
    expect(hoverSubjectFor(tile, undefined)).toEqual({ kind: 'giant', family: 'giantmountain' });
  });

  it('names the giant even over a building type, since a giant tile fully covers whatever is under it', () => {
    const tile = { ...tileOf('grass'), giant, buildingType: 'hut' as const, buildingLevel: 3 };
    expect(hoverSubjectFor(tile, undefined)).toEqual({ kind: 'giant', family: 'giantmountain' });
  });

  it('names the whale road on its open-sea hex, as a camp rather than as water', () => {
    const camp = { family: 'whaleroad', level: 2, orientation: 'NE' as const, strong: true, guardRange: 0 };
    expect(hoverSubjectFor({ ...tileOf('sea'), camp }, undefined)).toEqual({ kind: 'camp', family: 'whaleroad', level: 2, strong: true });
  });

  it('names a wildlife camp with its level and strength, ahead of a building type and the terrain', () => {
    const camp = { family: 'wolfden', level: 4, orientation: 'SE' as const, strong: true, guardRange: 6 };
    expect(hoverSubjectFor({ ...tileOf('grass'), camp }, undefined)).toEqual({ kind: 'camp', family: 'wolfden', level: 4, strong: true });
    expect(hoverSubjectFor({ ...tileOf('sand'), camp: { ...camp, family: 'sealhaulout', strong: false } }, undefined)).toEqual({
      kind: 'camp',
      family: 'sealhaulout',
      level: 4,
      strong: false,
    });
  });

  it('names Naglfar as a camp even though its footprint is a giant tile', () => {
    const camp = { family: 'naglfar', level: 1, orientation: 'SE' as const, strong: true, guardRange: 8 };
    const naglfarGiant = { family: 'naglfar' as const, anchor: { q: 0, r: 0 }, part: 'C' as const, orientation: 'SE' as const };
    expect(hoverSubjectFor({ ...tileOf('sea'), camp, giant: naglfarGiant }, undefined)).toEqual({
      kind: 'camp',
      family: 'naglfar',
      level: 1,
      strong: true,
    });
  });

  it('names an Utgard wall piece and a watchtower with their level, a gate apart from a plain wall', () => {
    const wall = { ring: 'inner' as const, piece: 'straight180' as const, dir: 'NW' as const, isGate: false, level: 1 };
    expect(hoverSubjectFor({ ...tileOf('grass'), utgardWall: wall }, undefined)).toEqual({ kind: 'utgardwall', gate: false, level: 1 });
    expect(hoverSubjectFor({ ...tileOf('grass'), utgardWall: { ...wall, piece: 'gate180', isGate: true, level: 0 } }, undefined)).toEqual({
      kind: 'utgardwall',
      gate: true,
      level: 0,
    });
    expect(hoverSubjectFor({ ...tileOf('sea'), utgardWall: { ...wall, piece: 'end_coast' } }, undefined).kind).toBe('utgardwall');
    expect(hoverSubjectFor({ ...tileOf('grass'), jotunTower: { orientation: 'SE', level: 2 } }, undefined)).toEqual({ kind: 'jotuntower', level: 2 });
  });

  it('carries the live camp state and the effective level, and drops a removed camp', () => {
    const camp = {
      family: 'wolfden',
      level: 2,
      orientation: 'SE' as const,
      strong: true,
      guardRange: 4,
      effectiveLevel: 3,
      garrison: { young: 1, adult: 2, alpha: 0 },
      fullGarrison: { young: 5, adult: 12, alpha: 2 },
      empty: false,
      calmUntil: null,
      aggressive: true,
      clears: 10,
    };
    expect(hoverSubjectFor({ ...tileOf('grass'), camp }, undefined)).toMatchObject({
      kind: 'camp',
      level: 3,
      live: { garrison: { young: 1, adult: 2, alpha: 0 }, empty: false, aggressive: true, clears: 10 },
    });
    expect(hoverSubjectFor({ ...tileOf('grass'), camp: { ...camp, removed: true } }, undefined)).toMatchObject({ kind: 'terrain' });
  });

  it('falls back to building, then terrain, when there is no giant', () => {
    const building = { ...tileOf('grass'), buildingType: 'hut' as const, buildingLevel: 2 };
    expect(hoverSubjectFor(building, undefined)).toEqual({ kind: 'building', buildingType: 'hut', level: 2 });
    expect(hoverSubjectFor(tileOf('sand'), undefined)).toEqual({ kind: 'terrain', terrain: 'sand', isRiver: false, wasted: false });
    expect(hoverSubjectFor(tileOf('sand'), river)).toEqual({ kind: 'terrain', terrain: 'sand', isRiver: true, wasted: false });
  });
});

// Regression coverage for landing-page-defects.md L4: the preview camera
// must centre on the drawn island's own bounding box, not on `previewCenter`
// (the suggested plot) — a scored interior grass hex, not the landmass's
// centroid. Asserted on the pure function (no worldModel/canvas needed) for
// the same reason as terrainTitleFor/worldLayerOrder above.
describe('previewIslandBounds', () => {
  it('is null for an empty tile list (nothing to frame)', () => {
    expect(previewIslandBounds([])).toBeNull();
  });

  it('is exactly that one tile\'s own centre for a single-tile list', () => {
    const bounds = previewIslandBounds([{ q: 3, r: -2 }])!;
    expect(bounds.minX).toBeCloseTo(bounds.maxX);
    expect(bounds.minY).toBeCloseTo(bounds.maxY);
    expect(bounds.centerX).toBeCloseTo(bounds.minX);
    expect(bounds.centerY).toBeCloseTo(bounds.minY);
  });

  it('centres on its own bounding box\'s midpoint, not on any single tile inside it', () => {
    // A lopsided run of tiles — nothing here is at the box's own midpoint.
    const tiles: AxialCoord[] = [];
    for (let q = -1; q <= 9; q++) tiles.push({ q, r: 0 });
    const bounds = previewIslandBounds(tiles)!;
    // Symmetric about its own centre by construction — this is exactly the
    // property that fixes L4: fitting around *this* box (rather than around
    // an arbitrary point inside it, like the suggested plot) can't help but
    // give equal margins on both sides.
    expect(bounds.maxX - bounds.centerX).toBeCloseTo(bounds.centerX - bounds.minX);
    expect(bounds.maxY - bounds.centerY).toBeCloseTo(bounds.centerY - bounds.minY);
  });
});

// Regression coverage for the landing page's locked static preview
// (docs/design/zoom-transition.md §6, landing-page-defects.md L4): the whole
// island must fit on screen at any viewport size/aspect, biased or not.
// Asserted on the pure function (no worldModel/canvas needed) for the same
// reason as terrainTitleFor/worldLayerOrder above.
//
// Signature note: this used to take `center` + `radius` + an `isSea`
// predicate and fit a symmetric box around `center` (see git history) —
// L4's own root cause was exactly that shape, fitting symmetrically around
// a point that is rarely a landmass's own centroid. It now takes the tile
// list directly (the same one `WorldModel.previewIslandTiles`/L5 hands
// `rebuildTerrain`) and fits against `previewIslandBounds` of *that*, so the
// contract change here is the fix, not incidental — the tests below were
// updated to match rather than left calling a signature that no longer
// exists.
describe('previewDrawRadius', () => {
  it('defaults to the fit radius, so the landing page and docs islands are unchanged', () => {
    expect(previewDrawRadius({})).toBe(PREVIEW_ISLAND_RADIUS);
    expect(previewDrawRadius({ previewRadius: 13 })).toBe(13);
  });

  it('draws a wider radius than the camera fits, but never a narrower one', () => {
    expect(previewDrawRadius({ previewRadius: 13, previewRenderRadius: 34 })).toBe(34);
    expect(previewDrawRadius({ previewRadius: 13, previewRenderRadius: 5 })).toBe(13);
  });
});

// The landing/onboarding preview drew the bog edge border for every bog hex in view, including ones past the island
// crop whose ground art is never drawn, so their outlines floated over the empty backdrop. Terrain and bog edges now
// both take this one crop.
describe('previewGroundCoords', () => {
  const center = { q: 0, r: 0 };
  const crop = hexesInRadius(center, 2);
  const world = { previewCropTiles: vi.fn(() => crop) };

  it('keeps only the hexes of the island crop, so nothing past it is drawn or outlined', () => {
    const kept = previewGroundCoords(hexesInRadius(center, 6), world, { previewCenter: center, previewRadius: 2 });
    expect(kept).toHaveLength(crop.length);
    expect(kept).not.toContainEqual({ q: 5, r: 0 });
    expect(world.previewCropTiles).toHaveBeenCalledWith(center, 2);
  });

  it('keeps the whole drawn disc, sea included, with previewSea', () => {
    const options = { previewCenter: center, previewRadius: 2, previewRenderRadius: 4, previewSea: true };
    const kept = previewGroundCoords(hexesInRadius(center, 6), world, options);
    expect(kept).toHaveLength(hexesInRadius(center, 4).length);
  });
});

describe('previewFitZoom', () => {
  // A regular hexagonal blob of tile centres, all land — stands in for "some
  // symmetric island of the given radius" wherever a test only cares about
  // that, not any particular shape.
  const symmetricIsland = (radius: number) => hexesInRadius({ q: 0, r: 0 }, radius);

  it('falls back before the viewport is known', () => {
    expect(
      previewFitZoom({
        tiles: symmetricIsland(7),
        screenBiasX: 0,
        viewport: { width: 0, height: 0 },
        fallbackZoom: 0.6,
        minZoom: 0.05,
        maxZoom: 4,
      }),
    ).toBe(0.6);
  });

  it('falls back when there are no tiles to fit (e.g. the whole radius was sea)', () => {
    expect(
      previewFitZoom({
        tiles: [],
        screenBiasX: 0,
        viewport: { width: 1200, height: 800 },
        fallbackZoom: 0.6,
        minZoom: 0.05,
        maxZoom: 4,
      }),
    ).toBe(0.6);
  });

  it('zooms out further for a wider spread of land, all else equal', () => {
    const zoomFor = (radius: number) =>
      previewFitZoom({
        tiles: symmetricIsland(radius),
        screenBiasX: 0,
        viewport: { width: 1200, height: 800 },
        fallbackZoom: 0.6,
        minZoom: 0.05,
        maxZoom: 4,
      });
    expect(zoomFor(7)).toBeLessThan(zoomFor(2));
  });

  it('zooms out further when a screen bias narrows the usable half-width', () => {
    const zoomFor = (screenBiasX: number) =>
      previewFitZoom({
        tiles: symmetricIsland(7),
        screenBiasX,
        viewport: { width: 1200, height: 800 },
        fallbackZoom: 0.6,
        minZoom: 0.05,
        maxZoom: 4,
      });
    expect(zoomFor(0.16)).toBeLessThan(zoomFor(0));
  });

  it('zooms out when a bottom inset shrinks the usable height (height-bound fit)', () => {
    const zoomFor = (insetBottomPx?: number) =>
      previewFitZoom({
        tiles: symmetricIsland(7),
        screenBiasX: 0,
        insetBottomPx,
        viewport: { width: 2400, height: 600 },
        fallbackZoom: 0.6,
        minZoom: 0.01,
        maxZoom: 4,
      });
    expect(zoomFor(150)).toBeLessThan(zoomFor(0));
    expect(zoomFor(0)).toBe(zoomFor(undefined));
  });

  it('clamps to the given min/max bounds', () => {
    const tiny = previewFitZoom({
      tiles: symmetricIsland(7),
      screenBiasX: 0,
      viewport: { width: 20, height: 20 },
      fallbackZoom: 0.6,
      minZoom: 0.3,
      maxZoom: 4,
    });
    expect(tiny).toBe(0.3);

    const huge = previewFitZoom({
      tiles: symmetricIsland(1),
      screenBiasX: 0,
      viewport: { width: 20000, height: 20000 },
      fallbackZoom: 0.6,
      minZoom: 0.05,
      maxZoom: 1.5,
    });
    expect(huge).toBe(1.5);
  });

  // landing-page-defects.md L4's own regression test: an island whose land
  // is asymmetric about the suggested plot must still frame with equal
  // margins on both sides, with nothing past the viewport edge — because
  // the camera now fits (and centres) on the island's own bounding box
  // rather than on the plot. The final assertion recreates the *old*
  // plot-centred fit inline (not by calling the exported function, whose
  // contract L4 legitimately changed — see the describe block's own note)
  // to show this case genuinely used to bleed past the frame, so this is a
  // real regression check rather than only a description of the new code.
  it('frames an island asymmetric about the plot with equal margins and nothing past the viewport edge', () => {
    const plot: AxialCoord = { q: 0, r: 0 };
    // The island runs q = -1..9 along r = 0 — the plot sits one column from
    // one end and ten from the other, exactly the "scored interior grass
    // hex, not a centroid" case L4 describes.
    const islandTiles: AxialCoord[] = [];
    for (let q = -1; q <= 9; q++) islandTiles.push({ q, r: 0 });
    const viewport = { width: 1200, height: 800 };
    const screenBiasX = 0;
    // previewIslandBounds of a single tile is exactly that tile's own pixel
    // centre — reused here instead of duplicating isoGridPosition/TILE_W in
    // this test file.
    const pixelCenterOf = (c: AxialCoord) => previewIslandBounds([c])!;

    const bounds = previewIslandBounds(islandTiles)!;
    const plotPx = pixelCenterOf(plot);
    // The premise the L4 bug depended on: the plot is nowhere near this
    // island's own bounding-box centre, so a fit centred on the plot cannot
    // also be one centred on (and thus symmetric around) this box.
    expect(Math.abs(plotPx.centerX - bounds.centerX)).toBeGreaterThan(1);

    const zoom = previewFitZoom({
      tiles: islandTiles,
      screenBiasX,
      viewport,
      fallbackZoom: 0.6,
      minZoom: 0.05,
      maxZoom: 4,
    });

    // New (L4) behaviour: every tile's own screen projection, once the
    // camera sits at `bounds`'s centre and `zoom` (the same
    // biasedCenterX/applyCameraTransform maths HexMapRenderer itself uses
    // to place `this.world`), lands inside the viewport.
    for (const c of islandTiles) {
      const p = pixelCenterOf(c);
      const screenX = viewport.width / 2 + (p.centerX - bounds.centerX) * zoom + screenBiasX * viewport.width;
      expect(screenX).toBeGreaterThan(0);
      expect(screenX).toBeLessThan(viewport.width);
    }

    // Old (pre-L4) behaviour: fit + centre symmetrically around the *plot*
    // instead of the box (previewFitZoom's own removed `center`/`radius`
    // parameters, before this fix — see git history). With the plot this
    // far off the box's own centre, that leaves at least one tile's screen
    // projection outside the viewport: the very bleed L4 reports.
    let oldMaxDx = 0;
    for (const c of islandTiles) {
      oldMaxDx = Math.max(oldMaxDx, Math.abs(pixelCenterOf(c).centerX - plotPx.centerX));
    }
    const usableHalfWidth = (0.5 - Math.abs(screenBiasX)) * viewport.width;
    const oldZoom = Math.min(4, Math.max(0.05, usableHalfWidth / oldMaxDx));
    const oldScreenXs = islandTiles.map((c) => {
      const p = pixelCenterOf(c);
      return viewport.width / 2 + (p.centerX - plotPx.centerX) * oldZoom + screenBiasX * viewport.width;
    });
    expect(oldScreenXs.some((x) => x <= 0 || x >= viewport.width)).toBe(true);
  });

  // Regression test for the coordinator-caught follow-up: an earlier draft
  // of the L4/L5 fix dropped PREVIEW_ISLAND_RADIUS entirely and culled
  // purely by landmass membership, so a real (larger-than-7-hex) island
  // rendered whole. previewFitZoom's own `minZoom` clamp then rescued an
  // under-sized natural zoom back up to `minZoom` — which is *bigger* than
  // the zoom the fit says is safe, reintroducing overflow past the
  // viewport, under the hero column, and under the onboarding tray (see
  // WorldModel.PREVIEW_ISLAND_RADIUS's doc comment for the full story).
  // `WorldModel.previewCropTiles` fixes this by intersecting membership
  // with a `PREVIEW_ISLAND_RADIUS`-hex disc, so a full disc of that radius
  // (the largest crop it can ever produce — any real island's crop is a
  // subset of this, never a superset) is the actual worst case to check
  // the fit against, at the exact viewport/bias LandingView really uses.
  it('the largest possible crop (PREVIEW_ISLAND_RADIUS, all land) fits at the real viewport/bias without needing the minZoom clamp', () => {
    const worstCaseCrop = hexesInRadius({ q: 0, r: 0 }, PREVIEW_ISLAND_RADIUS);
    // Mirrors LandingView.vue's own LANDING_PREVIEW_SCREEN_BIAS_X formula —
    // (HERO_RIGHT_EDGE_PX + HERO_MIN_GUTTER_PX) / (2 * HERO_REFERENCE_VIEWPORT_WIDTH_PX),
    // with that reference now 1440 (this exact test viewport) rather than a
    // wider guess — see that constant's own doc comment for why a reference
    // wider than the viewport being framed under-shoots real pixel
    // clearance. Duplicated here rather than imported: a <script setup>
    // const isn't an importable export of a .vue SFC.
    const screenBiasX = (56 + 520 + 40) / (2 * 1440);
    // scripts/screenshot-helpers/flow.mjs's own capture size — the same
    // viewport the coordinator's screenshot review measured against.
    const viewport = { width: 1440, height: 900 };
    const minZoom = 0.05;
    const maxZoom = 4;

    const zoom = previewFitZoom({ tiles: worstCaseCrop, screenBiasX, viewport, fallbackZoom: 0.6, minZoom, maxZoom });
    // The fit must be natural, not rescued by the minZoom clamp — a
    // clamped zoom is bigger than the fit says is safe, which is exactly
    // how the island ended up bleeding off the right edge in the reported
    // regression (Math.max(minZoom, zoom) only ever *enlarges* an
    // undersized zoom, it never shrinks an oversized one).
    expect(zoom).toBeGreaterThan(minZoom);

    const bounds = previewIslandBounds(worstCaseCrop)!;
    const pixelCenterOf = (c: AxialCoord) => previewIslandBounds([c])!;
    for (const c of worstCaseCrop) {
      const p = pixelCenterOf(c);
      const screenX = viewport.width / 2 + (p.centerX - bounds.centerX) * zoom + screenBiasX * viewport.width;
      // No island pixel past either viewport edge...
      expect(screenX).toBeGreaterThan(0);
      expect(screenX).toBeLessThan(viewport.width);
      // ...and, specifically, none left of x=600 — the coordinator's own
      // acceptance bound for "the hero column must be completely clear".
      expect(screenX).toBeGreaterThan(600);
    }
  });
});

// Design handoff "2a": the plot-pulse "look here" ripple (frames 1/1b) and
// the one-shot landfall burst (frame 2) — extracted as pure functions of
// wall-clock time so the animation's own maths is testable without a Pixi
// app, same reasoning as previewFitZoom/terrainTitleFor above.
describe('plotRippleFrames', () => {
  it('scale grows and alpha fades monotonically over one ring\'s cycle', () => {
    const start = plotRippleFrames(0)[0];
    const mid = plotRippleFrames(450)[0]; // a quarter into the 1800ms cycle
    const late = plotRippleFrames(1350)[0]; // three quarters in
    expect(start.scale).toBeCloseTo(0.45);
    expect(mid.scale).toBeGreaterThan(start.scale);
    expect(late.scale).toBeGreaterThan(mid.scale);
    expect(late.scale).toBeLessThanOrEqual(2.1);
    expect(start.alpha).toBeGreaterThan(mid.alpha);
    expect(mid.alpha).toBeGreaterThan(late.alpha);
  });

  it('loops back to the start of the cycle rather than growing forever', () => {
    const cycleStart = plotRippleFrames(0)[0];
    const oneCycleLater = plotRippleFrames(1800)[0];
    expect(oneCycleLater.scale).toBeCloseTo(cycleStart.scale);
    expect(oneCycleLater.alpha).toBeCloseTo(cycleStart.alpha);
  });

  it('offsets the second ring by half a cycle, so the two are never in phase', () => {
    const [ring0, ring1] = plotRippleFrames(0);
    expect(ring1.scale).not.toBeCloseTo(ring0.scale);
  });

  it('alpha never goes negative, even right at the end of a cycle', () => {
    for (const t of [0, 300, 900, 1799]) {
      for (const ring of plotRippleFrames(t)) {
        expect(ring.alpha).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('landfallBurstFrames', () => {
  it('is empty before the burst starts', () => {
    expect(landfallBurstFrames(999, 1000)).toEqual([]);
  });

  it('is empty once the whole moment has played out', () => {
    expect(landfallBurstFrames(1000 + 1900 + 550 + 1, 1000)).toEqual([]);
  });

  it('peaks partway through — scale up, alpha down — then is gone', () => {
    const startedAt = 1000;
    const atStart = landfallBurstFrames(startedAt, startedAt)[0];
    const midway = landfallBurstFrames(startedAt + 950, startedAt)[0];
    expect(atStart.scale).toBeCloseTo(0.25);
    expect(midway.scale).toBeGreaterThan(atStart.scale);
    expect(midway.scale).toBeLessThanOrEqual(3);
    expect(midway.alpha).toBeLessThan(atStart.alpha);
  });

  it('the second ring trails the first by its own offset, both self-clearing on schedule', () => {
    const startedAt = 1000;
    // Just past the first ring's own 1900ms window, but still inside the
    // second ring's (offset 550ms later) — exactly one frame should remain.
    const frames = landfallBurstFrames(startedAt + 1901, startedAt);
    expect(frames).toHaveLength(1);
  });
});

// L6a (docs/plans/landing-page-defects.md): the miss-click flash layered on
// top of the plots' own looping pulse — see `attentionPulseFrame`'s own
// comment for why this is a separate one-shot rather than a tweak to
// plotRippleFrames' constants.
describe('attentionPulseFrame', () => {
  it('is 0 before the pulse starts', () => {
    expect(attentionPulseFrame(999, 1000)).toBe(0);
  });

  it('is 0 once the flash has fully played out', () => {
    expect(attentionPulseFrame(1000 + 700, 1000)).toBe(0);
  });

  it('rises then falls — a flash, not a fade-in — peaking mid-way', () => {
    const startedAt = 1000;
    const start = attentionPulseFrame(startedAt, startedAt);
    const quarter = attentionPulseFrame(startedAt + 175, startedAt);
    const mid = attentionPulseFrame(startedAt + 350, startedAt);
    const threeQuarters = attentionPulseFrame(startedAt + 525, startedAt);
    expect(start).toBeCloseTo(0);
    expect(quarter).toBeGreaterThan(start);
    expect(mid).toBeGreaterThan(quarter);
    expect(mid).toBeCloseTo(1);
    expect(threeQuarters).toBeLessThan(mid);
  });
});

// forceRebuild's opt-in per-tile cross-fade (`syncSpriteLayer`'s ghost/
// fade-in bookkeeping) — the actual sprite/Pixi side needs a mounted
// canvas/Application this test environment can't provide (see the mobile
// army dispatch comment just below), but the timing math itself doesn't.
describe('fadeAlphaAt', () => {
  it('an "out" fade (a ghost) is full alpha until the delay, then 1 -> 0 over the duration', () => {
    expect(fadeAlphaAt(0, 100, 200, 'out')).toBe(1);
    expect(fadeAlphaAt(100, 100, 200, 'out')).toBe(1);
    expect(fadeAlphaAt(150, 100, 200, 'out')).toBeCloseTo(0.75);
    expect(fadeAlphaAt(200, 100, 200, 'out')).toBeCloseTo(0.5);
    expect(fadeAlphaAt(300, 100, 200, 'out')).toBeUndefined();
  });

  it('an "in" fade (the new sprite) is 0 until the delay, then 0 -> 1 over the duration', () => {
    expect(fadeAlphaAt(0, 100, 200, 'in')).toBe(0);
    expect(fadeAlphaAt(100, 100, 200, 'in')).toBe(0);
    expect(fadeAlphaAt(150, 100, 200, 'in')).toBeCloseTo(0.25);
    expect(fadeAlphaAt(200, 100, 200, 'in')).toBeCloseTo(0.5);
    expect(fadeAlphaAt(300, 100, 200, 'in')).toBeUndefined();
  });

  it('a zero delay starts the fade immediately', () => {
    expect(fadeAlphaAt(0, 0, 100, 'out')).toBe(1);
    expect(fadeAlphaAt(50, 0, 100, 'out')).toBeCloseTo(0.5);
    expect(fadeAlphaAt(100, 0, 100, 'out')).toBeUndefined();
  });

  it('is undefined (done) the instant elapsed time reaches delay + duration, not just past it', () => {
    expect(fadeAlphaAt(300, 100, 200, 'out')).toBeUndefined();
    expect(fadeAlphaAt(299.999, 100, 200, 'out')).toBeGreaterThan(0);
  });
});

// Issue: mobile army dispatch. `onPointerDown`/`onPointerUp` themselves need
// a mounted canvas/Pixi Application this test environment can't provide (see
// this file's own opening comment on why `terrainTitleFor`/`worldLayerOrder`
// are extracted pure functions instead) — the tap-vs-drag decision and the
// touch/mouse grab-radius split are pulled out the same way, so they're
// covered directly.
describe('isWaypointTap', () => {
  it('is a tap when the pin never left its hex and barely moved', () => {
    expect(isWaypointTap('1,2', '1,2', 0)).toBe(true);
    expect(isWaypointTap('1,2', '1,2', 3)).toBe(true); // under DRAG_CLICK_SLOP_PX
  });

  it('is not a tap once the pointer moved past the click-slop budget, even over the same hex', () => {
    expect(isWaypointTap('1,2', '1,2', 20)).toBe(false);
  });

  it('is not a tap once the pin has been dragged onto a different hex', () => {
    expect(isWaypointTap('1,2', '3,4', 0)).toBe(false);
    // A drag that ends back over the start hex still isn't a tap — it moved
    // (the pin was placed hex-by-hex via onWaypointMove along the way) even
    // though lastCoordKey and startCoordKey can coincidentally match again
    // once released past the slop budget.
    expect(isWaypointTap('1,2', '1,2', 50)).toBe(false);
  });
});

describe('waypointGrabRadiusPx', () => {
  it('gives a touch pointer a bigger grab radius than a mouse/pen one', () => {
    const touch = waypointGrabRadiusPx('touch');
    const mouse = waypointGrabRadiusPx('mouse');
    expect(touch).toBeGreaterThan(mouse);
  });

  it('falls back to the mouse radius for an unset pointerType (the hover-cursor hit-test call)', () => {
    expect(waypointGrabRadiusPx(undefined)).toBe(waypointGrabRadiusPx('mouse'));
  });
});

describe('loadProgressFraction', () => {
  it('computes a 0-1 fraction of pages loaded', () => {
    expect(loadProgressFraction(1, 4)).toBe(0.25);
    expect(loadProgressFraction(4, 4)).toBe(1);
  });

  it('is undefined when the category has no pages at all to report progress against', () => {
    expect(loadProgressFraction(0, 0)).toBeUndefined();
  });
});

// mount() itself needs a real canvas/Pixi Application this test environment
// can't provide — startTextureLoad is mount()'s texture-load orchestration
// (terrain+icons, then building art) extracted into a plain, injectable
// function precisely so its MapLoadState narration is checkable here, with
// fake loaders standing in for loadTerrainAtlas/loadMarkerIcons/
// loadBuildingAtlases.
describe('startTextureLoad', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  const FAKE_TEXTURES = {} as TileTextures;

  function fakeDeps(overrides: Partial<TextureLoadDeps> & Pick<TextureLoadDeps, 'mode'>): TextureLoadDeps {
    return {
      loadTerrain: async () => FAKE_TEXTURES,
      loadIcons: async () => null,
      buildingPageTotals: { level1: 0, buildings: 3 },
      loadBuildings: async () => FAKE_TEXTURES,
      merge: (base) => base,
      isDestroyed: () => false,
      getTextures: () => FAKE_TEXTURES,
      setTextures: () => {},
      setIcons: () => {},
      rebuildAll: () => {},
      redrawChangedArt: () => {},
      emit: () => {},
      ...overrides,
    };
  }

  it("emits 'terrain' -> 'buildings' -> 'ready' in settlement mode, with each phase's own progress", async () => {
    const states: MapLoadState[] = [];
    const terrainGate = deferred<TileTextures>();
    const buildingsGate = deferred<TileTextures>();
    const deps = fakeDeps({
      mode: 'settlement',
      loadTerrain: async (onProgress) => {
        onProgress(1, 2);
        onProgress(2, 2);
        return terrainGate.promise;
      },
      loadBuildings: async (onProgress) => {
        onProgress(1, 3);
        return buildingsGate.promise;
      },
      emit: (state) => states.push(state),
    });

    const { terrainReady, done } = startTextureLoad(deps);
    // Terrain's own load hasn't resolved yet — 'buildings' must not appear
    // before it does.
    expect(states).toEqual([
      { phase: 'terrain' },
      { phase: 'terrain', progress: 0.5, pages: { loaded: 1, total: 2 } },
      { phase: 'terrain', progress: 1, pages: { loaded: 2, total: 2 } },
    ]);

    terrainGate.resolve(FAKE_TEXTURES);
    await terrainReady;

    buildingsGate.resolve(FAKE_TEXTURES);
    await done;
    expect(states).toEqual([
      { phase: 'terrain' },
      { phase: 'terrain', progress: 0.5, pages: { loaded: 1, total: 2 } },
      { phase: 'terrain', progress: 1, pages: { loaded: 2, total: 2 } },
      { phase: 'buildings' },
      { phase: 'buildings', progress: 1 / 3, pages: { loaded: 1, total: 3 } },
      READY_LOAD_STATE,
    ]);
  });

  it('merges and draws the level-1 building art before the full building atlas, and still loads the rest if level 1 fails', async () => {
    const events: string[] = [];
    const LEVEL1 = { stage: 'level1' } as unknown as TileTextures;
    const FULL = { stage: 'full' } as unknown as TileTextures;
    let current: TileTextures = FAKE_TEXTURES;
    const run = (loadLevel1: () => Promise<TileTextures>) =>
      startTextureLoad(
        fakeDeps({
          mode: 'settlement',
          loadLevel1,
          loadBuildings: async () => {
            events.push('load full');
            return FULL;
          },
          getTextures: () => current,
          merge: (_base, added) => {
            events.push(`merge ${(added as unknown as { stage: string }).stage}`);
            return added;
          },
          setTextures: (t) => {
            current = t;
          },
          rebuildAll: () => events.push('rebuild'),
        }),
      ).done;

    await run(async () => {
      events.push('load level1');
      return LEVEL1;
    });
    expect(events).toEqual(['load level1', 'merge level1', 'rebuild', 'load full', 'merge full', 'rebuild']);

    events.length = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await run(async () => {
      throw new Error('level-1 pages missing');
    });
    expect(events).toEqual(['load full', 'merge full', 'rebuild']);
    warn.mockRestore();
  });

  it("reports the 'buildings' phase as level-1 then static pages with one constant total and a non-decreasing count", async () => {
    const states: MapLoadState[] = [];
    const deps = fakeDeps({
      mode: 'settlement',
      buildingPageTotals: { level1: 2, buildings: 3 },
      loadLevel1: async (onProgress) => {
        onProgress(1, 2);
        onProgress(2, 2);
        return FAKE_TEXTURES;
      },
      loadBuildings: async (onProgress) => {
        onProgress(1, 3);
        onProgress(2, 3);
        onProgress(3, 3);
        return FAKE_TEXTURES;
      },
      emit: (state) => states.push(state),
    });
    await startTextureLoad(deps).done;

    const pages = states.filter((s) => s.phase === 'buildings' && s.pages).map((s) => s.pages!);
    expect(pages).toEqual([1, 2, 3, 4, 5].map((loaded) => ({ loaded, total: 5 })));
    const progress = states.filter((s) => s.phase === 'buildings' && s.pages).map((s) => s.progress);
    expect(progress).toEqual([1 / 5, 2 / 5, 3 / 5, 4 / 5, 1]);
  });

  it("counts level 1 as done when it failed or had no pages, so static continues from the level-1 total", async () => {
    const states: MapLoadState[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await startTextureLoad(
      fakeDeps({
        mode: 'settlement',
        buildingPageTotals: { level1: 2, buildings: 3 },
        loadLevel1: async () => {
          throw new Error('missing');
        },
        loadBuildings: async (onProgress) => {
          onProgress(1, 3);
          return FAKE_TEXTURES;
        },
        emit: (state) => states.push(state),
      }),
    ).done;
    warn.mockRestore();
    expect(states.filter((s) => s.pages).map((s) => s.pages)).toEqual([{ loaded: 3, total: 5 }]);
  });

  it('goes straight to ready in world mode, even though the same terrain/building loads still run in the background', async () => {
    const states: MapLoadState[] = [];
    let terrainCalled = false;
    let buildingsCalled = false;
    const deps = fakeDeps({
      mode: 'world',
      loadTerrain: async (onProgress) => {
        terrainCalled = true;
        onProgress(1, 1); // world mode must never narrate this as a state.
        return FAKE_TEXTURES;
      },
      loadBuildings: async () => {
        buildingsCalled = true;
        return FAKE_TEXTURES;
      },
      emit: (state) => states.push(state),
    });

    const { terrainReady, done } = startTextureLoad(deps);
    // Emitted synchronously, before either load has even resolved.
    expect(states).toEqual([READY_LOAD_STATE]);

    await terrainReady;
    await done;
    expect(states).toEqual([READY_LOAD_STATE]); // still just the one emission
    expect(terrainCalled).toBe(true);
    expect(buildingsCalled).toBe(true);
  });

  it('still reaches ready when the building-art load fails — best-effort, the map stays usable terrain-only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const states: MapLoadState[] = [];
    const deps = fakeDeps({
      mode: 'settlement',
      loadBuildings: async () => {
        throw new Error('buildings atlas boom');
      },
      emit: (state) => states.push(state),
    });

    const { done } = startTextureLoad(deps);
    await done;
    expect(states.at(-1)).toEqual(READY_LOAD_STATE);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('hands each building partial to redrawChangedArt and rebuilds everything only for the final result', async () => {
    const terrain = { id: 'terrain' } as unknown as TileTextures;
    const p1 = { id: 'p1' } as unknown as TileTextures;
    const p2 = { id: 'p2' } as unknown as TileTextures;
    const final = { id: 'final' } as unknown as TileTextures;
    let current: TileTextures = terrain;
    const log: string[] = [];
    const deps = fakeDeps({
      mode: 'settlement',
      loadTerrain: async () => terrain,
      loadBuildings: async (_onProgress, onPartial) => {
        onPartial(p1);
        await Promise.resolve();
        onPartial(p2);
        return final;
      },
      merge: (base, next) => ({ ...base, merged: [...((base as { merged?: string[] }).merged ?? []), (next as unknown as { id: string }).id] }) as unknown as TileTextures,
      getTextures: () => current,
      setTextures: (t) => {
        current = t;
        log.push(`set:${((t as { merged?: string[] }).merged ?? []).join('+')}`);
      },
      rebuildAll: () => log.push('rebuild'),
      redrawChangedArt: () => log.push('redraw'),
    });

    const { done } = startTextureLoad(deps);
    await done;
    expect(log).toEqual([
      'set:',
      'set:p1',
      'redraw',
      'set:p1+p2',
      'redraw',
      'set:p1+p2+final',
      'rebuild',
    ]);
  });

  it('ignores building partials once the renderer is destroyed', async () => {
    let destroyed = false;
    const setTextures = vi.fn();
    const rebuildAll = vi.fn();
    const redrawChangedArt = vi.fn();
    const deps = fakeDeps({
      mode: 'settlement',
      loadBuildings: async (_onProgress, onPartial) => {
        destroyed = true;
        onPartial(FAKE_TEXTURES);
        return FAKE_TEXTURES;
      },
      isDestroyed: () => destroyed,
      setTextures,
      rebuildAll,
      redrawChangedArt,
    });

    const { done } = startTextureLoad(deps);
    await done;
    // Only the terrain assignment happened (it ran before the destroy).
    expect(setTextures).toHaveBeenCalledTimes(1);
    expect(rebuildAll).not.toHaveBeenCalled();
    expect(redrawChangedArt).not.toHaveBeenCalled();
  });

  it('propagates a terrain-load rejection through terrainReady, and never narrates buildings/ready', async () => {
    const states: MapLoadState[] = [];
    const deps = fakeDeps({
      mode: 'settlement',
      loadTerrain: async () => {
        throw new Error('terrain atlas boom');
      },
      emit: (state) => states.push(state),
    });

    const { terrainReady, done } = startTextureLoad(deps);
    await expect(terrainReady).rejects.toThrow('terrain atlas boom');
    await done; // never itself throws — the failure is only ever observed via terrainReady.
    expect(states).toEqual([{ phase: 'terrain' }]);
  });
});

describe('sameTerrainEntries', () => {
  type Entries = Parameters<typeof sameTerrainEntries>[0];
  const tex = (label: string) => ({ label }) as unknown as Texture;
  const clip = (id: string) => ({ id }) as unknown as TileAnimClip;
  const coord = { q: 0, r: 0 };
  const T1 = tex('a');
  const T2 = tex('b');
  const entries = (...items: [string, Entries extends ReadonlyMap<string, infer E> ? E : never][]): Entries => new Map(items);

  it('is true for the same art on the same hexes', () => {
    const anim = clip('x');
    const a = entries(['0,0', { texture: T1, coord, anim }], ['1,0', { texture: T2, coord }]);
    const b = entries(['0,0', { texture: T1, coord, anim }], ['1,0', { texture: T2, coord }]);
    expect(sameTerrainEntries(a, b)).toBe(true);
  });

  it('is false when a hex draws another texture', () => {
    expect(sameTerrainEntries(entries(['0,0', { texture: T1, coord }]), entries(['0,0', { texture: T2, coord }]))).toBe(false);
  });

  it('is false when a hex is added or missing', () => {
    const one = entries(['0,0', { texture: T1, coord }]);
    const two = entries(['0,0', { texture: T1, coord }], ['1,0', { texture: T1, coord }]);
    expect(sameTerrainEntries(one, two)).toBe(false);
    expect(sameTerrainEntries(two, one)).toBe(false);
    expect(sameTerrainEntries(one, entries(['1,0', { texture: T1, coord }]))).toBe(false);
  });

  it('is false when a hex draws another animation clip', () => {
    expect(
      sameTerrainEntries(entries(['0,0', { texture: T1, coord, anim: clip('x') }]), entries(['0,0', { texture: T1, coord, anim: clip('y') }])),
    ).toBe(false);
    expect(sameTerrainEntries(entries(['0,0', { texture: T1, coord, anim: clip('x') }]), entries(['0,0', { texture: T1, coord }]))).toBe(false);
  });

  it('compares the crop by value, and treats two missing crops as equal', () => {
    const crop = (nativeH: number) => ({ nativeY: 0, nativeH });
    expect(sameTerrainEntries(entries(['0,0', { texture: T1, coord, crop: crop(10) }]), entries(['0,0', { texture: T1, coord, crop: crop(10) }]))).toBe(true);
    expect(sameTerrainEntries(entries(['0,0', { texture: T1, coord, crop: crop(10) }]), entries(['0,0', { texture: T1, coord, crop: crop(12) }]))).toBe(false);
    expect(sameTerrainEntries(entries(['0,0', { texture: T1, coord }]), entries(['0,0', { texture: T1, coord }]))).toBe(true);
  });
});

describe('clientToCanvasPoint', () => {
  it('is a plain offset when the canvas is laid out 1:1', () => {
    const rect = { left: 100, top: 50, width: 800, height: 500 };
    expect(clientToCanvasPoint({ x: 300, y: 250 }, rect, { width: 800, height: 500 })).toEqual({ x: 200, y: 200 });
  });

  it('undoes a CSS zoom on an ancestor (docs pages on big monitors)', () => {
    // 800x500 layout px under `zoom: 1.2` -> rect and pointer in zoomed pixels.
    const rect = { left: 120, top: 60, width: 960, height: 600 };
    const p = clientToCanvasPoint({ x: 120 + 480, y: 60 + 300 }, rect, { width: 800, height: 500 });
    expect(p.x).toBeCloseTo(400);
    expect(p.y).toBeCloseTo(250);
  });

  it('falls back to 1:1 for a canvas with no layout size', () => {
    const rect = { left: 10, top: 10, width: 0, height: 0 };
    expect(clientToCanvasPoint({ x: 30, y: 40 }, rect, { width: 0, height: 0 })).toEqual({ x: 20, y: 30 });
  });
});

describe('waterMaskTerrainFor', () => {
  // A bog lake beside moss, both well inland. The lake is water to the game, but the water mask
  // must call it land: it is drawn by its own art, and the sea's shader (shore foam above all)
  // used to ring every lake in white on the inline bake path.
  const world = new StaticWorldModel([
    { q: 0, r: 0, terrain: 'lake' },
    { q: 1, r: 0, terrain: 'bog' },
  ]);

  it('counts a bog lake as land', () => {
    const terrain = waterMaskTerrainFor(world);
    expect(world.isLand(0, 0)).toBe(false);
    expect(terrain.isLand(0, 0)).toBe(true);
    expect(terrain.isLand(1, 0)).toBe(true);
  });

  it('still counts the sea as water', () => {
    expect(waterMaskTerrainFor(world).isLand(5, 5)).toBe(false);
  });

  it('answers noFoam for a river mouth only', () => {
    const rivers = new StaticWorldModel([
      { q: 0, r: 0, terrain: 'grass' },
      { q: 1, r: 0, terrain: 'grass' },
    ]);
    rivers.setRivers([
      { q: 0, r: 0, shape: 'mouth', inDirections: ['NE'], outDirection: null },
      { q: 1, r: 0, shape: 'straight', inDirections: ['NE'], outDirection: 'SW' },
    ]);
    const terrain = waterMaskTerrainFor(rivers);
    expect(terrain.noFoam!(0, 0)).toBe(true);
    expect(terrain.noFoam!(1, 0)).toBe(false);
    expect(terrain.noFoam!(5, 5)).toBe(false);
    // The worker is handed the same hexes as a list.
    expect(rivers.riverMouthHexKeys()).toHaveLength(1);
  });
});

describe('isIslandNearViewport', () => {
  const viewport = { width: 1000, height: 600 };

  it('keeps an island centred on screen', () => {
    expect(isIslandNearViewport({ x: 500, y: 300 }, viewport, 100)).toBe(true);
  });

  it('keeps an island whose centre is off screen but within its reach of the edge', () => {
    expect(isIslandNearViewport({ x: -90, y: 300 }, viewport, 100)).toBe(true);
    expect(isIslandNearViewport({ x: 500, y: 690 }, viewport, 100)).toBe(true);
  });

  it('culls an island further than its reach past any edge', () => {
    expect(isIslandNearViewport({ x: -101, y: 300 }, viewport, 100)).toBe(false);
    expect(isIslandNearViewport({ x: 1101, y: 300 }, viewport, 100)).toBe(false);
    expect(isIslandNearViewport({ x: 500, y: -101 }, viewport, 100)).toBe(false);
    expect(isIslandNearViewport({ x: 500, y: 701 }, viewport, 100)).toBe(false);
  });

  it('culls nothing before the viewport has a size', () => {
    expect(isIslandNearViewport({ x: 99999, y: 99999 }, { width: 0, height: 0 }, 100)).toBe(true);
  });
});

describe('confineCamera', () => {
  const bounds = { minX: -100, maxX: 100, minY: -50, maxY: 50 };

  it('keeps a camera that is inside the bounds and above the minimum zoom untouched', () => {
    expect(confineCamera({ x: 10, y: -20, zoom: 1.5 }, bounds, 0.5)).toEqual({ x: 10, y: -20, zoom: 1.5 });
  });

  it('pulls a centre outside the bounds back to the nearest edge, per axis', () => {
    expect(confineCamera({ x: 900, y: 0, zoom: 1 }, bounds, 0.5)).toEqual({ x: 100, y: 0, zoom: 1 });
    expect(confineCamera({ x: -900, y: 400, zoom: 1 }, bounds, 0.5)).toEqual({ x: -100, y: 50, zoom: 1 });
  });

  it('raises a zoom below the minimum and keeps one above it', () => {
    expect(confineCamera({ x: 0, y: 0, zoom: 0.1 }, bounds, 0.5).zoom).toBe(0.5);
    expect(confineCamera({ x: 0, y: 0, zoom: 3 }, bounds, 0.5).zoom).toBe(3);
  });

  it('does not mutate the input camera', () => {
    const camera = { x: 900, y: 900, zoom: 0.1 };
    confineCamera(camera, bounds, 0.5);
    expect(camera).toEqual({ x: 900, y: 900, zoom: 0.1 });
  });
});

describe('worldConfineFrame', () => {
  const viewport = { width: 800, height: 600 };

  it('starts on the middle of the disc, zoomed so the whole disc fits the viewport', () => {
    const { camera, limits } = worldConfineFrame({ q: 5, r: -3 }, 20, viewport);
    expect(camera.zoom).toBe(limits.minZoom);
    expect(camera.x).toBeCloseTo((limits.bounds.minX + limits.bounds.maxX) / 2);
    expect(camera.y).toBeCloseTo((limits.bounds.minY + limits.bounds.maxY) / 2);
    // fitted: the disc's extent at that zoom fills (but does not overflow) one axis of the viewport
    const w = (limits.bounds.maxX - limits.bounds.minX) * camera.zoom;
    const h = (limits.bounds.maxY - limits.bounds.minY) * camera.zoom;
    expect(w).toBeLessThanOrEqual(viewport.width);
    expect(h).toBeLessThanOrEqual(viewport.height);
  });

  it('a bigger disc fits at a smaller zoom, and the same disc fits larger on a bigger viewport', () => {
    const small = worldConfineFrame({ q: 0, r: 0 }, 10, viewport).limits.minZoom;
    const big = worldConfineFrame({ q: 0, r: 0 }, 40, viewport).limits.minZoom;
    expect(big).toBeLessThan(small);
    expect(worldConfineFrame({ q: 0, r: 0 }, 40, { width: 1600, height: 1200 }).limits.minZoom).toBeGreaterThan(big);
  });

  it('its limits confine a far-away camera back onto the disc and floor the zoom', () => {
    const { limits } = worldConfineFrame({ q: 0, r: 0 }, 20, viewport);
    const far = confineCamera({ x: 1e6, y: -1e6, zoom: 0.0001 }, limits.bounds, limits.minZoom);
    expect(far).toEqual({ x: limits.bounds.maxX, y: limits.bounds.minY, zoom: limits.minZoom });
  });
});

describe('wheelPassesToPage', () => {
  const base = { allowPageScroll: true, engaged: false, modifier: false, lockCamera: false };

  it('scrolls the page on a plain wheel until the user has pressed on the map', () => {
    expect(wheelPassesToPage(base)).toBe(true);
    expect(wheelPassesToPage({ ...base, engaged: true })).toBe(false);
  });

  it('zooms on ctrl/meta + wheel at any time', () => {
    expect(wheelPassesToPage({ ...base, modifier: true })).toBe(false);
  });

  it('always scrolls the page when the camera is locked, engaged or not', () => {
    expect(wheelPassesToPage({ ...base, lockCamera: true, engaged: true })).toBe(true);
    expect(wheelPassesToPage({ ...base, lockCamera: true, modifier: true })).toBe(true);
  });

  it('never passes on a host that did not opt into page scroll', () => {
    expect(wheelPassesToPage({ ...base, allowPageScroll: false })).toBe(false);
    expect(wheelPassesToPage({ ...base, allowPageScroll: false, lockCamera: true })).toBe(false);
  });
});

describe('gestureZoomFactor', () => {
  it("zooms by the change in a Safari pinch's cumulative scale since the previous event", () => {
    expect(gestureZoomFactor(1, 1.2)).toBeCloseTo(1.2);
    expect(gestureZoomFactor(1.2, 1.44)).toBeCloseTo(1.2);
    expect(gestureZoomFactor(2, 1)).toBeCloseTo(0.5);
  });

  it('does not zoom on a non-positive or non-finite scale', () => {
    expect(gestureZoomFactor(1, 0)).toBe(1);
    expect(gestureZoomFactor(0, 1.5)).toBe(1);
    expect(gestureZoomFactor(1, Number.NaN)).toBe(1);
    expect(gestureZoomFactor(Number.POSITIVE_INFINITY, 1)).toBe(1);
  });
});

describe('wheelZoomFactor', () => {
  it('zooms a trackpad pinch (ctrl + small deltas) 10x faster than a two-finger scroll of the same delta', () => {
    const pinch = Math.log(wheelZoomFactor({ deltaY: -4, ctrlKey: true }));
    const scroll = Math.log(wheelZoomFactor({ deltaY: -4, ctrlKey: false }));
    expect(pinch).toBeCloseTo(scroll * 10);
    expect(wheelZoomFactor({ deltaY: -4, ctrlKey: true })).toBeGreaterThan(1);
    expect(wheelZoomFactor({ deltaY: 4, ctrlKey: true })).toBeLessThan(1);
  });

  it('follows a pinch 1:1 below the cap and caps one event at a zoom-button step (1.25x)', () => {
    expect(wheelZoomFactor({ deltaY: -10, ctrlKey: true })).toBeCloseTo(Math.exp(0.1));
    expect(wheelZoomFactor({ deltaY: -100, ctrlKey: true })).toBeCloseTo(1.25);
    expect(wheelZoomFactor({ deltaY: 100, ctrlKey: true })).toBeCloseTo(1 / 1.25);
    expect(wheelZoomFactor({ deltaY: -500, ctrlKey: true })).toBeCloseTo(1.25);
  });

  it('does not zoom on a zero delta', () => {
    expect(wheelZoomFactor({ deltaY: 0, ctrlKey: true })).toBe(1);
    expect(wheelZoomFactor({ deltaY: 0, ctrlKey: false })).toBe(1);
  });

  it('leaves the plain wheel rate unchanged', () => {
    expect(wheelZoomFactor({ deltaY: 100, ctrlKey: false })).toBeCloseTo(Math.exp(-0.1));
  });
});

describe('world-map wasted lands', () => {
  it('fills a revealed wasted hex from the wasted palette, not the green island colours', () => {
    for (const terrain of ['grass', 'forest', 'sand', 'mountain'] as const) {
      expect(worldHexFill(terrain, true)).not.toBe(worldHexFill(terrain, false));
    }
  });

  it('keeps the four wasted terrains apart from each other', () => {
    const fills = (['grass', 'forest', 'sand', 'mountain'] as const).map((t) => worldHexFill(t, true));
    expect(new Set(fills).size).toBe(4);
  });

  it('draws a lava stream in another colour than a river', () => {
    expect(worldRiverColor({ wasted: true })).not.toBe(worldRiverColor({ wasted: false }));
    expect(worldRiverColor({})).toBe(worldRiverColor({ wasted: false }));
  });
});

describe('world-map giants', () => {
  it('outlines the volcano and the runestone giants in their own colours', () => {
    expect(worldGiantOutline('giantvolcano')).toBeDefined();
    expect(worldGiantOutline('giantshrine')).toBeDefined();
    expect(worldGiantOutline('giantutgard')).toBeDefined();
    expect(worldGiantOutline('giantvolcano')).not.toBe(worldGiantOutline('giantshrine'));
  });

  it('draws no outline around the giant mountain, which has no function of its own', () => {
    expect(worldGiantOutline('giantmountain')).toBeUndefined();
  });
});

describe('worldCampMarkers', () => {
  const strong = { q: 1, r: 2, strong: true, removed: false };
  const weak = { q: 3, r: 4, strong: false, removed: false };

  it('draws nothing for a player who is not premium', () => {
    expect(worldCampMarkers([strong, weak], false)).toEqual([]);
  });

  it('skips a removed camp', () => {
    expect(worldCampMarkers([{ ...strong, removed: true }, weak], true).map((m) => [m.q, m.r])).toEqual([[3, 4]]);
  });

  it('colours a strong camp red and a weak one neutral', () => {
    const [strongMarker, weakMarker] = worldCampMarkers([strong, weak], true);
    expect(strongMarker).toEqual({ q: 1, r: 2, color: 0xe2705f });
    expect(weakMarker).toEqual({ q: 3, r: 4, color: 0xe8e2d0 });
  });

  it('keeps the paw readable when zoomed far out and bounded when zoomed in', () => {
    expect(worldPawHalfSize(0.01)).toBeGreaterThanOrEqual(8);
    expect(worldPawHalfSize(100)).toBeLessThanOrEqual(14);
  });
});

describe('worldHorgrMarkers', () => {
  it('gives every hörgr the model knows one symbol on its own hex', () => {
    const markers = worldHorgrMarkers([
      { q: 5, r: -2 },
      { q: -7, r: 9 },
    ]);
    expect(markers.map((m) => [m.q, m.r])).toEqual([
      [5, -2],
      [-7, 9],
    ]);
  });

  it('draws nothing when no hörgr is known', () => {
    expect(worldHorgrMarkers([])).toEqual([]);
  });

  it('puts the aurora over a sleeping circle that has one and nowhere else', () => {
    const [plain, aurora, awake, empty] = worldHorgrMarkers([
      { q: 0, r: 0, state: 'sleeping', auroraAt: null },
      { q: 1, r: 0, state: 'sleeping', auroraAt: '2026-12-01T08:00:00Z' },
      { q: 2, r: 0, state: 'awake', auroraAt: '2026-12-01T08:00:00Z' },
      { q: 3, r: 0, state: 'empty', auroraAt: '2026-12-01T08:00:00Z' },
    ]);
    expect([plain.aurora, aurora.aurora, awake.aurora, empty.aurora]).toEqual([false, true, false, false]);
  });

  it('lights the stones of an awake circle', () => {
    const [asleep, awake] = worldHorgrMarkers([
      { q: 0, r: 0, state: 'sleeping' },
      { q: 1, r: 0, state: 'awake' },
    ]);
    expect([asleep.lit, awake.lit]).toEqual([false, true]);
    expect(awake.color).not.toBe(asleep.color);
  });
});

describe('foreign army markers', () => {
  const own: ArmyOverlayMarker = {
    id: 'own',
    position: { q: 0, r: 0 },
    selected: false,
    returning: false,
    isFleet: false,
    visionRadius: 2,
    movement: { path: [{ q: 0, r: 0 }], cumulativeHours: [0], edgeHours: [0], departedAtMs: 0, arrivesAtMs: 1 },
  };
  const foreign: ArmyOverlayMarker = { ...own, id: 'foreign', foreign: true, color: 0x4fd17a };

  it('draws a foreign army in its owner colour, never the gold/returning colours of our own', () => {
    expect(armyMarkerColor(foreign)).toBe(0x4fd17a);
    expect(armyMarkerColor({ ...foreign, returning: true })).toBe(0x4fd17a);
    expect(armyMarkerColor(own)).not.toBe(armyMarkerColor({ ...own, returning: true }));
  });

  it('reads as a rival when the foreign marker carries no colour', () => {
    expect(armyMarkerColor({ ...foreign, color: undefined })).toBe(0xe2705f);
  });

  it('lifts our fog only for our own marching armies, never for a foreign one', () => {
    expect(grantsArmyVision(own)).toBe(true);
    expect(grantsArmyVision({ ...own, movement: undefined })).toBe(false);
    expect(grantsArmyVision(foreign)).toBe(false);
  });

  it('lifts our fog live for a marching guildmate army that shares its vision, but not a standing one', () => {
    const mate = { ...foreign, sharesVision: true, visionRadius: 3 };
    expect(grantsArmyVision(mate)).toBe(true);
    expect(grantsArmyVision({ ...mate, movement: undefined })).toBe(false);
    expect(armyVisionEntryOf(mate, { x: 1, y: 2, hexes: [] })).toMatchObject({ radiusHexes: 3 });
  });

  it('gives every marching army a vision source with its own radius, taken from the army as the backend sent it', () => {
    const fleet = { ...own, id: 'fleet', isFleet: true, visionRadius: 16 };
    const catapults = { ...own, id: 'catapults', visionRadius: 1 };
    const point = { x: 10, y: 20, hexes: [{ q: 1, r: 2 }, { q: 2, r: 2 }] };

    expect(armyVisionEntryOf(fleet, point)).toEqual({ x: 10, y: 20, radiusHexes: 16, hexes: point.hexes });
    expect(armyVisionEntryOf(catapults, point)).toEqual({ x: 10, y: 20, radiusHexes: 1, hexes: point.hexes });
  });

  it('gives no vision source to an army that is not marching or is foreign', () => {
    const point = { x: 0, y: 0, hexes: [{ q: 0, r: 0 }] };

    expect(armyVisionEntryOf({ ...own, movement: undefined }, point)).toBeNull();
    expect(armyVisionEntryOf(foreign, point)).toBeNull();
  });
});

describe('armyMarkerAt', () => {
  const marker = (id: string, extra: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker => ({
    id, position: { q: 0, r: 0 }, selected: false, returning: false, isFleet: true, visionRadius: 1, ...extra,
  });
  const centre = (p: { x: number; y: number }) => p;
  const placed = [{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 110, y: 100 }];

  it('hits the nearest own marker when no picker is open', () => {
    expect(armyMarkerAt([marker('a'), marker('b')], placed, { x: 108, y: 100 }, centre)).toBe('b');
  });

  it('misses outside the tap radius', () => {
    expect(armyMarkerAt([marker('a')], placed, { x: 200, y: 200 }, centre)).toBeNull();
  });

  it('ignores foreign markers when no picker is open', () => {
    expect(armyMarkerAt([marker('a', { foreign: true })], placed, { x: 100, y: 100 }, centre)).toBeNull();
  });

  it('only hits pick markers while the send picker is open', () => {
    const armies = [marker('a'), marker('b', { pick: 'ineligible' })];
    expect(armyMarkerAt(armies, placed, { x: 100, y: 100 }, centre)).toBe('b');
  });
});

describe('armyMarkersAt', () => {
  const marker = (id: string, extra: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker => ({
    id, position: { q: 0, r: 0 }, selected: false, returning: false, isFleet: true, visionRadius: 1, ...extra,
  });
  const centre = (p: { x: number; y: number }) => p;
  const placed = [{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 110, y: 100 }, { id: 'far', x: 300, y: 300 }];

  it('lists every marker under the point, own and foreign, nearest first', () => {
    const armies = [marker('a'), marker('b', { foreign: true }), marker('far')];
    expect(armyMarkersAt(armies, placed, { x: 107, y: 100 }, centre)).toEqual(['b', 'a']);
  });

  it('puts the marker drawn later on top when two are equally near', () => {
    const armies = [marker('a'), marker('b')];
    expect(armyMarkersAt(armies, placed, { x: 105, y: 100 }, centre)).toEqual(['b', 'a']);
  });

  it('is empty away from every marker', () => {
    expect(armyMarkersAt([marker('a')], placed, { x: 200, y: 200 }, centre)).toEqual([]);
  });

  it('with scope own leaves foreign markers out, and its first is what armyMarkerAt returns', () => {
    const armies = [marker('a'), marker('b', { foreign: true })];
    expect(armyMarkersAt(armies, placed, { x: 109, y: 100 }, centre, 'own')).toEqual(['a']);
    expect(armyMarkerAt(armies, placed, { x: 109, y: 100 }, centre)).toBe('a');
  });

  it('only lists pick markers while the send picker is open, foreign or not', () => {
    const armies = [marker('a'), marker('b', { pick: 'eligible' })];
    expect(armyMarkersAt(armies, placed, { x: 105, y: 100 }, centre)).toEqual(['b']);
  });
});

describe('armyTapSwallowed', () => {
  const marker = (id: string, extra: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker => ({
    id, position: { q: 0, r: 0 }, selected: false, returning: false, isFleet: true, visionRadius: 1, ...extra,
  });

  it('lets a marker tap reach the tile below when no send picker is open', () => {
    expect(armyTapSwallowed([marker('a'), marker('b')])).toBe(false);
  });

  it('keeps the tap on the marker while the send picker is open', () => {
    expect(armyTapSwallowed([marker('a'), marker('b', { pick: 'eligible' })])).toBe(true);
  });
});

describe('armyTapStopsHere', () => {
  const marker = (id: string, extra: Partial<ArmyOverlayMarker> = {}): ArmyOverlayMarker => ({
    id, position: { q: 0, r: 0 }, selected: false, returning: false, isFleet: true, visionRadius: 1, ...extra,
  });

  it('lets the tap reach the tile when the host did not handle it', () => {
    expect(armyTapStopsHere([marker('a')], undefined)).toBe(false);
    expect(armyTapStopsHere([marker('a')], false)).toBe(false);
  });

  it('stops the tap at the marker when the host handled it (a moving army: selection only, no ring menu)', () => {
    expect(armyTapStopsHere([marker('a')], true)).toBe(true);
  });

  it('stops the tap while the send picker is open', () => {
    expect(armyTapStopsHere([marker('a', { pick: 'eligible' })], false)).toBe(true);
  });
});

describe('terrain rebuild cadence', () => {
  it('draws far enough past the viewport that no hex whose art reaches into view is undrawn before the next rebuild', () => {
    // A hex is drawn when its grid position is in the visible rect, and its art reaches MAX_ART_OVERHANG past that position; the
    // camera can move REBUILD_MOVE_THRESHOLD before the rect is recomputed.
    expect(VISIBLE_RECT_MARGIN - REBUILD_MOVE_THRESHOLD).toBeGreaterThanOrEqual(MAX_ART_OVERHANG.x);
    expect(VISIBLE_RECT_MARGIN - REBUILD_MOVE_THRESHOLD).toBeGreaterThanOrEqual(MAX_ART_OVERHANG.y);
  });

  // The vendored atlas manifests (a gitignored submodule: absent where it was not checked out, then the check is skipped).
  const manifests = import.meta.glob('../../../vendor/bg_assets_hextile/atlas/*.json', { eager: true, import: 'default' }) as Record<
    string,
    { frames?: Record<string, { sourceSize?: { h: number } }> }
  >;
  const vendored = Object.keys(manifests).length > 0;

  it.skipIf(!vendored)('the vendored giant parts are no taller than the overhang the margins allow for', () => {
    const heights = Object.values(manifests).flatMap((m) =>
      Object.entries(m.frames ?? {})
        .filter(([name]) => /^giant[a-z]+_.*_part/.test(name))
        .map(([, frame]) => frame.sourceSize?.h ?? 0),
    );
    expect(heights.length).toBeGreaterThan(0);
    expect(Math.max(...heights)).toBeLessThanOrEqual(GIANT_MAX_NATIVE_H);
  });
});

describe('army overlay static rebuild decision', () => {
  const overlay = (): ArmyOverlayData => ({
    armies: [],
    route: [{ q: 0, r: 0 }, { q: 1, r: 0 }],
    draftWaypoints: [{ q: 2, r: 1 }],
    targets: [{ kind: 'attack', coord: { q: 3, r: 3 } }],
  });
  const view = (patch: Partial<ArmyStaticView> = {}): ArmyStaticView => ({
    zoom: 0.5,
    splitLeg: -1,
    draggedIndex: null,
    iconsReady: true,
    ...patch,
  });
  const warm = () => {
    const cache = new ArmyStaticCache();
    expect(cache.needsRebuild(overlay(), view())).toBe(true);
    return cache;
  };

  it('rebuilds the first time, then not while nothing changed (also for an equal copy of the overlay)', () => {
    const cache = new ArmyStaticCache();
    expect(cache.needsRebuild(overlay(), view())).toBe(true);
    expect(cache.needsRebuild(overlay(), view())).toBe(false);
    expect(cache.needsRebuild(overlay(), view())).toBe(false);
  });

  it('rebuilds again after a reset', () => {
    const cache = warm();
    cache.reset();
    expect(cache.needsRebuild(overlay(), view())).toBe(true);
  });

  it('rebuilds on a zoom change', () => {
    const cache = warm();
    expect(cache.needsRebuild(overlay(), view({ zoom: 0.6 }))).toBe(true);
    expect(cache.needsRebuild(overlay(), view({ zoom: 0.6 }))).toBe(false);
  });

  it('rebuilds when the selected army moves on to another route leg', () => {
    const cache = warm();
    expect(cache.needsRebuild(overlay(), view({ splitLeg: 0 }))).toBe(true);
    expect(cache.needsRebuild(overlay(), view({ splitLeg: 0 }))).toBe(false);
    expect(cache.needsRebuild(overlay(), view({ splitLeg: 1 }))).toBe(true);
  });

  it('rebuilds when a pin starts and stops being dragged', () => {
    const cache = warm();
    expect(cache.needsRebuild(overlay(), view({ draggedIndex: 0 }))).toBe(true);
    expect(cache.needsRebuild(overlay(), view({ draggedIndex: 0 }))).toBe(false);
    expect(cache.needsRebuild(overlay(), view({ draggedIndex: null }))).toBe(true);
  });

  it('rebuilds once the icons have loaded', () => {
    const cache = new ArmyStaticCache();
    expect(cache.needsRebuild(overlay(), view({ iconsReady: false }))).toBe(true);
    expect(cache.needsRebuild(overlay(), view({ iconsReady: false }))).toBe(false);
    expect(cache.needsRebuild(overlay(), view({ iconsReady: true }))).toBe(true);
  });

  it('notices a pin moved in place inside the same arrays (a dragged waypoint)', () => {
    const cache = warm();
    const o = overlay();
    o.draftWaypoints[0] = { q: 2, r: 2 };
    expect(cache.needsRebuild(o, view())).toBe(true);
  });

  it('notices a changed route, a different number of pins and a target that changed kind', () => {
    const route = overlay();
    route.route[1] = { q: 1, r: 1 };
    expect(warm().needsRebuild(route, view())).toBe(true);
    const pins = overlay();
    pins.draftWaypoints.push({ q: 4, r: 4 });
    expect(warm().needsRebuild(pins, view())).toBe(true);
    const target = overlay();
    target.targets = [{ kind: 'support', coord: { q: 3, r: 3 } }];
    expect(warm().needsRebuild(target, view())).toBe(true);
    const noTargets = overlay();
    noTargets.targets = undefined;
    expect(warm().needsRebuild(noTargets, view())).toBe(true);
  });
});

describe('IdleKeyedPool (the keyed label pool)', () => {
  const frame = (pool: IdleKeyedPool<{ id: number }>, keys: string[], created: { n: number }, hidden: number[], gone: number[]) => {
    pool.nextFrame();
    const items = keys.map((k) => pool.acquire(k, () => ({ id: created.n++ })));
    pool.sweep(
      (i) => hidden.push(i.id),
      (i) => gone.push(i.id),
    );
    return items;
  };

  it('hands out the same object for the same key, however the visible set changes around it', () => {
    const pool = new IdleKeyedPool<{ id: number }>(600);
    const created = { n: 0 };
    const [a1, b1] = frame(pool, ['a', 'b'], created, [], []);
    const [b2] = frame(pool, ['b'], created, [], []);
    const [a3, b3] = frame(pool, ['a', 'b'], created, [], []);
    expect(b2).toBe(b1);
    expect(a3).toBe(a1);
    expect(b3).toBe(b1);
    expect(created.n).toBe(2);
  });

  it('hides what was not acquired this frame and destroys it only after more than the idle frames', () => {
    const idle = 5;
    const pool = new IdleKeyedPool<{ id: number }>(idle);
    const created = { n: 0 };
    const hidden: number[] = [];
    const gone: number[] = [];
    frame(pool, ['a', 'b'], created, hidden, gone);
    for (let i = 0; i < idle; i++) frame(pool, ['b'], created, hidden, gone);
    // 'a' has now been idle for exactly `idle` frames: hidden every frame, not yet destroyed.
    expect(hidden.filter((id) => id === 0)).toHaveLength(idle);
    expect(gone).toEqual([]);
    expect(pool.size).toBe(2);
    frame(pool, ['b'], created, hidden, gone);
    expect(gone).toEqual([0]);
    expect(pool.size).toBe(1);
    // Coming back after destruction makes a new object.
    const [again] = frame(pool, ['a'], created, hidden, gone);
    expect(again.id).toBe(2);
  });
});

describe('cartWorldPoint', () => {
  const cart = (patch: Partial<CartShipment> = {}): CartShipment => ({
    id: 'c',
    fromQ: 0,
    fromR: 0,
    toQ: 3,
    toR: 0,
    departedAt: 1000,
    etaAt: 2000,
    cargoResource: 'wood',
    cargoAmount: 1,
    ...patch,
  });
  const centre = (q: number, r: number) => {
    const g = isoGridPosition({ q, r }, TILE_W, TILE_H);
    return { x: g.x + TILE_W / 2, y: g.y + TILE_H / 2 };
  };

  it('stands on the centre of its from-hex at departure, where the fog check finds that hex', () => {
    const { world } = cartWorldPoint(cart({ fromQ: 2, fromR: 1, toQ: 5, toR: 1 }), 1000);
    expect(world).toEqual(centre(2, 1));
    expect(isoPixelToAxial(world, TILE_W, TILE_H)).toEqual({ q: 2, r: 1 });
  });

  it('ends on the centre of its to-hex and is halfway between the centres at the half time', () => {
    const c = cart();
    expect(cartWorldPoint(c, 2000).world).toEqual(centre(3, 0));
    const mid = cartWorldPoint(c, 1500).world;
    expect(mid.x).toBeCloseTo((centre(0, 0).x + centre(3, 0).x) / 2);
    expect(mid.y).toBeCloseTo((centre(0, 0).y + centre(3, 0).y) / 2);
  });

  it('heads the way it travels', () => {
    expect(cartWorldPoint(cart({ fromQ: 3, toQ: 0 }), 1500).heading.x).toBeLessThan(0);
    expect(cartWorldPoint(cart(), 1500).heading.x).toBeGreaterThan(0);
  });
});

describe('island name labels', () => {
  it('hang centred under the island bottom with 10 world units of clearance', () => {
    expect(islandLabelAnchor({ x: 100, y: 40 }, 500)).toEqual({ x: 100 + TILE_W / 2, y: 510 });
  });

  it('are hidden when the hex under the label is unexplored although the island centre is explored', () => {
    const grid = isoGridPosition({ q: 3, r: -2 }, TILE_W, TILE_H);
    const anchor = islandLabelAnchor(grid, grid.y + TILE_H + 4 * TILE_H);
    const under = isoPixelToAxial(anchor, TILE_W, TILE_H);
    const centreExplored = (q: number, r: number) => q === 3 && r === -2;
    expect(centreExplored(3, -2)).toBe(true);
    expect(islandLabelHidden(anchor, true, centreExplored)).toBe(true);
    expect(islandLabelHidden(anchor, true, (q, r) => q === under.q && r === under.r)).toBe(false);
  });

  it('never hide without fog', () => {
    expect(islandLabelHidden({ x: 0, y: 0 }, false, () => false)).toBe(false);
  });
});

describe('realmWashAlpha', () => {
  it('is the same strong value at every zoom on the world map', () => {
    for (const zoom of [0.05, 0.3, 0.85, 1.7, 4]) expect(realmWashAlpha('world', zoom)).toBeCloseTo(0.32);
  });

  it('holds 22% in the settlement view up to the default zoom, then fades to 12% at twice that zoom', () => {
    expect(realmWashAlpha('settlement', 0.3)).toBeCloseTo(0.22);
    expect(realmWashAlpha('settlement', 0.85)).toBeCloseTo(0.22);
    expect(realmWashAlpha('settlement', 1.275)).toBeCloseTo(0.17);
    expect(realmWashAlpha('settlement', 1.7)).toBeCloseTo(0.12);
    expect(realmWashAlpha('settlement', 3)).toBeCloseTo(0.12);
  });
});

describe('wall ghosts of a painted line', () => {
  // A line of three hexes running E (neighbors() direction 0), nothing built around it.
  const line: AxialCoord[] = [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }];
  const noneBuilt = [false, false, false, false, false, false];
  const ghostsOf = (fits: boolean[]) => line.map((coord, i) => ({ coord, type: 'palisade', fits: fits[i]! }));
  const artAt = (c: AxialCoord, lineWalls: ReadonlySet<string>, built = noneBuilt) =>
    palisadeArtFor({ wallNeighbours: ghostWallNeighbourFlags(c, built, lineWalls), coastalWater: false, gate: false });

  it('turns each ghost to the line: the middle hex is a straight, the two ends face each other', () => {
    const walls = fittingWallGhostKeys(ghostsOf([true, true, true]));

    const middle = artAt(line[1]!, walls);
    expect(middle.key).toBe('palisadestraight');
    expect(middle).toEqual(palisadeArtFor({ wallNeighbours: [true, false, false, true, false, false], coastalWater: false, gate: false }));
    // Each end opens towards the middle hex, not the art's default facing.
    expect(artAt(line[0]!, walls)).toEqual(palisadeArtFor({ wallNeighbours: [true, false, false, false, false, false], coastalWater: false, gate: false }));
    expect(artAt(line[2]!, walls)).toEqual(palisadeArtFor({ wallNeighbours: [false, false, false, true, false, false], coastalWater: false, gate: false }));
    expect(artAt(line[0]!, walls)).not.toEqual(artAt(line[2]!, walls));
  });

  it('joins a ghost to a wall that is already built next to it', () => {
    const built = neighbors(line[0]!).map((n) => coordKey(n) === coordKey({ q: -1, r: 0 }));

    expect(artAt(line[0]!, fittingWallGhostKeys(ghostsOf([true, true, true])), built).key).toBe('palisadestraight');
  });

  it('does not join a red ghost: it is left out of the order, so its neighbours end there', () => {
    const walls = fittingWallGhostKeys(ghostsOf([true, false, true]));

    expect(walls.has(coordKey(line[1]!))).toBe(false);
    expect(artAt(line[0]!, walls).key).toBe('palisadeend');
    expect(artAt(line[2]!, walls).key).toBe('palisadeend');
    // The red ghost itself still shows the piece its fitting neighbours give it.
    expect(artAt(line[1]!, walls).key).toBe('palisadestraight');
  });

  it('counts only wall ghosts', () => {
    expect(fittingWallGhostKeys([{ coord: line[0]!, type: 'farm', fits: true }]).size).toBe(0);
  });
});

describe('previewRefitNeeded', () => {
  const locked = { previewing: true, lockCamera: true, confineCamera: false, cameraTouched: false };

  it('refits a locked preview when the plot, radius, bias or inset change', () => {
    expect(previewRefitNeeded({ previewCenter: { q: 1, r: 1 } }, locked)).toBe(true);
    expect(previewRefitNeeded({ previewRadius: 3 }, locked)).toBe(true);
    expect(previewRefitNeeded({ screenBiasX: 0.1 }, locked)).toBe(true);
    expect(previewRefitNeeded({ screenInsetBottomPx: 100 }, locked)).toBe(true);
  });

  it('ignores patches that do not change the fit', () => {
    expect(previewRefitNeeded({ highlightCoords: [] }, locked)).toBe(false);
  });

  it('leaves a confined preview alone once the player moved the camera', () => {
    const confined = { previewing: true, lockCamera: false, confineCamera: true, cameraTouched: false };
    expect(previewRefitNeeded({ previewCenter: { q: 1, r: 1 } }, confined)).toBe(true);
    expect(previewRefitNeeded({ previewCenter: { q: 1, r: 1 } }, { ...confined, cameraTouched: true })).toBe(false);
  });

  it('does nothing once a settlement exists or the camera is free', () => {
    expect(previewRefitNeeded({ previewCenter: { q: 1, r: 1 } }, { ...locked, previewing: false })).toBe(false);
    expect(previewRefitNeeded({ previewCenter: { q: 1, r: 1 } }, { ...locked, lockCamera: false })).toBe(false);
  });
});
