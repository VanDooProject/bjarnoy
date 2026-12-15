/**
 * Draws intro smoke into a 2D canvas: the fog texture rising through a column of soft puffs.
 *
 * The SVG version (a flat colour masked by the rising texture, masked again by the swaying puffs) made Chrome
 * re-raster both masks on the CPU every frame. Here the same picture is drawn into one small canvas per smoke layer:
 * the texture at its scroll offset, tinted, then cut to the puff column. The motion itself still comes from CSS
 * animations (see IntroSmoke.vue), so pause, hold and seek work on it like on every other intro animation.
 */

/** Scene units of one fog texture tile as the smoke draws it (the 256 px texture at twice the size). */
export const SMOKE_FOG_TILE = 512;
/** Canvas pixels per screen pixel: the smoke is soft, half resolution looks the same and costs a quarter. */
export const SMOKE_RESOLUTION = 0.5;
/** Redraws per second at most. */
export const SMOKE_FPS = 30;
/** Never more canvas pixels per unit than the texture has (256 px over SMOKE_FOG_TILE): more only upsamples it. */
export const SMOKE_MAX_PX_PER_UNIT = 256 / SMOKE_FOG_TILE;

export interface SmokeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SmokePuff {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface SmokeColumn {
  /** Strength of the whole column (0..1). */
  opacity: number;
  puffs: SmokePuff[];
}

export interface SmokeTexture {
  color: string;
  opacity: number;
  /** Where the texture's tile grid starts, in scene units (the SVG pattern's translate). */
  offset: [number, number];
}

/** One frame's motion: a sideways sway per puff (per column, in order), and the texture's rise and lean. */
export interface SmokeMotion {
  sway: number[][];
  rise: number;
  lean: number;
}

/** The puff's radial gradient stops [offset, alpha] (white): solid core, soft rim. */
export type PuffStops = [number, number][];

export interface SmokeScene {
  box: SmokeBox;
  columns: SmokeColumn[];
  texture: SmokeTexture;
  stops: PuffStops;
}

/** Canvas size for the box at `screenPxPerUnit`, at SMOKE_RESOLUTION up to SMOKE_MAX_PX_PER_UNIT, never below 1 px. */
export function smokeCanvasSize(box: SmokeBox, screenPxPerUnit: number): { width: number; height: number; pxPerUnit: number } {
  const pxPerUnit = Math.min(SMOKE_MAX_PX_PER_UNIT, screenPxPerUnit * SMOKE_RESOLUTION);
  return {
    width: Math.max(1, Math.round(box.width * pxPerUnit)),
    height: Math.max(1, Math.round(box.height * pxPerUnit)),
    pxPerUnit,
  };
}

/**
 * Texture translation at a rise and lean, wrapped into one tile so the numbers stay small. The SVG version moved a
 * pattern-filled rect by (lean, -rise); its tile grid started at `offset`.
 */
export function textureShift(texture: SmokeTexture, rise: number, lean: number): [number, number] {
  const wrap = (v: number) => ((v % SMOKE_FOG_TILE) + SMOKE_FOG_TILE) % SMOKE_FOG_TILE;
  return [wrap(texture.offset[0] + lean), wrap(texture.offset[1] - rise)];
}

/**
 * One frame, in three fills and no second canvas: the column's puffs as alpha, the texture kept only where the
 * column is (source-in), then tinted (source-atop). Every pixel's alpha is column x texture x the texture's strength.
 */
export function drawSmoke(ctx: CanvasRenderingContext2D, fog: CanvasPattern, scene: SmokeScene, motion: SmokeMotion, pxPerUnit: number): void {
  const { width, height } = ctx.canvas;
  const { box, texture } = scene;
  const toBox = () => ctx.setTransform(pxPerUnit, 0, 0, pxPerUnit, -box.x * pxPerUnit, -box.y * pxPerUnit);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, width, height);

  scene.columns.forEach((column, c) => {
    ctx.globalAlpha = column.opacity;
    column.puffs.forEach((p, i) => {
      toBox();
      ctx.translate(p.cx + (motion.sway[c]?.[i] ?? 0), p.cy);
      ctx.scale(p.rx, p.ry);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      for (const [at, a] of scene.stops) g.addColorStop(at, `rgba(255,255,255,${a})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
    });
  });

  ctx.globalAlpha = texture.opacity;
  ctx.globalCompositeOperation = 'source-in';
  toBox();
  const [sx, sy] = textureShift(texture, motion.rise, motion.lean);
  ctx.translate(sx, sy);
  const k = SMOKE_FOG_TILE / 256;
  ctx.scale(k, k);
  ctx.fillStyle = fog;
  // the box in texture space, with a tile of margin for the shift
  ctx.fillRect((box.x - sx) / k - 256, (box.y - sy) / k - 256, box.width / k + 512, box.height / k + 512);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = texture.color;
  ctx.fillRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';
}

/** The x and y translation of a computed CSS transform (`none`, `matrix(...)` or `matrix3d(...)`). */
export function translationOf(transform: string): [number, number] {
  const m = transform.match(/^matrix(3d)?\(([^)]*)\)$/);
  if (!m) return [0, 0];
  const v = m[2].split(',').map(Number);
  return m[1] ? [v[12], v[13]] : [v[4], v[5]];
}
