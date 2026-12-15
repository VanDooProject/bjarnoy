import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';

/**
 * Whether a MapStatusOverlay is showing a loading step right now. The view's
 * overlay (MapView, LandingView: "Loading your settlement…", "Lifting the
 * fog…") and the canvas's own terrain overlay (MapLoadingIndicator, "Loading
 * map…") are separate components that both centre a hex and a label over the
 * map; the view's one only dims, so both would show at once. One loading
 * message at a time: while a status step is up, MapLoadingIndicator leaves its
 * centred overlay out.
 */
const active = ref<symbol[]>([]);

export const mapStatusLoadingShown = computed(() => active.value.length > 0);

/** Registers the calling component's loading step while `shown` is true. Must be called in setup. */
export function useMapStatusLoading(shown: MaybeRefOrGetter<boolean>): void {
  const token = Symbol('map-status-loading');
  const remove = () => {
    active.value = active.value.filter((entry) => entry !== token);
  };
  watch(
    () => toValue(shown),
    (on) => {
      if (on) {
        if (!active.value.includes(token)) active.value = [...active.value, token];
      } else {
        remove();
      }
    },
    { immediate: true },
  );
  onScopeDispose(remove);
}
