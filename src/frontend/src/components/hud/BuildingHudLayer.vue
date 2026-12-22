<script setup lang="ts">
// The building HUD: over every own building of the settlement view a marker (a hex dial with the level or the upgrade
// countdown, and, near and mid, a box docked to it). Every construction dial the renderer holds that no building marker shows
// (a new build, every dial while building info is off) is a dial-only marker: the same placement, hover, tap and occlusion code,
// just the dial. The canvas draws no construction dial at all. What a marker shows is lib/hud/buildingHud.ts; this layer feeds it from
// the stores, keeps the markers on their buildings frame by frame (CSS transforms written straight to the elements, like
// composables/useMapAnchor.ts, no Vue re-render per frame) and owns the H key (the toggle button itself is BuildingInfoToggle). A marker is sized
// like the Pixi progress dial: it scales with the map and grows on hover / tap (`markerScale`: at least 1.3x, at the smallest zoom to the size
// where the compact box shows). Hover = the mouse on its dial, its hex or its box; a tap = on its dial or box.
// The armies on the map (`armies`, lib/hud/armyHud.ts) join it: on a hex with a building marker (or a dial-only one) their lines sit at
// the foot of its box. Elsewhere the armies standing on a hex share a chips pill centred where a dial would be, and an army on the
// march has a pill of its own that rides on it (`armyHudScreenPoint`: where the renderer draws the army), so the pill does not jump
// from hex to hex. The pills show with building info on (full: the lines; levels only: the owner dot and the total), from mid on.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { buildingName } from '../../i18n/catalogueNames';
import { useAuthStore } from '../../stores/auth';
import { useBuildingCatalogueStore } from '../../stores/buildingCatalogue';
import { useHudPrefsStore } from '../../stores/hudPrefs';
import { useQuickUpgradeStore } from '../../stores/quickUpgrade';
import { useWorldStore } from '../../stores/world';
import { builtBuildingLevels, ownBuildings } from '../../composables/useBuildRing';
import { useIsMobile } from '../../composables/useIsMobile';
import { useHiddenUnderPhoneLayer, vPhoneHidden } from '../../composables/usePhoneLayer';
import {
  boxChangeFor,
  dialGoneAfterMs,
  dialShownAfterMs,
  useBuildingHudMotion,
  waveDelays,
  type MarkerParts,
} from '../../composables/useBuildingHudMotion';
import { prefersReducedMotion } from '../../lib/motion';
import { parseKey, type AxialCoord } from '../../lib/hex/coords';
import type { ArmyOverlayMarker, PointerTarget } from '../../lib/map/HexMapRenderer';
import { armyHudLines, armyLinesSignature, armyPills, type ArmyHudLine, type ArmyPillGroup } from '../../lib/hud/armyHud';
import {
  ageViewModel,
  hudMarkerKeys,
  buildingHudViewModel,
  hasHudMarker,
  markerBoxRect,
  markerScale,
  markerAt,
  pointInRect,
  type MarkerHitArea,
  rowsFor,
  rowsSignature,
  stackOrder,
  tierFor,
  type BuildingHudViewModel,
  type HudRow,
  type HudTier,
} from '../../lib/hud/buildingHud';
import { formatCountdownShort } from '../../lib/hud/countdown';
import { boostContextAt, type BuildingKind } from '../../lib/map/buildingEconomy';
import {
  DIAL_TAP_REVEAL_MS,
  dialHoverStep,
  dialPhase,
  dialProgress,
  dialRadiusPx,
  dialRemainingSeconds,
  nextTapReveal,
  type BlockedMarker,
  type ConstructionDial,
} from '../../lib/map/constructionDial';
import { circleIntersectsRect, markerFadeStep, type OcclusionCircle } from '../../lib/map/markerOcclusion';
import BuildingHudBox from './BuildingHudBox.vue';
import BuildingHudDial from './BuildingHudDial.vue';
import BuildingInfoToggle from './BuildingInfoToggle.vue';

/** The slice of HexMapRenderer the layer reads — kept narrow so tests (and other hosts) can hand it a stand-in. */
export interface BuildingHudRenderer {
  /** Screen point of the progress dial's centre over a building: lifted off the hex's centre. The marker's dial sits right there. */
  dialScreenPoint(coord: AxialCoord): { x: number; y: number };
  /** Screen point of an army's pill, over the point the army is drawn at this frame. `army` is one of the overlay's markers. */
  armyHudScreenPoint(army: ArmyOverlayMarker): { x: number; y: number };
  /** `camera.zoom / SETTLEMENT_DEFAULT_ZOOM`: what the markers size themselves by (`markerScale`). */
  readonly dialMapScale: number;
  /** The renderer's own "may this key drive the map" guard (no Ctrl/Meta/Alt, not typing, not covered or locked). */
  keyDrivesMap(e: KeyboardEvent): boolean;
  /** The mouse over the map in canvas px (null: touch, or over a panel) and the hovered hex (over a marker: its own, see `setPointerTarget`): what a marker hovers by. */
  readonly mousePoint: { x: number; y: number } | null;
  readonly hoveredHexKey: string | null;
  /** Touch taps on the map, which still reach the map itself: a tap on a marker's dial reveals it. */
  setTapObserver(fn: ((screen: { x: number; y: number }) => void) | null): void;
  /** A click or tap on a marker (dial or box) reaches the hex the marker belongs to, not the one it is drawn over. */
  setPointerTarget(target: PointerTarget | null): void;
  /** Called once per rendered map frame after the camera moved: the markers are placed from it, in the frame the canvas presents. */
  setFrameObserver(fn: (() => void) | null): void;
  /** The open ring menu's footprint (canvas px); markers beneath it fade out like the progress dials do. */
  readonly markerOcclusionCircle: OcclusionCircle | null;
  /** The fog hides the whole map (it is loading, or the first fog mask is fading in): no marker shows or reacts meanwhile. */
  readonly fogCoversMap: boolean;
  /** While the building markers are shown they sit on the settlements: the renderer fades the settlement name badges out meanwhile. */
  setSettlementBadgeCovered(covered: boolean): void;
  /** The construction dials the renderer holds: the queue's, plus finishing and refused ones. Replaced on every change. */
  readonly constructionDialList: readonly ConstructionDial[];
  /** The markers playing the blocked-upgrade animation (a quick upgrade hit a building that cannot be upgraded now). Replaced on every change. */
  readonly blockedMarkerList: readonly BlockedMarker[];
  /**
   * Called as soon as one of the two lists above was replaced, between map frames too: a refusal's animation is timed from its
   * own moment, and the next frame can be a second away on a paced map. The layer reads the lists only then (and when it attaches).
   */
  setHudListObserver(fn: (() => void) | null): void;
}

const props = withDefaults(
  defineProps<{
    renderer: BuildingHudRenderer | null | undefined;
    /** Markers over the own buildings and the switch for them; false = only the dial-only markers of the construction dials. */
    buildingMarkers?: boolean;
    /** The armies on the map, as the renderer draws them (MapView's army overlay): their lines and chips pills. */
    armies?: readonly ArmyOverlayMarker[];
  }>(),
  { buildingMarkers: true, armies: () => [] },
);
const emit = defineEmits<{
  /** Whether the mouse hovers some marker (a tap reveal does not count); sent when it changes, so the map can hold back its tile tooltip. */
  'update:hovering': [hovering: boolean];
}>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const world = useWorldStore();
const auth = useAuthStore();
const catalogue = useBuildingCatalogueStore();
const prefs = useHudPrefsStore();
const quick = useQuickUpgradeStore();
const isMobile = useIsMobile();
const hudHidden = useHiddenUnderPhoneLayer();
const motion = useBuildingHudMotion();

