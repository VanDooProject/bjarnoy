<script setup lang="ts">
// Desktop settlement view: the Reports panel in the dock (lib/hud/hudPanelDock.ts). The newest few reports as shared rows
// (components/reports/ReportInboxRow.vue), unread ones marked; a row opens that report in the Reports window, which marks it
// read, and the expand button in the header opens the whole list.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { MessageSchema } from '../../i18n/schema';
import { useInboxRowView } from '../../composables/useInboxRows';
import { reportsLocation } from '../../lib/modalRoute';
import { REPORTS_PANEL_ROWS, type InboxItem } from '../../lib/units/inbox';
import { useReportsStore } from '../../stores/reports';
import ShareToPicker from '../messages/ShareToPicker.vue';
import ReportInboxRow from '../reports/ReportInboxRow.vue';
import HudPanelExpandButton from './HudPanelExpandButton.vue';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const router = useRouter();
const reports = useReportsStore();
const rowView = useInboxRowView();

// The report whose share button was pressed: the "Share to" dialog (components/messages/ShareToPicker.vue) is open for it.
const sharing = ref<InboxItem | null>(null);
const rows = computed(() => reports.inboxItems.slice(0, REPORTS_PANEL_ROWS).map(rowView));
</script>

<template>
  <section class="status-card reports-panel" data-testid="reports-panel">
    <div class="status-card-header" data-dock-handle>
      <span class="status-card-title">{{ t('reports.title') }}</span>
      <span class="status-card-trail">
        <span v-if="reports.unreadCount > 0" class="status-card-count unread-count">{{ t('reports.panel.unread', { count: reports.unreadCount }) }}</span>
        <HudPanelExpandButton :label="t('reports.panel.open')" data-testid="reports-panel-expand" @click="router.push(reportsLocation(router))" />
      </span>
    </div>
    <div class="rows">
      <ReportInboxRow v-for="row in rows" :key="row.key" :row="row" :tile="34" short shareable @open="router.push(reportsLocation(router, row.id))" @share="sharing = row.item" />
    </div>
    <ShareToPicker v-if="sharing" :items="[sharing]" @close="sharing = null" />
  </section>
</template>

<style scoped>
.status-card {
  width: 280px;
  padding: 12px 14px 14px;
}
.unread-count {
  color: var(--gold);
}
.rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  overflow-y: auto;
}
</style>
