<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AccountRestrictedBanner from './components/AccountRestrictedBanner.vue';
import ConnectionBanner from './components/hud/ConnectionBanner.vue';
import DemoModeBadge from './components/DemoModeBadge.vue';
import ProfileModal from './components/profile/ProfileModal.vue';
import LeaderboardModal from './components/leaderboard/LeaderboardModal.vue';
import GuildModal from './components/guild/GuildModal.vue';
import ReportsModal from './components/reports/ReportsModal.vue';
import SharedReportModal from './components/messages/SharedReportModal.vue';
import MessagesModal from './components/messages/MessagesModal.vue';
import SettingsModal from './components/settings/SettingsModal.vue';
import { useActivityHeartbeat } from './composables/useActivityHeartbeat';
import { openWindow } from './lib/modalRoute';

// Mounted once, app-wide: it no-ops of its own accord (via authStore.isAuthenticated)
// for anonymous visitors, so it's safe to run on every view rather than only
// some authenticated-only shell — this app has no such shell separate from
// App.vue itself.
useActivityHeartbeat();

const route = useRoute();

// The modal windows (reports, one report, profiles, leaderboards, guild, settings) are a query key on the page they sit over
// (`/settlement?reports#q=..`, see lib/modalRoute.ts and each modal component): the one <router-view> below always renders the
// real route, and the window is drawn on top of it. It must stay a *single* stable <router-view> element: MapView.vue hosts a
// persistent Pixi renderer, so a window opening or closing must not remount the page. See App.test.ts for the regression this
// guards.
const ModalComponent = computed(() => {
  switch (openWindow(route.query)?.kind) {
    case 'profile':
      return ProfileModal;
    case 'leaderboards':
      return LeaderboardModal;
    case 'guild':
      return GuildModal;
    case 'report':
    case 'reports':
      return ReportsModal;
    case 'messages':
      return MessagesModal;
    case 'sharedReport':
      return SharedReportModal;
    case 'settings':
      return SettingsModal;
    default:
      return null;
  }
});
</script>

<template>
  <AccountRestrictedBanner />
  <ConnectionBanner />
  <DemoModeBadge />
  <router-view />
  <component :is="ModalComponent" v-if="ModalComponent" />
</template>
