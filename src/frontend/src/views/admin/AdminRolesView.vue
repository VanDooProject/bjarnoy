<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api/client';
import type {
  AdminGroupResponse,
  AdminPermissionInfo,
  AdminRoleAssignmentResponse,
  AdminRoleResponse,
  WorldPatternPreviewEntry,
} from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import AssignmentsSection from '../../components/admin/AssignmentsSection.vue';
import GroupsSection from '../../components/admin/GroupsSection.vue';
import RolesSection from '../../components/admin/RolesSection.vue';

// Who may do what in the admin area (docs/tech/admin-permissions.md): roles with their permissions, groups of users, and
// the assignments that give a role to a user or a group for some worlds. The sections own their own forms and calls;
// this view loads the lists and reloads them when a section reports a change.

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const permissions = ref<AdminPermissionInfo[]>([]);
const roles = ref<AdminRoleResponse[]>([]);
const groups = ref<AdminGroupResponse[]>([]);
const assignments = ref<AdminRoleAssignmentResponse[]>([]);
const worlds = ref<WorldPatternPreviewEntry[]>([]);
const loading = ref(true);
const loadError = ref<string | null>(null);

async function reload() {
  [roles.value, groups.value, assignments.value] = await Promise.all([
    api.adminListRoles(),
    api.adminListGroups(),
    api.adminListRoleAssignments(),
  ]);
}

onMounted(async () => {
  try {
    // The pattern `*` lists every world: the world picker needs no permission beyond `admin.roles`.
    [permissions.value, worlds.value] = await Promise.all([api.adminListPermissions(), api.adminPreviewWorldPatterns(['*'])]);
    await reload();
  } catch {
    loadError.value = t('adminRoles.loadError');
  } finally {
    loading.value = false;
  }
});

async function onChanged() {
  try {
    await reload();
  } catch {
    loadError.value = t('adminRoles.loadError');
  }
}
</script>

<template>
  <div class="roles-page">
    <h1>{{ $t('adminRoles.title') }}</h1>
    <p v-if="loading">{{ $t('adminRoles.loading') }}</p>
    <p v-else-if="loadError" class="error" data-testid="roles-load-error">{{ loadError }}</p>
    <template v-else>
      <RolesSection :roles="roles" :permissions="permissions" @changed="onChanged" />
      <GroupsSection :groups="groups" @changed="onChanged" />
      <AssignmentsSection :assignments="assignments" :roles="roles" :groups="groups" :worlds="worlds" @changed="onChanged" />
    </template>
  </div>
</template>

<style scoped>
.roles-page h1 {
  margin: 0 0 16px;
}
.roles-page :deep(section) {
  margin-bottom: 32px;
}
.roles-page :deep(h2) {
  margin: 0;
  font-size: 18px;
}
.roles-page :deep(h3) {
  margin: 0;
  font-size: 15px;
}
.roles-page :deep(.head) {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.roles-page :deep(.table) {
  width: 100%;
  border-collapse: collapse;
  margin-bottom: 16px;
}
.roles-page :deep(.table th),
.roles-page :deep(.table td) {
  text-align: left;
  padding: 8px 12px;
  border-bottom: 1px solid var(--panel-border);
  font-size: 14px;
  vertical-align: middle;
}
.roles-page :deep(.summary) {
  font-size: 12px;
  color: var(--muted);
  max-width: 420px;
}
.roles-page :deep(.actions) {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.roles-page :deep(.editor) {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 10px;
}
.roles-page :deep(fieldset) {
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 10px 12px;
  margin: 0;
  min-width: 0;
}
.roles-page :deep(.field) {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 13px;
  color: var(--muted);
}
.roles-page :deep(.inline) {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
}
.roles-page :deep(.grid) {
  width: 100%;
  border-collapse: collapse;
}
.roles-page :deep(.grid th),
.roles-page :deep(.grid td) {
  padding: 6px 8px;
  text-align: left;
  font-size: 13px;
  border-bottom: 1px solid var(--panel-border);
  vertical-align: top;
}
.roles-page :deep(.grid th:not(:first-child)),
.roles-page :deep(.grid td:not(:first-child)) {
  text-align: center;
  white-space: nowrap;
}
.roles-page :deep(tr.disabled) {
  opacity: 0.6;
}
.roles-page :deep(.desc),
.roles-page :deep(.muted) {
  color: var(--muted);
  font-size: 12px;
}
.roles-page :deep(.badge) {
  margin-left: 6px;
  padding: 1px 6px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
  font-size: 11px;
  color: var(--muted);
}
.roles-page :deep(.chips) {
  list-style: none;
  margin: 0 0 8px;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.roles-page :deep(.chip) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
  font-size: 14px;
}
.roles-page :deep(.chip button) {
  padding: 0 8px;
  line-height: 1.4;
}
.roles-page :deep(.error),
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 0;
}
.roles-page :deep(input),
.roles-page :deep(select) {
  background: var(--shell);
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  padding: 4px 8px;
  color: var(--text);
}
.roles-page :deep(input[type='radio']),
.roles-page :deep(input[type='checkbox']) {
  padding: 0;
}
.roles-page :deep(button) {
  background: var(--gold);
  color: #1a1208;
  border: none;
  border-radius: 8px;
  padding: 6px 12px;
  font-weight: 600;
  cursor: pointer;
}
.roles-page :deep(button.danger) {
  background: var(--rival);
  color: #fff;
}
.roles-page :deep(button:disabled) {
  opacity: 0.6;
  cursor: default;
}
</style>