/**
 * The markers are wanted: the player switched building info on, or the quick upgrade applies (a held Shift, or its mode), whose
 * glyphs live on them. One switch for both, so the show / hide animation below is the same one.
 */
const markersWanted = computed(() => prefs.buildingInfo || quick.applies);
/**
 * The look the markers were last shown with (levels only, or full: also the quick upgrade's markers while the HUD is off). It
 * stays while they hide, so a hide keeps what was on screen: no boxes growing after levels only, none dropping after full.
 */
const shownLook = ref<'full' | 'levels'>(prefs.buildingHudMode === 'levels' ? 'levels' : 'full');
watch(
  [markersWanted, () => prefs.buildingHudMode],
  ([wanted, mode]) => {
    if (wanted) shownLook.value = mode === 'levels' ? 'levels' : 'full';
  },
  { flush: 'sync' },
);
/** Levels only: the dials stand alone, a box shows only on the hovered (or tapped) marker. */
const levelsOnly = computed(() => (markersWanted.value ? prefs.buildingHudMode === 'levels' : shownLook.value === 'levels'));
/**
 * The armies' chips pills are part of building info (not of the quick upgrade's markers): held like `shownLook` while the markers
 * hide, so they leave with them.
 */
const armyPillsOn = ref(prefs.buildingInfo);
watch(
  [markersWanted, () => prefs.buildingInfo],
  ([wanted, info]) => {
    if (wanted) armyPillsOn.value = info;
  },
  { flush: 'sync' },
);

/** The markers are in the DOM: from the moment they are switched on until their hide animation has ended. */
const rendered = ref(props.buildingMarkers && markersWanted.value);

/** Every marker's current tier (they differ while one is hovered); the placement loop writes it only when it changes. */
const tiers = ref<Record<string, HudTier>>({});
const tierOf = (key: string): HudTier => tiers.value[key] ?? 'mid';

/** The renderer's `fogCoversMap` as of the last frame: the markers are hidden while the fog hides the map under them. */
const fogCovered = ref(false);

/** Bumped when the renderer's dial list changes (a refusal, a finish, a new order): the markers read their order dial from it. */
const dialsVersion = ref(0);
/** When a quick upgrade last hit each blocked building (hex key): the marker's dial plays the refusal from then (`BuildingHudDial`). */
const blockedAt = ref<Record<string, number>>({});

/** The dial is drawn at the progress dial's default-zoom size; the marker is scaled to the live size factor `zs`. */
const DIAL_RADIUS = dialRadiusPx(1);

interface Marker {
  key: string;
  coord: AxialCoord;
  type: string;
  name: string;
  level: number;
  vm: BuildingHudViewModel;
}

/**
 * What the building list looks like, as one string: in the demo the local model is not reactive (a placed building shows up with
 * the next `hud.tick`), so this is how the heavy view models notice a change without being rebuilt every second.
 */
const buildingsKey = computed(() => {
  void world.hud.tick;
  return ownBuildings(world)
    .map((b) => `${b.q},${b.r},${b.type},${b.level}`)
    .join(';');
});

/**
 * Every marker's view model, built from what changes only when something changed: the polled stock, queue, catalogue, the
 * building list and the renderer's dial list. The countdowns inside it stay as fetched; `markers` below ages them each second.
 */
const baseMarkers = computed<Marker[]>(() => {
  void dialsVersion.value;
  void buildingsKey.value;
  if (!rendered.value || !props.buildingMarkers || !world.selectedSettlementId) return [];
  const hud = world.hud;
  const feast = hud.feast
    ? {
        secondsLeft: hud.feast.endsInSeconds,
        totalSeconds: (Date.parse(hud.feast.endsAtGameTime) - Date.parse(hud.feast.startedAtGameTime)) / 1000,
        renownGain: hud.feast.renownGain,
      }
    : null;
  const builtLevels = builtBuildingLevels(world);
  const tileAt = (q: number, r: number) => world.model.getTile(q, r);
  const orderDials = new Map<string, ConstructionDial>();
  for (const d of props.renderer?.constructionDialList ?? []) orderDials.set(`${d.coord.q},${d.coord.r}`, d);
  const now = Date.now();

  return ownBuildings(world)
    .filter(hasHudMarker)
    .map((b) => {
      const coord = { q: b.q, r: b.r };
      const tile = tileAt(b.q, b.r);
      const boost = boostContextAt(b.type as BuildingKind, { ...coord, bog: tile.bog, ownerId: tile.ownerId }, tileAt);
      const vm = buildingHudViewModel({
        coord,
        type: b.type,
        level: b.level,
        definitions: catalogue.byType[b.type],
        queue: hud.queue,
        longhouseLevel: hud.level,
        builtLevels,
        available: hud.available,
        storageCap: hud.storageCap,
        rates: hud.rates,
        construction: hud.construction,
        worldSpeedFactor: world.worldSpeedFactor,
        wisdomFactor: world.model.wisdomFactor(world.selectedSettlementId!),
        onLake: boost.onLake,
        radiusBoostPercent: boost.radiusBoostPercent,
        feast,
        garrison: hud.garrison,
        trainingQueue: hud.trainingQueue,
        orderDial: orderDials.get(`${b.q},${b.r}`) ?? null,
        nowMs: now,
      });
      return { key: `${b.q},${b.r}`, coord, type: b.type, name: buildingName(b.type), level: b.level, vm };
    });
});

/** The markers with their countdowns aged to now: only the ones that tick get a new object, so the rest stay as they were. */
const markers = computed<Marker[]>(() => {
  void world.hud.tick; // the countdowns tick every second
  const now = Date.now();
  const since = {
    queue: (now - world.hud.queueFetchedAt) / 1000,
    training: (now - world.hud.trainingQueueFetchedAt) / 1000,
    feast: (now - world.hud.feastFetchedAt) / 1000,
  };
  return baseMarkers.value.map((m) => {
    const vm = ageViewModel(m.vm, since);
    return vm === m.vm ? m : { ...m, vm };
  });
});

/**
 * A construction dial no building marker shows: its own marker, just the dial. The hexes a marker owns are the ones it shows
 * (`ownedKeys`); a marker still handing its dial over (`notOwned`) does not own its hex yet.
 */
interface DialOnlyMarker {
  /** Key of the element (`d:q,r`): distinct from a building marker's on the same hex while one hands over to the other. */
  key: string;
  hexKey: string;
  coord: AxialCoord;
  dial: ConstructionDial;
  ring: 'upgrading';
  progress: number;
  label: string;
  time: boolean;
  urgent: boolean;
}

/** The hexes whose construction dial a building marker draws. */
const ownedKeys = computed(() => new Set(rendered.value ? markers.value.map((m) => m.key).filter((key) => !notOwned.value.has(key)) : []));

