<script setup lang="ts">
// Graphics preferences (per device, localStorage): the landscape (the world's asset pack or the usual one,
// lib/map/assetPack.ts), the motion settings and the On/Off rows ("Smooth edges", "Simple troops"). Buildings = the map's `buildings-anim` clip art
// (lib/perf/animationPreference.ts); water, fog and HUD menus are
// lib/perf/motionPreferences.ts. Each motion row is Auto | On | Off, where
// Auto follows the device's own "reduce motion" setting, shown at the top so
// the player can see what Auto resolves to and where to change it. Same
// segmented control as HudPreferences.vue directly above it, so the two
// sections read as one set.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { animationPreference, type AnimationSetting } from '../../lib/perf/animationPreference';
import { antialiasPreference } from '../../lib/perf/antialiasPreference';
import { ASSET_PACK_SETTINGS, assetPackPreference } from '../../lib/map/assetPack';
import { ON_OFF_SETTINGS, type OnOffPreference } from '../../lib/perf/onOffPreference';
import { simpleTroopsPreference } from '../../lib/perf/simpleTroopsPreference';
import { currentDeviceOs } from '../../lib/perf/deviceOs';
import { motionPreferences, type MotionSetting } from '../../lib/perf/motionPreferences';
import type { MessageSchema } from '../../i18n/schema';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const SETTINGS: AnimationSetting[] = ['auto', 'on', 'off'];

// AnimationReason ('forced-on', ...) -> profile.graphics.status's camelCase
// key ('forcedOn', ...) — kept as a lookup rather than a string transform so
// a typo here is a missing-property error against MessageSchema instead of
// a silently-wrong runtime key.
const STATUS_KEY = {
  'forced-on': 'forcedOn',
  'forced-off': 'forcedOff',
  'reduced-motion': 'reducedMotion',
  'save-data': 'saveData',
  measuring: 'measuring',
  'auto-on': 'autoOn',
  'auto-off-slow': 'autoOffSlow',
} as const;

const statusText = computed(() => t(`profile.graphics.status.${STATUS_KEY[animationPreference.reason]}`));

// Live readout of the 'auto' fps measurement (animationPreference's governor).
const measureText = computed(() => {
  const { fps, goodMs, requiredMs, thresholdFps } = animationPreference.progress;
  if (fps === null) return t('profile.graphics.measure.none');
  return t('profile.graphics.measure.fps', {
    fps: Math.round(fps),
    good: Math.floor(goodMs / 1000),
    required: Math.round(requiredMs / 1000),
    threshold: thresholdFps,
  });
});

const deviceReduced = computed(() => animationPreference.reducedMotion);
const osHint = computed(() => t(`profile.graphics.device.hint.${currentDeviceOs()}`));

interface MotionRow {
  id: 'buildings' | 'water' | 'lakes' | 'fog' | 'menus';
  group: 'map' | 'hud';
  current: () => MotionSetting;
  set: (value: MotionSetting) => void;
}

const ROWS: MotionRow[] = [
  { id: 'buildings', group: 'map', current: () => animationPreference.setting, set: (v) => (animationPreference.setting = v) },
  { id: 'water', group: 'map', current: () => motionPreferences.water, set: (v) => (motionPreferences.water = v) },
  { id: 'lakes', group: 'map', current: () => motionPreferences.lakes, set: (v) => (motionPreferences.lakes = v) },
  { id: 'fog', group: 'map', current: () => motionPreferences.fog, set: (v) => (motionPreferences.fog = v) },
  { id: 'menus', group: 'hud', current: () => motionPreferences.hud, set: (v) => (motionPreferences.hud = v) },
];
const GROUPS = ['map', 'hud'] as const;

// The plain On/Off settings below the motion rows: "Smooth edges" applies at the next map mount, "Simple troops" at once.
const ON_OFF_ROWS: { id: 'antialias' | 'simpleTroops'; preference: OnOffPreference }[] = [
  { id: 'antialias', preference: antialiasPreference },
  { id: 'simpleTroops', preference: simpleTroopsPreference },
];
</script>

