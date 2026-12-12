<script setup lang="ts">
// The one place an army's info is laid out as a card: the desktop hover card beside a marker, the card standing beside the army
// ring, and the phone sheet of a foreign army. Looks like the tile tooltip (HexTooltip.vue). `armyId` names one of our own armies
// (the same row the Armies panel shows, so the numbers match: `useArmyRows`) or a foreign one marching in our sight (its owner's
// relation colour, exact units, a heading; its mission and target are not ours to see). The caller positions it.
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../../stores/world';
import { useUnitCatalogueStore } from '../../stores/unitCatalogue';
import { useArmyRows } from '../../composables/useArmyRows';
import { armyStacksAreFleet, armyStacksSize, isArmyHeadingHome } from '../../lib/units/armyDispatch';
import { armyCompassHeading } from '../../lib/map/armyHeading';
import { unitName } from '../../i18n/catalogueNames';
import type { MessageSchema } from '../../i18n/schema';
import UnitIcon from '../UnitIcon.vue';
import ArmyTimelineBar from './ArmyTimelineBar.vue';

const props = withDefaults(defineProps<{ armyId: string; layout?: 'card' | 'sheet' }>(), { layout: 'card' });

const world = useWorldStore();
const unitCatalogue = useUnitCatalogueStore();
const rows = useArmyRows();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const own = computed(() => world.armies.find((a) => a.id === props.armyId) ?? null);
const row = computed(() => rows.value.find((r) => r.id === props.armyId) ?? null);
const foreign = computed(() => world.foreignArmies.find((a) => a.id === props.armyId) ?? null);

const stacks = computed(() => (own.value?.stacks ?? foreign.value?.stacks ?? []).filter((s) => s.count > 0));
const isFleet = computed(() => foreign.value?.isFleet ?? armyStacksAreFleet(stacks.value, unitCatalogue.byType));
const size = computed(() => armyStacksSize(stacks.value, unitCatalogue.byType));
const total = computed(() =>
  size.value.men > 0
    ? t('hud.armyCard.men', { count: size.value.men }, size.value.men)
    : t('hud.armyCard.ships', { count: size.value.ships }, size.value.ships),
);

/** 'mine' (an army of another of our realms) reads as ours; the three others as their owner's relation. */
const relation = computed(() => foreign.value?.relation ?? 'mine');
const title = computed(() => {
  if (own.value || relation.value === 'mine') return t(isFleet.value ? 'hud.armyCard.yourFleet' : 'hud.armyCard.yourArmy');
  return t(`hud.armyCard.${isFleet.value ? 'fleetOf' : 'armyOf'}.${relation.value}`);
});
const dotColor = computed(() => {
  switch (relation.value) {
    case 'guild':
      return 'var(--realm-guild)';
    case 'treaty':
      return 'var(--realm-treaty)';
    case 'rival':
      return foreign.value ? 'var(--rival)' : 'var(--realm-own)';
    default:
      return 'var(--realm-own)';
  }
});

/** Where our army is going or what it is doing there; null when it stands at home. */
const targetLine = computed<{ text: string; stranded: boolean } | null>(() => {
  const army = own.value;
  if (!army) return null;
  const now = Date.now();
  const nameOf = (id: string | null) => (id ? world.model.getSettlement(id)?.name ?? null : null);
  if (army.movement?.isStranded) return { text: t('hud.armyStatus.cannotGetHome'), stranded: true };
  if (army.supporting) {
    const host = nameOf(army.targetSettlementId);
    return { text: host ? t('hud.armyCard.guestAt', { name: host }) : t('hud.armyStatus.supporting'), stranded: false };
  }
  if (army.atHome) return null;
  if (isArmyHeadingHome(army, now)) {
    const home = nameOf(army.settlementId);
    return { text: home ? t('hud.armyCard.returningTo', { name: home }) : t('hud.armyStatus.returning'), stranded: false };
  }
  const target = nameOf(army.targetSettlementId);
  if (target) return { text: t('hud.armyCard.toTarget', { name: target }), stranded: false };
  const path = army.movement?.path;
  const end = path && path.length > 0 ? path[path.length - 1] : null;
  return end ? { text: t('hud.armyCard.toHex', { q: end.q, r: end.r }), stranded: false } : { text: row.value?.status ?? '', stranded: false };
});

