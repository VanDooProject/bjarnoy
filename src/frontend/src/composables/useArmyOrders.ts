// The "Recall" and "Halt" actions of an army, shared by ArmyPanel (desktop), QueueDrawer (mobile)
// and ArmyRingMenu (the army ring on the map): the pending state while the request runs and the
// refusal text shown for the army the player clicked when the API says no.
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../stores/world';
import { apiErrorMessage } from '../i18n/apiErrors';
import type { ArmyResponse } from '../api/types';
import type { MessageSchema } from '../i18n/schema';

/** What a refusal was about: once the army's movement changes (a poll, a field order), the refusal is out of date. */
function armyState(army: ArmyResponse | undefined): string | null {
  if (!army) return null;
  const m = army.movement;
  return [army.atHome, army.supporting, m?.isReturning ?? null, m?.arrivesAt ?? null].join('|');
}

export function useArmyOrders() {
  const world = useWorldStore();
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

  const pending = ref<{ id: string; kind: 'recall' | 'halt' }[]>([]);
  const refusals = ref<Record<string, { message: string; state: string | null }>>({});

  const stateOf = (armyId: string) => armyState(world.armies.find((a) => a.id === armyId));

  /** Recall and halt share the in-flight guard, the refusal text and the refresh of the army list. */
  async function run(armyId: string, kind: 'recall' | 'halt', action: (id: string) => Promise<void>) {
    if (pending.value.some((p) => p.id === armyId)) return;
    pending.value = [...pending.value, { id: armyId, kind }];
    delete refusals.value[armyId];
    try {
      await action(armyId);
    } catch (err) {
      refusals.value[armyId] = {
        message: apiErrorMessage(err, t(kind === 'recall' ? 'hud.armyPanel.recallFailed' : 'hud.armyPanel.haltFailed')),
        state: stateOf(armyId),
      };
    } finally {
      pending.value = pending.value.filter((p) => p.id !== armyId);
    }
  }

  const recall = (armyId: string) => run(armyId, 'recall', (id) => world.recallArmyLive(id));
  const halt = (armyId: string) => run(armyId, 'halt', (id) => world.haltArmyLive(id));

  function isRecalling(armyId: string): boolean {
    return pending.value.some((p) => p.id === armyId && p.kind === 'recall');
  }

  function isHalting(armyId: string): boolean {
    return pending.value.some((p) => p.id === armyId && p.kind === 'halt');
  }

  /** Either order is running for this army: both buttons wait. */
  function isBusy(armyId: string): boolean {
    return pending.value.some((p) => p.id === armyId);
  }

  /** The refusal text for this army's row, or null when its last order wasn't refused or the army has moved on since. */
  function refusalFor(armyId: string): string | null {
    const refusal = refusals.value[armyId];
    return refusal && refusal.state === stateOf(armyId) ? refusal.message : null;
  }

  return { isRecalling, isHalting, isBusy, recall, halt, refusalFor };
}
