<script setup lang="ts">
// The animated "next click here" pointer (design handoff "2a"): a gold
// arrow bobbing over the map, with an uppercase label chip. Fixed to a hex
// via useMapAnchor so it tracks the camera as it pans/zooms.
//
// chat1: "the arrow needs to move up/down (in dir of itself) and not
// sideways (so 90° of what I want)" — the mockup faked this per fixed angle
// with a hand-picked translate vector (bob30/bob38/bob52, one keyframe per
// angle) because its *outer* wrapper carried the bob translate while only
// an inner <g> rotated the arrow shape. Nesting the bob translate *inside*
// the rotated frame instead means a single plain-vertical keyframe reads as
// "along the shaft's own axis" at any angle — no per-angle keyframe needed.
// The label chip is deliberately kept outside that rotated/bobbing frame
// (upright, positioned to the side) so it stays legible instead of tilting
// and drifting with the arrow. Its actual on-screen spot is no longer pure
// CSS, though: a requestAnimationFrame loop below measures the arrow's real
// box and the viewport/HUD-bar safe area every frame and calls
// guidanceChipPlacement.ts's `placeChip` to keep the chip fully on screen —
// see that module's own header for the phone-width bugs the CSS-only
// version had. The CSS below is only the pre-measurement fallback (first
// paint, before the first rAF tick lands) and the last resort if JS never
// gets a non-zero chip size (e.g. display:none somewhere upstream).
// Two anchor modes: a hex (`coord`+`renderer`, following the camera via
// useMapAnchor — frames 1/1b/2/4) or a fixed screen point (`screen`, the
// ring menu's own bubble spot for frame 3's "this one fits {terrain}" —
// static while the ring is open, since opening it locks camera drag).
//
// landing-page-defects.md L2: `--anchor-x/-y` (written by useMapAnchor, or
// by the `screen` watchEffect below) is the TARGET's screen point, and
// `.anchor` centres its own box there — which centres the SVG's *bounding
// box*, not the arrowhead's tip, on the target. `arrowTipOffset` computes,
// from the angle alone, the shift that puts the tip back on the target
// (minus a small standoff) instead of hardcoding a translate per angle —
// see that module's own doc comment for the full derivation. This applies
// to BOTH anchor modes identically: the centre-vs-tip mismatch is a
// property of the arrow's own geometry, not of what supplies the anchor
// point, so the hex-anchored and screen-anchored cases need the same fix.
import { computed, onUnmounted, ref, watch, watchEffect } from 'vue';
import type { AxialCoord } from '../../lib/hex/coords';
import { useMapAnchor, type MapAnchorRenderer } from '../../composables/useMapAnchor';
import { introMounted } from '../../intro/introSignal';
import { useMediaQuery } from '../../composables/useMediaQuery';
import { HUD_COMPACT_QUERY } from '../../lib/breakpoints';
import { ARROW_TIP_GAP_PX, arrowTipOffset, HEX_TARGET_RADIUS_PX } from '../../lib/map/guidanceArrowGeometry';
import { placeChip, type ChipSide } from '../../lib/map/guidanceChipPlacement';
import {
  isSettlementBubbleShown,
  SETTLEMENT_BUBBLE_ROW_PX,
} from '../../composables/hudSettlementBubbleState';

