import { watch } from 'vue';

/** The part of the map renderer this needs: pointing it at the open settlement without moving the camera. */
export interface FollowsRealmRenderer {
  setSettlementId(settlementId: string | undefined): void;
}

/**
 * Keeps a mounted map renderer pointed at the open realm. A realm switch (the realm picker, a tap on another own realm) changes the
 * open settlement under a canvas that was mounted with another one; without this the renderer's camera home (focus-home, Centre)
 * stays on the settlement it was mounted with. Runs synchronously, so a focus-home emitted right after the switch already aims at
 * the new realm, and again when the renderer appears (a switch made while the map was still mounting, or before a retry, is not
 * lost). A cleared id is ignored: the canvas is unmounted then.
 */
export function useRendererFollowsRealm(realmId: () => string | null | undefined, renderer: () => FollowsRealmRenderer | null | undefined) {
  watch(
    [realmId, renderer],
    ([id, r]) => {
      if (id && r) r.setSettlementId(id);
    },
    { flush: 'sync', immediate: true },
  );
}
