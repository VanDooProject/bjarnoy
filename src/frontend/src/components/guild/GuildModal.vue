<script setup lang="ts">
// The guild view as a modal over the current page (`?guild`) —
// see lib/modalRoute.ts and App.vue. RouteModal.vue owns the dialog chrome (backdrop, close/back
// button, desktop/mobile layout); GuildView.vue keeps all of its own data
// loading and directory/detail logic untouched.
import { useI18n } from 'vue-i18n';
import RouteModal from '../modal/RouteModal.vue';
import GuildView from '../../views/GuildView.vue';
import type { MessageSchema } from '../../i18n/schema';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <RouteModal :title="t('guild.title')">
    <GuildView />
  </RouteModal>
</template>
