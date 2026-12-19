<script setup lang="ts">
import DocsTableScroll from '../components/docs/DocsTableScroll.vue';
import { computed, onMounted } from 'vue';
import { unitsInTrainingOrder } from '../lib/docs/unitGraph';
import { useI18n } from 'vue-i18n';
import type { UnitDefinitionResponse } from '../api/types';
import type { MessageSchema } from '../i18n/schema';
import DocsPageLayout from '../components/docs/DocsPageLayout.vue';
import DocsPageLink from '../components/docs/DocsPageLink.vue';
import ResourceCost from '../components/ResourceCost.vue';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { unitName } from '../i18n/catalogueNames';
import { formatTrainingDuration } from '../lib/units/trainingEconomy';

// The units page: one table of the land units, one of the ships, and how a fight is decided. Every figure is read from the
// unit catalogue (`GET /api/v1/units`), in catalogue order; the fight rules are prose.

const { n, t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const units = useUnitCatalogueStore();
onMounted(() => void units.load());

const ordered = computed(() => unitsInTrainingOrder(units.definitions));
const landUnits = computed(() => ordered.value.filter((u) => u.class !== 'ship'));
const ships = computed(() => ordered.value.filter((u) => u.class === 'ship'));

// The volley column: the units that strike in it, the ones that lose a smaller share to it, and plain melee units.
function volleyLabel(unit: UnitDefinitionResponse): string {
  if (unit.ranged) return t('docs.units.land.volleyStrikes');
  if (unit.volleyLossFactor < 1) return t('docs.units.land.volleyFactor', { factor: n(unit.volleyLossFactor) });
  return t('docs.units.land.melee');
}
</script>

<template>
  <DocsPageLayout class="units" :title="$t('docs.units.title')" caption="DOCS · UNITS" :intro="$t('docs.units.intro')">
    <section v-if="landUnits.length > 0" id="land" class="block">
      <h2>{{ $t('docs.units.land.heading') }}</h2>
      <DocsTableScroll>
        <table data-testid="land-units-table">
          <thead>
            <tr>
              <th scope="col">{{ $t('docs.units.land.cols.unit') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.attack') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.defense') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.speed') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.vision') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.loot') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.food') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.upkeep') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.slots') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.volley') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.cost') }}</th>
              <th scope="col">{{ $t('docs.units.land.cols.time') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="unit in landUnits" :key="unit.type" :data-unit="unit.type">
              <th scope="row" class="name">{{ unitName(unit.type) }}</th>
              <td data-col="attack" class="value">{{ n(unit.attack) }}</td>
              <td data-col="defense" class="value">{{ n(unit.defense) }}</td>
              <td data-col="speed" class="value">{{ n(unit.speed) }}</td>
              <td data-col="vision" class="value">{{ n(unit.visionRadius) }}</td>
              <td data-col="loot" class="value">{{ n(unit.carryCapacity) }}</td>
              <td data-col="food" class="value">{{ n(unit.foodCarryCapacity) }}</td>
              <td data-col="upkeep" class="value">{{ n(unit.upkeepPerHour) }}</td>
              <td data-col="slots" class="value">{{ n(unit.cargoSlots) }}</td>
              <td data-col="volley" class="value">{{ volleyLabel(unit) }}</td>
              <td data-col="cost" class="cost"><ResourceCost :cost="unit.trainingCost" :size="13" /></td>
              <td data-col="time" class="value">{{ formatTrainingDuration(unit.trainingSeconds, 1) }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>
    </section>

    <section v-if="ships.length > 0" id="ships" class="block">
      <h2>{{ $t('docs.units.ships.heading') }}</h2>
      <DocsTableScroll>
        <table data-testid="ship-units-table">
          <thead>
            <tr>
              <th scope="col">{{ $t('docs.units.ships.cols.unit') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.attack') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.defense') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.speed') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.vision') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.slots') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.loot') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.food') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.upkeep') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.cost') }}</th>
              <th scope="col">{{ $t('docs.units.ships.cols.time') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="ship in ships" :key="ship.type" :data-unit="ship.type">
              <th scope="row" class="name">{{ unitName(ship.type) }}</th>
              <td data-col="attack" class="value">{{ n(ship.attack) }}</td>
              <td data-col="defense" class="value">{{ n(ship.defense) }}</td>
              <td data-col="speed" class="value">{{ n(ship.speed) }}</td>
              <td data-col="vision" class="value">{{ n(ship.visionRadius) }}</td>
              <td data-col="slots" class="value">{{ n(ship.shipSlots) }}</td>
              <td data-col="loot" class="value">{{ n(ship.carryCapacity) }}</td>
              <td data-col="food" class="value">{{ n(ship.foodCarryCapacity) }}</td>
              <td data-col="upkeep" class="value">{{ n(ship.upkeepPerHour) }}</td>
              <td data-col="cost" class="cost"><ResourceCost :cost="ship.trainingCost" :size="13" /></td>
              <td data-col="time" class="value">{{ formatTrainingDuration(ship.trainingSeconds, 1) }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>
    </section>

    <section id="fight" class="block">
      <h2>{{ $t('docs.units.fight.heading') }}</h2>
      <ul class="rules">
        <li>{{ $t('docs.units.fight.where') }}</li>
        <li>{{ $t('docs.units.fight.winner') }}</li>
        <li>{{ $t('docs.units.fight.losses') }}</li>
        <i18n-t keypath="docs.units.fight.volley" tag="li" scope="global">
          <template #training>
            <DocsPageLink to="/docs/training">{{ $t('docs.units.fight.trainingLink') }}</DocsPageLink>
          </template>
        </i18n-t>
        <i18n-t keypath="docs.units.fight.ships" tag="li" scope="global">
          <template #ships>
            <DocsPageLink to="/docs/ships">{{ $t('docs.units.fight.shipsLink') }}</DocsPageLink>
          </template>
        </i18n-t>
        <li>{{ $t('docs.units.fight.friends') }}</li>
        <li>{{ $t('docs.units.fight.retreat') }}</li>
      </ul>
    </section>
  </DocsPageLayout>
</template>

<style scoped>
.block {
  margin-top: 32px;
  scroll-margin-top: 84px;
}
.block h2 {
  margin: 0 0 10px;
}
.rules {
  margin: 0;
  padding-left: 20px;
  line-height: 1.6;
  color: var(--muted);
}
.rules li {
  margin-bottom: 6px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th,
td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--panel-border);
  text-align: left;
  vertical-align: top;
}
thead th {
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
  white-space: nowrap;
}
.name {
  font-weight: 600;
  white-space: nowrap;
}
.cost {
  white-space: nowrap;
}
.cost :deep(.resource-cost) {
  flex-wrap: nowrap;
}
.value {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
