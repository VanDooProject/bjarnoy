<script setup lang="ts">
// Content for the mobile-only pull-down drawer (see TopBar.vue's `drawer`
// slot / composables/useHudDrawer.ts): the nav links HudNav shows on desktop
// but has no room for on mobile. The entries themselves (list, visibility,
// targets, unread badge) come from composables/useHudNavEntries.ts, the same
// source HudNav.vue renders from.
//
// The resource list used to live here too, duplicating ResourceBar's own
// pills still visible in the collapsed bar above — wasted space for the
// same numbers twice. ResourceBar.vue's pills expand in place instead once
// the drawer opens (see its `isExpanded`), so this only needs the links.
//
// Mobile HUD bar rework, phase 2: an account section, mirroring HudNav.vue's
// own account-menu/ReturningPlayerMenu logic rather than importing either
// (same "second, mobile-only surface" reasoning as the nav links above).
// Logged in, Profile/Log out land here unconditionally — the avatar leaves
// every phone bar, not just this one (HudNav.vue's own comment). Anonymous,
// there are no account entries here: ReturningPlayerMenu's own trigger is on
// screen on every phone bar (inline, or as a floating chip on the in-game bar
// — see HudNav.vue) and carries "Name your jarl" / "Log in" / the world list,
// so listing them here too would be the same actions twice. Only the
// account-creation nudge lands here on a `hasResourceBar` bar, where it has
// no room to float.
import { computed, onBeforeUnmount, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '../../stores/auth';
import { usePlayerStore } from '../../stores/player';
import { useAccountWorldView } from '../../composables/useAccountWorldView';
import { useLogout } from '../../composables/useLogout';
import { useHudNavEntries, type HudNavEntry } from '../../composables/useHudNavEntries';
import { isHudDrawerOpen } from '../../composables/hudDrawerOpenState';
import { isHudDrawerPending } from '../../composables/hudDrawerPendingState';
import { profileLocation, settingsLocation } from '../../lib/modalRoute';
import type { MessageSchema } from '../../i18n/schema';
import LocaleSwitcher from '../LocaleSwitcher.vue';
import ProfileNudge from '../onboarding/ProfileNudge.vue';
import AccountWorldPanel from './AccountWorldPanel.vue';
import HudMenuIcon from './HudMenuIcon.vue';
import HudNavLink from './HudNavLink.vue';

const props = withDefaults(defineProps<{ hasResourceBar?: boolean }>(), { hasResourceBar: false });
const emit = defineEmits<{ close: [] }>();

const router = useRouter();
const auth = useAuthStore();
const player = usePlayerStore();
const { logout } = useLogout();
const { entries } = useHudNavEntries();
const { view: accountView } = useAccountWorldView();
// The account section starts on its main rows each time the drawer opens.
watch(isHudDrawerOpen, (open) => {
  if (!open) accountView.value = 'main';
});
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

function onEntryClick(entry: HudNavEntry) {
  entry.go();
  emit('close');
}

const profileHref = computed(() => router.resolve(profileLocation(router)).href);
function goToProfile() {
  router.push(profileLocation(router));
  emit('close');
}
const settingsHref = computed(() => router.resolve(settingsLocation(router)).href);
function goToSettings() {
  router.push(settingsLocation(router));
  emit('close');
}
async function onLogoutClick() {
  emit('close');
  await logout();
}

// Same gate as HudNav.vue's own `showProfileNudge` — duplicated rather than
// imported for the same "second, mobile-only surface" reason as everything
// else in this file (see its own top-of-file comment).
const unclaimedRealm = computed(
  () =>
    props.hasResourceBar &&
    player.hasFoundedSettlement &&
    player.onboardingComplete &&
    !auth.isAuthenticated &&
    !player.nickname,
);
const showProfileNudge = computed(() => unclaimedRealm.value && !player.profileNudgeDismissed);
// hudDrawerPendingState.ts: TopBar.vue's own grip handle reads this to show
// an attention dot once the nudge has nowhere else left to be seen (only
// true on a `hasResourceBar` bar — see `showProfileNudge` above, which is
// already gated on that).
watch(showProfileNudge, (pending) => { isHudDrawerPending.value = pending; }, { immediate: true });
onBeforeUnmount(() => { isHudDrawerPending.value = false; });
</script>

<template>
  <nav class="drawer-links">
    <HudNavLink
      v-for="entry in entries"
      :key="entry.id"
      :href="entry.href"
      class="link"
      :class="{ active: entry.active }"
      @navigate="onEntryClick(entry)"
    >
      {{ t(entry.labelKey) }}
    </HudNavLink>
    <!-- The language switcher's only home at phone width — see
         LocaleSwitcher.vue's own comment on why no bar carries it there. -->
    <div class="drawer-locale">
      <LocaleSwitcher in-drawer />
    </div>
    <!-- Account section: Profile/Log out land here unconditionally (the
         avatar leaves every phone bar). Anonymous, only the account-creation
         nudge lands here, on a `hasResourceBar` bar — "Name your jarl",
         "Log in" and the world list are on the floating chip instead (see
         this file's own top-of-file comment). -->
    <div class="drawer-account">
      <AccountWorldPanel v-if="auth.isAuthenticated" v-model:view="accountView">
        <div class="hud-menu-divider" role="separator" />
        <HudNavLink :href="profileHref" class="hud-menu-row" data-testid="drawer-account-profile" @navigate="goToProfile">
          <HudMenuIcon name="profile" />
          <span class="hud-menu-row__label">{{ t('hud.accountMenu.profile') }}</span>
        </HudNavLink>
        <HudNavLink :href="settingsHref" class="hud-menu-row" data-testid="drawer-account-settings" @navigate="goToSettings">
          <HudMenuIcon name="settings" />
          <span class="hud-menu-row__label">{{ t('hud.accountMenu.settings') }}</span>
        </HudNavLink>
        <div class="hud-menu-divider" role="separator" />
        <button type="button" class="hud-menu-row" data-testid="drawer-account-logout" @click="onLogoutClick">
          <HudMenuIcon name="logout" />
          <span class="hud-menu-row__label">{{ t('hud.accountMenu.logout') }}</span>
        </button>
      </AccountWorldPanel>
      <ProfileNudge v-else-if="showProfileNudge" in-drawer />
    </div>
  </nav>
</template>

<style scoped>
.drawer-links {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.link {
  display: flex;
  align-items: center;
  gap: 8px;
  background: transparent;
  border: none;
  text-decoration: none;
  color: var(--muted);
  padding: 10px 4px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  font-family: inherit;
  -webkit-tap-highlight-color: transparent;
}
.drawer-locale {
  padding: 10px 4px 4px;
  border-top: 1px solid var(--panel-border);
  margin-top: 4px;
}
.drawer-account {
  display: flex;
  flex-direction: column;
  padding: 10px 4px 4px;
  border-top: 1px solid var(--panel-border);
  margin-top: 4px;
}
.drawer-account:empty {
  display: none;
}
.link.active {
  color: var(--gold);
}
.drawer-account :deep(.hud-menu-row) {
  font-size: 14px;
  padding: 10px 4px;
  color: var(--muted);
}
.drawer-account :deep(.hud-menu-row:hover) {
  color: var(--gold);
}
.drawer-account :deep(.head) {
  padding-left: 4px;
  padding-right: 4px;
}
</style>
