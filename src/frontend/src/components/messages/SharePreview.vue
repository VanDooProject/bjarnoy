<script setup lang="ts">
// What several shared reports will look like in the chat: one collapsed group (stacked kind icons, "3 reports", "2 victories,
// 1 defeat"), its chevron lists the reports in place. The same head as ReportCardGroup.vue draws once the message is sent.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { InboxRowView } from '../../composables/useInboxRows';
import type { MessageSchema } from '../../i18n/schema';
import { reportGroupKinds } from '../../lib/messages/reportCards';
import ReportInboxRow from '../reports/ReportInboxRow.vue';
import ReportKindIcon from '../battle/ReportKindIcon.vue';

const props = defineProps<{ rows: InboxRowView[] }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const expanded = ref(false);

const kinds = computed(() => reportGroupKinds(props.rows));
const line = computed(() => {
  const victories = props.rows.filter((r) => r.tone === 'win').length;
  const defeats = props.rows.filter((r) => r.tone === 'loss').length;
  const parts = [];
  if (victories) parts.push(t('messages.reportGroup.victories', { count: victories }));
  if (defeats) parts.push(t('messages.reportGroup.defeats', { count: defeats }));
  return parts.join(', ');
});
</script>

<template>
  <div class="share-preview" data-testid="share-preview">
    <button type="button" class="head" :aria-expanded="expanded" data-testid="share-preview-toggle" @click="expanded = !expanded">
      <span class="stack" aria-hidden="true">
        <span v-for="kind in kinds" :key="kind" class="tile"><ReportKindIcon :kind="kind" :size="16" /></span>
      </span>
      <span class="titles">
        <span class="title">{{ t('messages.reportGroup.title', { count: rows.length }) }}</span>
        <span v-if="line" class="sub">{{ line }}</span>
      </span>
      <svg class="chevron" :class="{ open: expanded }" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6" /></svg>
    </button>
    <div v-if="expanded" class="rows">
      <ReportInboxRow v-for="row in rows" :key="row.key" :row="row" :tile="34" short @open="() => {}" />
    </div>
  </div>
</template>

<style scoped>
.share-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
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
  flex: 1 1 auto;
  min-width: 0;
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
.rows {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
}
</style>
