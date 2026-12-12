// Plays a docs scene's steps in a loop (the Premium page's map scenes, lib/docs/premiumScenes.ts): each step stays for its own `ms`,
// then the next one comes, and after the last the first again. The scenes show HUD motion (the mouse, the quick build ghosts, the
// building markers), so they follow the player's HUD motion setting (`motionPreferences.hudEnabled`: On / Off, or the device's
// reduce-motion flag on Auto): while it is off the loop stands on the scene's `still` step, and it starts or stops as the setting
// changes.
import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';
import { motionPreferences } from '../lib/perf/motionPreferences';

export function useSceneLoop<T extends { ms: number }>(steps: readonly T[], still: number): { index: Ref<number>; step: ComputedRef<T>; playing: ComputedRef<boolean> } {
  const index = ref(still);
  const playing = computed(() => motionPreferences.hudEnabled);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    timer = setTimeout(() => {
      index.value = (index.value + 1) % steps.length;
      schedule();
    }, steps[index.value]!.ms);
  }

  watch(
    playing,
    (on) => {
      clearTimeout(timer);
      timer = undefined;
      if (on) {
        index.value = 0;
        schedule();
      } else index.value = still;
    },
    { immediate: true },
  );
  onBeforeUnmount(() => clearTimeout(timer));

  return { index, step: computed(() => steps[index.value]!), playing };
}
