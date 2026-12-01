<script setup lang="ts">
// The realm picker's desktop panel: the islands as a tree (an island with several realms is a header with its realms nested, an
// island with one realm is a single row). In the extended view (premium) a detail pane on the right shows the realm under the
// pointer or keyboard focus, the open realm by default.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { marksEmptyQueue, type LonghouseMember, type PickerIsland, type PickerRealm, type RealmStatus } from '../../lib/hud/realmPicker';
import type { MessageSchema } from '../../i18n/schema';
import RealmDetail from './RealmDetail.vue';
import RealmIslandIcon from './RealmIslandIcon.vue';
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

const hoveredId = ref<string | null>(null);
const allRealms = computed(() => props.islands.flatMap((island) => island.realms.map((realm) => ({ realm, island }))));
const shown = computed(() => allRealms.value.find((e) => e.realm.id === hoveredId.value) ?? allRealms.value.find((e) => e.realm.current) ?? allRealms.value[0]);
const emptyQueue = (realm: PickerRealm) => props.extended && marksEmptyQueue(realm, props.statuses.get(realm.id));
</script>

<template>
  <div class="picker" :class="{ extended }">
    <div class="list">
      <template v-for="island in islands" :key="island.id">
        <div v-if="island.realms.length > 1" class="island-group" data-testid="island-group">
          <div class="island-head">
            <RealmIslandIcon :island-id="island.id" :current="island.current" :size="30" />
            <span v-if="island.name" class="island-name">{{ island.name }}</span>
            <span class="island-count">{{ t('hud.settlementMenu.realmCount', { count: island.realms.length }, island.realms.length) }}</span>
          </div>
          <div class="island-realms">
            <RealmPickerRow
              v-for="realm in island.realms"
              :key="realm.id"
              :realm="realm"
              :queue-empty="emptyQueue(realm)"
              :busy="busy"
              @pick="emit('pick', realm)"
              @centre="emit('centre', realm)"
              @rename="emit('rename', realm)"
              @hover="hoveredId = realm.id"
            />
          </div>
        </div>
        <RealmPickerRow
          v-else
          :realm="island.realms[0]!"
          :island="island"
          single
          :queue-empty="emptyQueue(island.realms[0]!)"
          :busy="busy"
          @pick="emit('pick', island.realms[0]!)"
          @centre="emit('centre', island.realms[0]!)"
          @rename="emit('rename', island.realms[0]!)"
          @hover="hoveredId = island.realms[0]!.id"
        />
      </template>
    </div>
    <aside v-if="extended && shown" class="pane">
      <RealmDetail
        :realm="shown.realm"
        :island-name="shown.island.name"
        :longhouses="longhouses(shown.realm.id)"
        :status="statuses.get(shown.realm.id)!"
        header
        :busy="busy"
        @switch="emit('pick', shown.realm)"
      />
    </aside>
  </div>
</template>

<style scoped>
.picker {
  display: flex;
  align-items: stretch;
}
.list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.extended .list {
  flex: 0 0 360px;
}
.island-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 8px 4px;
}
.island-name {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.island-count {
  margin-left: auto;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
}
.island-realms {
  margin-left: 22px;
  padding-left: 8px;
  border-left: 1px solid var(--panel-border);
}
.pane {
  flex: 1;
  min-width: 0;
  margin-left: 12px;
  padding: 6px 6px 6px 18px;
  border-left: 1px solid var(--panel-border);
}
</style>
