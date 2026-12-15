<script setup lang="ts">
// A small dialog over an open window (the "Share to" dialog, the "Report message" dialog): teleported to <body> so the window
// beneath hides (inert) while it is open on a phone, focus moves into it when it opens and back to where it was when it closes,
// Tab stays inside, and Escape closes only this dialog (a document-level listener while it is open, so the window below never
// sees the key). Fades in and out unless the HUD motion setting is off. The one implementation every nested dialog uses.
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { usePhoneLayer, vPhoneHidden } from '../../composables/usePhoneLayer';
import { motionPreferences } from '../../lib/perf/motionPreferences';

const props = defineProps<{ open: boolean; label: string }>();
/** `close`: the player asks to close it (Escape, backdrop); `closed`: it has gone, after its fade out. */
const emit = defineEmits<{ close: []; closed: [] }>();

const layer = usePhoneLayer(computed(() => props.open));
const dialogEl = ref<HTMLElement | null>(null);
const animate = computed(() => motionPreferences.hudEnabled);
let returnFocus: HTMLElement | null = null;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key !== 'Tab' || !dialogEl.value) return;
  const items = [...dialogEl.value.querySelectorAll<HTMLElement>(FOCUSABLE)];
  if (items.length === 0) {
    event.preventDefault();
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialogEl.value.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialogEl.value.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener('keydown', onKeydown, true);
      await nextTick();
      (dialogEl.value?.querySelector<HTMLElement>(FOCUSABLE) ?? dialogEl.value)?.focus();
    } else {
      document.removeEventListener('keydown', onKeydown, true);
      returnFocus?.focus?.();
      returnFocus = null;
    }
  },
  { immediate: true },
);
onUnmounted(() => document.removeEventListener('keydown', onKeydown, true));
</script>

<template>
  <Teleport to="body">
    <Transition :css="animate" name="nested-dialog" @after-leave="emit('closed')">
      <div v-if="open" v-phone-hidden="layer.hidden.value" class="nested-backdrop" @click.self="emit('close')">
        <div ref="dialogEl" class="nested-dialog" role="dialog" aria-modal="true" :aria-label="label" tabindex="-1">
          <slot />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.nested-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  /* Above RouteModal's own backdrop (z-index 60). */
  z-index: 70;
}
.nested-dialog {
  /* Solid: the map's labels (the realm badge) must not read through a dialog's text. */
  background: var(--panel-bg-solid);
  border: 1px solid var(--panel-border);
  border-radius: 12px;
  padding: 18px;
  width: min(420px, 100%);
  max-height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  color: var(--text);
}
.nested-dialog:focus {
  outline: none;
}
.nested-dialog-enter-active,
.nested-dialog-leave-active {
  transition: opacity 0.15s ease;
}
.nested-dialog-enter-active .nested-dialog,
.nested-dialog-leave-active .nested-dialog {
  transition: transform 0.15s ease;
}
.nested-dialog-enter-from,
.nested-dialog-leave-to {
  opacity: 0;
}
.nested-dialog-enter-from .nested-dialog,
.nested-dialog-leave-to .nested-dialog {
  transform: translateY(8px);
}
</style>
