<script setup lang="ts">
// The numbers of the selected own tower, standing beside its ring menu (RingMenu's `side` slot): the claim, the line of sight and
// the scouted rings that its overlay on the map shows (useAreaOverlay), the defence it gives, and what its next level adds. A tower
// that is cut off from the longhouses claims and sees nothing and says so instead. Looks like the army's card (ArmyInfoCard).
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { buildingName } from '../../i18n/catalogueNames';
import type { TowerArea } from '../../lib/map/towerArea';

const props = defineProps<{ area: TowerArea }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

/** What the next level changes, in one line: the defence always, the claim and the sight when they reach a ring further. */
const nextLine = computed(() => {
  const next = props.area.next;
  if (!next) return null;
  const changes = [
    ...(next.claimGrows ? [t('hud.towerCard.nextClaim', { count: next.claimRadius }, next.claimRadius)] : []),
    ...(next.visionGrows ? [t('hud.towerCard.nextVision', { count: next.visionRadius }, next.visionRadius)] : []),
    t('hud.towerCard.nextDefence', { percent: next.defencePercent }),
  ];
  return t('hud.towerCard.next', { level: next.level, changes: changes.join(', ') });
});
</script>

<template>
  <div class="tower-card" data-testid="tower-area-card" :data-connected="area.connected">
    <div class="tr">
      <span class="t">{{ buildingName('tower') }}</span>
      <span class="tag">{{ t('hud.towerCard.level', { level: area.level }) }}</span>
    </div>
    <div class="sep" />
    <div v-if="!area.connected" class="cut" data-testid="tower-card-cut-off">{{ t('hud.towerCard.cutOff') }}</div>
    <template v-else>
      <dl class="rows" data-testid="tower-card-rows">
        <dt>{{ t('hud.towerCard.claim') }}</dt>
        <dd>{{ t('hud.towerCard.rings', { count: area.claimRadius }, area.claimRadius) }}</dd>
        <dt>{{ t('hud.towerCard.vision') }}</dt>
        <dd>{{ t('hud.towerCard.rings', { count: area.visionRadius }, area.visionRadius) }}</dd>
        <dt>{{ t('hud.towerCard.explored') }}</dt>
        <dd>{{ t('hud.towerCard.rings', { count: area.exploredRadius }, area.exploredRadius) }}</dd>
        <dt>{{ t('hud.towerCard.defence') }}</dt>
        <dd>{{ t('hud.towerCard.defenceValue', { percent: area.defencePercent }) }}</dd>
      </dl>
      <template v-if="nextLine">
        <div class="sep" />
        <div class="next" data-testid="tower-card-next">{{ nextLine }}</div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.tower-card {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  /* Square corners and the small shadow of the army card and the tile tooltip. */
  border-radius: 0;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55);
  padding: 10px 14px;
  width: 232px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--text);
}
.tr {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
}
.t {
  font-weight: 600;
  font-size: 15px;
}
.tag {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--gold);
}
.sep {
  margin: 8px 0;
  border-top: 1px solid var(--panel-border);
}
.rows {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 12px;
  margin: 0;
  font-size: 12px;
}
.rows dt {
  color: var(--muted);
}
.rows dd {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.next,
.cut {
  font-size: 12px;
  color: var(--muted);
}
</style>
