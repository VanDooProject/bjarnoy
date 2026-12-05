// Fog v2's fragment shader, per docs/design/map-fog-v2.md §2.4. Written in
// Pixi's portable GL1/GL2-compatible convention — `in`/`out`, `texture()),
// and (critically) an output variable named exactly `finalColor` — with no
// `#version 300 es` pragma. Pixi's GlProgram only treats a shader as GLSL ES
// 300 if that pragma is literally present in the source; without it, Pixi's
// own addProgramDefines preprocessor macros this in/out/finalColor/texture()
// syntax down to WebGL1-compatible GLSL (varying/gl_FragColor/texture2D) for
// contexts that need it, and leaves it untouched where GLSL ES 300 is
// natively supported. `finalColor` isn't an arbitrary choice: it's the exact
// name Pixi's own macro layer expects (`#define finalColor gl_FragColor`) —
// any other name leaves a stray `out` declaration that fails to compile.
//
// The mask/noise/army/edge math lives in ONE pass, FOG_FIELD_FRAGMENT, run by
// FogField into a world-anchored render texture: R = out-of-sight (dark)
// tier alpha, G = unknown (white mist) tier alpha. The mist is a cheap stage
// quad (FogMaskLayer, FOG_COMPOSITE_FRAGMENT) that samples that texture and
// tints it with the constant uUnexploredColor. The dark tier is not drawn as
// an overlay at all: FogDesaturateFilter (FOG_DESATURATE_FRAGMENT) samples
// the same field and desaturates / dims what is under the markers where R is
// set. Both read the field through one shared snippet (FOG_FIELD_SAMPLE_GLSL).
//
// §1c's live army-granted vision: `uArmyVisionSources` is a small, bounded
// (MAX_ARMY_VISION_SOURCES) array of world-space points, uploaded fresh every
// frame from HexMapRenderer's already-computed live army render positions
// (FogField.setArmyVisionSources) — never written into `uMask`/`uMaskPrev`
// themselves, so an army in transit never busts the server's cached PNG (see
// FogMaskService's own remarks on why §1c stays shader-only). The troop writes
// its own pair of ramps (`armyRamps` below) in the mask's own units — 0 at the
// troop, 1 far away, one ramp per channel — and takes the min() with the
// mask's R/G before edgeBand()/tierAlpha run, so the troop's clearing is shaped
// by exactly the same edge window, noise displacement, softness and wisps as
// the village's. Only the ramp widths differ: the troop's margins are much
// narrower than the village's 14/2, so its edge is the village look at a
// smaller scale. Distance is hex-euclidean (world offset divided by
// uArmyHexSize, so every neighbouring hex is exactly 1 away), the same metric
// as demoFogMask.ts's ringDistance/hexEuclideanDistance, so the clearing is
// the same flat ellipse on screen as the village's rather than a world-unit
// circle.
//
// --- Why the edge noise displaces the ramp, not the sample UV -------------
//
// §2.4's pseudocode sketches the organic edge as a *UV* warp: sample the
// mask at `maskUV + noise`. Implemented literally that is, measurably, a
// no-op. The mask's unknown ramp was `UNKNOWN_MARGIN_HEXES` = 10 hexes wide
// at the time, spanning ~0.2 of the mask texture in UV; a warp amplitude
// small enough to be safe there (the shipped value was 0.006 UV ≈ 0.4 hex)
// moves the sample point by ~4% of the ramp, i.e. changes the fog's opacity
// by ~4%.
// Nothing about that is visible, animated or not — which is also why the
// `warp` and `drift` debug toggles looked like they did nothing.
//
// So the noise is applied where the visible quantity actually lives: to the
// *ramp value itself*, in ramp units, where an amplitude is directly
// readable as "this edge wobbles by N hexes." The safety property §2.4
// wanted from the UV formulation — that jitter can never push a value past
// its own ramp's endpoints, v1's bug class where black fog bled into the
// player's own realm — is kept explicitly instead of structurally, by
// `edgeBand()` below: the noise is windowed to zero at both ends of the
// ramp, so a fully-explored texel (0) can never be nudged into fog and a
// fully-unknown one (1) can never be thinned out of it.
//
// That windowing is also what keeps the deep mist exactly as opaque as it
// is today — the organic, drifting, cloudy behaviour is confined to the
// vision edge, which is the only place it belongs.
//
// --- Why the edge used to read as an ellipse, and how A+B breaks it --------
//
// The mask's ramps are euclidean distance in hex units, and the map is drawn
// squashed (TILE_H < TILE_W), so every contour is a flat ellipse on screen.
// Three things kept the edge from reading as anything else: the dark ramp was
// only 2 hexes wide, so a displacement of a hex or so covered most of it and
// the window it acts in was tiny; the mist's outer noise reach was one fixed
// ramp value everywhere, so its outermost contour was a clean ellipse however
// ragged the inside was; and the only per-hex variation was a hash, which is
// grain, not shape.
//
// A: the mask's B channel is now a smooth baked lump (fogLump.ts), a value
// that is constant over a hex or two and different between lumps, so it pushes
// the edge in or out by whole lumps of terrain, the same in every frame.
// B: the clouds are domain-warped (fbm sampled at a coordinate that is itself
// displaced by a coarse fbm) so the drifting displacement has swirls and
// pinches instead of round blobs. Both displace the ramp by the same
// amplitude (uEdgeNoise), summed. The dark ramp is 4 hexes wide so there is
// room for that displacement, and the mist's fade is only 2.6 hexes wide
// (UNKNOWN_EDGE) so the lumps read as a ragged edge rather than a gradient.
// The outer reach is pulled in by up to 4 hexes where the lump / second cloud
// layer is high: the noise window closes earlier in some directions, so the
// mist's outermost contour is no longer one ellipse. The reach only ever
// shrinks, so FOG_MIST_OPAQUE_AT_RAMP (terrain culling, derived from
// NOISE_REACH[0]) stays a valid bound.

