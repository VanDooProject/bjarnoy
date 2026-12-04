<script setup lang="ts">
// /docs/peak-mountains: every peak-style mountain piece and water look as the game draws it. The pieces and their order come
// from the catalogue (lib/docs/peak/peakDocs.ts); the admin view adds the study numbers measured from the Python rule.
import { computed, reactive } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import DocsPageLayout from '../components/docs/DocsPageLayout.vue';
import DocsPicker from '../components/docs/DocsPicker.vue';
import DocsTileEntry from '../components/docs/DocsTileEntry.vue';
import DocsToc from '../components/docs/DocsToc.vue';
import DocsAdminNote from '../components/docs/DocsAdminNote.vue';
import DocsTableScroll from '../components/docs/DocsTableScroll.vue';
import PeakPiece from '../components/docs/PeakPiece.vue';
import { TILE_ORIENTATIONS, type TileOrientation } from '../lib/map/types';
import {
  PEAK_CATALOGUE,
  PEAK_SECTIONS,
  PEAK_SNAPSHOT,
  competingLooks,
  connectedBySize,
  peakNamesInGroups,
  slotOfLook,
} from '../lib/docs/peak/peakDocs';

const { t, n } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const sections = PEAK_SECTIONS.map((section) => ({
  id: section.id,
  anchor: `section-${section.id}`,
  names: peakNamesInGroups(section.groups),
}));
const connectedSizes = connectedBySize();

// Each entry turns on its own; the first look is the one the map shows most.
const orientation = reactive<Record<string, TileOrientation>>({});
function orientationOf(name: string): TileOrientation {
  return orientation[name] ?? 'SE';
}
const orientationOptions = TILE_ORIENTATIONS.map((cam) => ({ value: cam, label: cam }));

const toc = computed(() =>
  sections.map((s) => ({ href: `#${s.anchor}`, label: t(`docs.peakMountains.sections.${s.id}.title`) })),
);

// --- Admin numbers --------------------------------------------------------

