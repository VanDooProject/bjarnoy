// Plain (non-reactive) game-state container. Deliberately outside Vue's
// reactivity: Vue's proxy-based reactivity walks and wraps every property it
// sees, which is fine for a handful of HUD numbers but pathological for a
// tile map that can span thousands of hexes as the camera roams. The
// renderer reads this directly every frame; Vue components only ever see
// small, explicitly-copied summaries (see stores/world.ts).
import { coordKey, hexDistance, hexesInRadius, hexRing, neighbors, parseKey, type AxialCoord } from '../hex/coords';
import {
  SHRINE_BUILDING_TYPES,
  GREAT_STOREHOUSE_STORAGE_HOUSE_LEVEL,
  greatStorehouseStorageHousesNeeded,
  maxTowers,
  ravensRings,
  wisdomBuildTimeFactor,
} from './buildingEconomy';
import { buildingAllowedOnHex, hexOccupant, newPlacementDisabled, riverBuildingAllowedHere, soilAllowsBuilding, type RiverSite } from './ringCatalogue';
import { canPlacePalisade, type PalisadeRefusal, type WallSet } from './palisadeTiles';
import type { PalisadeWalls } from './palisadeMovement';
import type { StandingBridges } from './bridgeMovement';
import { campFootprint, campGiantFamily } from './campFootprint';
import { giantCampLevel, giantCoverage, type GiantPart } from './giantTiles';
import { placeGiants, StartPositionExclusionRadius, type GiantFamily } from './giantPlacement';
import { campGuardRange, isStrongCampFamily, placeCamps, placeWhaleRoads, StartPositionMargin } from './campPlacement';
import { JOTNAR_OWNER_KEY, placeEndgame } from './endgamePlacement';
import type { PalisadePiece } from './palisadeTiles';
import type { CampStateResponse, IslandSoil, MountainStyle } from '../../api/types';
import { peakCoverage, type PeakCoverage, type PeakPlacement } from './peakPieces';
import { centreClaimDiscs, centreVisionDiscs, claimDiscs, type ClaimDisc } from './shoreline';
import type { FogCoverageLookup } from './fog/fogCoverage';
import { realmFromDiscs, type ConnectedRealm } from './realmChain';
import { isClaimableGround } from './claimGround';
import { expandRuns, resolveClaims, type ClaimCoverage, type ClaimResolution, type HexRun } from './realmClaims';
import { validateTradeRatio } from '../trade/tradeRatio';
import {
  DEFAULT_GENERATION,
  defaultOrientation,
  generateTile,
  hash2,
  islandDepthAt,
  peakPlanAt,
  riverVariantAt,
  soilAt,
  springMountainShapeAt,
  terrainAt,
  variantForTerrain,
  wastedDepthAt,
  wastedTerrainAt,
  wastedVariantAt,
  type RiverVariant,
  type WorldGenerationConstants,
  type WorldSeed,
} from './worldGenerator';
import type { PeakPlan } from './peakRule';
import { peakPlacementsFor } from './peakPlacements';
import { generateRiversWithBogs, isWideRiverTile } from './riverGenerator';
import { enclosedWaterTiles } from './enclosedWater';
import { placeLakeProps, type LakeProp, type LakePropBuilding } from './lakeProps';
import { isOutsideRealm } from './realmDecay';
import {
  emptyResources,
  mouthSeaDirection,
  TILE_ORIENTATIONS,
  drawsAsSea,
  type BogTile,
  type CartShipment,
  type IslandLabel,
  type ResourceKind,
  type Resources,
  type RiverTile,
  type RiverTileShape,
  type Terrain,
  type Settlement,
  type Tile,
  type TileOrientation,
} from './types';
import { isLakeFishingHut } from './placementRules';

/**
 * Demo mode's client-only trade offer — mirrors the shape of the backend's
 * `TradeOfferResponse` closely enough that the trade UI (removed until trade is
 * redesigned) could read either with the same template, without actually matching it field-for-field
 * (there's no id-per-poster-settlement notion of a shipment here — see
 * `WorldModel.acceptTradeOffer`'s doc comment for why).
 */
export interface DemoTradeOffer {
  id: string;
  posterSettlementId: string;
  posterName: string;
  offeredResource: ResourceKind;
  offeredAmount: number;
  requestedResource: ResourceKind;
  requestedAmount: number;
  guildOnly: boolean;
  state: 'open' | 'accepted' | 'delivered' | 'cancelled' | 'expired';
  postedAt: number;
}

/**
 * Demo-mode trade rejection, thrown by `WorldModel`'s trade methods —
 * mirrors `ApiError`'s `problem.rejection` closely enough that
 * the trade UI (removed until trade is redesigned) could display both the same way (`err.rejection` here vs
 * `err.problem?.rejection` there) without a real HTTP round trip to reject.
 */
export class DemoTradeError extends Error {
  readonly rejection: string;
  constructor(rejection: string) {
    super(rejection);
    this.rejection = rejection;
  }
}

// A single canned rival offer, seeded once at world construction so the demo
// (and its e2e test) has something on the board to accept without needing a
// second real settlement — see `WorldModel`'s constructor. This settlement
// id is never registered via `registerSettlement`, so it never renders on
// the map; it exists only as a label for this one offer.
const DEMO_RIVAL_SETTLEMENT_ID = 'demo-rival';
const DEMO_RIVAL_NAME = 'Ravenshold';

// Issue #46 phase 3: demo mode has no real cart travel time to hang a
// shipment's ETA off of (`acceptTradeOffer` settles instantly — see its own
// doc comment) — but a purely cosmetic cart still needs *some* travel
// window to be visible/testable on the map. 8s real time is long enough for
// a marker + ETA label to actually render and be asserted on in an e2e
// test, short enough not to linger once the (already-settled) trade is long
// done.
const DEMO_CART_TRAVEL_MS = 8000;
// The seeded rival offer's poster (`DEMO_RIVAL_SETTLEMENT_ID`) is never
// registered as a real settlement (see that constant's own comment), so it
// has no hex position to depart a cart from. This fixed offset from the
// accepting settlement gives its cart a plausible-looking origin purely for
// the map animation — same "cosmetic, not a real place" spirit as the
// rival's offer itself.
const DEMO_RIVAL_CART_OFFSET: AxialCoord = { q: 6, r: -4 };

// zip 9: "unexplored hexes are hidden; scouted but not currently-visible
// hexes are greyed out" — three distinct rings, not two. Ownership only ever
// reaches borderRadius, visibleHexes (line-of-sight) reaches one hex further,
// and explored reaches further still so there's an actual ring of greyed-out
// scouted terrain between the clear realm and the hidden unknown, instead of
// unexplored starting immediately at the border.
export const FOG_SCOUT_RING = 3;

// landing-page-defects.md L5/L4 (see the correction in that doc's own
// history — an earlier draft of this fix wrongly removed the radius crop
// entirely; read on for why that was itself a regression):
//
// The pre-founding preview used to cull by a hexDistance disc around the
// suggested plot, which draws whatever land happens to fall inside that
// disc — including a second, unrelated island, if a world seed happened to
// place one within range. The disc itself is *not* the bug: the mockup
// (docs/design/img/but_building_on_map.png) shows a deliberately small crop
// of terrain, maybe 5-6 hexes across, framed beside the hero column — a
// real island can run to dozens of hexes, far too big to read at any usable
// zoom next to the hero copy, so cropping to a small radius around the plot
// is the correct framing choice, not a wrong abstraction to remove. The
// actual bug is narrower: that radius disc doesn't check landmass
// membership, so a *foreign* island's land within the same radius shows up
// too.
//
// The fix is therefore an intersection, not a replacement: a tile is drawn
// only if it is land, is part of `previewCenter`'s own connected landmass
// (`previewIslandTiles`'s flood fill, below), AND is within
// `PREVIEW_ISLAND_RADIUS` hexes of `previewCenter` (`previewCropTiles`,
// further below, is that intersection — it's what `rebuildTerrain`'s
// preview cull and `settlementCameraOrigin`'s L4 camera fit actually use).
export const PREVIEW_ISLAND_RADIUS = 7;
// The flood fill itself mirrors the backend's own island partition
// (`WorldGenerator.FloodFill`, WorldGenerator.cs ~L106) exactly: both
// flood-fill outward from a seed hex through the same six neighbours
// (`HexCoord.Neighbours()` there, `neighbors()` here — same direction-vector
// order), and `worldGenerator.ts`'s terrain sampling is already a bit-exact
// port (see that module's own header comment), so both sides agree on which
// hexes are land in the first place.
//
// `PREVIEW_ISLAND_FLOOD_MAX_RADIUS` is a generous safety backstop, not the
// expected case — deliberately much larger than `PREVIEW_ISLAND_RADIUS`
// itself so the flood fill can correctly answer "is this the same landmass"
// for tiles right at the crop's own edge, rather than being capped exactly
// at the crop radius (which would wrongly call a landmass "foreign" the
// instant it briefly narrows to less than one hex wide inside the crop
// before widening again). It matters less than it used to now that
// `previewCropTiles` caps the *drawn* set to `PREVIEW_ISLAND_RADIUS`
// regardless, but a malformed/pathological seed producing an unbroken
// landmass must still not be allowed to hang `rebuildTerrain` (which calls
// this on every camera rebuild — see the cache below) on an unbounded flood
// fill. Hitting the bound falls back to the pre-L5 hexDistance-disc rule
// (still `PREVIEW_ISLAND_RADIUS`) instead of drawing a silently-truncated
// island.
export const PREVIEW_ISLAND_FLOOD_MAX_RADIUS = 200;

// Demo mode's `placeGiantsForIsland` needs the landfall's *whole* island
// (giant placement rules — size thresholds, spacing — care about the real
// island, not a viewport crop), so this deliberately doesn't reuse
// `PREVIEW_ISLAND_FLOOD_MAX_RADIUS` (tuned tight around the render crop's own
// `PREVIEW_ISLAND_RADIUS`): a larger island than that bound would silently
// come back truncated (a `null` from `floodFillLandmass`, treated as "no
// island" below) rather than getting its due giants. Generous rather than
// unbounded for the same "must not hang on a pathological seed" reason
// `PREVIEW_ISLAND_FLOOD_MAX_RADIUS` itself gives.
const GIANT_ISLAND_FLOOD_MAX_RADIUS = 400;

/**
 * Iterative flood fill (an explicit queue, not recursion — the same "one
 * stack frame per land hex overflows on any island worth playing on" reason
 * `WorldGenerator.FloodFill`'s own doc comment gives) from `start`, walking
 * only tiles `isLand` accepts, through `neighbors()` — matching the
 * backend's adjacency exactly (see `previewIslandTiles`'s own doc comment).
 * Returns null the moment a candidate tile would sit further than
 * `maxRadius` hexes from `start`, so the caller can fall back to a disc rule
 * rather than accepting a landmass silently cut short mid-flood.
 *
 * A pure, exported function (rather than folded directly into
 * `previewIslandTiles`) so it's unit-testable against a synthetic `isLand`
 * predicate — two islands close enough to leak into each other under the
 * old radius rule, or a landmass built specifically to hit `maxRadius` —
 * without needing to find a real world seed that happens to produce the
 * same shape. Same reasoning as HexMapRenderer's own
 * `previewFitZoom`/`worldLayerOrder`: pull the pure logic out where it can
 * be tested directly, rather than only through a mounted renderer.
 */
export function floodFillLandmass(
  start: AxialCoord,
  isLand: (c: AxialCoord) => boolean,
  maxRadius: number,
): AxialCoord[] | null {
  if (!isLand(start)) return [];
  const seen = new Set<string>([coordKey(start)]);
  const tiles: AxialCoord[] = [start];
  // `tiles` doubles as the queue (breadth-first: every tile is appended once and read once
  // via `head`), so a 40k-tile island costs O(n) rather than O(n^2) `Array.shift`s.
  for (let head = 0; head < tiles.length; head++) {
    const c = tiles[head];
    for (const n of neighbors(c)) {
      const k = coordKey(n);
      if (seen.has(k)) continue;
      seen.add(k);
      if (!isLand(n)) continue;
      if (hexDistance(start, n) > maxRadius) return null;
      tiles.push(n);
    }
  }
  return tiles;
}

/**
 * Packs a coord into one integer key for the terrain cache.
 *
 * Bit-packed rather than `q * K + r`, which collides across the sign boundary
 * ((0, -1) and (-1, K - 1) both land on -1), and rather than a string, which
 * is the allocation this cache exists to avoid. The `| 0` also folds the `-0`
 * that odd-q/axial conversion can produce into 0, so a hex cannot end up with
 * two keys.
 *
 * Good for |q|, |r| < 32768 — about 2000 times the radius of any world the
 * generator places islands in, and far past what a player could pan to.
 */
export function terrainKey(q: number, r: number): number {
  return ((((q | 0) + 0x8000) << 16) | (((r | 0) + 0x8000) & 0xffff)) | 0;
}

/** The exact inverse of `terrainKey` — only ever needed by `setWastedRevealed`'s cache-invalidation sweep. */
function decodeTerrainKey(key: number): { q: number; r: number } {
  const u = key >>> 0;
  return { q: ((u >>> 16) & 0xffff) - 0x8000, r: (u & 0xffff) - 0x8000 };
}

/** A camp index entry (`campByHex`) as the `Tile.camp` it puts on its hex: the entry without its coordinate. */
function campTagOf(entry: NonNullable<Tile['camp']> & { q: number; r: number }): NonNullable<Tile['camp']> {
  const { q, r, ...camp } = entry;
  return camp;
}

/** Which settlements share one realm for the chain rule: the same player's settlements on the same island. */
function realmGroupKey(settlement: Settlement): string {
  return `${settlement.ownerId}|${settlement.islandId ?? ''}`;
}

export class WorldModel {
  readonly seed: number;
  /** The world's generation constants (issue #159 part B) — `DEFAULT_GENERATION` in demo mode, since there is no backend to ask. */
  readonly generation: WorldGenerationConstants;
  private tiles = new Map<string, Tile>();
  /**
   * Terrain alone, cached separately from `tiles`.
   *
   * Terrain is the one part of a tile that is pure: it depends only on (q, r)
   * and the world seed, never on anything the game does to a hex afterwards
   * (buildings, ownership and — for a fishing hut — orientation are all
   * mutated on the `Tile` in place, terrain never is). That makes it safe to
   * answer without materialising a `Tile`, which is what most of the map
   * actually wants: the world map draws flat coloured hexes from `terrain`
   * alone, the wave field only asks whether a hex is open water, and the water
   * mask asks nothing else either. Going through `getTile` for those made them
   * pay ~20us a hex for a 1.2us question, on tens of thousands of hexes per
   * rebuild.
   *
   * It also pays for itself inside `getTile`: a tile needs its six neighbours'
   * terrain, and neighbouring tiles share those, so this collapses seven
   * samples per tile to roughly one.
   *
   * Numerically keyed, unlike `tiles`. This is the hottest lookup in the
   * renderer and a `${q},${r}` key would make a string per call, which is the
   * kind of garbage that shows up as frame stutter rather than as time in any
   * one function.
   */
  private terrain = new Map<number, Terrain>();
  /**
   * Whether wasted islands are revealed for this world — false until the
   * world's endboss triggers (see `setWastedRevealed`, called from the
   * world response's `endbossTriggered` in live mode, and from the demo
   * mode's `window.__demoWorld().revealWastedIslands()` debug hook). While
   * false, `terrainOf`/`isLand` treat a wasted hex exactly like the plain
   * sea it always was; flipping it invalidates every cache that could hold
   * a stale sea answer for a now-revealed hex.
   */
  private wastedRevealed = false;
  /** `isWastedLandAt`'s answers while revealed, by `terrainKey` (each one costs two terrain samples); cleared on every reveal flip. */
  private wastedLand = new Map<number, boolean>();
  /**
   * Whether this world has the frozen isles admin flag on (see the
   * backend's `WorldEntity.FrozenIslesEnabled`). A simple field with no
   * terrain effect — frozen isle generation is not implemented yet, so
   * this only tells the renderer whether to load the frozen art pack (see
   * `HexMapRenderer.maybeLoadFrozenPack`).
   */
  private frozenEnabled = false;
  /** How this world's mountains are drawn (`WorldResponse.mountainStyle`): `peak` makes the renderer load the `peak` pack and draw `peakCoverage`. */
  private mountainStyle: MountainStyle = 'singleTile';
  /** Every hex a placed peak piece covers (`peakPieces.ts`), from the peak rule's per-island placements (`addPeakPlacements`). */
  private peakByHex = new Map<string, PeakCoverage>();
  private settlements = new Map<string, Settlement>();
  /** Trade carts in transit — see `CartShipment`'s own doc comment. */
  private cartShipments = new Map<string, CartShipment>();
  private explored = new Set<string>();
  /**
   * The server's fog mask as per-hex lookups (live and demo): ground explored earlier than the current vision discs
   * (a settlement that lost its Longhouse, a reload) is in here and in no disc. Set by the renderer on every mask update.
   */
  private fogCoverage: FogCoverageLookup | null = null;
  private lastTick = performance.now();
  /** Islands known from the backend (live mode only) — id, name, and centre, for world-map labels. */
  private islands: IslandLabel[] = [];
  /** islandFootprint()'s cache — see there for why this needs to exist at all. */
  private islandFootprintCache = new Map<string, AxialCoord[]>();
  /** previewIslandTiles()'s cache, keyed by `previewCenter` — see there for why this needs to exist at all. */
  private previewIslandTilesCache = new Map<string, AxialCoord[]>();
  /** `previewIslandFlood`'s cache — null for a centre whose flood fill hit its bound. */
  private previewIslandFloodCache = new Map<string, AxialCoord[] | null>();
  /** River tiles known from the backend (live mode only), keyed by coordinate — see `setRiverTiles`. */
  private riverTiles = new Map<string, RiverTile>();
  /** The peak plans (`peakPlanAt`) whose placements `peakByHex` already holds, so an island is added once. */
  private peakPlansAdded = new Set<PeakPlan>();
  /** `addPeakPlansOnDemand`: build an island's placements on the first `peakCoverageAt` of one of its mountain hexes. */
  private peakPlansOnDemand = false;
  /** Hexes `peakCoverageAt` already resolved on demand, so a hex no piece covers is looked up once. */
  private peakAsked = new Set<string>();
  /**
   * Bumped whenever the river set changes (`setRiverTiles`, `addRiverTiles`).
   * The renderer records it when it bakes the water mask — whose no-foam field
   * depends on where the river mouths are — and rebakes when it has moved,
   * the same way it does for `isWastedRevealed`.
   */
  riverRevision = 0;
  /**
   * Bumped whenever bog or giant hexes are added or replaced (`addBogTiles`, `setBogTiles`, `tagGiantHex`). The
   * renderer keys its cached bog edge geometry on it (`rebuildBogEdges`): a hex's edges depend on its neighbours.
   */
  overlayRevision = 0;
  /** The island bogland known so far (live mode: every island at once; demo mode: island by island), by coordinate — see `setBogTiles`. */
  private bogByHex = new Map<string, BogTile>();
  /**
   * The terrain the island overlays (bog moss, bog lakes, inland lakes) give a hex that the seed alone cannot, by `terrainKey`.
   * `terrainOf` answers from it before the seed, so a cache sweep (`setWastedRevealed`) re-derives the same answer.
   */
  private overlayTerrain = new Map<number, Terrain>();
  /** The `overlayTerrain` keys of a wasted island's inland lakes (demo mode): plain sea until the wasted islands are revealed. */
  private wastedInlandLakeKeys = new Set<number>();
  /** The inland lakes known so far (live mode: every island at once; demo mode: island by island), by `terrainKey`. */
  private inlandLakeKeys = new Set<number>();
  /** The lake decorations (fish weir, boats) the buildings on the shores ask for, by coordinate — see `lakeProps.ts` and `recomputeLakeProps`. */
  private lakePropByHex = new Map<string, LakeProp>();
  /** Set whenever the bog or a building that can ask for a lake decoration changes; `getTile` recomputes them lazily. */
  private lakePropsDirty = false;
  /** Demo mode's client-only trade offers — see `postTradeOffer` and friends. */
  private demoTradeOffers = new Map<string, DemoTradeOffer>();
  /**
   * Per-settlement coord keys `applyServerSnapshot` last rendered onto a
   * tile, so a building gone from the next snapshot (a cancelled order's
   * level-0 foundation, or a razed building) can be told apart from a hex
   * this settlement simply never reported — see `applyServerSnapshot`.
   */
  private renderedBuildingCoords = new Map<string, Set<string>>();
  /**
   * Every standing Tower per settlement — the frontend's own mirror of the
   * backend's per-settlement `Buildings` list, kept just for the one field
   * (`q`/`r`/`level`) `claimDiscsFor` needs to extend a realm's border by
   * its towers (`Settlement.ClaimDiscsFor`'s satellite discs). Updated from
   * `applyServerSnapshot` (live mode) and `placeBuilding` (demo mode).
   */
  private settlementTowers = new Map<string, { q: number; r: number; level: number; ownerId?: string }[]>();
  /**
   * The standing towers the server delivered per rival settlement (`applyRivalBuildings`). Kept apart from `settlementTowers` on
   * purpose: those feed the chain rule, vision and exploring, none of which a rival's towers take part in for the player. A
   * rival's claim is its Longhouse disc plus the full disc of every tower listed here (`claimDiscsFor`). Towers the server flags `outsideRealm` (cut off) are not listed.
   */
  private rivalTowers = new Map<string, { q: number; r: number; level: number }[]>();
  /**
   * Who holds each hex (`"q,r"` -> settlement id): the one place the map reads ownership of ground from, own and rival alike
   * (`holderOf`). With a server the data is the server's (`applyServerSnapshot`'s `realm[].held`, `applyClaimHolders`); without
   * one (demo, docs example maps) `syncClaim` fills it from the local port of the same rule (`realmClaims.ts`).
   */
  private holders = new Map<string, string>();
  /** Per settlement: the hexes it holds, the reverse of `holders` (`setHeld` keeps the two in line). */
  private heldKeys = new Map<string, Set<string>>();
  /** True once the server delivered holders: from then on nothing is resolved locally. */
  private serverClaims = false;
  /** The settlements the last `claim-holders` answer named, so one it stops naming is cleared. */
  private claimHolderIds = new Set<string>();
  /** Local resolution (no server): the coverage rows the last committed resolve stored, the step counter used as their time. */
  private localCoverage: readonly ClaimCoverage[] = [];
  private localClaimTick = 0;
  private localClaimCache: { signature: string; tick: number; resolution: ClaimResolution } | null = null;
  private localClaimCommitted: string | null = null;
  /**
   * The settlements the chain rule resolves together locally (`realmChain.ts`): one player's settlements on one island, keyed
   * by `realmGroupKey`. Kept up to date by `registerSettlement`, the only place a settlement enters the model. Demo mode (and
   * live settlements without a server realm) read the realm from here.
   */
  private realmGroups = new Map<string, Map<string, Settlement>>();
  /**
   * Live mode: the realm the server resolved (`applyServerSnapshot`'s `realm`), per member settlement id; every member id maps
   * to the same entry object. `signature` detects a changed realm. Takes precedence over `realmGroups` in `realmOf` and
   * `realmMembers`.
   */
  private serverRealms = new Map<string, { ids: string[]; realm: ConnectedRealm; signature: string }>();
  /**
   * The hexes `syncClaim` last gave each settlement (its claim, plus any
   * hex it only kept because a building of its own stands there) — what the
   * release step walks, so a shrinking realm only visits ground it owned
   * before, never the whole (procedural, unbounded) world.
   */
  private claimedKeys = new Map<string, Set<string>>();
  /**
   * The level of each settlement's standing Odin Statue (absent: none) — what
   * Ravens (`ravensRingsFor`, extra fog-vision rings) and Wisdom
   * (`wisdomFactor`, shorter builds) read. Updated alongside `settlementTowers`.
   */
  private settlementOdinLevels = new Map<string, number>();
  /**
   * The highest Odin Statue level among all buildings of the settlement read (a linked realm's oldest member lists every
   * member's): what `wisdomFactor` reads, unchanged by the per-member Ravens above.
   */
  private realmOdinMaxLevels = new Map<string, number>();
  /** Settlements that are beach camps (a `beachcamp` building in the server's list): they see like a level-1 Longhouse. */
  private beachCampIds = new Set<string>();
  /** Rival settlements whose `beachcamp` the server delivered (`applyRivalBuildings`): they claim their own hex only. */
  private rivalBeachCampIds = new Set<string>();

