<script setup lang="ts">
// The 16px stroke icon on the left of a row in the account menu (HudNav.vue) and the phone drawer (MobileHudDrawer.vue).
// The paths live in lib/hud/iconPaths.ts, so both surfaces draw the same glyph.
import { MENU_ICON_PATHS, type MenuIconName } from '../../lib/hud/iconPaths';

defineProps<{ name: MenuIconName }>();
</script>

<template>
  <svg class="hud-menu-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
    <path v-for="d in MENU_ICON_PATHS[name]" :key="d" :d="d" />
  </svg>
</template>

<style scoped>
.hud-menu-icon {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.8;
}
</style>
