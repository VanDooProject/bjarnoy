// The snow pack's wind drifts (docs/tech/asset-packs.md "Drifts"). A tile's picture is on the map hundreds of times, so whatever stands
// out in it repeats as a pattern. The snow tiles are therefore nearly plain, and their relief is drawn here: one field of drifts over
// the whole settlement view, laid on whatever the ground art shows as snow.
//
// Drifts belong to open ground: they fade out towards every hex with something standing on it (`setSheltered`), so none runs into a
// building's yard or the foot of a mountain and stops there. The other way round, the soft shadow such a hex's art has all over its
// ground ends at the hex's edge, a grey hexagon in the snow: it is carried on into the open hexes around it and fades out there.
//
// The field is worked out once, on the GPU, into a repeating texture (`SnowDrifts.bake`); the filter on the ground sprites then costs
// four texture reads a pixel. It sits inside the ground's LayerCache, so it only runs when the ground is shaded again.
import {
  BufferImageSource,
  Container,
  defaultFilterVert,
  Filter,
  GlProgram,
  Mesh,
  MeshGeometry,
  Rectangle,
  RenderTexture,
  Shader,
  UniformGroup,
  type Renderer,
} from 'pixi.js';
import { hexToRgb01 } from './shaderResources';
import { NOISE_LATTICE_GLSL, noiseLatticeTexture } from './shaderNoise';
import type { WorldRect, WorldTransform } from './layerCache';
import type { AxialCoord } from '../hex/coords';

/** What the drift texture spans before it repeats, in tile widths, and its size in pixels. */
export const DRIFT_SPAN_TILES = 20;
const DRIFT_TEXTURE_SIZE = 1536;
/** The wind's direction in ground space (x right, y towards the viewer): to the right and a little towards the viewer. The tile art's own light and wind (3D_assets, `theme_snow.py`: WIND, LIGHT) are the same. */
const WIND_RADIANS = (24 * Math.PI) / 180;

/** Side of the texture that says which hexes are open ground, a texel a hex. It repeats, so it only has to be wider than the view. */
const OPEN_TEXTURE_SIZE = 256;

/** The side of a drift facing the light, and what its shade multiplies the snow by. */
const LIT_COLOR = 0xfbfdfe;
const SHADE_COLOR = 0xb4c4e2;
/** How dark the shadow of the art is at the edge of a hex with something on it: the median over the snow pack's forests (0.14), mountains (0.17) and buildings (0.09). */
const SHELTER_SHADOW = 0.14;

// The quad covers the target; vUV runs 0..1 over the pattern: x along the wind, y across it.
const BAKE_VERTEX = `
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
void main() {
  vUV = aUV;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

// Every scale below is a multiple of 1 / DRIFT_SPAN_TILES, so each noise's cells repeat with the texture. The same formula paints the
// snow of the film scenes in 3D_assets (`theme_snow.py`, `wind_drifts`).
export const DRIFT_BAKE_FRAGMENT = `
precision highp float;
in vec2 vUV;
out vec4 finalColor;
${NOISE_LATTICE_GLSL}
const float SPAN = ${DRIFT_SPAN_TILES}.0;

float cell(vec2 i, vec2 cells, float seed) {
  return hash(mod(i, cells) + seed * vec2(17.0, 37.0));
}

float tiled(vec2 p, vec2 scale, float seed) {
  p *= scale;
  vec2 cells = floor(scale * SPAN + 0.5);
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(cell(i, cells, seed), cell(i + vec2(1.0, 0.0), cells, seed), u.x),
    mix(cell(i + vec2(0.0, 1.0), cells, seed), cell(i + vec2(1.0, 1.0), cells, seed), u.x),
    u.y
  );
}

float rough(vec2 p, float scale, float seed) {
  return (tiled(p, vec2(scale), seed) * 2.0 + tiled(p, vec2(2.0 * scale), seed + 1.0)) / 3.0;
}

// Crests across the wind, sharp on top.
float ridge(vec2 p, vec2 scale, float seed) {
  float r = 1.0 - abs(2.0 * tiled(p, scale, seed) - 1.0);
  return r * r;
}

float heightAt(vec2 p) {
  float drifts = ridge(p + vec2(3.25 * rough(p, 0.4, 1.0), 0.0), vec2(0.8, 0.3), 3.0) * (0.35 + 0.9 * tiled(p, vec2(0.2), 4.0));
  float ripples = ridge(p + vec2(1.05 * rough(p, 1.1, 5.0), 0.0), vec2(2.1, 0.8), 7.0) * tiled(p, vec2(0.6), 8.0);
  return 0.16 * drifts + 0.045 * ripples + 0.22 * rough(p, 0.5, 9.0);
}

