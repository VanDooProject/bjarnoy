<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type {
  AdminGroupResponse,
  AdminRoleAssignmentResponse,
  AdminRoleResponse,
  AdminUserLookupResponse,
  WorldPatternPreviewEntry,
} from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import UserLookupInput from './UserLookupInput.vue';
import WorldScopeEditor from './WorldScopeEditor.vue';

// Assignments: a role given to one user or one group, for some worlds. One assignment per role and holder; its worlds
// are edited in place.

const props = defineProps<{
  assignments: AdminRoleAssignmentResponse[];
  roles: AdminRoleResponse[];
  groups: AdminGroupResponse[];
  worlds: WorldPatternPreviewEntry[];
}>();
const emit = defineEmits<{ changed: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

interface Scope {
  worldIds: string[];
  worldPatterns: string[];
}

const ALL = '*';

// ---- new assignment ----
const creating = ref(false);
const form = ref({
  roleId: '',
  kind: 'user' as 'user' | 'group',
  user: null as { id: string; userName: string } | null,
  groupId: '',
  scope: { worldIds: [], worldPatterns: [] } as Scope,
});
const createError = ref<string | null>(null);
const busy = ref(false);

function openNew() {
  createError.value = null;
  form.value = { roleId: '', kind: 'user', user: null, groupId: '', scope: { worldIds: [], worldPatterns: [] } };
  creating.value = true;
}

function pickUser(user: AdminUserLookupResponse) {
  if (user.kind === 'user' && user.userId) form.value.user = { id: user.userId, userName: user.userName };
}

function scopeValid(scope: Scope): boolean {
  return scope.worldIds.length > 0 || scope.worldPatterns.length > 0;
}

const validationError = computed<string | null>(() => {
  if (form.value.roleId === '') return t('adminRoles.assignments.roleRequired');
  if (form.value.kind === 'user' ? !form.value.user : form.value.groupId === '') {
    return t('adminRoles.assignments.holderRequired');
  }
  if (!scopeValid(form.value.scope)) return t('adminRoles.scope.required');
  return null;
});

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

async function create() {
  if (validationError.value || busy.value) return;
  const f = form.value;
  busy.value = true;
  createError.value = null;
  try {
    await api.adminCreateRoleAssignment({
      roleId: f.roleId,
      ...(f.kind === 'user' ? { userId: f.user!.id } : { groupId: f.groupId }),
      worldIds: f.scope.worldIds,
      worldPatterns: f.scope.worldPatterns,
    });
    creating.value = false;
    emit('changed');
  } catch (err) {
    createError.value = errorMessage(err, t('adminRoles.assignments.saveError'));
  } finally {
    busy.value = false;
  }
}

// ---- edit worlds of an existing assignment ----
const editingId = ref<string | null>(null);
const editScope = ref<Scope>({ worldIds: [], worldPatterns: [] });
const editError = ref<string | null>(null);
const actionError = ref<string | null>(null);

function openEdit(assignment: AdminRoleAssignmentResponse) {
  editError.value = null;
  editingId.value = assignment.id;
  editScope.value = { worldIds: [...assignment.worldIds], worldPatterns: [...assignment.worldPatterns] };
}

async function saveEdit() {
  const id = editingId.value;
  if (!id || busy.value) return;
  if (!scopeValid(editScope.value)) {
    editError.value = t('adminRoles.scope.required');
    return;
  }
  busy.value = true;
  editError.value = null;
  try {
    await api.adminUpdateRoleAssignment(id, editScope.value);
    editingId.value = null;
    emit('changed');
  } catch (err) {
    editError.value = errorMessage(err, t('adminRoles.assignments.saveError'));
  } finally {
    busy.value = false;
  }
}

function holderName(a: AdminRoleAssignmentResponse): string {
  return a.userName ?? a.groupName ?? '';
}

async function remove(a: AdminRoleAssignmentResponse) {
  if (!window.confirm(t('adminRoles.assignments.confirmRemove', { role: a.roleName, holder: holderName(a) }))) return;
  actionError.value = null;
  try {
    await api.adminDeleteRoleAssignment(a.id);
    if (editingId.value === a.id) editingId.value = null;
    emit('changed');
  } catch (err) {
    actionError.value = errorMessage(err, t('adminRoles.assignments.removeError'));
  }
}

function worldName(id: string): string {
  return props.worlds.find((w) => w.worldId === id)?.name ?? id.slice(0, 8);
}

function worldSummary(a: AdminRoleAssignmentResponse): string {
  if (a.worldPatterns.includes(ALL)) return t('adminRoles.scope.allWorldsShort');
  return [...a.worldIds.map(worldName), ...a.worldPatterns].join(', ');
}
</script>

<template>
  <section class="assignments" data-testid="assignments-section">
    <div class="head">
      <h2>{{ $t('adminRoles.assignments.heading') }}</h2>
      <button type="button" data-testid="assignment-new" @click="openNew">{{ $t('adminRoles.assignments.new') }}</button>
    </div>
    <p v-if="actionError" class="error" data-testid="assignment-action-error">{{ actionError }}</p>
    <p v-if="assignments.length === 0" class="muted">{{ $t('adminRoles.assignments.empty') }}</p>
    <table v-else class="table">
      <thead>
        <tr>
          <th>{{ $t('adminRoles.assignments.columns.role') }}</th>
          <th>{{ $t('adminRoles.assignments.columns.holder') }}</th>
          <th>{{ $t('adminRoles.assignments.columns.worlds') }}</th>
          <th>{{ $t('adminRoles.assignments.columns.actions') }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="a in assignments" :key="a.id">
          <tr :data-testid="`assignment-${a.id}`">
            <td>{{ a.roleName }}</td>
            <td>
              {{ holderName(a) }}
              <span class="badge">{{ a.userId ? $t('adminRoles.assignments.kindBadge.user') : $t('adminRoles.assignments.kindBadge.group') }}</span>
            </td>
            <td>
              {{ worldSummary(a) }}
              <span class="muted">{{ $t('adminRoles.assignments.matched', { count: a.matchedWorldIds.length }) }}</span>
            </td>
            <td class="actions">
              <button type="button" :data-testid="`assignment-edit-${a.id}`" @click="openEdit(a)">
                {{ $t('adminRoles.assignments.editWorlds') }}
              </button>
              <button type="button" class="danger" :data-testid="`assignment-remove-${a.id}`" @click="remove(a)">
                {{ $t('adminRoles.assignments.remove') }}
              </button>
            </td>
          </tr>
          <tr v-if="editingId === a.id" class="detail" :data-testid="`assignment-editor-${a.id}`">
            <td colspan="4">
              <WorldScopeEditor v-model="editScope" :worlds="worlds" />
              <p v-if="editError" class="error" data-testid="assignment-edit-error">{{ editError }}</p>
              <div class="actions">
                <button type="button" :disabled="busy" data-testid="assignment-edit-save" @click="saveEdit">
                  {{ $t('adminRoles.assignments.save') }}
                </button>
                <button type="button" @click="editingId = null">{{ $t('adminRoles.assignments.cancel') }}</button>
              </div>
            </td>
          </tr>
        </template>
      </tbody>
    </table>

    <form v-if="creating" class="editor" data-testid="assignment-editor" @submit.prevent="create">
      <label class="field">
        <span>{{ $t('adminRoles.assignments.role') }}</span>
        <select v-model="form.roleId" data-testid="assignment-role">
          <option value="" disabled>{{ $t('adminRoles.assignments.pickRole') }}</option>
          <option v-for="role in roles" :key="role.id" :value="role.id">{{ role.name }}</option>
        </select>
      </label>
      <fieldset class="holder">
        <legend>{{ $t('adminRoles.assignments.holderKind') }}</legend>
        <label class="inline">
          <input v-model="form.kind" type="radio" value="user" data-testid="assignment-kind-user" />
          {{ $t('adminRoles.assignments.kindUser') }}
        </label>
        <label class="inline">
          <input v-model="form.kind" type="radio" value="group" data-testid="assignment-kind-group" />
          {{ $t('adminRoles.assignments.kindGroup') }}
        </label>
        <template v-if="form.kind === 'user'">
          <p v-if="form.user" class="picked" data-testid="assignment-user">{{ form.user.userName }}</p>
          <UserLookupInput :placeholder="$t('adminRoles.assignments.userSearch')" testid="assignment-user-lookup" @pick="pickUser" />
        </template>
        <select v-else v-model="form.groupId" data-testid="assignment-group">
          <option value="" disabled>{{ $t('adminRoles.assignments.pickGroup') }}</option>
          <option v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</option>
        </select>
      </fieldset>
      <WorldScopeEditor v-model="form.scope" :worlds="worlds" />
      <p v-if="validationError" class="muted" data-testid="assignment-validation">{{ validationError }}</p>
      <p v-if="createError" class="error" data-testid="assignment-error">{{ createError }}</p>
      <div class="actions">
        <button type="submit" :disabled="busy || validationError !== null" data-testid="assignment-save">
          {{ $t('adminRoles.assignments.add') }}
        </button>
        <button type="button" @click="creating = false">{{ $t('adminRoles.assignments.cancel') }}</button>
      </div>
    </form>
  </section>
</template>
