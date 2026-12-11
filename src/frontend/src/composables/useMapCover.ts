import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';

/**
 * How many surfaces currently hide the settlement map completely (the opaque
 * fullscreen route modal on phones, the landing intro until its fade-out).
 * While any does, nobody can see the map, so `useHexMapRenderer` stops its
 * Pixi ticker instead of spending CPU/GPU/battery on frames behind an opaque
 * panel. Module state, not app state: the landing intro runs on its own Vue
 * app next to the main one and counts into the same ref.
 */
const coverCount = ref(0);

export const mapCovered = computed(() => coverCount.value > 0);

/**
 * Registers the calling component as covering the map while `active` is
 * true. Each caller holds at most one contribution and gives it back when
 * `active` turns false or its scope is disposed.
 */
export function useCoversMap(active: MaybeRefOrGetter<boolean>): void {
  let holding = false;
  const set = (on: boolean) => {
    if (on === holding) return;
    holding = on;
    coverCount.value += on ? 1 : -1;
  };
  watch(() => toValue(active), set, { immediate: true });
  onScopeDispose(() => set(false));
}