<template>
  <section class="animation-preferences">
    <h3>{{ t('profile.graphics.title') }}</h3>
    <p class="hint">{{ t('profile.graphics.hint') }}</p>

    <div class="landscape-row">
      <p id="map-landscape-label" class="field-label">{{ t('profile.graphics.landscape') }}</p>
      <div class="setting-toggle" role="group" aria-labelledby="map-landscape-label" data-testid="landscape">
        <button
          v-for="setting in ASSET_PACK_SETTINGS"
          :key="setting"
          type="button"
          class="option"
          :class="{ active: assetPackPreference.setting === setting }"
          :aria-pressed="assetPackPreference.setting === setting"
          @click="assetPackPreference.setting = setting"
        >
          {{ t(`profile.graphics.landscapes.${setting}`) }}
        </button>
      </div>
      <p class="status muted">{{ t('profile.graphics.landscapeHint') }}</p>
    </div>

    <div class="device-line" data-testid="device-motion">
      <p class="device-state">
        {{ t('profile.graphics.device.label') }}
        <strong class="device-badge" :class="{ on: deviceReduced }" data-testid="device-motion-state">{{
          deviceReduced ? t('profile.graphics.device.on') : t('profile.graphics.device.off')
        }}</strong>
      </p>
      <p class="muted small">{{ osHint }} {{ t('profile.graphics.device.autoNote') }}</p>
    </div>

    <template v-for="group in GROUPS" :key="group">
      <p class="group-label">{{ t(group === 'map' ? 'profile.graphics.groupMap' : 'profile.graphics.groupHud') }}</p>
      <div v-for="row in ROWS.filter((r) => r.group === group)" :key="row.id" class="row">
        <p class="field-label">
          <span :id="`motion-${row.id}-label`">{{ t(`profile.graphics.${row.id}`) }}</span>
          <span class="sub">{{ t(`profile.graphics.${row.id}Sub`) }}</span>
        </p>
        <div class="setting-toggle" role="group" :aria-labelledby="`motion-${row.id}-label`" :data-testid="`motion-${row.id}`">
          <button
            v-for="setting in SETTINGS"
            :key="setting"
            type="button"
            class="option"
            :class="{ active: row.current() === setting }"
            :aria-pressed="row.current() === setting"
            @click="row.set(setting)"
          >
            {{ t(`profile.graphics.${setting}`) }}
          </button>
        </div>
        <template v-if="row.id === 'buildings'">
          <p class="status muted">{{ statusText }}</p>
          <p class="status muted small" data-testid="animation-measure">{{ measureText }}</p>
        </template>
      </div>
    </template>

    <div v-for="row in ON_OFF_ROWS" :key="row.id" class="on-off-row">
      <p :id="`map-${row.id}-label`" class="field-label">{{ t(`profile.graphics.${row.id}`) }}</p>
      <div class="setting-toggle" :class="`${row.id}-toggle`" role="group" :aria-labelledby="`map-${row.id}-label`">
        <button
          v-for="setting in ON_OFF_SETTINGS"
          :key="setting"
          type="button"
          class="option"
          :class="{ active: row.preference.setting === setting }"
          :aria-pressed="row.preference.setting === setting"
          @click="row.preference.setting = setting"
        >
          {{ t(`profile.graphics.${setting}`) }}
        </button>
      </div>
      <p class="status muted">{{ t(`profile.graphics.${row.id}Hint`) }}</p>
    </div>
  </section>
</template>

<style scoped>
.animation-preferences h3 {
  margin: 0 0 4px;
  font-size: 16px;
}
.hint {
  margin: 0 0 10px;
  font-size: 13px;
  color: var(--muted);
}
.field-label {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 700;
}
.setting-toggle {
  display: flex;
  gap: 4px;
}
.option {
  background: transparent;
  border: 1px solid var(--panel-border);
  color: var(--muted);
  padding: 6px 16px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
  font-family: inherit;
}
.option:hover {
  color: var(--text);
  border-color: var(--gold);
}
.option.active {
  color: #20160a;
  background: var(--gold);
  border-color: var(--gold);
}
.status {
  margin: 8px 0 0;
  font-size: 13px;
}
.muted {
  color: var(--muted);
}
.row {
  margin-bottom: 12px;
}
.row .field-label {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
}
.sub {
  font-size: 12px;
  font-weight: 400;
  color: var(--muted);
}
.group-label {
  margin: 14px 0 8px;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--gold);
}
.device-line {
  margin: 0 0 4px;
  padding: 8px 10px;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
}
.device-state {
  margin: 0 0 2px;
  font-size: 13px;
  font-weight: 700;
}
.device-badge {
  margin-left: 6px;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  letter-spacing: 0.06em;
  border: 1px solid var(--panel-border);
  color: var(--muted);
}
.device-badge.on {
  color: #20160a;
  background: var(--gold);
  border-color: var(--gold);
}
.small {
  margin: 0;
  font-size: 12px;
}
.on-off-row {
  margin-top: 14px;
}
.landscape-row {
  margin-bottom: 14px;
}
</style>