const props = withDefaults(
  defineProps<{
    coord?: AxialCoord;
    renderer?: MapAnchorRenderer | null;
    screen?: { x: number; y: number };
    label: string;
    /** Degrees; the mockup's arrow points down-and-toward the hex at roughly this range across its frames. */
    angle?: number;
    /**
     * Radius, in screen px, of the thing being pointed at, so the tip stops
     * clear of its edge rather than inside it. Defaults to a point target,
     * which is what the hex-anchored screens want (a hex has no fixed screen
     * size — it changes with zoom). The ring-menu bubble mode passes its own
     * real radius; see `guidanceArrowGeometry`'s `ARROW_TIP_GAP_PX` for why
     * one flat value for both was wrong.
     */
    targetRadius?: number;
    /** Gap, in px, between the tip and the target's edge; the hex default unless a ring bubble sets its own. */
    tipGap?: number;
    /** Arrow size factor (1 = full size); a cramped ring point at its bubble with a smaller arrow. */
    scale?: number;
    /** Which side of the arrow the label chip sits on. */
    chipSide?: 'left' | 'right';
    /**
     * CSS selector of the blocks (the landing hero, the landfall banner) the chip must stay below
     * on phones, where they span the width: the chip's `above` slot is otherwise only kept clear
     * of the HUD. Every visible match counts.
     */
    clearBelowSelector?: string;
    /**
     * Screen discs the chip must never cover: the ring menu's bubbles (RingMenu's `bubbles` emit, the
     * same circles the arrow keeps clear of), so the label does not hide what it points at or its neighbours.
     */
    avoid?: readonly { x: number; y: number; r: number }[];
    /**
     * Bumped each time the player taps the checklist's current step: every change plays one "poke" (the arrow thrusts
     * at its target a few times) so the eye finds where to tap.
     */
    nudge?: number;
  }>(),
  { angle: 38, targetRadius: HEX_TARGET_RADIUS_PX, tipGap: ARROW_TIP_GAP_PX, scale: 1, chipSide: 'left', avoid: () => [] },
);

const anchorEl = ref<HTMLElement | null>(null);

// Restarting a CSS animation needs the class off for one frame: a tap during a running poke starts it over.
const poking = ref(false);
let pokeFrame = 0;
watch(
  () => props.nudge,
  () => {
    poking.value = false;
    cancelAnimationFrame(pokeFrame);
    pokeFrame = requestAnimationFrame(() => {
      poking.value = true;
    });
  },
);
onUnmounted(() => cancelAnimationFrame(pokeFrame));

useMapAnchor(
  anchorEl,
  () => (props.coord ? props.renderer : null),
  () => props.coord ?? null,
);
watchEffect(() => {
  const screen = props.screen;
  const el = anchorEl.value;
  if (!screen || !el) return;
  el.style.setProperty('--anchor-x', `${screen.x}px`);
  el.style.setProperty('--anchor-y', `${screen.y}px`);
});

// `angle` is a static prop per pointer target (it changes only when the
// guidance step changes, not every frame the way the anchor position does),
// so a plain computed — recalculated on prop change, not per animation
// frame — is the right cost here.
const tipOffset = computed(() => arrowTipOffset(props.angle, props.targetRadius, props.tipGap, props.scale));

// Keeps the label chip fully on screen, clear of the HUD bar, instead of the
// old CSS-only placement (side of the arrow on desktop, centred above it on
// mobile) which had no idea where the viewport edges or the HUD bar actually
// were — see guidanceChipPlacement.ts's header for the two phone-width bugs
// that CSS-only approach produced. `.rotate`'s box (not `.bob`'s, which bobs
// every frame) is used as the arrow's box: `.bob` sits inside `.rotate` and
// its animation would otherwise make the chip jitter with the bob.
const chipEl = ref<HTMLElement | null>(null);
const rotateEl = ref<HTMLElement | null>(null);
const shiftEl = ref<HTMLElement | null>(null);
// `chipSide` is desktop-only; below 768px "above" reads better regardless of
// the prop, matching the old media query's intent (see the CSS comment).
const isMobile = useMediaQuery('(max-width: 768px)');
// A short landscape phone (844x390) is wider than 768px but its founding hero
// is still a block the chip has to clear (LandingView's `(max-height: 500px)`
// left column sits right where the plot's chip lands), so the clearance below
// follows the whole phone HUD breakpoint, not just the narrow-width one.
const isCompactHud = useMediaQuery(HUD_COMPACT_QUERY);

function insetPx(styles: CSSStyleDeclaration, name: string): number {
  const value = parseFloat(styles.getPropertyValue(name));
  return Number.isFinite(value) ? value : 0;
}

let lastLeft: string | null = null;
let lastTop: string | null = null;

