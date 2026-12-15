<script setup lang="ts">
// The text box docked to a building marker's dial: the rows `rowsFor` picked for the zoom tier (lib/hud/buildingHud.ts), then the
// lines of the armies on the hex (lib/hud/armyHud.ts). With armies, the rows that no longer fit the box's height (its max-height,
// the dial's) are dropped, in their order, and the army lines always show. The chips pill of an army on a hex without a building
// is this box with no rows.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../i18n/schema';
import { buildingName } from '../../i18n/catalogueNames';
import type { HudRequirement, HudRow } from '../../lib/hud/buildingHud';
import { coarseDuration, formatCountdown, formatCountdownShort } from '../../lib/hud/countdown';
import { formatFullNumber } from '../../lib/hud/compactNumber';
import { fitBuildingRows, type ArmyHudLine } from '../../lib/hud/armyHud';
import { RING_RESOURCE_KEYS } from '../../lib/map/ringAvailability';
import { formatBuildTime } from '../../lib/map/ringCatalogue';
import ResourceIcon from '../ResourceIcon.vue';
import BuildingHudIcon from './BuildingHudIcon.vue';
import UnitIcon from '../UnitIcon.vue';

const props = withDefaults(
  defineProps<{
    rows: HudRow[];
    tier: 'near' | 'mid';
    /** The armies on the hex, one line each, at the foot of the box. */
    army?: readonly ArmyHudLine[] | null;
    /** Levels only: each army line is the owner dot and the army's total. */
    armyCompact?: boolean;
  }>(),
  { army: null, armyCompact: false },
);

const { t, locale } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const num = (n: number) => formatFullNumber(n, locale.value);
const signed = (n: number) => `+${num(n)}`;

/** "1 h 05 min" / "42 min" (the units are the locale's): coarse, a premium player reads it as "about when". */
function eta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '–';
  const { hours, minutes } = coarseDuration(seconds);
  return hours > 0
    ? t('hud.buildingHud.duration.hoursMinutes', { hours, minutes: String(minutes).padStart(2, '0') })
    : t('hud.buildingHud.duration.minutes', { minutes });
}

/** "starts in 0:21": the estimated start of a waiting upgrade, as exact as the dials' countdowns. */
function startsIn(seconds: number): string {
  return t('hud.buildingHud.startsIn', { time: formatCountdownShort(seconds) });
}

function requirementText(req: HudRequirement): string {
  return req.kind === 'longhouse'
    ? t('hud.buildingHud.needsLonghouse', { level: req.level })
    : t('hud.buildingHud.needsBuilding', { building: buildingName(req.type), level: req.level });
}

/** The chips of the quick upgrade line: what is to be paid, rounded up (costs scale by a fractional factor), like the ring's card. */
function quickCost(cost: Readonly<Record<string, number>> | undefined) {
  return RING_RESOURCE_KEYS.filter((key) => !!cost?.[key]).map((key) => ({ key, amount: Math.ceil(cost![key]!) }));
}

const pct = (fraction: number) => `${(Math.min(1, Math.max(0, fraction)) * 100).toFixed(1)}%`;

// ---- the rows that fit beside the army lines ---------------------------------------------------------------------------------
// Measured, not counted: a row's height depends on what it holds (a bar, two garrison lines, requirement lines). A dropped row stays
// in the DOM out of the flow (`hud-slot--dropped`), so it is still measured and comes back once it fits again.

const rowsEl = ref<HTMLElement | null>(null);
const armyEl = ref<HTMLElement | null>(null);
const slots: (HTMLElement | null)[] = [];
const dropped = ref<boolean[]>([]);

function setSlot(i: number, el: unknown) {
  slots[i] = el instanceof HTMLElement ? el : null;
}

function keepAll() {
  if (dropped.value.some(Boolean)) dropped.value = [];
}

