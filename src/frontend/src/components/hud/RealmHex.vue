<script setup lang="ts">
// The picker's hex: filled gold for the open realm, an outline otherwise; with `level` the number sits inside (a Longhouse).
defineProps<{ filled?: boolean; level?: number; size?: number }>();
</script>

<template>
  <svg class="realm-hex" :class="{ filled }" viewBox="0 0 100 100" :style="{ width: `${size ?? 22}px`, height: `${size ?? 22}px` }" aria-hidden="true">
    <polygon points="50,6 92,28 92,72 50,94 8,72 8,28" />
    <text v-if="level !== undefined" x="50" y="50" text-anchor="middle" dominant-baseline="central">{{ level }}</text>
  </svg>
</template>

<style scoped>
.realm-hex {
  flex: none;
  fill: none;
  stroke: var(--gold);
  stroke-width: 7;
  stroke-linejoin: round;
}
.realm-hex.filled {
  fill: var(--gold);
}
.realm-hex text {
  fill: var(--text);
  stroke: none;
  font-size: 48px;
  font-weight: 700;
}
</style>