/** The countdown goes yellow in its last minute, like the canvas dial did. */
const DIAL_URGENT_SECONDS = 60;

const dialOnly = computed<DialOnlyMarker[]>(() => {
  void world.hud.tick; // the countdowns tick every second
  void dialsVersion.value;
  const owned = ownedKeys.value;
  const now = Date.now();
  const reduced = prefersReducedMotion();
  const out: DialOnlyMarker[] = [];
  for (const dial of props.renderer?.constructionDialList ?? []) {
    const hexKey = `${dial.coord.q},${dial.coord.r}`;
    if (owned.has(hexKey)) continue;
    const phase = dialPhase(dial, now, reduced);
    if (!phase) continue;
    const building = phase.kind === 'building';
    const remaining = building ? dialRemainingSeconds(dial, now) : null;
    const label = building ? (remaining === null ? '…' : formatCountdownShort(remaining)) : phase.kind === 'queued' ? `#${phase.position ?? ''}` : '';
    out.push({
      key: `d:${hexKey}`,
      hexKey,
      coord: dial.coord,
      dial,
      ring: 'upgrading',
      progress: building ? dialProgress(dial, now) : 0,
      label,
      time: building,
      urgent: building && remaining !== null && remaining <= DIAL_URGENT_SECONDS,
    });
  }
  return out;
});

/** Every army's line by the hex it stands on (lib/hud/armyHud.ts); the march times tick every second. */
const armyLines = computed<Map<string, ArmyHudLine[]>>(() => {
  void world.hud.tick;
  return armyHudLines(props.armies, Date.now());
});

/** The armies by id: a pill's army, to place the pill where the renderer draws it. */
const armyById = computed(() => new Map(props.armies.map((a) => [a.id, a])));

/** An army's chips pill (`armyPills`): the standing armies of a hex that has no marker share one, a marching army has its own. */
const pills = computed<(ArmyPillGroup & { coord: AxialCoord; army: ArmyOverlayMarker })[]>(() => {
  if (!rendered.value || !props.buildingMarkers || !armyPillsOn.value) return [];
  const marked = new Set([...markers.value.map((m) => m.key), ...dialOnly.value.map((d) => d.hexKey)]);
  // Every line comes from one of `armies`, so its army is always there.
  return armyPills(armyLines.value, marked).map((p) => ({ ...p, coord: parseKey(p.hexKey), army: armyById.value.get(p.armyId)! }));
});

/** What the placement loop places: the building markers, the dial-only ones, then the armies' pills (`pill`: no dial). */
interface Placeable {
  key: string;
  /** The hex ("q,r"): what a tap or the hovered hex is matched against. */
  hexKey: string;
  coord: AxialCoord;
  pill?: boolean;
  /** A pill's army: the pill is placed where it is drawn. */
  army?: ArmyOverlayMarker;
  /** A marching army's own pill: it hovers with the mouse on the pill itself, not on a hex it is passing. */
  moving?: boolean;
}

/** Where a marker sits on screen: a pill at its army's drawn point, any other over its hex's dial point. */
function anchorOf(renderer: BuildingHudRenderer, m: { coord: AxialCoord; army?: ArmyOverlayMarker }): { x: number; y: number } {
  return m.army ? renderer.armyHudScreenPoint(m.army) : renderer.dialScreenPoint(m.coord);
}
const placeables = computed<Placeable[]>(() => [
  ...markers.value.map((m) => ({ key: m.key, hexKey: m.key, coord: m.coord })),
  ...dialOnly.value,
  ...pills.value.map((p) => ({ key: p.key, hexKey: p.hexKey, coord: p.coord, pill: true, army: p.army, moving: p.moving })),
]);

/** The marker the mouse or a tap is on right now (set by the placement loop only when it changes). */
const hoveredKey = ref<string | null>(null);

type QuickMode = 'premium' | 'locked' | undefined;
/**
 * What the hovered marker's box adds for quick upgrade: while it applies, the next level's cost and time; a free account holding
 * Shift gets the premium line instead (docs/design/premium-gating-ux.md: visible, disabled, explained).
 */
function quickModeOf(key: string): QuickMode {
  if (hoveredKey.value !== key) return undefined;
  if (quick.applies) return 'premium';
  return !quick.available && quick.shiftHeld ? 'locked' : undefined;
}

/** Whether a box (or pill) at `key`, on hex `hexKey`, shows: from mid on, and in levels only on the hovered marker alone. */
function boxShows(key: string): boolean {
  const tier = tierOf(key);
  return (tier === 'mid' || tier === 'near') && (!levelsOnly.value || hoveredKey.value === key);
}

/** The army lines at the foot of the box of the marker `key` on hex `hexKey`, while its box shows. */
function boxArmy(key: string, hexKey: string): ArmyHudLine[] | null {
  return boxShows(key) ? (armyLines.value.get(hexKey) ?? null) : null;
}

/** Whether an army's pill shows its lines: from mid on (levels only too, as the dot and the total). */
function pillShows(key: string): boolean {
  const tier = tierOf(key);
  return tier === 'mid' || tier === 'near';
}

/**
 * Each marker's rows, worked out again only when its view model, its tier, the premium flag or whether an army stands there is not
 * what the last ones were made from.
 */
const rowMemo = new Map<string, { vm: BuildingHudViewModel; tier: HudTier; premium: boolean; quick: QuickMode; shift: boolean; army: boolean; rows: HudRow[] }>();
const rowsByKey = computed<Record<string, HudRow[]>>(() => {
  const out: Record<string, HudRow[]> = {};
  const premium = auth.isPremium;
  const shift = quick.shiftUpgrades;
  for (const m of markers.value) {
    if (levelsOnly.value && hoveredKey.value !== m.key) {
      out[m.key] = [];
      continue;
    }
    const tier = tierOf(m.key);
    const mode = quickModeOf(m.key);
    const army = armyLines.value.has(m.key);
    const hit = rowMemo.get(m.key);
    if (hit && hit.vm === m.vm && hit.tier === tier && hit.premium === premium && hit.quick === mode && hit.shift === shift && hit.army === army) {
      out[m.key] = hit.rows;
      continue;
    }
    const rows = rowsFor(m.vm, tier, { premium, quick: mode, shift, army });
    rowMemo.set(m.key, { vm: m.vm, tier, premium, quick: mode, shift, army, rows });
    out[m.key] = rows;
  }
  for (const key of rowMemo.keys()) if (!(key in out)) rowMemo.delete(key);
  return out;
});

// ---- geometry (port of the design reference's dock8Html, drawn at zs = 1; the whole marker is scaled) ---------------------

const DIAL_PAD = (6 * DIAL_RADIUS) / 27.5 / 2 + 1;

/** A pill's footprint on screen: centred on its anchor, at scale `zs`. */
function pillRect(x: number, y: number, size: { w: number; h: number }, zs: number) {
  return { x: x - (size.w / 2) * zs, y: y - (size.h / 2) * zs, w: size.w * zs, h: size.h * zs };
}
const DIAL_HALF = DIAL_RADIUS + DIAL_PAD;

/** The dial's centre is the marker's anchor point: the progress dial's centre. */
const innerStyle = { left: `${-DIAL_HALF}px`, top: `${-DIAL_HALF}px`, height: `${2 * DIAL_HALF}px` };