import { NOISE_LATTICE_GLSL } from '../shaderNoise';
import { EDGE_NOISE_FADE_RAMP } from './fogRamp';
import { UNKNOWN_TEXEL } from './fogChunks';

/**
 * UNKNOWN_TEXEL as a GLSL vec4 — what the field shader reads where no mask covers the ground. Derived from the one
 * definition the chunk stitcher fills unfetched chunks with, so ground past the window and an unfetched chunk inside it
 * read the same: both tiers on (unknown ⊆ out of sight). A different default here drew a hard seam in the dark tier
 * along the window's edge.
 */
export const UNKNOWN_TEXEL_GLSL = `vec4(${UNKNOWN_TEXEL.map((c) => (c / 255).toFixed(4)).join(', ')})`;

export const FOG_VERTEX = `
in vec2 aPosition;
in vec2 aUV;

out vec2 vUV;

void main() {
  vUV = aUV;
  // Positions are already in clip space (see fullscreenGeometry in FogMaskLayer.ts) — this
  // mesh always covers the whole viewport, independent of camera/world
  // transforms, so there is no projection/world matrix to apply.
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

/**
 * Upper bound on live army sources composited into the fog shader per frame
 * — see FOG_FRAGMENT's `uArmyVisionSources` array. "A handful of entries —
 * current armies in transit" per §1c; a real GLSL array needs a fixed
 * compile-time size, and 8 is comfortably above what a single settlement
 * view or world map would ever show moving at once. With guild shared vision (§1a) it can be exceeded:
 * FogField.setArmyVisionSources then keeps the sources nearest the camera.
 */
export const MAX_ARMY_VISION_SOURCES = 8;

export const FOG_FIELD_FRAGMENT = `
precision highp float;

in vec2 vUV;
out vec4 finalColor;

uniform sampler2D uMask;
uniform sampler2D uMaskPrev;
// The whole-world coarse mask (fog-overview endpoint): read wherever the chunk
// window has no data, blended in over the window's outer WINDOW_BLEND_TEXELS.
uniform sampler2D uMaskOverview;

