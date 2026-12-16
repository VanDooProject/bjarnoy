// A per-device On/Off graphics setting (Settings → Graphics), persisted in localStorage: a property of this device, not of
// the account. Shared by "Smooth edges" (antialiasPreference.ts) and "Simple troops" (simpleTroopsPreference.ts) so the
// storage handling lives in one place. Anything stored other than the non-default value reads as the default.
import { reactive } from 'vue';

export type OnOffSetting = 'on' | 'off';

export interface OnOffPreference {
  setting: OnOffSetting;
  readonly enabled: boolean;
}

export function createOnOffPreference(storageKey: string, defaultSetting: OnOffSetting): OnOffPreference {
  const other: OnOffSetting = defaultSetting === 'on' ? 'off' : 'on';

  function readSetting(): OnOffSetting {
    try {
      return localStorage.getItem(storageKey) === other ? other : defaultSetting;
    } catch {
      // Private browsing / storage disabled — keep the default.
      return defaultSetting;
    }
  }

  function writeSetting(setting: OnOffSetting): void {
    try {
      localStorage.setItem(storageKey, setting);
    } catch {
      // Best-effort persistence only — the in-memory value still applies for the rest of this page session.
    }
  }

  const state = reactive({ setting: readSetting() });

  return {
    get setting(): OnOffSetting {
      return state.setting;
    },
    set setting(value: OnOffSetting) {
      state.setting = value;
      writeSetting(value);
    },
    get enabled(): boolean {
      return state.setting === 'on';
    },
  };
}