/** Drops the rows that do not fit the box's max-height beside the army lines (`fitBuildingRows`), all in the box's own px. */
function fit() {
  const container = rowsEl.value;
  const box = container?.parentElement;
  if (!container || !box || !armyEl.value || props.rows.length === 0) return keepAll();
  const boxStyle = getComputedStyle(box);
  const maxHeight = parseFloat(boxStyle.maxHeight);
  // The pill has no max-height (and no rows); a box that is not laid out (hidden, or no layout at all) has nothing to measure.
  const scale = box.getBoundingClientRect().height / box.offsetHeight;
  if (!Number.isFinite(maxHeight) || !(scale > 0)) return keepAll();
  // The marker is scaled with the map (a transform), the near rows zoomed: screen heights over the transform's scale are box px.
  const px = (el: Element | null | undefined) => (el ? el.getBoundingClientRect().height / scale : 0);
  const chrome = ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'] as const;
  const budget = chrome.reduce((rest, side) => rest - (parseFloat(boxStyle[side]) || 0), maxHeight);
  const rowsStyle = getComputedStyle(container);
  const gap = (parseFloat(rowsStyle.rowGap) || 0) * (parseFloat(rowsStyle.zoom) || 1);
  const keep = fitBuildingRows(props.rows.map((_, i) => px(slots[i])), px(armyEl.value), gap, budget);
  const next = keep.map((k) => !k);
  if (next.length !== dropped.value.length || next.some((d, i) => d !== dropped.value[i])) dropped.value = next;
}

// The fonts arriving, a row's text changing width: the rows' sizes change without new props. Watched only while rows and army
// lines share the box.
let observer: ResizeObserver | null = null;
function syncObserver() {
  const el = rowsEl.value;
  const wanted = !!el && !!props.army?.length && props.rows.length > 0 && typeof ResizeObserver !== 'undefined';
  if (wanted && !observer) {
    observer = new ResizeObserver(() => fit());
    observer.observe(el!);
  } else if (!wanted && observer) {
    observer.disconnect();
    observer = null;
  }
}
watch(
  () => [props.rows, props.army, props.armyCompact, props.tier],
  () => {
    slots.length = props.rows.length;
    fit();
    syncObserver();
  },
  { flush: 'post' },
);
onMounted(() => {
  fit();
  syncObserver();
});
onBeforeUnmount(() => observer?.disconnect());

</script>

