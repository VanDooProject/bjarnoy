// Whether each dockable HUD panel has something to show. The one place for these rules: a panel renders only when its flag
// is true (it unmounts, animated, when its data runs out), and the panel column shows an icon for it only then (an icon
// that could do nothing is left out, ui-guidelines section 1). The exceptions are the Construction, Reports and Messages
// icons: the column always has them (Messages only for a signed-in player), disabled and dimmed while there is nothing to
// list, but the panel itself still renders only with something to show.
import { computed, type ComputedRef } from 'vue';
import { DEMO_MODE } from '../config';
import { useAuthStore } from '../stores/auth';
import { useMessagesStore } from '../stores/messages';
import { useReportsStore } from '../stores/reports';
import { useWorldStore } from '../stores/world';
import type { HudPanelId } from '../lib/hud/hudPanelDock';
import { useBuildOrders, useTrainingOrders } from './useQueueOrders';
import { useQuests } from './useQuests';

/** A dispatch, field order or army picker is being composed: the map is in a pick mode and the phone's quest strip steps aside. */
export function useHasActiveDraft(): ComputedRef<boolean> {
  const world = useWorldStore();
  return computed(() => !!(world.dispatchDraft || world.fieldOrderDraft || world.sendPicker));
}

export function useHudPanelContent(): Record<HudPanelId, ComputedRef<boolean>> {
  const world = useWorldStore();
  const buildOrders = useBuildOrders();
  const trainingOrders = useTrainingOrders();
  const { current } = useQuests();
  const reports = useReportsStore();
  const messages = useMessagesStore();
  const hasActiveDraft = useHasActiveDraft();
  return {
    construction: computed(() => buildOrders.value.length > 0),
    // The Garrison panel: the training queue, the troops at home and the guest armies.
    garrison: computed(() => trainingOrders.value.length > 0 || world.hud.garrison.some((g) => g.count > 0) || world.guestArmies.length > 0),
    // Always something to show: the dispatch button, or the armies on the road.
    armies: computed(() => true),
    quests: computed(() => !!current.value && !hasActiveDraft.value),
    // Only with reports to list; the demo has none.
    reports: computed(() => !DEMO_MODE && reports.inboxItems.length > 0),
    // Only with conversations to list.
    messages: computed(() => !DEMO_MODE && messages.items.length > 0),
  };
}

/**
 * Whether each panel's icon is in the icon column: the panels with something to show, plus the always-there icons
 * (Construction, Reports, and Messages for a signed-in player), which are dimmed and disabled while their panel has nothing.
 */
export function useHudPanelIconShown(): Record<HudPanelId, ComputedRef<boolean>> {
  const content = useHudPanelContent();
  const auth = useAuthStore();
  return {
    construction: computed(() => true),
    garrison: content.garrison,
    armies: content.armies,
    quests: content.quests,
    // The demo has no reports.
    reports: computed(() => !DEMO_MODE),
    // The messages API needs an account.
    messages: computed(() => !DEMO_MODE && auth.isAuthenticated),
  };
}

/**
 * The number on a collapsed panel's icon: build orders, the settlement's own armies on the road, quests ready to claim.
 * The Garrison icon has none (always 0). One place, so the column and its tests read the same numbers.
 */
export function useHudPanelCounts(): Record<HudPanelId, ComputedRef<number>> {
  const world = useWorldStore();
  const buildOrders = useBuildOrders();
  const { claimable } = useQuests();
  const reports = useReportsStore();
  const messages = useMessagesStore();
  return {
    construction: computed(() => buildOrders.value.length),
    garrison: computed(() => 0),
    armies: computed(() => world.armies.filter((a) => a.movement !== null).length),
    quests: computed(() => claimable.value.length),
    reports: computed(() => reports.unreadCount),
    messages: computed(() => messages.unreadCount),
  };
}
