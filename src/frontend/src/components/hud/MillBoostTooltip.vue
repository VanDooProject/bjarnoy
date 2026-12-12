<script setup lang="ts">
// The "Mill boost" card of the selected producer (Lumberjack, Farm, Bog-Ore Works) while its ring is open, small and not interactive:
// 'single' is one mill's level and share (pointing at its mark on the map), pinned above that hex like BuildRefusalChip on the
// desktop; 'breakdown' lists every boosting mill with its share and the summed boost of the producer's resource, beside the ring
// (desktop, at `at`). On a phone (`dock`) both sit docked at the bottom of the map, clear of the ring's buttons. It fades through lib/motion.ts's `animate` like ArmyHoverCard.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useMapAnchor, type MapAnchorRenderer } from '../../composables/useMapAnchor';
import type { AxialCoord } from '../../lib/hex/coords';
import type { BoostingMill } from '../../lib/map/buildingEconomy';
import type { RingDock } from '../../lib/map/ringDock';
import { animate } from '../../lib/motion';
import type { MessageSchema } from '../../i18n/schema';

const props = defineProps<{
  /** What to show, or null for nothing (the card then leaves). */
  mode: 'single' | 'breakdown' | null;
  /** 'single': the one mill; 'breakdown': every boosting mill, strongest first. */
  mills: readonly BoostingMill[];
  /** What the mills raise (wood, food or iron). */
  resource: 'wood' | 'food' | 'iron' | null;
  /** 'single': the map and the hex the card hangs above. */
  renderer?: MapAnchorRenderer | null;
  coord?: AxialCoord | null;
  /** 'breakdown' on the desktop: the card's left edge and vertical middle. */
  at?: { x: number; y: number } | null;
  /** On a phone: the ring's dock, which decides the screen edge the card sits at. */
  dock?: RingDock | null;
}>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

// What was last shown stays in the card while it fades out.
const shown = ref({ mode: props.mode, mills: props.mills, resource: props.resource });
watch(
  () => [props.mode, props.mills, props.resource] as const,
  ([mode, mills, resource]) => {
    if (mode) shown.value = { mode, mills, resource };
  },
);

const el = ref<HTMLElement | null>(null);
useMapAnchor(el, () => props.renderer, () => (props.mode === 'single' && !props.dock ? props.coord : null));

const percent = (mill: BoostingMill) => Math.round(mill.percent);
const total = computed(() => Math.round(shown.value.mills.reduce((sum, m) => sum + m.percent, 0)));
const resourceName = computed(() => (shown.value.resource ? t(`catalogue.resources.${shown.value.resource}`) : ''));

/** The resource as it follows a number ("+25% wood"). */
const inlineResource = computed(() => (shown.value.resource ? t(`hud.millBoost.resourceInline.${shown.value.resource}`) : ''));

const WIDTH = 208;
const style = computed(() => {
  if (shown.value.mode !== 'breakdown' || props.dock || !props.at) return undefined;
  return { left: `${props.at.x}px`, top: `${props.at.y}px`, width: `${WIDTH}px` };
});
const placement = computed(() => (props.dock ? `dock-${props.dock}` : shown.value.mode === 'single' ? 'above' : 'side'));

const FADE_MS = 120;
function onEnter(node: Element, done: () => void) {
  void animate(node, [{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' }).then(done);
}
function onLeave(node: Element, done: () => void) {
  void animate(node, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: 'ease-in', fill: 'forwards' }).then(done);
}
</script>

<template>
  <Transition :css="false" @enter="onEnter" @leave="onLeave">
    <div v-if="mode" ref="el" class="mill-boost" :class="`at-${placement}`" :style="style" role="status" data-testid="mill-boost-tooltip" :data-mode="shown.mode">
      <div class="head">{{ t('hud.millBoost.title') }}</div>
      <template v-if="shown.mode === 'single'">
        <div v-for="mill in shown.mills" :key="`${mill.coord.q},${mill.coord.r}`" class="row">
          <span>{{ t('hud.millBoost.millLevel', { mill: t(`catalogue.buildings.${mill.type}`), level: mill.level }) }}</span>
          <span class="share">{{ t('hud.millBoost.shareResource', { percent: percent(mill), resource: inlineResource }) }}</span>
        </div>
      </template>
      <template v-else>
        <div v-for="mill in shown.mills" :key="`${mill.coord.q},${mill.coord.r}`" class="row">
          <span>{{ t('hud.millBoost.millLevel', { mill: t(`catalogue.buildings.${mill.type}`), level: mill.level }) }}</span>
          <span class="share">{{ t('hud.millBoost.share', { percent: percent(mill) }) }}</span>
        </div>
        <div class="divider" />
        <div class="row total" data-testid="mill-boost-total">
          <span>{{ resourceName }}</span>
          <span class="share">{{ t('hud.millBoost.share', { percent: total }) }}</span>
        </div>
      </template>
    </div>
  </Transition>
</template>

<style scoped>
.mill-boost {
  position: absolute;
  z-index: 36;
  box-sizing: border-box;
  min-width: 180px;
  max-width: min(260px, calc(100vw - 32px));
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(16, 25, 35, 0.95);
  border: 1px solid rgba(255, 197, 92, 0.45);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55);
  font-family: 'Outfit', sans-serif;
  font-size: 13px;
  line-height: 1.35;
  color: #e8edf2;
  pointer-events: none;
}
.head {
  margin-bottom: 4px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #ffc55c;
}
.row {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  white-space: nowrap;
}
.share {
  font-variant-numeric: tabular-nums;
}
.divider {
  height: 1px;
  margin: 5px 0;
  background: rgba(255, 197, 92, 0.25);
}
.total {
  font-weight: 700;
  color: #ffc55c;
}
/* Single: hangs above the hex (--anchor-x/-y are written by useMapAnchor). */
.at-above {
  left: clamp(110px, var(--anchor-x, 50%), calc(100vw - 110px));
  top: calc(var(--anchor-y, 50%) - 30px);
  transform: translate(-50%, -100%);
}
/* Desktop breakdown: beside the ring, vertically centred on it (left/top/width come from the `at` style). */
.at-side {
  transform: translateY(-50%);
}
/* Phone: docked at the bottom of the map, on the dock's side in landscape. */
.at-dock-bottom,
.at-dock-left,
.at-dock-right {
  bottom: calc(var(--hud-inset-bottom, 0px) + env(safe-area-inset-bottom, 0px) + 12px);
}
.at-dock-bottom {
  left: 50%;
  transform: translateX(-50%);
}
.at-dock-left {
  left: calc(var(--hud-inset-left, 0px) + env(safe-area-inset-left, 0px) + 8px);
}
.at-dock-right {
  right: calc(env(safe-area-inset-right, 0px) + 8px);
}
</style>