uniform float uMaskBlend;
// The world rectangle this render covers: vUV (0..1, top-down) maps onto it.
uniform vec2 uFieldOrigin;
uniform vec2 uFieldSize;
uniform vec2 uWorldToMaskScale;
uniform vec2 uWorldToMaskOffset;
// The placement uMaskPrev was uploaded with: the mask is a chunk window that
// moves with the camera, so the texture being faded out generally sits at a
// different place than the one fading in (see FogField.setMaskTexture).
uniform vec2 uWorldToMaskScalePrev;
uniform vec2 uWorldToMaskOffsetPrev;
// The overview's own placement; uHasOverview stays 0 until one is set.
uniform vec2 uWorldToOverviewScale;
uniform vec2 uWorldToOverviewOffset;
uniform float uHasOverview;
// Texel size of the window uMask / uMaskPrev hold, to measure the distance to
// the window's edge in texels.
uniform vec2 uMaskTexels;
uniform vec2 uMaskTexelsPrev;
// Where each tier's ramp turns over, in ramp units (0 = at the ring, 1 = the
// generator's full margin — 14 hexes for unknown, 4 for out-of-sight). x is
// where the tier starts showing at all, y where it saturates.
uniform vec2 uUnknownEdge;
uniform vec2 uOutOfSightEdge;
// Per-tier amplitude, in ramp units, of the displacement by the drifting cloud
// field and by the mask's baked lump (B), which share it. See the file header
// for why these displace the ramp rather than the sample UV.
uniform vec2 uEdgeNoise;
// Per-tier strength of the density thinning applied on top of the threshold
// displacement — see tierAlpha().
uniform vec2 uEdgeSoftness;
// Per-tier ramp value at which the noise starts tapering off, reaching zero
// at 1.0. Deliberately independent of where the tier's opacity saturates —
// see edgeBand().
uniform vec2 uNoiseReach;
// How far (ramp units of the mist) the mist's noise window may be pulled in where the lump / cloud field is high.
uniform float uMistPullIn;
// Reciprocal of the largest noise octave's feature size, in world units —
// the fog's cloud structure is anchored to the *world*, not to the mask
// texture, so it neither scales with world radius (a bigger world would
// otherwise stretch every billow) nor slides around under a camera pan.
uniform float uNoiseScale;
uniform float uTime;
uniform vec2 uWind;
// §2.8 debug flags — real functional toggles (FogDebugPanel), not cosmetic.
// uShowRaw bypasses the edge shaping and tier compositing entirely, for
// inspecting the fetched mask texture itself (chunk-stitching seams, once
// §3's chunking lands).
uniform float uShowRaw;
// uShowEffective is uShowRaw's complement: it dumps the mask channels right
// after the army-vision ramps below have been min()'d in, so it's the
// one debug view that can show a troop's live contribution to fog (uShowRaw
// returns before that reveal ever runs, so it never can).
uniform float uShowEffective;
// §1c's live army vision — see this file's header comment. Only the first
// uArmyVisionCount entries of uArmyVisionSources are read (world units, the
// same space the world position below is computed in). uArmyHexSize is the
// world-unit size of one hex step along x and y, which turns a world offset
// into the hex-euclidean distance used by armyRamps. uArmyVisionRadii[i] is
// source i's own vision radius in hexes (ArmyResponse.visionRadius: the
// best-sighted unit type plus Odin's Ravens). uArmyRamp is
// (blackOffset, blackMargin, whiteOffset, whiteMargin), all in hexes and
// relative to a source's own radius, so one set of ramp widths serves every
// army whatever it sees.
uniform vec2 uArmyVisionSources[${MAX_ARMY_VISION_SOURCES}];
uniform float uArmyVisionRadii[${MAX_ARMY_VISION_SOURCES}];
uniform float uArmyVisionCount;
uniform vec2 uArmyHexSize;
uniform vec4 uArmyRamp;

// Value noise (hash + smooth interpolation) from shaderNoise.ts: the lattice
// values are a texture lookup, because a float ALU hash is not bit-stable on
// Mali GPUs and seams the noise.
${NOISE_LATTICE_GLSL}
// Three octaves, normalised back to roughly 0..1. A single octave of value
// noise reads as smooth blobs — recognisably procedural; the octaves are
// what give the edge the frayed, wispy silhouette a hex-ring distance field
// has none of, each one adding detail at half the scale of the last.
//
// Three, not more, because octaves cost the same each and are worth less
// each: the fourth carries 1/16 of the amplitude and the fifth 1/32, at a
// scale finer than the mask texel grid the whole field is displacing. This
// is the hot path — cloud() evaluates fbm() twice per pixel on a
// full-viewport quad, drawn once per tier (§4), so an octave is 4 noise()
// calls over the whole viewport every frame. An octave that cannot be seen
// is not free detail, it is a quarter of the noise budget. #168 trimmed the
// fourth octave on main for the same reason, arriving here independently.
float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * noise(p);
    p *= 2.03;
    amp *= 0.5;
  }
  return sum / 0.875;
}

