<script setup lang="ts">
// A report shared in a chat as a window over the current page (`?sharedReport=<conversationId>~<attachmentId>`, see
// lib/modalRoute.ts and App.vue): the whole report from the sharer's side, drawn by the same ReportDetail.vue the Reports window
// uses. It is not the viewer's report and may be from another world, so nothing here reads the reports store.
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { SharedReportResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import { parseSharedReportKey } from '../../lib/messages/reportCards';
import { openWindow } from '../../lib/modalRoute';
import { inboxTimestamp, type InboxItem } from '../../lib/units/inbox';
import RouteModal from '../modal/RouteModal.vue';
import ReportDetail from '../reports/ReportDetail.vue';

const route = useRoute();
const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const shared = ref<SharedReportResponse | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

const key = computed(() => {
  const window = openWindow(route.query);
  return window?.kind === 'sharedReport' ? parseSharedReportKey(window.key) : null;
});

watch(
  key,
  async (ids) => {
    shared.value = null;
    error.value = null;
    if (!ids) {
      loading.value = false;
      error.value = t('messages.sharedReport.notFound');
      return;
    }
    loading.value = true;
    try {
      shared.value = await api.getConversationAttachment(ids.conversationId, ids.attachmentId);
    } catch (err) {
      error.value = err instanceof ApiError && err.status === 404 ? t('messages.sharedReport.notFound') : t('messages.sharedReport.loadError');
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);

// The server answers with the kind's own response, which is exactly an inbox item.
const item = computed(() => (shared.value ? ({ kind: shared.value.kind, report: shared.value.report } as InboxItem) : null));
const when = computed(() => (item.value ? d(new Date(inboxTimestamp(item.value)), 'long') : ''));
</script>

<template>
  <RouteModal :title="t('messages.sharedReport.title')" testid="shared-report-modal">
    <div class="shared-report">
      <h1>{{ t('messages.sharedReport.title') }}</h1>
      <p v-if="loading" class="note">{{ t('common.states.loading') }}</p>
      <p v-else-if="error" class="note error" data-testid="shared-report-error">{{ error }}</p>
      <ReportDetail v-else-if="item" :item="item" :when="when" data-testid="shared-report-detail" />
    </div>
  </RouteModal>
</template>

<style scoped>
.shared-report {
  padding: 20px 24px 28px;
  color: var(--text);
}
.note {
  color: var(--muted);
}
.error {
  color: var(--rival);
}
</style>
