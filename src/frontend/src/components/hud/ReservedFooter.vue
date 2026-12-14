<script setup lang="ts">
// Footer of the construction queue (BuildQueuePanel, QueueDrawer): what the waiting orders hold reserved,
// as resource icons. Reads `hud.reserved` (the summed cost of every waiting order) and renders nothing
// when nothing is reserved.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { useWorldStore } from '../../stores/world';
import ResourceCost from '../ResourceCost.vue';

const world = useWorldStore();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const reserved = computed(() => {
  const r = world.hud.reserved;
  return {
    wood: Math.round(r.wood),
    stone: Math.round(r.stone),
    food: Math.round(r.food),
    iron: Math.round(r.iron),
  };
});
const hasReserved = computed(() => Object.values(reserved.value).some((v) => v > 0));
</script>

<template>
  <div v-if="hasReserved" class="reserved-footer">
    <span class="reserved-label">{{ t('hud.buildQueue.reservedFooter') }}</span>
    <ResourceCost :cost="reserved" :size="12" />
  </div>
</template>

<style scoped>
.reserved-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  padding-top: 8px;
  margin-top: 4px;
  border-top: 1px solid var(--panel-border);
  font-size: 11px;
  color: var(--muted);
}
</style>
