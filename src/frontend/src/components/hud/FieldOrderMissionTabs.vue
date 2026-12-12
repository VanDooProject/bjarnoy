<script setup lang="ts">
// The mission tabs of a "Move on" / "Append goal" order on an army in the field: a plain move, and (when the army holds what it
// needs) founding a settlement or setting up a camp at the route's last hex. Shared by ArmyPanel.vue and MobileDispatchSheet.vue.
// No tabs at all while the army can only move: a lone tab would be chrome without information.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../../stores/world';
import type { MessageSchema } from '../../i18n/schema';
import { missionName } from '../../i18n/catalogueNames';
import { fieldOrderMissionOptions } from '../../lib/units/foundingSources';
import CampInstructions from './CampInstructions.vue';

const world = useWorldStore();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const draft = computed(() => world.fieldOrderDraft);
const army = computed(() => (draft.value ? world.armyById(draft.value.armyId) : undefined));
const options = computed(() => (army.value ? fieldOrderMissionOptions(army.value) : []));
// An order for an attack, support or hunt (from the send picker) is not a move to switch away from: the tabs would drop its target.
const showTabs = computed(
  () => options.value.length > 1 && (draft.value?.mission === 'move' || draft.value?.mission === 'found' || draft.value?.mission === 'setupcamp'),
);
</script>

<template>
  <template v-if="draft && showTabs">
    <div class="mission-tabs" data-testid="field-order-mission-tabs">
      <button
        v-for="mission in options"
        :key="mission"
        type="button"
        class="mission-tab"
        :class="{ active: draft.mission === mission }"
        :data-testid="`field-order-mission-${mission}`"
        @click="world.setFieldOrderMission(mission)"
      >
        {{ missionName(mission) }}
      </button>
    </div>
    <p v-if="draft.mission === 'found'" class="status-subtext instructions">{{ t('hud.armyPanel.foundInstructions') }}</p>
    <CampInstructions v-else-if="draft.mission === 'setupcamp'" />
  </template>
</template>

<style scoped>
.mission-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mission-tab {
  flex: 1 1 auto;
  padding: 6px 10px;
  background: transparent;
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  cursor: pointer;
}
.mission-tab.active {
  border-color: var(--gold);
  color: var(--gold);
  background: rgba(255, 197, 92, 0.08);
}
.instructions {
  margin: 0;
  font-size: 11px;
  color: var(--muted);
}
</style>
