import type { BuildingDefinitionResponse } from '../../api/types';
import { i18n } from '../../i18n';
import { terrainName } from '../../i18n/catalogueNames';

/**
 * What a building stands on, in the player's words, from its catalogue definition: coastal water, a river (a river building
 * has no ground rule: the river replaces the ground under it), any land, or its list of terrains. The one label every docs
 * page uses for a building's ground.
 */
export function standsOnLabel(
  definition: Pick<BuildingDefinitionResponse, 'requiresCoastalWater' | 'requiresRiverShapes' | 'allowedTerrain'>,
): string {
  const t = i18n.global.t;
  if (definition.requiresCoastalWater) return t('docs.techTree.terrainCoastal') as string;
  if (definition.requiresRiverShapes.length > 0) return t('docs.techTree.terrainRiver') as string;
  if (definition.allowedTerrain.length === 0) return t('docs.techTree.terrainAny') as string;
  return definition.allowedTerrain.map(terrainName).join(', ');
}
