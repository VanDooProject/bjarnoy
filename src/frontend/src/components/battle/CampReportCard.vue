<script setup lang="ts">
// A wildlife camp fight report — hunt, ambush or tower attack (`CampReportResponse`). Same visual
// shape as BattleReportCard / FieldBattleReportCard: banner, the player's units (sent / lost) next
// to the camp's beasts per tier (before / lost, named after the camp's family), loot, and whether
// the camp was cleared / the tower burned.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { CampReportResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import { beastName, campName, resourceName, unitName } from '../../i18n/catalogueNames';
import { isCampReportVictory, totalCampLoot } from '../../lib/units/campReports';
import { useReportSharer } from '../../lib/reports/reportSharer';
import ReportLocationLink from './ReportLocationLink.vue';

const props = defineProps<{ report: CampReportResponse }>();

const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
// Read by someone else than the sharer: their name instead of "your".
const sharer = useReportSharer();

const victory = computed(() => isCampReportVictory(props.report));
const camp = computed(() => campName(props.report.camp.family));
const title = computed(() =>
  sharer && props.report.kind === 'tower'
    ? t('hud.campReport.sharerTower', { camp: camp.value, name: sharer })
    : t(`hud.campReport.title.${props.report.kind}`, { camp: camp.value }),
);
const hasLoot = computed(() => totalCampLoot(props.report.loot) > 0);
// A fight without ranged units has no volley: the beast table keeps the single "Lost" column.
const hasVolley = computed(() => props.report.armyVolleyPower > 0);
</script>

<template>
  <div class="card" :class="victory ? 'victory' : 'defeat'" data-testid="camp-report-card">
    <div class="card-header">
      <span class="banner">{{ victory ? t('hud.campReport.won') : t('hud.campReport.lost') }}</span>
      <span class="mission-pill">{{ t(`hud.campReport.kind.${report.kind}`) }}</span>
    </div>
    <h2 class="title" data-testid="camp-report-title">{{ title }}</h2>
    <p class="occurred">
      {{ d(new Date(report.occurredAt), 'long') }} ·
      <i18n-t keypath="hud.campReport.campLevel" tag="span" scope="global">
        <template #level>{{ report.camp.effectiveLevel }}</template>
        <template #location><ReportLocationLink :coord="{ q: report.camp.q, r: report.camp.r }" /></template>
      </i18n-t>
    </p>
    <p class="powers">
      {{ t('hud.campReport.armyPower') }}: {{ Math.round(report.armyPower) }} ·
      {{ t('hud.campReport.campPower') }}: {{ Math.round(report.campPower) }}
      <template v-if="hasVolley">
        · <span data-testid="camp-report-volley">{{ t('hud.battleReport.volleyPower') }}: {{ Math.round(report.armyVolleyPower) }}</span>
      </template>
    </p>

    <div class="sides">
      <section class="side" data-testid="camp-report-units">
        <h3>{{ sharer ? t('hud.campReport.sharerUnits', { name: sharer }) : t('hud.campReport.yourUnits') }}</h3>
        <div class="lines-scroll">
          <table class="lines">
            <thead>
              <tr>
                <th>{{ t('hud.battleReport.unit') }}</th>
                <th>{{ t('hud.battleReport.sent') }}</th>
                <th>{{ t('hud.battleReport.lost') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in report.units" :key="row.type">
                <td>{{ unitName(row.type) }}</td>
                <td>{{ row.sent }}</td>
                <td class="lost">{{ row.lost }}</td>
              </tr>
              <tr v-if="!report.units.length">
                <td colspan="3" class="empty">{{ t('hud.battleReport.noStacksRecorded') }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section class="side" data-testid="camp-report-beasts">
        <h3>{{ t('hud.campReport.beasts') }}</h3>
        <div class="lines-scroll">
          <table class="lines">
            <thead>
              <tr>
                <th>{{ t('hud.campReport.beast') }}</th>
                <th>{{ t('hud.campReport.before') }}</th>
                <template v-if="hasVolley">
                  <th>{{ t('hud.battleReport.lostVolley') }}</th>
                  <th>{{ t('hud.battleReport.lostFight') }}</th>
                </template>
                <th v-else>{{ t('hud.battleReport.lost') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in report.beasts" :key="row.tier" :data-tier="row.tier">
                <td>{{ beastName(report.camp.family, row.tier) }}</td>
                <td>{{ row.before }}</td>
                <template v-if="hasVolley">
                  <td class="lost" data-testid="lost-volley">{{ row.volleyLost }}</td>
                  <td class="lost" data-testid="lost-fight">{{ row.lost - row.volleyLost }}</td>
                </template>
                <td v-else class="lost">{{ row.lost }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>

    <p v-if="report.campCleared" class="note cleared" data-testid="camp-report-cleared">
      {{ t('hud.campReport.cleared', { camp }) }}
    </p>
    <p v-if="report.kind === 'tower' && report.tower" class="note" :class="report.towerBurned ? 'burned' : 'held'" data-testid="camp-report-tower">
      <i18n-t :keypath="report.towerBurned ? 'hud.campReport.towerBurned' : 'hud.campReport.towerHeld'" tag="span" scope="global">
        <template #location><ReportLocationLink :coord="{ q: report.tower.q, r: report.tower.r }" /></template>
      </i18n-t>
    </p>

    <div v-if="hasLoot" class="loot" data-testid="camp-report-loot">
      <h3>{{ t('hud.battleReport.lootTaken') }}</h3>
      <div class="loot-row">
        <span v-for="kind in (['wood', 'stone', 'food', 'iron'] as const)" :key="kind" v-show="report.loot[kind] > 0">
          {{ resourceName(kind) }} {{ Math.round(report.loot[kind]) }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.card {
  margin-top: 20px;
  padding: 20px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-left: 4px solid var(--panel-border);
}
.card.victory {
  border-left-color: var(--gold);
}
.card.defeat {
  border-left-color: #e08a8a;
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
.card.victory .banner {
  color: var(--gold);
}
.card.defeat .banner {
  color: #e08a8a;
}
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
.title {
  margin: 8px 0 0;
  font-size: 16px;
}
.occurred {
  margin: 4px 0 8px;
  font-size: 12px;
  color: var(--muted);
}
.powers {
  margin: 0 0 16px;
  font-size: 13px;
}
.sides {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
  margin-bottom: 16px;
}
.side h3,
.loot h3 {
  margin: 0 0 8px;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.lines-scroll {
  overflow-x: auto;
}
.lines {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.lines th {
  text-align: left;
  padding: 4px 6px;
  border-bottom: 1px solid var(--panel-border);
  color: var(--muted);
  font-weight: 600;
  font-size: 11px;
  text-transform: uppercase;
}
.lines td {
  padding: 4px 6px;
  border-bottom: 1px solid var(--panel-border);
}
.lines .lost {
  color: #e08a8a;
}
.lines .empty {
  color: var(--muted);
  text-align: center;
}
.note {
  margin: 0 0 12px;
  font-size: 13px;
}
.note.cleared,
.note.held {
  color: var(--gold);
}
.note.burned {
  color: #e08a8a;
}
.loot-row {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  font-size: 13px;
}
@media (max-width: 640px) {
  .sides {
    grid-template-columns: 1fr;
  }
}
</style>
