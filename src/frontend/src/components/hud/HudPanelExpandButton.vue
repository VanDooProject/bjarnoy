<script setup lang="ts">
// The small diagonal-arrows button at the right end of a docked list panel's header (Reports, Messages): opens that list's
// whole window. One component for both panels. Attributes (data-testid, click) land on the button.
import { EXPAND_PATH } from '../../lib/hud/iconPaths';

defineProps<{ label: string }>();
</script>

<template>
  <button type="button" class="hud-panel-expand" :aria-label="label" :title="label">
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path :d="EXPAND_PATH" />
    </svg>
  </button>
</template>

<style scoped>
.hud-panel-expand {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
  align-self: center;
}
.hud-panel-expand:hover {
  color: var(--gold);
}
.hud-panel-expand:focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: 1px;
}
.hud-panel-expand svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
