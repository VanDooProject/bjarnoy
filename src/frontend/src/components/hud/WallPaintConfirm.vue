<script setup lang="ts">
// Wall painting's confirm dialog (docs/design/quick-build.md): after a Ctrl+drag (or a Shift+drag after a Shift+click pick) it says how many wall hexes the line has and what they
// cost together, and asks for the order. Pinned under the line's lowest hex with useMapAnchor, the way BuildRefusalChip is; the ghosts
// stay on the map while it is open. MapView owns Esc and what an answer does; this card only asks. It is always mounted and shows
// while `request` is set, so its leave plays too (docs/design/ui-guidelines.md rule 5): it keeps the last request while it fades out.
// Enter and leave are the HUD chip fade (lib/hud/chipMotion.ts, through the HUD motion gate).
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import ResourceCost from '../ResourceCost.vue';
import { useMapAnchor, type MapAnchorRenderer } from '../../composables/useMapAnchor';
import type { AxialCoord } from '../../lib/hex/coords';
import type { MessageSchema } from '../../i18n/schema';
import type { RingCost } from '../../lib/map/ringAvailability';
import { fadeChip } from '../../lib/hud/chipMotion';

export interface WallPaintRequest {
  /** The hex the card hangs under: the line's lowest hex on screen. */
  coord: AxialCoord;
  /** The number of wall hexes that would be ordered. */
  count: number;
  /** Their cost added up. */
  cost: RingCost;
}

const props = defineProps<{
  renderer: MapAnchorRenderer | null | undefined;
  /** What to ask; null: no card. */
  request: WallPaintRequest | null;
}>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const el = ref<HTMLElement | null>(null);
const shown = ref<WallPaintRequest | null>(props.request);
watch(
  () => props.request,
  (request) => {
    if (request) shown.value = request;
  },
);
useMapAnchor(el, () => props.renderer, () => shown.value?.coord);

function onEnter(node: Element, done: () => void) {
  void fadeChip(node, 'in').then(done, done);
}
function onLeave(node: Element, done: () => void) {
  void fadeChip(node, 'out').then(done, done);
}
</script>

<template>
  <Transition :css="false" @enter="onEnter" @leave="onLeave">
    <div v-if="request && shown" ref="el" class="wall-confirm" role="dialog" :aria-label="t('hud.wallPaint.title', { count: shown.count }, shown.count)" data-testid="wall-paint-confirm">
      <p class="wall-confirm__title" data-testid="wall-paint-title">{{ t('hud.wallPaint.title', { count: shown.count }, shown.count) }}</p>
      <div class="wall-confirm__cost">
        <span class="wall-confirm__label">{{ t('hud.wallPaint.cost') }}</span>
        <ResourceCost :cost="shown.cost" round="ceil" />
      </div>
      <div class="wall-confirm__buttons">
        <button type="button" class="wall-confirm__button wall-confirm__button--confirm" data-testid="wall-paint-confirm-button" @click="emit('confirm')">
          {{ t('hud.wallPaint.confirm') }}
        </button>
        <button type="button" class="wall-confirm__button" data-testid="wall-paint-cancel-button" @click="emit('cancel')">
          {{ t('hud.wallPaint.cancel') }}
        </button>
      </div>
      <p class="wall-confirm__hint">{{ t('hud.wallPaint.hint') }}</p>
    </div>
  </Transition>
</template>

<style scoped>
/* `--anchor-x/-y` are the hex centre (written by useMapAnchor); the card hangs just under it, centred (no transform: the fade owns it)
   and kept clear of the screen edges. Above the ring (z 30) and the refusal chip (z 36). The same look as the map's hover tooltip and
   the ring's card: panel colours, square edges, the light shadow. */
.wall-confirm {
  position: absolute;
  left: calc(clamp(124px, var(--anchor-x, 50%), calc(100vw - 124px)) - 108px);
  top: calc(var(--anchor-y, 50%) + 30px);
  z-index: 37;
  box-sizing: border-box;
  width: 216px;
  padding: 10px 14px 8px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55);
  color: var(--text);
}
.wall-confirm__title {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 600;
}
.wall-confirm__cost {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}
.wall-confirm__label {
  color: var(--muted);
}
.wall-confirm__buttons {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.wall-confirm__button {
  flex: 1;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid var(--panel-border);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.wall-confirm__button:hover,
.wall-confirm__button:focus-visible {
  border-color: var(--gold);
}
.wall-confirm__button--confirm {
  border-color: var(--gold);
  color: var(--gold);
  font-weight: 600;
}
.wall-confirm__hint {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--muted);
  text-align: center;
}
</style>
