<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import AtlasSprite from '../components/AtlasSprite.vue';
import AnimatedBuildingSprite from '../components/AnimatedBuildingSprite.vue';
import LayeredAtlasSprite from '../components/LayeredAtlasSprite.vue';
import DocsPageLayout from '../components/docs/DocsPageLayout.vue';
import DocsPicker from '../components/docs/DocsPicker.vue';
import DocsTileEntry from '../components/docs/DocsTileEntry.vue';
import DocsToc from '../components/docs/DocsToc.vue';
import DocsAdminNote from '../components/docs/DocsAdminNote.vue';
import {
  coastalWaterArt,
  riverArt,
  terrainArt,
  forestLookLayers,
  terrainArtByFamily,
  terrainLookLayers,
  terrainLooksOf,
  terrainVariantArt,
  type ArtRef,
  type BuildingLayers,
} from '../lib/map/buildingArt';
import type { AtlasFrameRect } from '../lib/map/atlas';
import { buildingAllowedOnHex } from '../lib/map/ringCatalogue';

const catalogue = useBuildingCatalogueStore();
const { t, te, d } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

onMounted(() => catalogue.load());

// A river shape has no `Terrain`/`AllowedTerrain` entry of its own — its art
// fully replaces whatever land it flows over (see WorldModel's `river`
// rendering branch) — so it gets one entry with a shape picker below rather
// than being folded into the terrain list.
const RIVER_SHAPES = ['spring', 'straight', 'bend', 'bend60', 'confluence'] as const;
type RiverShape = (typeof RIVER_SHAPES)[number];
const riverShape = ref<RiverShape>('straight');

// The pack shipped alternate art for four of the five shapes above — not a
// different connectivity, just a different picture for the same crossing
// (VanDooProject/3d_assets' asset-inventory.md: "the number in these names
// is the family's turn-through angle... not the shape of its own channel").
// `Confluence` is the one exception: `ywide` is a genuinely different
// junction (three arms 120° apart each) rather than a reskin of `y_narrow`'s
// asymmetric one — still offered as a "look" here for a consistent picker,
// but see routing.ts's `confluenceOrientationOf` for where that distinction
// actually matters (which real in-game confluences each family can render).
const RIVER_LOOKS: Partial<Record<RiverShape, { id: string; family: string; labelKey: string }[]>> = {
  straight: [
    { id: 'plain', family: 'rivertile', labelKey: 'docs.tiles.riverLooks.plain' },
    { id: 'island', family: 'rivertile_bend180_island', labelKey: 'docs.tiles.riverLooks.island' },
    { id: 'meander', family: 'rivertile_bend180_meander', labelKey: 'docs.tiles.riverLooks.meander' },
  ],
  bend: [
    { id: 'plain', family: 'rivertile_bend', labelKey: 'docs.tiles.riverLooks.plain' },
    { id: 'island', family: 'rivertile_bend120_island', labelKey: 'docs.tiles.riverLooks.island' },
    { id: 'meander', family: 'rivertile_bend120_meander', labelKey: 'docs.tiles.riverLooks.meander' },
  ],
  bend60: [
    { id: 'plain', family: 'rivertile_bend60', labelKey: 'docs.tiles.riverLooks.plain' },
    { id: 'loop', family: 'rivertile_bend60_loop', labelKey: 'docs.tiles.riverLooks.loop' },
  ],
  confluence: [
    { id: 'narrow', family: 'rivertile_y_narrow', labelKey: 'docs.tiles.riverLooks.narrow' },
    { id: 'wide', family: 'rivertile_ywide', labelKey: 'docs.tiles.riverLooks.wide' },
  ],
};
const riverLook = ref<string>('');

function riverLooksFor(shape: RiverShape) {
  return RIVER_LOOKS[shape] ?? [];
}
function selectedRiverLookId(shape: RiverShape): string {
  return riverLook.value || riverLooksFor(shape)[0]?.id || '';
}
const riverShapeArt = computed<ArtRef>(() => {
  const looks = riverLooksFor(riverShape.value);
  if (looks.length > 0) {
    const look = looks.find((l) => l.id === selectedRiverLookId(riverShape.value)) ?? looks[0]!;
    return terrainArtByFamily(look.family);
  }
  return riverArt(riverShape.value);
});

// The pack carves a mountain hex into one of three landforms (plus the
// plain, undecorated look `terrainArt('mountain')` otherwise shows) — same
// idea as the river shape picker above, and the same landform names the
// Quarry building's own variant picker offers (TechTreeView.vue), since a
// Quarry's art sits on top of one of these.
const MOUNTAIN_VARIANTS = ['plain', 'corrie', 'saddleback', 'table'] as const;
type MountainVariant = (typeof MOUNTAIN_VARIANTS)[number];
const MOUNTAIN_FAMILY: Record<MountainVariant, string> = {
  plain: 'mountaintile',
  corrie: 'mountaintile_corrie',
  saddleback: 'mountaintile_saddleback',
  table: 'mountaintile_table',
};
const mountainVariant = ref<MountainVariant>('plain');
const mountainVariantArt = computed<ArtRef>(() => terrainArtByFamily(MOUNTAIN_FAMILY[mountainVariant.value]));

