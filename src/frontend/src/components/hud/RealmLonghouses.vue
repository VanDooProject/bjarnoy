<script setup lang="ts">
// The Longhouses of one realm: a hex with its level inside and the settlement's name. A column of rows in the desktop detail
// pane, wrapping chips on the phone cards.
import type { LonghouseMember } from '../../lib/hud/realmPicker';
import RealmHex from './RealmHex.vue';

defineProps<{ longhouses: readonly LonghouseMember[]; chips?: boolean }>();
</script>

<template>
  <ul class="longhouses" :class="{ chips }" data-testid="realm-longhouses">
    <li v-for="lh in longhouses" :key="lh.id" class="longhouse">
      <RealmHex :level="lh.level" :size="chips ? 24 : 28" />
      <span class="lh-name">{{ lh.name }}</span>
    </li>
  </ul>
</template>

<style scoped>
.longhouses {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.longhouses.chips {
  flex-direction: row;
  flex-wrap: wrap;
  gap: 6px;
}
.longhouse {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.chips .longhouse {
  padding: 3px 10px 3px 4px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.04);
}
.lh-name {
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
