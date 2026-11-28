<script setup lang="ts">
// The ring menu's Upgrade card (RingCardPanel, the panel the ring itself draws) for a Lumberjack going from level 3 to 4,
// built like the map builds it: the availability comes from `computeAvailability`, and the Premium lines (waiting queue, the
// time until it can be paid, the quick upgrade hint) come out of it the way they do in the game.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../../i18n/schema';
import { buildingName } from '../../../i18n/catalogueNames';
import { buildingArt } from '../../../lib/map/buildingArt';
import { computeAvailability, type RingCost, type RingStock } from '../../../lib/map/ringAvailability';
import { formatBuildTime } from '../../../lib/map/ringCatalogue';
import { CARD_W } from '../../../lib/map/ringLayout';
import { BUILD_QUEUE_MIN_WAITING } from '../../../lib/docs/premiumDocs';
import RingCardPanel from '../../hud/RingCardPanel.vue';
import type { RingCard } from '../../hud/RingMenu.vue';

const props = defineProps<{
  premium: boolean;
  /** `slots`: every construction slot is busy. `short`: the wood is not there yet. */
  scenario: 'slots' | 'short';
  /** What level 4 costs and how long it takes, from the building catalogue. */
  cost: RingCost;
  buildSeconds: number;
}>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const SHORT_WOOD = 15;
const WOOD_PER_HOUR = 30;
const full = (): RingStock => ({ wood: props.cost.wood ?? 0, stone: props.cost.stone ?? 0, food: props.cost.food ?? 0, iron: props.cost.iron ?? 0 });

const card = computed<RingCard>(() => {
  const stock = full();
  const slots = props.scenario === 'slots';
  const availability = computeAvailability({
    cost: props.cost,
    available: slots ? stock : { ...stock, wood: stock.wood - SHORT_WOOD },
    rates: { wood: WOOD_PER_HOUR, stone: 0, food: 0, iron: 0 },
    storageCap: { wood: 5000, stone: 5000, food: 5000, iron: 5000 },
    slotsNeeded: 1,
    // Both slots busy; with Premium one order already waits behind them.
    construction: slots
      ? { slots: 2, slotsUsed: 2, maxWaitingOrders: props.premium ? BUILD_QUEUE_MIN_WAITING : 0, waitingOrders: props.premium ? 1 : 0 }
      : { slots: 2, slotsUsed: 0, maxWaitingOrders: props.premium ? BUILD_QUEUE_MIN_WAITING : 0, waitingOrders: 0 },
    queue: slots ? [{ state: 'building', completesInSeconds: 252 }, { state: 'building', completesInSeconds: 610 }] : [],
    locked: false,
    premium: props.premium,
  });
  return {
    title: t('hud.ringMenu.card.upgradeTitle', { level: 4 }),
    sub: t('hud.ringMenu.card.upgradeSub', { building: buildingName('lumberjack'), from: 3, to: 4 }),
    cost: props.cost,
    time: formatBuildTime(props.buildSeconds),
    art: buildingArt('lumberjack', 4),
    okBadge: null,
    availability,
    holdHint: props.premium ? t('hud.quickUpgrade.holdHint') : undefined,
  };
});
</script>

<template>
  <RingCardPanel :card="card" :style="{ position: 'relative', width: `${CARD_W}px`, maxWidth: '100%' }" />
</template>
