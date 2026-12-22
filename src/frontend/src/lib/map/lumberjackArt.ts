// Which forest biome's Lumberjack art a tile draws. The one rule, shared by the map (`textureKeyFor`) and the building pictures in the
// UI (`buildingArtOnTile`): the plain `lumberjack` family is retired, so a Lumberjack draws one of the three biome families
// (`lumberjack_mixed`, `lumberjack_birch`, `lumberjack_taiga`).
import type { ForestKind } from './types';

/**
 * A Lumberjack in a living forest draws its forest's biome (a forest without a kind is the mixed one, as for the forest itself);
 * anywhere else - a wasted forest included - it draws the mixed one.
 */
export function lumberjackForestKind(tile: { terrain?: string; forestKind?: string; wasted?: boolean }): ForestKind {
  if (tile.terrain !== 'forest' || tile.wasted) return 'mixed';
  return tile.forestKind === 'taiga' || tile.forestKind === 'birch' ? tile.forestKind : 'mixed';
}