// The haze layer's cheaper cousin. It only feeds tierAlpha's density term —
// a soft, broad thinning — where the fine octaves are invisible but cost the
// same as the coarse ones. Half the noise evaluations of fbm() for a term
// nothing can see the detail of.
float fbmCoarse(vec2 p) {
  float sum = noise(p) * 0.5;
  sum += noise(p * 2.03) * 0.25;
  return sum / 0.75;
}

/**
 * The drifting cloud field, in world space: a domain-warped one (x) that drives the edge displacement and a broader,
 * cheaper layer (y) that drives the density thinning and the outer pull-in. Both drift the same way at different speeds,
 * which is what keeps them from reading as one rigid sheet sliding across the map: parallax, the way two layers of
 * real cloud at different altitudes move with the same wind. The warp (a coarse fbm displacing the coordinate x samples)
 * is what gives x swirls and pinches instead of round blobs.
 *
 * Note the sign. The drift offset is added to the sample *coordinate*, so a positive uWind moves the pattern in the
 * negative world direction: the wind vector points where the fog comes from, not where it goes. Flip uWind to reverse
 * it; do not flip these terms individually, or the two layers separate again.
 */
vec2 cloudLayers(vec2 world) {
  vec2 p = world * uNoiseScale;
  vec2 drift = uTime * uWind;
  vec2 q = p * 1.5 + drift;
  vec2 warp = vec2(fbmCoarse(q * 0.8 + vec2(3.1, 7.7)), fbmCoarse(q * 0.8 + vec2(11.3, 1.9))) - 0.5;
  return vec2(fbm(q + warp * 2.2), fbmCoarse(p * 1.9 + drift * 0.55));
}

/**
 * How much of the edge noise is allowed to act at a given ramp value: full
 * strength through the middle of the ramp, tapering to exactly zero at both
 * endpoints. The taper to zero is what makes the displacement safe — see
 * the file header.
 *
 * The outer taper starts at reach, not at the tier's own saturation point
 * (edge.y), because the two want different things. Opacity has to climb
 * fairly promptly — every hex it spends still translucent is a hex of bare
 * terrain showing through the mist. The noise wants to keep acting well
 * past that, thinning ground that is otherwise solid mist, because that is
 * where the outermost wisps and detached banks come from. Tying them
 * together forces a choice between a wide fluffy edge and a mist that
 * actually covers.
 *
 * It also *ends* before the ramp does. That is what gives the renderer a
 * radius past which the mist is provably opaque — the one thing that lets
 * terrain drawing stop somewhere defensible instead of at a guessed margin,
 * and the difference is measurable: culling on the ramp's full width rather
 * than on where this window shuts costs about 30ms a frame on a
 * software-rendered runner.
 */
float edgeBand(float raw, float low, float reach) {
  return smoothstep(0.0, low, raw) * (1.0 - smoothstep(reach, reach + ${EDGE_NOISE_FADE_RAMP}, raw));
}

/**
 * One tier's opacity: the baked distance ramp, displaced by the drifting cloud and the mask's baked lump (§2.2's B
 * channel: smooth, so the edge is pushed in or out by whole lumps of a hex or two, the same in every frame), then
 * remapped onto the tier's own window.
 *
 * The displacement is what removes the hexagonal banding the raw mask has: the ramp's contours are ellipses (or, in
 * the old step-count form, hexagons) and the fog boundary inherits their regular shape. An amplitude of more than one
 * hex scrambles those rings into a boundary with no preferred direction left.
 */
float tierAlpha(
  float raw,
  vec2 edge,
  float band,
  float noiseAmp,
  float softness,
  vec2 clouds,
  float lump
) {
  float displaced = raw + ((clouds.x - 0.5) + (lump - 0.5)) * noiseAmp * band;
  float alpha = smoothstep(edge.x, edge.y, displaced);

  // Displacing the threshold alone gives a *hard* edge, however irregular
  // its shape: every pixel is on one side of the ramp or the other, and the
  // transition is only as gradual as the ramp is wide. Real fog also just
  // gets thinner in places. So thin the result by a second, independent
  // cloud layer, windowed to the same band — a multiplicative density term
  // rather than another displacement, which is what puts soft gradients
  // inside the frayed silhouette instead of only at its outline.
  return alpha * (1.0 - softness * band * (1.0 - clouds.y));
}

