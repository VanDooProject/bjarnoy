import { computed } from 'vue';
import { useAuthStore } from '../stores/auth';
import { createStoredFlag } from './storedFlag';

// Shared behaviour of the admin-only docs switches (admin notes, history notes): a per-browser
// choice kept in localStorage under its own key, effective only for an admin.
export function createDocsNotesSwitch(storageKey: string) {
  const { enabled, setEnabled } = createStoredFlag(storageKey);

  return () => {
    const auth = useAuthStore();
    return {
      canToggle: computed(() => auth.hasAdminAccess),
      enabled,
      visible: computed(() => auth.hasAdminAccess && enabled.value),
      setEnabled,
    };
  };
}
