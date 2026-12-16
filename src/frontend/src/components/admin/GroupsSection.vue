<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { AdminGroupMemberResponse, AdminGroupResponse, AdminUserLookupResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';
import UserLookupInput from './UserLookupInput.vue';

// Groups: create, edit, delete and manage the members. A user can be in many groups.

defineProps<{ groups: AdminGroupResponse[] }>();
const emit = defineEmits<{ changed: [] }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

interface EditorState {
  /** Null while creating. */
  group: AdminGroupResponse | null;
  name: string;
  description: string;
}

const editor = ref<EditorState | null>(null);
const editorError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const busy = ref(false);

const openGroupId = ref<string | null>(null);
const members = ref<AdminGroupMemberResponse[]>([]);
const memberError = ref<string | null>(null);

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function openNew() {
  editorError.value = null;
  editor.value = { group: null, name: '', description: '' };
}

function openEdit(group: AdminGroupResponse) {
  editorError.value = null;
  editor.value = { group, name: group.name, description: group.description ?? '' };
}

async function save() {
  const state = editor.value;
  if (!state || busy.value) return;
  if (state.name.trim() === '') {
    editorError.value = t('adminRoles.groups.nameRequired');
    return;
  }
  const body = { name: state.name.trim(), description: state.description.trim() || null };
  busy.value = true;
  editorError.value = null;
  try {
    if (state.group) await api.adminUpdateGroup(state.group.id, body);
    else await api.adminCreateGroup(body);
    editor.value = null;
    emit('changed');
  } catch (err) {
    editorError.value = errorMessage(err, t('adminRoles.groups.saveError'));
  } finally {
    busy.value = false;
  }
}

async function remove(group: AdminGroupResponse) {
  if (!window.confirm(t('adminRoles.groups.confirmDelete', { name: group.name, count: group.memberCount }))) return;
  actionError.value = null;
  try {
    await api.adminDeleteGroup(group.id);
    if (openGroupId.value === group.id) openGroupId.value = null;
    if (editor.value?.group?.id === group.id) editor.value = null;
    emit('changed');
  } catch (err) {
    actionError.value = errorMessage(err, t('adminRoles.groups.deleteError'));
  }
}

async function toggleMembers(group: AdminGroupResponse) {
  memberError.value = null;
  if (openGroupId.value === group.id) {
    openGroupId.value = null;
    return;
  }
  openGroupId.value = group.id;
  members.value = [];
  try {
    const loaded = await api.adminListGroupMembers(group.id);
    if (openGroupId.value === group.id) members.value = loaded;
  } catch (err) {
    memberError.value = errorMessage(err, t('adminRoles.groups.memberError'));
  }
}

async function addMember(user: AdminUserLookupResponse) {
  const groupId = openGroupId.value;
  if (!groupId || user.kind !== 'user' || !user.userId) return;
  memberError.value = null;
  try {
    const added = await api.adminAddGroupMember(groupId, user.userId);
    if (openGroupId.value === groupId) members.value = [...members.value, added];
    emit('changed');
  } catch (err) {
    memberError.value = errorMessage(err, t('adminRoles.groups.memberError'));
  }
}

async function removeMember(member: AdminGroupMemberResponse) {
  const groupId = openGroupId.value;
  if (!groupId) return;
  memberError.value = null;
  try {
    await api.adminRemoveGroupMember(groupId, member.userId);
    if (openGroupId.value === groupId) members.value = members.value.filter((m) => m.userId !== member.userId);
    emit('changed');
  } catch (err) {
    memberError.value = errorMessage(err, t('adminRoles.groups.memberError'));
  }
}
</script>

<template>
  <section class="groups" data-testid="groups-section">
    <div class="head">
      <h2>{{ $t('adminRoles.groups.heading') }}</h2>
      <button type="button" data-testid="group-new" @click="openNew">{{ $t('adminRoles.groups.new') }}</button>
    </div>
    <p v-if="actionError" class="error" data-testid="group-action-error">{{ actionError }}</p>
    <p v-if="groups.length === 0" class="muted">{{ $t('adminRoles.groups.empty') }}</p>
    <table v-else class="table">
      <thead>
        <tr>
          <th>{{ $t('adminRoles.groups.columns.name') }}</th>
          <th>{{ $t('adminRoles.groups.columns.description') }}</th>
          <th>{{ $t('adminRoles.groups.columns.members') }}</th>
          <th>{{ $t('adminRoles.groups.columns.actions') }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="group in groups" :key="group.id">
          <tr :data-testid="`group-${group.id}`">
            <td>{{ group.name }}</td>
            <td>{{ group.description }}</td>
            <td>{{ group.memberCount }}</td>
            <td class="actions">
              <button type="button" :data-testid="`group-members-${group.id}`" @click="toggleMembers(group)">
                {{ openGroupId === group.id ? $t('adminRoles.groups.hideMembers') : $t('adminRoles.groups.showMembers') }}
              </button>
              <button type="button" :data-testid="`group-edit-${group.id}`" @click="openEdit(group)">
                {{ $t('adminRoles.groups.rename') }}
              </button>
              <button type="button" class="danger" :data-testid="`group-delete-${group.id}`" @click="remove(group)">
                {{ $t('adminRoles.groups.delete') }}
              </button>
            </td>
          </tr>
          <tr v-if="openGroupId === group.id" class="detail" :data-testid="`group-detail-${group.id}`">
            <td colspan="4">
              <p v-if="members.length === 0" class="muted">{{ $t('adminRoles.groups.noMembers') }}</p>
              <ul v-else class="chips" data-testid="group-member-list">
                <li v-for="member in members" :key="member.userId" class="chip">
                  {{ member.displayName ?? member.userName }}
                  <button
                    type="button"
                    :aria-label="$t('adminRoles.groups.removeMember', { name: member.userName })"
                    :data-testid="`member-remove-${member.userId}`"
                    @click="removeMember(member)"
                  >
                    ×
                  </button>
                </li>
              </ul>
              <UserLookupInput
                :placeholder="$t('adminRoles.groups.memberSearch')"
                :exclude="members.map((m) => m.userId)"
                testid="group-member"
                @pick="addMember"
              />
              <p v-if="memberError" class="error" data-testid="member-error">{{ memberError }}</p>
            </td>
          </tr>
        </template>
      </tbody>
    </table>

    <form v-if="editor" class="editor" data-testid="group-editor" @submit.prevent="save">
      <label class="field">
        <span>{{ $t('adminRoles.groups.name') }}</span>
        <input v-model="editor.name" type="text" maxlength="50" data-testid="group-name" />
      </label>
      <label class="field">
        <span>{{ $t('adminRoles.groups.description') }}</span>
        <input v-model="editor.description" type="text" maxlength="300" data-testid="group-description" />
      </label>
      <p v-if="editorError" class="error" data-testid="group-error">{{ editorError }}</p>
      <div class="actions">
        <button type="submit" :disabled="busy" data-testid="group-save">
          {{ editor.group ? $t('adminRoles.groups.save') : $t('adminRoles.groups.create') }}
        </button>
        <button type="button" @click="editor = null">{{ $t('adminRoles.groups.cancel') }}</button>
      </div>
    </form>
  </section>
</template>
