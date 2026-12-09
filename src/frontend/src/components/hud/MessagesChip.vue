<script setup lang="ts">
// Phone: the 40px chip that opens the Messages window: a speech bubble with the unread count. It sits in the left column
// under the Reports chip (BuildingHudLayer stacks it there through its phone-corner slot) and steps aside, like all HUD,
// while a phone layer is open. Signed-in players only (MapView.vue decides).
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { MessageSchema } from '../../i18n/schema';
import { useHiddenUnderPhoneLayer, vPhoneHidden } from '../../composables/usePhoneLayer';
import { SPEECH_BUBBLE_PATH } from '../../lib/hud/iconPaths';
import { messagesLocation } from '../../lib/modalRoute';
import { useMessagesStore } from '../../stores/messages';
import HudIconButton from './HudIconButton.vue';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const router = useRouter();
const messages = useMessagesStore();
const hidden = useHiddenUnderPhoneLayer();

const label = computed(() =>
  messages.unreadCount > 0 ? t('hud.panelColumn.withCount', { panel: t('messages.title'), count: messages.unreadCount }) : t('messages.title'),
);
</script>

<template>
  <HudIconButton
    v-phone-hidden="hidden"
    class="messages-chip"
    data-testid="messages-chip"
    :pressed="false"
    :aria-label="label"
    @click="router.push(messagesLocation(router))"
  >
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <path :d="SPEECH_BUBBLE_PATH" />
    </svg>
    <span v-if="messages.unreadCount > 0" class="hud-count-badge" data-testid="messages-chip-badge" aria-hidden="true">{{ messages.unreadCount }}</span>
  </HudIconButton>
</template>

<style scoped>
/* The count badge is absolutely placed: the chip is its corner reference, wherever the chip is slotted in. */
.messages-chip {
  position: relative;
}
</style>
