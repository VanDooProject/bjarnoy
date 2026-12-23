// The water shader — docs/design/water-shader.md §4. One GlProgram, both
// effects inside one fragment shader, each behind a uniform.
//
// Written in the same portable convention fogShader.ts documents at length and
// for the same reasons: no `#version 300 es` pragma, `in`/`out`/`texture()`,
// and an output named exactly `finalColor`. That name is not a style choice —
// it is what Pixi's own macro layer expects (`#define finalColor
// gl_FragColor`); any other name leaves a stray `out` declaration behind that
// fails to compile on a WebGL1 context.
//
// --- Why this one is a world-space mesh and fog's is a clip-space quad -----
//
// FogMaskLayer's geometry is four clip-space corners on an `app.stage` child,
// and its fragment shader reconstructs a world position per pixel from
// uCameraPos/uZoom/uViewport. That is right for fog, which genuinely belongs
// on top of everything.
//
// Water does not. It has to be inserted *between* existing `world` children —
// under the island polygons on the world map, between ground art and tall art
// in the settlement view (§3). A clip-space stage child cannot go there
// without splitting `world` into two camera-synced containers, which means two
// places to keep the camera transform in sync and a new class of "which half
// is this layer in" bug. So the mesh is an ordinary `world` child with
// world-space vertices, and it buys three things: it can be inserted at any
// depth with no split; the vertex shader hands the fragment shader a world
// position as a plain varying, so none of fog's inverse-projection math is
// needed at all; and Pixi camera-transforms it like everything else, so it
// pans and zooms in lockstep with the coastline it is drawing foam on.

import { NOISE_LATTICE_GLSL } from "../shaderNoise";

/**
 * Vertex shader for a world-space quad inside the camera-transformed `world`
 * container.
 *
 * `uProjectionMatrix`/`uWorldTransformMatrix`/`uTransformMatrix` are not ours
 * to set: Pixi's mesh pipe binds them automatically as part of `globalUniforms`
 * (group 100) and `localUniforms` (group 101) for any custom GlProgram on a
 * Mesh — see node_modules/pixi.js/lib/scene/mesh/gl/GlMeshAdaptor.mjs and
 * lib/rendering/high-shader/shader-bits/localUniformBit.mjs. Declaring them is
 * all it takes to inherit the camera.
 */
export const WATER_VERTEX = `
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;
out vec2 vWorld;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;

void main() {
  vUV = aUV;
  vWorld = aPosition;
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
}
`;

/**
 * GLSL for `fbm`, the two-octave value noise the water shader and the river shader (riverShader.ts) share. Needs `noise` from
 * NOISE_LATTICE_GLSL in front of it.
 */
export const WATER_FBM_GLSL = `
// Two octaves, normalised back to roughly 0..1. Two and not fog's three: this
// is evaluated per-pixel along every coastline, and the third octave would
// carry an eighth of the amplitude at a scale finer than the foam band is
// wide. An octave that cannot be seen is not free detail.
float fbm(vec2 p) {
  float sum = noise(p) * 0.5 + noise(p * 2.03) * 0.25;
  return sum / 0.75;
}
`;

/**
 * GLSL both the water shader and the river shader (riverShader.ts) use: the mask UV range check and the ground-space line. Needs
 * `uGroundSquash` declared in front of it.
 */
export const WATER_SPACE_GLSL = `
// True where a mask UV is off the baked rect: the mask does not describe the world there, so nothing is drawn.
bool outsideMask(vec2 uv) {
  return uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0;
}
// Ground space: world space with y un-foreshortened, so a pattern built there reads as lying on the isometric ground plane.
vec2 groundSpace(vec2 world) {
  return vec2(world.x, world.y / uGroundSquash);
}
`;

