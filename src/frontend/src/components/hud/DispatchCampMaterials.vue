<script setup lang="ts">
// The camp materials a dispatch takes along: with two or more camp builders picked, the army carries one camp cost per full pair in
// its loot, paid from the realm's stock at set-out. Shared by the desktop panel (ArmyPanel.vue) and the phone sheet
// (MobileDispatchSheet.vue); the same check blocks sending there (`campMaterials` of `useDispatchUnitPicker`), mirroring the backend's
// `InsufficientResources` and `InsufficientLootCapacityForCampCost`. Nothing shows without a full pair of builders.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { formatCostLine } from '../../lib/units/trainingEconomy';
import type { CampMaterialsBlock } from '../../lib/units/armyDispatch';
import type { campCostFor } from '../../lib/founding';

const props = defineProps<{ materials: { cost: ReturnType<typeof campCostFor>; block: CampMaterialsBlock | null } | null }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const cost = computed(() => (props.materials ? formatCostLine(props.materials.cost) : ''));
</script>

<template>
  <div v-if="materials" class="dispatch-camp-materials" :class="{ over: !!materials.block }" data-testid="camp-materials">
    <p class="materials-line">{{ t('hud.armyPanel.campMaterials', { cost }) }}</p>
    <p v-if="materials.block === 'resources'" class="materials-over" role="alert">{{ t('hud.armyPanel.campMaterialsResources') }}</p>
    <p v-else-if="materials.block === 'capacity'" class="materials-over" role="alert">{{ t('hud.armyPanel.campMaterialsCapacity') }}</p>
  </div>
</template>

<style scoped>
.dispatch-camp-materials {
  font-size: 12px;
  line-height: 1.4;
}
.dispatch-camp-materials p {
  margin: 0;
}
.materials-line {
  color: var(--muted);
}
.dispatch-camp-materials.over .materials-line,
.materials-over {
  color: var(--rival);
}
</style>