/** The box starts on the dial's vertical centre line, behind the dial, with its text clear of the dial's right half. */
/**
 * How far the quick look's level hex (BuildingHudDial: on the dial's lower right corner point, 0.6 of the dial) reaches past the
 * dial's right edge, ring included: the box's content moves right by this much so the hex never covers it. The box itself keeps
 * its place against the dial and grows to the right (no gap between dial and box).
 */
const LEVEL_HEX_OVERHANG = (0.866 * 0.98 + 0.6 * 0.866 - 0.866) * DIAL_RADIUS + 2;

function boxStyle(currentTier: HudTier, quickLook = false) {
  const half = (DIAL_RADIUS * Math.sqrt(3)) / 2;
  return {
    maxHeight: `${2 * DIAL_RADIUS}px`,
    marginLeft: `${-DIAL_HALF}px`,
    paddingLeft: `${half + (currentTier === 'near' ? 9 : 7) + (quickLook ? LEVEL_HEX_OVERHANG : 0)}px`,
  };
}

const rowsOf = (m: Marker): HudRow[] => rowsByKey.value[m.key] ?? [];

/**
 * The quick upgrade look of a marker whose dial shows the plain state: while it applies, a glyph in place of the level - an
 * upgrade that can be ordered now (`ready`) or one that cannot yet (short of resources, the longhouse, a prerequisite or room in
 * the stores). Max, running, queued and the other order dials keep what they show; the far tier is the ring only.
 */
function glyphOf(m: Marker): 'up' | 'wait' | undefined {
  if (!quick.applies || tierOf(m.key) === 'far' || m.vm.dial.kind !== 'state') return undefined;
  switch (m.vm.upgrade.state) {
    case 'ready':
      return 'up';
    case 'short':
    case 'longhouse':
    case 'prereq':
    case 'storage':
      return 'wait';
    default:
      return undefined;
  }
}

/**
 * Inside the dial: the countdown of a running upgrade or raze, `#place` of a queued order, else the level; the far tier is the
 * ring only, the level tier hides a countdown (its smaller font would be unreadable there). A pending, refused or finishing dial draws its own symbols instead of a number; an upgrade or raze whose time is up
 * (`settling`, or the finish animation) shows none until the poll brings the new state.
 */
function labelOf(m: Marker): string {
  if (tierOf(m.key) === 'far') return '';
  if (glyphOf(m)) return '';
  const { dial } = m.vm;
  switch (dial.kind) {
    case 'upgrading':
    case 'razing':
      // Time up (the finish animation, or the poll has not brought the new state yet): no number.
      if (tierOf(m.key) === 'level') return '';
      return (dial.secondsLeft ?? 0) > 0 ? formatCountdownShort(dial.secondsLeft!) : '';
    case 'queued':
      return `#${dial.queuePosition ?? ''}`;
    case 'pending':
    case 'rejected':
    case 'finishing':
    case 'settling':
      return '';
    default:
      return String(m.level);
  }
}

// ---- hover / tap (like the progress dial: grows to its default-zoom size, comes to the front) --------------------------------

// The markers take no pointer input (like the canvas dials they never block the map's wheel and drags). Hover, clicks and taps
// are the map's, which asks the layer which marker the pointer is on (`pointerTargetAt`) and then means that marker's hex: its
// outline and tooltip, its ring menu, its quick upgrade.
let tapKey: string | null = null;
let tapAtMs = 0;
const hoverT = new Map<string, number>();
/** Where each marker's dial is drawn right now (canvas px, radius), for the tap hit test; absent while it is faded out. */
const dialDiscs = new Map<string, { key: string; cx: number; cy: number; r: number }>();
/** Where each marker's box is drawn right now (canvas px); absent while it has none. The box takes no pointer: the mouse on it makes it see-through. */
const boxRects = new Map<string, { x: number; y: number; w: number; h: number }>();
/** The markers whose box the mouse is on right now (drawn see-through, the map under it takes the hover). */
const seeThrough = new Set<string>();

/** The marker (its dial disc; the box takes no pointer) at canvas point `screen` as placed in the last frame, or null: the top-most of several. */
function placedMarkerAt(screen: { x: number; y: number }): MarkerHitArea | null {
  if (hudHidden.value || fogCovered.value) return null;
  const areas: MarkerHitArea[] = [];
  for (const [key, disc] of dialDiscs) areas.push({ key, hexKey: disc.key, disc, z: lastZ.get(key) ?? 0 });
  return markerAt(screen, areas);
}

/** A tap on a marker reveals it (a second one closes it); a tap elsewhere closes a revealed one. */
function onMapTap(screen: { x: number; y: number }) {
  tapKey = nextTapReveal(tapKey, placedMarkerAt(screen)?.hexKey ?? null);
  tapAtMs = Date.now();
}

/**
 * The hex the pointer at canvas point `screen` means (`setPointerTarget`): on a marker, its building's hex, not the one it is
 * drawn over, for the hover, the ring menu and quick upgrade. A route being plotted (dispatch, field order) or the send picker's target
 * keeps the hex under the pointer.
 */
function pointerTargetAt(screen: { x: number; y: number }): AxialCoord | null {
  if (world.dispatchDraft || world.fieldOrderDraft || world.sendPicker) return null;
  const hexKey = placedMarkerAt(screen)?.hexKey;
  return hexKey === undefined ? null : (placeables.value.find((p) => p.hexKey === hexKey)?.coord ?? null);
}

/** A placed marker (not faded, layer not hidden) stands on hex `key`: hovering that hex hovers the marker, which shows the details. */
function marksHex(key: string): boolean {
  if (hudHidden.value || fogCovered.value) return false;
  for (const disc of dialDiscs.values()) if (disc.key === key) return true;
  return false;
}

/** What the map asks the layer about the pointer (`setPointerTarget`). */
const pointerTarget: PointerTarget = { at: pointerTargetAt, marksHex };

/**
 * The marker the mouse is directly on (its dial disc; the box takes no pointer), or null. Of several the one stacked on top wins (`stackOrder`:
 * the hovered one, else the right-most). A direct hit beats the hex under the mouse, which is often a neighbour's.
 */
function directHit(mouse: { x: number; y: number } | null, candidates: { key: string; x: number; y: number; zs: number }[]): string | null {
  if (!mouse) return null;
  const ranked = stackOrder(candidates.map((c) => ({ ...c, hovered: (hoverT.get(c.key) ?? 0) > 0 })));
  const areas = ranked.map(({ key, x, y, zs }, z): MarkerHitArea => ({ key, hexKey: key, disc: { cx: x, cy: y, r: dialRadiusPx(zs) }, z }));
  return markerAt(mouse, areas)?.key ?? null;
}

/** Draws a marker's box see-through while the mouse is on it (`.hud-marker__box--see-through`), touching the class only on a change. */
function setSeeThrough(key: string, on: boolean) {
  if (seeThrough.has(key) === on) return;
  if (on) seeThrough.add(key);
  else seeThrough.delete(key);
  observedBoxes.get(key)?.classList.toggle('hud-marker__box--see-through', on);
}

// ---- per-frame placement --------------------------------------------------------------------------------------------------

