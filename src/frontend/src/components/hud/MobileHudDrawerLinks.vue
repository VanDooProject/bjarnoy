<script setup lang="ts">
// The phone drawer's nav links and language switcher (entries from composables/useHudNavEntries.ts, the same source HudNav.vue
// renders from). MobileHudDrawer.vue shows them below the account header when logged in and on their own when anonymous.
import { useI18n } from 'vue-i18n';
import { useHudNavEntries, type HudNavEntry } from '../../composables/useHudNavEntries';
import type { MessageSchema } from '../../i18n/schema';
import LocaleSwitcher from '../LocaleSwitcher.vue';
import HudNavLink from './HudNavLink.vue';

const emit = defineEmits<{ close: [] }>();
const { entries } = useHudNavEntries();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

function onEntryClick(entry: HudNavEntry) {
  entry.go();
  emit('close');
}
</script>

<template>
  <HudNavLink
    v-for="entry in entries"
    :key="entry.id"
    :href="entry.href"
    class="link"
    :class="{ active: entry.active }"
    @navigate="onEntryClick(entry)"
  >
    {{ t(entry.labelKey) }}
  </HudNavLink>
  <!-- The language switcher's only home at phone width — see LocaleSwitcher.vue's own comment on why no bar carries it there. -->
  <div class="drawer-locale">
    <LocaleSwitcher in-drawer />
  </div>
</template>

<style scoped>
.link {
  display: flex;
  align-items: center;
  gap: 8px;
  background: transparent;
  border: none;
  text-decoration: none;
  color: var(--muted);
  padding: 10px 4px;
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  font-family: inherit;
  -webkit-tap-highlight-color: transparent;
}
.drawer-locale {
  padding: 10px 4px 4px;
  border-top: 1px solid var(--panel-border);
  margin-top: 4px;
}
.link.active {
  color: var(--gold);
}
</style>