<template>
  <div ref="rowsEl" class="hud-rows" :class="`hud-rows--${tier}`">
    <div v-for="(row, i) in rows" :key="i" :ref="(el) => setSlot(i, el)" class="hud-slot" :class="{ 'hud-slot--dropped': dropped[i] }">
      <template v-if="row.kind === 'upgrade'">
        <!-- Missing requirements: one chip per line, near folds from four on, mid from three on. -->
        <div v-if="row.quick?.mode === 'locked'" class="hud-row" data-testid="hud-quick-upgrade">
          <span class="hud-chip hud-chip--locked"><BuildingHudIcon name="lock" />{{ t('hud.quickUpgrade.premiumShift') }}</span>
        </div>
        <template v-else-if="row.quick && row.state === 'ready'">
          <div class="hud-row" data-testid="hud-quick-upgrade">
            <span class="hud-chip hud-chip--ready">
              <BuildingHudIcon name="up" />{{ row.quick.shift ? t('hud.quickUpgrade.shiftHint', { level: row.targetLevel }) : t('hud.buildingHud.upgrade') }}
            </span>
          </div>
          <div class="hud-row" data-testid="hud-quick-upgrade-cost">
            <span v-for="chip in quickCost(row.quick.cost)" :key="chip.key" class="hud-chip">
              <ResourceIcon :kind="chip.key" :size="11" /><span class="hud-num">{{ num(chip.amount) }}</span>
            </span>
            <span v-if="row.quick.buildSeconds !== undefined" class="hud-num hud-muted">{{ formatBuildTime(row.quick.buildSeconds) }}</span>
          </div>
        </template>
        <template v-else-if="row.requirements.length">
          <template v-if="tier === 'near'">
            <div v-for="(req, j) in row.requirements" :key="j" class="hud-row">
              <span class="hud-chip hud-chip--blocked"><BuildingHudIcon name="lock" />{{ requirementText(req) }}</span>
            </div>
            <div v-if="row.moreCount" class="hud-row hud-muted">{{ t('hud.buildingHud.more', { n: row.moreCount }) }}</div>
          </template>
          <div v-else class="hud-row">
            <span class="hud-chip hud-chip--blocked">
              <BuildingHudIcon name="lock" />{{ requirementText(row.requirements[0]!) }}
              <template v-if="row.moreCount">&nbsp;<span class="hud-muted">{{ t('hud.buildingHud.moreShort', { n: row.moreCount }) }}</span></template>
            </span>
          </div>
        </template>
        <div v-else class="hud-row">
          <span v-if="row.state === 'ready'" class="hud-chip hud-chip--ready"><BuildingHudIcon name="up" />{{ t('hud.buildingHud.upgrade') }}</span>
          <span v-else-if="row.state === 'short'" class="hud-chip hud-chip--short">
            <BuildingHudIcon name="up" />
            <span v-if="row.premiumHint" class="hud-premium"><BuildingHudIcon name="premium" /></span>
            <span v-else class="hud-num">{{ eta(row.affordableInSeconds) }}</span>
          </span>
          <span v-else-if="row.state === 'storage'" class="hud-chip hud-chip--blocked"><BuildingHudIcon name="lock" />{{ t('hud.buildingHud.storage') }}</span>
          <template v-else-if="row.state === 'upgrading' || row.state === 'queued'">
            <span class="hud-chip hud-chip--work">{{ `→${row.targetLevel}` }}</span>
            <span v-if="typeof row.startsInSeconds === 'number'" class="hud-muted">{{ startsIn(row.startsInSeconds) }}</span>
          </template>
          <span v-else-if="row.state === 'max'" class="hud-chip hud-chip--max"><BuildingHudIcon v-if="row.crown" name="crown" />{{ t('hud.buildingHud.max') }}</span>
        </div>
      </template>

      <div v-else-if="row.kind === 'production'" class="hud-row">
        <span v-for="p in row.production" :key="p.resource" class="hud-chip">
          <ResourceIcon :kind="p.resource" :size="11" />
          <span class="hud-num">{{ signed(p.perHour) }}</span>
        </span>
        <span class="hud-muted">{{ t('hud.buildingHud.perHour') }}</span>
      </div>

      <div v-else-if="row.kind === 'storage'" class="hud-row">
        <span class="hud-chip"><BuildingHudIcon name="store" /><span class="hud-num">{{ num(row.capacity) }}</span></span>
        <span class="hud-muted">{{ t('hud.buildingHud.each') }}</span>
      </div>

      <div v-else-if="row.kind === 'feast'" class="hud-q">
        <div class="hud-row">
          <span class="hud-chip hud-chip--max"><BuildingHudIcon name="star" />{{ t('hud.buildingHud.feast') }}</span>
          <span class="hud-num">{{ formatCountdown(row.secondsLeft) }}</span>
          <span class="hud-muted">{{ `→ ${signed(row.renownGain)}` }}</span>
        </div>
        <div class="hud-bar"><b :style="{ width: pct(row.total > 0 ? 1 - row.secondsLeft / row.total : 1) }" /></div>
      </div>

      <template v-else-if="row.kind === 'garrison'">
        <div v-for="(line, j) in [row.entries.slice(0, 2), row.entries.slice(2, 4)].filter((l) => l.length)" :key="j" class="hud-row hud-troops">
          <span v-for="g in line" :key="g.unit" class="hud-chip"><UnitIcon :unit="g.unit" /><span class="hud-num">{{ num(g.count) }}</span></span>
        </div>
      </template>

      <div v-else-if="row.kind === 'training'" class="hud-q">
        <div class="hud-row">
          <span class="hud-pips">
            <i v-for="n in row.slotsMax" :key="n" :class="{ on: n <= row.slotsUsed, cur: n === 1 && row.slotsUsed > 0 }" />
          </span>
          <template v-if="row.current">
            <span class="hud-chip"><UnitIcon :unit="row.current.unit" /><span class="hud-num">{{ row.current.count }}</span></span>
            <span class="hud-num hud-muted">{{ formatCountdown(row.current.secondsLeft) }}</span>
          </template>
        </div>
        <div v-if="row.current" class="hud-bar"><b :style="{ width: pct(row.current.progress) }" /></div>
      </div>

      <div v-else-if="row.kind === 'compact'" class="hud-row hud-compact">
        <span v-if="row.feastSecondsLeft !== undefined" class="hud-chip hud-chip--max"><BuildingHudIcon name="star" /><span class="hud-num">{{ formatCountdown(row.feastSecondsLeft) }}</span></span>
        <template v-else>
          <span v-if="row.storage !== undefined" class="hud-chip"><BuildingHudIcon name="store" /><span class="hud-num">{{ num(row.storage) }}</span></span>
          <template v-else-if="row.production">
            <span v-for="p in row.production" :key="p.resource" class="hud-chip">
              <ResourceIcon :kind="p.resource" :size="11" /><span class="hud-num">{{ num(p.perHour) }}</span>
            </span>
          </template>
        </template>
        <span v-if="row.garrisonTotal !== undefined" class="hud-chip"><BuildingHudIcon name="shield" /><span class="hud-num">{{ num(row.garrisonTotal) }}</span></span>
        <span v-if="row.queue" class="hud-pips">
          <i v-for="n in row.queue.slotsMax" :key="n" :class="{ on: n <= row.queue.slotsUsed, cur: n === 1 && row.queue.slotsUsed > 0 }" />
        </span>
      </div>
    </div>
    <div v-if="army?.length" ref="armyEl" class="hud-slot" data-testid="hud-army">
      <!-- One line per army: the owner dot, its unit chips and, on the march, the time left in gold with the bar under it. -->
      <div v-for="line in army" :key="line.id" :class="line.march && !armyCompact ? 'hud-q' : 'hud-slot'" data-testid="hud-army-line">
        <div class="hud-row hud-troops">
          <i class="hud-dot" :style="{ background: line.color }" />
          <span v-if="armyCompact" class="hud-num">{{ num(line.total) }}</span>
          <template v-else>
            <span v-for="chip in line.chips" :key="chip.unit" class="hud-chip"><UnitIcon :unit="chip.unit" /><span class="hud-num">{{ num(chip.count) }}</span></span>
            <span v-if="line.more" class="hud-num hud-muted">{{ signed(line.more) }}</span>
            <span v-if="line.march" class="hud-num hud-eta">{{ formatCountdown(line.march.secondsLeft) }}</span>
          </template>
        </div>
        <div v-if="line.march && !armyCompact" class="hud-bar"><b :style="{ width: pct(line.march.progress) }" /></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hud-rows {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  font-size: 11.5px;
  white-space: nowrap;
  color: var(--text);
}
.hud-rows--mid {
  gap: 3px;
}
/* The whole marker scales with the map; near only shows from HUD_TIER.nearAt up, so its text is set smaller here and reads at 1x
   from there on while three rows still fit the dial's height. */
