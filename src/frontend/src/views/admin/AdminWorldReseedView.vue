<script setup lang="ts">
import { computed, markRaw, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import WorldMapCanvas from '../../components/map/WorldMapCanvas.vue';
import WorldReviewPanel from '../../components/admin/WorldReviewPanel.vue';
import { api, ApiError } from '../../api/client';
import { useUnsavedInput } from '../../composables/useUnsavedInput';
import { WorldModel } from '../../lib/map/WorldModel';
import { MOUNTAIN_GEN_VERSION_LATEST } from '../../lib/map/worldGenerator';
import type {
  AdminWorldResponse,
  WorldGenerationSettings,
  WorldGenerationSettingsOverrides,
  WorldReviewFinding,
  WorldSeedPreviewResponse,
  WorldSeedReviewResponse,
} from '../../api/types';
import { formatShare, MAX_SCAN_COUNT, parseScan } from './worldReview';
import type { TileOrientation } from '../../lib/map/types';
import type { MessageSchema } from '../../i18n/schema';

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

// Issue #133: pick a candidate seed, look at the map it produces, and only
// then commit it. Committing regenerates the world's islands, which deletes
// every settlement in it — the backend refuses outright if any of them belong
// to a real player other than this admin, so the confirmation below guards
// against fat fingers, not against destroying someone else's game.
const route = useRoute();
const router = useRouter();

const worldId = computed(() => String(route.params.worldId ?? ''));
const world = ref<AdminWorldResponse | null>(null);
const loading = ref(true);
const loadError = ref<string | null>(null);

const seedInput = ref('');

/** The island/mountain knobs a preview/reseed request can override — see `GENERATION_FIELDS` for the form. */
type GenerationForm = Required<WorldGenerationSettingsOverrides>;

function formFrom(settings: WorldGenerationSettings): GenerationForm {
  return { ...settings };
}

/** Order the form renders in, plus each field's i18n label key and `<input>` constraints. */
const GENERATION_FIELDS: {
  key: keyof GenerationForm;
  labelKey: string;
  min: number;
  max?: number;
  step: number;
}[] = [
  { key: 'islandCellSize', labelKey: 'islandCellSizeLabel', min: 16, max: 4096, step: 1 },
  { key: 'islandChance', labelKey: 'islandChanceLabel', min: 0.01, max: 1, step: 0.01 },
  { key: 'islandMaxReach', labelKey: 'islandMaxReachLabel', min: 0, max: 2000, step: 1 },
  { key: 'islandMinGap', labelKey: 'islandMinGapLabel', min: 0, max: 400, step: 1 },
  { key: 'islandMinWidth', labelKey: 'islandMinWidthLabel', min: 2, max: 200, step: 0.5 },
  { key: 'islandMaxWidth', labelKey: 'islandMaxWidthLabel', min: 2, max: 200, step: 0.5 },
  { key: 'islandMinSegments', labelKey: 'islandMinSegmentsLabel', min: 1, max: 24, step: 1 },
  { key: 'islandMaxSegments', labelKey: 'islandMaxSegmentsLabel', min: 1, max: 24, step: 1 },
  { key: 'islandMinElongation', labelKey: 'islandMinElongationLabel', min: 0, max: 20, step: 0.1 },
  { key: 'islandMaxElongation', labelKey: 'islandMaxElongationLabel', min: 0, max: 20, step: 0.1 },
  { key: 'islandMinBend', labelKey: 'islandMinBendLabel', min: 0, max: 1, step: 0.01 },
  { key: 'islandMaxBend', labelKey: 'islandMaxBendLabel', min: 0, max: 1, step: 0.01 },
  { key: 'islandCoastWarp', labelKey: 'islandCoastWarpLabel', min: 0, max: 60, step: 0.5 },
  { key: 'islandCoastWarpScale', labelKey: 'islandCoastWarpScaleLabel', min: 2, max: 400, step: 0.5 },
  { key: 'islandCoastNoise', labelKey: 'islandCoastNoiseLabel', min: 0, max: 3, step: 0.05 },
  { key: 'islandCoastNoiseScale', labelKey: 'islandCoastNoiseScaleLabel', min: 2, max: 400, step: 0.5 },
  { key: 'islandSmallShare', labelKey: 'islandSmallShareLabel', min: 0, max: 1, step: 0.01 },
  { key: 'islandLargeShare', labelKey: 'islandLargeShareLabel', min: 0, max: 1, step: 0.01 },
  { key: 'beachThreshold', labelKey: 'beachThresholdLabel', min: 0, max: 1, step: 0.01 },
  { key: 'mountainThreshold', labelKey: 'mountainThresholdLabel', min: 0, max: 1, step: 0.01 },
  { key: 'mountainRockiness', labelKey: 'mountainRockinessLabel', min: 0, max: 1, step: 0.01 },
  { key: 'forestRockiness', labelKey: 'forestRockinessLabel', min: 0, max: 1, step: 0.01 },
  { key: 'mountainGenVersion', labelKey: 'mountainGenVersionLabel', min: 1, max: MOUNTAIN_GEN_VERSION_LATEST, step: 1 },
  { key: 'minimumIslandTiles', labelKey: 'minimumIslandTilesLabel', min: 0, step: 1 },
];

// Pre-filled from the world's current values once it loads (see onMounted),
// so leaving every field untouched previews/reseeds exactly what the world
// already has. Cast away null only because it's briefly unset before the
// world response arrives; every field is always present by the time the
// form (v-if="world") renders.
const generation = ref<GenerationForm>({} as GenerationForm);
/** The generation values the current `preview` was actually generated with — reseed commits these, not whatever `generation` has drifted to since (same reasoning as the seed check in `canCommit`). */
const previewedGeneration = ref<GenerationForm | null>(null);

function resetGenerationToCurrent() {
  if (world.value) generation.value = formFrom(world.value.generation);
}

const preview = ref<WorldSeedPreviewResponse | null>(null);
// Outside Vue's reactivity for the same reason stores/world.ts keeps its own
// model out of it: the renderer reads this every frame.
const previewModel = shallowRef<WorldModel | null>(null);
const previewing = ref(false);
const previewError = ref<string | null>(null);
const fullscreen = ref(false);
const canvasRef = ref<InstanceType<typeof WorldMapCanvas> | null>(null);
/** The review finding the preview map was last centred on (highlighted in the table). */
const selectedFinding = ref<WorldReviewFinding | null>(null);

/** Centres the preview map on a review finding's representative hex. */
function focusFinding(finding: WorldReviewFinding) {
  selectedFinding.value = finding;
  canvasRef.value?.renderer?.panTo({ q: finding.q, r: finding.r });
}

// Seed scan: review a range of candidate seeds (POST review-seeds) and preview one of them.
const scanFrom = ref('');
const scanCount = ref('4');
const scanning = ref(false);
const scanError = ref<string | null>(null);
const scanResult = ref<WorldSeedReviewResponse | null>(null);

async function runScan() {
  if (scanning.value) return;
  const parsed = parseScan(scanFrom.value, scanCount.value);
  if (parsed === 'badSeed') {
    scanError.value = t('adminWorldReseed.seedMustBeInteger');
    return;
  }
  if (parsed === 'badCount') {
    scanError.value = t('adminWorldReview.scanCountRange', { max: MAX_SCAN_COUNT });
    return;
  }

  scanning.value = true;
  scanError.value = null;
  try {
    scanResult.value = await api.adminReviewWorldSeeds(worldId.value, { ...parsed, generation: { ...generation.value } });
  } catch (err) {
    scanError.value = err instanceof ApiError ? err.message : t('adminWorldReview.scanError');
    scanResult.value = null;
  } finally {
    scanning.value = false;
  }
}

/** Previews a seed from the scan list: the same as typing it into the seed field and pressing "Preview seed". */
function previewScanned(seed: number) {
  seedInput.value = String(seed);
  void runPreview();
}

const confirmName = ref('');
// The destructive reseed's typed confirmation; the generation fields are re-derivable tuning.
useUnsavedInput(() => confirmName.value !== '');
const committing = ref(false);
const commitError = ref<string | null>(null);
const committed = ref<{ seed: number; islandCount: number; deletedSettlements: number } | null>(null);

/** A seed the backend will accept: a non-negative signed-32-bit integer. */
function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

function randomizeSeed() {
  seedInput.value = String(randomSeed());
}

const parsedSeed = computed(() => {
  const value = Number(seedInput.value);
  return Number.isInteger(value) ? value : null;
});

const nameMatches = computed(
  () => world.value !== null && confirmName.value.trim() === world.value.name,
);

function generationMatches(a: GenerationForm | null, b: GenerationForm | null): boolean {
  return a !== null && b !== null && GENERATION_FIELDS.every((f) => a[f.key] === b[f.key]);
}

// Only a seed *and* a generation-parameter set that have actually been looked
// at may be committed — the whole point of the preview is that nobody
// reseeds a map sight-unseen, generation knobs included.
const canCommit = computed(
  () =>
    preview.value !== null &&
    parsedSeed.value === preview.value.seed &&
    generationMatches(generation.value, previewedGeneration.value) &&
    nameMatches.value,
);

onMounted(async () => {
  try {
    // There is no single-world admin GET; the list is the admin world source
    // everywhere else in this section too (see stores/adminWorld.ts).
    const worlds = await api.adminListWorlds();
    world.value = worlds.find((w) => w.id === worldId.value) ?? null;
    if (!world.value) {
      loadError.value = t('adminWorldReseed.noSuchWorld');
    } else {
      resetGenerationToCurrent();
    }
  } catch {
    loadError.value = t('adminWorldReseed.loadError');
  } finally {
    loading.value = false;
  }
  randomizeSeed();
  scanFrom.value = seedInput.value;
});

async function runPreview() {
  if (previewing.value) return;
  const seed = parsedSeed.value;
  if (seed === null) {
    previewError.value = t('adminWorldReseed.seedMustBeInteger');
    return;
  }

  previewing.value = true;
  previewError.value = null;
  try {
    const requestedGeneration = { ...generation.value };
    const result = await api.adminPreviewWorldSeed(worldId.value, { seed, generation: requestedGeneration });
    preview.value = result;
    selectedFinding.value = null;
    previewedGeneration.value = requestedGeneration;
    previewModel.value = markRaw(buildPreviewModel(result));
  } catch (err) {
    previewError.value = err instanceof ApiError ? err.message : t('adminWorldReseed.previewError');
    preview.value = null;
    previewedGeneration.value = null;
    previewModel.value = null;
  } finally {
    previewing.value = false;
  }
}

/**
 * The throwaway `WorldModel` the preview renders from. Terrain itself is not
 * in the response and does not need to be: `worldGenerator.ts` derives it from
 * the seed and the generation constants exactly as the backend's
 * `TerrainSampler` does — so the model is built with the constants the
 * candidate was generated with (`result.generation`, world radius included),
 * not the defaults — and only the islands, rivers and giants, which no client
 * can derive, come over the wire. Islands have no id here (nothing was
 * persisted), so their index stands in as a label key.
 */
function buildPreviewModel(result: WorldSeedPreviewResponse): WorldModel {
  const model = new WorldModel(result.seed, result.generation);
  model.setIslands(
    result.islands.map((island) => ({
      id: `preview-${island.index}`,
      name: island.name,
      q: island.q,
      r: island.r,
    })),
  );
  model.setRiverTiles(
    result.islands.flatMap((island) =>
      island.riverTiles.map((tile) => ({
        q: tile.q,
        r: tile.r,
        shape: tile.shape,
        inDirections: tile.inDirections as TileOrientation[],
        outDirection: tile.outDirection as TileOrientation | null,
        width: tile.width ?? 'river',
        wasted: island.wasted,
      })),
    ),
  );
  model.addPeakPlansOnDemand();
  model.setGiants(
    result.islands.flatMap((island) =>
      island.giants.map((giant) => ({
        family: giant.family,
        anchor: { q: giant.q, r: giant.r },
        orientation: giant.orientation as TileOrientation,
      })),
    ),
  );
  return model;
}

async function commit() {
  if (!world.value || !preview.value || committing.value || !canCommit.value) return;

  // Same window.confirm() pattern as AdminWorldsView's run-state actions, but
  // behind the re-typed world name above: unlike a pause, this one cannot be
  // undone by clicking the opposite button.
  const message = t('adminWorldReseed.confirmReseed', {
    name: world.value.name,
    seed: preview.value.seed,
    playerCount: world.value.playerCount,
  });
  if (!window.confirm(message)) return;

  committing.value = true;
  commitError.value = null;
  try {
    const result = await api.adminReseedWorld(worldId.value, {
      confirmWorldName: confirmName.value.trim(),
      seed: preview.value.seed,
      // canCommit already guarantees this matches the last preview.
      generation: previewedGeneration.value ?? undefined,
    });
    world.value = result.world;
    committed.value = {
      seed: result.seed,
      islandCount: result.islandCount,
      deletedSettlements: result.deletedSettlements,
    };
    confirmName.value = '';
    resetGenerationToCurrent();
    previewedGeneration.value = null;
  } catch (err) {
    commitError.value = err instanceof ApiError ? err.message : t('adminWorldReseed.reseedError');
  } finally {
    committing.value = false;
  }
}

function back() {
  void router.push('/admin/worlds');
}
</script>

<template>
  <div class="reseed">
    <p v-if="loading">{{ $t('adminWorldReseed.loading') }}</p>
    <p v-else-if="loadError" class="error">{{ loadError }}</p>

    <template v-else-if="world">
      <header class="head">
        <h1>{{ $t('adminWorldReseed.heading', { name: world.name }) }}</h1>
        <button class="secondary" @click="back">{{ $t('adminWorldReseed.backToWorlds') }}</button>
      </header>

      <p class="current-seed" data-testid="current-seed">
        {{ $t('adminWorldReseed.currentSeed', { seed: world.seed }) }}
      </p>

      <p class="warning">
        {{ $t('adminWorldReseed.warning', { playerCount: world.playerCount }) }}
      </p>

      <section class="panel">
        <h2>{{ $t('adminWorldReseed.generationHeading') }}</h2>
        <p class="hint">{{ $t('adminWorldReseed.generationHint') }}</p>
        <div class="generation-grid">
          <div v-for="field in GENERATION_FIELDS" :key="field.key" class="generation-field">
            <label :for="`gen-${field.key}`">{{ $t(`adminWorldReseed.${field.labelKey}`) }}</label>
            <input
              :id="`gen-${field.key}`"
              v-model.number="generation[field.key]"
              type="number"
              :min="field.min"
              :max="field.max"
              :step="field.step"
              :data-testid="`gen-${field.key}`"
            />
          </div>
        </div>
        <button class="secondary" data-testid="reset-generation" @click="resetGenerationToCurrent">
          {{ $t('adminWorldReseed.resetToCurrent') }}
        </button>
      </section>

      <section class="panel">
        <div class="controls">
          <label for="seed">{{ $t('adminWorldReseed.seedLabel') }}</label>
          <input id="seed" v-model="seedInput" type="number" step="1" />
          <button class="secondary" @click="randomizeSeed">{{ $t('adminWorldReseed.randomize') }}</button>
          <button :disabled="previewing" @click="runPreview">
            {{ previewing ? $t('adminWorldReseed.generating') : $t('adminWorldReseed.previewSeed') }}
          </button>
        </div>

        <p v-if="previewError" class="error">{{ previewError }}</p>
        <p v-else-if="preview" class="summary" data-testid="preview-summary">
          {{ $t('adminWorldReseed.previewSummary', { seed: preview.seed, islandCount: preview.islandCount, landTileCount: preview.landTileCount }) }}
        </p>
      </section>

      <section class="panel" data-testid="seed-scan">
        <h2>{{ $t('adminWorldReview.scanHeading') }}</h2>
        <p class="hint">{{ $t('adminWorldReview.scanHint') }}</p>
        <div class="controls">
          <label for="scan-from">{{ $t('adminWorldReview.scanFrom') }}</label>
          <input id="scan-from" v-model="scanFrom" type="number" step="1" data-testid="scan-from" />
          <label for="scan-count">{{ $t('adminWorldReview.scanCount') }}</label>
          <input
            id="scan-count"
            v-model="scanCount"
            class="count"
            type="number"
            min="1"
            :max="MAX_SCAN_COUNT"
            step="1"
            data-testid="scan-count"
          />
          <button :disabled="scanning" data-testid="scan-seeds" @click="runScan">
            {{ scanning ? $t('adminWorldReview.scanning') : $t('adminWorldReview.scan') }}
          </button>
        </div>
        <p v-if="scanError" class="error" data-testid="scan-error">{{ scanError }}</p>
        <table v-else-if="scanResult" class="scan-table" data-testid="scan-results">
          <thead>
            <tr>
              <th>{{ $t('adminWorldReview.colSeed') }}</th>
              <th>{{ $t('adminWorldReview.colErrors') }}</th>
              <th>{{ $t('adminWorldReview.colWarnings') }}</th>
              <th>{{ $t('adminWorldReview.colCutOff') }}</th>
              <th>{{ $t('adminWorldReview.colMissingBog') }}</th>
              <th>{{ $t('adminWorldReview.colNoLandingSpots') }}</th>
              <th>{{ $t('adminWorldReview.colLandingSpots') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in scanResult.seeds" :key="s.seed" data-testid="scan-row">
              <td>{{ s.seed }}</td>
              <td :class="{ bad: s.errors > 0 }">{{ s.errors }}</td>
              <td>{{ s.warnings }}</td>
              <td>{{ s.cutOffTiles }} ({{ formatShare(s.cutOffShare) }})</td>
              <td :class="{ bad: s.islandsMissingBog > 0 }">{{ s.islandsMissingBog }}</td>
              <td>{{ s.islandsWithoutLandingSpots }}</td>
              <td>{{ s.landingSpots }}</td>
              <td>
                <button class="secondary" :disabled="previewing" data-testid="scan-preview" @click="previewScanned(s.seed)">
                  {{ $t('adminWorldReview.previewThis') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <div v-if="previewModel" class="preview-layout">
        <section class="map-panel" :class="{ fullscreen }">
          <WorldMapCanvas ref="canvasRef" :world-model="previewModel" player-id="admin-preview" />
          <button class="expand" @click="fullscreen = !fullscreen">
            {{ fullscreen ? $t('adminWorldReseed.exitFullScreen') : $t('adminWorldReseed.fullScreen') }}
          </button>
        </section>
        <WorldReviewPanel
          v-if="preview?.review"
          class="review-panel"
          :review="preview.review"
          :selected="selectedFinding"
          @select="focusFinding"
        />
      </div>

      <section v-if="preview" class="panel danger">
        <h2>{{ $t('adminWorldReseed.commitHeading') }}</h2>
        <p>
          {{ $t('adminWorldReseed.confirmNamePrefix') }}<code>{{ world.name }}</code
          >{{ $t('adminWorldReseed.confirmNameSuffix') }}
        </p>
        <div class="controls">
          <label for="confirm-name">{{ $t('adminWorldReseed.worldNameLabel') }}</label>
          <input id="confirm-name" v-model="confirmName" type="text" autocomplete="off" />
          <button class="destructive" :disabled="!canCommit || committing" @click="commit">
            {{ committing ? $t('adminWorldReseed.reseeding') : $t('adminWorldReseed.reseedWorld') }}
          </button>
        </div>
        <p v-if="commitError" class="error">{{ commitError }}</p>
        <p v-if="committed" class="done" data-testid="reseed-done">
          {{ $t('adminWorldReseed.reseedDone', { seed: committed.seed, islandCount: committed.islandCount, deletedSettlements: committed.deletedSettlements }) }}
        </p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.reseed h1 {
  margin: 0 0 16px;
}
.warning {
  color: var(--rival);
  font-size: 14px;
  max-width: 70ch;
}
.current-seed {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--muted);
}
.panel {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 10px;
  padding: 16px 20px;
  margin-bottom: 16px;
}
.panel h2 {
  margin: 0 0 8px;
  font-size: 16px;
}
.panel.danger {
  border-color: var(--rival);
}
.controls {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.controls label {
  font-size: 13px;
  color: var(--muted);
}
.summary {
  margin: 12px 0 0;
  font-size: 13px;
  color: var(--muted);
}
.hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--muted);
  max-width: 70ch;
}
.generation-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.generation-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.generation-field label {
  font-size: 12px;
  color: var(--muted);
}
.generation-field input {
  width: 100%;
}
.done {
  font-size: 13px;
}
.error {
  color: var(--rival);
  font-size: 13px;
}
/* WorldMapCanvas's own container is absolutely positioned to its parent's
   box, so the preview needs a sized, positioned frame to fill. */
.preview-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(320px, 420px);
  gap: 16px;
  margin-bottom: 16px;
}
@media (max-width: 960px) {
  .preview-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.preview-layout .map-panel {
  margin-bottom: 0;
}
.review-panel {
  max-height: max(420px, calc(100dvh - 420px));
}
.scan-table {
  margin-top: 12px;
  border-collapse: collapse;
  font-size: 13px;
}
.scan-table th {
  text-align: left;
  font-weight: 500;
  color: var(--muted);
  padding: 4px 10px 4px 0;
}
.scan-table td {
  padding: 4px 10px 4px 0;
  border-top: 1px solid var(--panel-border);
  font-variant-numeric: tabular-nums;
}
.scan-table td.bad {
  color: var(--rival);
  font-weight: 600;
}
input.count {
  width: 5em;
}
.map-panel {
  position: relative;
  height: max(420px, calc(100vh - 420px));
  /* Mobile-readiness audit: 100dvh tracks mobile Safari's real visible
     viewport, as a progressive enhancement over the 100vh above. */
  height: max(420px, calc(100dvh - 420px));
  border: 1px solid var(--panel-border);
  border-radius: 10px;
  overflow: hidden;
  margin-bottom: 16px;
}
.map-panel.fullscreen {
  position: fixed;
  inset: 0;
  z-index: 50;
  height: auto;
  border-radius: 0;
  margin: 0;
}
.expand {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 1;
}
button {
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 6px 12px;
  font-weight: 600;
  cursor: pointer;
}
button.secondary {
  background: none;
  border: 1px solid var(--panel-border);
  color: var(--text);
}
button.destructive {
  background: var(--rival);
  color: #fff;
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
