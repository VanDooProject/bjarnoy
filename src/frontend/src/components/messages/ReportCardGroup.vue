<script setup lang="ts">
// Several reports shared in one message: one collapsed row (stacked kind icons, "3 reports", "2 victories, 1 defeat · today"),
// its chevron expands the rich cards in place. A single report is a ReportCard on its own, see MessageBubble.vue.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ReportAttachmentSummary } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import { localDay, useToday } from '../../composables/useToday';
import { reportGroupCounts, reportGroupDays, reportGroupKinds } from '../../lib/messages/reportCards';
import ReportKindIcon from '../battle/ReportKindIcon.vue';
import ReportCard from './ReportCard.vue';

const props = defineProps<{ summaries: ReportAttachmentSummary[]; conversationId?: string; preview?: boolean }>();

const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const expanded = ref(false);

const kinds = computed(() => reportGroupKinds(props.summaries));
const counts = computed(() => {
  const { victories, defeats } = reportGroupCounts(props.summaries);
  const parts = [];
  if (victories) parts.push(t('messages.reportGroup.victories', { count: victories }));
  if (defeats) parts.push(t('messages.reportGroup.defeats', { count: defeats }));
  return parts.join(', ');
});
// "today" for reports of today, else the day, or first – last day when they span several. The day is a date, not a time.
const today = useToday();
const when = computed(() => {
  const days = reportGroupDays(props.summaries.map((s) => s.occurredAt), today.value, localDay);
  const date = (day: string) => d(new Date(`${day}T12:00:00`), 'short');
  switch (days.kind) {
    case 'today':
      return t('messages.reportGroup.today');
    case 'day':
      return date(days.day);
    case 'range':
      return `${date(days.first)} – ${date(days.last)}`;
    default:
      return '';
  }
});
const line = computed(() => [counts.value, when.value].filter(Boolean).join(' · '));
</script>

<template>
  <div class="report-group" data-testid="report-group">
    <button type="button" class="head" :aria-expanded="expanded" data-testid="report-group-toggle" @click="expanded = !expanded">
      <span class="stack" aria-hidden="true">
        <span v-for="kind in kinds" :key="kind" class="tile"><ReportKindIcon :kind="kind" :size="16" /></span>
      </span>
      <span class="titles">
        <span class="title">{{ t('messages.reportGroup.title', { count: summaries.length }) }}</span>
        <span v-if="line" class="sub">{{ line }}</span>
      </span>
      <svg class="chevron" :class="{ open: expanded }" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="m6 9 6 6 6-6" />
      </svg>
      <span class="visually-hidden">{{ expanded ? t('messages.reportGroup.collapse') : t('messages.reportGroup.expand') }}</span>
    </button>
    <div v-if="expanded" class="cards" data-testid="report-group-cards">
      <ReportCard v-for="summary in summaries" :key="summary.attachmentId" :summary="summary" :conversation-id="conversationId" :preview="preview" />
    </div>
  </div>
</template>

<style scoped>
.report-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.18);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.stack {
  display: flex;
  flex: none;
}
.tile {
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: -8px;
  background: var(--panel-bg);
  border: 1.5px solid var(--panel-border);
  border-radius: 4px;
  color: var(--muted);
}
.titles {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
  margin-left: 8px;
}
.title {
  font-size: 13px;
  font-weight: 700;
}
.sub {
  color: var(--muted);
  font-size: 12px;
}
.chevron {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.chevron.open {
  transform: rotate(180deg);
}
.cards {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
