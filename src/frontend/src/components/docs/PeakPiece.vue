<script setup lang="ts">
// One peak mountain piece (a multi-hex tile of one to nineteen fields) drawn as the map draws it: every covered hex's own ground,
// then the piece's parts on top, contain-fitted into the box it sits in (static, no clips). While the art is not in the atlas yet it
// shows a dashed placeholder with the piece's size instead.
import { computed } from 'vue';
import { useContainFit } from '../../composables/useContainFit';
import { atlasBackgroundStyle } from '../../lib/map/atlas';
import type { TileOrientation } from '../../lib/map/types';
import { peakPieceLayout, peakPieceParts } from '../../lib/docs/peak/peakArt';
import { PEAK_CATALOGUE } from '../../lib/docs/peak/peakDocs';

const props = defineProps<{ name: string; orientation: TileOrientation }>();

const parts = computed(() => peakPieceParts(props.name, props.orientation));
const layout = computed(() => (parts.value ? peakPieceLayout(parts.value) : undefined));
const hexes = computed(() => PEAK_CATALOGUE.pieces[props.name]?.hexes ?? 1);

const bounds = computed(() => layout.value?.bounds ?? { minX: 0, minY: 0, width: 0, height: 0 });
const { worldStyle, positionStyle } = useContainFit(bounds);
</script>

<template>
  <div v-if="layout" ref="containRoot" class="peak-piece" role="img">
    <div class="world" :style="worldStyle">
      <div
        v-for="(sprite, i) in layout.sprites"
        :key="i"
        class="sprite"
        :style="{ ...atlasBackgroundStyle(sprite.rect), ...positionStyle(sprite.box) }"
      />
    </div>
  </div>
  <div v-else class="peak-piece pending" data-testid="peak-art-pending" role="img">
    <span class="pending-text">{{ $t('docs.peakMountains.artPending') }}</span>
    <span class="pending-count">{{ $t('docs.peakMountains.hexCount', hexes) }}</span>
  </div>
</template>

<style scoped>
.peak-piece {
  position: relative;
  width: 100%;
  height: 100%;
}
.world {
  position: absolute;
  top: 50%;
  left: 50%;
  transform-origin: center;
}
.sprite {
  position: absolute;
}
.pending {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  border: 1px dashed var(--panel-border);
  border-radius: 8px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
  padding: 8px;
}
.pending-count {
  font-weight: 700;
}
</style>