  /** Whether the settlement is a beach camp (it has a `beachcamp` instead of a Longhouse): the one place the client tells. */
  isBeachCamp(settlementId: string): boolean {
    return this.beachCampIds.has(settlementId) || this.rivalBeachCampIds.has(settlementId);
  }
  /**
   * Every hex belonging to a giant's 7-hex footprint, mapped to its `Tile.giant` tag (anchor included) — this model's own
   * `IGiantIndex` (see the backend's `Bjarnoy.Domain.World.GiantIndex`), populated by `placeGiant` (demo mode) and
   * `setGiants` (live mode). It is the source of truth: `getTile` copies the tag onto a `Tile` when it materialises one, so
   * tagging never materialises a tile. That matters: materialising a mountain-island hex of a version-2 world builds the
   * island's whole peak plan, and a live world tags giants on most of its islands at once (`stores/world.ts`'s bootstrap).
   */
  private giantByHex = new Map<string, NonNullable<Tile['giant']>>();
  /**
   * Demo mode: which islands `placeGiantsForIsland` has already run giant
   * placement for, keyed by the island's own lowest-(q, r) tile (`coordKey`)
   * — placement should happen at most once per island per model, the same
   * way a real world's giants are generated once at world creation rather
   * than re-rolled. Live mode never touches this: `setGiants` tags the
   * server's authoritative giants directly.
   */
  private giantPlacedIslands = new Set<string>();
  /**
   * Wildlife camps by hex (see `setCamps`, `campAt`), populated by
   * `placeGiantsForIsland` (demo mode) and `setCamps` (live mode). Kept beside
   * the materialised `Tile.camp` for the same reason `giantByHex` is, and the
   * source of truth like it: `getTile` copies the camp onto a `Tile` when it
   * materialises one, and `findLandfall` and the build rule read it without
   * materialising tiles.
   */
  private campByHex = new Map<string, NonNullable<Tile['camp']> & { q: number; r: number }>();
  /** Utgard wall hexes by hex (see `setUtgardWalls`), kept beside `Tile.utgardWall` so the movement rules read them without materialising tiles. */
  private utgardWallByHex = new Map<string, NonNullable<Tile['utgardWall']>>();

  constructor(seed = 1, generation: WorldGenerationConstants = DEFAULT_GENERATION) {
    this.seed = seed;
    this.generation = generation;
    // One canned open offer so a fresh demo world always has something on
    // the trade board to accept — see the constant's own doc comment.
    this.demoTradeOffers.set('demo-seed-offer', {
      id: 'demo-seed-offer',
      posterSettlementId: DEMO_RIVAL_SETTLEMENT_ID,
      posterName: DEMO_RIVAL_NAME,
      offeredResource: 'wood',
      offeredAmount: 50,
      requestedResource: 'iron',
      requestedAmount: 25,
      guildOnly: false,
      state: 'open',
      postedAt: Date.now(),
    });
  }

  /** Live mode: island names/centres fetched from the backend (see `stores/world.ts`). */
  setIslands(islands: IslandLabel[]) {
    this.islands = islands;
    this.islandFootprintCache.clear();
  }

  listIslands(): IslandLabel[] {
    return this.islands;
  }

  /**
   * Live mode: every fetched island's river tiles, flattened — see
   * `stores/world.ts`. A river can't be derived client-side (its shape
   * depends on the whole island), so this is the renderer's only source for
   * them, unlike terrain/orientation/variant which `worldGenerator.ts`
   * computes on demand.
   */
  setRiverTiles(tiles: RiverTile[]) {
    this.riverTiles = new Map(tiles.map((t) => [coordKey(t), t]));
    this.riverRevision++;
  }

  /**
   * Demo mode's own river generation — adds `tiles` to whatever river tiles
   * this model already knows about, rather than replacing them the way
   * `setRiverTiles` (live mode, one fetch that carries every island at once)
   * does. Demo mode instead discovers islands one at a time as the player
   * lands or reveals a wasted landmass (see `placeGiantsForIsland`), so each
   * island's rivers must be merged in as they're generated rather than
   * clobbering the ones already placed for earlier islands.
   */
  private addRiverTiles(tiles: RiverTile[]) {
    for (const tile of tiles) {
      this.riverTiles.set(coordKey(tile), tile);
    }
    this.riverRevision++;
  }

  getRiverTile(q: number, r: number): RiverTile | undefined {
    return this.riverTiles.get(coordKey({ q, r }));
  }

  /**
   * Live mode: every fetched island's bogland (moss, lake water, shores, creeks — see `bogGenerator.ts`), replacing what was
   * known. Bog is terrain the seed alone cannot give (it is placed per island with its river through it), so a bog hex
   * reads as terrain `bog` (`lake` for the water) from here on: `terrainOf`, the materialised tiles and everything built on
   * them (pathing, buildability, art) follow this overlay.
   */
  setBogTiles(tiles: BogTile[]) {
    for (const tile of this.bogByHex.values()) {
      this.overlayTerrain.delete(terrainKey(tile.q, tile.r));
      this.terrain.delete(terrainKey(tile.q, tile.r));
    }
    for (const tile of this.bogByHex.values()) this.tiles.delete(coordKey(tile));
    this.bogByHex = new Map();
    this.overlayRevision++;
    this.addBogTiles(tiles);
    this.lakePropsDirty = true;
  }

  /**
   * Demo mode's own bog generation — adds `tiles` to what this model knows instead of replacing it (islands are
   * discovered one at a time, see `placeGiantsForIsland`). Updates the pure terrain cache and any tile already
   * materialised, so a hex a river or a preview already looked at does not keep its seed terrain.
   */
  private addBogTiles(tiles: BogTile[]) {
    if (tiles.length === 0) return;
    this.overlayRevision++;
    const world = { seed: this.seed, generation: this.generation };
    for (const bog of tiles) {
      const key = coordKey(bog);
      this.bogByHex.set(key, bog);
      const terrain: Terrain = bog.kind === 'lake' ? 'lake' : 'bog';
      this.overlayTerrain.set(terrainKey(bog.q, bog.r), terrain);
      this.terrain.set(terrainKey(bog.q, bog.r), terrain);
      const existing = this.tiles.get(key);
      if (existing) this.decorateBogTile(existing, bog, world);
    }
    this.islandFootprintCache.clear();
    this.previewIslandTilesCache.clear();
    this.previewIslandFloodCache.clear();
    this.lakePropsDirty = true;
  }

  /**
   * Live mode: every fetched island's inland lakes (water an island encloses that the bog did not fill, see
   * `IslandResponse.inlandLakeTiles`), replacing what was known. An inland lake reads as terrain `inlandlake` from here on:
   * not land, not sea, but drawn like the sea (`drawsAsSea`).
   */
  setInlandLakeTiles(coords: AxialCoord[]) {
    for (const key of this.inlandLakeKeys) {
      this.overlayTerrain.delete(key);
      this.terrain.delete(key);
      const { q, r } = decodeTerrainKey(key);
      this.tiles.delete(coordKey({ q, r }));
    }
    this.inlandLakeKeys = new Set();
    this.wastedInlandLakeKeys = new Set();
    this.overlayRevision++;
    this.addInlandLakeTiles(coords);
  }

  /**
   * Adds `coords` as inland lakes to what this model knows (demo mode generates island by island, see `placeGiantsForIsland`).
   * A wasted island's lakes only count once the wasted islands are revealed, like the rest of the wasted terrain.
   * Updates the pure terrain cache and any tile already materialised (its coastal-water flag, orientation and variant stay valid:
   * an inland lake borders land exactly where the sea there would).
   */
  private addInlandLakeTiles(coords: AxialCoord[], wasted = false) {
    if (coords.length === 0) return;
    this.overlayRevision++;
    for (const c of coords) {
      const key = terrainKey(c.q, c.r);
      this.inlandLakeKeys.add(key);
      this.overlayTerrain.set(key, 'inlandlake');
      if (wasted) this.wastedInlandLakeKeys.add(key);
      if (wasted && !this.wastedRevealed) continue;
      this.terrain.set(key, 'inlandlake');
      const existing = this.tiles.get(coordKey(c));
      if (existing) existing.terrain = 'inlandlake';
    }
    this.islandFootprintCache.clear();
    this.previewIslandTilesCache.clear();
    this.previewIslandFloodCache.clear();
  }

  /**
   * Recomputes the lake decorations (`lakeProps.ts`) from the bog and the buildings standing on it: a lake Fishing Hut (on an
   * inlet, shore or half shore) may bring a fish weir and a fishing boat, a bog-ore works an ore boat. Sets `Tile.lakeProp` on the hexes that
   * carry one and clears it where one went away; pure in (seed, bog, buildings), so every client draws the same lake.
   */
  private recomputeLakeProps() {
    this.lakePropsDirty = false;
    const openLake: AxialCoord[] = [];
    for (const bog of this.bogByHex.values()) if (bog.kind === 'lake') openLake.push({ q: bog.q, r: bog.r });

    const buildings: LakePropBuilding[] = [];
    if (openLake.length > 0) {
      for (const tile of this.tiles.values()) {
        if (tile.buildingType === 'bogoreworks' || isLakeFishingHut(tile)) {
          buildings.push({ q: tile.q, r: tile.r, type: isLakeFishingHut(tile) ? 'fishinghut' : 'bogoreworks' });
        }
      }
    }

    const placed = placeLakeProps(this.seed, openLake, buildings);
    for (const key of this.lakePropByHex.keys()) {
      if (!placed.has(key)) {
        const tile = this.tiles.get(key);
        if (tile) tile.lakeProp = undefined;
      }
    }
    this.lakePropByHex = placed;
    for (const [key, prop] of placed) {
      const { q, r } = parseKey(key);
      this.getTile(q, r).lakeProp = prop;
    }
  }

  /** The decoration standing on the open-lake hex `(q, r)`, if a building on the shore asked for one. */
  lakePropAt(q: number, r: number): LakeProp | undefined {
    if (this.lakePropsDirty) this.recomputeLakeProps();
    return this.lakePropByHex.get(coordKey({ q, r }));
  }

  /** Makes a materialised tile read as the bog hex `bog` says it is (terrain, art rotation and variant, no longer coastal water). */
  private decorateBogTile(tile: Tile, bog: BogTile, world: WorldSeed) {
    const terrain: Terrain = bog.kind === 'lake' ? 'lake' : 'bog';
    tile.terrain = terrain;
    delete tile.forestKind;
    tile.bog = bog;
    tile.isCoastalWater = false;
    tile.orientation = defaultOrientation(tile.q, tile.r, world);
    tile.variant = variantForTerrain(tile.q, tile.r, world, terrain);
  }

  /** Every bog hex known so far (all islands the model has been given or has generated), for debug hooks and screenshot scripts. */
  listBogTiles(): BogTile[] {
    return [...this.bogByHex.values()];
  }

  /** The bog hex on `(q, r)`, if the island there has one. */
  getBogTile(q: number, r: number): BogTile | undefined {
    return this.bogByHex.get(coordKey({ q, r }));
  }

  /**
   * `coord`'s giant anchor, or `null` if it isn't part of any giant's 7-hex
   * footprint — this model's `IGiantIndex`-equivalent lookup (see
   * `giantByHex`), the `giantAt` callback `claimsWithGiants` (the
   * territory rule, `territory.ts`) needs. Public: `TrainingModal.vue`'s
   * coastal check needs the same giant-aware territory answer
   * `hasShorelineInTerritory` does.
   */
  giantAnchorAt(coord: AxialCoord): AxialCoord | null {
    return this.giantByHex.get(coordKey(coord))?.anchor ?? null;
  }

  /**
   * Whether `coord` sits within `StartPositionExclusionRadius + 1` hexes of
   * any placed giant's anchor — the same exclusion
   * `WorldGenerator.FindStartPositions` (backend) enforces, mirrored here so
   * `findLandfall` can steer a demo-mode landfall clear of a giant's
   * footprint the same way a real world's start positions already are. Scans
   * the *distinct* anchors in `giantByHex` (deduping its 7-hex-per-
   * giant fan-out) rather than every covered hex, since the exclusion is
   * always measured from the anchor.
   */
  private isNearAnyGiantAnchor(coord: AxialCoord): boolean {
    const seen = new Set<string>();
    for (const { anchor } of this.giantByHex.values()) {
      const key = coordKey(anchor);
      if (seen.has(key)) continue;
      seen.add(key);
      if (hexDistance(coord, anchor) < StartPositionExclusionRadius + 1) return true;
    }
    return false;
  }

  /** The wildlife camp standing on `coord`, or `undefined`. A hex of a 7-hex camp (Naglfar) resolves to that camp. */
  campAt(coord: AxialCoord) {
    return this.campByHex.get(coordKey(this.campAnchorAt(coord) ?? coord));
  }

  /** The anchor of the 7-hex camp (`campFootprint`) covering `coord`, or `null` when none does. The anchor hex itself returns itself. */
  campAnchorAt(coord: AxialCoord): AxialCoord | null {
    const anchor = this.giantByHex.get(coordKey(coord))?.anchor;
    if (!anchor) return null;
    const camp = this.campByHex.get(coordKey(anchor));
    return camp && campGiantFamily(camp.family) ? anchor : null;
  }

  /** The tile that holds the camp `tile` belongs to: the anchor's tile for a hex of a 7-hex camp, else `tile` itself. */
  campTileOf(tile: Tile): Tile {
    const anchor = this.campAnchorAt(tile);
    return anchor ? this.getTile(anchor.q, anchor.r) : tile;
  }

  /** The art level of the giant on `tile` (`giantTiles.ts`): 0 for a plain giant, the camp's crewed/beaten level for a 7-hex camp. */
  giantArtLevelAt(tile: Tile): number {
    const camp = this.campAt(tile);
    return camp && campGiantFamily(camp.family) ? giantCampLevel(camp) : 0;
  }

  /**
   * Whether `coord` is within `GuardRange + StartPositionMargin` of a strong
   * camp — the same exclusion `WorldGenerator.FindStartPositions` (backend)
   * enforces, so `findLandfall` steers a demo-mode landfall clear of one. Weak
   * camps do not matter.
   */
  private isNearAnyStrongCamp(coord: AxialCoord): boolean {
    for (const camp of this.campByHex.values()) {
      if (camp.strong && camp.guardRange > 0 && hexDistance(coord, camp) <= camp.guardRange + StartPositionMargin) return true;
    }
    return false;
  }

