import { ref, type Ref } from 'vue';

// A per-browser boolean kept in localStorage under its own key ('1' = on, absent = off). Shared by the docs
// switches (admin notes, history notes, wide tables) so the storage handling lives in one place.
export function createStoredFlag(storageKey: string): { enabled: Ref<boolean>; setEnabled: (value: boolean) => void } {
  function readStored(): boolean {
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  }

  const enabled = ref<boolean>(readStored());

  function setEnabled(value: boolean): void {
    enabled.value = value;
    try {
      if (value) localStorage.setItem(storageKey, '1');
      else localStorage.removeItem(storageKey);
    } catch {
      // Storage blocked: the toggle still works for this page view.
    }
  }

  return { enabled, setEnabled };
}
