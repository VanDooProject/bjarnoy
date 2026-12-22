import { onBeforeUnmount, onMounted, watch } from 'vue';
import { stringifyQuery, useRouter } from 'vue-router';
import { useQuickUpgradeStore } from '../stores/quickUpgrade';

/** Elements marked with this attribute keep the quick upgrade mode on when pressed (the status chip, the build queue, the ring menu). */
export const QUICK_UPGRADE_KEEP_ATTR = 'data-quick-upgrade-keep';

export interface QuickUpgradeInputHost {
  /** The map's own element (the canvas container): a press inside it does not end the mode. */
  mapElement: () => Element | null | undefined;
  /** The ring menu is open: Esc is the ring's then. */
  ringOpen: () => boolean;
  /** Something the ring hands off to is open: a building or training window, or an order being composed on the map. */
  handedOff: () => boolean;
  /** The settlement view is showing (not the world map). */
  inSettlement: () => boolean;
  /** The selected settlement. */
  settlementId: () => string | null;
}

/** The modifier that means "build again": Cmd on a Mac (Ctrl+click is a right click there), Ctrl elsewhere. Worked out once. */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
const CTRL_KEY = IS_MAC ? 'Meta' : 'Control';
/** Whether the modifier that means "build again" is down on this event (Cmd on a Mac, Ctrl elsewhere). */
export const ctrlOf = (e: { ctrlKey: boolean; metaKey: boolean }) => (IS_MAC ? e.metaKey : e.ctrlKey);

/**
 * Everything that feeds or ends the quick modes (quick upgrade and build mode) apart from the map's own long press (which MapView
 * wires to `stop()`): the Shift key and the Ctrl key (Cmd on a Mac) for the desktop shortcuts, and every way out of the modes. One capture-phase `pointerdown` covers
 * modals, the army box and the rest of the HUD at once: a press anywhere but the map (or an element marked
 * `data-quick-upgrade-keep`) ends it, so no component needs to know about the mode. Esc ends it unless the ring is open (the
 * ring handles its own Esc). The ring itself keeps the mode, whether a bubble or its backdrop is pressed; what a bubble opens (a
 * window, an order being composed: `handedOff`) ends it. Leaving the settlement view, switching the settlement, any route change and unmounting end it too.
 * Shift is reset when the window loses focus or the tab is hidden, where the key-up would never arrive.
 */
export function useQuickUpgradeInput(host: QuickUpgradeInputHost) {
  const quick = useQuickUpgradeStore();
  const router = useRouter();

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Shift') quick.setShift(true);
    else if (e.key === CTRL_KEY) quick.setCtrl(true);
    else if (e.key === 'Escape' && quick.modeActive && !host.ringOpen()) quick.stop();
  }
  function onKeyUp(e: KeyboardEvent) {
    if (e.key === 'Shift') quick.setShift(false);
    else if (e.key === CTRL_KEY) quick.setCtrl(false);
  }
  function releaseModifiers() {
    quick.setShift(false);
    quick.setCtrl(false);
  }
  function onPointerDown(e: PointerEvent) {
    // The modifier as the press itself reports it: right even if the key-down happened while the window was not listening.
    if (typeof e.shiftKey === 'boolean') quick.setShift(e.shiftKey);
    if (typeof e.ctrlKey === 'boolean') quick.setCtrl(ctrlOf(e));
    if (!quick.modeActive) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest(`[${QUICK_UPGRADE_KEEP_ATTR}]`)) return;
    const map = host.mapElement();
    if (map && map.contains(target)) return;
    quick.stop();
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') releaseModifiers();
  }

  onMounted(() => {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseModifiers);
    window.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('visibilitychange', onVisibility);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', releaseModifiers);
    window.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('visibilitychange', onVisibility);
    quick.stop();
    releaseModifiers();
  });

  watch(
    () => host.inSettlement(),
    (inSettlement) => {
      if (!inSettlement) quick.stop();
    },
  );
  watch(host.handedOff, (open) => {
    if (open) quick.stop();
  });
  watch(host.settlementId, () => quick.stop());
  watch(
    // Page and query (a window opening), not the hash: the map writes its camera into the hash while the player pans.
    () => {
      const { path, query } = router.currentRoute.value;
      return `${path}?${stringifyQuery(query)}`;
    },
    () => quick.stop(),
  );
}