  /**
   * Issue #16 "map island names": the renderer needs to draw each island's
   * label *below* its tiles, but islands are procedurally generated at
   * varying sizes (worldGenerator's ISLAND_MIN/MAX_RADIUS, ~2.4-5.6 hexes)
   * with no stored radius anywhere — a fixed offset either overlaps a big
   * island's tiles or floats absurdly far below a small one. This flood-
   * fills the actual connected land tiles from the island's centre so the
   * renderer can measure the real bottom edge instead of guessing.
   *
   * Cached per island id (cleared in `setIslands`): islands don't move or
   * resize once fetched, and `rebuildMarkers` runs every render tick, so
   * flood-filling from scratch every frame would be real, avoidable work —
   * not something to hide behind a "we're in a test" branch, just something
   * that only ever needs computing once. `MAX_FOOTPRINT_TILES` is a hard
   * backstop against runaway growth (e.g. two islands generated close
   * enough to touch), not the expected case.
   */
  islandFootprint(island: IslandLabel): AxialCoord[] {
    const cached = this.islandFootprintCache.get(island.id);
    if (cached) return cached;
    // A hard backstop against runaway growth, sized for the largest islands (a C-class island is
    // 15k-40k tiles): the label has to clear the island's real bottom edge, so a cap that cut the
    // flood short would put the name inside the island. Only explored islands are ever measured
    // (the renderer skips fogged labels), and the result is cached.
    const MAX_FOOTPRINT_TILES = 100_000;
    const start = { q: island.q, r: island.r };
    const tiles: AxialCoord[] = [];
    if (this.isLandOrLake(start.q, start.r)) {
      const seen = new Set<string>([coordKey(start)]);
      tiles.push(start);
      // `tiles` doubles as the breadth-first queue (read via `head`): O(n), no Array.shift.
      for (let head = 0; head < tiles.length && tiles.length < MAX_FOOTPRINT_TILES; head++) {
        for (const n of neighbors(tiles[head])) {
          const k = coordKey(n);
          if (seen.has(k)) continue;
          seen.add(k);
          if (this.isLandOrLake(n.q, n.r)) tiles.push(n);
        }
      }
    }
    this.islandFootprintCache.set(island.id, tiles);
    return tiles;
  }

  /**
   * `previewCenter`'s whole connected landmass — the *membership* half of
   * `previewCropTiles`'s intersection (see that method and the module-level
   * comment on `PREVIEW_ISLAND_RADIUS` above for why membership alone isn't
   * the crop). Every call for a given coordinate is the same pure answer
   * (terrain never changes after generation), so results are cached by
   * coordinate key: `previewCropTiles` (and so `rebuildTerrain`/
   * `settlementCameraOrigin`) calls this on every camera rebuild (pan/zoom/
   * resize), not just once when the preview first mounts, and
   * flood-filling from scratch every frame would be real, avoidable work —
   * the same reasoning `islandFootprint` above already applies to the
   * world-map island-label case.
   */
  previewIslandTiles(center: AxialCoord): AxialCoord[] {
    const key = coordKey(center);
    const cached = this.previewIslandTilesCache.get(key);
    if (cached) return cached;

    const tiles = this.previewIslandFlood(center) ?? this.previewIslandFallback(center, PREVIEW_ISLAND_RADIUS);
    this.previewIslandTilesCache.set(key, tiles);
    return tiles;
  }

  /** The flood fill behind `previewIslandTiles`, or null when it hit `PREVIEW_ISLAND_FLOOD_MAX_RADIUS`; cached per centre, the null included. */
  private previewIslandFlood(center: AxialCoord): AxialCoord[] | null {
    const key = coordKey(center);
    if (this.previewIslandFloodCache.has(key)) return this.previewIslandFloodCache.get(key)!;
    const tiles = floodFillLandmass(center, (c) => this.isLandOrLake(c.q, c.r), PREVIEW_ISLAND_FLOOD_MAX_RADIUS);
    this.previewIslandFloodCache.set(key, tiles);
    return tiles;
  }

  /** The pre-L5 rule (land within `radius`, no membership check), kept only as the safety-bound fallback (see `previewIslandTiles`). */
  private previewIslandFallback(center: AxialCoord, radius: number): AxialCoord[] {
    return hexesInRadius(center, radius).filter((c) => this.isLandOrLake(c.q, c.r));
  }

  /**
   * The landing page's pre-founding preview crop — the tiles
   * `HexMapRenderer.rebuildTerrain`'s preview branch actually draws and
   * `settlementCameraOrigin`'s locked camera (L4) actually fits/centres on,
   * so the two always measure the same set (their own "must land together"
   * note — landing-page-defects.md L4/L5).
   *
   * This is deliberately an *intersection*, not `previewIslandTiles` alone:
   * `PREVIEW_ISLAND_RADIUS` is a real framing choice (the mockup,
   * docs/design/img/but_building_on_map.png, shows a small ~5-6 hex plot of
   * terrain beside the hero column, not a whole island — an island can run
   * to dozens of hexes, far too big to read at any usable zoom there), so
   * it stays even though `previewIslandTiles` alone would already exclude a
   * foreign landmass. Dropping the radius and drawing the *whole* island
   * (an earlier draft of this fix's mistake) regresses the framing this
   * crop was already getting right: too large to fit beside the hero at a
   * readable zoom, spilling under both the hero copy and the onboarding
   * tray. Radius-only (the pre-L5 rule) has the opposite problem: it
   * doesn't check membership, so a foreign island within the same radius
   * shows up too. Only the intersection gets both right.
   */
  previewCropTiles(center: AxialCoord, radius = PREVIEW_ISLAND_RADIUS): AxialCoord[] {
    // The cached flood fill is radius-independent (membership only, bounded by PREVIEW_ISLAND_FLOOD_MAX_RADIUS), so a wider crop never sees a truncated set.
    // When the flood fill hit its bound (an island reaching more than PREVIEW_ISLAND_FLOOD_MAX_RADIUS from `center`), the
    // fallback disc must be this crop's own radius: `previewIslandTiles`' fallback is the landing radius, which would shrink a
    // wider crop (the showcase frame's SHOWCASE_RENDER_RADIUS) to the landing page's few hexes.
    const flood = this.previewIslandFlood(center);
    if (!flood) return this.previewIslandFallback(center, radius);
    return flood.filter((c) => hexDistance(center, c) <= radius);
  }

  /**
   * This hex's terrain, without building (or caching) the whole `Tile` —
   * see the `terrain` field for why that distinction is worth having.
   */
  terrainOf = (q: number, r: number): Terrain => {
    const k = terrainKey(q, r);
    let terrain = this.terrain.get(k);
    if (terrain === undefined) {
      terrain = this.groundTerrainOf(q, r);
      // A giant flattens the forest it covers (`flattenUnderGiant`).
      if (terrain === 'forest' && this.giantByHex.has(coordKey({ q, r }))) terrain = 'grass';
      this.terrain.set(k, terrain);
    }
    return terrain;
  };

  /** This hex's terrain from the seed and the island overlays, before a giant flattens it; not cached. */
  private groundTerrainOf(q: number, r: number): Terrain {
    const k = terrainKey(q, r);
    const overlay = this.overlayTerrain.get(k);
    let terrain =
      overlay !== undefined && (this.wastedRevealed || !this.wastedInlandLakeKeys.has(k))
        ? overlay
        : terrainAt(q, r, { seed: this.seed, generation: this.generation });
    if (terrain === 'sea' && this.wastedRevealed) {
      const wasted = wastedTerrainAt(q, r, { seed: this.seed, generation: this.generation });
      if (wasted !== 'sea') terrain = wasted;
    }
    return terrain;
  }

  /**
   * Whether `(q, r)` is a hex a wasted-island reveal materialises — i.e. it
   * is sea to the plain green terrain layer but land once the wasted layer
   * is consulted. Only meaningful (and only ever true) once
   * `wastedRevealed` is set; before that, every hex is answered purely from
   * the green layer, matching every existing caller's assumption.
   *
   * Public so a terrain-only caller — the water-mask bake's
   * `isWastedLand` (see `TerrainLookup` in `water/waterMask.ts`) — can
   * ask this without materialising a `Tile` per water texel, the same
   * reason `hasProp` exists there instead of `getTile`.
   */
  isWastedLandAt(q: number, r: number): boolean {
    if (!this.wastedRevealed) return false;
    const k = terrainKey(q, r);
    let wasted = this.wastedLand.get(k);
    if (wasted === undefined) {
      const world = { seed: this.seed, generation: this.generation };
      wasted = terrainAt(q, r, world) === 'sea' && wastedTerrainAt(q, r, world) !== 'sea';
      this.wastedLand.set(k, wasted);
    }
    return wasted;
  }

  /**
   * Reveals (or hides again) this world's wasted islands — see
   * `wastedRevealed`'s own doc comment. Invalidates only the cache entries
   * whose answer can actually change: a hex the *green* layer alone (plain
   * `terrainAt`, ignoring any reveal state) calls sea might materialise as
   * wasted land — or, once already revealed, revert to plain sea when
   * hidden again — so those are dropped and re-derived on next access.
   * Checked against the pure green sample rather than the cached value
   * itself, since the cached value's own meaning flips with the reveal
   * state (a hex cached as `'forest'` while revealed is exactly the kind of
   * entry that must still be invalidated on hide, even though it isn't
   * cached as `'sea'` any more). Green land never changes on reveal either
   * way, so every other cached `Tile` — buildings, ownership, `tile.giant`
   * tags, the Forest→Grass flattening `tagGiantHex` wrote into `terrain` —
   * is left exactly as it was; wiping the whole cache here previously
   * discarded all of that (a real bug: the giant index kept a giant's
   * covered hexes, but the wiped `tiles`/`terrain` caches forgot them, so
   * the two disagreed on rebuild). The renderer itself still needs an
   * explicit `forceRebuild()` from the caller (mirrors how every other "the
   * underlying map just changed under the renderer" mutation here —
   * reseeding, placing a giant — leaves that to its own caller rather than
   * reaching into HexMapRenderer from this model).
   */
  setWastedRevealed(revealed: boolean) {
    if (this.wastedRevealed === revealed) return;
    this.wastedRevealed = revealed;
    this.wastedLand.clear();
    const world = { seed: this.seed, generation: this.generation };
    const isGreenSea = (q: number, r: number) => terrainAt(q, r, world) === 'sea';
    for (const key of this.terrain.keys()) {
      const { q, r } = decodeTerrainKey(key);
      if (isGreenSea(q, r)) this.terrain.delete(key);
    }
    for (const [key, tile] of this.tiles) {
      if (isGreenSea(tile.q, tile.r)) this.tiles.delete(key);
    }
    this.islandFootprintCache.clear();
    this.previewIslandTilesCache.clear();
    this.previewIslandFloodCache.clear();
  }

  isWastedRevealed(): boolean {
    return this.wastedRevealed;
  }

  /** Sets whether this world has the frozen isles flag on — see `frozenEnabled`'s doc comment. */
  setFrozenEnabled(enabled: boolean) {
    this.frozenEnabled = enabled;
  }

  isFrozenEnabled(): boolean {
    return this.frozenEnabled;
  }

  /** Sets how this world's mountains are drawn — see `mountainStyle`'s doc comment. */
  setMountainStyle(style: MountainStyle) {
    this.mountainStyle = style;
  }

  getMountainStyle(): MountainStyle {
    return this.mountainStyle;
  }

  /** Adds one island's peak piece placements (the peak rule's output); a hex already covered keeps its piece. */
  addPeakPlacements(placements: readonly PeakPlacement[]) {
    for (const [key, coverage] of peakCoverage(placements)) {
      if (!this.peakByHex.has(key)) this.peakByHex.set(key, coverage);
    }
  }

  /**
   * Adds the placements of the green island holding `near` (demo mode after its rivers are generated, live mode once the
   * server's rivers are in): the island's peak plan (`peakPlanAt`; nothing on a version-1 world) turned into pieces with
   * the rivers this model knows. Once per island.
   */
  addPeakPlanAt(near: AxialCoord) {
    const plan = peakPlanAt(near.q, near.r, { seed: this.seed, generation: this.generation });
    if (!plan || this.peakPlansAdded.has(plan)) return;
    this.peakPlansAdded.add(plan);
    this.addPeakPlacements(peakPlacementsFor(plan, (q, r) => this.riverTiles.get(coordKey({ q, r }))));
  }

  /**
   * Live mode and the admin preview: every island's rivers are in, so an island's placements can be built the first time
   * the renderer asks for one of its hexes (`peakCoverageAt`) instead of for every island up front — a plan costs up to
   * half a second on a big island, and most islands are never looked at.
   */
  addPeakPlansOnDemand() {
    this.peakPlansOnDemand = true;
  }

  /** The peak piece covering `coord` and the hex's place in it, or `undefined` for a hex no piece covers. */
  peakCoverageAt(coord: AxialCoord): PeakCoverage | undefined {
    const key = coordKey(coord);
    const hit = this.peakByHex.get(key);
    if (hit || !this.peakPlansOnDemand || this.peakAsked.has(key)) return hit;
    this.peakAsked.add(key);
    if (this.getTile(coord.q, coord.r).terrain !== 'mountain') return undefined;
    this.addPeakPlanAt(coord);
    return this.peakByHex.get(key);
  }

  /**
   * Demo mode's `window.__demoWorld().revealWastedIslands()` debug hook
   * (see main.ts): reveals this world's wasted islands and, for each
   * wasted landmass found by flood-fill within `searchRadius` of `near`
   * (typically the player's own settlement/view — demo mode has no world-
   * wide island list to consult), runs the same wasted-mode giant
   * placement live worlds get from `WorldGenerator` — which, per
   * `placeGiantsForIsland`'s own doc comment, also traces that island's
   * lava streams (`allowConfluence: false`) the same way a live wasted
   * island's rivers do. Idempotent per island the same way
   * `placeGiantsForIsland` already is; returns each discovered landmass's
   * first-visited hex, purely so a caller (or test) can see what was found.
   */
  revealWastedIslands(worldSeed: number, near: AxialCoord = { q: 0, r: 0 }, searchRadius = 90): AxialCoord[] {
    this.setWastedRevealed(true);

    const visited = new Set<string>();
    const discovered: AxialCoord[] = [];
    for (const coord of hexesInRadius(near, searchRadius)) {
      const key = coordKey(coord);
      if (visited.has(key) || !this.isWastedLandAt(coord.q, coord.r)) continue;

      const islandTiles = floodFillLandmass(coord, (c) => this.isLand(c.q, c.r), GIANT_ISLAND_FLOOD_MAX_RADIUS) ?? [coord];
      for (const tile of islandTiles) visited.add(coordKey(tile));

      this.placeGiantsForIsland(coord, worldSeed, true);
      discovered.push(coord);
    }
    return discovered;
  }

  getTile(q: number, r: number): Tile {
    if (this.lakePropsDirty) this.recomputeLakeProps();
    const k = coordKey({ q, r });
    let tile = this.tiles.get(k);
    if (!tile) {
      const giant = this.giantByHex.get(k);
      // A giant's hex is generated from its ground terrain (forest stays forest, with its forest variant) and flattened
      // after, the same result as tagging an already materialised tile.
      const sample = giant ? (sq: number, sr: number) => (sq === q && sr === r ? this.groundTerrainOf(q, r) : this.terrainOf(sq, sr)) : this.terrainOf;
      tile = generateTile(q, r, { seed: this.seed, generation: this.generation }, sample);
      const bog = this.bogByHex.get(k);
      if (bog) tile.bog = bog;
      const lakeProp = this.lakePropByHex.get(k);
      if (lakeProp) tile.lakeProp = lakeProp;
      if (this.wastedRevealed) {
        if (this.isWastedLandAt(q, r)) {
          tile.wasted = true;
          delete tile.forestKind; // wasted forest stays deadforest
          tile.variant = wastedVariantAt(q, r, { seed: this.seed, generation: this.generation }, tile.terrain);
        } else if (drawsAsSea(tile.terrain) && tile.isCoastalWater) {
          // Coastal water bordering wasted land also renders as wasted
          // (blacksandcoast) — see textures.ts's wasted family mapping.
          const bordersWasted = neighbors({ q, r }).some((n) => this.isWastedLandAt(n.q, n.r));
          if (bordersWasted) tile.wasted = true;
        }
      }
      if (giant) this.flattenUnderGiant(tile, giant);
      const camp = this.campByHex.get(k);
      if (camp) tile.camp = campTagOf(camp);
      this.tiles.set(k, tile);
    }
    return tile;
  }

  /** Inclusive axial rectangle, used by the renderer's viewport cull. */
  getTilesInRect(qMin: number, qMax: number, rMin: number, rMax: number): Tile[] {
    const out: Tile[] = [];
    for (let q = qMin; q <= qMax; q++) {
      for (let r = rMin; r <= rMax; r++) {
        out.push(this.getTile(q, r));
      }
    }
    return out;
  }

  /**
   * The direction toward this coord's sea-facing neighbour, for a river
   * `Mouth` tile's rendering (see `mouthOrientationOf` in `types.ts`) — a
   * `RiverTile` carries no terrain of its own (a `Mouth`'s `outDirection`
   * is always null; there's nowhere else in the walk for it to point), and
   * generation only guarantees *a* sea neighbour exists, not which one or
   * at what angle from the inflow. Returns the first sea neighbour found,
   * in `TILE_ORIENTATIONS` order — arbitrary among ties, but a `Mouth` only
   * ever needs one.
   */
  seaFacingDirectionOf(coord: AxialCoord, inDirection?: TileOrientation): TileOrientation | null {
    const dirs = neighbors(coord);
    const isSea = dirs.map((d) => drawsAsSea(this.getTile(d.q, d.r).terrain));
    // With the river's inflow known, prefer the sea straight ahead (the only angle the delta and
    // the widening mouth draw), then a bend, then the hairpin - see `mouthSeaDirection`.
    if (inDirection) return mouthSeaDirection(inDirection, isSea);
    const first = isSea.indexOf(true);
    return first < 0 ? null : TILE_ORIENTATIONS[first]!;
  }

  /**
   * Which of the two spring-capable mountain shapes a river `Spring` tile at
   * `coord` should render as — mirrors the backend's
   * `TerrainSampler.SpringMountainShapeAt` exactly (same seed offset, same
   * threshold; see `worldGenerator.ts`'s own `springMountainShapeAt`), so a
   * live-mode spring and the demo world's own client-side generation pick
   * the same shape for the same coordinate/seed. Pure and independent of
   * whether `coord` actually is a spring — the caller (river rendering)
   * already knows that from its own `RiverTile` lookup.
   */
  springShapeAt(coord: AxialCoord): 'corrie' | 'saddleback' {
    const shape = springMountainShapeAt(coord.q, coord.r, { seed: this.seed, generation: this.generation });
    return shape === 2 ? 'saddleback' : 'corrie';
  }

  /**
   * Which crop the island centred on `centre` grows — mirrors the backend's
   * `TerrainSampler.SoilAt` (via `soilAt`'s own doc comment). Farm is
   * only buildable on Wheat soil, PumpkinFarm only on Pumpkin soil (see
   * `Settlement.PlanBuild`'s islandSoil parameter on the backend).
   */
  soilAtIslandCentre(centre: AxialCoord): IslandSoil {
    return soilAt(centre.q, centre.r, { seed: this.seed, generation: this.generation });
  }

  /**
   * Which river-art variant a `straight`/`bend`/`bend60` river hex at
   * `coord` renders as — mirrors the backend's
   * `TerrainSampler.RiverVariantAt` exactly (via `worldGenerator.ts`'s own
   * `riverVariantAt`), so a live-mode river tile and the demo world's own
   * client-side generation pick the same variant for the same coordinate/
   * seed/shape. Pure, like `springShapeAt`/`soilAtIslandCentre` — the
   * caller (river rendering, `placeBuilding`) already knows `shape` from
   * its own `RiverTile` lookup.
   */
  riverVariantAt(coord: AxialCoord, shape: RiverTileShape): RiverVariant {
    return riverVariantAt(coord.q, coord.r, { seed: this.seed, generation: this.generation }, shape);
  }