// The sand tile's decorated looks (VanDooProject/3d_assets'
// scripts/build_sandtile.py, variant000-007), picked the same way as
// Mountain's landforms.
const SAND_LOOKS = [
  { id: 'plain', variant: null },
  { id: 'dunes', variant: 0 },
  { id: 'driftwood', variant: 1 },
  { id: 'driftwoodPile', variant: 7 },
  { id: 'boulders', variant: 2 },
  { id: 'wreck', variant: 3 },
  { id: 'whaleBones', variant: 4 },
  { id: 'boat', variant: 5 },
  { id: 'sandCastle', variant: 6 },
] as const;
type SandLook = (typeof SAND_LOOKS)[number]['id'];
const sandLook = ref<SandLook>('plain');
const sandLookArt = computed<ArtRef>(() => {
  const look = SAND_LOOKS.find((l) => l.id === sandLook.value)!;
  return look.variant === null ? terrainArt('sand') : terrainVariantArt('sandtile', look.variant);
});

// Grass and coastal water: one look per variant slot the pack ships, named by what the look adds to the tile (slot order
// = `variantAt`'s roll: the plain look first, then variant000, variant001, ...). The pickers list only the slots the pack
// has, so a look that isn't drawn never shows up.
const TERRAIN_LOOKS: Record<string, { family: string; names: readonly string[] }> = {
  grass: { family: 'grasstile', names: ['plain', 'rocks', 'shrubs', 'birch'] },
  'coastal-water': { family: 'coastalwatertile', names: ['plain', 'boat', 'rock'] },
};
const terrainLookIndex = reactive<Record<string, number>>({});

/** The looks of a tile entry with a look picker: the slot index (0 = plain) and its i18n name, for the slots the pack has. */
function terrainLooksFor(tileId: string): { slot: number; name: string }[] {
  const def = TERRAIN_LOOKS[tileId];
  if (!def) return [];
  return terrainLooksOf(def.family).map((variant) => {
    const slot = variant === null ? 0 : variant + 1;
    return { slot, name: def.names[slot]! };
  });
}
function selectedTerrainLook(tileId: string): number {
  return terrainLookIndex[tileId] ?? 0;
}
function terrainLookFrames(tileId: string): AtlasFrameRect[] | undefined {
  const def = TERRAIN_LOOKS[tileId];
  if (!def) return undefined;
  const slot = selectedTerrainLook(tileId);
  return terrainLookLayers(def.family, slot === 0 ? null : slot - 1);
}

// Forest: three woods (the generator's `forestKindAt`), each with the same four looks: the open clearing, the dense wood,
// the fairy ring and the tarn (slot order = `FOREST_VARIANT_WEIGHTS`). The trees sway, as on the map.
const FOREST_WOODS = ['taiga', 'birch', 'mixed'] as const;
type ForestWood = (typeof FOREST_WOODS)[number];
const FOREST_LOOK_NAMES = ['clearing', 'dense', 'fairyRing', 'tarn'] as const;
const forestWood = ref<ForestWood>('taiga');

function forestLooks(): { slot: number; name: string }[] {
  return FOREST_LOOK_NAMES.map((name, slot) => ({ slot, name })).filter(({ slot }) =>
    forestLookLayers(`forest_${forestWood.value}`, slot === 0 ? null : slot - 1),
  );
}
function forestLayers(): BuildingLayers | undefined {
  const slot = terrainLookIndex.forest ?? 0;
  return forestLookLayers(`forest_${forestWood.value}`, slot === 0 ? null : slot - 1);
}

// id doubles as the anchor/ToC key; terrain is the wire name a building's
// AllowedTerrain lists (see BuildingCatalogue.cs) — null for the rows that
// aren't a BuildingType terrain value on their own (sea never holds a
// building; coastal water is a Sea hex with RequiresCoastalWater instead;
// an inland lake is its own terrain, asked of `buildingAllowedOnHex`;
// river is a shape drawn over another terrain, not a terrain of its own).
interface TileEntry {
  id: string;
  art: ArtRef;
  terrain: string | null;
  coastal?: boolean;
  inlandLake?: boolean;
  river?: boolean;
  mountain?: boolean;
  sand?: boolean;
}

