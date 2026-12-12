<script setup lang="ts">
// One clickable realm row of the realm picker. `single` is an island's only realm: the island icon and name on top, the realm's
// name below. Otherwise the row sits under its island's header (a hex, the realm's name). The open realm's row carries the
// Centre and Rename buttons on the same line; with a mouse every other row shows them too while hovered or focused (on touch only
// the open realm has them). A click on another realm's row switches to it.
import { useI18n } from 'vue-i18n';
import type { PickerIsland, PickerRealm } from '../../lib/hud/realmPicker';
import type { MessageSchema } from '../../i18n/schema';
import { realmLabel } from '../../composables/useRealmPicker';
import RealmActionButtons from './RealmActionButtons.vue';
import RealmHex from './RealmHex.vue';
import RealmIslandIcon from './RealmIslandIcon.vue';

const props = defineProps<{
  realm: PickerRealm;
  /** Set for `single`: the island this one realm stands on. */
  island?: PickerIsland;
  single?: boolean;
  touch?: boolean;
  /** Extended view: the realm's build queue is empty. */
  queueEmpty?: boolean;
  busy?: boolean;
}>();
const emit = defineEmits<{ (e: 'pick'): void; (e: 'centre'): void; (e: 'rename'): void; (e: 'hover'): void }>();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
</script>

<template>
  <div class="realm-line" :class="{ current: realm.current, touch }" @mouseenter="emit('hover')" @focusin="emit('hover')">
    <button
      type="button"
      :role="touch ? undefined : 'menuitem'"
      class="realm-pick"
      data-testid="realm-row"
      :aria-current="realm.current ? 'true' : undefined"
      :disabled="busy"
      @click="emit('pick')"
    >
      <RealmIslandIcon v-if="single && island" :island-id="island.id" :current="realm.current" :size="touch ? 40 : 34" />
      <RealmHex v-else :filled="realm.current" />
      <span class="realm-text">
        <template v-if="single && island?.name">
          <span class="realm-name">{{ island.name }}</span>
          <span class="realm-sub">{{ realmLabel(props.realm) }}</span>
        </template>
        <span v-else class="realm-name">{{ realmLabel(props.realm) }}</span>
      </span>
      <span v-if="queueEmpty" class="empty-dot" data-testid="queue-empty-dot" :title="t('hud.settlementMenu.queueEmpty')" />
      <span v-if="touch && !realm.current" class="cue">{{ t('hud.settlementMenu.switchCue') }}</span>
    </button>
    <RealmActionButtons
      v-if="realm.current || !touch"
      class="row-actions"
      :touch="touch"
      :menuitem="!touch"
      @centre="emit('centre')"
      @rename="emit('rename')"
    />
  </div>
</template>

<style scoped>
.realm-line {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 6px;
  border-radius: 8px;
}
.realm-line:hover,
.realm-line:focus-within,
.realm-line.current {
  background: rgba(255, 255, 255, 0.06);
}
.realm-pick {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
  padding: 10px 8px;
  border: 0;
  border-radius: 8px;
  background: none;
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.touch .realm-pick {
  min-height: 56px;
  box-sizing: border-box;
}
.realm-pick:focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: -2px;
}
.realm-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.realm-name {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.current .realm-name {
  color: var(--gold);
}
.realm-sub {
  font-size: 13px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Another realm's buttons: only while the row is hovered or holds keyboard focus. */
.realm-line:not(.current) .row-actions {
  visibility: hidden;
}
.realm-line:not(.current):hover .row-actions,
.realm-line:not(.current):focus-within .row-actions {
  visibility: visible;
}
.empty-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--gold);
}
.cue {
  flex: none;
  font-size: 12px;
  font-weight: 700;
  color: var(--gold);
}
</style>
