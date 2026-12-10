<script setup lang="ts">
// The account menu's top and its "Switch world" step, shared by the desktop avatar menu (HudNav.vue) and the phone drawer's
// account section (MobileHudDrawer.vue). Main view: the header block (avatar initials, nickname, "<world> · ×<speed> speed"),
// the "Switch world" row, then whatever rows the caller slots in. Worlds view: the same panel swaps to a back row and the
// world list (WorldList.vue, compact) with a note that the player's settlement stays as it is. `view` is the caller's
// (composables/useAccountWorldView.ts), so it can start on the main view whenever the panel opens.
import { useI18n } from 'vue-i18n';
import { useAccountIdentity } from '../../composables/useAccountIdentity';
import { useWorldStore } from '../../stores/world';
import type { AccountWorldView } from '../../composables/useAccountWorldView';
import type { MessageSchema } from '../../i18n/schema';
import HudMenuIcon from './HudMenuIcon.vue';
import WorldList from './WorldList.vue';

const view = defineModel<AccountWorldView>('view', { default: 'main' });
// Joining or returning to a world navigates away; the host menu / drawer closes (the list it showed is stale then).
const emit = defineEmits<{ close: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const world = useWorldStore();
const { name, initials } = useAccountIdentity();
</script>

<template>
  <div class="account-world" data-testid="account-world-panel">
    <template v-if="view === 'main'">
      <div class="head" data-testid="account-menu-header">
        <span class="avatar" aria-hidden="true">{{ initials }}</span>
        <span class="who">
          <span class="name" data-testid="account-menu-name">{{ name }}</span>
          <span v-if="world.worldName" class="sub" data-testid="account-menu-world">
            {{ t('hud.accountMenu.worldLine', { world: world.worldName, factor: world.worldSpeedFactor }) }}
          </span>
        </span>
      </div>
      <div class="hud-menu-divider" role="separator" />
      <button type="button" class="hud-menu-row" aria-haspopup="true" data-testid="account-switch-world" @click="view = 'worlds'">
        <HudMenuIcon name="switchWorld" />
        <span class="hud-menu-row__label">{{ t('hud.accountMenu.switchWorld') }}</span>
        <HudMenuIcon name="chevronRight" />
      </button>
      <slot />
    </template>
    <template v-else>
      <button type="button" class="hud-menu-row back" data-testid="account-switch-back" @click="view = 'main'">
        <HudMenuIcon name="chevronLeft" />
        <span class="hud-menu-row__label">{{ t('hud.accountMenu.switchWorld') }}</span>
      </button>
      <div class="hud-menu-divider" role="separator" />
      <div class="worlds" data-testid="account-world-list">
        <WorldList compact @joined="emit('close')" />
      </div>
      <p v-if="world.worldName" class="note" data-testid="account-world-note">
        {{ t('hud.accountMenu.worldKeepsSettlement', { world: world.worldName }) }}
      </p>
    </template>
  </div>
</template>

<style scoped>
.account-world {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 10px 8px;
}
.avatar {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--gold);
  color: #20160a;
  font-size: 13px;
  font-weight: 700;
}
.who {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.name {
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sub {
  color: var(--muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.back {
  color: var(--muted);
}
.worlds {
  max-height: 50vh;
  overflow-y: auto;
}
.note {
  margin: 4px 10px 6px;
  color: var(--muted);
  font-size: 12px;
}
</style>
