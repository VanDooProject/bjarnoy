// Shared building/terrain artwork lookup, so the hex detail screen
// (BuildingModal), the ring menu's hover card, and the docs pages show the
// same picture for the same building instead of several copies of this
// glob drifting apart.
//
// Preferred source is the `showcase` atlas category (see atlas.ts): one
// higher-res, pre-composited (base + props already merged) image per
// family/orientation/level, always the `_SE` rotation — the fixed camera
// angle these surfaces render at. Families showcase doesn't have a given
// level for yet (e.g. `hut`/vikinghut isn't in showcase at all) fall back
// to the older, lower-res per-level hextiles/ PNG.
import { findAtlasFrame, findAtlasClip, type AtlasClip, type AtlasFrameRect } from './atlas';
import { lumberjackForestKind } from './lumberjackArt';
import { isLakeFishingHut, lakeFishingHutArt } from './placementRules';
import { TILE_ORIENTATIONS as TILE_DIRECTIONS, type TileOrientation } from './types';

/** Either a showcase atlas frame (preferred) or a plain PNG URL fallback — <AtlasSprite>/<img> render either uniformly. */
export type ArtRef = { kind: 'atlas'; frame: AtlasFrameRect } | { kind: 'png'; url: string };

const BUILDING_ART_FAMILIES: Record<string, string> = {
  hut: 'vikinghut',
  longhouse: 'greathall',
  shrineofthor: 'torshrine',
  shrineoffreyja: 'freyjashrine',
  shrineofullr: 'ullrshrine',
  odinstatue: 'odinstatue',
  shrineofnjord: 'njordshrine',
  // `farm_crop` is the legacy, non-scripted family (VanDooProject/3d_assets'
  // asset-inventory.md: "Legacy, non-scripted... its lowest level used to be
  // the finished farmhouse"). `farm` is the newer, on-palette, scripted
  // counterpart (a gable longhouse over a wheat yard that grows as the tile
  // levels up) — doesn't replace Pumpkin Farm's own `farm_pumpkin` family,
  // which stays legacy for now.
  farm: 'farm',
  reindeerherder: 'reindeerherder',
  tower: 'stavetower',
  // The docs preview always shows the corrie landform, one of the two the
  // pack carves a quarry into — see the docs page's own variant picker for
  // the saddleback alternative (`quarry_saddleback`, resolved directly by
  // family through buildingArtByFamily, same as the Sawmill's river looks).
  quarry: 'quarry_corrie',
  pumpkinfarm: 'farm_pumpkin',
  // The plain `lumberjack` family is retired: every Lumberjack draws a biome one (`lumberjackForestKind`).
  lumberjack: 'lumberjack_mixed',
  storagehouse: 'storagebuilding',
  archeryrange: 'archeryrange',
  siegeworkshop: 'siegeworkshop',
  harbour: 'harbour',
  shipyard: 'dockyard',
  greatstorehouse: 'bigstoragehouse',
  barracks: 'barracksring',
  // Fishing Hut used to fall back to a legacy single-level composite
  // (`fishinghutbuilding`, no per-level art) — the pack's real, leveled
  // fisherman's-hut art (the `fisherhut` art family, which was once also a
  // separate building) is the newer, better look.
  fishinghut: 'fisherhut',
  // A Sawmill is never actually on plain ground (placing one requires a
  // river shape — BuildingCatalogue.SawmillRiverShapes), so the preview
  // card shows its straight-river look — the same fallback `textures.ts`'s
  // `textureKeyFor` uses when it has no river tile to look up. See
  // `textures.ts`'s `riverBuildingArtFor` for the river-shape-aware picker
  // the world-map renderer uses instead.
  sawmill: 'sawmillriver',
  meadery: 'meadery',
  townsquare: 'townsquare',
  cropmill: 'cropmill',
  smithy: 'smithy',
  druidhut: 'druidhut',
  cartworkshop: 'cartworkshop',
  // The beach camp's showcase art is not in the pack yet; the lookup is for the finished state.
  beachcamp: 'beachcamp',
  claybrickworks: 'claybrickworks',
  bogoreworks: 'bogoreworks',
  // The river hammer mill: a placeholder for the Hammer Forge on a bog creek (TODO(art): bog-creek Hammer Forge).
  hammerschmiede: 'hammerschmiede',
  // The wall set (3D_assets docs/wall-tiles.md): the preview shows the straight and the straight with its gate.
  palisade: 'palisade_straight180',
  palisadegate: 'palisade_gate180',
  // The river bridge (3D_assets hextile135_riverbridge): the preview shows the straight crossing (undefined until the atlas has it).
  bridge: 'riverbridge',
};

