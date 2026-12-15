<script setup lang="ts">
// The wizard an admin goes through to start a world's midgame (like the endgame: per world, at an instant the admin picks):
// the expected player count, the world's islands on its map (free or settled), what the free islands and that count suggest
// for the copies of each rune, the Bifröst pacing and the instant, all prefilled and editable. Starting sends them in one
// settings request; the backend refuses a midgame without the three rune settings.
import { markRaw, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type {
  AdminWorldResponse,
  IslandTerrainResponse,
  MidgameIslandResponse,
  RuneSettingsSuggestionResponse,
  WorldResponse,
} from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import { formatDateTime, parseDateTime } from '../../lib/dateTimeFormat';
import { WorldModel } from '../../lib/map/WorldModel';
import type { TileOrientation } from '../../lib/map/types';
import DateTimeField from './DateTimeField.vue';
import WorldMapCanvas from '../map/WorldMapCanvas.vue';
import NestedDialog from '../modal/NestedDialog.vue';

const props = defineProps<{ world: AdminWorldResponse }>();
const emit = defineEmits<{ close: []; started: [world: AdminWorldResponse] }>();

const { t, locale } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const open = ref(true);
const expectedPlayers = ref(String(props.world.maxPlayers));
const suggestion = ref<RuneSettingsSuggestionResponse | null>(null);
const copies = ref('');
const wakeInterval = ref('');
const leadTime = ref('');
// The instant as typed in the UI language's layout; defaults to now.
const startAt = ref(formatDateTime(props.world.midgameAt ?? new Date(), locale.value));
const error = ref<string | null>(null);
const saving = ref(false);

// The same renderer the seed preview of the reseed page uses, outside Vue's reactivity for the same reason.
const mapModel = shallowRef<WorldModel | null>(null);
const canvasRef = ref<InstanceType<typeof WorldMapCanvas> | null>(null);
const selectedIsland = ref<string | null>(null);

async function loadSuggestion(): Promise<boolean> {
  const players = Number(expectedPlayers.value);
  if (!Number.isInteger(players) || players < 0) return false;
  try {
    suggestion.value = await api.adminGetRuneSettingsSuggestion(props.world.id, players);
    error.value = null;
    return true;
  } catch {
    error.value = t('adminWorlds.midgame.loadError');
    return false;
  }
}

// The public world (seed and the full generation constants) and its terrain are what the player map reads too.
function buildMapModel(world: WorldResponse, islands: MidgameIslandResponse[], terrain: IslandTerrainResponse[]): WorldModel {
  const model = new WorldModel(world.seed, world.generation);
  model.setMountainStyle(world.mountainStyle);
  model.setIslands(islands.map((island) => ({ id: island.id, name: island.name, q: island.q, r: island.r })));
  const terrainById = new Map(terrain.map((island) => [island.id, island]));
  model.setRiverTiles(
    islands.flatMap((island) =>
      (terrainById.get(island.id)?.riverTiles ?? []).map((tile) => ({
        q: tile.q,
        r: tile.r,
        shape: tile.shape,
        inDirections: tile.inDirections as TileOrientation[],
        outDirection: tile.outDirection as TileOrientation | null,
        width: tile.width ?? 'river',
        wasted: false,
      })),
    ),
  );
  model.addPeakPlansOnDemand();
  model.setBogTiles(
    islands.flatMap((island) =>
      (terrainById.get(island.id)?.bogTiles ?? []).map((tile) => ({
        q: tile.q,
        r: tile.r,
        kind: tile.kind,
        inDirections: tile.inDirections as TileOrientation[],
        outDirection: tile.outDirection as TileOrientation | null,
        waterEdges: tile.waterEdges as TileOrientation[],
      })),
    ),
  );
  return model;
}

// Prefilled from what the world already stores (a scheduled midgame being changed) or else from the suggestion and the defaults.
onMounted(async () => {
  if (!(await loadSuggestion()) || !suggestion.value) return;
  copies.value = String(props.world.runeCopies ?? suggestion.value.recommendedCopies);
  wakeInterval.value = String(props.world.bifrostWakeIntervalHours ?? suggestion.value.defaultBifrostWakeIntervalHours);
  leadTime.value = String(props.world.bifrostLeadTimeHours ?? suggestion.value.defaultBifrostLeadTimeHours);
  copiesEdited = props.world.runeCopies !== null;
  try {
    const [publicWorld, terrain] = await Promise.all([api.getWorld(props.world.id), api.getTerrainChunks(props.world.id)]);
    mapModel.value = markRaw(buildMapModel(publicWorld, suggestion.value.islands, terrain));
  } catch {
    error.value = t('adminWorlds.midgame.loadError');
  }
});

// A new expected player count changes the suggestion; the copies follow the new recommendation until the admin edits them.
let copiesEdited = false;
function onCopiesInput() {
  copiesEdited = true;
}
async function onExpectedPlayersChange() {
  if ((await loadSuggestion()) && !copiesEdited && suggestion.value) copies.value = String(suggestion.value.recommendedCopies);
}

/** Centres the map on an island of the list. */
function focusIsland(island: MidgameIslandResponse) {
  selectedIsland.value = island.id;
  canvasRef.value?.renderer?.panTo({ q: island.q, r: island.r });
}

/** Free islands first, then the ones with the most free land: where the hörgr go first. */
function sortedIslands(islands: MidgameIslandResponse[]): MidgameIslandResponse[] {
  return [...islands].sort((a, b) => Number(b.free) - Number(a.free) || b.freeLandShare - a.freeLandShare || a.index - b.index);
}

function positiveHours(text: string): number | null {
  const value = Number(text);
  return String(text).trim() !== '' && Number.isFinite(value) && value > 0 ? value : null;
}

async function start() {
  if (saving.value) return;
  const min = suggestion.value?.minCopies ?? 2;
  const runeCopies = Number(copies.value);
  if (!Number.isInteger(runeCopies) || runeCopies < min) {
    error.value = t('adminWorlds.midgame.invalidCopies', { min });
    return;
  }
  const interval = positiveHours(wakeInterval.value);
  const lead = positiveHours(leadTime.value);
  if (interval === null || lead === null) {
    error.value = t('adminWorlds.midgame.invalidHours');
    return;
  }
  const at = parseDateTime(startAt.value, locale.value);
  if (!at.ok) {
    error.value = t('adminWorlds.midgame.invalidStartAt');
    return;
  }

  saving.value = true;
  error.value = null;
  try {
    const updated = await api.adminUpdateWorldSettings(props.world.id, {
      midgameAt: at.iso ?? new Date().toISOString(),
      runeCopies,
      bifrostWakeIntervalHours: interval,
      bifrostLeadTimeHours: lead,
    });
    emit('started', updated);
    open.value = false;
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('adminWorlds.midgame.startError');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <NestedDialog
    :open="open"
    :label="t('adminWorlds.midgame.title', { name: world.name })"
    @close="open = false"
    @closed="emit('close')"
  >
    <form class="wizard" data-testid="midgame-wizard" @submit.prevent="start">
      <h2>{{ t('adminWorlds.midgame.title', { name: world.name }) }}</h2>

      <section v-if="mapModel" class="map-section" data-testid="midgame-map">
        <h3>{{ t('adminWorlds.midgame.mapHeading') }}</h3>
        <div class="map">
          <WorldMapCanvas ref="canvasRef" :world-model="mapModel" player-id="admin-preview" />
        </div>
        <p class="legend">
          <span class="dot free" />{{ t('adminWorlds.midgame.legendFree') }}
          <span class="dot settled" />{{ t('adminWorlds.midgame.legendSettled') }}
        </p>
        <ul v-if="suggestion" class="islands" data-testid="midgame-islands">
          <li
            v-for="island in sortedIslands(suggestion.islands)"
            :key="island.id"
            :class="{ selected: selectedIsland === island.id }"
            :data-free="island.free"
            data-testid="midgame-island"
            tabindex="0"
            @click="focusIsland(island)"
            @keydown.enter="focusIsland(island)"
          >
            <span class="dot" :class="island.free ? 'free' : 'settled'" />
            <span class="name">{{ island.name }}</span>
            <span class="share">{{ t('adminWorlds.midgame.freeLand', { percent: Math.round(island.freeLandShare * 100) }) }}</span>
          </li>
        </ul>
      </section>

      <label>
        {{ t('adminWorlds.midgame.expectedPlayers') }}
        <input v-model="expectedPlayers" type="number" min="0" step="1" data-testid="wizard-expected-players" @change="onExpectedPlayersChange" />
      </label>

      <ul v-if="suggestion" class="suggestion" data-testid="wizard-suggestion">
        <li>{{ t('adminWorlds.midgame.freeIslands', { count: suggestion.freeIslands }) }}</li>
        <li>{{ t('adminWorlds.midgame.byIslands', { count: suggestion.copiesByIslands }) }}</li>
        <li>{{ t('adminWorlds.midgame.byPlayers', { count: suggestion.copiesByPlayers }) }}</li>
        <li>{{ t('adminWorlds.midgame.recommended', { count: suggestion.recommendedCopies }) }}</li>
      </ul>

      <label>
        {{ t('adminWorlds.midgame.copies') }}
        <input v-model="copies" type="number" min="2" step="1" data-testid="wizard-copies" @input="onCopiesInput" />
        <small>{{ t('adminWorlds.midgame.copiesHint', { min: suggestion?.minCopies ?? 2 }) }}</small>
      </label>
      <label>
        {{ t('adminWorlds.midgame.wakeInterval') }}
        <input v-model="wakeInterval" type="number" min="0" step="any" data-testid="wizard-wake-interval" />
      </label>
      <label>
        {{ t('adminWorlds.midgame.leadTime') }}
        <input v-model="leadTime" type="number" min="0" step="any" data-testid="wizard-lead-time" />
      </label>
      <label>
        {{ t('adminWorlds.midgame.startAt') }}
        <DateTimeField v-model="startAt" data-testid="wizard-start-at" />
        <small>{{ t('adminWorlds.midgame.startAtHint') }}</small>
      </label>

      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <div class="buttons">
        <button type="button" class="cancel" @click="open = false">{{ t('common.buttons.cancel') }}</button>
        <button type="submit" :disabled="saving || !suggestion" data-testid="wizard-start">
          {{ saving ? t('adminWorlds.midgame.starting') : t('adminWorlds.midgame.start') }}
        </button>
      </div>
    </form>
  </NestedDialog>
</template>

<style scoped>
.wizard {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
h2 {
  margin: 0;
  font-size: 17px;
}
h3 {
  margin: 0 0 6px;
  font-size: 14px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--muted);
}
input {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  padding: 4px 8px;
  color: var(--text);
}
small {
  font-size: 12px;
}
.map {
  position: relative;
  height: 260px;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  overflow: hidden;
}
.legend {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 0;
  font-size: 12px;
  color: var(--muted);
}
.dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
.dot.free {
  background: var(--gold);
}
.dot.settled {
  background: var(--rival);
}
.islands {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 140px;
  overflow-y: auto;
  font-size: 13px;
}
.islands li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 6px;
  cursor: pointer;
}
.islands li.selected {
  background: var(--panel-border);
}
.islands .name {
  flex: 1;
}
.islands .share {
  color: var(--muted);
}
.suggestion {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
}
.error {
  margin: 0;
  color: var(--rival);
  font-size: 13px;
}
.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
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
button.cancel {
  background: transparent;
  color: var(--text);
  border: 1px solid var(--panel-border);
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