/**
 * §1c's troop ramps at a world-space point, in the mask's own units: x is the
 * unknown (white) ramp, y the out-of-sight (black) ramp — 0 where the troop
 * clears the fog, 1 where it does not, linear in between over the margin
 * given in uArmyRamp. The distance d is the hex-euclidean distance to a
 * live source (world offset divided by uArmyHexSize) less that source's own
 * vision radius, so a neighbouring hex is 1 away and the clearing is a flat
 * ellipse on screen like the village's. The most revealing source wins (min
 * over the sources' ramps, each with its own radius), so two
 * armies standing close together read as one unbroken clearing. With no
 * sources the result is vec2(1.0), which min() against the mask leaves
 * untouched.
 */
vec2 armyRamps(vec2 world) {
  if (uArmyVisionCount < 0.5) return vec2(1.0);
  vec2 ramps = vec2(1.0);
  for (int i = 0; i < ${MAX_ARMY_VISION_SOURCES}; i++) {
    if (float(i) >= uArmyVisionCount) break;
    float d = length((world - uArmyVisionSources[i]) / uArmyHexSize) - uArmyVisionRadii[i];
    ramps = min(ramps, clamp(vec2((d - uArmyRamp.z) / uArmyRamp.w, (d - uArmyRamp.x) / uArmyRamp.y), 0.0, 1.0));
  }
  return ramps;
}

// Outside the chunk window the whole-world overview stands in (blended over
// the window's outer WINDOW_BLEND_TEXELS so there is no hard edge); where there
// is no overview (demo mode, before its first fetch) or it doesn't cover the
// ground either, it reads as "never scouted", exactly like an unfetched chunk
// inside the window (UNKNOWN_TEXEL) — never a leak, always correct, per
// map-fog-v2.md §3's missing-chunk-default rule.
const float WINDOW_BLEND_TEXELS = 16.0;

vec4 sampleOverview(vec2 world) {
  if (uHasOverview < 0.5) return ${UNKNOWN_TEXEL_GLSL};
  vec2 uv = world * uWorldToOverviewScale + uWorldToOverviewOffset;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return ${UNKNOWN_TEXEL_GLSL};
  return texture(uMaskOverview, uv);
}

// texels from uv to the window's nearest edge (negative outside)
vec4 sampleMask(sampler2D tex, vec2 uv, vec2 texels, vec2 world) {
  vec2 inside = min(uv, 1.0 - uv) * texels;
  float edge = min(inside.x, inside.y);
  if (edge >= WINDOW_BLEND_TEXELS) return texture(tex, uv);
  if (uHasOverview < 0.5) return edge >= 0.0 ? texture(tex, uv) : ${UNKNOWN_TEXEL_GLSL};
  vec4 overview = sampleOverview(world);
  if (edge <= 0.0) return overview;
  return mix(overview, texture(tex, uv), smoothstep(0.0, WINDOW_BLEND_TEXELS, edge));
}

