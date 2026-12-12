<script setup lang="ts">
// Issue #16 "header": "nav links WORLD MAP / REPORTS / ALLIANCE, and a
// round avatar badge" — Guild now links to GuildView (the guild
// system) and Reports to ReportsView (issue #41's moderation-report inbox),
// both real features now. The avatar carries the player's nickname initials
// (or the game's own initials as a fallback), replacing the plain nickname
// pill TopBar used to show.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useAuthStore } from '../../stores/auth';
import { usePlayerStore } from '../../stores/player';
import { useMessagesStore } from '../../stores/messages';
import { useReportsStore } from '../../stores/reports';
import { useWorldStore } from '../../stores/world';
import { useHudNavEntries, type HudNavEntry, type HudNavEntryId } from '../../composables/useHudNavEntries';
import { useAccountIdentity } from '../../composables/useAccountIdentity';
import { useAccountWorldView } from '../../composables/useAccountWorldView';
import { useLogout } from '../../composables/useLogout';
import { isHudDrawerOpen } from '../../composables/hudDrawerOpenState';
import { useIsMobile } from '../../composables/useIsMobile';
import { barMenuHorizontal, useAnchoredMenu } from '../../composables/useAnchoredMenu';
import { vPhoneHidden } from '../../composables/usePhoneLayer';
import { fadeChip } from '../../lib/hud/chipMotion';
import { profileLocation, settingsLocation } from '../../lib/modalRoute';
import { DEMO_MODE } from '../../config';
import AccountWorldPanel from './AccountWorldPanel.vue';
import HudMenuIcon from './HudMenuIcon.vue';
import HudMenuLocaleRow from './HudMenuLocaleRow.vue';
import ProfileNudge from '../onboarding/ProfileNudge.vue';
import ReturningPlayerMenu from './ReturningPlayerMenu.vue';
import HudNavLink from './HudNavLink.vue';
import type { MenuIconName } from '../../lib/hud/iconPaths';
import type { MessageSchema } from '../../i18n/schema';

// Finding #8: the hide-links-on-mobile rule below only makes sense where a
// caller actually gives the player another way to reach them — the mobile
// pull-down drawer (TopBar.vue's `#drawer` slot, MobileHudDrawer.vue).
// Every current caller of HudNav now provides one (see those views' own
// `<template #drawer>`), so this defaults to true; it exists as an explicit
// opt-out rather than an unconditional media query so a future HudNav usage
// with no drawer doesn't silently lose its links on a phone with nothing
// left to reach them from.
//
// Mobile HUD bar rework, phase 2 (owner clarification): the logged-in
// avatar/account-menu leaves the phone bar on every page — Profile/Log out
// move into MobileHudDrawer's own account section instead, unconditionally.
// The anonymous ReturningPlayerMenu trigger is different: on a bar that also
// carries ResourceBar (in-game MapView) there genuinely isn't room for both,
// so it floats as a chip below the bar (see the `.hud-nav--with-resources`
// phone rule) and its nudge moves into the drawer — everywhere else (docs/tech-tree/
// showcase, the post-founding landing header) it stays inline, just shrunk
// to a single compact line (see ReturningPlayerMenu.vue's own mobile rules)
// so the bar's title still gets room. `hasResourceBar` is a static per-page
// fact the caller already knows (only MapView passes a sibling
// `<ResourceBar>` into this same bar), not something HudNav can infer on its
// own.
//
// The anonymous trigger stays on screen on a phone after the nudge is
// dismissed with "Later" (owner request), so "Name your jarl" is always one
// tap away for a founded player who hasn't registered. On the in-game bar the
// trigger used to move into the drawer; it now floats instead as a chip in the
// slot right under the Trade toggle (the bar itself has no room). It is this
// same ReturningPlayerMenu with the same rule as everywhere else (shown while
// anonymous, gone once registered), only positioned differently. The nudge
// itself stays in the drawer there (MobileHudDrawer.vue).
//
// `floating`: this nav sits in TopBar's `floating` bar (the founded landing):
// on a phone its trigger is a chip over the bare map too.
const props = withDefaults(defineProps<{ hasDrawer?: boolean; hasResourceBar?: boolean; floating?: boolean }>(), {
  hasDrawer: true,
  hasResourceBar: false,
  floating: false,
});

const router = useRouter();
const auth = useAuthStore();
const player = usePlayerStore();
const reports = useReportsStore();
const messages = useMessagesStore();
const world = useWorldStore();
const { logout } = useLogout();
const { primary, secondary } = useHudNavEntries();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

