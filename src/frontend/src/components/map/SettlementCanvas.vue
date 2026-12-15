<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { mapLoadStateFraction } from '../../lib/map/mapLoadProgress';
import { useHexMapRenderer } from '../../composables/useHexMapRenderer';
import MapLoadingIndicator from './MapLoadingIndicator.vue';
import MapStatusOverlay from './MapStatusOverlay.vue';
import type { WorldModel } from '../../lib/map/WorldModel';
import type { AxialCoord } from '../../lib/hex/coords';
import type { Tile } from '../../lib/map/types';
import type { ArmyClickHit, HoverInfo, RenderMode } from '../../lib/map/HexMapRenderer';

const props = defineProps<{
  // Defaults to 'settlement' — every existing caller (SettlementView's ring-
  // menu view, LandingView's preview) wants that; MapView passes its own
  // 'world' | 'settlement' explicitly. Only the *initial* value matters here
  // (useHexMapRenderer captures options once, non-reactively, at mount) — a
  // later mode change goes through the exposed renderer's own setMode(),
  // not a prop update.
  mode?: RenderMode;
  // The view around the canvas shows the map art step ("Loading map…") in its own loading screen (see
  // useMapLoadOverlay), so the canvas's overlay leaves it out (errors still show). Without it (ShowcaseView) the canvas
  // shows the step itself.
  viewShowsLoadStep?: boolean;
  worldModel: WorldModel;
  playerId: string;
  // Unset before the player has founded anything yet (zip 6a: the landing
  // page previews a real plot of village-view terrain first) — see
  // `previewCenter`/`highlightCoord` below and HexMapRenderer's matching
  // no-settlement fog bypass.
  settlementId?: string;
  previewCenter?: AxialCoord;
  // Wider (or narrower) preview crop than the landing page's default — see HexMapRendererOptions.previewRadius.
  previewRadius?: number;
  // Drawn radius when it should exceed the camera-fit `previewRadius` — see HexMapRendererOptions.previewRenderRadius.
  previewRenderRadius?: number;
  highlightCoord?: AxialCoord;
  highlightCoords?: AxialCoord[];
  screenBiasX?: number;
  // Pixels at the bottom the pre-founding preview must stay clear of — see HexMapRendererOptions.screenInsetBottomPx.
  screenInsetBottomPx?: number;
  // Overrides the container's default fog-matching backdrop — the landing
  // page's preview (water not drawn at all, see HexMapRenderer) needs its
  // own themed backdrop instead, not the light shade tuned to blend with
  // in-game fog.
  background?: string;
  // Issue #16 follow-up: the settlement name/level badge is village-view
  // chrome — the landing page shouldn't show it, even for the moment after
  // founding there (before the player navigates to /settlement). Named as
  // a "hide" flag, not "show": an optional `boolean` prop with no runtime
  // default resolves an *absent* value to `false` (Vue's Boolean-prop
  // casting), not `undefined` — a `showX` flag would default to hidden for
  // every caller that doesn't pass it, including SettlementView, the only
  // other caller. `hideX` defaulting to `false` (shown) is what every
  // other caller actually wants without opting in.
  hideSettlementBadge?: boolean;
  // Landing-page static preview: fixes the camera to fit the whole island on
  // screen and disables drag/wheel zoom, while clicks still work (founding
  // must keep working) — see HexMapRendererOptions.lockCamera.
  lockCamera?: boolean;
  // Settlement-mode preview: draw the sea tiles (the whole drawn disc), and keep
  // pan/zoom enabled but confined to the fitted island — see
  // HexMapRendererOptions.previewSea / confineCamera.
  previewSea?: boolean;
  confineCamera?: boolean;
  // Asked on a tap on an army's marker (after `army-tap`): true keeps the tap from also reaching the tile below. A prop, not an event,
  // because an emit cannot return the answer — see HexMapRendererOptions.armyTapStopsAtMarker.
  armyTapStops?: (armyId: string) => boolean;
}>();
const emit = defineEmits<{
  'hex-click': [coord: AxialCoord, tile: Tile, screen: { x: number; y: number }];
  hover: [info: HoverInfo | null];
  // Issue #93: a draft waypoint pin was dragged onto another hex — see
  // HexMapRendererOptions.onWaypointMove.
  'waypoint-move': [index: number, coord: AxialCoord];
  // A draft waypoint pin was tapped (grabbed and released without crossing
  // into another hex) — see HexMapRendererOptions.onWaypointTap.
  'waypoint-tap': [index: number];
  // An army's marker was tapped — see HexMapRendererOptions.onArmyTap.
  'army-tap': [armyId: string, screen: { x: number; y: number }, hit: ArmyClickHit];
  // The mouse is over army markers (every marker under it, topmost first; empty = none) — see HexMapRendererOptions.onArmyHover.
  'army-hover': [armyIds: string[], screen: { x: number; y: number }];
  // A press held on the map (only while the renderer's long press is on) and the hold filling up to it — see
  // HexMapRendererOptions.onLongPress / onLongPressProgress.
  'long-press': [screen: { x: number; y: number }];
  'long-press-progress': [state: { screen: { x: number; y: number } } | null];
  // A paint drag (only while the renderer's paint drag is on) — see HexMapRendererOptions.onPaintDrag.
  'paint-drag': [phase: 'start' | 'enter' | 'end', coord: AxialCoord];
  // Docs/design/zoom-transition.md: a wheel/pinch zoom crossed the enter- or
  // exit-threshold — see HexMapRendererOptions.onZoomModeChange.
  'zoom-mode-change': [mode: RenderMode];
  // The camera moved — see HexMapRendererOptions.onCameraChange. Only wired for hosts that listen.
  'camera-change': [];
}>();

