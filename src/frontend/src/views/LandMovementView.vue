<script setup lang="ts">
import DocsTableScroll from '../components/docs/DocsTableScroll.vue';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import DocsPageLayout from '../components/docs/DocsPageLayout.vue';
import DocsPageLink from '../components/docs/DocsPageLink.vue';
import DocsToc from '../components/docs/DocsToc.vue';
import DocsAdminNote from '../components/docs/DocsAdminNote.vue';
import LandMovementExample from '../components/docs/LandMovementExample.vue';
import { useDocsAdminNotes } from '../composables/useDocsAdminNotes';
import BuildingLink from '../components/docs/BuildingLink.vue';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { terrainName, unitName } from '../i18n/catalogueNames';
import { MAX_WAYPOINTS, MAX_WAYPOINTS_PREMIUM } from '../lib/units/armyDispatch';
import { ravensRings } from '../lib/map/buildingEconomy';
import {
  BRIDGE_LEVELS,
  BRIDGE_UNLOCK,
  GROUND_COSTS,
  STREAM_COST,
  WALL_END_COST,
  formatMinutes,
  minutesPerHex,
  strongCampGuardRange,
} from '../lib/docs/landMovementDocs';

// The land movement page: what one hex costs an army, how fast each unit crosses it, and the rules for food, walls,
// camps and enemies on the road. Speeds come from the unit catalogue; the ground costs are mirrored from the
// pathfinder in landMovementDocs.ts.

const { t, n, locale } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const units = useUnitCatalogueStore();
onMounted(() => units.load());
// The ground costs are the admin's numbers: players read the rules and the example, and see times, not costs.
const { visible: adminNotes } = useDocsAdminNotes();


/** The columns of the pace table: each ground an army can walk, with its cost. */
const columns = [...GROUND_COSTS.map((g) => ({ id: g.terrain, cost: g.cost })), { id: 'stream', cost: STREAM_COST }];

const landUnits = computed(() => units.definitions.filter((u) => u.class !== 'ship'));
const unitRows = computed(() =>
  landUnits.value.map((u) => ({
    type: u.type,
    speed: u.speed,
    upkeep: u.upkeepPerHour,
    food: u.foodCarryCapacity,
    minutes: columns.map((c) => formatMinutes(minutesPerHex(c.cost, u.speed), String(locale.value))),
  })),
);

const spearman = computed(() => {
  const speed = units.byType.spearman?.speed;
  return speed ? formatMinutes(minutesPerHex(1, speed), String(locale.value)) : '';
});
const slowest = computed(() => {
  const list = landUnits.value;
  if (list.length === 0) return null;
  return list.reduce((a, b) => (b.speed < a.speed ? b : a));
});

const tocLinks = computed(() =>
  ['example', 'cost', 'bridges', 'pace', 'food', 'road', 'sendOut', 'sight'].map((id) => ({ href: `#${id}`, label: t(`docs.landMovement.toc.${id}`) })),
);
</script>

