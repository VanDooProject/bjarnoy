<script setup lang="ts">
// Visual on/off switches for HexMapRenderer's individual fog mechanisms
// (fogDebugFlags) — the console-only window.__fogDebug hook (main.ts) needs
// devtools and a manual pan/zoom afterward to see anything change; this
// panel does both from a click. Mounted by SettlementView.vue only when the
// URL has ?debug=1 (see its own `showFogDebug`).
import { reactive, watch } from 'vue';
import DebugPanel from './DebugPanel.vue';
import { fogDebugFlags, fogDebugTuning, type FogDebugFlags } from '../../lib/map/HexMapRenderer';

const emit = defineEmits<{ change: [] }>();

// fogDebugFlags itself stays a plain object (HexMapRenderer.ts is
// deliberately Vue-reactivity-free — see its own module comment on why the
// renderer avoids Vue's proxy walk for hot-path data). Wrapping it here
// keeps that boundary: this reactive() proxy forwards every write through
// to the same underlying object HexMapRenderer reads from directly, so the
// two stay in sync without HexMapRenderer.ts importing Vue at all.
const flags = reactive(fogDebugFlags);
// Same wrapping rationale as `flags` above, for the knobs that are a value
// rather than a checkbox (FogDebugTuning).
const tuning = reactive(fogDebugTuning);

// Wide enough to bracket both "is it moving at all?" and "is this too
// fast?" around the shipped rate, which sits at 1.
const DRIFT_SPEED_MIN = 0;
const DRIFT_SPEED_MAX = 5;
const DRIFT_SPEED_STEP = 0.1;

// The dark tier's desaturation filter (FogDesaturateFilter): three strengths, shown as percentages.
const DESATURATE_SLIDERS: ReadonlyArray<{ key: 'desaturate' | 'worldDesaturate' | 'brightPull' | 'darken'; label: string; max: number }> = [
  { key: 'desaturate', label: 'Dark tier: desaturate (settlement)', max: 1 },
  { key: 'worldDesaturate', label: 'Dark tier: desaturate (world)', max: 1 },
  { key: 'brightPull', label: 'Dark tier: pull bright tones', max: 1 },
  { key: 'darken', label: 'Dark tier: darken', max: 0.8 },
];
const DESATURATE_STEP = 0.02;
// The greying's ramp exponent (1 = linear), shown as a plain number.
const DESATURATE_RAMP_MIN = 1;
const DESATURATE_RAMP_MAX = 4;
const DESATURATE_RAMP_STEP = 0.1;

// Labelled to match FogPerfPanel's row names ("Terrain", "Borders", "Mask
// fetch") so a toggle here and the number it moves there are easy to line
// up. See map-fog-v2.md §2.8 for why this is a different flag set from v1's.
const LABELS: Record<keyof FogDebugFlags, string> = {
  maskUnknown: 'Unexplored (white mist) tier enabled',
  maskOutOfSight: 'Out-of-sight (dark) tier enabled',
  warp: 'Edge noise (organic mist edge)',
  drift: 'Wind drift (animates the edge)',
  showRawMask: 'Debug: bypass edge shaping, show raw mask',
  showEffectiveMask: 'Debug: show effective mask (raw + army reveal)',
  realmBorders: 'Realm borders enabled',
  terrainCull: 'Terrain: cull past fog cutoff',
  waveCull: 'Waves: cull past fog cutoff',
  armyVisionReveal: 'Army vision reveal (client-side correction)',
  skipOutOfView: 'Skip fog when none is in view',
};

watch(
  [flags, tuning],
  () => emit('change'),
  { flush: 'post' },
);
</script>

<template>
  <DebugPanel class="fog-debug" title="Fog debug" storage-key="fog">
    <label v-for="(label, key) in LABELS" :key="key" class="row">
      <input type="checkbox" v-model="flags[key]" />
      <span>{{ label }}</span>
    </label>
    <div class="row slider-row" :class="{ disabled: !flags.drift }">
      <span class="slider-label">
        Drift speed
        <span class="slider-value">{{ tuning.driftSpeed.toFixed(1) }}&times;</span>
      </span>
      <input
        type="range"
        :min="DRIFT_SPEED_MIN"
        :max="DRIFT_SPEED_MAX"
        :step="DRIFT_SPEED_STEP"
        :disabled="!flags.drift"
        v-model.number="tuning.driftSpeed"
      />
    </div>
    <div v-for="slider in DESATURATE_SLIDERS" :key="slider.key" class="row slider-row" :class="{ disabled: !flags.maskOutOfSight }">
      <span class="slider-label">
        {{ slider.label }}
        <span class="slider-value">{{ Math.round(tuning[slider.key] * 100) }}%</span>
      </span>
      <input
        type="range"
        :min="0"
        :max="slider.max"
        :step="DESATURATE_STEP"
        :disabled="!flags.maskOutOfSight"
        v-model.number="tuning[slider.key]"
      />
    </div>
    <div class="row slider-row" :class="{ disabled: !flags.maskOutOfSight }">
      <span class="slider-label">
        Dark tier: greying ramp
        <span class="slider-value">{{ tuning.desaturateRamp.toFixed(1) }}</span>
      </span>
      <input
        type="range"
        :min="DESATURATE_RAMP_MIN"
        :max="DESATURATE_RAMP_MAX"
        :step="DESATURATE_RAMP_STEP"
        :disabled="!flags.maskOutOfSight"
        v-model.number="tuning.desaturateRamp"
      />
    </div>
  </DebugPanel>
</template>

<style scoped>
/* Positioned by the caller — both views place this inside a `.fog-debug-stack`
   flex column (that wrapper carries the position: absolute), so this stays a
   normal flex child. Padding and the collapsible header come from
   DebugPanel.vue; what is left here is this panel's own rows. */
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
  font-size: 13px;
  color: var(--text);
  cursor: pointer;
}
.row input {
  cursor: pointer;
}
/* The slider stacks its label over a full-width track, unlike the checkbox
   rows — a range input squeezed next to a label is unusable at this panel
   width. */
.slider-row {
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding-top: 8px;
  cursor: default;
}
.slider-row.disabled {
  opacity: 0.45;
}
.slider-label {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.slider-value {
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}
.slider-row input {
  width: 100%;
}
</style>
