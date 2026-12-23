// A per-device On/Off graphics setting (Settings → Graphics), shared by "Smooth edges" (antialiasPreference.ts) and
// "Simple troops" (simpleTroopsPreference.ts). Stored like every other choice (choicePreference.ts).
import { createChoicePreference, type ChoicePreference } from './choicePreference';

export type OnOffSetting = 'on' | 'off';

export const ON_OFF_SETTINGS: readonly OnOffSetting[] = ['on', 'off'];

export interface OnOffPreference extends ChoicePreference<OnOffSetting> {
  readonly enabled: boolean;
}

export function createOnOffPreference(storageKey: string, defaultSetting: OnOffSetting): OnOffPreference {
  const choice = createChoicePreference(storageKey, ON_OFF_SETTINGS, defaultSetting);
  return {
    get setting(): OnOffSetting {
      return choice.setting;
    },
    set setting(value: OnOffSetting) {
      choice.setting = value;
    },
    get enabled(): boolean {
      return choice.setting === 'on';
    },
  };
}
