// The standalone, backend-free world the showcase page and the Premium docs page mount the real world map against: the whole
// default archipelago plus a built-up village (with wildlife camps) on the island nearest the origin.
import { markRaw } from 'vue';
import { hexDistance } from '../hex/coords';
import { WorldModel } from '../map/WorldModel';
import { DEFAULT_GENERATION, enumerateIslands } from '../map/worldGenerator';
import { buildShowcaseVillage } from './showcaseVillage';

// A fixed, known-good archipelago rather than a fresh roll on every page load.
// Picked by scoring 3000 seeds (20260000..20262999) on the "one view" frame, then
// moved on by hand when the river generator started meandering and again when rivers got more mouths and left the shore: its
// island frames a big bog lake and moss land, a village between the rivers and
// the coast (with a harbour), a giant mountain and a sand coast.
export const DEFAULT_SEED = 20261831;
// The whole default world: islands are ~150 hexes across and ~100+ apart, so a
// small disc around the origin is usually open sea. Listing the labels costs
// nothing like DEMO_MASK_RADIUS's fog mask (this page never fogs — see
// `buildShowcase` below, the village belongs to its own owner id, never the "showcase" player id).
const SHOWCASE_RADIUS = DEFAULT_GENERATION.worldRadius;
export const PLAYER_ID = 'showcase';

/**
 * One model per seed, shared by both map frames: the whole archipelago (its
 * labels cost nothing like DEMO_MASK_RADIUS's fog mask) plus a built-up village
 * on the island nearest the origin (where the world-mode camera starts), so the
 * hero map and the "one view" frame show the same place at two zooms. Building
 * the world once also halves the (whole-world) island enumeration.
 */
export function buildShowcase(worldSeed: number) {
  const model = new WorldModel(worldSeed);
  const islands = enumerateIslands({ seed: worldSeed, generation: DEFAULT_GENERATION }, SHOWCASE_RADIUS);
  model.setIslands(islands);
  const nearest = islands.reduce<(typeof islands)[number] | undefined>(
    (best, island) =>
      !best || hexDistance({ q: 0, r: 0 }, island) < hexDistance({ q: 0, r: 0 }, best) ? island : best,
    undefined,
  );
  const { frameCenter: center } = buildShowcaseVillage(model, nearest ?? { q: 0, r: 0 }, worldSeed);
  // `markRaw`: same reasoning as stores/world.ts's own model — a plain class
  // meant to be read directly by the renderer, not walked by Vue's reactivity
  // proxy on every tile access.
  return { model: markRaw(model), center };
}

