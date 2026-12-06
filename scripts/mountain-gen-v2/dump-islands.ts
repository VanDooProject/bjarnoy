// Dumps the peak rule's island inputs (worldGenerator.ts's peakIslandInput) for the golden and the study.
//   npx tsx ../../scripts/mountain-gen-v2/dump-islands.ts --seeds 1-8 --radius 1000 --out islands.json [--compact]
import { writeFileSync } from 'node:fs';
import {
  COMPACT_GENERATION,
  DEFAULT_GENERATION,
  enumerateIslandShapes,
  mountainV1At,
  peakIslandInput,
  terrainAt,
} from '../../src/frontend/src/lib/map/worldGenerator';

const args = process.argv.slice(2);
const opt = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const [a, b] = opt('--seeds', '1-8').split('-').map(Number);
const radius = Number(opt('--radius', '1000'));
const compact = args.includes('--compact');
const out: unknown[] = [];
const limit = Number(opt('--islands', '1000000'));
for (let seed = a; seed <= (b ?? a); seed++) {
  const generation = { ...(compact ? COMPACT_GENERATION : DEFAULT_GENERATION), worldRadius: radius, mountainGenVersion: 1 };
  const world = { seed, generation };
  for (const is of enumerateIslandShapes(world).slice(0, limit)) {
    const input = peakIslandInput(is, world);
    if (input.land.length === 0) continue;
    const v1 = input.land.filter(([q, r]) => terrainAt(q, r, world) === 'mountain').length;
    out.push({ seed, preset: compact ? 'compact' : 'default', radius, ...input, v1Mountains: v1 });
  }
}
void mountainV1At;
writeFileSync(opt('--out', 'islands.json'), JSON.stringify(out));
console.log(`${out.length} islands`);
