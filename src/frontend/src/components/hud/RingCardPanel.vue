<script setup lang="ts">
// The read-out card of the ring menu: a buildable thing (a building, an upgrade, a raze) with its cost, time, output and
// what stops it right now (progression locks, missing resources, slots, the premium waiting queue). The ring owns when and
// where it shows; this component only turns a `RingCard` into the panel, so the same panel can be shown anywhere (the
// Premium docs page draws it with demo data).
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import AtlasSprite from '../AtlasSprite.vue';
import BuildingOutputText from './BuildingOutputText.vue';
import ResourceCost from '../ResourceCost.vue';
import type { BuildingOutput } from '../../lib/map/buildingEconomy';
import type { ArtRef } from '../../lib/map/buildingArt';
import type { MessageSchema } from '../../i18n/schema';
import { resourceName } from '../../i18n/catalogueNames';
import { formatBuildTime } from '../../lib/map/ringCatalogue';
import type { RingDock } from '../../lib/map/ringDock';
import type { RingCard } from './RingMenu.vue';

const props = withDefaults(
  defineProps<{
    card: RingCard;
    /** Spendable stock, used to mark a cost the player can't afford when the card carries no `availability` of its own. */
    stock?: { wood: number; stone: number; food: number; iron: number };
    /** Why the last action was refused; listed with the card's other reasons. */
    error?: string | null;
    /** Touch: what a second tap on the armed bubble does. */
    tapHint?: string;
    /** Phone layout: dock the card to a screen edge. */
    dock?: RingDock | null;
  }>(),
  { stock: undefined, error: null, tapHint: undefined, dock: null },
);

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const RESOURCE_KEYS = ['wood', 'stone', 'food', 'iron'] as const;
type ResourceKey = (typeof RESOURCE_KEYS)[number];

type Tone = 'lock' | 'wait' | 'queue';
interface CardView {
  title: string;
  sub?: string;
  art?: ArtRef;
  badge?: { text: string; tone: 'ok' | Tone };
  chips: { key: ResourceKey; amount: number; short: boolean }[];
  cost: Partial<Record<ResourceKey, number>>;
  shortKeys: Partial<Record<ResourceKey, boolean>>;
  time?: string;
  timeLabel?: string;
  refundChips: { key: ResourceKey; amount: number }[];
  refundCost: Partial<Record<ResourceKey, number>>;
  gives?: string;
  givesOutput?: BuildingOutput;
  givesTotal?: string;
  warning?: string;
  statuses: { text: string; tone: Tone }[];
  /** Touch: "Tap X again to build" — only while the shown item is armed and committable. */
  tapHint?: string;
  holdHint?: string;
}

function resourceList(shortfall: Partial<Record<(typeof RESOURCE_KEYS)[number], number>>): string {
  return RESOURCE_KEYS.filter((key) => shortfall[key])
    .map((key) => `${shortfall[key]} ${resourceName(key)}`)
    .join(' · ');
}