<template>
  <DocsPageLayout class="land-movement" :title="$t('docs.landMovement.title')" caption="DOCS · LAND MOVEMENT" :intro="$t('docs.landMovement.intro')">
    <DocsToc :links="tocLinks" />

    <section id="example" class="block">
      <h2>{{ $t('docs.landMovement.example.heading') }}</h2>
      <p class="text">{{ $t('docs.landMovement.example.intro') }}</p>
      <LandMovementExample />
    </section>

    <section id="cost" class="block">
      <h2>{{ $t('docs.landMovement.cost.heading') }}</h2>
      <p class="text">{{ $t('docs.landMovement.cost.body') }}</p>
      <p class="text">{{ $t('docs.landMovement.cost.summary') }}</p>
      <p class="text" data-testid="ford">{{ $t('docs.landMovement.cost.ford') }}</p>
      <DocsAdminNote>
        <DocsTableScroll>
          <table data-testid="ground-table">
            <thead>
              <tr>
                <th>{{ $t('docs.landMovement.cost.columns.ground') }}</th>
                <th>{{ $t('docs.landMovement.cost.columns.cost') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="g in GROUND_COSTS" :key="g.terrain" :data-ground="g.terrain">
                <th scope="row" class="name">{{ terrainName(g.terrain) }}</th>
                <td class="value">{{ n(g.cost) }}</td>
              </tr>
              <tr data-ground="stream">
                <th scope="row" class="name">{{ $t('docs.landMovement.cost.stream') }}</th>
                <td class="value">{{ n(STREAM_COST) }} <span class="muted">{{ $t('docs.landMovement.cost.streamNote') }}</span></td>
              </tr>
              <tr data-ground="wallEnd">
                <th scope="row" class="name">{{ $t('docs.landMovement.cost.wallEnd') }}</th>
                <td class="value">{{ $t('docs.landMovement.cost.surcharge', { n: n(WALL_END_COST) }) }} <span class="muted">{{ $t('docs.landMovement.cost.wallEndNote') }}</span></td>
              </tr>
              <tr v-for="id in ['mountain', 'sea', 'lake'] as const" :key="id" :data-ground="id">
                <th scope="row" class="name">{{ terrainName(id) }}</th>
                <td class="blocked">{{ $t('docs.landMovement.cost.blocked') }}</td>
              </tr>
              <tr data-ground="wideRiver">
                <th scope="row" class="name">{{ $t('docs.landMovement.cost.wideRiver') }}</th>
                <td class="blocked">{{ $t('docs.landMovement.cost.wideRiverBridge') }}</td>
              </tr>
            </tbody>
          </table>
        </DocsTableScroll>
      </DocsAdminNote>
      <i18n-t keypath="docs.landMovement.cost.walls" tag="p" class="text" scope="global">
        <template #walls>
          <DocsPageLink to="/docs/walls">{{ $t('docs.landMovement.cost.wallsLink') }}</DocsPageLink>
        </template>
      </i18n-t>
    </section>

    <section id="bridges" class="block">
      <h2>{{ $t('docs.landMovement.bridges.heading') }}</h2>
      <i18n-t keypath="docs.landMovement.bridges.body" tag="p" class="text" scope="global">
        <template #bridge><BuildingLink type="bridge" /></template>
        <template #longhouse>{{ BRIDGE_UNLOCK.longhouse }}</template>
        <template #level>{{ BRIDGE_UNLOCK.townSquare }}</template>
        <template #townsquare><BuildingLink type="townsquare" /></template>
      </i18n-t>
      <DocsTableScroll>
        <table data-testid="bridge-table">
          <thead>
            <tr>
              <th>{{ $t('docs.landMovement.bridges.columns.level') }}</th>
              <th>{{ $t('docs.landMovement.bridges.columns.cost') }}</th>
              <th>{{ $t('docs.landMovement.bridges.columns.who') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in BRIDGE_LEVELS" :key="b.level" :data-bridge="b.name">
              <th scope="row" class="name">{{ b.level }}: {{ $t(`docs.landMovement.bridges.levels.${b.name}`) }}</th>
              <td class="value">{{ n(b.cost) }}</td>
              <td>{{ $t(b.everyone ? 'docs.landMovement.bridges.everyone' : 'docs.landMovement.bridges.friends') }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>
      <ul class="rules">
        <li>{{ $t('docs.landMovement.bridges.rules.where') }}</li>
        <li>{{ $t('docs.landMovement.bridges.rules.site') }}</li>
        <li>{{ $t('docs.landMovement.bridges.rules.guarded') }}</li>
        <li>{{ $t('docs.landMovement.bridges.rules.siege') }}</li>
        <i18n-t keypath="docs.landMovement.bridges.rules.walls" tag="li" scope="global">
          <template #walls>
            <DocsPageLink to="/docs/walls">{{ $t('docs.landMovement.cost.wallsLink') }}</DocsPageLink>
          </template>
        </i18n-t>
        <li>{{ $t('docs.landMovement.bridges.rules.fleets') }}</li>
      </ul>
    </section>

    <section id="pace" class="block">
      <h2>{{ $t('docs.landMovement.pace.heading') }}</h2>
      <p class="text">{{ $t('docs.landMovement.pace.body') }}</p>
      <p class="text">{{ $t('docs.landMovement.pace.start') }}</p>
      <p v-if="spearman" class="text">{{ $t('docs.landMovement.pace.example', { unit: unitName('spearman'), minutes: spearman }) }}</p>
      <p v-if="units.loading" class="muted">{{ $t('docs.status.loading') }}</p>
      <DocsTableScroll v-if="unitRows.length > 0">
        <table data-testid="pace-table">
          <thead>
            <tr>
              <th>{{ $t('docs.landMovement.pace.columns.unit') }}</th>
              <th>{{ $t('docs.landMovement.pace.columns.speed') }}</th>
              <template v-if="adminNotes">
                <th v-for="c in columns" :key="c.id">{{ c.id === 'stream' ? $t('docs.landMovement.cost.stream') : terrainName(c.id) }}</th>
              </template>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in unitRows" :key="row.type" :data-unit="row.type">
              <th scope="row" class="name">{{ unitName(row.type) }}</th>
              <td class="value">{{ n(row.speed) }}</td>
              <template v-if="adminNotes">
                <td v-for="(minutes, i) in row.minutes" :key="columns[i]!.id" class="value">{{ minutes }}</td>
              </template>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>
      <p v-if="adminNotes" class="muted">{{ $t('docs.landMovement.pace.note') }}</p>
      <p v-if="slowest" class="text">{{ $t('docs.landMovement.pace.slowest', { unit: unitName(slowest.type) }) }}</p>
    </section>

    <section id="food" class="block">
      <h2>{{ $t('docs.landMovement.food.heading') }}</h2>
      <ul class="rules">
        <li>{{ $t('docs.landMovement.food.upkeep') }}</li>
        <li>{{ $t('docs.landMovement.food.carry') }}</li>
        <li>{{ $t('docs.landMovement.food.turnBack') }}</li>
        <li>{{ $t('docs.landMovement.food.noWayHome') }}</li>
      </ul>
      <DocsTableScroll v-if="unitRows.length > 0">
        <table class="small" data-testid="food-table">
          <thead>
            <tr>
              <th>{{ $t('docs.landMovement.pace.columns.unit') }}</th>
              <th>{{ $t('docs.landMovement.food.columns.upkeep') }}</th>
              <th>{{ $t('docs.landMovement.food.columns.carries') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in unitRows" :key="row.type" :data-unit="row.type">
              <th scope="row" class="name">{{ unitName(row.type) }}</th>
              <td class="value">{{ n(row.upkeep) }}</td>
              <td class="value">{{ row.food }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>
    </section>

    <section id="road" class="block">
      <h2>{{ $t('docs.landMovement.road.heading') }}</h2>
      <ul class="rules">
        <i18n-t keypath="docs.landMovement.road.camps" tag="li" scope="global">
          <template #link>
            <DocsPageLink to="/docs/wildlife-camps">{{ $t('docs.landMovement.road.campsLink') }}</DocsPageLink>
          </template>
          <template #min>{{ strongCampGuardRange(1) }}</template>
          <template #max>{{ strongCampGuardRange(5) }}</template>
        </i18n-t>
        <li>{{ $t('docs.landMovement.road.enemies') }}</li>
        <li>{{ $t('docs.landMovement.road.fleeing') }}</li>
        <li>{{ $t('docs.landMovement.road.newWalls') }}</li>
        <i18n-t keypath="docs.landMovement.road.orders" tag="li" scope="global">
          <template #free>{{ MAX_WAYPOINTS }}</template>
          <template #premium>{{ MAX_WAYPOINTS_PREMIUM }}</template>
          <template #link>
            <DocsPageLink to="/docs/premium">{{ $t('docs.landMovement.road.ordersLink') }}</DocsPageLink>
          </template>
        </i18n-t>
        <li>{{ $t('docs.landMovement.road.fogStops') }}</li>
      </ul>
    </section>

    <section id="sendOut" class="block">
      <h2>{{ $t('docs.landMovement.sendOut.heading') }}</h2>
      <ul class="rules">
        <li>{{ $t('docs.landMovement.sendOut.spots') }}</li>
        <li>{{ $t('docs.landMovement.sendOut.orders') }}</li>
        <li>{{ $t('docs.landMovement.sendOut.split') }}</li>
        <li>{{ $t('docs.landMovement.sendOut.reach') }}</li>
        <li>{{ $t('docs.landMovement.sendOut.support') }}</li>
        <li>{{ $t('docs.landMovement.sendOut.halt') }}</li>
      </ul>
    </section>

    <section id="sight" class="block">
      <h2>{{ $t('docs.landMovement.sight.heading') }}</h2>
      <i18n-t keypath="docs.landMovement.sight.body" tag="p" class="text" scope="global">
        <template #odin><BuildingLink type="odinstatue" /></template>
        <template #bonus>{{ ravensRings(1) }}</template>
      </i18n-t>
      <p class="text">{{ $t('docs.landMovement.sight.others') }}</p>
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
.text {
  margin: 0 0 12px;
  line-height: 1.6;
  color: var(--muted);
}
.muted {
  color: var(--muted);
  line-height: 1.6;
}
.rules {
  margin: 0 0 12px;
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
  white-space: nowrap;
  font-weight: 600;
}
.value {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.blocked {
  color: var(--muted);
}
.small {
  width: auto;
}
</style>
