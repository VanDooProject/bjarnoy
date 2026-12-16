<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { AdminPermissionInfo, AdminRoleResponse, ApiKeyAccess, PermissionMap } from '../../api/types';
import { accessShort, permissionKey } from '../../lib/adminPermissions';
import type { MessageSchema } from '../../i18n/schema';

// Roles: the list, and the editor with the permission x level matrix (docs/tech/admin-permissions.md). The Sysadmin
// role is shown locked: it holds every permission and the server refuses to change it.

const props = defineProps<{
  roles: AdminRoleResponse[];
  permissions: AdminPermissionInfo[];
}>();
const emit = defineEmits<{ changed: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const LEVELS: ApiKeyAccess[] = ['None', 'Read', 'ReadWrite'];

interface EditorState {
  /** Null while creating. */
  role: AdminRoleResponse | null;
  name: string;
  description: string;
  levels: Record<string, ApiKeyAccess>;
}

const editor = ref<EditorState | null>(null);
const busy = ref(false);
const editorError = ref<string | null>(null);
const actionError = ref<string | null>(null);

const locked = computed(() => editor.value?.role?.isSystem === true);

function openNew() {
  editorError.value = null;
  editor.value = { role: null, name: '', description: '', levels: {} };
}

function openEdit(role: AdminRoleResponse) {
  editorError.value = null;
  editor.value = { role, name: role.name, description: role.description ?? '', levels: { ...role.permissions } };
}

function levelOf(id: string): ApiKeyAccess {
  return editor.value?.levels[id] ?? 'None';
}

function setLevel(id: string, level: ApiKeyAccess) {
  if (editor.value && !locked.value) editor.value.levels[id] = level;
}

function summary(permissions: PermissionMap): string {
  const parts = Object.entries(permissions)
    .filter(([, level]) => level !== 'None')
    .map(([id, level]) => `${id}:${accessShort(level)}`);
  return parts.length > 0 ? parts.join(', ') : t('adminRoles.roles.noPermissions');
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

async function save() {
  const state = editor.value;
  if (!state || busy.value || locked.value) return;
  if (state.name.trim() === '') {
    editorError.value = t('adminRoles.roles.editor.nameRequired');
    return;
  }
  const permissions: PermissionMap = {};
  for (const [id, level] of Object.entries(state.levels)) {
    if (level !== 'None') permissions[id] = level;
  }
  const body = { name: state.name.trim(), description: state.description.trim() || null, permissions };
  busy.value = true;
  editorError.value = null;
  try {
    if (state.role) await api.adminUpdateRole(state.role.id, body);
    else await api.adminCreateRole(body);
    editor.value = null;
    emit('changed');
  } catch (err) {
    editorError.value = errorMessage(err, t('adminRoles.roles.saveError'));
  } finally {
    busy.value = false;
  }
}

async function remove(role: AdminRoleResponse) {
  if (!window.confirm(t('adminRoles.roles.confirmDelete', { name: role.name, count: role.assignmentCount }))) return;
  actionError.value = null;
  try {
    await api.adminDeleteRole(role.id);
    if (editor.value?.role?.id === role.id) editor.value = null;
    emit('changed');
  } catch (err) {
    actionError.value = errorMessage(err, t('adminRoles.roles.deleteError'));
  }
}
</script>

<template>
  <section class="roles" data-testid="roles-section">
    <div class="head">
      <h2>{{ $t('adminRoles.roles.heading') }}</h2>
      <button type="button" data-testid="role-new" @click="openNew">{{ $t('adminRoles.roles.new') }}</button>
    </div>
    <p v-if="actionError" class="error" data-testid="role-action-error">{{ actionError }}</p>
    <p v-if="roles.length === 0" class="muted">{{ $t('adminRoles.roles.empty') }}</p>
    <table v-else class="table">
      <thead>
        <tr>
          <th>{{ $t('adminRoles.roles.columns.name') }}</th>
          <th>{{ $t('adminRoles.roles.columns.description') }}</th>
          <th>{{ $t('adminRoles.roles.columns.permissions') }}</th>
          <th>{{ $t('adminRoles.roles.columns.assignments') }}</th>
          <th>{{ $t('adminRoles.roles.columns.actions') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="role in roles" :key="role.id" :data-testid="`role-${role.id}`">
          <td>
            {{ role.name }}
            <span v-if="role.isSystem" class="badge">{{ $t('adminRoles.roles.system') }}</span>
          </td>
          <td>{{ role.description }}</td>
          <td class="summary">{{ summary(role.permissions) }}</td>
          <td>{{ role.assignmentCount }}</td>
          <td class="actions">
            <button type="button" :data-testid="`role-edit-${role.id}`" @click="openEdit(role)">
              {{ role.isSystem ? $t('adminRoles.roles.view') : $t('adminRoles.roles.edit') }}
            </button>
            <button
              v-if="!role.isSystem"
              type="button"
              class="danger"
              :data-testid="`role-delete-${role.id}`"
              @click="remove(role)"
            >
              {{ $t('adminRoles.roles.delete') }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>

    <form v-if="editor" class="editor" data-testid="role-editor" @submit.prevent="save">
      <h3>
        {{ editor.role ? $t('adminRoles.roles.editor.editTitle', { name: editor.role.name }) : $t('adminRoles.roles.editor.newTitle') }}
      </h3>
      <p v-if="locked" class="muted" data-testid="role-locked">{{ $t('adminRoles.roles.systemLocked') }}</p>
      <label class="field">
        <span>{{ $t('adminRoles.roles.editor.name') }}</span>
        <input v-model="editor.name" type="text" maxlength="50" :disabled="locked" data-testid="role-name" />
      </label>
      <label class="field">
        <span>{{ $t('adminRoles.roles.editor.description') }}</span>
        <input v-model="editor.description" type="text" maxlength="300" :disabled="locked" data-testid="role-description" />
      </label>
      <table class="grid">
        <thead>
          <tr>
            <th>{{ $t('adminRoles.roles.editor.permission') }}</th>
            <th v-for="level in LEVELS" :key="level">{{ $t(`adminRoles.access.${level}`) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="permission in permissions" :key="permission.id" :class="{ disabled: locked }">
            <td>
              {{ $t(`adminRoles.permissions.${permissionKey(permission.id)}.name`) }}
              <code>{{ permission.id }}</code>
              <span v-if="permission.worldScoped" class="badge">{{ $t('adminRoles.worldScoped') }}</span>
              <div class="desc">{{ $t(`adminRoles.permissions.${permissionKey(permission.id)}.hint`) }}</div>
            </td>
            <td v-for="level in LEVELS" :key="level">
              <input
                type="radio"
                :name="`permission-${permission.id}`"
                :checked="levelOf(permission.id) === level"
                :disabled="locked"
                :data-testid="`permission-${permission.id}-${level}`"
                @change="setLevel(permission.id, level)"
              />
            </td>
          </tr>
        </tbody>
      </table>
      <p class="muted">{{ $t('adminRoles.scopeNote') }}</p>
      <p v-if="editorError" class="error" data-testid="role-error">{{ editorError }}</p>
      <div class="actions">
        <button v-if="!locked" type="submit" :disabled="busy" data-testid="role-save">{{ $t('adminRoles.roles.editor.save') }}</button>
        <button type="button" data-testid="role-cancel" @click="editor = null">
          {{ locked ? $t('adminRoles.roles.editor.close') : $t('adminRoles.roles.editor.cancel') }}
        </button>
      </div>
    </form>
  </section>
</template>