export const WATER_FRAGMENT = `
precision highp float;

in vec2 vUV;
in vec2 vWorld;
out vec4 finalColor;

uniform sampler2D uWaterMask;
uniform sampler2D uWaterTaint;
uniform sampler2D uWaterNoFoam;
uniform sampler2D uWaterDry;

uniform float uTime;
uniform float uWaveTime;
uniform float uSeaBody;
uniform float uMidWaterWaves;
uniform float uShowMask;
uniform vec3 uShallowColor;
uniform float uTaintWash;
uniform vec3 uDeepColor;
uniform float uSeaMottle;
uniform float uMottleScale;
uniform vec3 uWaveColor;
uniform float uWaveAlpha;
uniform vec2 uWaveCoastFade;
uniform float uWaveScale;
uniform float uShorelineFoam;
uniform vec3 uFoamColor;
uniform float uFoamWidth;
uniform float uFoamInner;
uniform float uFoamLandReach;
uniform vec2 uFoamAlpha;
uniform float uFoamNoise;
uniform float uFoamNoiseScale;
uniform float uFoamSurge;
uniform float uSurgeRate;
uniform vec2 uFoamWind;
uniform float uNearSpan;
uniform float uGroundSquash;
uniform float uCaustics;
uniform float uCausticScale;
uniform float uCausticBands;
uniform float uCausticWidth;
uniform float uCausticAlpha;
uniform vec3 uCausticColor;
uniform float uCausticCull;
uniform float uCausticCullSoften;
uniform float uCausticCullSpread;
uniform float uCausticCoarse;
uniform float uCausticFine;
uniform float uCausticFinePhase;
uniform float uCausticFineScale;
uniform float uCausticFineBands;
uniform float uCausticFineWidth;
uniform float uCausticFineAlpha;
uniform vec3 uCausticFineColor;
uniform float uCausticBlobs;
uniform float uCausticBlobScale;
uniform float uCausticBlobLevel;
uniform float uCausticBlobSoft;
uniform float uCausticBlobAlpha;
uniform vec3 uCausticBlobColor;
uniform float uFarReach;
uniform vec3 uTaintShallowColor;
uniform vec3 uTaintDeepColor;
uniform vec3 uTaintFoamColor;
uniform float uIce;
uniform float uIcePlates;
uniform vec2 uMaskSize;
uniform float uIceScale;
uniform float uIceTile;
uniform vec2 uIceSheet;
uniform float uIceReach;
uniform vec3 uIceSnowColor;
uniform vec3 uIceColor;
uniform vec3 uIceSideColor;

// The same value noise fogShader.ts uses (shaderNoise.ts), so the two shaders'
// fields have the same character. Its lattice is a texture lookup, so \`hash\`
// only takes whole numbers.
${NOISE_LATTICE_GLSL}
${WATER_FBM_GLSL}
${WATER_SPACE_GLSL}
// The same value noise, returning its **analytic derivative** alongside its
// value: vec3(value, d/dx, d/dy).
//
// Value noise is a bilinear blend of four corner hashes under a smoothstep
// weight, and a bilinear blend is a closed-form polynomial — so its gradient
// falls out of the same four hashes that produced the value, for a handful of
// multiplies and no extra memory traffic at all. \`noised(p).x\` is bit-for-bit
// \`noise(p)\`: expand \`mix(a,b,ux) + (c-a)uy(1-ux) + (d-b)ux·uy\` and it is the
// standard \`a + (b-a)ux + (c-a)uy + (a-b-c+d)ux·uy\`, which is what is
// differentiated here.
//
// This exists because the caustic ribbons need the field's gradient to hold
// their thickness (§4.2b), and the first version got it from two extra forward
// differences — three fbm evaluations where one would do. That is 24 hashes per
// net where 8 suffice, on every water pixel of a settlement view, twice over
// now that §4.2c draws a second net. The exact derivative is also strictly
// better than a difference quotient at e = 0.06.
vec3 noised(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;
  return vec3(
    a + k1 * u.x + k2 * u.y + k3 * u.x * u.y,
    du.x * (k1 + k3 * u.y),
    du.y * (k2 + k3 * u.x)
  );
}

// fbm's value and gradient together, same two octaves and same normalisation.
// The second octave's gradient carries the chain rule's 2.03, which is why it
// contributes more to the slope than its 0.25 amplitude suggests — and why
// dropping it to save four hashes would misjudge ribbon thickness by half.
vec3 fbmd(vec2 p) {
  vec3 n0 = noised(p);
  vec3 n1 = noised(p * 2.03);
  return vec3(
    (n0.x * 0.5 + n1.x * 0.25) / 0.75,
    (n0.yz * 0.5 + n1.yz * 0.25 * 2.03) / 0.75
  );
}

// --- §4.2 mid-water waves -------------------------------------------------
//
// A per-pixel port of the Graphics squiggles this replaces, not a new look:
// zip 7's prototype (prototypes/worldmap/Viking Realm.dc.html, sea()) is the
// art direction of record and docs/design/img/worldmap.png is what the result
// gets compared against. So the numbers below are the prototype's own, in its
// own 40px hex, scaled by uWaveScale exactly the way HexMapRenderer's
// WAVE_STEP_X/WAVE_WIDTH/... constants are — they are meant to be read
// side by side with those.
const float PROTO_HEX_W = 40.0;
const float PROTO_STEP_X = 46.0;
const float PROTO_STEP_Y = 26.0;
const float PROTO_WIDTH = 26.0;
const float PROTO_STROKE = 2.0;
const float PROTO_JITTER_X = 16.0;
const float PROTO_JITTER_Y = 12.0;
const float PROTO_BUMP = 4.5;
const float PROTO_SWELL_X = 7.0;
const float PROTO_SWELL_Y = -3.0;
const float WAVE_DENSITY = 0.62;

// What the shader cannot reproduce is HexMapRenderer's \`hash01\`, which is
// 32-bit integer arithmetic (Math.imul, >>>) and has no equivalent in the
// GL1-compatible GLSL Pixi may compile this down to. So the *field* here has
// the same grid, density, jitter range and period range as the Graphics one,
// but individual crests land in different places. That is the intended
// relationship: \`legacyWaveSquiggles\` exists to A/B the look against the
// reference screenshot, not to overlay two copies of the same wave.
// \`cell\` is a whole number (floor()'d), the salt offsets it by whole numbers
// too, so the lattice lookup in \`hash\` stays exact.
float cellHash(vec2 cell, float salt) {
  return hash(cell + vec2(salt * 17.0, salt * 31.0));
}

/**
 * Distance from \`p\` to one wave arc that starts at \`a\` and is \`w\` wide.
 *
 * The prototype strokes two quadratic Beziers — a -> (a + (w/4, -bump)) ->
 * (a + (w/2, 0)), then -> (a + (3w/4, +bump)) -> (a + (w, 0)). Each one's
 * control point sits at the horizontal midpoint of its span, which makes x
 * exactly linear in the Bezier parameter; so the arc is a plain graph y(x)
 * built of two parabolas, and its distance needs no curve-fitting iteration
 * at all. Its peak displacement is bump/2, not bump — worth stating because
 * the plan's prose called it "amplitude bump".
 */
float waveArcDistance(vec2 p, vec2 a, float w, float bump) {
  float v = (p.x - a.x) / w;

  // Past either end, the nearest point is the endpoint itself — which is what
  // gives the stroke the prototype's round cap.
  if (v < 0.0 || v > 1.0) {
    vec2 end = a + vec2(clamp(v, 0.0, 1.0) * w, 0.0);
    return length(p - end);
  }

  float second = step(0.5, v);
  float u = v * 2.0 - second;          // 0..1 within whichever half
  float sign_ = second * 2.0 - 1.0;    // first half dips, second half rises
  float offset = sign_ * 2.0 * bump * u * (1.0 - u);
  float dOffset = sign_ * 4.0 * bump * (1.0 - 2.0 * u);

  // Vertical distance alone would make the stroke visibly fatten where the arc
  // is steep (the slope reaches ~0.7 at the ends); dividing by the gradient's
  // length converts it to the perpendicular distance and keeps the stroke one
  // width all the way along.
  float slope = dOffset / w;
  return abs(p.y - (a.y + offset)) * inversesqrt(1.0 + slope * slope);
}

// Coverage of the wave field at \`world\`, 0..1. The most expensive thing in
// this shader — 3x3 cells, each up to one arc — so every caller gates it on
// water coverage first and on being clear of the coast second.
float waveField(vec2 world, float t) {
  float stepX = PROTO_STEP_X * uWaveScale;
  float stepY = PROTO_STEP_Y * uWaveScale;
  float width = PROTO_WIDTH * uWaveScale;
  float stroke = PROTO_STROKE * uWaveScale;
  float bump = PROTO_BUMP * uWaveScale;

  vec2 base = floor(vec2(world.x / stepX, world.y / stepY));
  float covered = 0.0;

  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 cell = base + vec2(float(dx), float(dy));
      if (cellHash(cell, 1.0) > WAVE_DENSITY) continue;

      vec2 anchor = vec2(cell.x * stepX, cell.y * stepY);
      anchor.x += (cellHash(cell, 2.0) - 0.5) * PROTO_JITTER_X * uWaveScale;
      anchor.y += (cellHash(cell, 3.0) - 0.5) * PROTO_JITTER_Y * uWaveScale;

      // The prototype's swell: each crest nudges up-and-right and back on its
      // own clock, in place — not a drifting or scrolling pattern.
      float phase = cellHash(cell, 4.0) * 6.2831853;
      float period = 3.4 + cellHash(cell, 5.0) * 3.2;
      float swell = (sin(t / period * 6.2831853 + phase) + 1.0) * 0.5;
      anchor += vec2(PROTO_SWELL_X, PROTO_SWELL_Y) * uWaveScale * swell;

      float d = waveArcDistance(world, anchor, width, bump);
      // Feather either side of the stroke so the crest has the anti-aliased
      // edge a stroked Graphics path gets for free. Kept narrow: a wide
      // feather eats into the opaque core and the crest reads visibly thinner
      // and fainter than the Graphics squiggle of the same nominal width,
      // which is the first thing the legacyWaveSquiggles A/B shows up.
      float alias = stroke * 0.2;
      float hit = 1.0 - smoothstep(stroke * 0.5 - alias, stroke * 0.5 + alias, d);
      // Alpha breathes with the swell as well as the position moving, so
      // crests read as swelling in place rather than only sliding. Bounded
      // well above zero — they should never blink out entirely — and biased
      // high, so the field's mean alpha stays close to the flat WAVE_ALPHA the
      // Graphics squiggles use rather than reading as a dimmer sea.
      covered = max(covered, hit * (0.7 + 0.3 * swell));
    }
  }
  return covered;
}

// --- §4.2b caustic ribbons ------------------------------------------------
//
// The close-up look — a connected, branching network of pale ribbons over the
// water, some loops nested inside others. That shape is exactly the set of
// *contour lines* of a slowly churning noise field, so that is literally what
// this draws: level sets of an fbm, banded with fract(). No attempt at real
// refraction, which would need a surface normal this shader has no business
// inventing.
//
// Deliberately a different idiom from the wave arcs above rather than a tuning
// of them. Scattered arcs read as an ocean seen from orbit and are what
// docs/design/img/worldmap.png shows; ribbons read as shallow water seen from a
// few metres up. Which one a view gets is uSurface, set from the view's mode.
// Parameterised rather than wired straight to one set of uniforms, because
// §4.2b draws this twice: a coarse net, and a smaller, brighter one over it.
// \`seed\` shifts the field's domain *and* the per-ribbon keep-off hash and
// \`rate\` its clock, so the second net is an unrelated field rather than a
// scaled copy of the first — two copies of one field at different sizes read as
// a moire, not as two layers of caustics.
float causticNet(
  vec2 ground, float t, float offshore,
  float scale, float bandCount, float width, float rate, float seed, float phase
) {
  vec2 p = ground * scale + seed;
  // Every time term below reads this, not \`t\`, so one net can be slid along its
  // own history relative to the other. The two are built to be independent
  // fields, but independent is not the same as *out of step*: both breathe as
  // their level set walks, and with the clocks aligned the busy and empty
  // moments line up, so the water goes from bare to crowded and back with both
  // nets doing it together. A phase offset is the one thing that cannot be
  // fixed by making the fields more different from each other.
  float ct = t + phase;
  vec2 drift = vec2(ct * 0.021, ct * -0.014) * rate;

  // Two counter-drifting samples of the same field: the loops reshape as they
  // move instead of sliding across the water as a rigid pattern. Taken with
  // their derivatives, because the ribbon width below needs the field's
  // gradient and getting it this way is free — see \`noised\`.
  vec3 coarse = fbmd(p + drift);
  // \`rate\` here too. It was missing, so this counter-drifting term moved at
  // exactly the same speed and heading in both nets — half of each field's
  // motion was common to the two, which is a good way to make two independent
  // fields look like one.
  vec3 fine = noised(p * 2.1 + vec2(ct * -0.017, ct * 0.011) * rate);
  float n = coarse.x + 0.35 * fine.x;
  // Chain rule on the fine octave's own 2.1 scaling. The forward-difference
  // version this replaces only ever measured the coarse term's slope and
  // pretended the fine one was flat, which made the ribbons run visibly thin
  // wherever the two disagreed.
  vec2 dn = coarse.yz + 0.35 * 2.1 * fine.yz;

  // fract() turns one field into a whole family of nested contours for the
  // price of one; the time term walks the level set slowly through the field,
  // which is what makes the ribbons breathe rather than merely translate.
  float bands = n * bandCount + ct * 0.05 * rate;
  float band = abs(fract(bands) - 0.5) * 2.0;

  // Each ribbon gets its own keep-off distance from the shore, and this is the
  // line that makes that possible: rounding the banding coordinate gives the
  // index of the *nearest contour*, which is the same integer everywhere along
  // that contour and in the neighbourhood either side of it. A fragment shader
  // has no connectivity — it cannot ask whether the loop through this pixel
  // touches land somewhere else on the map — but it can ask which loop this is,
  // and that is enough to decide something consistently for the whole of it.
  //
  // So instead of every ribbon stopping on one line a fixed distance offshore,
  // each one stops at its own distance, spread over uCausticCullSpread. Loops
  // that lie entirely inside their own keep-off never appear at all, which is
  // the "remove the ones that touch the shore" case; the rest end at distances
  // that have nothing to do with each other, so there is no line to see.
  float ribbon = floor(bands + 0.5);
  float keepOff = uCausticCull + hash(vec2(ribbon, 17.0 + seed)) * uCausticCullSpread;
  float clearOfCoast = smoothstep(keepOff, keepOff + uCausticCullSoften, offshore);
  if (clearOfCoast <= 0.0) return 0.0;

  // Divide by the field's own gradient so every ribbon comes out the same
  // thickness. Without this the "thickness" is measured in *field* units, so
  // wherever the field is flat — at every local maximum and minimum, which is
  // everywhere the noise has an extremum — a whole basin falls inside one band
  // and paints as a filled smudge or a stray dot. Those were most of the fizz;
  // the big readable loops were only ever the minority of what was drawn.
  //
  // Analytic, not fwidth(): dFdx/dFdy need GL_OES_standard_derivatives on a
  // WebGL1 context and nothing else in this codebase's shaders relies on it.
  // And not forward differences either, which is what this was — two extra fbm
  // evaluations, tripling the field's cost on every water pixel of a settlement
  // view, twice over once §4.2c added a second net.
  float grad = max(length(dn) * bandCount, 1e-3);

  // The band is in field units; dividing by the gradient converts it to a
  // distance in p-space, which uCausticWidth is then a plain width in.
  return (1.0 - smoothstep(width * 0.55, width, band / grad)) * clearOfCoast;
}

// --- §4.2c drifting shadows ------------------------------------------------
//
// The third caustic layer, and the only one that darkens: soft dark pools
// wandering under the surface. Reference art builds its water out of light
// cells *and* deeper pools between them, and two white nets over a flat ground
// only ever add — the water ends up brighter overall and no deeper.
//
// The pools are the low ground of one drifting fbm. That is a rewrite of the
// first version, which scattered discs on a 3x3 cell grid so that each blob
// could draw its own keep-off distance from the shore: nine cells of hashing
// plus a sine and a cosine each, about eight times this, on every water pixel
// of the view. And it had to be tuned until the discs were big enough to merge
// into pools — at which point a thresholded field is what it was approximating
// anyway.
//
// The per-pool keep-off survives the rewrite for free. \`n\` is what defines this
// pool, so using it as the jitter gives each one its own distance from land
// instead of a single cut line running along the whole coast — the same idea as
// the ribbons' contour index, off a value that is already in hand.
float blobField(vec2 ground, float t, float offshore) {
  vec2 p = ground * uCausticBlobScale;
  float n = fbm(p + vec2(t * 0.011, t * -0.008));

  float keepOff = uCausticCull + n * uCausticCullSpread;
  float clearOfCoast = smoothstep(keepOff, keepOff + uCausticCullSoften, offshore);
  if (clearOfCoast <= 0.0) return 0.0;

  // Below the level, not above it: the pools are where the field is low, so the
  // smoothstep runs downward and the deepest ground is the most opaque.
  return smoothstep(uCausticBlobLevel, uCausticBlobLevel - uCausticBlobSoft, n) * clearOfCoast;
}

// The mask's channels, named. R: the **signed** near distance, 0.5 exactly on
// the coastline, below it land and above it water. G: unsigned distance from
// land over the far range, which is all the wave coast-fade needs. B: per-hex
// seed. A: unused.
//
// Nothing here branches on a *step* in the mask. Every channel is a continuous
// ramp, and that is deliberate: sampled with linear filtering, a 0/255 step's
// crossing is decided by the texel raster rather than by the hexagon the art
// draws — which is what made the foam's inner edge wobble around the tile edge
// instead of sitting on it, back when the shader picked a side off a coverage
// bit. R is continuous across the coastline, so filtering places it within a
// fraction of a texel of the real edge.
vec4 sampleMask() {
  return texture(uWaterMask, vUV);
}

// The art dry mask (docs/design/water-shader.md §4.4b): 1 where the painted
// tile art under the water is not plain water (rock, boat, dock, hut, their
// reflections), 0 elsewhere, in the alpha channel. A render texture over the
// same world rect as the mask, so it takes the same UVs.
float sampleDry() {
  return texture(uWaterDry, vUV).a;
}

// The tainted-water field (docs/design/water-shader.md's "Tainted water"
// section): 1 in water close to a revealed wasted island, fading to 0 by
// TAINT_REACH_TILES, and 1 on the wasted land itself. Same UVs and filtering
// as the main mask, so its own zero crossing sits at a sub-texel position too
// — see WaterLayer.setMask's taint texture for why.
float sampleTaint() {
  return texture(uWaterTaint, vUV).r;
}

// The no-foam field (WaterMask.noFoam): 1 around a river mouth (out to
// NO_FOAM_INNER_TILES, fading by NO_FOAM_REACH_TILES), 0 elsewhere. Same UVs
// and filtering as the main mask. The shoreline foam is multiplied by one
// minus this, so the sea does not lap foam across the mouth's outflow.
float sampleNoFoam() {
  return texture(uWaterNoFoam, vUV).r;
}

// The raw-channel debug view (§5's showWaterMask). Hard-stepped contour bands
// on R, so the coastline the mask believes in reads as a crisp line you can
// lay over the painted art and see any disagreement immediately. This is what
// the throwaway spike existed for, kept as a permanent option.
vec4 maskDebugColor(vec4 m, float dry) {
  float contour = step(0.5, fract(m.r * 8.0));
  vec3 col = vec3(m.r * contour, m.g, dry);
  return vec4(col, 0.85);
}

// --- §4.4f coast ice ---------------------------------------------------------
//
// The snow pack's sea. Against the shore lies one closed sheet under snow, with a
// few long cracks; further out it breaks into floes, large ones and heaps of small
// ones, and between them grey new ice thins out into open water. Whether a piece
// belongs to the sheet, floats or is missing goes by how far its *middle* is from
// land: by the pixel's own distance every floe would be cut off along one line
// parallel to the coast.

// Distance from land in tile widths: the signed near channel where it is exact,
// the far one past it.
float offshoreOf(vec4 m) {
  float close = (m.r - 0.5) * uNearSpan * 2.0;
  return close < uNearSpan * 0.9 ? close : max(close, m.g * uFarReach);
}

// The world map's ice: one pale band with an uneven edge, thinning out. Floes
// would be a few pixels each there and flicker.
vec4 coastIceBand(vec2 ground, vec4 m) {
  float reach = uIceSheet.x + uIceSheet.y * noise(ground / uIceTile * 0.9);
  float a = 0.92 * (1.0 - smoothstep(reach * 0.8, reach + 0.35, offshoreOf(m)));
  return vec4(mix(uIceColor, uIceSnowColor, a) * a, a);
}

struct Plate {
  vec2 id;         // the piece this pixel is on
  vec2 next;       // and the nearest one beside it
  vec2 toMiddle;   // from here to its middle, in pieces
  vec2 away;       // unit vector from its middle towards the next one's
  float edge;      // distance to the line between the two, in pieces
};

Plate plateAt(vec2 p, float salt) {
  vec2 base = floor(p);
  vec2 near1 = vec2(9.0), near2 = vec2(9.0), id = vec2(0.0), next = vec2(0.0);
  float d1 = 99.0, d2 = 99.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 cell = base + vec2(float(dx), float(dy));
      vec2 to = cell + 0.5 + 0.86 * (vec2(cellHash(cell, salt), cellHash(cell, salt + 1.0)) - 0.5) - p;
      float d = dot(to, to);
      if (d < d1) {
        d2 = d1; near2 = near1; next = id;
        d1 = d; near1 = to; id = cell;
      } else if (d < d2) {
        d2 = d; near2 = to; next = cell;
      }
    }
  }
  vec2 away = normalize(near2 - near1);
  return Plate(id, next, near1, away, dot(0.5 * (near1 + near2), away));
}

float offshoreAt(vec2 toGround) {
  return offshoreOf(texture(uWaterMask, vUV + toGround * vec2(1.0, uGroundSquash) / uMaskSize));
}

// How far the closed sheet reaches at a place, in tile widths.
float sheetReach(vec2 tiles) {
  return uIceSheet.x + uIceSheet.y * smoothstep(0.2, 0.8, noise(tiles * 0.55 + 5.0));
}

// The settlement view's ice at this pixel, premultiplied. Lengths are in tile widths.
vec4 coastIce(vec2 ground, float t) {
  vec2 p = ground / uIceTile;
  float here = offshoreAt(vec2(0.0));
  // Straight Voronoi edges read as paving: the lookup is bent, so they come out torn.
  vec2 torn = p + 0.030 * (vec2(noise(p * 9.0), noise(p * 9.0 + 40.0)) - 0.5) + 0.05 * (vec2(noise(p * 2.7 + 11.0), noise(p * 2.7 + 71.0)) - 0.5);

  Plate big = plateAt(torn * uIceScale, 6.0);
  float size = 1.0 / uIceScale;
  float middle = offshoreAt(big.toMiddle * size * uIceTile);
  float sheet = sheetReach(p + big.toMiddle * size);
  float loose = smoothstep(sheet, uIceReach, middle);
  float own = cellHash(big.id, 8.0);
  bool closed = middle < sheet;

  float gap = 0.0, edge = big.edge * size, drift = 0.0;
  vec2 away = big.away;
  float there = 1.0;
  if (!closed) {
    // Half the floes are broken up, more of them further out.
    if (own < 0.45 + 0.45 * loose) {
      Plate small = plateAt(torn * uIceScale * 2.7, 26.0);
      float smallSize = size / 2.7;
      own = cellHash(small.id, 28.0);
      float far = smoothstep(sheet, uIceReach, offshoreAt(small.toMiddle * smallSize * uIceTile));
      there = step(0.06 + 0.80 * far, own) * step(far, 0.98);
      float inner = small.edge * smallSize;
      if (inner < edge) { edge = inner; away = small.away; }
      gap = 0.007 + 0.020 * cellHash(small.id, 29.0) + 0.02 * far;
    } else {
      there = step(loose, 0.90);
      gap = 0.012 + 0.03 * cellHash(big.id, 9.0) + 0.05 * loose;
    }
    drift = 0.006 * loose * sin(t * 0.7 + own * 40.0);
  }
  gap += drift;

  const float SOFT = 0.006;
  float top = there * smoothstep(gap - SOFT, gap + SOFT, edge);
  // In the closed sheet only some of the edges are cracks, and those come and go along their way.
  if (closed) {
    float crack = step(0.48, fract(cellHash(big.id, 12.0) + cellHash(big.next, 12.0)));
    float width = 0.010 * crack * smoothstep(0.25, 0.70, noise(p * 1.7 + 17.0));
    top = 1.0 - (1.0 - smoothstep(width * 0.3, width + 0.005, edge)) * smoothstep(0.0, 0.004, width) * 0.5;
  }

  // Snow on it: thick and white by the shore, blown off in streaks further out, where the ice shows blue.
  vec3 wind = fbmd(vec2(p.x * 1.5 - p.y * 0.5, p.y * 3.4 + p.x * 1.4));
  float cover = wind.x + 0.55 * (1.0 - smoothstep(0.0, sheet + 0.25, here)) - 0.10 * loose + 0.10 * (own - 0.5);
  float snow = smoothstep(0.34, 0.60, cover);
  vec3 col = mix(uIceColor, uIceSnowColor, snow);
  // the same low light from the left as on the land's drifts
  col *= 1.0 + snow * clamp(dot(wind.yz, vec2(0.060, 0.040)), -0.14, 0.06);
  // a floe's rim: lit where it faces the light, bare and wet on the other side
  float rim = closed ? 0.0 : 1.0 - smoothstep(gap, gap + 0.030, edge);
  col = mix(col, dot(away, vec2(-0.93, -0.37)) > 0.0 ? uIceSnowColor * 1.06 : uIceColor * 0.97, rim * 0.75);

  // Its thickness, on the edges that face the viewer, and the part of it under water, all round.
  float thick = closed ? 0.0 : 0.034 * max(away.y, 0.0);
  float side = there * smoothstep(gap - thick - SOFT, gap - thick + SOFT, edge) * (1.0 - top);
  float under = closed ? 1.0 - top : there * 0.42 * smoothstep(gap - 0.06, gap, edge) * (1.0 - top) * (1.0 - side);
  // New ice: a thin grey film round the floes, in tongues.
  float film = 0.50 * (1.0 - smoothstep(sheet * 0.8, uIceReach, here)) * smoothstep(0.34, 0.56, fbm(p * vec2(1.3, 2.6) + 90.0));
  vec3 water = mix(uIceColor, uIceSideColor, 0.35);
  float below = max(film * (1.0 - top) * (1.0 - side), under);
  vec3 belowCol = mix(water, uIceSideColor, under);
  return vec4(col * top + uIceSideColor * side + belowCol * below * (1.0 - top) * (1.0 - side), min(1.0, top + side + below * (1.0 - top) * (1.0 - side)));
}

void main() {
  // The mesh's hexes may reach past the baked rect; the mask says nothing out there.
  if (outsideMask(vUV)) discard;
  vec4 m = sampleMask();
  float taint = sampleTaint();

  // Ground space: world space with y un-foreshortened, so a pattern built here
  // reads as lying on the isometric ground plane rather than painted on the
  // glass in front of it. Everything with a shape of its own — the caustic
  // ribbons, the foam's ragged edge, the sea mottle — is evaluated here rather
  // than in vWorld. (The wave arcs of §4.2 are the deliberate exception: they
  // are the prototype's stroked marks *on* the sea, and it draws them in screen
  // space.)
  vec2 vGround = groundSpace(vWorld);

  if (uShowMask > 0.5) {
    vec4 dbg = maskDebugColor(m, sampleDry());
    finalColor = vec4(dbg.rgb * dbg.a, dbg.a);
    return;
  }

  // Signed distance from the coastline, in tile widths: positive out into the
  // water, negative into the land. Everything below is a function of this one
  // number, which is the whole reason the mask exists.
  float dist = (m.r - 0.5) * uNearSpan * 2.0;
  bool water = dist > 0.0;

  // On land, only the foam's short reach onto the beach has anything to draw.
  if (!water && (uShorelineFoam < 0.5 || -dist > uFoamWidth * uFoamLandReach)) discard;

  // --- §4.4b art dry mask --------------------------------------------------
  // Pixels of the painted tile art that are not plain water (a rock, a boat, a
  // dock, a hut, their reflections). Caustics and foam are drawn only on water,
  // so both are multiplied by what is left of this.
  float dry = sampleDry();

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // --- §4.1 sea body ------------------------------------------------------
  // World mode only; in settlement mode the painted watertile_*/
  // coastalwatertile_* art *is* the sea body and this term is always off.
  //
  // The two stops are the first two stops of WORLD_SEA_GRADIENT (the
  // SeaBackdrop's gradient, seaBackdrop.ts), so flipping this flag off is a
  // small change rather than a jarring one — and their linear midpoint
  // (#1a677f) lands within a couple of levels of that gradient's own middle
  // stop (#14657f), which is why a two-stop ramp reproduces a three-stop
  // gradient here.
  if (water && uSeaBody > 0.5) {
    float depth = smoothstep(0.0, 1.0, m.g);
    col = mix(uShallowColor, uDeepColor, depth);
    // Tainted water around a revealed wasted island mixes toward the same
    // shallow/deep pair the baked coastal-water art already uses, at the same
    // depth — so the shader's sea picks up exactly where that art's own
    // taint left off rather than blending in a third, unrelated colour.
    vec3 taintedCol = mix(uTaintShallowColor, uTaintDeepColor, depth);
    col = mix(col, taintedCol, taint);
    // One octave, not three. This is a very low-frequency mottle whose whole
    // job is that a large expanse of open water isn't a flat fill; the finer
    // octaves would cost the same each and be invisible under the waves and
    // foam drawn on top.
    float mottle = noise(vGround * uMottleScale) - 0.5;
    col += mottle * uSeaMottle;
    alpha = 1.0;
  }

  // Everything from here composites over what is already there, so carry it
  // premultiplied — one \`src + dst * (1 - srcA)\` per term.
  vec4 acc = vec4(col * alpha, alpha);

  // Tainted water in settlement mode. There the painted watertile_* art *is*
  // the sea body (the term above is off), so mixing the body colour alone
  // leaves plain blue tiles around a wasted island, and fading the caustics
  // out by taint below only bares that flat blue. Wash the taint colour over
  // the tile art instead, by the same field, so the sea darkens smoothly from
  // the tainted coast tiles out to open water.
  if (water && uSeaBody < 0.5 && taint > 0.0) {
    float depthT = smoothstep(0.0, 1.0, m.g);
    float wash = taint * uTaintWash;
    acc = vec4(mix(uTaintShallowColor, uTaintDeepColor, depthT) * wash, wash) + acc * (1.0 - wash);
  }


// --- §4.2 mid-water waves ----------------------------------------------
  // Suppressed near the coast by the mask's R channel: the continuous
  // successor to \`isNearLand\`, which is a hard per-hex boolean today and
  // leaves a visibly hexagonal hole in the wave field around every island.
  // The fade is deliberately wide — it is read out where the distance field is
  // coarsest, so a narrow one would show the mask's own texel stepping.
  if (water && uMidWaterWaves > 0.5) {
    if (uCaustics > 0.5) {
      // Close up, and kept off the shore. Running the ribbons right up to the
      // coastline puts two bright white patterns on top of each other in the one
      // place the eye is already reading an edge: the foam band stops looking
      // like the boundary of the water and starts looking like the brightest
      // part of a texture.
      //
      // How far off is decided per ribbon inside causticNet, not here — see
      // there. Off the far channel rather than the signed near one, since the
      // keep-off sits past where R saturates.
      float offshore = m.g * uFarReach;
      // Caustics read as sunlight through clear water, and tainted water
      // isn't clear — so the field is faded out by taint, multiplied with the
      // art dry mask rather than picking one.
      // Kept faintly rather than switched off: with the taint wash under them
      // a few dim ribbons stop tainted water reading as a flat fill.
      // Half as bright on a winter sea: full sun on clear shallows is a summer look.
      float quiet = (1.0 - dry) * (1.0 - 0.75 * taint) * (1.0 - 0.5 * uIce);

      // Three layers, dark to light, in that order: the shadows are depth *in*
      // the water, so both light nets draw over them, and the fine net is the
      // highlight on top of the coarse one.
      if (uCausticBlobs > 0.5) {
        float shade = blobField(vGround, uWaveTime, offshore) * uCausticBlobAlpha * quiet;
        if (shade > 0.004) {
          acc = vec4(uCausticBlobColor * shade, shade) + acc * (1.0 - shade);
        }
      }

      if (uCausticCoarse > 0.5) {
        float ribbon = causticNet(
          vGround, uWaveTime, offshore,
          uCausticScale, uCausticBands, uCausticWidth, 1.0, 0.0, 0.0
        ) * uCausticAlpha * quiet;
        if (ribbon > 0.004) {
          acc = vec4(uCausticColor * ribbon, ribbon) + acc * (1.0 - ribbon);
        }
      }

      if (uCausticFine > 0.5) {
        // Faster clock as well as a smaller field: a fine net drifting at the
        // coarse one's rate reads as one pattern that happens to have two
        // frequencies in it rather than as a second layer of water.
        float fine = causticNet(
          vGround, uWaveTime, offshore,
          uCausticFineScale, uCausticFineBands, uCausticFineWidth, 1.7, 11.0, uCausticFinePhase
        ) * uCausticFineAlpha * quiet;
        if (fine > 0.004) {
          acc = vec4(uCausticFineColor * fine, fine) + acc * (1.0 - fine);
        }
      }
    } else {
      float clearOfCoast = smoothstep(uWaveCoastFade.x, uWaveCoastFade.y, m.g);
      if (clearOfCoast > 0.004) {
        // Tainted crests mix toward the same ash grey-green the foam does —
        // white water breaking over a dead sea reads wrong, and a second,
        // separate wave-taint colour would just be one more thing to keep in
        // step with the foam's.
        vec3 crestColor = mix(uWaveColor, uTaintFoamColor, taint);
        float crest = waveField(vWorld, uWaveTime) * clearOfCoast * uWaveAlpha * mix(1.0, 0.4, taint);
        acc = vec4(crestColor * crest, crest) + acc * (1.0 - crest);
      }
    }
  }

  // --- §4.3 shoreline foam -----------------------------------------------
  //
  // Foam is not an outline. A band at a fixed offset from the coast reads as a
  // sticker; the two things that make it read as water are a ragged edge and a
  // surge, and both are here.
  //
  // Everything is a function of one *shore proximity* — 1 exactly on the
  // coastline, falling to 0 at uFoamWidth out into the water and at
  // uFoamWidth * uFoamLandReach into the land. Building it this way rather than
  // thresholding the signed distance directly is what keeps the band centred on
  // the coastline: the first version tested a plain 'd less than something', which is a
  // half-plane, so everything on the land side sat at full strength while the
  // water side got a sliver the edge noise then erased. Measured on screen it
  // put 0 pixels of foam on the water and 8 on the beach.
  //
  // Gated on the band's own widest possible outer edge — full surge, full
  // positive noise excursion — because past that \`shore\` is 0 and every one of
  // the four noise fields below is dead work. It was ungated, so a third of a
  // tile's worth of foam was costing four fbm-scale evaluations on every water
  // pixel of the viewport, and open sea is most of a settlement view. The bound
  // is deliberately loose (full surge, full noise) so it can never clip the band it is skipping.
  float foamReach = uFoamWidth * (1.0 + uFoamSurge) + uFoamNoise;
  // River mouths carry no foam: skip the block (and its noise) where the
  // field has fully suppressed it, and scale the result by what is left of it
  // in the fade-out ring below.
  float noFoam = sampleNoFoam();
  // How frozen the sea is here. Tainted water never is: the wasted lands have no winter.
  float freeze = uIce * (1.0 - smoothstep(0.1, 0.5, taint));
  if (uShorelineFoam > 0.5 && dist < foamReach && noFoam < 0.999) {
    // World-anchored, slowly drifting — the same reasoning as fog's cloud
    // field: anchored to the world rather than the screen, the pattern neither
    // stretches with world size nor slides out from under a camera pan.
    vec2 np = vGround * uFoamNoiseScale;

    // The band's width breathes, out of step along the coast so it laps rather
    // than pulsing as one ring. Two scales of de-synchronisation: one at about
    // seven hexes, which is the swell, and one at about one hex, which is the
    // individual lap.
    //
    // Deliberately *not* the mask's per-hex seed, which is what this used to
    // use. A per-hex value sampled with linear filtering is a step, and a step
    // in the surge phase is a step in the band's width: measured on screen the
    // foam ran at one width along a hex edge and 1.9x that (3.3x at the 90th
    // percentile) along the next, changing over the ~12px that one mask texel
    // interpolates across. That is why the band read as drawn rather than as
    // water — its only variation was per-hex and discontinuous.
    float surgePhase = uTime * uSurgeRate + (noise(np * 0.22) + noise(np * 1.6)) * 6.2831853;
    float width = uFoamWidth * (1.0 + uFoamSurge * sin(surgePhase));

    // Shore proximity: a *plateau* at 1 from the coastline out to
    // uFoamInner of the band, then a falloff to 0 at its edge. The plateau is
    // the point — a proximity that peaks at d = 0 and falls off both ways is a
    // knife edge only a sub-texel sliver of pixels ever sits on, and the edge
    // noise below then wobbles even that off the coastline. Measured on screen,
    // that version left 1-3px of foam on a 24px band.
    //
    // Asymmetric on purpose: foam belongs on the water, licking the beach
    // rather than covering it, so the land side gets uFoamLandReach of the
    // water side's reach and no plateau at all. In the settlement view that
    // land side is really drawn over the sand — the ground art is *below* the
    // mesh there, only the tall art in terrainTop is above it — so this is what
    // decides how far up the beach the foam runs.
    // The *outer* edge is displaced by noise; the inner one is not. Both tore
    // together in the first version — one displaced distance fed both ends — so
    // the band slid back and forth across the coastline instead of changing
    // shape, and displacing it enough to see was enough to lift its inner edge
    // off the tile edge. Held apart, the outer edge can be as ragged as it needs
    // to be while the inner one stays exactly on the coast, which is where the
    // whole signed-field design put it.
    //
    // Two octaves: the coarse one tears the boundary at the scale of a cove, the
    // fine one at the scale of the band's own width. uFoamNoise is in tile
    // widths — an absolute displacement rather than a fraction of the band — so
    // it is not scaled by the width.
    float edge = (fbm(np + uFoamWind * uTime) - 0.5) * 2.0
               + (noise(np * 4.0 + uFoamWind * uTime * 2.2) - 0.5);
    float reach = max(width + uFoamNoise * edge, width * uFoamInner + 0.001);

    float shore = dist >= 0.0
      ? 1.0 - smoothstep(width * uFoamInner, reach, dist)
      : 1.0 - smoothstep(0.0, width * uFoamLandReach, -dist);

    // Two tiers. The inner line is nearly opaque and hard against the shore —
    // it is what makes the coast read as wet. The outer lace is wider, fainter
    // and broken up by thresholded noise — it is what makes it read as foam.
    float inner = smoothstep(0.55, 0.95, shore);
    float lace = smoothstep(0.40, 0.72, fbm(np * 2.7 + uFoamWind * uTime * 1.6));
    // The lace starts at 0.12 of the proximity rather than 0.02. Near-white at
    // low alpha over navy is not faint foam, it is grey: measured, the tail of
    // the lace sat at (98,116,133) against water at (35,56,80) — nothing darker
    // than the water, but desaturated from 0.57 to 0.28, which reads as murk.
    // Cutting the tail and carrying the rest at a higher alpha keeps it blue-white.
    float outer = smoothstep(0.12, 0.55, shore) * lace;

    // Tainted foam mixes toward the same ash grey-green the crests do, and
    // dims a little further than they do — foam is brighter than open water
    // to begin with, so it needs more of a pull to stop reading as clean surf
    // against a dead coast.
    vec3 foamColor = mix(uFoamColor, uTaintFoamColor, taint);
    float foam = max(inner * uFoamAlpha.x, outer * uFoamAlpha.y) * mix(1.0, 0.55, taint) * (1.0 - noFoam) * (1.0 - dry) * (1.0 - freeze);
    acc = vec4(foamColor * foam, foam) + acc * (1.0 - foam);
  }

  // --- §4.4f coast ice ------------------------------------------------------
  // Last, over the ribbons and the foam. Open where the foam is too: round what
  // the tile art paints in the water, and off a river's mouth. Only near a
  // coast: past the last floe there is nothing to work out.
  if (freeze > 0.0 && water && m.g * uFarReach < uIceReach + 0.7 / uIceScale) {
    vec4 ice = uIcePlates > 0.5 ? coastIce(vGround, uWaveTime) : coastIceBand(vGround, m);
    ice *= freeze * (1.0 - dry) * (1.0 - noFoam);
    acc = ice + acc * (1.0 - ice.a);
  }

  if (acc.a < 0.004) discard;
  finalColor = acc;
}
`;
