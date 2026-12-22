<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../../api/client';
import type { WorldPatternPreviewEntry } from '../../api/types';

// The world part of a role assignment (docs/tech/admin-permissions.md): "All worlds" is the pattern `*`, otherwise
// explicit worlds plus case-insensitive name patterns. The pattern preview is the server's own match
// (`GET /admin/role-assignments/preview`), so the glob is never re-implemented here.

const ALL = '*';
const DEBOUNCE_MS = 250;

const props = defineProps<{
  /** Every world, for the multi-select. */
  worlds: WorldPatternPreviewEntry[];
}>();

const model = defineModel<{ worldIds: string[]; worldPatterns: string[] }>({ required: true });

const allWorlds = computed(() => model.value.worldPatterns.includes(ALL));
const customPatterns = computed(() => model.value.worldPatterns.filter((p) => p !== ALL));
const newPattern = ref('');
const preview = ref<WorldPatternPreviewEntry[]>([]);
let timer: ReturnType<typeof setTimeout> | null = null;
let controller: AbortController | null = null;

function setAllWorlds(on: boolean) {
  // "All worlds" covers everything: the other choices are dropped rather than kept hidden behind it.
  model.value = on
    ? { worldIds: [], worldPatterns: [ALL] }
    : { worldIds: model.value.worldIds, worldPatterns: customPatterns.value };
}

function toggleWorld(id: string) {
  const ids = model.value.worldIds.includes(id)
    ? model.value.worldIds.filter((w) => w !== id)
    : [...model.value.worldIds, id];
  model.value = { ...model.value, worldIds: ids };
}

function addPattern() {
  const pattern = newPattern.value.trim();
  if (pattern === '' || pattern === ALL || model.value.worldPatterns.includes(pattern)) {
    newPattern.value = '';
    return;
  }
  model.value = { ...model.value, worldPatterns: [...model.value.worldPatterns, pattern] };
  newPattern.value = '';
}

function removePattern(pattern: string) {
  model.value = { ...model.value, worldPatterns: model.value.worldPatterns.filter((p) => p !== pattern) };
}

function cancelPending() {
  if (timer) clearTimeout(timer);
  timer = null;
  controller?.abort();
  controller = null;
}

// Keyed by the pattern text: picking worlds does not change the preview.
watch(
  () => customPatterns.value.join('\n'),
  () => {
    const patterns = customPatterns.value;
    cancelPending();
    if (patterns.length === 0) {
      preview.value = [];
      return;
    }
    timer = setTimeout(async () => {
      controller = new AbortController();
      const mine = controller;
      try {
        const found = await api.adminPreviewWorldPatterns(patterns, mine.signal);
        if (controller === mine) preview.value = found;
      } catch {
        if (controller === mine) preview.value = [];
      }
    }, DEBOUNCE_MS);
  },
  { immediate: true },
);

onBeforeUnmount(cancelPending);
</script>

<template>
  <fieldset class="scope" data-testid="world-scope">
    <legend>{{ $t('adminRoles.scope.legend') }}</legend>
    <label class="inline">
      <input type="checkbox" :checked="allWorlds" data-testid="scope-all-worlds" @change="setAllWorlds(($event.target as HTMLInputElement).checked)" />
      {{ $t('adminRoles.scope.allWorlds') }}
    </label>

    <template v-if="!allWorlds">
      <p class="muted">{{ $t('adminRoles.scope.worlds') }}</p>
      <ul class="world-list">
        <li v-for="world in props.worlds" :key="world.worldId">
          <label class="inline">
            <input
              type="checkbox"
              :checked="model.worldIds.includes(world.worldId)"
              :data-testid="`scope-world-${world.worldId}`"
              @change="toggleWorld(world.worldId)"
            />
            {{ world.name }}
          </label>
        </li>
      </ul>

      <p class="muted">{{ $t('adminRoles.scope.patterns') }}</p>
      <ul v-if="customPatterns.length > 0" class="chips" data-testid="scope-patterns">
        <li v-for="pattern in customPatterns" :key="pattern" class="chip">
          <code>{{ pattern }}</code>
          <button
            type="button"
            :aria-label="$t('adminRoles.scope.removePattern', { pattern })"
            :data-testid="`scope-pattern-remove-${pattern}`"
            @click="removePattern(pattern)"
          >
            ×
          </button>
        </li>
      </ul>
      <div class="pattern-add">
        <input
          v-model="newPattern"
          type="text"
          maxlength="100"
          :placeholder="$t('adminRoles.scope.patternPlaceholder')"
          data-testid="scope-pattern-input"
          @keydown.enter.prevent="addPattern"
        />
        <button type="button" data-testid="scope-pattern-add" @click="addPattern">
          {{ $t('adminRoles.scope.addPattern') }}
        </button>
      </div>
      <p class="muted">{{ $t('adminRoles.scope.patternHint') }}</p>
      <div v-if="customPatterns.length > 0" data-testid="scope-preview">
        <p class="muted">{{ $t('adminRoles.scope.previewHeading') }}</p>
        <p v-if="preview.length === 0" class="muted">{{ $t('adminRoles.scope.previewNone') }}</p>
        <ul v-else class="world-list">
          <li v-for="world in preview" :key="world.worldId">{{ world.name }}</li>
        </ul>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.scope {
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 10px 12px;
  margin: 0;
  min-width: 0;
}
.inline {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
}
.muted {
  color: var(--muted);
  font-size: 13px;
  margin: 8px 0 4px;
}
.world-list,
.chips {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}
.chips {
  gap: 6px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
  font-size: 14px;
}
.chip button {
  padding: 0 8px;
  line-height: 1.4;
}
.pattern-add {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
</style>
