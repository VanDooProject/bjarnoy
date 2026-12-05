<script setup lang="ts">
// The top bar's realm picker. Its trigger is the name block of the header: the island's name on top, the realm's name below with
// a small chevron. It opens the player's realms grouped by island: a dropdown that hangs from the brand on the desktop bar, a
// bottom sheet on the phone (`touch`). Islands and realms keep a fixed order by name. The open realm's row carries Centre on map
// and Rename; with a mouse every other row shows them on hover (Centre pans there without switching, Rename switches first). A
// click on another realm switches to it and centres on it. Premium accounts get the extended view (a detail pane / realm cards, and a count of realms with an
// empty build queue on the trigger). The one picker for both the desktop bar and the phone bubble; the dropdown renders through
// a teleport so no stacking context of the bar or the bubble can put the queue drawer over it.
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../../stores/world';
import { fadePopover } from '../../lib/hud/chipMotion';
import { vPhoneHidden } from '../../composables/usePhoneLayer';
import { useAnchoredMenu } from '../../composables/useAnchoredMenu';
import { useRealmPicker } from '../../composables/useRealmPicker';
import type { PickerRealm } from '../../lib/hud/realmPicker';
import type { MessageSchema } from '../../i18n/schema';
import PhoneSheet from './PhoneSheet.vue';
import RealmPickerPanel from './RealmPickerPanel.vue';
import RealmPickerSheet from './RealmPickerSheet.vue';

const props = defineProps<{ name: string; /** The phone bubble's picker: a bottom sheet instead of the dropdown. */ touch?: boolean }>();
const emit = defineEmits<{ (e: 'focus-home'): void; (e: 'focus-realm', at: { q: number; r: number }): void; (e: 'rename'): void }>();

const world = useWorldStore();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const picker = useRealmPicker(() => props.name);

const busy = ref(false);
const rootEl = ref<HTMLElement | null>(null);
const triggerEl = ref<HTMLButtonElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);

const LIST_WIDTH = 360;
const EXTENDED_WIDTH = 680;

// The bar's dropdown hangs from the brand: the list's width, or the list and the detail pane in the extended view.
const { open: menuOpen, layer, style: menuStyle, toggle: toggleMenu, close: closeMenu } = useAnchoredMenu({
  trigger: triggerEl,
  root: rootEl,
  panel: menuEl,
  anchor: (trigger) => trigger.closest<HTMLElement>('.hud-bar') ?? trigger,
  horizontal: (a, trigger): Record<string, string> => {
    const brand = trigger.closest<HTMLElement>('.brand');
    const left = brand ? brand.getBoundingClientRect().left : a.left;
    return { left: `${Math.max(16, left)}px`, width: `${picker.extended.value ? EXTENDED_WIDTH : LIST_WIDTH}px`, maxWidth: 'calc(100vw - 32px)' };
  },
});
const sheetOpen = ref(false);
const open = computed(() => (props.touch ? sheetOpen.value : menuOpen.value));

/** The island line over the realm's name: "Island ›". */
const islandLine = computed(() => (picker.currentIslandName.value ? `${picker.currentIslandName.value} ›` : null));
/** Extended view on the desktop bar: realms with an empty build queue. */
const badgeCount = computed(() => (picker.extended.value && !props.touch ? picker.emptyCount.value : 0));

function toggle() {
  const opening = !open.value;
  if (props.touch) sheetOpen.value = opening;
  else toggleMenu();
  if (opening) {
    picker.refreshNow();
    void world.refreshMyRealms();
  }
}

onMounted(() => void world.refreshMyRealms());

function close() {
  sheetOpen.value = false;
  closeMenu();
}

/** Another realm's row: switch to it, then centre on it. The current row only closes. */
async function pick(realm: PickerRealm) {
  if (busy.value) return;
  if (realm.current) {
    close();
    return;
  }
  busy.value = true;
  try {
    await world.switchToSettlement(realm.id);
    emit('focus-home');
  } catch {
    // The old realm stays.
  } finally {
    busy.value = false;
    close();
  }
}

/** Centre on a realm: the open one through focus-home, another one by panning there without switching to it. */
function centre(realm: PickerRealm) {
  if (busy.value) return;
  close();
  if (realm.current) emit('focus-home');
  else emit('focus-realm', { q: realm.q, r: realm.r });
}

/** Rename a realm: another realm is switched to (and centred on) first, since the rename field edits the open realm. */
async function rename(realm: PickerRealm) {
  if (busy.value) return;
  if (!realm.current) {
    busy.value = true;
    try {
      await world.switchToSettlement(realm.id);
    } catch {
      // The old realm stays; nothing to rename.
      busy.value = false;
      close();
      return;
    }
    busy.value = false;
    emit('focus-home');
  }
  close();
  emit('rename');
}

