<script setup lang="ts">
// The opened army of the army panel (ArmyDetail) for an army that is still marching: the button that redirects it is locked
// (🔒 "Append goal") without Premium and open with it. The row is built from the same pieces `useArmyRows` uses, minus the
// world store it reads.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../../i18n/schema';
import type { ArmyRow } from '../../../composables/useArmyRows';
import { armyStatusLabel, formatEta } from '../../../lib/units/armyDispatch';
import { buildArmyTimeline } from '../../../lib/units/armyTimeline';
import { demoMarchingArmy } from '../../../lib/docs/premiumDocs';
import ArmyDetail from '../../hud/ArmyDetail.vue';

const props = defineProps<{ premium: boolean }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const row = computed<ArmyRow>(() => {
  const now = Date.now();
  const army = demoMarchingArmy(now);
  const arrives = army.movement!.arrivesAt;
  return {
    id: army.id,
    composition: army.stacks.map((s) => `${s.count}× ${s.unit}`).join(', '),
    stacks: army.stacks,
    status: armyStatusLabel(army, now, null),
    tone: 'march',
    timeline: buildArmyTimeline(army, now, null),
    eta: t('hud.armyStatus.arrivesIn', { eta: formatEta(arrives, now) }),
    etaMs: Date.parse(arrives),
    progress: 0.33,
    canRecall: true,
    canHalt: true,
    canFieldOrder: true,
    fieldOrderLocked: !props.premium,
    fieldOrderLabel: t('hud.armyPanel.appendGoal'),
    selected: true,
    mission: null,
    withoutHome: false,
  };
});
</script>

<template>
  <div class="army"><ArmyDetail :row="row" layout="inline" :recalling="false" :halting="false" :busy="false" :refusal="null" /></div>
</template>

<style scoped>
.army {
  width: 100%;
  max-width: 340px;
}
</style>