// Generation rules mirror WorldGenerationOptions' documented defaults
// (BeachThreshold, MountainThreshold, ForestRockiness, MountainRockiness) —
// see that file for the exact fractions if a world overrides them.
// A computed so the art fills in once the atlas manifests arrive (fetched lazily).
const TILES = computed<TileEntry[]>(() => [
  { id: 'sea', art: terrainArt('sea'), terrain: 'sea' },
  { id: 'coastal-water', art: coastalWaterArt(), terrain: null, coastal: true },
  { id: 'inland-lake', art: coastalWaterArt(), terrain: null, inlandLake: true },
  { id: 'sand', art: terrainArt('sand'), terrain: 'sand', sand: true },
  { id: 'grass', art: terrainArt('grass'), terrain: 'grass' },
  { id: 'forest', art: terrainArt('forest'), terrain: 'forest' },
  { id: 'mountain', art: terrainArt('mountain'), terrain: 'mountain', mountain: true },
  { id: 'river', art: riverArt('straight'), terrain: null, river: true },
]);

/** The picture a tile's card shows — the river/mountain/sand entries swap in whichever shape/landform/look is picked, everything else is static. */
function thumbArt(tile: TileEntry): ArtRef {
  if (tile.river) return riverShapeArt.value;
  if (tile.mountain) return mountainVariantArt.value;
  if (tile.sand) return sandLookArt.value;
  return tile.art;
}
function thumbFrame(tile: TileEntry): AtlasFrameRect | null {
  const art = thumbArt(tile);
  return art.kind === 'atlas' ? art.frame : null;
}
function thumbUrl(tile: TileEntry): string | null {
  const art = thumbArt(tile);
  return art.kind === 'png' ? art.url : null;
}

