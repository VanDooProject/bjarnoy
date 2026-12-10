<script setup lang="ts">
// One map scene of the Premium page: a small realm of the reader's own on the realm example island, drawn by the game's own
// HexMapRenderer (like RealmExample.vue), with what a step of the scene's loop shows on top: the quick build ghosts (the renderer's
// own `setBuildGhosts`), the building markers' dials (the game's BuildingHudDial, placed where the building HUD places them), the
// mouse and the keys held. The scenes that use it (PremiumUpgradeScene, PremiumBuildScene, PremiumWallScene) pick the buildings
// and the steps (lib/docs/premiumScenes.ts) and play them with useSceneLoop. Anything else a scene puts on the map (the wall
// confirm card, the build mode chip) goes in the `overlay` slot, which gets the renderer.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../../i18n/schema';
import { useDocsMapRenderer } from '../../../composables/useDocsMapRenderer';
import { StaticWorldModel } from '../../../lib/map/StaticWorldModel';
import { applyRealmExampleBuildings, REALM_EXAMPLE_PLAYER, type RealmExampleBuilding } from '../../../lib/docs/realmExample';
import { SCENE_CENTER, SCENE_RADIUS, type SceneKey, type SceneStep } from '../../../lib/docs/premiumScenes';
import { markerScale, type HudRing } from '../../../lib/hud/buildingHud';
import { dialRadiusPx } from '../../../lib/map/constructionDial';
import { motionPreferences } from '../../../lib/perf/motionPreferences';
import type { AxialCoord } from '../../../lib/hex/coords';
import BuildingHudDial from '../../hud/BuildingHudDial.vue';

/** A dial as the scene draws it: BuildingHudDial's props and the hex it stands on. */
export interface SceneDialView {
  key: string;
  coord: AxialCoord;
  ring: HudRing;
  label: string;
  time?: boolean;
  progress?: number;
  glyph?: 'up' | 'wait';
  level?: number;
}

const props = defineProps<{
  buildings: readonly RealmExampleBuilding[];
  step: SceneStep;
  /** The keys the scene shows, held or not. */
  keys: readonly SceneKey[];
  dials?: readonly SceneDialView[];
  /** The hex the scene is framed on (default SCENE_CENTER). */
  center?: AxialCoord;
  /** A taller frame on a phone: room for a card under the fields (wall painting's confirm card). */
  tall?: boolean;
}>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const world = new StaticWorldModel();
applyRealmExampleBuildings(world, props.buildings);

const container = ref<HTMLElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const { renderer, loadState } = useDocsMapRenderer(canvas, container, {
  worldModel: world,
  playerId: REALM_EXAMPLE_PLAYER,
  previewCenter: props.center ?? SCENE_CENTER,
  // Framed close on the scene's hexes (SCENE_RADIUS round the centre); the island goes on past the frame.
  previewRadius: SCENE_RADIUS,
  previewRenderRadius: SCENE_RADIUS + 4,
});

// The ghosts draw the building's art: once the map's art has loaded they are drawn afresh (a scene standing still on one step,
// under reduced motion, hands them over only once, before the art is there).
const artReady = computed(() => loadState?.value.phase === 'ready');
watch(
  [renderer, () => props.step.ghosts, artReady],
  ([r, ghosts], [, , wasReady]) => {
    if (!r) return;
    if (artReady.value && wasReady === false) r.setBuildGhosts([]);
    r.setBuildGhosts(ghosts);
  },
  { immediate: true },
);

// The dials are the size the building HUD gives them (`DIAL_RADIUS`, scaled by `markerScale`).
const DIAL_RADIUS = dialRadiusPx(1);

