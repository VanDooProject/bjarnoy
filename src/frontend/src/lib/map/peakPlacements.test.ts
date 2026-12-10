// The peak plan turned into renderer placements (`peakPlacements.ts`): every piece is covered, springs and gorges become their
// water looks from the river tiles alone.
import { describe, expect, it } from 'vitest';
import catalogueJson from '../../../../shared/peak-catalogue.json';
import mountainGoldenJson from '../../../../shared/mountain-gen-v2-golden.json';
import { coordKey } from '../hex/coords';
import { PEAK_ROTATION_ORIENTATION } from './peakPieces';
import { peakPlacementsFor } from './peakPlacements';
import { PEAK_DIRS, PEAK_GORGE_LOOK, peakKey, peakSideBase, type PeakPiece, type PeakPlan } from './peakRule';
import { emptyRiverStats, generateRiversWithBogs } from './riverGenerator';
import {
  COMPACT_GENERATION,
  GENERATION_V2,
  islandDepthAt,
  islandShapeAt,
  peakIslandInput,
  peakPlanFor,
  terrainAt,
  type WorldSeed,
} from './worldGenerator';
import { TILE_ORIENTATIONS, type RiverTile } from './types';

interface GoldenIsland {
  seed: number;
  preset: 'compact' | 'default';
  radius: number;
  cellCol: number;
  cellRow: number;
  land: number;
}

const islands = (mountainGoldenJson as unknown as GoldenIsland[]).filter((g) => g.preset === 'compact' && g.land >= 150 && g.seed <= 3);

function build(g: GoldenIsland) {
  const world: WorldSeed = { seed: g.seed, generation: { ...COMPACT_GENERATION, worldRadius: g.radius, generationVersion: GENERATION_V2 } };
  const is = islandShapeAt(g.cellCol, g.cellRow, world)!;
  const tiles = peakIslandInput(is, world).land.map(([q, r]) => ({ q, r }));
  const plan = peakPlanFor(is, world)!;
  const { rivers } = generateRiversWithBogs(
    tiles,
    (c) => terrainAt(c.q, c.r, world),
    (c) => islandDepthAt(c.q, c.r, world),
    (c) => terrainAt(c.q, c.r, world) !== 'sea',
    g.seed,
    0,
    false,
    true,
    emptyRiverStats(),
    plan,
    world.generation,
  );
  const byKey = new Map(rivers.map((t) => [coordKey(t), t]));
  return { world, plan, rivers, riverAt: (q: number, r: number) => byKey.get(coordKey({ q, r })) };
}

/** Every hex of `piece` with open edges, in cell order, with the side base of its open edges (computed here, not via openSides). */
function expectedSideBases(piece: PeakPiece) {
  const out = [];
  for (const [q, r] of piece.cells) {
    const dirs = new Set(piece.exits.filter((e) => e.q === q && e.r === r).map((e) => e.dir));
    PEAK_DIRS.forEach(([dq, dr], k) => {
      if (piece.cells.some(([cq, cr]) => cq === q + dq && cr === r + dr)) dirs.add(k);
    });
    if (dirs.size === 0) continue;
    const side = peakSideBase([...dirs])!;
    out.push({ cell: { q, r }, family: side.base, orientation: PEAK_ROTATION_ORIENTATION[side.rot] });
  }
  return out;
}

describe('peakPlacementsFor on version-2 compact islands', () => {
  it('places every piece on mountain terrain, turned as the plan says, with a side base under every exit hex', () => {
    expect(islands.length).toBeGreaterThan(0);
    let sided = 0;
    for (const g of islands) {
      const { world, plan, riverAt } = build(g);
      const placements = peakPlacementsFor(plan, riverAt);
      expect(placements).toHaveLength(plan.pieces.length);
      placements.forEach((p, i) => {
        const piece = plan.pieces[i]!;
        expect(p.cells).toHaveLength(piece.cells.length);
        for (const c of p.cells) expect(terrainAt(c.q, c.r, world)).toBe('mountain');
        expect(p.exits).toHaveLength(piece.exits.length);
        piece.exits.forEach((e, k) => expect(p.exits[k]!.direction).toBe(TILE_ORIENTATIONS[e.dir]));
        if (p.piece === piece.name) {
          expect(p.orientation).toBe(PEAK_ROTATION_ORIENTATION[piece.rotation]);
          if (piece.base) {
            expect(p.bases).toEqual([
              {
                cell: { q: piece.anchorQ, r: piece.anchorR },
                family: piece.base,
                orientation: PEAK_ROTATION_ORIENTATION[(piece.rotation + piece.baseRot) % 6],
              },
            ]);
          } else {
            expect(p.bases).toEqual(expectedSideBases(piece));
            if (piece.cells.length > 1) sided++;
          }
        }
      });
    }
    expect(sided).toBeGreaterThan(0);
  }, 60_000);

  it('draws every river spring on a slot as the slot look, its water leaving where the river does', () => {
    let springs = 0;
    for (const g of islands) {
      const { plan, rivers, riverAt } = build(g);
      const placements = peakPlacementsFor(plan, riverAt);
      for (const t of rivers) {
        const slot = t.shape === 'spring' ? plan.springs.find((s) => s.cellQ === t.q && s.cellR === t.r) : undefined;
        if (!slot) continue;
        springs++;
        const p = placements.find((x) => x.cells.some((c) => c.q === t.q && c.r === t.r))!;
        expect(p.piece).toBe(slot.look);
        expect(p.anchor).toEqual({ q: slot.anchorQ, r: slot.anchorR });
        expect(p.orientation).toBe(PEAK_ROTATION_ORIENTATION[slot.rotation]);
        expect(p.outflow).toEqual({ cell: { q: t.q, r: t.r }, direction: t.outDirection });
        const piece = plan.pieces.find((x) => x.cells.some(([q, r]) => q === t.q && r === t.r))!;
        expect(p.bases).toEqual([
          { cell: { q: t.q, r: t.r }, family: slot.base, orientation: PEAK_ROTATION_ORIENTATION[slot.rotation] },
          ...expectedSideBases(piece).filter((b) => b.cell.q !== t.q || b.cell.r !== t.r),
        ]);
      }
      // a slot without a river spring stays the plain piece
      const springCells = new Set(rivers.filter((t) => t.shape === 'spring').map((t) => coordKey(t)));
      for (const slot of plan.springs) {
        if (springCells.has(coordKey({ q: slot.cellQ, r: slot.cellR }))) continue;
        const p = placements.find((x) => x.cells.some((c) => c.q === slot.cellQ && c.r === slot.cellR))!;
        expect(p.outflow).toBeUndefined();
      }
    }
    expect(springs).toBeGreaterThan(0);
  }, 60_000);
});