  /** The river tile on `coord` as the placement rules read it (shape, art variant, width), or `undefined` with no river there. */
  riverSiteAt(coord: AxialCoord): RiverSite | undefined {
    const river = this.getRiverTile(coord.q, coord.r);
    return river ? { shape: river.shape, variant: this.riverVariantAt(coord, river.shape), width: river.width } : undefined;
  }

  /**
   * Which crop `settlementId`'s own island grows, resolved from its stored
   * `islandId` against `listIslands()` — or `undefined` if either is
   * unknown (a demo settlement founded with no island id; see
   * `soilAllowsBuilding`'s own doc comment for how callers treat that).
   */
  soilForSettlement(settlementId: string): IslandSoil | undefined {
    const islandId = this.settlements.get(settlementId)?.islandId;
    const island = islandId ? this.islands.find((i) => i.id === islandId) : undefined;
    return island ? this.soilAtIslandCentre({ q: island.q, r: island.r }) : undefined;
  }

  /**
   * A cheap signature of everything the fog mask is baked from.
   *
   * Demo mode has no backend to fetch a mask from, so it bakes one locally on
   * the same four-second cadence live mode polls on — about 30ms of main
   * thread each time, whether or not anything changed, which is one dropped
   * frame every four seconds with the camera sitting still. Comparing this
   * against the last baked value skips the bake when the fog cannot have
   * moved, which is almost always: fog changes when territory is claimed or a
   * settlement's vision grows, not on a timer.
   *
   * A signature over the inputs rather than a version counter bumped at each
   * mutation site, deliberately. The bake reads the explored set and every
   * settlement's vision discs (`demoFogMask`), and those are reachable from
   * claiming, founding, levelling, and placing, upgrading or razing a tower —
   * six call sites today and however many tomorrow. A counter has to be bumped
   * at all of them and silently goes stale the first time one is missed, where
   * this cannot: it is derived from the same state the bake reads.
   *
   * O(settlements + towers) — a handful of numbers, against the ~30k texels it
   * saves baking.
   */
  fogSignature(): string {
    // Nothing ever leaves `explored`, so its size alone tracks its contents.
    let signature = `${this.explored.size}`;
    for (const s of this.settlements.values()) {
      signature += `|${s.id}:${s.level}:${s.q},${s.r}`;
      for (const t of this.settlementTowers.get(s.id) ?? []) signature += `;${t.q},${t.r},${t.level}`;
      signature += `;odin${this.settlementOdinLevels.get(s.id) ?? 0}`;
      if (this.isBeachCamp(s.id)) signature += ';camp';
    }
    return signature;
  }

  /**
   * Packed keys (`terrainKey`) of every river-mouth hex, for the water-mask
   * bake: the worker cannot derive rivers from the seed, so the few of them cross as a list, and the sea's
   * shoreline foam is suppressed around each.
   */
  riverMouthHexKeys(): number[] {
    const keys: number[] = [];
    for (const tile of this.riverTiles.values()) {
      if (tile.shape === 'mouth') keys.push(terrainKey(tile.q, tile.r));
    }
    return keys;
  }

  /**
   * The bog hexes (lake or bog) on hexes the seed alone calls sea: an enclosed sea pocket the bog turned into a lake
   * (`bogGenerator.findPockets`). The water mask calls them land (`isLandOrLake`), but the bake worker only knows the
   * seed, so they travel to it as a list like `riverMouthHexKeys`. Packed with `terrainKey`.
   */
  seaBogHexKeys(): number[] {
    if (this.seaBogHexKeysCache?.revision === this.overlayRevision) return this.seaBogHexKeysCache.keys;
    const world = { seed: this.seed, generation: this.generation };
    const keys: number[] = [];
    for (const bog of this.bogByHex.values()) {
      if (terrainAt(bog.q, bog.r, world) === 'sea') keys.push(terrainKey(bog.q, bog.r));
    }
    this.seaBogHexKeysCache = { revision: this.overlayRevision, keys };
    return keys;
  }
  private seaBogHexKeysCache: { revision: number; keys: number[] } | null = null;

  /**
   * Moves whenever an input of the water mask that the seed can't give changes: the river mouths (no-foam field) and the
   * bog overlay (`seaBogHexKeys`). Both revisions only grow, so their sum moves whenever either does.
   */
  get waterMaskRevision(): number {
    return this.riverRevision + this.overlayRevision;
  }

  /** The open sea only: not land, and not water an island encloses (a bog lake, an inland lake). */
  isSea(q: number, r: number): boolean {
    return this.terrainOf(q, r) === 'sea';
  }

  /**
   * Everything an island's picture is made of: land and the bog lakes among it (not the sea).
   * Also what the water mask calls land: a bog lake is drawn by its own art, never by the sea's
   * water shader, so the shader (foam included) must stop at the sea's coast. An inland lake is water here
   * (not in this set): it is drawn like the sea, shader and foam included.
   */
  isLandOrLake(q: number, r: number): boolean {
    return this.isLand(q, r) || this.terrainOf(q, r) === 'lake';
  }

  /** What a realm's claim discs can cover (`claimGround.ts`, the backend's `IClaimGround`): land, lakes and the sea hexes next to land. */
  private isClaimable(c: AxialCoord): boolean {
    return isClaimableGround(
      c,
      (q, r) => this.isLand(q, r),
      (q, r) => this.isSea(q, r),
    );
  }

  /** Land: everything that is neither the sea, a bog lake nor an inland lake (a lake is water, but not the sea). */
  isLand(q: number, r: number): boolean {
    const terrain = this.terrainOf(q, r);
    return terrain !== 'sea' && terrain !== 'lake' && terrain !== 'inlandlake';
  }

  /**
   * Whether `at` would satisfy the backend's own start-position rule
   * (`WorldGenerator.FindStartPositions`): a Grass hex off any river with at least one
   * Forest and two Grass neighbours (a river neighbour counts as neither), no sea within two hexes, and plain bog within the world's `bogReach` (0 = off). Demo mode
   * has no backend to ask for a real start position — `findLandfall` uses
   * this to steer clear of a coastal sliver of sand or a lone tile at an
   * island's tip, which the literal nearest land hex to a click can
   * otherwise be, leaving almost nothing settleable around it.
   */
  private isGoodStartCandidate(at: AxialCoord): boolean {
    const tile = this.getTile(at.q, at.r);
    if (tile.terrain !== 'grass') return false;
    // Never on a river hex (narrow or wide) — `WorldGenerator.FindStartPositions` skips them: a settlement in a river is
    // wrong, and on a wide one a land army has no way home.
    if (this.getRiverTile(at.q, at.r)) return false;

    let forest = 0;
    let grass = 0;
    for (const n of neighbors(at)) {
      // A river replaces the ground under it: a river neighbour is neither forest nor grass.
      if (this.getRiverTile(n.q, n.r)) continue;
      const terrain = this.getTile(n.q, n.r).terrain;
      if (terrain === 'forest') forest++;
      else if (terrain === 'grass') grass++;
    }
    if (forest < 1 || grass < 2) return false;

    if (!hexesInRadius(at, 2).every((c) => this.isLand(c.q, c.r))) return false;
    return this.hasPlainBogInReach(at);
  }

  /**
   * Whether a plain bog hex (moss, not a shore, creek or lake) lies within the world's `bogReach` of `at` (0 turns the rule off, as in C#) — the landing-spot
   * rule of `WorldGenerator.FindStartPositions` (`docs/design/bog.md`, "Decisions"): the start's stone (Clay
   * Brickworks) and iron (bog-ore works) stand on plain bog.
   */
  hasPlainBogInReach(at: AxialCoord): boolean {
    // Bog is generated island by island together with giants and camps (`placeGiantsForIsland`); before that has run
    // (the provisional landfall that picks the island, a bare model) no bog is known, and "none in reach" would be a lie.
    if (this.generation.bogReach <= 0) return true;
    if (this.giantPlacedIslands.size === 0) return true;
    if (this.bogByHex.size === 0) return false;
    return hexesInRadius(at, this.generation.bogReach).some((c) => this.bogByHex.get(coordKey(c))?.kind === 'bog');
  }

  /**
   * The nearest hex to `near` worth founding a settlement on. Prefers a hex
   * satisfying `isGoodStartCandidate` (same quality bar the backend's own
   * `FindStartPositions` enforces for a live world); if none turns up within
   * `maxRadius`, falls back to the plain nearest land hex rather than
   * failing outright — better than refusing to land at all on a world too
   * small or too rocky to offer a "good" spot.
   */
  findLandfall(near: AxialCoord, maxRadius = 400): AxialCoord | null {
    let firstLand: AxialCoord | null = null;
    for (let radius = 0; radius <= maxRadius; radius++) {
      // Ring by ring (not the whole disc again per radius): islands are ~150 hexes across
      // and ~100+ hexes apart, so the nearest land can be far from a click in open sea.
      for (const c of hexRing(near, radius)) {
        if (!this.isLand(c.q, c.r)) continue;
        // Giant placement v2: never land within a giant's own start-position
        // exclusion — mirrors `WorldGenerator.FindStartPositions` (backend)
        // dropping the same candidates. Placement always runs before this is
        // called (see `stores/world.ts`'s `foundStartingSettlement`), so
        // `giantByHex` already reflects the island's giants by the
        // time this scan happens.
        if (this.isNearAnyGiantAnchor(c)) continue;
        // Wildlife camps: never land within a strong camp's guard range + margin.
        if (this.isNearAnyStrongCamp(c)) continue;
        firstLand ??= c;
        if (this.isGoodStartCandidate(c)) return c;
      }
    }
    return firstLand;
  }

  foundSettlement(ownerId: string, ownerName: string, name: string, at: AxialCoord): Settlement {
    const id = `stl_${ownerId}_${Date.now().toString(36)}`;
    const settlement = this.registerSettlement({
      id,
      ownerId,
      ownerName,
      name,
      q: at.q,
      r: at.r,
      level: 1,
      resources: { wood: 400, stone: 300, food: 500, iron: 100 },
      rates: { wood: 60, stone: 45, food: 90, iron: 20 },
      foundedAt: Date.now(),
    });
    this.claimTerritory(settlement.id);
    return settlement;
  }

  /**
   * Registers a fully-formed settlement's data — used when the backend (not
   * this client) is the source of truth for identity and starting stock
   * (live mode; see `stores/world.ts`). Data-only: does not paint any tile —
   * call `claimTerritory` (or one of its `claimTerritoryOnIsland`/
   * `claimAllTerritory` batch forms) to do that, scoped to whichever
   * island(s) the caller actually wants rendered.
   */
  registerSettlement(settlement: Settlement): Settlement {
    const previous = this.settlements.get(settlement.id);
    if (previous) this.realmGroups.get(realmGroupKey(previous))?.delete(previous.id);
    this.settlements.set(settlement.id, settlement);
    const key = realmGroupKey(settlement);
    const group = this.realmGroups.get(key) ?? new Map<string, Settlement>();
    group.set(settlement.id, settlement);
    this.realmGroups.set(key, group);
    return settlement;
  }

  /**
   * Paints a registered settlement's home tile (longhouse + owner) and
   * claims its border/explored hexes. Idempotent: safe to call more than
   * once for the same settlement.
   */
  claimTerritory(settlementId: string): void {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return;
    const home = this.getTile(settlement.q, settlement.r);
    home.ownerId = settlement.id;
    home.buildingType = 'longhouse';
    // The settlement's own level (live polls raise it, a rival's comes from its summary), never a fixed 1:
    // the world-settlements poll re-claims every settlement on the island next to the settlement poll.
    home.buildingLevel = settlement.level;
    this.syncClaim(settlement);
    // Only the player's own settlements explore: a rival's vision ring is the rival's, the player sees it through the server's fog
    // coverage alone (`setFogCoverage`). A rival keeps its own id as `ownerId`, which never equals the player's account id.
    if (this.isRivalSettlement(settlement)) return;
    for (const c of this.exploredHexesFor(settlement)) {
      this.explored.add(coordKey(c));
    }
  }

  /** Claims territory for every registered settlement on the given island — used by the landing/settlement-view preview, which must only render the current island. */
  claimTerritoryOnIsland(islandId: string): void {
    for (const settlement of this.settlements.values()) {
      if (settlement.islandId === islandId) this.claimTerritory(settlement.id);
    }
  }

  /** Claims territory for every registered settlement world-wide — used by the world-map view, which legitimately shows everyone. */
  claimAllTerritory(): void {
    for (const settlement of this.settlements.values()) {
      this.claimTerritory(settlement.id);
    }
  }

  /** The hex a settlement's marker and label are drawn on: the server's `labelAt` when it gave one, else the centre. */
  labelHexOf(settlement: Settlement): AxialCoord {
    return settlement.labelAt ?? { q: settlement.q, r: settlement.r };
  }

  /** Undefined for an unknown id, and for none (an army without a home has no settlement). */
  getSettlement(id: string | null): Settlement | undefined {
    return id === null ? undefined : this.settlements.get(id);
  }

  /**
   * How many buildings a settlement has standing (the longhouse itself
   * counts as one, placed by `registerSettlement`/`foundSettlement`) — used
   * by the landing page's guided onboarding (zip 6a: place 2 more buildings
   * before onboarding is considered complete) instead of tracking a
   * separate counter that could drift from what's actually on the ground.
   */
  countBuildings(settlementId: string): number {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return 0;
    let count = 0;
    for (const c of this.heldHexes(settlement)) {
      if (this.getTile(c.q, c.r).ownerId === settlementId && this.getTile(c.q, c.r).buildingType) count++;
    }
    return count;
  }

  /**
   * Which building types a settlement actually has standing, deduplicated —
   * `countBuildings`'s sibling for the guided onboarding checklist (zip 6a),
   * which needs to know *which* of the two guided buildings (farm,
   * lumberjack) is done so either can be ticked off regardless of which one
   * the player placed first, rather than a fixed step order. Reads the same
   * tile data `countBuildings` does, so it stays correct in both demo mode
   * (the only source of truth) and live mode (mirrors whatever the last
   * server snapshot painted onto the tiles).
   */
  listPlacedBuildings(settlementId: string): Tile['buildingType'][] {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return [];
    const types = new Set<Tile['buildingType']>();
    for (const c of this.heldHexes(settlement)) {
      const tile = this.getTile(c.q, c.r);
      if (tile.ownerId === settlementId && tile.buildingType) types.add(tile.buildingType);
    }
    return [...types];
  }

  /** Every building standing on a settlement's claimed hexes (coord, type, level) — the demo's counterpart of the live building list. */
  listBuildings(settlementId: string): { q: number; r: number; type: string; level: number }[] {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return [];
    const buildings: { q: number; r: number; type: string; level: number }[] = [];
    for (const c of this.heldHexes(settlement)) {
      const tile = this.getTile(c.q, c.r);
      if (tile.ownerId === settlementId && tile.buildingType) {
        buildings.push({ q: c.q, r: c.r, type: tile.buildingType, level: tile.buildingLevel ?? 1 });
      }
    }
    return buildings;
  }

  /**
   * How many of each building type a settlement has standing (by wire name) —
   * `listPlacedBuildings` keeps only the distinct types, but the onboarding
   * quests ("3 producers built") need the counts. The longhouse is included.
   */
  countPlacedBuildingsByType(settlementId: string): Record<string, number> {
    const settlement = this.settlements.get(settlementId);
    const counts: Record<string, number> = {};
    if (!settlement) return counts;
    for (const c of this.heldHexes(settlement)) {
      const tile = this.getTile(c.q, c.r);
      if (tile.ownerId === settlementId && tile.buildingType) {
        counts[tile.buildingType] = (counts[tile.buildingType] ?? 0) + 1;
      }
    }
    return counts;
  }

  /** Level of the highest standing building of `type` on the settlement's claimed hexes (0 when there is none). */
  highestBuildingLevel(settlementId: string, type: string): number {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return 0;
    let best = 0;
    for (const c of this.heldHexes(settlement)) {
      const tile = this.getTile(c.q, c.r);
      if (tile.ownerId === settlementId && tile.buildingType === type) {
        best = Math.max(best, tile.buildingLevel ?? 1);
      }
    }
    return best;
  }

  listSettlements(): Settlement[] {
    return [...this.settlements.values()];
  }

  /**
   * Issue #16: "the pop(ulation) thing should also be implemented like with
   * the other ressources" (current/max + a rate). Neither the backend
   * (`Bjarnoy.Domain`) nor the legacy game models a population field at
   * all, so rather than invent a server-side stat this derives a plausible
   * current/max/rate purely from what the client already knows — the
   * longhouse level and how many buildings are standing — the same inputs
   * `countBuildings` already uses for onboarding. `max` is housing capacity
   * (longhouse level + each building adds a little room), `current` grows
   * toward it as buildings are worked, and `rate` is how fast it's still
   * climbing (0 once capacity is reached, matching how the other resource
   * rates read 0 at their storage cap).
   */
  populationFor(settlementId: string): { current: number; max: number; rate: number } {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return { current: 0, max: 0, rate: 0 };
    const buildings = this.countBuildings(settlementId);
    const max = 20 + settlement.level * 15 + buildings * 5;
    const current = Math.min(max, 10 + settlement.level * 8 + buildings * 4);
    const rate = current < max ? Math.max(1, Math.round((max - current) * 0.2)) : 0;
    return { current, max, rate };
  }

  /**
   * Issue #16 header: the reference shows each resource pill with a
   * "current / cap" and a fill-progress underline. Live mode now has a real
   * per-resource cap from the backend (`Settlement.capacity`, populated from
   * `ResourcesResponse.Capacity` — see `applyServerSnapshot`), which is the
   * cap `ResourcePool.Adjust` actually enforces server-side. This purely
   * client-side derivation (from the longhouse level, with a different base
   * per resource so the caps read as varied rather than one flat value
   * repeated four times) only remains as the demo-mode fallback, since demo
   * has no backend to report a real capacity. Use `storageCapForDisplay`
   * rather than calling this directly, so live settlements get their real cap.
   */
  storageCapFor(settlementId: string): Resources {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return emptyResources();
    const growth = 1 + settlement.level * 0.5;
    return {
      wood: Math.round(2000 * growth),
      stone: Math.round(2000 * growth),
      food: Math.round(2400 * growth),
      iron: Math.round(1000 * growth),
    };
  }

  /**
   * Issue #98: the header must show the settlement's true storage cap, not
   * a synthetic one — a live settlement's real cap (`Settlement.capacity`,
   * from `ResourcesResponse.Capacity`) can be much lower than
   * `storageCapFor`'s guess (e.g. a fresh level-1 settlement's real 750 vs.
   * the guess's 3000), which made a fully-clamped admin grant look like
   * most of it had vanished. Falls back to `storageCapFor` only when no
   * server capacity is known (demo mode).
   */
  storageCapForDisplay(settlementId: string): Resources {
    const settlement = this.settlements.get(settlementId);
    return settlement?.capacity ?? this.storageCapFor(settlementId);
  }

  /**
   * Radius of the settlement's own centre disc — see `claimRadiusForLevel`.
   * This is only the centre disc: a settlement's full claimed territory
   * also includes one satellite disc per standing Tower (see
   * `claimDiscsFor`/`heldHexes`), so this alone under-covers a
   * territory with towers. Kept for callers that only ever cared about the
   * centre disc — hex-offset math (`demoFogMask.ts`'s own centre-radius use,
   * `HexMapRenderer.rebuildSettlementLabels`). Fog radius
   * (`visibleHexes`/`exploredRadius`) is tower-aware via `visionDiscsFor`
   * instead. HUD territory-size readouts use `claimedHexCount` instead,
   * which also accounts for towers. 0 when the Longhouse is destroyed (`centreClaimDiscs` has no disc then); 0 for a beach camp, which claims its own hex only.
   */
  borderRadius(settlement: Settlement): number {
    return centreClaimDiscs(settlement, settlement.level, this.isBeachCamp(settlement.id))[0]?.radius ?? 0;
  }

