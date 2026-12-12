<script setup lang="ts">
// A standalone, animated giant composite for the Wasted Lands docs page's
// giant cards (WastedLandsView.vue): the same 7 ground-plate-base + 7
// top-part draw WastedIsland.vue's giant placements use (see that module's
// doc comment for why a giant is 14 separate per-hex sprites rather than one
// pre-composited `showcase` frame), rendered on its own rather than as part
// of an island, with any `buildings-anim` clip a top part has playing
// instead of sitting on its static frame. WastedLandsView.vue's own
// `giantFamilyHasClip` gate decides whether a family gets this treatment at
// all (today just the wasted volcano; the wasted Utgard ruin has no clips
// and stays a plain `<AtlasSprite>`).
import { computed } from 'vue';
import { isoGridPosition } from '../../lib/hex/geometry';
import { atlasBackgroundStyle, type AtlasBackgroundStyle } from '../../lib/map/atlas';
import { giantCoverage, type GiantPart } from '../../lib/map/giantTiles';
import type { TileOrientation } from '../../lib/map/types';
import {
  resolveIslandFrame,
  resolveIslandClip,
  tileSpriteBox,
  giantTopPartBox,
  giantClipBoxes,
  TOP_FACE_Y,
  type SpriteGeom,
} from '../../lib/docs/wastedIsland';
import { clipFrameIndex, clipTimingOf } from '../../lib/map/clipPlayback';
import { useAnimationClock } from '../../composables/useAnimationClock';
import { useContainFit } from '../../composables/useContainFit';
import { boundsOfBoxes } from '../../lib/docs/containBounds';

const props = defineProps<{
  /** The top-part family (e.g. `giantvolcano_wasted`) — whichever state (living/wasted) the card is showing. */
  family: string;
  /** The atlas category the top part's static frame lives in (`buildings-static`/`terrain`), for the fallback when a part has no clip. */
  topCategory: string;
  /** The `showcase` ground-plate family under all 7 hexes (`grasstile`/`wasteland`). */
  plateFamily: string;
  orientation: TileOrientation;
}>();

const TILE_W = 400;
const TOP_FACE_H = 184;
const ANCHOR = { q: 0, r: 0 };

interface PartLayout {
  part: GiantPart;
  depth: number;
  x: number;
  plate: { box: SpriteGeom; style: AtlasBackgroundStyle } | null;
  top: { box: SpriteGeom; style: AtlasBackgroundStyle } | null;
  /**
   * This part's `buildings-anim` clip, when one exists — resolved once per
   * family/orientation, not per animation tick. Every frame and the rest
   * image carry their own box: each is trimmed on its own, so none of them
   * can borrow `top`'s (see `giantClipBoxes`).
   */
  clip: {
    timing: ReturnType<typeof clipTimingOf>;
    frames: { box: SpriteGeom; style: AtlasBackgroundStyle }[];
    /** The clip's rest image (see `AtlasClip.overlay`'s own doc comment), drawn under the clip's current (parts-only) frame rather than in place of it. `null` for a legacy (non-overlay) clip. */
    rest: { box: SpriteGeom; style: AtlasBackgroundStyle } | null;
  } | null;
}

// Precomputed off `family`/`plateFamily`/`orientation` (which camera pill is
// selected) — not off the animation clock. Mirrors WastedIsland.vue's own
// `resolved`/`clipLookups` split: every clip frame's box and style is
// resolved here once, and the per-tick step only picks the current one.
const layout = computed<PartLayout[]>(() => {
  const out: PartLayout[] = [];
  for (const { coord, part } of giantCoverage(ANCHOR)) {
    const g = isoGridPosition(coord, TILE_W, TOP_FACE_H);
    const origin = { x: g.x, y: g.y - TOP_FACE_Y };

    const plateRect = resolveIslandFrame(`${props.plateFamily}_${props.orientation}`, 'showcase');
    const plate = plateRect
      ? {
          box: tileSpriteBox(origin, plateRect),
          style: atlasBackgroundStyle(plateRect),
        }
      : null;

    const topName = `${props.family}_${props.orientation}_level000_part${part}`;
    const topRect = resolveIslandFrame(topName, props.topCategory);
    const top = topRect
      ? {
          box: giantTopPartBox(origin, topRect),
          style: atlasBackgroundStyle(topRect),
        }
      : null;

    const resolvedClip = resolveIslandClip(topName);
    let clip: PartLayout['clip'] = null;
    if (resolvedClip && resolvedClip.frameRects.length > 0) {
      const boxes = giantClipBoxes(origin, resolvedClip);
      clip = {
        timing: clipTimingOf(resolvedClip),
        frames: resolvedClip.frameRects.map((rect, i) => ({ box: boxes.frames[i]!, style: atlasBackgroundStyle(rect) })),
        rest:
          resolvedClip.restRect && boxes.rest
            ? { box: boxes.rest, style: atlasBackgroundStyle(resolvedClip.restRect) }
            : null,
      };
    }

    out.push({
      part,
      depth: g.y,
      x: g.x,
      plate,
      top,
      clip,
    });
  }
  // Same painter's-algorithm order as buildIsland: depth, then x, then a
  // hex's own plate before its own top part.
  return out.sort((a, b) => a.depth - b.depth || a.x - b.x);
});

// --- Per-tick clip playback ----------------------------------------------

const now = useAnimationClock();

const topSprites = computed<Map<GiantPart, { box: SpriteGeom; style: AtlasBackgroundStyle }>>(() => {
  const map = new Map<GiantPart, { box: SpriteGeom; style: AtlasBackgroundStyle }>();
  const elapsed = now.value;
  for (const entry of layout.value) {
    if (!entry.clip) continue;
    map.set(entry.part, entry.clip.frames[clipFrameIndex(entry.clip.timing, elapsed)]!);
  }
  return map;
});

function topSpriteFor(entry: PartLayout): { box: SpriteGeom; style: AtlasBackgroundStyle } | null {
  return topSprites.value.get(entry.part) ?? entry.top;
}

// --- Bounds + contain-fit scale (shared with PeakPiece.vue) ----------------
// Contain-fit (not just width, like WastedIsland's own scale): this sits in
// a fixed-height card box rather than a full-width page section, so both
// dimensions can constrain it depending on the giant's own aspect ratio.

const bounds = computed(() =>
  boundsOfBoxes(
    layout.value.flatMap((entry) => {
      const clipBoxes = entry.clip ? [...entry.clip.frames.map((f) => f.box), entry.clip.rest?.box] : [];
      return [entry.plate?.box, entry.top?.box, ...clipBoxes].filter((box): box is SpriteGeom => !!box);
    }),
    { width: TILE_W, height: TOP_FACE_H },
  ),
);
const { worldStyle, positionStyle } = useContainFit(bounds);
</script>

<template>
  <div ref="containRoot" class="animated-giant" role="img">
    <div
      class="world"
      :style="worldStyle"
    >
      <template v-for="entry in layout" :key="entry.part">
        <div
          v-if="entry.plate"
          class="giant-sprite"
          :style="{ ...entry.plate.style, ...positionStyle(entry.plate.box) }"
        />
        <div
          v-if="entry.clip?.rest"
          class="giant-sprite"
          :style="{ ...entry.clip.rest.style, ...positionStyle(entry.clip.rest.box) }"
        />
        <div
          v-if="topSpriteFor(entry)"
          class="giant-sprite"
          :style="{ ...topSpriteFor(entry)!.style, ...positionStyle(topSpriteFor(entry)!.box) }"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
.animated-giant {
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
.giant-sprite {
  position: absolute;
}
</style>
