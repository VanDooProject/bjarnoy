<script setup lang="ts">
// The per-device settings (HUD, ring size, graphics) as one block. They live
// on this device, not on an account, so SettingsModal.vue shows them to
// anonymous players too; the linked accounts below them belong to the account, so only a logged-in player gets them.
import HudPreferences from './HudPreferences.vue';
import RingSizePreferences from './RingSizePreferences.vue';
import AnimationPreferences from './AnimationPreferences.vue';
import LinkedAccountsSettings from './LinkedAccountsSettings.vue';
import TwoFactorSettings from './TwoFactorSettings.vue';
import { useAuthStore } from '../../stores/auth';

const auth = useAuthStore();
</script>

<template>
  <div class="settings-tab" data-testid="device-settings">
    <HudPreferences />
    <RingSizePreferences />
    <AnimationPreferences />
    <LinkedAccountsSettings v-if="auth.isAuthenticated" />
    <TwoFactorSettings v-if="auth.isAuthenticated" />
  </div>
</template>

<style scoped>
.settings-tab {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
</style>
