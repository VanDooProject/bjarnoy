<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { introFogCanvas } from '../fogTexture';
import { SMOKE_FPS, drawSmoke, smokeCanvasSize, translationOf, type PuffStops, type SmokeBox, type SmokeMotion } from '../smokeCanvas';

/**
 * Smoke for an intro scene: the fog texture rising through a column of swaying puffs, drawn into one small canvas
 * (see smokeCanvas.ts) instead of animated SVG masks. The motion comes from CSS animations on empty driver groups,
 * read back each frame, so the host's pause, hold and seek move the smoke like every other intro animation.
 * Each style object sets the driver's animation: `--p` duration, `--o` delay, `--a` sway / `--lx` lean distance,
 * `--ease` the sway's easing. Two textures over each other are two of these.
 */
export interface IntroSmokePuff {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  style: Record<string, string>;
}
export interface IntroSmokeTexture {
  color: string;
  opacity: number;
  offset: [number, number];
  rise: Record<string, string>;
  lean?: Record<string, string>;
}

const props = defineProps<{
  box: SmokeBox;
  columns: { opacity: number; puffs: IntroSmokePuff[] }[];
  texture: IntroSmokeTexture;
  stops: PuffStops;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const sway = ref<SVGGElement[]>([]);
const rise = ref<SVGGElement | null>(null);
const lean = ref<SVGGElement | null>(null);

let frame = 0;
let last = '';
let ctx: CanvasRenderingContext2D | null = null;
let pattern: CanvasPattern | null = null;

function screenPxPerUnit(): number {
  const svg = canvas.value?.closest('svg');
  if (!svg) return 0;
  const r = svg.getBoundingClientRect();
  // the scenes are 1600 x 1600, scaled to cover (preserveAspectRatio slice)
  return (Math.max(r.width, r.height) / 1600) * (window.devicePixelRatio || 1);
}

function motion(): SmokeMotion {
  const x = (el: SVGGElement | null | undefined) => (el ? translationOf(getComputedStyle(el).transform)[0] : 0);
  const y = (el: SVGGElement | null | undefined) => (el ? translationOf(getComputedStyle(el).transform)[1] : 0);
  let n = 0;
  return {
    sway: props.columns.map((c) => c.puffs.map(() => x(sway.value[n++]))),
    rise: -y(rise.value),
    lean: props.texture.lean ? x(lean.value) : 0,
  };
}

let lastDraw = -Infinity;

function tick(now: number) {
  frame = requestAnimationFrame(tick);
  // the smoke drifts slowly: SMOKE_FPS is plenty, and every frame drawn is one the compositor has to take over
  if (now - lastDraw < 1000 / SMOKE_FPS - 2) return;
  lastDraw = now;
  const el = canvas.value;
  if (!el || !ctx) return;
  const size = smokeCanvasSize(props.box, screenPxPerUnit());
  const m = motion();
  const key = `${size.width}x${size.height}:${JSON.stringify(m)}`;
  if (key === last) return; // paused, held still or reduced motion: nothing moved
  last = key;
  if (el.width !== size.width || el.height !== size.height) {
    el.width = size.width;
    el.height = size.height;
  }
  pattern ??= ctx.createPattern(introFogCanvas(), 'repeat');
  if (!pattern) return;
  drawSmoke(ctx, pattern, { box: props.box, columns: props.columns, texture: props.texture, stops: props.stops }, m, size.pxPerUnit);
}

onMounted(() => {
  ctx = canvas.value?.getContext('2d') ?? null;
  if (ctx) frame = requestAnimationFrame(tick);
});
onBeforeUnmount(() => cancelAnimationFrame(frame));
</script>

<template>
  <g class="intro-smoke">
    <!-- the drivers: empty groups whose CSS animations the canvas reads back; they paint nothing -->
    <g v-for="(p, i) in columns.flatMap((c) => c.puffs)" :key="`s${i}`" ref="sway" class="drive-sway" :style="p.style" />
    <g ref="rise" class="drive-rise" :style="texture.rise" />
    <g v-if="texture.lean" ref="lean" class="drive-lean" :style="texture.lean" />
    <foreignObject v-bind="box">
      <canvas ref="canvas" class="smoke-canvas" />
    </foreignObject>
  </g>
</template>

<style scoped>
.smoke-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
/* each loop scrolls exactly one texture tile (SMOKE_FOG_TILE) upwards, so its last frame equals its first */
.drive-rise { animation: intro-smoke-rise var(--p) linear var(--o, 0ms) infinite; }
@keyframes intro-smoke-rise { from { transform: translate(0, 0); } to { transform: translate(0, -512px); } }
/* the sideways drift is a back-and-forth, so nothing ever has to wrap sideways */
.drive-lean { animation: intro-smoke-lean var(--p) ease-in-out var(--o, 0ms) infinite alternate; }
@keyframes intro-smoke-lean { from { transform: translateX(0); } to { transform: translateX(var(--lx)); } }
.drive-sway { animation: intro-smoke-sway var(--p) var(--ease, ease-in-out) var(--o, 0ms) infinite alternate; }
@keyframes intro-smoke-sway { from { transform: translateX(calc(var(--a) * -1)); } to { transform: translateX(var(--a)); } }
</style>
