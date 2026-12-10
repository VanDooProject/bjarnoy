<script setup lang="ts">
// The new-group screen of the Messages window (`?messages=new`): a name, the players to add (members of the player's guild and of
// allied guilds, filterable by name) and "Start group · N players" (N counts the player too). The server answers with the new
// group, or the existing one when the same players already have a group; either way that conversation opens.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import { useGroupCandidates } from '../../composables/useGroupCandidates';
import { useUnsavedInput } from '../../composables/useUnsavedInput';
import { initialsOf } from '../../lib/initials';
import { userLabel } from '../../lib/messages/conversation';
import { useMessagesStore } from '../../stores/messages';
import type { MessageSchema } from '../../i18n/schema';

const emit = defineEmits<{ created: [conversationId: string] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const messages = useMessagesStore();
const { candidates, loading, failed } = useGroupCandidates();

/** Mirrors ConversationService.MaxGroupNameLength / MaxGroupMembers on the backend. */
const NAME_MAX = 40;
const MEMBERS_MAX = 20;

const name = ref('');
const filter = ref('');
const selected = ref(new Set<string>());
const sending = ref(false);
const error = ref<string | null>(null);
useUnsavedInput(() => name.value.trim() !== '' || selected.value.size > 0);

const shown = computed(() => {
  const needle = filter.value.trim().toLowerCase();
  return needle ? candidates.value.filter((u) => userLabel(u).toLowerCase().includes(needle) || u.userName.toLowerCase().includes(needle)) : candidates.value;
});
// The player counts too.
const players = computed(() => selected.value.size + 1);
const canStart = computed(() => !sending.value && name.value.trim() !== '' && selected.value.size > 0 && players.value <= MEMBERS_MAX);

function toggle(id: string) {
  const next = new Set(selected.value);
  if (!next.delete(id)) next.add(id);
  selected.value = next;
}

async function start() {
  if (!canStart.value) return;
  sending.value = true;
  error.value = null;
  try {
    const conversation = await api.createGroupConversation({ name: name.value.trim(), memberUserIds: [...selected.value] });
    messages.upsert(conversation);
    void messages.load();
    emit('created', conversation.id);
  } catch (err) {
    error.value = err instanceof ApiError ? err.message : t('messages.newGroup.error');
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <form class="new-group-form" data-testid="new-group" @submit.prevent="start">
    <h2 class="title">{{ t('messages.newGroup.title') }}</h2>
    <label class="field">
      <span class="label">{{ t('messages.newGroup.name') }}</span>
      <input v-model="name" type="text" :maxlength="NAME_MAX" data-testid="new-group-name" />
    </label>
    <label class="field">
      <span class="label">{{ t('messages.newGroup.players') }}</span>
      <input v-model="filter" type="search" :placeholder="t('messages.newGroup.search')" :aria-label="t('messages.newGroup.search')" data-testid="new-group-search" />
    </label>
    <p v-if="loading" class="note">{{ t('common.states.loading') }}</p>
    <p v-else-if="failed" class="note error">{{ t('messages.newGroup.loadError') }}</p>
    <p v-else-if="candidates.length === 0" class="note" data-testid="new-group-empty">{{ t('messages.newGroup.empty') }}</p>
    <ul v-else class="players">
      <li v-for="user in shown" :key="user.id">
        <label class="player" :class="{ on: selected.has(user.id) }" data-testid="new-group-player">
          <input type="checkbox" class="check" :checked="selected.has(user.id)" @change="toggle(user.id)" />
          <span class="initials" aria-hidden="true">{{ initialsOf(userLabel(user)) }}</span>
          <span class="who">{{ userLabel(user) }}</span>
        </label>
      </li>
    </ul>
    <p v-if="error" class="note error" data-testid="new-group-error">{{ error }}</p>
    <button type="submit" class="start" :disabled="!canStart" data-testid="new-group-start">
      {{ t('messages.newGroup.start', { count: players }) }}
    </button>
  </form>
</template>

<style scoped>
.new-group-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  height: 100%;
  padding: 14px 16px 16px;
  box-sizing: border-box;
}
.title {
  margin: 0;
  color: var(--text);
  /* Clear of the window's close button at the top right. */
  padding-right: 40px;
  font-size: 17px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.label {
  color: var(--muted);
  font-size: 12px;
}
.field input {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 8px 10px;
  color: var(--text);
  font: inherit;
  font-size: 14px;
}
.players {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.player {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 6px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--text);
  font-size: 14px;
}
.player:hover {
  background: rgba(255, 255, 255, 0.05);
}
.check {
  order: 3;
  margin-left: auto;
  width: 18px;
  height: 18px;
  accent-color: var(--gold);
}
.initials {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--panel-border);
  font-size: 11px;
  font-weight: 700;
}
.player.on .initials {
  background: var(--gold);
  color: #20160a;
}
.note {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
}
.note.error {
  color: var(--rival);
}
.start {
  flex: none;
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 11px 14px;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.start:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
