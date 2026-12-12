import { i18n } from '../../i18n';

// The words a report's outcome and mission are called by, in one leaf module: lib/units/reportHeading.ts (lists and shared cards),
// battleReports.ts and fieldBattleReports.ts (the cards' own banners) all read them from here.

const t = (key: string) => i18n.global.t(key) as string;

/** `"Attack"` or `"Raid"` (a battle can come back as a Raid whatever the dispatch UI sends). */
export function missionWord(mission: string): string {
  return mission === 'raid' ? t('hud.battleReport.missionRaid') : t('hud.battleReport.missionAttack');
}

/** `"Victory"` / `"Defeat"` of a land battle. */
export function battleOutcomeWord(win: boolean): string {
  return win ? t('hud.battleReport.victory') : t('hud.battleReport.defeat');
}

/** `"Won"` / `"Lost"` / `"Tied"` of a field battle. */
export function fieldOutcomeWord(outcome: 'win' | 'loss' | 'tie'): string {
  return t(outcome === 'tie' ? 'hud.fieldBattleReport.tied' : outcome === 'win' ? 'hud.fieldBattleReport.won' : 'hud.fieldBattleReport.lost');
}

/** `"Won"` / `"Lost"` of a camp fight. */
export function campOutcomeWord(win: boolean): string {
  return win ? t('hud.campReport.won') : t('hud.campReport.lost');
}