// Issue #40 phase 3: the unread counts of the Reports and Messages icons (panel column, phone chips). HudNav is mounted for
// as long as TopBar is (settlement/world map views), so its own mount/unmount is a reasonable lifetime for both polls — see
// stores/reports.ts's own comment on why this isn't folded into stores/world.ts's poll loop. The one place that starts them.
function syncPolling() {
  if (!DEMO_MODE && world.worldId) {
    reports.startPolling(world.worldId, player.id);
  } else {
    reports.stopPolling();
  }
  // Messages need an account, not a world.
  if (!DEMO_MODE && auth.isAuthenticated) {
    messages.startPolling();
  } else {
    messages.reset();
  }
}
onMounted(syncPolling);
onUnmounted(() => {
  reports.stopPolling();
  messages.stopPolling();
});
watch(() => [world.worldId, auth.isAuthenticated], syncPolling);

const { initials } = useAccountIdentity();

// Design handoff "2a" frame 5: the profile-mark nudge that replaces the old
// forced end-of-flow nickname modal — shown once onboarding is actually
// done (player.onboardingComplete, set the moment guidance.complete fires
// in LandingView.vue, not just while the completion banner happens to be on
// screen), for as long as the player stays anonymous and hasn't dismissed
// it. HudNav is mounted on both the landing page and the settlement view,
// so this follows the player there too until they act on it.
// A founded, onboarded realm with no jarl (account) behind it yet — the
// nudge below shows for exactly these players until dismissed, and
// ReturningPlayerMenu relabels its trigger to "Name your jarl" for them for
// good (including after "Later"), so registering stays one click away.
const unclaimedRealm = computed(
  () =>
    player.hasFoundedSettlement &&
    player.onboardingComplete &&
    !auth.isAuthenticated &&
    !player.nickname,
);
const showProfileNudge = computed(() => unclaimedRealm.value && !player.profileNudgeDismissed);
// The in-game phone chip sits where the HUD drawer also draws — it steps
// aside while that is open. Phone only: on desktop the
// trigger is inline in the bar and nothing covers it.
const isMobile = useIsMobile();
const chipStepsAside = computed(() => props.hasResourceBar && isMobile.value && isHudDrawerOpen.value);
// Shown while anonymous (gone once registered), except while stepping aside.
// Every enter has a leave: the chip fades out/in (lib/hud/chipMotion.ts,
// through the HUD motion gate) rather than popping — on registration too.
const showReturningPlayerMenu = computed(() => !auth.isAuthenticated && !chipStepsAside.value);
function onChipEnter(el: Element, done: () => void) {
  void fadeChip(el, 'in').then(done, done);
}
function onChipLeave(el: Element, done: () => void) {
  void fadeChip(el, 'out').then(done, done);
}

// Player logout/login gate: the authenticated avatar is now a small account
// dropdown (Profile / Log out) rather than a direct link to /profile,
// mirroring ReturningPlayerMenu's own trigger/panel open-close pattern
// (click to open, closes on outside click or Escape) since this is the same
// kind of small anchored panel.
const accountMenuRoot = ref<HTMLDivElement | null>(null);
const accountTrigger = ref<HTMLButtonElement | null>(null);
const accountPanel = ref<HTMLElement | null>(null);
// The panel is 272px wide on the main rows and 340px on the world list; it starts on the main rows each time it opens.
const { view: accountView } = useAccountWorldView();
// The panel is teleported (the bar hides under a phone layer, see usePhoneLayer) and hangs from the avatar.
const {
  open: accountMenuOpen,
  layer: accountLayer,
  style: accountPanelStyle,
  side: accountSide,
  isMobile: accountIsMobile,
  place: placeAccountMenu,
  toggle: toggleAccountMenu,
  close: closeAccountMenu,
} = useAnchoredMenu({
  trigger: accountTrigger,
  root: accountMenuRoot,
  panel: accountPanel,
  gap: 10,
  horizontal: (anchor, trigger, isMobile) => barMenuHorizontal(accountView.value === 'worlds' ? 340 : 272)(anchor, trigger, isMobile),
});
watch(accountMenuOpen, (open) => {
  if (!open) accountView.value = 'main';
});
watch(accountView, async () => {
  await nextTick();
  placeAccountMenu();
});
const ENTRY_ICONS: Partial<Record<HudNavEntryId, MenuIconName>> = { leaderboards: 'trophy', guild: 'guild', docs: 'docs' };
const entryIcon = (entry: HudNavEntry): MenuIconName | undefined => ENTRY_ICONS[entry.id];
function onMenuEntryClick(entry: HudNavEntry, close: () => void) {
  close();
  entry.go();
}
const profileHref = computed(() => router.resolve(profileLocation(router)).href);
function goToProfile() {
  closeAccountMenu();
  router.push(profileLocation(router));
}
const settingsHref = computed(() => router.resolve(settingsLocation(router)).href);
function goToSettings() {
  closeAccountMenu();
  router.push(settingsLocation(router));
}
async function onLogoutClick() {
  closeAccountMenu();
  await logout();
}
</script>

