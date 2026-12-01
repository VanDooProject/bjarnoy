<script setup lang="ts">
// A realm's detail in the realm picker's extended view: its coordinates, its Longhouses, what is being built, the armies out and the garrison,
// and a button to switch to it. The desktop pane shows it for the hovered realm (with the header); the phone shows it on the card
// of an island's only realm. A line whose data is unknown (no snapshot yet) is left out.
import { useI18n } from 'vue-i18n';
import type { LonghouseMember, PickerRealm, RealmStatus } from '../../lib/hud/realmPicker';
import type { MessageSchema } from '../../i18n/schema';
import { realmLabel, useRealmText } from '../../composables/useRealmPicker';
import RealmLonghouses from './RealmLonghouses.vue';

const props = defineProps<{
  realm: PickerRealm;
  islandName: string | null;
  longhouses: readonly LonghouseMember[];
  status: RealmStatus;
  /** The island line and the realm name on top (the desktop pane); the phone card has its own header. */
  header?: boolean;
  busy?: boolean;
}>();
const emit = defineEmits<{ (e: 'switch'): void }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const { buildingText, armiesText } = useRealmText();
</script>

<template>
  <div class="detail" data-testid="realm-detail">
    <template v-if="header">
      <span v-if="islandName" class="eyebrow">{{ islandName }}</span>
      <h3 class="detail-name">{{ realmLabel(props.realm) }}</h3>
    </template>
    <section v-if="longhouses.length" class="block">
      <div class="label">{{ t('hud.settlementMenu.longhouses') }}</div>
      <RealmLonghouses :longhouses="longhouses" />
    </section>
    <dl class="lines">
      <div class="line" data-testid="realm-coords">
        <dt>{{ t('hud.settlementMenu.coords') }}</dt>
        <dd>{{ t('common.reportLocation.coord', { q: realm.q, r: realm.r }) }}</dd>
      </div>
      <div v-if="status.queueEmpty !== null" class="line">
        <dt>{{ t('hud.settlementMenu.building') }}</dt>
        <dd v-if="status.building">{{ buildingText(status.building) }}</dd>
        <dd v-else-if="status.queueEmpty" class="gold">{{ t('hud.settlementMenu.queueEmpty') }}</dd>
        <dd v-else>{{ t('hud.settlementMenu.none') }}</dd>
      </div>
      <div v-if="status.armiesOut !== null" class="line">
        <dt>{{ t('hud.settlementMenu.armiesOut') }}</dt>
        <dd>{{ armiesText(status.armiesOut) }}</dd>
      </div>
      <div v-if="status.garrison !== null" class="line">
        <dt>{{ t('hud.settlementMenu.garrison') }}</dt>
        <dd>{{ status.garrison }}</dd>
      </div>
    </dl>
    <button v-if="!realm.current" type="button" class="switch-btn" data-action="switch" :disabled="busy" @click="emit('switch')">
      {{ t('hud.settlementMenu.switchTo', { name: realm.name }) }}
    </button>
  </div>
</template>

<style scoped>
.detail {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.eyebrow,
.label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.detail-name {
  margin: -8px 0 0;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--text);
  overflow-wrap: anywhere;
}
.block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.lines {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.line {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.line dt {
  color: var(--muted);
}
.line dd {
  margin: 0;
  text-align: right;
  color: var(--text);
}
.line dd.gold {
  color: var(--gold);
}
.switch-btn {
  appearance: none;
  align-self: stretch;
  min-height: 44px;
  padding: 0 16px;
  border: 0;
  border-radius: 8px;
  background: var(--gold);
  color: #20160a;
  font-family: inherit;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}
.switch-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.switch-btn:focus-visible {
  outline: 2px solid var(--text);
  outline-offset: 2px;
}
</style>
