// The performance-critical piece. A plain class (no Vue, no reactivity)
// wrapping a single PixiJS (WebGL) canvas.
//
// Why this shape, vs. the legacy Angular renderer it replaces
// (legacy/frontend/map/src/components/{map,chunk,tile}): that version gave
// every tile its own Angular component backed by an SVG element, so panning
// across a few hundred hexes meant a few hundred live DOM nodes plus Angular
// change detection over all of them. Here:
//  - the map is one PixiJS scene graph with a *pool* of reused Sprites (one
//    or two per visible hex — see the base/top split below) plus a few
//    Graphics layers (borders, hover, fog) — Pixi batches sprites sharing a
//    texture into very few WebGL draw calls, and every one of our tile
//    textures is reused across the whole map;
//  - the camera transform is applied to a single container every frame
//    (cheap: one position/scale write), but the *set of hexes that exist*
//    is only recomputed when the camera has moved far enough to change it
//    (cameraMovedEnough) — panning doesn't re-walk the tile data every frame;
//  - hex data is generated on demand and cached in WorldModel, so memory is
//    bounded by hexes actually visited, not by total world size;
//  - Vue never sees per-tile data — it only reads a few primitive refs.
//
// World map and settlement view share this renderer and one isometric
// lattice (docs/design/zip-brainstorms.md's world-map mockup literally
// captions itself "Same hex lattice as the settlement view, flattened") —
// they differ only in default zoom, whether fog-of-war gates what's drawn,
// and whether open sea gets a tile sprite at all.
//
// Each hex draws as up to two stacked sprites, base (ground) and top
// (props/building) — see textures.ts — with the border and hover
// highlight layers sandwiched in between, so a realm border or a hover
// highlight sits on the ground and tucks under a tile's trees or building
// instead of slicing across their canopy. Fog-of-war dimming sits above
// everything, since a scouted-but-not-currently-visible hex needs to dim
// its whole tile, props included.
import { exploredShare, frameCameraFor } from './frameCamera';
import {
  markerFadeStep,
  badgeOccluded,
  type OcclusionCircle,
} from './markerOcclusion';
import { Application, Container, Graphics, GraphicsContext, Rectangle, Sprite, Text, Texture, UPDATE_PRIORITY, type Renderer } from 'pixi.js';
import type { AxialCoord } from '../hex/coords';
import { axialToOddQ, coordKey, hexesInRadius, neighbors, parseKey } from '../hex/coords';
import { hexUnionOutline, isoDepthKey, isoGridPosition, isoPixelToAxial, isoTopPoints } from '../hex/geometry';
import { routeDisplayPointsOnMap } from './routeLine';
import { areaOverlayFrame, type AreaOverlayFrame, type AreaOverlayPhase } from './areaOverlayMotion';
import {
  borderFractionNear,
  borderLoopFrom,
  dashPolyline,
  halfPolyline,
  labelPlacement,
  polylineUpTo,
  type LabelPlacement,
} from './areaOverlayGeometry';
import type { Camera } from './camera';
import { DIAL_FINISH_MS, DIAL_REJECT_MS, REJECT_SHAKE_MS, rejectShakeOffset, retainFinishingDials, rejectDialAt, flashBlockedAt, type BlockedMarker, type ConstructionDial } from './constructionDial';
import { screenToWorld, visibleWorldRect, worldToScreen } from './camera';
import { activeAssetPack, type AssetPack } from './assetPack';
import { animUnit, parseAnimUnit } from './atlas';
import { attachFramePacing } from './framePacing';
import { easeAlpha } from './alphaEase';
import { CoveredWarmup } from './coveredWarmup';
import { clippedStrokePieces } from './convexPolygon';
import { loweredHexOutline, pickVisibleHex, seaTopFaceDrop, type HexOutline } from './loweredHexOutline';
import { createWaterlineBorders, type BorderLinePiece } from './realmBorderWaterline';
import { addFadePolygon, addFadeSegment, RealmFadeLayer } from './realmFadeMesh';
import { PREVIEW_ISLAND_RADIUS, type WorldModel } from './WorldModel';
import { drawsAsSea, type CartShipment, type IslandLabel, type RiverTile, type Settlement, type Terrain, type Tile } from './types';
import { buildingStatsAt, type BuildingLevelStats } from './buildingEconomy';
import { lerpPoint, routeProgressAt } from '../units/armyProgress';
import { buildingName } from '../../i18n/catalogueNames';
import { i18n } from '../../i18n';
import { settlementBadgeSuffix } from './settlementBadge';
import { loadMarkerIcons, type MarkerIconName, type MarkerIcons } from './markerIcons';
import { armyFigures, figureCamera, partOffset, unitFrameName } from './unitFigures';
import { groupMeta, legBlend, type UnitFigureMeta } from './troopGrey';
import { TroopFigureLayer, loadUnitFigureAtlas, type TroopFigureDraw, type UnitFigureAtlas } from './troopFigureLayer';
import { FogField } from './fog/FogField';
import { FogMaskLayer, FOG_MIST_OPAQUE_AT_RAMP, armyFogClearReachHexes, type ArmyVisionSource } from './fog/FogMaskLayer';
import { FOG_DESATURATE_DEFAULTS, FogDesaturateFilter, fogFilterArea } from './fog/FogDesaturateFilter';
import type { FogCoverageLookup } from './fog/fogCoverage';
import { UNKNOWN_RAMP_MARGIN_HEXES } from './fog/fogRamp';
import { SeaBackdrop } from './seaBackdrop';
import { installScreenSizedTexturePool, setScreenTarget } from './screenSizedTexturePool';
import { CLIP_MOTION_STEP_MS, MotionClock, wholeSteps, ShaderStateWatch, SLOW_MOTION_STEP_MS, clearIfDrawn, sceneHasPendingChanges, shownOnStage } from './renderOnChange';
import { WaterLayer } from './water/WaterLayer';
import { LayerCache, cacheMargin, coveredWorldRect, viewportWorldRect } from './layerCache';
import { WaterDryLayer, entriesWorldBounds, maskEntries, type DryEntry } from './water/waterDryMask';
import { BogLakeLayer } from './water/BogLakeLayer';
import { LAKE_FRAME_RE } from './water/dryMaskCore';
import { RiverFlowLayer, type RiverFlowEntry } from './water/riverFlowLayer';
import { createRiverFlowEntrySource } from './water/riverFlowEntries';
import { waterDebugFlags, waterDebugTuning, waterPerfStats } from './water/waterDebug';
import { groundSquash, type TerrainLookup, type WaterMask } from './water/waterMask';
import { SnowDrifts } from './snowDrifts';
import { WaterMaskBaker } from './water/waterMaskBaker';
import { waterMaskCovers, waterMaskRegion, type WaterMaskRegion } from './water/waterMaskLayout';
import { fogMaskPlacement, type MaskBounds } from './fog/fogMaskLayout';
import { shownBorderOwner } from './realmBorders';
import { chunkRangeOfTexels, rangesEqual, type ChunkRange } from './fog/fogChunks';
import { bogCreekPathFor, riverPathFor, type RiverDrawing } from './riverPath';
import {
  TILE_ART_NATIVE_H,
  TILE_ART_NATIVE_W,
  TILE_ART_TOPFACE_Y_FRAC,
  baseTextureFor,
  campArtFor,
  drawnCampOf,
  endgameDrawTile,
  giantArtFamilyFor,
  giantArtKeyFor,
  giantTopAnimFor,
  giantOrientationFor,
  giantTopTextureFor,
  peakBaseTextureFor,
  peakTopTextureFor,
  loadPackAtlases,
  loadTerrainAtlas,
  mergeTileTextures,
  releaseAnimPagesNotFor,
  releaseStaticFamilies,
  removeFamiliesFromTextures,
  requestAnimUnits,
  requestPackAnimUnits,
  requestStaticFamilies,
  riverBuildingArtFor,
  palisadeArtFor,
  riverTexturesFor,
  staticFamilyFor,
  animUnitFor,
  topAnimFor,
  topAnimTextures,
  topTextureFor,
  unloadAnimAtlases,
  unloadPackAnimAtlases,
  type RiverArt,
  type TileAnimClip,
  type TileTextures,
} from './textures';
import { TILE_H, TILE_W } from './tileSize';
import { isWallBuilding } from './ringCatalogue';
import { GIANT_MAX_RISE_NATIVE, giantCrop, giantFootprintOutline, giantStageKey } from './giantTiles';
import type { GiantFamily } from './giantPlacement';
import type { PeakCoverage } from './peakPieces';
import { BOG_EDGE_COLORS, bogEdgeShapes, bogEdgesOf, isBogGround, type BogEdgeShape } from './bogEdge';
import { transitionForZoom, zoomTransitionTuning } from './zoomTransition';
import { PinchTracker } from './pinchGesture';
import { DOUBLE_TAP_MS, DOUBLE_TAP_ZOOM_MS, doubleTapZoomLog, isDoubleTap, type Tap } from './doubleTap';
import { LongPressTracker } from './longPress';
import { animationPreference } from '../perf/animationPreference';
import { prefersReducedMotion } from '../motion';
import { antialiasPreference } from '../perf/antialiasPreference';
import {
  actionScheduleFor,
  actionStart,
  advanceActionFrame,
  advanceClipFrame,
  clipTimingOf,
  phasedStart,
  sharedClockPlayback,
  swayPeriodOffset,
  type ActionSchedule,
} from './clipPlayback';
import { hash2 } from './worldGenerator';
import { armyOwnerColor, realmColor, RIVAL_REALM_COLOR } from './realmColours';
import { badgeScreenRect, MapLabelOverlay } from './mapLabelOverlay';

export type RenderMode = 'world' | 'settlement';

const GOLD = 0xffc55c;
/** The send picker (ArmyOverlayMarker.pick): how faded an army that cannot go is drawn, the radius of the ring round a marker and of its tap target. */
const PICK_FADED_ALPHA = 0.35;
const PICK_RING_RADIUS = 24;
/**
 * Fade on point (docs/design/ship-movement.md §4): how far the top of an occupied building or forest hex fades while its army is
 * pointed at or selected, so the figures it hides show, and the ease's time constant (ms) both ways.
 */
const TROOP_TOP_FADE_ALPHA = 0.35;
const TROOP_TOP_FADE_MS = 90;
const NO_TROOP_TOP_FADES: ReadonlySet<string> = new Set();
/** Time constant of the marker layer's fade under an open ring: the 0.25-per-frame ease it replaced, at 60 fps. */
const MARKER_FADE_MS = 58;
/** The furthest `frameHexes` zooms out, so the markers it frames stay tappable. */
const MIN_FRAME_ZOOM = 0.3;
// Distinct from OWN_REALM_COLOR / RIVAL_REALM_COLOR (see realmColours.ts) — trade
// carts belong to neither ownership axis, so they get their own color
// rather than borrowing one that would otherwise read as an owner cue.
const CART_COLOR = 0x8fd19e;
/** On-screen height of the world-mode trade cart marker (same scale as the ship/flag army markers). */
const CART_MARKER_SIZE = 36;
// Issue #159 part B: a neutral white wash for the range tint — it carries no
// colour meaning, so it never reads as GOLD (click-to-place highlight), an
// owner colour or CART.
const RANGE_TINT_COLOR = 0xffffff;
const RANGE_TINT_ALPHA = 0.16;
// The area overlay of the selected mill (its reach) or tower (its claim and sight) (`setAreaOverlay`), in world units like the hex outlines (they scale with the zoom).
const AREA_OVERLAY_NAVY = 0x101923;
/** The solid line of a tower's line of sight: light, no tint. */
const AREA_OVERLAY_LINE_COLOR = 0xeaf6ff;
const AREA_OVERLAY_LINE_WIDTH = 2;
const AREA_OVERLAY_TINT_ALPHA = 0.2;
const AREA_OVERLAY_BOOSTED_ALPHA = 0.34;
const AREA_OVERLAY_OUTLINE_WIDTH = 2;
const AREA_OVERLAY_BORDER_WIDTH = 3;
const AREA_OVERLAY_DASH_ON = 10;
const AREA_OVERLAY_DASH_OFF = 7;
/** The arrow ring's diameter as a share of the hex width, and how much the ground perspective squashes it vertically. */
const AREA_OVERLAY_ARROW_DIAMETER = 0.5;
const AREA_OVERLAY_GROUND_SQUASH = 0.58;
/** About 34 screen px at the default settlement zoom (`SETTLEMENT_DEFAULT_ZOOM`), still readable (about 22 px) zoomed out. */
const AREA_OVERLAY_FONT_SIZE = 40;
/** The block arrow in a 24 x 24 box centred on 0 (the ring's disc has radius 12 there). */
const AREA_OVERLAY_ARROW: readonly (readonly [number, number])[] = [
  [0, -7.5],
  [6.5, 0],
  [2.5, 0],
  [2.5, 7],
  [-2.5, 7],
  [-2.5, 0],
  [-6.5, 0],
];
const HOVER_FILL = 0xffffff;
const HOVER_STROKE = 0xffe9c2;

// zip 7: islands on the world map are "small hexes (no images (yet))" —
// unlike the settlement view, which renders full tile-art sprites, the
// world map draws flat coloured hex faces. The design doc's IslandMap
// terrain-tone table (prototypes/landing_pages/README.md) gives raw CSS
// values, but the rendered mockup (docs/design/img/worldmap.png) shows a
// visibly more muted palette on top of it — these are colour-picked
// straight from that screenshot so the app actually matches what's shown.
const WORLD_TERRAIN_FILL: Record<Terrain, number> = {
  sea: 0x215a7a, // unused (open sea has no tile at all in world mode)
  inlandlake: 0x215a7a, // unused: drawn as the sea background
  sand: 0x9c8a5c,
  grass: 0x4e7a3a,
  forest: 0x365e2f,
  mountain: 0x5f6b6d,
  bog: 0x5b6234, // the moss: duller and yellower than the grass, like the art
  lake: 0x27445e, // dark slate blue, the bog water's own colour
};

/**
 * A revealed wasted island's flat world-map colours, picked from its tile art's top faces
 * (`wasteland`, `deadforest`, `blacksand`, `mountaintile_jagged`): ash-brown ground, darker under the
 * dead trees, grey black sand, lighter jagged rock. Keyed by the hex's wire terrain, which stays
 * grass/forest/sand/mountain on a wasted island (see `Tile.wasted`).
 */
const WORLD_WASTED_FILL: Partial<Record<Terrain, number>> = {
  grass: 0x47403c,
  forest: 0x302c29,
  sand: 0x646772,
  mountain: 0x6b625a,
};

/**
 * The living lands' flat world-map colours in the asset packs that look different from the default (assetPack.ts), picked from their
 * tile art's top faces like the wasted ones. The wasted lands look the same in every pack.
 */
const WORLD_ASSET_PACK_FILL: Record<Exclude<AssetPack, 'default'>, Partial<Record<Terrain, number>>> = {
  snow: {
    sand: 0xc9c5b8,
    grass: 0xdde5ec,
    forest: 0xa3b2b0,
    mountain: 0x969fa6,
    bog: 0xb3b6a4,
  },
};

/** A world-map hex's flat fill: the wasted palette on a revealed wasted island, else the terrain's own in the asset pack in use. */
export function worldHexFill(terrain: Terrain, wasted: boolean, assetPack: AssetPack = 'default'): number {
  const packFill = assetPack === 'default' ? undefined : WORLD_ASSET_PACK_FILL[assetPack][terrain];
  return (wasted ? WORLD_WASTED_FILL[terrain] : undefined) ?? packFill ?? WORLD_TERRAIN_FILL[terrain];
}

// zip 7's own prototype (prototypes/worldmap/Viking Realm.dc.html, sea()
// method, "playful" style — the one shown in docs/design/img/worldmap.png)
// is the source of truth for the sea: short scattered wave squiggles, never
// touching land, each gently swelling in place rather than drifting.
// The prototype's own numbers (stepX/stepY 46/26, wave width 26, ...) are
// sized against its own hex, which is only WW=40px wide there. Our hex is
// TILE_W=168px wide, so every wave measurement below is scaled up by the
// same ratio (168/40 = 4.2) to read at the same size relative to the hex.
/** Texels per world unit of the baked wave squiggle: 4 keeps it crisp at the world map's top zoom (4); the texture is tiny. */
const WAVE_TEXTURE_RESOLUTION = 4;

const WORLD_PROTOTYPE_HEX_W = 40;
const WAVE_SCALE = 168 / WORLD_PROTOTYPE_HEX_W;
const WAVE_COLOR = 0xffffff;
const WAVE_ALPHA = 0.42;
const WAVE_STEP_X = 46 * WAVE_SCALE;
const WAVE_STEP_Y = 26 * WAVE_SCALE;
const WAVE_WIDTH = 26 * WAVE_SCALE;
const WAVE_STROKE = 2 * WAVE_SCALE;
const WAVE_JITTER_X = 16 * WAVE_SCALE;
const WAVE_JITTER_Y = 12 * WAVE_SCALE;
const WAVE_DENSITY = 0.62; // fraction of grid points that get a wave, per the prototype's `dens`
/**
 * How wide a wave's stroke has to land on screen, in device-independent
 * pixels, for the squiggles to be drawn at all.
 *
 * The wave field is sized in *world* units, so the number of strokes on screen
 * grows with the viewport's world area — i.e. with the square of how far out
 * the camera is zoomed — while each stroke gets thinner at exactly the same
 * rate. At the furthest world zoom that is 14,043 strokes re-recorded and
 * re-tessellated every frame (measured: 3.57ms of every frame, forever) to
 * draw lines about half a pixel wide. Half a pixel is not a wave; it is a
 * faint uniform haze over the sea, which is the one thing the squiggles are
 * not supposed to read as.
 *
 * So: below this they are not drawn. One device pixel, because that is the
 * width at which a stroke stops being a line and starts being a tint — this
 * is a statement about what is visible, not a budget.
 */
const WAVE_MIN_STROKE_PX = 1;
/**
 * The band above the cutoff the squiggles fade in over, as a multiple of it.
 *
 * A hard on/off at a single zoom would pop mid-gesture — a wheel zoom crosses
 * the threshold in one notch — and a whole sea texture appearing at once is
 * far more noticeable than the barely-visible strokes it is made of. Fading
 * over a band costs nothing extra: the viewport covers less world the further
 * in you are, so there are fewer strokes inside the band than below it.
 */
const WAVE_FADE_BAND = 1.5;

function hash01(x: number, y: number, salt: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(salt | 0, 2654435761);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) % 100000) / 100000;
}

// Debug-only switches for fog v2's shader (§2.8 of map-fog-v2.md — "shader-
// era equivalents", replacing v1's per-hex jitter/blob flags). Mutated
// directly (no setter) — see main.ts's window.__fogDebug, exposed only in
// demo mode. Flipping a flag takes effect on the *next* rebuild/frame, not
// retroactively.
export interface FogDebugFlags {
  /** Isolates the unexplored (white mist) tier — off hides whiteMistLayer entirely. */
  maskUnknown: boolean;
  /** Isolates the out-of-sight (dark) tier — off removes the desaturation filter (FogDesaturateFilter) entirely. */
  maskOutOfSight: boolean;
  /** The §2.4 UV warp on/off — direct successor to v1's distJitter, but now a continuous per-pixel wobble instead of a per-hex jitter. */
  warp: boolean;
  /** The wind-drift animation (uWind/uTime) driving the warp's motion — off freezes the warp pattern in place instead of animating it. */
  drift: boolean;
  /** Bypasses the warp entirely and renders the mask texture unmodified — useful for inspecting the raw fetched mask (chunk seams, once §3's chunking lands) without the shader's own distortion on top. */
  showRawMask: boolean;
  /** Dumps the mask channels right after §1c's army-vision reveal has been min()'d in, still bypassing warp/edge-noise/tier compositing — the complement to showRawMask (which returns before that reveal is applied), for inspecting what's actually driving fog once troop vision is accounted for. */
  showEffectiveMask: boolean;
  /** Turns off the realm-border wash + outer-edge glow/stroke drawn on every owned hex — survives unchanged from v1 (§4 doesn't touch what it gates, only when it redraws). */
  realmBorders: boolean;
  /** Terrain sprites stop being culled past FOG_TERRAIN_CULL_HEXES — always draw terrain art regardless of fog distance, to see what's under the mist. */
  terrainCull: boolean;
  /** Open-water wave squiggles stop being culled past FOG_TERRAIN_CULL_HEXES — off places and animates a wave on every open-water grid point in the viewport, including the ones under opaque mist. */
  waveCull: boolean;
  /** §1c's live, client-computed army vision reveal (armyVisionEntryOf/setArmyVisionSources below) — off stops feeding any army position into the shader between mask fetches, so fog only ever reflects the last backend-authoritative mask. Useful for telling a client-side interpolation/reveal bug apart from a backend mask bug. */
  armyVisionReveal: boolean;
  /** Skips the dark tier's filter pass, the white mist mesh and the field re-render while no hex in view (plus a margin) has any fog — compare with it off. */
  skipOutOfView: boolean;
}
/**
 * Fog knobs that are a *value* rather than an on/off — same debug-only
 * status as FogDebugFlags, kept separate so that interface stays all-boolean
 * (FogDebugPanel renders it as a checkbox per key, and its LABELS map is
 * typed off it).
 */
export interface FogDebugTuning {
  /**
   * Multiplier on the cloud field's wind speed (FogField's WIND). 1 is
   * the shipped rate; the panel offers a slider around it so a better one
   * can be found by eye, on a live map, instead of by rebuilding between
   * guesses. Not persisted — a reload is back to 1.
   */
  driftSpeed: number;
  /** FogDesaturateFilter: how much colour the dark tier removes, 0..1. */
  desaturate: number;
  /** FogDesaturateFilter: the same, on the world map (which keeps more colour so out-of-sight land stays readable), 0..1. */
  worldDesaturate: number;
  /** FogDesaturateFilter: how far bright tones (sand, foam, snow) are pulled toward mid grey, 0..1. */
  brightPull: number;
  /** FogDesaturateFilter: how much the dark tier dims the picture, 0..0.8. */
  darken: number;
  /** FogDesaturateFilter: how fast the greying reaches full strength across the dark tier's ramp, 1 (linear)..4. */
  desaturateRamp: number;
}
export const fogDebugTuning: FogDebugTuning = {
  driftSpeed: 1,
  ...FOG_DESATURATE_DEFAULTS,
};

export const fogDebugFlags: FogDebugFlags = {
  maskUnknown: true,
  maskOutOfSight: true,
  warp: true,
  drift: true,
  showRawMask: false,
  showEffectiveMask: false,
  realmBorders: true,
  terrainCull: true,
  waveCull: true,
  armyVisionReveal: true,
  skipOutOfView: true,
};

import { fogPerfStats } from './fog/fogPerfStats';
import { FOG_UNEXPLORED } from './fogColours';
// Re-exported so existing importers (main.ts, FogPerfPanel.vue) keep working.
export { fogPerfStats, type FogPerfStats } from './fog/fogPerfStats';

interface WavePoint {
  x: number;
  y: number;
  phase: number;
  periodMs: number;
}

interface SpriteLayer {
  pool: Sprite[];
  active: Map<string, Sprite>;
  container: Container;
}

function createSpriteLayer(): SpriteLayer {
  const container = new Container();
  container.sortableChildren = true;
  return { pool: [], active: new Map(), container };
}

/** Salt of the per-tile hash that sets each animated tile's start phase (`syncTopAnim`). */
const TILE_ANIM_PHASE_SALT = 40503;
/** Salt of the second per-tile hash that sets an action loop's start phase, so neighbouring workers do not move in step with each other or with their tile's ambient loop. */
const TILE_ACTION_PHASE_SALT = 61417;
/** Salts of the per-tile hashes behind an action loop's `ActionSchedule`: how often the building idles, and its per-cycle draws. */
const TILE_ACTION_IDLE_SALT = 72931;
const TILE_ACTION_SEED_SALT = 83357;

/** One hex's live `buildings-anim` playback state — see `syncTopAnim`/`advanceTopAnimations`. */
interface TopAnimState {
  clip: TileAnimClip;
  sprite: Sprite;
  /** The frame index currently on screen. */
  frame: number;
  /** Total playback time since this clip started, in ms — `clipFrameIndex` folds it into the loop/pingpong/pause cycle. */
  playedMs: number;
  /**
   * A second sprite drawn directly above `sprite` for an overlay clip
   * (`clip.rest` set): `sprite` shows the clip's rest image (the static
   * building with its parts held still) and never changes texture again
   * while this clip plays, while `overlay` cycles through `clip.textures`
   * (parts-only frames) on top of it. Absent for a legacy, non-overlay clip,
   * where `sprite` itself still cycles through full frames exactly as
   * before. Pooled in `topOverlayPool`, same as `terrainTop`'s own sprites
   * pool through `SpriteLayer`.
   */
  overlay?: Sprite;
  /**
   * The clip's action loop (`clip.action`, 3D_assets README "Two loops"): a third sprite above `overlay` cycling through the
   * action parts' frames on a clock of its own (`playedMs`/`frame` here, started at its own phase), pooled in `topOverlayPool`
   * like `overlay`, on the building's own `schedule` (random idle cycles and per-cycle delays, `clipPlayback.ts`). `held` (the
   * building stands outside its realm) keeps it on frame 0, the idle pose. Absent when the clip has no action loop.
   */
  action?: { sprite: Sprite; frame: number; playedMs: number; schedule: ActionSchedule; held: boolean };
}

/** The overlay sprites of a top animation, bottom to top: the ambient frame's, then the action frame's. */
function topAnimOverlays(state: TopAnimState | undefined): Sprite[] {
  if (!state) return [];
  const sprites: Sprite[] = [];
  if (state.overlay) sprites.push(state.overlay);
  if (state.action) sprites.push(state.action.sprite);
  return sprites;
}

/** zIndex of a top animation's overlay sprites above their hex's own top sprite (`isoDepthKey` steps by 1, so both stay below the next hex; a transition ghost sits at +0.25). */
const TOP_OVERLAY_Z = 0.5;
const TOP_ACTION_Z = 0.75;

export interface HexMapRendererOptions {
  mode: RenderMode;
  worldModel: WorldModel;
  /** Local player id, used to colour "your" territory vs. others. */
  playerId: string;
  /** Only relevant in 'settlement' mode: the settlement being viewed. */
  settlementId?: string;
  /**
   * 'settlement' mode, no `settlementId` yet (zip 6a: the landing page shows
   * a real plot of village-view terrain before anything has been founded
   * there) — where to centre the camera in lieu of a settlement's own
   * position. Ignored once `settlementId` is set.
   */
  previewCenter?: AxialCoord;
  /** Radius of the no-settlement preview crop around `previewCenter` (default `PREVIEW_ISLAND_RADIUS`); the showcase frame shows a wider one than the landing page. */
  previewRadius?: number;
  /**
   * Radius of the hexes actually drawn in preview mode (default `previewRadius`); never below it. The locked camera still fits `previewRadius`,
   * so a larger value pushes the crop's hexagonal outline out of the frame instead of cutting through the island inside it.
   */
  previewRenderRadius?: number;
  /**
   * A single hex to keep highlighted every frame, independent of hover —
   * zip 6a's "click to place" glow on the one buildable plot before the
   * player has founded anything.
   */
  highlightCoord?: AxialCoord;
  /**
   * Multiple hexes to keep highlighted every frame alongside
   * `highlightCoord` — the landing page's live-mode start plots, since
   * founding only ever lands exactly where clicked (issue #96) and there can
   * be several unclaimed start positions worth showing at once.
   */
  highlightCoords?: AxialCoord[];
  /**
   * Fraction of the viewport width to shift the camera's subject to the
   * right of screen centre (0 = centred) — the landing page composes the
   * village against hero text on the left, so the island itself needs to
   * sit right of centre rather than directly behind the copy.
   */
  screenBiasX?: number;
  /**
   * Pixels at the bottom of the viewport the pre-founding preview island must stay clear of (the landing page's
   * onboarding step tray). Like `screenBiasX` it shrinks the fit (`previewFitZoom`) and shifts the camera, so the
   * island is fitted and centred in the area above the inset. 0 = the whole viewport.
   */
  screenInsetBottomPx?: number;
  /**
   * Suppresses the name/level badge that otherwise floats above settlements
   * in 'settlement' mode. The landing page (zip 6a) reuses this same
   * renderer/mode for its pre-founding plot preview and, once founded there
   * in place (no route change yet), for the just-founded village itself;
   * the badge is village-view HUD chrome and shouldn't appear until the
   * player has actually navigated to the settlement view proper.
   *
   * Named as a "hide" flag rather than "show" so the common case (every
   * caller except the landing page) needs no prop at all: an optional
   * `boolean` prop declared only in TypeScript (no runtime default) is
   * resolved by Vue's compiler as a runtime `Boolean` type, and an *absent*
   * `Boolean` prop resolves to `false`, not `undefined` — so a `showX`
   * flag would default to hidden everywhere it isn't explicitly passed
   * `true`, not shown everywhere it isn't explicitly passed `false`.
   */
  hideSettlementBadge?: boolean;
  /**
   * World mode only: draw a paw symbol on every standing wildlife camp the model knows (`worldCampMarkers`). The host
   * sets it for premium players; absent means no camp symbols at all. Changeable after mount with
   * `setShowCampMarkers`.
   */
  showCampMarkers?: boolean;
  /**
   * Landing-page static preview: fixes the camera to fit the whole preview
   * island on screen and disables drag/wheel/pinch zoom, while clicks/taps
   * still pass through (founding a settlement must keep working) — unlike
   * `setInteractionLocked`, which also blocks clicks. See `zoomBy`, the pan
   * branch of `onPointerMove`, and `previewFitZoom`.
   */
  lockCamera?: boolean;
  /** Called whenever the camera transform is applied (pan, zoom, resize, re-framing). The host debounces. */
  onCameraChange?: () => void;
  /**
   * Fired when a wheel over the canvas is left to the page (an `allowPageScroll` host, a plain wheel, the reader not yet
   * pressed on the map) while the camera can zoom (not `lockCamera`). A host shows its "use ctrl to zoom" hint from it.
   */
  onWheelToPage?: () => void;
  /**
   * Lets the page itself scroll under a wheel/touch gesture over the canvas
   * instead of the renderer eating it for camera zoom/pan. With `lockCamera`
   * (which already disables those — see `zoomBy`'s own doc comment) that is
   * all there is to it. Without it, drag still pans (mouse; a touch drag along
   * the axis the host's `touch-action` leaves to the page scrolls the page
   * instead), pinch zooms, and a wheel with ctrl/meta held (a trackpad pinch,
   * or ctrl+wheel) zooms while a plain wheel scrolls the page until the user presses on the map (it then zooms
   * until the pointer leaves the canvas; see `wheelPassesToPage`). The landing page's locked
   * preview is a small island beside hero copy with no reason to block page
   * scroll; the Wasted Lands docs page's own locked island sits inline in a
   * scrolling article and needs the opposite of `SettlementCanvas.vue`'s
   * `touch-action: none` (its host sets `touch-action: pan-y` instead) —
   * this is that same intent on the renderer's own wheel/touch handlers,
   * which don't otherwise know or care about the host's CSS.
   */
  allowPageScroll?: boolean;
  /**
   * Settlement-mode preview (no settlement) only: draw every hex within the
   * drawn radius (`previewDrawRadius`) — the sea's own tile art, and any land
   * in it — instead of only the preview island's land. The showcase's village
   * frame uses it so the island sits in its sea rather than on the host's
   * CSS background.
   */
  previewSea?: boolean;
  /**
   * Settlement-mode preview (no settlement) only: starts at the same fitted
   * framing as `lockCamera`, but drag-pan and wheel/pinch zoom stay enabled
   * and every camera change is clamped by `confineCamera` — zoom never drops
   * below the fit zoom and the centre never leaves the bounding box of the
   * island's land inside the fit, so the visitor can look closely at the island but not wander off it.
   *
   * 'world' mode: the same clamp around the hex disc of `previewRadius` at `previewCenter` (the showcase hero map).
   * The camera starts fitted to that disc, never zooms out past it, its centre stays inside the disc's bounding box,
   * zooming in stops short of the world-to-settlement switch, and the idle drift is off. Hexes are not capped to the disc:
   * the camera never sees past what its clamp allows, so everything in view is drawn and no cut-off edge can come into frame.
   */
  confineCamera?: boolean;
  onHexClick?: (coord: AxialCoord, tile: Tile, screen: { x: number; y: number }) => void;
  /** zip 9: "hover = stats tooltip". Fired on every hover change, `null` on leave. */
  onHoverChange?: (info: HoverInfo | null) => void;
  /**
   * Issue #93: a draft waypoint pin (`ArmyOverlayData.draftWaypoints`) was
   * dragged onto a different hex. Fired continuously while dragging — once
   * per hex the pointer crosses, not once per pointer move — so the route
   * redraws under the finger; the store action behind it
   * (`world.moveWaypoint`) is idempotent for the same coordinate.
   */
  onWaypointMove?: (index: number, coord: AxialCoord) => void;
  // Fired instead of onWaypointMove when a grabbed pin is released without
  // ever being dragged onto a different hex (a tap, not a drag) — the mobile
  // dispatch flow uses this to remove the waypoint. Optional: desktop passes
  // none, so nothing changes there (a stationary click on a pin previously
  // did nothing at all — see the pointerup early-return this replaces).
  onWaypointTap?: (index: number) => void;
  /**
   * A press held still on the map for LONG_PRESS_MS (lib/map/longPress.ts), the canvas position of it. Only fires while
   * `setLongPressEnabled(true)`; the release that follows is not a tap. Drifting past the tap slop makes it a pan instead.
   */
  onLongPress?: (screen: { x: number; y: number }) => void;
  /**
   * The hold behind `onLongPress` while it fills: `{ screen }` when a press that could become one starts, `null` when it ends
   * (fired, released, moved off, a second finger). The host draws the progress ring at that point.
   */
  onLongPressProgress?: (state: { screen: { x: number; y: number } } | null) => void;
  /**
   * A paint drag (`setPaintDragEnabled`): a primary press on the map that, instead of panning, reports the hexes the pointer
   * passes. `start` (the hex the press began on) comes when the pointer first enters another hex, followed at once by `enter` for it;
   * `enter` follows for every hex the pointer enters (the host fills gaps between two reports); `end` when the press is released.
   * A press that never leaves its hex is an ordinary tap and reports none of this.
   */
  onPaintDrag?: (phase: 'start' | 'enter' | 'end', coord: AxialCoord) => void;
  /**
   * A tap landed on an army's marker (while the send picker is open, only on its `pick` markers; otherwise on any own marker): the
   * army's id and the marker's canvas position, so the host can show a hint beside it. While the send picker is open the tap does not reach the tile below (`armyTapSwallowed`); otherwise it does.
   */
  onArmyTap?: (armyId: string, screen: { x: number; y: number }, hit: ArmyClickHit) => void;
  /**
   * Mouse only: the markers under the pointer (every marker, own and foreign, topmost first) changed. An empty list means none (the
   * pointer left them, moved onto the HUD, or the map is locked or being dragged). `screen` is the topmost marker's canvas position, so the
   * host can show its card beside it; it is also fired when that marker moves on while the mouse stands still.
   */
  onArmyHover?: (armyIds: string[], screen: { x: number; y: number }) => void;
  /**
   * Asked right after `onArmyTap`: true means the marker tap is all there is, it does not also reach the tile below (no ring menu). A
   * query rather than `onArmyTap`'s return value, because hosts forward `onArmyTap` through a component event, which cannot return one.
   */
  armyTapStopsAtMarker?: (armyId: string) => boolean;
  /**
   * docs/design/zoom-transition.md: fired when a wheel/pinch zoom step
   * crosses the enter-settlement or exit-to-world threshold
   * (zoomTransition.ts's transitionForZoom). The renderer has already
   * flipped its own `mode` (setMode) by the time this fires — the camera is
   * deliberately untouched, which is what makes the transition continuous —
   * so the caller's job is only the cosmetic side effect (a router.push to
   * keep the URL in sync), not anything about the map itself.
   */
  onZoomModeChange?: (mode: RenderMode) => void;
  /**
   * Fired on every tile-art loading-state transition (see `MapLoadState`) —
   * `MapLoadingIndicator.vue`'s data source, via `useHexMapRenderer`'s own
   * `loadState` ref. Fired once synchronously from inside `mount()` before
   * `mount()`'s own returned `Promise` settles (so a caller that reads
   * `renderer.value` only after `await r.mount()` still sees an up-to-date
   * state, never a stale `undefined`).
   */
  onLoadState?: (state: MapLoadState) => void;
  /**
   * Fired after every page of the core building-animation atlas (`buildings-anim`) loads, with the running
   * loaded/total page count — the landing intro's timeline reads it. Only fires while building animations are on
   * (they load lazily then); the wasted pack's animation atlas is not counted.
   */
  onAnimationLoad?: (pages: { loaded: number; total: number }) => void;
}

/**
 * Issue #94: the active leg an in-transit army is travelling, as the renderer
 * needs it — enough to place the marker at a fractional point between two hex
 * centres on every frame (see `routeProgressAt`), not just on the last hex
 * the backend says it reached.
 *
 * Everything here is frozen at dispatch server-side, so it stays valid
 * between polls and a `refreshArmies()` that returns the same leg produces
 * the exact same interpolation — no jump on re-sync (see `resolveArmyPoint`).
 */
/**
 * What `setAreaOverlay` shows: the selected building's hex, the hexes of its area (tinted gold and bordered by a dashed gold line
 * together with the origin), optionally highlighted hexes among them (each with an arrow), solid outlines around further hex sets
 * (no tint) and a label on the border. A mill passes its reach, boosted buildings and the boost; a tower its claim and its sight.
 */
export interface AreaOverlayData {
  origin: AxialCoord;
  area: AxialCoord[];
  /** Hexes of `area` drawn stronger and marked with an arrow. */
  highlighted: AxialCoord[];
  /** Each entry is a hex set (the origin included) whose outer boundary is drawn as a solid light line. */
  outlines: AxialCoord[][];
  label: string | null;
}

/** What `setMillSources` shows: the mills that boost the selected producer, each with its own share as text. */
export interface MillSourcesData {
  sources: { coord: AxialCoord; label: string }[];
}

interface MillSourcesState {
  key: string;
  data: MillSourcesData;
  /** Each source's pop timing: spread over 0..1 by disc order. */
  items: { at: number }[];
  phase: AreaOverlayPhase;
  startedAt: number;
  settled: boolean;
}

interface AreaOverlayState {
  key: string;
  data: AreaOverlayData;
  loop: ReturnType<typeof borderLoopFrom>;
  /** The halves of each solid outline, like `halves`. */
  outlineHalves: [ReturnType<typeof halfPolyline>, ReturnType<typeof halfPolyline>][];
  /** The border's two halves from its bottom vertex, drawn up both sides at once. */
  halves: [ReturnType<typeof halfPolyline>, ReturnType<typeof halfPolyline>];
  arrows: { coord: AxialCoord; at: number }[];
  label: LabelPlacement | null;
  phase: AreaOverlayPhase;
  startedAt: number;
  /** The phase has run out and what is drawn is final, so `drawAreaOverlay` skips frames until something changes. */
  settled: boolean;
}

function millSourcesKey(data: MillSourcesData): string {
  return data.sources.map((c) => `${c.coord.q},${c.coord.r}:${c.label}`).join(';');
}

function areaOverlayKey(data: AreaOverlayData): string {
  const keys = (cs: AxialCoord[]) => cs.map((c) => `${c.q},${c.r}`).join(';');
  return `${data.origin.q},${data.origin.r}|${keys(data.area)}|${keys(data.highlighted)}|${data.outlines.map(keys).join('/')}|${data.label ?? ''}`;
}

export interface ArmyOverlayMovement {
  /** The active leg's route, start hex included (`MovementResponse.path`, or `returnPath` while returning). */
  path: AxialCoord[];
  /** Game-hours to reach each hex of `path` — `MovementResponse.cumulativeHours`. Empty falls back to uniform legs. */
  cumulativeHours: number[];
  /** Game-hours at which the army crosses the edge into each hex of `path` — `MovementResponse.edgeHours`. Empty splits each leg at its midpoint. */
  edgeHours: number[];
  departedAtMs: number;
  arrivesAtMs: number;
}

/**
 * Issue #40 phase 2: one army's marker on the settlement map — its current
 * position, and whether it's the one selected in `ArmyPanel.vue` (drawn
 * bigger with a white outline; every army marker is gold).
 */
export interface ArmyOverlayMarker {
  id: string;
  /**
   * The authoritative hex the backend reports (`ArmyResponse.position`, the
   * last hex actually reached): where a stationary (`atHome`/`supporting`)
   * army stands, and the fallback for an in-transit one whose `movement` is
   * missing or unusable.
   */
  position: AxialCoord;
  selected: boolean;
  returning: boolean;
  /**
   * Whether this army has a ship (`classifyUnitSelection` === `'fleet'` — see
   * `lib/units/armyDispatch.ts`; its land units are passengers). Picks the
   * marker: the ship icon for a fleet, the flag for a land army
   * (docs/design/ship-movement.md §4).
   */
  isFleet: boolean;
  /**
   * The units the army is made of (`ArmyResponse.stacks`, `ForeignArmyResponse.stacks`): its unit chips in the map's HUD
   * (lib/hud/armyHud.ts), and its 3D figures: a squad of its one land unit type, or one of each of its three biggest (`armyFigures`,
   * unitFigures.ts); without stacks, or with "Simple troops" on, the flag.
   */
  stacks?: ReadonlyArray<{ unit: string; count: number }>;
  /**
   * Rings this army sees around itself while marching (`ArmyResponse.visionRadius`, computed by the backend: its best-sighted unit type plus
   * its home settlement's Odin's Ravens). Drawn as is by the live fog. A `foreign` army grants vision only when it `sharesVision`, so otherwise its value is never read.
   */
  visionRadius: number;
  /**
   * The send picker is open (SendArmyPicker.vue): `eligible` armies get a dashed gold ring and can be tapped (`onArmyTap`),
   * the `selected` one a solid ring, `ineligible` ones are drawn faded (a tap still reports them, so the reason can be shown).
   * Absent while no picker is open; a tap on an own marker then selects that army.
   */
  pick?: 'eligible' | 'selected' | 'ineligible';
  /** Issue #94: present only while in transit — the renderer interpolates along it every frame. */
  movement?: ArmyOverlayMovement;
  /**
   * A marching army of another player inside our sight (docs/design/map-fog-v2.md §1g). Drawn in `color`, never selected, and it grants no
   * live fog vision unless it `sharesVision`. Its `movement` is the short stretch we may see, not the full leg.
   */
  foreign?: boolean;
  /** A foreign army whose owner shares vision with us (a guildmate, docs/design/map-fog-v2.md §1a): it lifts our fog live like our own. */
  sharesVision?: boolean;
  /** The marker's colour for a `foreign` army: its owner's realm colour (`realmColor`). Own armies ignore it. */
  color?: number;
}

/** True while the send picker marks armies: a tap on a marker then only picks it and never reaches the tile below. */
export function armyTapSwallowed(armies: readonly ArmyOverlayMarker[]): boolean {
  return armies.some((a) => a.pick);
}

/**
 * What a tap on an army marker also tells the host: every marker under the tap (topmost first, the first being the `armyId` of
 * `onArmyTap`) and the hex the tap landed on, with its tile and ring anchor, for a host that opens the tile's ring from there instead.
 */
export interface ArmyClickHit {
  armyIds: string[];
  /** Where the first marker's body is on canvas: what an army ring anchors on. */
  marker: { x: number; y: number };
  coord: AxialCoord;
  tile: Tile;
  anchor: { x: number; y: number };
}

/** Whether a tap on an army marker ends there instead of reaching the tile: the send picker is open, or the host's `armyTapStopsAtMarker` said so. */
export function armyTapStopsHere(armies: readonly ArmyOverlayMarker[], handled: boolean | undefined): boolean {
  return handled === true || armyTapSwallowed(armies);
}

/**
 * The ids of every army marker under canvas point `screen`, topmost first (nearest to the point; of two equally near, the one drawn
 * later). While the send picker marks armies (`pick`) only those are hit. `scope` `own` leaves foreign markers out (a foreign army is
 * not ours to select), `all` keeps them (what the hover card and the army ring are about). `placed` are the markers' resolved
 * screen points.
 */
export function armyMarkersAt(
  armies: readonly ArmyOverlayMarker[],
  placed: readonly { id: string; x: number; y: number }[],
  screen: { x: number; y: number },
  hitCentre: (p: { x: number; y: number }, isFleet: boolean) => { x: number; y: number },
  scope: 'own' | 'all' = 'all',
): string[] {
  const picking = armyTapSwallowed(armies);
  const hits: { id: string; distance: number; order: number }[] = [];
  placed.forEach((p, order) => {
    const army = armies.find((a) => a.id === p.id);
    if (!army || (picking ? !army.pick : scope === 'own' && army.foreign)) return;
    const c = hitCentre(p, army.isFleet);
    const distance = Math.hypot(screen.x - c.x, screen.y - c.y);
    if (distance <= PICK_RING_RADIUS + 4) hits.push({ id: army.id, distance, order });
  });
  hits.sort((a, b) => a.distance - b.distance || b.order - a.order);
  return hits.map((h) => h.id);
}

/** The nearest own (or, while picking, pickable) marker under `screen`: the first of `armyMarkersAt`'s own markers. */
export function armyMarkerAt(
  armies: readonly ArmyOverlayMarker[],
  placed: readonly { id: string; x: number; y: number }[],
  screen: { x: number; y: number },
  hitCentre: (p: { x: number; y: number }, isFleet: boolean) => { x: number; y: number },
): string | null {
  return armyMarkersAt(armies, placed, screen, hitCentre, 'own')[0] ?? null;
}

/** Whether `army` lifts our fog live: our own armies on the march, and a guildmate's (shared vision, §1a); never a rival's. */
export function grantsArmyVision(army: ArmyOverlayMarker): boolean {
  return !!army.movement && (!army.foreign || !!army.sharesVision);
}

/**
 * The live fog reveal of one army at its resolved render point (`x`, `y` world units; `hexes` the hexes it lies between): a source with the
 * army's own vision radius, or null when it lifts no fog (`grantsArmyVision`). The one place a marker becomes a vision source, so the shader
 * and the terrain cull always see the same radius.
 */
export function armyVisionEntryOf(
  army: ArmyOverlayMarker,
  point: { x: number; y: number; hexes: AxialCoord[] },
): { x: number; y: number; radiusHexes: number; hexes: AxialCoord[] } | null {
  if (!grantsArmyVision(army)) return null;
  return { x: point.x, y: point.y, radiusHexes: army.visionRadius, hexes: point.hexes };
}

/** A foreign army wears its owner's realm colour; ours is gold when selected, grey once turned around, blue otherwise. */
export function armyMarkerColor(army: ArmyOverlayMarker): number {
  if (army.foreign) return army.color ?? RIVAL_REALM_COLOR;
  return army.selected ? GOLD : army.returning ? RETURNING_COLOR : ROUTE_COLOR;
}

/** Issue #93: what an army is being sent *at*, marked on the target settlement's own hex. */
export interface ArmyOverlayTarget {
  coord: AxialCoord;
  /** `attack` draws crossed sword and axe; `support` a shield. */
  kind: 'attack' | 'support';
}

/**
 * Everything `setArmyOverlay` needs to draw on the settlement map: every
 * dispatched army's live marker, the selected army's full route (waypoints +
 * computed path, both ends included — mirrors `MovementResponse.Path`), an
 * in-progress dispatch's waypoint pins/line (before anything has actually
 * been sent to the backend), and any attack/support target settlement's hex.
 * All are independent — armies always show their own marker; `route` only has
 * content while an army is selected; `draftWaypoints` only has content while
 * a dispatch is being composed.
 */
export interface ArmyOverlayData {
  armies: ArmyOverlayMarker[];
  route: AxialCoord[];
  draftWaypoints: AxialCoord[];
  /** Issue #93: attack/support target indicators. Optional — an empty list draws nothing. */
  targets?: ArmyOverlayTarget[];
}

/** A pooled set of marker-icon Sprites under one parent; `used` counts what the current pass has handed out (see drawIcon). */
interface IconSink {
  pool: Sprite[];
  used: number;
  parent: Container;
}

/** Where an overlay part is drawn: a Graphics for its shapes and the icon pool for its sprites, both in one coordinate space. */
interface ArmyDrawSink {
  g: Graphics;
  icons: IconSink;
}

/**
 * What `drawArmyOverlay` actually placed on screen on its most recent frame
 * — read back via `lastArmyOverlayFrame()`.
 *
 * Recorded when the overlay is rebuilt, which is not always inside a rendered
 * tick (`rebuildAll` also runs from atlas-load callbacks), so it can run ahead
 * of the canvas by one frame: anything that judges the pixels waits for
 * `whenFrameRendered()` first.
 *
 * Not a test-only hook (nothing in the draw path branches on whether anyone
 * reads it): it is the same "ask the renderer where it really put things"
 * accessor `hexCenterScreen` already is, and it is the only honest way to
 * assert on a marker that lives inside a WebGL canvas — in particular that an
 * in-transit army sits *between* two hex centres rather than snapped to one.
 */
export interface ArmyOverlayFrame {
  armies: { id: string; x: number; y: number; interpolated: boolean }[];
  waypoints: { index: number; x: number; y: number }[];
  targets: { kind: ArmyOverlayTarget['kind']; x: number; y: number }[];
  /** Whether the SVG marker icon set finished loading — false means the fallback shapes are being drawn. */
  iconsReady: boolean;
}

/**
 * What the settlement view's hover tooltip needs, plus screen position to
 * anchor it. Issue #16 "better hover" wants a richer card for buildings
 * (title + level, an output rate, a modifier line, "click to open") like
 * the mockup's "Crop farm LEVEL 2 / Output +72 food/h / CLICK TO OPEN"
 * (its "Workers 8/8" line was dropped: the backend has no workers). None of that is
 * tracked per-building anywhere (the backend/WorldModel only know a
 * settlement's *aggregate* rates, not a single building's own output) so
 * `stats` below is derived deterministically from the building's
 * type+level+neighbours purely for display — see `hoverInfoFor`'s
 * buildingStats. This carries no formatted text (i18n happens in
 * HexTooltip.vue, which has i18n access this plain renderer class doesn't) —
 * only the semantic data a translator needs. Undefined fields simply don't
 * render.
 */
export type HoverSubject =
  | { kind: 'building'; buildingType: NonNullable<Tile['buildingType']>; level: number }
  | { kind: 'terrain'; terrain: Terrain; isRiver: boolean; wasted: boolean }
  // A hex covered by a giant tile (see giantTiles.ts) — named for the giant
  // instead of the ground terrain it sits over, since the giant's opaque art
  // fully covers that terrain. Generic over `family` (not a `'giantmountain'`
  // literal) so a future giant building needs no change here; HexTooltip.vue
  // falls back to the family id itself for one with no translated name yet.
  | { kind: 'giant'; family: string }
  // A wildlife camp (campPlacement.ts): named for the camp with its level; HexTooltip.vue
  // shows the localised family name, level and whether it is a strong camp.
  | {
      kind: 'camp';
      family: string;
      /** The camp's effective level (rolled level plus clears / 10) once live state is known. */
      level: number;
      strong: boolean;
      /** Live state (`WorldModel.setCampStates`); absent in demo mode, where every camp is guarded. */
      live?: {
        garrison: { young: number; adult: number; alpha: number };
        fullGarrison: { young: number; adult: number; alpha: number };
        empty: boolean;
        calmUntil: string | null;
        aggressive: boolean;
        clears: number;
      };
    }
  // An Utgard wall piece (a gate is named apart) at its current level: 2 intact, 1 damaged, 0 breached.
  | { kind: 'utgardwall'; gate: boolean; level: number }
  // A Jötun watchtower at its current level: 2 garrisoned, 1 damaged, 0 taken.
  | { kind: 'jotuntower'; level: number };

/** The HTML markers over the map as hover and click see them (the building HUD, `setPointerTarget`). */
export interface PointerTarget {
  /** The hex the marker whose dial is at canvas point `screen` belongs to, or null for none. */
  at(screen: { x: number; y: number }): AxialCoord | null;
  /** The hex `key` carries a marker that shows its details there (so the tile tooltip stays away). */
  marksHex(key: string): boolean;
}

export interface HoverInfo {
  screenX: number;
  screenY: number;
  /** The hex this hover is over — e.g. the Wasted Lands docs page's renderer-driven island (WastedIsland.vue) needs the coordinate itself, not just the tooltip's rendered subject/stats, to look up its own caption text. */
  coord: AxialCoord;
  subject: HoverSubject;
  // Present whenever the tile belongs to a settlement (building or claimed
  // terrain); absent for unclaimed ground.
  owner?: { settlementName: string; ownerName: string; mine: boolean; /** The owning account, for the friend check of a guarded bridge. */ ownerId?: string };
  // Building stats are only ever populated for the viewer's own buildings —
  // see hoverInfoFor. `premiumLocked` tells HexTooltip.vue to render a gated
  // "Pro" upsell row in their place for a building tile that belongs to
  // someone else, rather than silently showing nothing where the stats
  // would be.
  stats?: BuildingLevelStats;
  premiumLocked?: boolean;
  // Only ever set for the viewer's own building — "click to open".
  openable?: boolean;
  /** The hover is on an HTML marker's dial (the building HUD) or a hex that carries one: the marker shows the details, no tooltip. */
  onMarker?: true;
}

/**
 * The hover tooltip's terrain subject (not shown at all if the tile has a
 * building — see hoverInfoFor). A river tile's art fully overrides its
 * underlying land terrain (see rebuildTerrain's `river` branch, which skips
 * the plain terrain texture entirely), so the tooltip needs to say so too
 * instead of naming whatever the river was drawn over — a river mouth on a
 * sand tile hovered as "Shore" before this, since `river` wasn't threaded
 * through to the tooltip at all.
 */
export function terrainTitleFor(
  tile: Tile,
  river: RiverTile | undefined,
): { terrain: Terrain; isRiver: boolean; wasted: boolean } {
  return { terrain: tile.terrain, isRiver: river !== undefined, wasted: tile.wasted ?? false };
}

/**
 * The `HoverSubject` a tile resolves to, from the tile's own fields alone —
 * everything `hoverInfoFor` (the only real caller) adds on top (level,
 * owner, stats) needs the live worldModel and isn't part of *which* subject
 * kind gets shown. Pulled out purely so the precedence — a giant's opaque
 * art fully covers the ground terrain, so `tile.giant` must win over both
 * `buildingType` and `terrainTitleFor` — is unit-testable without a canvas/
 * Pixi renderer, the same reason `terrainTitleFor` itself is extracted.
 */
export function hoverSubjectFor(tile: Tile, river: RiverTile | undefined): HoverSubject {
  // A camp drawn as a giant tile (Naglfar) is a camp first: the caller passes the camp's own (anchor) tile for any hex of it.
  if (tile.giant && !tile.camp) return { kind: 'giant', family: tile.giant.family };
  if (tile.camp && !tile.camp.removed) {
    const camp = tile.camp;
    return {
      kind: 'camp',
      family: camp.family,
      level: camp.effectiveLevel ?? camp.level,
      strong: camp.strong,
      live:
        camp.garrison && camp.fullGarrison
          ? {
              garrison: camp.garrison,
              fullGarrison: camp.fullGarrison,
              empty: !!camp.empty,
              calmUntil: camp.calmUntil ?? null,
              aggressive: !!camp.aggressive,
              clears: camp.clears ?? 0,
            }
          : undefined,
    };
  }
  if (tile.utgardWall) return { kind: 'utgardwall', gate: tile.utgardWall.isGate, level: tile.utgardWall.level };
  if (tile.jotunTower) return { kind: 'jotuntower', level: tile.jotunTower.level };
  if (tile.buildingType) return { kind: 'building', buildingType: tile.buildingType, level: tile.buildingLevel ?? 1 };
  const { terrain, isRiver, wasted } = terrainTitleFor(tile, river);
  return { kind: 'terrain', terrain, isRiver, wasted };
}

export interface RippleFrame {
  scale: number;
  alpha: number;
}

const RIPPLE_DURATION_MS = 1800;
const RIPPLE_RING_OFFSET_MS = 900;
const RIPPLE_SCALE_FROM = 0.45;
const RIPPLE_SCALE_TO = 2.1;
const RIPPLE_ALPHA_FROM = 0.95;

const BURST_DURATION_MS = 1900;
const BURST_RING_OFFSET_MS = 550;
const BURST_SCALE_FROM = 0.25;
const BURST_SCALE_TO = 3;
const BURST_ALPHA_FROM = 0.9;

/**
 * The expanding-ring "look here" pulse drawn around every currently
 * highlighted/offered plot (design handoff "2a", frames 1/1b) — two rings
 * half a cycle apart, looping for as long as the plot stays highlighted. A
 * pure function of wall-clock time, same reasoning as `previewFitZoom`:
 * unit-testable without a Pixi app, and every highlighted plot on screen
 * shares the exact same phase because they all read the same `nowMs`.
 */
export function plotRippleFrames(nowMs: number, ringCount = 2): RippleFrame[] {
  return Array.from({ length: ringCount }, (_, i) => {
    const t = nowMs - i * RIPPLE_RING_OFFSET_MS;
    const phase = (((t % RIPPLE_DURATION_MS) + RIPPLE_DURATION_MS) % RIPPLE_DURATION_MS) / RIPPLE_DURATION_MS;
    return { scale: RIPPLE_SCALE_FROM + phase * (RIPPLE_SCALE_TO - RIPPLE_SCALE_FROM), alpha: RIPPLE_ALPHA_FROM * (1 - phase) };
  });
}

/**
 * The one-shot burst drawn on the just-founded hex (design handoff "2a"
 * frame 2, "Landfall made.") — two rings, offset, self-clearing once the
 * whole moment has played out (returns `[]`; the mockup's own CSS keyframe
 * loops only because it's a static preview frame, not a real one-time
 * event — a burst that repeated forever at every settlement would be
 * exactly the kind of noise the "bold and game-like" motion brief wasn't
 * asking for). `HexMapRenderer.setLandfallBurst` records `startedAtMs`;
 * `drawHighlight` drops that stored start time once this returns empty.
 */
export function landfallBurstFrames(nowMs: number, startedAtMs: number, ringCount = 2): RippleFrame[] {
  const frames: RippleFrame[] = [];
  for (let i = 0; i < ringCount; i++) {
    const t = nowMs - startedAtMs - i * BURST_RING_OFFSET_MS;
    if (t < 0 || t >= BURST_DURATION_MS) continue;
    const phase = t / BURST_DURATION_MS;
    frames.push({ scale: BURST_SCALE_FROM + phase * (BURST_SCALE_TO - BURST_SCALE_FROM), alpha: BURST_ALPHA_FROM * (1 - phase) });
  }
  return frames;
}

const ATTENTION_PULSE_DURATION_MS = 700;

/**
 * landing-page-defects.md L6a: fired once on a miss-click that didn't land
 * on (or snap to — see `onboardingGuidance.ts`'s `snapToOfferedPlot`) an
 * offered plot, so the highlighted plots visibly flash rather than the
 * player only being told to "pick a glowing plot" in a toast. Deliberately
 * a *separate* one-shot layered on top of the existing looping
 * `plotRippleFrames` pulse (`drawHighlight` adds this on top of that pulse's
 * own alpha/stroke, it doesn't replace it) rather than retuning that pulse's
 * constants, which would change how every highlighted plot looks all the
 * time, not just for the ~0.7s after a miss. Self-clearing like
 * `landfallBurstFrames`: 0 before it starts and once it's finished, a single
 * rise-then-fall in between (a `sin` half-cycle reads as a flash rather than
 * a fade-in).
 */
export function attentionPulseFrame(nowMs: number, startedAtMs: number): number {
  const t = nowMs - startedAtMs;
  if (t < 0 || t >= ATTENTION_PULSE_DURATION_MS) return 0;
  return Math.sin((t / ATTENTION_PULSE_DURATION_MS) * Math.PI);
}

/**
 * A delayed fade's alpha at `elapsedMs` into it — the pure timing math
 * behind `forceRebuild`'s opt-in per-tile cross-fade (`syncSpriteLayer`'s
 * ghost/fade-in bookkeeping, advanced from `advanceTransitionFades`).
 * `'out'` is a ghost (an old texture standing in for a hex whose sprite just
 * swapped or was removed): full alpha until `delayMs`, then 1→0 over
 * `durationMs`. `'in'` is the opposite (the hex's own new sprite catching
 * up): 0 until `delayMs`, then 0→1. Returns `undefined` once the fade is
 * fully finished (rather than clamping to its resting alpha) so the caller
 * can tell "still animating, happens to be at the boundary value" from
 * "done — remove/finalize this" without a separate elapsed-vs-total check
 * of its own.
 */
export function fadeAlphaAt(elapsedMs: number, delayMs: number, durationMs: number, direction: 'in' | 'out'): number | undefined {
  const t = elapsedMs - delayMs;
  if (t <= 0) return direction === 'in' ? 0 : 1;
  if (t >= durationMs) return undefined;
  return direction === 'in' ? t / durationMs : 1 - t / durationMs;
}

// One tile-art size for both views — see the module comment above.
export { TILE_W, TILE_H };

/**
 * Tolerance for "on the edge" when drawing an army route: the line may run along the edge of (or touch a vertex of) a hex
 * that is not on the route, but not enter its interior by more than this, in world px.
 */
const ROUTE_LINE_EPS = 1e-6 * TILE_H;
const TILE_CANVAS_H = TILE_W * (TILE_ART_NATIVE_H / TILE_ART_NATIVE_W);
const TILE_TOPFACE_Y_OFFSET = TILE_W * TILE_ART_TOPFACE_Y_FRAC;
// How far past the viewport edge (world-space) coordsInRect/isEntirelyDeepFog
// consider a hex "visible" — shared so the two agree on exactly the same
// rect every rebuild.
//
// A hex is drawn when its grid position lies in the rect, but its art reaches past
// that box (MAX_ART_OVERHANG), and the terrain is only rebuilt once the camera has
// moved REBUILD_MOVE_THRESHOLD. So between two rebuilds a hex the rect left out
// can come into view: the margin minus the threshold must cover the overhang, or a
// hex at the viewport edge could be undrawn right before the next rebuild (asserted
// in HexMapRenderer.test.ts). This also covers giant tiles (giantTiles.ts), whose
// top parts rise above their own hex's canvas by up to GIANT_MAX_RISE_NATIVE.
export const VISIBLE_RECT_MARGIN = TILE_W * 4;
export const REBUILD_MOVE_THRESHOLD = TILE_W * 1.25;
/**
 * The farthest any hex art reaches past its grid position (`isoGridPosition`'s top-left of the hex's box), per axis: sideways a whole
 * tile width, and vertically either above it (the art starts `TILE_TOPFACE_Y_OFFSET` higher, a giant part by its extra height more)
 * or below it (the rest of the canvas).
 */
export const MAX_ART_OVERHANG = {
  x: TILE_W,
  y: Math.max(TILE_TOPFACE_Y_OFFSET + (TILE_W * GIANT_MAX_RISE_NATIVE) / TILE_ART_NATIVE_W, TILE_CANVAS_H - TILE_TOPFACE_Y_OFFSET),
};
// The water mask's own bake window around the viewport (unchanged by the terrain margin above).
const WATER_MASK_VIEW_MARGIN = TILE_W * 2;

/** The odd-q columns and rows `coordsInRect` scans for a world rect (a hex of slack on each side). */
function hexBoundsOfRect(rect: { minX: number; minY: number; maxX: number; maxY: number }) {
  const colPitch = TILE_W * 0.75;
  return {
    colMin: Math.floor(rect.minX / colPitch) - 1,
    colMax: Math.ceil(rect.maxX / colPitch) + 1,
    rowMin: Math.floor(rect.minY / TILE_H) - 1,
    rowMax: Math.ceil(rect.maxY / TILE_H) + 1,
  };
}

/** Whether `c` lies within bounds from `hexBoundsOfRect`, the same test `coordsInRect`'s loops make. */
function hexInBounds(c: AxialCoord, b: ReturnType<typeof hexBoundsOfRect>): boolean {
  const row = c.r + (c.q - (c.q & 1)) / 2;
  return c.q >= b.colMin && c.q <= b.colMax && row >= b.rowMin && row <= b.rowMax;
}

/** The quick build's ghost: `type` as it would look on `coord`, and whether the build ring lets it be placed there. */
export interface BuildGhost {
  coord: AxialCoord;
  type: string;
  fits: boolean;
}
/**
 * Which of `c`'s six neighbours a wall ghost counts as wall when it picks its piece: the built walls (`built`, the world model's
 * `wallNeighbourFlags`) and the other hexes of the painted line that will be built (`lineWalls`, the fitting wall ghosts). A red ghost
 * is left out of the order, so it does not join its neighbours; it still takes its own piece from them.
 */
export function ghostWallNeighbourFlags(c: AxialCoord, built: readonly boolean[], lineWalls: ReadonlySet<string>): boolean[] {
  return neighbors(c).map((n, i) => built[i] || lineWalls.has(coordKey(n)));
}

/** The keys of a ghost line's fitting wall hexes: what `ghostWallNeighbourFlags` counts as wall besides the built ones. */
export function fittingWallGhostKeys(ghosts: readonly BuildGhost[]): Set<string> {
  return new Set(ghosts.filter((g) => g.fits && isWallBuilding(g.type)).map((g) => coordKey(g.coord)));
}

/** The hex outline of a ghost that fits (`--rank-up`) and the red of a refused build (`--rival`, as in realmColours.ts), which also tints the ghost. */
const BUILD_GHOST_FITS_COLOR = 0x4caf6a;
const BUILD_GHOST_BLOCKED_COLOR = 0xe2705f;
const BUILD_GHOST_ALPHA = 0.65;
/** The dark line under the ghost's outline, so green still reads on grass and forest. */
const BUILD_GHOST_UNDERLINE = 0x0a141b;

/** The ground a peak-covered hex stands on: the grass block, in the hex's own rotation (the pieces are a topping on it). */
function peakGroundOf(tile: Tile): Tile {
  return { ...tile, terrain: 'grass', forestKind: undefined, buildingType: undefined, buildingLevel: undefined, giant: undefined };
}

const loggedMissingPeakHexes = new Set<string>();
/** Dev only: names a peak-covered hex that draws single-tile because the `peak` pack lacks its frame, once per hex. */
function logMissingPeakFrame(c: AxialCoord, coverage: PeakCoverage, partMissing: boolean) {
  const key = coordKey(c);
  if (loggedMissingPeakHexes.has(key)) return;
  loggedMissingPeakHexes.add(key);
  const { placement, hex } = coverage;
  const what = partMissing
    ? `part ${hex.q},${hex.r} of ${placement.piece} (${placement.orientation})`
    : `base ${coverage.base!.family} (${coverage.base!.orientation})`;
  console.warn(`peak: hex ${c.q},${c.r} draws single-tile, the peak pack has no ${what}`);
}

/** One sprite of the settlement terrain layers, keyed by hex (the key already encodes `coord`). */
type TerrainEntry = {
  texture: Texture;
  coord: AxialCoord;
  crop?: { nativeY: number; nativeH: number };
  anim?: TileAnimClip;
  /** Hold the clip's action loop on its idle frame: the building stands outside its realm and does not work. */
  actionHeld?: boolean;
};

/** What `planTerrainEntries` decided for a set of hexes. */
type TerrainPlan = {
  baseEntries: Map<string, TerrainEntry>;
  topEntries: Map<string, TerrainEntry>;
  animUnits: Set<string>;
  /** The art families whose static pages the drawn hexes need (`staticFamilyFor`), known before that art is loaded. */
  families: Set<string>;
  /** The hexes with something standing on their ground: no snow drift runs over them (snowDrifts.ts). */
  sheltered: AxialCoord[];
  drawn: number;
  culled: number;
};

/** Whether something stands on the hex: a building or a wall, a camp, trees, a mountain. */
function standsOnGround(tile: Tile): boolean {
  return tile.terrain === 'forest' || tile.terrain === 'mountain' || !!tile.buildingType || !!drawnCampOf(tile) || !!endgameDrawTile(tile);
}

/**
 * Whether two terrain sprite sets draw the same art: same hexes, and per hex the same texture and animation clip (by reference)
 * and the same crop and action hold. `coord` is not compared; the key encodes it.
 */
export function sameTerrainEntries(a: ReadonlyMap<string, TerrainEntry>, b: ReadonlyMap<string, TerrainEntry>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, ea] of a) {
    const eb = b.get(key);
    if (!eb) return false;
    if (ea.texture !== eb.texture || ea.anim !== eb.anim || ea.actionHeld !== eb.actionHeld) return false;
    if (ea.crop?.nativeY !== eb.crop?.nativeY || ea.crop?.nativeH !== eb.crop?.nativeH) return false;
  }
  return true;
}

function sameCoords(a: readonly AxialCoord[], b: readonly AxialCoord[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].q !== b[i].q || a[i].r !== b[i].r) return false;
  return true;
}

/** What a hex's terrain art is, decided once by `terrainArtPlanAt`. */
type TerrainArtPlan =
  | { kind: 'giant'; tile: Tile }
  // A hex a peak piece covers on a `peak` world (peakPieces.ts): its part as the top, its base override or the grass base under it.
  | { kind: 'peak'; tile: Tile; top: Texture; base?: Texture }
  | { kind: 'river'; river: RiverTile }
  // A camp, endgame site, wall (`animated: false`), river building or plain tile.
  | { kind: 'art'; tile: Tile; art?: RiverArt; animated: boolean };

/** A hex's base art, and the top half that comes with it rather than from the plan (a river's top). */
interface BaseArt {
  texture: Texture;
  top?: { texture: Texture };
}

// The flat top-face diamond (isoTopPoints) spans world-y 0..TILE_H from the
// tile's grid origin, so its own vertical centre is TILE_H/2 — NOT
// TILE_TOPFACE_Y_OFFSET, which is nearly 1.5x taller than the diamond
// itself (it locates where the topface *starts* inside the taller 200x300
// native art, for sprite placement — see its one other use below). Reusing
// it as a screen-anchor offset put the hover tooltip, click ring, and
// settlement badge all noticeably below the tile they were meant to sit
// on/over, on the far edge of (or past) the tile's own front face.
const TILE_CENTER_Y_OFFSET = TILE_H / 2;

const NO_DIALS: readonly ConstructionDial[] = [];
const NO_BLOCKED: readonly BlockedMarker[] = [];

// Construction progress dial (see `constructionDial.ts`): drawn by the HTML layer (BuildingHudLayer / BuildingHudDial); the renderer only
// holds the data and the lift of the dial's centre above its hex.
// Dial height above the tile centre: half a tile, so the dial's middle sits on
// the hex's upper edge and the dial overlaps its own tile instead of floating
// above it.
const CONSTRUCTION_DIAL_LIFT = TILE_H / 2;

const WORLD_DEFAULT_ZOOM = 0.22;
// Ceiling for the settlement camera's initial zoom — settlement level 1's
// explored radius is ~5 hexes, which at 0.85 filled almost the entire
// default viewport on its own, hiding the fog entirely until the player
// panned. zoomForFogMargin picks the real initial zoom (usually well below
// this) so FOG_ZOOM_MARGIN_HEXES of fog is guaranteed visible from frame one.
const SETTLEMENT_DEFAULT_ZOOM = 0.85;
// zip 6a: the landing page's pre-founding preview is a bit wider than the
// settlement view's own default, so the starter plot reads as a small place
// of its own, not a crop with visible seams. Which hexes it shows at all is
// `WorldModel.previewCropTiles`'s job — a deliberately small radius crop
// around the plot (matching the mockup's own scale,
// docs/design/img/but_building_on_map.png — an island can run to dozens of
// hexes, far too big to read at any usable zoom beside the hero column)
// intersected with landmass membership, so a foreign island generated
// nearby never bleeds into the crop (landing-page-defects.md L5) without
// widening the crop into "the whole island" (L4's own regression: see
// `WorldModel.PREVIEW_ISLAND_RADIUS`'s doc comment for why that's wrong).
const PREVIEW_ZOOM = 0.6;
// previewFitZoom measures to hex *centres* (`isoGridPosition` + half a
// tile), but a tile's own drawn sprite is wider/taller than that — see
// `syncSpriteLayer`'s placement math below, which is exactly what these two
// margins undo. `PREVIEW_FIT_HALF_TILE_W`: a sprite is TILE_W wide,
// positioned at `grid.x` (i.e. spanning TILE_W/2 either side of the tile's
// own centre `grid.x + TILE_W/2`), so a rightmost/leftmost column's sprite
// always bled past a fit that only measured tile centres
// (landing-page-defects.md L4). `PREVIEW_FIT_VERTICAL_OVERHANG`: tall art
// (a tree, a longhouse) is positioned at `grid.y - TILE_TOPFACE_Y_OFFSET`,
// i.e. up to `TILE_TOPFACE_Y_OFFSET + TILE_H / 2` world units *above* the
// tile's own vertical centre — applied to both the top and bottom edge of
// the fit (rather than only the top) since it's already the larger of the
// two real overhangs, so it only ever over-, never under-, pads the fit.
const PREVIEW_FIT_HALF_TILE_W = TILE_W / 2;
const PREVIEW_FIT_VERTICAL_OVERHANG = TILE_TOPFACE_Y_OFFSET + TILE_H / 2;
// A further small fixed cushion (world units) so the island reads as
// sitting inside the frame rather than exactly touching its edge.
const PREVIEW_FIT_MARGIN = 24;

/** Radius of the preview hexes `rebuildTerrain` draws: at least the radius the camera fits, so the fitted island is never itself culled. */
export function previewDrawRadius(options: { previewRadius?: number; previewRenderRadius?: number }): number {
  const fit = options.previewRadius ?? PREVIEW_ISLAND_RADIUS;
  return Math.max(fit, options.previewRenderRadius ?? fit);
}

/**
 * The settlement-mode preview's (no settlement yet: the landing page, onboarding) ground crop of `coords`.
 * landing-page-defects.md L5: a small radius crop around `previewCenter` (deliberate framing, matching the mockup's own
 * scale) intersected with landmass membership, so a *foreign* island a world seed placed nearby within that radius
 * doesn't bleed in, and water isn't drawn (`previewCropTiles` only returns land). `previewSea` widens it to the whole
 * drawn disc, so the sea there draws its own tile art. This is also exactly the tile set `settlementCameraOrigin`'s
 * locked-preview branch (L4) fits the camera to; the two must agree. `previewCropTiles` is cached per centre inside
 * WorldModel, so this is cheap on every rebuild.
 */
export function previewGroundCoords(
  coords: AxialCoord[],
  worldModel: Pick<WorldModel, 'previewCropTiles'>,
  options: { previewCenter?: AxialCoord; previewSea?: boolean; previewRadius?: number; previewRenderRadius?: number },
): AxialCoord[] {
  const center = options.previewCenter ?? { q: 0, r: 0 };
  const radius = previewDrawRadius(options);
  const keys = new Set(
    (options.previewSea ? hexesInRadius(center, radius) : worldModel.previewCropTiles(center, radius)).map(coordKey),
  );
  return coords.filter((c) => keys.has(coordKey(c)));
}

/**
 * Client (viewport) point -> canvas layout pixels. `rect` is the canvas's
 * `getBoundingClientRect()`, `layout` its `offsetWidth/Height`: they differ
 * only under a CSS `zoom` on an ancestor, where the rect is in zoomed pixels
 * and the layout size is not — the ratio is that zoom. Pure so it's testable
 * without a canvas.
 */
export function clientToCanvasPoint(
  client: { x: number; y: number },
  rect: { left: number; top: number; width: number; height: number },
  layout: { width: number; height: number },
): { x: number; y: number } {
  const sx = layout.width > 0 ? rect.width / layout.width : 1;
  const sy = layout.height > 0 ? rect.height / layout.height : 1;
  return { x: (client.x - rect.left) / sx, y: (client.y - rect.top) / sy };
}

/**
 * World-space bounding box (tile centres, via `isoGridPosition`) of a
 * preview island's actually-drawn tiles — the same tile list
 * `WorldModel.previewCropTiles` hands `rebuildTerrain`'s preview cull, so
 * whatever this measures is exactly what's on screen
 * (landing-page-defects.md L4/L5's own "must land together" reasoning).
 * Used to centre the locked preview camera on the island itself rather than
 * on `previewCenter` (the suggested plot): the plot is a scored interior
 * grass hex, not the landmass's centroid, so a symmetric fit around it left
 * a gap on the short side while pushing the long side out of frame — this
 * box is symmetric around its own centre by construction, so fitting around
 * *it* instead can't do that. Pure, like `previewFitZoom` itself, and
 * exported so both it and `settlementCameraOrigin` share one measurement.
 */
export function previewIslandBounds(tiles: AxialCoord[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  centerX: number;
  centerY: number;
} | null {
  if (tiles.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of tiles) {
    const g = isoGridPosition(c, TILE_W, TILE_H);
    const cx = g.x + TILE_W / 2;
    const cy = g.y + TILE_H / 2;
    if (cx < minX) minX = cx;
    if (cx > maxX) maxX = cx;
    if (cy < minY) minY = cy;
    if (cy > maxY) maxY = cy;
  }
  return { minX, maxX, minY, maxY, centerX: (minX + maxX) / 2, centerY: (minY + maxY) / 2 };
}

/** World point an island's name label hangs from: centred under the island's bottom edge, with 10 world units of clearance. */
export function islandLabelAnchor(grid: { x: number; y: number }, bottomWorldY: number): { x: number; y: number } {
  return { x: grid.x + TILE_W / 2, y: bottomWorldY + 10 };
}

/** Whether an island's name is hidden: with fog on, the hex under the label's own anchor must be explored (the mist no longer covers the DOM label). */
export function islandLabelHidden(
  anchor: { x: number; y: number },
  fogActive: boolean,
  isExplored: (q: number, r: number) => boolean,
): boolean {
  if (!fogActive) return false;
  const coord = isoPixelToAxial(anchor, TILE_W, TILE_H);
  return !isExplored(coord.q, coord.r);
}

/**
 * Whether an island whose centre sits at screen point `centre` can have any
 * part of itself or its name label inside the viewport. An island reaches at
 * most `marginPx` (generation.islandMaxReach hexes at the current zoom) from
 * its centre, and its label sits within that reach too, so a centre further
 * than that outside the viewport rectangle can be skipped without measuring
 * its (potentially 100k-tile) footprint. An unsized viewport (before the
 * first resize) culls nothing.
 */
export function isIslandNearViewport(
  centre: { x: number; y: number },
  viewport: { width: number; height: number },
  marginPx: number,
): boolean {
  if (viewport.width === 0 || viewport.height === 0) return true;
  return (
    centre.x >= -marginPx &&
    centre.x <= viewport.width + marginPx &&
    centre.y >= -marginPx &&
    centre.y <= viewport.height + marginPx
  );
}

/**
 * Zoom that fits `tiles` (the preview crop's actual drawn hexes — see
 * `previewIslandBounds`, and `WorldModel.previewCropTiles` for what's in
 * `tiles`) inside the viewport, for the landing page's locked static
 * preview (`HexMapRendererOptions.lockCamera`). Replaces the fixed
 * `PREVIEW_ZOOM` constant when locked, so the whole crop stays on screen
 * regardless of viewport size/aspect instead of only fitting at one assumed
 * size.
 *
 * A pure, exported function (rather than a private method) so it's
 * unit-testable without a canvas/Pixi app, matching `worldLayerOrder`'s own
 * reasoning. `screenBiasX` is accounted for because the usable half-width
 * left of the biased centre is narrower than half the viewport (see
 * `biasedCenterX` for the corresponding camera shift) — ignoring it would
 * push the island's far edge off screen whenever a bias is in play.
 *
 * Takes the tile list directly (rather than a centre + radius + `isSea`
 * predicate, as it did before landing-page-defects.md L4/L5) so it fits
 * against the island's own real, possibly-asymmetric bounding box instead
 * of a symmetric disc around a point that is rarely that box's centre.
 */
export function previewFitZoom(params: {
  tiles: AxialCoord[];
  screenBiasX: number;
  /** Pixels at the bottom of the viewport to keep clear (default 0): the fit uses the height above it. */
  insetBottomPx?: number;
  viewport: { width: number; height: number };
  fallbackZoom: number;
  minZoom: number;
  maxZoom: number;
}): number {
  const { tiles, screenBiasX, viewport, fallbackZoom, minZoom, maxZoom } = params;
  const insetBottomPx = params.insetBottomPx ?? 0;
  if (viewport.width === 0 || viewport.height === 0) return fallbackZoom;

  const bounds = previewIslandBounds(tiles);
  if (!bounds) return fallbackZoom;

  const halfExtentX = (bounds.maxX - bounds.minX) / 2 + PREVIEW_FIT_HALF_TILE_W + PREVIEW_FIT_MARGIN;
  const halfExtentY = (bounds.maxY - bounds.minY) / 2 + PREVIEW_FIT_VERTICAL_OVERHANG + PREVIEW_FIT_MARGIN;

  const usableHalfWidth = (0.5 - Math.abs(screenBiasX)) * viewport.width;
  const zoom = Math.min(usableHalfWidth / halfExtentX, (viewport.height - insetBottomPx) / 2 / halfExtentY);
  return Math.min(maxZoom, Math.max(minZoom, zoom));
}

/**
 * Whether `updateOptions` must re-fit the camera of a pre-founding preview: the patch changes what the fit is
 * computed from (`previewCenter`, `previewRadius`, `screenBiasX`, `screenInsetBottomPx`) and the camera is not
 * under the player's control (locked, or confined and not yet dragged/zoomed). Pure, so it is unit-testable
 * without Pixi.
 */
export function previewRefitNeeded(
  patch: Partial<HexMapRendererOptions>,
  state: { previewing: boolean; lockCamera: boolean; confineCamera: boolean; cameraTouched: boolean },
): boolean {
  if (!state.previewing) return false;
  if (!(state.lockCamera || (state.confineCamera && !state.cameraTouched))) return false;
  return (
    'previewCenter' in patch ||
    'previewRadius' in patch ||
    'screenBiasX' in patch ||
    'screenInsetBottomPx' in patch
  );
}

/**
 * The fit camera and clamp limits of a confined 'world' frame: the hex disc of `radius` around `center`,
 * fitted to the viewport (zoom never drops below that fit) with the camera centre kept inside the disc's
 * bounding box. Pure, so it is unit-testable without Pixi.
 */
export function worldConfineFrame(
  center: AxialCoord,
  radius: number,
  viewport: { width: number; height: number },
): {
  camera: Camera;
  limits: { bounds: { minX: number; maxX: number; minY: number; maxY: number }; minZoom: number };
} {
  const tiles = hexesInRadius(center, radius);
  const bounds = previewIslandBounds(tiles)!;
  const fit = previewFitZoom({
    tiles,
    screenBiasX: 0,
    viewport,
    fallbackZoom: WORLD_DEFAULT_ZOOM,
    minZoom: 0.01,
    maxZoom: 4,
  });
  return { camera: { x: bounds.centerX, y: bounds.centerY, zoom: fit }, limits: { bounds, minZoom: fit } };
}

/**
 * Clamps a camera for `HexMapRendererOptions.confineCamera`: zoom is raised
 * to at least `minZoom` (the fit zoom, so the island can't be zoomed out
 * past its fitted framing) and the centre is pulled back inside `bounds`
 * (the island's land inside the fit, see `previewIslandBounds`). The upper
 * zoom bound is the caller's own. Pure, so it's unit-testable without Pixi.
 */
export function confineCamera(
  camera: Camera,
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  minZoom: number,
): Camera {
  return {
    x: Math.min(bounds.maxX, Math.max(bounds.minX, camera.x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, camera.y)),
    zoom: Math.max(minZoom, camera.zoom),
  };
}
// How long the camera takes to ease from one position/zoom to another (see
// animateCameraTo) — used for the founding transition (zip 6a: fog should
// roll in as the camera settles, not cut instantly) rather than an abrupt
// jump.
const CAMERA_TRANSITION_MS = 1400;
// How many hexes of white (unexplored) fog zoomForFogMargin guarantees
// visible past the settlement's explored ring, on every side, at rest.
// Deliberately *not* FOG_RAMP_MARGIN_HEXES below, though it used to be the
// same constant: widening the ramp so the mist has more room to fray must
// not also pull the starting camera further out, which is a framing
// decision with nothing to do with how the fog is shaded.
const FOG_ZOOM_MARGIN_HEXES = 10;
// Width, in hexes, of the mask's unknown ramp — the distance past a
// settlement's explored ring that the R channel spends going 0 -> 255, and
// therefore the entire budget the shader has to work with: past it the mask
// is saturated and no amount of edge shaping can reach (fogShader.ts works
// in ramp units, where 1.0 is exactly this many hexes).
//
// The one constant for it lives in fogRamp.ts (UNKNOWN_RAMP_MARGIN_HEXES), shared with demoFogMask.ts and pinned against
// the backend generator's FogMaskOptions.UnknownMarginHexes by fogConstants.test.ts.
const FOG_RAMP_MARGIN_HEXES = UNKNOWN_RAMP_MARGIN_HEXES;
// Floor for zoomForFogMargin — a very high-level settlement's explored ring
// is already large, and without a floor the margin target would zoom out
// far enough to make individual hexes too small to read or click precisely.
const FOG_MARGIN_MIN_ZOOM = 0.22;
// Step count per unit of straight-line hex distance, worst case (2/sqrt(3)).
// The fog mask measures distance the round way (hexEuclideanDistance) while
// the cull below counts steps, and a hex at straight-line distance d can be
// up to this many steps away — so the cull radius has to be scaled by it or
// it would clip ground the mist has not covered yet.
const STEPS_PER_HEX_UNIT = 2 / Math.sqrt(3);
// Past this many hexes beyond the explored ring, terrain is guaranteed to
// sit under fully opaque unknown fog: rebuildTerrain/rebuildTerrainFlat stop
// drawing sprites/fills there, and rebuildBorders stops drawing borders,
// since nothing could show through the mesh sitting over the whole viewport
// either way. isEntirelyDeepFog reuses the same threshold to skip an entire
// deep-ocean viewport's worth of terrain/wave work in world mode.
//
// Derived rather than guessed, because guessing it is expensive in both
// directions. Too small and ground pops into view at the cull boundary
// under mist that hasn't gone opaque yet; too large and every rebuild pays
// for sprites nothing can ever see — this radius is squared in the hex
// count, so the difference between a tight bound and a generous one
// measured ~30ms a frame on a software-rendered runner, which was enough to
// tip two timing-sensitive e2e specs over. FOG_MIST_OPAQUE_AT_RAMP is the
// point past which the shader's edge noise is fully shut off and the mist
// is provably alpha 1 (fogShader.ts's edgeBand), and the step-count
// conversion above is what makes the bound safe rather than merely close.
const FOG_TERRAIN_CULL_HEXES = Math.ceil(
  FOG_RAMP_MARGIN_HEXES * FOG_MIST_OPAQUE_AT_RAMP * STEPS_PER_HEX_UNIT,
);
// World units per hex step along x and y for the troop fog's hex-euclidean
// metric (fogShader.ts's uArmyHexSize). The world layout (isoGridPosition)
// has a column pitch of 0.75*TILE_W, a row pitch of TILE_H and odd columns
// offset by TILE_H/2, so a neighbour step is (0.75W, +-H/2) or (0, H);
// dividing by (W*sqrt(3)/2, H) makes every neighbour distance exactly 1.
const ARMY_HEX_SIZE = { x: (TILE_W * Math.sqrt(3)) / 2, y: TILE_H };

/**
 * How many hex steps from an army's hex its live fog can show the ground. The fog measures hex-euclidean distance
 * (`armyFogClearReachHexes`), and a hex-euclidean distance d is at most d × 2/√3 steps (the corner directions are the
 * long way round). +1 for the hex art's own footprint, which reaches into the clearing before its centre does.
 */
export function armyRevealReachHexes(visionRadiusHexes: number): number {
  return Math.ceil((armyFogClearReachHexes(visionRadiusHexes) * 2) / Math.sqrt(3)) + 1;
}

/**
 * The terrain cull's sources for armies in transit: a disc of `armyRevealReachHexes` around both ends of each
 * army's current leg, so the live marker anywhere between them stays inside. Deduplicated, since consecutive armies
 * on one road share hexes.
 */
export function armyCullSourcesOf(
  armies: readonly { hexes: readonly AxialCoord[]; visionRadiusHexes: number }[],
): FogSource[] {
  const bySpot = new Map<string, FogSource>();
  for (const { hexes, visionRadiusHexes } of armies) {
    const radius = armyRevealReachHexes(visionRadiusHexes);
    for (const h of hexes) {
      const key = `${h.q},${h.r}`;
      const seen = bySpot.get(key);
      if (!seen) bySpot.set(key, { q: h.q, r: h.r, radius });
      else if (radius > seen.radius) seen.radius = radius;
    }
  }
  return [...bySpot.values()];
}

// --- Per-rebuild settlement pruning (see fogSourcesNear) -------------------
//
// isPastTerrainCull answers "how far past the nearest settlement's explored
// ring is this?" — WorldModel.distanceBeyondExplored's min over *every*
// settlement in the game. Asking that per hex is O(hexes × settlements) per
// rebuild — a low-zoom world-map viewport over unexplored water is
// thousands of hexes, on every drag rebuild. But a settlement only ever
// changes the answer within a bounded ring around itself: past
// FOG_TERRAIN_CULL_HEXES, every hex culls the same way no matter how much
// larger the number gets.
//
// So the settlement walk is hoisted out of the per-hex work entirely: once
// per rebuild, settlements whose ring cannot reach the visible hex box are
// dropped, and the per-hex math runs over that (normally tiny, usually
// empty) list using plain q/r/radius primitives instead of re-deriving a
// Settlement's radius or allocating a coord object per settlement per hex.
// Deliberately generous — it may keep a settlement that turns out not to
// matter, but can never drop one that does, so the rendered result is
// identical to the full per-hex scan (mirrors isEntirelyDeepFog's own
// settlement-position prune above, for the same reason).

/** Inclusive axial bounding box of the hexes one rebuild is about to draw. */
interface AxialBounds {
  qMin: number;
  qMax: number;
  rMin: number;
  rMax: number;
}

/**
 * A settlement reduced to the primitives the per-hex fog math needs, so that
 * math never touches the Settlement object (and never re-derives its radius)
 * once per hex. `radius` is whichever ring the caller is measuring past —
 * the explored ring for the unexplored mist, the line-of-sight ring for the
 * scouted tint.
 */
export interface FogSource {
  q: number;
  r: number;
  radius: number;
}

/**
 * The r-intervals at axial column `q` covered by any of `sources` — merged,
 * ascending, written into `out` as `[lo, hi, lo, hi, ...]`; returns the number
 * of intervals.
 *
 * This is how the viewport scan stops being O(viewport) (see
 * `coordsInRect`). A hex disc of radius R around (sq, sr) covers, at column q,
 * the rows `sr + max(-R, -dq - R) .. sr + min(R, -dq + R)` where `dq = q - sq`
 * — the standard axial range — and nothing outside `|dq| <= R`. Merging the
 * per-source intervals keeps the union exact rather than bridging the gap
 * between two distant settlements, which a simple min/max would.
 *
 * `out` is a caller-owned scratch array, reused across columns, because this
 * runs once per column of every rebuild.
 */
export function coveredRowSpans(q: number, sources: FogSource[], out: number[]): number {
  let count = 0;
  for (const s of sources) {
    const dq = q - s.q;
    if (dq < -s.radius || dq > s.radius) continue;
    const lo = s.r + Math.max(-s.radius, -dq - s.radius);
    const hi = s.r + Math.min(s.radius, -dq + s.radius);
    insertSpan(out, count, lo, hi);
    count++;
  }
  return mergeSpans(out, count);
}

/**
 * Inserts `[lo, hi]` into `out`'s first `count` intervals, keeping them sorted by `lo` — an insertion sort, since
 * the lists are a handful of intervals long, which beats allocating and sorting an array per column.
 */
function insertSpan(out: number[], count: number, lo: number, hi: number): void {
  let i = count;
  while (i > 0 && out[(i - 1) * 2] > lo) {
    out[i * 2] = out[(i - 1) * 2];
    out[i * 2 + 1] = out[(i - 1) * 2 + 1];
    i--;
  }
  out[i * 2] = lo;
  out[i * 2 + 1] = hi;
}

/** Merges the overlapping/adjacent intervals of `out`'s first `count` sorted ones in place; returns the new count. */
function mergeSpans(out: number[], count: number): number {
  if (count < 2) return count;
  let write = 0;
  for (let read = 1; read < count; read++) {
    const lo = out[read * 2];
    const hi = out[read * 2 + 1];
    if (lo <= out[write * 2 + 1] + 1) {
      if (hi > out[write * 2 + 1]) out[write * 2 + 1] = hi;
    } else {
      write++;
      out[write * 2] = lo;
      out[write * 2 + 1] = hi;
    }
  }
  return write + 1;
}

/**
 * Adds the intervals `extra` (`[lo, hi, ...]`, as `FogCoverage.rSpans` returns them) to the first `count` merged
 * intervals already in `out` — the union the viewport scan needs of the vision discs and the server-explored ground.
 * Returns the new count; `out` stays sorted and merged.
 */
export function unionRowSpans(out: number[], count: number, extra: readonly number[]): number {
  for (let i = 0; i < extra.length; i += 2) {
    insertSpan(out, count, extra[i], extra[i + 1]);
    count++;
  }
  return mergeSpans(out, count);
}

/** The slice of `FogCoverage` the terrain cull asks about. */
export interface OpaqueCoverage {
  isOpaque(q: number, r: number): boolean;
}

/**
 * Whether an unexplored hex is past the terrain cull: further than `FOG_TERRAIN_CULL_HEXES` from every current-vision
 * source, outside every army's live reveal (`armySources`, whose radius is already the full reach — see
 * `armyCullSourcesOf`; the shader clears that ground between mask fetches) and, once the server's mask is known, under
 * provably opaque mist there (`FogCoverage.isOpaque`) — the mask keeps ground explored earlier (a destroyed Longhouse,
 * a reload) clear after its vision discs are gone.
 */
export function isPastTerrainCullOf(
  q: number,
  r: number,
  sources: FogSource[],
  coverage: OpaqueCoverage | null,
  armySources: FogSource[] = [],
): boolean {
  return (
    distanceBeyondSources(q, r, sources) > FOG_TERRAIN_CULL_HEXES &&
    distanceBeyondSources(q, r, armySources) > 0 &&
    (!coverage || coverage.isOpaque(q, r))
  );
}


function axisGap(v: number, lo: number, hi: number): number {
  if (v < lo) return lo - v;
  if (v > hi) return v - hi;
  return 0;
}

/**
 * A lower bound on hexDistance from (q, r) to *any* hex inside `bounds` —
 * never larger than the true nearest distance, so a prune built on it can
 * only ever be too generous.
 *
 * Hex distance is max(|dq|, |dr|, |dq + dr|) (the three cube axes). Each
 * term is bounded below independently by how far the settlement sits
 * outside that axis' range over the box, and the max of three lower bounds
 * is itself a lower bound on the max.
 */
function minHexDistanceToBounds(q: number, r: number, bounds: AxialBounds): number {
  return Math.max(
    axisGap(q, bounds.qMin, bounds.qMax),
    axisGap(r, bounds.rMin, bounds.rMax),
    axisGap(q + r, bounds.qMin + bounds.rMin, bounds.qMax + bounds.rMax),
  );
}

/**
 * The once-per-rebuild prune: settlements whose ring (`radiusFor`) could
 * still land within `marginHexes` of some hex in `bounds`. See the
 * FOG_UNEXPLORED_INFLUENCE_HEXES comment above for why this is safe.
 */
function fogSourcesNear(
  settlements: Settlement[],
  radiusFor: (s: Settlement) => number,
  bounds: AxialBounds | null,
  marginHexes: number,
): FogSource[] {
  if (!bounds) return [];
  const out: FogSource[] = [];
  for (const s of settlements) {
    const radius = radiusFor(s);
    if (minHexDistanceToBounds(s.q, s.r, bounds) - radius <= marginHexes) {
      out.push({ q: s.q, r: s.r, radius });
    }
  }
  return out;
}

/**
 * Whether a hex is drawn clear of the white mist right now, from the same sources the fog shader reads: the loaded mask
 * (`coverage`; outside its window everything is white) and the live reveal round every army (`armySources`, cleared between
 * mask fetches). Before the first mask arrives the client's own `explored` set stands in for it. The send picker's framing
 * compares how much of the view this is before and after a move.
 */
export function isDrawnClearOf(
  q: number,
  r: number,
  coverage: { isExplored(q: number, r: number): boolean } | null,
  exploredBeforeMask: (q: number, r: number) => boolean,
  armySources: FogSource[],
): boolean {
  if (distanceBeyondSources(q, r, armySources) <= 0) return true;
  return coverage ? coverage.isExplored(q, r) : exploredBeforeMask(q, r);
}

/**
 * WorldModel.distanceBeyondExplored's answer, against a list already pruned
 * to the settlements that can affect the current viewport. Identical result
 * for every hex the fog tiers actually discriminate at (see
 * FOG_UNEXPLORED_INFLUENCE_HEXES); further out it can report a larger
 * distance — or Infinity, when nothing near remains — which every call site
 * treats exactly the same as the true (also past-threshold) value.
 */
function distanceBeyondSources(q: number, r: number, sources: FogSource[]): number {
  let min = Infinity;
  for (const s of sources) {
    const dq = s.q - q;
    const dr = s.r - r;
    const d = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr)) - s.radius;
    if (d < min) min = d;
  }
  return min === Infinity ? Infinity : Math.max(0, min);
}

// See scheduleCull's own comment for why this exists: throttles how often a
// drag can trigger a full terrain/border/fog rebuild.
const DRAG_REBUILD_THROTTLE_MS = 150;

/**
 * How long a cull must wait before it may rebuild: 0 when it may run now, else
 * the rest of the throttle window. Only a camera gesture is throttled (see
 * scheduleCull).
 */
export function cullThrottleRemainingMs(
  interacting: boolean,
  nowMs: number,
  lastRebuildAtMs: number,
  throttleMs: number = DRAG_REBUILD_THROTTLE_MS,
): number {
  if (!interacting) return 0;
  return Math.max(0, throttleMs - (nowMs - lastRebuildAtMs));
}

/** At most one pending timer: the re-queue of a cull the throttle dropped. */
export class CullRetry {
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Runs `run` after `waitMs` unless a retry is already pending. */
  queue(waitMs: number, run: () => void): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      run();
    }, waitMs);
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

// Total pointer travel (summed |dx|+|dy| over the gesture) below which a
// pointerdown/up pair counts as a click on a hex rather than a camera pan.
// Used by onPointerUp for both halves of that decision: whether to open the
// ring menu, and whether there was any camera movement worth rebuilding for.
const DRAG_CLICK_SLOP_PX = 6;
// How long after the last wheel/pinch event a zoom gesture is considered
// finished, at which point onWheel's idle timer bakes one final, fully
// up-to-date (and correctly blurred) rebuild — the same guarantee
// onPointerUp gives at the end of a drag. Long enough that the gaps between
// events inside one continuous trackpad gesture don't end it early, short
// enough that the settled view sharpens up immediately to the eye.
const WHEEL_IDLE_MS = 180;

// --- Army/route overlay (issues #40 phase 2, #93, #94) ---
/** Army route and unselected army marker colour — gold, the UI accent ("do this next"); the owner colours stay blue/red. */
const ROUTE_COLOR = GOLD;
/** World-map river stroke colour — a sibling tone to ROUTE_COLOR, tuned to read against WORLD_TERRAIN_FILL's grass/forest. */
const RIVER_COLOR = 0x4fa8d8;
/** World-map lava stream colour (a wasted island's rivers): the glow of the lavastream art. */
const LAVA_COLOR = 0xe8702a;

/**
 * How a giant's 7-hex footprint reads on the flat world map: its ground stays as it is, and the giants that do
 * something get a light outline around the footprint, coloured after their art: lava orange for the volcano, the
 * runes' cyan for the shrine and the Utgard tower. The giant mountain has no function of its own, so it gets none
 * (hovering it still highlights the footprint).
 */
const WORLD_GIANT_OUTLINE: Partial<Record<GiantFamily, number>> = {
  giantvolcano: 0xe8702a,
  giantshrine: 0x6fe3e0,
  giantutgard: 0x6fe3e0,
  naglfar: 0x6fe3e0,
};

/** The world-map outline colour around a giant's footprint, or `undefined` for a giant drawn without one. */
export function worldGiantOutline(family: GiantFamily): number | undefined {
  return WORLD_GIANT_OUTLINE[family];
}

/** The world-map stroke colour of a river tile: lava on a wasted island, water everywhere else. */
export function worldRiverColor(river: Pick<RiverTile, 'wasted'>): number {
  return river.wasted ? LAVA_COLOR : RIVER_COLOR;
}
/** World-map paw colour of a strong wildlife camp: the overlay's one red. */
const CAMP_STRONG_COLOR = 0xe2705f;
/** World-map paw colour of a weak wildlife camp: a light neutral. */
const CAMP_WEAK_COLOR = 0xe8e2d0;

/** One paw symbol on the world map. */
export interface WorldCampMarker {
  q: number;
  r: number;
  color: number;
}

/**
 * Which camps get a paw symbol on the world map, and in which colour: none unless `show` (premium players), never a
 * removed camp (a building stands on its hex), strong camps red and weak ones neutral.
 */
export function worldCampMarkers(
  camps: readonly { q: number; r: number; strong: boolean; removed?: boolean }[],
  show: boolean,
): WorldCampMarker[] {
  if (!show) return [];
  return camps
    .filter((camp) => !camp.removed)
    .map((camp) => ({ q: camp.q, r: camp.r, color: camp.strong ? CAMP_STRONG_COLOR : CAMP_WEAK_COLOR }));
}

/** Half-size in screen pixels of a world-map paw at `zoom`: grows a little with the map but stays readable zoomed out. */
export function worldPawHalfSize(zoom: number): number {
  return Math.min(14, Math.max(8, 6 * zoom + 7));
}

/** An army already turned around and heading home. */
const RETURNING_COLOR = 0x8fa3af;
/** Attack target indicator (crossed sword + axe) — the one red in the overlay, matching RIVAL_REALM_COLOR's "someone else's" reading. */
const ATTACK_COLOR = RIVAL_REALM_COLOR;
/** Support target indicator (shield) — friendly, so it borrows neither the attack red nor the draft gold. */
const SUPPORT_COLOR = 0x8fd19e;
/** On-screen pixel size of a route segment's direction arrow. */
const ROUTE_ARROW_PX = 13;
/**
 * Minimum on-screen length a route segment needs before it gets its own
 * direction arrow. Zoomed far out, neighbouring hex centres are only a few
 * pixels apart, and an arrow per segment there collapses into a smear.
 */
const ROUTE_ARROW_MIN_SEGMENT_PX = 26;
/** Pointer distance (screen px) within which a pointerdown counts as grabbing a draft waypoint pin. */
const WAYPOINT_GRAB_RADIUS_PX = 16;
// Touch-only bump (see draftWaypointAt) — a fingertip is much wider than a
// mouse cursor's hotspot.
const WAYPOINT_GRAB_RADIUS_PX_TOUCH = 24;

/** The grab radius (screen px) a pointerdown hit-tests a draft waypoint pin against — bigger for a touch pointer than a mouse (see `WAYPOINT_GRAB_RADIUS_PX_TOUCH`'s own comment). Exported for a direct unit test of the touch/mouse split, without needing a mounted renderer. */
export function waypointGrabRadiusPx(pointerType: string | undefined): number {
  return pointerType === 'touch' ? WAYPOINT_GRAB_RADIUS_PX_TOUCH : WAYPOINT_GRAB_RADIUS_PX;
}

/** The parts of a pointer event `handleClick` reads — a held touch tap (see `pendingTap`) keeps just these. */
type TapPoint = Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerType'>;

/**
 * Whether releasing a grabbed draft-waypoint pin counts as a tap (fires
 * `onWaypointTap`) rather than a drag (already applied hex-by-hex via
 * `onWaypointMove`, and must not also remove the pin on release). A tap is a
 * pin that never crossed into a different hex and whose pointer barely
 * moved — same slop budget a map click gets (`DRAG_CLICK_SLOP_PX`). Pulled
 * out of `onPointerUp` as a pure function so the tap/drag split is testable
 * without a mounted renderer (canvas/Pixi), the same reasoning
 * `terrainTitleFor`/`worldLayerOrder` above are extracted for.
 */
export function isWaypointTap(startCoordKey: string, lastCoordKey: string, movedPx: number): boolean {
  return lastCoordKey === startCoordKey && movedPx < DRAG_CLICK_SLOP_PX;
}

/** One zoom-button step (`zoomStep`). */
const ZOOM_STEP = 1.25;
/** Wheel zoom rates per px of deltaY (log scale): plain wheel / two-finger scroll, and trackpad pinch (ctrl + wheel). */
const WHEEL_ZOOM_RATE = 0.001;
const PINCH_ZOOM_RATE = 0.01;
/** Largest log-zoom step one pinch event may take: one zoom-button step, so ctrl + mouse wheel moves a button step per notch. */
const PINCH_ZOOM_MAX_STEP = Math.log(ZOOM_STEP);

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
/** Camera direction per arrow key (screen axes: +x right, +y down). */
const ARROW_KEY_PAN = new Map<ArrowKey, [number, number]>([
  ['ArrowLeft', [-1, 0]],
  ['ArrowRight', [1, 0]],
  ['ArrowUp', [0, -1]],
  ['ArrowDown', [0, 1]],
]);
/** Arrow-key pan speed in screen px per second. */
const KEY_PAN_SPEED = 700;
/** Screen px one arrow-key press pans, however short: quick presses add one step each. A press held longer keeps panning. */
export const KEY_STEP_PX = 100;
/**
 * Longest wall-clock gap one tick pans for: a slow (paced, see framePacing.ts) frame still pans its full time, a frame
 * after a longer stall does not jump. A hidden or covered map stops the ticker, so its gap never reaches a tick.
 */
const KEY_PAN_MAX_DT_MS = 1000;
/** A keydown this soon after the same key's keyup is auto-repeat (some platforms send repeats as keyup+keydown pairs). */
export const KEY_REPEAT_PAIR_MS = 20;
/** Keys that zoom the map one `zoomStep` (`=` is `+` without Shift on US layouts). */
const ZOOM_KEYS = new Map<string, 1 | -1>([
  ['+', 1],
  ['=', 1],
  ['-', -1],
]);

/** An arrow key that is down, or let go with part of its press steps still to pan. */
export interface ArrowKeyState {
  down: boolean;
  /** Screen px of press steps (`KEY_STEP_PX` per press) not panned yet. */
  owedPx: number;
}

/**
 * An arrow keydown at `now` (event time): a new press makes the key down and adds one `KEY_STEP_PX`; auto-repeat
 * (`repeat`, or a keydown within `KEY_REPEAT_PAIR_MS` of the key's own keyup at `upAt`) only keeps it down.
 */
export function pressArrowKey(
  keys: Map<ArrowKey, ArrowKeyState>,
  key: ArrowKey,
  now: number,
  repeat: boolean,
  upAt: number | undefined,
): void {
  const state = keys.get(key);
  if (state?.down) return;
  const step = repeat || (upAt !== undefined && now - upAt < KEY_REPEAT_PAIR_MS) ? 0 : KEY_STEP_PX;
  if (state) {
    state.down = true;
    state.owedPx += step;
  } else {
    keys.set(key, { down: true, owedPx: step });
  }
}

/**
 * Advances the arrow-key pan by up to `px` screen px of travel and returns the screen offset to pan by (null when it
 * does not move). A key pans while it is down or still owes part of its steps; the travel is taken off every moving
 * key's steps, and only the steps that are left are travelled once no key is down, so each press pans exactly
 * `KEY_STEP_PX` unless it is held longer. Drops (mutates `keys`) the keys that are up with nothing owed.
 */
export function advanceArrowKeyPan(keys: Map<ArrowKey, ArrowKeyState>, px: number): { x: number; y: number } | null {
  let dx = 0;
  let dy = 0;
  let anyDown = false;
  let maxOwed = 0;
  for (const [key, state] of keys) {
    const [kx, ky] = ARROW_KEY_PAN.get(key)!;
    dx += kx;
    dy += ky;
    anyDown ||= state.down;
    maxOwed = Math.max(maxOwed, state.owedPx);
  }
  const travel = anyDown ? px : Math.min(px, maxOwed);
  for (const [key, state] of keys) {
    state.owedPx = Math.max(0, state.owedPx - travel);
    if (!state.down && state.owedPx === 0) keys.delete(key);
  }
  if ((dx === 0 && dy === 0) || travel === 0) return null;
  const len = Math.hypot(dx, dy);
  return { x: (dx / len) * travel, y: (dy / len) * travel };
}

/** Whether a key event's target is somewhere the user types or navigates with the arrows (input, select, dialog, ...). */
export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || !!t.closest('input, textarea, select, [role="dialog"], [role="menu"], [role="listbox"]');
}

/**
 * Whether a wheel event over the canvas goes to the page (scrolls it) instead of the map's zoom.
 * Only `allowPageScroll` hosts ever pass: a locked camera cannot zoom, so its wheel always scrolls the
 * page; otherwise a plain wheel scrolls the page until the user has pressed on the map (`engaged`,
 * cleared again when the pointer leaves), while ctrl/meta + wheel (trackpad pinch) zooms at any time.
 */
export function wheelPassesToPage(o: {
  allowPageScroll: boolean;
  engaged: boolean;
  modifier: boolean;
  lockCamera: boolean;
}): boolean {
  if (!o.allowPageScroll) return false;
  return o.lockCamera || !(o.engaged || o.modifier);
}

/** Safari's (non-standard) `GestureEvent`: a trackpad pinch on macOS. `scale` is cumulative since `gesturestart`. */
type SafariGestureEvent = Event & { scale: number; clientX: number; clientY: number };

/**
 * The zoom factor for one Safari `gesturechange`: the change in the gesture's cumulative `scale` since the
 * previous event. A non-positive or non-finite scale (never sent, but it would poison `camera.zoom`) is no zoom.
 */
export function gestureZoomFactor(previousScale: number, scale: number): number {
  if (!(previousScale > 0) || !(scale > 0) || !Number.isFinite(previousScale) || !Number.isFinite(scale)) return 1;
  return scale / previousScale;
}

/**
 * The zoom factor for one wheel event over the map. A trackpad pinch arrives as a wheel event with
 * `ctrlKey` set and deltaY ≈ 100·ln(scale) (Chromium), so PINCH_ZOOM_RATE makes the map follow the
 * fingers 1:1. Each pinch event is capped at one zoom-button step so ctrl + mouse wheel (deltaY ~100
 * per notch) doesn't jump. A plain wheel (mouse notch or two-finger scroll) keeps its rate.
 * `deltaMode` is deliberately not read: reading it first switches Firefox to line deltas.
 */
export function wheelZoomFactor(e: { deltaY: number; ctrlKey: boolean }): number {
  if (!e.ctrlKey) return Math.exp(-e.deltaY * WHEEL_ZOOM_RATE);
  const step = Math.max(-PINCH_ZOOM_MAX_STEP, Math.min(PINCH_ZOOM_MAX_STEP, e.deltaY * PINCH_ZOOM_RATE));
  return Math.exp(-step);
}

/**
 * `HexMapRenderer.waterMaskTerrain`'s lookup, as a pure function of the model
 * and mode so it can be tested without a renderer.
 *
 * `isLand` is `isLandOrLake`, not `isLand`: a bog lake is water to the game
 * (`WorldModel.isLand` says so), but to the water mask it is land. Lakes are
 * drawn entirely by their own art, so the sea's shader must never reach into
 * them. A pocket lake sits on what the seed calls sea, so the bake worker gets those hexes as a list (`seaBogHexKeys`), and both
 * bake paths agree. An inland lake is the opposite: it is water here, drawn like the sea (the seed calls it sea too).
 */
export function waterMaskTerrainFor(worldModel: WorldModel): TerrainLookup {
  const isLand = (q: number, r: number) => worldModel.isLandOrLake(q, r);
  const isWastedLand = (q: number, r: number) => worldModel.isWastedLandAt(q, r);
  // River mouths carry no sea foam (both modes draw foam). The worker gets the
  // same hexes as a list (`riverMouthHexKeys`), so both bake paths agree.
  const noFoam = (q: number, r: number) => worldModel.getRiverTile(q, r)?.shape === 'mouth';
  return { isLand, isWastedLand, noFoam };
}

/**
 * The largest per-tick delta `advanceTopAnimations` is ever fed, in ms —
 * `onTick` runs this over `app.ticker.deltaMS` before handing it to
 * animation playback. Pixi's own ticker already caps `deltaMS` at 100 ms
 * (its default `minFPS` of 10) on ordinary long frames, but pausing the
 * ticker outright on `visibilitychange` (see mount()/destroy()) rather than
 * just leaving it running in a backgrounded tab is worth an explicit,
 * tested clamp here too: it stops a building clip from silently jumping
 * several frames on the very first tick after a tab comes back, regardless
 * of whether Pixi's own internal cap is present, tuned differently, or
 * changed in a future Pixi version.
 */
export function clampAnimationDeltaMs(deltaMs: number, maxMs = 100): number {
  return Math.min(deltaMs, maxMs);
}

/** Realm wash strength (layer alpha) on the world map, at every zoom. */
export const WORLD_REALM_WASH_ALPHA = 0.32;
/** Realm wash strength in the settlement view at the default zoom and below. */
export const SETTLEMENT_REALM_WASH_ALPHA = 0.22;
/** Realm wash strength in the settlement view at twice the default zoom and above. */
export const SETTLEMENT_REALM_WASH_ALPHA_CLOSE = 0.12;

/**
 * The realm wash's strength: constant on the world map; in the settlement view it fades linearly from
 * `SETTLEMENT_REALM_WASH_ALPHA` at the default zoom down to `SETTLEMENT_REALM_WASH_ALPHA_CLOSE` at twice that zoom, clamped.
 */
export function realmWashAlpha(mode: 'world' | 'settlement', zoom: number): number {
  if (mode === 'world') return WORLD_REALM_WASH_ALPHA;
  const t = Math.min(1, Math.max(0, (zoom - SETTLEMENT_DEFAULT_ZOOM) / SETTLEMENT_DEFAULT_ZOOM));
  return SETTLEMENT_REALM_WASH_ALPHA + (SETTLEMENT_REALM_WASH_ALPHA_CLOSE - SETTLEMENT_REALM_WASH_ALPHA) * t;
}

/** One child of the camera-transformed `world` container — see `worldLayerOrder`. */
export type WorldLayerName =
  | 'water'
  | 'terrainBase'
  | 'bogEdges'
  | 'ground'
  | 'top'
  | 'waves'
  | 'terrainFlat'
  | 'rivers'
  | 'realmWash'
  | 'borders'
  | 'hover'
  | 'terrainTop'
  | 'range'
  | 'areaOverlay'
  | 'highlight'
  | 'buildGhost';

/**
 * The order `world`'s children are added in — docs/design/water-shader.md §3.2
 * and §3.3.
 *
 * Extracted as a pure function purely so it can be asserted on without a real
 * canvas or Pixi renderer, the same trick `terrainTitleFor` uses. That is worth
 * doing here because layering is the hard part of the water feature and getting
 * it wrong fails *silently* — water over the tall art, or under the islands it
 * is supposed to lap against, both just look like a bad shader.
 *
 * **World mode**: first child. Open sea hexes are skipped outright and the sea
 * is the SeaBackdrop quad at the bottom of `underFogLayer`, under `world` — so the water mesh has a plain backdrop to
 * cover, and the opaque island polygons in `terrainFlat` cover it wherever there
 * is land.
 *
 * **Settlement mode**: `terrainBase` and `bogEdges` are not entries of their own: they are the two nodes of the `ground` slot (a LayerCache,
 * shaded into one texture while nothing on them changes; world mode lists them directly). The water sits between the ground and `borderLayer` — above all the
 * ground art (the painted water tiles included; the shader composites over
 * them rather than replacing them), below the tall art in `terrainTop`, which
 * therefore draws over the water. No container split, so the coastline's
 * sea/land occlusion is exactly what it was. The hover outline goes under the
 * mesh (foam and crest lines cover it); the realm borders, pinned highlight and
 * reach wash stay above it.
 *
 * The `top` slot holds `realmWash`, `borders`, the troop figures' ground pools and `terrainTop` (settlement mode): a LayerCache that
 * shades them into one texture; world mode lists them directly, and draws no troop figures (troopFigureLayer.ts).
 *
 * The `water` slot holds both the sea mesh and the river flow mesh (water-shader.md §4.4e, the river drawn over the sea's beach foam),
 * shaded into one cached texture (LayerCache). The river only has anything to draw in settlement mode. The bog lake gust is a third
 * mesh in the same slot, below the sea (settlement mode only, empty in world mode); the bog edge fringe is cut out of its mask.
 *
 * Note what is deliberately *not* here: `terrainBase` is not split into sea and
 * land halves with the mesh between them. Every tile in the pack, water
 * included, has a 68px skirt below its top face, and a land tile's skirt reaches
 * 46px into the top face of the water hex diagonally in front of it — covered
 * today because that water tile draws later under `isoDepthKey`. Group all the
 * sea before all the land and the coastal cliff paints over the water in front
 * of it instead: a wedge of wrong occlusion along every shore, which is exactly
 * where the foam is.
 */
export function worldLayerOrder(mode: 'world' | 'settlement'): WorldLayerName[] {
  const rest: WorldLayerName[] = ['realmWash', 'borders', 'hover', 'terrainTop', 'range', 'areaOverlay', 'highlight', 'buildGhost'];
  // In the settlement view the hover outline sits on the ground art, under the water mesh: foam covers it at the shore and the
  // crest lines run over it, like anything else lying in the water. The pinned highlight and the reach wash stay on top.
  const settlementRest = rest.filter((name) => name !== 'hover' && name !== 'realmWash' && name !== 'borders' && name !== 'terrainTop');
  // Rivers only get their own vector-line layer in world mode — settlement
  // mode already draws them as sprite tile art baked into terrainBase/
  // terrainTop (see riverTexturesFor), so riverLayer is simply never added
  // to the scene graph there (rebuildRivers is never called for that mode
  // either, so it always stays empty).
  // The bog lake gust has no slot of its own: it shades with the water (a mesh in the `water` slot's cache). The bog edge fringe paints
  // moss over the rim of a lake tile, which the lake mask (baked from the tile art alone) can't know, so the fringe is cut out of the mask
  // itself (cutBogEdgesFromLakeMask) instead of the gust being drawn under it.
  return mode === 'world'
    ? ['water', 'terrainBase', 'bogEdges', 'waves', 'terrainFlat', 'rivers', ...rest]
    : ['ground', 'waves', 'terrainFlat', 'hover', 'water', 'top', ...settlementRest];
}

/**
 * mount()'s tile-art loading progression, surfaced via
 * `HexMapRendererOptions.onLoadState` for the loading screen
 * (`useMapLoadOverlay`, `MapStatusOverlay.vue`) and the top bar (`MapLoadingIndicator.vue`):
 * - `'terrain'`: nothing is drawable yet — the small terrain atlas (+ marker
 *   icons) is still loading.
 * - `'buildings'`: terrain is drawn, but the building art of the first view (the
 *   static pages of the building families its hexes draw) is still loading —
 *   settlement tiles show ground only until the first pages resolve.
 * - `'ready'`: everything mount() waits on has settled (building art is
 *   best-effort — a failed load still reaches `'ready'`, same as mount()'s
 *   own `.catch`, since the map stays usable terrain-only).
 *
 * `syncAnimationAtlases`' animation atlases (PR #314) are NOT part of this —
 * they're optional extras loaded separately, after the map is already
 * usable, and never gate any of these phases.
 *
 * World mode never draws tile art at all (`WORLD_TERRAIN_FILL`), so it goes
 * straight to `'ready'` once mount() runs — see `startTextureLoad` — even
 * though the same terrain/building atlases still load in the background
 * there too, for a later zoom-driven switch into settlement mode.
 */
export type MapLoadPhase = 'terrain' | 'buildings' | 'ready';

export interface MapLoadState {
  phase: MapLoadPhase;
  /**
   * Best-effort fraction (0-1) of the current phase's atlas pages loaded, when
   * known (see `loadProgressFraction`) — undefined once the phase has no
   * meaningful progress to report (e.g. `'ready'`, or a category with zero
   * pages). The loading screens show `pages` instead (see `mapLoadCounts`).
   */
  progress?: number;
  /**
   * The same page counts `progress` is derived from (loaded/total atlas pages of the current phase), when known — the
   * landing intro's timeline shows them as counts. The `'buildings'` phase covers `buildings-level1` and
   * `buildings-static` together: one constant total, `loaded` counting level 1's pages first and then static's.
   */
  pages?: { loaded: number; total: number };
}

/** `MapLoadState` for a mode that never shows a loading indicator (`'ready'`, no `progress`) — shared so every place that needs it (settlement mode's terminal state, world mode's only state, the composable's own initial ref) uses the exact same object shape. */
export const READY_LOAD_STATE: MapLoadState = { phase: 'ready' };

/** `loaded`/`total` (as `atlas.ts`'s `AtlasPageProgress` reports them) as a 0-1 fraction, or undefined when `total` is 0 (a category with no vendored pages) — the only place `MapLoadState.progress` is computed. */
export function loadProgressFraction(loaded: number, total: number): number | undefined {
  return total > 0 ? loaded / total : undefined;
}

/**
 * The dependencies `startTextureLoad` needs, injected so it's testable in
 * node without a real canvas/Pixi `Application` — `mount()` wires these to
 * the renderer's real loaders/state; `HexMapRenderer.test.ts` wires them to
 * fakes and asserts the emitted `MapLoadState` sequence.
 */
export interface TextureLoadDeps {
  mode: RenderMode;
  loadTerrain: (onProgress: (loaded: number, total: number) => void) => Promise<TileTextures>;
  loadIcons: () => Promise<MarkerIcons | null>;
  /**
   * Settlement mode only: resolves once the building families the first view draws are loaded (`requestDrawnFamilies`' first
   * request: their `buildings-level1` pages, then their `buildings-static` pages, each merged and drawn by the renderer as it
   * arrives). `onProgress` counts that request's pages. Rejects when a page fails; the map then stays on ground-only art.
   */
  loadFirstFamilies: (onProgress: (loaded: number, total: number) => void) => Promise<void>;
  isDestroyed: () => boolean;
  setTextures: (textures: TileTextures) => void;
  setIcons: (icons: MarkerIcons | null) => void;
  emit: (state: MapLoadState) => void;
}

export interface TextureLoadHandles {
  /**
   * Resolves once terrain (+ marker icons) are loaded and assigned — exactly
   * what `mount()` awaits for a `'settlement'`-mode mount (see mount()'s own
   * doc comment on why only the small atlas is awaited there), so awaiting
   * this preserves e2e's `data-map-ready` timing unchanged. Rejects iff
   * `loadTerrain` itself rejects — mount() has nothing to draw without it.
   */
  terrainReady: Promise<void>;
  /**
   * Resolves once the whole sequence — including the best-effort building
   * art of the first view — is done. Nothing in `mount()` awaits this
   * directly (that would delay `data-map-ready` on building art, which
   * mount() has never waited on); it exists purely to drive the
   * `'buildings'` -> `'ready'` emissions in the background. Never rejects
   * (a `loadFirstFamilies` failure is caught and logged).
   */
  done: Promise<void>;
}

/**
 * mount()'s texture-load orchestration (terrain+icons, then the first view's building art), extracted out of `mount()` so its
 * `MapLoadState` emissions — `'terrain'` -> `'buildings'` -> `'ready'` in settlement mode, `'ready'` only in every other mode — are
 * unit-testable in node (see `TextureLoadDeps`). Returns two independently-awaitable handles rather than one combined promise
 * specifically so `mount()`'s settlement-mode `await` can keep resolving the instant terrain is ready, without also waiting on (or
 * narrating a delay for) building art — see `TextureLoadHandles`'s own doc comments.
 *
 * World mode draws no tile art (`WORLD_TERRAIN_FILL`), so it loads no building art either: a later zoom-driven switch into settlement
 * mode asks for the families its first rebuild draws, like any other view.
 */
export function startTextureLoad(deps: TextureLoadDeps): TextureLoadHandles {
  const settlement = deps.mode === 'settlement';
  deps.emit(settlement ? { phase: 'terrain' } : READY_LOAD_STATE);

  const terrainReady = (async () => {
    const [textures, icons] = await Promise.all([
      deps.loadTerrain((loaded, total) => {
        if (settlement) deps.emit({ phase: 'terrain', progress: loadProgressFraction(loaded, total), pages: { loaded, total } });
      }),
      deps.loadIcons(),
    ]);
    if (deps.isDestroyed()) return;
    deps.setTextures(textures);
    deps.setIcons(icons);
  })();

  const done = (async () => {
    try {
      await terrainReady;
    } catch {
      return; // Already handled by whoever awaits terrainReady directly; nothing more to narrate.
    }
    if (!settlement) return;
    deps.emit({ phase: 'buildings' });
    try {
      await deps.loadFirstFamilies((loaded, total) => {
        if (!deps.isDestroyed()) deps.emit({ phase: 'buildings', progress: loadProgressFraction(loaded, total), pages: { loaded, total } });
      });
    } catch (err) {
      console.warn('Building art failed to load; settlement tiles stay terrain-only', err);
    } finally {
      deps.emit(READY_LOAD_STATE);
    }
  })();

  return { terrainReady, done };
}

/**
 * The first static family request of a renderer, as one waitable thing for `startTextureLoad`: `begin` is called with that request's
 * promise by `requestDrawnFamilies` (a view with nothing to load begins with `Promise.resolve()`), `wait` resolves or rejects with it
 * and replays the page progress it missed if the request started before anyone waited.
 */
export function createFirstRequestGate() {
  let begin!: (request: Promise<void>) => void;
  let started = false;
  let progress: ((loaded: number, total: number) => void) | undefined;
  let last: { loaded: number; total: number } | undefined;
  const settled = new Promise<void>((resolve, reject) => {
    begin = (request) => {
      started = true;
      request.then(resolve, reject);
    };
  });
  settled.catch(() => {}); // Rejected for `wait`'s caller; nobody may be waiting.
  return {
    /** True until the first request began. */
    get pending() {
      return !started;
    },
    begin,
    report(loaded: number, total: number) {
      last = { loaded, total };
      progress?.(loaded, total);
    },
    wait(onProgress: (loaded: number, total: number) => void): Promise<void> {
      progress = onProgress;
      if (last) onProgress(last.loaded, last.total);
      return settled;
    },
  };
}

/** How long an army marker takes to ease across when its leg is replaced (recall/turn-around) — see `armyPoints`. */
const ARMY_RESYNC_MS = 450;

export class HexMapRenderer {
  private app: Application | null = null;
  private detachFramePacing?: () => void;
  private world = new Container();
  private terrainBase = createSpriteLayer();
  private terrainTop = createSpriteLayer();
  // Issue: buildings-anim playback. Keyed by the same coordKey `terrainTop`'s
  // own active/pool maps use, but tracked separately since a clip's frame
  // advances every tick (advanceTopAnimations) while `terrainTop` itself is
  // only rebuilt on a cull (camera pan/zoom/rebuildTerrain) — this is what
  // survives *between* rebuilds, so a looping clip doesn't reset its phase
  // every time the camera merely moves.
  private topAnimState = new Map<string, TopAnimState>();
  /** The global animation clock in ms (advanced by `advanceTopAnimations`): where a `sharedClock` clip joins its cycle. */
  private animClockMs = 0;
  // Map animation time (ms) for the water shader and the world map's wave squiggles: real time scaled by the debug
  // `waterDebugTuning.mapAnimationSpeed`, so a slowed-down map slows everything on it together.
  private mapAnimMs = 0;
  // Pooled overlay sprites for an overlay clip's parts-only frames (see
  // `TopAnimState.overlay`) — a sibling pool to `terrainTop.pool`, kept
  // separate because these sprites aren't `terrainTop.active`'s own entries
  // (one hex's top layer can have both a base/rest sprite *and* an overlay
  // sprite alive at once).
  private topOverlayPool: Sprite[] = [];
  /**
   * Set by `forceRebuild({ transition })` right before the one `rebuildAll`
   * it triggers, and cleared right after — `syncSpriteLayer` (both layers,
   * within that single rebuild) reads it to decide whether a hex's texture
   * swap should cross-fade instead of snapping. `null` outside that window
   * means every other rebuild (camera pan/zoom, a debug-flag flip, ...)
   * behaves exactly as before this existed. See `forceRebuild`'s own doc
   * comment for why this lives on the instance rather than being threaded
   * through as a parameter: `rebuildAll` calls into `rebuildTerrain` calls
   * into `syncSpriteLayer` through several more layers of "just rebuild
   * everything" plumbing that has no other reason to know about a
   * transition at all.
   */
  private pendingTransition: { durationMs: number; delayMs?: (coord: AxialCoord) => number } | null = null;
  /**
   * Old-texture "ghost" sprites spawned by a transitioned `syncSpriteLayer`
   * for a hex whose sprite is changing texture or being removed — see
   * `spawnTransitionGhost`. Advanced once a tick (`advanceTransitionFades`,
   * called from `onTick` alongside `advanceTopAnimations`) independently of
   * whether a rebuild ran that frame, the same reason clip playback is.
   * Always fresh `Sprite` instances (one per swap), so no pooling/dedupe
   * concern the way `fadeIns` below has.
   */
  private transitionGhosts: { sprite: Sprite; container: Container; delayMs: number; durationMs: number; elapsedMs: number }[] =
    [];
  /**
   * A transitioned `syncSpriteLayer`'s top-layer fade-INs — unlike a ghost,
   * this is the hex's own live, reused/pooled sprite (its new texture is
   * already showing; only its alpha ramps 0→1), so it's keyed by that
   * sprite object rather than appended, so a second rebuild's fade-in for
   * the same still-fading sprite replaces the first instead of fighting it,
   * and so a sprite recycled back into `layer.pool` mid-fade (see
   * `syncSpriteLayer`'s removal loop) can have its entry dropped rather
   * than going on to animate whatever hex that pooled sprite gets reused
   * for next.
   */
  private fadeIns = new Map<Sprite, { delayMs: number; durationMs: number; elapsedMs: number }>();
  private terrainFlat = new Graphics();
  // The bog/grass edge border (bogEdge.ts): settlement mode only, the lowest thing drawn over the ground art.
  // Two child containers, `under` then `over`: the peat rims of every edge sit under the moss of every edge. Each
  // visible bog hex shows a pooled Graphics in each, sharing that hex's cached GraphicsContext (see rebuildBogEdges).
  private bogEdgeLayer = new Container();
  private bogEdgeUnder = new Container();
  private bogEdgeOver = new Container();
  private bogEdgeUnderPool: Graphics[] = [];
  private bogEdgeOverPool: Graphics[] = [];
  private bogEdgeCache = new Map<string, { under: GraphicsContext | null; over: GraphicsContext | null }>();
  private bogEdgeCacheKey = '';
  // The contexts the layer shows right now (what the lake mask has cut out of it).
  private bogEdgeShown: { under: GraphicsContext[]; over: GraphicsContext[] } = { under: [], over: [] };
  // World-mode wave squiggles: pooled Sprites sharing one baked squiggle texture (see bakeWaveTexture); a frame only
  // moves them (drawWaves), `rebuildWaves` syncs the pool to the visible wave points.
  private waveLayer = new Container();
  private wavePool: Sprite[] = [];
  private waveTexture: Texture | null = null;
  // docs/design/water-shader.md. Constructed in the constructor rather than
  // here because which view this is decides whether it draws a sea body at all
  // (§4.1), and `options` isn't in scope for a field initialiser.
  private waterLayer: WaterLayer;
  private waterCache: LayerCache;
  // The ground art and the bog edge fringe, shaded into one texture while nothing on them changes. Settlement mode only: world mode
  // draws terrainBase's and bogEdges' nodes directly (the cache is off there), in worldLayerOrder's own order.
  private groundCache: LayerCache;
  /** The snow pack's wind drifts over the ground art (snowDrifts.ts); made when the pack is first drawn. */
  private snowDrifts: SnowDrifts | null = null;
  /** Whether the art on the map is the snow pack's (`setWinter`). */
  private winter = false;
  // The realm wash, the borders, the troop figures' ground pools and the buildings/toppings above the water (the figures among them,
  // troopFigureLayer.ts), shaded into one texture. The clips (6 fps, all on the
  // shared 12 fps step) change their frames on every second step, so the texture is shaded then and drawn as is on the steps between.
  // Settlement mode only, like the ground cache.
  private topCache: LayerCache;
  // The art dry mask (docs/design/water-shader.md §4.4b): where the sea-hex art is not plain water. Settlement mode only.
  private waterDry = new WaterDryLayer();
  private waterDryEntries: DryEntry[] = [];
  private waterDryLoadStarted = false;
  // The river flow field (§4.4e), drawn into its own render texture next to the dry mask: where the river and bog-creek art flows.
  // Its cells solve on a worker, so a first draw leaves hexes without flow; this redraws once they have all landed.
  private riverFlow = new RiverFlowLayer({
    onCellsReady: () => {
      if (!this.destroyed) this.refreshWaterDry();
    },
  });
  private riverFlowEntries: RiverFlowEntry[] = [];
  // Bog lakes' gust (settlement mode only): the lake wet masks drawn over the lakes' bounding rect, and the mesh that shades them.
  private bogLakeLayer: BogLakeLayer;
  private bogLakeMask = new WaterDryLayer('lake');
  private bogLakeEntries: DryEntry[] = [];
  private bogLakeLoadStarted = false;
  // The world rect the current water mask was baked over — `null` until the
  // first bake. Re-baked only when the viewport leaves it (§2.2), not per
  // rebuild: a rebuild happens on every REBUILD_MOVE_THRESHOLD of camera move, the mask's own
  // margin is WATER_MASK_VIEW_MARGIN.
  private waterMaskRegionBuilt: WaterMaskRegion | null = null;
  /**
   * Whether `worldModel.isWastedRevealed()` was true for the bake that
   * produced `waterMaskRegionBuilt` — the water mask's `isLand` (baked in
   * `waterMask.worker.ts`, which has no live connection to `WorldModel`) has
   * no other way to notice the reveal flipping under it, so `maybeBakeWaterMask`
   * compares this against the model's current answer on every call and drops
   * `waterMaskRegionBuilt` (forcing a rebake) the moment they disagree —
   * otherwise a wasted island revealed after its region was last baked would
   * keep drawing the plain sea's foam/squiggle surface over now-land hexes
   * until some unrelated camera move happened to invalidate coverage anyway.
   */
  private waterMaskWastedRevealed = false;
  /**
   * `worldModel.waterMaskRevision` for the bake behind `waterMaskRegionBuilt`. The
   * mask's no-foam field depends on where the river mouths are, and its land on
   * the bog's pocket lakes, which the worker only learns from the request, so —
   * exactly like the reveal flag — `maybeBakeWaterMask` drops the recorded region
   * when the model's revision has moved (rivers and bog arrive after the first
   * bake in live mode).
   */
  private waterMaskRevision = 0;
  /**
   * Set whenever a rebuild wanted a bake but deferred it (see
   * `maybeBakeWaterMask`), and cleared by the bake that services it.
   *
   * The bake is the single most expensive thing a rebuild does — hundreds of
   * milliseconds over a zoomed-out world map — so it must not run on every
   * threshold-crossing frame of a wheel zoom or a drag, which is exactly what
   * it did: a wheel notch scales the viewport by ~10%, comfortably past the
   * mask's own margin, so every notch busted coverage and paid for a fresh
   * bake (`waterPerfStats.bakes` in the thousands for one session).
   *
   * Deliberately a flag serviced from `onTick` rather than extra work hung off
   * each gesture's own settle path. There are three of those (a drag's
   * pointerup, `noteZoomActivity`'s idle timer, `tickCameraAnim`'s completion)
   * and they can overlap: a `forceRebuild` fired by one while another gesture
   * is still running would skip the bake and then have nothing left to re-run
   * it — e.g. a stationary press-and-hold spanning the wheel-idle timeout,
   * which would leave `waterMaskRegionBuilt` null and the sea unmasked until
   * the next real pan. One flag checked every frame has no such combinations.
   */
  /**
   * The axial box of the viewport this rebuild is drawing — the *whole*
   * viewport, not the clipped scan. See `scanBoundsOfRect`.
   */
  private rebuildBounds: AxialBounds = { qMin: 0, qMax: 0, rMin: 0, rMax: 0 };
  private waterMaskDirty = false;
  /**
   * Runs the bake, on a worker where it can (see WaterMaskBaker). Constructed
   * eagerly rather than on first use so the worker's own module graph is
   * fetched and compiled while the map is still loading, instead of on the
   * first camera move that needs a mask.
   */
  private maskBaker = new WaterMaskBaker((mask, region, bakeMs, wastedRevealed, revision) => {
    if (this.destroyed) return;
    this.applyWaterMask(mask, region, bakeMs, true, wastedRevealed, revision);
  });
  private wavePoints: WavePoint[] = [];
  // Mirrors rebuildAll's local `deepFogOnly` (see isEntirelyDeepFog) so
  // onTick's per-frame drawWaves call can skip redrawing wave strokes the
  // fog mesh above them would fully hide anyway — refreshed on every
  // rebuildAll, stale (matching every other rebuild-driven field) for the
  // frames between rebuilds during a drag.
  private deepFogOnly = false;
  // The realm wash (area fill of every owned hex), kept apart from the border lines so its strength can follow the zoom through
  // the layer's own alpha (realmWashAlpha, set in applyCameraTransform) without a rebuild. Where the realm fades out toward the
  // open sea (realmBorderWaterline), the wash and line are drawn by a RealmFadeLayer beside the plain fills and strokes.
  private realmWashLayer = new Container();
  private realmWashFill = new Graphics();
  private realmWashFade = new RealmFadeLayer();
  private borderLayer = new Container();
  private borderLines = new Graphics();
  private borderFade = new RealmFadeLayer();
  // Settlement mode: one Graphics per bordered hex holding that hex's FRONT border edges, parented to `terrainTop` at
  // the hex's depth key + BORDER_FRONT_Z so they draw over the hex's own topping (+0.5 is its animation overlay) but
  // under the toppings of the hexes in front. Pooled like the bog edge graphics; unused ones are hidden on rebuild.
  // Batched with the sprites around them (`batchMode: 'batch'`): a hex's two strokes come to 280-610 vertices, over Pixi's
  // 'auto' limit of 200, and an unbatched one ends the sprite batch before and after it - two draw calls per bordered hex in
  // every shade of the top layer (docs/tech/performance.md, "Draw calls in the top layer").
  private borderFrontPool: Graphics[] = [];
  private riverLayer = new Graphics();
  private hoverLayer = new Graphics();
  // The quick build's ghosts (`setBuildGhosts`): the would-be building of the hovered hex (or of every hex of a painted wall line),
  // faded, above the ground art. Each ghost hex gets its own green or red outline here too (`applyBuildGhosts`), above the trees;
  // the hover outline skips it.
  private buildGhostLayer = new Container();
  // One sprite per ghost, pooled (wall painting shows a whole line of them); unused ones are hidden.
  private buildGhostSprites: Sprite[] = [];
  // The ghosts' hex outlines, in the ghost layer above the trees (the settlement view's hover outline lies under them).
  private buildGhostOutline = new Graphics();
  private buildGhostStates: BuildGhost[] = [];
  /** Where each ghost sprite rests (world units), by sprite index; the shake offsets them from here. */
  private buildGhostRests: { x: number; y: number }[] = [];
  private buildGhostShake: { startedAt: number; reducedMotion: boolean } | null = null;
  // zip 6a: "click to place" — a persistent (not hover-gated) pulsing glow
  // on `options.highlightCoord`, redrawn every tick since the pulse itself
  // is time-based, unlike everything else here which only redraws on a
  // cull rebuild (camera pan/zoom).
  private highlightLayer = new Graphics();
  // Whether highlightLayer holds a drawing from an earlier frame (so drawHighlight can skip idle frames).
  private highlightDrawn = false;
  // Design handoff "2a": the one-shot landfall burst, recorded by
  // `setLandfallBurst` and drawn (then dropped) by `drawHighlight` — see
  // `landfallBurstFrames`'s own doc comment for why this self-clears
  // instead of looping.
  private landfallBurst: { coord: AxialCoord; startedAt: number } | null = null;
  // L6a (docs/plans/landing-page-defects.md): the one-shot "look over here"
  // flash fired on a miss-click — see `pulseAttention`/`attentionPulseFrame`.
  // Just a start time, unlike `landfallBurst`: it boosts every currently
  // highlighted coord (`options.highlightCoord`/`highlightCoords`) at once
  // rather than drawing at one coord of its own.
  private attentionPulse: number | null = null;
  // Issue #159 part B: the composing-a-dispatch/field-order range tint —
  // every hex `setRangeOverlay` hands in, drawn as a flat translucent fill
  // (no outline), static: drawn when `setRangeOverlay` stores new hexes (not per tick), unlike
  // `armyOverlay`. Sits directly below `highlightLayer` (both immediately
  // above `terrainTop.container` — see mount()'s addChild order) so it tints
  // the tile tops the way the hover/highlight layers do; fog sits above
  // `world` entirely (see mount()'s own remarks), so this is automatically
  // hidden under fog with no extra check needed here.
  private rangeLayer = new Graphics();
  private rangeOverlay: AxialCoord[] | null = null;
  // The selected mill's reach or tower's claim (`setAreaOverlay`): the tint, the dashed border, the arrows on the highlighted hexes, the solid
  // outlines and the label. Animated from `onTick` (`drawAreaOverlay`) while its IN/OUT phase runs, drawn once when settled.
  private areaOverlayLayer = new Container();
  private areaOverlayGraphics = new Graphics();
  private areaOverlayLabel = new Text({
    text: '',
    style: {
      fontFamily: 'Outfit',
      fontWeight: '800',
      fontSize: AREA_OVERLAY_FONT_SIZE,
      fill: GOLD,
      stroke: { color: AREA_OVERLAY_NAVY, width: AREA_OVERLAY_FONT_SIZE * 0.18, join: 'round' },
    },
    resolution: 3,
  });
  private areaOverlay: AreaOverlayState | null = null;
  // The mills boosting the selected producer (`setMillSources`): a gold hex and a ground disc with the mill's share on each.
  private millSourcesGraphics = new Graphics();
  private millSourcesTexts: Text[] = [];
  private millSources: MillSourcesState | null = null;
  private hudMotion = true;
  // Construction progress dials — just stores data, drawn every tick into
  // `highlightLayer` (above the buildings) in settlement mode only.
  private constructionDials: ConstructionDial[] | null = null;
  private blockedMarkers: readonly BlockedMarker[] = NO_BLOCKED;
  // Fog v2 (docs/design/map-fog-v2.md §2.4/§4): the mist is a screen-space Pixi Mesh layer sampling the fetched mask
  // texture through a shared GLSL shader — see fog/FogMaskLayer.ts. whiteMistLayer (never-scouted mist) sits after
  // `markerLayer` — see mount()'s addChild order. It is genuinely screen-space (no `world`-transform syncing needed,
  // unlike v1's `fogWorld`), and stays in sync via setCamera on every camera change. The dark tier (out-of-sight) is a
  // filter, fog/FogDesaturateFilter.ts, on `underFogLayer` (the world and the camp paws, everything under the markers):
  // it greys the picture where the field says so. Both read one shared, world-anchored field texture (fog/FogField.ts)
  // that is rendered once, not per consumer, and only when its inputs changed (fogFieldPlan.ts).
  private fogField = new FogField();
  private whiteMistLayer = new FogMaskLayer(FOG_UNEXPLORED, this.fogField);
  private fogDesaturateFilter = new FogDesaturateFilter(this.fogField);
  // The world and the camp paws, the content the dark tier's filter greys. Unfiltered (no filter pass at all) while the
  // dark tier is off, hidden or a debug view shows the field's channels.
  private underFogLayer = new Container();
  // World mode's open-sea backdrop (seaBackdrop.ts): a screen-space quad at the bottom of underFogLayer, so the dark tier greys it too.
  private seaBackdrop = new SeaBackdrop();
  private darkTierFiltered = false;
  // The fetched (or, before the first fetch resolves, not-yet-fetched) mask
  // texture and the world-to-mask-UV placement it was decoded with — see
  // setFogMask. Null until fetchFogMask's first call resolves (or forever in
  // demo mode, which has no backend to fetch from — both layers' shader
  // already defaults an unbound mask to fully-unknown, so this is a real,
  // correct "nothing scouted yet" state, not a loading glitch).
  private fogMaskTexture: Texture | null = null;
  // The generation before `fogMaskTexture` — kept one deep so a still-fading
  // uMaskPrev never gets destroyed out from under an in-progress reveal
  // cross-fade (see setFogMask's own comment).
  private previousFogMaskTexture: Texture | null = null;
  // The whole-world coarse mask the field shader falls back to past the chunk window (setFogOverview).
  private fogOverviewTexture: Texture | null = null;
  // Eases `camera` from one position/zoom to another over time (see
  // animateCameraTo) instead of snapping — used for the founding transition
  // so the view doesn't jump.
  private cameraAnim: { from: Camera; to: Camera; startedAt: number; durationMs: number } | null = null;
  private markerLayer = new Graphics();
  // World mode's camp paws (drawCampPaws): under both fog layers, like the terrain they mark, so the fog covers them
  // the way it covers the ground (markerLayer sits above the out-of-sight fog).
  private campPawLayer = new Graphics();
  // The map's text labels (island names, settlement badges): DOM, created in mount() right after the canvas.
  private labelOverlay: MapLabelOverlay | null = null;
  /**
   * World-space Y of each island's bottom edge, for placing its name label.
   * Measuring it walks the island's whole footprint, so it is done once per
   * island and kept here, valid only for the island list it was measured from.
   */
  private islandBottomCache = new Map<string, number>();
  private islandBottomCacheFor: IslandLabel[] | null = null;
  // Issue #40 phase 2: see `setArmyOverlay` — drawn by `drawArmyOverlay` from rebuildMarkers every tick: what moves per
  // frame (markers, pick rings, the split route leg) is redrawn each time, the static part (routes, pins, targets) only when
  // `armyStaticCache` says it changed, and a pan is a single position write on its container.
  private armyOverlay: ArmyOverlayData | null = null;
  // The armies drawn as 3D figures and their ground shade (troopFigureLayer.ts): a pool layer under the tops plus one part per
  // army inside terrainTop, synced by drawArmyOverlay every tick. `simpleTroops` draws flags instead (setSimpleTroops).
  private troops = new TroopFigureLayer(TILE_W, TILE_H);
  private simpleTroops = false;
  private unitAtlas: UnitFigureAtlas | null = null;
  private unitAtlasRequested = false;
  // Issue #93/#94: the SVG marker icon set (see markerIcons.ts), drawn as
  // pooled Sprites parented to markerLayer — `Graphics` is a `Container`, so
  // they pan/zoom and fade with the rest of the marker chrome for free.
  // Null until the load resolves (and if it ever fails), which the overlay
  // draws plain vector shapes through instead of showing nothing.
  private icons: MarkerIcons | null = null;
  // The per-frame icons (army markers, the pick/route parts that move with them, ...), drawn in screen pixels.
  private movingIcons: IconSink = { pool: [], used: 0, parent: this.markerLayer };
  // The army overlay's static part (routes, pins, targets: see drawArmyOverlay) lives in its own container, a child of
  // markerLayer placed first so it draws under the pooled icons and labels. Its content is laid out in "world x zoom"
  // space and rebuilt only when the overlay, the zoom or the selection changes; a pan is one position write.
  // Draw order inside markerLayer: its own geometry (pills, ...) -> armyStatic (routes, pins, target rings) ->
  // armyFrameGraphics (what moves per frame: the split route leg, shadows, wakes, pick rings, icon-less fallbacks) ->
  // the pooled sprites and labels.
  private armyStatic = new Container();
  private armyStaticGraphics = new Graphics();
  private armyFrameGraphics = new Graphics();
  private staticIcons: IconSink = { pool: [], used: 0, parent: this.armyStatic };
  // Decides each frame whether the static part is rebuilt (the caller may change the overlay's arrays in place).
  private armyStaticCache = new ArmyStaticCache();
  private armyStaticWaypoints: { index: number; x: number; y: number }[] = [];
  private armyStaticTargets: { kind: ArmyOverlayTarget['kind']; x: number; y: number }[] = [];
  // Read back by `lastArmyOverlayFrame()` — recorded by drawArmyOverlay as it
  // draws, so it always describes the frame actually on screen.
  private armyOverlayFrame: ArmyOverlayFrame = { armies: [], waypoints: [], targets: [], iconsReady: false };
  /** The markers under the mouse pointer, topmost first (`syncArmyHover`): the first wears the hover ring. */
  private hoveredArmyIds: string[] = [];
  /** Where the topmost hovered marker was when `onArmyHover` last reported it. */
  private hoveredArmyAt: { x: number; y: number } | null = null;
  /** Touch and pen have no hover: the last tapped hex and the markers under that tap stand in for it in the fade on point. */
  private tappedTroops: { key: string; armyIds: string[] } | null = null;
  /** The tops faded for a troop figure (`syncTroopTopFades`), by hex key: their alpha now, until they are back at 1. */
  private troopTopFades = new Map<string, number>();
  // Issue #94 "keep it poll-tolerant": per army, the world-space point its
  // marker is currently drawn at, plus which leg produced it. Interpolating a
  // frozen leg is already jump-free across polls (same inputs, same answer),
  // so this only matters when the leg itself is *replaced* — a recall, a
  // turn-around, an army arriving — where the authoritative position can move
  // several hexes at once. Then the marker eases from where it was to where
  // it now belongs (ARMY_RESYNC_MS) instead of teleporting.
  /**
   * The terrain cull's army sources (`armyCullSourcesOf`), refreshed by `drawArmyOverlay` every tick. A change (an
   * army steps onto its next leg) queues one rebuild, since the cull only runs on rebuilds.
   */
  private armyCullSources: FogSource[] = [];
  private armyCullKey = '';
  private armyCullRebuildQueued = false;
  private armyPoints = new Map<
    string,
    { x: number; y: number; leg: string; resyncFrom: { x: number; y: number } | null; resyncStartedAt: number }
  >();
  // Issue #93: which draft waypoint pin (index into
  // `ArmyOverlayData.draftWaypoints`) the pointer grabbed, if any — set on
  // pointerdown over a pin instead of starting a camera pan, cleared on
  // pointerup. `lastCoordKey` suppresses repeat callbacks while the pointer
  // moves within one hex. `pointerId` ties the drag to the exact finger that
  // grabbed it, so a second finger landing during the drag (see `pinch`
  // below) can't move or release someone else's pin. `startCoordKey`/
  // `startScreen` record where the grab began, so onPointerUp can tell a tap
  // (pin never left its hex, or barely moved) from a real drag and fire
  // `onWaypointTap` instead of leaving the pin where it already was.
  private waypointDrag: {
    index: number;
    lastCoordKey: string;
    startCoordKey: string;
    startScreen: { x: number; y: number };
    pointerId: number;
  } | null = null;

  private textures: TileTextures | null = null;
  // The state last passed to `options.onLoadState` (see `MapLoadState`) —
  // reset to the correct initial value in the constructor body once
  // `this.options` is actually assigned (a 'settlement' mount starts at
  // 'terrain'; every other mode never narrates a loading state at all — see
  // `startTextureLoad` — so it starts, and stays, at 'ready').
  private loadState: MapLoadState = READY_LOAD_STATE;
  /**
   * Set once the wasted atlas pack's load has been kicked off (see
   * `maybeLoadWastedPack`), so a load is requested at most once per instance
   * — `rebuildAll` calls `maybeLoadWastedPack` on every rebuild (cheap: it's
   * a single reference check once this is set), not just the first one
   * after mount, so a reveal happening later in the session (the endboss
   * triggering while the settlement view is already open) still picks it up.
   */
  private wastedPackLoading: Promise<void> | null = null;
  /** Bumped by every `reloadArt`: art asked for before it belongs to the asset pack that was in use then and is not merged any more. */
  private artGeneration = 0;
  /** Settles when the terrain atlas `mount` asked for is in (or failed); null until mount asks for it. */
  private terrainReady: Promise<void> | null = null;
  /**
   * Set once the frozen atlas pack's load has been kicked off — same
   * once-per-instance guard as `wastedPackLoading`, see `maybeLoadFrozenPack`.
   */
  private frozenPackLoading: Promise<void> | null = null;
  /** Set once the `peak` pack's load has been kicked off — see `maybeLoadPeakPack`. */
  private peakPackLoading: Promise<void> | null = null;
  /** True once the `peak` pack is merged in: a covered hex without its frame only counts as missing art from then on. */
  private peakPackLoaded = false;

  /**
   * Whether `buildings-anim` art should be loaded/drawn — set from outside
   * via `setAnimationsEnabled` (see `useHexMapRenderer`'s wiring to
   * `animationPreference.effective`), synced onto `this.textures`/
   * `topAnimState` by `syncAnimationAtlases` (called from every `rebuildAll`,
   * same pattern as `maybeLoadWastedPack`). The animation pages are loaded
   * on demand, for the clips the settlement view draws (see
   * `requestDrawnAnimUnits`): `drawnAnimUnits` is what the last
   * `rebuildTerrain` drew, `animUnitsRequested` what has been asked of the
   * atlases since animations turned on, `wastedAnimActive` whether the
   * wasted pack's animation atlas is being fed too.
   */
  private animationsEnabled = false;
  // Water / fog motion (the player's per-device "Water motion" / "Fog drift"
  // settings, wired by useHexMapRenderer). Off means frozen in place, not
  // hidden. Default on so a bare renderer (tests, landing preview) animates
  // as it always has.
  private waterMotion = true;
  private fogMotion = true;
  private drawnAnimUnits = new Set<string>();
  /** What the last settlement `rebuildTerrain` drew: `redrawChangedArt` plans the same hexes again to see whether newly merged art changes any of it. */
  private lastTerrainPlan: { coords: AxialCoord[]; fogActive: boolean; baseEntries: Map<string, TerrainEntry>; topEntries: Map<string, TerrainEntry>; sheltered: AxialCoord[] } | null = null;
  /** The plan `redrawChangedArt` just made, handed to the `rebuildTerrain` of the rebuild it starts so the same hexes are not planned twice. */
  private freshTerrainPlan: { coords: AxialCoord[]; fogActive: boolean; plan: TerrainPlan } | null = null;
  private animUnitsRequested = new Set<string>();
  /** The art families the last settlement `rebuildTerrain` (and the build ghosts) need: `requestDrawnFamilies` asks the static family loader for the ones not asked yet. */
  private drawnFamilies = new Set<string>();
  /** Families asked of the static family loader since the last release, and those of them whose pages are not all in yet (the art of those is partial: no animation is asked for it). */
  /**
   * Families released by `releaseUndrawnFamilies` and not asked for again: a result built before the release (an animation request
   * carries the static result its clips were resolved against) can arrive after it, and must not bring their destroyed textures back.
   */
  private familiesReleased = new Set<string>();
  private familiesRequested = new Set<string>();
  private familiesPending = new Set<string>();
  /** The settlement id changed and the new view has not been drawn yet: the first rebuild once the camera has settled releases the families it does not draw. */
  private staticReleasePending = false;
  /** The first static family request of the map (the families the first view draws), for `startTextureLoad`'s `'buildings'` phase. */
  private firstFamilies = createFirstRequestGate();
  private wastedAnimActive = false;
  /**
   * Bumped on every disable. A load kicked off under an older generation
   * merges nothing when it resolves: off -> on while the first load is still
   * in flight would otherwise merge that first load's textures, which the
   * disable in between has already queued for `Assets.unload`.
   */
  private animGeneration = 0;

  private camera: Camera;
  private viewport = { width: 0, height: 0 };
  private lastBuiltCamera: Camera | null = null;
  private lastRebuildAtMs = 0;
  private cullQueued = false;
  /** The one pending re-queue of a cull the drag throttle dropped (see scheduleCull). */
  private readonly cullRetry = new CullRetry();
  private destroyed = false;

  private dragging = false;
  private dragMoved = 0;
  // The pointerId currently driving `dragging`'s single-finger pan — set by
  // startDrag, kept so a second, untracked pointer's own move/up events
  // (a stray finger, or one belonging to a pinch — see `pinch` below)
  // can't feed into or end a drag that isn't theirs.
  private dragPointerId: number | null = null;
  // Tracks any second (and further) touch pointer once one lands during a
  // drag, turning the gesture into a two-finger pinch — see the pinch branch
  // of onPointerMove and zoomBy's own doc comment.
  private pinch = new PinchTracker();
  // Set for the rest of a gesture once it ever had two fingers down, so the
  // final pointerup (whichever finger lifts last) doesn't also fire
  // handleClick — a pinch that happens to end within DRAG_CLICK_SLOP_PX
  // must not open the ring menu / found a settlement underneath it.
  private pinched = false;
  // A wheel/pinch zoom is a gesture just like a drag — a continuous stream of
  // events, each one nudging `camera.zoom` — but unlike a drag it has no
  // "up" event to end it, so it's tracked with an idle timer instead (see
  // onWheel). While it's running, `isInteracting` below de-prioritises the
  // same expensive rebuild work a drag already de-prioritises.
  private wheeling = false;
  private wheelIdleTimer: ReturnType<typeof setTimeout> | null = null;
  // Touch double-tap-to-zoom (doubleTap.ts). A touch tap is held here for
  // DOUBLE_TAP_MS before it reaches handleClick, so a second tap can still
  // turn it into a zoom instead of opening the ring menu. The timer is
  // paused while a new gesture is down (see onPointerDown) and that
  // gesture's end decides: double tap, a separate tap, or a drag/pinch that
  // drops it.
  private pendingTap: { tap: Tap; click: TapPoint; timer: ReturnType<typeof setTimeout> | null } | null = null;
  // The running double-tap zoom: `applied` is the log-zoom already handed to
  // zoomBy, so each frame applies only the difference (see tickDoubleTapZoom).
  private doubleTapZoom: { screen: { x: number; y: number }; startedAt: number; applied: number } | null = null;
  // Issue #16 "clicking elsewhere on the map with a ring open should close
  // it, not open a new one": beginDragFrom's synthetic drag (started to
  // dismiss a ring on backdrop mousedown, see beginDragFrom below) ends in
  // onPointerUp exactly like a real click when the pointer never moved —
  // this flag tells onPointerUp that particular click is the same gesture
  // that already closed the ring, so it shouldn't also reopen one.
  private suppressNextClick = false;
  // Long press on the map (`setLongPressEnabled`): off, a press behaves exactly as it always did. On, a single-pointer press that
  // stays within the tap slop for LONG_PRESS_MS fires `onLongPress`, and touch taps no longer wait out the double-tap window
  // (`handleTap`): the mode that turns this on is one where repeated taps on one spot must each count.
  private longPressEnabled = false;
  // Paint drag (`setPaintDragEnabled`): off, a press pans as it always did. On, a primary press starts a paint drag instead (checked
  // at the press only: a drag that has begun runs on whatever the switch does meanwhile).
  private paintDragEnabled = false;
  private paintDrag: { pointerId: number; origin: AxialCoord; last: AxialCoord; started: boolean; startScreen: { x: number; y: number } } | null = null;
  private longPressScreen: { x: number; y: number } | null = null;
  private longPress = new LongPressTracker(
    {
      onStart: () => this.options.onLongPressProgress?.(this.longPressScreen ? { screen: this.longPressScreen } : null),
      onCancel: () => this.options.onLongPressProgress?.(null),
      onFire: () => {
        const screen = this.longPressScreen;
        this.longPressScreen = null;
        this.options.onLongPressProgress?.(null);
        this.dropPendingTap();
        // The release that ends this press is not a tap on whatever is under it.
        this.suppressNextClick = true;
        if (screen) this.options.onLongPress?.(screen);
      },
    },
    { slopPx: DRAG_CLICK_SLOP_PX },
  );
  private lastPointer = { x: 0, y: 0 };
  private hoveredKey: string | null = null;
  /** The hover comes from an HTML marker's dial (`HoverInfo.onMarker`). */
  private hoverOnMarker = false;
  /** Mouse position in canvas px while hovering the canvas (never set for touch/pen); null otherwise. */
  private hoverPointer: { x: number; y: number } | null = null;
  /** The camera the hover was last worked out under; a camera move under a still mouse works it out again (`refreshHover`). */
  private hoverCamera: Camera | null = null;
  /** Told of every touch/pen tap on the map (canvas px) without taking it over; see `setTapObserver`. */
  private tapObserver: ((screen: { x: number; y: number }) => void) | null = null;
  /** The HTML markers over the map, for hover and click; see `setPointerTarget`. */
  private pointerTarget: PointerTarget | null = null;
  private frameObserver: (() => void) | null = null;
  /** Told whenever `constructionDialList` or `blockedMarkerList` is replaced; see `setHudListObserver`. */
  private hudListObserver: (() => void) | null = null;
  /** Screen-space circle (canvas px) of an open ring menu; markers beneath it fade out. See `setMarkerOcclusion`. */
  private markerOcclusion: OcclusionCircle | null = null;
  /** Per-badge visibility 0..1 (`markerFadeStep`), keyed by settlement id. Absent = 1. */
  private badgeVisibility = new Map<string, number>();
  /** The building HUD markers are shown over the settlement (`setSettlementBadgeCovered`): the badges fade out. */
  private settlementBadgeCovered = false;
  // Issue #16 "ring menu": while a RingMenu is open, its DOM overlay sits on
  // top of the canvas, but this renderer's own pointer tracking is a
  // window-level listener (see onPointerMove below) that keeps resolving a
  // hovered hex and drawing its highlight regardless of what's visually on
  // top — so it needs an explicit lock, not just relying on DOM hit-testing.
  private interactionLocked = false;
  // Static-preview mode (landing page): the camera is fixed to fit the whole
  // island on screen, so drag panning and wheel/pinch zoom are no-ops — but
  // unlike `interactionLocked`, clicks/taps still pass through (founding a
  // settlement must keep working). See `zoomBy` and the pan branch of
  // `onPointerMove`.
  private lockCamera = false;
  // allowPageScroll hosts: set by a pointerdown on the canvas, cleared when the pointer leaves it. While set, a plain wheel zooms (see wheelPassesToPage).
  private wheelEngaged = false;
  /** See `renderedFrames`. */
  private frames = 0;
  /** See `drawnFrames`. */
  private drawn = 0;
  // Set by whatever changes what the stage shows without Pixi's scene graph or a watched shader noticing (a texture the stage
  // samples was rendered into, the canvas was cleared by a resize, the ticker restarted); the next tick draws and clears it.
  private renderRequested = true;
  // Uniforms, shader resources and texture sources of the stage's custom shaders: Pixi's scene graph does not track them.
  private readonly shaderWatch = new ShaderStateWatch();
  // The 30 fps clock of the fog's reveal cross-fade (`motionNowMs`); see onTick.
  private readonly motionClock = new MotionClock();
  // The shared motion step (building clips, sea, river, the world map's wave squiggles, lake gusts, fog drift): 12 fps while a
  // building clip plays, 10 fps otherwise. The clips, `mapAnimMs`, `lakeClockMs` and `slowMotionNowMs` only advance on its steps.
  private readonly slowMotionClock = new MotionClock(SLOW_MOTION_STEP_MS);
  /** The lake gust's clock: `animClockMs` (the forests' clock, so the gust keeps their phase) as of the last slow-motion step. */
  private lakeClockMs = 0;
  /** `performance.now()` as of the last slow-motion step: the clock the fog's drift reads. */
  private slowMotionNowMs = performance.now();
  // The squiggles are redrawn on a slow-motion step, after a rebuild placed new ones, and when the zoom changed (their fade follows it).
  private wavesStale = true;
  private wavesDrawnAtZoom = Number.NaN;
  /** `performance.now()` as of the last 30 fps motion step: the fog's clock while a reveal cross-fade runs. */
  private motionNowMs = performance.now();
  /** The clock the fog reads (never going back when it switches between the two above). */
  private fogNowMs = 0;
  // `confineCamera` option: user input stays enabled but is clamped to these
  // limits, cached by `settlementCameraOrigin` (recomputed on every resize)
  // so a pointer move never re-measures the crop.
  private cameraTouched = false;
  private confineLimits: {
    bounds: { minX: number; maxX: number; minY: number; maxY: number };
    minZoom: number;
  } | null = null;

  private options: HexMapRendererOptions;

  constructor(options: HexMapRendererOptions) {
    this.areaOverlayLabel.visible = false;
    this.areaOverlayLayer.addChild(this.areaOverlayGraphics, this.areaOverlayLabel, this.millSourcesGraphics);
    this.options = options;
    this.bogEdgeLayer.addChild(this.bogEdgeUnder, this.bogEdgeOver);
    this.realmWashLayer.addChild(this.realmWashFill, this.realmWashFade.container);
    this.borderLayer.addChild(this.borderLines, this.borderFade.container);
    this.waterLayer = new WaterLayer(options.mode, TILE_W, TILE_H);
    this.setWinter(activeAssetPack() === 'snow');
    this.bogLakeLayer = new BogLakeLayer(TILE_W);
    // The bog lake gust shades with the water: its mask has the bog edge fringe cut out (see cutBogEdgesFromLakeMask), so it needs no
    // place of its own under the fringe. It is empty in world mode.
    const waterMeshes = [this.bogLakeLayer.mesh, this.waterLayer.mesh, this.waterLayer.river.mesh];
    this.waterCache = new LayerCache(waterMeshes, waterMeshes, () => waterDebugFlags.waterCache, 'nearest');
    // 'linear': while the stretched texture stands during a zoom, ground detail still reads.
    // The troop figures' greyed grounds lie right over the hex grounds, under everything drawn on them (troopFigureLayer.ts).
    this.groundCache = new LayerCache(
      [this.terrainBase.container, this.bogEdgeLayer, this.troops.groundGrey],
      [],
      () => this.options.mode === 'settlement' && waterDebugFlags.groundCache,
      'linear',
      () => antialiasPreference.enabled,
    );
    this.topCache = new LayerCache(
      [this.realmWashLayer, this.borderLayer, this.terrainTop.container],
      [],
      () => this.options.mode === 'settlement' && waterDebugFlags.topCache,
      'linear',
      () => antialiasPreference.enabled,
    );
    this.lockCamera = !!options.lockCamera;
    this.camera =
      options.mode === 'settlement'
        ? this.settlementCameraOrigin()
        : options.confineCamera
          ? this.worldConfinedCameraOrigin()
          : this.worldCameraOrigin();
    this.loadState = options.mode === 'settlement' ? { phase: 'terrain' } : READY_LOAD_STATE;
  }

  /** Current `MapLoadState` (see `mount()`/`startTextureLoad`) — also delivered to `options.onLoadState` on every transition. `useHexMapRenderer`'s own `loadState` ref mirrors this via that callback. */
  getLoadState(): MapLoadState {
    return this.loadState;
  }

  // Shifts the world-space centre left by `biasX` of the viewport (in world
  // units, at the given zoom) so the subject renders that much right of
  // screen centre — screenToWorld/worldToScreen (camera.ts) stay untouched
  // (still symmetric around viewport/2), this just changes *what* sits there.
  private biasedCenterX(worldX: number, zoom: number): number {
    const biasX = this.options.screenBiasX ?? 0;
    if (biasX === 0 || this.viewport.width === 0) return worldX;
    return worldX - (biasX * this.viewport.width) / zoom;
  }

  /**
   * `confineCamera` in 'world' mode: the fit camera for the hex disc of `previewRadius` around `previewCenter`
   * (the same `previewFitZoom`/`previewIslandBounds` pair the settlement preview uses), and the limits `clampCamera`
   * enforces afterwards — centre inside the disc's bounding box, zoom between the fit and just below the
   * world-to-settlement switch (a confined frame never swaps modes, see `zoomBy`).
   */
  private worldConfinedCameraOrigin(): Camera {
    const frame = worldConfineFrame(
      this.options.previewCenter ?? { q: 0, r: 0 },
      this.options.previewRadius ?? PREVIEW_ISLAND_RADIUS,
      this.viewport,
    );
    this.confineLimits = frame.limits;
    return frame.camera;
  }

  /** World mode's resting camera: on the player's settlement (the rest of the map is unexplored mist), else the hex origin. */
  private worldCameraOrigin(): Camera {
    const settlement = this.settlement();
    if (!settlement) return { x: 0, y: 0, zoom: WORLD_DEFAULT_ZOOM };
    const grid = isoGridPosition({ q: settlement.q, r: settlement.r }, TILE_W, TILE_H);
    return { x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2, zoom: WORLD_DEFAULT_ZOOM };
  }

  private settlementCameraOrigin(): Camera {
    const settlement = this.settlement();
    if (!settlement) {
      const at = this.options.previewCenter ?? { q: 0, r: 0 };
      if (this.lockCamera || this.options.confineCamera) {
        // Locked static preview (landing page): fit the whole island to the
        // current viewport instead of the fixed PREVIEW_ZOOM, so it stays
        // fully framed regardless of viewport size/aspect. Bounds match
        // zoomBy's own wheel-zoom clamp (0.05..4) — this is a framing
        // choice, not a fog-margin one, so
        // FOG_MARGIN_MIN_ZOOM/SETTLEMENT_DEFAULT_ZOOM don't apply here.
        //
        // landing-page-defects.md L4/L5: `previewCropTiles` is the exact
        // same tile set `rebuildTerrain`'s preview branch draws (the small
        // radius crop around `at`, intersected with `at`'s own landmass —
        // see that method's own doc comment for why it's an intersection,
        // not just membership or just a radius), and the camera centres on
        // *that* box's own centre rather than on `at` (the suggested plot)
        // — the plot is a scored interior grass hex, not the crop's
        // centroid, so centring on it left a gap on the short side of an
        // asymmetric crop while pushing the long side out of frame. `at`
        // still decides *which* island and *where* the crop is taken from;
        // it stops being the camera target.
        // When the preview draws past its fit radius (the showcase frame), the
        // island continues out of frame on every side, so the framing is the
        // whole hex disc around `at` (land or not), centred on `at` itself —
        // the land crop's own box would drift the camera away from wherever
        // the sea eats into the disc.
        const fitRadius = this.options.previewRadius ?? PREVIEW_ISLAND_RADIUS;
        const insetBottomPx = this.options.screenInsetBottomPx ?? 0;
        const tiles =
          previewDrawRadius(this.options) > fitRadius
            ? hexesInRadius(at, fitRadius)
            : this.options.worldModel.previewCropTiles(at, fitRadius);
        const bounds = previewIslandBounds(tiles);
        const zoom = previewFitZoom({
          tiles,
          screenBiasX: this.options.screenBiasX ?? 0,
          insetBottomPx,
          viewport: this.viewport,
          fallbackZoom: PREVIEW_ZOOM,
          minZoom: 0.05,
          maxZoom: 4,
        });
        // The confine box is the island's own land inside the fit (not the
        // whole fitted disc, which can be mostly sea), so the view's centre
        // always sits over the island.
        const land = this.options.confineCamera
          ? previewIslandBounds(this.options.worldModel.previewCropTiles(at, fitRadius))
          : null;
        this.confineLimits = land
          ? {
              bounds: {
                minX: this.biasedCenterX(land.minX, zoom),
                maxX: this.biasedCenterX(land.maxX, zoom),
                minY: land.minY + insetBottomPx / 2 / zoom,
                maxY: land.maxY + insetBottomPx / 2 / zoom,
              },
              minZoom: zoom,
            }
          : null;
        // `bounds` is only null if `at` itself has no reachable land (a
        // malformed/empty seed) — fall back to centring on the plot itself
        // rather than propagating a NaN camera.
        const centerX = bounds ? bounds.centerX : isoGridPosition(at, TILE_W, TILE_H).x + TILE_W / 2;
        const centerY = bounds ? bounds.centerY : isoGridPosition(at, TILE_W, TILE_H).y + TILE_H / 2;
        return { x: this.biasedCenterX(centerX, zoom), y: centerY + insetBottomPx / 2 / zoom, zoom };
      }
      const grid = isoGridPosition(at, TILE_W, TILE_H);
      const centerX = grid.x + TILE_W / 2;
      const centerY = grid.y + TILE_H / 2;
      return { x: this.biasedCenterX(centerX, PREVIEW_ZOOM), y: centerY, zoom: PREVIEW_ZOOM };
    }
    const grid = isoGridPosition({ q: settlement.q, r: settlement.r }, TILE_W, TILE_H);
    const center = { x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 };
    const zoom = this.zoomForFogMargin(settlement, center);
    return { x: this.biasedCenterX(center.x, zoom), y: center.y, zoom };
  }

  /**
   * Picks the initial settlement zoom so at least FOG_ZOOM_MARGIN_HEXES of white
   * (unexplored) fog is visible past the settlement's explored ring on
   * every side, without the camera ever having to pan first — the map
   * should read as continuing under fog from the very first frame, not
   * just after the player happens to drag far enough to find the edge.
   * Falls back to SETTLEMENT_DEFAULT_ZOOM before the viewport size is known
   * (constructor time) or if a wider margin would need to zoom in past it
   * (a high-level settlement's own explored ring is already generous).
   */
  private zoomForFogMargin(settlement: Settlement, center: { x: number; y: number }): number {
    if (this.viewport.width === 0 || this.viewport.height === 0) return SETTLEMENT_DEFAULT_ZOOM;

    const targetRadius = this.options.worldModel.exploredRadius(settlement) + FOG_ZOOM_MARGIN_HEXES;
    let maxDx = 0;
    let maxDy = 0;
    for (const c of hexesInRadius({ q: settlement.q, r: settlement.r }, targetRadius)) {
      const g = isoGridPosition(c, TILE_W, TILE_H);
      maxDx = Math.max(maxDx, Math.abs(g.x + TILE_W / 2 - center.x));
      maxDy = Math.max(maxDy, Math.abs(g.y + TILE_H / 2 - center.y));
    }
    if (maxDx === 0 || maxDy === 0) return SETTLEMENT_DEFAULT_ZOOM;

    const zoom = Math.min((this.viewport.width / 2) / maxDx, (this.viewport.height / 2) / maxDy);
    return Math.min(SETTLEMENT_DEFAULT_ZOOM, Math.max(FOG_MARGIN_MIN_ZOOM, zoom));
  }

  private settlement(): Settlement | undefined {
    if (!this.options.settlementId) return undefined;
    return this.options.worldModel.getSettlement(this.options.settlementId);
  }

  /**
   * Whether fog-of-war should gate what's drawn right now. True in
   * settlement mode once a settlement actually exists — zip 6a's
   * pre-founding landing-page preview has no settlement yet, and
   * `WorldModel.isExplored` would be trivially false everywhere, so fog
   * would otherwise blanket the whole preview plot (see rebuildTerrain's
   * and rebuildBorders' matching bypass). In world mode, only once
   * the local player has founded at least one settlement — before that,
   * hiding the whole map would break the onboarding flow ("click any green
   * island to make landfall": the player needs to see the world to pick a
   * spot). Once the player has a settlement of their own, the world map
   * fogs the same way the settlement view does — reusing `WorldModel`'s
   * single shared `explored`/visibility bookkeeping, so "known world" means
   * anything scouted by any settlement (this player's or a rival's), not
   * just this player's own.
   */
  private isFogActive(): boolean {
    const { mode, worldModel, playerId } = this.options;
    if (mode === 'settlement') return !!this.settlement();
    return worldModel.listSettlements().some((s) => s.ownerId === playerId);
  }

  /** §3's layer stack, by name — shared by mount() (initial child order) and setMode() (reorder on a mode switch). */
  private layersByName(): Record<WorldLayerName, Container> {
    return {
      water: this.waterCache.slot,
      terrainBase: this.terrainBase.container,
      bogEdges: this.bogEdgeLayer,
      ground: this.groundCache.slot,
      top: this.topCache.slot,
      waves: this.waveLayer,
      terrainFlat: this.terrainFlat,
      rivers: this.riverLayer,
      realmWash: this.realmWashLayer,
      borders: this.borderLayer,
      hover: this.hoverLayer,
      terrainTop: this.terrainTop.container,
      range: this.rangeLayer,
      areaOverlay: this.areaOverlayLayer,
      highlight: this.highlightLayer,
      buildGhost: this.buildGhostLayer,
    };
  }

  async mount(canvas: HTMLCanvasElement, width: number, height: number): Promise<void> {
    // The fog filter's offscreen target at the screen's size, not rounded up to powers of two (screenSizedTexturePool.ts).
    installScreenSizedTexturePool();
    const app = new Application();
    await app.init({
      canvas,
      width,
      height,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      backgroundAlpha: 0,
      // A per-device setting (antialiasPreference.ts): MSAA multiplies the fill cost of every blended pixel, which a slow renderer feels.
      antialias: antialiasPreference.enabled,
    });
    this.app = app;
    this.viewport = { width, height };
    setScreenTarget(this, { pixelWidth: app.canvas.width, pixelHeight: app.canvas.height });
    this.labelOverlay = new MapLabelOverlay(canvas, SETTLEMENT_DEFAULT_ZOOM);
    // zoomForFogMargin needs the real viewport size to pick a zoom — the
    // constructor ran before it, with viewport still {0,0}, so the camera
    // it produced there fell back to SETTLEMENT_DEFAULT_ZOOM. Redo it now
    // that the viewport is actually known.
    if (this.options.mode === 'settlement') this.camera = this.settlementCameraOrigin();

    // Attached before the texture-pack await below, not after: everything
    // these handlers touch (this.app, this.camera, this.viewport,
    // worldModel.getTile) is already set by this point, and a pointer event
    // is a one-shot DOM dispatch — the browser doesn't queue it for later,
    // so a click during the (now much larger, ~150-asset) texture load
    // would otherwise just be silently lost rather than merely delayed.
    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    // Safari on macOS reports a trackpad pinch as gesture events, not as ctrl + wheel like the other browsers.
    canvas.addEventListener('gesturestart', this.onGestureStart, { passive: false });
    canvas.addEventListener('gesturechange', this.onGestureChange, { passive: false });
    canvas.addEventListener('gestureend', this.onGestureEnd, { passive: false });
    // A tap that opens the ring menu (via onPointerUp -> handleClick, below)
    // is otherwise followed by the browser's own compatibility `click` event
    // for that touch — dispatched *after* Vue has already mounted the ring's
    // DOM, so it hit-tests against the freshly rendered ring-hub button
    // (centred exactly on the tap point) instead of the canvas, immediately
    // triggering the hub's own click handler (goUp -> close). All real
    // interaction here already goes through Pointer Events, which cover
    // touch too, so this canvas never needs the native touch/click events —
    // suppressing them via preventDefault on `touchstart` (not `pointerup`/
    // `pointerdown`: per Chromium's behaviour, only canceling the touch
    // event itself — not the pointer event derived from it — suppresses the
    // compatibility click, see RingMenu.vue's onBuildingTouchStart) removes
    // the ghost click at the source instead of trying to ignore it later.
    canvas.addEventListener('touchstart', this.onTouchStart, { passive: false });
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clearHeldKeys);

    // World mode never renders tile-art sprites (see WORLD_TERRAIN_FILL
    // above), so it has no need for building art at all — only settlement
    // mode loads it. The army/route marker icons (issues
    // #93/#94, and the ship marker added for docs/design/ship-movement.md
    // §4-5) draw in *both* modes — a fleet's journey happens mostly on open
    // water the settlement view never shows — and load alongside the small
    // terrain atlas rather than after it: six small SVGs is no reason to
    // lengthen the mount.
    //
    // Only the terrain atlas is awaited here — mount() (and its first
    // rebuildAll() below) can paint terrain-only tiles the moment that
    // small atlas resolves, rather than waiting on building art too. That
    // first rebuild finds the building families the view draws and asks for
    // their pages (`requestDrawnFamilies`); building sprites pop in page by
    // page, via redraws that reuse the sprite pool.
    // Kicked off regardless of starting mode — a world-mode mount used to
    // never load these at all (this.textures stayed null forever), which
    // was fine while mode never changed after construction, but a later
    // zoom-driven switch to settlement mode (setMode) needs them ready or
    // it renders blank until they resolve. World mode's own first paint
    // never awaits this (rebuildAll's settlement branch is the only thing
    // gated on `this.textures`), so starting the load here costs nothing on
    // the world map's own critical path.
    // Orchestration (and the terrain -> buildings -> ready MapLoadState
    // narration for the settlement-mode branch below) lives in
    // `startTextureLoad`, extracted out of mount() so it's unit-testable
    // without a canvas/Pixi Application — see its own doc comment.
    const { terrainReady, done } = startTextureLoad({
      mode: this.options.mode,
      loadTerrain: (onProgress) => loadTerrainAtlas(onProgress),
      // The whole map failing to mount because a marker icon didn't decode
      // would be a wildly disproportionate outcome — the overlay draws
      // plain vector shapes when `icons` is null (see drawArmyOverlay), so a
      // failure here costs the icon art and nothing else. Reported as a
      // warning rather than swallowed, and `lastArmyOverlayFrame().iconsReady`
      // says so too.
      loadIcons: () =>
        loadMarkerIcons().catch((err) => {
          console.warn('Map marker icons failed to load; falling back to plain shapes', err);
          return null;
        }),
      loadFirstFamilies: (onProgress) => this.firstFamilies.wait(onProgress),
      isDestroyed: () => this.destroyed,
      setTextures: (textures) => {
        this.textures = textures;
      },
      setIcons: (icons) => {
        this.icons = icons;
      },
      emit: (state) => {
        this.loadState = state;
        this.options.onLoadState?.(state);
      },
    });
    // `done`'s own rejection path is only reachable via `terrainReady`
    // rejecting first (see `startTextureLoad`), which is already observed
    // (and reported) below by whichever branch awaits/attaches to
    // `terrainReady` directly — this is only to avoid a second, unhandled
    // "rejection" warning for the same failure.
    done.catch(() => {});
    this.terrainReady = terrainReady;

    if (this.options.mode === 'settlement') {
      await terrainReady;
    } else {
      this.textures = null;
      // A failure here only ever costs the ability to *later* switch into
      // settlement mode with tile art ready (setMode's own fails-closed
      // guard keeps that safe) — world mode's own draw path never touches
      // `this.textures`, so there is nothing to fall back to besides not
      // throwing an unhandled rejection off a fire-and-forget background load.
      terrainReady
        .then(() => {
          if (!this.destroyed) this.rebuildAll();
        })
        .catch((err) => {
          console.warn('Settlement-mode textures failed to preload from the world map', err);
        });
    }
    if (this.destroyed) return;

    // §3's layer stack, as an ordered list of names so the ordering itself is
    // testable without a canvas (see `worldLayerOrder`) — the whole of §3 is
    // about where in this stack the water mesh goes, and getting it wrong is
    // silent.
    this.world.addChild(...worldLayerOrder(this.options.mode).map((name) => this.layersByName()[name]));

    // §4's layer stack: the mist quad is the only genuinely screen-space
    // `app.stage` child — everything else (terrain, borders, buildings)
    // stays nested inside `world`, camera-transformed as one. The dark tier
    // is the desaturation filter on underFogLayer (the sea backdrop quad, world and
    // camp paws, bottom to top; the backdrop is screen-space, not camera-transformed), which
    // sits under markerLayer so troop/settlement labels read as veiled by it
    // rather than floating in front; whiteMistLayer (never-scouted) sits
    // over everything, since nothing should show through ground that's never
    // been seen at all.
    this.underFogLayer.addChild(this.seaBackdrop.mesh, this.world, this.campPawLayer);
    this.underFogLayer.filterArea = fogFilterArea(this.viewport.width, this.viewport.height);
    this.seaBackdrop.resize(this.viewport.width, this.viewport.height);
    this.syncSeaBackdrop();
    app.stage.addChild(this.underFogLayer, this.markerLayer, this.whiteMistLayer.mesh);
    this.armyStatic.addChild(this.armyStaticGraphics);
    this.markerLayer.addChildAt(this.armyStatic, 0);
    this.markerLayer.addChildAt(this.armyFrameGraphics, 1);

    app.ticker.add(this.onTick);
    // The Application draws every vsync, at LOW. Draw only when something visible changed instead (renderIfChanged, same priority,
    // so it still runs after onTick and before the UTILITY work). The ticker itself keeps running.
    app.ticker.remove(app.render, app);
    app.ticker.add(this.renderIfChanged, undefined, UPDATE_PRIORITY.LOW);
    this.watchShaders();
    // See framePacing.ts: a loop whose frames outlast the vsync interval otherwise starves input and timers.
    this.detachFramePacing = attachFramePacing(app.ticker);

    this.applyCameraTransform();
    this.rebuildAll();
  }

  /** The sea backdrop is the world view's open water; the settlement view draws its own sea tiles. */
  private syncSeaBackdrop(): void {
    this.seaBackdrop.mesh.visible = this.options.mode === 'world';
  }

  resize(width: number, height: number) {
    if (!this.app) return;
    this.viewport = { width, height };
    this.app.renderer.resize(width, height);
    // Resizing clears the canvas.
    this.renderRequested = true;
    this.waterCache.invalidate();
    this.groundCache.invalidate();
    this.topCache.invalidate();
    // The filter's area is the screen rectangle (see FogDesaturateFilter): pinned so Pixi never measures the world.
    this.underFogLayer.filterArea = fogFilterArea(width, height);
    // The fog filter's target follows the canvas; the old size's targets are freed.
    setScreenTarget(this, { pixelWidth: this.app.canvas.width, pixelHeight: this.app.canvas.height });
    this.seaBackdrop.resize(width, height);
    // A locked preview must stay fit to the island on every resize/rotation —
    // unlike the normal camera, which just keeps whatever position/zoom it
    // had (re-projected onto the new viewport), a locked one has no other
    // event (no drag, no wheel) that would ever re-fit it.
    if (this.lockCamera) this.camera = this.settlementCameraOrigin();
    else if (this.options.confineCamera && (this.options.mode === 'world' || !this.settlement())) {
      // Refreshes the cached limits for the new viewport. Until the visitor
      // has moved the camera it follows the fit; afterwards it is only
      // re-clamped, so a resize doesn't throw away where they were looking.
      const origin =
        this.options.mode === 'world' ? this.worldConfinedCameraOrigin() : this.settlementCameraOrigin();
      this.camera = this.cameraTouched ? this.clampCamera(this.camera) : origin;
    }
    this.applyCameraTransform();
    this.scheduleCull();
    this.drawResized();
  }

  /** `confineCamera` clamp (identity when not confined). */
  private clampCamera(camera: Camera): Camera {
    const limits = this.confineLimits;
    return limits ? confineCamera(camera, limits.bounds, limits.minZoom) : camera;
  }

  private applyCameraTransform() {
    this.world.scale.set(this.camera.zoom);
    this.world.position.set(
      this.viewport.width / 2 - this.camera.x * this.camera.zoom,
      this.viewport.height / 2 - this.camera.y * this.camera.zoom,
    );
    this.realmWashLayer.alpha = realmWashAlpha(this.options.mode, this.camera.zoom);
    // The fog mist quad and the desaturation filter are genuinely screen-space (see the class-level comment
    // on whiteMistLayer/fogDesaturateFilter) — no transform to sync, just the raw
    // camera/viewport values their shader uses to invert screen -> world
    // itself (fogShader.ts's own screenToWorld-equivalent).
    this.fogField.setCamera(this.camera, this.viewport);
    this.notifyFogViewport();
    this.options.onCameraChange?.();
  }

  /** Once a tick, after the layers' own ticks, and on a mode switch: re-shades the cached layers that need it. True when a draw is due. */
  private updateLayerCaches(): boolean {
    if (!this.app) return false;
    const frame = { renderer: this.app!.renderer, world: this.world, viewport: this.viewport, nowMs: performance.now() };
    // Every cache updates, whatever the others return.
    const water = this.waterCache.update(frame);
    this.updateSnowDrifts(this.app.renderer);
    const ground = this.groundCache.update(frame);
    const top = this.topCache.update(frame);
    return water || ground || top;
  }

  /** What the snow pack changes besides the art: ice along the coast, wind drifts over the ground. Called in the step that swaps the art. */
  private setWinter(winter: boolean): void {
    this.winter = winter;
    this.waterLayer.setIce(winter);
  }

  /** Lays the wind drifts over the settlement view's ground while the snow art is on it, under the camera that ground is shaded with. */
  private updateSnowDrifts(renderer: Renderer): void {
    const container = this.terrainBase.container;
    const on = !(window as { __noDrifts?: boolean }).__noDrifts && this.options.mode === 'settlement';
    if (on) {
      const { world, viewport } = this;
      const cached = waterDebugFlags.groundCache;
      const margin = cached ? cacheMargin(viewport.width, viewport.height) : 0;
      const t = { x: world.position.x, y: world.position.y, scale: world.scale.x };
      this.snowDrifts ??= new SnowDrifts(TILE_W, groundSquash(TILE_W, TILE_H));
      this.snowDrifts.bake(renderer);
      if (this.lastTerrainPlan && this.snowDrifts.setSheltered(this.lastTerrainPlan.sheltered)) this.groundCache.invalidate();
      this.snowDrifts.setView(container, { x: t.x + margin, y: t.y + margin, scale: t.scale }, (cached ? coveredWorldRect : viewportWorldRect)(t, viewport.width, viewport.height));
    }
    if (on === !!container.filters?.length) return;
    container.filters = on ? [this.snowDrifts!.filter] : [];
    this.groundCache.invalidate();
  }

  /** Registers every custom shader on the stage with the watch; a shader's resources object outlives its mesh's uniform and source swaps. */
  private watchShaders() {
    const meshes = [this.whiteMistLayer.mesh];
    for (const mesh of meshes) this.shaderWatch.watch(mesh.shader!.resources, () => shownOnStage(mesh));
    this.shaderWatch.watch(this.fogDesaturateFilter.resources, () => this.darkTierFiltered && shownOnStage(this.underFogLayer));
  }

  /**
   * Draws the stage when Pixi's scene graph has pending changes, a watched shader's state differs, or something asked for a draw
   * (`renderRequested`). `shaderWatch.changed()` runs on every tick, drawn or not, so its snapshot stays current.
   */
  private renderIfChanged = () => {
    const shaders = this.shaderWatch.changed();
    if (!this.renderRequested && !shaders && !sceneHasPendingChanges(this.app!.stage)) return;
    this.renderRequested = false;
    this.drawn++;
    this.app!.render();
  };

  /** True while a resize places the markers outside the tick: their fades keep their alpha. */
  private markerFadesHeld = false;

  /** How far the markers' fades move on in this pass. */
  private markerFadeDeltaMs(): number {
    return this.app && !this.markerFadesHeld ? clampAnimationDeltaMs(this.app.ticker.deltaMS) : 0;
  }

  /** Places everything positioned in screen pixels (the HTML overlays, the markers, the label plane) from the current camera and viewport. */
  private placeOverlays() {
    // HTML overlays placed from the camera (the building HUD) follow in this same frame, so what they place is the frame Pixi
    // presents; a tick Pixi skips (framePacing) skips them too.
    this.frameObserver?.();
    // After the overlays are placed for this frame, so a marker the camera moved under the mouse counts.
    this.refreshHover();
    this.rebuildMarkers();
    // The label overlay carries the same camera in the same frame as the canvas.
    // Snapped to the device's pixels, not the canvas's render resolution: the text is the browser's, at full DPR.
    this.labelOverlay?.setPlane(this.camera, this.viewport, window.devicePixelRatio || 1);
  }

  /** Switches the dark tier's filter and the mist quad on or off for the current camera and viewport. */
  private updateFogVisibility(): { darkTierVisible: boolean; mistVisible: boolean } {
    // isFogActive() mirrors rebuildTerrain's/rebuildBorders' own bypass: no
    // settlement yet (settlement-mode preview) or the local player hasn't
    // founded one (world mode) means there's nothing to fog — without this,
    // both quads' placeholder (fully-unknown) texture would blanket a view
    // the rest of the renderer deliberately leaves unfogged.
    const fogActive = this.isFogActive();
    // The dark tier is off (no filter pass at all) while a debug view shows the field's channels: the filter would grade them.
    // No fog anywhere in view: the filter, the mist and the field render would change no pixel, so none of them runs.
    const fogInView = fogActive && this.fogInView();
    const darkTierVisible = fogInView && fogDebugFlags.maskOutOfSight && !fogDebugFlags.showRawMask && !fogDebugFlags.showEffectiveMask;
    const mistVisible = fogInView && fogDebugFlags.maskUnknown;
    this.whiteMistLayer.mesh.visible = mistVisible;
    if (darkTierVisible !== this.darkTierFiltered) {
      this.darkTierFiltered = darkTierVisible;
      this.underFogLayer.filters = darkTierVisible ? [this.fogDesaturateFilter] : [];
    }
    return { darkTierVisible, mistVisible };
  }

  /**
   * Draws the resized map at once, inside the ResizeObserver callback, so the browser never paints the new size with the old
   * frame. Left to the next tick, a phone's address bar sliding in or out showed the last frame squeezed into the new height
   * (or an empty canvas) under building markers still placed for the old one, for as long as that tick took to come.
   */
  private drawResized() {
    // Nobody sees the map: behind a cover it is drawn once by the warm-up, in a hidden tab when the ticker starts again.
    if (document.hidden || this.covered) {
      this.coveredWarmup.request();
      return;
    }
    // This frame's tick has already moved the fades on.
    this.markerFadesHeld = true;
    this.placeOverlays();
    this.markerFadesHeld = false;
    this.updateLayerCaches();
    const { darkTierVisible, mistVisible } = this.updateFogVisibility();
    if (darkTierVisible || mistVisible) this.fogField.update(this.app!.renderer);
    this.renderIfChanged();
  }

  private onTick = () => {
    this.frames++;
    this.options.worldModel.tick();
    // Building clips, water, lake gusts and fog drift share one step (MotionClock): a tick that is not a step leaves them as they
    // are, so it draws only if something else changed. Everything else below (camera, markers, fades,
    // hover, the fog's reveal cross-fade) runs per tick.
    const motionDelta = this.motionClock.step(this.app!.ticker.deltaMS);
    // 12 fps while a building clip plays (the clips' 6/4/12 fps land on whole steps), 10 fps otherwise.
    this.slowMotionClock.setStepMs(this.topAnimState.size > 0 ? CLIP_MOTION_STEP_MS : SLOW_MOTION_STEP_MS);
    const waterDelta = this.slowMotionClock.step(this.app!.ticker.deltaMS);
    // waterDebugTuning.mapAnimationSpeed: debug playback speed of every map animation (1 ships), so they all slow down together.
    if (waterDelta !== null) this.mapAnimMs += waterDelta * waterDebugTuning.mapAnimationSpeed;
    if (motionDelta !== null) this.motionNowMs = performance.now();
    if (waterDelta !== null) {
      // While clips play, they advance by whole 12 fps steps (wholeSteps), so a 6 fps clip changes frame on every second step.
      const clipDelta = clampAnimationDeltaMs(waterDelta);
      this.advanceTopAnimations((this.topAnimState.size > 0 ? wholeSteps(clipDelta) : clipDelta) * waterDebugTuning.mapAnimationSpeed);
      this.lakeClockMs = this.animClockMs;
      this.slowMotionNowMs = performance.now();
    }
    this.advanceTransitionFades(clampAnimationDeltaMs(this.app!.ticker.deltaMS));
    this.tickBuildGhostShake();
    // Feeds the 'auto' animation governor (animationPreference.ts) — in both
    // modes, not just settlement: the governor is measuring this device's
    // general Pixi frame rate (worldModel.tick, fog, markers, the camera
    // transform), not specifically building-clip cost, so a world-map
    // session still warms up a useful measurement rather than starting from
    // zero the moment the player first opens a settlement. Dropped while the
    // tab is hidden by animationPreference.feedFrame itself.
    // Not a warm-up tick under a cover (coveredWarmup): its delta is no frame interval of this device.
    if (this.app!.ticker.started) animationPreference.feedFrame(performance.now(), this.app!.ticker.deltaMS);
    // Every camera move of this tick comes before the markers: they are drawn in screen pixels from this.camera, so
    // drawing them first would leave them a frame behind the world (a pointer drag moves the camera before the tick).
    this.tickKeyPan();
    this.tickCameraAnim();
    this.tickDoubleTapZoom();
    this.placeOverlays();
    // Issue #16 "ring menu": the settlement name badge (rebuildSettlementLabels,
    // below) floats right where the ring's own bubbles/track need to sit, so the
    // ring's own CSS z-index/opacity tricks don't reach it. `interactionLocked` is
    // already the "a ring is open" signal (see setInteractionLocked); ease the
    // whole marker layer's alpha, and the label overlay's opacity with it, toward
    // hidden/shown off that same flag rather than snapping.
    // easeAlpha (alphaEase.ts) lands exactly on the target, so the map stops redrawing once the fade is done.
    const targetMarkerAlpha = this.interactionLocked ? 0 : 1;
    this.markerLayer.alpha = easeAlpha(this.markerLayer.alpha, targetMarkerAlpha, this.app!.ticker.deltaMS, MARKER_FADE_MS);
    // The labels are HTML above the canvas, so the mist cannot cover them.
    this.labelOverlay?.setOpacity(this.fogCoversMap ? 0 : this.markerLayer.alpha);
    // Crossfade back in after a zoom-driven mode switch dropped this.world
    // to alpha 0 (see zoomBy), with zoomTransitionTuning.fadeMs as its time constant.
    if (this.world.alpha < 1) {
      this.world.alpha = easeAlpha(this.world.alpha, 1, this.app!.ticker.deltaMS, zoomTransitionTuning.fadeMs);
    }
    if (this.options.mode === 'world' && !this.deepFogOnly && waterDebugFlags.legacyWaveSquiggles) {
      if (waterDelta !== null || this.wavesStale || this.camera.zoom !== this.wavesDrawnAtZoom) this.drawWaves();
    }
    // Not drawing them this frame costs nothing, and a stale reading of what
    // they used to cost would be worse than no reading.
    else fogPerfStats.waveDrawMs = 0;
    // The settle path for a bake a gesture deferred (see waterMaskDirty). One
    // check per frame, and it can only ever do work on the first frame after
    // the gesture that owes it ends.
    if (this.waterMaskDirty && !this.dragging && !this.wheeling && !this.keyPanning) this.maybeBakeWaterMask();
    this.waterLayer.tick(this.mapAnimMs);
    this.bogLakeLayer.tick(this.lakeClockMs);
    if (this.updateLayerCaches()) this.renderRequested = true;
    const { darkTierVisible, mistVisible } = this.updateFogVisibility();
    if (darkTierVisible) this.fogDesaturateFilter.setTuning(
        fogDebugTuning,
        this.options.mode === 'world' ? fogDebugTuning.worldDesaturate : fogDebugTuning.desaturate,
      );
    const debug = {
      warpEnabled: fogDebugFlags.warp,
      showRawMask: fogDebugFlags.showRawMask,
      showEffectiveMask: fogDebugFlags.showEffectiveMask,
    };
    this.fogField.setDebug(debug);
    // The drift steps with the slow motion; a reveal cross-fade (founding, §2.6) runs per motion step so it stays smooth.
    this.fogNowMs = Math.max(this.fogNowMs, this.fogField.revealing ? this.motionNowMs : this.slowMotionNowMs);
    this.fogField.tick(this.fogNowMs, fogDebugFlags.drift && this.fogMotion, fogDebugTuning.driftSpeed * waterDebugTuning.mapAnimationSpeed);
    // The field's own textures are what the fog quad and filter sample: re-rendering them changes the stage without touching it.
    if ((darkTierVisible || mistVisible) && this.fogField.update(this.app!.renderer)) this.renderRequested = true;
    this.drawHighlight();
    this.drawAreaOverlay();
    this.drawMillSources();
  };

  /**
   * Eases from the founding transition's start camera to its target (see
   * animateCameraTo) — zip 6a: the landing page's founding moment should
   * read as the camera settling into place while the fog reveals via its own
   * cross-fade (FogField.setMaskTexture, §2.6), not an instant jump.
   */
  private tickCameraAnim() {
    const anim = this.cameraAnim;
    if (!anim) return;
    const t = Math.min(1, (performance.now() - anim.startedAt) / anim.durationMs);
    const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // easeInOutCubic
    this.camera = {
      x: anim.from.x + (anim.to.x - anim.from.x) * eased,
      y: anim.from.y + (anim.to.y - anim.from.y) * eased,
      zoom: anim.from.zoom + (anim.to.zoom - anim.from.zoom) * eased,
    };
    this.applyCameraTransform();
    if (t >= 1) {
      this.cameraAnim = null;
      this.forceRebuild();
    } else {
      this.scheduleCull();
    }
  }

  /**
   * Eases the camera from its current position/zoom to `target` instead of
   * snapping — used when a settlement is first founded (see updateOptions),
   * so the preview-to-settlement transition reads as one continuous motion.
   */
  private animateCameraTo(target: Camera, durationMs: number) {
    this.cameraAnim = { from: { ...this.camera }, to: target, startedAt: performance.now(), durationMs };
  }

  /**
   * Shows the area of the selected building (a radius-boost mill's reach, see `millReachFor`, or a tower's claim, see `towerAreaFor`):
   * the tinted hexes, a dashed border, an arrow on every highlighted hex, solid outlines and `label` on the border. New data plays the IN animation (replacing what was shown); null plays
   * OUT and then clears. Setting what is already shown changes nothing.
   */
  setAreaOverlay(data: AreaOverlayData | null) {
    const shown = this.areaOverlay;
    if (!data) {
      if (shown && shown.phase === 'in') this.areaOverlay = { ...shown, phase: 'out', startedAt: performance.now(), settled: false };
      return;
    }
    const key = areaOverlayKey(data);
    if (shown && shown.key === key && shown.phase === 'in') return;
    const loop = borderLoopFrom(hexUnionOutline([data.origin, ...data.area], TILE_W, TILE_H));
    const arrows = data.highlighted.map((coord) => {
      const grid = isoGridPosition(coord, TILE_W, TILE_H);
      const centre = { x: grid.x + TILE_W / 2, y: grid.y + TILE_CENTER_Y_OFFSET };
      return { coord, at: borderFractionNear(loop, centre) };
    });
    this.areaOverlay = {
      key,
      data,
      loop,
      halves: [halfPolyline(loop, 1), halfPolyline(loop, -1)],
      outlineHalves: data.outlines.map((hexes) => {
        const outline = borderLoopFrom(hexUnionOutline(hexes, TILE_W, TILE_H));
        return [halfPolyline(outline, 1), halfPolyline(outline, -1)];
      }),
      arrows,
      label: data.label ? labelPlacement(loop, AREA_OVERLAY_FONT_SIZE * 0.75) : null,
      phase: 'in',
      startedAt: performance.now(),
      settled: false,
    };
    this.areaOverlayLabel.text = data.label ?? '';
  }

  /** Redraws the area overlay while its IN/OUT phase runs; once settled it stays as drawn (`setMode` forces a redraw). */
  private drawAreaOverlay(force = false) {
    const state = this.areaOverlay;
    if (!state) return;
    if (state.settled && !force) return;
    const frame = areaOverlayFrame(performance.now() - state.startedAt, state.phase, state.arrows, !this.hudMotion);
    const g = this.areaOverlayGraphics;
    g.clear();
    if (state.phase === 'out' && frame.done) {
      this.areaOverlay = null;
      this.areaOverlayLabel.visible = false;
      return;
    }
    const data = state.data;
    const boosted = new Set(data.highlighted.map((c) => `${c.q},${c.r}`));
    for (const c of data.area) {
      if (boosted.has(`${c.q},${c.r}`)) continue;
      for (const piece of this.hexOutline(c, 0).fill) g.poly(piece.flatMap((p) => [p.x, p.y])).fill({ color: GOLD, alpha: AREA_OVERLAY_TINT_ALPHA * frame.tintAlpha });
    }
    const boostedFill = AREA_OVERLAY_TINT_ALPHA * frame.tintAlpha + (AREA_OVERLAY_BOOSTED_ALPHA - AREA_OVERLAY_TINT_ALPHA) * frame.outlineAlpha;
    for (const c of data.highlighted) {
      drawHexOutline(g, this.hexOutline(c, AREA_OVERLAY_OUTLINE_WIDTH), GOLD, boostedFill, AREA_OVERLAY_OUTLINE_WIDTH, GOLD, frame.outlineAlpha);
    }
    this.drawAreaOverlayBorder(state, frame);
    this.drawAreaOverlayLines(state, frame);
    state.arrows.forEach((arrow, i) => this.drawAreaOverlayArrow(arrow.coord, frame.arrows[i]!));
    this.positionAreaOverlayLabel(state.label, frame);
    if (frame.done) state.settled = true;
  }

  private drawAreaOverlayBorder(state: AreaOverlayState, frame: AreaOverlayFrame) {
    if (frame.border <= 0) return;
    for (const half of state.halves) {
      for (const dash of dashPolyline(polylineUpTo(half, frame.border), AREA_OVERLAY_DASH_ON, AREA_OVERLAY_DASH_OFF)) {
        this.areaOverlayGraphics.moveTo(dash[0]!.x, dash[0]!.y);
        for (const p of dash.slice(1)) this.areaOverlayGraphics.lineTo(p.x, p.y);
      }
    }
    this.areaOverlayGraphics.stroke({ width: AREA_OVERLAY_BORDER_WIDTH, color: GOLD, alpha: 1, cap: 'round', join: 'round' });
  }

  /** The solid outlines (a tower's line of sight) draw with the same progress as the dashed border. */
  private drawAreaOverlayLines(state: AreaOverlayState, frame: AreaOverlayFrame) {
    if (frame.border <= 0 || state.outlineHalves.length === 0) return;
    for (const halves of state.outlineHalves) {
      for (const half of halves) {
        const part = polylineUpTo(half, frame.border);
        if (part.length < 2) continue;
        this.areaOverlayGraphics.moveTo(part[0]!.x, part[0]!.y);
        for (const p of part.slice(1)) this.areaOverlayGraphics.lineTo(p.x, p.y);
      }
    }
    this.areaOverlayGraphics.stroke({ width: AREA_OVERLAY_LINE_WIDTH, color: AREA_OVERLAY_LINE_COLOR, alpha: 1, cap: 'round', join: 'round' });
  }

  /**
   * The flat ground disc (navy ellipse, gold ring) lying on the hex, squashed by the ground perspective, scaled by `pop`.
   * Returns its centre and unit (the ring's disc has radius 12 units), or null while it is not visible.
   */
  private drawMillGroundDisc(g: Graphics, coord: AxialCoord, pop: { alpha: number; scale: number }) {
    if (pop.alpha <= 0 || pop.scale <= 0) return null;
    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    const cx = grid.x + TILE_W / 2;
    const cy = grid.y + this.topFaceDrop(coord) + TILE_CENTER_Y_OFFSET;
    const unit = ((TILE_W * AREA_OVERLAY_ARROW_DIAMETER) / 2 / 12) * pop.scale;
    const rx = 12 * unit;
    const ry = rx * AREA_OVERLAY_GROUND_SQUASH;
    g.ellipse(cx, cy, rx, ry).fill({ color: AREA_OVERLAY_NAVY, alpha: 0.55 * pop.alpha });
    g.ellipse(cx, cy, rx, ry).stroke({ width: rx * 0.09, color: GOLD, alpha: pop.alpha });
    return { cx, cy, unit };
  }

  /** A flat arrow in a ring lying on the hex, pointing up the map. */
  private drawAreaOverlayArrow(coord: AxialCoord, pop: { alpha: number; scale: number }) {
    const disc = this.drawMillGroundDisc(this.areaOverlayGraphics, coord, pop);
    if (!disc) return;
    const { cx, cy, unit } = disc;
    this.areaOverlayGraphics.poly(AREA_OVERLAY_ARROW.flatMap(([x, y]) => [cx + x * unit, cy + y * unit * AREA_OVERLAY_GROUND_SQUASH])).fill({ color: GOLD, alpha: pop.alpha });
  }

  /**
   * Marks the mills that boost the selected producer (see `boostingMillsFor`): a gold hex and a ground disc with its share on each.
   * New sources play the IN pop (replacing what was shown); null plays OUT and then clears. Same motion rules as `setAreaOverlay`.
   */
  setMillSources(data: MillSourcesData | null) {
    const shown = this.millSources;
    if (!data || data.sources.length === 0) {
      if (shown && shown.phase === 'in') this.millSources = { ...shown, phase: 'out', startedAt: performance.now(), settled: false };
      return;
    }
    const key = millSourcesKey(data);
    if (shown && shown.key === key && shown.phase === 'in') return;
    const n = data.sources.length;
    this.millSources = {
      key,
      data,
      items: data.sources.map((_, i) => ({ at: n > 1 ? i / (n - 1) : 0 })),
      phase: 'in',
      startedAt: performance.now(),
      settled: false,
    };
  }

  /** The currently shown source mill under the client point (`clientX`/`clientY`), or null. A mill on its way out is not one. */
  millSourceAt(client: { x: number; y: number }): AxialCoord | null {
    const state = this.millSources;
    if (!state || state.phase !== 'in') return null;
    const screen = this.clientToCanvas(client.x, client.y);
    if (!screen) return null;
    const coord = this.hexAtPointer(screen).coord;
    return state.data.sources.find((s) => s.coord.q === coord.q && s.coord.r === coord.r)?.coord ?? null;
  }

  private drawMillSources(force = false) {
    const state = this.millSources;
    if (!state) return;
    if (state.settled && !force) return;
    const frame = areaOverlayFrame(performance.now() - state.startedAt, state.phase, state.items, !this.hudMotion);
    const g = this.millSourcesGraphics;
    g.clear();
    const texts = this.millSourcesTexts;
    texts.forEach((t) => (t.visible = false));
    if (state.phase === 'out' && frame.done) {
      this.millSources = null;
      return;
    }
    const sources = state.data.sources;
    const fill = AREA_OVERLAY_BOOSTED_ALPHA * frame.tintAlpha;
    for (const { coord } of sources) {
      drawHexOutline(g, this.hexOutline(coord, AREA_OVERLAY_OUTLINE_WIDTH), GOLD, fill, AREA_OVERLAY_OUTLINE_WIDTH, GOLD, frame.outlineAlpha);
    }
    sources.forEach((source, i) => {
      const pop = frame.arrows[i]!;
      const disc = this.drawMillGroundDisc(g, source.coord, pop);
      if (!disc) return;
      let text = texts[i];
      if (!text) {
        text = new Text({
          text: '',
          style: {
            fontFamily: 'Outfit',
            fontWeight: '800',
            fontSize: AREA_OVERLAY_FONT_SIZE * 0.6,
            fill: GOLD,
          },
          resolution: 3,
        });
        text.anchor.set(0.5);
        this.areaOverlayLayer.addChild(text);
        texts[i] = text;
      }
      text.text = source.label;
      text.visible = true;
      text.position.set(disc.cx, disc.cy);
      // Lies on the ground like the disc: squashed in y by the same perspective.
      text.scale.set(pop.scale, pop.scale * AREA_OVERLAY_GROUND_SQUASH);
      text.alpha = pop.alpha;
    });
    if (frame.done) state.settled = true;
  }

  private positionAreaOverlayLabel(placement: LabelPlacement | null, frame: AreaOverlayFrame) {
    const text = this.areaOverlayLabel;
    if (!placement || frame.label.alpha <= 0 || frame.label.scale <= 0) {
      text.visible = false;
      return;
    }
    text.visible = true;
    text.anchor.set(0.5);
    text.position.set(placement.x, placement.y);
    text.rotation = placement.rotation;
    text.scale.set(frame.label.scale);
    text.alpha = frame.label.alpha;
  }

  /** Issue #159 part B: a flat white wash over every hex in range — fill only, no outline. Static: redrawn only when `setRangeOverlay` changes the hexes. */
  private drawRangeOverlay() {
    this.rangeLayer.clear();
    const hexes = this.rangeOverlay;
    if (!hexes || hexes.length === 0) return;

    for (const at of hexes) {
      for (const piece of this.hexOutline(at, 0).fill) this.rangeLayer.poly(piece.flatMap((p) => [p.x, p.y])).fill({ color: RANGE_TINT_COLOR, alpha: RANGE_TINT_ALPHA });
    }
  }

  private drawHighlight() {
    const coords = [
      ...(this.options.highlightCoord ? [this.options.highlightCoord] : []),
      ...(this.options.highlightCoords ?? []),
    ];
    // Nothing to animate: clear once (when something was shown) and then skip the whole frame's work.
    if (coords.length === 0 && this.attentionPulse === null && !this.landfallBurst) {
      if (this.highlightDrawn) {
        this.highlightLayer.clear();
        this.highlightDrawn = false;
      }
      return;
    }
    this.highlightLayer.clear();
    this.highlightDrawn = true;
    const now = performance.now();
    // L6a: self-clears exactly like `landfallBurst` below once the flash has
    // run its full duration, so a stale pulse never lingers as dead state.
    // (Checked against the duration directly, not against `attention === 0`
    // — that's also true at t=0, the instant `pulseAttention()` fires, which
    // would otherwise clear the flash before it ever got drawn.)
    const attention = this.attentionPulse !== null ? attentionPulseFrame(now, this.attentionPulse) : 0;
    if (this.attentionPulse !== null && now - this.attentionPulse >= ATTENTION_PULSE_DURATION_MS) {
      this.attentionPulse = null;
    }
    if (coords.length > 0) {
      const pulse = (Math.sin(now / 420) + 1) / 2; // 0..1
      const ripples = plotRippleFrames(now);
      for (const at of coords) {
        const grid = isoGridPosition(at, TILE_W, TILE_H);
        const strokeWidth = 3 + pulse * 1.5 + attention * 3;
        const outline = this.hexOutline(at, strokeWidth);
        const cx = grid.x + TILE_W / 2;
        const cy = grid.y + outline.drop + TILE_CENTER_Y_OFFSET;
        // Chat1: "raise the plot-pulse floor so the glowing hexes never fade
        // to near-invisible" — the fill/stroke alpha ranges below no longer
        // touch 0 at the pulse's low point. `attention` layers L6a's
        // miss-click flash on top of that same floor rather than replacing
        // it — see `attentionPulseFrame`'s own comment.
        drawHexOutline(
          this.highlightLayer,
          outline,
          GOLD,
          Math.min(1, 0.22 + pulse * 0.18 + attention * 0.4),
          strokeWidth,
          GOLD,
          Math.min(1, 0.7 + pulse * 0.3 + attention * 0.3),
        );
        for (const ring of ripples) {
          this.highlightLayer
            .ellipse(cx, cy, (TILE_W / 2) * ring.scale, (TILE_H / 2) * ring.scale)
            .stroke({ width: 3, color: GOLD, alpha: ring.alpha });
        }
      }
    }
    if (this.landfallBurst) {
      const { coord, startedAt } = this.landfallBurst;
      const bursts = landfallBurstFrames(now, startedAt);
      if (bursts.length === 0) {
        this.landfallBurst = null;
      } else {
        const grid = isoGridPosition(coord, TILE_W, TILE_H);
        const cx = grid.x + TILE_W / 2;
        const cy = grid.y + TILE_CENTER_Y_OFFSET;
        for (const ring of bursts) {
          this.highlightLayer
            .ellipse(cx, cy, (TILE_W / 2) * ring.scale, (TILE_H / 2) * ring.scale)
            .stroke({ width: 4, color: 0xffffff, alpha: ring.alpha });
        }
      }
    }
  }

  /**
   * A backgrounded tab still runs Pixi's `requestAnimationFrame`-driven
   * ticker (rAF just gets throttled by the browser, not stopped), so
   * building clips, the marker layer's fade and worldModel.tick() kept
   * doing real work for a tab nobody could see. Stopping the ticker
   * outright on `document.hidden` (mount()/destroy() add/remove this) and
   * restarting it on return removes that cost entirely rather than just
   * slowing it down — deliberately keyed off tab visibility, not window
   * focus/blur: an unfocused-but-visible tab (e.g. a second monitor) must
   * keep animating normally.
   *
   * The ticker also stops while something opaque covers the whole map
   * (`setCovered`, e.g. the fullscreen phone route modal): rendering frames
   * nobody can see costs CPU/GPU/battery. Both reasons feed one decision in
   * `updateTickerRunning` so neither can restart a ticker the other stopped.
   * Content that arrives while covered (the first mount, atlas pages,
   * rebuilds) is still drawn once via `coveredWarmup`, so shaders and
   * textures upload behind the cover instead of in the first frame after it.
   */
  private onVisibilityChange = () => {
    this.updateTickerRunning();
  };

  private covered = false;

  private coveredWarmup = new CoveredWarmup({
    isCovered: () => this.covered && !document.hidden && !!this.app && !this.destroyed,
    // A whole tick, not just a render: onTick builds the fog field and filters the first frame after the cover would otherwise compile.
    render: () => {
      const before = this.frames;
      this.app?.ticker.update();
      return this.frames !== before;
    },
    requestFrame: (cb) => requestAnimationFrame(cb),
    cancelFrame: (id) => cancelAnimationFrame(id),
  });

  /** Tells the renderer an opaque surface fully hides (true) or no longer hides (false) the map. */
  setCovered(covered: boolean) {
    this.covered = covered;
    this.updateTickerRunning();
  }

  private updateTickerRunning() {
    if (!this.app) return;
    if (document.hidden || this.covered) {
      this.app.ticker.stop();
      this.coveredWarmup.request();
    } else {
      this.app.ticker.start();
      // The canvas may have been cleared or dropped while it was hidden: draw the first frame back.
      this.renderRequested = true;
    }
  }

  private onTouchStart = (e: TouchEvent) => {
    if (this.options.allowPageScroll) return;
    e.preventDefault();
  };

  private onPointerDown = (e: PointerEvent) => {
    // Normally unreachable while a ring is open — its backdrop overlay
    // covers the whole canvas, so a real pointerdown there hits the
    // backdrop's own handler instead of this canvas-scoped listener — but
    // kept as a defensive guard rather than relying on that DOM layering.
    if (this.interactionLocked) return;
    this.wheelEngaged = true;
    // A second finger landing while a pin drag is in progress is ignored
    // entirely, rather than cancelled over into a pinch: onWaypointMove has
    // already written the pin's position to the store per hex it crossed,
    // so there is no clean "revert" to hand off to — simplest and safest is
    // to let the first finger keep driving the pin and drop the second.
    if (this.waypointDrag) return;
    if (this.pinch.count === 0) {
      this.doubleTapZoom = null;
      this.pausePendingTap();
      // Issue #93 "drag to move a placed waypoint": a pointerdown that lands
      // on a draft pin grabs *that pin* rather than starting a camera pan —
      // the two gestures are the same input, so the pin has to win the
      // hit-test first or there is no way to correct a mis-clicked hex
      // except undoing back to it.
      const screen = this.pointerScreen(e);
      const grabbed = this.draftWaypointAt(screen, e.pointerType);
      if (grabbed !== null && screen) {
        this.dropPendingTap();
        const startCoordKey = coordKey(this.armyOverlay!.draftWaypoints[grabbed]);
        this.waypointDrag = {
          index: grabbed,
          lastCoordKey: startCoordKey,
          startCoordKey,
          startScreen: screen,
          pointerId: e.pointerId,
        };
        this.setHoveredCoord(null);
        this.setCursor('grabbing');
        return;
      }
      if (this.paintDragEnabled && screen && e.pointerType === 'mouse' && e.button === 0) {
        this.dropPendingTap();
        const origin = this.hexAtPointer(screen).coord;
        this.paintDrag = { pointerId: e.pointerId, origin, last: origin, started: false, startScreen: screen };
        this.setHoveredCoord(null);
        return;
      }
      this.startDrag(e);
      if (this.longPressEnabled && screen && (e.pointerType !== 'mouse' || e.button === 0)) {
        this.longPressScreen = screen;
        this.longPress.start({ x: e.clientX, y: e.clientY });
      }
      return;
    }
    // A drag (or an existing pinch) is already in progress and another
    // finger just landed — join it as (or add to) a pinch. See the pinch
    // branch of onPointerMove and zoomBy's own doc comment.
    this.longPress.cancel();
    this.pinch.down(e.pointerId, { x: e.clientX, y: e.clientY });
    this.setHoveredCoord(null);
    this.pinched = true;
  };

  /** Pointer position relative to the canvas — the space `hexCenterScreen`/`toScreen` report in. */
  private pointerScreen(e: PointerEvent): { x: number; y: number } | null {
    return this.clientToCanvas(e.clientX, e.clientY);
  }

  /**
   * Viewport (client) coordinates -> canvas layout pixels, the space
   * `this.viewport` and the camera maths live in. A plain
   * `client - rect.left` is only right when the canvas is laid out 1:1; under
   * a CSS `zoom` on an ancestor (the docs pages' `.docs-scale` on big
   * monitors) `getBoundingClientRect()` and the pointer both report zoomed
   * pixels while `offsetWidth` stays unzoomed, so every hit-test landed
   * `zoom` times too far from the canvas origin. Dividing by that ratio
   * undoes it (and is exactly 1 everywhere else).
   */
  private clientToCanvas(clientX: number, clientY: number): { x: number; y: number } | null {
    const canvas = this.app?.canvas;
    if (!canvas) return null;
    return clientToCanvasPoint(
      { x: clientX, y: clientY },
      canvas.getBoundingClientRect(),
      { width: canvas.offsetWidth, height: canvas.offsetHeight },
    );
  }

  /**
   * Index of the draft waypoint pin under a screen point, or null. Hit-tested
   * against the pins' own drawn screen positions (a fixed-size marker, like
   * everything else in `markerLayer`) rather than against the hexes under
   * them, so grabbing a pin stays equally easy at every zoom level.
   */
  private draftWaypointAt(screen: { x: number; y: number } | null, pointerType?: string): number | null {
    // docs/design/ship-movement.md §5: a fleet's draft waypoints drag the
    // same way at world zoom as at settlement zoom — water crossings are
    // routed on the world map, not the settlement one.
    const waypoints = this.armyOverlay?.draftWaypoints;
    if (!screen || !waypoints?.length) return null;
    let best: number | null = null;
    // A 16px grab radius is finger-hostile — a touch pointer gets a bigger
    // one so tapping a pin to remove it (or starting a drag) is reliable,
    // while mouse behaviour (and hover-cursor hit-testing, which never
    // passes a pointerType) stays exactly as before.
    let bestDistance = waypointGrabRadiusPx(pointerType);
    waypoints.forEach((c, i) => {
      const p = this.hexCenterScreen(c);
      const distance = Math.hypot(p.x - screen.x, p.y - screen.y);
      // `<=` so a later pin wins a tie: pins are drawn in route order, so the
      // last one drawn is the one visually on top where two overlap.
      if (distance <= bestDistance) {
        best = i;
        bestDistance = distance;
      }
    });
    return best;
  }

  private setCursor(cursor: string) {
    const canvas = this.app?.canvas;
    if (canvas && canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  }

  // Issue #16 "ring menu": a mousedown on the ring's own backdrop (i.e.
  // outside any bubble) closes the ring — see RingMenu.vue's
  // outsidePointerDown emit — and the caller re-fires that same PointerEvent
  // in here so the drag it started keeps going, instead of the player
  // needing a second, separate mousedown to start panning the map.
  beginDragFrom(e: PointerEvent, opts: { suppressClick?: boolean } = {}) {
    this.interactionLocked = false;
    this.suppressNextClick = !!opts.suppressClick;
    this.startDrag(e);
  }

  private startDrag(e: PointerEvent) {
    this.dragging = true;
    this.dragMoved = 0;
    this.dragPointerId = e.pointerId;
    this.pinched = false;
    this.pinch.clear();
    this.pinch.down(e.pointerId, { x: e.clientX, y: e.clientY });
    this.lastPointer = { x: e.clientX, y: e.clientY };
    // The hover tooltip otherwise stays pinned to whatever hex was last
    // hovered while the player drags the camera underneath it — onPointerMove
    // skips updateHover entirely while dragging, so nothing would clear it
    // on its own until the drag ends over a different hex.
    this.setHoveredCoord(null);
  }

  /** Issue #16 "ring menu": disable hover highlighting/tooltip and zoom
   *  while a RingMenu is open — its bubbles float on top of the canvas, but
   *  this renderer's own hover/wheel tracking doesn't otherwise know a menu
   *  is up (see the class-level comment on `interactionLocked`). */
  setInteractionLocked(locked: boolean) {
    this.interactionLocked = locked;
    if (locked) this.setHoveredCoord(null);
  }

  private onPointerMove = (e: PointerEvent) => {
    // Issue #93: a pin drag repositions that waypoint instead of panning —
    // the hex under the pointer, resolved the same way a click is
    // (pickHex), so the pin snaps to hexes rather than floating
    // between them. Reported only when the pointer actually crosses into a
    // different hex, so a jittery pointer doesn't fire a store write a frame.
    // Gated to the exact finger that grabbed the pin — a second finger
    // landing during the drag is ignored (see onPointerDown) and must not
    // also move it.
    if (this.waypointDrag) {
      if (e.pointerId !== this.waypointDrag.pointerId) return;
      const screen = this.pointerScreen(e);
      if (!screen) return;
      const world = screenToWorld(this.camera, screen, this.viewport);
      const coord = this.pickHex(world);
      if (coordKey(coord) === this.waypointDrag.lastCoordKey) return;
      this.waypointDrag.lastCoordKey = coordKey(coord);
      this.options.onWaypointMove?.(this.waypointDrag.index, coord);
      return;
    }
    if (this.paintDrag) {
      if (e.pointerId !== this.paintDrag.pointerId) return;
      const screen = this.pointerScreen(e);
      if (!screen) return;
      const coord = this.hexAtPointer(screen).coord;
      const drag = this.paintDrag;
      // Same slop a map click gets: a pointer that slips across a hex edge by a pixel is still a click.
      if (!drag.started && Math.hypot(screen.x - drag.startScreen.x, screen.y - drag.startScreen.y) < DRAG_CLICK_SLOP_PX) return;
      if (coordKey(coord) === coordKey(drag.last)) return;
      if (!drag.started) {
        drag.started = true;
        this.options.onPaintDrag?.('start', drag.origin);
      }
      drag.last = coord;
      this.options.onPaintDrag?.('enter', coord);
      return;
    }
    if (!this.dragging) {
      if (this.interactionLocked) return;
      // "This pin is draggable" affordance, off the same hit-test the drag
      // itself uses. Cleared back to the canvas's own CSS `grab` (see
      // SettlementCanvas.vue) rather than hard-coded here.
      this.setCursor(this.draftWaypointAt(this.pointerScreen(e)) !== null ? 'pointer' : '');
      this.updateHover(e);
      return;
    }
    // Two (or more) fingers down: pan by the pinch midpoint's own movement,
    // then zoom anchored on that same (new) midpoint through the exact same
    // `zoomBy` seam `onWheel` uses — see zoomBy's doc comment. Applying the
    // pan first is what makes the content under both fingers actually
    // follow them instead of drifting whenever the midpoint isn't stationary.
    if (this.pinch.isPinching) {
      const step = this.pinch.move(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!step) return;
      this.dragMoved += Math.abs(step.pan.x) + Math.abs(step.pan.y);
      if (this.lockCamera) return;
      this.camera = this.clampCamera({
        ...this.camera,
        x: this.camera.x - step.pan.x / this.camera.zoom,
        y: this.camera.y - step.pan.y / this.camera.zoom,
      });
      this.cameraTouched = true;
      const screen = this.clientToCanvas(step.midpoint.x, step.midpoint.y) ?? step.midpoint;
      this.zoomBy(screen, step.factor);
      return;
    }
    // A pointer not driving the single-finger drag (e.g. a leftover mouse
    // move, or a finger onPointerDown ignored while a pin drag was active)
    // must not feed into someone else's pan.
    if (e.pointerId !== this.dragPointerId) return;
    this.longPress.move({ x: e.clientX, y: e.clientY });
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.dragMoved += Math.abs(dx) + Math.abs(dy);
    this.lastPointer = { x: e.clientX, y: e.clientY };
    // Locked preview (landing page): still track dragMoved/lastPointer above
    // so onPointerUp's click-vs-drag slop check keeps working (founding must
    // stay clickable) — only the actual camera pan is skipped.
    if (this.lockCamera) return;
    this.camera = this.clampCamera({
      ...this.camera,
      x: this.camera.x - dx / this.camera.zoom,
      y: this.camera.y - dy / this.camera.zoom,
    });
    this.cameraTouched = true;
    this.applyCameraTransform();
    this.scheduleCull();
  };

  private onPointerUp = (e: PointerEvent) => {
    // A pin drag never became a camera drag (see onPointerDown), so it also
    // must not fall through to handleClick — releasing a dragged waypoint
    // would otherwise *append* a second one on the hex it was dropped on.
    if (this.waypointDrag) {
      if (e.pointerId !== this.waypointDrag.pointerId) return;
      const { index, lastCoordKey, startCoordKey, startScreen } = this.waypointDrag;
      const screen = this.pointerScreen(e);
      const moved = screen ? Math.hypot(screen.x - startScreen.x, screen.y - startScreen.y) : 0;
      const wasTap = isWaypointTap(startCoordKey, lastCoordKey, moved);
      this.waypointDrag = null;
      this.setCursor('');
      if (wasTap) this.options.onWaypointTap?.(index);
      return;
    }
    if (this.paintDrag) {
      if (e.pointerId !== this.paintDrag.pointerId) return;
      const { started, last } = this.paintDrag;
      this.paintDrag = null;
      // A press that never left its hex is a plain tap (a Ctrl+click with the building in hand still builds it).
      if (started) this.options.onPaintDrag?.('end', last);
      else this.handleTap(e);
      return;
    }
    // Not a pointer this gesture is tracking (e.g. its down never reached
    // this canvas, or it already ended) — nothing to release.
    if (!this.dragging) return;
    this.endTrackedPointer(e.pointerId, /* allowClick */ true, e);
  };

  /**
   * A touch pointer went away mid-gesture without a normal `pointerup` — an
   * OS-level gesture stealing it, palm rejection, or the tab losing focus.
   * `touch-action: none` plus the `touchstart` preventDefault (onTouchStart)
   * should keep this rare, but an orphaned pointer left in `pinch` would
   * otherwise wedge future pinch geometry against a finger that is gone.
   * Same pointer-lifecycle handling as onPointerUp, just never treated as a
   * click.
   */
  private onPointerCancel = (e: PointerEvent) => {
    if (this.waypointDrag) {
      if (e.pointerId !== this.waypointDrag.pointerId) return;
      this.waypointDrag = null;
      this.setCursor('');
      return;
    }
    if (this.paintDrag) {
      if (e.pointerId !== this.paintDrag.pointerId) return;
      const { started, last } = this.paintDrag;
      this.paintDrag = null;
      if (started) this.options.onPaintDrag?.('end', last);
      return;
    }
    if (!this.dragging) return;
    this.endTrackedPointer(e.pointerId, /* allowClick */ false, e);
  };

  /**
   * Shared pointerup/pointercancel bookkeeping once a gesture is confirmed
   * to be in progress (`this.dragging`): releases `id` from the pinch
   * tracker and either hands the gesture off to whichever pointer remains
   * (two fingers down to one, or three down to two) or, once the last
   * pointer is gone, ends the gesture — same click-vs-drag / forced-rebuild
   * logic `onPointerUp` always had, just pointerId-aware.
   */
  private endTrackedPointer(id: number, allowClick: boolean, e: PointerEvent) {
    this.longPress.cancel();
    this.pinch.up(id);
    const remaining = this.pinch.primary();
    if (remaining) {
      // Two fingers down to one: hand the single-finger pan off to the
      // survivor instead of ending the gesture.
      this.dragPointerId = remaining.id;
      this.lastPointer = remaining.p;
      return;
    }
    if (this.pinch.count > 0) return; // e.g. three fingers down to two — still pinching
    if (!allowClick) this.suppressNextClick = true;
    if (this.dragging && this.dragMoved < DRAG_CLICK_SLOP_PX && !this.suppressNextClick) {
      this.handleTap(e);
    } else {
      this.dropPendingTap();
    }
    this.suppressNextClick = false;
    // `dragging` is true for *any* pointerdown, a stationary click included,
    // so it alone doesn't say whether the camera actually moved. Gate the
    // rebuild below on the same slop threshold the click check above uses: a
    // click that never panned the map leaves every sprite exactly as it
    // already is — no reason to pay for a full rebuild. A pinch that ended
    // within the slop distance (e.g. a quick zoom-in-and-back) still counts,
    // via `pinched`, since it changed `camera.zoom` without moving `camera.{x,y}`.
    const wasDragging = this.dragging && (this.dragMoved >= DRAG_CLICK_SLOP_PX || this.pinched);
    this.dragging = false;
    this.dragPointerId = null;
    if (this.pinched) {
      this.pinched = false;
      // Bakes the settled view immediately rather than leaving the wheel/
      // pinch idle timer (noteZoomActivity) to force a second, redundant
      // rebuild ~WHEEL_IDLE_MS after a gesture that already has its own end.
      this.endZoomActivity();
    }
    if (wasDragging) {
      // The drag's last queued rebuild (scheduleCull's rAF, from the final
      // pointermove) may already have fired while dragging was still true —
      // force one more, synchronous rebuild now that dragging is false to
      // guarantee the final state is fully up to date. The fog mesh itself
      // needs no equivalent step: it samples the live mask texture every
      // frame regardless of camera movement, so there is nothing to rebake.
      this.rebuildAll();
    }
  }

  private onPointerLeave = () => {
    this.wheelEngaged = false;
    this.setHoveredCoord(null);
  };

  private updateHover(e: PointerEvent) {
    const canvas = this.app?.canvas;
    if (!canvas) return;
    // Pointer tracking is window-level (see the class-level listeners above)
    // so drags survive leaving the canvas, but that means a plain bounding-
    // rect test always passes for HUD panels absolutely-positioned on top of
    // the canvas (e.g. the training queue, army panel) — the rect covers the
    // whole viewport regardless of what's actually under the cursor. A real
    // hit test against the element under the pointer is what those overlays
    // need; panels with `pointer-events: none` (tooltip, non-interactive
    // header/panel regions) still fall through to the canvas correctly.
    if (document.elementFromPoint(e.clientX, e.clientY) !== canvas) {
      this.setHoveredCoord(null);
      return;
    }
    const screen = this.clientToCanvas(e.clientX, e.clientY);
    if (!screen) return;
    // Hover (and so the dial's grow-on-hover) is a mouse affordance only.
    this.hoverPointer = e.pointerType === 'mouse' ? screen : null;
    this.hoverCamera = this.camera;
    this.hoverAt(screen);
  }

  /** Hovers what the pointer at canvas point `screen` means (`hexAtPointer`). */
  private hoverAt(screen: { x: number; y: number }) {
    const { coord, onMarker } = this.hexAtPointer(screen);
    this.setHoveredCoord(coord, onMarker);
  }

  /**
   * The hex the pointer at canvas point `screen` means: over an HTML marker's dial the hex it belongs to (like its click), else
   * the hex under it. `onMarker`: on a dial, or on a hex that carries a marker (the marker shows its details there).
   */
  private hexAtPointer(screen: { x: number; y: number }): { coord: AxialCoord; onMarker: boolean } {
    const marker = this.pointerTarget?.at(screen) ?? null;
    const coord = marker ?? this.pickHex(screenToWorld(this.camera, screen, this.viewport));
    return { coord, onMarker: marker !== null || (this.pointerTarget?.marksHex(coordKey(coord)) ?? false) };
  }

  /**
   * The camera moved (wheel zoom, keyboard pan, a camera animation, idle drift) while the mouse stood still: the hover follows
   * the hex now under the mouse, as a mouse move would. Not while dragging or with the map locked, where hover is off.
   */
  private refreshHover() {
    const at = this.hoverPointer;
    if (!at || this.dragging || this.interactionLocked || this.camera === this.hoverCamera) return;
    this.hoverCamera = this.camera;
    this.hoverAt(at);
  }

  private setHoveredCoord(coord: AxialCoord | null, onMarker = false) {
    if (!coord) this.hoverPointer = null;
    const key = coord ? coordKey(coord) : null;
    if (key === this.hoveredKey && onMarker === this.hoverOnMarker) return;
    this.hoveredKey = key;
    this.hoverOnMarker = onMarker;
    this.hoverLayer.clear();
    if (!coord) {
      this.options.onHoverChange?.(null);
      return;
    }

    const { worldModel, mode } = this.options;
    if (this.isFogActive() && !worldModel.isExplored(coord.q, coord.r)) {
      this.options.onHoverChange?.(null);
      return;
    }
    const tile = worldModel.getTile(coord.q, coord.r);
    // Water is never a valid target to found on, so the landing page's
    // pre-founding preview (settlement mode, no settlement yet) hides the
    // hover outline over it — otherwise the player could "hover" a spot
    // they can't actually land on. Once a settlement exists (village view)
    // or in world-map mode, water is just terrain like any other hex and
    // should hover/tooltip normally, even though it's still not buildable.
    if (drawsAsSea(tile.terrain) && mode === 'settlement' && !this.settlement()) {
      this.options.onHoverChange?.(null);
      return;
    }

    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    // A hex covered by a giant highlights the giant's whole 7-hex footprint
    // (the object, not the one hex under the cursor), in the same `hover`
    // layer as any other tile - under terrainTop, so the art sits on top of
    // the highlight exactly the way every other tile's topping does.
    if (tile.giant) {
      this.hoverLayer
        .poly(giantFootprintOutline(tile.giant.anchor, TILE_W, TILE_H).flatMap((p) => [p.x, p.y]))
        .fill({ color: HOVER_FILL, alpha: 0.28 })
        .stroke({ width: 4, color: HOVER_STROKE, alpha: 1 });
    } else {
      this.drawHoverOutline(coord);
    }

    if (mode === 'settlement') {
      const river = worldModel.getRiverTile(coord.q, coord.r);
      const info = this.hoverInfoFor(tile, { x: grid.x, y: grid.y + this.topFaceDrop(coord) }, river);
      this.options.onHoverChange?.(onMarker ? { ...info, onMarker: true } : info);
    }
  }

  /** The plain hover outline of `coord`: white, or green / red while the quick build's ghost is on this hex (`setBuildGhosts`). */
  private drawHoverOutline(coord: AxialCoord) {
    // A ghost's hex: its outline is drawn in the ghost layer (`applyBuildGhosts`), above the trees.
    if (this.buildGhostStates.some((g) => coordKey(g.coord) === coordKey(coord))) return;
    drawHexOutline(this.hoverLayer, this.hexOutline(coord, 4), HOVER_FILL, 0.28, 4, HOVER_STROKE, 1);
  }

  /**
   * The quick build's ghosts (premium, docs/design/quick-build.md): the level-1 art of each ghost's `type` drawn faded on its `coord`,
   * and that hex's outline green where `fits` and red (with the ghost tinted red) where not; an empty list removes them all. A
   * single hovered hex passes one ghost, wall painting passes a whole line. One sprite per ghost and one outline, redrawn only when a
   * hex, a type or a verdict changes. Settlement view only.
   */
  setBuildGhosts(ghosts: readonly BuildGhost[]) {
    const prev = this.buildGhostStates;
    const same = prev.length === ghosts.length && prev.every((g, i) => coordKey(g.coord) === coordKey(ghosts[i].coord) && g.type === ghosts[i].type && g.fits === ghosts[i].fits);
    if (same) return;
    this.buildGhostStates = ghosts.map((g) => ({ ...g }));
    const sameHexes = prev.length === ghosts.length && prev.every((g, i) => coordKey(g.coord) === coordKey(ghosts[i].coord) && g.type === ghosts[i].type);
    if (!sameHexes) this.buildGhostShake = null;
    this.applyBuildGhosts();
    // The outline follows: a hex that lost its ghost goes back to white, the hovered ghost hex gets its colour.
    const hovered = this.hoveredKey;
    if (hovered) {
      const at = [...ghosts, ...prev].find((g) => coordKey(g.coord) === hovered)?.coord;
      if (at && !this.options.worldModel.getTile(at.q, at.r).giant) {
        this.hoverLayer.clear();
        this.drawHoverOutline(at);
      }
    }
  }

  /** The ghosts shake sideways like a refused construction dial (same keyframes and time); with `reducedMotion` they do not move. */
  shakeBuildGhost(reducedMotion: boolean) {
    if (!this.buildGhostStates.length || reducedMotion) return;
    this.buildGhostShake = { startedAt: performance.now(), reducedMotion };
  }

  /** The art the ghost shows for `type` on `coord`: the building's top (the ground stays the hex's own), else the whole tile as it would be drawn. */
  private buildGhostArt(coord: AxialCoord, type: string, lineWalls: ReadonlySet<string>): Texture | null {
    const textures = this.textures;
    if (!textures || this.options.mode !== 'settlement') return null;
    const plan = this.buildGhostPlan(coord, type, lineWalls);
    if (!plan) return null;
    const base = this.baseArtOf(coord, plan);
    if (plan.kind === 'art') {
      const top = topTextureFor(textures, plan.tile, plan.art);
      if (top) return top;
    }
    return (base.top ?? base).texture;
  }

  /** How a ghost of `type` on `coord` would be drawn (the hex's own tile with the building on it), or `undefined` on a giant. */
  private buildGhostPlan(coord: AxialCoord, type: string, lineWalls: ReadonlySet<string>): TerrainArtPlan | undefined {
    const { worldModel } = this.options;
    const tile = { ...worldModel.getTile(coord.q, coord.r), buildingType: type, buildingLevel: 1 } as Tile;
    if (tile.giant) return undefined;
    return this.terrainArtPlanAt(coord, tile, worldModel.getRiverTile(coord.q, coord.r), lineWalls);
  }

  private applyBuildGhosts() {
    // A ghost's building may be one no hex of the view draws: ask for its family like any drawn one.
    const wanted = this.ghostFamilies().filter((f) => !this.familiesRequested.has(f));
    if (wanted.length > 0) this.loadFamilies([...new Set(wanted)]).catch(() => {});
    const ghosts = this.buildGhostStates;
    const outline = this.buildGhostOutline;
    outline.clear();
    if (!outline.parent) this.buildGhostLayer.addChildAt(outline, 0);
    const settlement = this.options.mode === 'settlement';
    this.buildGhostRests = [];
    const lineWalls = fittingWallGhostKeys(ghosts);
    ghosts.forEach((ghost, i) => {
      if (settlement) {
        const color = ghost.fits ? BUILD_GHOST_FITS_COLOR : BUILD_GHOST_BLOCKED_COLOR;
        const hex = this.hexOutline(ghost.coord, 4);
        drawHexOutline(outline, hex, color, 0, 7, BUILD_GHOST_UNDERLINE, 0.45);
        drawHexOutline(outline, hex, color, 0.35, 4, color, 1);
      }
      const sprite = (this.buildGhostSprites[i] ??= new Sprite());
      const art = this.buildGhostArt(ghost.coord, ghost.type, lineWalls);
      if (!art) {
        sprite.visible = false;
        this.buildGhostRests[i] = { x: 0, y: 0 };
        return;
      }
      if (!sprite.parent) this.buildGhostLayer.addChild(sprite);
      const grid = isoGridPosition(ghost.coord, TILE_W, TILE_H);
      sprite.texture = art;
      sprite.width = TILE_W;
      sprite.height = TILE_CANVAS_H;
      this.buildGhostRests[i] = { x: grid.x, y: grid.y - TILE_TOPFACE_Y_OFFSET };
      sprite.position.set(this.buildGhostRests[i].x, this.buildGhostRests[i].y);
      sprite.alpha = BUILD_GHOST_ALPHA;
      sprite.tint = ghost.fits ? 0xffffff : BUILD_GHOST_BLOCKED_COLOR;
      sprite.visible = true;
    });
    for (let i = ghosts.length; i < this.buildGhostSprites.length; i++) this.buildGhostSprites[i].visible = false;
  }

  /** Per tick: the refused ghosts' shake, in screen px converted to world units. */
  private tickBuildGhostShake() {
    const shake = this.buildGhostShake;
    if (!shake) return;
    const elapsed = performance.now() - shake.startedAt;
    const done = elapsed >= REJECT_SHAKE_MS;
    const offset = done ? 0 : rejectShakeOffset(elapsed, shake.reducedMotion);
    this.buildGhostRests.forEach((rest, i) => {
      const sprite = this.buildGhostSprites[i];
      if (sprite) sprite.position.x = rest.x + offset / this.camera.zoom;
    });
    if (done) this.buildGhostShake = null;
  }

  /**
   * How many ticks the render loop has run since mount. A tick draws only when something visible changed (`renderIfChanged`), and
   * a change made before a tick is drawn in that tick, so this keeps advancing while the map is idle. Read-only, for debugging; a
   * script that has to wait for the map to draw a change awaits `whenFrameRendered` instead of polling this, since on a device
   * whose frames are expensive the loop is paced (framePacing.ts) and a wall-clock poll can end before a single tick ran.
   */
  get renderedFrames(): number {
    return this.frames;
  }

  /** How many of those ticks issued a render (see `renderedFrames`). Read-only, for perf checks: an idle map holds it still. */
  get drawnFrames(): number {
    return this.drawn;
  }

  /**
   * Whether static art of the buildings and build ghosts the map draws is still being fetched (`loadFamilies`). Its pages are drawn as they arrive, and on a
   * device without a GPU each such draw can hold the page for seconds. Read-only, for a script that waits for the map to settle.
   */
  get buildingArtLoading(): boolean {
    return this.familiesPending.size > 0;
  }

  /** How many times the sea and river were shaded into the cached water texture. Read-only, for perf checks. */
  get waterShadeCount(): number {
    return this.waterCache.shadeCount;
  }

  /** How many times the realm wash, borders and buildings were shaded into the cached top texture. Read-only, for perf checks. */
  get topShadeCount(): number {
    return this.topCache.shadeCount;
  }

  /** How many times the ground art and bog edges were shaded into the cached ground texture. Read-only, for perf checks. */
  get groundShadeCount(): number {
    return this.groundCache.shadeCount;
  }

  /**
   * Screen-space centre of a hex's top face — e.g. for a test/debug script
   * (see main.ts's __demoWorld-style hooks) to click a specific known hex
   * precisely, rather than guessing pixel offsets that only happen to land
   * right at one particular zoom/camera framing.
   */
  hexCenterScreen(coord: AxialCoord): { x: number; y: number } {
    // The true centre of the top-face polygon (isoTopPoints spans the full
    // 0..TILE_W / 0..TILE_H box) — not TILE_TOPFACE_Y_OFFSET, which is
    // hoverInfoFor's *tooltip anchor* point (deliberately near the top of
    // the tile, not its centre) and would click closer to this hex's
    // upper neighbour than to itself.
    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    return this.toScreen({ x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 });
  }

  /** Whether a hex's art is drawn lowered: sea in the settlement view (the world map draws every hex on one level). */
  private isLoweredHex = (q: number, r: number): boolean =>
    this.options.mode === 'settlement' && drawsAsSea(this.options.worldModel.terrainOf(q, r));

  /** How far below the land-level grid a hex's top face is drawn. */
  private topFaceDrop(c: AxialCoord): number {
    return this.isLoweredHex(c.q, c.r) ? seaTopFaceDrop(TILE_W) : 0;
  }

  /** The hex the player sees under a world point: on a coast, sea faces sit lower than the land grid (see pickVisibleHex). */
  private pickHex(world: { x: number; y: number }): AxialCoord {
    return pickVisibleHex(world, TILE_W, TILE_H, this.isLoweredHex);
  }

  /** A single-hex overlay's outline on the hex's visible top face (see loweredHexOutline). */
  private hexOutline(c: AxialCoord, strokeWidth: number): HexOutline {
    return loweredHexOutline(c, TILE_W, TILE_H, this.isLoweredHex, strokeWidth);
  }

  private hoverInfoFor(tile: Tile, grid: { x: number; y: number }, river: RiverTile | undefined): HoverInfo {
    // Anchor at the tile's own right edge (not its centre) so the tooltip
    // — which grows rightward from screenX, see HexTooltip.vue — sits
    // clear of the hex instead of covering its right half. The edge itself
    // scales with zoom via toScreen, so the gap stays correct at any zoom
    // level rather than the fixed-pixel offset a centre anchor would need.
    const screen = this.toScreen({ x: grid.x + TILE_W, y: grid.y + TILE_CENTER_Y_OFFSET });
    const owner = tile.ownerId ? this.options.worldModel.getSettlement(tile.ownerId) : undefined;
    const mine = owner?.ownerId === this.options.playerId;
    const ownerInfo = owner ? { settlementName: owner.name, ownerName: owner.ownerName, mine, ownerId: owner.ownerId } : undefined;

    const subject = hoverSubjectFor(this.options.worldModel.campTileOf(tile), river);
    if (subject.kind === 'building') {
      // Stats are only for the viewer's own buildings — scouting a rival's
      // tile shows the building and its level, but the stats themselves are
      // gated behind Premium (see HoverInfo.premiumLocked).
      const stats = mine ? this.buildingStats(tile, subject.level) : undefined;
      return {
        screenX: screen.x,
        screenY: screen.y,
        coord: { q: tile.q, r: tile.r },
        subject,
        owner: ownerInfo,
        stats,
        premiumLocked: !mine,
        openable: mine,
      };
    }
    // Giant tiles carry no building economy of their own (types.ts), so
    // 'giant' falls through here alongside plain 'terrain' — neither gets
    // stats/openable.
    return {
      screenX: screen.x,
      screenY: screen.y,
      coord: { q: tile.q, r: tile.r },
      subject,
      owner: ownerInfo,
    };
  }

  /**
   * See the HoverInfo doc comment: building stats aren't tracked
   * per-building anywhere, so these are derived deterministically from the
   * building's own type/level/neighbours purely so the hover card has
   * something concrete to show, matching the mockup's "Output +240 food/h"
   * for a farm. The formulas themselves live in
   * buildingEconomy.ts so BuildingModal.vue shows the exact same numbers.
   */
  private buildingStats(tile: Tile, level: number): BuildingLevelStats | undefined {
    if (!tile.buildingType) return undefined;
    return buildingStatsAt(tile.buildingType, level, tile, this.getTile);
  }

  private getTile = (q: number, r: number): Tile => this.options.worldModel.getTile(q, r);

  /** Arrow keys down or still panning their press steps (see `advanceArrowKeyPan`, `tickKeyPan`). */
  private heldArrowKeys = new Map<ArrowKey, ArrowKeyState>();
  /** Wall-clock time the arrow-key pan last advanced to (its own clock, not the ticker's capped delta). */
  private keyPanAt = 0;
  /** Event time of each arrow key's last keyup, to tell auto-repeat pairs from new presses (`pressArrowKey`). */
  private arrowKeyUpAt = new Map<ArrowKey, number>();
  /** Whether the current arrow-key pan moved the camera, so its end owes a rebuild. */
  private keyPanMoved = false;

  /** Whether a key event may drive the map: no Ctrl/Meta/Alt, not typing, camera free, and not a page-scrolling host. */
  keyDrivesMap(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return false;
    // A host that lets the page scroll keeps the keys for the page; a locked or menu-covered map does not move.
    return !this.lockCamera && !this.interactionLocked && !this.covered && !this.options.allowPageScroll;
  }

  private onKeyDown = (e: KeyboardEvent) => {
    const zoom = ZOOM_KEYS.get(e.key);
    if (zoom !== undefined) {
      if (!this.keyDrivesMap(e)) return;
      e.preventDefault();
      // One step per press, like the zoom buttons: auto-repeat would jump the zoom at the OS repeat rate.
      if (!e.repeat) this.zoomStep(zoom);
      return;
    }
    const key = e.key as ArrowKey;
    if (!ARROW_KEY_PAN.has(key) || e.shiftKey || !this.keyDrivesMap(e)) return;
    e.preventDefault();
    if (this.heldArrowKeys.size === 0) this.keyPanAt = performance.now();
    pressArrowKey(this.heldArrowKeys, key, e.timeStamp, e.repeat, this.arrowKeyUpAt.get(key));
  };

  private onKeyUp = (e: KeyboardEvent) => {
    const key = e.key as ArrowKey;
    if (!ARROW_KEY_PAN.has(key)) return;
    this.arrowKeyUpAt.set(key, e.timeStamp);
    const state = this.heldArrowKeys.get(key);
    if (state) state.down = false;
  };

  /** Window blur: no keyup arrives for the keys held, so let them all go (they still finish their steps). */
  private clearHeldKeys = () => {
    for (const state of this.heldArrowKeys.values()) state.down = false;
  };

  /**
   * Pans at `KEY_PAN_SPEED` screen px/s of wall-clock time along the arrow keys (`advanceArrowKeyPan`), through the
   * same clamp the drag uses. Like a drag, the pan defers the full rebuild and the water bake (keyPanning) and ends with
   * one up-to-date rebuild.
   */
  private tickKeyPan() {
    if (this.heldArrowKeys.size === 0) return;
    if (this.lockCamera || this.interactionLocked) {
      this.heldArrowKeys.clear();
      this.endKeyPan();
      return;
    }
    const now = performance.now();
    const dt = Math.min(KEY_PAN_MAX_DT_MS, Math.max(0, now - this.keyPanAt));
    this.keyPanAt = now;
    const offset = advanceArrowKeyPan(this.heldArrowKeys, (KEY_PAN_SPEED * dt) / 1000);
    if (offset) {
      this.cameraAnim = null;
      this.camera = this.clampCamera({
        ...this.camera,
        x: this.camera.x + offset.x / this.camera.zoom,
        y: this.camera.y + offset.y / this.camera.zoom,
      });
      this.keyPanMoved = true;
      this.cameraTouched = true;
      this.applyCameraTransform();
      this.scheduleCull();
    }
    if (this.heldArrowKeys.size === 0) this.endKeyPan();
  }

  /** The end of an arrow-key pan: one up-to-date rebuild (deferred during the pan) when it moved the camera. */
  private endKeyPan() {
    if (this.keyPanMoved) this.rebuildAll();
    this.keyPanMoved = false;
  }

  private onWheel = (e: WheelEvent) => {
    if (
      wheelPassesToPage({
        allowPageScroll: !!this.options.allowPageScroll,
        engaged: this.wheelEngaged,
        modifier: e.ctrlKey || e.metaKey,
        lockCamera: this.lockCamera,
      })
    ) {
      if (!this.lockCamera) this.options.onWheelToPage?.();
      return;
    }
    e.preventDefault();
    if (this.interactionLocked || (this.gestureActive && e.ctrlKey)) return;
    const screen = this.clientToCanvas(e.clientX, e.clientY);
    if (!screen) return;
    this.doubleTapZoom = null;
    this.zoomBy(screen, wheelZoomFactor(e));
  };

  /** Whether a Safari pinch gesture goes to the page: the same rule as a ctrl + wheel (a trackpad pinch in the other browsers). */
  private gesturePassesToPage(): boolean {
    return wheelPassesToPage({
      allowPageScroll: !!this.options.allowPageScroll,
      engaged: this.wheelEngaged,
      modifier: true,
      lockCamera: this.lockCamera,
    });
  }

  // The cumulative `scale` of the running Safari pinch at its last `gesturechange`.
  private gestureScale = 1;
  // A Safari pinch is running: a ctrl + wheel arriving meanwhile is the same pinch and must not zoom twice.
  private gestureActive = false;

  private onGestureStart = (event: Event) => {
    if (this.gesturePassesToPage()) return;
    event.preventDefault();
    this.gestureScale = 1;
    this.gestureActive = true;
  };

  /**
   * A Safari trackpad pinch step: zooms around the pinch point through the same `zoomBy` the wheel uses.
   * Safari also sends these for a touch pinch on iPhone/iPad, which the pointer handlers already zoom
   * (`pinch`), so while a pointer is down here (or a waypoint pin is dragged, which ignores a second
   * finger) the gesture only stops the page zoom.
   */
  private onGestureChange = (event: Event) => {
    if (this.gesturePassesToPage()) return;
    event.preventDefault();
    const e = event as SafariGestureEvent;
    const factor = gestureZoomFactor(this.gestureScale, e.scale);
    this.gestureScale = e.scale;
    if (this.interactionLocked || this.pinch.count > 0 || this.waypointDrag) return;
    const screen = this.clientToCanvas(e.clientX, e.clientY);
    if (!screen) return;
    this.doubleTapZoom = null;
    this.zoomBy(screen, factor);
  };

  private onGestureEnd = (event: Event) => {
    const wasActive = this.gestureActive;
    this.gestureActive = false;
    if (this.gesturePassesToPage()) return;
    event.preventDefault();
    // Like the end of a touch pinch: bake the settled view now instead of after the wheel idle timer.
    if (wasActive && this.wheeling) {
      this.endZoomActivity();
      this.forceRebuild();
    }
  };

  /** One zoom-button step (a docs map's +/-): zooms around the canvas centre, 1.25x in or out, through the same `zoomBy` the wheel uses. */
  zoomStep(direction: 1 | -1) {
    if (this.interactionLocked) return;
    const canvas = this.app?.canvas;
    if (!canvas) return;
    this.doubleTapZoom = null;
    this.zoomBy({ x: canvas.offsetWidth / 2, y: canvas.offsetHeight / 2 }, direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP);
  }

  /**
   * Anchor-preserving zoom: rescales the camera around a fixed screen point
   * so that point stays under the cursor/pinch centre as zoom changes.
   * Pulled out as its own method (rather than inlined into a caller) so
   * `onWheel` and the pinch branch of `onPointerMove` drive the exact same
   * math through the exact same seam — pinch computes its own `screen` (the
   * midpoint between the two touches) and `factor` (the ratio of successive
   * inter-touch distances) and calls this, picking up the `lockCamera` guard
   * and zoom clamp for free. See docs/design/zoom-transition.md §2/§9.
   */
  /** Zoom-in limit: 4, or for a confined 'world' frame (it never switches modes) just below where the world view would. */
  private maxZoom(): number {
    return this.options.mode === 'world' && this.options.confineCamera
      ? Math.min(4, zoomTransitionTuning.enterSettlementZoom * 0.99)
      : 4;
  }

  private zoomBy(screen: { x: number; y: number }, factor: number) {
    if (this.lockCamera) return;
    const prevZoom = this.camera.zoom;
    const before = screenToWorld(this.camera, screen, this.viewport);
    // A confined preview floors the zoom here, before the zoom-around-the-cursor offset below, so the limit never shifts the view sideways.
    const zoom = Math.min(this.maxZoom(), Math.max(this.confineLimits?.minZoom ?? 0.05, this.camera.zoom * factor));
    this.camera = { ...this.camera, zoom };
    const after = screenToWorld(this.camera, screen, this.viewport);
    this.camera = this.clampCamera({
      ...this.camera,
      x: this.camera.x + (before.x - after.x),
      y: this.camera.y + (before.y - after.y),
    });
    this.cameraTouched = true;
    this.applyCameraTransform();
    this.noteZoomActivity();
    this.scheduleCull();

    // docs/design/zoom-transition.md: edge-triggered on this exact step
    // (prevZoom -> zoom), not on the resulting zoom's level, so an
    // externally-placed camera resting anywhere relative to either
    // threshold never spuriously re-triggers — only an actual gesture
    // crossing the line does. Mode flips in place (no camera move, which is
    // what makes this continuous); the route push is the caller's job.
    // A confined preview never swaps modes: it is a self-contained frame, and
    // its fit zoom is not guaranteed to sit above the exit threshold.
    const crossing = this.confineLimits
      ? null
      : transitionForZoom(this.options.mode, prevZoom, zoom, zoomTransitionTuning);
    if (crossing) {
      const target: RenderMode = crossing === 'enter' ? 'settlement' : 'world';
      // Drop the terrain/water/building layers (this.world — fog and the
      // settlement/marker overlay are stage siblings, see mount()'s own
      // comment, so they stay put and keep the fog continuous across the
      // swap) to invisible right before setMode() rebuilds them, then let
      // onTick ease it back to opaque — crossfades the mode swap instead of
      // popping straight to the new geometry.
      if (zoomTransitionTuning.fadeMs > 0) this.world.alpha = 0;
      if (this.setMode(target)) this.options.onZoomModeChange?.(target);
      else this.world.alpha = 1; // setMode declined (e.g. settlement textures not ready yet) — nothing changed, stay visible
    }
  }

  /**
   * Marks a wheel/pinch zoom gesture as in progress and (re)arms the timer
   * that ends it. A continuous zoom changes `camera.zoom` on every event, so
   * it crosses cameraMovedEnough()'s threshold on many successive frames —
   * exactly what scheduleCull already throttles for a drag, except a wheel
   * gesture has no pointerup to hang that on. Once the
   * events stop for WHEEL_IDLE_MS the gesture is over, so the flag clears and
   * one forced rebuild bakes the settled view — same guarantee onPointerUp
   * gives when a drag ends and tickCameraAnim gives when an animation
   * completes.
   */
  private noteZoomActivity() {
    this.wheeling = true;
    if (this.wheelIdleTimer !== null) clearTimeout(this.wheelIdleTimer);
    this.wheelIdleTimer = setTimeout(() => {
      this.wheelIdleTimer = null;
      this.wheeling = false;
      if (this.destroyed) return;
      this.forceRebuild();
    }, WHEEL_IDLE_MS);
  }

  /**
   * Cancels any in-flight `noteZoomActivity` idle timer without waiting for
   * it to fire. Used both by `destroy()` (a zoom gesture still settling when
   * the renderer goes away must not fire its rebuild into a torn-down app)
   * and by a pinch gesture's own end (`endTrackedPointer`) — a pinch already
   * has a definite end (the last finger lifting), so there is no reason to
   * also wait out the wheel idle timer for a second, redundant rebuild.
   */
  private endZoomActivity() {
    if (this.wheelIdleTimer !== null) {
      clearTimeout(this.wheelIdleTimer);
      this.wheelIdleTimer = null;
    }
    this.wheeling = false;
  }

  /**
   * A gesture ended as a tap. Mouse/pen clicks, and every tap on a
   * `lockCamera` preview (which can't zoom), go straight to handleClick. A
   * touch tap is held for DOUBLE_TAP_MS (`pendingTap`): a second tap close
   * by in that window zooms in around it instead, otherwise the held tap
   * fires as a normal click.
   */
  private handleTap(e: PointerEvent) {
    if (e.pointerType !== 'touch' || this.lockCamera || this.longPressEnabled) {
      this.flushPendingTap();
      this.handleClick(e);
      return;
    }
    // The event's own timestamp, not the time this handler runs: on a busy
    // main thread both taps' events can queue up and be handled long after
    // the finger lifted, which must not push a real double tap out of the window.
    const tap: Tap = { at: { x: e.clientX, y: e.clientY }, timeMs: e.timeStamp };
    if (this.pendingTap && isDoubleTap(this.pendingTap.tap, tap)) {
      this.dropPendingTap();
      const screen = this.clientToCanvas(e.clientX, e.clientY);
      if (screen) this.doubleTapZoom = { screen, startedAt: performance.now(), applied: 0 };
      return;
    }
    this.flushPendingTap();
    const click: TapPoint = { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType };
    this.pendingTap = { tap, click, timer: null };
    this.armPendingTap();
  }

  private armPendingTap() {
    const pending = this.pendingTap;
    if (!pending) return;
    pending.timer = setTimeout(() => {
      pending.timer = null;
      if (this.pendingTap !== pending) return;
      this.pendingTap = null;
      if (this.destroyed || this.interactionLocked) return;
      this.handleClick(pending.click);
    }, DOUBLE_TAP_MS);
  }

  /** A new gesture started: hold the pending tap until that gesture's end decides what it was. */
  private pausePendingTap() {
    if (this.pendingTap?.timer != null) {
      clearTimeout(this.pendingTap.timer);
      this.pendingTap.timer = null;
    }
  }

  /** Fires the held touch tap now (a new tap landed too far away or too late to pair with it). */
  private flushPendingTap() {
    const pending = this.pendingTap;
    if (!pending) return;
    this.dropPendingTap();
    if (!this.interactionLocked) this.handleClick(pending.click);
  }

  private dropPendingTap() {
    if (this.pendingTap?.timer != null) clearTimeout(this.pendingTap.timer);
    this.pendingTap = null;
  }

  /**
   * One frame of the double-tap zoom: applies this frame's share of the
   * eased log-zoom through zoomBy, so the anchor point, clamps and the
   * world<->settlement threshold crossing all behave exactly as for a wheel
   * or pinch, and zoomBy's own idle timer bakes the settled view.
   */
  private tickDoubleTapZoom() {
    const anim = this.doubleTapZoom;
    if (!anim) return;
    const elapsed = performance.now() - anim.startedAt;
    const target = doubleTapZoomLog(elapsed);
    const step = target - anim.applied;
    anim.applied = target;
    if (elapsed >= DOUBLE_TAP_ZOOM_MS) this.doubleTapZoom = null;
    if (step > 0) this.zoomBy(anim.screen, Math.exp(step));
  }

  private handleClick(e: TapPoint) {
    const screen = this.clientToCanvas(e.clientX, e.clientY);
    if (!screen) return;
    // Touch/pen has no hover: the HTML markers (construction dials included) reveal themselves from this tap, which still reaches the tile.
    if (e.pointerType !== 'mouse') this.tapObserver?.(screen);
    // An army's marker is a button while the send picker is open: the tap picks it instead of reaching the tile below. Otherwise the
    // tap also reports every marker under it (own and foreign) and the host decides: it may fully handle the tap (a ring or sheet for the
    // army), or let it reach the tile (ring menu, waypoint drafts), so a hex holding an army stays tappable.
    const armyIds = this.armiesAt(screen, 'all');
    // A tap on an HTML marker (the building HUD's dial or box) means the hex it belongs to, not the one it is drawn over.
    const { coord } = this.hexAtPointer(screen);
    if (e.pointerType !== 'mouse') this.tappedTroops = { key: coordKey(coord), armyIds };
    const tile = this.options.worldModel.getTile(coord.q, coord.r);
    // Issue #16 "ring menu on click of tile": the ring anchors on the
    // clicked hex's own screen centre (same point the hover tooltip anchors
    // to) rather than the raw pointer position, so it stays centred on the
    // tile regardless of exactly where within it the player clicked.
    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    const anchor = this.toScreen({ x: grid.x + TILE_W / 2, y: grid.y + this.topFaceDrop(coord) + TILE_CENTER_Y_OFFSET });
    if (armyIds.length > 0) {
      const first = this.armyOverlayFrame.armies.find((a) => a.id === armyIds[0]);
      const marker = first ? this.armyHitCentre(first, this.armyOverlay?.armies.find((a) => a.id === first.id)?.isFleet ?? false) : screen;
      this.options.onArmyTap?.(armyIds[0], screen, { armyIds, marker, coord, tile, anchor });
      if (armyTapStopsHere(this.armyOverlay?.armies ?? [], this.options.armyTapStopsAtMarker?.(armyIds[0]))) return;
    }
    this.options.onHexClick?.(coord, tile, anchor);
  }

  /** Where a marker's body is on screen: a land army's flag stands on its point, so its body sits above it; a ship floats on it. */
  private armyHitCentre(p: { x: number; y: number }, isFleet: boolean): { x: number; y: number } {
    return { x: p.x, y: isFleet ? p.y : p.y - 14 };
  }

  /** The ids of the army markers under canvas point `screen`, topmost first (see `armyMarkersAt`). */
  private armiesAt(screen: { x: number; y: number }, scope: 'own' | 'all'): string[] {
    const overlay = this.armyOverlay;
    if (!overlay) return [];
    return armyMarkersAt(overlay.armies, this.armyOverlayFrame.armies, screen, (p, isFleet) => this.armyHitCentre(p, isFleet), scope);
  }

  /**
   * True while the camera is mid-gesture — a pointer drag, an animated
   * transition (tickCameraAnim), a wheel/pinch zoom (see noteZoomActivity) or
   * an arrow-key pan (tickKeyPan) — i.e. while more camera movement is expected
   * imminently and any rebuild done right now is about to be superseded. Each ends with a
   * forced, fully up-to-date rebuild, so work skipped while this is true is
   * never work lost.
   */
  private get isInteracting(): boolean {
    return this.dragging || !!this.cameraAnim || this.wheeling || this.keyPanning;
  }

  /**
   * Arrow keys are panning the camera: a gesture like a drag (see isInteracting), ended by tickKeyPan's rebuild.
   * Stays true after the keyup while the press still owes part of its `KEY_STEP_PX` step, so e2e waits for this to
   * clear before reading where the pan ended.
   */
  get keyPanning(): boolean {
    return this.heldArrowKeys.size > 0;
  }

  private scheduleCull() {
    if (this.cullQueued) return;
    this.cullQueued = true;
    requestAnimationFrame(() => {
      this.cullQueued = false;
      if (this.destroyed) return;
      // Any ongoing camera gesture (see isInteracting: a drag, the founding
      // transition's animation, a wheel/pinch zoom or an arrow-key pan) can cross
      // cameraMovedEnough's threshold on almost every rAF — each pointermove,
      // animation step or wheel event nudges the camera or its zoom further —
      // and a rebuild re-syncs every visible terrain/border sprite, real
      // per-rebuild cost under software rendering, paid several times over
      // across a single gesture. visibleCoords already renders a
      // VISIBLE_RECT_MARGIN past the viewport edge, so there's slack to spend:
      // throttle rebuilds to once per DRAG_REBUILD_THROTTLE_MS instead of
      // firing on every threshold-crossing frame. Each gesture still ends
      // with one forced, fully up-to-date rebuild — onPointerUp's when a drag
      // is released, tickCameraAnim's forceRebuild() when the animation
      // completes, noteZoomActivity's idle timer once zooming settles, and
      // tickKeyPan's when the last arrow key is let go.
      // A dropped cull is re-queued for when the window ends: a drag that
      // holds still after a fast move gets no further camera event to
      // schedule one, and would otherwise stay stale until release.
      const waitMs = cullThrottleRemainingMs(this.isInteracting, performance.now(), this.lastRebuildAtMs);
      if (waitMs > 0) {
        this.cullRetry.queue(waitMs, () => this.scheduleCull());
        return;
      }
      if (this.cameraMovedEnough()) this.rebuildAll();
    });
  }

  private cameraMovedEnough(): boolean {
    const prev = this.lastBuiltCamera;
    if (!prev) return true;
    const moved = Math.hypot(this.camera.x - prev.x, this.camera.y - prev.y);
    return moved > REBUILD_MOVE_THRESHOLD || Math.abs(this.camera.zoom - prev.zoom) / prev.zoom > 0.08;
  }

  /** Every hex axial coord whose grid position falls within `rect` (world-space). */
  private coordsInRect(
    rect: { minX: number; minY: number; maxX: number; maxY: number },
    clipSources: FogSource[] | null,
  ): AxialCoord[] {
    const { colMin, colMax, rowMin, rowMax } = hexBoundsOfRect(rect);
    // What the scan would have been without the clip — counted, not walked.
    fogPerfStats.viewportHexCount = (colMax - colMin + 1) * (rowMax - rowMin + 1);
    const out: AxialCoord[] = [];
    // `axialToOddQ`'s col *is* the axial q, so the column loop below is
    // already a loop over q and the spans can be applied to it directly.
    const spans: number[] = [];
    const coverage = this.options.worldModel.getFogCoverage();
    for (let col = colMin; col <= colMax; col++) {
      // r = row - offset, so the viewport's row range becomes this column's
      // own r range.
      const offset = (col - (col & 1)) / 2;
      const rMin = rowMin - offset;
      const rMax = rowMax - offset;
      if (!clipSources) {
        for (let r = rMin; r <= rMax; r++) out.push({ q: col, r });
        continue;
      }
      let count = coveredRowSpans(col, clipSources, spans);
      // The server-explored ground is the second source: columns the discs miss still draw where the mask is clear.
      if (coverage) count = unionRowSpans(spans, count, coverage.rSpans(col));
      for (let i = 0; i < count; i++) {
        const lo = Math.max(rMin, spans[i * 2]);
        const hi = Math.min(rMax, spans[i * 2 + 1]);
        for (let r = lo; r <= hi; r++) out.push({ q: col, r });
      }
    }
    return out;
  }

  /**
   * The discs outside which a rebuild provably draws nothing, or null when
   * everything in the viewport has to be walked.
   *
   * The scan used to cover the whole viewport, which is how a zoomed-out map
   * came to walk ~92,000 hexes to draw ~1,000 — the cost scaled with how far
   * out the camera was, while the work it found scaled with how much had been
   * explored. This is the same predicate the per-hex cull already applies,
   * hoisted to bound the loop instead of being asked inside it.
   *
   * Sound because a hex survives the cull only if it is explored in the model
   * (a client-side explored hex is within `exploredRadius` of the settlement
   * that explored it: `exploredHexesFor` walks each current vision disc out to
   * `disc.radius + FOG_SCOUT_RING`, and `exploredRadius` is the max over those
   * same discs of `distance(settlement, disc) + disc.radius + FOG_SCOUT_RING`,
   * which bounds it by the triangle inequality), within
   * `exploredRadius + FOG_TERRAIN_CULL_HEXES` of some settlement, or clear in
   * the server's `FogCoverage` — and `coordsInRect` scans all three: these
   * discs, plus the coverage's own per-column spans.
   *
   * Null whenever the cull is not in force — no fog, or the debug flag off —
   * since then any hex in the viewport can draw.
   */
  private scanClipSources(fogActive: boolean): FogSource[] | null {
    if (!fogActive || !fogDebugFlags.terrainCull) return null;
    const { worldModel } = this.options;
    return worldModel
      .listSettlements()
      .map((s) => ({ q: s.q, r: s.r, radius: worldModel.exploredRadius(s) + FOG_TERRAIN_CULL_HEXES }))
      .concat(this.armyCullSources);
  }

  /**
   * The axial box of the *whole* viewport, regardless of what the scan was
   * clipped to.
   *
   * The fog-source prune (`unexploredFogSources`) has to be asked about the
   * viewport, not about the clipped scan: the wave grid covers the full
   * viewport and is culled against the same sources, so pruning them against
   * a smaller box could drop a settlement that still reaches a wave.
   */
  private scanBoundsOfRect(rect: { minX: number; minY: number; maxX: number; maxY: number }): AxialBounds {
    const colPitch = TILE_W * 0.75;
    const colMin = Math.floor(rect.minX / colPitch) - 1;
    const colMax = Math.ceil(rect.maxX / colPitch) + 1;
    const rowMin = Math.floor(rect.minY / TILE_H) - 1;
    const rowMax = Math.ceil(rect.maxY / TILE_H) + 1;
    // r = row - (col - (col & 1)) / 2, so r is extremal at the extremal
    // columns: the largest r at the smallest column, and vice versa.
    return {
      qMin: colMin,
      qMax: colMax,
      rMin: rowMin - (colMax - (colMax & 1)) / 2,
      rMax: rowMax - (colMin - (colMin & 1)) / 2,
    };
  }

  /**
   * Loads the wasted atlas pack (`${wasted}-terrain`/`${wasted}-buildings-*`
   * — see `loadPackAtlases`) once the world reveals its wasted islands
   * (`WorldModel.isWastedRevealed`), merging it into `this.textures` and
   * triggering one more rebuild so wasted tiles pick up their real art
   * instead of staying on whatever core-terrain fallback `baseTextureFor`
   * drew for them until then. Settlement-only (world mode never draws tile
   * art at all — see `WORLD_TERRAIN_FILL`) and a no-op once a load has
   * already been kicked off, so calling it from every `rebuildAll` (to also
   * catch the reveal happening *while* the map is already open, e.g. the
   * endboss triggering mid-session) costs nothing beyond the first call.
   *
   * The frozen pack (`frozenIslesEnabled`, a world flag) plugs in the same
   * way right below — `maybeLoadFrozenPack`.
   */
  private maybeLoadWastedPack() {
    if (this.options.mode !== 'settlement' || !this.textures) return;
    if (this.wastedPackLoading) return;
    if (!this.options.worldModel.isWastedRevealed()) return;

    const generation = this.artGeneration;
    this.wastedPackLoading = loadPackAtlases('wasted')
      .then((wasted) => {
        if (this.destroyed || !this.textures || generation !== this.artGeneration) return;
        this.textures = mergeTileTextures(this.textures, wasted);
        this.rebuildAll();
      })
      .catch((err) => {
        console.warn('Wasted atlas pack failed to load; wasted tiles stay on core terrain art', err);
      });
  }

  /** Freezes (false) or resumes (true) the water: shader clocks and the world map's wave squiggles. */
  setWaterMotion(enabled: boolean) {
    this.waterMotion = enabled;
    this.waterLayer.setFrozen(!enabled);
  }

  /** Shows (true) or hides (false) the wind gust on the bog lakes: the player's "Wind on lakes" motion setting. */
  setLakeMotion(enabled: boolean) {
    this.bogLakeLayer.setMotion(enabled);
  }

  /** Freezes (false) or resumes (true) the drift of the fog and mist layers. */
  setFogMotion(enabled: boolean) {
    this.fogMotion = enabled;
  }

  /** The HUD motion setting (`motionPreferences.hudEnabled`): off, the area overlay only fades instead of drawing and popping. */
  setHudMotion(enabled: boolean) {
    this.hudMotion = enabled;
  }

  /**
   * Turns `buildings-anim` art on/off, per the `animationPreference`
   * singleton (see `useHexMapRenderer`'s wiring). Just records the wanted
   * state and defers the actual load/unload to `syncAnimationAtlases`
   * (already run from every `rebuildAll`) so it applies once `this.textures`
   * exists and covers a later mode switch into settlement or wasted-pack
   * reveal the same way `maybeLoadWastedPack` does — rather than duplicating
   * those readiness checks here.
   */
  setAnimationsEnabled(enabled: boolean) {
    if (this.animationsEnabled === enabled) return;
    this.animationsEnabled = enabled;
    // rebuildAll() itself calls syncAnimationAtlases() (see below) — routing
    // through it here too, rather than calling that directly, is what makes
    // a toggle that arrives before this.textures exists yet safe: this is a
    // no-op then (same early-out rebuildAll always has), and the *later*
    // rebuildAll once texture loading finishes picks up the flag change.
    this.rebuildAll();
  }

  /**
   * Releases `buildings-anim`/`wasted-buildings-anim` (see `textures.ts`'s
   * `unloadAnimAtlases`/`unloadPackAnimAtlases`) once `this.animationsEnabled`
   * is off. Loading is not done here: it follows what the map draws
   * (`requestDrawnAnimUnits`, run right after each `rebuildTerrain`). World
   * mode never draws tile art at all (`WORLD_TERRAIN_FILL`), so this is a
   * no-op there — same guard `maybeLoadWastedPack` uses.
   *
   * Disabling merely drops `animTop` from `this.textures` and rebuilds:
   * `topAnimFor` then resolves undefined for every tile, and the ordinary
   * per-tile draw path's own `syncTopAnim` call (see its doc comment) is
   * what actually puts each sprite back on its static texture and returns
   * any pooled overlay sprite — there is no separate cleanup to do here.
   * The atlas unload itself only has to happen after that rebuild has run
   * (enqueued via `rebuildAll`'s caller), never before, or a still-drawing
   * sprite would be pointing at an already-destroyed texture.
   */
  private syncAnimationAtlases() {
    if (this.options.mode !== 'settlement' || !this.textures) return;
    if (this.animationsEnabled) return;

    if (this.animUnitsRequested.size > 0 || this.wastedAnimActive) {
      this.stopTopAnimations();
      this.textures = { ...this.textures, animTop: {} };
      // The next rebuildAll (this method's own callers already trigger one)
      // re-syncs every currently-animated sprite back to static via
      // syncTopAnim before this releases the atlas's GPU memory below —
      // queued as a microtask so it runs after that synchronous rebuild.
      Promise.resolve().then(() => {
        unloadAnimAtlases();
        unloadPackAnimAtlases('wasted');
      });
    }
  }

  /**
   * Forgets every clip on the map and every animation request, for the callers that are about to free the clips' textures. The rebuild
   * that follows only re-syncs the top sprites it actually redraws (a deep-fog-only viewport redraws none), so every clip's playback
   * state is dropped here: `advanceTopAnimations` must never assign one of those textures to a sprite again. A released sprite goes
   * blank until that rebuild hands it its static texture — never left on a frame that is about to be destroyed.
   */
  private stopTopAnimations() {
    this.animUnitsRequested.clear();
    this.wastedAnimActive = false;
    this.animGeneration++;
    for (const [key, state] of [...this.topAnimState]) {
      state.sprite.texture = Texture.EMPTY;
      this.releaseTopAnim(key);
    }
  }

  /**
   * Draws the map from the asset pack that is active now (assetPack.ts), after a switch. The old art stays on screen until the new
   * pack's ground, the buildings asked for so far and the parts of the world in view (wasted, frozen, peak) are loaded; then all of it
   * is swapped in one rebuild. The clips follow as on a first load. Rejects when art fails to load: the map then still shows the old
   * art, so the caller must not free it. Resolves without drawing when a later call took over or the renderer went away.
   */
  async reloadArt(): Promise<void> {
    // Mount has not asked for art yet: it will ask for the active pack's.
    if (!this.terrainReady) return;
    const generation = ++this.artGeneration;
    // Mount's own first load may still be coming in from the old pack; it writes `this.textures` when it does.
    await this.terrainReady.catch(() => {});
    const families = [...this.familiesRequested];
    const packs = [
      ...(this.wastedPackLoading ? (['wasted'] as const) : []),
      ...(this.frozenPackLoading ? (['frozen'] as const) : []),
      ...(this.peakPackLoading ? (['peak'] as const) : []),
    ];
    let buildings: TileTextures | undefined;
    const [terrain, ...packArt] = await Promise.all([
      loadTerrainAtlas(),
      ...packs.map((pack) => loadPackAtlases(pack)),
      requestStaticFamilies(families, (textures) => {
        buildings = textures;
      }),
    ]);
    if (this.destroyed || generation !== this.artGeneration) return;

    // Nothing may hold a texture of the old pack after this: the caller frees its pages.
    this.finishPendingTransitionFades();
    this.stopTopAnimations();
    // A family released while its new art was on the way is out of the loader again.
    const buildingArt = buildings && removeFamiliesFromTextures(buildings, this.familiesReleased);
    this.textures = [buildingArt, ...packArt].reduce<TileTextures>((all, art) => (art ? mergeTileTextures(all, art) : all), terrain);
    if (packs.includes('peak')) this.peakPackLoaded = true;
    this.familiesRequested = new Set(families.filter((family) => !this.familiesReleased.has(family)));
    this.familiesPending.clear();
    this.lastTerrainPlan = null;
    this.setWinter(activeAssetPack() === 'snow');
    this.rebuildAll();
    this.applyBuildGhosts();
  }

  /**
   * Asks the animation atlases for the clips of the units `rebuildTerrain` just drew (`drawnAnimUnits`: a family in one orientation),
   * only those no earlier call asked for, so panning to new ground loads just what that ground shows. Run right after each
   * `rebuildTerrain`; each batch of pages merges into `this.textures` and rebuilds, which finds nothing new to ask for. Nothing loads
   * while animations are off. Once the wasted pack is revealed its animation atlas is asked for every unit requested so far (and
   * for each later one), since the unit of a wasted tile is not known apart from a green one.
   */
  private requestDrawnAnimUnits() {
    if (this.options.mode !== 'settlement' || !this.textures || !this.animationsEnabled) return;
    const fresh = [...this.drawnAnimUnits].filter((u) => !this.animUnitsRequested.has(u));
    const wastedNow = !this.wastedAnimActive && this.options.worldModel.isWastedRevealed();
    for (const u of fresh) this.animUnitsRequested.add(u);
    if (fresh.length > 0) this.loadAnim(requestAnimUnits, fresh, true);
    if (wastedNow) {
      this.wastedAnimActive = true;
      this.loadAnim((units, onTextures) => requestPackAnimUnits('wasted', units, onTextures), [...this.animUnitsRequested], false);
    } else if (this.wastedAnimActive && fresh.length > 0) {
      this.loadAnim((units, onTextures) => requestPackAnimUnits('wasted', units, onTextures), fresh, false);
    }
  }

  /**
   * Asks the static family loader for the building families `rebuildTerrain` just drew (`drawnFamilies`, known from the tiles before
   * their art is loaded) that no earlier call asked for: their `buildings-level1` pages, then their `buildings-static` pages, a page
   * at a time. Run right after each `rebuildTerrain`; panning to ground with other buildings asks for those families only. Each page is
   * merged into `this.textures` and redrawn when it changes what is drawn (`redrawChangedArt`); once a request has all its pages the
   * map rebuilds once more, which is when the animation units of the now complete families are found (`requestDrawnAnimUnits`).
   */
  private requestDrawnFamilies() {
    if (this.options.mode !== 'settlement' || !this.textures) return;
    const fresh = [...this.drawnFamilies].filter((f) => !this.familiesRequested.has(f));
    const first = this.firstFamilies.pending;
    if (fresh.length === 0) {
      if (first) this.firstFamilies.begin(Promise.resolve());
      return;
    }
    const request = this.loadFamilies(fresh, first ? (loaded, total) => this.firstFamilies.report(loaded, total) : undefined);
    if (first) this.firstFamilies.begin(request);
  }

  /** Runs one static family request: merges each page into `this.textures` and redraws what it changes, then rebuilds once when the families are complete. Resolves when the request has all its pages; rejects (after logging) when one failed. */
  private loadFamilies(families: string[], onPage?: (loaded: number, total: number) => void): Promise<void> {
    for (const family of families) {
      this.familiesRequested.add(family);
      this.familiesPending.add(family);
      this.familiesReleased.delete(family);
    }
    const generation = this.artGeneration;
    return requestStaticFamilies(
      families,
      (partial) => {
        if (this.destroyed || !this.textures || generation !== this.artGeneration) return;
        this.textures = mergeTileTextures(this.textures, removeFamiliesFromTextures(partial, this.familiesReleased));
        this.redrawChangedArt();
        // A build ghost whose family just arrived has its art now.
        if (this.buildGhostStates.length > 0) this.applyBuildGhosts();
      },
      onPage,
    ).then(
      () => {
        if (generation !== this.artGeneration) return;
        for (const family of families) this.familiesPending.delete(family);
        if (!this.destroyed && this.textures) this.rebuildAll();
      },
      (err) => {
        if (generation !== this.artGeneration) return;
        // What was not loaded is asked for again by the next rebuild.
        for (const family of families) {
          this.familiesRequested.delete(family);
          this.familiesPending.delete(family);
        }
        console.warn('Building art failed to load; those buildings stay terrain-only', err);
        throw err;
      },
    );
  }

  /**
   * After a settlement switch, once its first view is drawn and the camera has settled: frees the building art of every family the
   * new view does not draw (static pages and their animation pages), so the GPU holds the art of the island on screen. The families
   * leave `this.textures` in the same synchronous step the loader forgets them, before their pages are destroyed, so nothing drawn
   * afterwards holds a destroyed texture. Not run while panning: the ground next door is asked for, never released.
   */
  private releaseUndrawnFamilies() {
    if (!this.textures) return;
    const keep = new Set([...this.drawnFamilies, ...this.ghostFamilies()]);
    const released = releaseStaticFamilies(keep);
    if (released.length === 0) return;
    const gone = new Set(released);
    // A transition ghost still fading out may show a texture of those pages.
    this.finishPendingTransitionFades();
    this.textures = removeFamiliesFromTextures(this.textures, gone);
    for (const family of gone) {
      this.familiesRequested.delete(family);
      this.familiesPending.delete(family);
      this.familiesReleased.add(family);
    }
    // The clips of those families: out of `animTop` with the static art above, their requests forgotten and their pages freed (a unit of a family that stays keeps its pages).
    for (const unit of [...this.animUnitsRequested]) if (gone.has(parseAnimUnit(unit).family)) this.animUnitsRequested.delete(unit);
    void releaseAnimPagesNotFor(this.animUnitsRequested).catch((err) => console.warn('Animation pages of released families failed to unload', err));
  }

  /** The families of the build ghosts on the map, which draw their building's art whether or not a hex of the view does. */
  private ghostFamilies(): string[] {
    if (this.options.mode !== 'settlement' || !this.textures) return [];
    const lineWalls = fittingWallGhostKeys(this.buildGhostStates);
    const families: string[] = [];
    for (const ghost of this.buildGhostStates) {
      const plan = this.buildGhostPlan(ghost.coord, ghost.type, lineWalls);
      const family = plan?.kind === 'art' ? staticFamilyFor(plan.tile, plan.art) : undefined;
      if (family) families.push(family);
    }
    return families;
  }

  /** Runs one anim request, merging each batch of clips into `this.textures` (unless animations went off or the renderer went away meanwhile) and rebuilding. */
  private loadAnim(
    request: (
      units: string[],
      onTextures: (textures: TileTextures) => void,
      onPage?: (loaded: number, total: number) => void,
    ) => Promise<void>,
    units: string[],
    progress: boolean,
  ) {
    const generation = this.animGeneration;
    const live = () => !this.destroyed && !!this.textures && this.animationsEnabled && generation === this.animGeneration;
    request(
      units,
      (partial) => {
        if (!live()) return;
        this.textures = mergeTileTextures(this.textures!, removeFamiliesFromTextures(partial, this.familiesReleased));
        this.rebuildAll();
      },
      progress ? (loaded, total) => this.options.onAnimationLoad?.({ loaded, total }) : undefined,
    ).catch((err) => {
      if (generation === this.animGeneration) for (const u of units) this.animUnitsRequested.delete(u);
      console.warn('Animation atlas failed to load; buildings stay on static art', err);
    });
  }

  /**
   * Loads the frozen atlas pack's static art (`frozen-terrain`/
   * `frozen-buildings-static` — see `loadPackAtlases`; the pack ships no
   * animation pages yet, so `syncAnimationAtlases` has nothing to add for
   * it) once the world has the frozen isles flag on
   * (`WorldModel.isFrozenEnabled`), merging it into `this.textures` — same
   * shape as `maybeLoadWastedPack`, just gated on the admin flag instead of
   * the endboss reveal. Frozen isle generation itself is not implemented
   * yet, so this only makes the `frozen-*` art available; no tile actually
   * uses it until that generation exists.
   */
  private maybeLoadFrozenPack() {
    if (this.options.mode !== 'settlement' || !this.textures) return;
    if (this.frozenPackLoading) return;
    if (!this.options.worldModel.isFrozenEnabled()) return;

    const generation = this.artGeneration;
    this.frozenPackLoading = loadPackAtlases('frozen')
      .then((frozen) => {
        if (this.destroyed || !this.textures || generation !== this.artGeneration) return;
        this.textures = mergeTileTextures(this.textures, frozen);
        this.rebuildAll();
      })
      .catch((err) => {
        console.warn('Frozen atlas pack failed to load', err);
      });
  }

  /**
   * Loads the `peak` atlas pack (`peak-terrain` — see `loadPackAtlases`) on a world whose `mountainStyle` is `peak`, and merges
   * it into `this.textures`, same shape as `maybeLoadFrozenPack`. A `singleTile` world never loads it. Until it lands (or if it
   * fails) every peak-covered hex draws single-tile.
   */
  private maybeLoadPeakPack() {
    if (this.options.mode !== 'settlement' || !this.textures) return;
    if (this.peakPackLoading) return;
    if (this.options.worldModel.getMountainStyle() !== 'peak') return;

    const generation = this.artGeneration;
    this.peakPackLoading = loadPackAtlases('peak')
      .then((peak) => {
        if (this.destroyed || !this.textures || generation !== this.artGeneration) return;
        this.textures = mergeTileTextures(this.textures, peak);
        this.peakPackLoaded = true;
        this.rebuildAll();
      })
      .catch((err) => {
        console.warn('Peak atlas pack failed to load; peak mountains stay on single-tile art', err);
      });
  }

  /**
   * A streamed art page was merged into `this.textures`. Each partial page used to force a full rebuild + water mask redraw + map
   * draw even when no hex on screen uses its art; on a slow device that is a frame of map work per page while the art streams in.
   * So plan the drawn hexes again and rebuild only when the art they use changed.
   */
  private redrawChangedArt() {
    if (!this.app) return;
    const last = this.lastTerrainPlan;
    if (this.options.mode !== 'settlement' || !last || !this.textures) {
      this.rebuildAll();
      return;
    }
    const plan = this.planTerrainEntries(last.coords, last.fogActive);
    if (sameTerrainEntries(plan.baseEntries, last.baseEntries) && sameTerrainEntries(plan.topEntries, last.topEntries)) return;
    this.freshTerrainPlan = { coords: last.coords, fogActive: last.fogActive, plan };
    try {
      this.rebuildAll();
    } finally {
      this.freshTerrainPlan = null;
    }
  }

  private rebuildAll() {
    if (!this.app) return;
    if (this.options.mode === 'settlement' && !this.textures) return;
    this.maybeLoadWastedPack();
    this.maybeLoadFrozenPack();
    this.maybeLoadPeakPack();
    this.syncAnimationAtlases();
    this.lastBuiltCamera = { ...this.camera };
    const rebuildStart = performance.now();
    this.lastRebuildAtMs = rebuildStart;
    const fogActive = this.isFogActive();
    const rect = visibleWorldRect(this.camera, this.viewport, VISIBLE_RECT_MARGIN);
    this.rebuildBounds = this.scanBoundsOfRect(rect);
    const coords = this.coordsInRect(rect, this.scanClipSources(fogActive));
    // The ground and everything drawn straight onto it (the bog edge border) share one crop, so nothing outlines a hex
    // the preview never draws.
    const groundCoords =
      this.options.mode === 'settlement' && !this.settlement()
        ? previewGroundCoords(coords, this.options.worldModel, this.options)
        : coords;
    const deepFogOnly =
      this.options.mode === 'world' && fogActive && fogDebugFlags.terrainCull && this.isEntirelyDeepFog(rect);
    this.deepFogOnly = deepFogOnly;

    let phaseStart = performance.now();
    if (deepFogOnly) {
      // isEntirelyDeepFog already confirmed every visible hex sits under
      // fully opaque unknown fog — terrain/borders drawn under it would be
      // fully hidden by the whiteMistLayer mesh regardless, so there's
      // nothing to gain by building either.
      fogPerfStats.terrainDrawnCount = 0;
      fogPerfStats.terrainCulledCount = 0;
    } else {
      this.rebuildTerrain(groundCoords, fogActive);
      this.requestDrawnFamilies();
      this.requestDrawnAnimUnits();
      // The first view of another island is drawn once the camera has come to rest on it (an easing camera still shows the old ground).
      if (this.staticReleasePending && !this.cameraAnim && this.options.mode === 'settlement') {
        this.staticReleasePending = false;
        this.releaseUndrawnFamilies();
      }
    }
    fogPerfStats.terrainMs = performance.now() - phaseStart;

    if (this.options.mode === 'world' && !deepFogOnly) {
      this.rebuildRivers(coords, fogActive);
    } else {
      this.riverLayer.clear();
    }

    phaseStart = performance.now();
    this.rebuildBogEdges(groundCoords);
    // After the bog edges: the lake mask has the fringe cut out of it, so it is drawn from the terrain's lake entries and the edges' shapes.
    this.refreshBogLake();
    fogPerfStats.bogEdgesMs = performance.now() - phaseStart;

    phaseStart = performance.now();
    this.rebuildBorders(coords, fogActive, deepFogOnly);
    fogPerfStats.bordersMs = performance.now() - phaseStart;

    phaseStart = performance.now();
    this.rebuildMarkers();
    fogPerfStats.markersMs = performance.now() - phaseStart;

    if (this.options.mode === 'world' && !deepFogOnly) {
      // Same shortcut as terrain above — the open-water wave strokes this
      // recomputes would be drawn (by onTick's own deepFogOnly check) under
      // the same opaque backdrop, so there's nothing to gain by refreshing
      // wavePoints for hexes that are entirely hidden.
      phaseStart = performance.now();
      this.rebuildWaves(fogActive);
      fogPerfStats.wavesMs = performance.now() - phaseStart;
    } else {
      fogPerfStats.wavesMs = 0;
      fogPerfStats.waveDrawnCount = 0;
      fogPerfStats.waveCulledCount = 0;
    }

    // §3.6: the water mesh is off entirely where it would be invisible — the
    // landing page's preview (which draws no water at all today) and a
    // deepFogOnly viewport, where it would be both hidden under opaque mist and
    // the most expensive thing on screen.
    const waterSuppressed = deepFogOnly || !this.isFogActive();
    this.waterLayer.setSuppressed(waterSuppressed);
    this.bogLakeLayer.setSuppressed(waterSuppressed);
    // A suppressed mesh has nothing to read the mask, so a bake owed from
    // before it was suppressed is owed no longer — the next rebuild that
    // un-suppresses it re-asks the coverage question from scratch.
    fogPerfStats.waterMaskMs = 0;
    if (waterSuppressed) this.waterMaskDirty = false;
    else this.maybeBakeWaterMask();

    fogPerfStats.hexCount = coords.length;
    fogPerfStats.totalMs = performance.now() - rebuildStart;
    this.coveredWarmup.request();
  }

  /**
   * Re-bakes the water mask if the viewport has left the region the current
   * one covers — unless a pan/zoom gesture is in progress, in which case it
   * only records that a bake is owed (see `waterMaskDirty`) and `onTick`
   * services it once the gesture settles.
   *
   * Coverage is checked against the *bare* viewport rect, not `rebuildAll`'s
   * `VISIBLE_RECT_MARGIN`-inflated one. The inflated rect was double-counting
   * the margin: the mask reaches MASK_MARGIN_TILES (3) past whatever rect it
   * is baked from, so asking it to cover a rect already 2 tiles oversized left
   * a single tile of real pan slack out of the three the margin is there to
   * give. The mask is still *baked* from the inflated rect, so the extra
   * reach is kept — only the question "does what's on screen still fall
   * inside it" is asked about what is actually on screen.
   */
  private maybeBakeWaterMask() {
    const { worldModel } = this.options;
    // The reveal flag isn't part of the viewport, so a coverage check alone
    // would never notice it flipped — drop the recorded region outright so
    // the coverage check below always misses and a fresh bake goes out.
    if (
      this.waterMaskRegionBuilt &&
      (this.waterMaskWastedRevealed !== worldModel.isWastedRevealed() ||
        this.waterMaskRevision !== worldModel.waterMaskRevision)
    ) {
      this.waterMaskRegionBuilt = null;
    }
    const viewport = visibleWorldRect(this.camera, this.viewport);
    if (this.waterMaskRegionBuilt && waterMaskCovers(this.waterMaskRegionBuilt, viewport)) return;
    // A bake already out with the worker that covers what is on screen is the
    // bake this call wanted — asking again would only supersede it and start
    // the wait over.
    const outstanding = this.maskBaker.pendingRegion;
    if (outstanding && waterMaskCovers(outstanding, viewport)) return;
    // A drag or a wheel/pinch zoom moves the camera on almost every frame, and
    // each step that grows the viewport invalidates coverage again — baking
    // per step means paying the most expensive work in the renderer several
    // times over for masks that are superseded before they are looked at.
    // Unlike the terrain rebuild this isn't throttled but deferred outright:
    // at DRAG_REBUILD_THROTTLE_MS a single bake can overrun the throttle
    // window several times, so throttling would still stall the gesture.
    // A camera *animation* (the founding transition) is not a gesture in this
    // sense — it is a fixed, short move, so deferring its bake would only
    // withhold the water for the length of the ease.
    if (this.dragging || this.wheeling || this.keyPanning) {
      this.waterMaskDirty = true;
      return;
    }
    this.waterMaskDirty = false;
    const region = waterMaskRegion(visibleWorldRect(this.camera, this.viewport, WATER_MASK_VIEW_MARGIN), TILE_W);
    // Timed rather than estimated: the bake is one isoPixelToAxial per texel
    // plus three distance transforms, and it is the only CPU work this
    // feature does — everything else it costs is on the GPU, where this
    // codebase has no timer to read (see waterPerfStats).
    const bakeStart = performance.now();
    const mask = this.maskBaker.bake(
      {
        region,
        tileWidth: TILE_W,
        tileHeight: TILE_H,
        seed: worldModel.seed,
        generation: worldModel.generation,
        wastedRevealed: worldModel.isWastedRevealed(),
        // Both modes draw sea foam, so both need the mouths.
        noFoamHexes: worldModel.riverMouthHexKeys(),
        landHexes: worldModel.seaBogHexKeys(),
        revision: worldModel.waterMaskRevision,
      },
      this.waterMaskTerrain(),
    );
    if (!mask) return; // off to the worker; applyWaterMask finishes it
    this.applyWaterMask(mask, region, performance.now() - bakeStart, false, worldModel.isWastedRevealed(), worldModel.waterMaskRevision);
  }

  /**
   * Installs a freshly baked mask, whichever thread baked it.
   *
   * `waterMaskRegionBuilt` is only set here, so a worker bake that is still in
   * flight leaves the previous mask both displayed and recorded — the sea
   * keeps the foam it had rather than losing it for the length of the bake,
   * and the coverage check keeps answering about a mask that actually exists.
   */
  private applyWaterMask(
    mask: WaterMask,
    region: WaterMaskRegion,
    bakeMs: number,
    onWorker: boolean,
    wastedRevealed: boolean,
    revision: number,
  ) {
    waterPerfStats.bakeMs = bakeMs;
    waterPerfStats.bakedOnWorker = onWorker;
    // Only a bake this thread actually ran belongs in the rebuild breakdown.
    // A worker bake costs the frame nothing but the texture upload, so folding
    // its (larger) duration into `totalMs` would make the panel claim a stall
    // that did not happen — the number is still reported, next to the mask
    // size in the water panel, where it reads as what it is.
    fogPerfStats.waterMaskMs = onWorker ? 0 : bakeMs;
    waterPerfStats.maskWidth = mask.width;
    waterPerfStats.maskHeight = mask.height;
    waterPerfStats.bakes += 1;
    this.waterLayer.setMask(mask);
    this.waterMaskRegionBuilt = region;
    this.waterMaskWastedRevealed = wastedRevealed;
    this.waterMaskRevision = revision;
    this.refreshWaterDry();
  }

  /**
   * Redraws the art dry mask and the river flow field over the water mask's region and binds them to the
   * water shader. Runs when a mask is applied or the sea hexes' art changes,
   * not per frame. Waits for the (lazily decoded) mask atlas on first use.
   */
  private refreshWaterDry() {
    const region = this.waterMaskRegionBuilt;
    const renderer = this.app?.renderer;
    if (this.options.mode !== 'settlement' || !region || !renderer) return;
    if (!this.waterDry.ready || !this.riverFlow.ready) {
      if (!this.waterDryLoadStarted) {
        this.waterDryLoadStarted = true;
        Promise.all([this.waterDry.load(), this.riverFlow.load()]).then(
          () => this.refreshWaterDry(),
          (err) => console.warn('HexMapRenderer: water dry / river masks failed to load', err),
        );
      }
      return;
    }
    this.waterLayer.setDryTexture(this.waterDry.draw(renderer, region.rect, this.waterDryEntries, TILE_W));
    this.waterLayer.setRiverFlowTexture(this.riverFlow.draw(renderer, this.riverFlowEntries, TILE_W), this.riverFlow.rect, this.riverFlow.psiTexture);
    // Both masks are render textures the water shaders sample: redrawn in place, the same source object changes content.
    this.renderRequested = true;
    this.waterCache.invalidate();
  }

  /**
   * Redraws the bog lakes' wet mask over the lakes' bounding rect and hands it to the gust mesh. Runs when the terrain is rebuilt, not per
   * frame. Waits for the (lazily decoded) lake mask atlas on first use.
   */
  private refreshBogLake() {
    const renderer = this.app?.renderer;
    if (this.options.mode !== 'settlement' || !renderer) return;
    const bounds = entriesWorldBounds(this.bogLakeEntries, TILE_W);
    if (!bounds) {
      this.bogLakeLayer.setLake(null, null);
      return;
    }
    if (!this.bogLakeMask.ready) {
      if (!this.bogLakeLoadStarted) {
        this.bogLakeLoadStarted = true;
        this.bogLakeMask.load().then(
          () => this.refreshBogLake(),
          (err) => console.warn('HexMapRenderer: bog lake masks failed to load', err),
        );
      }
      return;
    }
    const mask = this.bogLakeMask.draw(renderer, bounds, this.bogLakeEntries, TILE_W);
    this.cutBogEdgesFromLakeMask(renderer, bounds);
    this.bogLakeLayer.setLake(mask, bounds);
    // The lake mask is a render texture redrawn in place; the lake gust sits in the water cache, which samples it.
    this.renderRequested = true;
    this.waterCache.invalidate();
  }

  /**
   * Erases the bog edge fringe (the peat rims and the moss, both halves) from the lake wet mask, so the gust never shades what the fringe
   * paints over a lake tile's rim. The mask is baked from the tile art alone and can't know about the fringe, which is why the gust used to
   * sit under the bog edges; cutting it out lets the gust draw with the water. The Graphics here only share the layer's cached contexts.
   */
  private cutBogEdgesFromLakeMask(renderer: Renderer, bounds: { minX: number; minY: number; maxX: number; maxY: number }) {
    const { under, over } = this.bogEdgeShown;
    if (under.length === 0 && over.length === 0) return;
    const cut = new Container();
    for (const ctx of [...under, ...over]) {
      const g = new Graphics(ctx);
      g.blendMode = 'erase';
      cut.addChild(g);
    }
    this.bogLakeMask.cut(renderer, bounds, cut);
    // Graphics given a context don't own it: only the shells go.
    cut.destroy({ children: true });
  }

  /**
   * What the bake is allowed to ask about terrain — the *fallback* path's
   * lookup, used only where there is no worker to bake on (jsdom, a browser
   * that refuses a module worker).
   */
  private waterMaskTerrain(): TerrainLookup {
    return waterMaskTerrainFor(this.options.worldModel);
  }

  /** Whether the last `fogInView()` found fog-free ground only (the fog work was skipped). */
  get fogSkipped(): boolean {
    return this.fogSkippedLast;
  }

  /**
   * False only when the server mask provably has no fog in view: every hex in the visible rect (plus one hex each side)
   * has R = G = 0 within 2 hex steps (`FogCoverage.allFogFreeIn`). Army vision only lowers the mask, so it can't add fog.
   * Cached per camera, viewport, coverage object, revealing and debug state. Coming back to fog invalidates the field.
   */
  private fogInView(): boolean {
    const coverage = this.options.worldModel.getFogCoverage();
    const revealing = this.fogField.revealing;
    const key = fogDebugFlags.skipOutOfView && !fogDebugFlags.showRawMask && !fogDebugFlags.showEffectiveMask;
    const c = this.camera;
    const cache = this.fogInViewCache;
    if (
      !cache || cache.coverage !== coverage || cache.revealing !== revealing || cache.enabled !== key
      || cache.x !== c.x || cache.y !== c.y || cache.zoom !== c.zoom
      || cache.w !== this.viewport.width || cache.h !== this.viewport.height
    ) {
      let inView = true;
      if (key && coverage && !revealing) {
        const rect = visibleWorldRect(c, this.viewport);
        const colPitch = TILE_W * 0.75;
        inView = !coverage.allFogFreeIn(
          Math.floor(rect.minX / colPitch) - 1,
          Math.ceil(rect.maxX / colPitch) + 1,
          Math.floor(rect.minY / TILE_H) - 1,
          Math.ceil(rect.maxY / TILE_H) + 1,
        );
      }
      // The field was not updated while skipped: drop its stale snapshots (and drift blend) before it shows again.
      if (inView && cache && !cache.inView) this.fogField.invalidate();
      this.fogInViewCache = {
        coverage, revealing, enabled: key, x: c.x, y: c.y, zoom: c.zoom,
        w: this.viewport.width, h: this.viewport.height, inView,
      };
    }
    this.fogSkippedLast = !this.fogInViewCache!.inView;
    return this.fogInViewCache!.inView;
  }

  private fogInViewCache: {
    coverage: FogCoverageLookup | null; revealing: boolean; enabled: boolean;
    x: number; y: number; zoom: number; w: number; h: number; inView: boolean;
  } | null = null;
  private fogSkippedLast = false;

  /**
   * True only when it's certain no settlement's fog influence
   * (exploredRadius + FOG_TERRAIN_CULL_HEXES, converted to world-space
   * pixels) reaches anywhere into `rect` — i.e. every hex in the current
   * viewport sits under fully opaque unknown fog, so terrain/wave/border
   * work for the whole rebuild can be skipped (the fog mesh paints over all
   * of it regardless).
   *
   * This checks settlement *positions* — O(settlements) — rather than
   * scanning every visible hex's isExplored/distanceBeyondExplored. An
   * earlier version did exactly that per-hex scan, checking `coords` and
   * bailing out at the first explored hex it found — cheap in principle (no
   * geometry, just lookups), but wrong in practice: raster (column-major)
   * scan order has no relationship to distance from a settlement, so for a
   * *mixed* viewport (a settlement's own default world-map view, not a
   * deep-ocean pan) the scan could walk a large fraction of a low-zoom
   * viewport's thousands of hexes before reaching the one explored hex that
   * lets it return false — on every rebuild, even though the answer never
   * changes. Measured ~1.7x *slower* per rebuild than before this
   * optimisation existed at all, for exactly the common "looking at your
   * own island" case it was never supposed to touch. A bounding check
   * against known settlement positions answers the same question in a
   * small, fixed number of comparisons regardless of viewport hex count —
   * and, being generous rather than exact about the radius, can only ever
   * *under*-apply the optimisation (safe), never wrongly skip real content.
   */
  private isEntirelyDeepFog(rect: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
    const { worldModel } = this.options;
    // Ground the server's mask leaves clear (explored earlier, no vision discs any more) is not under opaque fog.
    const coverage = worldModel.getFogCoverage();
    if (coverage) {
      const colPitch = TILE_W * 0.75;
      const colMin = Math.floor(rect.minX / colPitch) - 1;
      const colMax = Math.ceil(rect.maxX / colPitch) + 1;
      const rowMin = Math.floor(rect.minY / TILE_H) - 1;
      const rowMax = Math.ceil(rect.maxY / TILE_H) + 1;
      if (coverage.anyClearIn(colMin, colMax, rowMin, rowMax)) return false;
    }
    for (const s of worldModel.listSettlements()) {
      const grid = isoGridPosition({ q: s.q, r: s.r }, TILE_W, TILE_H);
      // TILE_W alone already exceeds one hex's actual pixel pitch in every
      // direction, so multiplying by it (rather than the tighter per-axis
      // pitch) only ever over-, never under-, estimates how far a
      // settlement's influence reaches.
      const radiusPx = (worldModel.exploredRadius(s) + FOG_TERRAIN_CULL_HEXES) * TILE_W;
      const reaches =
        grid.x + radiusPx >= rect.minX &&
        grid.x - radiusPx <= rect.maxX &&
        grid.y + radiusPx >= rect.minY &&
        grid.y - radiusPx <= rect.maxY;
      if (reaches) return false;
    }
    // An army's live reveal clears ground the mask still covers.
    for (const a of this.armyCullSources) {
      const grid = isoGridPosition({ q: a.q, r: a.r }, TILE_W, TILE_H);
      const radiusPx = a.radius * TILE_W;
      if (
        grid.x + radiusPx >= rect.minX &&
        grid.x - radiusPx <= rect.maxX &&
        grid.y + radiusPx >= rect.minY &&
        grid.y - radiusPx <= rect.maxY
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * Once-per-rebuild prune of the settlement list to the ones whose
   * explored ring (current vision; ground the server's `FogCoverage` keeps
   * clear is checked separately in `isPastTerrainCull`) can still reach
   * `bounds` (see fogSourcesNear). Shared by
   * isPastTerrainCull's two callers (rebuildTerrain, rebuildTerrainFlat) so
   * a single settlement walk replaces what would otherwise be a fresh
   * distanceBeyondExplored scan over every settlement, per hex.
   */
  private unexploredFogSources(bounds: AxialBounds | null): FogSource[] {
    const { worldModel } = this.options;
    return fogSourcesNear(worldModel.listSettlements(), (s) => worldModel.exploredRadius(s), bounds, FOG_TERRAIN_CULL_HEXES);
  }

  /**
   * Whether an unexplored hex is far enough past the scouted ring that
   * there's nothing to gain by drawing terrain there — the fog mesh above
   * it is guaranteed fully opaque (unknown ramp saturated) past
   * FOG_TERRAIN_CULL_HEXES. Shared by rebuildTerrain (settlement tile art)
   * and rebuildTerrainFlat (world-map flat fill) so the two agree.
   */
  private isPastTerrainCull(q: number, r: number, fogSources: FogSource[]): boolean {
    return isPastTerrainCullOf(q, r, fogSources, this.options.worldModel.getFogCoverage(), this.armyCullSources);
  }

  /** The base and top art of a river hex (see riverTexturesFor), resolved from the world alone. */
  private riverTexturesAt(c: AxialCoord, river: RiverTile) {
    const { worldModel } = this.options;
    // Only a Mouth's orientation actually needs this (see
    // riverTexturesFor/mouthOrientationOf) — skip the neighbour scan
    // for every other shape.
    const seaDirection = river.shape === 'mouth' ? worldModel.seaFacingDirectionOf(c, river.inDirections[0]) : null;
    // Likewise, only a Spring's art actually branches on this.
    const springShape = river.shape === 'spring' ? worldModel.springShapeAt(c) : undefined;
    // Only straight/bend/bend60 (and never a wasted/lava tile — see
    // riverTexturesFor) actually draw a variant.
    const riverVariant = river.wasted ? 'plain' : worldModel.riverVariantAt(c, river.shape);
    return riverTexturesFor(this.textures!, river, seaDirection, springShape, riverVariant);
  }

  /**
   * Which art a hex draws, decided in one place: `rebuildTerrain` derives its base and top sprites from it, and the river flow
   * (see `baseArtOf`) reads the base of hexes outside the viewport too, so the two can never disagree. Resolved from the world alone.
   * The order of the branches is the order of precedence:
   * - a giant replaces only the hex's top (its base stays the plain ground's);
   * - a wildlife camp draws its guarded art on the ground's base (a river camp brings its own river base); a camp whose art cannot
   *   be resolved falls through and draws as plain ground;
   * - an Utgard wall piece or a Jötun watchtower draws its server-resolved piece at its current level;
   * - a wall hex (palisade or gate) draws the piece its wall neighbours decide, without an animated top (a build ghost also counts
   *   the painted line's fitting hexes, `ghostLineWalls`, as wall);
   * - a Sawmill/Crop Mill on a river tile draws its building+river composite instead of the plain river art;
   * - a river hex draws its river art;
   * - anything else draws the plain tile.
   */
  private terrainArtPlanAt(c: AxialCoord, tile: Tile, river: RiverTile | undefined, ghostLineWalls?: ReadonlySet<string>): TerrainArtPlan {
    const { worldModel } = this.options;
    const textures = this.textures!;
    if (tile.giant) {
      // On a peak-style world the mountain giant stands on a range core (the peak rule's giant slot): the core's own peak
      // piece draws it, so the range stays one landform instead of the single-tile giant art cutting into it.
      const peak = tile.giant.family === 'giantmountain' ? this.peakPlanAt(c, tile) : undefined;
      return peak ?? { kind: 'giant', tile };
    }
    if (drawnCampOf(tile)) {
      const campArt = campArtFor(textures, tile, river);
      if (campArt) return { kind: 'art', tile: { ...tile, orientation: campArt.orientation }, art: campArt.riverArt, animated: true };
    }
    const endgame = endgameDrawTile(tile);
    if (endgame) return { kind: 'art', tile: endgame.tile, art: endgame.art, animated: true };
    if (isWallBuilding(tile.buildingType)) {
      const built = worldModel.wallNeighbourFlags(c);
      const art = palisadeArtFor({
        wallNeighbours: ghostLineWalls ? ghostWallNeighbourFlags(c, built, ghostLineWalls) : built,
        coastalWater: tile.terrain === 'sea',
        gate: tile.buildingType === 'palisadegate',
      });
      return { kind: 'art', tile, art, animated: false };
    }
    const riverArt = river && tile.buildingType ? riverBuildingArtFor(tile.buildingType, river) : undefined;
    if (riverArt) return { kind: 'art', tile, art: riverArt, animated: true };
    const peak = this.peakPlanAt(c, tile);
    if (peak) return peak;
    if (river) return { kind: 'river', river };
    return { kind: 'art', tile, animated: true };
  }

  /**
   * The peak piece plan of a hex (`peakPieces.ts`), on a world whose `mountainStyle` is `peak` only. A covered hex whose part
   * frame (or base override, on a water look's outflow hex) is missing from the loaded `peak` pack draws single-tile through the
   * ordinary plan instead; in dev each such hex is logged once. Without the pack every covered hex draws single-tile.
   */
  private peakPlanAt(c: AxialCoord, tile: Tile): TerrainArtPlan | undefined {
    const { worldModel } = this.options;
    if (worldModel.getMountainStyle() !== 'peak') return undefined;
    const coverage = worldModel.peakCoverageAt(c);
    if (!coverage) return undefined;
    const textures = this.textures!;
    const top = peakTopTextureFor(textures, coverage);
    const base = peakBaseTextureFor(textures, coverage);
    if (top && (base || !coverage.base)) return { kind: 'peak', tile, top, base };
    if (import.meta.env.DEV && this.peakPackLoaded) logMissingPeakFrame(c, coverage, !top);
    return undefined;
  }

  /**
   * The base art of a planned hex (see `terrainArtPlanAt`), plus the top it comes with when it is not drawn from the plan alone: a
   * river's top.
   */
  private baseArtOf(c: AxialCoord, plan: TerrainArtPlan): BaseArt {
    const textures = this.textures!;
    switch (plan.kind) {
      case 'giant':
        return { texture: baseTextureFor(textures, plan.tile) };
      case 'peak':
        // Every covered hex stands on the grass block (the pieces are a topping on it), unless the piece names a base there.
        return { texture: plan.base ?? baseTextureFor(textures, peakGroundOf(plan.tile)) };
      case 'river': {
        const { base, top } = this.riverTexturesAt(c, plan.river);
        return { texture: base, top: { texture: top } };
      }
      case 'art':
        return { texture: baseTextureFor(textures, plan.tile, plan.art) };
    }
  }

  /**
   * The per-hex art decision of a settlement rebuild: which base and top sprite each hex draws (and which animation units those
   * need), without touching any layer or renderer state. `rebuildTerrain` draws the result; `redrawChangedArt` plans again only to
   * compare it with what is on screen.
   */
  private planTerrainEntries(coords: AxialCoord[], fogActive: boolean): TerrainPlan {
    const { worldModel } = this.options;
    const textures = this.textures!;
    const animUnits = new Set<string>();
    const families = new Set<string>();
    const sheltered: AxialCoord[] = [];
    let drawn = 0;
    let culled = 0;
    const baseEntries = new Map<string, TerrainEntry>();
    const topEntries = new Map<string, TerrainEntry>();
    const fogSources =
      fogActive && fogDebugFlags.terrainCull ? this.unexploredFogSources(this.rebuildBounds) : [];

    for (const c of coords) {
      // Terrain is drawn under the fog (not just on explored ground) so it
      // can show through the thin part of the unexplored mist near the
      // scouted ring, instead of the tile popping into existence only once
      // the fog fully clears — but past FOG_TERRAIN_CULL_HEXES the mist
      // above it is guaranteed fully opaque (the shader's own ramp
      // saturates), so there's nothing to gain by drawing it that far out.
      if (
        fogActive &&
        fogDebugFlags.terrainCull &&
        !worldModel.isExplored(c.q, c.r) &&
        this.isPastTerrainCull(c.q, c.r, fogSources)
      ) {
        culled++;
        continue;
      }
      const tile = worldModel.getTile(c.q, c.r);
      // Rivers can't be derived from the seed the way terrain/orientation/
      // variant can (a path depends on the whole island) — live mode only,
      // fetched once per island and looked up here rather than folded into
      // Tile itself, so a tile cached before that fetch lands never goes
      // stale (see WorldModel.setRiverTiles).
      const river = worldModel.getRiverTile(c.q, c.r);
      const key = coordKey(c);
      const plan = this.terrainArtPlanAt(c, tile, river);
      const base = this.baseArtOf(c, plan);
      baseEntries.set(key, { texture: base.texture, coord: c });
      if (plan.kind === 'giant' || plan.kind === 'peak' || (plan.kind === 'art' && standsOnGround(tile))) sheltered.push(c);
      if (base.top) {
        topEntries.set(key, { texture: base.top.texture, coord: c });
      } else if (plan.kind === 'giant') {
        // A giant tile (see giantTiles.ts) replaces only this hex's *top* sprite.
        // A giant on a wasted island's own anchor tile renders with that
        // family's dedicated wasted art variant if the vendored pack has
        // one (today just giantvolcano_wasted) — falls back to the plain
        // family when the wasted variant's frames haven't loaded, the same
        // graceful-degradation contract giantTopTextureFor itself already
        // has for a family with no art at all.
        // A giant that stands for a camp (Naglfar) draws the art level its camp state decides: crewed level001, beaten level000.
        const giantLevel = worldModel.giantArtLevelAt(tile);
        const giantFamily = giantArtKeyFor(tile.giant!.family, tile.wasted ?? false, giantLevel);
        const plainFamily = giantStageKey(tile.giant!.family, giantLevel);
        // The drawn art's pack decides which camera views a giant has (Naglfar ships only NE and SE, the wasted volcano SW and SE); every placement lands on one.
        const giantOrientation = giantOrientationFor(textures, tile.giant!, tile.wasted ?? false, giantLevel);
        const giantAnim =
          giantTopAnimFor(textures, giantFamily, giantOrientation, tile.giant!.part) ??
          (giantFamily !== plainFamily
            ? giantTopAnimFor(textures, plainFamily, giantOrientation, tile.giant!.part)
            : undefined);
        // A giant part with an animated clip but no static frame of its own
        // (shouldn't normally happen — every part ships both — but cheap to
        // handle) still renders: the clip's own first frame doubles as the
        // static texture/crop source, same sourceSize height as a real
        // static frame would have.
        const giantTexture =
          giantTopTextureFor(textures, giantFamily, giantOrientation, tile.giant!.part) ??
          (giantFamily !== plainFamily
            ? giantTopTextureFor(textures, plainFamily, giantOrientation, tile.giant!.part)
            : undefined) ??
          giantAnim?.textures[0];
        // The clip's own family is the one whose static art is drawn (the wasted variant when it has art, else the plain family).
        const drawnGiantFamily = giantTopTextureFor(textures, giantFamily, giantOrientation, tile.giant!.part)
          ? giantArtFamilyFor(tile.giant!.family, tile.wasted ?? false)
          : tile.giant!.family;
        animUnits.add(animUnit(drawnGiantFamily, giantOrientation));
        families.add(giantArtFamilyFor(tile.giant!.family, tile.wasted ?? false)).add(tile.giant!.family);
        if (giantTexture) {
          // Degrades gracefully when the real art hasn't landed in the
          // vendored atlas yet (giantTopTextureFor returns undefined) — the
          // tile just draws with its plain base, no top sprite at all,
          // rather than throwing or showing a placeholder.
          topEntries.set(key, { texture: giantTexture, coord: c, crop: giantCrop(giantTexture.height), anim: giantAnim });
        }
      } else if (plan.kind === 'peak') {
        // The part depth-sorts with its own hex like any top sprite: the reference compositor's order (compose_peakstyle.py).
        topEntries.set(key, { texture: plan.top, coord: c, crop: giantCrop(plan.top.height) });
      } else if (plan.kind === 'art') {
        // The family is known from the tile alone, so the art is asked for before it is loaded.
        const family = staticFamilyFor(plan.tile, plan.art);
        if (family) families.add(family);
        const top = topTextureFor(textures, plan.tile, plan.art);
        if (top) {
          const anim = plan.animated ? topAnimFor(textures, plan.tile, plan.art) : undefined;
          topEntries.set(key, { texture: top, coord: c, anim, actionHeld: plan.tile.buildingOutsideRealm === true });
        }
        if (top && plan.animated) {
          const unit = animUnitFor(textures, plan.tile, plan.art);
          // The level in the unit is the art index shown, which is only final once the family's pages are all in.
          if (unit && !this.familiesPending.has(parseAnimUnit(unit).family)) animUnits.add(unit);
        }
      }
      // A river hex has never counted as drawn here (its own top is the river's).
      if (plan.kind !== 'river') drawn++;
    }

    return { baseEntries, topEntries, animUnits, families, sheltered, drawn, culled };
  }

  private rebuildTerrain(coords: AxialCoord[], fogActive: boolean) {
    fogPerfStats.terrainDrawnCount = 0;
    fogPerfStats.terrainCulledCount = 0;
    if (this.options.mode === 'world') {
      this.rebuildTerrainFlat(coords, fogActive);
      return;
    }

    const { worldModel } = this.options;
    const fresh = this.freshTerrainPlan;
    const { baseEntries, topEntries, animUnits, families, sheltered, drawn, culled } =
      fresh && fresh.fogActive === fogActive && sameCoords(fresh.coords, coords) ? fresh.plan : this.planTerrainEntries(coords, fogActive);
    this.drawnAnimUnits.clear();
    for (const unit of animUnits) this.drawnAnimUnits.add(unit);
    this.drawnFamilies = families;
    fogPerfStats.terrainDrawnCount = drawn;
    fogPerfStats.terrainCulledCount = culled;
    this.lastTerrainPlan = { coords, fogActive, baseEntries, topEntries, sheltered };

    this.syncSpriteLayer(this.terrainBase, baseEntries);
    this.syncSpriteLayer(this.terrainTop, topEntries);

    // The base art of every sea hex, for the water shader's dry mask. Placed
    // exactly as syncSpriteLayer places the sprite.
    // The same goes for the bog lakes' wet mask, from the base art of every hex that carries lake water: the lake itself and the bog
    // tiles around it (inlet, shore, half, mouth), which is why the frame name decides and not the hex's terrain.
    const artOrigin = (c: AxialCoord) => {
      const grid = isoGridPosition(c, TILE_W, TILE_H);
      return { x: grid.x, y: grid.y - TILE_TOPFACE_Y_OFFSET };
    };
    this.waterDryEntries = maskEntries(baseEntries.values(), (c) => drawsAsSea(worldModel.getTile(c.q, c.r).terrain), artOrigin);
    this.bogLakeEntries = maskEntries(baseEntries.values(), (_c, texture) => LAKE_FRAME_RE.test(texture.label ?? ''), artOrigin);
    // The flow cells drawn are the hexes within the water mask's own window of the viewport; their neighbours and downstream chain come
    // from the same source whether in view or not. A hex drawn this rebuild reuses the base art it was drawn with;
    // any other hex resolves it from its plan, the same one `rebuildTerrain` uses.
    const flowSource = createRiverFlowEntrySource(
      { getRiverTile: (q, r) => worldModel.getRiverTile(q, r), getBog: (q, r) => worldModel.getTile(q, r).bog, seaFacingDirectionOf: (c, d) => worldModel.seaFacingDirectionOf(c, d) },
      (c) => {
        const drawn = baseEntries.get(coordKey(c));
        const base = drawn ?? this.baseArtOf(c, this.terrainArtPlanAt(c, worldModel.getTile(c.q, c.r), worldModel.getRiverTile(c.q, c.r)));
        return base.texture;
      },
      artOrigin,
    );
    // The terrain is only rebuilt every REBUILD_MOVE_THRESHOLD of camera movement, so the flow cells reach that much further
    // than the mask's view margin: a river hex whose art scrolls into view before the next rebuild already has its flow.
    const flowBounds = hexBoundsOfRect(
      visibleWorldRect(this.camera, this.viewport, WATER_MASK_VIEW_MARGIN + REBUILD_MOVE_THRESHOLD),
    );
    this.riverFlowEntries = [];
    for (const { texture, coord } of baseEntries.values()) {
      if (!texture || !hexInBounds(coord, flowBounds)) continue;
      const entry = flowSource.entryAt(coord);
      if (entry) this.riverFlowEntries.push(entry);
    }
    this.refreshWaterDry();
  }

  // zip 7: world-map islands are flat coloured hexes, not tile art — see
  // WORLD_TERRAIN_FILL. Drawn straight into one Graphics layer rather than
  // pooled sprites since there's no texture (and thus no batching benefit)
  // to share.
  private rebuildTerrainFlat(coords: AxialCoord[], fogActive: boolean) {
    const { worldModel } = this.options;
    this.terrainFlat.clear();
    const top = isoTopPoints(TILE_W, TILE_H);
    // Each hex is its own fill, so float rounding at shared edges between
    // adjacent land hexes can leave a hairline gap the sea shows through.
    // Nudging every vertex outward from the hex centre by a hair makes
    // neighbouring fills overlap instead of abutting exactly.
    const cx = top.reduce((s, p) => s + p.x, 0) / top.length;
    const cy = top.reduce((s, p) => s + p.y, 0) / top.length;
    const inflated = top.map((p) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      const len = Math.hypot(dx, dy) || 1;
      const pad = 0.75;
      return { x: p.x + (dx / len) * pad, y: p.y + (dy / len) * pad };
    });
    const fogSources =
      fogActive && fogDebugFlags.terrainCull ? this.unexploredFogSources(this.rebuildBounds) : [];
    // Giants whose footprint got drawn this pass, by anchor key: outlined once all fills are down.
    const giants = new Map<string, { anchor: AxialCoord; family: GiantFamily }>();

    for (const c of coords) {
      // Flat world-map hexes are coloured from terrain alone (WORLD_TERRAIN_FILL),
      // so this asks for terrain alone. The distinction is the difference
      // between 1.2us and ~20us a hex, over a coord list that reaches 58,000
      // entries zoomed out — and nine hexes in ten are the open sea this
      // skips, which would have been a full Tile built to say "background".
      const terrain = worldModel.terrainOf(c.q, c.r);
      if (drawsAsSea(terrain)) continue; // open sea (and an inland lake, drawn like it) is just the background

      // Same cull as the settlement view's rebuildTerrain: draw the island
      // under the thin part of the unexplored mist near the scouted ring
      // (so it isn't a hard pop-in once the fog clears), but stop drawing
      // it at all once past FOG_TERRAIN_CULL_HEXES, where the mist above it
      // is guaranteed fully opaque anyway (the shader's own ramp saturates).
      if (
        fogActive &&
        fogDebugFlags.terrainCull &&
        !worldModel.isExplored(c.q, c.r) &&
        this.isPastTerrainCull(c.q, c.r, fogSources)
      ) {
        fogPerfStats.terrainCulledCount++;
        continue;
      }

      const grid = isoGridPosition(c, TILE_W, TILE_H);
      const flat = inflated.flatMap((p) => [grid.x + p.x, grid.y + p.y]);
      this.terrainFlat.poly(flat).fill({ color: worldHexFill(terrain, worldModel.isWastedLandAt(c.q, c.r), activeAssetPack()) });
      // A giant's footprint gets outlined once all fills are down (few hexes, so the Tile lookup for its family is cheap).
      const anchor = worldModel.giantAnchorAt(c);
      const family = anchor ? (worldModel.getTile(c.q, c.r).giant?.family as GiantFamily | undefined) : undefined;
      if (anchor && family) giants.set(coordKey(anchor), { anchor, family });
      fogPerfStats.terrainDrawnCount++;
    }

    for (const { anchor, family } of giants.values()) {
      const color = worldGiantOutline(family);
      if (color === undefined) continue;
      const outline = giantFootprintOutline(anchor, TILE_W, TILE_H).flatMap((p) => [p.x, p.y]);
      this.terrainFlat.poly(outline).stroke({ width: 2.5, color, alpha: 0.8, join: 'round' });
    }
  }

  // World mode has no tile art (see WORLD_TERRAIN_FILL above), so unlike
  // the settlement view's sprite-based river tiles (riverTexturesFor), a
  // river here is a stroked vector line — riverPathFor computes each hex's
  // segment(s), this just draws them. Same cull/fog gating as
  // rebuildTerrainFlat (its own sibling), so a river never pokes out past
  // where the terrain under it stops being drawn.
  private rebuildRivers(coords: AxialCoord[], fogActive: boolean) {
    const { worldModel } = this.options;
    this.riverLayer.clear();
    const fogSources =
      fogActive && fogDebugFlags.terrainCull ? this.unexploredFogSources(this.rebuildBounds) : [];

    for (const c of coords) {
      const river = worldModel.getRiverTile(c.q, c.r);
      // A bog carries its river on as creek, lake-mouth and creek-spring bog tiles (no river tile there).
      const bog = river ? undefined : worldModel.getBogTile(c.q, c.r);
      if (!river && !bog) continue;

      if (
        fogActive &&
        fogDebugFlags.terrainCull &&
        !worldModel.isExplored(c.q, c.r) &&
        this.isPastTerrainCull(c.q, c.r, fogSources)
      ) {
        continue;
      }

      let drawing: RiverDrawing | null;
      if (river) {
        const seaDirection = river.shape === 'mouth' ? worldModel.seaFacingDirectionOf(c, river.inDirections[0]) : null;
        drawing = riverPathFor(c, river, seaDirection, TILE_W, TILE_H);
      } else {
        drawing = bogCreekPathFor(c, bog!, TILE_W, TILE_H);
      }
      if (!drawing) continue;
      const { segments, springDot } = drawing;
      // A stream is half a river's width: draw its line thinner.
      const streamScale = river?.width === 'stream' ? 0.55 : 1;
      const color = river ? worldRiverColor(river) : RIVER_COLOR;

      for (const { from, control, to } of segments) {
        // Double stroke, same "wide soft casing under a crisp line" trick
        // rebuildBorders uses for the realm-border glow — here tuned as a
        // darker casing under a brighter core rather than a glow, since a
        // river reads better as a groove in the terrain than a highlight.
        this.riverLayer
          .moveTo(from.x, from.y)
          .quadraticCurveTo(control.x, control.y, to.x, to.y)
          .stroke({ width: 5 * streamScale, color, alpha: 0.35, cap: 'round', join: 'round' });
        this.riverLayer
          .moveTo(from.x, from.y)
          .quadraticCurveTo(control.x, control.y, to.x, to.y)
          .stroke({ width: 2.2 * streamScale, color, alpha: 0.95, cap: 'round', join: 'round' });
      }
      if (springDot) {
        this.riverLayer.circle(springDot.x, springDot.y, 3).fill({ color, alpha: 0.95 });
      }
    }
  }

  /** True if the given coord or any of its neighbours is land — waves never sit this close to shore. */
  private isNearLand(coord: AxialCoord): boolean {
    const { worldModel } = this.options;
    // terrainOf, not getTile: this asks seven hexes a terrain-only question,
    // once per surviving wave grid point, and getTile would build (and cache)
    // a whole Tile — orientation, variant, coastal-ness — to answer it.
    if (!drawsAsSea(worldModel.terrainOf(coord.q, coord.r))) return true;
    return NEIGHBOR_DIRS.some((d) => !drawsAsSea(worldModel.terrainOf(coord.q + d.q, coord.r + d.r)));
  }

  // Recomputes which open-water grid points get a wave squiggle for the
  // current viewport — same cadence as terrain (only on a cull rebuild).
  // Animating them (drawWaves, every tick) is a separate, much cheaper step.
  //
  // Cheap-first ordering matters here, because the grid this walks grows
  // with the visible world rect and so with how far out the camera is
  // zoomed: the density hash rejects ~38% for the cost of three multiplies,
  // the fog cull is a few subtractions over an already-pruned source list,
  // and isNearLand — 7 getTile lookups — runs only on what survives both.
  private rebuildWaves(fogActive: boolean) {
    // Sub-pixel strokes are not drawn at all (see WAVE_MIN_STROKE_PX), and the
    // cheapest way not to draw them is to place none: this skips the grid walk
    // as well as the per-frame stroking it feeds.
    if (WAVE_STROKE * this.camera.zoom < WAVE_MIN_STROKE_PX) {
      this.wavePoints = [];
      this.syncWavePool();
      this.wavesStale = true;
      fogPerfStats.waveDrawnCount = 0;
      fogPerfStats.waveCulledCount = 0;
      return;
    }
    const margin = TILE_W;
    const rect = visibleWorldRect(this.camera, this.viewport, margin);
    const points: WavePoint[] = [];
    let culled = 0;

    // Same threshold, and the same reasoning, as the terrain cull: past
    // FOG_TERRAIN_CULL_HEXES the unknown ramp is saturated, so the mist
    // mesh above these strokes is provably opaque and a wave drawn there
    // cannot reach the screen. Unlike terrain this is not only a build-time
    // saving — drawWaves re-strokes every surviving point *every frame*, so
    // a wave kept here costs two quadratic curves per frame forever.
    // The source prune is asked about the whole viewport (rebuildBounds, see
    // scanBoundsOfRect) rather than about the terrain scan, which is clipped
    // to where terrain can draw — this grid is not, so a prune against the
    // clipped box could drop a settlement that still reaches a wave.
    const fogSources =
      fogActive && fogDebugFlags.waveCull ? this.unexploredFogSources(this.rebuildBounds) : [];
    const culling = fogSources.length > 0;

    const yStart = Math.floor(rect.minY / WAVE_STEP_Y) * WAVE_STEP_Y;
    const xStart = Math.floor(rect.minX / WAVE_STEP_X) * WAVE_STEP_X;
    for (let y = yStart; y < rect.maxY; y += WAVE_STEP_Y) {
      for (let x = xStart; x < rect.maxX; x += WAVE_STEP_X) {
        if (hash01(x, y, 1) > WAVE_DENSITY) continue;
        const jx = x + (hash01(x, y, 2) - 0.5) * WAVE_JITTER_X;
        const jy = y + (hash01(x, y, 3) - 0.5) * WAVE_JITTER_Y;
        const coord = isoPixelToAxial({ x: jx, y: jy }, TILE_W, TILE_H);
        if (culling && this.isPastTerrainCull(coord.q, coord.r, fogSources)) {
          culled++;
          continue;
        }
        if (this.isNearLand(coord)) continue;
        points.push({
          x: jx,
          y: jy,
          phase: hash01(x, y, 4) * Math.PI * 2,
          periodMs: (3.4 + hash01(x, y, 5) * 3.2) * 1000,
        });
      }
    }
    this.wavePoints = points;
    this.syncWavePool();
    this.wavesStale = true;
    fogPerfStats.waveDrawnCount = points.length;
    fogPerfStats.waveCulledCount = culled;
  }

  /**
   * The one squiggle every wave sprite shares: today's two quadratic curves and round-capped stroke at WAVE_STROKE
   * (world units), drawn once. 4 texels per world unit keeps it crisp up to the world map's maxZoom (4); mipmaps keep it
   * clean when minified. The anchor is the squiggle's start point, so a sprite's
   * position is the same (x, y) the path used to start at.
   */
  private bakeWaveTexture(): Texture | null {
    if (this.waveTexture) return this.waveTexture;
    const renderer = this.app?.renderer;
    if (!renderer) return null;
    const bump = 4.5 * WAVE_SCALE;
    const pad = WAVE_STROKE;
    const g = new Graphics()
      .moveTo(0, 0)
      .quadraticCurveTo(WAVE_WIDTH / 4, -bump, WAVE_WIDTH / 2, 0)
      .quadraticCurveTo((WAVE_WIDTH * 3) / 4, bump, WAVE_WIDTH, 0)
      .stroke({ width: WAVE_STROKE, color: WAVE_COLOR, alpha: 1, cap: 'round' });
    const frame = new Rectangle(-pad, -bump - pad, WAVE_WIDTH + 2 * pad, 2 * bump + 2 * pad);
    this.waveTexture = renderer.generateTexture({
      target: g,
      frame,
      resolution: WAVE_TEXTURE_RESOLUTION,
      antialias: true,
      defaultAnchor: { x: pad / frame.width, y: (bump + pad) / frame.height },
      textureSourceOptions: { autoGenerateMipmaps: true },
    });
    g.destroy();
    return this.waveTexture;
  }

  /** Makes the pooled wave sprites match `wavePoints` (positions are set per frame by drawWaves). */
  private syncWavePool() {
    const count = this.wavePoints.length;
    const texture = count > 0 ? this.bakeWaveTexture() : null;
    if (texture) {
      while (this.wavePool.length < count) {
        const sprite = new Sprite(texture);
        this.wavePool.push(sprite);
        this.waveLayer.addChild(sprite);
      }
    }
    for (let i = 0; i < this.wavePool.length; i++) {
      const sprite = this.wavePool[i];
      sprite.visible = texture !== null && i < count;
      // Placed at the point's rest position so a sprite never shows at a stale spot before drawWaves animates it.
      if (sprite.visible) sprite.position.set(this.wavePoints[i].x, this.wavePoints[i].y);
    }
    if (count === 0) this.waveLayer.visible = false;
  }

  // zip 7 prototype's `vr-swell`: each wave nudges up-and-right and back,
  // independently timed — not a scrolling/drifting pattern.
  private drawWaves() {
    this.wavesStale = false;
    this.wavesDrawnAtZoom = this.camera.zoom;
    if (this.wavePoints.length === 0) {
      this.waveLayer.visible = false;
      fogPerfStats.waveDrawMs = 0;
      return;
    }
    const drawStart = performance.now();
    // Live zoom rather than the one the points were placed at: a rebuild only
    // happens every REBUILD_MOVE_THRESHOLD of camera movement, so a wheel zoom crosses the
    // fade band over many frames that share one placement.
    const strokePx = WAVE_STROKE * this.camera.zoom;
    const fade = Math.min(
      1,
      Math.max(0, (strokePx - WAVE_MIN_STROKE_PX) / (WAVE_MIN_STROKE_PX * (WAVE_FADE_BAND - 1))),
    );
    if (fade <= 0) {
      this.waveLayer.visible = false;
      fogPerfStats.waveDrawMs = 0;
      return;
    }
    this.waveLayer.visible = true;
    this.waveLayer.alpha = WAVE_ALPHA * fade;
    // Frozen water holds the squiggles at a fixed phase instead of the map animation clock (mapAnimMs).
    const now = this.waterMotion ? this.mapAnimMs : 0;
    const pool = this.wavePool;
    const points = this.wavePoints;
    const n = Math.min(points.length, pool.length);
    for (let i = 0; i < n; i++) {
      const p = points[i];
      const s = (Math.sin((now / p.periodMs) * Math.PI * 2 + p.phase) + 1) / 2;
      pool[i].position.set(p.x + s * 7 * WAVE_SCALE, p.y - s * 3 * WAVE_SCALE);
    }
    // Smoothed over roughly a second: this is a per-frame number and a raw
    // sample of it jitters too much to read off a panel that polls at 4Hz.
    const elapsed = performance.now() - drawStart;
    fogPerfStats.waveDrawMs += (elapsed - fogPerfStats.waveDrawMs) * 0.05;
  }

  private syncSpriteLayer(
    layer: SpriteLayer,
    // `crop` places art taller than a tile (giantCrop: giants, peak pieces): native-pixel
    // offset and height relative to the 200x300 tile canvas.
    entries: Map<
      string,
      { texture: Texture; coord: AxialCoord; crop?: { nativeY: number; nativeH: number }; anim?: TileAnimClip; actionHeld?: boolean }
    >,
  ) {
    const isTopLayer = layer === this.terrainTop;
    const transition = this.pendingTransition;
    for (const [key, { texture, coord, crop, anim, actionHeld }] of entries) {
      let sprite = layer.active.get(key);
      const isNew = !sprite;
      // Snapshot this hex's *previous* frame — texture, box, overlay — before
      // any of it gets overwritten below, so a transitioned rebuild can spawn
      // a ghost of exactly what used to be here. The box and overlay are only
      // read while a transition is pending; a pan rebuild skips them.
      const inTransition = !!transition && transition.durationMs > 0;
      const prevTexture = sprite?.texture;
      const prevBox = sprite && inTransition ? { x: sprite.position.x, y: sprite.position.y, width: sprite.width, height: sprite.height, zIndex: sprite.zIndex } : undefined;
      const prevOverlays = isTopLayer && inTransition ? topAnimOverlays(this.topAnimState.get(key)) : [];
      const prevOverlayBoxes = prevOverlays.map((o) => ({
        sprite: o,
        box: { texture: o.texture, x: o.position.x, y: o.position.y, width: o.width, height: o.height, zIndex: o.zIndex },
      }));

      if (!sprite) {
        sprite = layer.pool.pop() ?? new Sprite();
        sprite.alpha = 1; // A pooled sprite may have been mid-fade when it was last returned (see the removal loop below) — always come back opaque.
        layer.active.set(key, sprite);
      }
      if (isTopLayer) {
        this.syncTopAnim(key, sprite, anim, texture, coord, actionHeld === true);
      } else {
        sprite.texture = texture;
      }
      const grid = isoGridPosition(coord, TILE_W, TILE_H);
      const cropOffsetY = crop ? (TILE_W * crop.nativeY) / TILE_ART_NATIVE_W : 0;
      sprite.width = TILE_W;
      sprite.height = crop ? (TILE_W * crop.nativeH) / TILE_ART_NATIVE_W : TILE_CANVAS_H;
      sprite.position.set(grid.x, grid.y - TILE_TOPFACE_Y_OFFSET + cropOffsetY);
      sprite.zIndex = isoDepthKey(coord);
      if (isNew) layer.container.addChild(sprite);

      // An overlay clip's second sprite (see `TopAnimState.overlay`) rides
      // along at the exact same box as its own base/rest sprite, sorted
      // directly above it — isoDepthKey returns integers spaced 1 apart (see
      // its own doc comment), so +0.5 always lands strictly between this
      // hex's own key and the next one's, never colliding with another
      // hex's sprite either way.
      // An action loop's sprite (`TopAnimState.action`) goes the same way at +0.75, above the ambient frame.
      let overlays: Sprite[] = [];
      if (isTopLayer) {
        const state = this.topAnimState.get(key);
        overlays = topAnimOverlays(state);
        for (const overlay of overlays) {
          overlay.width = sprite.width;
          overlay.height = sprite.height;
          overlay.position.copyFrom(sprite.position);
          overlay.zIndex = sprite.zIndex + (overlay === state?.action?.sprite ? TOP_ACTION_Z : TOP_OVERLAY_Z);
          if (!overlay.parent) layer.container.addChild(overlay);
        }
      }

      if (transition && transition.durationMs > 0) {
        const delayMs = transition.delayMs?.(coord) ?? 0;
        const textureChanged = !isNew && prevTexture !== sprite.texture;
        if ((isNew || textureChanged) && isTopLayer) {
          // Base-layer sprites stay fully opaque throughout — the ghost
          // above them (spawned below, when this is a change rather than a
          // brand-new hex) is what covers their swap. Only the top layer,
          // which draws over the ghost, needs its own new/changed sprite to
          // fade in rather than pop in at full opacity.
          sprite.alpha = 0;
          this.fadeIns.set(sprite, { delayMs, durationMs: transition.durationMs, elapsedMs: 0 });
        }
        if (textureChanged && prevTexture && prevBox) {
          this.spawnTransitionGhost(layer.container, prevTexture, prevBox, delayMs, transition.durationMs);
        }
        // The overlay is its own sprite with its own texture lifecycle
        // (syncTopAnim only ever touches it on a *new* clip, never on a
        // continuing one — see that method's own doc comment), so "did it
        // change" is read off its texture rather than reusing textureChanged
        // above, which only tracks the hex's main sprite.
        for (const prev of prevOverlayBoxes) {
          if (overlays.includes(prev.sprite) && prev.sprite.texture === prev.box.texture) continue;
          this.spawnTransitionGhost(layer.container, prev.box.texture, prev.box, delayMs, transition.durationMs);
        }
      }
    }

    for (const [key, sprite] of layer.active) {
      if (entries.has(key)) continue;
      if (transition && transition.durationMs > 0) {
        const delayMs = transition.delayMs?.(this.coordOfKey(key)) ?? 0;
        this.spawnTransitionGhost(
          layer.container,
          sprite.texture,
          { x: sprite.position.x, y: sprite.position.y, width: sprite.width, height: sprite.height, zIndex: sprite.zIndex },
          delayMs,
          transition.durationMs,
        );
        for (const overlay of isTopLayer ? topAnimOverlays(this.topAnimState.get(key)) : []) {
          this.spawnTransitionGhost(
            layer.container,
            overlay.texture,
            { x: overlay.position.x, y: overlay.position.y, width: overlay.width, height: overlay.height, zIndex: overlay.zIndex },
            delayMs,
            transition.durationMs,
          );
        }
      }
      layer.container.removeChild(sprite);
      layer.pool.push(sprite);
      layer.active.delete(key);
      this.fadeIns.delete(sprite);
      sprite.alpha = 1;
      if (isTopLayer) this.releaseTopAnim(key);
    }
    layer.container.sortChildren();
  }

  /** `layer.active`'s own coordinate keys are `coordKey`'s string form — used only by `syncSpriteLayer`'s removal loop to recover a coordinate for `transition.delayMs`, which every other call site already has as a real `AxialCoord`. */
  private coordOfKey(key: string): AxialCoord {
    return parseKey(key);
  }

  /**
   * Spawns a temporary sprite showing `texture` at `box`'s exact position/
   * size/zIndex (offset +0.25, so it sits just above whatever hex sprite
   * used to be there — `isoDepthKey`'s own doc comment: integers spaced 1
   * apart, so this never collides with a different hex's sprite), full
   * alpha until `delayMs` elapses, then fading to 0 over `durationMs` before
   * being removed and destroyed. Never destroys `texture` itself — it's a
   * shared atlas texture, not owned by this sprite (`Sprite.destroy`'s
   * default already leaves it alone, but see `advanceTransitionFades` for
   * where that destroy call actually happens).
   */
  private spawnTransitionGhost(
    container: Container,
    texture: Texture,
    box: { x: number; y: number; width: number; height: number; zIndex: number },
    delayMs: number,
    durationMs: number,
  ) {
    const ghost = new Sprite(texture);
    ghost.position.set(box.x, box.y);
    ghost.width = box.width;
    ghost.height = box.height;
    ghost.zIndex = box.zIndex + 0.25;
    ghost.alpha = 1;
    container.addChild(ghost);
    this.transitionGhosts.push({ sprite: ghost, container, delayMs, durationMs, elapsedMs: 0 });
  }

  /**
   * Advances every in-flight transition ghost/fade-in by `deltaMs` — called
   * once per app tick (`onTick`, alongside `advanceTopAnimations`)
   * regardless of whether a rebuild ran this frame, the same reason clip
   * playback is. A ghost past its own delay+duration is removed from its
   * container and destroyed (its texture is a shared atlas texture, left
   * alone by `Sprite.destroy()`'s own default); a completed fade-in just
   * snaps to alpha 1 and drops its bookkeeping entry.
   */
  private advanceTransitionFades(deltaMs: number) {
    if (this.transitionGhosts.length > 0) {
      const remaining: typeof this.transitionGhosts = [];
      for (const g of this.transitionGhosts) {
        g.elapsedMs += deltaMs;
        const alpha = fadeAlphaAt(g.elapsedMs, g.delayMs, g.durationMs, 'out');
        if (alpha === undefined) {
          g.container.removeChild(g.sprite);
          g.sprite.destroy();
          continue;
        }
        g.sprite.alpha = alpha;
        remaining.push(g);
      }
      this.transitionGhosts = remaining;
    }
    if (this.fadeIns.size > 0) {
      for (const [sprite, f] of this.fadeIns) {
        f.elapsedMs += deltaMs;
        const alpha = fadeAlphaAt(f.elapsedMs, f.delayMs, f.durationMs, 'in');
        if (alpha === undefined) {
          sprite.alpha = 1;
          this.fadeIns.delete(sprite);
          continue;
        }
        sprite.alpha = alpha;
      }
    }
  }

  /**
   * Immediately finishes (snap-removes/snaps to alpha 1) every in-flight
   * transition ghost/fade-in — `forceRebuild` calls this before starting a
   * *new* transition, so an interrupted cross-fade never leaves a stale
   * ghost sprite behind or a ghost/fade-in still driven by a delay/duration
   * pair from a rebuild that's no longer the current one.
   */
  private finishPendingTransitionFades() {
    for (const g of this.transitionGhosts) {
      g.container.removeChild(g.sprite);
      g.sprite.destroy();
    }
    this.transitionGhosts = [];
    for (const sprite of this.fadeIns.keys()) sprite.alpha = 1;
    this.fadeIns.clear();
  }

  /** Drops `key`'s `topAnimState` entry (if any), returning its overlay sprites (if any) to `topOverlayPool` first. */
  private releaseTopAnim(key: string) {
    this.returnTopAnimOverlays(this.topAnimState.get(key));
    this.topAnimState.delete(key);
  }

  /** Returns `state`'s overlay sprites (ambient and action) to `topOverlayPool`. */
  private returnTopAnimOverlays(state: TopAnimState | undefined) {
    for (const overlay of topAnimOverlays(state)) {
      this.terrainTop.container.removeChild(overlay);
      // It may have been faded for a troop figure (`syncTroopTopFades`): the next clip to take it starts opaque.
      overlay.alpha = 1;
      this.topOverlayPool.push(overlay);
    }
  }

  /**
   * Reconciles one top-layer hex's animation state against what this
   * rebuild says it should be showing. A rebuild runs far more often than a
   * clip's own frame rate (every camera pan/zoom, vs. a handful of fps), so
   * the common case — same clip as last rebuild, or still no clip at all —
   * must leave `topAnimState`/the sprites' current frames alone rather than
   * resetting playback to frame 0 every time the camera merely moves.
   *
   * An overlay clip (`anim.rest` set — see `TileAnimClip`'s own doc comment)
   * needs a second sprite: `sprite` (the hex's ordinary top sprite) shows the
   * rest image and never changes again while this clip plays, while a pooled
   * `overlay` sprite cycles through the clip's parts-only frames on top of it
   * (`advanceTopAnimations` targets whichever sprite is the right one). A
   * legacy, non-overlay clip needs no second sprite at all — `sprite` itself
   * still cycles through full frames exactly as before.
   */
  private syncTopAnim(key: string, sprite: Sprite, anim: TileAnimClip | undefined, staticTexture: Texture, coord: AxialCoord, actionHeld = false) {
    const existing = this.topAnimState.get(key);
    if (!anim) {
      if (existing) this.releaseTopAnim(key);
      sprite.texture = staticTexture;
      return;
    }
    if (existing && existing.clip === anim) {
      existing.sprite = sprite;
      if (anim.rest) sprite.texture = anim.rest;
      if (existing.action) existing.action.held = actionHeld;
      return;
    }
    // A new clip replaces whatever this hex's top was showing before —
    // release any overlay sprite the previous clip (if any) was using
    // before allocating this one's own.
    this.returnTopAnimOverlays(existing);
    // A pass whose only animated parts are action parts has no ambient frames: its rest image stays on `sprite`, with no ambient overlay.
    const overlay = anim.rest !== undefined && anim.textures.length > 0 ? (this.topOverlayPool.pop() ?? new Sprite()) : undefined;
    // Every tile gets its own deterministic phase `h` so identical animated tiles (all sawmills' wheels) are visibly out of step.
    // A shared-clock clip (terrain wind sway) joins the global clock mid-cycle so neighbouring tiles stay in phase; it shifts by its map column
    // (the integer `col` isoGridPosition places the tile by) so the gust wave is continuous across tiles, plus whole sway periods (see
    // `swayPeriodOffset`) so a long clip's animals desync while its trees keep the forests' wind phase. Others start at their phase in the cycle.
    const { col, row } = axialToOddQ(coord);
    const h = hash2(col, row, TILE_ANIM_PHASE_SALT);
    const timing = clipTimingOf({ ...anim, frameRects: anim.textures });
    const start = anim.sharedClock
      ? sharedClockPlayback(
          timing,
          this.animClockMs,
          (anim.framesPerColumn ?? 0) * col + swayPeriodOffset(anim.textures.length, anim.swayPeriod, h),
        )
      : phasedStart(timing, h);
    const initial = topAnimTextures(anim, start.frame);
    sprite.texture = initial.base;
    if (overlay) overlay.texture = initial.overlay!;
    // The action loop never joins the shared clock: it starts at its own phase from a second hash, so neighbouring workers
    // do not move in step.
    let action: TopAnimState['action'];
    if (anim.action && anim.rest !== undefined && anim.action.textures.length > 0) {
      const actionTiming = clipTimingOf({ ...anim.action, frameRects: anim.action.textures });
      const schedule = actionScheduleFor(
        actionTiming,
        hash2(col, row, TILE_ACTION_IDLE_SALT),
        Math.floor(hash2(col, row, TILE_ACTION_SEED_SALT) * 0x7fffffff),
      );
      const begin = actionStart(actionTiming, schedule, hash2(col, row, TILE_ACTION_PHASE_SALT));
      const frame = actionHeld ? 0 : begin.frame;
      const actionSprite = this.topOverlayPool.pop() ?? new Sprite();
      actionSprite.texture = anim.action.textures[frame]!;
      action = { sprite: actionSprite, frame, playedMs: begin.playedMs, schedule, held: actionHeld };
    }
    this.topAnimState.set(key, { clip: anim, sprite, frame: start.frame, playedMs: start.playedMs, overlay, action });
  }

  /** Advances every active top-layer clip by `deltaMs` of playback, called once per app tick regardless of whether a rebuild ran this frame. */
  private advanceTopAnimations(deltaMs: number) {
    this.animClockMs += deltaMs;
    for (const state of this.topAnimState.values()) {
      // The action loop runs on its own clock and schedule (idle cycles, per-cycle delays), and stays on frame 0 while held.
      const action = state.clip.action;
      if (state.action && action) {
        const actionFrame = advanceActionFrame(
          clipTimingOf({ ...action, frameRects: action.textures }),
          state.action.schedule,
          state.action,
          deltaMs,
          state.action.held,
        );
        if (actionFrame !== undefined) state.action.sprite.texture = action.textures[actionFrame]!;
      }
      if (state.clip.textures.length === 0) continue;
      // clipPlayback.ts owns the frame math, so the clip's `pause` - the hold
      // on its last frame between cycles - applies on the map too.
      const frame = advanceClipFrame(
        {
          frameCount: state.clip.textures.length,
          fps: state.clip.fps,
          playback: state.clip.playback,
          pause: state.clip.pause,
        },
        state,
        deltaMs,
      );
      if (frame === undefined) continue;
      const texture = state.clip.textures[frame]!;
      // The rest sprite (`state.sprite`) never changes texture again once
      // an overlay sprite exists — only the overlay cycles.
      if (state.overlay) state.overlay.texture = texture;
      else state.sprite.texture = texture;
    }
  }

  private rebuildBogEdges(coords: AxialCoord[]) {
    const { worldModel, mode } = this.options;
    if (mode !== 'settlement') {
      this.syncBogEdgeGraphics([], []);
      return;
    }
    // The geometry depends on nothing but the hex and its neighbours (bog, giant, river), so it is built once per hex
    // and only thrown away when one of those or the asset pack changes (or the cache has grown past a few screens of bog).
    const assetPack = activeAssetPack();
    const cacheKey = `${worldModel.riverRevision}|${worldModel.overlayRevision}|${assetPack}`;
    if (cacheKey !== this.bogEdgeCacheKey || this.bogEdgeCache.size > 4000) {
      this.clearBogEdgeCache();
      this.bogEdgeCacheKey = cacheKey;
    }
    const getTile = (q: number, r: number) => worldModel.getTile(q, r);
    const getRiver = (q: number, r: number) => worldModel.getRiverTile(q, r);
    const top = isoTopPoints(TILE_W, TILE_H);
    const centre = { x: TILE_W / 2, y: TILE_H / 2 };
    const underCtx: GraphicsContext[] = [];
    const overCtx: GraphicsContext[] = [];
    // Not gated on exploration: it follows the ground art, which draws under the fog too.
    for (const c of coords) {
      // Only bog hexes are cached, so the cache holds a few screens of bog, not every hex the camera has passed.
      if (!isBogGround(worldModel.getTile(c.q, c.r))) continue;
      const key = coordKey(c);
      let entry = this.bogEdgeCache.get(key);
      if (!entry) {
        const under: BogEdgeShape[] = [];
        const over: BogEdgeShape[] = [];
        const grid = isoGridPosition(c, TILE_W, TILE_H);
        for (const { edge, neighbour, gap, flushStart, flushEnd } of bogEdgesOf(getTile, getRiver, c)) {
          const a = top[edge];
          const b = top[(edge + 1) % 6];
          // Unit normal pointing out of the hex, measured in the squashed top-face space the edge itself lives in.
          const mid = { x: (a.x + b.x) / 2 - centre.x, y: (a.y + b.y) / 2 - centre.y };
          const len = Math.hypot(mid.x, mid.y);
          const shapes = bogEdgeShapes(
            neighbour,
            { x: grid.x + a.x, y: grid.y + a.y },
            { x: grid.x + b.x, y: grid.y + b.y },
            { x: mid.x / len, y: mid.y / len },
            [c.q, c.r, edge],
            gap,
            flushStart,
            flushEnd,
            BOG_EDGE_COLORS[assetPack],
          );
          for (const shape of shapes) (shape.under ? under : over).push(shape);
        }
        // A bog hex with no bordered edges caches nulls too, so it is not recomputed on every rebuild.
        entry = { under: this.bogEdgeContext(under), over: this.bogEdgeContext(over) };
        this.bogEdgeCache.set(key, entry);
      }
      if (entry.under) underCtx.push(entry.under);
      if (entry.over) overCtx.push(entry.over);
    }
    this.syncBogEdgeGraphics(underCtx, overCtx);
  }

  private bogEdgeContext(shapes: BogEdgeShape[]): GraphicsContext | null {
    if (shapes.length === 0) return null;
    const ctx = new GraphicsContext();
    for (const shape of shapes) {
      const flat = shape.points.flatMap((p) => [p.x, p.y]);
      if (shape.fill) ctx.poly(flat).fill(shape.fill);
      // A rim under the moss ends flat: a round end would poke past the corner cap that covers it.
      if (shape.stroke) {
        ctx.poly(flat, false).stroke({ ...shape.stroke, join: 'round', cap: shape.under ? 'butt' : 'round' });
      }
    }
    return ctx;
  }

  /** Show one pooled Graphics per context in each half of the layer and hide the rest. */
  private syncBogEdgeGraphics(underCtx: GraphicsContext[], overCtx: GraphicsContext[]) {
    const sync = (parent: Container, pool: Graphics[], contexts: GraphicsContext[]) => {
      for (let i = 0; i < contexts.length; i++) {
        let g = pool[i];
        if (!g) {
          // Handed the shared context up front, so the Graphics owns none of its own.
          g = new Graphics(contexts[i]);
          pool.push(g);
          parent.addChild(g);
        } else {
          g.context = contexts[i];
        }
        g.visible = true;
      }
      for (let i = contexts.length; i < pool.length; i++) pool[i].visible = false;
    };
    this.bogEdgeShown = { under: underCtx, over: overCtx };
    sync(this.bogEdgeUnder, this.bogEdgeUnderPool, underCtx);
    sync(this.bogEdgeOver, this.bogEdgeOverPool, overCtx);
  }

  /**
   * Drop every cached context. Pooled Graphics only borrow a context (`Graphics.destroy()` would not touch one passed
   * in, and they are never destroyed anyway), so they are pointed at nothing-to-show first and the contexts destroyed
   * here, the one place they die.
   */
  private clearBogEdgeCache() {
    this.syncBogEdgeGraphics([], []);
    for (const { under, over } of this.bogEdgeCache.values()) {
      under?.destroy();
      over?.destroy();
    }
    this.bogEdgeCache.clear();
  }

  private rebuildBorders(coords: AxialCoord[], fogActive: boolean, deepFogOnly: boolean) {
    const { worldModel, mode, playerId } = this.options;
    this.realmWashFill.clear();
    this.borderLines.clear();
    let frontUsed = 0;
    // Hide the pooled front-edge graphics (and hand the fade layers what this rebuild drew): every early return below goes through here.
    const hideUnusedFront = () => {
      for (let i = frontUsed; i < this.borderFrontPool.length; i++) this.borderFrontPool[i].visible = false;
      this.realmWashFade.commit();
      this.borderFade.commit();
    };
    fogPerfStats.borderedHexCount = 0;

    if (deepFogOnly) {
      // isEntirelyDeepFog already confirmed no settlement (any owner's) can
      // reach this viewport, so nothing in it is explored — there is no
      // border to draw and no per-hex loop worth running over what can be
      // thousands of hexes in a low-zoom world-map viewport.
      hideUnusedFront();
      return;
    }

    if (!fogDebugFlags.realmBorders) {
      hideUnusedFront();
      return;
    }

    const waterline = createWaterlineBorders(
      {
        realmBorderKeyAt: (q, r) => worldModel.realmBorderKeyAt(q, r),
        isLowered: this.isLoweredHex,
        isOpenSea: (q, r) => worldModel.terrainOf(q, r) === 'sea' && worldModel.realmBorderKeyAt(q, r) === undefined,
      },
      TILE_W,
      TILE_H,
    );
    for (const c of coords) {
      // Own realm on explored ground, a rival's wherever the mist is not fully opaque; ground outside every claim has no owner.
      const ownerId = shownBorderOwner(worldModel, c.q, c.r, fogActive);
      if (!ownerId) continue;

      const tile = worldModel.getTile(c.q, c.r);
      if (mode === 'world' && drawsAsSea(tile.terrain)) continue;

      fogPerfStats.borderedHexCount++;
      const owner = worldModel.getSettlement(ownerId);
      const color = realmColor(owner, playerId);

      // "Glow+wash" (docs/design/zip-brainstorms.md, zip 9): a translucent
      // fill across every owned hex ("wash", drawn opaque into realmWashLayer, whose layer alpha
      // is the strength — see realmWashAlpha; the washes tessellate and never overlap, so that
      // looks the same as a per-fill alpha), with a brighter,
      // thicker stroke reserved for the realm's *outer* edges only
      // ("glow") — drawn as two overlapping strokes (a wide, faint one
      // under a thin, solid one) to fake a soft glow without a dedicated
      // blur filter. Previously this stroked the *entire* outline of every
      // claimed hex, including edges shared with another owned hex, which
      // drew a solid mesh over the whole realm instead of a border around it.
      // On a coast the line sits on the waterline the player sees (sea art's top face is lower than land's), see realmBorderWaterline.
      // Out toward the open sea the wash and the line fade (washFade / a piece's fade); those go to the fade layers.
      const { wash, washFade, lines: allLines } = waterline.hexGeometry(c, worldModel.realmBorderKeyAt(c.q, c.r)!);
      if (washFade) addFadePolygon(this.realmWashFade.trianglesFor(color), wash, washFade);
      else this.realmWashFill.poly(wash.flatMap((p) => [p.x, p.y])).fill({ color });
      const fading = allLines.filter((l): l is BorderLinePiece & { fade: [number, number] } => !!l.fade);
      const lines = allLines.filter((l) => !l.fade);
      if (fading.length > 0) {
        const t = this.borderFade.trianglesFor(color);
        for (const { a, b, fade } of fading) {
          for (const [width, alpha] of BORDER_STROKES) addFadeSegment(t, a, b, fade[0], fade[1], width, alpha);
        }
      }

      // Back edges (and in world mode, which has no tall art, all edges) stay in the layer under the toppings; in
      // settlement mode the front edges go to their own graphic in terrainTop so the hex's own art can't hide them.
      // Each realm draws its outline inside its own hexes (see insetBorderCorners), so touching realms show two lines side by side.
      if (mode === 'settlement') {
        strokeBorderPieces(this.borderLines, lines.filter((l) => l.layer === 'back'), color);
        const front = lines.filter((l) => l.layer === 'front');
        if (front.length > 0) {
          let g = this.borderFrontPool[frontUsed];
          if (!g) {
            g = new Graphics();
            g.context.batchMode = 'batch';
            this.borderFrontPool.push(g);
            this.terrainTop.container.addChild(g);
          }
          frontUsed++;
          g.clear();
          g.visible = true;
          g.zIndex = isoDepthKey(c) + BORDER_FRONT_Z;
          strokeBorderPieces(g, front, color);
        }
      } else {
        strokeBorderPieces(this.borderLines, lines, color);
      }
    }
    hideUnusedFront();
  }

  private rebuildMarkers() {
    // Runs every tick: clearing a Graphics that holds nothing would still mark it changed and cost a render (renderOnChange.ts).
    clearIfDrawn(this.markerLayer);
    clearIfDrawn(this.armyFrameGraphics);
    clearIfDrawn(this.campPawLayer);
    // markerLayer.clear() only wipes the Graphics geometry, not the pooled
    // Sprite children parented to it — each pass counts what it used and
    // hides the rest; the label overlay keeps the same books (beginFrame / endFrame).
    this.movingIcons.used = 0;
    const overlay = this.labelOverlay;
    overlay?.beginFrame();
    if (this.options.mode === 'settlement') {
      if (!this.options.hideSettlementBadge) this.rebuildSettlementLabels();
      this.pruneConstructionDials();
      overlay?.endFrame();
      this.drawArmyOverlay();
      this.hideUnusedIcons();
      return;
    }
    if (this.options.mode !== 'world') {
      this.clearArmyStatic();
      this.hideUnusedIcons();
      overlay?.endFrame();
      return;
    }
    const { worldModel, playerId } = this.options;
    const fogActive = this.isFogActive();

    for (const settlement of worldModel.listSettlements()) {
      // Don't reveal a settlement (yours or a rival's) over ground nobody
      // has scouted — same "hidden until explored" rule as the hex it is drawn on, which for a rival seen only through
      // one of its buildings is that building's hex (`labelHexOf`), not the centre.
      const labelHex = worldModel.labelHexOf(settlement);
      if (fogActive && !worldModel.isExplored(labelHex.q, labelHex.r)) continue;
      this.drawSettlementBadge(settlement, labelHex);
    }

    // Issue #16 "map island names": "the one where the current player has
    // settled needs to be gold". `Settlement.islandId` (set from the
    // backend's SettlementResponse — see stores/world.ts) is the only link
    // between a settlement and an island id; demo mode never populates it,
    // so its island names simply stay neutral there, same as before.
    const myIslandId = worldModel.listSettlements().find((s) => s.ownerId === playerId)?.islandId;
    const islands = worldModel.listIslands();
    // setIslands() swaps in a new array (and clears the model's footprint
    // cache), so a changed reference means every cached bottom is stale.
    if (this.islandBottomCacheFor !== islands) {
      this.islandBottomCache.clear();
      this.islandBottomCacheFor = islands;
    }
    // A world with thousands of islands (the showcase page, or a player who has
    // explored a lot) would otherwise measure every one every tick. An island
    // reaches at most islandMaxReach hexes from its centre; a centre further
    // than that outside the viewport can't show itself or its label.
    const reach = worldModel.generation.islandMaxReach;
    const cullMarginPx = reach > 0 ? reach * TILE_W * this.camera.zoom : Infinity;
    for (const island of islands) {
      if (fogActive && !worldModel.isExplored(island.q, island.r)) continue;
      const grid = isoGridPosition({ q: island.q, r: island.r }, TILE_W, TILE_H);
      const center = this.toScreen({ x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 });
      if (!isIslandNearViewport(center, this.viewport, cullMarginPx)) continue;
      const mineIsland = island.id === myIslandId;
      // Reference placement: below the island's shape entirely, not
      // over its tiles or clipping its bottom edge. Islands are generated at
      // varying sizes (worldGenerator's ISLAND_MIN/MAX_RADIUS), so a fixed
      // offset either overlaps a big island or floats far below a small one
      // — instead, measure the real bottom edge from the island's actual
      // (flood-filled, cached) tile footprint and clear past that.
      let bottomWorldY = this.islandBottomCache.get(island.id);
      if (bottomWorldY === undefined) {
        bottomWorldY = grid.y + TILE_H; // this hex's own bottom vertex, as a floor
        for (const tile of worldModel.islandFootprint(island)) {
          const tileGrid = isoGridPosition(tile, TILE_W, TILE_H);
          bottomWorldY = Math.max(bottomWorldY, tileGrid.y + TILE_H);
        }
        this.islandBottomCache.set(island.id, bottomWorldY);
      }
      const anchor = islandLabelAnchor(grid, bottomWorldY);
      // Reference styling: uppercase, letter-spaced small-caps label, muted gray for other islands, gold + bold for the
      // player's own. The label only shows over ground that is explored under its own anchor (the mist no longer covers it).
      overlay?.islandLabel(`island:${island.id}`, {
        wx: anchor.x,
        wy: anchor.y,
        text: island.name.toUpperCase(),
        mine: mineIsland,
        hidden: islandLabelHidden(anchor, fogActive, (q, r) => worldModel.isExplored(q, r)),
      });
    }

    this.drawCampPaws();

    const now = Date.now();

    // Issue #46 phase 3: trade carts in transit, interpolated between their
    // frozen endpoints and fog-gated against their *current* (interpolated)
    // hex, same rule as everything else fog gates, so a cart fades into view
    // exactly when it crosses the scouted ring rather than at departure or
    // arrival. (Fleets ride the backend-fed army overlay's own marker/route
    // instead of a world-mode loop like this one — see `drawArmyOverlay`.)
    for (const cart of worldModel.listCartShipments()) {
      const { world, heading } = cartWorldPoint(cart, now);
      const cartCoord = isoPixelToAxial(world, TILE_W, TILE_H);
      if (fogActive && !worldModel.isExplored(cartCoord.q, cartCoord.r)) continue;
      const screen = this.toScreen(world);

      // cart.svg is authored with the shaft to the right (+x) and its wheels' ground line at y 50 of 64, so the cart
      // stands on its hex and faces its direction of travel (flipped when it rolls to the left), like the flag and ship.
      if (
        !this.drawIcon('cart', screen.x, screen.y, {
          size: CART_MARKER_SIZE,
          color: CART_COLOR,
          anchorX: 0.5,
          anchorY: 50 / 64,
          flipX: heading.x < 0,
        })
      ) {
        this.markerLayer
          .circle(screen.x, screen.y, 4 * this.camera.zoom + 2)
          .fill({ color: CART_COLOR })
          .stroke({ width: 1.5, color: 0x0b1116, alpha: 0.8 });
      }
    }

    // docs/design/ship-movement.md §5: a fleet's waypoints, route, and
    // vision ring need to show at world zoom too, not just settlement zoom
    // — ships spend most of their journey on open water the settlement view
    // never renders. drawArmyOverlay itself is mode-agnostic (it only reads
    // hexCenterScreen/toScreen, the same camera projection every mode
    // shares), so calling it here needs no change on its side; the fleet
    // marker it draws uses drawIcon (pooled Sprite), which is why
    // hideUnusedIcons() moves to after this call instead of before it.
    this.drawArmyOverlay();
    this.hideUnusedIcons();
    overlay?.endFrame();
  }

  /**
   * World mode: a paw symbol for every standing camp (`worldCampMarkers`) inside the viewport. The model only holds the
   * camps of islands the player has seen part of (the server's cutoff); the paws sit under the fog (campPawLayer), so
   * the fog covers them like the ground. Drawn in screen pixels (campPawLayer, like markerLayer, does not scale with the
   * camera), so it stays readable zoomed out; a dark rim keeps it legible over any terrain.
   */
  private drawCampPaws() {
    if (!this.options.showCampMarkers) return;
    const { worldModel } = this.options;
    const half = worldPawHalfSize(this.camera.zoom);
    const markers = worldCampMarkers(worldModel.camps(), true);
    for (const marker of markers) {
      const grid = isoGridPosition({ q: marker.q, r: marker.r }, TILE_W, TILE_H);
      const centre = this.toScreen({ x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 });
      if (!isIslandNearViewport(centre, this.viewport, half * 2)) continue;
      this.drawPaw(centre.x, centre.y, half, marker.color);
    }
  }

  /** One paw: a pad ellipse and four toe circles, on a slightly larger dark copy that reads as the rim. */
  private drawPaw(x: number, y: number, half: number, color: number) {
    const rim = 1.5;
    const pad = { x, y: y + half * 0.35, rx: half * 0.58, ry: half * 0.46 };
    const toeR = half * 0.24;
    const toes = [
      { x: x - half * 0.7, y: y - half * 0.12 },
      { x: x - half * 0.26, y: y - half * 0.62 },
      { x: x + half * 0.26, y: y - half * 0.62 },
      { x: x + half * 0.7, y: y - half * 0.12 },
    ];
    const g = this.campPawLayer;
    g.ellipse(pad.x, pad.y, pad.rx + rim, pad.ry + rim).fill({ color: 0x0b1116, alpha: 0.85 });
    for (const toe of toes) g.circle(toe.x, toe.y, toeR + rim).fill({ color: 0x0b1116, alpha: 0.85 });
    g.ellipse(pad.x, pad.y, pad.rx, pad.ry).fill({ color });
    for (const toe of toes) g.circle(toe.x, toe.y, toeR).fill({ color });
  }

  // zip 9's settlement view floats a name badge over the longhouse hex
  // itself — a dot + settlement name in a dark rounded pill, bordered in
  // the owner's colour (Viking Realm.dc.html's `labels`: "HAFRSVIK" over
  // yours, "DRAUGRVIK" over a rival's), drawn as the shared realm pill —
  // distinct from the HUD's top-bar chip. Recomputed every tick (via the same rebuildMarkers() call world
  // mode uses for its own labels), not just on cull rebuilds, so it stays
  // glued to the hex while the camera pans.
  private rebuildSettlementLabels() {
    const { worldModel } = this.options;
    for (const settlement of worldModel.listSettlements()) {
      // Don't reveal a rival's name over ground you haven't scouted: the badge sits on the hex the server picked (`labelHexOf`),
      // the centre when it is explored, else the explored building closest to it.
      const labelHex = worldModel.labelHexOf(settlement);
      if (!worldModel.isExplored(labelHex.q, labelHex.r)) continue;
      this.drawSettlementBadge(settlement, labelHex);
    }
  }

  /**
   * The settlement's name badge, the same in the world and the settlement view: the settlement's name, then "you · Lv 4" (a rival: its
   * owner's name), centred on the settlement's label hex. It stays a constant on-screen size at and below the settlement's default zoom,
   * like the HUD chrome, and grows with the zoom past it (CSS scales it by the same `zoomScale`, see mapLabelOverlay.css).
   */
  private drawSettlementBadge(settlement: Settlement, labelHex: AxialCoord) {
    const { worldModel, playerId } = this.options;
    const overlay = this.labelOverlay;
    if (!overlay) return;
    const grid = isoGridPosition(labelHex, TILE_W, TILE_H);
    const center = { x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 };
    const zoomScale = Math.max(1, this.camera.zoom / SETTLEMENT_DEFAULT_ZOOM);
    const t = (key: string, named?: Record<string, unknown>) => i18n.global.t(key, named ?? {}) as string;
    const badge = overlay.badgeLabel(`badge:${settlement.id}`, {
      wx: center.x,
      wy: center.y,
      name: settlement.name,
      suffix: settlementBadgeSuffix(settlement, settlement.ownerId === playerId, worldModel.isBeachCamp(settlement.id), {
        you: t('hud.mapLabel.you'),
        beachCamp: buildingName('beachcamp'),
        level: (level) => t('hud.realmPanel.levelShort', { level }),
        join: (who, kind) => t('hud.mapLabel.suffix', { who, kind }),
      }),
      color: realmColor(settlement, playerId),
    });

    // The badge fades out under an open ring menu, under the mouse (so the hex below can be read) and while the building HUD
    // markers cover the settlement, under the HUD motion setting, like the building markers' fade in BuildingHudLayer.vue.
    const occluded = badgeOccluded({
      ringCircle: this.markerOcclusion,
      mouse: this.hoverPointer,
      covered: this.settlementBadgeCovered,
      rect: badgeScreenRect(this.toScreen(center), badge, zoomScale),
    });
    const dtMs = this.markerFadeDeltaMs();
    const vis = markerFadeStep(this.badgeVisibility.get(settlement.id) ?? 1, occluded, dtMs, prefersReducedMotion());
    if (vis < 1) this.badgeVisibility.set(settlement.id, vis);
    else this.badgeVisibility.delete(settlement.id);
    if (vis <= 0) {
      badge.setHidden(true);
      return;
    }
    badge.setOpacity(vis);
    badge.setHidden(false);
  }

  /**
   * Drops the construction dials whose finish or refusal animation has played out (`dialPhase` is null then). The dials are drawn
   * by the HTML layer (components/hud/BuildingHudLayer.vue) from `constructionDialList`; the data and its lifetime stay here.
   */
  private pruneConstructionDials() {
    if (!this.constructionDials) return;
    const nowMs = Date.now();
    const live = this.constructionDials.filter((d) =>
      d.rejectedAtMs !== undefined ? nowMs - d.rejectedAtMs < DIAL_REJECT_MS : d.endMs === null || nowMs - d.endMs < DIAL_FINISH_MS,
    );
    if (live.length !== this.constructionDials.length) this.replaceHudLists({ dials: live.length > 0 ? live : null });
  }

  /**
   * The one way the building HUD's lists (`constructionDialList`, `blockedMarkerList`) change: a list that is left out stays, and
   * when either one is a new list the HUD is told at once (`setHudListObserver`).
   */
  private replaceHudLists(next: { dials?: ConstructionDial[] | null; blocked?: readonly BlockedMarker[] }) {
    const dials = next.dials === undefined ? this.constructionDials : next.dials;
    const blocked = next.blocked ?? this.blockedMarkers;
    if (dials === this.constructionDials && blocked === this.blockedMarkers) return;
    this.constructionDials = dials;
    this.blockedMarkers = blocked;
    this.hudListObserver?.();
  }

  /**
   * While a ring menu is open, markers beneath it (the settlement name badge; the HTML markers read `markerOcclusionCircle`)
   * fade out so they don't show through between its DOM bubbles. `circle` is the ring's footprint in canvas px; null restores
   * them. Markers outside the circle are unaffected.
   */
  setMarkerOcclusion(circle: OcclusionCircle | null) {
    this.markerOcclusion = circle;
  }

  /** While the building HUD markers are shown (they sit right on the settlement hex) the settlement badges fade out; false brings them back. */
  setSettlementBadgeCovered(covered: boolean) {
    this.settlementBadgeCovered = covered;
  }

  private hideUnusedIcons(sink: IconSink = this.movingIcons) {
    for (let i = sink.used; i < sink.pool.length; i++) sink.pool[i].visible = false;
  }

  private toScreen(world: { x: number; y: number }) {
    return worldToScreen(this.camera, world, this.viewport);
  }

  /**
   * One pooled marker-icon Sprite, positioned in screen space (markerLayer is
   * a sibling of the camera-scaled `world` container, so everything in it is
   * already in screen pixels — see rebuildSettlementLabels' own note).
   *
   * `size` is the icon's on-screen height in pixels: markers are HUD chrome
   * and keep a constant size as the camera zooms, like the settlement badge.
   * Pooled for the same reason labels are — the overlay is redrawn from
   * scratch every frame, and allocating a Sprite per marker per frame would
   * churn the GPU's batcher for no reason.
   *
   * `x` / `y` are in the `sink`'s space: screen pixels for the default (per-frame) sink, "world x zoom" for `staticIcons`,
   * whose container carries the camera offset.
   */
  private drawIcon(
    name: MarkerIconName,
    x: number,
    y: number,
    opts: {
      size: number;
      color: number;
      alpha?: number;
      rotation?: number;
      /** Mirrors the icon horizontally — directional icons are authored pointing right (+x). */
      flipX?: boolean;
      anchorX?: number;
      anchorY?: number;
    },
    sink: IconSink = this.movingIcons,
  ): boolean {
    const texture = this.icons?.[name];
    if (!texture) return false;
    let sprite = sink.pool[sink.used];
    if (!sprite) {
      sprite = new Sprite();
      sink.pool.push(sprite);
      sink.parent.addChild(sprite);
    }
    sink.used++;
    sprite.texture = texture;
    sprite.anchor.set(opts.anchorX ?? 0.5, opts.anchorY ?? 0.5);
    const scale = opts.size / texture.height;
    sprite.scale.set(opts.flipX ? -scale : scale, scale);
    sprite.rotation = opts.rotation ?? 0;
    sprite.tint = opts.color;
    sprite.alpha = opts.alpha ?? 1;
    sprite.position.set(x, y);
    sprite.visible = true;
    return true;
  }

  /**
   * The map scale the construction dials size themselves by (`camera.zoom` over the settlement's default zoom, see `dialScale`);
   * the building HUD's markers read the same number, so they stay the same fraction of a tile as the dials.
   */
  get dialMapScale(): number {
    return this.camera.zoom / SETTLEMENT_DEFAULT_ZOOM;
  }

  /** Current camera zoom — for the zoom-transition debug panel's live readout and e2e assertions on camera continuity. `camera` itself stays private. */
  get cameraZoom(): number {
    return this.camera.zoom;
  }

  /** The camera and the viewport size in pixels: what `islandsInView` (lib/map/islandSubscription.ts) measures the visible islands from. */
  get cameraFrame(): { camera: Camera; viewport: { width: number; height: number } } {
    return { camera: { ...this.camera }, viewport: { width: this.viewport.width, height: this.viewport.height } };
  }

  /** The hex under the camera centre and the zoom — what the URL hash keeps (lib/mapCameraHash.ts). `camera` itself stays private. */
  get cameraView(): { coord: AxialCoord; zoom: number } {
    return { coord: isoPixelToAxial({ x: this.camera.x, y: this.camera.y }, TILE_W, TILE_H), zoom: this.camera.zoom };
  }

  /** Puts the camera centre on `coord` at `zoom`, as if the player had panned there. No-op on a locked camera. */
  restoreCameraView(coord: AxialCoord, zoom: number) {
    if (!this.app || this.lockCamera) return;
    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    this.camera = this.clampCamera({ ...this.camera, x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2, zoom });
    this.cameraTouched = true;
    this.cameraAnim = null;
    this.applyCameraTransform();
    this.rebuildAll();
  }

  /** Whether river hexes are still waiting for their flow cell, so the water draws them without flow for now. */
  get riverFlowPending(): boolean {
    return this.riverFlow.pending;
  }

  /**
   * True while the founding transition (animateCameraTo) is still easing the
   * camera toward the new settlement — every hex's screen point
   * (`hexCenterScreen`) is still moving. e2e founding helpers wait for this to
   * clear before reading a hex's screen point to click it, rather than racing
   * the ease. `cameraAnim` itself stays private.
   */
  get cameraAnimating(): boolean {
    return this.cameraAnim !== null;
  }

  /**
   * The plot this renderer was mounted to preview, if any — LandingView's
   * `previewCoord` (demo: `findLandfall`; live: `plotSuggestion.plot`),
   * captured once at mount (see useHexMapRenderer's own remarks on options
   * being non-reactive). Exposed so e2e founding helpers can ask the
   * renderer for the plot's *coordinate* and then its screen position
   * (`hexCenterScreen`), instead of hard-coding a fraction of the canvas
   * that only happens to line up with wherever the preview camera framing
   * currently centres itself — that's what broke when the pre-founding
   * camera moved from "centred on the plot" to "centred on the island"
   * (docs/plans/landing-page-defects.md L4/L5). `options` itself stays
   * private; this is a read-only, single-field accessor.
   */
  get previewCenter(): AxialCoord | undefined {
    return this.options.previewCenter;
  }

  /**
   * Re-homes the camera onto the current settlement's own canonical framing
   * (settlementCameraOrigin — the same fog-margin-fitted view a fresh
   * settlement-mode mount always started at). For *externally*-driven entry
   * into settlement mode — a nav button, browser back/forward, a direct URL
   * load — none of which are a continuous zoom gesture worth preserving, so
   * there's nothing wrong with (and good reason for) re-centring exactly the
   * way a fresh per-route renderer instance always used to. Never call this
   * from a zoom-driven transition (setMode's own caller in `zoomBy`) — that
   * path's entire point is a camera that does *not* jump.
   */
  focusSettlementCamera() {
    if (!this.app) return;
    this.camera = this.settlementCameraOrigin();
    this.applyCameraTransform();
    this.rebuildAll();
  }

  /** Re-homes the world map's camera onto the player's own realm (worldCameraOrigin). */
  focusWorldCamera() {
    if (!this.app) return;
    this.camera = this.worldCameraOrigin();
    this.applyCameraTransform();
    this.rebuildAll();
  }

  panTo(coord: AxialCoord) {
    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    this.camera = { ...this.camera, x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 };
    this.applyCameraTransform();
    this.rebuildAll();
  }

  /**
   * Brings `coords` into the part of the canvas that stays visible (`bottomInsetPx` is what a sheet covers at the bottom), with
   * `marginPx` to spare: the camera stays put when they are all there already, and otherwise pans only by what sticks out and
   * zooms out only as far as they need, never in and never past a readable `MIN_FRAME_ZOOM` (see `frameCameraFor`). Eased over
   * `durationMs`, at once when that is 0. A move that would show more white mist than the view has now is not made at all. False
   * when the camera cannot move or that move is refused.
   */
  frameHexes(coords: AxialCoord[], opts: { bottomInsetPx?: number; marginPx?: number; durationMs?: number } = {}): boolean {
    if (!this.app || this.lockCamera || coords.length === 0 || this.viewport.width === 0) return false;
    const points = coords.map((c) => {
      const g = isoGridPosition(c, TILE_W, TILE_H);
      return { x: g.x + TILE_W / 2, y: g.y + TILE_CENTER_Y_OFFSET };
    });
    const framed = frameCameraFor(this.camera, this.viewport, points, {
      margin: opts.marginPx ?? 48,
      bottomInset: opts.bottomInsetPx ?? 0,
      minZoom: Math.min(MIN_FRAME_ZOOM, this.camera.zoom),
    });
    // Everything is on screen already: the camera stays where the player left it.
    if (!framed) return true;
    const to = this.clampCamera({ ...this.camera, ...framed });
    // A move that would show more white mist (unexplored or not yet loaded ground) than the player sees now is not made at all.
    if (this.isFogActive()) {
      const { worldModel } = this.options;
      const coverage = worldModel.getFogCoverage();
      const explored = (x: number, y: number) => {
        const c = isoPixelToAxial({ x, y }, TILE_W, TILE_H);
        return isDrawnClearOf(c.q, c.r, coverage, (q, r) => worldModel.isExplored(q, r), this.armyCullSources);
      };
      const inset = opts.bottomInsetPx ?? 0;
      if (exploredShare(to, this.viewport, explored, inset) < exploredShare(this.camera, this.viewport, explored, inset)) return false;
    }
    this.cameraTouched = true;
    if ((opts.durationMs ?? 0) > 0) {
      this.animateCameraTo(to, opts.durationMs!);
    } else {
      this.cameraAnim = null;
      this.camera = to;
      this.applyCameraTransform();
      this.rebuildAll();
    }
    return true;
  }

  /**
   * Slides the map so everything drawn on it moves (dx, dy) screen px: eased over `durationMs`, or
   * at once when that is 0. The ring menu uses it to bring a tile near an edge to where its ring
   * fits as a circle (MapView's onHexClick). False when the camera cannot move (a locked camera).
   */
  panScreenBy(dx: number, dy: number, durationMs = 0): boolean {
    if (!this.app || this.lockCamera) return false;
    if (dx === 0 && dy === 0) return true;
    const to = { ...this.camera, x: this.camera.x - dx / this.camera.zoom, y: this.camera.y - dy / this.camera.zoom };
    this.cameraTouched = true;
    if (durationMs > 0) {
      this.animateCameraTo(to, durationMs);
    } else {
      this.cameraAnim = null;
      this.camera = to;
      this.applyCameraTransform();
      this.rebuildAll();
    }
    return true;
  }

  /**
   * Resolves once the renderer has run a tick after this call (at once if it is not mounted); a change made before the call is drawn
   * in that tick, or was drawn already. Two animation frames are no
   * guarantee of one: the render loop is paced when its frames are expensive (see `framePacing.ts`), so a spec that has to
   * look at what was drawn - a screenshot after `forceRebuild` - waits for this instead of counting `requestAnimationFrame`s.
   */
  whenFrameRendered(): Promise<void> {
    const ticker = this.app?.ticker;
    if (!ticker) return Promise.resolve();
    // After the render, which renderIfChanged runs at LOW.
    return new Promise((resolve) => ticker.addOnce(() => resolve(), undefined, UPDATE_PRIORITY.UTILITY));
  }

  /**
   * Forces an immediate rebuild without moving the camera — rebuildAll is
   * otherwise only ever triggered by cameraMovedEnough() past a real pan/zoom
   * threshold (see scheduleCull), so something that changes rendering
   * without moving the camera (e.g. FogDebugPanel flipping a fogDebugFlags
   * toggle) has no other way to make the change visible immediately.
   *
   * `transition`, when given, makes the rebuild this call triggers
   * cross-fade each hex's texture swap instead of snapping it — see
   * `pendingTransition`/`syncSpriteLayer`'s own doc comments for the actual
   * ghost/fade-in mechanics. It's a one-shot: set right before `rebuildAll`
   * and cleared right after, so it only ever applies to *this* rebuild, not
   * whatever pan/zoom-driven rebuild happens to run next. This is
   * deliberately generic (any caller can ask for a cross-fade, with any
   * per-coordinate delay curve) rather than named after its first user —
   * the Wasted Lands docs page's blight slider today, plausibly an in-game
   * blight-spreading animation later.
   */
  forceRebuild(opts?: { transition?: { durationMs: number; delayMs?: (coord: AxialCoord) => number } }) {
    if (!this.app) return;
    // An interrupted transition (this rebuild's own transition, or a plain
    // rebuild landing mid-fade) must never leave a stale ghost driven by a
    // delay/duration pair from a rebuild that's no longer the current one —
    // finish whatever was in flight before (maybe) starting a new one.
    this.finishPendingTransitionFades();
    this.pendingTransition = opts?.transition && opts.transition.durationMs > 0 ? opts.transition : null;
    // The water mask is normally only re-baked when the viewport leaves the
    // region it covers (rebuildAll), since terrain is deterministic from the
    // seed and a hex never stops being land. A *forced* rebuild is the one
    // place that assumption can be wrong — a debug flag flip, or the world
    // model being reseeded under us — so drop it and bake fresh. A bake
    // already out with the worker was started against the assumption that just
    // turned out to be wrong, so it goes too.
    this.waterMaskRegionBuilt = null;
    this.maskBaker.discardPending();
    this.rebuildAll();
    this.pendingTransition = null;
  }

  /**
   * Issue #16 "status box": sets (or clears, passing undefined) the pulsing
   * highlight outline (drawHighlight, redrawn every tick already) without
   * going through `updateOptions` — that method unconditionally re-snaps
   * the camera back to the settlement's origin once already founded (see
   * its `wasFounded` branch below), which would cancel out a `panTo` call
   * made just before it, exactly the combination BuildQueuePanel's
   * click-to-center-and-flash needs.
   */
  setHighlight(coord: AxialCoord | undefined) {
    this.options = { ...this.options, highlightCoord: coord };
  }

  /**
   * Design handoff "2a" frame 2: fires the one-shot landfall burst on the
   * just-founded hex, alongside the existing camera move/fog reveal — see
   * `landfallBurstFrames`'s own doc comment for why this plays once and
   * clears itself rather than looping like the ripple pulse does.
   */
  setLandfallBurst(coord: AxialCoord) {
    this.landfallBurst = { coord, startedAt: performance.now() };
  }

  /**
   * L6a (docs/plans/landing-page-defects.md): flashes every currently
   * offered plot once — fired from `LandingView.onHexClick` on a miss-click
   * that didn't land on (or snap to) an offered plot, so the player is shown
   * where to go rather than only told. See `attentionPulseFrame`'s own
   * comment for why this is a separate one-shot layered on the existing
   * looping pulse rather than a tweak to that pulse's own constants.
   */
  pulseAttention() {
    this.attentionPulse = performance.now();
  }

  /**
   * Issue #40 phase 2: hands the renderer everything it needs to draw
   * dispatched armies, a selected army's route, and an in-progress dispatch's
   * waypoints — see `ArmyOverlayData`. Pass `null` to clear it (e.g. leaving
   * the settlement view). Like `setHighlight`, this only stores the data;
   * `rebuildMarkers` (already running every tick — see `onTick`) picks it up
   * on the very next frame without needing a forced rebuild here.
   */
  setArmyOverlay(data: ArmyOverlayData | null) {
    this.armyOverlay = data;
    // Nothing to drag once the draft is gone (dispatch confirmed/cancelled)
    // or the pin count shrank under the index being held.
    if (this.waypointDrag && this.waypointDrag.index >= (data?.draftWaypoints.length ?? 0)) {
      this.waypointDrag = null;
    }
  }

  /** What `drawArmyOverlay` placed on screen on the most recent frame — see `ArmyOverlayFrame`. */
  lastArmyOverlayFrame(): ArmyOverlayFrame {
    return this.armyOverlayFrame;
  }

  /**
   * Issue #159 part B: the reachable-range tint shown while composing a
   * dispatch or field order — see `lib/map/hexPath.ts`'s `reachableRange`,
   * which is what the store should feed in here. Pass `null` (or an empty
   * array) to clear it. Static: the tint is redrawn here, once, not per tick.
   */
  setRangeOverlay(hexes: AxialCoord[] | null) {
    this.rangeOverlay = hexes && hexes.length > 0 ? hexes : null;
    this.drawRangeOverlay();
  }

  /** The mouse in canvas px while it is over the map itself (not over a panel); null for touch and pen. HTML markers hit-test with it. */
  get mousePoint(): { x: number; y: number } | null {
    return this.hoverPointer;
  }

  /** `coordKey` of the hovered hex, null when none: the hex under the mouse, or over a HUD marker the marker's own (`setPointerTarget`). */
  get hoveredHexKey(): string | null {
    return this.hoveredKey;
  }

  /**
   * HTML markers over the map take no pointer input (they would block the map's own hover, taps and ring), so a tap on one
   * reaches the map as on any tile; this observer is told of the tap's point meanwhile to reveal the marker there.
   */
  setTapObserver(fn: ((screen: { x: number; y: number }) => void) | null) {
    this.tapObserver = fn;
  }

  /**
   * The HTML markers take no pointer input, so hover and clicks on one would land on whatever hex it is drawn over (usually the
   * one north of its building). `target.at` gives the hex the marker under canvas point `screen` belongs to, or null for none: the
   * hover (outline, tooltip) and a click or tap there then mean that hex (ring menu, quick upgrade) instead. `null` clears it.
   */
  setPointerTarget(target: PointerTarget | null) {
    this.pointerTarget = target;
  }

  /**
   * Called once per rendered map frame, right after the camera moved for that frame (before the canvas markers are drawn):
   * HTML overlays that follow the camera (the building HUD) place themselves from it, so they never run ahead of or behind
   * the canvas, however `framePacing` thins the ticks out. `null` clears it.
   */
  setFrameObserver(fn: (() => void) | null) {
    this.frameObserver = fn;
  }

  /**
   * Called right after `constructionDialList` or `blockedMarkerList` was replaced (an order, a refusal, a blocked quick upgrade,
   * a played-out dial dropped), so the HTML layer that draws them takes the change over at once. The next frame observer call is
   * too late: with the loop paced (framePacing.ts) that frame can be a second away, and a refusal's animation, timed from the
   * moment it was refused, played cut short or not at all. `null` clears it.
   */
  setHudListObserver(fn: (() => void) | null) {
    this.hudListObserver = fn;
  }

  /**
   * Hands in the under-construction dials (`constructionDialsFromQueue`).
   * Only stores the data (the renderer draws nothing for it); the HTML layer (BuildingHudLayer) draws and animates the dials
   * from `constructionDialList`. `null` clears.
   */
  setConstructionDials(dials: ConstructionDial[] | null) {
    const merged = retainFinishingDials(this.constructionDials ?? [], dials ?? [], Date.now());
    this.replaceHudLists({ dials: merged.length > 0 ? merged : null });
  }

  /**
   * The dials the renderer holds right now: the queue's, plus the finishing and refused ones it keeps until their animation has
   * played (`setConstructionDials`, `rejectConstructionDial`). The list is replaced, never edited, so a changed identity means
   * a changed list. The building HUD layer draws every dial from it (on the building's marker, or as a dial-only marker).
   */
  get constructionDialList(): readonly ConstructionDial[] {
    return this.constructionDials ?? NO_DIALS;
  }

  /** The open ring menu's footprint (`setMarkerOcclusion`), read by HTML markers that fade out beneath it like the dials do. */
  get markerOcclusionCircle(): OcclusionCircle | null {
    return this.markerOcclusion;
  }

  /**
   * Whether the mist hides the whole map, the player's own ground included (`FogField.coversAllGround`): from the moment the fog
   * is on until the first mask has faded in. Read by the building HUD's markers and the name labels: they are HTML above the
   * canvas, so its mist cannot cover them.
   */
  get fogCoversMap(): boolean {
    return this.fogField.coversAllGround && fogDebugFlags.maskUnknown && this.isFogActive();
  }

  /**
   * The server refused a build that was shown optimistically: the "…" dial on
   * `coord` shakes, then shrinks and fades (`dialRejectFrame`) even though its
   * pending order is already gone from the queue (`rejectDialAt`).
   */
  rejectConstructionDial(coord: AxialCoord) {
    this.replaceHudLists({ dials: rejectDialAt(this.constructionDials ?? [], coord, Date.now()) });
  }

  /** The markers playing the blocked-upgrade animation (`flashBlockedMarker`); the list is replaced on every change. */
  get blockedMarkerList(): readonly BlockedMarker[] {
    return this.blockedMarkers;
  }

  /**
   * A quick upgrade hit a building that cannot be upgraded now: its marker plays the refusal animation of a refused order's
   * dial without the cross and the fade-out (`BLOCKED_DIAL_OPTIONS`) and stays as it was.
   */
  flashBlockedMarker(coord: AxialCoord) {
    this.replaceHudLists({ blocked: flashBlockedAt(this.blockedMarkers, coord, Date.now()) });
  }

  /**
   * Screen position (the space `hexCenterScreen` reports in) of the middle of
   * the construction dial over `coord`: the hex's centre lifted by the same
   * `CONSTRUCTION_DIAL_LIFT` the HTML dial markers sit at, so an HTML overlay
   * (the queue card's flying token) starts exactly where the dial is drawn.
   */
  dialScreenPoint(coord: AxialCoord): { x: number; y: number } {
    const grid = isoGridPosition(coord, TILE_W, TILE_H);
    return this.toScreen({ x: grid.x + TILE_W / 2, y: grid.y + TILE_CENTER_Y_OFFSET - CONSTRUCTION_DIAL_LIFT });
  }

  /**
   * Screen point of an army's HUD pill: lifted like a dial over the army's point this frame (`resolveArmyPoint`, where its marker is
   * drawn; figures on a building hex stand a little in front of it). Worked out now, since the HUD is placed before this tick draws
   * the armies. `army` is one of the overlay's own markers.
   */
  armyHudScreenPoint(army: ArmyOverlayMarker): { x: number; y: number } {
    const point = this.resolveArmyPoint(army, Date.now());
    return this.toScreen({ x: point.x, y: point.y - CONSTRUCTION_DIAL_LIFT });
  }

  /**
   * Fog v2 (docs/design/map-fog-v2.md §2.4/§3): hands the renderer a freshly
   * fetched (or, in demo mode, generated) mask bitmap and the texel
   * rectangle it covers — the chunk window a live mask is stitched into, or
   * the whole demo world (`worldMaskBounds`). The placement is derived from
   * `bounds` on every call, so this is cheap to call again even when only the
   * texture itself changed, and the previous texture keeps its own placement
   * for the cross-fade (FogField.setMaskTexture). Ground outside `bounds`
   * reads as fully unknown (fogShader.ts's sampleMask) — §3's default for a
   * chunk that isn't loaded. `coverage` is the same pixels as per-hex lookups: the world model keeps it
   * (`isExplored`) and the terrain cull, borders and markers read it, so they are rebuilt when its clear set changes.
   * `bitmap` null is a no-op — both fog layers
   * already default an unbound mask to fully-unknown, so there's nothing
   * useful to do before the first real fetch resolves.
   */
  setFogMask(bounds: MaskBounds, bitmap: ImageBitmap | null) {
    if (!bitmap) return;

    const placement = fogMaskPlacement(bounds, TILE_W, TILE_H);

    const texture = Texture.from(bitmap);
    this.fogField.setMaskTexture(texture, placement);

    // The field now holds `texture` as its current mask and the previous
    // one as uMaskPrev, mid cross-fade (FogField.setMaskTexture, §2.6).
    // The generation *before* that is no longer referenced by either layer
    // at all, so it's safe to free now — one generation of slack rather
    // than destroying the texture still actively cross-fading out.
    this.previousFogMaskTexture?.destroy(true);
    this.previousFogMaskTexture = this.fogMaskTexture;
    this.fogMaskTexture = texture;
  }

  /**
   * The mask as per-hex lookups (window and overview, `FogCoverage`): the world model keeps it (`isExplored`) and the
   * terrain cull, borders and markers read it, so they are rebuilt when its clear set changes (its `signature`).
   */
  setFogCoverage(coverage: FogCoverageLookup) {
    const { worldModel } = this.options;
    const previousSignature = worldModel.getFogCoverage()?.signature;
    worldModel.setFogCoverage(coverage);
    if (coverage.signature !== previousSignature) this.forceRebuild();
  }

  /**
   * Hands the field shader the whole-world coarse mask (the store's `fogOverviewBitmap`), which it samples wherever
   * the chunk window has no data and blends over the window's outer edge (fogShader.ts's sampleMask). `bounds` is the
   * overview's extent in detailed-texel units; the placement comes from the same `fogMaskPlacement` as the window's.
   * No cross-fade: the previous overview texture is destroyed as soon as the new one is set.
   */
  setFogOverview(bounds: MaskBounds, bitmap: ImageBitmap) {
    const texture = Texture.from(bitmap);
    this.fogField.setOverviewTexture(texture, fogMaskPlacement(bounds, TILE_W, TILE_H));
    this.fogOverviewTexture?.destroy(true);
    this.fogOverviewTexture = texture;
  }

  /** Drops the overview (the store cleared it on a world switch); the shader then reads "no overview" past the window. */
  clearFogOverview() {
    this.fogField.clearOverviewTexture();
    this.fogOverviewTexture?.destroy(true);
    this.fogOverviewTexture = null;
  }

  /**
   * Registers who wants to know which fog chunks the camera sees (the world
   * store's `requestFogViewport`). Called with the current rectangle at once
   * and again whenever it changes — chunk-granular, so a pan inside one
   * chunk costs nothing — never per frame. Pass `null` to unregister.
   */
  setFogViewportListener(listener: ((range: ChunkRange) => void) | null) {
    this.fogViewportListener = listener;
    this.lastFogViewportRange = null;
    this.notifyFogViewport();
  }

  private fogViewportListener: ((range: ChunkRange) => void) | null = null;
  private lastFogViewportRange: ChunkRange | null = null;

  /**
   * The chunk rectangle under the camera, from the same texel maths as the
   * mask placement (u = world x / (0.75 tile width), v = 2 * world y / tile
   * height — half-texel corrections omitted: the window's margin is far
   * bigger than that). Reported only when it changes.
   */
  private notifyFogViewport() {
    if (!this.fogViewportListener || this.viewport.width <= 0 || this.viewport.height <= 0) return;
    const rect = visibleWorldRect(this.camera, this.viewport);
    const colPitch = 0.75 * TILE_W;
    const range = chunkRangeOfTexels(
      rect.minX / colPitch,
      rect.maxX / colPitch,
      (2 * rect.minY) / TILE_H,
      (2 * rect.maxY) / TILE_H,
    );
    if (rangesEqual(range, this.lastFogViewportRange)) return;
    this.lastFogViewportRange = range;
    this.fogViewportListener(range);
  }

  /**
   * World-space display points of a route, one per hex (see `routeDisplayPoints`): the line and the army marker follow
   * these instead of the hex centres. Memoized per route, since the marker reads it every frame.
   */
  private routeDisplayWorld(route: readonly AxialCoord[]): { x: number; y: number }[] {
    const key = route.map(coordKey).join(';');
    let points = this.routeDisplayCache.get(key);
    if (!points) {
      points = routeDisplayPointsOnMap(route, TILE_W, TILE_H, ROUTE_LINE_EPS);
      if (this.routeDisplayCache.size >= 8) this.routeDisplayCache.clear();
      this.routeDisplayCache.set(key, points);
    }
    return points;
  }

  private readonly routeDisplayCache = new Map<string, { x: number; y: number }[]>();

  /** World-space centre of a hex's top face — `hexCenterScreen` before the camera transform. */
  private hexCenterWorld(coord: AxialCoord): { x: number; y: number } {
    return hexCenterWorldOf(coord);
  }

  /**
   * Where an army's marker belongs this frame, in world space, and whether
   * that is an interpolated point rather than a hex centre.
   *
   * In transit, the answer comes from the frozen leg (`routeProgressAt`), so
   * two consecutive polls returning the same leg produce the exact same
   * point — a re-sync is invisible by construction. When the *leg itself*
   * changes (recall, turn-around, arrival) the marker eases across from
   * wherever it was rather than snapping, which is the one case polling can
   * actually make jump. A stationary army (at home, or a guest garrison) has
   * no movement at all and simply sits on its authoritative hex.
   */
  private resolveArmyPoint(
    army: ArmyOverlayMarker,
    nowMs: number,
  ): {
    x: number;
    y: number;
    interpolated: boolean;
    heading: { x: number; y: number } | null;
    /** The hexes the point lies between: both ends of the current leg, or the one hex it stands on. */
    hexes: AxialCoord[];
    /** How far along the leg between `hexes` it is (0-1); 0 for an army that stands. */
    t: number;
  } {
    const movement = army.movement;
    const progress = movement
      ? routeProgressAt(
          movement.path,
          movement.cumulativeHours,
          movement.edgeHours,
          movement.departedAtMs,
          movement.arrivesAtMs,
          nowMs,
        )
      : null;

    let target: { x: number; y: number };
    let interpolated = false;
    let heading: { x: number; y: number } | null = null;
    let hexes: AxialCoord[];
    let t = 0;
    if (progress && !progress.arrived) {
      const display = this.routeDisplayWorld(movement!.path);
      const from = display[progress.legIndex];
      const to = display[progress.legIndex + 1];
      target = lerpPoint(from, to, progress.t);
      interpolated = progress.t > 0;
      heading = { x: to.x - from.x, y: to.y - from.y };
      hexes = [progress.from, progress.to];
      t = progress.t;
    } else {
      target = this.hexCenterWorld(army.position);
      hexes = [army.position];
    }

    // `leg` identifies the schedule the point above was computed from — a new
    // one means the authoritative position may have moved discontinuously.
    const leg = movement ? `${movement.departedAtMs}:${movement.arrivesAtMs}:${movement.path.length}` : 'static';
    const previous = this.armyPoints.get(army.id);
    let point = target;
    if (previous && previous.leg !== leg) {
      previous.resyncFrom = { x: previous.x, y: previous.y };
      previous.resyncStartedAt = nowMs;
    }
    const state = previous ?? { x: target.x, y: target.y, leg, resyncFrom: null, resyncStartedAt: 0 };
    if (state.resyncFrom) {
      const t = Math.min(1, (nowMs - state.resyncStartedAt) / ARMY_RESYNC_MS);
      const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic, matching tickCameraAnim's feel
      point = lerpPoint(state.resyncFrom, target, eased);
      if (t >= 1) state.resyncFrom = null;
    }
    state.leg = leg;
    state.x = point.x;
    state.y = point.y;
    this.armyPoints.set(army.id, state);

    return { ...point, interpolated, heading, hexes, t };
  }

  /**
   * How `army` is drawn as 3D figures this frame (docs/design/ship-movement.md §4), or null for the flag or ship marker: the world map,
   * "Simple troops" on, a fleet, an army without land units, and the moments before the unit art has loaded. A squad of its one land
   * unit type, or one figure of each of its three biggest stacks in a triangle (`armyFigures`), facing its direction of march; only the
   * selected army's biggest stack carries the banner bearer. A ring on the ground in the owner colour marks whose it is, dashed while
   * it marches.
   * On a building hex the army stands at the front spot, on a building or forest hex that hex's top and ground go grey round it
   * (troopGrey.ts); on the march both blend from one end of the leg to the other.
   */
  private troopFigureOf(army: ArmyOverlayMarker, point: ReturnType<HexMapRenderer['resolveArmyPoint']>): TroopFigureDraw | null {
    if (this.options.mode !== 'settlement' || this.simpleTroops || army.isFleet || !army.stacks) return null;
    const parts = armyFigures(army.stacks);
    if (parts.length === 0) return null;
    const atlas = this.unitFigureAtlas();
    if (!atlas) return null;
    const camera = figureCamera(point.heading, TILE_W, TILE_H);
    const figures: { texture: Texture; meta: UnitFigureMeta; dx: number; dy: number }[] = [];
    for (const part of parts) {
      const frame = atlas.frame(unitFrameName(part.family, camera, part.tier, army.selected && part.leader));
      if (!frame) return null;
      figures.push({ ...frame, ...partOffset(frame.meta, part.slot) });
    }
    const from = point.hexes[0]!;
    const to = point.hexes[point.hexes.length - 1]!;
    const blend = legBlend(this.troopGroundAt(from), this.troopGroundAt(to), point.t);
    return {
      id: army.id,
      x: point.x,
      y: point.y + (blend.frontPx * TILE_W) / TILE_ART_NATIVE_W,
      figures,
      meta: groupMeta(figures),
      alpha: army.pick === 'ineligible' ? PICK_FADED_ALPHA : 1,
      grey: blend.grey,
      hex: point.t >= 0.5 ? to : from,
      ring: { color: armyOwnerColor(army), dashed: point.heading !== null },
    };
  }

  /**
   * Whether `army`, drawn as figures on `hex`, fades that hex's top (fade on point): a building or forest hex, with the mouse on the hex
   * or on the army's marker, the last tap there on a phone, or the army selected.
   */
  private troopPointedAt(army: ArmyOverlayMarker, hex: AxialCoord): boolean {
    if (!this.troopGroundAt(hex).greyed) return false;
    const key = coordKey(hex);
    const tap = this.tappedTroops;
    return (
      army.selected || key === this.hoveredKey || this.hoveredArmyIds.includes(army.id) || (!!tap && (tap.key === key || tap.armyIds.includes(army.id)))
    );
  }

  /**
   * Eases the top of every hex in `faded` (its sprite and an overlay clip's parts) towards `TROOP_TOP_FADE_ALPHA`, and every top faded
   * before back to 1, where it is dropped. A top still fading in from a rebuild's transition keeps that fade's alpha.
   */
  private syncTroopTopFades(faded: ReadonlySet<string>) {
    for (const key of faded) if (!this.troopTopFades.has(key)) this.troopTopFades.set(key, 1);
    if (this.troopTopFades.size === 0) return;
    const deltaMs = this.markerFadeDeltaMs();
    for (const [key, current] of this.troopTopFades) {
      const alpha = easeAlpha(current, faded.has(key) ? TROOP_TOP_FADE_ALPHA : 1, deltaMs, TROOP_TOP_FADE_MS);
      const sprite = this.terrainTop.active.get(key);
      if (sprite && !this.fadeIns.has(sprite)) sprite.alpha = alpha;
      for (const overlay of topAnimOverlays(this.topAnimState.get(key))) overlay.alpha = alpha;
      if (alpha === 1) this.troopTopFades.delete(key);
      else this.troopTopFades.set(key, alpha);
    }
  }

  /** A hex's part in a squad's look: a building stands it at the front spot, a building or a forest goes grey round it. */
  private troopGroundAt(c: AxialCoord): { greyed: boolean; frontSpot: boolean } {
    const tile = this.options.worldModel.getTile(c.q, c.r);
    const building = !!tile.buildingType || !!drawnCampOf(tile);
    return { greyed: building || tile.terrain === 'forest', frontSpot: building };
  }

  /** The `units` atlas, loaded the first time an army is drawn as figures; null until it is in (the armies keep their flags). */
  private unitFigureAtlas(): UnitFigureAtlas | null {
    if (!this.unitAtlas && !this.unitAtlasRequested) {
      this.unitAtlasRequested = true;
      loadUnitFigureAtlas().then(
        (atlas) => {
          if (this.destroyed) return;
          this.unitAtlas = atlas;
          this.renderRequested = true;
        },
        (err) => console.warn('HexMapRenderer: the unit figure art failed to load', err),
      );
    }
    return this.unitAtlas;
  }

  /** "Simple troops" (Settings → Graphics, simpleTroopsPreference.ts): armies as the flag and ship markers instead of figures. */
  setSimpleTroops(enabled: boolean) {
    this.simpleTroops = enabled;
    this.renderRequested = true;
  }

  /**
   * Draws a route polyline with per-segment direction arrows (issue #93) —
   * a plain line reads the same in both directions and gives no clue which
   * end is the destination. `points` are in the sink's own space.
   */
  private drawRoute(
    sink: ArmyDrawSink,
    points: { x: number; y: number }[],
    style: { color: number; alpha: number; width: number },
  ) {
    if (points.length < 2) return;
    const { g, icons } = sink;
    g.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) g.lineTo(points[i].x, points[i].y);
    g.stroke({ width: style.width, color: style.color, alpha: style.alpha, cap: 'round' });

    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (Math.hypot(dx, dy) < ROUTE_ARROW_MIN_SEGMENT_PX) continue;
      const mid = lerpPoint(a, b, 0.5);
      const rotation = Math.atan2(dy, dx);
      if (
        !this.drawIcon(
          'arrowhead',
          mid.x,
          mid.y,
          {
            size: ROUTE_ARROW_PX,
            color: style.color,
            alpha: style.alpha,
            rotation,
          },
          icons,
        )
      ) {
        // Icon-less fallback: the same triangle the sprite draws, so a
        // failed icon load costs polish rather than the direction cue itself.
        const size = ROUTE_ARROW_PX / 2;
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        const point = (fx: number, fy: number) => [mid.x + fx * cos - fy * sin, mid.y + fx * sin + fy * cos];
        g.poly([...point(size, 0), ...point(-size, size * 0.8), ...point(-size, -size * 0.8)]).fill({
          color: style.color,
          alpha: style.alpha,
        });
      }
    }
  }

  /**
   * Stores the terrain cull's army sources and, when they changed, queues one rebuild on the next frame — not inline,
   * since this runs from inside the marker pass a rebuild itself drives.
   */
  private syncArmyCullSources(sources: FogSource[]) {
    const key = sources.map((s) => `${s.q},${s.r},${s.radius}`).join(';');
    if (key === this.armyCullKey) return;
    this.armyCullKey = key;
    this.armyCullSources = sources;
    if (this.armyCullRebuildQueued) return;
    this.armyCullRebuildQueued = true;
    requestAnimationFrame(() => {
      this.armyCullRebuildQueued = false;
      if (this.destroyed) return;
      this.rebuildAll();
    });
  }

  /** Hides the army overlay's static part (no overlay, or a mode that draws none) and forgets what it showed. */
  private clearArmyStatic() {
    if (!this.armyStaticCache.isBuilt) return;
    this.armyStaticGraphics.clear();
    this.staticIcons.used = 0;
    this.hideUnusedIcons(this.staticIcons);
    this.armyStaticCache.reset();
    this.armyStaticWaypoints = [];
    this.armyStaticTargets = [];
  }

  /**
   * Draws the army overlay's static part into `armyStatic`, in "world x zoom" space (the screen position minus the camera
   * offset the container carries), with the same on-screen sizes and widths as the per-frame part. `splitLeg` is the route
   * leg the selected army is on (-1: none): the legs before it are the dimmed walked part, the legs after it the part still
   * ahead; the leg itself is drawn per frame, split at the marker.
   */
  private rebuildArmyStatic(overlay: ArmyOverlayData, splitLeg: number, draggedIndex: number | null) {
    const zoom = this.camera.zoom;
    const at = (c: AxialCoord) => {
      const w = this.hexCenterWorld(c);
      return { x: w.x * zoom, y: w.y * zoom };
    };
    const g = this.armyStaticGraphics;
    g.clear();
    this.staticIcons.used = 0;
    const sink: ArmyDrawSink = { g, icons: this.staticIcons };

    if (overlay.route.length > 1) {
      const points = this.routeDisplayWorld(overlay.route).map((w) => ({ x: w.x * zoom, y: w.y * zoom }));
      if (splitLeg >= 0) {
        this.drawRoute(sink, points.slice(0, splitLeg + 1), { color: ROUTE_COLOR, alpha: 0.3, width: 2 });
        this.drawRoute(sink, points.slice(splitLeg + 1), { color: ROUTE_COLOR, alpha: 0.85, width: 2 });
      } else {
        this.drawRoute(sink, points, { color: ROUTE_COLOR, alpha: 0.8, width: 2 });
      }
    }

    // An in-progress dispatch's clicked waypoints, plus an arrowed line
    // connecting them — the "pins and a line" the design doc asks for, shown
    // before anything has actually been sent to the backend. Each pin is
    // draggable (see onPointerDown/draftWaypointAt).
    if (overlay.draftWaypoints.length > 1) {
      this.drawRoute(sink, overlay.draftWaypoints.map(at), { color: GOLD, alpha: 0.9, width: 2 });
    }
    this.armyStaticWaypoints = [];
    overlay.draftWaypoints.forEach((c, i) => {
      const p = at(c);
      const isDestination = i === overlay.draftWaypoints.length - 1;
      const size = isDestination ? 30 : 24;
      this.armyStaticWaypoints.push({ index: i, x: p.x, y: p.y });
      if (
        !this.drawIcon(
          'waypoint-pin',
          p.x,
          p.y,
          {
            size: i === draggedIndex ? size * 1.15 : size,
            color: GOLD,
            alpha: isDestination ? 1 : 0.85,
          },
          this.staticIcons,
        )
      ) {
        g.circle(p.x, p.y, isDestination ? 8 : 5)
          .fill({ color: GOLD, alpha: isDestination ? 0.95 : 0.7 })
          .stroke({ width: 1.5, color: 0x0b1116, alpha: 0.85 });
      }
    });

    // Issue #93: what this dispatch (or the selected army) is being sent at —
    // crossed sword and axe on an attack target's hex, a shield on a
    // support target's, so the settlement picked from a text list has a place
    // on the map rather than existing only as a name in the panel.
    this.armyStaticTargets = [];
    for (const target of overlay.targets ?? []) {
      const p = at(target.coord);
      this.armyStaticTargets.push({ kind: target.kind, x: p.x, y: p.y });
      const color = target.kind === 'attack' ? ATTACK_COLOR : SUPPORT_COLOR;
      const drawn =
        target.kind === 'attack'
          ? this.drawIcon('sword', p.x, p.y, { size: 30, color, rotation: -Math.PI / 4 }, this.staticIcons) &&
            this.drawIcon('axe', p.x, p.y, { size: 30, color, rotation: Math.PI / 4, flipX: true }, this.staticIcons)
          : this.drawIcon('shield', p.x, p.y, { size: 30, color }, this.staticIcons);
      if (!drawn) {
        // Icon-less fallback: a cross for attack, a ring for support.
        if (target.kind === 'attack') {
          g.moveTo(p.x - 10, p.y - 10)
            .lineTo(p.x + 10, p.y + 10)
            .moveTo(p.x + 10, p.y - 10)
            .lineTo(p.x - 10, p.y + 10)
            .stroke({ width: 3, color, cap: 'round' });
        } else {
          g.circle(p.x, p.y, 10).stroke({ width: 3, color });
        }
      }
      // A ring under the marker so it reads as "this hex", not "something
      // floating near here" — the marker itself is deliberately bigger than
      // the hex it sits on at low zoom.
      g.circle(p.x, p.y, 18).stroke({ width: 1.5, color, alpha: 0.55 });
    }
    this.hideUnusedIcons(this.staticIcons);
  }

  private drawArmyOverlay() {
    const overlay = this.armyOverlay;
    const frame: ArmyOverlayFrame = {
      armies: [],
      waypoints: [],
      targets: [],
      iconsReady: this.icons !== null,
    };
    this.armyOverlayFrame = frame;
    if (!overlay) {
      this.syncArmyHover(frame);
      this.clearArmyStatic();
      this.syncArmyCullSources([]);
      this.troops.clear();
      this.syncTroopTopFades(NO_TROOP_TOP_FADES);
      return;
    }

    const now = Date.now();
    const movingSink: ArmyDrawSink = { g: this.armyFrameGraphics, icons: this.movingIcons };

    // The overlay's static part (routes, draft line, pins, target icons and rings) is drawn into `armyStatic` in
    // "world x zoom" space, so a pan only moves that container. What moves on its own stays per frame in markerLayer: the
    // army markers, the pick rings around them, and the leg the selected army is on (split at the marker below).
    //
    // The selected army's full route (waypoints + computed path) — a muted
    // blue line, distinct from the gold in-progress-dispatch line so a
    // player editing a *new* dispatch while another army is already selected
    // can't confuse the two. Issue #94: the part already marched is dimmed
    // and the part still ahead drawn at full strength, split at the same
    // interpolated point the marker itself sits at.
    let split: { legIndex: number; t: number } | null = null;
    if (overlay.route.length > 1) {
      const selected = overlay.armies.find((a) => a.selected);
      const progress = selected?.movement
        ? routeProgressAt(
            selected.movement.path,
            selected.movement.cumulativeHours,
            selected.movement.edgeHours,
            selected.movement.departedAtMs,
            selected.movement.arrivesAtMs,
            now,
          )
        : null;
      // Only split when the drawn route really is the leg being travelled —
      // `route` is whichever path the caller chose to show, and a mismatched
      // length means it is not the one `progress` was measured against.
      split =
        progress && !progress.arrived && selected!.movement!.path.length === overlay.route.length ? progress : null;
      if (split) {
        // Only the leg being walked changes from frame to frame; the legs before and after it are in the static part.
        const display = this.routeDisplayWorld(overlay.route);
        const legStart = this.toScreen(display[split.legIndex]);
        const legEnd = this.toScreen(display[split.legIndex + 1]);
        const marker = lerpPoint(legStart, legEnd, split.t);
        this.drawRoute(movingSink, [legStart, marker], { color: ROUTE_COLOR, alpha: 0.3, width: 2 });
        this.drawRoute(movingSink, [marker, legEnd], { color: ROUTE_COLOR, alpha: 0.85, width: 2 });
      }
    }

    const draggedIndex = this.waypointDrag?.index ?? null;
    const zoom = this.camera.zoom;
    if (
      this.armyStaticCache.needsRebuild(overlay, {
        zoom,
        splitLeg: split ? split.legIndex : -1,
        draggedIndex,
        iconsReady: this.icons !== null,
      })
    ) {
      this.rebuildArmyStatic(overlay, split ? split.legIndex : -1, draggedIndex);
    }
    const offset = this.toScreen({ x: 0, y: 0 });
    this.armyStatic.position.set(offset.x, offset.y);
    for (const w of this.armyStaticWaypoints) frame.waypoints.push({ index: w.index, x: w.x + offset.x, y: w.y + offset.y });
    for (const t of this.armyStaticTargets) frame.targets.push({ kind: t.kind, x: t.x + offset.x, y: t.y + offset.y });

    // Every dispatched army gets a banner marker (issue #94) at its live
    // position — interpolated along the current leg while marching, on its
    // authoritative hex while standing. Gold for the one currently selected,
    // muted blue for everything else, grey for one already turned around and
    // heading home.
    const armyVisionSources: ArmyVisionSource[] = [];
    const armyVisionLegs: { hexes: AxialCoord[]; visionRadiusHexes: number }[] = [];
    const troopDraws: TroopFigureDraw[] = [];
    const fadedTops = new Set<string>();
    for (const army of overlay.armies) {
      const point = this.resolveArmyPoint(army, now);
      // §1c: only a travelling army grants live vision — one standing at
      // home or as a guest garrison already sits inside its settlement's own
      // explored/visible rings, same scope as the backend's own in-transit-
      // only condition (FogMaskService.GeneratePlayerMaskAsync).
      // A rival's army lifts none of our fog; a guildmate's does (sharesVision), like our own.
      const vision = fogDebugFlags.armyVisionReveal ? armyVisionEntryOf(army, point) : null;
      if (vision) {
        armyVisionSources.push({ x: vision.x, y: vision.y, radiusHexes: vision.radiusHexes });
        armyVisionLegs.push({ hexes: vision.hexes, visionRadiusHexes: vision.radiusHexes });
      }
      // An army drawn as figures is placed where its squad stands (the front spot on a building hex), so its tap target and rings
      // are on the figures.
      const troop = this.troopFigureOf(army, point);
      if (troop) {
        troopDraws.push(troop);
        if (this.troopPointedAt(army, troop.hex)) fadedTops.add(coordKey(troop.hex));
      }
      const p = this.toScreen(troop ?? point);
      frame.armies.push({ id: army.id, x: p.x, y: p.y, interpolated: point.interpolated });
      const color = armyMarkerColor(army);
      const size = army.selected ? 40 : 32;
      // Both markers are authored pointing right (+x) — see the icon set's
      // README — so a plain heading-sign flip orients either one with no
      // per-icon correction.
      const flipX = (point.heading?.x ?? 0) < 0;
      if (troop) {
        // Drawn by `troops` below, at its hex's depth.
      } else if (army.isFleet) {
        // ship.svg's waterline sits at the sprite's vertical centre (unlike
        // the flag's pole-foot anchor), so the hull floats on the army's
        // position rather than standing on it.
        if (army.selected) {
          this.drawIcon('ship', p.x, p.y, { size: size + 6, color: 0xffffff, anchorX: 0.5, anchorY: 0.5, flipX });
        }
        if (
          !this.drawIcon('ship', p.x, p.y, {
            size,
            color,
            alpha: army.pick === 'ineligible' ? PICK_FADED_ALPHA : 1,
            anchorX: 0.5,
            anchorY: 0.5,
            flipX,
          })
        ) {
          const r = army.selected ? 9 : 7;
          this.armyFrameGraphics
            .poly([p.x - r, p.y, p.x + r * 0.4, p.y - r * 0.4, p.x + r, p.y, p.x + r * 0.4, p.y + r * 0.4])
            .fill({ color })
            .stroke({ width: 1.5, color: army.selected ? 0xffffff : 0x0b1116, alpha: 0.9 });
        }
        // A wake ellipse, not a ground shadow — this marker floats on water,
        // it doesn't stand on land.
        this.armyFrameGraphics.ellipse(p.x, p.y + size * 0.28, 7, 3).stroke({ width: 1.5, color: 0xbfe3f0, alpha: 0.4 });
      } else {
        if (army.selected) {
          this.drawIcon('flag', p.x, p.y, {
            size: size + 6,
            color: 0xffffff,
            anchorX: flipX ? 1 - 22.5 / 64 : 22.5 / 64,
            anchorY: 60 / 64,
            flipX,
          });
        }
        if (
          !this.drawIcon('flag', p.x, p.y, {
            size,
            color,
            alpha: army.pick === 'ineligible' ? PICK_FADED_ALPHA : 1,
            // The pole's foot, not the sprite's centre, is what stands on the
            // army's position (see flag.svg's own geometry).
            anchorX: flipX ? 1 - 22.5 / 64 : 22.5 / 64,
            anchorY: 60 / 64,
            flipX,
          })
        ) {
          const r = army.selected ? 9 : 7;
          this.armyFrameGraphics
            .poly([p.x, p.y - r, p.x + r, p.y, p.x, p.y + r, p.x - r, p.y])
            .fill({ color })
            .stroke({ width: 1.5, color: army.selected ? 0xffffff : 0x0b1116, alpha: 0.9 });
        }
        // A small ground shadow anchors the banner to its point — without it
        // a pole drawn upward from the position reads as hovering above the map.
        this.armyFrameGraphics.ellipse(p.x, p.y, 7, 3).fill({ color: 0x0b1116, alpha: 0.35 });
      }
      // The send picker's cue: a ring says "tap me" (dashed) or "this one" (solid). Static, so there is no motion to gate.
      if (army.pick === 'eligible' || army.pick === 'selected') {
        const c = this.armyHitCentre(p, army.isFleet);
        if (army.pick === 'selected') {
          this.armyFrameGraphics.circle(c.x, c.y, PICK_RING_RADIUS).stroke({ width: 2.5, color: GOLD, alpha: 1 });
        } else {
          const dashes = 14;
          for (let i = 0; i < dashes; i++) {
            const a0 = (i / dashes) * Math.PI * 2;
            const a1 = ((i + 0.55) / dashes) * Math.PI * 2;
            this.armyFrameGraphics
              .moveTo(c.x + Math.cos(a0) * PICK_RING_RADIUS, c.y + Math.sin(a0) * PICK_RING_RADIUS)
              .arc(c.x, c.y, PICK_RING_RADIUS, a0, a1);
          }
          this.armyFrameGraphics.stroke({ width: 2, color: GOLD, alpha: 0.95 });
        }
      }
    }

    // The fade first: the grey copy of a hex's top under a squad takes that top's alpha.
    this.syncTroopTopFades(fadedTops);
    this.troops.sync(troopDraws, this.terrainTop.container, isoDepthKey, (c) => {
      const key = coordKey(c);
      return { top: this.terrainTop.active.get(key), overlays: topAnimOverlays(this.topAnimState.get(key)), base: this.terrainBase.active.get(key) };
    });
    this.syncArmyHover(frame);

    // §1c: pushed every tick, independent of any mask fetch — see
    // FogField.setArmyVisionSources's own remarks on why this stays out
    // of the cached mask texture entirely.
    this.fogField.setArmyVisionSources(armyVisionSources, ARMY_HEX_SIZE, { x: this.camera.x, y: this.camera.y });
    this.syncArmyCullSources(armyCullSourcesOf(armyVisionLegs));

    // Armies that have gone away (arrived home and been folded back) would
    // otherwise keep their easing state forever.
    if (this.armyPoints.size > overlay.armies.length) {
      const live = new Set(overlay.armies.map((a) => a.id));
      for (const id of [...this.armyPoints.keys()]) {
        if (!live.has(id)) this.armyPoints.delete(id);
      }
    }
  }

  /**
   * The mouse pointer's army hover: which markers are under it on this frame's placement (every marker, `armyMarkersAt`), re-read every
   * frame so a marching marker that moves under a still mouse (or a pan/zoom) keeps the hover right. The topmost one wears a ring in its
   * colour (gold for our own, the realm colour for a foreign one); the host hears `onArmyHover` when the set changes or the topmost moves.
   */
  private syncArmyHover(frame: ArmyOverlayFrame) {
    const overlay = this.armyOverlay;
    const pointer = this.hoverPointer;
    const ids =
      overlay && pointer && !this.dragging && !this.interactionLocked
        ? armyMarkersAt(overlay.armies, frame.armies, pointer, (p, isFleet) => this.armyHitCentre(p, isFleet), 'all')
        : [];
    const top = ids.length ? frame.armies.find((a) => a.id === ids[0]) : undefined;
    const army = top ? overlay?.armies.find((a) => a.id === top.id) : undefined;
    const centre = top && army ? this.armyHitCentre(top, army.isFleet) : null;
    if (centre && army) {
      const color = army.foreign ? armyMarkerColor(army) : GOLD;
      this.armyFrameGraphics.circle(centre.x, centre.y, PICK_RING_RADIUS).fill({ color, alpha: 0.12 }).stroke({ width: 2.5, color, alpha: 1 });
    }
    const changed = ids.length !== this.hoveredArmyIds.length || ids.some((id, i) => id !== this.hoveredArmyIds[i]);
    const moved = !!centre && (!this.hoveredArmyAt || Math.hypot(centre.x - this.hoveredArmyAt.x, centre.y - this.hoveredArmyAt.y) >= 1);
    this.hoveredArmyIds = ids;
    if (!changed && !moved) return;
    this.hoveredArmyAt = centre;
    this.options.onArmyHover?.(ids, centre ?? { x: 0, y: 0 });
  }

  /**
   * zip 6a: the landing page mounts one renderer in preview mode (no
   * `settlementId`) and, the instant the player founds their settlement,
   * needs it to become a real settlement view — same canvas, no
   * remount/flash. Rather than snap the camera on straight away (the
   * reported "view jumps on every tutorial interaction"), this eases the
   * camera to its new position/zoom over CAMERA_TRANSITION_MS. The fog
   * reveal itself needs no explicit trigger here any more: founding fetches
   * a fresh mask shortly after (stores/world.ts's fetchFogMask), and
   * FogField.setMaskTexture's own cross-fade (§2.6) reveals it the
   * moment that resolves — the same mechanism that handles "newly explored"
   * generally, not a founding-specific special case.
   */
  updateOptions(patch: Partial<HexMapRendererOptions>) {
    const wasFounded = !!this.settlement();
    if ('settlementId' in patch && patch.settlementId !== this.options.settlementId) this.staticReleasePending = true;
    this.options = { ...this.options, ...patch };
    if ('lockCamera' in patch) this.lockCamera = !!patch.lockCamera;
    if (!this.app) return;
    if (
      this.options.mode === 'settlement' &&
      !this.options.settlementId &&
      previewRefitNeeded(patch, {
        previewing: !this.settlement(),
        lockCamera: this.lockCamera,
        confineCamera: !!this.options.confineCamera,
        cameraTouched: this.cameraTouched,
      })
    ) {
      // The crop and highlights follow the new plot; so must the camera fit (snap, no animation).
      this.camera = this.settlementCameraOrigin();
      this.applyCameraTransform();
    }
    if (this.options.mode === 'settlement' && this.options.settlementId) {
      const target = this.settlementCameraOrigin();
      if (wasFounded) {
        this.camera = target;
        this.applyCameraTransform();
      } else {
        this.animateCameraTo(target, CAMERA_TRANSITION_MS);
      }
    }
    this.rebuildAll();
  }

  /**
   * Points the renderer at another of the player's realms after a realm switch, without moving the camera: the camera's home
   * (`settlementCameraOrigin`, `focusSettlementCamera`, `focusWorldCamera`) and everything drawn for "the open settlement" follow
   * the new id from here on. Unlike `updateOptions` it never re-aims the camera, so the caller decides whether to centre.
   */
  setSettlementId(settlementId: string | undefined) {
    if (this.options.settlementId === settlementId) return;
    this.staticReleasePending = true;
    this.options = { ...this.options, settlementId };
    if (this.app) this.rebuildAll();
  }

  /**
   * Switches the world map's camp paw symbols on or off (`showCampMarkers`). Unlike `updateOptions` it does not
   * re-aim the camera or rebuild the terrain: world mode redraws its markers every tick.
   */
  setShowCampMarkers(show: boolean) {
    this.options = { ...this.options, showCampMarkers: show };
  }

  /**
   * Turns the map's long press on or off (`onLongPress`). Off is the renderer as it always was; turning it off drops a hold that
   * is running.
   */
  setLongPressEnabled(enabled: boolean) {
    this.longPressEnabled = enabled;
    if (!enabled) this.longPress.cancel();
  }

  /**
   * Turns the paint drag on or off (`onPaintDrag`). Off is the renderer as it always was; on, a primary mouse press starts a paint
   * drag instead of a camera pan. Read at the press: a drag that has started is not cut short by the switch going off.
   */
  setPaintDragEnabled(enabled: boolean) {
    this.paintDragEnabled = enabled;
  }

  /**
   * The zoom-driven world<->settlement transition (docs/design/
   * zoom-transition.md §4/§8) — a level-of-detail switch only: `mode`
   * changes, nothing about `settlementId`/the camera does, which is what
   * makes it continuous (no snap). Deliberately its own method rather than
   * routed through `updateOptions()`, which always re-aims the camera at
   * `settlementCameraOrigin()` whenever settlement+settlementId — exactly
   * the snap this must not do.
   *
   * Returns whether the switch actually happened. Fails closed to `false`
   * (stays in the current mode) when settlement-mode content isn't ready
   * yet (`this.textures` still loading — see mount()) rather than rendering
   * blank; the caller (the wheel/pinch handler) simply doesn't fire the
   * mode-change side effects (route push) in that case. In practice this
   * only matters for a few hundred ms right after the very first mount.
   */
  setMode(mode: RenderMode): boolean {
    if (mode === this.options.mode) return true;
    if (mode === 'settlement' && !this.textures) return false;

    // Stale-content cleanup, both directions — none of these run as a side
    // effect of the rebuild below, because rebuildTerrain/rebuildMarkers
    // only ever populate *this* mode's own layers, never clear the other
    // mode's leftovers (they've never needed to, since mode never used to
    // change after construction).
    if (mode === 'world') {
      // Leaving settlement mode: drop its tile-art sprites (rebuildTerrainFlat,
      // world mode's own draw path, never touches these) and the army-vision
      // holes punched into the fog shader (drawArmyOverlay, settlement-only,
      // is the only thing that ever sets or refreshes them).
      this.syncSpriteLayer(this.terrainBase, new Map());
      this.syncSpriteLayer(this.terrainTop, new Map());
      this.syncBogEdgeGraphics([], []);
      this.topAnimState.clear();
      this.fogField.setArmyVisionSources([], ARMY_HEX_SIZE);
    } else {
      // Leaving world mode: drop its flat-fill polygons (rebuildTerrain's
      // settlement branch never calls rebuildTerrainFlat, so terrainFlat is
      // never cleared by the normal draw path) and its wave squiggles
      // (syncWavePool hides every sprite once wavePoints is empty).
      this.terrainFlat.clear();
      this.wavePoints = [];
      this.syncWavePool();
      this.riverLayer.clear();
    }

    this.options.mode = mode;
    this.lastTerrainPlan = null;
    this.realmWashLayer.alpha = realmWashAlpha(mode, this.camera.zoom);
    // The reach wash is static, and its sea hexes sit lower in the settlement view only (see hexOutline).
    this.drawRangeOverlay();
    this.drawAreaOverlay(true);
    this.drawMillSources(true);
    this.waterLayer.setMode(mode);
    this.waterCache.invalidate();
    this.groundCache.invalidate();
    this.topCache.invalidate();
    // Hands the nodes the new mode's cache setting asks for to the right parent (a cache's nodes sit in its slot or in its detached
    // root, never in `world` directly) before the order below is applied: in world mode `world` takes them itself.
    this.updateLayerCaches();
    this.syncSeaBackdrop();
    // World mode draws no sea tiles, so nothing is dry there.
    this.waterDryEntries = [];
    this.bogLakeEntries = [];
    this.riverFlowEntries = [];
    if (mode === 'world') {
      this.waterLayer.setDryTexture(null);
      this.bogLakeLayer.setLake(null, null);
      this.waterLayer.setRiverFlowTexture(null);
    }
    // Reinsert every layer in the new mode's order — addChild only moves a
    // single already-parented child to the end, it doesn't reorder the rest
    // (see worldLayerOrder's own doc comment on why the water mesh's
    // position in the stack differs by mode).
    this.world.addChild(...worldLayerOrder(mode).map((name) => this.layersByName()[name]));
    // Forces a full rebake (waterMaskRegionBuilt gates it on viewport
    // coverage, which hasn't changed) rather than leaving anything from the
    // outgoing mode's last rebuild half-applied — including a bake still out
    // with the worker, which was baked for the mode being left.
    this.waterMaskRegionBuilt = null;
    this.maskBaker.discardPending();
    this.rebuildAll();
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.lastTerrainPlan = null;
    this.coveredWarmup.cancel();
    this.cullRetry.cancel();
    this.maskBaker.destroy();
    this.labelOverlay?.destroy();
    this.labelOverlay = null;
    const canvas = this.app?.canvas;
    canvas?.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerCancel);
    canvas?.removeEventListener('pointerleave', this.onPointerLeave);
    canvas?.removeEventListener('wheel', this.onWheel as EventListener);
    canvas?.removeEventListener('gesturestart', this.onGestureStart);
    canvas?.removeEventListener('gesturechange', this.onGestureChange);
    canvas?.removeEventListener('gestureend', this.onGestureEnd);
    canvas?.removeEventListener('touchstart', this.onTouchStart);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clearHeldKeys);
    // Otherwise a zoom gesture still settling when the renderer goes away
    // would fire its rebuild into a torn-down app (see noteZoomActivity).
    this.endZoomActivity();
    this.dropPendingTap();
    this.longPress.cancel();
    this.pinch.clear();
    this.app?.ticker.remove(this.onTick);
    this.app?.ticker.remove(this.renderIfChanged);
    this.shaderWatch.destroy();
    this.troops.destroy();
    this.detachFramePacing?.();
    this.detachFramePacing = undefined;
    // app.destroy({ children: true }) destroys everything still attached to
    // the stage, but the fog mist mesh is — see mount()'s addChild —
    // so this covers them too; only the mask textures they hold are
    // generated/fetched independently and need their own explicit destroy.
    this.fogMaskTexture?.destroy(true);
    this.fogMaskTexture = null;
    this.previousFogMaskTexture?.destroy(true);
    this.previousFogMaskTexture = null;
    this.fogOverviewTexture?.destroy(true);
    this.fogOverviewTexture = null;
    this.underFogLayer.filters = [];
    setScreenTarget(this, null);
    this.seaBackdrop.destroy();
    this.fogDesaturateFilter.destroy();
    this.whiteMistLayer.destroy();
    this.fogField.destroy();
    this.waterCache.destroy();
    this.groundCache.destroy();
    this.terrainBase.container.filters = [];
    this.snowDrifts?.destroy();
    this.topCache.destroy();
    this.waterLayer.destroy();
    this.waterDry.destroy();
    this.riverFlow.destroy();
    this.bogLakeMask.destroy();
    this.bogLakeLayer.destroy();
    // The cached bog edge contexts are only borrowed by the pooled Graphics, so the stage teardown below won't free them.
    this.clearBogEdgeCache();
    this.waveTexture?.destroy(true);
    this.waveTexture = null;
    this.app?.destroy(false, { children: true });
    this.app = null;
  }
}

/**
 * Where a trade cart is at `now`, in world space: interpolated between the centres of its two hexes (so at departure it
 * stands on its own hex and `isoPixelToAxial` of the point names the hex it is in), and the direction it travels in.
 */
export function cartWorldPoint(cart: CartShipment, now: number): { world: { x: number; y: number }; heading: { x: number; y: number } } {
  const t = Math.min(1, Math.max(0, (now - cart.departedAt) / (cart.etaAt - cart.departedAt || 1)));
  const from = hexCenterWorldOf({ q: cart.fromQ, r: cart.fromR });
  const to = hexCenterWorldOf({ q: cart.toQ, r: cart.toR });
  return {
    world: { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t },
    heading: { x: to.x - from.x, y: to.y - from.y },
  };
}

/** World-space centre of a hex's top face. */
function hexCenterWorldOf(coord: AxialCoord): { x: number; y: number } {
  const grid = isoGridPosition(coord, TILE_W, TILE_H);
  return { x: grid.x + TILE_W / 2, y: grid.y + TILE_H / 2 };
}

/** What, besides the overlay's own arrays, decides how the army overlay's static part looks. */
export interface ArmyStaticView {
  zoom: number;
  /** The route leg the selected army is on (-1: none). */
  splitLeg: number;
  /** The draft pin being dragged, or null. */
  draggedIndex: number | null;
  iconsReady: boolean;
}

/**
 * Decides whether the army overlay's static part (routes, pins, target icons and rings) has to be rebuilt. It walks the
 * view (zoom, split leg, dragged pin, icons ready) and what the overlay draws (route, draft waypoints, targets with their
 * kinds) into one reusable number array and compares it element-wise with the one the last rebuild was made from; the two
 * arrays swap on a change, so once they have grown to size a frame allocates nothing. The overlay's arrays can be changed
 * in place (a dragged pin), which is why this compares values and not the object.
 */
export class ArmyStaticCache {
  private scratch: number[] = [];
  private built: number[] = [];
  private hasBuilt = false;

  /** True when the static part must be rebuilt; the caller does that, this only remembers what it was built from. */
  needsRebuild(overlay: ArmyOverlayData, view: ArmyStaticView): boolean {
    const out = this.scratch;
    let n = 0;
    out[n++] = view.zoom;
    out[n++] = view.splitLeg;
    out[n++] = view.draggedIndex ?? -1;
    out[n++] = view.iconsReady ? 1 : 0;
    out[n++] = overlay.route.length;
    out[n++] = overlay.draftWaypoints.length;
    for (const c of overlay.route) {
      out[n++] = c.q;
      out[n++] = c.r;
    }
    for (const c of overlay.draftWaypoints) {
      out[n++] = c.q;
      out[n++] = c.r;
    }
    for (const t of overlay.targets ?? []) {
      out[n++] = t.coord.q;
      out[n++] = t.coord.r;
      out[n++] = t.kind === 'attack' ? 1 : 0;
    }
    out.length = n;
    const prev = this.built;
    if (this.hasBuilt && prev.length === n) {
      let same = true;
      for (let i = 0; i < n; i++) {
        if (prev[i] !== out[i]) {
          same = false;
          break;
        }
      }
      if (same) return false;
    }
    this.scratch = prev;
    this.built = out;
    this.hasBuilt = true;
    return true;
  }

  /** Forgets what was built, so the next `needsRebuild` is true. */
  reset() {
    this.hasBuilt = false;
  }

  get isBuilt(): boolean {
    return this.hasBuilt;
  }
}

const NEIGHBOR_DIRS: AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

/** Sort offset of a hex's front border edges in `terrainTop`: above its topping (+0 sprite, +0.5 overlay), below the next hex's. */
const BORDER_FRONT_Z = 0.6;

/** The two strokes (wide faint under thin solid) that fake the border glow, for each line piece. A piece with `clip` polygons is drawn as filled polygons around them (no mask), same colours and widths. */
function strokeBorderPieces(g: Graphics, pieces: readonly BorderLinePiece[], color: number) {
  for (const { a, b, clip } of pieces) {
    for (const [width, alpha] of BORDER_STROKES) {
      if (!clip) {
        g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width, color, alpha, cap: 'round' });
        continue;
      }
      for (const piece of clippedStrokePieces(a, b, width, clip)) g.poly(piece.flatMap((p) => [p.x, p.y])).fill({ color, alpha });
    }
  }
}

const BORDER_STROKES: readonly (readonly [width: number, alpha: number])[] = [
  [15.4, 0.25],
  [5.5, 0.95],
];

/** Fills and strokes a `loweredHexOutline`: the plain polygon path when nothing hides any of it, else the visible pieces. */
function drawHexOutline(g: Graphics, o: HexOutline, fillColor: number, fillAlpha: number, width: number, strokeColor: number, strokeAlpha: number) {
  for (const piece of o.fill) g.poly(piece.flatMap((p) => [p.x, p.y])).fill({ color: fillColor, alpha: fillAlpha });
  if (o.edges.every((e) => e.pieces === null)) {
    g.poly(o.edges.flatMap((e) => [e.a.x, e.a.y])).stroke({ width, color: strokeColor, alpha: strokeAlpha });
    return;
  }
  for (const e of o.edges) {
    if (!e.pieces) g.moveTo(e.a.x, e.a.y).lineTo(e.b.x, e.b.y).stroke({ width, color: strokeColor, alpha: strokeAlpha, cap: 'round' });
    else for (const piece of e.pieces) g.poly(piece.flatMap((p) => [p.x, p.y])).fill({ color: strokeColor, alpha: strokeAlpha });
  }
}