  /**
   * The settlements `settlement`'s chain rule is resolved with (itself included): the members of the server's realm when it
   * sent one (live), else the same player's settlements on the same island.
   */
  private realmMembers(settlement: Settlement): Settlement[] {
    const server = this.serverRealms.get(settlement.id);
    if (server) {
      const members = server.ids.flatMap((id) => {
        const m = this.settlements.get(id);
        return m ? [m] : [];
      });
      if (!members.some((m) => m.id === settlement.id)) members.push(settlement);
      return members;
    }
    const group = this.realmGroups.get(realmGroupKey(settlement));
    const members = group ? [...group.values()] : [];
    if (!members.some((m) => m.id === settlement.id)) members.push(settlement);
    return members;
  }

  /**
   * The chain rule (`realmChain.ts`, mirrors the backend's `ConnectedRealm`) for `settlement` and the same player's other
   * settlements on its island: which towers are connected to a longhouse and so claim and see. Live: the realm the server
   * resolved; otherwise resolved locally. Every claim and every tower's vision reads its answer from here.
   */
  private realmOf(settlement: Settlement): ConnectedRealm {
    const server = this.serverRealms.get(settlement.id);
    if (server) return server.realm;
    const resolution = this.localClaims();
    const members = this.realmMembers(settlement);
    return realmFromDiscs(
      members.map((m) => ({ settlementId: m.id, discs: resolution.discsOf(m.id) })),
      (at) => this.holdsAmong(members.map((m) => m.id), at),
    );
  }

  /**
   * The first-claim rule resolved locally over every realm the model knows (`realmClaims.ts`, the port of the backend's
   * `RealmClaims`): demo mode and the docs example maps, where no server decides. Read-only until `commitLocalClaims`.
   */
  private localClaims(): ClaimResolution {
    const realms = [...this.realmGroups].map(([key, members]) => ({
      key,
      settlements: [...members.values()].map((m) => ({
        id: m.id,
        q: m.q,
        r: m.r,
        level: m.level,
        isBeachCamp: this.isBeachCamp(m.id),
        // Another player's realm is what the server showed: its connected towers only (`rivalTowers`).
        towers: (this.isRivalSettlement(m) ? this.rivalTowers.get(m.id) : this.settlementTowers.get(m.id)) ?? [],
      })),
    }));
    const signature = `${this.giantByHex.size}|${JSON.stringify(realms)}`;
    const cached = this.localClaimCache;
    if (cached && cached.signature === signature && cached.tick === this.localClaimTick) return cached.resolution;
    const resolution = resolveClaims(realms, this.localCoverage, this.localClaimTick + 1, (c) => this.giantAnchorAt(c), (c) => this.isClaimable(c));
    this.localClaimCache = { signature, tick: this.localClaimTick, resolution };
    return resolution;
  }

  /** Makes the current local resolution the state later ones continue from: its hexes now count as claimed since this step. */
  private commitLocalClaims(): ClaimResolution {
    const resolution = this.localClaims();
    const cache = this.localClaimCache!;
    if (this.localClaimCommitted !== cache.signature) {
      this.localCoverage = resolution.coverage;
      this.localClaimTick++;
      this.localClaimCommitted = cache.signature;
      cache.tick = this.localClaimTick;
    }
    return resolution;
  }

  /** Whether `at` is held by `settlement`'s realm: the one question placement asks (`holderOf`'s answer is a member of the realm). */
  private realmHolds(settlement: Settlement, at: AxialCoord): boolean {
    return this.holdsAmong(this.realmMembers(settlement).map((m) => m.id), at);
  }

  /** Whether one of the settlements `ids` holds `at` (read live, so a later holders answer is seen). */
  private holdsAmong(ids: readonly string[], at: AxialCoord): boolean {
    const holder = this.holders.get(coordKey(at));
    return holder !== undefined && ids.includes(holder);
  }

  /** The settlement that holds this hex (own or rival), `undefined` when no realm does. The one place ground ownership is read from. */
  holderOf(q: number, r: number): string | undefined {
    return this.holders.get(coordKey({ q, r }));
  }

  /**
   * Sets the hexes `settlementId` holds (replacing its previous set). Returns whether anything changed. A hex that moved to another
   * settlement in the meantime is left alone when releasing, so the order the holders of one answer are applied in does not matter.
   */
  private setHeld(settlementId: string, keys: ReadonlySet<string>, losers?: Set<string>): boolean {
    const old = this.heldKeys.get(settlementId);
    if (old && old.size === keys.size && [...keys].every((k) => old.has(k))) return false;
    if (!old && keys.size === 0) return false;
    for (const key of old ?? []) if (!keys.has(key) && this.holders.get(key) === settlementId) this.holders.delete(key);
    for (const key of keys) {
      // A hex that moves to this settlement leaves the previous holder's set, so `heldKeys` stays the reverse of `holders`.
      const previous = this.holders.get(key);
      if (previous && previous !== settlementId) {
        const theirs = this.heldKeys.get(previous);
        if (theirs?.delete(key)) {
          losers?.add(previous);
          if (theirs.size === 0) this.heldKeys.delete(previous);
        }
      }
      this.holders.set(key, settlementId);
    }
    if (keys.size === 0) this.heldKeys.delete(settlementId);
    else this.heldKeys.set(settlementId, new Set(keys));
    return true;
  }

  /** Switches to the server's holders: whatever the local resolution held is dropped. */
  private useServerClaims(): void {
    if (this.serverClaims) return;
    this.serverClaims = true;
    for (const id of [...this.heldKeys.keys()]) this.setHeld(id, new Set());
  }

  /**
   * The server's holders of every hex the player sees (`GET /worlds/{id}/claim-holders`, own ground included): replaces the hexes
   * of every settlement the answer names, and clears the ones the previous answer named and this one does not.
   */
  applyClaimHolders(holders: ReadonlyArray<{ settlementId: string; runs: ReadonlyArray<HexRun> }>): void {
    this.useServerClaims();
    const changed: string[] = [];
    const named = new Set<string>();
    const losers = new Set<string>();
    for (const h of holders) {
      named.add(h.settlementId);
      if (this.setHeld(h.settlementId, expandRuns(h.runs), losers)) changed.push(h.settlementId);
    }
    for (const id of this.claimHolderIds) {
      if (!named.has(id) && this.setHeld(id, new Set(), losers)) changed.push(id);
    }
    this.claimHolderIds = named;
    for (const id of losers) if (!changed.includes(id)) changed.push(id);
    for (const id of changed) {
      const settlement = this.settlements.get(id);
      if (settlement) this.syncOwnClaim(settlement);
    }
  }

  /**
   * Every claim disc — the centre disc plus one per standing Tower that is connected to a longhouse (`realmOf`) — making up
   * this settlement's full claimed territory. A cut-off tower claims nothing.
   */
  private claimDiscsFor(settlement: Settlement) {
    // A rival's claim is its Longhouse plus every tower the server delivered that is not flagged `outsideRealm` (cut off): the
    // client cannot resolve another player's realm and draws what the server showed it.
    if (this.isRivalSettlement(settlement)) {
      return claimDiscs({ q: settlement.q, r: settlement.r }, settlement.level, this.rivalTowers.get(settlement.id) ?? [], this.isBeachCamp(settlement.id));
    }
    return this.realmOf(settlement).discsOf(settlement.id);
  }

  /**
   * Whether this settlement is another player's (a guild member's or treaty partner's included): its id is its own `ownerId`,
   * where the player's own settlements carry the account id.
   */
  private isRivalSettlement(settlement: Settlement): boolean {
    return settlement.ownerId === settlement.id;
  }

  /** Whether the id is one of the player's own registered settlements; false for a rival and for an unknown id. */
  private isOwnRealm(settlementId: string): boolean {
    const settlement = this.settlements.get(settlementId);
    return settlement !== undefined && !this.isRivalSettlement(settlement);
  }

  /** `isRivalSettlement` by id; false for an unknown id. */
  isRivalRealm(settlementId: string): boolean {
    const settlement = this.settlements.get(settlementId);
    return settlement !== undefined && this.isRivalSettlement(settlement);
  }

  /** `claimDiscsFor` by id — the discs of this settlement's claim that count (connected towers only); empty for an unknown id. */
  claimDiscsOf(settlementId: string): ClaimDisc[] {
    const settlement = this.settlements.get(settlementId);
    return settlement ? this.claimDiscsFor(settlement) : [];
  }

  /**
   * Every claim disc of every known realm (own and rival) — Longhouse and connected tower discs alike. What a founding hex must lie
   * outside of (`isHexClaimed`); the server holds the same rule against the discs of the other realms.
   */
  allClaimDiscs(): ClaimDisc[] {
    return [...this.settlements.values()].flatMap((settlement) => this.claimDiscsFor(settlement));
  }

  /**
   * Every fog-vision disc making up this settlement's actual sight reach —
   * the centre disc (`borderRadius`) plus one satellite disc per standing
   * Tower, each Tower's own reach growing one hex per level starting at
   * level 1. Mirrors the backend's `FogVisionRadii.ToVisionSource`/
   * `ToTowerVisionSource` pair: kept as its own formula rather than reusing
   * `claimDiscsFor`'s tower radius, even though both currently compute the
   * same number, for the same "fog vision and building-claim radius aren't
   * guaranteed to move together" reason that backend class documents. A settlement whose Longhouse is destroyed has no
   * centre disc (`longhouseDiscs`, the same decision the claim makes) and so sees nothing around its centre; its towers
   * still see while chained to another Longhouse of the player's.
   */
  visionDiscsFor(settlement: Settlement): ClaimDisc[] {
    // Odin's Ravens widen the claim's own disc and every tower's alike
    // (`FogVisionRadii.ToVisionSource`/`ToTowerVisionSource`'s `bonusRings`).
    const ravens = this.ravensRingsFor(settlement.id);
    // A tower cut off from every longhouse of the player's realm sees nothing (and gets no Ravens rings either).
    const realm = this.realmOf(settlement);
    return [
      ...centreVisionDiscs(settlement, settlement.level, this.isBeachCamp(settlement.id)).map((d) => ({ ...d, radius: d.radius + ravens })),
      ...(this.settlementTowers.get(settlement.id) ?? []).filter((t) => realm.isTowerConnected(settlement.id, t)).map((t) => ({
        q: t.q,
        r: t.r,
        radius: Math.max(0, t.level) + this.ravensRingsFor(t.ownerId ?? settlement.id),
      })),
    ];
  }

  /** This settlement's standing Odin Statue level, 0 without one. */
  odinLevel(settlementId: string): number {
    return this.settlementOdinLevels.get(settlementId) ?? 0;
  }

  /** Odin's Ravens: extra rings of vision for this settlement's claim, towers and armies (`ravensRings`). */
  ravensRingsFor(settlementId: string): number {
    return ravensRings(this.odinLevel(settlementId));
  }

  /**
   * Odin's Ravens of the tower on `at`: its own member's, since a linked realm's oldest member lists every member's towers
   * (`settlementTowers`) but each member's statue widens only its own towers.
   */
  towerRavensRings(settlementId: string, at: AxialCoord): number {
    const tower = this.settlementTowers.get(settlementId)?.find((t) => t.q === at.q && t.r === at.r);
    return this.ravensRingsFor(tower?.ownerId ?? settlementId);
  }

  /** Odin's Wisdom: the multiplier on this settlement's build times (`wisdomBuildTimeFactor`). */
  wisdomFactor(settlementId: string): number {
    return wisdomBuildTimeFactor(Math.max(this.odinLevel(settlementId), this.realmOdinMaxLevels.get(settlementId) ?? 0));
  }

  /**
   * Every hex within any vision disc's own explored ring (`visionDiscsFor`'s
   * discs, each grown by `FOG_SCOUT_RING`) — the tower-aware replacement for
   * looping `hexesInRadius` around the settlement's own centre alone.
   */
  private exploredHexesFor(settlement: Settlement): AxialCoord[] {
    const seen = new Set<string>();
    const hexes: AxialCoord[] = [];
    for (const disc of this.visionDiscsFor(settlement)) {
      for (const c of hexesInRadius({ q: disc.q, r: disc.r }, disc.radius + FOG_SCOUT_RING)) {
        const key = coordKey(c);
        if (seen.has(key)) continue;
        seen.add(key);
        hexes.push(c);
      }
    }
    return hexes;
  }

  /** The hexes this settlement holds (`holders`): what its territory is, towers and overlaps already decided. */
  private heldHexes(settlement: Settlement): AxialCoord[] {
    return [...(this.heldKeys.get(settlement.id) ?? [])].map(parseKey);
  }

  /**
   * Brings tile ownership in line with the held hexes — the one claim rule every caller shares. A held hex gets this settlement as
   * owner unless a building of another settlement stands on it; a hex the settlement owned from an earlier sync and no longer
   * holds is released, unless a building stands on it (the server keeps buildings standing outside the claim, and
   * `applyServerSnapshot` owns the hex of every building it renders, walls included). Never touches the explored set.
   */
  private syncClaim(settlement: Settlement): void {
    const touched = new Set(this.realmMembers(settlement).map((m) => m.id));
    if (!this.serverClaims) {
      // Without a server every realm is resolved together: one realm's change can move another's ground.
      const resolution = this.commitLocalClaims();
      const losers = new Set<string>();
      for (const s of this.settlements.values()) {
        if (this.setHeld(s.id, new Set(resolution.heldHexesOf(s.id).map(coordKey)), losers)) touched.add(s.id);
      }
      for (const id of losers) touched.add(id);
    }
    for (const id of touched) {
      const member = this.settlements.get(id);
      if (member) this.syncOwnClaim(member);
    }
  }

  /** `syncClaim` for one settlement. */
  private syncOwnClaim(settlement: Settlement): void {
    const id = settlement.id;
    const claimed = this.heldKeys.get(id) ?? new Set<string>();
    for (const key of claimed) {
      const { q, r } = parseKey(key);
      const tile = this.getTile(q, r);
      if (!tile.ownerId || !tile.buildingType) tile.ownerId = id;
    }
    const owned = new Set(claimed);
    for (const key of this.claimedKeys.get(id) ?? []) {
      if (claimed.has(key)) continue;
      const { q, r } = parseKey(key);
      const tile = this.getTile(q, r);
      if (tile.ownerId !== id) continue;
      if (tile.buildingType) owned.add(key);
      else tile.ownerId = undefined;
    }
    this.claimedKeys.set(id, owned);
  }

  /** Marks everything the realm's vision reaches as explored (nothing ever leaves `explored`), for every settlement of the realm. */
  private exploreRealm(settlement: Settlement): void {
    for (const member of this.realmMembers(settlement)) {
      for (const c of this.exploredHexesFor(member)) {
        this.explored.add(coordKey(c));
      }
    }
  }

  /** Whether `at` is inside this settlement's claimed territory: held by it or by another settlement of its realm. */
  private claims(settlement: Settlement, at: AxialCoord): boolean {
    // Without a server the holders follow the model's current state (a level or a tower changed outside `syncClaim`'s callers).
    if (!this.serverClaims) {
      this.localClaims();
      if (this.localClaimCache!.signature !== this.localClaimCommitted) this.syncClaim(settlement);
    }
    return this.realmHolds(settlement, at);
  }

  /** Number of hexes this settlement holds right now (`holders`). */
  claimedHexCount(settlementId: string): number {
    return this.heldKeys.get(settlementId)?.size ?? 0;
  }

  /**
   * Hexes visible right now — the union of every vision disc's own
   * line-of-sight radius (`visionDiscsFor`, each disc's own radius plus one),
   * so a Tower's satellite disc extends sight the same way the settlement's
   * own centre disc does, not just the centre disc alone.
   */
  visibleHexes(settlement: Settlement): Set<string> {
    const seen = new Set<string>();
    for (const disc of this.visionDiscsFor(settlement)) {
      for (const c of hexesInRadius({ q: disc.q, r: disc.r }, disc.radius + 1)) {
        seen.add(coordKey(c));
      }
    }
    return seen;
  }

  /**
   * A single, generous radius around the settlement's own centre that
   * safely bounds every explored ring of the *current* vision (`visionDiscsFor`'s discs, each grown by
   * `FOG_SCOUT_RING`); ground explored earlier comes from the fog coverage
   * (`setFogCoverage`) — for callers that only want one circle centred on the settlement itself rather than the disc union
   * `visibleHexes`/`exploredHexesFor` use for the actual fog shape: initial
   * camera framing (`HexMapRenderer.zoomForFogMargin`) and terrain-cull
   * pruning (`HexMapRenderer.isEntirelyDeepFog`/`unexploredFogSources`),
   * both of which only ever need "far enough to not miss anything", not the
   * exact shape. Equals the old centre-only `borderRadius(settlement) +
   * FOG_SCOUT_RING` when there are no towers.
   */
  exploredRadius(settlement: Settlement): number {
    let max = 0;
    for (const disc of this.visionDiscsFor(settlement)) {
      const reach =
        hexDistance({ q: settlement.q, r: settlement.r }, { q: disc.q, r: disc.r }) + disc.radius + FOG_SCOUT_RING;
      if (reach > max) max = reach;
    }
    return max;
  }

  /** The server's fog mask as lookups, or null before the first mask arrives (see `fogCoverage`). */
  setFogCoverage(coverage: FogCoverageLookup | null): void {
    this.fogCoverage = coverage;
  }

  getFogCoverage(): FogCoverageLookup | null {
    return this.fogCoverage;
  }

  /** Hexes ever scouted — greyed out (not live) once out of sight: the client's own memory plus the server's mask. */
  isExplored(q: number, r: number): boolean {
    return this.explored.has(coordKey({ q, r })) || (this.fogCoverage?.isExplored(q, r) ?? false);
  }

  /**
   * Whether data of another player's settlement (its realm border, its buildings) on this hex may be shown: the hex is explored or
   * its mist is not fully opaque (`FogCoverage.isOpaque`) — the same reach the server delivers rival data out to, 11.2 hexes past
   * each of the player's sources (docs/design/map-fog-v2.md section 1h). `isExplored` stays the check for everything else (hover,
   * clicks, founding).
   */
  isRivalDataVisible(q: number, r: number): boolean {
    return this.isExplored(q, r) || !(this.fogCoverage?.isOpaque(q, r) ?? true);
  }

  /**
   * For an unexplored hex, how many hex-steps past the nearest settlement's
   * current-vision scouted ring (`exploredRadius`) it sits. Used by the renderer to fade
   * the unexplored fog in gradually from the ring's edge instead of a hard
   * white wall, so terrain drawn underneath (still true, just never
   * scouted) reads as a mist rolling in rather than a sudden cutoff.
   * 0 right past the ring, growing outward; Infinity with no settlements.
   */
  distanceBeyondExplored(q: number, r: number): number {
    let min = Infinity;
    for (const settlement of this.settlements.values()) {
      for (const disc of this.visionDiscsFor(settlement)) {
        const d = hexDistance({ q: disc.q, r: disc.r }, { q, r }) - (disc.radius + FOG_SCOUT_RING);
        if (d < min) min = d;
      }
    }
    return min === Infinity ? Infinity : Math.max(0, min);
  }