const root = ref<HTMLElement | null>(null);
const elements = new Map<string, HTMLElement>();
const lastZ = new Map<string, number>();
/** The transform / visibility string last written per marker, so the frame loop only touches the style when one changed. */
const lastTransform = new Map<string, string>();
const lastVisibility = new Map<string, string>();

// The layer's size, kept up to date by the same ResizeObserver as the boxes' sizes (ensureBoxObserver) so the frame loop never reads the layout for it. Until the first
// observation it is read once from the element and then cached the same way.
let rootSize: { w: number; h: number } | null = null;

/** Ring-menu fade per marker (`markerFadeStep`); absent = fully visible. */
const visibility = new Map<string, number>();
/** Markers the placement loop has placed once already; the first frame still settles the tier a marker mounts with. */
const placedOnce = new Set<string>();
/** Markers whose first frame is over: only these animate a tier or content change (not the one that sets the tier up). */
const settled = new Set<string>();

// Each box's unscaled size, kept up to date by a ResizeObserver so the frame loop never reads the layout for it. A box that is
// folding or morphing may report a size mid-animation; that is fine for hit testing and occlusion.
/** The marker a DOM element of it belongs to. */
const keyOf = (el: Element) => {
  const marker = el.closest('.hud-marker');
  const army = marker?.getAttribute('data-army');
  return army ? `a:${army}` : (marker?.getAttribute('data-coord') ?? '');
};
const boxSizes = new Map<string, { w: number; h: number }>();
const observedBoxes = new Map<string, HTMLElement>();
let boxObserver: ResizeObserver | null = null;

function ensureBoxObserver(): ResizeObserver {
  if (boxObserver) return boxObserver;
  boxObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const el = entry.target as HTMLElement;
      // The border box (the near / mid padding change a marker's box); where the entry has no border-box size, the layout size.
      const size = entry.borderBoxSize?.[0];
      const measured = size ? { w: size.inlineSize, h: size.blockSize } : { w: el.offsetWidth, h: el.offsetHeight };
      if (el === root.value) {
        rootSize = measured;
        continue;
      }
      const key = keyOf(el);
      if (!key || observedBoxes.get(key) !== el) continue;
      boxSizes.set(key, measured);
    }
  });
  return boxObserver;
}

function setBox(key: string, el: unknown) {
  const previous = observedBoxes.get(key);
  if (el instanceof HTMLElement) {
    if (previous === el) return;
    if (previous) boxObserver?.unobserve(previous);
    observedBoxes.set(key, el);
    el.classList.toggle('hud-marker__box--see-through', seeThrough.has(key));
    ensureBoxObserver().observe(el, { box: 'border-box' });
    return;
  }
  if (previous) boxObserver?.unobserve(previous);
  observedBoxes.delete(key);
  boxSizes.delete(key);
  boxRects.delete(key);
}

function setElement(key: string, el: unknown) {
  if (el instanceof HTMLElement) elements.set(key, el);
  else {
    elements.delete(key);
    lastZ.delete(key);
    lastTransform.delete(key);
    lastVisibility.delete(key);
    dialDiscs.delete(key);
    boxRects.delete(key);
    seeThrough.delete(key);
    hoverT.delete(key);
    visibility.delete(key);
    placedOnce.delete(key);
    settled.delete(key);
    // A marker mounted again later settles its tier afresh instead of starting on the one it left with.
    if (key in tiers.value) {
      const { [key]: _gone, ...rest } = tiers.value;
      tiers.value = rest;
    }
  }
}

const boxOf = (key: string) => elements.get(key)?.querySelector<HTMLElement>('.hud-marker__box') ?? null;

let lastFrameMs = 0;
let mouseHoveringBefore = false;
function setMouseHovering(on: boolean) {
  if (on === mouseHoveringBefore) return;
  mouseHoveringBefore = on;
  emit('update:hovering', on);
}
let lastDialList: readonly ConstructionDial[] | null = null;
let lastBlockedList: readonly BlockedMarker[] | null = null;

/**
 * Takes over the renderer's construction dials and blocked markers when either list was replaced. Runs when the renderer reports
 * a change (`setHudListObserver`), so a refusal's animation starts the moment it was refused, not at the next map frame, and once
 * when the layer attaches to a renderer.
 */
function syncLists() {
  const renderer = props.renderer;
  if (!renderer) return;
  if (renderer.constructionDialList !== lastDialList) {
    lastDialList = renderer.constructionDialList;
    dialsVersion.value += 1;
  }
  if (renderer.blockedMarkerList !== lastBlockedList) {
    lastBlockedList = renderer.blockedMarkerList;
    blockedAt.value = Object.fromEntries(lastBlockedList.map((b) => [b.key, b.atMs]));
  }
}

