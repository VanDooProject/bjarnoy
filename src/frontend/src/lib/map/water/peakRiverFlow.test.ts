// The peak mountains' water looks (spring and tarn outflows, waterfall pools, gorges) draw their own base under the river
// hex they stand on. The river flow shader animates that stream only when the base has a river mask, and the flow solved on
// it runs towards the out edge the generator gave the river tile.
import { describe, expect, it } from 'vitest';
import { hexesInRadius } from '../../hex/coords';
import { peakArtFamily } from '../peakPieces';
import { topFaceEdgeIndex } from '../riverPath';
import { WorldModel } from '../WorldModel';
import { DEFAULT_GENERATION, GENERATION_V2 } from '../worldGenerator';
import { riverFrameInput, vendoredArt } from './riverArtFixture';
import { hasRiverWater } from './riverMaskCore';
import { computeRiverFlow } from './riverFlow';

/** Seeds whose landfall islands place spring, tarn and waterfall looks between them. */
const SEEDS = [1, 2, 4, 8, 12];

describe.skipIf(!vendoredArt)('river flow on the peak water bases of generated islands', () => {
  it('flows towards the river tile\'s out edge on every water base the generator places', async () => {
    const families = new Set<string>();
    for (const seed of SEEDS) {
      const model = new WorldModel(seed, { ...DEFAULT_GENERATION, generationVersion: GENERATION_V2 });
      const near = model.findLandfall({ q: 0, r: 0 })!;
      model.placeGiantsForIsland(near, seed);
      for (const c of hexesInRadius(near, 40)) {
        const base = model.peakCoverageAt(c)?.base;
        const river = model.getRiverTile(c.q, c.r);
        if (!base || !river?.outDirection) continue;
        const family = peakArtFamily(base.family)!;
        const name = `${family}_${base.orientation}_base`;
        families.add(family.split('_')[0]!);
        expect(hasRiverWater(name), name).toBe(true);
        const f = await riverFrameInput(name);
        const outEdge = topFaceEdgeIndex(river.outDirection);
        const flow = computeRiverFlow({ ...f, inEdges: river.inDirections.map(topFaceEdgeIndex), outEdge });
        // Mean cosine between the flow and the direction from the hex centre to the out edge's midpoint, over the flowing water.
        const cx = f.polygon.reduce((t, p) => t + p.x / 6, 0);
        const cy = f.polygon.reduce((t, p) => t + p.y / 6, 0);
        const a = f.polygon[outEdge]!;
        const b = f.polygon[(outEdge + 1) % 6]!;
        const tx = (a.x + b.x) / 2 - cx;
        const ty = (a.y + b.y) / 2 - cy;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < f.cw * f.ch; i++) {
          if (flow[i * 4 + 3] !== 255 || flow[i * 4 + 2]! <= 128) continue;
          const dx = (flow[i * 4]! / 255) * 2 - 1;
          const dy = (flow[i * 4 + 1]! / 255) * 2 - 1;
          sum += (dx * tx + dy * ty) / (Math.hypot(dx, dy) * Math.hypot(tx, ty) || 1);
          n++;
        }
        expect(n, `${name} at ${c.q},${c.r}`).toBeGreaterThan(50);
        expect(sum / n, `${name} at ${c.q},${c.r}`).toBeGreaterThan(0.5);
      }
    }
    expect([...families].sort()).toEqual(['peakfall', 'peakspring', 'peakt']);
  }, 120_000);
});
