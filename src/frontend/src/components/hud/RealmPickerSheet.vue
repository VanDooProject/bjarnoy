<script setup lang="ts">
// The realm picker on a phone (inside PhoneSheet): a row of island tabs (hidden with a single island) and the selected island's
// realms below, the open realm's island first. Standard view: 56px rows. Extended view (premium): a card per realm with its
// Longhouses as chips and one status line; an island's only realm shows the full detail and a "Switch to" button.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { LonghouseMember, PickerIsland, PickerRealm, RealmStatus } from '../../lib/hud/realmPicker';
import type { MessageSchema } from '../../i18n/schema';
import { realmLabel, useRealmText } from '../../composables/useRealmPicker';
import RealmActionButtons from './RealmActionButtons.vue';
import RealmDetail from './RealmDetail.vue';
import RealmHex from './RealmHex.vue';
import RealmIslandIcon from './RealmIslandIcon.vue';
import RealmLonghouses from './RealmLonghouses.vue';
import RealmPickerRow from './RealmPickerRow.vue';

const props = defineProps<{
  islands: readonly PickerIsland[];
  extended: boolean;
  statuses: ReadonlyMap<string, RealmStatus>;
  longhouses: (realmId: string) => LonghouseMember[];
  busy: boolean;
}>();
const emit = defineEmits<{ (e: 'pick', realm: PickerRealm): void; (e: 'centre', realm: PickerRealm): void; (e: 'rename', realm: PickerRealm): void }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const { statusLine } = useRealmText();

const selectedId = ref(props.islands.find((i) => i.current)?.id ?? props.islands[0]?.id ?? '');
const selected = computed(() => props.islands.find((i) => i.id === selectedId.value) ?? props.islands[0]);
</script>

<template>
  <div class="sheet-picker">
    <div v-if="islands.length > 1" class="tabs" role="tablist" :aria-label="t('hud.settlementMenu.islands')">
      <button
        v-for="island in islands"
        :key="island.id"
        type="button"
        role="tab"
        class="tab"
        data-testid="island-tab"
        :class="{ selected: island.id === selectedId }"
        :aria-selected="island.id === selectedId"
        @click="selectedId = island.id"
      >
        <RealmIslandIcon :island-id="island.id" :current="island.id === selectedId" :size="40" />
        <span class="tab-name">{{ island.name }}</span>
      </button>
    </div>
    <div v-if="selected" class="realms">
      <template v-if="!extended">
        <RealmPickerRow
          v-for="realm in selected.realms"
          :key="realm.id"
          :realm="realm"
          touch
          :busy="busy"
          @pick="emit('pick', realm)"
          @centre="emit('centre', realm)"
          @rename="emit('rename', realm)"
        />
      </template>
      <template v-else>
        <template v-for="realm in selected.realms" :key="realm.id">
          <div v-if="selected.realms.length === 1" class="card" :class="{ current: realm.current }" data-testid="realm-card">
            <div class="card-head">
              <RealmHex :filled="realm.current" />
              <span class="card-name">{{ realmLabel(realm) }}</span>
              <RealmActionButtons v-if="realm.current" touch @centre="emit('centre', realm)" @rename="emit('rename', realm)" />
            </div>
            <RealmDetail
              :realm="realm"
              :island-name="selected.name"
              :longhouses="longhouses(realm.id)"
              :status="statuses.get(realm.id)!"
              :busy="busy"
              @switch="emit('pick', realm)"
            />
          </div>
          <div v-else-if="realm.current" class="card current" data-testid="realm-card">
            <div class="card-head">
              <RealmHex filled />
              <span class="card-name">{{ realmLabel(realm) }}</span>
              <RealmActionButtons touch @centre="emit('centre', realm)" @rename="emit('rename', realm)" />
            </div>
            <RealmLonghouses :longhouses="longhouses(realm.id)" chips />
            <div class="card-line">{{ statusLine(statuses.get(realm.id)!) }}</div>
          </div>
          <button v-else type="button" class="card pick" data-testid="realm-card" :disabled="busy" @click="emit('pick', realm)">
            <span class="card-head">
              <RealmHex />
              <span class="card-name">{{ realmLabel(realm) }}</span>
              <span class="cue">{{ t('hud.settlementMenu.switchCue') }}</span>
            </span>
            <RealmLonghouses :longhouses="longhouses(realm.id)" chips />
            <span class="card-line">{{ statusLine(statuses.get(realm.id)!) }}</span>
          </button>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.sheet-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 12px 16px;
}
.tabs {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 4px;
}
.tab {
  appearance: none;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-width: 72px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: none;
  color: var(--muted);
  font-family: inherit;
  cursor: pointer;
}
.tab.selected {
  border-color: var(--panel-border);
  background: rgba(255, 255, 255, 0.06);
  color: var(--gold);
}
.tab-name {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.realms {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.card {
  appearance: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--panel-border);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text);
  font-family: inherit;
  text-align: left;
}
.card.current {
  background: rgba(255, 255, 255, 0.06);
}
.card.pick {
  cursor: pointer;
}
.card-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
}
.card-name {
  flex: 1;
  min-width: 0;
  font-size: 15px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.current .card-name {
  color: var(--gold);
}
.cue {
  flex: none;
  font-size: 12px;
  font-weight: 700;
  color: var(--gold);
}
.card-line {
  font-size: 12px;
  color: var(--muted);
}
</style>