const LEVEL_RE = /_level(\d{3})\.png$/;
const buildingArtModules = import.meta.glob(
  '../../../vendor/bg_assets_hextile/hextiles/{vikinghut,greathall,farm_crop,stavetower,farm_pumpkin,freyjashrine,storagebuilding,archeryrange,dockyard,bigstoragehouse,fisherhut,sawmillriver,sawmillbend}_SE_level*.png',
  { eager: true, import: 'default' },
) as Record<string, string>;

const pngArtByFamily: Record<string, string[]> = {};
for (const [path, url] of Object.entries(buildingArtModules)) {
  const level = LEVEL_RE.exec(path);
  if (!level) continue;
  const prefix = path.slice(path.lastIndexOf('/') + 1, path.indexOf('_SE_level'));
  (pngArtByFamily[prefix] ??= [])[Number(level[1])] = url;
}

function pngBuildingArt(family: string, level: number): string | undefined {
  const levels = pngArtByFamily[family];
  if (!levels?.length) return undefined;
  return levels[clampLevel(level, levels.length - 1)];
}

const TERRAIN_SHOWCASE_FAMILY: Record<string, string> = {
  sea: 'watertile',
  inlandlake: 'watertile',
  sand: 'sandtile',
  grass: 'grasstile',
  forest: 'foresttile',
  mountain: 'mountaintile',
  bog: 'bog',
  lake: 'boglake',
};

/**
 * Terrain has no per-level "showcase" atlas art (the `terrain` webp atlas
 * only carries the runtime's split base/top layers, not a single flattened
 * picture per hex) — this is the same single, pre-composited loose PNG
 * `pngBuildingArt` falls back to for buildings, just keyed by the terrain
 * family name instead of a building family. `coastalwatertile` is the only
 * family the pack ships a decorated `_variant000`/`_variant001` loose PNG
 * for; the rest only have the plain, undecorated flattened image.
 */
const terrainArtModules = import.meta.glob(
  '../../../vendor/bg_assets_hextile/hextiles/{watertile,coastalwatertile,sandtile,grasstile,foresttile,mountaintile,rivertile,rivertile_bend,rivertile_bend60,rivertile_spring,rivertile_y_narrow}_SE*.png',
  { eager: true, import: 'default' },
) as Record<string, string>;

const terrainPngByName: Record<string, string> = {};
for (const [path, url] of Object.entries(terrainArtModules)) {
  const name = path.slice(path.lastIndexOf('/') + 1, -'.png'.length);
  terrainPngByName[name] = url;
}

/**
 * The river art pack's five shapes (`RiverTileShape` minus `mouth`, which
 * has no art of its own — see `types.ts`'s `mouthOrientationOf`), each as
 * one flattened loose PNG rather than a runtime base/top split, same as
 * `terrainPngByName` above.
 */
const RIVER_SHAPE_FAMILY: Record<string, string> = {
  straight: 'rivertile',
  bend: 'rivertile_bend',
  bend60: 'rivertile_bend60',
  // A spring rises out of a mountain cluster (see WorldGenerator's own
  // "traced downhill from a spring on a qualifying mountain cluster"), so
  // its art is a spring bursting from a mountain landform — the plain,
  // flat `rivertile_spring` this used to point at was a placeholder from
  // before the pack had that art. Corrie is the same landform the docs
  // page's own Mountain and Quarry variant pickers default to.
  spring: 'mountaintile_corrie_spring',
  confluence: 'rivertile_y_narrow',
};

/** Same fallback as `textures.ts`'s `clampIndex`: a level past this building's art rungs renders at the richest one it has. */
function clampLevel(level: number, maxLevel: number): number {
  return Math.min(Math.max(level, 0), maxLevel);
}