let frame = requestAnimationFrame(tick);
function tick() {
  frame = requestAnimationFrame(tick);
  // The landing intro covers the whole page while it is mounted: nothing to place, and the measuring below forces a
  // style and layout pass every frame, in the frames the intro needs.
  if (introMounted.value) return;
  const chip = chipEl.value;
  const rotate = rotateEl.value;
  const shift = shiftEl.value;
  const anchor = anchorEl.value;
  if (!chip || !rotate || !shift || !anchor) return;
  const width = chip.offsetWidth;
  const height = chip.offsetHeight;
  // Zero-sized — not actually laid out yet (async canvas mount, or jsdom in
  // unit tests, which never runs layout at all). Leave the CSS fallback in
  // place rather than placing a phantom zero-size box.
  if (width === 0 || height === 0) return;

  const arrowRect = rotate.getBoundingClientRect();
  const anchorStyles = getComputedStyle(anchor);
  // On phones the settlement bubble sits in a row just below the bar —
  // keep the chip clear of it too.
  const overlayRows = isMobile.value && isSettlementBubbleShown.value ? SETTLEMENT_BUBBLE_ROW_PX : 0;
  let clearBelow = 0;
  if (isCompactHud.value && props.clearBelowSelector) {
    // Every match counts (the founding hero, then the landfall banner that
    // replaces it at the top once a plot is claimed), not just the first.
    for (const block of document.querySelectorAll(props.clearBelowSelector)) {
      const rect = block.getBoundingClientRect();
      if (rect.height > 0) clearBelow = Math.max(clearBelow, rect.bottom + 6);
    }
  }
  const safe = {
    // The landscape rail's width (0 elsewhere) — the chip stays right of it.
    left: insetPx(anchorStyles, '--hud-inset-left') + 8,
    top: Math.max(insetPx(anchorStyles, '--hud-inset-top') + 8 + overlayRows, clearBelow),
    right: window.innerWidth - 8,
    bottom: window.innerHeight - insetPx(anchorStyles, '--hud-inset-bottom') - 8,
  };
  const prefer: ChipSide = isMobile.value ? 'above' : props.chipSide;
  const placement = placeChip(
    { left: arrowRect.left, top: arrowRect.top, right: arrowRect.right, bottom: arrowRect.bottom },
    { width, height },
    safe,
    prefer,
    undefined,
    props.avoid,
  );

  // `.chip` is `position: absolute` inside `.shift`, which carries a
  // `translate()` — any transform makes an element the containing block for
  // its absolutely-positioned descendants, so `.shift`'s own (transformed)
  // box, not `.anchor`'s, is what the chip's `left`/`top` are relative to.
  const shiftRect = shift.getBoundingClientRect();
  const left = `${placement.x - shiftRect.left}px`;
  const top = `${placement.y - shiftRect.top}px`;
  if (lastLeft === null) {
    // First measured placement: drop the CSS fallback's anchoring for good.
    chip.style.right = 'auto';
    chip.style.bottom = 'auto';
    chip.style.transform = 'none';
  }
  if (left !== lastLeft) {
    chip.style.left = left;
    lastLeft = left;
  }
  if (top !== lastTop) {
    chip.style.top = top;
    lastTop = top;
  }
}
onUnmounted(() => cancelAnimationFrame(frame));
</script>

<template>
  <div
    ref="anchorEl"
    class="anchor"
    data-testid="guidance-pointer"
    :style="{ '--rotate': `${angle}deg`, '--scale': scale, '--tip-dx': `${tipOffset.x}px`, '--tip-dy': `${tipOffset.y}px` }"
  >
    <!-- `.shift` carries the tip-offset translate for BOTH the arrow and the
         chip, so the chip stays visually attached to the (now correctly
         placed) arrow instead of staying pinned to the old, unshifted
         anchor point — see guidanceArrowGeometry.ts. `.rotate` keeps only
         the rotation, so the bob keyframe nested inside it still reads as
         "along the shaft" (see the header comment above). -->
    <div ref="shiftEl" class="shift">
      <div ref="rotateEl" class="rotate">
        <div class="bob">
          <!-- `.poke` nests inside `.bob` (and so inside `.rotate`) for the same reason the bob does: its
               plain-vertical keyframes then run along the shaft at any angle, and the two motions add up. -->
          <div class="poke" :class="{ poking }" data-testid="guidance-poke" @animationend="poking = false">
            <svg width="110" height="110" viewBox="0 0 150 150" class="arrow-svg">
              <rect x="60" y="14" width="30" height="66" rx="9" fill="#ffc55c" stroke="#20160a" stroke-width="4" />
              <polygon points="75,136 32,72 118,72" fill="#ffc55c" stroke="#20160a" stroke-width="4" />
            </svg>
          </div>
        </div>
      </div>
      <div ref="chipEl" class="chip" :class="chipSide">{{ label }}</div>
    </div>
  </div>
