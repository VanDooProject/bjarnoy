import { defineStore } from 'pinia';
import { markRaw } from 'vue';
import { openEventStream, type EventStream } from '../api/eventStream';
import { createRenownProjection } from '../lib/economy/renown';
import type { Camera } from '../lib/map/camera';
import { IslandSet, ISLAND_VIEW_DEBOUNCE_MS, islandsInView } from '../lib/map/islandSubscription';
import { RerunGate } from '../lib/rerunGate';
import { createPushDispatcher, type PushDispatcher } from '../lib/push/pushDispatcher';
import { serverNow } from '../lib/time/serverClock';
import { nextTrailCrossingMs, type TrailLeg } from '../lib/map/fog/fogTrail';
import { useReportsStore } from './reports';
import { api, ApiError, isSettlementNotFound, isTerrainChunkNotFound, isWorldNotFound } from '../api/client';
import { apiErrorMessage, rejectionCodeOf } from '../i18n/apiErrors';
import { i18n } from '../i18n';
import { missionName } from '../i18n/catalogueNames';
import type {
  ArmyResponse,
  BuildOrderResponse,
  GuestArmySummary,
  IslandResponse,
  IslandTerrainResponse,
  PlacedBuildingResponse,
  RuneInstanceResponse,
  SettlementSummary,
  ShipmentResponse,
  TradeOfferResponse,
  TrainingOrderResponse,
  FeastOfferResponse,
  FeastResponse,
  ForeignArmyResponse,
  QuestResponse,
  RenownResponse,
  SettlementResponse,
  UnitStackResponse,
  GarrisonSpotResponse,
  WorldMovementResponse,
  WorldSummaryResponse,
  OwnBuildOrders,
  ResourceLine,
} from '../api/types';
import { DEMO_MODE } from '../config';
import type { TrainingSplit } from '../lib/units/trainingEconomy';
import { useAuthStore } from './auth';
import { usePlayerStore } from './player';
import type { AxialCoord } from '../lib/hex/coords';
import {
  buildAttackDispatchRequest,
  buildHuntDispatchRequest,
  buildFieldOrderRequest,
  buildFoundDispatchRequest,
  buildCampDispatchRequest,
  buildMoveDispatchRequest,
  buildSupportDispatchRequest,
  dispatchTargetCoord,
  isFieldOrderMidMarch,
  isHuntUnit,
  wouldExceedWaypointLimit,
  maxAffordableProvisions,
  shipsCouldCarry,
} from '../lib/units/armyDispatch';
import { CAMP_BUILDERS_PER_CAMP, SETTLERS_PER_FOUNDING } from '../lib/founding';
import { isSandCampFamily, isWaterCampFamily } from '../lib/map/campPlacement';
import { isAttackableSettlement } from '../lib/map/siegeRules';
import { useUnitCatalogueStore } from './unitCatalogue';
import { stackCounts } from '../lib/units/fieldOrderFeasibility';
import { homeSourceId, isHomeSourceId, missionFor, type SendRealm } from '../lib/units/sendSources';
import { fieldOrderMissionOptions, foundingArmiesStandingAt, foundingSources, isFoundingMission, minLeaving, type FoundingMission } from '../lib/units/foundingSources';
import { allocateFromSpots, toDispatchFrom } from '../lib/units/garrisonSpots';
import { DemoTradeError, WorldModel } from '../lib/map/WorldModel';
import { evaluateDemoQuests, questBit } from '../lib/quests';
import { useConnectionStatusStore } from './connectionStatus';
import { fogPerfStats } from '../lib/map/fog/fogPerfStats';
import { buildDemoFogMask, demoMaskBounds } from '../lib/map/fog/demoFogMask';
import { FogCoverage, type FogCoverageLookup, type FogOverviewPixels } from '../lib/map/fog/fogCoverage';
import {
  FOG_CHUNK_SIZE,
  FogChunkCache,
  fogWindowFor,
  rangeContains,
  rangesEqual,
  stitchWindow,
  windowBounds,
  worldChunkRange,
  chunkOfTexel,
  type ChunkRange,
} from '../lib/map/fog/fogChunks';
import { decodeChunkPng, decodeMaskPng, pixelsToBitmap } from '../lib/map/fog/fogChunkCodec';
import { maskBounds, toTexel, type MaskBounds } from '../lib/map/fog/fogMaskLayout';
import { DEFAULT_GENERATION, enumerateIslands } from '../lib/map/worldGenerator';
import type { PalisadePiece } from '../lib/map/palisadeTiles';
import { constructionDialsFromQueue, type ConstructionDial } from '../lib/map/constructionDial';
import type { CartShipment, ResourceKind, Resources, Settlement, Tile, TileOrientation } from '../lib/map/types';
import { emptyResources } from '../lib/map/types';
import { isPendingOrder, makePendingOrder, nextUpgradeLevel } from '../lib/hud/pendingBuild';

// Demo mode has no backend to push anything: its fog mask is re-baked from the client-side model on this interval. Live mode polls nothing
// (everything the HUD shows arrives through the push stream; `startEventStream`).
const DEMO_FOG_POLL_MS = 4000;

// Two refetches of the fog window for an army's trail are at least this far apart (`armFogTrailTimer`).
const FOG_TRAIL_MIN_GAP_MS = 1000;
// The trail refetch goes out this long after the crossing, so it reaches the server once the army stands on the new hex even with
// the rest of the clock offset's error and the request's own travel time (`armFogTrailTimer`).
const FOG_TRAIL_AFTER_CROSSING_MS = 250;

// Keys of the background polls (`trackPoll`) that are still running.
const pollsInFlight = new Set<string>();
// Keys whose push event arrived while their refresh was running: that refresh may have read before the change, so it runs again.
const pollsStale = new Set<string>();

// The open push stream and the dispatcher that coalesces its events; both null while the HUD sync is stopped.
let eventStream: EventStream | null = null;
let pushDispatcher: PushDispatcher | null = null;
// The islands this page session has shown (and the player's own): what the push stream and the world reads subscribe to.
// Plain module state like the stream itself; `islandViewTimer` debounces `noteCameraView`.
const islandSet = new IslandSet();
/** The last successful rival and own building reads: the model replaces the whole set, so each refresh re-applies both. */
let lastRivalBuildings: Awaited<ReturnType<typeof api.listRivalBuildings>> | null = null;
let lastOwnBuildings: Awaited<ReturnType<typeof api.listOwnBuildings>> | null = null;
let islandViewTimer: ReturnType<typeof setTimeout> | undefined;
// False until the first camera frame of the world is noted; that one is taken at once, later ones are debounced.
let islandViewSeen = false;
// The stream a grown island set replaced, still open until the new one delivers its first event (`startEventStream`).
let retiringStream: EventStream | null = null;
/** Counts `startHudSync`/`stopHudSync` calls: a stream waiting to open belongs to the sync that is still the latest. */
let hudSyncGeneration = 0;
/** The last renown the server reported; `syncHud` projects the shown total from it, frozen while the world's clock is. */
const renownProjection = createRenownProjection();

// The `bootstrapLiveWorld` run in flight. A direct load of a modal route has two callers at once (the modal's own view and the
// map behind it); a second, parallel run would build a second WorldModel over the one the first restored a settlement into.
let liveBootstrap: Promise<void> | null = null;

/**
 * What the send picker needs of one of the player's realms other than the open one: its home garrison (and the spots it stands at),
 * the food a dispatch from it can load and its buildings (where a land army leaves from). Its armies out in the field are in `ownArmies`.
 */
export interface SendPickerTarget {
  mission?: 'attack' | 'hunt' | 'found' | 'setupcamp';
  /** An attack's target settlement. */
  targetSettlementId?: string;
  /** A hex of the player's own realm: that realm moves there, its other realms go as support to the garrison spot `targetBuildingCoord`. */
  targetRealmId?: string;
  targetBuildingCoord?: AxialCoord;
}

export interface OtherRealmSnapshot {
  realmId: string;
  name: string;
  garrison: UnitStackResponse[];
  garrisonSpots: GarrisonSpotResponse[];
  buildings: PlacedBuildingResponse[];
  availableFood: number;
  /** What the realm has free to spend (a beach camp's cost is loaded from it). */
  available: ResourceLine;
}

// How long the camera has to sit still before a viewport that left the loaded
// fog window triggers a refetch (map-fog-v2.md §3: chunks are fetched "as the
// camera moves", debounced — a fast pan across many chunks is one request at
// the end of it, not one per chunk boundary crossed).
const FOG_VIEWPORT_DEBOUNCE_MS = 150;

// The decoded chunks behind the fog window, and the pending viewport-refetch
// timer. Module scope, not Pinia state: neither is app state Vue needs to
// proxy (a cache of pixel buffers, a timer handle), same reasoning as
// `fogMaskBitmap`'s markRaw.
const fogChunkCache = new FogChunkCache();
let fogViewportTimer: ReturnType<typeof setTimeout> | null = null;
// The overview fetch's own `ETag` and in-flight guard — same module-scope reasoning.
let fogOverviewEtag: string | null = null;
const fogOverviewGate = new RerunGate();
// The timer that refetches the fog window at the next edge crossing of an army of the player's (or a guildmate's) inside it
// (`armFogTrailTimer`), when it last ran, whether the HUD sync is running (a store used without one arms nothing), and whether a push
// event arrived while a fetch was in flight (that fetch may have read before the change: it runs once more).
let fogTrailTimer: ReturnType<typeof setTimeout> | null = null;
let fogTrailLastAt = 0;
let fogTrailActive = false;
const fogMaskGate = new RerunGate();
// What `FogCoverage` is rebuilt from whenever either the chunk window or the overview changes (`applyFogCoverage`): the
// window's bounds + stitched pixels and the decoded overview. Module scope for the same reason as the chunk cache.
let fogWindowPixels: { bounds: MaskBounds; pixels: Uint8ClampedArray } | null = null;
let fogOverviewPixels: FogOverviewPixels | null = null;

// Demo mode's seed — kept as its own constant since both the initial
// `WorldModel` below and its island labels have to agree on it. The e2e suite
// founds on this seed's landfall and needs sand in the level-1 realm and coastal
// water within the level-8 one (SettlementPage.findHex), and open sea in view of
// the settlement (water-shader.spec). 20260824 lost all three when the
// island-density change moved its landfall inland, and 20260830 when the bog
// guarantee did (demo founding re-runs findLandfall after placing the island's
// giants, which pushed it to 58,244); 20260831 founded on the coast at 51,48 until removing the bog gap fill
// moved its landfall 15 hexes inland (39,87); 20260905 founds on the coast at 56,-3.
const DEMO_SEED = 20260905;

/**
 * Discriminated result of `refreshPlotSuggestion`, replacing the bare
 * `boolean` it used to return. `GET /worlds/{id}/plot-suggestion` can 409
 * with two distinct rejections (`PlotSuggestionRejection.AlreadyFounded`/
 * `NoPlotAvailable` — see `WorldEndpoints.GetPlotSuggestion`), and letting
 * either escape as an uncaught `ApiError` is exactly landing-page-defects.md
 * L7's root cause #1: it aborted `LandingView.onMounted`/`refreshPreview`
 * partway through, leaving `previewCoord` (and thus the canvas) empty
 * forever with no way to recover. `'ok'.changed` keeps the original
 * boolean's meaning — whether the pinned plot moved since the last call, so
 * a poll loop only needs to re-centre the camera when it actually did.
 */
export type PlotSuggestionOutcome =
  | { kind: 'ok'; changed: boolean }
  | { kind: 'alreadyFounded'; settlementId: string }
  | { kind: 'noPlotAvailable' };

/**
 * Thrown by `foundStartingSettlementLive` when its own pre-flight
 * `refreshPlotSuggestion` call (re-requested right before founding — see
 * that method's own comment) discovers the backend already has a
 * settlement for this owner. This is the common path for L7's "AlreadyFounded"
 * case: it happens before the founding POST is even sent. The founding POST
 * itself can *also* 409 with `FoundingRejection.AlreadyFounded` in a narrow
 * race (state changed between the preflight and the POST) — but unlike the
 * plot-suggestion endpoint, `SettlementEndpoints.Problem` doesn't attach an
 * `existingSettlementId` to that one, so that race still surfaces as a plain
 * `ApiError` rather than this type. Carrying the id here lets
 * `LandingView.foundHere`'s catch recover (mark founded, restore the
 * settlement, navigate) without a second round trip.
 */
export class AlreadyFoundedError extends Error {
  readonly settlementId: string;
  constructor(settlementId: string) {
    super('AlreadyFounded');
    this.settlementId = settlementId;
  }
}

/**
 * Demo mode's `WorldModel`, pre-labelled with dummy island names (issue: the
 * world map showed no island names at all in demo). A live world instead
 * gets its real names from the backend and calls `setIslands` itself once
 * `GET /worlds/{id}/islands` answers (see this file's `init` action) — this
 * only covers the no-backend-to-ask demo case.
 */
function buildDemoModel(): WorldModel {
  const model = new WorldModel(DEMO_SEED);
  if (DEMO_MODE) {
    model.setIslands(enumerateIslands({ seed: DEMO_SEED, generation: DEFAULT_GENERATION }, DEFAULT_GENERATION.worldRadius));
  }
  return model;
}