function onEnter(el: Element, done: () => void) {
  void fadePopover(el, 'in').then(done, done);
}
function onLeave(el: Element, done: () => void) {
  void fadePopover(el, 'out').then(done, done);
}
</script>

<template>
  <div ref="rootEl" class="settlement-menu">
    <button
      ref="triggerEl"
      type="button"
      class="menu-trigger"
      :class="{ open, 'menu-trigger--touch': props.touch }"
      :aria-haspopup="props.touch ? 'dialog' : 'menu'"
      :aria-expanded="open"
      :title="t('hud.settlementMenu.toggle')"
      @click="toggle"
    >
      <span v-if="islandLine" class="trigger-island">{{ islandLine }}</span>
      <span class="trigger-main">
        <span class="trigger-name">{{ props.name }}</span>
        <svg class="trigger-chevron" :class="{ up: open }" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
        <span v-if="badgeCount > 0" class="trigger-badge" role="img" :aria-label="t('hud.settlementMenu.emptyQueues', { count: badgeCount }, badgeCount)">{{ badgeCount }}</span>
      </span>
    </button>
    <Teleport to="body">
      <Transition v-if="!props.touch" :css="false" @enter="onEnter" @leave="onLeave">
        <div
          v-if="menuOpen"
          ref="menuEl"
          v-phone-hidden="layer.hidden.value"
          class="menu"
          role="menu"
          :aria-label="t('hud.settlementMenu.toggle')"
          :style="menuStyle"
        >
          <RealmPickerPanel
            :islands="picker.islands.value"
            :extended="picker.extended.value"
            :statuses="picker.statuses.value"
            :longhouses="picker.longhouses"
            :busy="busy"
            @pick="pick"
            @centre="centre"
            @rename="rename"
          />
        </div>
      </Transition>
      <div v-else class="sheet-layer">
        <div v-if="sheetOpen" class="sheet-backdrop" @click="close" />
        <PhoneSheet
          v-model:open="sheetOpen"
          :label="t('hud.settlementMenu.toggle')"
          layer-id="realm-picker-sheet"
          data-testid="realm-picker-sheet"
        >
          <RealmPickerSheet
            :islands="picker.islands.value"
            :extended="picker.extended.value"
            :statuses="picker.statuses.value"
            :longhouses="picker.longhouses"
            :busy="busy"
            @pick="pick"
            @centre="centre"
            @rename="rename"
          />
        </PhoneSheet>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* The wrapper is layout-neutral: the dropdown is teleported and positioned from the brand's anchor. */
.settlement-menu {
  display: contents;
}
.menu-trigger {
  appearance: none;
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text);
  font-family: inherit;
  text-align: left;
  line-height: 1.2;
  cursor: pointer;
  pointer-events: auto;
  -webkit-tap-highlight-color: transparent;
}
.menu-trigger:focus-visible {
  outline: 2px solid var(--gold);
  outline-offset: 3px;
  border-radius: 4px;
}
.trigger-island {
  max-width: 100%;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trigger-main {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
}
.trigger-name {
  min-width: 0;
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trigger-chevron {
  flex: none;
  width: 10px;
  height: 6px;
  fill: none;
  stroke: var(--gold);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.trigger-chevron.up {
  transform: rotate(180deg);
}
.trigger-badge {
  flex: none;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  box-sizing: border-box;
  border-radius: 8px;
  background: var(--gold);
  color: #20160a;
  font-size: 11px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
}
/* Phone: the bubble's own size; the tap area reaches past the text to 44px. */
.menu-trigger--touch .trigger-name {
  font-size: 14px;
}
.menu-trigger--touch::after {
  content: '';
  position: absolute;
  inset: -8px -6px;
}
.menu {
  position: fixed;
  z-index: 40;
  box-sizing: border-box;
  max-height: 70vh;
  overflow-y: auto;
  padding: 10px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
  transform-origin: top left;
  pointer-events: auto;
  text-align: left;
}
/* The phone sheet sits in a full-screen layer of its own (the bubble that hosts this picker is hidden while the sheet is open). */
.sheet-layer {
  position: fixed;
  inset: 0;
  z-index: 40;
  pointer-events: none;
}
.sheet-backdrop {
  position: absolute;
  inset: 0;
  pointer-events: auto;
}
.sheet-layer :deep(.phone-sheet) {
  pointer-events: auto;
}
</style>