function showcaseBuildingFrame(family: string, level: number): AtlasFrameRect | undefined {
  // Buildings only ever go up, and the atlas has a finite top rung per
  // family — walk down from the requested level until one exists rather
  // than tracking each family's max separately.
  for (let l = clampLevel(level, 20); l >= 0; l--) {
    const frame = findAtlasFrame('showcase', `${family}_SE_level${String(l).padStart(3, '0')}`);
    if (frame) return frame;
  }
  return undefined;
}

/**
 * Art for a building at a level. Indexed by level number so the picture
 * actually changes as a building is upgraded, rather than one hardcoded
 * level per type. Returns undefined for a type with no art in the pack.
 */
export function buildingArt(type: string, level = 1): ArtRef | undefined {
  const family = BUILDING_ART_FAMILIES[type];
  if (!family) return undefined;
  return buildingArtByFamily(family, level);
}

/**
 * `buildingArt` for a building standing on `tile`: a Fishing Hut on a bog lake's inlet, shore or half shore is the lake hut
 * (`fisherhut_inlet`, `fisherhut_lakeshore` or `fisherhut_lake`), a Hammer Forge on a creek bend the bend mill (`hammerschmiede_bend`; the river mill is the
 * placeholder art for now), a tower on sand, forest or plain bog moss the stave tower made for that ground, a Longhouse on sand the beach longhouse,
 * a Lumberjack its forest's biome lumberjack (`lumberjack_mixed`, `lumberjack_birch`, `lumberjack_taiga`; the mixed one outside a living forest). Everything else is `buildingArt`.
 */
export function buildingArtOnTile(
  type: string,
  level: number,
  tile: { terrain?: string; forestKind?: string; wasted?: boolean; bog?: { kind: string; inDirections: readonly TileOrientation[]; outDirection: TileOrientation | null } },
): ArtRef | undefined {
  if (type === 'tower' && tile.bog?.kind === 'bog') return buildingArtByFamily('stavetower_bog', level);
  if (type === 'tower' && tile.terrain === 'forest') return buildingArtByFamily('stavetower_forest', level);
  if (type === 'tower' && tile.terrain === 'sand') return buildingArtByFamily('stavetower_sand', level);
  if (type === 'longhouse' && tile.terrain === 'sand') return buildingArtByFamily('greathall_sand', level);
  if (type === 'lumberjack') return buildingArtByFamily(`lumberjack_${lumberjackForestKind(tile)}`, level);
  const lakeHut = isLakeFishingHut({ buildingType: type, bog: tile.bog }) ? lakeFishingHutArt(tile.bog?.kind) : undefined;
  if (lakeHut) return buildingArtByFamily(lakeHut.family, level);
  if (type === 'hammerschmiede' && tile.bog?.kind === 'creek') {
    const straight =
      tile.bog.inDirections[0] !== undefined &&
      tile.bog.outDirection !== null &&
      (TILE_DIRECTIONS.indexOf(tile.bog.inDirections[0]) + 3) % 6 === TILE_DIRECTIONS.indexOf(tile.bog.outDirection);
    return buildingArtByFamily(straight ? 'hammerschmiede' : 'hammerschmiede_bend', level);
  }
  return buildingArt(type, level);
}

/**
 * Same lookup as `buildingArt`, but keyed directly by art-pack family rather
 * than by `Tile['buildingType']` — for callers (like the docs pages' variant
 * pickers) that want a specific one of a building's several art families,
 * e.g. the Sawmill's inland/river/river-bend look (`sawmill`/`sawmillriver`/
 * `sawmillbend` — see `textures.ts`'s `TextureKey`), rather than the single
 * family `BUILDING_ART_FAMILIES` maps its wire type to.
 */
export function buildingArtByFamily(family: string, level: number): ArtRef | undefined {
  const frame = showcaseBuildingFrame(family, level);
  if (frame) return { kind: 'atlas', frame };
  const pngUrl = pngBuildingArt(family, level);
  return pngUrl ? { kind: 'png', url: pngUrl } : undefined;
}

/**
 * The `buildings-static` base+top layer pair a building's picture is
 * composited from at runtime, plus its animated top-layer clip if
 * `buildings-anim` has one for this exact family/level (a moving part —
 * sawmill's/cropmill's waterwheel, meadery's beekeeper — see that repo's
 * README "Animated parts"). Unlike `buildingArt`'s single flattened
 * `showcase` picture, the two layers stay separate here so a caller (see
 * `AnimatedBuildingSprite.vue`) can position them into a shared canvas and
 * swap only the top layer's frame to animate, rather than needing showcase
 * to have baked in every possible animation frame as its own picture (it
 * doesn't — showcase is one static composite per level).
 */
