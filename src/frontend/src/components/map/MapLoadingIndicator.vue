<script setup lang="ts">
// HexMapRenderer.mount()'s tile-art loading state (see MapLoadState in
// HexMapRenderer.ts), surfaced as a thin bar along the map's top edge while
// terrain is up but building art is still loading ('buildings'), and nothing
// once everything has settled ('ready') — after a short fade so the transition
// doesn't just snap away. The 'terrain' phase has no UI of its own here: the
// view's loading screen (MapStatusOverlay, see useMapLoadOverlay) shows it,
// and this bar continues the same shared fraction (mapLoadStateFraction, the
// number the landing intro shows) as a determinate fill. World-mode mounts
// never reach 'terrain'/'buildings' at all (see startTextureLoad), so this
// renders nothing for them from the very first tick.
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import type { MapLoadState } from '../../lib/map/HexMapRenderer';
import { mapLoadStateFraction } from '../../lib/map/mapLoadProgress';

const props = defineProps<{ state: MapLoadState }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const FADE_MS = 250;

// 'ready' has nothing of its own to draw — it fades out whatever the last
// real phase showed, then this goes false and the template unmounts for
// real. Kept as its own ref (not derived from `props.state.phase`) so it
// survives the phase already having flipped to 'ready' during the fade.
const lastPhase = ref<'terrain' | 'buildings'>(props.state.phase === 'buildings' ? 'buildings' : 'terrain');
// Renders nothing at all if construction starts already 'ready' (world mode)
// — never shown, never faded.
const visible = ref(props.state.phase !== 'ready');
// The shared map load fraction; 1 on 'ready', so the bar fills up while it fades out.
const fraction = computed(() => mapLoadStateFraction(props.state));
const hiding = ref(false);
let fadeTimer: ReturnType<typeof setTimeout> | null = null;

function clearFadeTimer() {
  if (fadeTimer !== null) {
    clearTimeout(fadeTimer);
    fadeTimer = null;
  }
}

watch(
  () => props.state.phase,
  (phase) => {
    if (phase === 'ready') {
      if (hiding.value) return; // already fading out
      hiding.value = true;
      fadeTimer = setTimeout(() => {
        visible.value = false;
        fadeTimer = null;
      }, FADE_MS);
      return;
    }
    lastPhase.value = phase;
    clearFadeTimer();
    hiding.value = false;
    visible.value = true;
  },
  { immediate: true },
);

onUnmounted(clearFadeTimer);
</script>

<template>
  <div
    v-if="visible && lastPhase === 'buildings'"
    class="map-loading"
    :class="{ 'map-loading--hiding': hiding }"
    role="status"
    aria-live="polite"
  >
    <div class="top-bar">
      <div class="top-bar-fill" :style="{ width: `${Math.floor(fraction * 100)}%` }" aria-hidden="true" />
      <span class="visually-hidden">{{ t('hud.mapLoading.buildings') }}</span>
    </div>
  </div>
</template>

<style scoped>
.map-loading {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 1;
  transition: opacity 250ms ease;
  z-index: 8;
}
.map-loading--hiding {
  opacity: 0;
}

/* A thin line along the map's top edge rather than a chip in a
   corner: every corner of the map is already taken by some view's HUD
   (queue panels, the army panel, the landing page's onboarding card on a
   phone), while the top edge of the canvas is free in all of them. The
   label is kept for screen readers only. */
.top-bar {
  position: absolute;
  /* The canvas runs full-bleed under the HUD header, so the top edge that
     is actually visible starts below it — same inset (and 64px fallback)
     OnboardingBanner.vue uses. */
  top: var(--hud-inset-top, 64px);
  left: 0;
  right: 0;
  height: 3px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.08);
}
.top-bar-fill {
  height: 100%;
  background: var(--gold);
  transition: width 200ms ease;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

html[data-hud-motion='reduced'] .map-loading {
  transition: none;
}
</style>
