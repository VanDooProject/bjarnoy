import { i18n } from './index';

function lookup(path: string, fallback: string): string {
  const full = `catalogue.${path}`;
  return i18n.global.te(full) ? (i18n.global.t(full) as string) : fallback;
}

export const buildingName = (type: string) => lookup(`buildings.${type}`, type);
export const unitName = (type: string) => lookup(`units.${type}`, type);
/** A ship group's heading (`scouts`, `cargo`, `transport`, `warships`, `fireCraft`), see `lib/units/shipGroups.ts`. */
export const shipGroupName = (group: string) => lookup(`shipGroups.${group}`, group);
export const terrainName = (terrain: string) => lookup(`terrain.${terrain}`, terrain);
/** What an empty hex is called: "River" on a river tile (the river replaces the ground under it), else its terrain's name. */
export const groundName = (terrain: string, isRiver: boolean) => (isRiver ? (i18n.global.t('hud.hoverTooltip.river') as string) : terrainName(terrain));
/** A wasted tile's terrain name — `family` is `textures.ts`'s wasted-island `TextureKey` (e.g. `'wasteland'`), not the wire `Terrain`. */
export const wastedTerrainName = (family: string) => lookup(`wastedTerrain.${family}`, family);
export const giantName = (family: string) => lookup(`giants.${family}`, family);
export const campName = (family: string) => lookup(`camps.${family}`, family);
/** An endgame site's name: `utgardwall`, `utgardgate` or `jotunwatchtower`. */
export const endgameName = (site: string) => lookup(`endgame.${site}`, site);
export const beastName = (family: string, tier: string) => lookup(`beasts.${family}.${tier}`, tier);
export const resourceName = (resource: string) => lookup(`resources.${resource}`, resource);
export const missionName = (mission: string) => lookup(`missions.${mission}`, mission);
/** A running mission's label in a status view (a noun in German: „Angriff", not the „Angreifen" of the mission choice). */
export const runningMissionName = (mission: string) => lookup(`runningMissions.${mission}`, mission);
export const runeTypeName = (type: string) => lookup(`runes.types.${type}`, type);
export const runeRarityName = (rarity: string) => lookup(`runes.rarities.${rarity}`, rarity);
export const guildRoleName = (role: string) => lookup(`guild.roles.${role}`, role);
export const guildBoardTopicName = (kind: string) => lookup(`guild.boardTopics.${kind}`, kind);
export const leaderboardScopeName = (scope: string) => lookup(`leaderboard.scopes.${scope}`, scope);
export const leaderboardCategoryName = (category: string) => lookup(`leaderboard.categories.${category}`, category);
