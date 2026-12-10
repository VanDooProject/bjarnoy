<script setup lang="ts">
// A report shared in a chat, as the sharer's side saw it: kind icon, "Victory · Raid" tinted by outcome, route and time, the
// troops that were sent and lost, the loot, and "Open report" (the whole report in its own window, see SharedReportModal.vue).
// The summary comes from the server with the message (ReportAttachmentSummary); the card draws it and nothing else.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { ReportAttachmentSummary } from '../../api/types';
import { resourceName, unitName } from '../../i18n/catalogueNames';
import type { MessageSchema } from '../../i18n/schema';
import { reportCardTone } from '../../lib/messages/reportCards';
import { sharedReportLocation } from '../../lib/modalRoute';
import type { InboxKind } from '../../lib/units/inbox';
import ReportKindIcon from '../battle/ReportKindIcon.vue';

/** `preview`: the card as it will look once sent (the share dialog): no "Open report", the report is not in a chat yet. */
const props = defineProps<{ summary: ReportAttachmentSummary; conversationId?: string; preview?: boolean }>();

const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const router = useRouter();

const kind = computed(() => props.summary.kind as InboxKind);
const tone = computed(() => reportCardTone(props.summary));

const CAMP_MISSIONS = ['ambush', 'tower'];
const mission = computed(() => {
  const m = props.summary.mission;
  if (!m) return null;
  return CAMP_MISSIONS.includes(m) ? t(`hud.campReport.kind.${m}`) : (t(`catalogue.missions.${m}`) as string);
});
const title = computed(() => {
  const outcome = props.summary.outcome;
  if (outcome !== 'victory' && outcome !== 'defeat') return t(`reports.tabs.${kind.value}`);
  const label = outcome === 'victory' ? t('hud.battleReport.victory') : t('hud.battleReport.defeat');
  return mission.value ? t('reports.row.title', { outcome: label, mission: mission.value }) : label;
});
const route = computed(() => {
  const r = props.summary.route;
  return [r?.from, r?.to].filter((place): place is string => !!place).join(' → ');
});
const when = computed(() => (props.summary.occurredAt ? d(new Date(props.summary.occurredAt), 'dayTime') : ''));
const where = computed(() => [route.value, when.value].filter(Boolean).join(' · '));
const troops = computed(() => props.summary.troops ?? []);
const loot = computed(() => {
  const l = props.summary.loot;
  if (!l) return null;
  const items = (['wood', 'stone', 'food', 'iron'] as const).filter((r) => l[r] > 0).map((r) => `${Math.round(l[r])} ${resourceName(r)}`);
  return items.length ? t('messages.reportCard.loot', { items: items.join(', ') }) : t('messages.reportCard.lootNone');
});

function open() {
  if (!props.conversationId) return;
  void router.push(sharedReportLocation(router, props.conversationId, props.summary.attachmentId));
}
</script>

<template>
  <div class="report-card" :class="`tone-${tone}`" data-testid="report-card">
    <div class="head">
      <span class="tile"><ReportKindIcon :kind="kind" :size="20" /></span>
      <span class="titles">
        <span class="title" data-testid="report-card-title">{{ title }}</span>
        <span v-if="where" class="sub" data-testid="report-card-where">{{ where }}</span>
      </span>
    </div>
    <table v-if="troops.length" class="troops" data-testid="report-card-troops">
      <thead>
        <tr>
          <th>{{ t('messages.reportCard.troops') }}</th>
          <th>{{ t('messages.reportCard.sent') }}</th>
          <th>{{ t('messages.reportCard.lost') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="line in troops" :key="line.type">
          <td>{{ unitName(line.type) }}</td>
          <td>{{ line.sent ?? '–' }}</td>
          <td>{{ line.lost }}</td>
        </tr>
      </tbody>
    </table>
    <div class="foot">
      <span v-if="loot" class="loot" data-testid="report-card-loot">{{ loot }}</span>
      <button v-if="!preview" type="button" class="open" data-testid="report-card-open" @click="open">{{ t('messages.reportCard.open') }}</button>
    </div>
  </div>
</template>

<style scoped>
.report-card {
  --tone: var(--muted);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
}
.tone-win {
  --tone: var(--gold);
}
.tone-loss {
  --tone: var(--rival);
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.tile {
  flex: none;
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px solid var(--tone);
  border-radius: 4px;
  color: var(--tone);
}
.titles {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.title {
  color: var(--tone);
  font-size: 14px;
  font-weight: 700;
}
.sub {
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.troops {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.troops th {
  color: var(--muted);
  font-weight: 400;
  text-align: left;
}
.troops th:not(:first-child),
.troops td:not(:first-child) {
  text-align: right;
  width: 56px;
}
.troops td {
  padding: 1px 0;
}
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.loot {
  color: var(--muted);
  font-size: 12px;
}
.open {
  margin-left: auto;
  background: none;
  border: 1px solid rgba(255, 197, 92, 0.5);
  border-radius: 6px;
  padding: 4px 10px;
  color: var(--gold);
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
</style>
