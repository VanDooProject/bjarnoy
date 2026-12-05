<script setup lang="ts">
// The two icon buttons on a realm's row in the realm picker (the open realm's always, another realm's on hover): centre on the map, rename. 30px with a mouse, 44px on touch.
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';

defineProps<{ touch?: boolean; /** Inside the desktop menu: the buttons are menu items (arrow keys reach them). */ menuitem?: boolean }>();
const emit = defineEmits<{ (e: 'centre'): void; (e: 'rename'): void }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <span class="realm-actions" :class="{ touch }">
    <button
      type="button"
      :role="menuitem ? 'menuitem' : undefined"
      class="icon-btn"
      data-action="centre"
      :aria-label="t('hud.settlementMenu.centre')"
      :title="t('hud.settlementMenu.centre')"
      @click="emit('centre')"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="3.2" />
        <path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3" />
      </svg>
    </button>
    <button
      type="button"
      :role="menuitem ? 'menuitem' : undefined"
      class="icon-btn"
      data-action="rename"
      :aria-label="t('hud.settlementMenu.rename')"
      :title="t('hud.settlementMenu.rename')"
      @click="emit('rename')"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M10.5 2.5l3 3L5.5 13.5l-3.5.5.5-3.5z" />
      </svg>
    </button>
  </span>
</template>

<style scoped>
.realm-actions {
  display: flex;
  gap: 6px;
  flex: none;
}
.icon-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: var(--gold);
  cursor: pointer;
}
.touch .icon-btn {
  width: 44px;
  height: 44px;
}
.icon-btn:hover {
  background: rgba(255, 255, 255, 0.1);
}
.icon-btn:focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: -2px;
}
.icon-btn svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
