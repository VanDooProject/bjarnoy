<script setup lang="ts">
// Composites a building's `buildings-static` base layer with its top
// layer — either the single static top frame, or (when one exists) a
// `buildings-anim` clip cycling through that layer's moving-part frames —
// as two plain HTML elements. Unlike <AtlasSprite>, which renders one
// flattened `showcase` picture, the two layers here are positioned
// separately within a shared `sourceSize` canvas (via each frame's
// `spriteSourceSize`, the same trim-offset Pixi uses) so the animated top
// layer lines up with the static base underneath it instead of assuming
// every frame fills its own box.
import { computed, onBeforeUnmount, watch } from 'vue';
import { ref, type Ref } from 'vue';
import type { AtlasFrameRect } from '../lib/map/atlas';
import type { BuildingLayers } from '../lib/map/buildingArt';
import { clipFrameIndex, clipTimingOf } from '../lib/map/clipPlayback';
import { animationPreference } from '../lib/perf/animationPreference';

const props = defineProps<{
  layers: BuildingLayers;
  /**
   * Elapsed playback time in ms from a caller-owned clock (`useAnimationClock`, which holds still under reduced
   * motion, Save-Data or an "animations off" setting). Without it the sprite runs its own timer, held by the same
   * rule (`animationPreference.clipsEnabled`).
   */
  elapsedMs?: number;
}>();

const canvasSize = computed(() => props.layers.base?.sourceSize ?? props.layers.top?.sourceSize ?? { w: 1, h: 1 });

function layerStyle(rect: AtlasFrameRect) {
  const { webpUrl, frame, pageSize, spriteSourceSize, sourceSize } = rect;
  const bgWidthPct = (pageSize.w / frame.w) * 100;
  const bgHeightPct = (pageSize.h / frame.h) * 100;
  const posXPct = pageSize.w === frame.w ? 0 : (frame.x / (pageSize.w - frame.w)) * 100;
  const posYPct = pageSize.h === frame.h ? 0 : (frame.y / (pageSize.h - frame.h)) * 100;
  return {
    left: `${(spriteSourceSize.x / sourceSize.w) * 100}%`,
    top: `${(spriteSourceSize.y / sourceSize.h) * 100}%`,
    width: `${(spriteSourceSize.w / sourceSize.w) * 100}%`,
    height: `${(spriteSourceSize.h / sourceSize.h) * 100}%`,
    backgroundImage: `url(${webpUrl})`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${bgWidthPct}% ${bgHeightPct}%`,
    backgroundPosition: `${posXPct}% ${posYPct}%`,
  };
}

const baseStyle = computed(() => (props.layers.base ? layerStyle(props.layers.base) : null));

// The clip's rest image (the building with its moving parts held still) —
// only present for an "overlay" clip (3D_assets PR #92: its frames carry only
// the moving parts, everything else transparent). Static for as long as this
// exact clip plays, drawn *underneath* the frame layer below rather than
// swapped with it — the two together make the whole building, same as the
// old full-frame clips made it in one image. A legacy clip has no `restRect`
// at all, so this stays null and the top layer alone plays, unchanged. A
// level whose only loop is an action loop takes the action clip's rest image.
const restStyle = computed(() => {
  const rest = props.layers.clip?.restRect ?? props.layers.actionClip?.restRect;
  return rest ? layerStyle(rest) : null;
});

// Elapsed playback time per loop, in ms since its clip (re)started — fed to
// `clipFrameIndex` (clipPlayback.ts), which owns the loop/pingpong/pause
// math itself so it isn't duplicated per clip player (see that module and
// `useAnimationClock.ts`, its multi-sprite sibling). The action loop
// (3D_assets README "Two loops") runs on a timer of its own at its own fps.
const elapsed = ref(0);
const actionElapsed = ref(0);
let timers: ReturnType<typeof setInterval>[] = [];

const currentTopFrame = computed<AtlasFrameRect | undefined>(() => {
  const clip = props.layers.clip;
  // An action-only level draws rest + action frame; its static top would double the building.
  if (!clip) return props.layers.actionClip?.restRect ? undefined : props.layers.top;
  if (clip.frameRects.length === 0) return props.layers.top;
  return clip.frameRects[clipFrameIndex(clipTimingOf(clip), props.elapsedMs ?? elapsed.value)];
});

const currentActionFrame = computed<AtlasFrameRect | undefined>(() => {
  const clip = props.layers.actionClip;
  if (!clip?.restRect || clip.frameRects.length === 0) return undefined;
  return clip.frameRects[clipFrameIndex(clipTimingOf(clip), props.elapsedMs ?? actionElapsed.value)];
});

const topStyle = computed(() => (currentTopFrame.value ? layerStyle(currentTopFrame.value) : null));
const actionStyle = computed(() => (currentActionFrame.value ? layerStyle(currentActionFrame.value) : null));

function stopAnimation() {
  for (const timer of timers) clearInterval(timer);
  timers = [];
}

/** Starts a timer adding one frame-length of `clip` to `counter` per tick, unless a caller clock drives playback or there is nothing to play. */
function startTimer(clip: BuildingLayers['clip'], counter: Ref<number>) {
  counter.value = 0;
  if (props.elapsedMs !== undefined || !clip || clip.frameRects.length <= 1 || !animationPreference.clipsEnabled) return;
  const period = 1000 / clip.fps;
  timers.push(
    setInterval(() => {
      counter.value += period;
    }, period),
  );
}

function startAnimation() {
  stopAnimation();
  startTimer(props.layers.clip, elapsed);
  startTimer(props.layers.actionClip, actionElapsed);
}

watch([() => props.layers.clip, () => props.layers.actionClip, () => animationPreference.clipsEnabled], startAnimation, { immediate: true });
onBeforeUnmount(stopAnimation);
</script>

<template>
  <div class="animated-building" role="img" :style="{ aspectRatio: `${canvasSize.w} / ${canvasSize.h}` }">
    <div v-if="baseStyle" class="layer" :style="baseStyle" />
    <div v-if="restStyle" class="layer" :style="restStyle" />
    <div v-if="topStyle" class="layer" :style="topStyle" />
    <div v-if="actionStyle" class="layer" :style="actionStyle" />
  </div>
</template>

<style scoped>
.animated-building {
  position: relative;
  width: 100%;
  max-width: 100%;
}
.layer {
  position: absolute;
}
</style>