export interface BuildingLayers {
  base?: AtlasFrameRect;
  top?: AtlasFrameRect;
  clip?: AtlasClip & { frameRects: AtlasFrameRect[]; restRect?: AtlasFrameRect };
  /**
   * The level's action loop (`<name>_action`, 3D_assets README "Two loops: ambient and action"): the action parts only, drawn over
   * `clip`'s frame on its own clock and over the same rest image. Set without `clip` when the level animates nothing else.
   */
  actionClip?: AtlasClip & { frameRects: AtlasFrameRect[]; restRect?: AtlasFrameRect };
}

/** True when `layers` has a clip to play, ambient or action. */
export function hasBuildingClip(layers: BuildingLayers): boolean {
  return layers.clip !== undefined || layers.actionClip !== undefined;
}

/** Same wire-type-to-family resolution `buildingArt` does, for a caller that wants the layered form instead of a flattened picture. Undefined for an unmapped type — it has no `buildings-static` base/top split to animate. */
export function buildingLayersForType(type: string, level: number): BuildingLayers | undefined {
  const family = BUILDING_ART_FAMILIES[type];
  return family ? buildingLayers(family, level) : undefined;
}

export function buildingLayers(family: string, level: number): BuildingLayers {
  // Most families render one base picture shared across every level
  // (`${family}_SE_base`, no level suffix) — only the ones whose base
  // visibly changes as they build up (e.g. cropmill's second mill on the
  // far bank) carry a level-specific base (`${name}_base`) instead.
  //
  // The walk-down has to key off `top` alone: a shared base is truthy at
  // every level, so gating the break on `top || base` (as this used to)
  // stopped the walk at the very first level tried — the one requested —
  // even when that level has no `top` frame of its own yet. That silently
  // dropped both the top layer and its `buildings-anim` clip for any level
  // past a family's authored rungs (e.g. Meadery's default, max-level
  // preview: its art tops out at level 4, so level 10 requested no top and
  // no clip, leaving only the shared base with nothing built on it and no
  // animation — while hovering an authored level 1-4 worked, because the
  // requested level matched one with a real `top` directly).
  const sharedBase = findAtlasFrame('buildings-static', `${family}_SE_base`);
  for (let l = clampLevel(level, 20); l >= 0; l--) {
    const name = `${family}_SE_level${String(l).padStart(3, '0')}`;
    const top = findAtlasFrame('buildings-static', name);
    if (top) {
      const base = findAtlasFrame('buildings-static', `${name}_base`) ?? sharedBase;
      return { base, top, clip: findAtlasClip('buildings-anim', name), actionClip: findAtlasClip('buildings-anim', `${name}_action`) };
    }
  }
  return sharedBase ? { base: sharedBase } : {};
}

/**
 * Art for one terrain-art-pack family. Tries the "showcase" atlas first
 * (currently never populated — see `terrainPngByName` above — but kept as
 * the preferred source the way `buildingArt` does, in case a future pack
 * ships it), then the flattened loose PNG. `decorated` picks the
 * `_variant000` frame/PNG when the family has one — the plain, undecorated
 * one otherwise (or always, when the family has no decorated frame at all).
 */
function terrainFamilyArt(family: string, decorated: boolean): ArtRef {
  const frame = decorated
    ? (findAtlasFrame('showcase', `${family}_SE_variant000`) ?? findAtlasFrame('showcase', `${family}_SE`))
    : (findAtlasFrame('showcase', `${family}_SE`) ?? findAtlasFrame('showcase', `${family}_SE_level000`));
  if (frame) return { kind: 'atlas', frame };
  const pngUrl = decorated
    ? (terrainPngByName[`${family}_SE_variant000`] ?? terrainPngByName[`${family}_SE`])
    : terrainPngByName[`${family}_SE`];
  if (!pngUrl) throw new Error(`buildingArt.ts: no terrain art for family "${family}"`);
  return { kind: 'png', url: pngUrl };
}