// The mouse and the dials follow the camera like the building HUD's markers: their transforms are written straight to the elements
// once a frame (composables/useMapAnchor.ts does the same), no re-render per frame.
const pointerEl = ref<HTMLElement | null>(null);
const dialEls = new Map<string, HTMLElement>();
function setDialEl(key: string, el: unknown) {
  if (el instanceof HTMLElement) dialEls.set(key, el);
  else dialEls.delete(key);
}
let frame = requestAnimationFrame(tick);
function tick() {
  frame = requestAnimationFrame(tick);
  const r = renderer.value;
  if (!r) return;
  const pointer = props.step.pointer;
  if (pointerEl.value && pointer) {
    const p = r.hexCenterScreen(pointer);
    pointerEl.value.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
  }
  const zs = markerScale(r.dialMapScale, 0);
  for (const d of props.dials ?? []) {
    const el = dialEls.get(d.key);
    if (!el) continue;
    const p = r.dialScreenPoint(d.coord);
    el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%) scale(${zs.toFixed(3)})`;
  }
}
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <div class="premium-scene" :class="{ 'is-moving': motionPreferences.hudEnabled, 'is-tall': tall }">
    <div ref="container" class="map-host" data-testid="premium-scene">
      <canvas ref="canvas" class="docs-map-canvas" />
      <span v-for="d in dials ?? []" :key="d.key" :ref="(el) => setDialEl(d.key, el)" class="dial" data-testid="premium-scene-dial" :data-glyph="d.glyph ?? ''">
        <BuildingHudDial :radius="DIAL_RADIUS" :ring="d.ring" :label="d.label" :time="d.time" :progress="d.progress" :glyph="d.glyph" :level="d.level" label-visible />
      </span>
      <slot name="overlay" :renderer="renderer" />
      <div v-show="step.pointer" ref="pointerEl" class="pointer" :class="{ 'is-down': step.press }" data-testid="premium-scene-pointer">
        <span v-if="step.press" class="pointer__ripple" />
        <svg class="pointer__arrow" viewBox="0 0 16 22" aria-hidden="true">
          <path d="M1 1v17.5l4.6-4.3 3 6.8 3-1.3-3-6.6H15z" />
        </svg>
      </div>
      <div class="keys">
        <span v-for="k in keys" :key="k" class="key" :class="{ 'is-held': step.keys.includes(k) }" :data-testid="`premium-scene-key-${k}`" :data-held="step.keys.includes(k)">
          {{ t(`docs.premium.scene.keys.${k}`) }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.premium-scene {
  width: 100%;
}
.map-host {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 10px;
  background: radial-gradient(ellipse at 50% 40%, #1a2a33 0%, #0b1116 75%);
  border: 1px solid var(--panel-border);
}
@media (max-width: 720px) {
  .map-host {
    aspect-ratio: 4 / 3;
  }
  .is-tall .map-host {
    aspect-ratio: 4 / 5;
  }
}
.dial {
  position: absolute;
  left: 0;
  top: 0;
  display: block;
  line-height: 0;
  pointer-events: none;
}
/* The tip of the arrow is the hex centre the transform puts the element on. */
.pointer {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 40;
  width: 0;
  height: 0;
  pointer-events: none;
}
.is-moving .pointer {
  transition: transform 420ms cubic-bezier(0.3, 0, 0.2, 1);
}
.pointer__arrow {
  position: absolute;
  left: -1px;
  top: -1px;
  width: 18px;
  height: 24px;
  fill: #fff;
  stroke: #08121a;
  stroke-width: 1.3;
  stroke-linejoin: round;
  filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.55));
  transform-origin: 0 0;
}
.pointer.is-down .pointer__arrow {
  transform: scale(0.9);
}
.pointer__ripple {
  position: absolute;
  left: -14px;
  top: -14px;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 2px solid var(--gold);
  background: rgba(255, 197, 92, 0.25);
}
.is-moving .pointer__ripple {
  animation: scene-ripple 500ms ease-out both;
}
@keyframes scene-ripple {
  from {
    transform: scale(0.3);
    opacity: 1;
  }
  to {
    transform: scale(1.2);
    opacity: 0.35;
  }
}
.keys {
  position: absolute;
  left: 10px;
  top: 10px;
  z-index: 41;
  display: flex;
  gap: 6px;
  pointer-events: none;
}
.key {
  min-width: 42px;
  padding: 5px 9px 6px;
  font-size: 12px;
  font-weight: 700;
  text-align: center;
  color: var(--muted);
  background: rgba(11, 23, 32, 0.85);
  border: 1px solid var(--panel-border);
  border-bottom-width: 3px;
  border-radius: 5px;
}
.key.is-held {
  color: #20160a;
  background: var(--gold);
  border-color: var(--gold);
  border-bottom-width: 1px;
  transform: translateY(2px);
}
.is-moving .key {
  transition:
    background-color 150ms,
    color 150ms;
}
</style>