void main() {
  vec2 p = vUV * SPAN;
  float e = SPAN / ${DRIFT_TEXTURE_SIZE}.0;
  float h = heightAt(p);
  vec2 slope = vec2(heightAt(p + vec2(e, 0.0)) - h, heightAt(p + vec2(0.0, e)) - h) / e;
  // The light, low from the left and from behind, turned into the wind's frame.
  const vec3 light = vec3(-0.77, -0.31, 0.56);
  float c = cos(${WIND_RADIANS.toFixed(6)});
  float s = sin(${WIND_RADIANS.toFixed(6)});
  vec2 along = vec2(light.x * c + light.y * s, light.y * c - light.x * s);
  float lit = (light.z - dot(slope, along)) / sqrt(1.0 + dot(slope, slope)) - light.z;
  finalColor = vec4(vec3(clamp(0.5 + lit, 0.0, 1.0)), 1.0);
}
`;

const DRIFT_FRAGMENT = `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform sampler2D uDrifts;
uniform sampler2D uOpen;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;
uniform vec3 uView;
uniform vec2 uTile;
uniform vec3 uLitColor;
uniform vec3 uShadeColor;

void main() {
  vec4 art = texture(uTexture, vTextureCoord);
  finalColor = art;
  if (art.a < 0.01) return;
  vec3 colour = art.rgb / art.a;
  float low = min(colour.r, min(colour.g, colour.b));
  float high = max(colour.r, max(colour.g, colour.b));
  // Snow is what is bright and nearly without colour: not water, sand, moss or earth.
  float snow = smoothstep(0.52, 0.72, low) * (1.0 - smoothstep(0.12, 0.24, high - low));
  // Sand is what is bright and yellow: more red than green, and much more than blue. Grass has more green than red.
  float sand = smoothstep(0.66, 0.82, colour.r) * smoothstep(0.03, 0.07, colour.r - colour.g) * smoothstep(0.12, 0.24, colour.r - colour.b);
  if (snow + sand <= 0.0) return;

  vec2 world = (vTextureCoord * uInputSize.xy + uOutputFrame.xy - uView.xy) / uView.z;
  vec2 hex = vec2((world.x / uTile.x - 0.5) / 0.75, world.y / (uTile.y * 0.8660254) - 0.5);
  hex.y -= 0.5 * hex.x;
  // 1 in the middle of an open hex, 0 in that of a sheltered one, 0.5 on the edge between the two.
  float open = smoothstep(0.5, 0.95, texture(uOpen, (hex + 0.5) / ${OPEN_TEXTURE_SIZE}.0).r);
  // The hex the pixel is in: a sheltered one has its shadow already.
  vec3 cube = vec3(hex, -hex.x - hex.y);
  vec3 near = floor(cube + 0.5);
  vec3 off = abs(near - cube);
  if (off.x > off.y && off.x > off.z) near.x = -near.y - near.z;
  else if (off.y > off.z) near.y = -near.x - near.z;
  colour *= 1.0 - ${SHELTER_SHADOW} * snow * (1.0 - open) * texture(uOpen, (near.xy + 0.5) / ${OPEN_TEXTURE_SIZE}.0).r;
  snow *= open;
  sand *= open;

  vec2 ground = world / uTile;
  float c = cos(${WIND_RADIANS.toFixed(6)});
  float s = sin(${WIND_RADIANS.toFixed(6)});
  vec2 wind = vec2(ground.x * c + ground.y * s, ground.y * c - ground.x * s);
  float lit = texture(uDrifts, wind / ${DRIFT_SPAN_TILES}.0).r - 0.5;
  colour = lit > 0.0
    ? mix(colour, uLitColor, snow * min(lit / 0.30, 1.0))
    : colour * mix(vec3(1.0), uShadeColor, snow * min(-lit / 0.42, 1.0));
  lit = texture(uDrifts, wind * 2.0 / ${DRIFT_SPAN_TILES}.0).r - 0.5;
  colour = lit > 0.0
    ? mix(colour, vec3(1.0, 0.955, 0.70), sand * min(lit / 0.30, 1.0))
    : colour * mix(vec3(1.0), vec3(0.83, 0.75, 0.70), sand * min(-lit / 0.42, 1.0));
  finalColor = vec4(colour * art.a, art.a);
}
`;

let sharedBakeProgram: GlProgram | null = null;
let sharedDriftProgram: GlProgram | null = null;

/** The drifts over one map's ground sprites: hand `filter` to their container, call `setView` before every shade. */
export class SnowDrifts {
  private readonly view: UniformGroup;
  private readonly texture: RenderTexture;
  private readonly open: BufferImageSource;
  /** The texels of `open` that are 0, in the order `setSheltered` was given them. */
  private sheltered: number[] = [];
  private baked = false;
  readonly filter: Filter;

  /** `tileWidth`: in world units; `squash`: how much the ground plane is foreshortened up the screen. */
  constructor(tileWidth: number, squash: number) {
    this.texture = RenderTexture.create({ width: 1, height: 1, resolution: 1, scaleMode: 'linear', addressMode: 'repeat', format: 'r8unorm' });
    this.open = new BufferImageSource({
      resource: new Uint8Array(OPEN_TEXTURE_SIZE * OPEN_TEXTURE_SIZE).fill(255),
      width: OPEN_TEXTURE_SIZE,
      height: OPEN_TEXTURE_SIZE,
      format: 'r8unorm',
      scaleMode: 'linear',
      addressMode: 'repeat',
    });
    this.view = new UniformGroup({
      uView: { value: new Float32Array([0, 0, 1]), type: 'vec3<f32>' },
      uTile: { value: new Float32Array([tileWidth, tileWidth * squash]), type: 'vec2<f32>' },
      uLitColor: { value: new Float32Array(hexToRgb01(LIT_COLOR)), type: 'vec3<f32>' },
      uShadeColor: { value: new Float32Array(hexToRgb01(SHADE_COLOR)), type: 'vec3<f32>' },
    });
    sharedDriftProgram ??= new GlProgram({ vertex: defaultFilterVert, fragment: DRIFT_FRAGMENT, name: 'snow-drifts' });
    this.filter = new Filter({
      glProgram: sharedDriftProgram,
      resolution: 'inherit',
      antialias: 'inherit',
      resources: { snowDriftUniforms: this.view, uDrifts: this.texture.source, uOpen: this.open },
    });
  }

  /** The hexes with something standing on them, of those drawn. True when they differ from the last ones, so the ground has to be shaded again. */
  setSheltered(hexes: Iterable<AxialCoord>): boolean {
    const wrap = (n: number) => n & (OPEN_TEXTURE_SIZE - 1);
    const next = Array.from(hexes, ({ q, r }) => wrap(r) * OPEN_TEXTURE_SIZE + wrap(q));
    const last = this.sheltered;
    if (next.length === last.length && next.every((texel, i) => texel === last[i])) return false;
    const open = this.open.resource as Uint8Array;
    for (const texel of last) open[texel] = 255;
    for (const texel of next) open[texel] = 0;
    this.sheltered = next;
    this.open.update();
    return true;
  }

  /** The camera the ground is about to be shaded under (a target pixel is `world * scale + (x, y)`) and the world rect that shows. */
  setView(container: Container, t: WorldTransform, covered: WorldRect): void {
    const view = this.view.uniforms.uView as Float32Array;
    view[0] = t.x;
    view[1] = t.y;
    view[2] = t.scale;
    // Pinned, so Pixi does not measure every ground sprite.
    const area = (container.filterArea ??= new Rectangle());
    area.x = covered.minX;
    area.y = covered.minY;
    area.width = covered.maxX - covered.minX;
    area.height = covered.maxY - covered.minY;
  }

  /** Works the field out, once; before the first shade with the filter on. */
  bake(renderer: Renderer): void {
    if (this.baked) return;
    this.baked = true;
    this.texture.resize(DRIFT_TEXTURE_SIZE, DRIFT_TEXTURE_SIZE);
    sharedBakeProgram ??= new GlProgram({ vertex: BAKE_VERTEX, fragment: DRIFT_BAKE_FRAGMENT, name: 'snow-drifts-bake' });
    const lattice = noiseLatticeTexture().source;
    const quad = new Mesh<MeshGeometry, Shader>({
      geometry: new MeshGeometry({
        positions: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]),
        uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      }),
      shader: new Shader({ glProgram: sharedBakeProgram, resources: { uNoiseLattice: lattice, uNoiseLatticeSampler: lattice.style } }),
    });
    renderer.render({ container: quad, target: this.texture, clear: true });
    quad.geometry.destroy();
    quad.destroy();
  }

  destroy(): void {
    this.filter.destroy();
    this.texture.destroy(true);
    this.open.destroy();
  }
}