void main() {
  vec2 world = uFieldOrigin + vUV * uFieldSize;
  vec2 maskUV = world * uWorldToMaskScale + uWorldToMaskOffset;

  if (uShowRaw > 0.5) {
    finalColor = sampleMask(uMask, maskUV, uMaskTexels, world);
    return;
  }

  // uMaskPrev only matters while a reveal cross-fade is actually running
  // (§2.6), which is a few hundred milliseconds after a mask swap and never
  // again — the steady state is uMaskBlend == 1, where the mix is the
  // identity and the second fetch is a texture read thrown away.
  vec4 m = sampleMask(uMask, maskUV, uMaskTexels, world);
  if (uMaskBlend < 1.0) {
    vec2 maskUVPrev = world * uWorldToMaskScalePrev + uWorldToMaskOffsetPrev;
    m = mix(sampleMask(uMaskPrev, maskUVPrev, uMaskTexelsPrev, world), m, uMaskBlend);
  }

  // §1c: a live army's real-time vision only ever reveals — min() with the
  // troop's own ramps (armyRamps) pulls each channel toward 0 (fully
  // explored/visible), never pushes it up, and it is applied to the blended
  // mask above, so it can't leak into what gets cross-faded from/to on the
  // next mask swap. Applied before the tier/band selection below so the
  // troop's ramp opens the edge-noise window exactly like the village's.
  vec2 army = armyRamps(world);
  m.r = min(m.r, army.x);
  m.g = min(m.g, army.y);

  // uShowEffective dumps right here — after the troop ramps above have landed
  // but before tier/band selection reshapes it into an edge.
  if (uShowEffective > 0.5) {
    finalColor = vec4(m.r, m.g, m.b, 1.0);
    return;
  }

  // The dark tier is a full underlay, deliberately unmasked by the mist —
  // see §1's "the two tiers are nested, not adjacent": never-scouted ground
  // is also out of sight, so wherever the mist applies the desaturation
  // applies too, and the mist quad above simply covers it up where it is
  // opaque. Masking this by 1 minus the mist, or bounding it to the explored
  // ring, deletes the underlay — §1 says why not.
  float rawDark = m.g;
  float rawMist = m.r;
  float bandDark = edgeBand(rawDark, uOutOfSightEdge.x, uNoiseReach.y);
  // Gates the cloud evaluation with the widest reach; the outer pull-in below only ever shrinks it.
  float bandMist = edgeBand(rawMist, uUnknownEdge.x, uNoiseReach.x);

  // Everything the cloud field feeds is multiplied by band, which is zero
  // across solid mist and across clear ground alike — most of any frame.
  // Skipping it there is declining to do work with no effect: two
  // multi-octave fbm evaluations, tens of lattice reads per pixel.
  vec2 clouds = vec2(0.5, 1.0); // neutral: no displacement, no thinning
  if (bandDark > 0.0 || bandMist > 0.0) {
    clouds = cloudLayers(world);
  }

  // Outer mist edge: the noise window may close earlier than uNoiseReach.x where the lump / thinning layer is high,
  // never later, so the radius past which the mist is guaranteed opaque (FOG_MIST_OPAQUE_AT_RAMP, terrain culling) holds.
  float n = mix(m.b, clouds.y, 0.5);
  float pull = uMistPullIn * smoothstep(0.3, 0.7, n);
  float reach = max(uNoiseReach.x - pull, uUnknownEdge.y + 0.02);
  bandMist = edgeBand(rawMist, uUnknownEdge.x, reach);

  float alphaDark = tierAlpha(rawDark, uOutOfSightEdge, bandDark, uEdgeNoise.y, uEdgeSoftness.y, clouds, m.b);
  float alphaMist = tierAlpha(rawMist, uUnknownEdge, bandMist, uEdgeNoise.x, uEdgeSoftness.x, clouds, m.b);
  finalColor = vec4(alphaDark, alphaMist, 0.0, 1.0);
}
`;

/**
 * The one reading of the fog field, shared by everything that draws from it (the mist composite below and
 * FogDesaturateFilter's FOG_DESATURATE_FRAGMENT): the field's two snapshots (FogField keeps the previous and the newest
 * drift render), each with the world rect it was rendered for, the weight of snapshot B in the mix (0 = only A, 1 = only B),
 * and the screen -> world inputs. `fogFieldAt(screen)` returns R = dark tier alpha, G = mist alpha (or the debug view's RGB).
 */
export const FOG_FIELD_SAMPLE_GLSL = `
uniform sampler2D uFieldA;
uniform sampler2D uFieldB;
uniform vec2 uViewport;
uniform vec2 uCameraPos;
uniform float uZoom;
uniform vec2 uFieldOriginA;
uniform vec2 uFieldSizeA;
uniform vec2 uFieldOriginB;
uniform vec2 uFieldSizeB;
uniform float uFieldBlendB;

// The field is drawn through a clip-space quad, so its first texel row is its bottom edge: flip v.
vec4 sampleField(sampler2D field, vec2 origin, vec2 size, vec2 world) {
  vec2 f = (world - origin) / size;
  return texture(field, vec2(f.x, 1.0 - f.y));
}

