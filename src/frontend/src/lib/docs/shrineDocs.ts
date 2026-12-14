// What the shrines docs page (ShrinesView.vue) shows beyond the building catalogue: each god's favour at a few
// levels (read off buildingEconomy.ts, the client mirror of ShrineCatalogue.Favour).
import { buildingStatsFor, type BuildingKind } from '../map/buildingEconomy';

/** The five shrine buildings in the order the table lists their gods. */
export const SHRINE_GODS = [
  { id: 'thor', type: 'shrineofthor' },
  { id: 'freyja', type: 'shrineoffreyja' },
  { id: 'ullr', type: 'shrineofullr' },
  { id: 'njord', type: 'shrineofnjord' },
  { id: 'odin', type: 'odinstatue' },
] as const;
export type ShrineGodId = (typeof SHRINE_GODS)[number]['id'];

/** The levels the god table spells out: the first, the middle and the last. */
export const FAVOUR_LEVELS = [1, 3, 5] as const;

export type FavourCell =
  | { kind: 'percent'; percent: number }
  | { kind: 'odin'; buildTimePercent: number; visionRings: number };

/** A shrine's favour at `level`, from the same formula the hover card and build menu use. */
export function favourAt(type: (typeof SHRINE_GODS)[number]['type'], level: number): FavourCell | null {
  const modifier = buildingStatsFor(type as BuildingKind, level).modifier;
  if (modifier?.kind === 'shrineFavour') return { kind: 'percent', percent: modifier.percent };
  if (modifier?.kind === 'odinFavour') {
    return { kind: 'odin', buildTimePercent: modifier.buildTimePercent, visionRings: modifier.visionRings };
  }
  return null;
}