const heading = computed(() => {
  const army = foreign.value;
  if (!army) return null;
  void world.hud.tick; // the direction follows the march from step to step
  const direction = armyCompassHeading(army.movement, Date.now());
  const verb = army.isFleet ? 'sailing' : 'marching';
  return direction ? t(`hud.armyCard.${verb}.${direction}`) : t('hud.armyCard.standing');
});
</script>

<template>
  <div v-if="own && row" class="army-card" :class="`is-${layout}`" data-testid="army-info-card" data-kind="own">
    <div class="tr">
      <span class="t"><i class="dot" :style="{ background: dotColor }" />{{ title }}</span>
      <span v-if="row.mission" class="tag" data-testid="army-card-mission">{{ row.mission }}</span>
    </div>
    <div v-if="targetLine" class="sub" :class="{ 'is-stranded': targetLine.stranded }" data-testid="army-card-target">{{ targetLine.text }}</div>
    <div class="sep" />
    <div class="units" data-testid="army-card-units">
      <span v-for="s in stacks" :key="s.unit" class="u" :title="unitName(s.unit)"><UnitIcon :unit="s.unit" :size="14" />{{ s.count }}</span>
      <span class="total" data-testid="army-card-total">{{ total }}</span>
    </div>
    <template v-if="row.eta">
      <div class="eta" :class="`tone-${row.tone}`" data-testid="army-card-eta">{{ row.eta }}</div>
      <ArmyTimelineBar v-if="row.timeline" :timeline="row.timeline" size="thin" />
    </template>
    <dl class="rows">
      <dt>{{ t('hud.armyCard.provisions') }}</dt>
      <dd>{{ Math.floor(own.provisions) }}</dd>
      <dt>{{ t('hud.armyCard.upkeep') }}</dt>
      <dd>{{ t('hud.armyCard.upkeepValue', { perHour: Math.round(own.totalUpkeepPerHour) }) }}</dd>
    </dl>
  </div>
  <div v-else-if="foreign" class="army-card" :class="`is-${layout}`" data-testid="army-info-card" data-kind="foreign">
    <div class="tr">
      <span class="t"><i class="dot" :style="{ background: dotColor }" />{{ title }}</span>
    </div>
    <div class="sub" data-testid="army-card-heading">{{ heading }}</div>
    <div class="sep" />
    <div class="units" data-testid="army-card-units">
      <span v-for="s in stacks" :key="s.unit" class="u" :title="unitName(s.unit)"><UnitIcon :unit="s.unit" :size="14" />{{ s.count }}</span>
      <span class="total" data-testid="army-card-total">{{ total }}</span>
    </div>
    <div class="unknown" data-testid="army-card-unknown">{{ t('hud.armyCard.unknownIntent') }}</div>
  </div>
</template>

<style scoped>
.army-card {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  /* Square corners and a small shadow like the tile tooltip: it is re-rastered as the pointer moves. */
  border-radius: 0;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.55);
  padding: 10px 14px;
  width: 232px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--text);
}
.army-card.is-sheet {
  width: auto;
  background: none;
  border: 0;
  box-shadow: none;
  padding: 0;
  font-size: 14px;
}
.tr {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
}
.t {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  font-size: 15px;
}
.is-sheet .t {
  font-size: 17px;
}
.dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.tag {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--gold);
}
.sub {
  margin-top: 1px;
  font-size: 12px;
  color: var(--muted);
}
.sub.is-stranded {
  color: var(--army-stranded-text);
}
.sep {
  margin: 8px 0;
  border-top: 1px solid var(--panel-border);
}
.units {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  font-weight: 600;
}
.u {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.total {
  margin-left: auto;
  font-weight: 500;
  color: var(--muted);
}
.eta {
  margin: 6px 0 4px;
  font-size: 12px;
}
.eta::first-letter {
  text-transform: uppercase;
}
.eta.tone-march {
  color: var(--army-march-text);
}
.eta.tone-stranded {
  color: var(--army-stranded-text);
}
.rows {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 12px;
  margin: 8px 0 0;
  font-size: 12px;
}
.rows dt {
  color: var(--muted);
}
.rows dd {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.unknown {
  margin-top: 6px;
  font-size: 12px;
  font-style: italic;
  color: var(--muted);
}
</style>