/** Runs from the renderer's own frame (`setFrameObserver`), never from a rAF of its own: the camera it reads is the one just drawn. */
function tick() {
  const renderer = props.renderer;
  const nowMs = Date.now();
  const dtMs = lastFrameMs ? Math.min(100, nowMs - lastFrameMs) : 0;
  lastFrameMs = nowMs;
  if (!renderer) {
    setMouseHovering(false);
    return;
  }
  fogCovered.value = renderer.fogCoversMap;
  if (fogCovered.value) {
    setMouseHovering(false);
    return;
  }
  if (tapKey !== null && nowMs - tapAtMs >= DIAL_TAP_REVEAL_MS) tapKey = null;
  // Nothing to place (the landing page without an order, building info off and no dial): no layout read in the map's frame.
  if (placeables.value.length === 0) {
    setMouseHovering(false);
    return;
  }
  const mapScale = renderer.dialMapScale;
  if (!rootSize && root.value) rootSize = { w: root.value.offsetWidth, h: root.value.offsetHeight };
  const width = rootSize?.w ?? window.innerWidth;
  const height = rootSize?.h ?? window.innerHeight;
  const circle = renderer.markerOcclusionCircle;
  const placed: { key: string; x: number; hovered: boolean }[] = [];
  let hoveredNow: string | null = null;
  const mouse = renderer.mousePoint;
  // A marker the mouse is directly on wins over the hex under it for every marker.
  const direct = directHit(
    mouse,
    placeables.value.flatMap((m) => {
      // A pill has no dial to point at: it hovers with its hex, a marching army's own pill with the mouse on the pill.
      if (m.pill || !elements.has(m.key)) return [];
      // While a hex is handed over, its dial-only marker sits on the building marker's dial: the one whose dial shows takes
      // the hit (the building marker's is hidden while `notOwned` has its hex).
      const handedOver = notOwned.value.has(m.hexKey);
      if (m.key === m.hexKey ? handedOver : elements.has(m.hexKey) && !handedOver) return [];
      return [{ key: m.key, ...renderer.dialScreenPoint(m.coord), zs: markerScale(mapScale, hoverT.get(m.key) ?? 0) }];
    }),
  );
  let mouseHovering = false;
  let tiersChanged = false;
  const nextTiers: Record<string, HudTier> = {};
  for (const marker of placeables.value) {
    const el = elements.get(marker.key);
    if (!el) continue;
    if (placedOnce.has(marker.key)) settled.add(marker.key);
    else placedOnce.add(marker.key);
    const { x, y } = anchorOf(renderer, marker);
    // Beneath an open ring menu a marker fades out and stops reacting, like the progress dials.
    const vis0 = visibility.get(marker.key) ?? 1;
    let vis = vis0;
    let occluded = false;
    if (circle || vis0 < 1) {
      const zsNow = markerScale(mapScale, hoverT.get(marker.key) ?? 0);
      const boxSize = boxSizes.get(marker.key);
      const boxWidth = boxSize?.w ?? 0;
      occluded =
        circle !== null &&
        circleIntersectsRect(
          circle,
          marker.pill
            ? pillRect(x, y, boxSize ?? { w: 0, h: 0 }, zsNow)
            : {
                x: x - DIAL_HALF * zsNow,
                y: y - DIAL_HALF * zsNow,
                w: Math.max(DIAL_HALF, boxWidth) * zsNow + DIAL_HALF * zsNow,
                h: 2 * DIAL_HALF * zsNow,
              },
        );
      vis = markerFadeStep(vis0, occluded, dtMs, prefersReducedMotion());
      if (vis < 1) visibility.set(marker.key, vis);
      else visibility.delete(marker.key);
    }
    if (vis !== vis0 || el.dataset.occluded !== (occluded ? '1' : '0')) {
      el.style.opacity = vis < 1 ? vis.toFixed(2) : '';
      el.dataset.occluded = occluded ? '1' : '0';
      el.classList.toggle('hud-marker--occluded', occluded || vis < 1);
    }
    const boxSize = boxSizes.get(marker.key);
    const byMouse =
      !occluded &&
      (direct !== null
        ? direct === marker.key
        : marker.moving
          ? mouse !== null && boxSize !== undefined && pointInRect(mouse, pillRect(x, y, boxSize, markerScale(mapScale, hoverT.get(marker.key) ?? 0)))
          : renderer.hoveredHexKey === marker.hexKey);
    if (byMouse) mouseHovering = true;
    const hovered = byMouse || (!occluded && tapKey === marker.hexKey);
    if (hovered) hoveredNow = marker.key;
    const t = dialHoverStep(hoverT.get(marker.key) ?? 0, hovered, dtMs, prefersReducedMotion());
    if (t > 0) hoverT.set(marker.key, t);
    else hoverT.delete(marker.key);
    const zs = markerScale(mapScale, t);
    const tier = tierFor(zs, tiers.value[marker.key] ?? null);
    nextTiers[marker.key] = tier;
    if (tier !== tiers.value[marker.key]) tiersChanged = true;
    // A marker faded under the ring menu takes no tap.
    // A pill takes no tap either: there is no dial to tap.
    if (occluded || marker.pill) dialDiscs.delete(marker.key);
    else dialDiscs.set(marker.key, { key: marker.hexKey, cx: x, cy: y, r: dialRadiusPx(zs) });
    const boxRect = boxSize && !marker.pill ? markerBoxRect(x, y, boxSize, zs) : undefined;
    if (boxRect) boxRects.set(marker.key, boxRect);
    else boxRects.delete(marker.key);
    // The box starts on the dial's centre line, under the dial: only the mouse on the box itself, off every dial, makes it see-through.
    setSeeThrough(marker.key, !occluded && direct === null && mouse !== null && boxRect !== undefined && pointInRect(mouse, boxRect));
    const transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${zs.toFixed(3)})`;
    if (lastTransform.get(marker.key) !== transform) {
      lastTransform.set(marker.key, transform);
      el.style.transform = transform;
    }
    // A marker well off screen is not worth compositing.
    const reach = 320 * zs;
    // Never an explicit 'visible': it would override a phone layer hiding the whole layer (usePhoneLayer's vPhoneHidden).
    // `data-placed` lifts the CSS default hidden state until the first placement.
    if (el.dataset.placed === undefined) el.dataset.placed = '';
    const shown = x < -reach || x > width + reach || y < -reach || y > height + reach ? 'hidden' : '';
    if (lastVisibility.get(marker.key) !== shown) {
      lastVisibility.set(marker.key, shown);
      el.style.visibility = shown;
    }
    placed.push({ key: marker.key, x, hovered: t > 0 });
  }
  if (tiersChanged) tiers.value = nextTiers;
  if (hoveredNow !== hoveredKey.value) hoveredKey.value = hoveredNow;
  setMouseHovering(mouseHovering);
  // Right-most on top, the hovered / tapped one above all.
  stackOrder(placed).forEach((p, i) => {
    if (lastZ.get(p.key) === i) return;
    lastZ.set(p.key, i);
    elements.get(p.key)!.style.zIndex = String(i);
  });
}

// ---- motion (composables/useBuildingHudMotion.ts) ------------------------------------------------------------------------------

/** Every marker's parts with its wave delay: the distance on screen to the Longhouse's marker. */
function markerParts(): MarkerParts[] {
  const renderer = props.renderer;
  // The armies' pills join the wave: a pill is all box.
  const all = [...markers.value, ...pills.value];
  const points = all.map((m) => ({ key: m.key, ...(renderer ? anchorOf(renderer, m) : { x: 0, y: 0 }) }));
  const longhouse = markers.value.find((m) => m.type === 'longhouse');
  const origin = points.find((p) => p.key === longhouse?.key) ?? null;
  const delays = waveDelays(points, origin);
  return all.flatMap((m) => {
    const el = elements.get(m.key);
    if (!el) return [];
    return [
      {
        key: m.key,
        // A marker showing its hex's order dial (queued, running, ...) keeps the dial: the dial-only marker draws the same dial
        // while it is hidden, so only its box folds and unfolds.
        dial: 'vm' in m && m.vm.dial.kind !== 'state' && m.vm.dial.order ? null : el.querySelector<HTMLElement>('.hud-marker__dial'),
        box: el.querySelector<HTMLElement>('.hud-marker__box, .hud-pill'),
        delayMs: delays.get(m.key) ?? 0,
      },
    ];
  });
}

// ---- hand-over of the construction dials ----------------------------------------------------------------------------------
// While a building marker shows, its dial draws every order state of its hex, so there is no dial-only marker on that hex. Per
// marker the hand-over follows the marker's own dial: the dial-only marker stays until the show animation begins to draw the
// marker's dial, and comes back once a hide has taken it away. A marker on an order dial does not animate its dial: the two
// swap at once when the show / hide starts. `notOwned` = markers whose hex a dial-only marker still shows; their own dial is
// hidden meanwhile.

const notOwned = ref<Set<string>>(new Set());
const handoverTimers = new Map<string, ReturnType<typeof setTimeout>>();

function setCanvasDraws(key: string, draws: boolean) {
  if (notOwned.value.has(key) === draws) return;
  const next = new Set(notOwned.value);
  if (draws) next.add(key);
  else next.delete(key);
  notOwned.value = next;
}

function clearHandovers() {
  for (const timer of handoverTimers.values()) clearTimeout(timer);
  handoverTimers.clear();
}

function handOverAfter(key: string, ms: number, canvasDraws: boolean) {
  if (ms <= 0) return setCanvasDraws(key, canvasDraws);
  handoverTimers.set(
    key,
    setTimeout(() => {
      handoverTimers.delete(key);
      setCanvasDraws(key, canvasDraws);
    }, ms),
  );
}

// Show / hide: a hide keeps the markers in the DOM until it has ended; a toggle while one runs reverses it.
watch(
  markersWanted,
  async (on) => {
    if (!props.buildingMarkers) return;
    if (on) {
      const wasShown = rendered.value;
      // Coming from fully hidden, every marker starts with its dial-only marker still showing its hex. Set before the markers
      // mount, so the dial-only markers already on screen stay mounted instead of being taken down and put back.
      if (!wasShown) notOwned.value = hudMarkerKeys(ownBuildings(world));
      allMarkersMoving = true;
      rendered.value = true;
      await nextTick();
      const parts = markerParts();
      const reduced = prefersReducedMotion();
      clearHandovers();
      for (const part of parts) {
        if (notOwned.value.has(part.key)) handOverAfter(part.key, part.dial ? dialShownAfterMs(part.delayMs, reduced) : 0, false);
      }
      await motion.setShown(true, parts);
      allMarkersMoving = false;
    } else {
      const parts = markerParts();
      const reduced = prefersReducedMotion();
      clearHandovers();
      for (const part of parts) if (!notOwned.value.has(part.key)) handOverAfter(part.key, part.dial ? dialGoneAfterMs(part.delayMs, reduced) : 0, true);
      allMarkersMoving = true;
      await motion.setShown(false, parts);
      allMarkersMoving = false;
      if (!markersWanted.value) {
        rendered.value = false;
        clearHandovers();
        notOwned.value = new Set();
      }
    }
  },
);

/** What each marker's box is made of (null until its first frame): a change of it resizes the box, ticking text does not. */
const signatures = computed(() => {
  const out: Record<string, string | null> = {};
  for (const m of markers.value) {
    if (tiers.value[m.key] === undefined) out[m.key] = null;
    else {
      const army = armyLinesSignature(boxArmy(m.key, m.key));
      out[m.key] = `${rowsSignature(tierOf(m.key), rowsOf(m))}${army ? `|${army}` : ''}`;
    }
  }
  return out;
});
const hasBox = (signature: string) => !signature.endsWith('|');
const tierOfSignature = (signature: string) => signature.slice(0, signature.indexOf('|'));

// Runs before the DOM follows: the old size and rows are still there to be taken. A box that appears or goes away is the
// `<Transition>` below.
watch(
  signatures,
  (next, previous) => {
    const morphs: { key: string; from: ReturnType<typeof motion.snapshotBox>; change: ReturnType<typeof boxChangeFor> }[] = [];
    for (const [key, signature] of Object.entries(next)) {
      const before = previous[key];
      if (before == null || signature == null || before === signature || !settled.has(key)) continue;
      if (!hasBox(before) || !hasBox(signature)) continue;
      morphs.push({ key, from: motion.snapshotBox(boxOf(key)), change: boxChangeFor(tierOfSignature(before), tierOfSignature(signature)) });
    }
    if (morphs.length === 0) return;
    void nextTick(() => {
      for (const { key, from, change } of morphs) {
        const box = boxOf(key);
        if (box) motion.morphBox(box, from, change);
      }
    });
  },
  { flush: 'pre' },
);

function boxHook(direction: 'in' | 'out', el: Element, done: () => void) {
  if (!settled.has(keyOf(el))) return done();
  if (direction === 'in') motion.unfoldBox(el, done);
  else motion.foldBox(el, done);
}
/**
 * A pill coming or going with its army (`TransitionGroup`): its pill unfolds or folds. Not while all the markers show or hide
 * together: the wave (`markerParts`) moves the pills then.
 */
let allMarkersMoving = false;
function pillHook(direction: 'in' | 'out', el: Element, done: () => void) {
  const pill = el.querySelector('.hud-pill');
  if (!pill || allMarkersMoving || !rendered.value) return done();
  if (direction === 'in') motion.unfoldBox(pill, done);
  else motion.foldBox(pill, done);
}
function labelFade(key: string) {
  return settled.has(key) ? motion.fadeLabel : null;
}

// ---- toggle ---------------------------------------------------------------------------------------------------------------

function onKeyDown(e: KeyboardEvent) {
  if (!props.buildingMarkers || e.key.toLowerCase() !== 'h' || e.shiftKey || e.repeat) return;
  // The renderer's own guard: no Ctrl/Meta/Alt, not while typing, not while the map is locked or covered.
  if (!props.renderer?.keyDrivesMap(e)) return;
  e.preventDefault();
  prefs.cycleBuildingHud();
}

onMounted(() => {
  if (root.value) ensureBoxObserver().observe(root.value, { box: 'border-box' });
  window.addEventListener('keydown', onKeyDown);
  props.renderer?.setTapObserver(onMapTap);
  props.renderer?.setPointerTarget(pointerTarget);
  props.renderer?.setFrameObserver(tick);
  props.renderer?.setHudListObserver(syncLists);
  syncLists();
  props.renderer?.setSettlementBadgeCovered(badgeCovered.value);
});
// The settlement badges give way to the markers while those are wanted (the same moment they start to show, so the fades overlap).
const badgeCovered = computed(() => props.buildingMarkers && markersWanted.value);
watch(badgeCovered, (covered) => props.renderer?.setSettlementBadgeCovered(covered));
watch(
  () => props.renderer,
  (next, previous) => {
    setMouseHovering(false);
    previous?.setTapObserver(null);
    previous?.setPointerTarget(null);
    previous?.setFrameObserver(null);
    previous?.setHudListObserver(null);
    previous?.setSettlementBadgeCovered(false);
    next?.setTapObserver(onMapTap);
    next?.setPointerTarget(pointerTarget);
    next?.setFrameObserver(tick);
    next?.setHudListObserver(syncLists);
    syncLists();
    next?.setSettlementBadgeCovered(badgeCovered.value);
  },
);
onUnmounted(() => {
  setMouseHovering(false);
  clearHandovers();
  motion.dispose();
  boxObserver?.disconnect();
  boxObserver = null;
  rootSize = null;
  observedBoxes.clear();
  boxSizes.clear();
  window.removeEventListener('keydown', onKeyDown);
  props.renderer?.setTapObserver(null);
  props.renderer?.setPointerTarget(null);
  props.renderer?.setFrameObserver(null);
  props.renderer?.setHudListObserver(null);
  props.renderer?.setSettlementBadgeCovered(false);
});
</script>

<template>
  <div ref="root" v-phone-hidden="hudHidden" class="building-hud">
    <div class="building-hud__markers" :class="{ 'building-hud__markers--fogged': fogCovered }">
        <div v-for="m in markers" :key="m.key" :ref="(el) => setElement(m.key, el)" class="hud-marker" :data-coord="m.key" :data-tier="tierOf(m.key)">
          <div class="hud-marker__inner" :style="innerStyle" role="img" :aria-label="t('hud.buildingHud.markerLabel', { building: m.name, level: m.level })">
            <span class="hud-marker__dial" :class="{ 'hud-marker__dial--handed-over': notOwned.has(m.key) }">
              <BuildingHudDial
                :radius="DIAL_RADIUS"
                :ring="m.vm.dial.ring"
                :progress="m.vm.dial.progress"
                :label="labelOf(m)"
                :time="m.vm.dial.kind === 'upgrading' || m.vm.dial.kind === 'razing'"
                :label-fade="labelFade(m.key)"
                :order="m.vm.dial.order"
                :label-visible="tierOf(m.key) !== 'far'"
                :glyph="glyphOf(m)"
                :level="m.level"
                :blocked-at-ms="blockedAt[m.key]"
              />
            </span>
            <Transition :css="false" @enter="(el, done) => boxHook('in', el, done)" @leave="(el, done) => boxHook('out', el, done)">
              <div
                v-if="rowsOf(m).length || boxArmy(m.key, m.key)"
                :ref="(el) => setBox(m.key, el)"
                class="hud-marker__box"
                :style="boxStyle(tierOf(m.key), glyphOf(m) !== undefined)"
              >
                <BuildingHudBox :rows="rowsOf(m)" :tier="tierOf(m.key) === 'near' ? 'near' : 'mid'" :army="boxArmy(m.key, m.key)" />
              </div>
            </Transition>
          </div>
        </div>
        <div
          v-for="d in dialOnly"
          :key="d.key"
          :ref="(el) => setElement(d.key, el)"
          class="hud-marker hud-marker--dial-only"
          :data-dial-only="d.hexKey"
          :data-tier="tierOf(d.key)"
        >
          <div class="hud-marker__inner" :style="innerStyle" aria-hidden="true">
            <span class="hud-marker__dial">
              <BuildingHudDial
                :radius="DIAL_RADIUS"
                :ring="d.ring"
                :progress="d.progress"
                :label="tierOf(d.key) === 'far' || (d.time && tierOf(d.key) === 'level') ? '' : d.label"
                :time="d.time"
                :urgent="d.urgent"
                :order="d.dial"
                :label-visible="tierOf(d.key) !== 'far'"
              />
            </span>
            <!-- An army on the hex of a new build: its lines are the dial's box. -->
            <Transition :css="false" @enter="(el, done) => boxHook('in', el, done)" @leave="(el, done) => boxHook('out', el, done)">
              <div v-if="boxArmy(d.key, d.hexKey)" :ref="(el) => setBox(d.key, el)" class="hud-marker__box" :style="boxStyle(tierOf(d.key))">
                <BuildingHudBox :rows="[]" :tier="tierOf(d.key) === 'near' ? 'near' : 'mid'" :army="boxArmy(d.key, d.hexKey)" />
              </div>
            </Transition>
          </div>
        </div>
        <!-- The armies on a hex with no marker: the standing ones share a chips pill centred where a dial would be, a marching army has
             its own that rides on it. One that comes or goes on its own (an army arriving, leaving, setting out) unfolds and folds like a box. -->
        <TransitionGroup :css="false" @enter="(el, done) => pillHook('in', el, done)" @leave="(el, done) => pillHook('out', el, done)">
          <div v-for="p in pills" :key="p.key" :ref="(el) => setElement(p.key, el)" class="hud-marker hud-marker--army" :data-coord="p.hexKey" :data-army="p.armyId" :data-tier="tierOf(p.key)">
            <Transition :css="false" @enter="(el, done) => boxHook('in', el, done)" @leave="(el, done) => boxHook('out', el, done)">
              <div v-if="pillShows(p.key)" :ref="(el) => setBox(p.key, el)" class="hud-pill" aria-hidden="true">
                <BuildingHudBox :rows="[]" :tier="tierOf(p.key) === 'near' ? 'near' : 'mid'" :army="p.lines" :army-compact="levelsOnly && hoveredKey !== p.key" />
              </div>
            </Transition>
          </div>
        </TransitionGroup>
    </div>
    <!-- Desktop: the switch is the first icon of the panel column (HudPanelColumn). -->
    <!-- Phone: the switch and whatever the parent slots in below it (the Reports chip) stack in one column at the map's top left. -->
    <div v-if="isMobile" class="building-hud__corner--phone">
      <BuildingInfoToggle v-if="buildingMarkers" />
      <slot name="phone-corner" />
    </div>
  </div>
</template>

<style scoped>
/* Fills the map view; only the switch takes the pointer. */
.building-hud {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  isolation: isolate;
  z-index: 1;
}
.building-hud__markers {
  position: absolute;
  inset: 0;
  /* Its own stacking context: the markers' per-frame z-index (stackOrder) never lifts one above the phone switch. */
  z-index: 0;
}
/* Hides the markers without unmounting them; none sets an explicit `visible` (see `tick`). */
.building-hud__markers--fogged {
  visibility: hidden;
}
/* The marker is a zero-size anchor at the dial's centre; the placement loop moves and scales it (zs, like the progress dial). */
.hud-marker {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  will-change: transform;
}
/* Hidden until the layer has placed it (data-placed), so a marker never flashes at the origin. */
.hud-marker:not([data-placed]) {
  visibility: hidden;
}
.hud-marker__inner {
  position: absolute;
  display: flex;
  align-items: center;
  /* No marker takes the pointer (like the canvas dials): hover, taps, wheel and drags all reach the map. */
  pointer-events: none;
}
.hud-marker--occluded .hud-marker__dial {
  pointer-events: none;
}
.hud-marker__dial {
  position: relative;
  z-index: 2;
  display: inline-block;
  line-height: 0;
  filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.4));
}
/* The dial-only marker shows this hex's dial (hand-over): the marker draws none on top of it. */
.hud-marker__dial--handed-over {
  visibility: hidden;
}
/* An army's chips pill: centred on the marker's anchor (the `translate` property, so a fold's transform keeps it there), styled
   like a box, with the lines of BuildingHudBox's army block. */
.hud-pill {
  position: absolute;
  left: 0;
  top: 0;
  translate: -50% -50%;
  transform-origin: center;
  box-sizing: border-box;
  padding: 4px 8px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
  pointer-events: none;
}
.hud-marker__box {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  box-sizing: border-box;
  overflow: hidden;
  /* The box folds into / unfolds from the dial's centre line. */
  transform-origin: left center;
  padding-block: 4px;
  padding-right: 8px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-left: 0;
  border-radius: 0 8px 8px 0;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
}
/* The quick look's level hex slides in over 450 ms (BuildingHudDial); the content makes room alongside it. The mouse on a box:
   it takes no pointer (the map under it takes the hover and the click), so it turns see-through. */
.hud-marker__box {
  transition:
    padding-left 450ms cubic-bezier(0.3, 0, 0.2, 1),
    background-color 150ms ease,
    border-color 150ms ease,
    box-shadow 150ms ease;
}
.hud-marker__box > * {
  transition: opacity 150ms ease;
}
.hud-marker__box--see-through {
  background: rgba(10, 20, 27, 0.55);
  border-color: rgba(255, 255, 255, 0.26);
  box-shadow: none;
}
.hud-marker__box--see-through > * {
  opacity: 0.92;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
}
html[data-hud-motion='reduced'] .hud-marker__box,
html[data-hud-motion='reduced'] .hud-marker__box > * {
  transition: none;
}
/* Phone: the switch sits at the map's top left, below the settlement bubble that sits there (it ends about 44px under the bar). */
.building-hud__corner--phone {
  position: absolute;
  z-index: 1;
  top: calc(var(--hud-inset-top, 0px) + 60px);
  left: calc(16px + var(--hud-inset-left, 0px));
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
</style>