function percent(value: number): string {
  return n(value, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
const snapshotLabel = computed(() =>
  t('docs.peakMountains.admin.snapshot', {
    refs: Object.entries(PEAK_SNAPSHOT.source.refs)
      .map(([ref, sha]) => `${ref} ${shortSha(sha)}`)
      .join(', '),
    from: PEAK_SNAPSHOT.seeds.from,
    to: PEAK_SNAPSHOT.seeds.to,
  }),
);

const allRows = Object.keys(PEAK_CATALOGUE.pieces).map((name) => ({
  name,
  piece: PEAK_CATALOGUE.pieces[name]!,
  share: PEAK_SNAPSHOT.pieces[name]!,
}));
const GROUP_ORDER = ['base', 'connected', 'spring', 'waterfall', 'tarn', 'gorge'];
const tableRows = [...allRows].sort(
  (a, b) => GROUP_ORDER.indexOf(a.piece.group) - GROUP_ORDER.indexOf(b.piece.group),
);

const slotLookNames = [...new Set(PEAK_SNAPSHOT.slots.flatMap((slot) => Object.keys(slot.looks)))];

function orientationRow(name: string): string {
  const by = PEAK_SNAPSHOT.pieces[name]!.byOrientation;
  return TILE_ORIENTATIONS.map((cam) => `${cam} ${by[cam]}`).join(t('docs.peakMountains.admin.sep'));
}
function readabilityChips(name: string): string[] {
  const readability = PEAK_SNAPSHOT.looks[name]?.readability;
  if (!readability) return [];
  return TILE_ORIENTATIONS.flatMap((cam) => {
    const entry = readability[cam];
    if (!entry) return [];
    const rating = t(`docs.peakMountains.admin.ratings.${entry.rating}`);
    return entry.percent === undefined
      ? [t('docs.peakMountains.admin.chip', { cam, rating })]
      : [t('docs.peakMountains.admin.chipPercent', { cam, rating, percent: n(entry.percent / 100, { style: 'percent', maximumFractionDigits: 0 }) })];
  });
}
function slotCount(looks: Record<string, number>, look: string): string {
  return look in looks ? n(looks[look]!) : '';
}
function lookPlacements(name: string): number {
  const slot = slotOfLook(name);
  return slot?.looks[name] ?? 0;
}
</script>

<template>
  <DocsPageLayout
    class="peak-docs"
    :title="$t('docs.peakMountains.title')"
    caption="DOCS · PEAK MOUNTAINS"
    :intro="$t('docs.peakMountains.intro')"
  >
    <DocsAdminNote as="section">
      <p data-testid="peak-snapshot">{{ snapshotLabel }}</p>

      <h3 class="admin-heading">{{ $t('docs.peakMountains.admin.tableAll') }}</h3>
      <DocsTableScroll>
        <table class="admin-table" data-testid="peak-table-all">
          <thead>
            <tr>
              <th>{{ $t('docs.peakMountains.admin.cols.name') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.group') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.hexes') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.placements') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.placementShare') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.mapShare') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in tableRows" :key="row.name">
              <td>
                <a :href="`#${row.name}`">
                  <code>{{ row.name }}</code>
                </a>
              </td>
              <td>{{ $t(`docs.peakMountains.admin.groups.${row.piece.group}`) }}</td>
              <td>{{ row.piece.hexes }}</td>
              <td>{{ n(row.share.placements) }}</td>
              <td>{{ percent(row.share.placementShare) }}</td>
              <td>{{ percent(row.share.mapHexShare) }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>

      <h3 class="admin-heading">{{ $t('docs.peakMountains.admin.tableSlots') }}</h3>
      <DocsTableScroll>
        <table class="admin-table" data-testid="peak-table-slots">
          <thead>
            <tr>
              <th>{{ $t('docs.peakMountains.admin.cols.slot') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.placements') }}</th>
              <th v-for="look in slotLookNames" :key="look">
                <code>{{ look }}</code>
              </th>
              <th>{{ $t('docs.peakMountains.admin.cols.fallback') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="slot in PEAK_SNAPSHOT.slots" :key="slot.id">
              <td>
                <code>{{ slot.id }}</code>
              </td>
              <td>{{ n(slot.placements) }}</td>
              <td v-for="look in slotLookNames" :key="look">{{ slotCount(slot.looks, look) }}</td>
              <td>{{ $t('docs.peakMountains.admin.fallbackCell', { count: n(slot.fallback), share: percent(slot.fallbackShare) }) }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>
    </DocsAdminNote>

    <DocsToc :links="toc" />

    <section v-for="section in sections" :id="section.anchor" :key="section.id" class="peak-section">
      <h2>{{ $t(`docs.peakMountains.sections.${section.id}.title`) }}</h2>
      <p class="section-intro">{{ $t(`docs.peakMountains.sections.${section.id}.intro`) }}</p>

      <template v-for="group in section.id === 'connected' ? connectedSizes : [{ hexes: 0, names: section.names }]" :key="group.hexes">
        <h3 v-if="section.id === 'connected'" class="size-heading">
          {{ $t('docs.peakMountains.sizeHeading', group.hexes) }}
        </h3>
        <DocsTileEntry
          v-for="name in group.names"
          :id="name"
          :key="name"
          :title="t(`docs.peakMountains.pieces.${name}.title`)"
          :level="section.id === 'connected' ? 4 : 3"
          thumb-size="large"
        >
          <template #thumb>
            <PeakPiece :name="name" :orientation="orientationOf(name)" />
          </template>
          <p>{{ t(`docs.peakMountains.pieces.${name}.line`) }}</p>

          <DocsAdminNote class="piece-admin">
            <ul class="admin-list" :data-testid="`peak-admin-${name}`">
              <li>
                {{ $t('docs.peakMountains.admin.name') }}: <code>{{ name }}</code>
              </li>
              <li>
                {{
                  $t('docs.peakMountains.admin.footprint', {
                    hexes: PEAK_CATALOGUE.pieces[name]!.hexes,
                    exits: PEAK_CATALOGUE.pieces[name]!.exits,
                  })
                }}
                <template v-if="PEAK_CATALOGUE.pieces[name]!.straight">
                  {{ $t('docs.peakMountains.admin.sep') }}{{ $t('docs.peakMountains.admin.straight') }}
                </template>
              </li>
              <li data-testid="peak-placements">
                {{
                  $t('docs.peakMountains.admin.placements', {
                    count: n(PEAK_SNAPSHOT.pieces[name]!.placements),
                    share: percent(PEAK_SNAPSHOT.pieces[name]!.placementShare),
                  })
                }}
              </li>
              <li data-testid="peak-map-share">
                {{
                  $t('docs.peakMountains.admin.mapShare', {
                    map: percent(PEAK_SNAPSHOT.pieces[name]!.mapHexShare),
                    mountain: percent(PEAK_SNAPSHOT.pieces[name]!.mountainHexShare),
                  })
                }}
              </li>
              <li v-if="PEAK_CATALOGUE.pieces[name]!.group === 'base'">
                {{
                  $t('docs.peakMountains.admin.rangeFoothill', {
                    range: n(PEAK_SNAPSHOT.pieces[name]!.rangePlacements),
                    foothill: n(PEAK_SNAPSHOT.pieces[name]!.foothillPlacements),
                  })
                }}
              </li>
              <li>{{ $t('docs.peakMountains.admin.orientations', { list: orientationRow(name) }) }}</li>

              <template v-if="PEAK_SNAPSHOT.looks[name]">
                <li data-testid="peak-slot">
                  {{
                    $t('docs.peakMountains.admin.slot', {
                      slot: PEAK_SNAPSHOT.looks[name]!.slot,
                      pieces: (PEAK_CATALOGUE.pieces[name]!.slotPieces ?? []).join(', '),
                    })
                  }}
                </li>
                <li data-testid="peak-competing">
                  {{ $t('docs.peakMountains.admin.competing') }}:
                  <template v-if="competingLooks(name).length > 0">
                    <template v-for="(other, i) in competingLooks(name)" :key="other">
                      <template v-if="i > 0">{{ $t('docs.peakMountains.admin.sep') }}</template>
                      <a :href="`#${other}`">
                        <code>{{ other }}</code>
                      </a>
                    </template>
                  </template>
                  <template v-else>{{ $t('docs.peakMountains.admin.noCompeting') }}</template>
                </li>
                <li v-if="slotOfLook(name)" data-testid="peak-fallback">
                  {{
                    $t('docs.peakMountains.admin.placedAs', {
                      count: n(lookPlacements(name)),
                      fallback: n(slotOfLook(name)!.fallback),
                      share: percent(slotOfLook(name)!.fallbackShare),
                    })
                  }}
                </li>
                <li v-if="!PEAK_SNAPSHOT.looks[name]!.inRule" data-testid="peak-not-in-rule">
                  {{ $t('docs.peakMountains.admin.notInRule') }}
                </li>
                <li data-testid="peak-readability">
                  {{ $t('docs.peakMountains.admin.readability') }}:
                  <template v-if="readabilityChips(name).length > 0">
                    <span v-for="chip in readabilityChips(name)" :key="chip" class="chip">{{ chip }}</span>
                    <template v-if="PEAK_SNAPSHOT.looks[name]!.readabilitySource">
                      {{
                        $t('docs.peakMountains.admin.readabilitySource', {
                          source: PEAK_SNAPSHOT.looks[name]!.readabilitySource,
                        })
                      }}
                    </template>
                  </template>
                  <template v-else>{{ $t('docs.peakMountains.admin.notRated') }}</template>
                </li>
                <li v-if="PEAK_CATALOGUE.pieces[name]!.waterBase">
                  {{
                    $t('docs.peakMountains.admin.waterBase', {
                      family: PEAK_CATALOGUE.pieces[name]!.waterBase!.family,
                      part: PEAK_CATALOGUE.pieces[name]!.waterBase!.part,
                    })
                  }}
                </li>
              </template>
            </ul>
          </DocsAdminNote>

          <template #pickers>
            <DocsPicker
              :label="$t('docs.peakMountains.rotationLabel')"
              :options="orientationOptions"
              :model-value="orientationOf(name)"
              @update:model-value="orientation[name] = $event"
            />
          </template>
        </DocsTileEntry>
      </template>
    </section>
  </DocsPageLayout>
</template>

<style scoped>
.peak-section {
  margin-top: 40px;
  scroll-margin-top: 84px;
}
.peak-section h2 {
  margin: 0 0 4px;
}
.section-intro {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
  margin: 0;
  max-width: 60ch;
}
.size-heading {
  margin: 28px 0 0;
}
.admin-heading {
  margin: 16px 0 6px;
  font-size: 14px;
}
.admin-table {
  border-collapse: collapse;
  font-size: 12px;
}
.admin-table th,
.admin-table td {
  padding: 4px 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--panel-border);
}
.admin-list {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.6;
}
.chip {
  display: inline-block;
  margin: 0 4px 2px 0;
  padding: 0 8px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
}
</style>