  /**
   * Applies a settlement snapshot fetched from the backend (live mode; see
   * `stores/world.ts`) — resources/rate/level and any buildings the queue has
   * completed since the last poll. Only building types this whitelist knows
   * about are placed on their hex; a type the frontend doesn't model yet
   * is silently skipped rather than stored as an unrecognized string. A type
   * with no distinct sprite in the art pack (Lumberjack, Quarry) is still
   * safe to place — `textures.ts`'s `baseTextureFor` falls back to the
   * tile's bare terrain rather than throwing. `realm` (live) is the realm the
   * server resolved for this settlement: when it changes, it replaces the
   * local chain resolution for every member and the claim is re-derived,
   * including for settlements that left the realm.
   */
  applyServerSnapshot(
    settlementId: string,
    snapshot: {
      level: number;
      resources: Resources;
      rates: Resources;
      capacity: Resources;
      buildings: { q: number; r: number; type: string; level: number; orientation?: string | null; outsideRealmSince?: string | null; settlementId?: string | null }[];
      realm?: ReadonlyArray<{ settlementId: string; discs: readonly ClaimDisc[]; held?: ReadonlyArray<HexRun> }>;
    },
  ) {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return;

    let realmChanged = false;
    let leftRealm: string[] = [];
    let heldChanged = false;
    if (snapshot.realm) {
      // The server decided who holds what: the realm's own ground comes with it, no local resolution from here on.
      this.useServerClaims();
      const losers = new Set<string>();
      for (const m of snapshot.realm) {
        if (m.held && this.setHeld(m.settlementId, expandRuns(m.held), losers)) heldChanged = true;
      }
      for (const id of losers) {
        const loser = this.settlements.get(id);
        if (loser) this.syncOwnClaim(loser);
      }
      const signature = JSON.stringify(snapshot.realm.map((m) => ({ settlementId: m.settlementId, discs: m.discs })));
      const old = this.serverRealms.get(settlementId);
      if (old?.signature !== signature) {
        realmChanged = true;
        const oldIds = old?.ids ?? [];
        for (const id of oldIds) this.serverRealms.delete(id);
        const ids = snapshot.realm.map((m) => m.settlementId);
        const entry = { ids, realm: realmFromDiscs(snapshot.realm, (at) => this.holdsAmong(ids, at)), signature };
        for (const id of ids) this.serverRealms.set(id, entry);
        leftRealm = oldIds.filter((id) => !ids.includes(id));
      }
    }

    const previousTowers = this.settlementTowers.get(settlementId) ?? [];
    const towers = snapshot.buildings
      .filter((b) => b.type === 'tower' && b.level >= 1)
      .map((b) => ({ q: b.q, r: b.r, level: b.level, ownerId: b.settlementId ?? settlementId }));
    const towersChanged =
      towers.length !== previousTowers.length ||
      towers.some(
        (t, i) => t.q !== previousTowers[i]?.q || t.r !== previousTowers[i]?.r || t.level !== previousTowers[i]?.level || t.ownerId !== previousTowers[i]?.ownerId,
      );
    this.settlementTowers.set(settlementId, towers);

    // The statue counts for the member that owns it: the oldest member's read lists every member's buildings, and the server
    // gives Ravens (and Wisdom) per member. A member with no statue in the list drops back to none.
    // Only the members this read lists buildings for are reset: `realm` also holds unlinked settlements of the island.
    const odinByMember = new Map<string, number>([[settlementId, 0]]);
    for (const b of snapshot.buildings) if (b.settlementId) odinByMember.set(b.settlementId, odinByMember.get(b.settlementId) ?? 0);
    let odinMax = 0;
    for (const b of snapshot.buildings) {
      if (b.type !== 'odinstatue') continue;
      odinMax = Math.max(odinMax, b.level);
      const owner = b.settlementId ?? settlementId;
      if (b.level > (odinByMember.get(owner) ?? 0)) odinByMember.set(owner, b.level);
    }
    this.realmOdinMaxLevels.set(settlementId, odinMax);
    let ravensChanged = false;
    for (const [memberId, odin] of odinByMember) {
      if (ravensRings(odin) !== ravensRings(this.odinLevel(memberId))) ravensChanged = true;
      this.settlementOdinLevels.set(memberId, odin);
    }

    const wasBeachCamp = this.beachCampIds.has(settlementId);
    const isBeachCamp = snapshot.buildings.some((b) => b.type === 'beachcamp' && b.level >= 1);
    if (isBeachCamp) this.beachCampIds.add(settlementId);
    else this.beachCampIds.delete(settlementId);

    const levelIncreased = snapshot.level > settlement.level;
    if (levelIncreased) settlement.level = snapshot.level;

    // Re-sync the claim (below, once the buildings are rendered) whenever the
    // centre disc grew (a longhouse level-up) or the set of Tower satellite
    // discs changed (a new, levelled-up, downgraded or burnt tower) — not
    // every poll, since claiming is otherwise pure repeated work.
    const claimChanged = levelIncreased || towersChanged || ravensChanged || realmChanged || isBeachCamp !== wasBeachCamp;
    if (claimChanged) this.exploreRealm(settlement);
    settlement.resources = snapshot.resources;
    settlement.rates = snapshot.rates;
    settlement.capacity = snapshot.capacity;

    const RENDERABLE_TYPES = new Set([
      'longhouse',
      'farm',
      'tower',
      'fishinghut',
      'pumpkinfarm',
      'shrineofthor',
      'shrineoffreyja',
      'shrineofullr',
      'shrineofnjord',
      'lumberjack',
      'quarry',
      'storagehouse',
      'archeryrange',
      'harbour',
      'shipyard',
      'greatstorehouse',
      'barracks',
      'sawmill',
      'meadery',
      'townsquare',
      'cropmill',
      'smithy',
      'druidhut',
      'cartworkshop',
      'claybrickworks',
      'reindeerherder',
      'odinstatue',
      'bogoreworks',
      'hammerschmiede',
      'palisade',
      'palisadegate',
      'bridge',
      'siegeworkshop',
    ]);

    const previouslyRendered = this.renderedBuildingCoords.get(settlementId);
    const nowRendered = new Set<string>();
    for (const building of snapshot.buildings) {
      // The Fisher Hut was merged into the Fishing Hut; a stored one is
      // converted server-side, this is the same rule for any stale payload.
      const type = building.type === 'fisherhut' ? 'fishinghut' : building.type;
      if (!RENDERABLE_TYPES.has(type)) continue;
      const key = coordKey({ q: building.q, r: building.r });
      nowRendered.add(key);
      const tile = this.getTile(building.q, building.r);
      tile.ownerId = settlementId;
      if ((type === 'bogoreworks' || type === 'fishinghut') && tile.buildingType !== type) this.lakePropsDirty = true;
      tile.buildingType = type as Tile['buildingType'];
      tile.buildingLevel = building.level;
      tile.buildingOutsideRealm = isOutsideRealm(building) || undefined;
      // The fishing hut is the only building with its own orientation (a
      // dock that has to face this settlement's shore, not whatever a bare
      // coastal-water tile would default to) — see PlacedBuildingResponse.
      if (building.orientation) {
        tile.orientation = building.orientation as Tile['orientation'];
      }
    }

    // A coordinate this settlement rendered last poll but no longer reports
    // (a cancelled order's level-0 foundation removed, or a building razed)
    // must be cleared, or the tile would keep showing a building that no
    // longer exists.
    if (previouslyRendered) {
      for (const key of previouslyRendered) {
        if (nowRendered.has(key)) continue;
        const { q, r } = parseKey(key);
        const tile = this.getTile(q, r);
        if (tile.ownerId !== settlementId) continue;
        if (tile.buildingType === 'bogoreworks' || tile.buildingType === 'fishinghut') this.lakePropsDirty = true;
        tile.buildingType = undefined;
        tile.buildingLevel = undefined;
        tile.buildingOutsideRealm = undefined;
      }
    }
    // After the building pass: a fallen tower's own hex has to be empty before
    // the release step may take it back.
    if (claimChanged || heldChanged) {
      this.syncClaim(settlement);
      // Settlements that left the realm are no longer covered by `syncClaim`'s members: re-derive (release) their ground too.
      for (const id of leftRealm) {
        // It is a realm of its own now: it keeps the hexes it held until the server's next holders answer (no empty frame).
        const gone = this.settlements.get(id);
        if (gone) this.syncOwnClaim(gone);
      }
    }
    this.renderedBuildingCoords.set(settlementId, nowRendered);
    this.wallRevision++;
  }

  /**
   * The hexes of this settlement's standing towers, for the tower limit
   * (`maxTowers`): the ring menu unions these with any still-queued tower
   * orders (which only exist in live mode) so a queued tower counts before it
   * stands, the same way `Settlement.PlanBuild` counts it.
   */
  towerCoords(settlementId: string): AxialCoord[] {
    return (this.settlementTowers.get(settlementId) ?? []).map((t) => ({ q: t.q, r: t.r }));
  }

  /**
   * How many towers count against this settlement's tower limit: the distinct hexes among its standing towers and
   * `queuedHexes` (still-queued new-tower orders) that are connected to a longhouse (`realmOf`). A cut-off tower claims
   * nothing and does not count; once reconnected it counts again, even if that puts the settlement over the limit.
   */
  connectedTowerCount(settlementId: string, queuedHexes: Iterable<AxialCoord> = []): number {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return 0;
    return this.realmOf(settlement).countConnected([...this.towerCoords(settlementId), ...queuedHexes]);
  }

  /** Whether the standing tower of `settlementId` on `at` is connected to a longhouse (`realmOf`): only a connected tower claims and sees. */
  isTowerConnected(settlementId: string, at: AxialCoord): boolean {
    const settlement = this.settlements.get(settlementId);
    return !!settlement && this.realmOf(settlement).isTowerConnected(settlementId, at);
  }

  /** Where this settlement's shrines (of any god) stand — at most one is allowed. */
  shrineCoords(settlementId: string): { q: number; r: number }[] {
    const coords: { q: number; r: number }[] = [];
    for (const tile of this.tiles.values()) {
      if (tile.ownerId === settlementId && tile.buildingType && SHRINE_BUILDING_TYPES.has(tile.buildingType)) {
        coords.push({ q: tile.q, r: tile.r });
      }
    }
    return coords;
  }

  /**
   * This settlement's standing storage houses (hex and level), for the
   * Great Storehouse count rule: the n-th Great Storehouse needs n of them at level 25.
   */
  storageHouses(settlementId: string): { q: number; r: number; level: number }[] {
    const levels: { q: number; r: number; level: number }[] = [];
    for (const tile of this.tiles.values()) {
      if (tile.ownerId === settlementId && tile.buildingType === 'storagehouse') {
        levels.push({ q: tile.q, r: tile.r, level: tile.buildingLevel ?? 1 });
      }
    }
    return levels;
  }

  /** This settlement's standing Great Storehouses (hex and level). */
  greatStorehouses(settlementId: string): { q: number; r: number; level: number }[] {
    const levels: { q: number; r: number; level: number }[] = [];
    for (const tile of this.tiles.values()) {
      if (tile.ownerId === settlementId && tile.buildingType === 'greatstorehouse') {
        levels.push({ q: tile.q, r: tile.r, level: tile.buildingLevel ?? 1 });
      }
    }
    return levels;
  }

  /** The rival buildings `applyRivalBuildings` last placed, by hex: who owns each (a user id, null for an anonymous settlement) and its settlement. */
  private rivalBuildings = new Map<string, { settlementId: string | null; ownerUserId: string | null; own: boolean }>();

  /**
   * Replaces the set of buildings this model learns from the world read rather than from an opened settlement (live mode:
   * `GET /worlds/{id}/rival-buildings`: other players' buildings, fog-gated per hex, plus every building of the player's own
   * settlements, so one they have not opened yet is drawn too; the hexes of the open settlement, `openSettlementId`, are skipped). Each building is put on its tile the way an own one is (type, level, owning
   * settlement), so the piece it draws, the hit-test and the route rules need nothing special. A building of the previous call that
   * is missing now is cleared; a hex one of the player's own settlements renders is never touched.
   */
  applyRivalBuildings(
    buildings: { q: number; r: number; type: string; level: number; settlementId: string | null; ownerUserId: string | null; outsideRealm?: boolean }[],
    openSettlementId: string | null = null,
  ) {
    // Only the open settlement's snapshot is polled, so only its hexes are left to it; a settlement the player opened earlier and left
    // is kept current by these rows like any other.
    const ownRendered = new Set<string>(openSettlementId ? this.renderedBuildingCoords.get(openSettlementId) : []);

    const next = new Map<string, { settlementId: string | null; ownerUserId: string | null; own: boolean }>();
    const towers = new Map<string, { q: number; r: number; level: number }[]>();
    const rivalCamps = new Set<string>();
    for (const building of buildings) {
      const key = coordKey({ q: building.q, r: building.r });
      if (ownRendered.has(key)) continue;
      if (building.type === 'beachcamp' && building.level >= 1 && building.settlementId) rivalCamps.add(building.settlementId);
      // A tower the server marks outside its realm is cut off (economy.md §5): it claims nothing, so it gets no disc here either. A
      // building that belongs to no one (no settlement) claims nothing at all.
      if (building.type === 'tower' && building.level >= 1 && building.outsideRealm !== true && building.settlementId) {
        const list = towers.get(building.settlementId) ?? [];
        list.push({ q: building.q, r: building.r, level: building.level });
        towers.set(building.settlementId, list);
      }
      const tile = this.getTile(building.q, building.r);
      tile.ownerId = building.settlementId ?? undefined;
      tile.buildingType = building.type as Tile['buildingType'];
      tile.buildingLevel = building.level;
      tile.buildingOutsideRealm = building.outsideRealm === true || undefined;
      next.set(key, {
        settlementId: building.settlementId,
        ownerUserId: building.ownerUserId,
        own: building.settlementId !== null && this.isOwnRealm(building.settlementId),
      });
    }

    for (const [key, previous] of this.rivalBuildings) {
      if (next.has(key) || ownRendered.has(key)) continue;
      const { q, r } = parseKey(key);
      const tile = this.getTile(q, r);
      if (tile.ownerId !== (previous.settlementId ?? undefined)) continue;
      tile.buildingType = undefined;
      tile.buildingLevel = undefined;
      tile.buildingOutsideRealm = undefined;
    }

    this.rivalBuildings = next;
    this.rivalTowers = towers;
    this.rivalBeachCampIds = rivalCamps;
    this.wallRevision++;
  }

  /**
   * The settlement whose realm border is drawn on this hex, ignoring the fog: the holder of the hex (`holderOf`), own and rival
   * alike. A building standing outside every held hex (a cut-off tower) gets no border of its own.
   */
  realmBorderOwnerAt(q: number, r: number): string | undefined {
    return this.holderOf(q, r);
  }

  /**
   * The realm whose border runs around this hex, as a key only compared between neighbouring hexes: the edge between two hexes with
   * the same key is inside one realm and gets no line. A linked group is one realm (docs/design/economy.md), so its members share a
   * key: a rival's is the server's `realmId` (its oldest linked member); the player's own settlements on one island share one key
   * (`realmGroupKey`), since two of them whose claims touch are linked by that very touch, and own settlements that do not touch never
   * share an edge. Settlements on different islands never link, so their claims meeting over the sea keep the line between them.
   */
  realmBorderKeyAt(q: number, r: number): string | undefined {
    const ownerId = this.realmBorderOwnerAt(q, r);
    if (ownerId === undefined) return undefined;
    const settlement = this.settlements.get(ownerId);
    if (!settlement) return ownerId;
    return this.isRivalSettlement(settlement) ? (settlement.realmId ?? settlement.id) : `own:${realmGroupKey(settlement)}`;
  }

  /**
   * Who owns the rival building on a hex: its account's user id, `null` for an anonymous settlement, `undefined` when the hex is not
   * a rival building `applyRivalBuildings` placed (the player's own, or none). What the siege action's own/friendly check reads.
   */
  rivalBuildingOwner(q: number, r: number): string | null | undefined {
    const building = this.rivalBuildings.get(coordKey({ q, r }));
    return building && !building.own ? building.ownerUserId : undefined;
  }

  /**
   * The highest level of each building type this settlement has standing (a
   * level-0 foundation counts as 0) — what a building's `prerequisites` are
   * judged against, like `Settlement.HighestLevelOf` on the server.
   */
  highestBuildingLevels(settlementId: string): Record<string, number> {
    const levels: Record<string, number> = {};
    for (const tile of this.storedTiles()) {
      if (tile.ownerId !== settlementId || !tile.buildingType) continue;
      levels[tile.buildingType] = Math.max(levels[tile.buildingType] ?? 0, tile.buildingLevel ?? 1);
    }
    return levels;
  }

  /** Bumped whenever a building appears, vanishes or levels, so the cached wall index below is rebuilt. */
  protected wallRevision = 0;

  /** Every tile this model holds, for the indexes built over all of them. A model that keeps its tiles elsewhere (StaticWorldModel) overrides it. */
  protected storedTiles(): Iterable<Tile> {
    return this.tiles.values();
  }
  private wallCache: { revision: number; walls: Map<string, { gate: boolean; level: number; tileOwner?: string; outsideRealm?: boolean }> } | null = null;

  /** Every palisade and gate hex known (a level-0 foundation included), keyed by hex, rebuilt lazily after a building changes. */
  private palisadeIndex(): Map<string, { gate: boolean; level: number; tileOwner?: string; outsideRealm?: boolean }> {
    if (this.wallCache?.revision === this.wallRevision) return this.wallCache.walls;
    const walls = new Map<string, { gate: boolean; level: number; tileOwner?: string; outsideRealm?: boolean }>();
    for (const tile of this.storedTiles()) {
      if (tile.buildingType !== 'palisade' && tile.buildingType !== 'palisadegate') continue;
      walls.set(coordKey(tile), {
        gate: tile.buildingType === 'palisadegate',
        level: tile.buildingLevel ?? 1,
        tileOwner: tile.ownerId,
        outsideRealm: tile.buildingOutsideRealm,
      });
    }
    this.wallCache = { revision: this.wallRevision, walls };
    return walls;
  }

  /** Which of `c`'s six neighbours (`neighbors()` order) are wall hexes: what decides the piece a wall hex draws (`palisadeArtFor`). */
  wallNeighbourFlags(c: AxialCoord): boolean[] {
    const walls = this.palisadeIndex();
    return neighbors(c).map((n) => walls.has(coordKey(n)));
  }

  /**
   * The standing wall hexes (level 1 or more; a foundation does not block) as the movement rules take them, each with its owner: the
   * account that holds the settlement the hex belongs to (an army belongs to the same owner), or the settlement itself when that owner
   * is unknown. Same shape as the backend's `PalisadeIndex`.
   */
  standingPalisadeWalls(): PalisadeWalls {
    const standing = new Map<string, { gate: boolean; owner: string; outsideRealm?: boolean }>();
    for (const [key, wall] of this.palisadeIndex()) {
      if (wall.level < 1) continue;
      // A rival wall's owner key is the one the server's PalisadeIndex uses: the account, or the settlement for an anonymous one.
      const rivalEntry = this.rivalBuildings.get(key);
      const rival = rivalEntry && !rivalEntry.own ? rivalEntry : undefined;
      const owner = rival
        ? (rival.ownerUserId ?? rival.settlementId ?? '')
        : wall.tileOwner
          ? (this.settlements.get(wall.tileOwner)?.ownerId ?? wall.tileOwner)
          : '';
      standing.set(key, { gate: wall.gate, owner, outsideRealm: wall.outsideRealm });
    }
    // The jötnar's Utgard walls block under a fixed owner key that is nobody's friend (a breached level-0 hex is passable).
    for (const [key, wall] of this.utgardWallByHex) {
      if (wall.level < 1) continue;
      standing.set(key, { gate: wall.isGate, owner: JOTNAR_OWNER_KEY });
    }
    return standing;
  }

