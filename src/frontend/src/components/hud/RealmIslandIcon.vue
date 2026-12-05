<script setup lang="ts">
// A realm picker island's icon: one of a few hand-made blob outlines (lib/hud/realmPicker.ts), picked by the island id, outline
// only. Gold for the island the open realm stands on, muted for the others.
import { computed } from 'vue';
import { islandOutline } from '../../lib/hud/realmPicker';

const props = withDefaults(defineProps<{ islandId: string; current?: boolean; /** Width in px; the height follows (36 : 26). */ size?: number }>(), { size: 28 });
const outline = computed(() => islandOutline(props.islandId));
</script>

<template>
  <svg class="island-icon" :class="{ current }" viewBox="0 0 36 26" :style="{ width: `${size}px`, height: `${(size * 26) / 36}px` }" aria-hidden="true">
    <path :d="outline" />
  </svg>
</template>

<style scoped>
.island-icon {
  flex: none;
  fill: none;
  stroke: var(--muted);
  stroke-width: 1.6;
  stroke-linejoin: round;
}
.island-icon.current {
  stroke: var(--gold);
}
</style>
