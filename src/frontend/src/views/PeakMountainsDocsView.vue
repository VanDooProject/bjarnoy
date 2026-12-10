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
  coverageLevel,
  coverageVerdict,
  peakNamesInGroups,
  slotOfLook,
  startOrientation,
  worstCamera,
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
  return orientation[name] ?? startOrientation(name);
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
    return [t('docs.peakMountains.admin.chip', { cam, rating })];
  });
}
function slotCount(looks: Record<string, number>, look: string): string {
  return look in looks ? n(looks[look]!) : '';
}
const COVERAGE = PEAK_SNAPSHOT.coverage;
const coverageRule = computed(() =>
  t('docs.peakMountains.admin.coverage.rule', {
    mean: percent(COVERAGE.rule.pieceMean),
    floor: percent(COVERAGE.rule.hexFloor),
    exempt: n(COVERAGE.rule.exemptHexes),
  }),
);
function coveragePercent(value: number): string {
  return n(value, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
function verdictOf(name: string) {
  const piece = COVERAGE.pieces[name];
  return piece ? coverageVerdict(piece) : null;
}
function verdictLabel(name: string): string {
  const verdict = verdictOf(name);
  return t(`docs.peakMountains.admin.coverage.verdict.${verdict?.verdict ?? 'none'}`);
}
function failReasons(name: string): string[] {
  const verdict = verdictOf(name);
  if (!verdict) return [];
  return [
    ...(verdict.meanFails ? [t('docs.peakMountains.admin.coverage.failMean', { value: percent(COVERAGE.rule.pieceMean) })] : []),
    ...(verdict.floorFails ? [t('docs.peakMountains.admin.coverage.failFloor', { value: percent(COVERAGE.rule.hexFloor) })] : []),
  ];
}
function coverageHexes(name: string) {
  return Object.entries(COVERAGE.pieces[name]?.hexes ?? {}).map(([part, hex]) => ({ part, hex, worst: worstCamera(hex) }));
}
function exitCameras(cameras: string[]): string {
  return cameras.length === 0
    ? t('docs.peakMountains.admin.coverage.none')
    : cameras.map((cam) => `${cam}${t('docs.peakMountains.admin.coverage.exitMark')}`).join(t('docs.peakMountains.admin.sep'));
}
function plainList(cameras: string[]): string {
  return cameras.length === 0 ? t('docs.peakMountains.admin.coverage.none') : cameras.join(t('docs.peakMountains.admin.sep'));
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
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.rule') }}</th>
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
              <td :data-testid="`peak-rule-${row.name}`">{{ verdictLabel(row.name) }}</td>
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
              <th>{{ $t('docs.peakMountains.admin.cols.tiers') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.fallback') }}</th>
              <th>{{ $t('docs.peakMountains.admin.cols.kept') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="slot in PEAK_SNAPSHOT.slots" :key="slot.id">
              <td>
                <code>{{ slot.id }}</code>
              </td>
              <td>{{ n(slot.placements) }}</td>
              <td v-for="look in slotLookNames" :key="look">{{ slotCount(slot.looks, look) }}</td>
              <td>
                {{
                  $t('docs.peakMountains.admin.tiersCell', {
                    reads: n(slot.rotationTiers.reads),
                    partial: n(slot.rotationTiers.partial),
                    plain: n(slot.rotationTiers.plain),
                    none: n(slot.rotationTiers.none),
                  })
                }}
              </td>
              <td>{{ $t('docs.peakMountains.admin.fallbackCell', { count: n(slot.fallback), share: percent(slot.fallbackShare) }) }}</td>
              <td>{{ $t('docs.peakMountains.admin.fallbackCell', { count: n(slot.kept), share: percent(slot.keptShare) }) }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>

      <h3 class="admin-heading">{{ $t('docs.peakMountains.admin.coverage.heading') }}</h3>
      <p data-testid="peak-coverage-rule">{{ coverageRule }}</p>
      <p data-testid="peak-coverage-note">{{ $t('docs.peakMountains.admin.coverage.note', { note: COVERAGE.note }) }}</p>
      <p data-testid="peak-coverage-source">
        {{ $t('docs.peakMountains.admin.coverage.source', { tool: COVERAGE.tool, doc: COVERAGE.doc }) }}
      </p>

      <h3 class="admin-heading">{{ $t('docs.peakMountains.admin.coverage.tableFamilies') }}</h3>
      <DocsTableScroll>
        <table class="admin-table" data-testid="peak-coverage-families">
          <thead>
            <tr>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.family') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.hexes') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.rockMean') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.under60') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="family in COVERAGE.world.families" :key="family.family">
              <td>{{ family.family }}</td>
              <td>{{ n(family.hexes) }}</td>
              <td :class="`level-${coverageLevel(family.rockMean)}`">{{ coveragePercent(family.rockMean) }}</td>
              <td>{{ coveragePercent(family.under60Share) }}</td>
            </tr>
          </tbody>
        </table>
      </DocsTableScroll>

      <h3 class="admin-heading">{{ $t('docs.peakMountains.admin.coverage.tableSeeds') }}</h3>
      <DocsTableScroll>
        <table class="admin-table" data-testid="peak-coverage-seeds">
          <thead>
            <tr>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.seed') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.mountainHexes') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.rockMean') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.rockMedian') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.under60') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.faceGrass') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.faceRock') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.faceSnow') }}</th>
              <th>{{ $t('docs.peakMountains.admin.coverage.cols.faceTrees') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="seed in COVERAGE.world.seeds" :key="seed.seed">
              <td>{{ seed.seed }}</td>
              <td>{{ n(seed.mountainHexes) }}</td>
              <td :class="`level-${coverageLevel(seed.rockMean)}`">{{ coveragePercent(seed.rockMean) }}</td>
              <td :class="`level-${coverageLevel(seed.rockMedian)}`">{{ coveragePercent(seed.rockMedian) }}</td>
              <td>{{ $t('docs.peakMountains.admin.fallbackCell', { count: n(seed.under60), share: coveragePercent(seed.under60Share) }) }}</td>
              <td>{{ coveragePercent(seed.faces.grass) }}</td>
              <td>{{ coveragePercent(seed.faces.rock) }}</td>
              <td>{{ coveragePercent(seed.faces.snow) }}</td>
              <td>{{ coveragePercent(seed.faces.trees) }}</td>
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
                      reads: n(PEAK_SNAPSHOT.looks[name]!.placedByTier.reads),
                      partial: n(PEAK_SNAPSHOT.looks[name]!.placedByTier.partial),
                      plain: n(PEAK_SNAPSHOT.looks[name]!.placedByTier.plain),
                      kept: n(slotOfLook(name)!.kept),
                      share: percent(slotOfLook(name)!.keptShare),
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

            <div v-if="COVERAGE.pieces[name]" class="coverage" :data-testid="`peak-coverage-${name}`">
              <h4 class="admin-heading">{{ $t('docs.peakMountains.admin.coverage.block') }}</h4>
              <p class="coverage-summary">
                <span
                  class="badge"
                  :class="`badge-${verdictOf(name)!.verdict}`"
                  data-testid="peak-coverage-badge"
                >{{ verdictLabel(name) }}</span>
                <template v-if="failReasons(name).length > 0">
                  {{ failReasons(name).join($t('docs.peakMountains.admin.sep')) }}
                </template>
              </p>
              <p class="coverage-summary">
                {{ $t('docs.peakMountains.admin.coverage.pieceMean') }}:
                <span :class="`level-${coverageLevel(COVERAGE.pieces[name]!.mean)}`">{{ coveragePercent(COVERAGE.pieces[name]!.mean) }}</span>{{ $t('docs.peakMountains.admin.sep') }}{{ $t('docs.peakMountains.admin.coverage.pieceTrees') }}: {{ coveragePercent(COVERAGE.pieces[name]!.tree) }}
              </p>
              <DocsTableScroll>
                <table class="admin-table" data-testid="peak-coverage-hexes">
                  <thead>
                    <tr>
                      <th>{{ $t('docs.peakMountains.admin.coverage.cols.part') }}</th>
                      <th>{{ $t('docs.peakMountains.admin.coverage.cols.mean') }}</th>
                      <th>{{ $t('docs.peakMountains.admin.coverage.cols.worst') }}</th>
                      <th>{{ $t('docs.peakMountains.admin.coverage.cols.exits') }}</th>
                      <th>{{ $t('docs.peakMountains.admin.coverage.cols.trees') }}</th>
                      <th>{{ $t('docs.peakMountains.admin.coverage.cols.centre') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in coverageHexes(name)" :key="row.part">
                      <td>
                        <code>{{ row.part }}</code>
                      </td>
                      <td :class="`level-${coverageLevel(row.hex.mean)}`">{{ coveragePercent(row.hex.mean) }}</td>
                      <td v-if="row.worst" :class="`level-${coverageLevel(row.worst.value)}`">
                        {{ coveragePercent(row.worst.value) }}{{ $t('docs.peakMountains.admin.sep') }}{{ row.worst.camera }}
                      </td>
                      <td v-else>{{ $t('docs.peakMountains.admin.coverage.none') }}</td>
                      <td>{{ exitCameras(row.hex.archCameras) }}</td>
                      <td>{{ coveragePercent(row.hex.tree) }}</td>
                      <td>{{ plainList(row.hex.centreNotRockCameras) }}</td>
                    </tr>
                  </tbody>
                </table>
              </DocsTableScroll>
              <p class="coverage-note">{{ $t('docs.peakMountains.admin.coverage.exitNote') }}</p>
            </div>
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
/* Rock-coverage colours: existing palette tokens (red = --rival, amber = --gold, green = --rank-up). The number always stays beside the colour. */
.level-low {
  color: var(--rival);
}
.level-mid {
  color: var(--gold);
}
.level-high {
  color: var(--rank-up);
}
.coverage {
  margin-top: 8px;
}
.coverage-summary {
  margin: 4px 0;
  font-size: 12px;
}
.coverage-note {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--muted);
}
.badge {
  display: inline-block;
  margin-right: 6px;
  padding: 0 8px;
  border: 1px solid currentColor;
  border-radius: 999px;
  font-weight: 600;
}
.badge-pass {
  color: var(--rank-up);
}
.badge-fail {
  color: var(--rival);
}
.badge-exempt {
  color: var(--muted);
}
.chip {
  display: inline-block;
  margin: 0 4px 2px 0;
  padding: 0 8px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
}
</style>