  private bridgeCache: { revision: number; bridges: StandingBridges } | null = null;

  /**
   * The standing bridges (level 1 or more; a foundation does not open the river) as the movement rules take them, each with its owner
   * (the account that holds the settlement the hex belongs to, like `standingPalisadeWalls`). Same shape as the backend's `BridgeIndex`.
   */
  standingBridges(): StandingBridges {
    if (this.bridgeCache?.revision === this.wallRevision) return this.bridgeCache.bridges;
    const bridges = new Map<string, { level: number; owner: string; outsideRealm?: boolean }>();
    for (const tile of this.storedTiles()) {
      if (tile.buildingType !== 'bridge' || (tile.buildingLevel ?? 1) < 1) continue;
      const owner = tile.ownerId ? (this.settlements.get(tile.ownerId)?.ownerId ?? tile.ownerId) : '';
      bridges.set(coordKey(tile), { level: tile.buildingLevel ?? 1, owner, outsideRealm: tile.buildingOutsideRealm });
    }
    this.bridgeCache = { revision: this.wallRevision, bridges };
    return bridges;
  }

  /**
   * Whether a bridge may stand on the river hex `at`, beyond what `riverBuildingAllowedHere` and `buildingAllowedOnHex` already say
   * (shape and ground): the tile has to be a wide river (`isWideRiverTile`, the twin of the backend's `RiverIndex.IsWide`), since a
   * stream is crossed anyway (`BuildRejection.BridgeNeedsWideRiver`), and the island must not be wasted.
   */
  bridgePlacement(at: AxialCoord): { ok: true } | { ok: false; reason: 'notWide' | 'wasted' } {
    if (this.getTile(at.q, at.r).wasted) return { ok: false, reason: 'wasted' };
    const river = this.getRiverTile(at.q, at.r);
    if (!river || !isWideRiverTile(river, (c) => this.getRiverTile(c.q, c.r))) return { ok: false, reason: 'notWide' };
    return { ok: true };
  }

  /**
   * Whether a palisade (or `gate`) hex may be placed at `at`: `canPlacePalisade` (palisadeTiles.ts, the twin of the backend's
   * `PalisadeRules.CanPlace`) over the walls known here plus `queued` ones (live mode: wall orders not yet standing, which the server
   * counts too). `river` and `seaEnd` split the generic terrain refusal into what the player should be told.
   */
  palisadePlacement(
    at: AxialCoord,
    gate: boolean,
    queued: readonly { q: number; r: number; gate: boolean }[] = [],
  ): { ok: true } | { ok: false; reason: PalisadeRefusal | 'river' | 'seaEnd' } {
    const walls = new Set(this.palisadeIndex().keys());
    const gates = new Set([...this.palisadeIndex()].filter(([, w]) => w.gate).map(([k]) => k));
    for (const order of queued) {
      walls.add(coordKey(order));
      if (order.gate) gates.add(coordKey(order));
    }
    walls.delete(coordKey(at));
    gates.delete(coordKey(at));
    const existing: WallSet = { walls, gates };
    const isRiver = (c: AxialCoord) => this.getRiverTile(c.q, c.r) !== undefined;
    const result = canPlacePalisade(at, existing, { terrainAt: (c) => this.terrainOf(c.q, c.r), isRiver, isPlainBog: (c) => this.bogByHex.get(coordKey(c))?.kind === 'bog' }, { gate });
    if (result.ok) return result;
    if (result.reason === 'notAllowedOnTerrain') {
      if (isRiver(at)) return { ok: false, reason: 'river' };
      if (this.terrainOf(at.q, at.r) === 'sea' && !gate) return { ok: false, reason: 'seaEnd' };
    }
    return result;
  }

  /**
   * Whether the hex itself takes a new `type`, whoever builds there: the per-hex refusals of `placeBuilding` (giant, guarded
   * camp, endgame site, terrain/coastal water/bog kind, a building already standing, a type switched off for new placement,
   * and the river rule). Leaves out who may build (claim, island soil, tower/shrine/storage limits, wall shapes), which
   * `placeBuilding` adds. The onboarding pointer (LandingView) aims only at hexes this accepts, so it never points at a hex
   * the ring offers nothing for.
   */
  hexTakesBuilding(at: AxialCoord, type: NonNullable<Tile['buildingType']>): boolean {
    const tile = this.getTile(at.q, at.r);
    // A giant (even one whose whole 7-hex footprint reads as claimed), a wildlife camp until it is cleared (never Fenrir's brood),
    // an Utgard wall (rubble included) or a Jötunn watchtower holds the hex against every building — the same rule the ring's
    // Build lock reads (`hexOccupant`; matches BuildRejection.HexOccupiedByCamp / HexOccupiedByEndgameSite).
    if (hexOccupant(tile)) return false;
    // Every other building needs dry land; the fishing hut, harbour and
    // Shrine of Njörd are the exceptions, and *only* stand on the coastal ring of
    // the sea, not open water and not land either (matches
    // BuildingDefinition.RequiresCoastalWater).
    // The bog buildings stand only on their own bog kinds (plain moss, creek), the Fishing Hut also on a lake's half
    // shore, and nothing stands on a lake or on bog it has no business on (matches BuildingDefinition.AllowsHex).
    if (!buildingAllowedOnHex(type, tile)) return false;
    if (tile.buildingType) return false;
    // A type switched off for placement (the Quarry) is never placed anew (matches BuildRejection.NewPlacementDisabled).
    if (newPlacementDisabled(type)) return false;
    // No ordinary building stands on a river hex; the Sawmill and Crop Mill
    // are built directly on one, and only certain shapes (and, for the
    // Sawmill, only some variants — see the catalogue's excludedRiverVariants)
    // have a matching river-composite art (matches Settlement.PlanBuild's
    // onRiverTile and BuildingDefinition.RequiresRiverShape/ExcludedRiverVariants,
    // see riverBuildingAllowedHere). textures.ts's riverBuildingArtFor reads
    // this same own-hex river tile to pick which composite (and orientation) to render.
    const river = this.riverSiteAt(at);
    return riverBuildingAllowedHere(type, river?.shape, river?.variant, river?.width);
  }

  placeBuilding(settlementId: string, at: AxialCoord, type: Tile['buildingType']): boolean {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return false;
    // A settlement gets its one longhouse from founding (foundSettlement
    // above), never from placing a building — matches the backend rule in
    // Settlement.PlanBuild (BuildRejection.LonghousePlacementNotAllowed).
    if (type === 'longhouse') return false;
    if (!this.claims(settlement, at)) {
      return false;
    }
    if (!type || !this.hexTakesBuilding(at, type)) return false;
    const tile = this.getTile(at.q, at.r);
    // A soil-bound building (Farm, Crop Mill: wheat; PumpkinFarm: pumpkin) only on its island soil
    // (matches BuildRejection.WrongCropForIslandSoil).
    if (type && !soilAllowsBuilding(type, this.soilForSettlement(settlementId))) {
      return false;
    }
    // A new tower is refused once the settlement holds as many as its
    // longhouse level allows (matches BuildRejection.TowerLimitReached and
    // BuildingCatalogue.MaxTowers). Upgrading a tower never goes through
    // here, so it is never refused for this reason.
    if (type === 'tower' && this.connectedTowerCount(settlementId) >= maxTowers(settlement.level)) {
      return false;
    }
    // A settlement raises one shrine in total, of any god (matches
    // BuildRejection.SettlementAlreadyHasShrine).
    if (type && SHRINE_BUILDING_TYPES.has(type) && this.shrineCoords(settlementId).length >= 1) return false;
    // The n-th Great Storehouse needs n Storage Houses at level 25 (matches
    // BuildRejection.GreatStorehouseNeedsStorageHouses). Upgrades never go through here.
    if (type === 'greatstorehouse') {
      const needed = greatStorehouseStorageHousesNeeded(this.greatStorehouses(settlementId).length);
      const maxed = this.storageHouses(settlementId).filter((h) => h.level >= GREAT_STOREHOUSE_STORAGE_HOUSE_LEVEL).length;
      if (maxed < needed) return false;
    }
    // A wall hex must keep every wall hex drawable (matches BuildRejection.PalisadeWouldBranch/GateNotOnStraight and the terrain
    // refusals): no branch, a gate only on a straight, no river, the sea end on exactly one land wall.
    if ((type === 'palisade' || type === 'palisadegate') && !this.palisadePlacement(at, type === 'palisadegate').ok) return false;
    // A bridge only spans a wide river on ground that is not wasted (matches BuildRejection.BridgeNeedsWideRiver / TerrainNotAllowed).
    if (type === 'bridge' && !this.bridgePlacement(at).ok) return false;
    tile.ownerId = settlementId;
    tile.buildingType = type;
    tile.buildingLevel = 1;
    this.wallRevision++;
    if (type === 'odinstatue') {
      this.settlementOdinLevels.set(settlementId, 1);
      for (const c of this.exploredHexesFor(settlement)) {
        this.explored.add(coordKey(c));
      }
    }
    if (type === 'bogoreworks' || type === 'fishinghut') this.lakePropsDirty = true;
    if (type === 'tower') {
      const towers = this.settlementTowers.get(settlementId) ?? [];
      towers.push({ q: at.q, r: at.r, level: 1 });
      this.settlementTowers.set(settlementId, towers);
      this.syncClaim(settlement);
    }
    return true;
  }

  /**
   * Demo-mode raze from the ring (live mode queues a raze order on the server instead): takes ONE level off the building, like
   * a finished raze order (docs/design/construction-slots.md, "Razing"), instantly like `upgradeBuilding`. Level 1 removes
   * the building; the hex stays with the settlement while it is inside its claim. A Tower or Odin's Statue that keeps a lower
   * level re-derives its claim like a level change; a Tower that is removed drops its satellite disc, so the border shrinks
   * (`syncClaim`), the same as a burnt tower on the server. The Longhouse cannot be razed.
   */
  razeBuilding(settlementId: string, at: AxialCoord): boolean {
    const tile = this.getTile(at.q, at.r);
    if (tile.ownerId !== settlementId || !tile.buildingType || tile.buildingType === 'longhouse') return false;
    const settlement = this.settlements.get(settlementId);
    const nextLevel = (tile.buildingLevel ?? 1) - 1;
    const wasTower = tile.buildingType === 'tower';
    if (nextLevel >= 1) {
      tile.buildingLevel = nextLevel;
      if (wasTower) {
        const tower = this.settlementTowers.get(settlementId)?.find((t) => t.q === at.q && t.r === at.r);
        if (tower) tower.level = nextLevel;
      } else if (tile.buildingType === 'odinstatue') {
        this.settlementOdinLevels.set(settlementId, nextLevel);
      }
      this.wallRevision++;
      if (settlement && (wasTower || tile.buildingType === 'odinstatue')) this.syncClaim(settlement);
      return true;
    }
    if (wasTower) {
      const towers = this.settlementTowers.get(settlementId);
      if (towers) {
        const index = towers.findIndex((t) => t.q === at.q && t.r === at.r);
        if (index !== -1) towers.splice(index, 1);
      }
    }
    if (tile.buildingType === 'odinstatue') this.settlementOdinLevels.delete(settlementId);
    if (tile.buildingType === 'bogoreworks' || tile.buildingType === 'fishinghut') this.lakePropsDirty = true;
    tile.buildingType = undefined;
    tile.buildingLevel = undefined;
    if (settlement && wasTower) this.syncClaim(settlement);
    this.wallRevision++;
    return true;
  }

  /**
   * Whether a "giant tile" (see `giantTiles.ts`) could be placed with its
   * anchor at `at`: all 7 covered hexes (the anchor + its six neighbours,
   * `giantCoverage`) must be dry land the giant's footprint can actually
   * replace — Grass or Forest, matching the demo's home-island terrain, not
   * Sea/Sand/Mountain — and free of any building or existing giant. A spike
   * rule, not the backend's: there is no server-side notion of a giant tile
   * yet (see `Tile.giant`'s own doc comment).
   */
  canPlaceGiant(at: AxialCoord): boolean {
    return giantCoverage(at).every(({ coord }) => {
      const tile = this.getTile(coord.q, coord.r);
      if (tile.terrain !== 'grass' && tile.terrain !== 'forest') return false;
      if (tile.buildingType) return false;
      if (tile.giant) return false;
      return true;
    });
  }

  /**
   * Places a giant tile anchored at `at`, tagging all 7 covered hexes with
   * `Tile.giant` (see that field's own doc comment) and — for a covered hex
   * that was Forest — flattening it to Grass first, so the giant's own art
   * is what actually reads on screen instead of a tree top poking through
   * it. Returns `false` (no mutation) when `canPlaceGiant(at)` would.
   *
   * `orientation` defaults to the anchor tile's own generated orientation
   * (`orientationAt`, same as every other tile) — a giant can be placed in
   * any of the 6, but with no orientation given, "however this hex would
   * already render" is the least surprising default.
   */
  placeGiant(at: AxialCoord, family: GiantFamily = 'giantmountain', orientation?: TileOrientation): boolean {
    if (!this.canPlaceGiant(at)) return false;
    const resolvedOrientation = orientation ?? this.getTile(at.q, at.r).orientation ?? 'SE';
    for (const { coord, part } of giantCoverage(at)) {
      this.tagGiantHex(coord, at, family, resolvedOrientation, part);
    }
    return true;
  }

  /**
   * Demo mode's own giant generation — the local counterpart to the
   * backend's `WorldGenerator` running `GiantGenerator` once per island at
   * world creation. Flood-fills `near`'s whole island
   * (`GIANT_ISLAND_FLOOD_MAX_RADIUS` — see that constant's own doc comment
   * for why this can't reuse `previewIslandTiles`'s tighter crop bound), and
   * if this model hasn't already placed giants for that island
   * (`giantPlacedIslands`, keyed by the island's own lowest-(q, r) tile —
   * the demo has no backend island id to key by instead), runs the shared
   * `placeGiants` core (mirrors `GiantGenerator.PlaceCore`) against it and
   * tags each result via `setGiants`.
   *
   * `islandIndex` has no backend equivalent to borrow in demo mode (there is
   * no island list to index into) — it is derived instead from a hash of the
   * island's own lowest-(q, r) tile, scaled into a large integer range the
   * same way a real per-island index would vary the shrine/tie-break rolls
   * from one island to the next. This is a demo-only stand-in, not a port of
   * anything the backend does with island indices.
   *
   * A no-op if `near` isn't land, if its island has already had giants
   * placed, or if `placeGiants` offers nothing (most demo islands are far
   * smaller than `SmallIslandGiantThreshold`, so this often places nothing
   * at all — see `stores/world.ts`'s `foundStartingSettlement` for where
   * this is called and why it must run before `foundSettlement`).
   *
   * Also traces this island's rivers (`generateRivers`, mirroring the
   * backend's own `RiverGenerator.Generate` call in `WorldGenerator.Generate`)
   * before placing giants, and feeds the real river predicate into
   * `placeGiants` instead of `() => false` — so demo-mode giants avoid
   * rivers exactly like live mode's do. The traced tiles are merged into
   * this model via `addRiverTiles` so the world map/settlement renderers,
   * fog, water mask and river-adjacent building rules all pick them up the
   * same way they already do for live mode's river tiles.
   */
  placeGiantsForIsland(near: AxialCoord, worldSeed: number, wasted = false): void {
    if (!this.isLand(near.q, near.r)) return;

    const islandTiles = floodFillLandmass(near, (c) => this.isLand(c.q, c.r), GIANT_ISLAND_FLOOD_MAX_RADIUS);
    if (!islandTiles || islandTiles.length === 0) return;

    let lowest = islandTiles[0];
    for (const tile of islandTiles) {
      if (tile.q < lowest.q || (tile.q === lowest.q && tile.r < lowest.r)) {
        lowest = tile;
      }
    }

    const islandKey = coordKey(lowest);
    if (this.giantPlacedIslands.has(islandKey)) return;
    this.giantPlacedIslands.add(islandKey);

    const islandIndex = Math.floor(hash2(lowest.q, lowest.r, worldSeed) * 1_000_000);
    const world = { seed: this.seed, generation: this.generation };
    const depthAt = (c: AxialCoord) => (wasted ? wastedDepthAt(c.q, c.r, world) : islandDepthAt(c.q, c.r, world));
    // Green mode's "touches the sea" check is the plain, non-wasted-reveal
    // terrain layer — mirrors `RiverGenerator.Generate`'s own `sampler.IsLand`
    // choice (never `this.isLand`, which folds in a revealed wasted layer
    // `terrainAt` alone knows nothing about).
    const globalIsLand = (c: AxialCoord) => terrainAt(c.q, c.r, world) !== 'sea';
    const {
      rivers: riverTiles,
      bogs: bogTiles,
      inlandLakes: greenInlandLakes,
    } = generateRiversWithBogs(
      islandTiles,
      (c) => this.terrainOf(c.q, c.r),
      depthAt,
      globalIsLand,
      worldSeed,
      islandIndex,
      wasted,
      !wasted,
      undefined,
      // On a version-2 world the rivers start on the peak plan's spring slots and run through its gorges.
      wasted ? null : peakPlanAt(lowest.q, lowest.r, world),
      { bogReach: this.generation.bogReach, bogGuaranteeMinTiles: this.generation.bogGuaranteeMinTiles },
    );
    this.addRiverTiles(riverTiles);
    if (!wasted) this.addPeakPlanAt(lowest);
    // Bogland (placed inside the river pipeline: a river runs through every lake) is terrain from here on, so
    // giants and camps below see it: no giant stands on a bog or a lake, and only plain moss holds a bog camp.
    this.addBogTiles(bogTiles);
    // Water the island encloses that the bog did not fill: a green island's come out of the river pipeline; a wasted island
    // has no bog, so every pocket is one (mirrors `WorldGenerator`'s wasted branch). Added as terrain only after generation below:
    // the backend's giant, camp and endgame generators see that water as sea (its overlay holds bog only), so this must too.
    const inlandLakes = wasted
      ? enclosedWaterTiles(
          islandTiles,
          (c) => terrainAt(c.q, c.r, world) !== 'sea' || wastedTerrainAt(c.q, c.r, world) !== 'sea',
        )
      : greenInlandLakes;
    const plainBog = new Set(bogTiles.filter((t) => t.kind === 'bog').map((t) => coordKey(t)));
    const riverKeys = new Set(riverTiles.map((t) => coordKey(t)));
    const isRiver = (c: AxialCoord) => riverKeys.has(coordKey(c));

    const placements = placeGiants(
      islandTiles,
      (c) => this.terrainOf(c.q, c.r),
      worldSeed,
      islandIndex,
      isRiver,
      wasted,
      // On a version-2 world the mountain giant sits on a range core of the island's peak plan.
      wasted ? null : peakPlanAt(lowest.q, lowest.r, world),
    );
    // `placeGiants` already enforced the real placement rules, so these go
    // through `setGiants` (like the server's giants in live mode), not
    // `placeGiant`: the latter's `canPlaceGiant` spike rule only accepts
    // Grass/Forest, which would silently drop every mountain giant — a
    // mountain giant's footprint has Mountain hexes by construction.
    this.setGiants(
      placements.map((p) => ({
        family: p.family,
        anchor: p.anchor,
        orientation: this.getTile(p.anchor.q, p.anchor.r).orientation ?? 'SE',
      })),
    );

    // Wildlife camps, after giants and before any start position — the backend's
    // own order (`WorldGenerator.Generate`). Same island index and the same
    // river/giant inputs, so a demo island gets the camps a live one would.
    const campPlacements = placeCamps(
      islandTiles,
      (c) => this.terrainOf(c.q, c.r),
      riverTiles,
      placements.map((p) => p.anchor),
      worldSeed,
      islandIndex,
      wasted,
      plainBog,
    );
    this.setCamps(
      campPlacements.map((p) => ({
        family: p.family,
        coord: p.coord,
        level: p.level,
        orientation: p.orientation ?? this.getTile(p.coord.q, p.coord.r).orientation ?? 'SE',
      })),
    );

    // The water camps (whale roads) come after the land ones, from their own sea pass over the whole world's
    // land (wasted islands included): green islands only, like the backend's `CampGenerator.GenerateWhaleRoads`.
    if (!wasted) {
      const whales = placeWhaleRoads(
        islandTiles,
        (c) => terrainAt(c.q, c.r, world) !== 'sea' || wastedTerrainAt(c.q, c.r, world) !== 'sea',
        worldSeed,
        islandIndex,
      );
      this.setCamps(
        whales.map((p) => ({
          family: p.family,
          coord: p.coord,
          level: p.level,
          orientation: p.orientation ?? this.getTile(p.coord.q, p.coord.r).orientation ?? 'SE',
        })),
      );
    }
    // Utgard's wall rings and the Jötun watchtowers (a wasted island with Utgard only), after giants and camps — the backend's
    // own order (`WorldGenerator.Generate`).
    if (wasted) {
      const sites = placeEndgame(
        islandTiles,
        (c) => this.terrainOf(c.q, c.r),
        isRiver,
        placements.map((p) => ({ anchor: p.anchor, family: p.family })),
        new Set(campPlacements.map((p) => coordKey(p.coord))),
        (c) => terrainAt(c.q, c.r, world) !== 'sea' || wastedTerrainAt(c.q, c.r, world) !== 'sea',
        worldSeed,
        islandIndex,
      );
      // Naglfar, the giants' ship, is stored with the island's other camps like the server does (`WorldGenerator`).
      if (sites.naglfar) {
        this.setCamps([
          { family: 'naglfar', coord: sites.naglfar, level: 1, orientation: this.getTile(sites.naglfar.q, sites.naglfar.r).orientation ?? 'SE' },
        ]);
      }
      this.setUtgardWalls(
        sites.walls.map((w) => ({ coord: w.coord, ring: w.ring, piece: w.piece, dir: w.dir, isGate: w.isGate, level: w.level })),
      );
      this.setJotunTowers(
        sites.towers.map((coord) => ({ coord, orientation: this.getTile(coord.q, coord.r).orientation ?? 'SE', level: 2 })),
      );
    }
    this.addInlandLakeTiles(inlandLakes, wasted);
  }

