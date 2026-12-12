<script setup lang="ts">
// A tap on army markers on a phone (MapView): a bottom sheet over the map. One foreign army: its info card (ArmyInfoCard) and a
// full-width "Send army here" button. Several armies under the tap: first a list (dot, name, size), a row opens that army: a foreign
// one on this sheet, one of our own in the queue drawer's army detail (`open-own`, MapView), which is where our own armies live on a
// phone. There is no hover on a phone: the sheet is where the card is.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../../stores/world';
import { useUnitCatalogueStore } from '../../stores/unitCatalogue';
import { armyStacksAreFleet, armyStacksSize } from '../../lib/units/armyDispatch';
import type { MessageSchema } from '../../i18n/schema';
import ArmyInfoCard from './ArmyInfoCard.vue';
import PhoneSheet from './PhoneSheet.vue';

const props = defineProps<{ armyIds: string[] }>();
const open = defineModel<boolean>('open', { default: false });
const emit = defineEmits<{ 'open-own': [armyId: string]; 'send-here': [armyId: string] }>();

const world = useWorldStore();
const unitCatalogue = useUnitCatalogueStore();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

/** The foreign army whose card shows; null while the list of several does. */
const viewId = ref<string | null>(props.armyIds.length === 1 ? props.armyIds[0] : null);
watch(
  () => [open.value, props.armyIds.join('|')] as const,
  () => {
    viewId.value = props.armyIds.length === 1 ? props.armyIds[0] : null;
  },
);

const rows = computed(() =>
  props.armyIds.flatMap((id) => {
    const own = world.armies.find((a) => a.id === id);
    const foreign = own ? undefined : world.foreignArmies.find((a) => a.id === id);
    const stacks = own?.stacks ?? foreign?.stacks;
    if (!stacks) return [];
    const isFleet = foreign?.isFleet ?? armyStacksAreFleet(stacks, unitCatalogue.byType);
    const relation = foreign?.relation ?? 'mine';
    const size = armyStacksSize(stacks, unitCatalogue.byType);
    const mine = !!own || relation === 'mine';
    return [
      {
        id,
        own: !!own,
        title: mine
          ? t(isFleet ? 'hud.armyCard.yourFleet' : 'hud.armyCard.yourArmy')
          : t(`hud.armyCard.${isFleet ? 'fleetOf' : 'armyOf'}.${relation}`),
        size: size.men > 0 ? t('hud.armyCard.men', { count: size.men }, size.men) : t('hud.armyCard.ships', { count: size.ships }, size.ships),
        dot: mine ? 'var(--realm-own)' : relation === 'guild' ? 'var(--realm-guild)' : relation === 'treaty' ? 'var(--realm-treaty)' : 'var(--rival)',
      },
    ];
  }),
);

function pick(row: { id: string; own: boolean }) {
  if (row.own) {
    open.value = false;
    emit('open-own', row.id);
    return;
  }
  viewId.value = row.id;
}
function sendHere() {
  if (!viewId.value) return;
  const id = viewId.value;
  open.value = false;
  emit('send-here', id);
}
</script>

<template>
  <PhoneSheet v-model:open="open" :label="t('hud.armyRing.hereSheet')" layer-id="army-sheet" data-testid="army-sheet">
    <div v-if="viewId" class="army-sheet-body">
      <button v-if="armyIds.length > 1" type="button" class="army-sheet-back" data-testid="army-sheet-back" @click="viewId = null">
        <svg width="18" height="18" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M7.5 2.5 4 6l3.5 3.5" /></svg>
        {{ t('hud.armyRing.hereSheet') }}
      </button>
      <ArmyInfoCard :army-id="viewId" layout="sheet" />
      <button type="button" class="army-sheet-send" data-testid="army-sheet-send" @click="sendHere">
        {{ t('hud.ringMenu.actions.sendArmyHere') }}
      </button>
    </div>
    <ul v-else class="army-sheet-list" data-testid="army-sheet-list">
      <li v-for="row in rows" :key="row.id">
        <button type="button" class="army-sheet-row" :data-testid="`army-sheet-row-${row.id}`" @click="pick(row)">
          <i class="dot" :style="{ background: row.dot }" />
          <span class="name">{{ row.title }}</span>
          <span class="size">{{ row.size }}</span>
        </button>
      </li>
    </ul>
  </PhoneSheet>
</template>

<style scoped>
.army-sheet-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 4px 16px 20px;
  color: var(--text);
}
.army-sheet-back {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  padding: 0;
  background: none;
  border: 0;
  color: var(--muted);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}
.army-sheet-send {
  min-height: 48px;
  width: 100%;
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: var(--text);
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
}
.army-sheet-list {
  list-style: none;
  margin: 0;
  padding: 0 0 12px;
}
.army-sheet-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 52px;
  padding: 0 16px;
  background: none;
  border: 0;
  border-top: 1px solid var(--panel-border);
  color: var(--text);
  font: inherit;
  font-size: 15px;
  text-align: left;
  cursor: pointer;
}
.dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
.name {
  flex: 1 1 auto;
  font-weight: 600;
}
.size {
  color: var(--muted);
}
</style>
