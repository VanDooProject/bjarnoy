<script setup lang="ts">
// Where a training order goes when the settlement has several buildings of the type: in this building, or spread over all of
// them, evenly or "fastest" (split by time, a premium split shown locked for everyone else, docs/design/premium-gating-ux.md).
// Pure props and v-models, so TrainingModal and the Premium docs page draw the same control.
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{
  /** How many buildings "Distribute" spreads over. */
  distributeCount: number;
  /** The "Fastest" split needs Premium: shown locked, with the note, when true. */
  fastestLocked: boolean;
}>();

const mode = defineModel<'here' | 'distribute'>('mode', { required: true });
const split = defineModel<'evenly' | 'fastest'>('split', { required: true });

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <div class="selectors" data-testid="training-split-picker">
    <div class="selector" role="group" :aria-label="t('hud.trainingModal.trainIn')">
      <span class="selector-label">{{ t('hud.trainingModal.trainIn') }}</span>
      <button type="button" class="seg" :class="{ active: mode === 'here' }" :aria-pressed="mode === 'here'" @click="mode = 'here'">
        {{ t('hud.trainingModal.thisBuilding') }}
      </button>
      <button
        type="button"
        class="seg"
        :class="{ active: mode === 'distribute' }"
        :aria-pressed="mode === 'distribute'"
        @click="mode = 'distribute'"
      >
        {{ t('hud.trainingModal.distribute', { count: distributeCount }) }}
      </button>
    </div>
    <div v-if="mode === 'distribute'" class="selector" role="group" :aria-label="t('hud.trainingModal.splitLabel')">
      <span class="selector-label">{{ t('hud.trainingModal.splitLabel') }}</span>
      <button type="button" class="seg" :class="{ active: split === 'evenly' }" :aria-pressed="split === 'evenly'" @click="split = 'evenly'">
        {{ t('hud.trainingModal.evenly') }}
      </button>
      <button
        type="button"
        class="seg fastest"
        :class="{ active: split === 'fastest' }"
        :aria-pressed="split === 'fastest'"
        :disabled="fastestLocked"
        @click="split = 'fastest'"
      >
        <span v-if="fastestLocked" aria-hidden="true">🔒 </span>{{ t('hud.trainingModal.fastest') }}
      </button>
    </div>
    <i18n-t v-if="mode === 'distribute' && fastestLocked" keypath="hud.trainingModal.fastestPremium" tag="p" class="premium-note" scope="global">
      <template #premium><strong>{{ t('hud.trainingModal.premium') }}</strong></template>
    </i18n-t>
  </div>
</template>

<style scoped>
.selectors {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.selector {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.selector-label {
  flex: none;
  min-width: 64px;
  font-size: 12px;
  color: var(--muted);
}
.seg {
  padding: 6px 10px;
  background: transparent;
  border: 1px solid var(--panel-border);
  border-radius: 7px;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.seg.active {
  border-color: var(--gold);
  color: var(--gold);
}
.seg:disabled {
  opacity: 0.55;
  cursor: default;
}
.premium-note {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
</style>