  /**
   * Tags each Utgard wall hex with `Tile.utgardWall`. Live mode feeds it the server's authoritative walls
   * (`IslandResponse.utgardWalls`); demo mode feeds it `placeEndgame` output. Unlike `setCamps` a repeat call overwrites: a wall's
   * level changes as it is breached. Returns whether anything changed, so a caller only forces a redraw for a real change.
   */
  setUtgardWalls(
    walls: { coord: AxialCoord; ring: 'inner' | 'outer'; piece: PalisadePiece; dir: TileOrientation; isGate: boolean; level: number }[],
  ): boolean {
    let changed = false;
    for (const wall of walls) {
      const key = coordKey(wall.coord);
      const next = { ring: wall.ring, piece: wall.piece, dir: wall.dir, isGate: wall.isGate, level: wall.level };
      const known = this.utgardWallByHex.get(key);
      if (known && JSON.stringify(known) === JSON.stringify(next)) continue;
      this.getTile(wall.coord.q, wall.coord.r).utgardWall = next;
      this.utgardWallByHex.set(key, next);
      changed = true;
    }
    return changed;
  }

  /** Tags each Jötun watchtower hex with `Tile.jotunTower` (live: `IslandResponse.jotunTowers`; demo: `placeEndgame`). Overwrites, like `setUtgardWalls`. */
  setJotunTowers(towers: { coord: AxialCoord; orientation: TileOrientation; level: number }[]): boolean {
    let changed = false;
    for (const tower of towers) {
      const tile = this.getTile(tower.coord.q, tower.coord.r);
      if (tile.jotunTower?.orientation === tower.orientation && tile.jotunTower.level === tower.level) continue;
      tile.jotunTower = { orientation: tower.orientation, level: tower.level };
      changed = true;
    }
    return changed;
  }

  /**
   * Tags each camp's hex with `Tile.camp`. Live mode feeds it the server's
   * authoritative camps (`IslandResponse.camps`); demo mode feeds it
   * `placeCamps` output. Idempotent and additive, like `setGiants`: a hex that
   * already has a camp is left untouched. Strength and guard range are derived
   * from the shared family table, so they cannot disagree with the server. Returns whether any camp was added.
   */
  setCamps(camps: { family: string; coord: AxialCoord; level: number; orientation: TileOrientation }[]): boolean {
    let added = false;
    for (const camp of camps) {
      const key = coordKey(camp.coord);
      if (this.campByHex.has(key)) continue;
      added = true;
      const tag: NonNullable<Tile['camp']> = {
        family: camp.family,
        level: camp.level,
        orientation: camp.orientation,
        strong: isStrongCampFamily(camp.family),
        guardRange: campGuardRange(camp.family, camp.level),
      };
      // `getTile` copies it onto the tile once materialised; one already materialised gets it now.
      this.campByHex.set(key, { ...tag, q: camp.coord.q, r: camp.coord.r });
      const tile = this.tiles.get(key);
      if (tile) tile.camp = tag;
      // A camp that fills 7 hexes (Naglfar) is a giant tile: tag its footprint like a giant, so it draws through the giant path.
      const giantFamily = campGiantFamily(camp.family);
      if (giantFamily) {
        for (const { coord, part } of campFootprint(camp.family, camp.coord)) {
          if (!this.giantByHex.has(coordKey(coord))) this.tagGiantHex(coord, camp.coord, giantFamily, camp.orientation, part);
        }
      }
    }
    return added;
  }

  /**
   * Merges the server's live camp states (`GET /worlds/{id}/camps`) onto the tagged camps by
   * q,r. A state for a hex without a camp is ignored. Returns whether anything changed, so the
   * caller only forces a redraw for a real change.
   */
  setCampStates(states: CampStateResponse[]): boolean {
    let changed = false;
    for (const state of states) {
      const key = coordKey(state);
      const known = this.campByHex.get(key);
      if (!known) continue;
      const current = campTagOf(known);
      const next = {
        ...current,
        effectiveLevel: state.effectiveLevel,
        garrison: { ...state.garrison },
        fullGarrison: { ...state.fullGarrison },
        empty: state.empty,
        calmUntil: state.calmUntil,
        aggressive: state.aggressive,
        clears: state.clears,
        removed: state.removed,
        leftover: { ...state.leftover },
      };
      if (JSON.stringify(next) === JSON.stringify(current)) continue;
      this.campByHex.set(key, { ...next, q: state.q, r: state.r });
      const tile = this.tiles.get(key);
      if (tile) tile.camp = next;
      changed = true;
    }
    return changed;
  }

  /**
   * The ford hexes: every bear rapids camp's hex, whether the camp is guarded, cleared or removed (the twin of the backend's
   * `RiverIndex.Fords`). A wide river hex in it is crossable at the stream price (`bridgeRestrictions`).
   */
  fords(): ReadonlySet<string> {
    const fords = new Set<string>();
    for (const [key, camp] of this.campByHex) {
      if (camp.family === 'bearrapids') fords.add(key);
    }
    return fords;
  }

  /** Every tagged camp (live state included once `setCampStates` has run). */
  camps() {
    return [...this.campByHex.values()];
  }

  /**
   * The per-hex work `placeGiant` (demo) and `setGiants` (live) share:
   * tags `coord` as part of `anchor`'s giant footprint and, if it was
   * Forest, flattens it to Grass first so the giant's own art is what
   * actually reads on screen instead of a tree top poking through it — see
   * `placeGiant`'s own doc comment for why that flattening has to happen at
   * all.
   */
  private tagGiantHex(
    coord: AxialCoord,
    anchor: AxialCoord,
    family: GiantFamily,
    orientation: TileOrientation,
    part: GiantPart,
  ) {
    this.overlayRevision++;
    const key = coordKey(coord);
    const giant = { family, anchor, part, orientation };
    // The index is the source of truth: `getTile` and `terrainOf` apply it when they first reach this hex, so tagging
    // materialises nothing (see `giantByHex`). A tile or terrain answer already cached is brought in step here.
    this.giantByHex.set(key, giant);
    const tile = this.tiles.get(key);
    if (tile) this.flattenUnderGiant(tile, giant);
    const terrainK = terrainKey(coord.q, coord.r);
    if (this.terrain.get(terrainK) === 'forest') this.terrain.set(terrainK, 'grass');
  }

  /** Tags `tile` with `giant` and, if it was Forest, flattens it to Grass (see `tagGiantHex`). */
  private flattenUnderGiant(tile: Tile, giant: NonNullable<Tile['giant']>) {
    if (tile.terrain === 'forest') {
      tile.terrain = 'grass';
      delete tile.forestKind;
    }
    tile.giant = giant;
  }

  /**
   * Live mode: tags every hex covered by each of the server's authoritative
   * giants (`IslandResponse.giants`, see `stores/world.ts`) with `Tile.giant`
   * — reuses `placeGiant`'s own covered-hex/forest-flattening logic
   * (`tagGiantHex`), but skips `canPlaceGiant`'s validation entirely: the
   * server is authoritative on where a giant sits (it already enforced its
   * own placement rules at generation time), this client only needs to
   * render it.
   *
   * Idempotent and additive, like every other territory-painting method
   * here: a hex whose `Tile.giant` is already set is left untouched rather
   * than re-tagged every poll (cheap early-out, and avoids re-flattening a
   * tile a player might — in principle — have otherwise touched), and a
   * giant whose anchor hex is already tagged by a *different* anchor is
   * skipped outright rather than partially overwritten (shouldn't happen —
   * the backend's own giants never overlap — but this must never make that
   * worse).
   */
  setGiants(giants: { family: string; anchor: AxialCoord; orientation: TileOrientation }[]) {
    for (const giant of giants) {
      const anchorTag = this.giantByHex.get(coordKey(giant.anchor));
      if (anchorTag && (anchorTag.anchor.q !== giant.anchor.q || anchorTag.anchor.r !== giant.anchor.r)) {
        continue;
      }
      const family = giant.family as GiantFamily;
      for (const { coord, part } of giantCoverage(giant.anchor)) {
        if (this.giantByHex.has(coordKey(coord))) continue;
        this.tagGiantHex(coord, giant.anchor, family, giant.orientation, part);
      }
    }
  }

  /**
   * Bumps a building's level by one — demo mode's own upgrade path
   * (`SettlementView.upgrade`), the local counterpart to a real build order
   * completing server-side (`applyServerSnapshot`). A Longhouse upgrade
   * grows the settlement's own level (and so its centre disc); a Tower
   * upgrade grows that tower's own satellite disc — both re-claim
   * afterward, the same way `applyServerSnapshot` does for a live-mode
   * level-up, so a demo-mode upgrade of either actually extends the realm
   * border rather than only changing the sprite.
   */
  upgradeBuilding(settlementId: string, at: AxialCoord): boolean {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) return false;
    const tile = this.getTile(at.q, at.r);
    if (tile.ownerId !== settlementId || !tile.buildingType) return false;

    const nextLevel = (tile.buildingLevel ?? 1) + 1;
    tile.buildingLevel = nextLevel;
    this.wallRevision++;

    if (tile.buildingType === 'longhouse') {
      settlement.level = nextLevel;
    } else if (tile.buildingType === 'tower') {
      const towers = this.settlementTowers.get(settlementId) ?? [];
      const existing = towers.find((t) => t.q === at.q && t.r === at.r);
      if (existing) existing.level = nextLevel;
      else towers.push({ q: at.q, r: at.r, level: nextLevel });
      this.settlementTowers.set(settlementId, towers);
    } else if (tile.buildingType === 'odinstatue') {
      this.settlementOdinLevels.set(settlementId, nextLevel);
    } else {
      // Every other building type levels up cosmetically only — it has no
      // claim-radius contribution to re-derive (see BuildingDefinition.ClaimRadius).
      return true;
    }

    this.syncClaim(settlement);
    this.exploreRealm(settlement);
    return true;
  }

  /** Demo mode: registers one cosmetic cart — see `acceptTradeOffer` and `CartShipment`'s own doc comment. */
  addCartShipment(shipment: CartShipment) {
    this.cartShipments.set(shipment.id, shipment);
  }

  /**
   * Live mode: replaces the whole set of in-transit carts with a freshly
   * fetched one — see `stores/world.ts`'s `refreshTradeAsync`. Unlike
   * `addCartShipment`, this is a full swap rather than a merge: the backend
   * response is already the complete, authoritative list for this
   * settlement, so a cart that dropped out (delivered, or the request
   * simply didn't include it) should disappear immediately rather than
   * linger until its own `etaAt` expires.
   */
  setCartShipments(shipments: CartShipment[]) {
    this.cartShipments = new Map(shipments.map((s) => [s.id, s]));
  }

  listCartShipments(): CartShipment[] {
    const now = Date.now();
    for (const [id, cart] of this.cartShipments) {
      if (cart.etaAt < now - 5000) this.cartShipments.delete(id);
    }
    return [...this.cartShipments.values()];
  }

  /**
   * Demo mode's client-only stand-in for `POST .../trade-offers`: validates
   * the same ratio corridor the backend enforces (`lib/trade/tradeRatio.ts`)
   * and escrows the offered goods out of `resources` immediately, exactly
   * like `TradeService.PostOfferAsync` does server-side. Throws
   * `DemoTradeError` (mirroring `ApiError.problem.rejection`) on rejection.
   */
  postTradeOffer(
    settlementId: string,
    offeredResource: ResourceKind,
    offeredAmount: number,
    requestedResource: ResourceKind,
    requestedAmount: number,
    guildOnly: boolean,
  ): DemoTradeOffer {
    const settlement = this.settlements.get(settlementId);
    if (!settlement) throw new DemoTradeError('SettlementNotFound');

    const rejection = validateTradeRatio(
      offeredResource,
      offeredAmount,
      requestedResource,
      requestedAmount,
      guildOnly,
    );
    if (rejection) throw new DemoTradeError(rejection);

    if (settlement.resources[offeredResource] < offeredAmount) {
      throw new DemoTradeError('NotEnoughResources');
    }

    settlement.resources[offeredResource] -= offeredAmount;

    const offer: DemoTradeOffer = {
      id: `offer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      posterSettlementId: settlementId,
      posterName: settlement.name,
      offeredResource,
      offeredAmount,
      requestedResource,
      requestedAmount,
      guildOnly,
      state: 'open',
      postedAt: Date.now(),
    };
    this.demoTradeOffers.set(offer.id, offer);
    return offer;
  }

  /** Open offers not posted by `excludeSettlementId` — the demo "trade board" (mirrors `GET .../board`). */
  listOpenTradeOffers(excludeSettlementId: string): DemoTradeOffer[] {
    return [...this.demoTradeOffers.values()].filter(
      (o) => o.state === 'open' && o.posterSettlementId !== excludeSettlementId,
    );
  }

  /** This settlement's own offers, any state, most recent first (mirrors `GET .../mine`). */
  listMyTradeOffers(settlementId: string): DemoTradeOffer[] {
    return [...this.demoTradeOffers.values()]
      .filter((o) => o.posterSettlementId === settlementId)
      .sort((a, b) => b.postedAt - a.postedAt);
  }

  /** Withdraws an open offer and refunds its escrow — mirrors `CancelOfferAsync`. */
  cancelTradeOffer(offerId: string, settlementId: string): DemoTradeOffer {
    const offer = this.demoTradeOffers.get(offerId);
    if (!offer) throw new DemoTradeError('OfferNotFound');
    if (offer.posterSettlementId !== settlementId) throw new DemoTradeError('NotYourOffer');
    if (offer.state !== 'open') throw new DemoTradeError('OfferNotOpen');

    const settlement = this.settlements.get(offer.posterSettlementId);
    if (settlement) settlement.resources[offer.offeredResource] += offer.offeredAmount;

    offer.state = 'cancelled';
    return offer;
  }

  /**
   * Demo mode's stand-in for `POST /trade-offers/{id}/accept`. Real trades
   * dispatch two shipments that travel over real game time (see the
   * backend's `ShipmentResponse`); the demo simulation has no travel loop to
   * hang a cart's ETA off of, so it settles synchronously — both
   * settlements' resources update immediately and the offer goes straight
   * to 'delivered' rather than 'accepted'. This is a deliberate
   * simplification (there is nothing for a "Shipments" list to show in demo
   * mode), not a bug. The seeded rival settlement (`DEMO_RIVAL_SETTLEMENT_ID`)
   * is never registered, so it has no `resources` to credit — only the real
   * (player) side of the trade actually moves stock either way.
   */
  acceptTradeOffer(offerId: string, acceptorSettlementId: string): DemoTradeOffer {
    const offer = this.demoTradeOffers.get(offerId);
    if (!offer) throw new DemoTradeError('OfferNotFound');
    if (offer.state !== 'open') throw new DemoTradeError('OfferNotOpen');
    if (offer.guildOnly) throw new DemoTradeError('GuildOnlyOffer');
    if (offer.posterSettlementId === acceptorSettlementId) throw new DemoTradeError('OwnOffer');

    const acceptor = this.settlements.get(acceptorSettlementId);
    if (!acceptor) throw new DemoTradeError('SettlementNotFound');
    if (acceptor.resources[offer.requestedResource] < offer.requestedAmount) {
      throw new DemoTradeError('NotEnoughResources');
    }

    acceptor.resources[offer.requestedResource] -= offer.requestedAmount;
    acceptor.resources[offer.offeredResource] += offer.offeredAmount;

    const poster = this.settlements.get(offer.posterSettlementId);
    if (poster) poster.resources[offer.requestedResource] += offer.requestedAmount;

    offer.state = 'delivered';

    // Issue #46 phase 3: the trade itself settles synchronously (see this
    // method's own doc comment), but a cart still departs cosmetically so
    // the map/e2e has something to render — see `DEMO_CART_TRAVEL_MS`.
    const from = poster ?? { q: acceptor.q + DEMO_RIVAL_CART_OFFSET.q, r: acceptor.r + DEMO_RIVAL_CART_OFFSET.r };
    const now = Date.now();
    this.addCartShipment({
      id: `cart_${offer.id}`,
      fromQ: from.q,
      fromR: from.r,
      toQ: acceptor.q,
      toR: acceptor.r,
      departedAt: now,
      etaAt: now + DEMO_CART_TRAVEL_MS,
      cargoResource: offer.offeredResource,
      cargoAmount: offer.offeredAmount,
    });

    return offer;
  }

  /** Advances resource stockpiles by elapsed real time. Call from a game loop, not from Vue. */
  tick(nowMs = performance.now()) {
    const dtHours = (nowMs - this.lastTick) / 1000 / 3600;
    this.lastTick = nowMs;
    if (dtHours <= 0) return;
    for (const settlement of this.settlements.values()) {
      const res = settlement.resources;
      const rate = settlement.rates;
      const cap = this.storageCapForDisplay(settlement.id);
      res.wood = Math.min(cap.wood, res.wood + rate.wood * dtHours);
      res.stone = Math.min(cap.stone, res.stone + rate.stone * dtHours);
      res.food = Math.min(cap.food, res.food + rate.food * dtHours);
      res.iron = Math.min(cap.iron, res.iron + rate.iron * dtHours);
    }
  }
}
