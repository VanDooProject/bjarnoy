<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { AdminUserResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import { useAdminWorldStore } from '../../stores/adminWorld';
import { useAuthStore } from '../../stores/auth';
import UserAccessPanel from '../../components/admin/UserAccessPanel.vue';

const { t, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const auth = useAuthStore();
const adminWorld = useAdminWorldStore();

const users = ref<AdminUserResponse[]>([]);
const totalCount = ref(0);
const page = ref(1);
const pageSize = 25;
const loading = ref(true);
const loadError = ref<string | null>(null);

// What the viewer may do (the server checks every call again): each user control needs its own permission.
const canEditName = computed(() => auth.can('admin.users', 'ReadWrite'));
const canModerate = computed(() => auth.can('admin.users.moderation', 'ReadWrite'));
const canEntitle = computed(() => auth.can('admin.users.entitlements', 'ReadWrite'));
const canSecure = computed(() => auth.can('admin.users.security', 'ReadWrite'));
const canSeeRenown = computed(
  () => canEntitle.value && adminWorld.selectedWorldId !== null && auth.can('admin.worlds', 'Read', adminWorld.selectedWorldId),
);

/** The user whose access panel (effective permissions, sign-in) is open. */
const openAccessId = ref<string | null>(null);

const search = ref('');
const statusFilter = ref('');

// Per-user draft form state, keyed by id — lets each row be edited
// independently without clobbering the others.
interface Draft {
  displayName: string;
  renown: number;
  extraQueueSlots: number;
  saving: boolean;
  error: string | null;
}

const drafts = reactive<Record<string, Draft>>({});

// Renown is kept per player per world: these are the stored totals of the world
// picked in the admin header's world selector (players without a row are absent = 0).
const renownByUser = ref<Record<string, number>>({});
// Renown is per world, so its column header names the world it shows.
const selectedWorldName = computed(
  () => adminWorld.worlds.find((world) => world.id === adminWorld.selectedWorldId)?.name ?? '',
);

function draftFor(user: AdminUserResponse): Draft {
  return {
    displayName: user.displayName ?? '',
    renown: Math.floor(renownByUser.value[user.id] ?? 0),
    extraQueueSlots: user.extraQueueSlots,
    saving: false,
    error: null,
  };
}

async function loadRenown(worldId: string | null) {
  const next: Record<string, number> = {};
  if (worldId && canSeeRenown.value) {
    for (const entry of await api.adminListWorldRenown(worldId)) next[entry.userId] = entry.renown;
  }
  // The selection may have moved on while the request was running.
  if (adminWorld.selectedWorldId !== worldId) return false;
  renownByUser.value = next;
  return true;
}

async function load() {
  loading.value = true;
  loadError.value = null;
  try {
    await loadRenown(adminWorld.selectedWorldId);
    const result = await api.adminListUsers({
      search: search.value || undefined,
      status: statusFilter.value || undefined,
      page: page.value,
      pageSize,
    });
    users.value = result.items;
    totalCount.value = result.totalCount;
    for (const user of users.value) {
      drafts[user.id] = draftFor(user);
    }
  } catch {
    loadError.value = t('adminUsers.loadError');
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// Another world means other renown values: reload them and drop the drafts typed for the old one.
watch(
  () => adminWorld.selectedWorldId,
  async (worldId) => {
    try {
      if (!(await loadRenown(worldId))) return;
    } catch {
      loadError.value = t('adminUsers.loadError');
      return;
    }
    for (const user of users.value) {
      const draft = drafts[user.id];
      if (draft) draft.renown = Math.floor(renownByUser.value[user.id] ?? 0);
    }
  },
);

function onSearch() {
  page.value = 1;
  void load();
}

function changePage(delta: number) {
  const next = page.value + delta;
  if (next < 1) return;
  page.value = next;
  void load();
}

function applyUpdated(updated: AdminUserResponse) {
  const index = users.value.findIndex((u) => u.id === updated.id);
  if (index !== -1) users.value[index] = updated;
  drafts[updated.id] = draftFor(updated);
}

async function saveEdit(user: AdminUserResponse) {
  const draft = drafts[user.id];
  if (!draft || draft.saving) return;

  draft.saving = true;
  draft.error = null;
  try {
    const updated = await api.adminUpdateUser(user.id, {
      displayName: draft.displayName,
    });
    applyUpdated(updated);
  } catch (err) {
    draft.error = err instanceof ApiError ? err.message : t('adminUsers.saveError');
  } finally {
    draft.saving = false;
  }
}

const STATUS_LABELS = computed<Record<string, string>>(() => ({
  active: t('adminUsers.statusLabels.active'),
  locked: t('adminUsers.statusLabels.locked'),
  banned: t('adminUsers.statusLabels.banned'),
}));

function isSelf(user: AdminUserResponse): boolean {
  return auth.user?.id === user.id;
}

async function setStatus(user: AdminUserResponse, status: string) {
  const draft = drafts[user.id];
  if (!draft || draft.saving || isSelf(user)) return;

  const label = STATUS_LABELS.value[status] ?? status;
  if (!window.confirm(t('adminUsers.confirmStatusChange', { label, userName: user.userName }))) return;

  const reason = status === 'active' ? null : window.prompt(t('adminUsers.reasonPrompt')) ?? undefined;

  draft.saving = true;
  draft.error = null;
  try {
    const updated = await api.adminSetUserStatus(user.id, { status, reason: reason ?? undefined });
    applyUpdated(updated);
  } catch (err) {
    draft.error = err instanceof ApiError ? err.message : t('adminUsers.statusError');
  } finally {
    draft.saving = false;
  }
}

// Issue #40 phase 7: the fight simulator's `PremiumUserEndpointFilter` gate
// had no admin control to flip — this is that control, mirroring `setStatus`
// above exactly (same per-row draft/saving/error plumbing).
async function togglePremium(user: AdminUserResponse) {
  const draft = drafts[user.id];
  if (!draft || draft.saving) return;

  draft.saving = true;
  draft.error = null;
  try {
    const updated = await api.adminSetUserPremium(user.id, { isPremium: !user.isPremium });
    applyUpdated(updated);
  } catch (err) {
    draft.error = err instanceof ApiError ? err.message : t('adminUsers.premiumError');
  } finally {
    draft.saving = false;
  }
}

// An admin's way out for an account that lost its authenticator and its recovery codes.
async function resetTwoFactor(user: AdminUserResponse) {
  const draft = drafts[user.id];
  if (!draft || draft.saving) return;
  if (!window.confirm(t('adminUsers.confirmResetTwoFactor', { userName: user.userName }))) return;

  draft.saving = true;
  draft.error = null;
  try {
    await api.adminResetUserTwoFactor(user.id);
    user.twoFactorEnabled = false;
  } catch (err) {
    draft.error = err instanceof ApiError ? err.message : t('adminUsers.twoFactorResetError');
  } finally {
    draft.saving = false;
  }
}

// Both numeric account fields (renown, extra queue slots) save the same way: validate the draft, call the endpoint,
// show the server's row back or the row error.
async function saveNumberField(
  user: AdminUserResponse,
  value: number,
  messages: { invalid: string; error: string; wholeNumber?: boolean },
  save: (userId: string, value: number) => Promise<AdminUserResponse>,
) {
  const draft = drafts[user.id];
  if (!draft || draft.saving) return;

  if (!Number.isFinite(value) || value < 0 || (messages.wholeNumber && !Number.isInteger(value))) {
    draft.error = messages.invalid;
    return;
  }

  draft.saving = true;
  draft.error = null;
  try {
    applyUpdated(await save(user.id, value));
  } catch (err) {
    draft.error = err instanceof ApiError ? err.message : messages.error;
  } finally {
    draft.saving = false;
  }
}

function saveRenown(user: AdminUserResponse) {
  const worldId = adminWorld.selectedWorldId;
  if (!worldId) return Promise.resolve();
  return saveNumberField(
    user,
    drafts[user.id]?.renown ?? Number.NaN,
    { invalid: t('adminUsers.renownInvalid'), error: t('adminUsers.renownError') },
    async (id, renown) => {
      const updated = await api.adminSetUserRenown(id, { worldId, renown });
      if (adminWorld.selectedWorldId === worldId) renownByUser.value = { ...renownByUser.value, [id]: renown };
      return updated;
    },
  );
}

function saveExtraQueueSlots(user: AdminUserResponse) {
  return saveNumberField(
    user,
    drafts[user.id]?.extraQueueSlots ?? Number.NaN,
    { invalid: t('adminUsers.extraQueueSlotsInvalid'), error: t('adminUsers.extraQueueSlotsError'), wholeNumber: true },
    (id, extraQueueSlots) => api.adminSetUserExtraQueueSlots(id, { extraQueueSlots }),
  );
}
</script>

<template>
  <div class="users">
    <h1>{{ $t('adminUsers.title') }}</h1>

    <div class="filters">
      <input v-model="search" type="text" :placeholder="$t('adminUsers.searchPlaceholder')" @keyup.enter="onSearch" />
      <select v-model="statusFilter" @change="onSearch">
        <option value="">{{ $t('adminUsers.filters.allStatuses') }}</option>
        <option value="active">{{ $t('adminUsers.filters.active') }}</option>
        <option value="locked">{{ $t('adminUsers.filters.locked') }}</option>
        <option value="banned">{{ $t('adminUsers.filters.banned') }}</option>
      </select>
      <button @click="onSearch">{{ $t('adminUsers.search') }}</button>
    </div>

    <p v-if="loading">{{ $t('adminUsers.loading') }}</p>
    <p v-else-if="loadError" class="error">{{ loadError }}</p>

    <template v-else>
      <table class="admin-table">
        <thead>
          <tr>
            <th>{{ $t('adminUsers.columns.userName') }}</th>
            <th>{{ $t('adminUsers.columns.displayName') }}</th>
            <th>{{ $t('adminRoles.users.roles') }}</th>
            <th>{{ $t('adminUsers.columns.status') }}</th>
            <th>{{ $t('adminUsers.columns.premium') }}</th>
            <th v-if="canSeeRenown" data-testid="renown-header">
              {{ $t('adminUsers.columns.renownInWorld', { world: selectedWorldName }) }}
            </th>
            <th>{{ $t('adminUsers.columns.extraQueueSlots') }}</th>
            <th>{{ $t('adminUsers.columns.settlements') }}</th>
            <th>{{ $t('adminUsers.columns.created') }}</th>
            <th>{{ $t('adminUsers.columns.lastLogin') }}</th>
            <th>{{ $t('adminUsers.columns.actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="user in users" :key="user.id">
          <tr>
            <td>{{ user.userName }}</td>
            <td>
              <input v-if="canEditName" v-model="drafts[user.id].displayName" type="text" class="cell-input" />
              <template v-else>{{ user.displayName }}</template>
            </td>
            <td class="roles" :data-testid="`user-roles-${user.id}`">
              <span v-if="user.isSysadmin" class="badge">{{ $t('adminRoles.users.sysadmin') }}</span>
              <template v-else>{{ user.roles.length > 0 ? user.roles.join(', ') : $t('adminRoles.users.noRoles') }}</template>
              <button type="button" class="access-toggle" :data-testid="`user-access-toggle-${user.id}`" @click="openAccessId = openAccessId === user.id ? null : user.id">
                {{ openAccessId === user.id ? $t('adminRoles.users.hideAccess') : $t('adminRoles.users.access') }}
              </button>
            </td>
            <td>
              <span :class="['status', user.status]">{{ user.status }}</span>
            </td>
            <td>
              <button
                v-if="canEntitle"
                type="button"
                class="premium-toggle"
                :disabled="drafts[user.id]?.saving"
                @click="togglePremium(user)"
              >
                {{ user.isPremium ? $t('adminUsers.premium.revoke') : $t('adminUsers.premium.grant') }}
              </button>
              <template v-else>{{ user.isPremium ? $t('adminRoles.users.premiumYes') : $t('adminRoles.users.premiumNo') }}</template>
            </td>
            <td v-if="canSeeRenown">
              <div class="cell-controls">
                <input
                  v-model.number="drafts[user.id].renown"
                  type="number"
                  min="0"
                  step="1"
                  class="cell-input renown-input"
                  :aria-label="$t('adminUsers.columns.renownInWorld', { world: selectedWorldName })"
                  @keyup.enter="saveRenown(user)"
                />
                <button
                  type="button"
                  class="renown-set"
                  :disabled="drafts[user.id]?.saving"
                  @click="saveRenown(user)"
                >
                  {{ $t('adminUsers.actions.setRenown') }}
                </button>
              </div>
            </td>
            <td>
              <div class="cell-controls">
                <input
                  v-if="canEntitle"
                  v-model.number="drafts[user.id].extraQueueSlots"
                  type="number"
                  min="0"
                  step="1"
                  class="cell-input extra-queue-slots-input"
                  :aria-label="$t('adminUsers.columns.extraQueueSlots')"
                  @keyup.enter="saveExtraQueueSlots(user)"
                />
                <button
                  v-if="canEntitle"
                  type="button"
                  class="extra-queue-slots-set"
                  :disabled="drafts[user.id]?.saving"
                  @click="saveExtraQueueSlots(user)"
                >
                  {{ $t('adminUsers.actions.setExtraQueueSlots') }}
                </button>
                <template v-if="!canEntitle">{{ user.extraQueueSlots }}</template>
              </div>
            </td>
            <td>{{ user.settlementCount }}</td>
            <td>{{ d(new Date(user.createdAt), 'short') }}</td>
            <td>{{ user.lastLoginAt ? d(new Date(user.lastLoginAt), 'long') : $t('adminUsers.noLastLogin') }}</td>
            <td>
              <div class="cell-controls">
                <button v-if="canEditName" :disabled="drafts[user.id]?.saving" @click="saveEdit(user)">{{ $t('adminUsers.actions.save') }}</button>
                <button
                  v-if="canModerate && auth.canLockOut(user) && user.status !== 'active'"
                  :disabled="drafts[user.id]?.saving || isSelf(user)"
                  @click="setStatus(user, 'active')"
                >
                  {{ $t('adminUsers.actions.unlockUnban') }}
                </button>
                <button
                  v-if="canModerate && auth.canLockOut(user) && user.status !== 'locked'"
                  :disabled="drafts[user.id]?.saving || isSelf(user)"
                  :title="isSelf(user) ? $t('adminUsers.cannotLockSelf') : undefined"
                  @click="setStatus(user, 'locked')"
                >
                  {{ $t('adminUsers.actions.lock') }}
                </button>
                <button
                  v-if="canSecure && auth.canLockOut(user) && user.twoFactorEnabled"
                  :disabled="drafts[user.id]?.saving"
                  data-testid="admin-reset-two-factor"
                  @click="resetTwoFactor(user)"
                >
                  {{ $t('adminUsers.actions.resetTwoFactor') }}
                </button>
                <button
                  v-if="canModerate && auth.canLockOut(user) && user.status !== 'banned'"
                  :disabled="drafts[user.id]?.saving || isSelf(user)"
                  :title="isSelf(user) ? $t('adminUsers.cannotBanSelf') : undefined"
                  @click="setStatus(user, 'banned')"
                >
                  {{ $t('adminUsers.actions.ban') }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="openAccessId === user.id" class="access-row">
            <td :colspan="canSeeRenown ? 11 : 10"><UserAccessPanel :user="user" /></td>
          </tr>
          </template>
        </tbody>
      </table>
      <p v-if="drafts && users.some((u) => drafts[u.id]?.error)" class="error">
        <template v-for="user in users" :key="`err-${user.id}`">
          <span v-if="drafts[user.id]?.error">{{ user.userName }}: {{ drafts[user.id].error }}</span>
        </template>
      </p>

      <div class="pager">
        <button :disabled="page <= 1" @click="changePage(-1)">{{ $t('adminUsers.pager.previous') }}</button>
        <span>{{ $t('adminUsers.pager.summary', { page, total: totalCount }) }}</span>
        <button :disabled="page * pageSize >= totalCount" @click="changePage(1)">{{ $t('adminUsers.pager.next') }}</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.users h1 {
  margin: 0 0 16px;
}
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}
.filters input[type='text'] {
  flex: 1 1 200px;
  min-width: 0;
  max-width: 320px;
}
.cell-input {
  width: 100%;
}
/* Wide enough for a ten-digit renown next to the number field's spin buttons. */
.renown-input {
  width: 15ch;
}
.extra-queue-slots-input {
  width: 8ch;
}
.status {
  text-transform: capitalize;
}
.roles {
  white-space: nowrap;
}
.badge {
  padding: 1px 6px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--muted);
}
.access-toggle {
  margin-left: 8px;
  padding: 2px 8px;
  font-size: 12px;
}
.access-row > td {
  background: var(--panel-bg);
}
.status.locked,
.status.banned {
  color: var(--rival);
}
.pager {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 14px;
  color: var(--muted);
}
.error {
  color: var(--rival);
  font-size: 13px;
}
input,
select {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  padding: 4px 8px;
  color: var(--text);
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
button:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