const cardView = computed<CardView>(() => {
  const card = props.card;
  const a = card.availability;
  const locks = card.locks ?? [];
  const chips = RESOURCE_KEYS.filter((key) => !!card.cost?.[key]).map((key) => ({
    key,
    // Upgrade costs scale by a fractional factor; show what the player has to have, rounded up.
    amount: Math.ceil(card.cost![key]!),
    short: a ? !!a.shortfall[key] : !!props.stock && card.cost![key]! > props.stock[key],
  }));

  const statuses: CardView['statuses'] = locks.map((text) => ({ text, tone: 'lock' as const }));
  const resourcesShort = !!a && Object.keys(a.shortfall).length > 0;
  if (a && resourcesShort) {
    const resources = resourceList(a.shortfall);
    statuses.push({
      text:
        a.resourcesReadyInSeconds === null
          ? t('hud.ringMenu.card.needResources', { resources })
          : t('hud.ringMenu.card.needResourcesIn', { resources, time: formatBuildTime(a.resourcesReadyInSeconds) }),
      tone: 'wait',
    });
  }
  if (a?.slots.short) {
    if (a.queue.hasRoom && !resourcesShort) {
      statuses.push({
        text: t('hud.ringMenu.card.willQueue', { waiting: a.queue.waiting, max: a.queue.max }),
        tone: 'queue',
      });
    } else if (a.queue.locked) {
      statuses.push({ text: t('hud.ringMenu.card.queueLocked'), tone: 'wait' });
    } else {
      const params = { needed: a.slots.needed, free: a.slots.free, total: a.slots.total };
      statuses.push({
        text:
          a.nextSlotFreeInSeconds === null
            ? t('hud.ringMenu.card.needSlots', params, a.slots.needed)
            : t('hud.ringMenu.card.needSlotsNext', { ...params, time: formatBuildTime(a.nextSlotFreeInSeconds) }, a.slots.needed),
        tone: 'wait',
      });
      if (a.queue.max > 0 && !a.queue.hasRoom) {
        statuses.push({ text: t('hud.ringMenu.card.queueFull', { waiting: a.queue.waiting, max: a.queue.max }), tone: 'wait' });
      }
    }
  }

  let badge: CardView['badge'];
  if (locks.length) badge = { text: locks[0].toUpperCase(), tone: 'lock' };
  else if (resourcesShort) badge = { text: t('hud.ringMenu.card.badgeNoResources').toUpperCase(), tone: 'wait' };
  else if (a?.queue.locked) badge = { text: t('hud.ringMenu.card.badgeQueueLocked').toUpperCase(), tone: 'wait' };
  else if (a?.state === 'waiting') badge = { text: t('hud.ringMenu.card.badgeNoSlot').toUpperCase(), tone: 'wait' };
  else if (card.okBadge !== null) badge = { text: card.okBadge ?? t('hud.ringMenu.buildableHere'), tone: 'ok' };

  return {
    title: card.title,
    sub: card.sub,
    art: card.art,
    badge,
    chips,
    cost: card.cost ?? {},
    shortKeys: Object.fromEntries(chips.map((c) => [c.key, c.short])),
    time: card.time,
    timeLabel: card.timeLabel,
    refundCost: card.refund ?? {},
    refundChips: RESOURCE_KEYS.filter((key) => !!card.refund?.[key]).map((key) => ({ key, amount: Math.floor(card.refund![key]!) })),
    gives: card.gives,
    givesOutput: card.givesOutput,
    givesTotal: card.givesTotal,
    warning: card.warning,
    statuses,
    tapHint: props.tapHint,
    holdHint: card.holdHint,
  };
});
</script>

<template>
  <div
    class="ring-card"
    :class="dock ? ['docked', `docked-${dock}`] : []"
    data-testid="ring-card"
    :data-dock="dock ?? undefined"
  >
    <div class="card-art">
      <AtlasSprite v-if="cardView.art?.kind === 'atlas'" :frame="cardView.art.frame" class="card-art-img" />
      <img v-else-if="cardView.art?.kind === 'png'" class="card-art-img" :src="cardView.art.url" alt="" />
      <div class="card-head">
        <span class="card-name">{{ cardView.title }}</span>
        <span v-if="cardView.sub" class="card-sub">{{ cardView.sub }}</span>
        <span v-if="cardView.badge" class="card-badge" :class="cardView.badge.tone">{{ cardView.badge.text }}</span>
      </div>
    </div>
    <dl class="card-rows">
      <template v-if="cardView.chips.length">
        <dt>{{ t('hud.ringMenu.cost') }}</dt>
        <dd class="cost">
          <ResourceCost :cost="cardView.cost" :short="cardView.shortKeys" round="ceil" />
        </dd>
      </template>
      <template v-if="cardView.time">
        <dt>{{ cardView.timeLabel ?? t('hud.ringMenu.buildTime') }}</dt>
        <dd>{{ cardView.time }}</dd>
      </template>
      <template v-if="cardView.refundChips.length">
        <dt>{{ t('hud.ringMenu.refund') }}</dt>
        <dd class="cost" data-testid="ring-card-refund">
          <ResourceCost :cost="cardView.refundCost" round="floor" />
        </dd>
      </template>
      <template v-if="cardView.gives">
        <dt>{{ t('hud.ringMenu.gives') }}</dt>
        <dd>
          <BuildingOutputText v-if="cardView.givesOutput" :output="cardView.givesOutput" /><template v-else>{{ cardView.gives }}</template><span v-if="cardView.givesTotal" class="gives-total" data-testid="ring-card-total"> · {{ cardView.givesTotal }}</span>
        </dd>
      </template>
    </dl>
    <p v-if="cardView.warning" class="card-warning" data-testid="ring-card-warning">{{ cardView.warning }}</p>
    <ul v-if="cardView.statuses.length || error" class="card-status" data-testid="ring-card-status">
      <li v-for="status in cardView.statuses" :key="status.text" :class="status.tone">{{ status.text }}</li>
      <li v-if="error" class="lock" data-testid="ring-error">{{ error }}</li>
    </ul>
    <p v-if="cardView.tapHint" class="card-tap-hint" data-testid="ring-tap-hint">
      <i class="tap-bubble" aria-hidden="true" />{{ cardView.tapHint }}
    </p>
    <div v-else-if="!(cardView.statuses.length || error || cardView.holdHint)" class="card-foot" />
    <p v-if="cardView.holdHint" class="card-hold-hint" data-testid="ring-hold-hint">
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5 6 3l3.5 3.5M2.5 10 6 6.5 9.5 10" /></svg>
      {{ cardView.holdHint }}
    </p>
  </div>
