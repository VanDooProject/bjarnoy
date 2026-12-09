// The one list of HUD navigation destinations (Settlement, Leaderboards, Messages, Reports, Guild, Docs, Landing) with their
// visibility rules, active-route checks, navigation targets and the Reports
// unread badge. HudNav.vue (desktop top bar) and MobileHudDrawer.vue (phone
// drawer) both render from it, so an entry or a rule added here shows up on
// every surface and can never drift between them.
import { computed, type ComputedRef } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { usePlayerStore } from '../stores/player';
import { useReportsStore } from '../stores/reports';
import { guildLocation, leaderboardsLocation, openWindow, reportsLocation } from '../lib/modalRoute';
import { showsLandingLink } from './useLandingLink';
import { useMediaQuery } from './useMediaQuery';
import { HUD_NAV_ROOMY_QUERY } from '../lib/breakpoints';

export type HudNavEntryId =
  | 'settlement'
  | 'leaderboards'
  | 'messages'
  | 'reports'
  | 'guild'
  | 'docs'
  | 'landing';

export interface HudNavEntry {
  id: HudNavEntryId;
  /** i18n key (global scope) of the entry's label. */
  labelKey: string;
  /** The current route, or the window open over it, belongs to this entry. */
  active: boolean;
  /** Unread count shown as a badge (Reports only); 0 or absent shows none. */
  badge: number;
  /** The destination's URL, for the link's `href` (Ctrl/Cmd click opens it in a new tab). */
  href: string;
  /** Navigates to the entry's destination in-app. */
  go: () => void;
}

/** Entries that stay inline in the desktop bar; every other visible entry lives in the avatar menu. */
export const HUD_NAV_PRIMARY_IDS: readonly HudNavEntryId[] = ['settlement'];
/** Entries that also stay inline once the bar is wide enough (`HUD_NAV_ROOMY_QUERY`). */
export const HUD_NAV_ROOMY_PRIMARY_IDS: readonly HudNavEntryId[] = [...HUD_NAV_PRIMARY_IDS, 'docs'];

export function useHudNavEntries(): {
  /** Every entry the player may see right now, in display order. */
  entries: ComputedRef<HudNavEntry[]>;
  /** The visible entries that stay inline in the desktop bar. */
  primary: ComputedRef<HudNavEntry[]>;
  /** The visible entries that live in the avatar menu on desktop. */
  secondary: ComputedRef<HudNavEntry[]>;
} {
  const route = useRoute();
  const router = useRouter();
  const auth = useAuthStore();
  const player = usePlayerStore();
  const reports = useReportsStore();

  const routeName = () => String(route.name);
  const href = (path: string) => router.resolve(path).href;
  const locationHref = (location: RouteLocationRaw) => router.resolve(location).href;
  // The modal window open over the current page, if any: the Leaderboards/Reports/Guild entries are active while theirs is.
  const windowKind = computed(() => openWindow(route.query)?.kind ?? null);

  const entries = computed<HudNavEntry[]>(() => {
    const all: Array<HudNavEntry & { visible: boolean }> = [
      {
        id: 'settlement',
        labelKey: 'hud.nav.settlement',
        visible: player.hasFoundedSettlement,
        // World mode is the same route with a `#world` hash (MapView.vue), so
        // this stays active there too; the link zooms back to the settlement.
        active: route.name === 'settlement' && windowKind.value === null,
        badge: 0,
        href: href('/settlement'),
        go: () => void router.push('/settlement'),
      },
      {
        id: 'leaderboards',
        labelKey: 'hud.nav.leaderboards',
        visible: auth.isAuthenticated,
        active: windowKind.value === 'leaderboards',
        badge: 0,
        href: locationHref(leaderboardsLocation(router)),
        go: () => void router.push(leaderboardsLocation(router)),
      },
      {
        id: 'messages',
        labelKey: 'hud.nav.messages',
        visible: auth.isAuthenticated,
        active: ['messages', 'conversation'].includes(routeName()),
        badge: 0,
        href: href('/messages'),
        go: () => void router.push('/messages'),
      },
      {
        id: 'reports',
        labelKey: 'hud.nav.reports',
        visible: true,
        active: windowKind.value === 'reports' || windowKind.value === 'report',
        badge: reports.unreadCount,
        href: locationHref(reportsLocation(router)),
        go: () => void router.push(reportsLocation(router)),
      },
      {
        id: 'guild',
        labelKey: 'hud.nav.alliance',
        visible: true,
        active: windowKind.value === 'guild',
        badge: 0,
        href: locationHref(guildLocation(router)),
        go: () => void router.push(guildLocation(router)),
      },
      {
        id: 'docs',
        labelKey: 'hud.nav.docs',
        visible: true,
        active: ['docs', 'tech-tree', 'tile-docs'].includes(routeName()),
        badge: 0,
        href: href('/docs'),
        go: () => void router.push('/docs'),
      },
      // Only a way back to the pre-founding landing flow: the one rule lives
      // in useLandingLink.ts (hidden on the landing route itself and once a
      // settlement is founded, docs/design/ui-guidelines.md §2).
      {
        id: 'landing',
        labelKey: 'hud.nav.landing',
        visible: showsLandingLink(route.name, player.hasFoundedSettlement),
        active: false,
        badge: 0,
        href: href('/'),
        go: () => void router.push('/'),
      },
    ];
    return all.filter((e) => e.visible).map(({ visible: _visible, ...entry }) => entry);
  });

  const roomy = useMediaQuery(HUD_NAV_ROOMY_QUERY);
  const primaryIds = computed(() => (roomy.value ? HUD_NAV_ROOMY_PRIMARY_IDS : HUD_NAV_PRIMARY_IDS));
  const primary = computed(() => entries.value.filter((e) => primaryIds.value.includes(e.id)));
  const secondary = computed(() => entries.value.filter((e) => !primaryIds.value.includes(e.id)));

  return { entries, primary, secondary };
}