describe('peakPlacementsFor at a gorge', () => {
  const piece: PeakPiece = {
    name: 'peaksc_bend',
    anchorQ: 0,
    anchorR: 3,
    rotation: 2,
    range: 0,
    kind: 'main',
    cells: [[0, 3]],
    exits: [{ q: 0, r: 3, dir: 3 }, { q: 0, r: 3, dir: 0 }],
    base: 'peaksc_bend_base',
    baseRot: 1,
  };
  const plan: PeakPlan = {
    cellCol: 0,
    cellRow: 0,
    pieces: [piece],
    mountains: new Set([peakKey(0, 3)]),
    roles: new Map([[peakKey(0, 3), 'crest']]),
    corrieShoulders: new Set(),
    springs: [],
    gorges: [{ q: 0, r: 3, edgeA: 3, edgeB: 0, base: 'peakt_gorge1_base', baseRot: 4 }],
  };
  const river: RiverTile = { q: 0, r: 3, shape: 'straight', inDirections: ['W'], outDirection: 'E', width: 'river', wasted: false };

  it('draws a crossed gorge as the gorge look with its own base', () => {
    const [p] = peakPlacementsFor(plan, (q, r) => (q === 0 && r === 3 ? river : undefined));
    expect(p!.piece).toBe(PEAK_GORGE_LOOK);
    expect(p!.piece).toBe('peakt_gorge1');
    expect(p!.orientation).toBe(PEAK_ROTATION_ORIENTATION[2]);
    expect(p!.cells).toEqual([{ q: 0, r: 3 }]);
    expect(p!.outflow).toBeUndefined();
    expect(p!.bases).toEqual([{ cell: { q: 0, r: 3 }, family: 'peakt_gorge1_base', orientation: PEAK_ROTATION_ORIENTATION[(2 + 4) % 6] }]);
  });

  it('keeps the plain piece and its own base while no river crosses', () => {
    const [p] = peakPlacementsFor(plan, () => undefined);
    expect(p!.piece).toBe('peaksc_bend');
    expect(p!.bases).toEqual([{ cell: { q: 0, r: 3 }, family: 'peaksc_bend_base', orientation: PEAK_ROTATION_ORIENTATION[3] }]);
  });
});

describe('peakSideBase', () => {
  const catalogue = catalogueJson as unknown as {
    pieces: Array<{ name: string; cells: number[][]; exits: Array<[number[], number]>; base?: string; baseRot?: number }>;
    looks: Array<{ name: string; cells: number[][]; exits: Array<[number[], number]> }>;
    sideBases: Array<{ base: string; edges: number[] }>;
  };
  const turned = (ks: number[], by: number) => ks.map((k) => (((k + by) % 6) + 6) % 6).sort();

  it('has one base per set of open edges up to rotation: thirteen, all distinct', () => {
    expect(catalogue.sideBases).toHaveLength(13);
    const seen = new Set<string>();
    for (let mask = 1; mask < 64; mask++) {
      const dirs = [0, 1, 2, 3, 4, 5].filter((k) => mask & (1 << k));
      const side = peakSideBase(dirs)!;
      const edges = catalogue.sideBases.find((b) => b.base === side.base)!.edges;
      expect(turned(edges, side.rot)).toEqual(dirs);
      seen.add(side.base);
    }
    expect(seen.size).toBe(13);
  });

  it('has a side base for every hex of every piece and look in the catalogue, in every rotation', () => {
    for (const p of [...catalogue.pieces, ...catalogue.looks]) {
      for (const [q, r] of p.cells) {
        const ks = p.exits.filter(([c]) => c[0] === q && c[1] === r).map(([, k]) => k);
        PEAK_DIRS.forEach(([dq, dr], k) => {
          if (p.cells.some(([cq, cr]) => cq === q! + dq && cr === r! + dr)) ks.push(k);
        });
        if (ks.length === 0) continue;
        for (let rot = 0; rot < 6; rot++) expect(peakSideBase(ks.map((k) => (k + rot) % 6)), `${p.name} ${q},${r}`).toBeDefined();
      }
    }
  });

  it("gives every 1-hex piece, in every rotation, its own base with rock under its exits", () => {
    const own = catalogue.pieces.filter((p) => p.base);
    expect(own).toHaveLength(6);
    for (const p of own) {
      for (let rot = 0; rot < 6; rot++) {
        const side = peakSideBase(p.exits.map(([, k]) => (k + rot) % 6))!;
        expect(side.base).toBe(p.base);
        const edges = catalogue.sideBases.find((b) => b.base === side.base)!.edges;
        expect(turned(edges, side.rot)).toEqual(turned(p.exits.map(([, k]) => k), rot));
      }
    }
  });
});
