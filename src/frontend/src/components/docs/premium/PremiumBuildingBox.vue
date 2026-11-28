<script setup lang="ts">
// A building's box on the map (BuildingHudBox) for a Lumberjack of level 3, with the rows `rowsFor` picks for the account:
// short of resources (Premium: with the time until it can be paid), or holding Shift (Premium: the quick upgrade line).
import { computed } from 'vue';
import { rowsFor } from '../../../lib/hud/buildingHud';
import type { RingCost } from '../../../lib/map/ringAvailability';
import { demoHudViewModel } from '../../../lib/docs/premiumDocs';
import BuildingHudBox from '../../hud/BuildingHudBox.vue';

const props = defineProps<{
  premium: boolean;
  /** `short`: the upgrade cannot be paid yet. `shift`: Shift is held over a building whose upgrade can be paid. */
  state: 'short' | 'shift';
  cost: RingCost;
  buildSeconds: number;
}>();

const WOOD_PER_HOUR = 30;
const SHORT_WOOD = 15;

const rows = computed(() => {
  const shift = props.state === 'shift';
  const vm = demoHudViewModel(shift ? 'ready' : 'short', props.cost, props.buildSeconds, SHORT_WOOD, WOOD_PER_HOUR);
  // A free account holding Shift gets the locked line whatever the upgrade's state; a premium one the quick upgrade line.
  const quick = shift ? (props.premium ? 'premium' : 'locked') : undefined;
  return rowsFor(vm, 'near', { premium: props.premium, quick, shift });
});
</script>

<template>
  <div class="box"><BuildingHudBox :rows="rows" tier="near" /></div>
</template>

<style scoped>
.box {
  padding: 6px 10px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 0 8px 8px 0;
}
</style>