</template>

<style scoped>
@keyframes pointer-bob {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-14px);
  }
}
.anchor {
  position: absolute;
  left: var(--anchor-x, 50%);
  top: var(--anchor-y, 50%);
  transform: translate(-50%, -50%);
  /* Above RingMenu's own backdrop/bubbles (z-index 30) for the ring-bubble
     anchor mode — the two modes never coexist, so a single z-index works
     for both. */
  z-index: 36;
  pointer-events: none;
}
/* `.shift` (outer) translates in plain screen space; `.rotate` (its child)
   then rotates about the ALREADY-SHIFTED centre. So the net effect on the
   tip is: start at the anchor, move by (--tip-dx, --tip-dy), then rotate
   about that moved point by --rotate — matching arrowTipOffset's own
   derivation (`anchor + offset`, then `+ rotatedTipVector(angle)`). Putting
   the translate on the OUTER element and the rotation on the INNER one is
   what makes this a screen-space shift rather than a shift along the arrow's
   pre-rotation local axis — swapping which element gets which transform
   would rotate the offset itself and send the tip off at the wrong angle. */
.shift {
  transform: translate(var(--tip-dx, 0px), var(--tip-dy, 0px));
}
.rotate {
  transform: rotate(var(--rotate)) scale(var(--scale, 1));
}
.bob {
  animation: pointer-bob 1.15s ease-in-out infinite;
}
html[data-hud-motion='reduced'] .bob {
  animation: none;
}
/* The tip points down the local +Y axis: pull back, then thrust past the rest spot toward the target, three times,
   with a scale pulse on each thrust. */
@keyframes pointer-poke {
  0%,
  100% {
    transform: translateY(0) scale(1);
  }
  12%,
  42%,
  72% {
    transform: translateY(-22px) scale(1.08);
  }
  27%,
  57%,
  87% {
    transform: translateY(10px) scale(1.18);
  }
}
.poke {
  transform-origin: 50% 90%;
}
.poke.poking {
  animation: pointer-poke 1.2s ease-in-out;
}
html[data-hud-motion='reduced'] .poke.poking {
  animation: none;
}
.arrow-svg {
  display: block;
  filter: drop-shadow(0 10px 20px rgba(0, 0, 0, 0.6));
}
.chip {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  padding: 9px 14px;
  border-radius: 999px;
  background: var(--gold);
  color: #20160a;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  white-space: nowrap;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.5);
}
.chip.left {
  right: calc(100% + 14px);
}
.chip.right {
  left: calc(100% + 14px);
}

/* Mobile-readiness audit (finding d) — history, not current behaviour: the
   chip sat to the LEFT of the arrow with nowrap uppercase text ("NOW BUILD
   HERE" / "THIS ONE FITS GRASSLAND"), which on a narrow screen ran clean off
   the left edge, and centring it above the arrow (the original fix here)
   still ran off-screen at other phone sizes (a wide-but-short landscape
   viewport put "above" under the HUD bar). The rAF loop in the script block
   now places the chip for real every frame; what's left below is only the
   pre-measurement fallback (first paint) and the smaller/tighter type this
   media query already gave the chip on narrow screens, which is still worth
   keeping regardless of which side JS ends up choosing. The arrow's own
   rendered size (110px, via `width`/`height` on `.arrow-svg`) is left
   untouched here: `arrowTipOffset` (guidanceArrowGeometry.ts) derives its
   shift from `ARROW_RENDERED_SIZE`, so shrinking the rendered box without
   re-deriving that offset would land the tip off-target — correctness of
   the tip position matters more than the arrow's on-screen size. */
@media (max-width: 768px) {
  .chip.left,
  .chip.right {
    top: auto;
    bottom: calc(100% + 4px);
    left: 50%;
    right: auto;
    transform: translateX(-50%);
    font-size: 11px;
    letter-spacing: 0.06em;
    padding: 6px 10px;
  }
}
</style>
