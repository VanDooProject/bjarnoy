// A per-device setting with a few fixed values (Settings → Graphics and the map's display settings), persisted in
// localStorage: a property of this device, not of the account. The storage handling of every such setting lives here
// (onOffPreference.ts, ringSize.ts, assetPack.ts). Anything stored other than one of the values reads as the default.
import { reactive } from 'vue';

export interface ChoicePreference<T extends string> {
  setting: T;
}

export function createChoicePreference<T extends string>(storageKey: string, values: readonly T[], defaultSetting: T): ChoicePreference<T> {
  function readSetting(): T {
    try {
      const raw = localStorage.getItem(storageKey);
      return values.find((value) => value === raw) ?? defaultSetting;
    } catch {
      // Private browsing / storage disabled — keep the default.
      return defaultSetting;
    }
  }

  const state = reactive({ setting: readSetting() }) as { setting: T };

  return {
    get setting(): T {
      return state.setting;
    },
    set setting(value: T) {
      state.setting = value;
      try {
        localStorage.setItem(storageKey, value);
      } catch {
        // Best-effort persistence only — the in-memory value still applies for the rest of this page session.
      }
    },
  };
}