// The WorldModel instance itself is `markRaw`-ed: it's a plain class meant
// to be mutated directly by the renderer's render loop, not walked by Vue's
// reactivity proxy. Only the small `hud` summary below is reactive, and it
// is refreshed on a slow interval (1s) rather than on every resource tick.
export const useWorldStore = defineStore('world', {
  state: () => ({
    model: markRaw(buildDemoModel()),
    selectedSettlementId: null as string | null,
    /** Live mode: every member of the selected settlement's linked realm (oldest first, incl. itself); empty until the first read. */
    linkedMemberIds: [] as string[],
    /** Demo mode only: bitmask of the onboarding quests already claimed (the server keeps this in live mode). */
    demoClaimedQuests: 0,
    /**
     * Live mode: the build queues of the player's realms other than the open one (`GET /worlds/{id}/own-build-orders`, one row
     * per realm), refreshed with the world settlements. The open settlement's own queue is `hud.queue`; `constructionDials` merges both.
     */
    otherBuildOrders: [] as OwnBuildOrders[],
    /** `Date.now()` at which `otherBuildOrders` was read: the base its `completesInSeconds` are measured from. */
    otherBuildOrdersFetchedAt: 0,
    /** Live mode: the player's settlements in this world (`GET /worlds/{id}/settlements/mine`), the header's realm switcher reads them. */
    myRealms: [] as SettlementSummary[],
    // Set by WorldMapView (`setWorldMapActive`) so `refreshWorldSettlements`
    // knows it's safe to paint every rival's territory — the world map is
    // the one legitimate place that shows the whole world, unlike the
    // landing/settlement preview which must stay scoped to one island.
    worldMapActive: false,
    // The backend-owned plot suggestion (`refreshPlotSuggestion`) — the
    // landing page's pinned plot plus its advisory alternatives. Null before
    // the first successful request, or once a settlement has been founded.
    plotSuggestion: null as {
      islandId: string;
      plot: AxialCoord;
      alternatives: AxialCoord[];
      reserved: boolean;
      reservedUntil: string | null;
    } | null,
    hud: {
      resources: emptyResources() as Resources,
      rates: emptyResources() as Resources,
      // Issue #16 header: storage cap per resource, so each pill can show a
      // "current / cap" and a fill-progress bar like the reference — see
      // `WorldModel.storageCapForDisplay`.
      storageCap: emptyResources() as Resources,
      // Issue #158: earmarked for the premium waiting build queue — still
      // counted in `resources`/`storageCap`, but unspendable on anything
      // voluntary. `available` is `resources` minus `reserved`, floored at
      // zero, and is what every spend-affordability check (build, train,
      // trade, dispatch) should read instead of `resources` directly. Both
      // always zero in demo mode — there is no reservation concept in the
      // local WorldModel.
      reserved: emptyResources() as Resources,
      available: emptyResources() as Resources,
      // Issue #158: construction-slot summary for BuildQueuePanel's header
      // and BuildingModal's affordability/queue-state copy.
      // `maxWaitingOrders === 0` means no waiting queue (no premium and no
      // extra queue slots on the account). Demo mode reports a fixed 2-slot, no-waiting
      // `towerLimit`/`towersHeld` are the server's realm numbers for the tower
      // lock; demo mode reads its local model instead.
      // settlement (longhouse level 1, non-premium) since the local
      // WorldModel places buildings instantly and has no queue at all.
      construction: { slots: 2, slotsUsed: 0, maxWaitingOrders: 0, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 0 },
      settlementName: '',
      level: 1,
      // Issue #16: population, wired the same way as the other resources —
      // current/max stock plus a rate. See `WorldModel.populationFor`.
      population: { current: 0, max: 0, rate: 0 },
      // zip 6a: landing-page onboarding needs "how many buildings has the
      // player actually placed" — derived from the model itself (the
      // longhouse counts as the first) rather than a separately tracked
      // counter that could drift from what's really on the ground.
      buildingsPlaced: 0,
      // zip 6a follow-up: the guided onboarding checklist needs to know
      // *which* building types are standing (not just how many) so either
      // guided type can be ticked off regardless of build order — see
      // `WorldModel.listPlacedBuildings`. Unlike `hud.buildings` below, this
      // is populated in both demo and live mode, since onboarding runs in
      // both.
      placedBuildingTypes: [] as Tile['buildingType'][],
      // The selected settlement's territory size (WorldModel.claimedHexCount)
      // — refreshed here alongside buildingsPlaced rather than read directly
      // off `model` in a computed, since `model` is `markRaw` and a Tower
      // levelling up (or a Longhouse levelling up) changes nothing Vue
      // tracks, so a direct read would freeze at its first-render value.
      claimedHexes: 0,
      // Full placed-building list (type/level/coord) for the selected live
      // settlement, refreshed alongside everything else in
      // `refreshLiveSettlement` — TrainingModal.vue's own coastal check needs
      // the player's Tower positions/levels to mirror the backend's
      // multi-disc `Settlement.Claims` (see `lib/map/shoreline.ts`'s
      // `hasShoreline`/`claimDiscsForSettlement`), which `WorldModel` itself
      // doesn't retain per-settlement (it only ever renders buildings onto
      // tiles — see `WorldModel.applyServerSnapshot`). Always empty in demo
      // mode, same as `hud.garrison`/`hud.trainingQueue` above.
      buildings: [] as PlacedBuildingResponse[],
      // zip 9: "real-time elements: build queue countdowns" — a snapshot of
      // the backend's queue plus when it was fetched, so BuildQueuePanel can
      // count each order down locally between polls instead of only
      // refetching. Always empty in demo mode: the local
      // WorldModel places buildings instantly and has no queue to show.
      queue: [] as BuildOrderResponse[],
      queueFetchedAt: 0,
      // X8: the last *confirmed* spend (a build that was accepted / placed),
      // as an explicit event for the resource bar's tick-down — never derived
      // from watching `resources`, which also moves with every production
      // tick. `cost` holds only the resources that really dropped.
      lastSpend: null as { cost: Partial<Resources>; at: number } | null,
      // Trade system (PR 2): live-mode-only snapshots of the trade board,
      // this settlement's own offers, and its shipments — see
      // `refreshTradeAsync`. Always empty in demo mode; the trade UI (removed until
      // trade is redesigned) read `WorldModel`'s own demo trade offers directly there instead (there
      // are no shipments to show in demo mode at all — see
      // `WorldModel.acceptTradeOffer`'s doc comment).
      tradeBoard: [] as TradeOfferResponse[],
      myTradeOffers: [] as TradeOfferResponse[],
      shipments: [] as ShipmentResponse[],
      // Issue #40 phase 1: garrison (who's standing at this settlement) and
      // the training queue, fetched/refreshed the same way as buildings/
      // queue above. Always empty in demo mode — there is no local
      // WorldModel concept of trained units yet, only the live backend's.
      garrison: [] as UnitStackResponse[],
      // The same garrison split by the spot it stands at (longhouse first); the dispatch takes its units from these.
      garrisonSpots: [] as GarrisonSpotResponse[],
      trainingQueue: [] as TrainingOrderResponse[],
      trainingQueueFetchedAt: 0,
      // Town Square feast (economy.md section 6): the running feast and what
      // the next one costs and grants. Both empty in demo mode — the local
      // WorldModel has no renown or feasts, only the live backend does.
      feast: null as FeastResponse | null,
      nextFeast: null as FeastOfferResponse | null,
      feastFetchedAt: 0,
      // Onboarding quests (economy.md section 7): live mode mirrors
      // `SettlementResponse.quests`; demo mode evaluates the same list locally
      // in `syncHud` (`lib/quests.ts`) against `demoClaimedQuests`.
      quests: [] as QuestResponse[],
      // The account's renown progress (Town Square modal); null in demo mode
      // and until the first live read.
      renown: null as RenownResponse | null,
      // Issue #53: a settlement's rune inventory, refreshed the same way as
      // the build queue above — always empty in demo mode, since shrines and
      // runes have no local WorldModel simulation, only the live backend.
      runes: [] as RuneInstanceResponse[],
      /** Increments every syncHud tick (1s) — a cheap reactive dependency for countdown displays. */
      tick: 0,
    },
    // Issue #40 phase 2: armies belonging to the current settlement — an
    // `Army` record only exists once dispatched (it's folded back into the
    // settlement's plain `garrison` and deleted the moment it arrives home —
    // see `ArmyService.SettleAndFoldAsync`), so this list never contains a
    // "home garrison as an army" entry; it's home/in-transit/returning/
    // supporting dispatched bodies only. Always empty in demo mode, same as
    // `hud.garrison`/`hud.trainingQueue` above.
    armies: [] as ArmyResponse[],
    armiesFetchedAt: 0,
    // Every army of the player in this world, any realm and the ones without a home (`GET /worlds/{id}/armies`); `armies` is the
    // open realm's share of it. The other realms' armies in the send picker come from here. Always empty in demo mode.
    ownArmies: [] as ArmyResponse[],
    // The player's other realms (live mode, one row per realm besides the open one): the garrison the send picker
    // offers as a source. Refetched on the settlement event (units moving in or out of a garrison publish it); always empty in demo mode (one settlement).
    otherRealms: [] as OtherRealmSnapshot[],
    // Issue #40 phase 4: guest (Support) armies currently stationed at this
    // settlement — the host's read-only view, cut from `GET /worlds/{id}/armies`
    // and refetched with `armies` (see `refreshArmies` below). Always empty in demo mode.
    guestArmies: [] as GuestArmySummary[],
    guestArmiesFetchedAt: 0,
    // Other players' marching armies inside our sight (from `GET /worlds/{id}/armies`), refetched with `armies`. Drawn as
    // markers in their owner's colour, never selectable; always empty in demo mode.
    foreignArmies: [] as ForeignArmyResponse[],
    // The army currently shown selected in ArmyPanel.vue — its live route is
    // drawn on the map (HexMapRenderer.setArmyOverlay) while selected. Not a
    // computed getter: selection persists across `refreshArmies` polls by id.
    selectedArmyId: null as string | null,
    // Bumped when a camp-state refresh changed something the map draws (MapView watches it).
    campStatesVersion: 0,
    // Waypoint-editing / dispatch-composition state — see `startDispatch`/
    // `addWaypoint`/`confirmDispatch`. `null` while no dispatch is being
    // composed; SettlementView threads this into SettlementCanvas's
    // onHexClick to switch it into "clicking adds a waypoint" mode instead
    // of opening the usual ring menu.
    dispatchDraft: null as {
      unitCounts: Record<string, number>;
      route: AxialCoord[];
      provisions: number;
      submitting: boolean;
      error: string | null;
      // Issue #40 phase 3: 'move' keeps phase 2's free-hex-destination
      // behaviour (last clicked hex = destination); 'attack' reuses the same
      // waypoint-editing route but every clicked hex is just a waypoint —
      // the backend always resolves an attack's real destination to
      // `targetSettlementId`'s own hex, never a clicked one (see
      // `buildAttackDispatchRequest`'s own comment). 'support' (issue #40
      // phase 4) is shaped identically to 'attack' — a target settlement plus
      // optional waypoints — see `buildSupportDispatchRequest`.
      // 'hunt' targets a wildlife camp's hex (`targetCamp`); the route holds only intermediate waypoints.
      // 'found' is move-shaped (the route's last hex is where the settlement is founded) and carries the fixed five settlers.
      mission: 'move' | 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp';
      targetSettlementId: string | null;
      targetCamp: { q: number; r: number } | null;
      // Issue #40 phase 5: the coordinate of a building within the target
      // settlement a Catapult-carrying Attack would prefer to hit — a
      // *preference*, not a guarantee (see `buildAttackDispatchRequest`'s own
      // comment). A fleet Attack must always name one (a building on the
      // target's shore): the fleet sails to it and only it can be damaged. `null` means "no preference", the same as never having
      // picked one. Always `null` outside `mission: 'attack'` — a Move/Support
      // dispatch has no battle to apply it in (see `setDispatchMission`).
      targetBuildingCoord: { q: number; r: number } | null;
      // The realm whose garrison the units leave from (an `otherRealms` entry); null is the open realm.
      sourceRealmId: string | null;
    } | null,
    // Issue #156 phase 1: waypoint-editing state for an army already out in
    // the field, given a "move on"/"append goal" order — same click-to-plot
    // flow as `dispatchDraft` (mutually exclusive with it on the same
    // canvas, see SettlementView.vue's `onHexClick`), but scoped to a single
    // existing `armyId` rather than a garrison selection. `null` while no
    // field order is being composed.
    fieldOrderDraft: null as {
      armyId: string;
      route: AxialCoord[];
      submitting: boolean;
      error: string | null;
      // What the order is for. The ArmyPanel "Move on"/"Append goal" flow is a plain 'move'; the send picker (`sendPicker`) also
      // sends a field army to attack, support or hunt. An attack/support names its target settlement and its route only holds
      // waypoints (the server derives the destination); a move/hunt route ends on the destination (a hunt's: the camp's hex).
      mission: 'move' | 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp';
      targetSettlementId: string | null;
      // A fleet's attack must name the shore building it sails to, a land attack may prefer one for its siege engines.
      targetBuildingCoord: AxialCoord | null;
      // The units that leave: a standing army can be split. `null` sends the whole army (always, for one still marching).
      units: Record<string, number> | null;
    } | null,
    // The "Send army here" / Attack / Support / Hunt source picker (SendArmyPicker.vue): which target the player tapped in the ring
    // menu and which source (`'home'` or a field army's id) is selected. Selecting a field army composes its order in
    // `fieldOrderDraft`; selecting home hands over to a dispatch draft, which closes the picker. `null` while no picker is open.
    sendPicker: null as {
      mission: 'move' | 'attack' | 'hunt' | 'found' | 'setupcamp';
      coord: AxialCoord;
      targetSettlementId: string | null;
      // A hex of the player's own realm: that realm moves there, the player's other realms go as support to it (to the garrison spot
      // `targetBuildingCoord`, which is the tapped spot or else the realm's centre).
      targetRealmId: string | null;
      targetBuildingCoord: AxialCoord | null;
      selectedId: string | null;
    } | null,
    // The target settlement's own placed buildings, fetched on demand once an
    // Attack dispatch's target is chosen (issue #40 phase 5) — this is what
    // the "preferred target building" picker in ArmyPanel.vue lists from.
    // `GET /api/v1/settlements/{id}/view` (`api.getSettlementView`) is the
    // fog-gated read that works for any explored settlement id, someone
    // else's included, without handing back that rival's stock/rates/queue —
    // see `loadDispatchTargetBuildings`'s own comment. `dispatchTargetBuildingsFor`
    // names which settlement `dispatchTargetBuildings` actually belongs to,
    // so a stale fetch from a previously-picked target is never shown against
    // a new one while the new fetch is still in flight.
    dispatchTargetBuildings: null as PlacedBuildingResponse[] | null,
    dispatchTargetBuildingsFor: null as string | null,
    dispatchTargetBuildingsLoading: false,
    // Set when `loadDispatchTargetBuildings` fails (e.g. the settlement no
    // longer exists) — ArmyPanel falls back to "no preference" copy rather
    // than a picker when this is set.
    dispatchTargetBuildingsError: false,
    syncHandle: null as ReturnType<typeof setInterval> | null,
    demoFogPollHandle: null as ReturnType<typeof setInterval> | null,
    // Live-mode state: which backend world this session is playing in, and
    // the start positions a settlement may be founded on. Unused in demo
    // mode, where `WorldModel` is the entire source of truth.
    worldId: localStorage.getItem('bjarnoy.worldId'),
    // The current world's own display name (`WorldResponse.name`), cached
    // client-side once `bootstrapLiveWorld` fetches it — so a caller that
    // just wants a human-readable label for "the world you're in right now"
    // (ReturningPlayerMenu.vue's login link, see
    // docs/plans/returning-player-world-switching.md's login↔world linkage)
    // doesn't need a second round-trip just to show it. Not persisted to
    // localStorage like `worldId` — it's a display nicety, not something a
    // reload needs synchronously, and it's re-fetched the moment
    // `bootstrapLiveWorld` runs again anyway.
    worldName: null as string | null,
    // The founding/restoring browser's stable local id (`usePlayerStore().id`),
    // remembered here once known so `queueBuildOptimistic`/`trainUnitsLive` can send
    // it as the `X-Owner-Id` header the backend's ownership check reads for an
    // anonymous (unclaimed) settlement — see SettlementOwnershipEndpointFilter
    // and docs/codebase-gap-analysis.md. Unused in demo mode.
    ownerId: null as string | null,
    islands: [] as IslandResponse[],
    liveReady: false,
    // Whether the world currently accepts a new player, and why not if it
    // doesn't (admin-only fields from issue #27: JoinsClosed, StartsAt) —
    // LandingView reads these to show a "not open yet" state instead of
    // letting the player attempt to found onto a world that will refuse it.
    worldJoinable: true,
    worldJoinableReason: 'None',
    worldStartsAt: null as string | null,
    // The requesting player's fog-of-war mask (map-fog-v2.md §2.2/§3),
    // fetched via `fetchFogMask`. `markRaw` like `model` above: an
    // `ImageBitmap` is a plain, non-reactive resource, not app state Vue
    // needs to proxy.
    fogMaskBitmap: null as ImageBitmap | null,
    /** The same mask as per-hex lookups (explored / opaque), set and cleared together with `fogMaskBitmap`. */
    fogCoverage: null as FogCoverageLookup | null,
    // Error of the most recent failed fog mask fetch, cleared by the next
    // success. Lets a view tell "mask still loading" from "mask can't be
    // loaded" while no bitmap exists yet (the map would otherwise stay fogged
    // with no explanation).
    fogMaskError: null as unknown,
    /**
     * Where `fogMaskBitmap` sits in mask-texel space: the chunk window a live
     * mask is stitched to (`windowBounds`), or the whole demo world. The
     * renderer places the texture by it (`HexMapRenderer.setFogMask`).
     */
    fogMaskBounds: null as MaskBounds | null,
    /**
     * The whole-world coarse mask (`fetchFogOverview`) the renderer falls back to past the chunk window, and where it
     * sits in mask-texel space. Live mode only; demo mode's mask is already the whole world.
     */
    fogOverviewBitmap: null as ImageBitmap | null,
    fogOverviewBounds: null as MaskBounds | null,
    /**
     * The chunk rectangle the camera currently sees, as last reported by the
     * renderer (`requestFogViewport`). Null until it has reported once.
     */
    fogViewport: null as ChunkRange | null,
    /** The chunk window `fogMaskBitmap` was last stitched from — the fetch's `ETag` scope. */
    fogWindow: null as ChunkRange | null,
    /** `ETag` of the last successful fog-chunks response for `fogWindow`. */
    fogEtag: null as string | null,
    /**
     * `WorldModel.fogSignature()` as of the last demo fog bake, so the poll
     * can skip a bake that would reproduce the mask already on screen. Null
     * until the first one lands.
     */
    demoFogSignature: null as string | null,
    // The world's hex radius (WorldResponse.radius), set once bootstrapLiveWorld
    // resolves — fetchFogMask's caller needs it to place the mask texture
    // (HexMapRenderer.setFogMask's own worldMaskBounds computation).
    // Unused in demo mode.
    worldRadius: null as number | null,
    // The world's speed multiplier (WorldResponse.speedFactor) — same 1.0
    // demo-mode default the backend's own WorldEntity.SpeedFactor column
    // defaults to. Feeds hexPath.ts's hexesPerHour for the range tint
    // (issue #159 part B); nothing else on the client reads travel time
    // client-side yet.
    worldSpeedFactor: 1 as number,
    // WorldResponse.movement (issue #159 part B) — HexPathfinder's own cost
    // tables, projected. Demo-mode default mirrors HexPathfinder.cs's
    // LandTerrainCost/SeaTerrainCost/RiverCrossingCost byte-for-byte, since
    // there is no backend to ask; kept here (not a module constant in
    // hexPath.ts) for the same reason worldGenerator.ts's constants moved
    // out — a live world's numbers always take priority once fetched.
    movementRules: {
      land: { grass: 1.0, sand: 1.1, forest: 1.3, mountain: 2.0, bog: 2.0 },
      sea: { sea: 1.0 },
      riverCrossingCost: 8.0,
    } as WorldMovementResponse,
  }),
  getters: {
    /**
     * Every construction dial the map draws: the open settlement's queue plus the running and waiting builds of the player's
     * other realms, so a build elsewhere shows its progress and time like the open one (`constructionDialsFromQueue`).
     */
    constructionDials: (state): ConstructionDial[] => [
      ...constructionDialsFromQueue(state.hud.queue, state.hud.queueFetchedAt),
      ...state.otherBuildOrders
        .filter((o) => o.settlementId !== state.selectedSettlementId)
        .flatMap((o) => constructionDialsFromQueue(o.queue, state.otherBuildOrdersFetchedAt)),
    ],
    /**
     * Whether `settlementId` is the selected settlement or a member of its linked realm. The one ownership check for "is this
     * ground mine": the ring/build menu works on every hex of the linked realm and those hexes never count as rival ground.
     */
    isRealmSettlement: (state) => (settlementId: string | null | undefined): boolean =>
      !!settlementId && (settlementId === state.selectedSettlementId || state.linkedMemberIds.includes(settlementId)),
    /** The player's realms, one row per realm (a linked group is one realm, named and levelled by its oldest member). */
    realmList: (state): { id: string; name: string; level: number; q: number; r: number; isBeachCamp: boolean; islandId: string | null }[] => {
      const byRealm = new Map<string, SettlementSummary>();
      for (const s of state.myRealms) {
        const key = s.realmId ?? s.id;
        if (!byRealm.has(key) || s.id === key) byRealm.set(key, s);
      }
      return [...byRealm.entries()].map(([id, s]) => ({ id, name: s.name, level: s.longhouseLevel, q: s.q, r: s.r, isBeachCamp: s.isBeachCamp, islandId: s.islandId ?? null }));
    },
    /** The realm id (oldest linked member) of `settlementId` when it belongs to the local player, else null. */
    ownRealmOf: (state) => (settlementId: string | null | undefined): string | null => {
      if (!settlementId) return null;
      const s = state.model.getSettlement(settlementId);
      return s && state.ownerId && s.ownerId === state.ownerId ? (s.realmId ?? s.id) : null;
    },
    /**
     * Every realm the player can send from, the open one first: its home garrison and the armies it has out in the field. The open
     * realm reads the live HUD data, the others the snapshots `refreshOtherRealms` keeps.
     */
    sendRealms: (state): SendRealm[] => {
      const open = state.selectedSettlementId;
      if (!open) return [];
      const realms: SendRealm[] = [
        {
          realmId: open,
          name: state.model.getSettlement(open)?.name ?? state.hud.settlementName,
          current: true,
          garrison: state.hud.garrison,
          available: state.hud.available,
          armies: state.armies,
        },
      ];
      for (const other of state.otherRealms) {
        realms.push({
          realmId: other.realmId,
          name: other.name,
          current: false,
          garrison: other.garrison,
          available: other.available,
          armies: state.ownArmies.filter((a) => a.settlementId === other.realmId),
        });
      }
      return realms;
    },
    /** Where the open dispatch draft's units leave from: the open realm's HUD data or an other realm's snapshot; null when that realm is gone. */
    /**
     * The most food the dispatch being composed can take: what its units can carry, and no more than the source realm's free food
     * (`available`: food reserved for the waiting build queue is not free to load onto an army, issue #158).
     */
    dispatchProvisionsCap(): number {
      const draft = this.dispatchDraft;
      if (!draft) return 0;
      return maxAffordableProvisions(draft.unitCounts, useUnitCatalogueStore().byType, this.dispatchSource?.availableFood ?? this.hud.available.food);
    },
    dispatchSource: (state) => {
      const draft = state.dispatchDraft;
      if (!draft || !state.selectedSettlementId) return null;
      if (!draft.sourceRealmId) {
        return {
          realmId: state.selectedSettlementId,
          garrison: state.hud.garrison,
          garrisonSpots: state.hud.garrisonSpots,
          buildings: state.hud.buildings,
          availableFood: state.hud.available.food,
          available: state.hud.available,
        };
      }
      const other = state.otherRealms.find((r) => r.realmId === draft.sourceRealmId);
      return other
        ? {
            realmId: other.realmId,
            garrison: other.garrison,
            garrisonSpots: other.garrisonSpots,
            buildings: other.buildings,
            availableFood: other.availableFood,
            available: other.available,
          }
        : null;
    },
  },
  actions: {
    /**
     * Demo mode's `window.__demoWorld().revealWastedIslands()` debug hook
     * (main.ts) — reveals this world's wasted islands (sea -> wasteland/
     * deadforest/blacksand/blacksandcoast, per `WorldModel.setWastedRevealed`)
     * and places each discovered wasted landmass's giants, near the
     * player's own settlement if founded (else the world origin). This is a
     * debug hook for screenshots/manual QA, not a test-environment branch —
     * a live world reveals the same way, automatically, from
     * `endbossTriggered`. The renderer itself still needs a `forceRebuild()`
     * from the caller (same as every other demo console mutation — see
     * `__settlementRenderer` in MapView.vue for grabbing it).
     */
    revealWastedIslands() {
      const settlement = this.selectedSettlementId ? this.model.getSettlement(this.selectedSettlementId) : undefined;
      const near = settlement ? { q: settlement.q, r: settlement.r } : { q: 0, r: 0 };
      return this.model.revealWastedIslands(this.model.seed, near);
    },
    /**
     * Connects to the real backend when the app isn't running in demo mode
     * (see `config.ts`): joins an existing running world or creates one, then
     * reseeds the local `WorldModel` from that world's seed so this client
     * renders the exact terrain the server has (`TerrainSampler` is a
     * bit-exact port of `worldGenerator.ts` — see docs/tech/backend.md).
     * A no-op in demo mode and idempotent once a world is joined; callers that
     * arrive while a run is in flight share that run.
     */
    async bootstrapLiveWorld() {
      if (DEMO_MODE || this.liveReady) return;
      liveBootstrap ??= this.runLiveBootstrap().finally(() => {
        liveBootstrap = null;
      });
      return liveBootstrap;
    },
    /** The body of `bootstrapLiveWorld`, one run at a time — call that instead. */
    async runLiveBootstrap() {
      let world = this.worldId ? await api.getWorld(this.worldId).catch(() => null) : null;
      // `getWorld` also answers for worlds players can no longer pick (hidden by an admin, or not provisioned): a
      // visitor without a settlement who remembers one of those would be stuck there ("every plot taken") while
      // another world is open. Without a settlement, the remembered world only counts while it's still listed.
      let listed: WorldSummaryResponse[] | null = null;
      if (world && !usePlayerStore().hasFoundedSettlement) {
        const listedId = world.id;
        listed = await api.listWorlds();
        if (!listed.some((summary) => summary.id === listedId)) world = null;
      }
      // Worlds are shared and meant to be created by an admin, not by
      // whichever browser tab happens to land here first — so join whatever
      // exists rather than filtering by status. (There used to be a
      // `status === 'running'` filter here, but WorldResponse's `status`
      // never actually takes that value — see WorldEntity's WorldStatus —
      // so it silently matched nothing and fell through to a client-side
      // createWorld() call on every visit, racing every other tab that did
      // the same. That call has been removed entirely, not just the dead
      // filter: an anonymous client creating shared, costly-to-generate
      // world state was the underlying architectural issue, not just its
      // symptom — see docs/codebase-gap-analysis.md. `POST /worlds` itself
      // is still open to any caller today; closing that is a separate,
      // larger backend pass, called out in docs/tech/backend.md's "Not in
      // here yet" — this only removes the client's own contribution to the
      // race. A fresh deployment with no worlds yet is now reported the same
      // way as any other "can't join right now" state below, rather than
      // silently self-served.)
      if (!world) {
        world = await this.newestWorld(listed);
      }
      if (!world) {
        this.worldJoinable = false;
        this.worldJoinableReason = 'NoWorldYet';
        return;
      }

      this.worldId = world.id;
      this.worldName = world.name;
      this.worldRadius = world.radius;
      this.worldSpeedFactor = world.speedFactor;
      this.movementRules = world.movement;
      this.worldJoinable = world.joinable;
      this.worldJoinableReason = world.joinableReason;
      this.worldStartsAt = world.startsAt;
      localStorage.setItem('bjarnoy.worldId', world.id);
      this.model = markRaw(new WorldModel(world.seed, world.generation));
      this.model.setWastedRevealed(world.endbossTriggered);
      this.model.setFrozenEnabled(world.frozenIslesEnabled);
      this.model.setMountainStyle(world.mountainStyle);
      let terrain: IslandTerrainResponse[];
      try {
        // The river and bog tiles are big and only change on a reseed, so they come separately (cached, chunked), in parallel
        // with the island list.
        const loadIslandsAndTerrain = () =>
          Promise.all([api.getIslands(world.id, this.callerOwnerId()), api.getTerrainChunks(world.id)]);
        let loaded;
        try {
          loaded = await loadIslandsAndTerrain();
        } catch (err) {
          // The world was reseeded between the chunk manifest and a chunk: the island list read next to it is stale as well,
          // so read both again (once; a second miss is a real failure).
          if (!isTerrainChunkNotFound(err)) throw err;
          loaded = await loadIslandsAndTerrain();
        }
        [this.islands, terrain] = loaded;
      } catch (err) {
        if (!isWorldNotFound(err)) throw err;
        // The world resolved a moment ago (getWorld/newestWorld, just above)
        // but is already gone by the time this call landed — the same
        // "world stopped existing under us" case fetchFogMask/
        // refreshLiveSettlement recover from, just hit mid-bootstrap instead
        // of mid-poll. Fall back to the same "nothing to join yet" state a
        // deployment with no worlds at all reports, rather than leaving this
        // throw uncaught and the page stuck half-initialized.
        this.worldId = null;
        localStorage.removeItem('bjarnoy.worldId');
        this.worldJoinable = false;
        this.worldJoinableReason = 'NoWorldYet';
        return;
      }
      // Island names/centres, as generated by the backend (see
      // `Bjarnoy.Domain.World.IslandNames`) — the renderer draws one label
      // per island at this position (world map only).
      this.model.setIslands(
        this.islands.map((island) => ({ id: island.id, name: island.name, q: island.q, r: island.r })),
      );
      const terrainById = new Map(terrain.map((island) => [island.id, island]));
      this.model.setRiverTiles(
        this.islands.flatMap((island) =>
          (terrainById.get(island.id)?.riverTiles ?? []).map((tile) => ({
            q: tile.q,
            r: tile.r,
            shape: tile.shape,
            inDirections: tile.inDirections as TileOrientation[],
            outDirection: tile.outDirection as TileOrientation | null,
            width: tile.width ?? 'river',
            wasted: island.wasted,
          })),
        ),
      );
      // Version-2 mountains: each green island's peak pieces, with the water looks its rivers give them, built when the
      // renderer first asks for one of the island's mountain hexes.
      this.model.addPeakPlansOnDemand();
      // Server-generated bogland (see `IslandTerrainResponse.bogTiles`): bog moss, lakes, shores, creeks. It is
      // terrain the seed alone cannot give, so it goes in before anything that reads terrain (giants, camps).
      this.model.setBogTiles(
        this.islands.flatMap((island) =>
          (terrainById.get(island.id)?.bogTiles ?? []).map((tile) => ({
            q: tile.q,
            r: tile.r,
            kind: tile.kind,
            inDirections: tile.inDirections as TileOrientation[],
            outDirection: tile.outDirection as TileOrientation | null,
            waterEdges: tile.waterEdges as TileOrientation[],
          })),
        ),
      );
      // Water an island encloses that the bog did not fill (`IslandTerrainResponse.inlandLakeTiles`): drawn like the sea, not land. The API
      // only lists a wasted island once the endboss has triggered, so a hidden one's lakes never get here.
      this.model.setInlandLakeTiles(
        this.islands.flatMap((island) =>
          (terrainById.get(island.id)?.inlandLakeTiles ?? []).map((tile) => ({ q: tile.q, r: tile.r })),
        ),
      );
      // Server-generated 7-hex giant features (see `IslandResponse.giants`)
      // — the server is authoritative on where these sit, so this only
      // tags the covered tiles for rendering (`WorldModel.setGiants`), no
      // client-side placement validation.
      this.model.setGiants(
        this.islands.flatMap((island) =>
          island.giants.map((giant) => ({
            family: giant.family,
            anchor: { q: giant.q, r: giant.r },
            orientation: giant.orientation as TileOrientation,
          })),
        ),
      );
      // Server-generated wildlife camps (see `IslandResponse.camps`): the server is
      // authoritative on where they stand, their family, level and rotation; this
      // only tags the tiles for rendering (`WorldModel.setCamps`).
      this.model.setCamps(
        this.islands.flatMap((island) =>
          (island.camps ?? []).map((camp) => ({
            family: camp.family,
            coord: { q: camp.q, r: camp.r },
            level: camp.level,
            orientation: camp.orientation as TileOrientation,
          })),
        ),
      );
      // Server-generated Utgard walls and Jötun watchtowers of the wasted islands (see `IslandResponse.utgardWalls`): tagged for
      // rendering and the client's route preview; the server is authoritative on pieces, rotations and levels.
      this.model.setUtgardWalls(
        this.islands.flatMap((island) =>
          (island.utgardWalls ?? []).map((wall) => ({
            coord: { q: wall.q, r: wall.r },
            ring: wall.ring,
            piece: wall.piece as PalisadePiece,
            dir: wall.orientation as TileOrientation,
            isGate: wall.isGate,
            level: wall.level,
          })),
        ),
      );
      this.model.setJotunTowers(
        this.islands.flatMap((island) =>
          (island.jotunTowers ?? []).map((tower) => ({
            coord: { q: tower.q, r: tower.r },
            orientation: tower.orientation as TileOrientation,
            level: 2,
          })),
        ),
      );
      // Live camp state (garrison, cleared, calm...) on top of the static camp tags above; a failure
      // only leaves every camp showing as guarded, so it never blocks the bootstrap.
      await this.refreshCampStates();
      this.liveReady = true;
      // Fog-gated (ExploredAreaService): for a caller with an existing realm
      // (a returning/claimed player), this pulls in their own settlements and
      // whatever rivals they've already explored, so the world map has
      // something to draw immediately. For a brand-new anonymous visitor with
      // no realm yet, this legitimately comes back empty — their own would-be
      // neighbours are what `refreshPlotSuggestion`'s `islandSettlements`
      // provides instead, once a plot has been offered.
      await this.refreshWorldSettlements();
    },
    /** The most recently created world, or null if none exist yet. */
    async newestWorld(listed: WorldSummaryResponse[] | null = null) {
      // GET /worlds answers with WorldSummaryResponse — enough to pick a
      // world, but not the seed/generation this store actually needs to
      // build its local map, so the pick is followed by a real getWorld.
      // `listed`: the listing the caller already fetched, so it isn't asked for twice.
      const summaries = listed ?? (await api.listWorlds());
      if (summaries.length === 0) return null;
      // GetWorldsAsync orders by id (UUIDv7, so creation order) ascending.
      const newest = summaries[summaries.length - 1];
      return await api.getWorld(newest.id);
    },
    /**
     * The plot-suggestion's own pinned plot or one of its advisory
     * alternatives, exactly at `at`, or `null` otherwise. Founding must use
     * this rather than snapping to the nearest offered plot — a click
     * elsewhere than what was actually offered must not silently redirect
     * the founding (see issue #96, the same reasoning that used to apply to
     * the now-deleted client-side `unclaimedStartPositions`/
     * `nearestStartPosition`/`nearbyStartPositions`: plot-finding is now
     * entirely backend-owned, see `refreshPlotSuggestion` and
     * `docs/plans/landing-plot-reservation.md`).
     */
    startPositionAt(at: AxialCoord): { islandId: string; at: AxialCoord } | null {
      const suggestion = this.plotSuggestion;
      if (!suggestion) return null;
      const candidates = [suggestion.plot, ...suggestion.alternatives];
      const match = candidates.find((c) => c.q === at.q && c.r === at.r);
      return match ? { islandId: suggestion.islandId, at: match } : null;
    },
    /**
     * Demo mode: found instantly in the local `WorldModel`, no server round
     * trip.
     *
     * Giant placement v2: a provisional landfall identifies which island
     * `near` is on (`findLandfall`, before any giant of this island's own
     * exists to steer it away from — see that method's own doc comment on
     * `isNearAnyGiantAnchor`), that island's giants are generated once
     * (`WorldModel.placeGiantsForIsland`, a no-op on a repeat visit), and
     * only then is `findLandfall` re-run so it can actually honour the
     * exclusion around whatever giants just appeared. This mirrors the
     * backend's own order (`WorldGenerator.Generate`: rivers, then giants,
     * then start positions) as closely as a client with no backend to ask
     * can.
     *
     * Placed *before* `foundSettlement` below, not after: `foundSettlement`
     * claims territory internally (`WorldModel.claimTerritory`), and
     * claiming is one-way (it only ever adds `ownerId`, never removes it —
     * see `claimedHexes`' own doc comment). If a giant didn't exist yet at
     * that first claim, a footprint hex close enough to sit inside the
     * centre disc would get wrongly claimed there (the territory rule has no
     * giant to exclude), and no later call could ever undo it. Placing
     * giants first means the very first `claimTerritory` already sees them
     * and applies the giant rule correctly from the start.
     */
    foundStartingSettlement(ownerId: string, ownerName: string, name: string, near: AxialCoord) {
      const provisionalLandfall = this.model.findLandfall(near) ?? near;
      this.model.placeGiantsForIsland(provisionalLandfall, this.model.seed);
      const at = this.model.findLandfall(near) ?? near;
      const settlement = this.model.foundSettlement(ownerId, ownerName, name, at);
      this.selectedSettlementId = settlement.id;
      this.syncHud();
      return settlement;
    },
    /**
     * Live mode: the backend is the source of truth for the settlement's id
     * and starting stock. The result is mirrored into the local `WorldModel`
     * via `registerSettlement` so the renderer, HUD and settlement view work
     * exactly as they do in demo mode from this point on.
     *
     * `ownerId` is the stable local player id (see `stores/player.ts`), sent
     * to the backend so it can refuse a second settlement for the same
     * player in this world (one realm per player until ships/carts exist —
     * see `SettlementService.FoundAsync`). Throws `AlreadyFoundedError` if
     * this player already has a settlement here (see that class's own
     * comment for why it's a distinct type, not a bare `ApiError`), or a
     * plain `ApiError` (409) for any other founding rejection
     * (PlotTaken/TooCloseToNeighbour/PlotReserved/WorldFull/...).
     *
     * landing-page-defects.md L6b: the founding `POST` and everything after
     * it used to be one uninterrupted chain, and only once the whole chain
     * returned did `LandingView.foundHere` call `player.foundSettlement`,
     * which is the write that actually matters (it puts
     * `bjarnoy.settlementId` into localStorage — the one thing the router
     * guard and this store's own `AlreadyFounded` recovery both check). Any
     * throw between the `POST` resolving and that write left the backend
     * holding a settlement the browser had no record of: unrecoverable
     * without clearing site data, and exactly the state that produces L7's
     * permanent 409 loop on the next reload. `player.foundSettlement` is now
     * called the instant the `POST` resolves, before any of the local
     * `WorldModel` reconciliation that follows it, so that write can never
     * be skipped by a failure further down.
     */
    async foundStartingSettlementLive(ownerId: string, ownerName: string, realmName: string, near: AxialCoord) {
      if (!this.worldId) throw new Error('bootstrapLiveWorld() must run before founding a settlement');
      this.ownerId = ownerId;
      // The landing page's own pin can be stale by the time the player
      // actually clicks — re-request it so startPositionAt doesn't send this
      // request for a plot that fell out of validity (someone else founded
      // or reserved near it) in the meantime. The backend re-validates
      // again at founding time regardless (PlotReserved/PlotTaken/
      // TooCloseToNeighbour) — this is just to fail fast with a clear
      // message before spending a round trip on a doomed request. It also
      // doubles as this player's own "have I already founded?" check —
      // see `AlreadyFoundedError`.
      const preflight = await this.refreshPlotSuggestion(ownerId);
      if (preflight.kind === 'alreadyFounded') {
        throw new AlreadyFoundedError(preflight.settlementId);
      }
      if (preflight.kind === 'noPlotAvailable') {
        throw new Error('No plot is currently available in this world — every start position is taken or held');
      }
      // Exact match only: `near` is the hex the player actually clicked, and
      // founding must land there, not on whichever start position happens to
      // be nearest to it (see issue #96). The landing page only lets the
      // player click a hex this returns non-null for, so `null` here means
      // someone else claimed it in the race window above.
      const start = this.startPositionAt(near);
      if (!start) throw new Error('That plot is no longer available — pick another one');

      const response = await api.foundSettlement(this.worldId, {
        islandId: start.islandId,
        q: start.at.q,
        r: start.at.r,
        name: realmName,
        ownerName,
        ownerId,
      });

      // See this method's own doc comment: this write must happen before
      // anything below that can throw. `foundSettlement` is a no-op on
      // localStorage in demo mode (see `stores/player.ts`), so this changes
      // nothing about demo mode's behaviour — `foundStartingSettlementLive`
      // is only ever called in live mode anyway.
      usePlayerStore().foundSettlement(response.id);

      try {
        const settlement = this.model.registerSettlement({
          id: response.id,
          ownerId,
          ownerName: response.ownerName,
          name: response.name,
          q: response.q,
          r: response.r,
          level: response.longhouseLevel,
          resources: { ...response.resources.stock },
          rates: { ...response.resources.ratePerHour },
          foundedAt: Date.now(),
          realmId: response.realmId,
          islandId: response.islandId,
        });
        this.model.claimTerritory(settlement.id);
        this.selectedSettlementId = settlement.id;
        this.linkedMemberIds = [...response.linkedMemberIds];
        this.plotSuggestion = null;
        this.syncHud();
        void this.refreshTradeAsync();
        return settlement;
      } catch (err) {
        // The settlement id is already persisted above and the backend
        // already considers this owner founded, so a failure reconciling it
        // into the local `WorldModel` must not read as "founding failed" —
        // `LandingView.foundHere`'s catch would otherwise show
        // `landing.invalidClick.plotTaken` ("that plot was just taken"),
        // which is actively misleading here: the plot wasn't taken by
        // someone else, it was founded, by this very player. Surface it the
        // same way a `PlotSuggestionRejection.AlreadyFounded` 409 does —
        // `foundHere` already has a handler for `AlreadyFoundedError`
        // (`recoverAlreadyFounded`), which re-fetches the settlement fresh
        // via `restoreLiveSettlement` and finishes whatever reconciliation
        // failed here. Reset `selectedSettlementId` first (only relevant if
        // it was this call, above, that set it) so that recovery's own
        // `restoreLiveSettlement` doesn't see it already matching and skip
        // the resync it exists to do.
        if (this.selectedSettlementId === response.id) {
          this.selectedSettlementId = null;
          this.linkedMemberIds = [];
        }
        console.error('Founding succeeded server-side but local reconciliation failed', err);
        throw new AlreadyFoundedError(response.id);
      }
    },
    /**
     * W3: queues a new building with an optimistic client-only order. A pending
     * entry goes into `hud.queue` first, so the construction dial on `at`
     * shows "…" at once, then the request runs and a refresh replaces the
     * pending entry with the real order (or, on a refusal, the entry is
     * removed again and the error rethrown; the stock never changed). A poll
     * refresh in the meantime keeps the pending entry (see
     * `refreshLiveSettlement`). With `cost`, a confirmed build also records
     * `hud.lastSpend` for the resource bar's tick-down, limited to the
     * resources whose stock really dropped (a reserved, waiting order does
     * not spend yet). Throws `ApiError` on rejection (e.g. not enough
     * resources, or 403 if `this.ownerId` doesn't match the settlement's
     * owner, see SettlementOwnershipEndpointFilter).
     */
    async queueBuildOptimistic(building: string, at: AxialCoord, cost?: Partial<Resources>) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await this.queueOrderOptimistic(
        makePendingOrder(building, at),
        () => api.queueBuild(this.selectedSettlementId!, { building, q: at.q, r: at.r }, this.ownerId ?? undefined),
        cost,
      );
    },
    /**
     * Upgrades the building on `at` by one level: the same optimistic pending order as `queueBuildOptimistic` (targeting
     * the next level), so the hex shows its "…" dial at once and a refusal removes it again. With `cost`, a confirmed
     * upgrade records the spend the same way. Throws `ApiError` on rejection.
     */
    async upgradeBuildingLive(at: AxialCoord, cost?: Partial<Resources>) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      const placed = this.hud.buildings.find((b) => b.q === at.q && b.r === at.r);
      if (!placed) throw new Error('No building on that hex');
      await this.queueOrderOptimistic(
        makePendingOrder(placed.type, at, 'build', nextUpgradeLevel(placed.level, this.hud.queue, at)),
        () => api.queueBuild(this.selectedSettlementId!, { building: placed.type, q: at.q, r: at.r }, this.ownerId ?? undefined),
        cost,
      );
    },
    /**
     * Razes one level of the building on `at` (docs/design/construction-slots.md, "Razing"): the same optimistic pending order
     * as `queueBuildOptimistic`, so the hex shows its "…" dial at once and a refusal removes it again. A raze costs nothing,
     * so no spend is recorded. Throws `ApiError` on rejection.
     */
    async razeBuildingLive(at: AxialCoord) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      const placed = this.hud.buildings.find((b) => b.q === at.q && b.r === at.r);
      if (!placed) throw new Error('No building on that hex');
      await this.queueOrderOptimistic(
        makePendingOrder(placed.type, at, 'raze', Math.max(0, placed.level - 1)),
        () => api.razeBuilding(this.selectedSettlementId!, { q: at.q, r: at.r }, this.ownerId ?? undefined),
      );
    },
    /**
     * The optimistic round trip shared by builds and razes: `pending` goes into `hud.queue`, `send` runs, a refusal removes it
     * again and rethrows, a confirmation refreshes (the refresh swaps in the real order) and then drops the stand-in. With
     * `cost`, a confirmation records the spend for the resources whose stock really dropped.
     */
    async queueOrderOptimistic(pending: BuildOrderResponse, send: () => Promise<unknown>, cost?: Partial<Resources>) {
      const before = { ...this.hud.resources };
      const settlementId = this.selectedSettlementId;
      this.hud.queue = [...this.hud.queue, pending];
      try {
        await send();
      } catch (err) {
        this.hud.queue = this.hud.queue.filter((o) => o.id !== pending.id);
        throw err;
      }
      // Confirmed. The refresh swaps the pending entry for the real order; a
      // failed refresh must not read as a refused order, the poll catches up.
      try {
        await this.refreshLiveSettlement();
      } catch (err) {
        console.warn('Refresh after a confirmed order failed; the next poll will catch up', err);
      } finally {
        this.hud.queue = this.hud.queue.filter((o) => o.id !== pending.id);
      }
      if (this.selectedSettlementId !== settlementId) return;
      if (cost) {
        const spent: Partial<Resources> = {};
        for (const kind of Object.keys(cost) as (keyof Resources)[]) {
          if ((cost[kind] ?? 0) > 0 && this.hud.resources[kind] < before[kind]) spent[kind] = cost[kind];
        }
        this.recordSpend(spent);
      }
    },
    /** X8: announces a confirmed spend; the resource bar counts the affected pills down. Empty costs are ignored. */
    recordSpend(cost: Partial<Resources>) {
      if (!Object.values(cost).some((v) => (v ?? 0) > 0)) return;
      this.hud.lastSpend = { cost: { ...cost }, at: Date.now() };
    },
    /**
     * Live mode: cancels a still-queued build order, refunding its cost. For
     * a brand-new building this also clears the level-0 foundation stub the
     * backend placed on `Enqueue` — `refreshLiveSettlement`'s reconciliation
     * against the new (shorter) `buildings` list removes the tile. Throws
     * `ApiError` on rejection (e.g. the order already completed).
     */
    async cancelBuildLive(orderId: string) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await api.cancelBuild(this.selectedSettlementId, orderId, this.ownerId ?? undefined);
      await this.refreshLiveSettlement();
    },
    /** Live mode: cancels a training order (any in the queue); the units not trained yet are refunded at 50 %. Throws `ApiError`. */
    async cancelTrainingLive(orderId: string) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await api.cancelTraining(this.selectedSettlementId, orderId, this.ownerId ?? undefined);
      await this.refreshLiveSettlement();
    },
    /**
     * Live mode: queues a training batch against the backend, charging its
     * cost immediately — mirrors `queueBuildOptimistic` above, including the
     * ownership header. The building at `at` trains it (`split: 'here'`) or the
     * order is spread over every building of its type. Throws `ApiError` on
     * rejection (e.g. not enough resources, that building's parts full,
     * `fastest` without premium); callers decide how to surface that.
     */
    async trainUnitsLive(unit: string, count: number, at: { q: number; r: number }, split: TrainingSplit) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await api.trainUnits(this.selectedSettlementId, { unit, count, q: at.q, r: at.r, split }, this.ownerId ?? undefined);
      await this.refreshLiveSettlement();
    },
    /**
     * Live mode: holds a Town Square feast, charging its cost immediately;
     * the renown arrives when it ends. Throws `ApiError` on rejection (no
     * Town Square, one already running, not enough resources).
     */
    async holdFeastLive() {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await api.holdFeast(this.selectedSettlementId, this.ownerId ?? undefined);
      await this.refreshLiveSettlement();
      await this.loadRenownLive();
    },
    /**
     * Renames the selected settlement (free, any time, names need not be unique). Live mode puts the new name to the
     * backend and takes back the name it stored (trimmed); demo mode has no backend and renames the local model. Either
     * way the model's name is what `syncHud` reads into `hud.settlementName`, so it changes there too. Throws `ApiError`
     * on rejection; the caller decides how to surface it.
     */
    async renameSettlement(name: string) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      let stored = name.trim();
      if (!DEMO_MODE) {
        const response = await api.renameSettlement(this.selectedSettlementId, stored, this.ownerId ?? undefined);
        stored = response.name;
      }
      const settlement = this.model.getSettlement(this.selectedSettlementId);
      if (settlement) settlement.name = stored;
      this.syncHud();
    },
    /**
     * Claims a completed onboarding quest's resource reward, exactly once
     * (economy.md section 7). Live mode posts to the backend and refreshes the
     * settlement; throws `ApiError` on rejection (not completed, already
     * claimed). Demo mode has no backend, so it checks the same rules against
     * the local model and pays into the local stock (clamped to storage).
     */
    async claimQuest(questId: string) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      if (!DEMO_MODE) {
        const premiumDays = this.hud.quests.find((q) => q.id === questId)?.premiumDays ?? 0;
        await api.claimQuest(this.selectedSettlementId, questId, this.ownerId ?? undefined);
        await this.refreshLiveSettlement();
        // The server just extended the account's premium; show it now instead of at the next /auth/me.
        const auth = useAuthStore();
        if (premiumDays > 0 && auth.user) auth.user.isPremium = true;
        return;
      }
      this.syncHud();
      const settlement = this.model.getSettlement(this.selectedSettlementId);
      const bit = questBit(questId);
      if (!settlement || bit < 0) throw new DemoTradeError('UnknownQuest');
      const quest = this.hud.quests.find((q) => q.id === questId);
      if (!quest || quest.claimed) throw new DemoTradeError('AlreadyClaimed');
      if (!quest.completed) throw new DemoTradeError('NotCompleted');
      const cap = this.model.storageCapForDisplay(settlement.id);
      for (const kind of ['wood', 'stone', 'food'] as const) {
        settlement.resources[kind] = Math.min(cap[kind], settlement.resources[kind] + quest.reward[kind]);
      }
      this.demoClaimedQuests |= 1 << bit;
      this.syncHud();
    },
    /**
     * Live mode: reads the account's renown (total, rate, next-settlement
     * target, pending feast renown) into `hud.renown`. No-op in demo mode;
     * a failed read keeps whatever was last shown.
     */
    async loadRenownLive() {
      try {
        await this.refreshRenown();
      } catch {
        // Transient hiccup: the modal keeps its last figures.
      }
    },
    /**
     * The throwing half of `loadRenownLive`, for `startHudSync`'s poll (via `trackPoll`, so a failing read shows in
     * the connection banner). Drops an answer for a world the player has since left. An anonymous visitor (landing,
     * onboarding) never sends it: the endpoint needs a login and the 401 would surface as a console error.
     */
    async refreshRenown() {
      const { worldId } = this;
      if (DEMO_MODE || !useAuthStore().isAuthenticated || !worldId) return;
      const renown = await api.getRenown(worldId);
      if (this.worldId !== worldId) return;
      // The server's figure is the base `syncHud` projects from until the next `renown` / `resync` event refetches it.
      renownProjection.set(renown, performance.now());
      this.hud.renown = renown;
    },
    /**
     * Pulls the settlement's current resources/level/buildings/garrison/
     * training queue from the backend. No-op in demo mode. Called both from
     * `startHudSync`'s poll loop (unawaited there — see
     * `recoverFromMissingSettlement`'s own remarks) and right after a
     * mutation (`trainUnitsLive` etc.), where an ordinary failure still
     * propagates for that caller to handle, same as before.
     */
    async refreshLiveSettlement() {
      if (DEMO_MODE || !this.selectedSettlementId) return;
      let response;
      try {
        response = await api.getSettlement(this.selectedSettlementId, this.ownerId ?? undefined);
      } catch (err) {
        if (isSettlementNotFound(err)) {
          // Unlike a transient failure, this settlement is never going to
          // start resolving again (e.g. its world got reseeded out from
          // under it) — recover instead of leaving every poll on
          // startHudSync's interval throwing an uncaught rejection forever.
          await this.recoverFromMissingSettlement(this.selectedSettlementId);
          return;
        }
        throw err;
      }
      if (response.realmId !== response.id) {
        // A newer member of a linked realm: the realm is run from its oldest member.
        await this.switchToSettlement(response.realmId);
        return;
      }
      this.applySettlementResponse(response);
    },
    /**
     * Applies a fetched settlement response to the model and the HUD. Shared by the settlement event and by a settlement switch, so
     * both show the same state. Keeps pending optimistic orders (W3) already in `hud.queue`; a switch clears the queue first.
     */
    applySettlementResponse(response: SettlementResponse) {
      // A poll that was in flight when the player switched realms answers for the old one: drop it.
      if (response.id !== this.selectedSettlementId) return;
      // A paused or maintenance world accrues no renown: the projection stands still until it runs again.
      renownProjection.setRunning(response.world.running, performance.now());
      this.linkedMemberIds = [...response.linkedMemberIds];
      this.model.applyServerSnapshot(response.id, {
        level: response.longhouseLevel,
        resources: { ...response.resources.stock },
        rates: { ...response.resources.ratePerHour },
        capacity: { ...response.resources.capacity },
        buildings: response.buildings,
        realm: response.realm,
      });
      this.hud.buildings = response.buildings;
      // An optimistic build still waiting for its answer (W3) must outlive a
      // poll that was in flight when it was added; its own refresh clears it.
      this.hud.queue = [...response.queue, ...this.hud.queue.filter(isPendingOrder)];
      this.hud.queueFetchedAt = Date.now();
      // `available` is not set here directly — `syncHud()` below (and every
      // subsequent tick) derives it live from `hud.resources`/`hud.reserved`,
      // since `resources` keeps accruing locally between polls.
      this.hud.reserved = { ...response.resources.reserved };
      this.hud.construction = { ...response.construction };
      this.hud.garrison = response.garrison;
      this.hud.garrisonSpots = response.garrisonSpots;
      this.hud.trainingQueue = response.trainingQueue;
      this.hud.trainingQueueFetchedAt = Date.now();
      this.hud.runes = response.runes;
      this.hud.feast = response.feast;
      this.hud.nextFeast = response.nextFeast;
      this.hud.feastFetchedAt = Date.now();
      this.hud.quests = response.quests ?? [];
      this.syncHud();
    },
    /**
     * Live mode: slots an unslotted rune into the shrine standing on `at`,
     * then refreshes the settlement so the boosted rate and the rune's new
     * `slottedAtQ`/`slottedAtR` show immediately. Throws `ApiError` on
     * rejection (e.g. no shrine there, or its slots are full); callers
     * decide how to surface that — mirrors `queueBuildOptimistic`.
     */
    async slotRuneLive(runeId: string, at: AxialCoord) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await api.slotRune(
        this.selectedSettlementId, runeId, { q: at.q, r: at.r }, this.ownerId ?? undefined,
      );
      await this.refreshLiveSettlement();
    },
    /** Live mode: returns a slotted rune to storage, then refreshes. Mirrors `slotRuneLive`. */
    async unslotRuneLive(runeId: string) {
      if (!this.selectedSettlementId) throw new Error('No settlement selected');
      await api.unslotRune(this.selectedSettlementId, runeId, this.ownerId ?? undefined);
      await this.refreshLiveSettlement();
    },
    /**
     * Live mode: posts a trade offer at this settlement's longhouse.
     * Throws `ApiError` on rejection (e.g. `RatioExceeded`,
     * `NotEnoughResources`) — the trade UI (removed until trade is redesigned) surfaced `err.problem?.rejection`.
     * A no-op in demo mode; the trade UI called `world.model.postTradeOffer`
     * directly there instead (see the file's other DEMO_MODE branches).
     */
    async postTradeOfferLive(
      offeredResource: string,
      offeredAmount: number,
      requestedResource: string,
      requestedAmount: number,
      guildOnly: boolean,
    ) {
      if (DEMO_MODE || !this.selectedSettlementId) return;
      await api.postTradeOffer(this.selectedSettlementId, {
        offeredResource,
        offeredAmount,
        requestedResource,
        requestedAmount,
        guildOnly,
      }, this.ownerId ?? undefined);
      await this.refreshTradeAsync();
    },
    /**
     * Live mode: accepts an open offer, dispatching both shipments
     * server-side. Throws `ApiError` on rejection (e.g. `OutOfRange`,
     * `GuildOnlyOffer`). A no-op in demo mode — see `postTradeOfferLive`.
     */
    async acceptTradeOfferLive(offerId: string) {
      if (DEMO_MODE || !this.selectedSettlementId) return;
      await api.acceptTradeOffer(offerId, { acceptorSettlementId: this.selectedSettlementId }, this.ownerId ?? undefined);
      await this.refreshTradeAsync();
      await this.refreshLiveSettlement();
    },
    /**
     * Live mode: withdraws one of this settlement's own open offers and
     * refunds its escrow. A no-op in demo mode — see `postTradeOfferLive`.
     */
    async cancelTradeOfferLive(offerId: string) {
      if (DEMO_MODE || !this.selectedSettlementId) return;
      await api.cancelTradeOffer(offerId, { settlementId: this.selectedSettlementId }, this.ownerId ?? undefined);
      await this.refreshTradeAsync();
      await this.refreshLiveSettlement();
    },
    /**
     * Live mode: pulls the trade board, this settlement's own offers, and
     * its shipments in one go, for the trade UI (removed until trade is redesigned). No-op in demo mode
     * (`hud.tradeBoard`/`myTradeOffers`/`shipments` stay empty there —
     * the trade UI read `WorldModel`'s demo trade offers directly).
     */
    async refreshTradeAsync() {
      const id = this.selectedSettlementId;
      if (DEMO_MODE || !id) return;
      const [board, mine, shipments] = await Promise.all([
        api.getTradeBoard(id, this.ownerId ?? undefined),
        api.getMyTradeOffers(id, this.ownerId ?? undefined),
        api.getShipments(id, this.ownerId ?? undefined),
      ]);
      if (this.selectedSettlementId !== id) return;
      this.hud.tradeBoard = board;
      this.hud.myTradeOffers = mine;
      this.hud.shipments = shipments;

      // Issue #46 phase 3: mirror in-transit shipments into the WorldModel
      // so the world map can render a cart marker + ETA — see
      // `CartShipment`'s own doc comment for why this is a full replace
      // rather than a per-shipment add
      // (ShipmentResponse's own from/to Q/R are already frozen hex
      // coordinates — see ShipmentEntity — so no settlement-id lookup is
      // needed here).
      this.model.setCartShipments(
        shipments
          .filter((s) => !s.delivered)
          .map(
            (s): CartShipment => ({
              id: s.id,
              fromQ: s.fromQ,
              fromR: s.fromR,
              toQ: s.toQ,
              toR: s.toR,
              departedAt: new Date(s.departedAtGameTime).getTime(),
              etaAt: new Date(s.arrivesAtGameTime).getTime(),
              cargoResource: s.cargoResource as ResourceKind,
              cargoAmount: s.cargoAmount,
            }),
          ),
      );
    },
    /**
     * The one settlement switch: the realm list in the top bar's settlement menu and the redirect from a newer member of a linked realm to
     * its oldest member both go through it. Points the persisted "current settlement" at `settlementId` and reloads the model.
     */
    async switchToSettlement(settlementId: string) {
      if (settlementId === this.selectedSettlementId) return;
      const player = usePlayerStore();
      player.switchSettlement(settlementId);
      await this.restoreLiveSettlement(player.id, settlementId);
      await this.refreshMyRealms();
    },
    /**
     * Live mode: reloads the player's realms for the header switcher. Best-effort: a failed read keeps the last list. The one
     * gate for every caller: an anonymous visitor (landing, onboarding) must never even attempt the request, because it 401s and
     * the logged error surfaces as a console error that the e2e suites reject.
     */
    async refreshMyRealms() {
      if (DEMO_MODE || !useAuthStore().isAuthenticated || !this.worldId || !this.selectedSettlementId) return;
      try {
        this.myRealms = await api.listMySettlements(this.worldId);
      } catch {
        // The switcher then simply shows what it had.
      }
    },
    /**
     * Live mode: rehydrates `selectedSettlementId`/`WorldModel` after a page
     * reload, using the settlement id `stores/player.ts` persisted. Without
     * this, `hasFoundedSettlement` (and thus the router's `/settlement`
     * guard) surviving a reload while the `WorldModel` itself starts empty
     * would strand the player on a blank settlement view. A no-op if this
     * settlement is already loaded, and in demo mode (nothing is persisted
     * there — see `stores/player.ts`).
     */
    async restoreLiveSettlement(ownerId: string, settlementId: string) {
      if (DEMO_MODE || this.selectedSettlementId === settlementId) return;
      this.ownerId = ownerId;
      await this.bootstrapLiveWorld();
      let response;
      try {
        response = await api.getSettlement(settlementId, ownerId);
      } catch (err) {
        if (isSettlementNotFound(err)) {
          // Same TOCTOU as refreshLiveSettlement: the persisted settlement
          // (stores/player.ts's bjarnoy.settlementId) is gone by the time
          // this reload actually asks for it — recover instead of leaving
          // the settlement route's mount throw uncaught.
          await this.recoverFromMissingSettlement(settlementId);
          return;
        }
        throw err;
      }
      if (response.realmId !== response.id) {
        // A newer member of a linked realm: the realm is run from its oldest member.
        await this.switchToSettlement(response.realmId);
        return;
      }
      this.model.registerSettlement({
        id: response.id,
        ownerId,
        ownerName: response.ownerName,
        name: response.name,
        q: response.q,
        r: response.r,
        level: response.longhouseLevel,
        resources: { ...response.resources.stock },
        rates: { ...response.resources.ratePerHour },
        foundedAt: Date.now(),
        realmId: response.realmId,
        islandId: response.islandId,
      });
      this.model.claimTerritory(response.id);
      this.selectedSettlementId = response.id;
      // The previous realm's queue (pending optimistic orders included) must not survive into the new one.
      this.hud.queue = [];
      this.applySettlementResponse(response);
      this.armies = [];
      this.otherRealms = [];
      this.guestArmies = [];
      this.armiesFetchedAt = 0;
      this.guestArmiesFetchedAt = 0;
      this.selectedArmyId = null;
      this.dispatchDraft = null;
      this.fieldOrderDraft = null;
      this.sendPicker = null;
      this.dispatchTargetBuildings = null;
      this.dispatchTargetBuildingsFor = null;
      this.dispatchTargetBuildingsError = false;
      void this.trackPoll('armies', () => this.refreshArmies());
      void this.trackPoll('otherRealms', () => this.refreshOtherRealms());
      void this.trackPoll('trade', () => this.refreshTradeAsync());
    },
    /**
     * "Join another world" (store half — UI comes later): switches this
     * session from whatever world it's currently in to `worldId`. First
     * discards every per-world/per-settlement cache so nothing from the old
     * world leaks into the new one (a stale `plotSuggestion`, army list, or
     * fog mask would otherwise render against the wrong world for a moment,
     * or worse, be sent back to the backend as if it belonged to the new
     * one) — deliberately conservative: only state that's clearly scoped to
     * a world or a settlement within it is reset here, not app-global state
     * like auth or catalogue data. Then re-bootstraps against `worldId`
     * (`liveReady` was just reset, so this runs for real) and, via
     * `GET /worlds/{worldId}/membership`, either restores this owner's
     * existing realm there immediately or leaves them free to found a new
     * one. A no-op in demo mode — there is only ever the one local world.
     */
    async joinWorld(worldId: string) {
      if (DEMO_MODE) return;
      const player = usePlayerStore();

      // A bootstrap still in flight read the old world at its start and would set it back after the reset below: let it finish.
      await liveBootstrap?.catch(() => undefined);
      this.resetPerWorldCaches();

      this.ownerId = player.id;
      this.worldId = worldId;
      localStorage.setItem('bjarnoy.worldId', worldId);

      const membership = await api.getWorldMembership(worldId, player.id);
      player.enterWorld(worldId, membership.settlementId);

      await this.bootstrapLiveWorld();

      if (membership.settlementId !== null) {
        await this.restoreLiveSettlement(player.id, membership.settlementId);
      }
    },
    /**
     * Per-world/per-settlement caches from whichever world this session was
     * previously in — split out of `joinWorld` so `recoverFromMissingWorld`
     * below can reuse the exact same reset without also touching `ownerId`,
     * which `joinWorld` alone has reason to reassign. Deliberately
     * conservative: only state that's clearly scoped to a world or a
     * settlement within it is reset here, not app-global state like auth or
     * catalogue data.
     */
    resetPerWorldCaches() {
      clearTimeout(islandViewTimer);
      islandViewSeen = false;
      islandSet.reset();
      lastRivalBuildings = null;
      lastOwnBuildings = null;
      this.liveReady = false;
      this.selectedSettlementId = null;
      this.linkedMemberIds = [];
      this.plotSuggestion = null;
      this.islands = [];
      this.armies = [];
      this.ownArmies = [];
      this.armiesFetchedAt = 0;
      this.otherRealms = [];
      this.guestArmies = [];
      this.foreignArmies = [];
      this.guestArmiesFetchedAt = 0;
      this.selectedArmyId = null;
      this.dispatchDraft = null;
      this.fieldOrderDraft = null;
      this.sendPicker = null;
      this.dispatchTargetBuildings = null;
      this.dispatchTargetBuildingsFor = null;
      this.dispatchTargetBuildingsError = false;
      this.hud.buildings = [];
      this.hud.queue = [];
      this.otherBuildOrders = [];
      this.otherBuildOrdersFetchedAt = 0;
      this.myRealms = [];
      this.hud.garrison = [];
      this.hud.garrisonSpots = [];
      this.hud.trainingQueue = [];
      this.hud.runes = [];
      this.hud.feast = null;
      this.hud.nextFeast = null;
      this.hud.quests = [];
      this.demoClaimedQuests = 0;
      renownProjection.clear();
      this.hud.renown = null;
      this.hud.tradeBoard = [];
      this.hud.myTradeOffers = [];
      this.hud.shipments = [];
      this.fogMaskBitmap?.close();
      this.fogMaskBitmap = null;
      this.fogCoverage = null;
      this.fogMaskBounds = null;
      this.fogWindow = null;
      this.fogEtag = null;
      this.fogMaskError = null;
      this.fogOverviewBitmap?.close();
      this.fogOverviewBitmap = null;
      this.fogOverviewBounds = null;
      fogOverviewEtag = null;
      fogWindowPixels = null;
      fogOverviewPixels = null;
      fogChunkCache.clear();
      if (fogViewportTimer) clearTimeout(fogViewportTimer);
      fogViewportTimer = null;
    },
    /**
     * Recovers from a world that has stopped existing out from under this
     * session — the backend's `world_not_found` signal (see
     * `WorldEndpoints.WorldNotFoundProblem`), as opposed to a bare 404 or a
     * transient network failure. Without this, a poll like `fetchFogMask`
     * would keep asking after the same dead id forever (the "fog covers the
     * whole map and never clears" symptom): drop the stale id and
     * re-bootstrap, the same recovery `bootstrapLiveWorld` already does for
     * itself when it finds nothing at startup. A no-op in demo mode.
     */
    async recoverFromMissingWorld() {
      if (DEMO_MODE) return;
      // Same as joinWorld: let a bootstrap still in flight finish before the reset.
      await liveBootstrap?.catch(() => undefined);
      this.resetPerWorldCaches();
      this.worldId = null;
      localStorage.removeItem('bjarnoy.worldId');
      await this.bootstrapLiveWorld();
    },
    /**
     * Settlement counterpart to `recoverFromMissingWorld` — the backend's
     * `settlement_not_found` signal (see
     * `SettlementEndpoints.SettlementNotFoundProblem`). A settlement ends when
     * its Longhouse is destroyed, so the player may well own another one: it
     * switches to that one (`api.listMySettlements`, the settlement that just
     * vanished left out). Only a player with nothing left drops the dead id
     * and, via `player.enterWorld`, the persisted `bjarnoy.settlementId`, and
     * flips onboarding back to "not founded yet" for this world — the same
     * state a brand-new player in a world they've never settled sees, so the
     * UI falls back to letting them found a new settlement instead of being
     * stuck polling one that will never come back.
     */
    async recoverFromMissingSettlement(goneId?: string | null) {
      if (DEMO_MODE) return;
      const gone = goneId ?? this.selectedSettlementId;
      const worldId = this.worldId;
      this.selectedSettlementId = null;
      this.linkedMemberIds = [];
      if (!worldId) return;

      let next: SettlementSummary | undefined;
      if (useAuthStore().isAuthenticated) {
        try {
          next = (await api.listMySettlements(worldId)).find((s) => s.id !== gone);
        } catch {
          // Nothing to switch to that we know of: fall back to onboarding below.
        }
      }

      if (next) {
        await this.switchToSettlement(next.id);
        return;
      }

      usePlayerStore().enterWorld(worldId, null);
    },
    /**
     * Registers a batch of `SettlementSummary` rows into the local
     * `WorldModel`, data-only — no tile is painted here (a caller claims
     * territory afterwards: `claimTerritory` / `claimTerritoryOnIsland` /
     * `claimAllTerritory`). The player's own settlements (`mine`) are
     * registered with the local player's id as `ownerId`, so they group with
     * the selected settlement's realm and render as the player's own; every
     * other settlement keeps its own id as `ownerId`, which can never equal
     * the player's id, so it renders as a rival. Shared by `refreshWorldSettlements` (the
     * fog-gated world list) and `refreshPlotSuggestion` (a suggestion's own
     * `islandSettlements`), so the two don't duplicate this loop.
     */
    registerSettlementSummaries(summaries: SettlementSummary[]) {
      for (const summary of summaries) {
        if (summary.id === this.selectedSettlementId) continue;
        this.model.registerSettlement({
          id: summary.id,
          ownerId: summary.mine ? (this.ownerId ?? summary.id) : summary.id,
          ownerName: summary.ownerName,
          name: summary.name,
          q: summary.q,
          r: summary.r,
          level: summary.longhouseLevel,
          resources: emptyResources(),
          rates: emptyResources(),
          foundedAt: Date.now(),
          realmId: summary.realmId,
          islandId: summary.islandId,
          relation: summary.relation === 'rival' ? undefined : summary.relation,
          labelAt: { q: summary.labelQ, r: summary.labelR },
        });
      }
    },
    /**
     * The islands the push stream and the settlement/rival-building reads subscribe to (lib/map/islandSubscription.ts): the
     * player's own islands, the one open or being previewed, and every island shown on the map so far in this page session.
     */
    subscribedIslands(): string[] {
      const own = this.myRealms.map((s) => s.islandId);
      const open = this.model.getSettlement(this.selectedSettlementId ?? '')?.islandId;
      if (open) own.push(open);
      islandSet.noteOwn(own);
      if (this.plotSuggestion?.islandId) islandSet.noteShown([this.plotSuggestion.islandId]);
      return islandSet.ids();
    },
    /**
     * The map's camera moved: notes the islands in view, the first frame of a world at once and later ones after the camera
     * rests for a second. A set that grew reopens the push stream (its islands are fixed at open) without a full refetch
     * (`startEventStream`). `frame` is `HexMapRenderer.cameraFrame`.
     */
    noteCameraView(frame: { camera: Camera; viewport: { width: number; height: number } }) {
      if (DEMO_MODE) return;
      clearTimeout(islandViewTimer);
      const note = () => {
        if (!this.worldId) return;
        const visible = islandsInView(
          this.model.listIslands(),
          frame.camera,
          frame.viewport,
          this.model.generation.islandMaxReach,
        );
        this.subscribedIslands();
        if (islandSet.noteShown(visible) && eventStream) this.startEventStream({ islandsGrew: true });
      };
      if (!islandViewSeen && frame.viewport.width > 0 && frame.viewport.height > 0) {
        islandViewSeen = true;
        note();
        return;
      }
      islandViewTimer = setTimeout(note, ISLAND_VIEW_DEBOUNCE_MS);
    },
    /**
     * Everything the world list shows: other players' settlements and buildings, the player's own buildings and orders and the
     * claim holders. The push stream refreshes the three parts separately (`refreshRivalSettlements`, `refreshOwnBuildings`,
     * `refreshClaimHolders`); this is for the callers that want all of it at once.
     */
    async refreshWorldSettlements() {
      await Promise.all([this.refreshRivalSettlements(), this.refreshOwnBuildings(), this.refreshClaimHolders()]);
    },
    /**
     * The settlements of the subscribed islands and the rival buildings on them. Rival buildings ride the same cadence: the
     * settlement list is data-only, so this is the only way the client learns which buildings of another player stand on explored
     * ground (to draw them, offer Siege on their walls and route around them). A failed buildings read keeps the last set.
     */
    async refreshRivalSettlements() {
      if (DEMO_MODE || !this.worldId) return;
      const islands = this.subscribedIslands();
      const [summaries, rivalBuildings] = await Promise.all([
        api.listSettlements(this.worldId, this.ownerId ?? undefined, islands),
        api.listRivalBuildings(this.worldId, this.ownerId ?? undefined, islands).catch(() => null),
      ]);
      this.registerSettlementSummaries(summaries);
      if (rivalBuildings) lastRivalBuildings = rivalBuildings;
      this.applyBuildingSets();
    },
    /**
     * The player's own settlements other than the open one, with their build orders: only the open one's buildings are loaded with
     * its snapshot, so without this the others stay empty until the player switches to them. A failed read keeps the last set.
     */
    async refreshOwnBuildings() {
      if (DEMO_MODE || !this.worldId) return;
      const [ownBuildings, ownOrders] = await Promise.all([
        api.listOwnBuildings(this.worldId, this.ownerId ?? undefined).catch(() => null),
        api.listOwnBuildOrders(this.worldId, this.ownerId ?? undefined).catch(() => null),
      ]);
      if (ownOrders) {
        this.otherBuildOrders = ownOrders;
        this.otherBuildOrdersFetchedAt = Date.now();
      }
      if (ownBuildings) lastOwnBuildings = ownBuildings;
      this.applyBuildingSets();
    },
    /** Who holds each hex the player sees, own ground included: the map draws these, it does not resolve overlaps itself. */
    async refreshClaimHolders() {
      if (DEMO_MODE || !this.worldId) return;
      const claimHolders = await api.getClaimHolders(this.worldId, this.ownerId ?? undefined).catch(() => null);
      if (!claimHolders) return;
      this.model.applyClaimHolders(claimHolders.holders);
      this.paintTerritory();
    },
    /** Applies the last rival and own building sets together (the model replaces the set), once both have been read. */
    applyBuildingSets() {
      if (lastRivalBuildings && lastOwnBuildings) {
        this.model.applyRivalBuildings([...lastRivalBuildings, ...lastOwnBuildings], this.selectedSettlementId);
      }
      this.paintTerritory();
    },
    paintTerritory() {
      if (this.worldMapActive) {
        this.model.claimAllTerritory();
      } else {
        // Landing preview and settlement view alike: rival territory is only
        // ever painted for the island actually on screen — the island of the
        // player's own settlement once founded, or of the current plot
        // suggestion beforehand. Neither known yet (e.g. bootstrap's very
        // first call, before a suggestion has been requested) means nothing
        // is painted, which is the correct "empty plot" state.
        const islandId =
          this.model.getSettlement(this.selectedSettlementId ?? '')?.islandId ?? this.plotSuggestion?.islandId;
        if (islandId) this.model.claimTerritoryOnIsland(islandId);
      }
    },
    /** See `worldMapActive`'s own comment. */
    setWorldMapActive(active: boolean) {
      this.worldMapActive = active;
    },
    /**
     * Live mode: requests the backend-owned plot suggestion for `ownerId`
     * (see `PlotReservationService`) and stores it in `plotSuggestion`.
     * Pinned across reloads/repeated calls server-side — this is what backs
     * the landing page's preview camera and clickable plots now that
     * plot-finding is no longer computed client-side. Returns a
     * `PlotSuggestionOutcome` rather than a bare boolean (see that type's own
     * comment — this used to let the endpoint's 409 escape as an uncaught
     * `ApiError`, landing-page-defects.md L7's root cause #1): `'ok'.changed`
     * carries the original boolean's meaning, `'alreadyFounded'`/
     * `'noPlotAvailable'` surface the two rejections `GetOrRefreshAsync` can
     * produce so callers (`LandingView.onMounted`/`refreshPreview`, and this
     * store's own `foundStartingSettlementLive`) can recover instead of
     * dead-ending. Anything else — a 500, a network failure, or a 409 whose
     * `rejection`/`existingSettlementId` doesn't match either known shape —
     * is rethrown; it must stay loud. No-op (`{ kind: 'ok', changed: false }`)
     * in demo mode, which has no backend to ask.
     */
    async refreshPlotSuggestion(ownerId: string): Promise<PlotSuggestionOutcome> {
      if (DEMO_MODE || !this.worldId) return { kind: 'ok', changed: false };
      let response;
      try {
        response = await api.getPlotSuggestion(this.worldId, ownerId);
      } catch (err) {
        if (
          err instanceof ApiError &&
          err.status === 409 &&
          err.problem?.rejection === 'AlreadyFounded' &&
          err.problem.existingSettlementId
        ) {
          return { kind: 'alreadyFounded', settlementId: err.problem.existingSettlementId };
        }
        if (err instanceof ApiError && err.status === 409 && err.problem?.rejection === 'NoPlotAvailable') {
          return { kind: 'noPlotAvailable' };
        }
        throw err;
      }
      const previous = this.plotSuggestion;
      this.plotSuggestion = {
        islandId: response.islandId,
        plot: response.plot,
        alternatives: response.alternatives,
        reserved: response.reserved,
        reservedUntil: response.reservedUntil,
      };
      // The suggested island's own settlements — replaces the pre-founding,
      // world-wide list `refreshWorldSettlements` used to provide before
      // `listSettlements` became fog-gated (an anonymous visitor has no
      // explored ground of their own yet to fog-gate against).
      this.registerSettlementSummaries(response.islandSettlements);
      if (!this.worldMapActive) this.model.claimTerritoryOnIsland(response.islandId);
      // The server counts the pinned island as seen (`alsoSeenIslandId`), so its camps arrive with the next camps read: nothing else
      // announces that, as no exploring is behind it.
      if (previous?.islandId !== response.islandId) void this.refreshCampStates();
      return { kind: 'ok', changed: previous?.plot.q !== response.plot.q || previous?.plot.r !== response.plot.r };
    },
    /**
     * Live mode: releases `ownerId`'s held plot suggestion (e.g. the visitor
     * navigates away, or explicitly asks for a different island). Best
     * effort — a failure here just means the reservation expires on its own
     * sliding TTL instead of being dropped immediately, which is harmless.
     */
    async releasePlotSuggestion(ownerId: string) {
      if (DEMO_MODE || !this.worldId) return;
      this.plotSuggestion = null;
      try {
        await api.releasePlotSuggestion(this.worldId, ownerId);
      } catch {
        // Best effort — see this method's own comment.
      }
    },
    /**
     * The id that identifies the caller to the server when no settlement is loaded yet: `ownerId` once a realm is
     * restored, joined or founded, else this browser's own player id (`stores/player.ts`). An account-less player is
     * known to the server by that id alone (`X-Owner-Id`), and the landing page bootstraps the world before any
     * `ownerId` is set; a read without it gets none of the camps (`GET /worlds/{id}/islands` and `/camps`).
     */
    callerOwnerId(): string {
      return this.ownerId ?? usePlayerStore().id;
    },
    /**
     * Live mode: fetches the live state of the camps on the subscribed islands (`GET /worlds/{id}/camps`, `subscribedIslands`) and merges it onto the
     * model's camps (`WorldModel.setCampStates`) after adding the camps the model does not know yet — the
     * server sends states only for islands the player has seen, so a newly seen island's camps first arrive
     * here (`WorldModel.setCamps` is additive); bumps `campStatesVersion` only on a real change so
     * the map redraws (a cleared camp swaps its art) without a rebuild per refresh. Never throws: a
     * failed fetch leaves the previous state. A no-op in demo mode, where every camp stays guarded.
     */
    async refreshCampStates() {
      if (DEMO_MODE || !this.worldId) return;
      try {
        const states = await api.getWorldCamps(this.worldId, this.callerOwnerId(), undefined, this.subscribedIslands());
        const added = this.model.setCamps(
          states.map((state) => ({
            family: state.family,
            coord: { q: state.q, r: state.r },
            level: state.level,
            orientation: state.orientation as TileOrientation,
          })),
        );
        const updated = this.model.setCampStates(states);
        if (added || updated) this.campStatesVersion += 1;
      } catch (err) {
        console.warn('camp states refresh failed', err);
      }
    },
    /**
     * Live mode: reads every army the player can see in the world in one request (`GET /worlds/{id}/armies`, which also settles each
     * of the player's own armies, as reading one used to): all their own, the guests at their settlements and the foreign armies in
     * their sight. `armies` and `guestArmies` are the open realm's share of it (an army without a home shows in every realm's list);
     * the other realms' armies are in `ownArmies` for the send picker. No-op in demo mode. See `armies`'s own comment for why home
     * garrison never appears here.
     */
    async refreshArmies() {
      const id = this.selectedSettlementId;
      if (DEMO_MODE || !this.worldId || !id) return;
      const visible = await api.getVisibleArmies(this.worldId, this.callerOwnerId());
      if (this.selectedSettlementId !== id) return;
      this.ownArmies = visible.own;
      this.armies = visible.own.filter((a) => a.settlementId === id || a.settlementId === null);
      this.armiesFetchedAt = Date.now();
      this.guestArmies = visible.guests.filter((g) => g.hostSettlementId === id);
      this.guestArmiesFetchedAt = Date.now();
      this.foreignArmies = visible.foreign;
      // An army that arrived home (and was folded back/deleted — see the
      // `armies` state comment) simply stops appearing in the list; drop a
      // selection that's no longer valid rather than leaving the map overlay
      // pointed at a route that no longer exists.
      if (this.selectedArmyId && !this.armies.some((a) => a.id === this.selectedArmyId)) {
        this.selectedArmyId = null;
      }
      this.armFogTrailTimer();
    },
    /**
     * Live mode: reads the garrison of each of the player's realms other than the open one (the send picker lists
     * them as sources), on the settlement event. A realm whose read fails keeps its last snapshot; one that is gone drops out.
     */
    async refreshOtherRealms() {
      if (DEMO_MODE || !useAuthStore().isAuthenticated || !this.worldId || !this.selectedSettlementId) return;
      const open = this.selectedSettlementId;
      // The one read of the player's settlements (gated like this one); a failed read keeps the last list.
      await this.refreshMyRealms();
      if (this.selectedSettlementId !== open) return;
      const realms = this.realmList.filter((r) => r.id !== open);
      const owner = this.ownerId ?? undefined;
      const snapshots = await Promise.all(
        realms.map(async ({ id: realmId, name }): Promise<OtherRealmSnapshot | null> => {
          try {
            const settlement = await api.getSettlement(realmId, owner);
            return {
              realmId,
              name,
              garrison: settlement.garrison,
              garrisonSpots: settlement.garrisonSpots,
              buildings: settlement.buildings,
              availableFood: settlement.resources.available.food,
              available: settlement.resources.available,
            };
          } catch (err) {
            console.warn('realm refresh failed', realmId, err);
            return this.otherRealms.find((r) => r.realmId === realmId) ?? null;
          }
        }),
      );
      // The open realm may have switched while the reads were in flight: that read is stale, the next poll has the right one.
      if (this.selectedSettlementId !== open) return;
      this.otherRealms = snapshots.filter((s): s is OtherRealmSnapshot => s !== null);
    },
    /** A field army of any of the player's realms (the open one's, or an other realm's the send picker lists). */
    armyById(armyId: string): ArmyResponse | undefined {
      return this.ownArmies.find((a) => a.id === armyId);
    },
    selectArmy(armyId: string) {
      this.selectedArmyId = armyId;
    },
    clearSelectedArmy() {
      this.selectedArmyId = null;
    },
    /** Live mode: recalls an in-transit army, then refreshes so its turned-around state shows immediately. Throws `ApiError` on rejection (e.g. it's already heading home). */
    async recallArmyLive(armyId: string) {
      await api.recallArmy(armyId, this.ownerId ?? undefined);
      // The army may belong to another realm (the send picker lists those); the one read covers every realm's armies.
      await this.refreshArmies();
    },
    /** Live mode: halts an army on the move, then refreshes so it shows standing on its hex. Throws `ApiError` on rejection (`NothingToHalt`). */
    async haltArmyLive(armyId: string) {
      await api.haltArmy(armyId, this.ownerId ?? undefined);
      await this.refreshArmies();
    },
    /** Live mode: the host sends a guest army stationed at the selected settlement home, then refreshes so the row disappears. Throws `ApiError` on rejection (e.g. no route home). */
    async sendGuestHomeLive(armyId: string) {
      if (!this.selectedSettlementId) return;
      await api.sendGuestHome(this.selectedSettlementId, armyId, this.ownerId ?? undefined);
      await this.refreshArmies();
    },
    /**
     * Issue #156 phase 1: enters waypoint-editing mode for a field order on
     * an army already out in the field — "move on" if it's standing at its
     * destination, "append goal" if it's still travelling there (the backend
     * decides which; see `Army.PlanFieldOrder`). Cancels any dispatch draft
     * in progress first — the two flows share the same click-to-plot canvas
     * (see SettlementView.vue's `onHexClick`) and can't run at once.
     */
    startFieldOrder(armyId: string) {
      this.dispatchDraft = null;
      this.sendPicker = null;
      this.fieldOrderDraft = {
        armyId,
        route: [],
        submitting: false,
        error: null,
        mission: 'move',
        targetSettlementId: null,
        targetBuildingCoord: null,
        units: null,
      };
    },
    cancelFieldOrder() {
      this.fieldOrderDraft = null;
    },
    /**
     * The ring's army bubbles (Send army here, Attack, Support, Hunt) open the source picker aimed at the tapped target: `coord` is
     * the hex (a settlement's own for Attack/Support, the camp's for Hunt). Any draft in progress is dropped first, the picker
     * and the click-to-plot flows share the canvas.
     */
    openSendPicker(
      coord: AxialCoord,
      opts: SendPickerTarget = {},
    ) {
      this.dispatchDraft = null;
      this.fieldOrderDraft = null;
      this.sendPicker = {
        mission: opts.mission ?? 'move',
        coord: { q: coord.q, r: coord.r },
        targetSettlementId: opts.targetSettlementId ?? null,
        targetRealmId: opts.targetRealmId ?? null,
        targetBuildingCoord: opts.targetBuildingCoord ? { q: opts.targetBuildingCoord.q, r: opts.targetBuildingCoord.r } : null,
        selectedId: null,
      };
    },
    /**
     * A tap on the map while the picker is open aims it at that hex instead: the mission and target settlement are the tapped
     * hex's own (the caller picks them like the ring's bubble would). `keepSelected` (the caller knows whether the selected army
     * can go to the new target) keeps that army and re-composes its order for the new target with the units the player had
     * picked; otherwise the selection and its order are dropped.
     */
    retargetSendPicker(
      coord: AxialCoord,
      opts: SendPickerTarget = {},
      keepSelected = true,
    ) {
      const picker = this.sendPicker;
      if (!picker) return;
      picker.mission = opts.mission ?? 'move';
      picker.coord = { q: coord.q, r: coord.r };
      picker.targetSettlementId = opts.targetSettlementId ?? null;
      picker.targetRealmId = opts.targetRealmId ?? null;
      picker.targetBuildingCoord = opts.targetBuildingCoord ? { q: opts.targetBuildingCoord.q, r: opts.targetBuildingCoord.r } : null;
      const id = picker.selectedId;
      if (!id) return;
      if (!keepSelected) {
        this.selectSendSource(null);
        return;
      }
      const units = this.fieldOrderDraft?.armyId === id ? this.fieldOrderDraft.units : null;
      this.selectSendSource(id);
      const draft = this.fieldOrderDraft;
      if (units && draft?.units) {
        draft.units = { ...units };
        if (picker.mission === 'hunt') this.dropNonHuntUnits();
      }
    },
    /**
     * The ring's "Send settlers" / "Land here" / "Settle here" / "Set up camp": starts a founding (`found`) or a beach camp
     * (`setupcamp`) at `coord` from whoever can do it, the one place that choice lives. An own army standing on the hex goes first
     * (a lone one is selected at once with all its units); otherwise exactly one source that holds what the mission needs is
     * started directly (a realm's dispatch form, or a field army in the picker), and two or more open the picker. Which of them can
     * actually get there is the picker's own verdict.
     */
    startFoundingAt(coord: AxialCoord, mission: FoundingMission) {
      const realms = this.sendRealms;
      const here = foundingArmiesStandingAt(mission, realms, coord, Date.now());
      if (here.length === 1) {
        this.openSendPicker(coord, { mission });
        this.selectSendSource(here[0]!.id);
        return;
      }
      const sources = here.length === 0 ? foundingSources(mission, realms, useUnitCatalogueStore().byType) : [];
      const only = sources.length === 1 ? sources[0]! : null;
      if (only?.kind === 'home') {
        this.startDispatchAt(coord, { mission, sourceRealmId: only.realmId === this.selectedSettlementId ? undefined : only.realmId });
        return;
      }
      this.openSendPicker(coord, { mission });
      if (only?.armyId) this.selectSendSource(only.armyId);
    },
    /** Closes the picker and drops the field order it was composing. */
    closeSendPicker() {
      this.sendPicker = null;
      this.fieldOrderDraft = null;
    },
    /**
     * Picks a source in the open picker: `null` unselects, `home:<realmId>` hands over to the dispatch flow for that realm's garrison
     * (the picker closes, the dispatch draft is prefilled with the mission and target that source has at the picker's target: a move
     * for the realm that owns the hex, a support for the player's other realms), a field army's id composes its order in
     * `fieldOrderDraft` — a standing army with every unit selected (the player trims it to split), a marching one whole. Neither
     * changes the open realm.
     */
    selectSendSource(id: string | null) {
      const picker = this.sendPicker;
      if (!picker) return;
      if (id === null) {
        picker.selectedId = null;
        this.fieldOrderDraft = null;
        return;
      }
      const realms = this.sendRealms;
      const target = {
        mission: picker.mission,
        coord: picker.coord,
        campAtSea: false,
        targetSettlementId: picker.targetSettlementId,
        ownRealmId: picker.targetRealmId,
        supportSpot: picker.targetBuildingCoord,
      };
      if (isHomeSourceId(id)) {
        const realmId = realms.find((r) => homeSourceId(r.realmId) === id)?.realmId;
        if (!realmId) return;
        const where = missionFor(target, realmId);
        this.sendPicker = null;
        this.fieldOrderDraft = null;
        this.startDispatchAt(picker.coord, {
          mission: where.mission === 'move' ? undefined : (where.mission as 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp'),
          targetSettlementId: where.targetSettlementId ?? undefined,
          targetBuildingCoord: where.targetBuildingCoord ?? undefined,
          sourceRealmId: realmId === this.selectedSettlementId ? undefined : realmId,
        });
        return;
      }
      const realm = realms.find((r) => r.armies.some((a) => a.id === id));
      const army = realm?.armies.find((a) => a.id === id);
      if (!realm || !army) return;
      const where = missionFor(target, realm.realmId);
      picker.selectedId = id;
      const standing = !isFieldOrderMidMarch(army, Date.now());
      this.fieldOrderDraft = {
        armyId: id,
        route: where.mission === 'move' || where.mission === 'hunt' || isFoundingMission(where.mission) ? [{ q: where.coord.q, r: where.coord.r }] : [],
        submitting: false,
        error: null,
        mission: where.mission,
        targetSettlementId: where.targetSettlementId,
        targetBuildingCoord: where.targetBuildingCoord,
        units: standing ? stackCounts(army.stacks) : null,
      };
      if (picker.mission === 'hunt') this.dropNonHuntUnits();
      if (where.mission === 'attack' && picker.targetSettlementId) void this.loadDispatchTargetBuildings(picker.targetSettlementId);
    },
    /**
     * A hunt takes land units against a land camp (a sand camp also ships, as their carriers), and against a camp at sea the ships and their passengers: the units of the
     * other class in the picker's field order are unselected.
     */
    dropNonHuntUnits() {
      const draft = this.fieldOrderDraft;
      const picker = this.sendPicker;
      if (!draft?.units || !picker) return;
      const camp = this.model.campAt(picker.coord);
      const atSea = !!camp && isWaterCampFamily(camp.family);
      const onSand = !!camp && isSandCampFamily(camp.family);
      const byType = useUnitCatalogueStore().byType;
      for (const unit of Object.keys(draft.units)) if (!isHuntUnit(unit, byType, atSea, onSand)) draft.units[unit] = 0;
    },
    /**
     * Switches the army panel's "Move on" order between a plain move, founding a settlement and setting up a camp. The route stays
     * (the last hex is the site either way); a mission the army cannot do is ignored. A standing army's split is lifted to the units
     * the mission needs (five settlers, two builders), the same floor `setFieldOrderUnitCount` keeps.
     */
    setFieldOrderMission(mission: 'move' | 'found' | 'setupcamp') {
      const draft = this.fieldOrderDraft;
      const army = draft ? this.armyById(draft.armyId) : undefined;
      if (!draft || !army || !fieldOrderMissionOptions(army).includes(mission)) return;
      draft.mission = mission;
      draft.error = null;
      if (draft.units) {
        for (const unit of Object.keys(draft.units)) this.setFieldOrderUnitCount(unit, draft.units[unit]);
      }
    },
    /** Sets how many of one unit of the selected field army leave (a standing army's split), clamped to what the army holds. */
    setFieldOrderUnitCount(unit: string, count: number) {
      const draft = this.fieldOrderDraft;
      const army = draft ? this.armyById(draft.armyId) : undefined;
      if (!draft?.units || !army) return;
      const max = army.stacks.find((s) => s.unit === unit)?.count ?? 0;
      // A founding keeps its five settlers, a camp its two builders: they cannot be trimmed away.
      draft.units[unit] = Math.min(max, Math.max(minLeaving(draft.mission, unit), Math.floor(count), 0));
    },
    /** The preferred or required target building of whichever order is being composed (dispatch from home, or a field order). */
    setActiveTargetBuilding(coord: { q: number; r: number } | null) {
      if (this.dispatchDraft) this.setDispatchTargetBuilding(coord);
      else if (this.fieldOrderDraft) this.fieldOrderDraft.targetBuildingCoord = coord;
    },
    /**
     * A standing army's first click is the free "move on" destination — the
     * one waypointless case `Army.PlanFieldOrder` never charges premium for.
     * Any click beyond that turns the order into a waypointed one, which is
     * premium-only, so a non-premium account is refused here (with `error`
     * explaining why) rather than only finding out once it hits Confirm.
     */
    addFieldOrderWaypoint(coord: AxialCoord) {
      const draft = this.fieldOrderDraft;
      if (!draft) return;
      if (draft.route.length >= 1 && !useAuthStore().isPremium) {
        draft.error = i18n.global.t('common.errors.fieldOrderPremiumRequired');
        return;
      }

      if (wouldExceedWaypointLimit(draft.route.length, draft.mission !== 'attack' && draft.mission !== 'support', useAuthStore().isPremium)) {
        draft.error = i18n.global.t('apiErrors.rejections.TooManyWaypoints');
        return;
      }

      draft.route.push(coord);
    },
    moveFieldOrderWaypoint(index: number, coord: AxialCoord) {
      const route = this.fieldOrderDraft?.route;
      if (!route || index < 0 || index >= route.length) return;
      route[index] = { q: coord.q, r: coord.r };
    },
    removeFieldOrderWaypoint(index: number) {
      const route = this.fieldOrderDraft?.route;
      if (!route || index < 0 || index >= route.length) return;
      route.splice(index, 1);
    },
    removeLastFieldOrderWaypoint() {
      if (!this.fieldOrderDraft) return;
      this.fieldOrderDraft.route.pop();
    },
    clearFieldOrderWaypoints() {
      if (!this.fieldOrderDraft) return;
      this.fieldOrderDraft.route = [];
    },
    /**
     * Sends the composed field order to the backend. Leaves the draft in
     * place (with `error` set) on rejection — e.g. `premium_required` for a
     * waypointed/mid-march order from a non-premium account, or an
     * insufficient-provisions/unreachable-route rejection — so the player can
     * adjust and retry, mirroring `confirmDispatch`.
     */
    async confirmFieldOrder() {
      const draft = this.fieldOrderDraft;
      if (!draft) return;
      const army = this.armyById(draft.armyId);
      // Every unit selected is the whole army: leave `units` out, so a stale stack count can never turn it into a split.
      const whole = !draft.units || !army || army.stacks.every((s) => (draft.units![s.unit] ?? 0) >= s.count);
      const request = buildFieldOrderRequest(draft.route, {
        mission: draft.mission,
        targetSettlementId: draft.targetSettlementId,
        targetBuildingCoord: draft.targetBuildingCoord,
        units: whole ? null : draft.units,
      });
      if (!request) {
        if (draft.units && Object.values(draft.units).every((c) => c <= 0)) {
          draft.error = i18n.global.t('common.errors.selectAtLeastOneUnit');
        } else if ((draft.mission === 'attack' || draft.mission === 'support') && !draft.targetSettlementId) {
          draft.error = i18n.global.t('common.errors.chooseSettlementFor', { mission: draft.mission });
        } else {
          draft.error = i18n.global.t('common.errors.clickMapForDestination');
        }
        return;
      }
      draft.submitting = true;
      draft.error = null;
      try {
        await api.fieldOrderArmy(draft.armyId, request, this.ownerId ?? undefined);
        this.fieldOrderDraft = null;
        this.sendPicker = null;
        await this.refreshArmies();
      } catch (err) {
        draft.error = apiErrorMessage(err, i18n.global.t('common.errors.fieldOrderFailed'));
      } finally {
        draft.submitting = false;
      }
    },
    /** Enters waypoint-editing mode for a fresh dispatch from the current settlement's garrison. */
    startDispatch(sourceRealmId: string | null = null) {
      this.fieldOrderDraft = null;
      this.dispatchDraft = {
        unitCounts: {},
        route: [],
        provisions: 0,
        submitting: false,
        error: null,
        mission: 'move',
        targetSettlementId: null,
        targetCamp: null,
        targetBuildingCoord: null,
        sourceRealmId,
      };
      this.dispatchTargetBuildings = null;
      this.dispatchTargetBuildingsFor = null;
      this.dispatchTargetBuildingsError = false;
    },
    cancelDispatch() {
      this.dispatchDraft = null;
    },
    /**
     * Mobile ring entry point (issue: mobile army dispatch): starts a fresh
     * dispatch already aimed at `coord` — a Move destination, or an Attack/
     * Support against whatever settlement owns that tile — instead of the
     * blank draft `startDispatch` leaves for ArmyPanel's own tabs/target list
     * to fill in. Units are still picked manually (no default selection), except a founding, which carries its fixed five settlers;
     * this only sets the mission and destination the tap already implied.
     */
    startDispatchAt(
      coord: AxialCoord,
      opts: {
        mission?: 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp';
        targetSettlementId?: string;
        targetBuildingCoord?: AxialCoord;
        /** The realm whose garrison the units leave from; the open realm when left out. */
        sourceRealmId?: string;
      } = {},
    ) {
      this.startDispatch(opts.sourceRealmId ?? null);
      if (!this.dispatchDraft) return;
      if (opts.mission === 'found') {
        // The ring's "Send settlers" / "Land here": the tapped hex is the destination, five settlers go.
        this.dispatchDraft.mission = 'found';
        this.addWaypoint(coord);
        this.dispatchDraft.unitCounts = { settler: SETTLERS_PER_FOUNDING };
        this.dispatchDraft.provisions = maxAffordableProvisions(
          this.dispatchDraft.unitCounts,
          useUnitCatalogueStore().byType,
          this.hud.available.food,
        );
      } else if (opts.mission === 'setupcamp') {
        // The ring's "Set up camp": the tapped hex is the camp's site, the two camp builders go.
        this.dispatchDraft.mission = 'setupcamp';
        this.addWaypoint(coord);
        this.dispatchDraft.unitCounts = { campbuilder: CAMP_BUILDERS_PER_CAMP };
        this.dispatchDraft.provisions = maxAffordableProvisions(
          this.dispatchDraft.unitCounts,
          useUnitCatalogueStore().byType,
          this.hud.available.food,
        );
      } else if (opts.mission === 'hunt') {
        this.dispatchDraft.mission = 'hunt';
        this.dispatchDraft.targetCamp = { q: coord.q, r: coord.r };
      } else if (opts.mission && opts.targetSettlementId) {
        this.dispatchDraft.mission = opts.mission;
        this.setDispatchTarget(opts.targetSettlementId);
        // The "Siege" ring action on a rival wall: an Attack on the wall's settlement that prefers the wall hex, the same
        // draft state the target-building picker sets (setDispatchTarget cleared it, so it is set after).
        // A support's tapped hex is the host's garrison spot the army joins (setDispatchTarget defaulted it to the centre).
        if (opts.targetBuildingCoord) this.setDispatchTargetBuilding({ q: opts.targetBuildingCoord.q, r: opts.targetBuildingCoord.r });
      } else {
        this.addWaypoint(coord);
      }
    },
    /** Switching mission clears the plotted route/target — a move destination and an attack's/support's waypoint-only route aren't interchangeable, and a stale target settlement from a previous draft shouldn't silently carry over. */
    setDispatchMission(mission: 'move' | 'attack' | 'support' | 'hunt') {
      if (!this.dispatchDraft) return;
      this.dispatchDraft.mission = mission;
      this.dispatchDraft.route = [];
      this.dispatchDraft.targetSettlementId = null;
      this.dispatchDraft.targetCamp = null;
      this.dispatchDraft.targetBuildingCoord = null;
      this.dispatchDraft.error = null;
    },
    setDispatchTarget(settlementId: string | null) {
      if (!this.dispatchDraft) return;
      this.dispatchDraft.targetSettlementId = settlementId;
      // A previously-picked building preference belonged to whichever target
      // was selected before — it doesn't carry over to a new (or cleared)
      // target's layout.
      // A support joins one of the host's garrison spots: the centre (its longhouse) until another is named.
      const host = settlementId && this.dispatchDraft.mission === 'support' ? this.model.getSettlement(settlementId) : undefined;
      this.dispatchDraft.targetBuildingCoord = host ? { q: host.q, r: host.r } : null;
      if (settlementId && this.dispatchDraft.mission === 'attack') {
        void this.loadDispatchTargetBuildings(settlementId);
      } else {
        this.dispatchTargetBuildings = null;
        this.dispatchTargetBuildingsFor = null;
        this.dispatchTargetBuildingsError = false;
      }
    },
    setDispatchTargetBuilding(coord: { q: number; r: number } | null) {
      if (!this.dispatchDraft) return;
      this.dispatchDraft.targetBuildingCoord = coord;
    },
    /**
     * Fetches the target settlement's placed buildings for the "preferred
     * target building" picker (issue #40 phase 5), via the fog-gated
     * `getSettlementView` — `settlementId` is someone else's settlement, and
     * the owner-only `getSettlement` now 403s for a non-owner (see
     * SettlementOwnershipEndpointFilter). `getSettlementView` only succeeds
     * (and only returns buildings) for ground this player has actually
     * explored, which is a fine limit for a dispatch-target picker: an
     * unexplored target can still be attacked, it just offers no per-building
     * preference. Swallows a failure into `dispatchTargetBuildingsError`
     * rather than surfacing it as a dispatch-blocking error: the picker is a
     * nice-to-have preference, not a requirement to dispatch (the backend's
     * own fallback is a random pick), so ArmyPanel just falls back to "no
     * preference" copy when this can't be loaded.
     */
    async loadDispatchTargetBuildings(settlementId: string) {
      this.dispatchTargetBuildingsLoading = true;
      this.dispatchTargetBuildingsError = false;
      try {
        const response = await api.getSettlementView(settlementId, this.ownerId ?? undefined);
        this.dispatchTargetBuildings = response.buildings;
        this.dispatchTargetBuildingsFor = settlementId;
      } catch {
        this.dispatchTargetBuildings = null;
        this.dispatchTargetBuildingsFor = null;
        this.dispatchTargetBuildingsError = true;
      } finally {
        this.dispatchTargetBuildingsLoading = false;
      }
    },
    /**
     * Every settlement this player could send an Attack at — every
     * settlement `refreshWorldSettlements` has registered into the local
     * `WorldModel` (issue #40 phase 2's rival-realms feed), minus this
     * player's own. Not a Pinia getter: `model` is `markRaw` (see the state
     * comment on it), so nothing here is reactively tracked — callers that
     * want this list to stay live across a poll should recompute it
     * themselves off a reactive dependency they already have (e.g.
     * `hud.tick`), the same trade-off `TopBar.vue`'s `islandName` already
     * accepts for reading the model directly.
     */
    listAttackableSettlements(mission: string | undefined) {
      // One entry per linked realm (keyed by `realmId`): the oldest member, whose name is the realm's, wins over a newer one.
      const byRealm = new Map<string, Settlement>();
      for (const s of this.model.listSettlements()) {
        if (this.isRealmSettlement(s.id) || this.isRealmSettlement(s.realmId)) continue;
        // An attack never targets a friend (own, guildmate, peace partner); a support may.
        if (mission === 'attack' && !isAttackableSettlement(s)) continue;
        const key = s.realmId ?? s.id;
        if (!byRealm.has(key) || s.id === key) byRealm.set(key, s);
      }
      return [...byRealm.values()].map((s) => ({ id: s.id, name: s.name, ownerName: s.ownerName, q: s.q, r: s.r }));
    },
    setDispatchUnitCount(unit: string, count: number) {
      if (!this.dispatchDraft) return;
      // A founding convoy's settlers are fixed at five; only its ships and escorts are picked.
      if (this.dispatchDraft.mission === 'found' && unit === 'settler') return;
      // A camp army's builders are fixed at two likewise.
      if (this.dispatchDraft.mission === 'setupcamp' && unit === 'campbuilder') return;
      this.dispatchDraft.unitCounts[unit] = Math.max(0, Math.floor(count));
      // The carry capacity changed: propose the most food the units can take again (the player can still edit it after).
      this.dispatchDraft.provisions = this.dispatchProvisionsCap;
    },
    /** Sets the food the dispatch takes along, clamped to `dispatchProvisionsCap`, so the order is never refused for it. */
    setDispatchProvisions(provisions: number) {
      const draft = this.dispatchDraft;
      if (!draft) return;
      draft.provisions = Math.min(this.dispatchProvisionsCap, Math.max(0, Number.isFinite(provisions) ? Math.floor(provisions) : 0));
    },
    /** Clicking a hex on the map while a dispatch is being composed appends it as the next waypoint (the last click is always the eventual destination). */
    addWaypoint(coord: AxialCoord) {
      const draft = this.dispatchDraft;
      if (!draft) return;
      if (wouldExceedWaypointLimit(draft.route.length, draft.mission === 'move', useAuthStore().isPremium)) {
        draft.error = i18n.global.t('apiErrors.rejections.TooManyWaypoints');
        return;
      }

      draft.route.push(coord);
    },
    /**
     * Issue #93: repositions an already-plotted waypoint — the map's own
     * drag-a-pin gesture (HexMapRenderer's `onWaypointMove`), and the only
     * way to correct a mis-clicked hex in the middle of a route without
     * undoing every waypoint placed after it.
     *
     * Silently ignores an out-of-range index rather than throwing: the drag
     * is driven by a renderer that holds an index across frames, and a draft
     * can be cleared (or shortened via `removeWaypoint`) underneath it.
     */
    moveWaypoint(index: number, coord: AxialCoord) {
      const route = this.dispatchDraft?.route;
      if (!route || index < 0 || index >= route.length) return;
      route[index] = { q: coord.q, r: coord.r };
    },
    /** Issue #93: drops one waypoint by index — `removeLastWaypoint` can only ever pop the newest. */
    removeWaypoint(index: number) {
      const route = this.dispatchDraft?.route;
      if (!route || index < 0 || index >= route.length) return;
      route.splice(index, 1);
    },
    removeLastWaypoint() {
      if (!this.dispatchDraft) return;
      this.dispatchDraft.route.pop();
    },
    clearWaypoints() {
      if (!this.dispatchDraft) return;
      this.dispatchDraft.route = [];
    },
    /**
     * Where the units of a dispatch draft leave from: the picked counts split over the garrison spots, each unit type from the
     * spot nearest the draft's target first (`allocateFromSpots`). More than one group means the units stand at several spots.
     */
    dispatchSpotGroups(draft: Parameters<typeof dispatchTargetCoord>[0] & { unitCounts: Record<string, number> }) {
      const target = dispatchTargetCoord(draft, (id) => this.model.getSettlement(id));
      return allocateFromSpots(this.dispatchSource?.garrisonSpots ?? this.hud.garrisonSpots, draft.unitCounts, target);
    },
    /**
     * Sends the composed draft to the backend as a `move`, `attack`, or
     * `support` dispatch (issue #40 phase 3 added Attack, phase 4 Support).
     * Leaves the draft in place (with `error` set) on rejection so the player
     * can adjust and retry rather than losing their unit/waypoint/target
     * selection; clears it and refreshes the army list on success.
     */
    async confirmDispatch() {
      const draft = this.dispatchDraft;
      const source = this.dispatchSource;
      if (!draft) return;
      if (!source) {
        draft.error = i18n.global.t('common.errors.dispatchFailed');
        return;
      }
      const groups = this.dispatchSpotGroups(draft);
      const from = toDispatchFrom(groups);
      const request =
        draft.mission === 'attack'
          ? buildAttackDispatchRequest(
              from,
              draft.route,
              draft.provisions,
              draft.targetSettlementId,
              draft.targetBuildingCoord,
            )
          : draft.mission === 'support'
            ? buildSupportDispatchRequest(from, draft.route, draft.provisions, draft.targetSettlementId, draft.targetBuildingCoord)
            : draft.mission === 'hunt'
              ? buildHuntDispatchRequest(from, draft.route, draft.provisions, draft.targetCamp)
              : draft.mission === 'found'
                ? buildFoundDispatchRequest(from, draft.route, draft.provisions)
                : draft.mission === 'setupcamp'
                  ? buildCampDispatchRequest(from, draft.route, draft.provisions)
                  : buildMoveDispatchRequest(from, draft.route, draft.provisions);
      if (!request) {
        if (Object.values(draft.unitCounts).every((c) => c <= 0)) {
          draft.error = i18n.global.t('common.errors.selectAtLeastOneUnit');
        } else if ((draft.mission === 'move' || draft.mission === 'found' || draft.mission === 'setupcamp') && draft.route.length === 0) {
          draft.error = i18n.global.t('common.errors.clickMapForDestination');
        } else if (draft.mission === 'hunt' && !draft.targetCamp) {
          draft.error = i18n.global.t('common.errors.chooseCampToHunt');
        } else if ((draft.mission === 'attack' || draft.mission === 'support') && !draft.targetSettlementId) {
          draft.error = i18n.global.t('common.errors.chooseSettlementFor', { mission: missionName(draft.mission) });
        } else {
          draft.error = i18n.global.t('common.errors.selectAtLeastOneUnit');
        }
        return;
      }
      draft.submitting = true;
      draft.error = null;
      try {
        // The units leave the source realm's garrison; the open realm stays as it is.
        await api.dispatchArmy(source.realmId, request, this.ownerId ?? undefined);
        this.dispatchDraft = null;
        this.dispatchTargetBuildings = null;
        this.dispatchTargetBuildingsFor = null;
        this.dispatchTargetBuildingsError = false;
        // The units left the source realm, which may be another realm than the open one.
        await Promise.all([this.refreshArmies(), this.refreshOtherRealms()]);
        await this.refreshLiveSettlement(); // garrison shrank by the dispatched units
      } catch (err) {
        const message = apiErrorMessage(err, i18n.global.t('common.errors.dispatchFailed'));
        const camp = draft.targetCamp ? this.model.campAt(draft.targetCamp) : undefined;
        const addShips =
          rejectionCodeOf(err) === 'UnreachableLeg' &&
          shipsCouldCarry(
            draft.mission,
            !!camp && isSandCampFamily(camp.family),
            draft.unitCounts,
            source.garrisonSpots.flatMap((spot) => spot.stacks),
            useUnitCatalogueStore().byType,
          );
        draft.error = addShips ? `${message} ${i18n.global.t('apiErrors.hints.addShips')}` : message;
      } finally {
        draft.submitting = false;
      }
    },
    syncHud() {
      const renown = renownProjection.project(performance.now());
      if (renown) this.hud.renown = renown;
      const settlement = this.selectedSettlementId
        ? this.model.getSettlement(this.selectedSettlementId)
        : undefined;
      if (!settlement) return;
      this.hud.resources = { ...settlement.resources };
      this.hud.rates = { ...settlement.rates };
      this.hud.storageCap = this.model.storageCapForDisplay(settlement.id);
      // `reserved` only changes when the queue itself changes (a poll re-sets
      // it in `refreshLiveSettlement`), but `resources` keeps ticking locally
      // between polls — recompute `available` from the live figure every
      // tick instead of caching a snapshot that would drift stale.
      for (const kind of Object.keys(this.hud.available) as (keyof Resources)[]) {
        this.hud.available[kind] = Math.max(0, this.hud.resources[kind] - this.hud.reserved[kind]);
      }
      this.hud.settlementName = settlement.name;
      this.hud.level = settlement.level;
      this.hud.buildingsPlaced = this.model.countBuildings(settlement.id);
      this.hud.placedBuildingTypes = this.model.listPlacedBuildings(settlement.id);
      this.hud.claimedHexes = this.model.claimedHexCount(settlement.id);
      if (DEMO_MODE) {
        this.hud.quests = evaluateDemoQuests(
          {
            level: settlement.level,
            counts: this.model.countPlacedBuildingsByType(settlement.id),
            towerLevel: this.model.highestBuildingLevel(settlement.id, 'tower'),
          },
          this.demoClaimedQuests,
        );
      }
      this.hud.population = this.model.populationFor(settlement.id);
      this.hud.tick += 1;
    },
    /**
     * Runs one background poll, reporting its outcome to the connection
     * status store: a failure is recorded (and warned about) instead of
     * escaping as an unhandled rejection, a success clears the key again.
     * Never rejects.
     */
    async trackPoll(key: string, poll: () => Promise<unknown>, rerunIfBusy = false) {
      // A poll slower than its interval must not pile up a second copy of itself: the next tick skips until this one is done.
      // A push event is different: it says the data changed, so a refresh already under way may have missed it and runs again.
      if (pollsInFlight.has(key)) {
        if (rerunIfBusy) pollsStale.add(key);
        return;
      }
      pollsInFlight.add(key);
      const connection = useConnectionStatusStore();
      try {
        await poll();
        connection.clear(key);
      } catch (err) {
        console.warn(`poll "${key}" failed`, err);
        connection.report(key, err);
      } finally {
        pollsInFlight.delete(key);
      }
      if (pollsStale.delete(key)) await this.trackPoll(key, poll, true);
    },
    /**
     * Opens the push stream of the current world and refreshes what each event names (see `createPushDispatcher` for the
     * coalescing). A failed (re)connect is reported under the connection key `stream`; a stream the server ended cleanly is
     * reconnected without a report. A no-op without a world and
     * an owner, and in demo mode (nothing to push).
     *
     * `islandsGrew`: a planned reopen because the subscribed island set grew. The new stream is opened first and the old one
     * closed once the new one delivers its first event (the server sends `resync` first), so no event falls into a gap; that
     * initial `resync` only refreshes the world settlements (the islands are what changed), not everything shown.
     */
    startEventStream(options: { islandsGrew?: boolean } = {}) {
      const handover = !!options.islandsGrew && eventStream !== null && pushDispatcher !== null;
      if (handover) {
        // A handover still waiting for its first event is dropped; the stream it was to replace stays the one to retire.
        if (retiringStream) eventStream?.close();
        else retiringStream = eventStream;
      } else {
        this.stopEventStream();
      }
      if (DEMO_MODE || !this.worldId || !this.ownerId) return;
      const connection = useConnectionStatusStore();
      const refresh = (key: string, run: () => Promise<unknown>) => () => void this.trackPoll(key, run, true);
      const refreshArmies = refresh('armies', () => this.refreshArmies());
      const fogOverview = () => void this.fetchFogOverview();
      // Own armies moving change the overview's trail as well as the window; the foreign armies in sight ride the same read. The
      // trail timer fires on the client clock and can come before the server flips an army's last hex, and nothing re-arms it at a leg's
      // final crossing, so the event refetches the window too (an unchanged one is a 304).
      const armies = () => {
        refreshArmies();
        void this.fetchFogMask(true);
        fogOverview();
      };
      const refreshSettlement = refresh('settlement', () => this.refreshLiveSettlement());
      const otherRealms = refresh('otherRealms', () => this.refreshOtherRealms());
      // A settled build, training or decay changes the own realm and what the world map shows of it.
      const ownBuildings = refresh('ownBuildings', () => this.refreshOwnBuildings());
      const settlement = () => {
        refreshSettlement();
        otherRealms();
        ownBuildings();
      };
      const worldSettlements = refresh('worldSettlements', () => this.refreshRivalSettlements());
      const claims = refresh('claims', () => this.refreshClaimHolders());
      const trade = refresh('trade', () => this.refreshTradeAsync());
      const camps = refresh('camps', () => this.refreshCampStates());
      const renown = refresh('renown', () => this.refreshRenown());
      const reports = refresh('reports', () => useReportsStore().refresh());
      const dispatcher = handover && pushDispatcher ? pushDispatcher : createPushDispatcher({
        settlement,
        armies,
        // The foreign armies in sight are read by the same refresh as the own ones.
        foreignArmies: refreshArmies,
        // What the player sees or has explored changed: a tower or Longhouse, a guild change (`vision`), an army trail the server announced.
        fog: () => {
          void this.fetchFogMask(true);
          fogOverview();
          // Rival buildings and claim holders are filtered to what the player has explored: newly seen ground shows them.
          worldSettlements();
          claims();
        },
        reports,
        renown,
        trade,
        worldSettlements,
        claims,
        camps,
        resync: () => {
          settlement();
          refreshArmies();
          worldSettlements();
          claims();
          trade();
          camps();
          renown();
          reports();
          void this.fetchFogMask(true);
          fogOverview();
        },
      });
      pushDispatcher = dispatcher;
      let firstEvent = true;
      eventStream = openEventStream({
        worldId: this.worldId,
        ownerId: this.ownerId,
        islands: this.subscribedIslands(),
        onEvent: (kind) => {
          if (firstEvent) {
            firstEvent = false;
            if (handover) {
              retiringStream?.close();
              retiringStream = null;
              if (kind === 'resync') {
                // The new islands' settlements and camps: both reads are scoped to the subscribed set.
                dispatcher.push('worldSettlements');
                dispatcher.push('camps');
                return;
              }
            }
          }
          dispatcher.push(kind);
        },
        onConnected: () => connection.clear('stream'),
        onConnectFailed: (err) => {
          console.warn('push stream down', err);
          connection.report('stream', err);
        },
      });
    },
    stopEventStream() {
      eventStream?.close();
      eventStream = null;
      retiringStream?.close();
      retiringStream = null;
      pushDispatcher?.dispose();
      pushDispatcher = null;
      useConnectionStatusStore().clear('stream');
    },
    /**
     * `streamAfter`: the push stream opens once it settles instead of at once. The map page passes its first framed view, so the
     * stream's first `resync` already covers the islands on screen rather than a second stream reopening for them right after.
     */
    startHudSync(streamAfter?: Promise<void>) {
      this.stopHudSync();
      this.syncHud();
      this.syncHandle = setInterval(() => this.syncHud(), 1000);
      const generation = ++hudSyncGeneration;
      if (!DEMO_MODE) {
        // Live mode polls nothing: the stream starts with a `resync` that refetches everything shown, and from then on the army
        // scheduler, the commands and the sight index publish what changes (`startEventStream`). What the player's own walking armies
        // explore is the one thing without an event per step: `armFogTrailTimer` refetches the fog window when the next hex is crossed.
        fogTrailActive = true;
        if (!streamAfter) this.startEventStream();
        // A sync stopped or restarted in the meantime owns the stream now.
        else void streamAfter.then(() => generation === hudSyncGeneration && this.startEventStream());
      } else {
        void this.refreshDemoFogMask();
        this.demoFogPollHandle = setInterval(() => void this.refreshDemoFogMask(), DEMO_FOG_POLL_MS);
      }
    },
    stopHudSync() {
      hudSyncGeneration++;
      this.stopEventStream();
      if (this.syncHandle) clearInterval(this.syncHandle);
      this.syncHandle = null;
      if (this.demoFogPollHandle) clearInterval(this.demoFogPollHandle);
      this.demoFogPollHandle = null;
      fogTrailActive = false;
      if (fogTrailTimer) clearTimeout(fogTrailTimer);
      fogTrailTimer = null;
    },
    /**
     * Arms the one timer that refetches the fog window at the next edge crossing of an army of the player's own or of a guildmate's
     * (their live legs: `ownArmies` and the foreign armies that share their vision) into a hex inside the loaded window: the hexes such an
     * army walks over are explored at once, the mask grows with every step and the server publishes no event per step
     * (`docs/plans/push-channel-phase3.md`, D2), `FOG_TRAIL_AFTER_CROSSING_MS` after the crossing on the server clock. At least
     * `FOG_TRAIL_MIN_GAP_MS` after the last refetch. Re-armed after every `refreshArmies`
     * and every fetch of the window, cleared by `stopHudSync`. Does nothing while the HUD sync is not running.
     */
    armFogTrailTimer() {
      if (fogTrailTimer) clearTimeout(fogTrailTimer);
      fogTrailTimer = null;
      if (DEMO_MODE || !fogTrailActive || !this.fogWindow) return;
      const legs: TrailLeg[] = [
        ...this.ownArmies.flatMap((a) => (a.movement && !a.atHome && !a.supporting ? [a.movement] : [])),
        ...this.foreignArmies.flatMap((a) => (a.visionRadius !== null ? [a.movement] : [])),
      ];
      // The legs' instants are the server's: with the client clock ahead the refetch would come before the server counted the hex.
      const now = serverNow();
      const crossing = nextTrailCrossingMs(legs, windowBounds(this.fogWindow), now);
      if (crossing === null) return;
      const delay = Math.max(crossing + FOG_TRAIL_AFTER_CROSSING_MS - now, fogTrailLastAt + FOG_TRAIL_MIN_GAP_MS - Date.now(), 0);
      fogTrailTimer = setTimeout(() => {
        fogTrailTimer = null;
        fogTrailLastAt = Date.now();
        void this.fetchFogMask(true);
      }, delay);
    },
    /**
     * Rebuilds `fogCoverage` from the last chunk window and the last overview (either may be missing; without a window
     * there is nothing to build). The one place live mode builds it, so a window change and an overview change agree.
     */
    applyFogCoverage() {
      if (!fogWindowPixels) return;
      this.fogCoverage = markRaw(new FogCoverage(fogWindowPixels.bounds, fogWindowPixels.pixels, fogOverviewPixels));
    },
    /**
     * The chunk window to fetch now. While the camera stays inside the window
     * already loaded, that same window (no refetch, no shift — the margin is
     * the hysteresis); once it leaves, a fresh window around it. Before the
     * renderer has reported a viewport, the ground around the player's own
     * settlement, so the first fetch already has what they will look at.
     */
    desiredFogWindow(): ChunkRange {
      const world = this.worldRadius !== null ? worldChunkRange(this.worldRadius) : null;
      let viewport = this.fogViewport;
      if (!viewport) {
        const own = this.selectedSettlementId ? this.model.getSettlement(this.selectedSettlementId) : undefined;
        const texel = toTexel({ q: own?.q ?? 0, r: own?.r ?? 0 });
        const chunk = chunkOfTexel(texel.u, texel.v);
        viewport = { cuMin: chunk.cu, cuMax: chunk.cu, cvMin: chunk.cv, cvMax: chunk.cv };
      }
      const needed = fogWindowFor(viewport, world, 0);
      return this.fogWindow && rangeContains(this.fogWindow, needed) ? this.fogWindow : fogWindowFor(viewport, world);
    },
    /**
     * The renderer's report of which chunks the camera sees (it calls this
     * when that rectangle changes, not per frame). Cheap when the viewport is
     * still inside the loaded window; otherwise schedules one debounced
     * `fetchFogMask`. A no-op in demo mode (its mask is the whole demo world).
     */
    requestFogViewport(range: ChunkRange) {
      this.fogViewport = range;
      if (DEMO_MODE || !this.worldId || !this.ownerId) return;
      const world = this.worldRadius !== null ? worldChunkRange(this.worldRadius) : null;
      if (this.fogWindow && rangeContains(this.fogWindow, fogWindowFor(range, world, 0))) return;
      if (fogViewportTimer) clearTimeout(fogViewportTimer);
      fogViewportTimer = setTimeout(() => {
        fogViewportTimer = null;
        void this.fetchFogMask();
      }, FOG_VIEWPORT_DEBOUNCE_MS);
    },
    /**
     * Fetches the current player's fog mask for the chunk window around the
     * camera (map-fog-v2.md §3): one batched call, only the chunks whose
     * server `version` changed are decoded, and everything held is stitched
     * into one window bitmap (the shader keeps sampling a single texture),
     * stashed on `fogMaskBitmap` + `fogMaskBounds`, with the fetch's own
     * timing/version on `fogPerfStats` (read by FogPerfPanel). A no-op in
     * demo mode (there is no backend to ask) or before a world/owner is
     * known. Fetched when a `resync` or `fog` event arrives (an unchanged window is a body-less 304), at the next hex an army of the
     * player's walks over (`armFogTrailTimer`) and by `requestFogViewport` when the camera leaves the window; the view layer
     * (MapView.vue/LandingView.vue) watches `fogMaskBitmap` and pushes it
     * into the renderer via `HexMapRenderer.setFogMask`.
     */
    async fetchFogMask(rerunIfBusy = false) {
      if (DEMO_MODE || !this.worldId || !this.ownerId) return;
      // Guard re-entrancy: a fetch must never start on top of one still running
      // (a slow network, or — see refreshDemoFogMask's own comment — a loaded main
      // thread): each overlap adds more concurrent work, which makes the *next*
      // one slower still, compounding without bound instead of settling back
      // down once the slow patch passes. A caller that knows something changed
      // (`rerunIfBusy`: a push event, the trail timer) asks for one more run when
      // the one in flight is done, since that one may have read before the change.
      if (!fogMaskGate.tryEnter(rerunIfBusy)) return;

      fogPerfStats.maskFetchInFlight = true;
      const startedAt = performance.now();
      let succeeded = false;
      try {
        const window = this.desiredFogWindow();
        const sameWindow = rangesEqual(window, this.fogWindow);
        const result = await api.getFogChunks(this.worldId, this.ownerId, window, sameWindow ? this.fogEtag : null);

        if (!result.notModified) {
          const { data } = result;
          if (data.chunkSize !== FOG_CHUNK_SIZE) {
            throw new Error(`fog chunk size ${data.chunkSize} does not match this client's ${FOG_CHUNK_SIZE}`);
          }

          fogChunkCache.retain(window);
          const stale = data.chunks.filter((chunk) => !fogChunkCache.isCurrent(chunk));
          const decoded = await Promise.all(
            stale.map(async (chunk) => (chunk.png ? decodeChunkPng(chunk.png) : null)),
          );
          stale.forEach((chunk, i) => fogChunkCache.set(chunk, decoded[i]));

          if (stale.length > 0 || !sameWindow) {
            const bounds = windowBounds(window);
            const pixels = stitchWindow(window, fogChunkCache.pixelsByKey());
            const bitmap = await pixelsToBitmap(pixels, bounds.width, bounds.height);
            // Close the previous bitmap only once the new one is actually in
            // hand — closing it eagerly before the fetch settles would leave
            // a failed request having discarded the one usable bitmap this
            // store had.
            this.fogMaskBitmap?.close();
            this.fogMaskBitmap = markRaw(bitmap);
            fogWindowPixels = { bounds, pixels };
            this.applyFogCoverage();
            this.fogMaskBounds = bounds;
          }

          this.fogWindow = window;
          this.fogEtag = result.etag;
          fogPerfStats.maskVersion = result.etag;
        } else {
          this.fogWindow = window;
        }

        this.fogMaskError = null;
        useConnectionStatusStore().clear('fogMask');
        succeeded = true;
      } catch (err) {
        if (isWorldNotFound(err)) {
          // Unlike a transient failure, this world is never going to start
          // resolving again — leaving the previous bitmap in place (this
          // catch's usual best-effort behaviour) would just poll the same
          // dead id forever. Fire-and-forget: recovery re-bootstraps this
          // store asynchronously: awaiting it here would hold
          // `maskFetchInFlight` for the whole re-bootstrap, blocking every
          // other poll on this tick's interval.
          void this.recoverFromMissingWorld();
          return;
        }
        // Best-effort: any other failed fetch just leaves the previous
        // bitmap (or null) in place, same as any other poll in this store
        // that doesn't want a transient network blip to surface as a hard
        // error. It is recorded though, so a view with no bitmap yet can say
        // why instead of staying fogged silently.
        this.fogMaskError = err;
        console.warn('poll "fogMask" failed', err);
        useConnectionStatusStore().report('fogMask', err);
      } finally {
        fogPerfStats.maskFetchMs = performance.now() - startedAt;
        fogPerfStats.maskFetchInFlight = false;
        fogMaskGate.leave();
      }

      // The camera may have left the window while this fetch was in flight
      // (its own viewport request found the guard held and dropped out). Only
      // after a success: a failing fetch must wait for the next poll, not
      // spin.
      if (succeeded && this.fogViewport) {
        const world = this.worldRadius !== null ? worldChunkRange(this.worldRadius) : null;
        if (this.fogWindow && !rangeContains(this.fogWindow, fogWindowFor(this.fogViewport, world, 0))) {
          this.requestFogViewport(this.fogViewport);
        }
      }

      this.armFogTrailTimer();
      if (fogMaskGate.takeRerun()) await this.fetchFogMask();
    },
    /**
     * Fetches the whole-world coarse fog mask the shader blends in past the chunk window (fog-overview endpoint), stashed
     * on `fogOverviewBitmap` + `fogOverviewBounds`. Fetched on `fog`, `armies` and `resync` events (it may lag behind the trail of an
     * army that is still walking); an unchanged overview is a body-less 304. A no-op in demo mode (its mask is the whole world) or before a world/owner is known. Best-effort: a failed
     * fetch keeps the previous overview. An event that lands while a fetch is in flight runs it once more (that fetch may have read
     * before the change), like `fetchFogMask`.
     */
    async fetchFogOverview() {
      if (DEMO_MODE || !this.worldId || !this.ownerId) return;
      if (!fogOverviewGate.tryEnter(true)) return;
      try {
        await this.loadFogOverview(this.worldId, this.ownerId);
      } finally {
        fogOverviewGate.leave();
      }
      if (fogOverviewGate.takeRerun()) await this.fetchFogOverview();
    },
    async loadFogOverview(worldId: string, ownerId: string) {
      try {
        const result = await api.getFogOverview(worldId, ownerId, fogOverviewEtag);
        if (result.notModified) return;
        const { data } = result;
        const pixels = await decodeMaskPng(data.png, data.width, data.height);
        const bitmap = await pixelsToBitmap(pixels, data.width, data.height);
        // The world or owner switched while this was in flight: the overview belongs to the old one.
        if (this.worldId !== worldId || this.ownerId !== ownerId) {
          bitmap.close();
          return;
        }
        // Close the previous bitmap only once the new one exists (see fetchFogMask).
        this.fogOverviewBitmap?.close();
        this.fogOverviewBitmap = markRaw(bitmap);
        const bounds = maskBounds(
          data.minU,
          data.minV,
          data.minU + data.width * data.factor,
          data.minV + data.height * data.factor,
        );
        this.fogOverviewBounds = bounds;
        fogOverviewPixels = { bounds, factor: data.factor, width: data.width, height: data.height, pixels };
        this.applyFogCoverage();
        fogOverviewEtag = result.etag;
      } catch (err) {
        console.warn('poll "fogOverview" failed', err);
      }
    },
    /**
     * Demo mode's counterpart to `fetchFogMask` — there is no backend to
     * fetch a mask from, so this bakes one straight from `WorldModel`'s own
     * explored/visible state instead (see `lib/map/fog/demoFogMask.ts`).
     * Polled on `DEMO_FOG_POLL_MS` (startHudSync) so fog keeps catching up as the player explores.
     */
    async refreshDemoFogMask() {
      if (!DEMO_MODE) return;
      // Guard re-entrancy — see fetchFogMask's own comment for why this
      // matters generally; it matters *more* here specifically. Baking a
      // mask (generateCells' nested texel loop, then an OffscreenCanvas
      // PNG encode/decode round trip through convertToBlob/createImageBitmap)
      // is real synchronous+CPU work, not a network wait — measured at
      // several *seconds* on a loaded machine,
      // i.e. comparable to or longer than the demo fog poll interval itself. With no
      // guard, the interval fires again before the previous bake finishes,
      // so a second bake's cell loop runs concurrently with the first —
      // stealing the main thread from *everything* else (including, e.g., a
      // building placement's own render and any pending input dispatch)
      // and taking longer than either would alone, which only makes the
      // next overlap worse. That runaway pile-up, not any single bake, is
      // what could stall the page for tens of seconds under load.
      if (fogPerfStats.maskFetchInFlight) return;
      // Nothing the mask is baked from has moved since the last bake, so the
      // bake would produce the same bitmap. Fog changes when territory is
      // claimed or a settlement's vision grows — not on a timer — so on this
      // four-second poll the answer is almost always "skip", and what used to
      // be ~30ms of main thread every four seconds with the camera still is
      // now a string compare. See WorldModel.fogSignature.
      const signature = this.model.fogSignature();
      if (signature === this.demoFogSignature) return;

      fogPerfStats.maskFetchInFlight = true;
      const startedAt = performance.now();
      try {
        const bounds = demoMaskBounds(this.model);
        const baked = await buildDemoFogMask(this.model, bounds);
        if (!baked) return;
        // Recorded only once a bake actually produced a mask, so a bail-out
        // (no settlement yet) doesn't suppress the first real bake.
        this.demoFogSignature = signature;
        this.fogMaskBitmap?.close();
        this.fogMaskBitmap = markRaw(baked.bitmap);
        this.fogCoverage = markRaw(baked.coverage);
        this.fogMaskBounds = bounds;
        this.worldRadius = DEFAULT_GENERATION.worldRadius;
        fogPerfStats.maskVersion = 'demo';
      } finally {
        fogPerfStats.maskFetchMs = performance.now() - startedAt;
        fogPerfStats.maskFetchInFlight = false;
      }
    },
  },
});
