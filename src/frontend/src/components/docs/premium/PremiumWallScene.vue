<script setup lang="ts">
// Wall painting on the map, as a loop (lib/docs/premiumScenes.ts): with the Palisade in hand, Ctrl is pressed and the drag lays a
// wall along the coast and, after one wide bend, past a Lumberjack, one Palisade ghost per hex (green where it can go, red on the
// Lumberjack's hex); on letting go the game's own confirm card (WallPaintConfirm) asks for the order, with the green hexes' cost
// from the building catalogue. Under reduced HUD motion it stands still with the card up.
import { computed } from 'vue';
import PremiumScene from './PremiumScene.vue';
import WallPaintConfirm, { type WallPaintRequest } from '../../hud/WallPaintConfirm.vue';
import { useSceneLoop } from '../../../composables/useSceneLoop';
import { lowestOnScreen, type MapAnchorRenderer } from '../../../composables/useMapAnchor';
import { useBuildingCatalogueStore } from '../../../stores/buildingCatalogue';
import { RING_RESOURCE_KEYS, type RingCost } from '../../../lib/map/ringAvailability';
import { WALL_SCENE_BUILDINGS, WALL_SCENE_CENTER, wallSceneSteps, wallSceneStill } from '../../../lib/docs/premiumScenes';

const catalogue = useBuildingCatalogueStore();
const { step } = useSceneLoop(wallSceneSteps(), wallSceneStill());

/** The green hexes' cost added up: a level 1 Palisade each. */
const cost = computed<RingCost>(() => {
  const one = catalogue.byType.palisade?.find((d) => d.level === 1)?.cost;
  const count = step.value.ghosts.filter((g) => g.fits).length;
  const sum: RingCost = {};
  for (const k of RING_RESOURCE_KEYS) if (one?.[k]) sum[k] = one[k] * count;
  return sum;
});

function request(renderer: MapAnchorRenderer | null | undefined): WallPaintRequest | null {
  if (!step.value.confirm) return null;
  const coord = lowestOnScreen(
    step.value.ghosts.map((g) => g.coord),
    renderer,
  );
  if (!coord) return null;
  return { coord, count: step.value.ghosts.filter((g) => g.fits).length, cost: cost.value };
}
</script>

<template>
  <PremiumScene :buildings="WALL_SCENE_BUILDINGS" :step="step" :keys="['ctrl']" :center="WALL_SCENE_CENTER" tall data-testid="premium-wall-scene">
    <template #overlay="{ renderer }">
      <WallPaintConfirm :renderer="renderer" :request="request(renderer)" />
    </template>
  </PremiumScene>
</template>
