<script setup lang="ts">
// The desktop hover card of an army marker: ArmyInfoCard beside the marker the mouse is on, not interactive (pointer-events none), with
// one muted line under it when more armies lie under the pointer. It fades in and out through lib/motion.ts's `animate`, so the HUD
// motion setting turns that into an instant show and hide. The card stays on the right of the marker unless that would leave the map,
// and is clamped into it, so it never covers the marker's own hex on the side it opens to.
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { animate } from '../../lib/motion';
import type { MessageSchema } from '../../i18n/schema';
import ArmyInfoCard from './ArmyInfoCard.vue';

const props = defineProps<{
  /** The army to show, or null for none (the card then leaves). */
  armyId: string | null;
  /** The marker's canvas position. */
  x: number;
  y: number;
  /** How many more armies lie under the pointer. */
  more: number;
  /** The map's size and the space the HUD bar takes at its top, for clamping. */
  stage: { w: number; h: number; top: number };
}>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const GAP = 26;
const MARGIN = 8;
// The last army shown stays in the card while it fades out.
const shownId = ref(props.armyId);
watch(
  () => props.armyId,
  (id) => {
    if (id) shownId.value = id;
  },
);

const el = ref<HTMLElement | null>(null);
const size = ref({ w: 232, h: 150 });
function measure() {
  if (el.value) size.value = { w: el.value.offsetWidth, h: el.value.offsetHeight };
}
watch(
  () => [props.armyId, props.more],
  () => void nextTick(measure),
  { flush: 'post' },
);

// Positioned with a transform, not left/top: it follows a marching marker, and a layout change would repaint the page above the map.
const style = computed(() => {
  const { w, h } = size.value;
  const right = props.x + GAP;
  const left = right + w > props.stage.w - MARGIN ? props.x - GAP - w : right;
  const x = Math.max(MARGIN, left);
  const y = Math.min(Math.max(props.y - h / 2, props.stage.top + MARGIN), Math.max(props.stage.top + MARGIN, props.stage.h - h - MARGIN));
  return { transform: `translate(${x}px, ${y}px)` };
});

const FADE_MS = 120;
function onEnter(node: Element, done: () => void) {
  measure();
  void animate(node, [{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'ease-out' }).then(done);
}
function onLeave(node: Element, done: () => void) {
  void animate(node, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: 'ease-in', fill: 'forwards' }).then(done);
}
</script>

<template>
  <Transition :css="false" @enter="onEnter" @leave="onLeave">
    <div v-if="armyId && shownId" ref="el" class="army-hover" :style="style" data-testid="army-hover-card">
      <ArmyInfoCard :army-id="shownId" />
      <div v-if="more > 0" class="more" data-testid="army-hover-more">{{ t('hud.armyCard.moreHere', { count: more }, more) }}</div>
    </div>
  </Transition>
</template>

<style scoped>
.army-hover {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 20;
  width: 232px;
  pointer-events: none;
  will-change: transform;
}
.more {
  padding: 5px 14px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-top: 0;
  font-size: 12px;
  color: var(--muted);
}
</style>
