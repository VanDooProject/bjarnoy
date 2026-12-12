// Which content the account menu (HudNav.vue) or the phone drawer's account section shows: the main rows, or the world list
// swapped in place ("Switch world"). The state sits with whoever owns the panel so it can start on the main content each time
// the panel opens (AccountWorldPanel.vue renders from it).
import { ref, type Ref } from 'vue';

export type AccountWorldView = 'main' | 'worlds';

export function useAccountWorldView(): { view: Ref<AccountWorldView>; showWorlds: () => void; showMain: () => void } {
  const view = ref<AccountWorldView>('main');
  return { view, showWorlds: () => (view.value = 'worlds'), showMain: () => (view.value = 'main') };
}
