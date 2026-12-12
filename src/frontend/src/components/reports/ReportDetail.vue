<script setup lang="ts">
// One report in full, whatever its kind: the battle, field battle, camp or army card, or the trade card. The one place a report's
// detail is drawn: the Reports window's expanded rows and the window for a report shared in a chat both use it.
import { fieldSideOf, sideOf, tradeSideOf } from '../../composables/useInboxRows';
import { provide } from 'vue';
import { resourceName } from '../../i18n/catalogueNames';
import { PLAIN_REPORT_LOCATIONS } from '../../lib/reports/plainLocations';
import { REPORT_SHARER } from '../../lib/reports/reportSharer';
import type { InboxItem } from '../../lib/units/inbox';
import ArmyReportCard from '../battle/ArmyReportCard.vue';
import BattleReportCard from '../battle/BattleReportCard.vue';
import CampReportCard from '../battle/CampReportCard.vue';
import FieldBattleReportCard from '../battle/FieldBattleReportCard.vue';

/** `when`: the date and time the trade card shows. `plainLocations`: the report is from another world, its coordinates are text. */
/** `sharerName`: the report was shared by this player and the reader is someone else, so "you" is their name. */
const props = defineProps<{ item: InboxItem; when: string; plainLocations?: boolean; sharerName?: string | null }>();
provide(PLAIN_REPORT_LOCATIONS, props.plainLocations ?? false);
provide(REPORT_SHARER, props.sharerName ?? null);
</script>

<template>
  <BattleReportCard
    v-if="item.kind === 'battle'"
    :report="item.report"
    :side="sideOf(item.report)"
    :occurred-at="item.report.occurredAt"
  />
  <FieldBattleReportCard
    v-else-if="item.kind === 'field'"
    :report="item.report"
    :side="fieldSideOf(item.report)"
    :occurred-at="item.report.occurredAt"
  />
  <CampReportCard v-else-if="item.kind === 'camp'" :report="item.report" />
  <ArmyReportCard v-else-if="item.kind === 'army'" :report="item.report" />
  <div v-else class="card trade">
    <div class="card-header">
      <span class="banner trade-banner">{{ $t('reports.trade.completed') }}</span>
      <span class="mission-pill">{{ item.report.guildTrade ? $t('reports.trade.guildTrade') : $t('reports.trade.trade') }}</span>
    </div>
    <p class="occurred">{{ when }}</p>

    <div class="power-row">
      <div class="power">
        <span class="power-label">{{ sharerName ? $t('reports.trade.sharerGave', { name: sharerName }) : $t('reports.trade.youGave') }}</span>
        <span class="power-value">
          {{ Math.round(tradeSideOf(item.report) === 'poster' ? item.report.offeredAmount : item.report.requestedAmount) }}
          {{ resourceName(tradeSideOf(item.report) === 'poster' ? item.report.offeredResource : item.report.requestedResource) }}
        </span>
      </div>
      <div class="power">
        <span class="power-label">{{ sharerName ? $t('reports.trade.sharerReceived', { name: sharerName }) : $t('reports.trade.youReceived') }}</span>
        <span class="power-value">
          {{ Math.round(tradeSideOf(item.report) === 'poster' ? item.report.requestedAmount : item.report.offeredAmount) }}
          {{ resourceName(tradeSideOf(item.report) === 'poster' ? item.report.requestedResource : item.report.offeredResource) }}
        </span>
      </div>
    </div>

    <p class="trade-travel">{{ $t('reports.trade.travelled', { hours: item.report.travelHours.toFixed(1) }) }}</p>
  </div>
</template>

<style scoped>
.mission-pill {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  padding: 2px 8px;
  border: 1px solid var(--panel-border);
  border-radius: 10px;
  color: var(--muted);
}

.card {
  margin-top: 0;
  padding: 20px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-left: 4px solid var(--panel-border);
}
.card.trade {
  border-left-color: var(--gold);
}
.card-header {
  display: flex;
  align-items: center;
  gap: 12px;
}
.banner {
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.trade-banner {
  color: var(--gold);
}
.trade-travel {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.occurred {
  margin: 4px 0 16px;
  font-size: 12px;
  color: var(--muted);
}
.power-row {
  display: flex;
  gap: 24px;
  margin-bottom: 20px;
  /* Mobile-readiness audit: two power values side by side don't both fit at
     360px with room to breathe — wrap instead of squeezing their numbers. */
  flex-wrap: wrap;
}
.power {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.power-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.power-value {
  font-size: 20px;
  font-weight: 700;
  color: var(--text);
}
</style>
