<script setup lang="ts">
// Gives a docs illustration whose parts read Pinia stores (the leaderboard's week control reads the auth and leaderboard
// stores) a store set of its own, so the demo can be fed any state and never touches the player's real stores.
//
// Every `useStore()` below this component resolves the pinia injected here. Pinia also makes whichever pinia a store was last
// looked up on the global "active" one, which code outside components (router guards, store actions) falls back to, so the
// app's own pinia is made active again as soon as the demo has set up and mounted.
import { getActivePinia, createPinia, piniaSymbol, setActivePinia, type Pinia } from 'pinia';
import { inject, onMounted, onUpdated, provide } from 'vue';

const props = defineProps<{
  /** Sets the demo's stores up before the first render; get a store with `useXStore(pinia)`. */
  seed?: (pinia: Pinia) => void;
}>();

const appPinia = inject(piniaSymbol, null) ?? getActivePinia();
function restoreAppPinia() {
  setActivePinia(appPinia);
}

const demoPinia = createPinia();
provide(piniaSymbol, demoPinia);
props.seed?.(demoPinia);
restoreAppPinia();

onMounted(restoreAppPinia);
onUpdated(restoreAppPinia);
</script>

<template>
  <slot />
</template>
