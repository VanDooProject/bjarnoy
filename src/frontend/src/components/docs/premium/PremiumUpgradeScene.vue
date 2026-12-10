<script setup lang="ts">
// Quick upgrade on the map, as a loop (lib/docs/premiumScenes.ts): Shift is pressed and every building marker that can be upgraded
// now turns into the gold arrow, the others into a clock (the game's own BuildingHudDial plays the switch); a click on the
// Lumberjack orders its next level and its dial counts down. Under reduced HUD motion it stands still with Shift held.
import { computed } from 'vue';
import PremiumScene, { type SceneDialView } from './PremiumScene.vue';
import { useSceneLoop } from '../../../composables/useSceneLoop';
import { useBuildingCatalogueStore } from '../../../stores/buildingCatalogue';
import { formatCountdownShort } from '../../../lib/hud/countdown';
import { UPGRADE_SCENE_BUILDINGS, UPGRADE_SCENE_STILL, UPGRADE_SCENE_TARGET, upgradeSceneDials, upgradeSceneSteps } from '../../../lib/docs/premiumScenes';

const catalogue = useBuildingCatalogueStore();
const { step } = useSceneLoop(upgradeSceneSteps(), UPGRADE_SCENE_STILL);

/** The time the Lumberjack's next level takes, from the building catalogue. */
const buildSeconds = computed(() => catalogue.byType[UPGRADE_SCENE_TARGET.type]?.find((d) => d.level === UPGRADE_SCENE_TARGET.level + 1)?.buildSeconds ?? 0);

const dials = computed<SceneDialView[]>(() =>
  upgradeSceneDials(step.value).map((d) => ({
    key: `${d.coord.q},${d.coord.r}`,
    coord: d.coord,
    ring: d.ring,
    label: d.upgrading ? formatCountdownShort(buildSeconds.value) : d.glyph ? '' : String(d.level),
    time: d.upgrading,
    progress: d.upgrading ? 0 : undefined,
    glyph: d.glyph,
    level: d.level,
  })),
);
</script>

<template>
  <PremiumScene :buildings="UPGRADE_SCENE_BUILDINGS" :step="step" :keys="['shift']" :dials="dials" data-testid="premium-upgrade-scene" />
</template>