<template>
  <nav
    class="hud-nav"
    :class="{
      'hud-nav--no-drawer': !hasDrawer,
      'hud-nav--with-resources': hasResourceBar,
    }"
  >
    <HudNavLink
      v-for="entry in primary"
      :key="entry.id"
      :href="entry.href"
      class="link"
      :class="{ active: entry.active }"
      @navigate="entry.go()"
    >
      {{ t(entry.labelKey) }}
    </HudNavLink>
    <!-- Logged in, the avatar opens a small account dropdown — Profile
         (issue #42) or Log out (player logout/login gate: `useLogout`
         clears the local identity and drops back to a full page reload).
         Anonymous, ReturningPlayerMenu offers logging in or joining another
         world instead — registration (issue #108) is still reachable from
         there via the account-creation nudge (ProfileNudge, in its `nudge`
         slot) once onboarding is done. -->
    <div v-if="auth.isAuthenticated" ref="accountMenuRoot" class="account-menu">
      <button
        ref="accountTrigger"
        type="button"
        class="avatar avatar-button"
        aria-haspopup="menu"
        :aria-expanded="accountMenuOpen"
        :title="t('hud.nav.profileTitle')"
        data-testid="account-menu-trigger"
        @click="toggleAccountMenu"
      >
        {{ initials }}
      </button>
      <Teleport to="body">
      <div
        v-if="accountMenuOpen"
        ref="accountPanel"
        v-phone-hidden="accountLayer.hidden.value"
        class="panel menu account-panel"
        role="menu"
        data-testid="account-menu"
        :style="accountPanelStyle"
      >
        <div v-if="accountSide === 'below' && !accountIsMobile" class="notch" />
        <AccountWorldPanel v-model:view="accountView" @close="closeAccountMenu">
          <div v-if="secondary.length" class="menu-entries">
            <div class="hud-menu-divider" role="separator" />
            <HudNavLink
              v-for="entry in secondary"
              :key="entry.id"
              :href="entry.href"
              role="menuitem"
              class="hud-menu-row"
              :class="{ active: entry.active }"
              :data-testid="`menu-entry-${entry.id}`"
              @navigate="onMenuEntryClick(entry, closeAccountMenu)"
            >
              <HudMenuIcon v-if="entryIcon(entry)" :name="entryIcon(entry)!" />
              <span class="hud-menu-row__label">{{ t(entry.labelKey) }}</span>
            </HudNavLink>
          </div>
          <div class="hud-menu-divider" role="separator" />
          <HudMenuLocaleRow with-icon />
          <HudNavLink :href="profileHref" role="menuitem" class="hud-menu-row" data-testid="account-menu-profile" @navigate="goToProfile">
            <HudMenuIcon name="profile" />
            <span class="hud-menu-row__label">{{ t('hud.accountMenu.profile') }}</span>
          </HudNavLink>
          <HudNavLink :href="settingsHref" role="menuitem" class="hud-menu-row" data-testid="account-menu-settings" @navigate="goToSettings">
            <HudMenuIcon name="settings" />
            <span class="hud-menu-row__label">{{ t('hud.accountMenu.settings') }}</span>
          </HudNavLink>
          <div class="hud-menu-divider" role="separator" />
          <button type="button" role="menuitem" class="hud-menu-row" data-testid="account-menu-logout" @click="onLogoutClick">
            <HudMenuIcon name="logout" />
            <span class="hud-menu-row__label">{{ t('hud.accountMenu.logout') }}</span>
          </button>
        </AccountWorldPanel>
      </div>
      </Teleport>
    </div>
    <Transition :css="false" @enter="onChipEnter" @leave="onChipLeave">
      <ReturningPlayerMenu
        v-if="showReturningPlayerMenu"
        :nudging="showProfileNudge"
        :unclaimed-realm="unclaimedRealm"
        :chip="floating || hasResourceBar"
      >
        <template #entries="{ close }">
          <div v-if="secondary.length" class="menu-entries">
            <div class="hud-menu-divider" role="separator" />
            <HudNavLink
              v-for="entry in secondary"
              :key="entry.id"
              :href="entry.href"
              role="menuitem"
              class="hud-menu-row"
              :class="{ active: entry.active }"
              :data-testid="`menu-entry-${entry.id}`"
              @navigate="onMenuEntryClick(entry, close)"
            >
              <span class="hud-menu-row__label">{{ t(entry.labelKey) }}</span>
            </HudNavLink>
          </div>
        </template>
        <template #nudge>
          <ProfileNudge v-if="showProfileNudge" />
        </template>
      </ReturningPlayerMenu>
    </Transition>
  </nav>
</template>

<style scoped>
.hud-nav {
  display: flex;
  align-items: center;
  gap: 18px;
  flex: none;
  padding-left: 22px;
  border-left: 1px solid var(--panel-border);
}
.link {
  background: transparent;
  border: none;
  text-decoration: none;
  color: var(--muted);
  padding: 0;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  font-family: inherit;
}
.link:hover {
  color: var(--text);
}
.link.active {
  color: var(--gold);
}
.link.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
/* Mobile HUD bar rework: these same destinations are duplicated into the
   pull-down drawer (components/hud/MobileHudDrawer.vue), which is the only
   thing that fits in the compact bar's own width — the inline links here
   would otherwise push ResourceBar's pills off-screen. Keep this in sync
   with lib/breakpoints.ts's HUD_COMPACT_MAX_WIDTH (plain CSS media queries
   can't read a JS constant). Finding #8: scoped to `.hud-nav:not(.hud-nav--no-drawer)`
   so this only ever collapses the links where a drawer actually exists to
   reach them from — see the `hasDrawer` prop's own comment above. */
@media (max-width: 768px), (max-height: 500px) {
  .hud-nav:not(.hud-nav--no-drawer) .link,
  .hud-nav:not(.hud-nav--no-drawer) .menu-entries {
    display: none;
  }
}
/* Mobile HUD bar rework, phase 2 (owner clarification): the logged-in
   avatar/account-menu leaves the phone bar everywhere, regardless of
   `hasResourceBar` — see `hasResourceBar`'s own comment above. Profile/Log
   out live in MobileHudDrawer's account section instead. */
@media (max-width: 768px), (max-height: 500px) {
  .hud-nav:not(.hud-nav--no-drawer) .account-menu {
    display: none;
  }
}
/* In-game phone bar (ResourceBar shares it): there is no room in the bar for
   the anonymous ReturningPlayerMenu trigger, so the nav leaves the bar's flow
   and floats as a chip in the top-right corner, on the settlement bubble's
   row (TopBar.vue publishes the bubble's `top` as `--settlement-bubble-top`):
   16px from the right edge, vertically centred on the 34px bubble (the chip
   is 44px tall, hence the -5px). The bubble's 58vw cap and the chip's 132px
   cap leave them a gap at 360px and up. Out of flow, the
   nav no longer takes any of the bar's width (its padding/divider used to
   shove the evenly spread resource row off-centre), and with the links,
   locale switcher and avatar already hidden above it is just the trigger —
   or nothing at all for a registered player. The account-creation nudge
   (ProfileNudge, in the trigger's `#nudge` slot) stays in MobileHudDrawer's
   account section here, so its floating copy is hidden. */
@media (max-width: 768px), (max-height: 500px) {
  .hud-nav--with-resources:not(.hud-nav--no-drawer) {
    position: fixed;
    top: calc(var(--settlement-bubble-top, 72px) - 5px);
    right: 16px;
    padding-left: 0;
    border-left: none;
  }
  .hud-nav--with-resources:not(.hud-nav--no-drawer) :deep(.nudge:not(.in-drawer)) {
    display: none;
  }
}
.avatar-button {
  border: none;
  padding: 0;
  cursor: pointer;
  font-family: inherit;
}
.avatar {
  position: relative;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--gold);
  color: #20160a;
  font-size: 12px;
  font-weight: 700;
}
/* Same anchored-panel shape as ReturningPlayerMenu.vue's `.menu`/`.notch` —
   deliberately not shared as a component, just the same small pattern
   applied to a second, unrelated trigger. */
.account-menu {
  position: relative;
  display: flex;
  flex: none;
}
.account-panel {
  position: fixed;
  z-index: 50;
  box-sizing: border-box;
  padding: 8px;
  /* Same fix as ReturningPlayerMenu.vue's own identical `.menu` panel — see
     that file's comment. `.hud-bar`'s ambient `pointer-events: none` only
     gets re-enabled for `<button>`s via `.hud-bar-right :deep(button)`, so
     this panel's own background/padding fell through to the canvas
     underneath without this. */
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.notch {
  position: absolute;
  right: 7px;
  top: -7px;
  width: 14px;
  height: 14px;
  background: var(--panel-bg);
  border-left: 1px solid var(--panel-border);
  border-top: 1px solid var(--panel-border);
  transform: rotate(45deg);
}
.menu-entries {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
</style>