</template>

<style scoped>
.ring-card {
  position: absolute;
  /* The card is an informational read-out that happens to sit next to the
     bubbles, so it must never swallow a click aimed at one — building is a
     click on the bubble itself. The card carries no button of its own. */
  pointer-events: none;
  overflow: hidden;
  /* Same look as the map's hover tooltip (HexTooltip.vue): .panel colours,
     square edges, the light shadow. */
  border-radius: 0;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55);
  color: var(--text);
}
.card-art {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px 8px;
  border-bottom: 1px solid var(--panel-border);
}
.card-art-img {
  width: 40px;
  max-height: 64px;
  object-fit: contain;
  flex: none;
}
.card-head {
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.card-name {
  font-size: 15px;
  font-weight: 600;
}
.card-sub {
  margin-top: 2px;
  font-size: 12px;
  font-weight: 400;
  color: var(--muted);
}
.card-badge {
  margin-top: 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--food);
}
.card-warning {
  margin: 8px 14px 0;
  font-size: 12px;
  line-height: 1.35;
  color: var(--gold);
}
.card-badge.lock {
  color: var(--rival);
}
.card-badge.wait {
  color: #ffb347;
}
.card-badge.queue {
  color: var(--gold);
}
.card-rows {
  margin: 0;
  padding: 8px 14px 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  row-gap: 4px;
  column-gap: 10px;
  font-size: 12px;
}
.card-rows dt {
  color: var(--muted);
  font-weight: 400;
  /* "Build time" is a two-word label in a shrink-to-fit column — without this
     it breaks across two lines as soon as a value on another row is wide. */
  white-space: nowrap;
}
.card-rows dd {
  margin: 0;
  color: var(--text);
  font-weight: 500;
  text-align: right;
}
/* Four resources must not run past the card's edge: the chips wrap instead. */
.card-rows dd.cost {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 2px 10px;
}
.card-foot {
  height: 12px;
}
.card-hold-hint {
  margin: 0;
  padding: 8px 14px 10px;
  display: flex;
  align-items: center;
  gap: 7px;
  border-top: 1px solid var(--panel-border);
  font-size: 11.5px;
  line-height: 1.3;
  color: var(--gold);
}
.card-hold-hint svg {
  flex: none;
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.card-tap-hint {
  margin: 0;
  padding: 8px 14px 10px;
  display: flex;
  align-items: center;
  gap: 7px;
  border-top: 1px solid var(--panel-border);
  font-size: 12px;
  font-weight: 600;
  color: var(--gold);
}
/* A tiny bubble with the armed ring: "this bubble, again". Not a button. */
.tap-bubble {
  width: 12px;
  height: 12px;
  flex: none;
  border-radius: 50%;
  background: rgba(8, 18, 26, 0.9);
  box-shadow: 0 0 0 2px var(--gold);
}
/* Phone layout: the card docks to a screen edge (lib/map/ringDock.ts). The
   --hud-inset-* variables come from MapView's root and keep it clear of the
   HUD bar wherever it is docked; env() keeps it clear of notches. */
.ring-card.docked-bottom {
  left: calc(8px + env(safe-area-inset-left, 0px));
  right: calc(8px + env(safe-area-inset-right, 0px));
  bottom: calc(var(--hud-inset-bottom, 0px) + 8px + env(safe-area-inset-bottom, 0px));
  max-height: 260px;
}
.ring-card.docked-left,
.ring-card.docked-right {
  top: calc(var(--hud-inset-top, 0px) + 8px + env(safe-area-inset-top, 0px));
  bottom: calc(var(--hud-inset-bottom, 0px) + 8px + env(safe-area-inset-bottom, 0px));
  width: 248px;
}
.ring-card.docked-left {
  left: calc(var(--hud-inset-left, 0px) + 8px + env(safe-area-inset-left, 0px));
}
.ring-card.docked-right {
  right: calc(8px + env(safe-area-inset-right, 0px));
}
.card-status {
  list-style: none;
  margin: 0;
  padding: 8px 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
}
.card-status .lock {
  color: var(--rival);
}
.card-status .wait {
  color: #ffb347;
}
.card-status .queue {
  color: var(--gold);
}
.gives-total {
  color: var(--muted);
  font-weight: 400;
}
@media (max-width: 768px), (max-height: 500px) {
  .gives-total {
    display: none;
  }
}
</style>
