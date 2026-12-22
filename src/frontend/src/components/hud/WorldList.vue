<script setup lang="ts">
// The list-fetching-and-rendering half of "join another world" — extracted
// from WorldPickerView.vue (which still hosts it full-page at /worlds,
// `compact: false`) so ReturningPlayerMenu.vue can also drop it straight
// into its dropdown panel (`compact: true`) instead of nesting it behind an
// intermediate "Join another world" menu step. See
// docs/plans/returning-player-world-switching.md's click-count decision.
import { onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useJoinBlockedLabel } from '../../composables/useJoinBlockedLabel';
import { api, ApiError } from '../../api/client';
import type { JoinableWorldResponse } from '../../api/types';
import { useWorldStore } from '../../stores/world';
import { usePlayerStore } from '../../stores/player';
import { useAuthStore } from '../../stores/auth';
import type { MessageSchema } from '../../i18n/schema';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });
// Fired once the player joined or returned and was sent on, so a menu hosting the list can close itself.
const emit = defineEmits<{ joined: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const joinBlockedLabel = useJoinBlockedLabel();
const router = useRouter();
const world = useWorldStore();
const player = usePlayerStore();
const auth = useAuthStore();

const worlds = ref<JoinableWorldResponse[]>([]);
const loading = ref(true);
const loadError = ref(false);

// Per-world "does this owner already have a realm there" lookup — a plain
// per-row `getWorldMembership` call each, awaited alongside the list itself
// in `load()` below before anything renders (world counts here are
// realistically small; no bulk endpoint exists, and adding one just for
// this list would be over-engineering, and awaiting them up front avoids a
// Join-button flash before a Return one replaces it). `null` means "checked,
// no realm there"; absent (the row matching the world already joined,
// skipped entirely) is never read — `isCurrent` is checked first.
const membership = reactive<Record<string, string | null>>({});

const joiningWorldId = ref<string | null>(null);
const joinError = ref<string | null>(null);

async function checkMembership(worldId: string) {
  try {
    const result = await api.getWorldMembership(worldId, player.id);
    membership[worldId] = result.settlementId;
  } catch {
    // Best effort — a failed check just falls back to "no realm known
    // here", which only ever under-offers a Return button in favour of a
    // Join one; the backend's own founding checks are the real authority.
    membership[worldId] = null;
  }
}

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    worlds.value = await api.listJoinableWorlds(player.id);
    await Promise.all(
      worlds.value.filter((w) => w.id !== world.worldId).map((w) => checkMembership(w.id)),
    );
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function isCurrent(w: JoinableWorldResponse): boolean {
  return w.id === world.worldId;
}

function hasRealm(w: JoinableWorldResponse): boolean {
  return !!membership[w.id];
}

function blockedLabel(w: JoinableWorldResponse): string {
  return joinBlockedLabel(w.joinableReason, w.startsAt);
}

async function joinOrReturn(w: JoinableWorldResponse) {
  if (joiningWorldId.value) return;
  joiningWorldId.value = w.id;
  joinError.value = null;
  try {
    await world.joinWorld(w.id);
    // `force`: from the landing page `/` is the route already showing, and a push to it runs no router guard without
    // it, so the guard's redirect to /settlement for a realm in the joined world would not happen.
    router.push({ path: '/', force: true });
    emit('joined');
  } catch (err) {
    joinError.value = err instanceof ApiError ? err.message : t('worlds.joinError');
    joiningWorldId.value = null;
  }
}
</script>

<template>
  <p v-if="loading" class="status" :class="{ compact }">{{ t('worlds.loading') }}</p>
  <p v-else-if="loadError" class="status error" :class="{ compact }">{{ t('worlds.error') }}</p>
  <p v-else-if="worlds.length === 0" class="status" :class="{ compact }">{{ t('worlds.empty') }}</p>
  <ul v-else class="rows" :class="{ compact }">
    <li v-for="w in worlds" :key="w.id" class="row" data-testid="world-picker-row">
      <div class="info">
        <span class="name">{{ w.name }}</span>
        <span class="meta">
          {{ t('worlds.players', { count: w.playerCount, max: w.maxPlayers }) }}
          · {{ t('worlds.speed', { factor: w.speedFactor }) }}
        </span>
        <span v-if="!isCurrent(w) && !hasRealm(w) && !w.joinable" class="blocked" data-testid="world-picker-blocked">
          {{ blockedLabel(w) }}
        </span>
        <span v-if="auth.can('admin.worlds', 'Read', w.id) && w.hidden" class="admin-note" data-testid="world-picker-hidden">
          {{ t('worlds.hiddenAdmin') }}
        </span>
      </div>
      <div class="state">
        <span v-if="isCurrent(w)" class="tag">{{ t('worlds.youAreHere') }}</span>
        <template v-else-if="hasRealm(w)">
          <span class="tag">{{ t('worlds.yourRealm') }}</span>
          <button
            type="button"
            class="action"
            data-testid="world-picker-join"
            :disabled="joiningWorldId === w.id"
            @click="joinOrReturn(w)"
          >
            {{ joiningWorldId === w.id ? t('worlds.joining') : t('worlds.return') }}
          </button>
        </template>
        <template v-else-if="w.joinable">
          <button
            type="button"
            class="action"
            data-testid="world-picker-join"
            :disabled="joiningWorldId === w.id"
            @click="joinOrReturn(w)"
          >
            {{ joiningWorldId === w.id ? t('worlds.joining') : t('worlds.join') }}
          </button>
        </template>
      </div>
    </li>
  </ul>
  <p v-if="joinError" class="status error" :class="{ compact }">{{ joinError }}</p>
</template>

<style scoped>
.status {
  margin: 0;
  padding: 20px 12px;
  text-align: center;
  color: var(--muted);
  font-size: 14px;
}
.status.error {
  color: var(--rival);
}
.status.compact {
  padding: 10px 6px;
  font-size: 12px;
}
.rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 12px;
  flex-wrap: nowrap;
}
.row + .row {
  border-top: 1px solid var(--panel-border);
}
.info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}
.name {
  font-size: 15px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta {
  font-size: 12px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  min-width: 0;
}
.tag {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  white-space: nowrap;
}
/* The reason a world takes no new players gets its own line under the meta, in full. */
.blocked {
  font-size: 12px;
  font-weight: 600;
  color: var(--rival);
}
.admin-note {
  font-size: 12px;
  font-style: italic;
  color: var(--muted);
}
.action {
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 7px 16px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.action:disabled {
  opacity: 0.6;
  cursor: default;
}
/* Tightened for the dropdown popover (ReturningPlayerMenu.vue) — narrower
   than the full-page /worlds use, so rows lose some padding/font-size to
   stay legible without needing the popover itself to grow much wider. */
.rows.compact .row {
  padding: 8px 4px;
  gap: 10px;
}
.rows.compact .name {
  font-size: 13px;
}
.rows.compact .meta {
  font-size: 11px;
}
.rows.compact .tag {
  font-size: 11px;
}
.rows.compact .blocked,
.rows.compact .admin-note {
  font-size: 11px;
}
.rows.compact .action {
  padding: 5px 10px;
  font-size: 12px;
}
</style>
