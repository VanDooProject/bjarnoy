<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '../../api/client';
import type { AdminExternalLoginResponse, AdminUserPermissionsResponse, AdminUserResponse } from '../../api/types';
import { accessShort, permissionKey } from '../../lib/adminPermissions';
import type { MessageSchema } from '../../i18n/schema';
import { useAuthStore } from '../../stores/auth';

// The access part of a user row (docs/tech/admin-permissions.md): the effective permissions and groups, a link to the
// roles page, and the sign-in controls (linked SSO accounts, end all sessions). What the viewer may not do is not shown.

const props = defineProps<{ user: AdminUserResponse }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const auth = useAuthStore();

const effective = ref<AdminUserPermissionsResponse | null>(null);
const logins = ref<AdminExternalLoginResponse[]>([]);
const loadError = ref<string | null>(null);
const actionError = ref<string | null>(null);
const notice = ref<string | null>(null);
const busy = ref(false);

onMounted(async () => {
  try {
    effective.value = await api.adminGetUserPermissions(props.user.id);
    if (auth.can('admin.users.security')) logins.value = await api.adminListUserExternalLogins(props.user.id);
  } catch {
    loadError.value = t('adminRoles.users.loadError');
  }
});

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function levelSummary(entry: AdminUserPermissionsResponse['permissions'][number]): string {
  const parts: string[] = [];
  if (entry.allWorlds && entry.allWorlds !== 'None') {
    parts.push(`${accessShort(entry.allWorlds)} ${t('adminRoles.users.allWorlds')}`);
  }
  if (entry.worlds.length > 0) {
    const level = entry.worlds.some((w) => w.access === 'ReadWrite') ? 'ReadWrite' : 'Read';
    parts.push(`${accessShort(level)} ${t('adminRoles.users.inWorlds', { count: entry.worlds.length })}`);
  }
  return parts.join(', ');
}

async function unlink(login: AdminExternalLoginResponse) {
  if (busy.value) return;
  const prompt = t('adminRoles.users.confirmUnlink', {
    provider: login.provider,
    name: login.displayName,
    userName: props.user.userName,
  });
  if (!window.confirm(prompt)) return;
  busy.value = true;
  actionError.value = null;
  notice.value = null;
  try {
    const { hasLoginMethodLeft } = await api.adminUnlinkUserExternalLogin(props.user.id, login.provider);
    logins.value = logins.value.filter((l) => l.provider !== login.provider);
    if (!hasLoginMethodLeft) notice.value = t('adminRoles.users.noLoginLeft', { userName: props.user.userName });
  } catch (err) {
    actionError.value = errorMessage(err, t('adminRoles.users.unlinkError'));
  } finally {
    busy.value = false;
  }
}

async function endSessions() {
  if (busy.value) return;
  if (!window.confirm(t('adminRoles.users.confirmEndSessions', { userName: props.user.userName }))) return;
  busy.value = true;
  actionError.value = null;
  notice.value = null;
  try {
    await api.adminRevokeUserSessions(props.user.id);
    notice.value = t('adminRoles.users.sessionsEnded', { userName: props.user.userName });
  } catch (err) {
    actionError.value = errorMessage(err, t('adminRoles.users.endSessionsError'));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="access" :data-testid="`user-access-${user.id}`">
    <p v-if="loadError" class="error">{{ loadError }}</p>
    <section v-else-if="effective">
      <h3>{{ $t('adminRoles.users.effective') }}</h3>
      <p v-if="effective.isSysadmin" class="badge-line" data-testid="access-sysadmin">{{ $t('adminRoles.users.sysadmin') }}</p>
      <p v-else-if="effective.permissions.length === 0" class="muted">{{ $t('adminRoles.users.noPermissions') }}</p>
      <ul v-else class="perms" data-testid="access-permissions">
        <li v-for="entry in effective.permissions" :key="entry.id">
          {{ $t(`adminRoles.permissions.${permissionKey(entry.id)}.name`) }}
          <span class="muted">{{ levelSummary(entry) }}</span>
        </li>
      </ul>
      <p class="muted">
        {{ $t('adminRoles.users.groups') }}:
        {{ effective.groups.length > 0 ? effective.groups.map((g) => g.name).join(', ') : $t('adminRoles.users.noGroups') }}
      </p>
      <router-link v-if="auth.can('admin.roles')" to="/admin/roles" class="link" data-testid="access-roles-link">
        {{ $t('adminRoles.users.manageRoles') }}
      </router-link>
    </section>

    <section v-if="auth.can('admin.users.security')" class="sign-in" data-testid="access-sign-in">
      <h3>{{ $t('adminRoles.users.signIn') }}</h3>
      <p v-if="logins.length === 0" class="muted">{{ $t('adminRoles.users.noLogins') }}</p>
      <ul v-else class="logins">
        <li v-for="login in logins" :key="login.provider">
          <strong>{{ login.provider }}</strong> {{ login.displayName }}
          <button
            v-if="auth.can('admin.users.security', 'ReadWrite') && auth.canLockOut(user)"
            type="button"
            :disabled="busy"
            :data-testid="`access-unlink-${login.provider}`"
            @click="unlink(login)"
          >
            {{ $t('adminRoles.users.unlink') }}
          </button>
        </li>
      </ul>
      <button
        v-if="auth.can('admin.users.security', 'ReadWrite') && auth.canLockOut(user)"
        type="button"
        :disabled="busy"
        data-testid="access-end-sessions"
        @click="endSessions"
      >
        {{ $t('adminRoles.users.endSessions') }}
      </button>
      <p v-if="notice" class="notice" data-testid="access-notice">{{ notice }}</p>
      <p v-if="actionError" class="error" data-testid="access-error">{{ actionError }}</p>
    </section>
  </div>
</template>

<style scoped>
.access {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 40px;
  padding: 8px 4px;
}
h3 {
  margin: 0 0 6px;
  font-size: 15px;
}
.perms,
.logins {
  list-style: none;
  margin: 0 0 8px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 14px;
}
.logins li {
  display: flex;
  align-items: center;
  gap: 8px;
}
.muted {
  color: var(--muted);
  font-size: 13px;
  margin: 0 0 6px;
}
.badge-line {
  margin: 0 0 6px;
  font-weight: 600;
}
.link {
  color: var(--gold);
  font-size: 14px;
}
.notice {
  margin: 8px 0 0;
  font-size: 13px;
}
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 8px 0 0;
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