// `docs.tiles.entries.*` keys are camelCase (existing JSON convention),
// while tile ids stay kebab-case for URL anchors — e.g. 'coastal-water'.
function tileEntryKey(id: string): string {
  return id.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

function typeLabel(type: string): string {
  const key = `docs.buildingTypes.${type}`;
  return te(key) ? t(key) : type.charAt(0).toUpperCase() + type.slice(1);
}

const buildingsByTile = computed(() => {
  const result: Record<string, string[]> = {};
  for (const tile of TILES.value) {
    result[tile.id] = catalogue.types
      .filter((type) => {
        const def = catalogue.byType[type]?.[0];
        // A building that can no longer be placed (the Quarry) is no longer something to build on this ground.
        if (!def || def.newPlacementDisabled) return false;
        if (tile.coastal) return def.requiresCoastalWater;
        if (tile.inlandLake) return buildingAllowedOnHex(type, { terrain: 'inlandlake', isCoastalWater: true });
        // A river building stands on the river, never on the ground under it (the river replaces that ground).
        if (def.requiresCoastalWater || def.requiresRiverShapes.length > 0 || tile.terrain === null) return false;
        return def.allowedTerrain.length === 0 || def.allowedTerrain.includes(tile.terrain);
      })
      .map(typeLabel);
  }
  return result;
});
</script>

<template>
  <DocsPageLayout
    class="tile-docs"
    :title="$t('docs.tiles.title')"
    caption="DOCS · TILES"
    :intro="$t('docs.tiles.intro')"
  >
    <p v-if="catalogue.loading" class="status">{{ $t('docs.status.loading') }}</p>
    <p v-else-if="catalogue.error" class="status error">{{ catalogue.error }}</p>
    <p v-else-if="catalogue.source === 'fallback'" class="status">
      {{
        $t('docs.status.fallback', {
          snapshot: catalogue.generatedAt
            ? $t('docs.status.fallbackSnapshot', { date: d(new Date(catalogue.generatedAt), 'short') })
            : '',
        })
      }}
    </p>

    <DocsToc
      :links="
        TILES.map((tile) => ({ href: `#${tile.id}`, label: t(`docs.tiles.entries.${tileEntryKey(tile.id)}.title`) }))
      "
    />

    <DocsTileEntry
      v-for="tile in TILES"
      :id="tile.id"
      :key="tile.id"
      :title="t(`docs.tiles.entries.${tileEntryKey(tile.id)}.title`)"
    >
      <template #thumb>
        <AnimatedBuildingSprite v-if="tile.id === 'forest' && forestLayers()" :layers="forestLayers()!" />
        <LayeredAtlasSprite v-else-if="terrainLookFrames(tile.id)" :frames="terrainLookFrames(tile.id)!" />
        <AtlasSprite v-else-if="thumbFrame(tile)" :frame="thumbFrame(tile)!" />
        <img v-else-if="thumbUrl(tile)" class="thumb-img" :src="thumbUrl(tile)!" alt="" />
      </template>
      <p class="lore">{{ t(`docs.tiles.entries.${tileEntryKey(tile.id)}.lore`) }}</p>
      <DocsAdminNote>
        <p class="generation">
          {{ $t('docs.tiles.generation') }} {{ t(`docs.tiles.entries.${tileEntryKey(tile.id)}.generation`) }}
        </p>
      </DocsAdminNote>
      <p v-if="tile.river" class="buildings">{{ $t('docs.tiles.riverSawmillNote') }}</p>
      <p v-else class="buildings">
        {{ $t('docs.tiles.buildings') }}
        <span v-if="buildingsByTile[tile.id]?.length">{{ buildingsByTile[tile.id]!.join(', ') }}</span>
        <span v-else>{{ $t('docs.tiles.none') }}</span>
      </p>

      <template #pickers>
        <!-- A river's picture depends on its shape (Straight/Bend/Bend60/Spring/
             Confluence — see docs/design/river-generation.md), so instead of one
             static thumbnail this is a small gallery: pick a shape, the thumbnail
             above updates to it. -->
        <DocsPicker
          v-if="tile.river"
          :label="$t('docs.tiles.riverVariants')"
          :options="RIVER_SHAPES.map((shape) => ({ value: shape, label: t(`docs.tiles.riverShapes.${shape}`) }))"
          :model-value="riverShape"
          @update:model-value="
            riverShape = $event;
            riverLook = '';
          "
        />

        <!-- The pack shipped more than one look for most shapes (a plain
             channel vs. one that divides round a gravel bar, or meanders, or
             loops back on itself) — a second picker, only shown for shapes
             that actually have alternates. -->
        <DocsPicker
          v-if="tile.river && riverLooksFor(riverShape).length > 0"
          :label="$t('docs.tiles.riverLookLabel')"
          :options="riverLooksFor(riverShape).map((look) => ({ value: look.id, label: t(look.labelKey) }))"
          :model-value="selectedRiverLookId(riverShape)"
          @update:model-value="riverLook = $event"
        />

        <!-- Same idea for Mountain's landform (Plain/Corrie/Saddleback/Table) —
             the Quarry building's own variant picker sits on one of these. -->
        <DocsPicker
          v-if="tile.mountain"
          :label="$t('docs.tiles.mountainVariants')"
          :options="
            MOUNTAIN_VARIANTS.map((variant) => ({
              value: variant,
              label: t(`docs.tiles.mountainLandforms.${variant}`),
            }))
          "
          :model-value="mountainVariant"
          @update:model-value="mountainVariant = $event"
        />

        <!-- Forest: wood, then look (the trees sway, as on the map). -->
        <DocsPicker
          v-if="tile.id === 'forest'"
          :label="$t('docs.tiles.forestWoodLabel')"
          :options="FOREST_WOODS.map((wood) => ({ value: wood, label: t(`docs.tiles.forestWoods.${wood}`) }))"
          :model-value="forestWood"
          @update:model-value="forestWood = $event"
        />
        <DocsPicker
          v-if="tile.id === 'forest' && forestLooks().length > 1"
          :label="$t('docs.tiles.lookLabel')"
          :options="forestLooks().map((look) => ({ value: String(look.slot), label: t(`docs.tiles.forestLooks.${look.name}`) }))"
          :model-value="String(terrainLookIndex.forest ?? 0)"
          @update:model-value="terrainLookIndex.forest = Number($event)"
        />

        <!-- Grass and coastal water: the looks the generator rolls for them (see `TERRAIN_LOOKS`). -->
        <DocsPicker
          v-if="terrainLooksFor(tile.id).length > 1"
          :label="$t('docs.tiles.lookLabel')"
          :options="
            terrainLooksFor(tile.id).map((look) => ({
              value: String(look.slot),
              label: t(`docs.tiles.looks.${tileEntryKey(tile.id)}.${look.name}`),
            }))
          "
          :model-value="String(selectedTerrainLook(tile.id))"
          @update:model-value="terrainLookIndex[tile.id] = Number($event)"
        />

        <!-- Same idea for Sand's decorated looks (dunes, driftwood, a wreck, ...). -->
        <DocsPicker
          v-if="tile.sand"
          :label="$t('docs.tiles.sandLookLabel')"
          :options="SAND_LOOKS.map((look) => ({ value: look.id, label: t(`docs.tiles.sandLooks.${look.id}`) }))"
          :model-value="sandLook"
          @update:model-value="sandLook = $event"
        />
      </template>
    </DocsTileEntry>
  </DocsPageLayout>
</template>

<style scoped>
/* The tiles list sat 4px looser than the shared entry default. */
.tile-docs {
  --docs-entry-gap: 32px;
}
.status {
  color: var(--muted);
  font-size: 13px;
}
.status.error {
  color: #d97b6c;
}
.thumb-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.tile-docs p.buildings {
  margin-bottom: 0;
}
</style>
