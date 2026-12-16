<script setup lang="ts">
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../../stores/auth';
import { useAdminWorldStore } from '../../stores/adminWorld';
import './adminTable.css';

// Shared shell for every /admin/* tab (issue #27; #29 and #30 add their own
// tabs to the same nav). Access itself is enforced by the router's
// `requiresAdmin` guard — this component only renders the chrome around it.
const auth = useAuthStore();
const router = useRouter();
const adminWorld = useAdminWorldStore();

onMounted(() => {
  void adminWorld.loadWorlds();
});

async function onLogout() {
  await auth.logout();
  await router.push('/');
}
</script>

<template>
  <div class="admin">
    <header class="topbar">
      <span class="brand">{{ $t('adminLayout.brand') }}</span>
      <nav class="tabs">
        <router-link to="/admin/worlds" class="tab">{{ $t('adminLayout.tabs.worlds') }}</router-link>
        <router-link to="/admin/users" class="tab">{{ $t('adminLayout.tabs.users') }}</router-link>
        <router-link to="/admin/settlements" class="tab">{{ $t('adminLayout.tabs.settlements') }}</router-link>
        <router-link to="/admin/reports" class="tab">{{ $t('adminLayout.tabs.reports') }}</router-link>
        <router-link to="/admin/activity" class="tab">{{ $t('adminLayout.tabs.activity') }}</router-link>
        <router-link to="/admin/economy" class="tab">{{ $t('adminLayout.tabs.economy') }}</router-link>
        <router-link to="/admin/pacing-bench" class="tab">{{ $t('adminLayout.tabs.pacingBench') }}</router-link>
        <router-link to="/admin/api-keys" class="tab">{{ $t('adminLayout.tabs.apiKeys') }}</router-link>
        <router-link to="/admin/island-lab" class="tab">{{ $t('adminLayout.tabs.tools') }}</router-link>
      </nav>
      <div class="world-select">
        <select
          v-if="adminWorld.worlds.length > 0"
          :value="adminWorld.selectedWorldId ?? ''"
          @change="adminWorld.selectWorld(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="world in adminWorld.worlds" :key="world.id" :value="world.id">
            {{ world.name }}
          </option>
        </select>
        <router-link v-else-if="!adminWorld.loading" to="/admin/worlds" class="no-worlds">
          {{ $t('adminLayout.noWorlds') }}
        </router-link>
      </div>
      <div class="account">
        <span class="who">{{ auth.user?.displayName ?? auth.user?.userName }}</span>
        <button class="logout" @click="onLogout">{{ $t('adminLayout.logout') }}</button>
      </div>
    </header>
    <main class="body">
      <router-view />
    </main>
  </div>
</template>

<style scoped>
.admin {
  width: 100%;
  height: 100vh;
  /* Mobile-readiness audit: 100dvh tracks mobile Safari's real visible
     viewport, as a progressive enhancement over the 100vh above. */
  height: 100dvh;
  overflow: auto;
  background: var(--shell);
  color: var(--text);
}
.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 24px;
  padding: 16px 28px;
  border-bottom: 1px solid var(--panel-border);
}
.brand {
  font-weight: 600;
  font-size: 18px;
}
.tabs {
  display: flex;
  gap: 4px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.tab {
  flex-shrink: 0;
  white-space: nowrap;
  padding: 8px 14px;
  border-radius: 8px;
  color: var(--muted);
  text-decoration: none;
  font-size: 14px;
}
.tab.router-link-active {
  background: var(--panel-bg);
  color: var(--text);
}
.tab.disabled {
  opacity: 0.4;
  cursor: default;
}
.world-select select {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 6px;
  padding: 6px 10px;
  color: var(--text);
  font-size: 14px;
}
.no-worlds {
  color: var(--muted);
  font-size: 14px;
}
.account {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 14px;
}
.who {
  color: var(--muted);
}
.logout {
  background: none;
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 6px 12px;
  color: var(--text);
  cursor: pointer;
}
.body {
  padding: 24px 28px 60px;
  /* The admin tables are wider than a phone: they scroll sideways inside
     the page body instead of dragging the header along with them. */
  overflow-x: auto;
}
/* Seven tabs, the world picker and the account don't share one row below
   a laptop width: the tabs take a full-width row of their own under the
   rest (scrolling sideways when even that is too narrow), instead of
   pushing the picker and "Log out" off the right edge. */
@media (max-width: 1100px) {
  .tabs {
    order: 1;
    flex: 1 1 100%;
  }
  .account {
    margin-left: auto;
  }
}
@media (max-width: 640px) {
  .topbar {
    padding: 12px 16px;
  }
  .body {
    padding: 16px 16px 48px;
  }
  .tab {
    padding: 10px 12px;
  }
}
</style>
