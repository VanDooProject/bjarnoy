<script setup lang="ts">
// A report shared in a chat, in the Reports window (`?sharedReport=<conversationId>~<attachmentId>`, see lib/modalRoute.ts and
// App.vue): the whole report from the sharer's side, drawn by the same ReportDetail.vue the Reports list expands its rows into.
// It is not the viewer's report and may be from another world, so nothing here reads the reports store. Closing returns to the
// chat the report was opened from (its id is in the route), not to the page underneath.
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { SharedReportResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import { parseSharedReportKey } from '../../lib/messages/reportCards';
import { leaveWindowTo, messagesLocation, openWindow } from '../../lib/modalRoute';
import { inboxTimestamp, type InboxItem } from '../../lib/units/inbox';
import { useAuthStore } from '../../stores/auth';
import { useWorldStore } from '../../stores/world';
import RouteModal from '../modal/RouteModal.vue';
import ReportDetail from '../reports/ReportDetail.vue';

const route = useRoute();
const router = useRouter();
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
// Back to the conversation the report was opened from: one step back in history when that is where the player came from.
function backToChat() {
  leaveWindowTo(router, messagesLocation(router, key.value?.conversationId));
}

const item = computed(() => (shared.value ? ({ kind: shared.value.kind, report: shared.value.report } as InboxItem) : null));
// A report from another world has coordinates that mean nothing on this world's map: they are shown as text, not as links.
const world = useWorldStore();
const auth = useAuthStore();
// Someone else's report reads with the sharer's name where it says "you"; the sharer themself still sees "you".
const sharerName = computed(() => (shared.value && shared.value.sharerUserId !== auth.user?.id && shared.value.sharerName ? shared.value.sharerName : null));
const otherWorld = computed(() => shared.value !== null && !!world.worldId && shared.value.worldId !== world.worldId);
const when = computed(() => (item.value ? d(new Date(inboxTimestamp(item.value)), 'long') : ''));
</script>

<template>
  <RouteModal :title="t('reports.title')" :on-close="backToChat" testid="shared-report-modal">
    <div class="shared-report">
      <h1>{{ t('reports.title') }}</h1>
      <p class="from" data-testid="shared-report-from">{{ t('messages.sharedReport.title') }}</p>
      <p v-if="loading" class="note">{{ t('common.states.loading') }}</p>
      <p v-else-if="error" class="note error" data-testid="shared-report-error">{{ error }}</p>
      <ReportDetail v-else-if="item" :item="item" :when="when" :plain-locations="otherWorld" :sharer-name="sharerName" data-testid="shared-report-detail" />
    </div>
  </RouteModal>
</template>

<style scoped>
.shared-report {
  padding: 20px 24px 28px;
  color: var(--text);
}
.note,
.from {
  color: var(--muted);
}
.error {
  color: var(--rival);
}
</style>
