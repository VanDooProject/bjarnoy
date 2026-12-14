<script setup lang="ts">
// The wizard an admin goes through to activate a world: the expected player count, what the world's size and that count
// suggest for the copies of each rune, and the Bifröst pacing, all prefilled and editable. Activating sends the four rune
// settings together with the status change (the backend refuses an activation without them).
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { AdminWorldResponse, RuneSettingsSuggestionResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import NestedDialog from '../modal/NestedDialog.vue';

const props = defineProps<{ world: AdminWorldResponse }>();
const emit = defineEmits<{ close: []; activated: [world: AdminWorldResponse] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const open = ref(true);
const expectedPlayers = ref(String(props.world.maxPlayers));
const suggestion = ref<RuneSettingsSuggestionResponse | null>(null);
const copies = ref('');
const startAfter = ref('');
const wakeInterval = ref('');
const leadTime = ref('');
const error = ref<string | null>(null);
const saving = ref(false);

async function loadSuggestion(): Promise<boolean> {
  const players = Number(expectedPlayers.value);
  if (!Number.isInteger(players) || players < 0) return false;
  try {
    suggestion.value = await api.adminGetRuneSettingsSuggestion(props.world.id, players);
    error.value = null;
    return true;
  } catch {
    error.value = t('adminWorlds.runes.wizard.loadError');
    return false;
  }
}

// Prefilled from what the world already stores (re-activation) or else from the suggestion and the default pacing.
onMounted(async () => {
  if (!(await loadSuggestion()) || !suggestion.value) return;
  copies.value = String(props.world.runeCopies ?? suggestion.value.recommendedCopies);
  startAfter.value = String(props.world.bifrostStartAfterHours ?? suggestion.value.defaultBifrostStartAfterHours);
  wakeInterval.value = String(props.world.bifrostWakeIntervalHours ?? suggestion.value.defaultBifrostWakeIntervalHours);
  leadTime.value = String(props.world.bifrostLeadTimeHours ?? suggestion.value.defaultBifrostLeadTimeHours);
  copiesEdited = props.world.runeCopies !== null;
});

// A new expected player count changes the suggestion; the copies follow the new recommendation until the admin edits them.
let copiesEdited = false;
function onCopiesInput() {
  copiesEdited = true;
}
async function onExpectedPlayersChange() {
  if ((await loadSuggestion()) && !copiesEdited && suggestion.value) copies.value = String(suggestion.value.recommendedCopies);
}

function positiveHours(text: string): number | null {
  const value = Number(text);
  return String(text).trim() !== '' && Number.isFinite(value) && value > 0 ? value : null;
}

async function activate() {
  if (saving.value) return;
  const min = suggestion.value?.minCopies ?? 2;
  const runeCopies = Number(copies.value);
  if (!Number.isInteger(runeCopies) || runeCopies < min) {
    error.value = t('adminWorlds.runes.invalidCopies', { min });
    return;
  }
  const start = positiveHours(startAfter.value);
  const interval = positiveHours(wakeInterval.value);
  const lead = positiveHours(leadTime.value);
  if (start === null || interval === null || lead === null) {
    error.value = t('adminWorlds.runes.invalidHours');
    return;
  }

  saving.value = true;
  error.value = null;
  try {
    const updated = await api.adminUpdateWorldSettings(props.world.id, {
      status: 'active',
      runeCopies,
      bifrostStartAfterHours: start,
      bifrostWakeIntervalHours: interval,
      bifrostLeadTimeHours: lead,
    });
    emit('activated', updated);
    open.value = false;
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('adminWorlds.runes.wizard.activateError');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <NestedDialog
    :open="open"
    :label="t('adminWorlds.runes.wizard.title', { name: world.name })"
    @close="open = false"
    @closed="emit('close')"
  >
    <form class="wizard" data-testid="activation-wizard" @submit.prevent="activate">
      <h2>{{ t('adminWorlds.runes.wizard.title', { name: world.name }) }}</h2>

      <label>
        {{ t('adminWorlds.runes.wizard.expectedPlayers') }}
        <input v-model="expectedPlayers" type="number" min="0" step="1" data-testid="wizard-expected-players" @change="onExpectedPlayersChange" />
      </label>

      <ul v-if="suggestion" class="suggestion" data-testid="wizard-suggestion">
        <li>{{ t('adminWorlds.runes.wizard.freeIslands', { count: suggestion.freeIslands }) }}</li>
        <li>{{ t('adminWorlds.runes.wizard.byIslands', { count: suggestion.copiesByIslands }) }}</li>
        <li>{{ t('adminWorlds.runes.wizard.byPlayers', { count: suggestion.copiesByPlayers }) }}</li>
        <li>{{ t('adminWorlds.runes.wizard.recommended', { count: suggestion.recommendedCopies }) }}</li>
      </ul>

      <label>
        {{ t('adminWorlds.runes.copies') }}
        <input v-model="copies" type="number" min="2" step="1" data-testid="wizard-copies" @input="onCopiesInput" />
        <small>{{ t('adminWorlds.runes.wizard.copiesHint', { min: suggestion?.minCopies ?? 2 }) }}</small>
      </label>
      <label>
        {{ t('adminWorlds.runes.startAfter') }}
        <input v-model="startAfter" type="number" min="0" step="any" data-testid="wizard-start-after" />
      </label>
      <label>
        {{ t('adminWorlds.runes.wakeInterval') }}
        <input v-model="wakeInterval" type="number" min="0" step="any" data-testid="wizard-wake-interval" />
      </label>
      <label>
        {{ t('adminWorlds.runes.leadTime') }}
        <input v-model="leadTime" type="number" min="0" step="any" data-testid="wizard-lead-time" />
      </label>

      <p v-if="error" class="error" role="alert">{{ error }}</p>

      <div class="buttons">
        <button type="button" class="cancel" @click="open = false">{{ t('common.buttons.cancel') }}</button>
        <button type="submit" :disabled="saving || !suggestion" data-testid="wizard-activate">
          {{ saving ? t('adminWorlds.runes.wizard.activating') : t('adminWorlds.runes.wizard.activate') }}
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