// The field at a screen position (CSS pixels, top-down, the space uViewport is in).
vec4 fogFieldAt(vec2 screen) {
  vec2 world = (screen - uViewport * 0.5) / uZoom + uCameraPos;
  // Each snapshot is sampled at this pixel's world position through its own rect (the anchor can differ between them).
  // Outside the blend only one of them is fetched.
  if (uFieldBlendB <= 0.0) {
    return sampleField(uFieldA, uFieldOriginA, uFieldSizeA, world);
  }
  if (uFieldBlendB >= 1.0) {
    return sampleField(uFieldB, uFieldOriginB, uFieldSizeB, world);
  }
  return mix(
    sampleField(uFieldA, uFieldOriginA, uFieldSizeA, world),
    sampleField(uFieldB, uFieldOriginB, uFieldSizeB, world),
    uFieldBlendB
  );
}
`;

/**
 * The mist quad's fragment shader: samples the field texture (FogField) at the pixel's world position and tints the
 * mist alpha (G) with its constant colour, premultiplied. The debug views (raw / effective mask) are written
 * straight into the field's RGB by FOG_FIELD_FRAGMENT and shown as-is.
 */
export const FOG_COMPOSITE_FRAGMENT = `
precision highp float;

in vec2 vUV;
out vec4 finalColor;

${FOG_FIELD_SAMPLE_GLSL}
uniform float uDebugView;
uniform vec3 uUnexploredColor;

void main() {
  vec4 field = fogFieldAt(vUV * uViewport);
  if (uDebugView > 0.5) {
    finalColor = vec4(field.rgb, 1.0);
    return;
  }
  finalColor = vec4(uUnexploredColor * field.g, field.g);
}
`;

/**
 * The dark tier's look, as a Pixi filter over everything under the markers (FogDesaturateFilter): where the field's R
 * (dark tier alpha) is set the picture is greyed instead of covered. Bright tones (sand, foam, snow) are first pulled
 * toward mid grey, so greying does not turn them into light bands, then desaturated by uDesat, dimmed by uDarken and
 * given a slight cool tint. The bright pull and desaturation follow 1 - (1 - aDark)^uSatRamp, so a band of land just past
 * the edge of sight is already grey rather than a murky half-desaturated green; the dimming and tint follow aDark. Where the canvas is transparent (the settlement view's CSS mist backdrop shows through) the old dark tint is added, so
 * the tier stays visible there too.
 *
 * Pixi hands a filter a premultiplied input and wants a premultiplied output. The screen position comes from the
 * filter's own uniforms: uOutputFrame.xy + vTextureCoord * uInputSize.xy is the pixel's position in the output target,
 * which is the renderer's screen (FogDesaturateFilter's filterArea is the screen rectangle), the same space the composite
 * reads the field in.
 */
export const FOG_DESATURATE_FRAGMENT = `
precision highp float;

in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uOutputFrame;

${FOG_FIELD_SAMPLE_GLSL}
uniform float uDesat;
uniform float uPull;
uniform float uDarken;
uniform vec3 uScoutedColor;
uniform float uSatRamp;

const vec3 LUMA = vec3(0.299, 0.587, 0.114);
// Luminance above which tones are pulled toward the knee.
const float KNEE = 0.45;
const float TRANSPARENT_TINT_ALPHA = 0.6;

void main() {
  vec4 tex = texture(uTexture, vTextureCoord);
  vec2 screen = uOutputFrame.xy + vTextureCoord * uInputSize.xy;
  float aDark = fogFieldAt(screen).r;

  vec3 c = tex.rgb / max(tex.a, 1e-4);
  float lum = dot(c, LUMA);
  // Colour goes faster than light: the greying follows an eased ramp that reaches full strength sooner past the edge of
  // sight (uSatRamp = 1 is linear), while the dimming and tint below stay on the plain ramp.
  float aSat = 1.0 - pow(clamp(1.0 - aDark, 0.0, 1.0), uSatRamp);
  float pulled = lum > KNEE ? KNEE + (lum - KNEE) * (1.0 - uPull) : lum;
  vec3 t = c * (mix(lum, pulled, aSat) / max(lum, 1e-3));
  float lt = dot(t, LUMA);
  vec3 g = mix(t, vec3(lt), aSat * uDesat);
  g *= 1.0 - uDarken * aDark;
  c = mix(g, g * vec3(0.93, 0.98, 1.06), aDark);

  float k = aDark * TRANSPARENT_TINT_ALPHA;
  finalColor = vec4(c * tex.a, tex.a) + (1.0 - tex.a) * vec4(uScoutedColor * k, k);
}
`;
