// The scan behind src/shared/terrain-checksum-golden.json: SHA-256 digests of the
// terrain letters, orientation indices and variant digits of every hex on a coarse
// lattice over the whole default world. Shared by the fixture generator
// (scripts/regen-goldens/terrain-checksum-golden.ts) and the parity test
// (terrainChecksum.golden.test.ts); the backend's TerrainSamplerParityTests and
// TileFeatureTests walk the same lattice in C#. Test support only — nothing in the
// game imports this.
import { hexDistance } from '../../hex/coords';
import { TILE_ORIENTATIONS } from '../types';
import { DEFAULT_GENERATION, MOUNTAIN_GEN_V1, forestKindAt, orientationAt, terrainAt, variantAt } from '../worldGenerator';

/** Hexes with |q|, |r| <= extent inside the default world disc (radius 4000), every `stride`-th q and r, q-major. */
export const CHECKSUM_SCAN = { extent: 4000, stride: 20 } as const;

export interface TerrainChecksums {
  terrain: string;
  orientation: string;
  variant: string;
  /** Biome letter (t/b/m) of every living forest hex, `-` for any other terrain. */
  forestKind: string;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function terrainChecksums(seed: number): Promise<TerrainChecksums> {
  // The checksum fixture is a version-1 world: a world keeps the mountain rule it was created with.
  const world = { seed, generation: { ...DEFAULT_GENERATION, mountainGenVersion: MOUNTAIN_GEN_V1 } };
  const { extent, stride } = CHECKSUM_SCAN;
  const origin = { q: 0, r: 0 };
  const terrain: string[] = [];
  const orientation: string[] = [];
  const variant: string[] = [];
  const forestKind: string[] = [];
  for (let q = -extent; q <= extent; q += stride) {
    for (let r = -extent; r <= extent; r += stride) {
      if (hexDistance(origin, { q, r }) > DEFAULT_GENERATION.worldRadius) continue;
      const t = terrainAt(q, r, world);
      terrain.push(t[0]);
      orientation.push(String(TILE_ORIENTATIONS.indexOf(orientationAt(q, r, world))));
      // The backend's VariantAt has no coastal-water weighting (sea is always variant 0);
      // the frontend's variantAt does, so compare land only and pin sea to 0.
      variant.push(String(t === 'sea' ? 0 : variantAt(q, r, world)));
      forestKind.push(t === 'forest' ? forestKindAt(q, r, seed)[0] : '-');
    }
  }
  return {
    terrain: await sha256(terrain.join('')),
    orientation: await sha256(orientation.join('')),
    variant: await sha256(variant.join('')),
    forestKind: await sha256(forestKind.join('')),
  };
}
