<script setup lang="ts">
// Quick build on the map, as a loop (lib/docs/premiumScenes.ts). `again`: Ctrl is pressed and the Farm, the last building built,
// follows the mouse as the renderer's own ghost, green on free ground and red on the mountain; a click orders it. `mode`: the build
// mode is on (its chip, QuickModeChip, shows) and every tap orders a Farm. Each order shows the dial a new build gets, counting
// down from the Farm's build time. Under reduced HUD motion it stands still on the scene's most telling step.
import { computed } from 'vue';
import PremiumScene, { type SceneDialView } from './PremiumScene.vue';
import QuickModeChip from '../../hud/QuickModeChip.vue';
import { useSceneLoop } from '../../../composables/useSceneLoop';
import { useBuildingCatalogueStore } from '../../../stores/buildingCatalogue';
import { buildingName } from '../../../i18n/catalogueNames';
import { formatCountdownShort } from '../../../lib/hud/countdown';
import {
  BUILD_MODE_SCENE_STILL,
  BUILD_SCENE_BUILDINGS,
  BUILD_SCENE_TYPE,
  QUICK_BUILD_SCENE_STILL,
  buildModeSceneSteps,
  quickBuildSceneSteps,
} from '../../../lib/docs/premiumScenes';

const props = defineProps<{ mode: 'again' | 'mode' }>();

const catalogue = useBuildingCatalogueStore();
const { step } = props.mode === 'again' ? useSceneLoop(quickBuildSceneSteps(), QUICK_BUILD_SCENE_STILL) : useSceneLoop(buildModeSceneSteps(), BUILD_MODE_SCENE_STILL);

/** The Farm's build time, from the building catalogue. */
const buildSeconds = computed(() => catalogue.byType[BUILD_SCENE_TYPE]?.find((d) => d.level === 1)?.buildSeconds ?? 0);

const dials = computed<SceneDialView[]>(() =>
  step.value.orders.map((coord) => ({
    key: `${coord.q},${coord.r}`,
    coord,
    ring: 'upgrading',
    label: formatCountdownShort(buildSeconds.value),
    time: true,
    progress: 0,
  })),
);
</script>

<template>
  <PremiumScene :buildings="BUILD_SCENE_BUILDINGS" :step="step" :keys="mode === 'again' ? ['ctrl'] : []" :dials="dials" :data-testid="`premium-build-scene-${mode}`">
    <template v-if="mode === 'mode'" #overlay>
      <div class="chip"><QuickModeChip mode="build" :building="buildingName(BUILD_SCENE_TYPE)" /></div>
    </template>
  </PremiumScene>
</template>

<style scoped>
/* The chip sits at the top of the screen in the game (under the top bar on desktop, above the quest strip on a phone); in the small
   scene it goes to the top edge of the map, so it does not cover the fields being tapped. */
.chip :deep(.quick-chip) {
  top: 8px;
  bottom: auto;
}
</style>
