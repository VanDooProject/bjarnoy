<script setup lang="ts">
// The ring menu of army markers: the one RingMenu, with an army's bubbles instead of a tile's. A click on a marker opens it (MapView).
//  - Our own army: Field order, Halt, Recall (the same actions and gating as ArmyDetail's buttons) and Tile.
//  - A foreign army: Send army here (what the tile ring's bubble does for that hex) and Tile.
//  - Several markers under the click: the hub says how many and each army is one bubble; picking one swaps to its ring, the hub (or
//    Escape) goes back up to the list.
// The army's info card (ArmyInfoCard) stands beside the ring the whole time. What the actions do to the map (the send picker, a field
// order draft, the tile's own ring) is up to MapView: this component only emits them.
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../../stores/world';
import { useUnitCatalogueStore } from '../../stores/unitCatalogue';
import { useArmyRows } from '../../composables/useArmyRows';
import { useArmyOrders } from '../../composables/useArmyOrders';
import { useArmyFoundingOffers } from '../../composables/useArmyFoundingOffers';
import { armyStacksAreFleet, armyStacksSize } from '../../lib/units/armyDispatch';
import type { Rect } from '../../lib/map/ringLayout';
import type { MessageSchema } from '../../i18n/schema';
import ArmyInfoCard from './ArmyInfoCard.vue';
import RingMenu, { type RingAction } from './RingMenu.vue';

const props = defineProps<{
  x: number;
  y: number;
  scale: number;
  /** The armies under the click, topmost first. */
  armyIds: string[];
  bounds: Rect;
  cardBounds: Rect;
}>();
const emit = defineEmits<{
  close: [];
  /** Opens the normal tile ring for the hex under the click, in place of this one. */
  tile: [];
  'send-here': [armyId: string];
  'field-order': [armyId: string];
  /** One army was picked from the list of several. */
  choose: [armyId: string];
  outsidePointerDown: [event: PointerEvent];
  footprint: [circle: { x: number; y: number; r: number }];
}>();

const world = useWorldStore();
const unitCatalogue = useUnitCatalogueStore();
const rows = useArmyRows();
const { isRecalling, isHalting, isBusy, recall, halt, refusalFor } = useArmyOrders();
const { offersFor, startOffer } = useArmyFoundingOffers();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

/** The army whose own ring is showing; null while the list of several is. */
const chosenId = ref<string | null>(props.armyIds.length === 1 ? props.armyIds[0] : null);
watch(
  () => props.armyIds.join('|'),
  () => {
    chosenId.value = props.armyIds.length === 1 ? props.armyIds[0] : null;
  },
);

interface Described {
  id: string;
  own: boolean;
  isFleet: boolean;
  relation: 'mine' | 'guild' | 'treaty' | 'rival';
  size: string;
  sizeLabel: string;
}
function describe(id: string): Described | null {
  const own = world.armies.find((a) => a.id === id);
  const foreign = own ? undefined : world.foreignArmies.find((a) => a.id === id);
  const stacks = own?.stacks ?? foreign?.stacks;
  if (!stacks) return null;
  const size = armyStacksSize(stacks, unitCatalogue.byType);
  const men = size.men > 0;
  return {
    id,
    own: !!own,
    isFleet: foreign?.isFleet ?? armyStacksAreFleet(stacks, unitCatalogue.byType),
    relation: foreign?.relation ?? 'mine',
    size: String(men ? size.men : size.ships),
    sizeLabel: men ? t('hud.armyCard.men', { count: size.men }, size.men) : t('hud.armyCard.ships', { count: size.ships }, size.ships),
  };
}
const armies = computed(() => props.armyIds.map(describe).filter((a): a is Described => a !== null));
const chosen = computed(() => (chosenId.value ? (armies.value.find((a) => a.id === chosenId.value) ?? null) : null));
const row = computed(() => rows.value.find((r) => r.id === chosenId.value) ?? null);

const isOwn = (a: Described) => a.own || a.relation === 'mine';
const titleOf = (a: Described) =>
  isOwn(a)
    ? t(a.isFleet ? 'hud.armyCard.yourFleet' : 'hud.armyCard.yourArmy')
    : t(`hud.armyCard.${a.isFleet ? 'fleetOf' : 'armyOf'}.${a.relation}`);

