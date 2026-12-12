<script setup lang="ts">
// The world map (the real WorldMapCanvas, on the same standalone world the showcase page uses) with the wildlife camp paws
// on or off. The map is framed on the village island and cannot be moved: it is an illustration.
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../../../i18n/schema';
import WorldMapCanvas from '../../map/WorldMapCanvas.vue';
import { useBuildingCatalogueStore } from '../../../stores/buildingCatalogue';
import { showcaseWorldFrame } from '../../../lib/showcase/showcaseVillage';
import { buildShowcase, DEFAULT_SEED, PLAYER_ID } from '../../../lib/showcase/showcaseWorld';

const props = defineProps<{ campMarkers: boolean }>();

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const showcase = ref<ReturnType<typeof buildShowcase> | null>(null);
const frame = computed(() => (showcase.value ? showcaseWorldFrame(showcase.value.model, showcase.value.center) : null));
const canvas = ref<InstanceType<typeof WorldMapCanvas> | null>(null);

// The renderer is told once at mount, like MapView does for the player's own flag; nothing reads the auth store.
watch(
  [() => canvas.value?.renderer, () => props.campMarkers],
  ([renderer, show]) => renderer?.setShowCampMarkers(show),
  { immediate: true },
);

onMounted(async () => {
  await useBuildingCatalogueStore().load();
  showcase.value = buildShowcase(DEFAULT_SEED);
});
</script>

<template>
  <div class="world-map" data-testid="premium-world-map" :data-camp-markers="campMarkers">
    <WorldMapCanvas
      v-if="showcase && frame"
      ref="canvas"
      :world-model="showcase.model"
      :player-id="PLAYER_ID"
      :preview-center="frame.center"
      :preview-radius="frame.radius"
      confine-camera
    />
    <p v-else class="loading">{{ t('docs.premium.camps.loading') }}</p>
  </div>
</template>

<style scoped>
.world-map {
  position: relative;
  width: 100%;
  height: 260px;
  overflow: hidden;
}
.loading {
  margin: 0;
  padding: 12px;
  font-size: 12px;
  color: var(--muted);
}
</style>