const container = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);

const { renderer, loadState, animLoad, mountError, retry: retryMount } = useHexMapRenderer(canvas, container, {
  mode: props.mode ?? 'settlement',
  worldModel: props.worldModel,
  playerId: props.playerId,
  settlementId: props.settlementId,
  previewCenter: props.previewCenter,
  previewRadius: props.previewRadius,
  previewRenderRadius: props.previewRenderRadius,
  highlightCoord: props.highlightCoord,
  highlightCoords: props.highlightCoords,
  screenBiasX: props.screenBiasX,
  screenInsetBottomPx: props.screenInsetBottomPx,
  hideSettlementBadge: props.hideSettlementBadge,
  lockCamera: props.lockCamera,
  previewSea: props.previewSea,
  confineCamera: props.confineCamera,
  onHexClick: (coord, tile, screen) => emit('hex-click', coord, tile, screen),
  onHoverChange: (info) => emit('hover', info),
  onWaypointMove: (index, coord) => emit('waypoint-move', index, coord),
  onWaypointTap: (index) => emit('waypoint-tap', index),
  onArmyTap: (armyId, screen, hit) => emit('army-tap', armyId, screen, hit),
  onArmyHover: (armyIds, screen) => emit('army-hover', armyIds, screen),
  armyTapStopsAtMarker: (armyId) => props.armyTapStops?.(armyId) ?? false,
  onLongPress: (screen) => emit('long-press', screen),
  onLongPressProgress: (state) => emit('long-press-progress', state),
  onPaintDrag: (phase, coord) => emit('paint-drag', phase, coord),
  onZoomModeChange: (mode) => emit('zoom-mode-change', mode),
  onCameraChange: () => emit('camera-change'),
});

// FogDebugPanel (SettlementView.vue, ?debug=1) needs to force a rebuild
// after flipping a fogDebugFlags toggle — nothing else would make the
// change visible until the next real camera pan/zoom.
// `mountError`/`retryMount` let a parent view see (and re-trigger) a failed
// renderer mount, e.g. to gate its own e2e-visible ready state.
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const canvasStep = computed(() =>
  !props.viewShowsLoadStep && loadState.value.phase === 'terrain' ? t('hud.mapLoading.terrain') : null,
);
const canvasProgress = computed(() => (canvasStep.value ? mapLoadStateFraction(loadState.value) : undefined));

defineExpose({ renderer, loadState, animLoad, mountError, retryMount });
</script>

<template>
  <div ref="container" class="map-container" :style="background ? { background } : undefined">
    <canvas ref="canvas" />
    <MapLoadingIndicator :state="loadState" />
    <MapStatusOverlay :step="canvasStep" :progress="canvasProgress" :error="mountError" @retry="retryMount" />
  </div>
</template>

<style scoped>
.map-container {
  position: absolute;
  inset: 0;
  /* Unexplored hexes are covered by a per-hex white mist fill (see
     HexMapRenderer's FOG_UNEXPLORED), which pans with the camera and keeps
     the map feeling endless — this flat backdrop is only the fallback for
     the sliver outside that fill's cull margin, so it's toned to match
     rather than the old grey-to-slate gradient that made the map read as a
     bounded box once you panned far enough to see its edge. */
  background: #e9f0f4;
}
canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: grab;
}
</style>