.hud-rows--near {
  zoom: 0.8;
}
.hud-row {
  display: flex;
  align-items: center;
  gap: 5px;
}
.hud-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-weight: 600;
  font-size: 11px;
}
.hud-chip--ready { color: #5fd08a; }
.hud-chip--short { color: #f0b04a; }
.hud-chip--blocked { color: #93a3ae; }
.hud-chip--locked { color: var(--muted); }
.hud-chip--work { color: #6fb0e0; }
.hud-chip--max { color: #ffc55c; }
.hud-premium {
  display: inline-flex;
  color: #c79bff;
  opacity: 0.6;
}
.hud-muted { color: var(--muted); }
.hud-num { font-variant-numeric: tabular-nums; }
.hud-troops { gap: 8px; }
.hud-compact { gap: 6px; }
.hud-compact > * + * {
  padding-left: 6px;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
}
/* One row of `rows` (some draw two or more lines, with the rows' own gap between them), or the army block. A dropped row leaves
   the flow but keeps its size, so it is still measured. */
.hud-slot {
  display: flex;
  flex-direction: column;
  gap: inherit;
}
.hud-slot--dropped {
  position: absolute;
  visibility: hidden;
}
.hud-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.hud-eta { color: #ffc55c; font-weight: 600; }
.hud-q { display: grid; gap: 3px; min-width: 104px; }
.hud-pips { display: inline-flex; gap: 2px; }
.hud-pips i {
  width: 6px;
  height: 8px;
  border-radius: 1.5px;
  background: rgba(255, 255, 255, 0.18);
}
.hud-pips i.on { background: var(--text); }
.hud-pips i.on.cur { background: #ffc55c; }
.hud-bar {
  height: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.14);
  overflow: hidden;
}
.hud-bar > b {
  display: block;
  height: 100%;
  background: #ffc55c;
}
</style>