const actions = computed<RingAction[]>(() => {
  const army = chosen.value;
  if (!army) {
    return armies.value.map((a) => ({ id: `army:${a.id}`, label: t('hud.armyRing.pick', { who: t(`hud.armyRing.who.${a.relation}`), size: a.size }) }));
  }
  const list: RingAction[] = [];
  const r = row.value;
  if (army.own && r) {
    if (r.canFieldOrder) {
      list.push({
        id: 'field-order',
        label: r.fieldOrderLabel,
        disabled: r.fieldOrderLocked,
        state: r.fieldOrderLocked ? 'locked' : undefined,
        hint: r.fieldOrderLocked ? t('hud.armyPanel.premiumRedirectTitle') : undefined,
      });
    }
    // Standing on a hex where it can found or set up a camp: the tile ring's bubbles, for this army.
    for (const offer of offersFor(army.id)) {
      list.push({ id: `found:${offer.id}`, label: offer.label, disabled: offer.disabled, hint: offer.hint });
    }
    if (r.canHalt) {
      list.push({ id: 'halt', label: isHalting(army.id) ? t('hud.armyPanel.halting') : t('hud.armyPanel.halt'), disabled: isBusy(army.id) });
    }
    if (r.canRecall) {
      list.push({ id: 'recall', label: isRecalling(army.id) ? t('hud.armyPanel.recalling') : t('hud.armyPanel.recall'), color: 'var(--rival)', disabled: isBusy(army.id) });
    }
  } else if (!army.own) {
    list.push({ id: 'send-here', label: t('hud.ringMenu.actions.sendArmyHere') });
  }
  list.push({ id: 'tile', label: t('hud.armyRing.tile') });
  return list;
});

const hubLabel = computed(() => (chosen.value ? titleOf(chosen.value) : t('hud.armyRing.several', { count: armies.value.length }, armies.value.length)));
const hubSub = computed(() => chosen.value?.sizeLabel ?? '');
// Our own army's card has the trip and the food in it, a foreign one's only its units.
const sideCardSize = computed(() => (chosen.value ? { w: 232, h: chosen.value.own ? 236 : 150 } : undefined));
const error = computed(() => (chosenId.value ? refusalFor(chosenId.value) : null));

async function onSelect(id: string) {
  if (id.startsWith('army:')) {
    chosenId.value = id.slice('army:'.length);
    emit('choose', chosenId.value);
    return;
  }
  const armyId = chosenId.value;
  if (!armyId) return;
  if (id.startsWith('found:')) {
    const offer = offersFor(armyId).find((o) => `found:${o.id}` === id);
    if (offer && !offer.disabled) {
      emit('close');
      startOffer(offer);
    }
    return;
  }
  switch (id) {
    case 'tile':
      emit('tile');
      return;
    case 'send-here':
      emit('send-here', armyId);
      return;
    case 'field-order':
      emit('field-order', armyId);
      return;
    case 'halt':
    case 'recall':
      // The ring stays up while the request runs: a refusal shows in it. Once the order is taken there is nothing left to do here.
      await (id === 'halt' ? halt(armyId) : recall(armyId));
      if (!refusalFor(armyId)) emit('close');
      return;
  }
}

/** The hub and Escape go up one level: from one army back to the list of several, from the list (or a lone army) out. */
function onClose() {
  if (chosenId.value && props.armyIds.length > 1) {
    chosenId.value = null;
    return;
  }
  emit('close');
}
</script>

<template>
  <RingMenu
    :x="x"
    :y="y"
    :scale="scale"
    :actions="actions"
    :hub-label="hubLabel"
    :hub-sub="hubSub"
    free-top
    :side-card-size="sideCardSize"
    :bounds="bounds"
    :card-bounds="cardBounds"
    :error="error"
    data-testid="army-ring"
    @select="onSelect"
    @close="onClose"
    @outside-pointer-down="emit('outsidePointerDown', $event)"
    @footprint="emit('footprint', $event)"
  >
    <template #side>
      <ArmyInfoCard v-if="chosenId" :army-id="chosenId" />
    </template>
  </RingMenu>
</template>