/** Art for a bare hex, used when there's no building to show. Grass/forest use the decorated variant so the picture matches what the tile looks like in-game. */
export function terrainArt(terrain: string): ArtRef {
  const family = TERRAIN_SHOWCASE_FAMILY[terrain] ?? TERRAIN_SHOWCASE_FAMILY.grass!;
  return terrainFamilyArt(family, terrain === 'grass' || terrain === 'forest');
}

/**
 * Same lookup as `terrainArt`, but keyed directly by art-pack family rather
 * than by `Terrain` — for a caller (like the docs tiles page's variant
 * picker) that wants a specific one of a terrain's several landform
 * families, e.g. Mountain's plain/corrie/saddleback/table looks, the same
 * way `buildingArtByFamily` serves the Sawmill's river-look picker.
 */
export function terrainArtByFamily(family: string, decorated = false): ArtRef {
  return terrainFamilyArt(family, decorated);
}

/**
 * One decorated look of a terrain family — the flattened `_variantNNN`
 * showcase frame (or loose PNG) — for a caller like the docs tiles page's
 * sand look picker. Throws when the pack has no such look, the same as
 * `terrainFamilyArt`.
 */
export function terrainVariantArt(family: string, variant: number): ArtRef {
  const name = `${family}_SE_variant${String(variant).padStart(3, '0')}`;
  const frame = findAtlasFrame('showcase', name);
  if (frame) return { kind: 'atlas', frame };
  const pngUrl = terrainPngByName[name];
  if (!pngUrl) throw new Error(`buildingArt.ts: no terrain art for "${name}"`);
  return { kind: 'png', url: pngUrl };
}

/**
 * The layers, bottom first, of one look of a terrain family: the flattened showcase frame when the pack has one, else the
 * family's base slab with the look's top on it (coastal water ships its looks as tops only). `variant` is `null` for the plain
 * look, N for `variantNNN`. `undefined` when the pack has no such look.
 */
export function terrainLookLayers(family: string, variant: number | null): AtlasFrameRect[] | undefined {
  const name = `${family}_SE${variant === null ? '' : `_variant${String(variant).padStart(3, '0')}`}`;
  const flat = findAtlasFrame('showcase', name);
  if (flat) return [flat];
  const base = findAtlasFrame('terrain', `${family}_SE_base`);
  const top = findAtlasFrame('terrain', name);
  return base && top ? [base, top] : undefined;
}

/** Every look the pack has for a terrain family, in slot order: `null` (plain) first, then each `variantNNN` that exists. */
export function terrainLooksOf(family: string): (number | null)[] {
  const looks: (number | null)[] = [];
  for (const variant of [null, ...Array.from({ length: 20 }, (_, i) => i)]) {
    if (terrainLookLayers(family, variant)) looks.push(variant);
  }
  return looks;
}

/**
 * One look of a living forest family (`forest_taiga` / `forest_birch` / `forest_mixed`) as the layers `AnimatedBuildingSprite`
 * plays: the family's base slab under its swaying-trees clip (the clip's rest frame is the ground decoration, its frames the
 * trees). `variant` is `null` for the plain look, N for `variantNNN`. `undefined` when the pack has no such look.
 */
export function forestLookLayers(family: string, variant: number | null): BuildingLayers | undefined {
  const name = `${family}_SE${variant === null ? '' : `_variant${String(variant).padStart(3, '0')}`}`;
  const clip = findAtlasClip('buildings-anim', name);
  const base = findAtlasFrame('terrain', `${family}_SE_base`);
  if (!clip || !base) return undefined;
  return { base, top: clip.restRect, clip };
}

/** Art for coastal (shallow) water — a rendering variant of `sea`, not a `Terrain` of its own (see `Tile.isCoastalWater`), so it isn't reachable through `terrainArt`. */
export function coastalWaterArt(): ArtRef {
  return terrainFamilyArt('coastalwatertile', false);
}

/** Art for one of a river's five drawn shapes (`mouth` renders as `straight`/`bend`, same as the map — see `mouthOrientationOf`). */
export function riverArt(shape: 'straight' | 'bend' | 'bend60' | 'spring' | 'confluence'): ArtRef {
  return terrainFamilyArt(RIVER_SHAPE_FAMILY[shape]!, false);
}
