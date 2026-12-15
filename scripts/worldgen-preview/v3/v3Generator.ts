// V3 river and bog generation, prototype for review (design: "V3 river and bog generation: design proposal").
// Plain functions over one island's tiles and terrain, no DOM and no I/O, so the module can move into
// src/frontend/src/lib/map once the variants are settled. Not byte-identical with anything yet.
import { hash2, valueNoise } from '../../../src/frontend/src/lib/map/worldGenerator';
import { graphRivers } from './v3Rivers';
import type { Terrain } from '../../../src/frontend/src/lib/map/types';

export const DIRS: readonly [number, number][] = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

export interface V3Params {
  /** lattice spacing of the bog cells, in hexes */
  cellSpacing: number;
  /** seeded anchor tries per cell */
  cellTries: number;
  /** moss radius around the lake anchor */
  mossRadius: number;
  /** 'lattice': one site per cell of cellSpacing; 'spread': farthest-point over usable ground, cellSpacing apart */
  bogLayout: 'lattice' | 'spread';
  /** clear hexes kept between two bogs (0: bogs may merge) */
  bogGap: number;
  /** largest drawn lake size; tight ground falls back to smaller lakes down to 3 */
  lakeMax: number;
  mossPatchFallback: boolean;
  /** 'walk': rounds 1–7 (field + meander walk, retraced for the delta cap); 'graph': round 8 one-pass network */
  riverAlgo: 'walk' | 'graph';
  /** graph: guide curve displacement as a share of the segment length */
  meander: number;
  /** graph: cost per squared hex of distance from the guide curve */
  guideWeight: number;
  /** graph: target preferences in hexes (a join or a lake inlet counts this much closer, a new mouth this much further) */
  joinBonus: number;
  lakeBonus: number;
  mouthPenalty: number;
  mouthSpacing: number;
  maxReach: number;
  deltaCap: number;
  routeTries: number;
  routeBudget: number;
  bogEdgeCost: number;
  meanderMin: number;
  portFacing: number;
  riverGapCost: number;
  exploreCost: number;
  maxDetour: number;
  meanderPasses: number;
  meanderRun: number;
  meanderBig: number;
  meanderGap: number;
  /** min beach distance for any bog tile (R7: more than 2 from sand and sea) */
  bogBeachMin: number;
  /** drainage costs */
  drainageNoise: number;
  valleyNoise: number;
  valleyScale: number;
  shoreCost: number;
  /** extra cost of a mountain tile (rivers cut through ranges only where going round is much longer) */
  mountainCost: number;
  /** springs only on peak spring slots, leaving by the slot edge; mountains closed to water except gorges */
  peakRules: boolean;
  /** extra cost of a gorge hex */
  gorgeCost: number;
  /** field cost of a lake/shore tile and of a moss tile (< 1 pulls rivers in) */
  lakeCost: number;
  mossCost: number;
  /** meander steering (0 = follow the tree) */
  meanderSteer: number;
  meanderMinStretch: number;
  meanderMaxStretch: number;
  /** how much cheaper the way to the sea gets through a lake: a river detours to a lake when that saves it more than this costs */
  lakePull: number;
  /** add springs on inland ground where the peak plan has none */
  /** dry spots: inland spots far from every spring pull the nearest rivers through them (like a lake), so dry stretches
   *  get a river that still starts on a mountain */
  dryPull: number;
  /** share of river-less lakes that spawn a river, and of rivers that end (sink) in a lake they reach */
  spawnChance: number;
  sinkChance: number;
  /** springs: one per this many land tiles, at most maxSprings */
  tilesPerSpring: number;
  maxSprings: number;
  springSpacing: number;
}

export const V3_DEFAULTS: V3Params = {
  cellSpacing: 22,
  cellTries: 12,
  mossRadius: 4,
  bogLayout: 'lattice',
  bogGap: 0,
  lakeMax: 10,
  mossPatchFallback: true,
  riverAlgo: 'walk',
  meander: 0.22,
  guideWeight: 1,
  joinBonus: 4,
  lakeBonus: 8,
  mouthPenalty: 10,
  mouthSpacing: 6,
  maxReach: 40,
  deltaCap: 4,
  routeTries: 6,
  routeBudget: 20000,
  bogEdgeCost: 6,
  meanderMin: 2,
  portFacing: 6,
  riverGapCost: 3,
  exploreCost: 100,
  maxDetour: 1.6,
  meanderPasses: 2,
  meanderRun: 2,
  meanderBig: 0.5,
  meanderGap: 1,
  bogBeachMin: 3,
  drainageNoise: 1.5,
  valleyNoise: 9,
  valleyScale: 4,
  shoreCost: 12,
  mountainCost: 8,
  peakRules: false,
  gorgeCost: 2.5,
  lakeCost: 0.3,
  mossCost: 0.6,
  meanderSteer: 28,
  meanderMinStretch: 5,
  meanderMaxStretch: 10,
  lakePull: 30,
  dryPull: 40,
  spawnChance: 0.1,
  sinkChance: 0.05,
  tilesPerSpring: 500,
  maxSprings: 24,
  springSpacing: 8,
};

export type BogKind = 'moss' | 'lake' | 'shore';

export interface V3Lake {
  anchor: number;
  tiles: number[];
  /** 'river': a river runs through; 'still': none; 'spawn': it starts a river; 'sink': a river ends in it */
  role: 'river' | 'still' | 'spawn' | 'sink';
}

/** The common output both v2 and V3 are reduced to for drawing and statistics (tile indices into `tiles`). */
export interface IslandWater {
  /** river tile -> next river tile (or -1 at a mouth / sink) */
  riverNext: Map<number, number>;
  /** river tiles where a river starts */
  springs: number[];
  /** upstream spring count per river tile, for width */
  flow: Map<number, number>;
  bog: Map<number, BogKind>;
  lakes: V3Lake[];
  mossPatches: number;
  /** river ends on the coast (deltas) */
  mouths?: number[];
}

export interface IslandInput {
  tiles: { q: number; r: number }[];
  terrain: Terrain[];
  /** for every tile, the tile index of each of its 6 neighbours on this island, -1 for sea or another island */
  nb: Int32Array;
  /** tile has a sea neighbour */
  coastal: Uint8Array;
  /** spring start tiles (indices), from the peak plan */
  springStarts: number[];
  /** peak spring slots on this island: the cell (index), its outflow edge and the slot's index in the plan */
  springSlots: { i: number; edge: number; slot: number }[];
  /** gorge cells (index) and their two gorge edges */
  gorges: Map<number, [number, number]>;
  seed: number;
}

export function buildIsland(
  tiles: { q: number; r: number }[],
  terrainOf: (q: number, r: number) => Terrain,
  springCells: { q: number; r: number; edge: number }[],
  seed: number,
  gorgeCells: { q: number; r: number; edgeA: number; edgeB: number }[] = [],
): IslandInput {
  const index = new Map<string, number>();
  tiles.forEach((t, i) => index.set(`${t.q},${t.r}`, i));
  const terrain = tiles.map((t) => terrainOf(t.q, t.r));
  const nb = new Int32Array(tiles.length * 6).fill(-1);
  const coastal = new Uint8Array(tiles.length);
  tiles.forEach((t, i) => {
    for (let d = 0; d < 6; d++) {
      const j = index.get(`${t.q + DIRS[d]![0]},${t.r + DIRS[d]![1]}`);
      if (j !== undefined) nb[i * 6 + d] = j;
      else coastal[i] = 1;
    }
  });
  const springStarts: number[] = [];
  const springSlots: { i: number; edge: number; slot: number }[] = [];
  springCells.forEach((s, slot) => {
    const j = index.get(`${s.q},${s.r}`);
    if (j !== undefined && terrain[j] !== 'sand') springStarts.push(j);
    if (j !== undefined && terrain[j] === 'mountain') springSlots.push({ i: j, edge: s.edge, slot });
  });
  const gorges = new Map<number, [number, number]>();
  for (const g of gorgeCells) {
    const j = index.get(`${g.q},${g.r}`);
    if (j !== undefined) gorges.set(j, [g.edgeA, g.edgeB]);
  }
  return { tiles, terrain, nb, coastal, springStarts, springSlots, gorges, seed };
}

export function hexDist(a: { q: number; r: number }, b: { q: number; r: number }): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Distance of every tile to the beach: 0 on sand or a coastal tile, BFS over the island. */
export function beachDistance(isl: IslandInput): Int32Array {
  const n = isl.tiles.length;
  const dist = new Int32Array(n).fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (isl.terrain[i] === 'sand' || isl.coastal[i]) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  for (let h = 0; h < queue.length; h++) {
    const i = queue[h]!;
    for (let d = 0; d < 6; d++) {
      const j = isl.nb[i * 6 + d]!;
      if (j >= 0 && dist[j] < 0) {
        dist[j] = dist[i]! + 1;
        queue.push(j);
      }
    }
  }
  return dist;
}

// ---------------------------------------------------------------- bog cells (terrain only)

const LAKE_SHAPES: [number, number][][] = [
  // 3: triangle, 4: rhombus, 7: flower; offsets from the anchor, rotated by the hash
  [[0, 0], [1, 0], [1, -1]],
  [[0, 0], [1, 0], [1, -1], [2, -1]],
  [[0, 0], [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]],
];

function rotate(q: number, r: number, times: number): [number, number] {
  let x = q;
  let z = r;
  for (let k = 0; k < times; k++) {
    const s = -x - z;
    [x, z] = [-z, -s];
  }
  return [x, z];
}

/** Lattice cell id of a hex: nearest point of the world-wide lattice {(a*S + ox, b*S + oy)}. */
function cellOf(q: number, r: number, S: number, ox: number, oy: number): [number, number] {
  const fa = (q - ox) / S;
  const fb = (r - oy) / S;
  let best: [number, number] = [0, 0];
  let bestD = Infinity;
  for (const a of [Math.floor(fa), Math.ceil(fa)]) {
    for (const b of [Math.floor(fb), Math.ceil(fb)]) {
      const d = hexDist({ q, r }, { q: a * S + ox, r: b * S + oy });
      if (d < bestD) {
        bestD = d;
        best = [a, b];
      }
    }
  }
  return best;
}

/**
 * Grows a lake of `size` tiles from `anchor` in seeded random order, then fills every notch (a tile touching 4+ lake tiles,
 * or lake tiles in more than one run: rule R1), so the outline is irregular but every shore tile can be drawn.
 */
function growLake(isl: IslandInput, anchor: number, size: number, fits: (i: number) => boolean, seed: number): number[] {
  const lake = new Set([anchor]);
  for (let step = 0; lake.size < size && step < size * 4; step++) {
    let best = -1;
    let bestV = Infinity;
    for (const t of lake) {
      for (let d = 0; d < 6; d++) {
        const j = isl.nb[t * 6 + d]!;
        if (j < 0 || lake.has(j) || !fits(j)) continue;
        const v = hash2(isl.tiles[j]!.q + step, isl.tiles[j]!.r, seed);
        if (v < bestV) {
          bestV = v;
          best = j;
        }
      }
    }
    if (best < 0) break;
    lake.add(best);
  }
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const ring = new Set<number>();
    for (const t of lake) for (let d = 0; d < 6; d++) { const j = isl.nb[t * 6 + d]!; if (j >= 0 && !lake.has(j)) ring.add(j); }
    for (const j of ring) {
      let mask = 0;
      for (let d = 0; d < 6; d++) if (lake.has(isl.nb[j * 6 + d]!)) mask |= 1 << d;
      let count = 0;
      let runs = 0;
      for (let d = 0; d < 6; d++) {
        if (mask & (1 << d)) count++;
        if (mask & (1 << d) && !(mask & (1 << ((d + 5) % 6)))) runs++;
      }
      if (count >= 4 || runs > 1) {
        lake.add(j);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return [...lake];
}

export function placeBogCells(isl: IslandInput, beach: Int32Array, p: V3Params): { bog: Map<number, BogKind>; lakes: V3Lake[]; mossPatches: number } {
  const index = new Map<string, number>();
  isl.tiles.forEach((t, i) => index.set(`${t.q},${t.r}`, i));
  const at = (q: number, r: number) => index.get(`${q},${r}`) ?? -1;
  const bog = new Map<number, BogKind>();
  const lakes: V3Lake[] = [];
  let mossPatches = 0;
  const fits = (i: number) =>
    i >= 0 && (isl.terrain[i] === 'grass' || isl.terrain[i] === 'forest') && beach[i]! >= p.bogBeachMin;
  // a new bog keeps bogGap clear hexes to every earlier bog, so bogs stay apart instead of merging into belts
  const clear = (i: number) => {
    if (p.bogGap <= 0) return true;
    const t = isl.tiles[i]!;
    const g = p.bogGap;
    for (let q = -g; q <= g; q++) {
      for (let r = Math.max(-g, -q - g); r <= Math.min(g, -q + g); r++) {
        const j = at(t.q + q, t.r + r);
        if (j >= 0 && bog.has(j)) return false;
      }
    }
    return true;
  };
  const free = (i: number) => fits(i) && clear(i);

  // one site at an anchor: a grown lake, its shore and one ring of moss (R7, R12), then moss grown outward. Lake sizes are
  // tried from the drawn size down to 3, so tight ground still gets a small lake
  const placeAt = (anchor: number, salt: number): boolean => {
    if (!free(anchor)) return false;
    const { q: aq, r: ar } = isl.tiles[anchor]!;
    const drawn = 3 + Math.floor(hash2(aq, ar, isl.seed + 711) * (p.lakeMax - 2));
    for (let size = drawn; size >= 3; size -= 2) {
      const lake = growLake(isl, anchor, size, free, isl.seed + 713 + salt);
      const lakeSet = new Set(lake);
      const need = new Set<number>();
      let ok = lake.every((i) => free(i));
      for (const i of lake) {
        if (!ok) break;
        const t = isl.tiles[i]!;
        for (let q = -2; q <= 2 && ok; q++) {
          for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++) {
            const j = at(t.q + q, t.r + r);
            if (!free(j) || isl.terrain[j] === 'mountain') {
              ok = false;
              break;
            }
            need.add(j);
          }
        }
      }
      if (!ok) continue;
      const before = p.bogGap > 0 ? new Set(bog.keys()) : null;
      for (const j of need) {
        if (lakeSet.has(j)) bog.set(j, 'lake');
        else {
          const adj = [0, 1, 2, 3, 4, 5].some((d) => lakeSet.has(isl.nb[j * 6 + d]!));
          bog.set(j, adj ? 'shore' : 'moss');
        }
      }
      lakes.push({ anchor, tiles: lake, role: 'still' });
      // moss: grown outward from the shore over fitting ground, each tile costing 1 plus smooth noise, up to a reach
      // drawn per site; each bog leans along its own axis, so the moss runs out in a lobe, not a ring
      const reach = p.mossRadius * (0.8 + 1.2 * hash2(aq + 5, ar - 3, isl.seed + 723));
      const axis = Math.floor(hash2(aq - 7, ar + 11, isl.seed + 727) * 3);
      const nearOld = (j: number) => {
        if (!before) return false;
        const t = isl.tiles[j]!;
        const g = p.bogGap;
        for (let q = -g; q <= g; q++) {
          for (let r = Math.max(-g, -q - g); r <= Math.min(g, -q + g); r++) {
            const k = at(t.q + q, t.r + r);
            if (k >= 0 && before.has(k)) return true;
          }
        }
        return false;
      };
      const cost = new Map<number, number>();
      const open: number[] = [];
      for (const j of need) if (bog.get(j) !== 'lake') {
        cost.set(j, 0);
        open.push(j);
      }
      while (open.length) {
        open.sort((x, y) => cost.get(y)! - cost.get(x)!);
        const i = open.pop()!;
        const ci = cost.get(i)!;
        for (let d = 0; d < 6; d++) {
          const j = isl.nb[i * 6 + d]!;
          if (j < 0 || !fits(j) || nearOld(j)) continue;
          const t = isl.tiles[j]!;
          const across = d % 3 === axis ? 0 : 1.2;
          const nc = ci + 0.6 + across + 5 * valueNoise(t.q, t.r, isl.seed + 721, 2.5) ** 2;
          if (nc > reach || nc >= (cost.get(j) ?? Infinity)) continue;
          cost.set(j, nc);
          open.push(j);
        }
      }
      for (const j of cost.keys()) if (!bog.has(j)) bog.set(j, 'moss');
      return true;
    }
    return false;
  };
  const mossPatchAt = (anchor: number): boolean => {
    const { q: mq, r: mr } = isl.tiles[anchor]!;
    const disc: number[] = [];
    for (let q = -2; q <= 2; q++) {
      for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++) {
        const j = at(mq + q, mr + r);
        if (!free(j)) return false;
        disc.push(j);
      }
    }
    for (const j of disc) bog.set(j, 'moss');
    mossPatches++;
    return true;
  };

  if (p.bogLayout === 'spread') {
    // farthest-point over the ground that can carry a bog: the next bog goes where the island is farthest from every bog
    // so far, until no spot is cellSpacing away from one. Even spread over the usable land, not over a lattice
    const ground: number[] = [];
    for (let i = 0; i < isl.tiles.length; i++) if (fits(i)) ground.push(i);
    const near = new Float64Array(isl.tiles.length).fill(Infinity);
    const dead = new Set<number>();
    const markFrom = () => {
      // multi-source BFS from all bog tiles, bounded by cellSpacing
      near.fill(Infinity);
      const q: number[] = [];
      for (const j of bog.keys()) {
        near[j] = 0;
        q.push(j);
      }
      for (let h = 0; h < q.length; h++) {
        const i = q[h]!;
        if (near[i]! >= p.cellSpacing) continue;
        for (let d = 0; d < 6; d++) {
          const j = isl.nb[i * 6 + d]!;
          if (j >= 0 && near[j] === Infinity) {
            near[j] = near[i]! + 1;
            q.push(j);
          }
        }
      }
    };
    for (let guard = 0; guard < 400; guard++) {
      let best = -1;
      for (const c of ground) {
        if (dead.has(c) || bog.has(c)) continue;
        if (best < 0 || near[c]! > near[best]! || (near[c] === near[best] && beach[c]! > beach[best]!)) best = c;
      }
      if (best < 0 || near[best]! < p.cellSpacing) break;
      dead.add(best);
      if (placeAt(best, guard) || (p.mossPatchFallback && mossPatchAt(best))) markFrom();
    }
    return { bog, lakes, mossPatches };
  }

  const S = p.cellSpacing;
  const ox = Math.floor(hash2(1, 2, isl.seed + 701) * S);
  const oy = Math.floor(hash2(3, 4, isl.seed + 703) * S);
  const cells = new Map<string, [number, number]>();
  for (const t of isl.tiles) {
    const c = cellOf(t.q, t.r, S, ox, oy);
    cells.set(`${c[0]},${c[1]}`, c);
  }
  const keys = [...cells.keys()].sort();
  for (const key of keys) {
    const [a, b] = cells.get(key)!;
    const cq = a * S + ox;
    const cr = b * S + oy;
    // the site footprint (anchor + moss radius + 1 padding) stays inside the cell's core
    const core = Math.max(1, Math.floor(S / 2) - 3);
    let placed = false;
    let mossAt = -1;
    for (let k = 0; k < p.cellTries && !placed; k++) {
      const jq = Math.round((hash2(a * 31 + k, b, isl.seed + 707) * 2 - 1) * core);
      const jr = Math.round((hash2(a, b * 37 + k, isl.seed + 709) * 2 - 1) * core);
      if (hexDist({ q: 0, r: 0 }, { q: jq, r: jr }) > core) continue;
      const anchor = at(cq + jq, cr + jr);
      if (!free(anchor)) continue;
      if (placeAt(anchor, k)) placed = true;
      else if (mossAt < 0) mossAt = anchor; // a moss patch without water, used only if no lake fits in the cell
    }
    if (!placed && mossAt >= 0) mossPatchAt(mossAt);
  }
  return { bog, lakes, mossPatches };
}

// ---------------------------------------------------------------- drainage field (one per island)

export class MinHeap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const k = this.k;
    const v = this.v;
    k.push(key);
    v.push(val);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p]! < key || (k[p] === key && v[p]! <= val)) break;
      k[i] = k[p]!;
      v[i] = v[p]!;
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const k = this.k;
    const v = this.v;
    const top = v[0]!;
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && (k[c + 1]! < k[c]! || (k[c + 1] === k[c] && v[c + 1]! < v[c]!))) c++;
        if (lk < k[c]! || (lk === k[c] && lv <= v[c]!)) break;
        k[i] = k[c]!;
        v[i] = v[c]!;
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

export interface Field {
  /** cost to enter each tile */
  step: Float64Array;
  /** cheapest cost from each tile to an outlet (Infinity when none) */
  dist: Float64Array;
  outlets: number[];
}

export function drainageField(isl: IslandInput, beach: Int32Array, bog: Map<number, BogKind>, p: V3Params, springs: number[], extra: number[] = []): Field {
  const n = isl.tiles.length;
  const step = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = isl.tiles[i]!;
    const b = beach[i]!;
    const shore = isl.coastal[i] ? 0 : b === 0 ? p.shoreCost * 2 : b === 1 ? p.shoreCost : b === 2 ? p.shoreCost * 0.5 : b === 3 ? p.shoreCost * 0.25 : 0;
    const k = bog.get(i);
    const base = k === 'lake' ? p.lakeCost : k === 'moss' || k === 'shore' ? p.mossCost : 1;
    step[i] =
      (isl.terrain[i] === 'mountain' ? p.mountainCost : 0) +
      base + p.drainageNoise * hash2(t.q, t.r, isl.seed + 53) * base + p.valleyNoise * valueNoise(t.q, t.r, isl.seed + 61, p.valleyScale) * base + shore;
  }
  // outlets: coastal non-mountain tiles on bays, farthest-point sampled
  const cand: { i: number; score: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (!isl.coastal[i] || isl.terrain[i] === 'mountain') continue;
    let inner = 0;
    for (let d = 0; d < 6; d++) {
      const j = isl.nb[i * 6 + d]!;
      if (j >= 0 && !isl.coastal[j]) inner++;
    }
    if (inner === 0) continue;
    const t = isl.tiles[i]!;
    let around = 0;
    for (let d = 0; d < 6; d++) if (isl.nb[i * 6 + d]! >= 0) around++;
    cand.push({ i, score: around + inner + hash2(t.q, t.r, isl.seed + 59) });
  }
  cand.sort((a, b) => b.score - a.score || a.i - b.i);
  // one delta per 2 to 4 springs (river-generation.md, "Outlets"): springs / 3, at least one. The springs are split into
  // that many groups (farthest-point seeds, each spring to its nearest seed), and each group gets the bay closest to it,
  // so a group's rivers are pushed to merge on the way to their own mouth, but not every river of the island merges.
  const kOut = Math.max(1, Math.min(12, Math.round(springs.length / 3)));
  const seeds: number[] = springs.length ? [springs[0]!] : [];
  while (seeds.length < kOut) {
    let best = -1;
    let bestD = -1;
    for (const sp of springs) {
      const d = Math.min(...seeds.map((o) => hexDist(isl.tiles[sp]!, isl.tiles[o]!)));
      if (d > bestD) {
        bestD = d;
        best = sp;
      }
    }
    if (best < 0 || bestD <= 0) break;
    seeds.push(best);
  }
  const groups: number[][] = seeds.map(() => []);
  for (const sp of springs) {
    let g = 0;
    for (let k = 1; k < seeds.length; k++) if (hexDist(isl.tiles[sp]!, isl.tiles[seeds[k]!]!) < hexDist(isl.tiles[sp]!, isl.tiles[seeds[g]!]!)) g = k;
    groups[g]!.push(sp);
  }
  const outlets: number[] = [];
  for (const grp of groups) {
    if (grp.length === 0) continue;
    const cq = grp.reduce((v, x) => v + isl.tiles[x]!.q, 0) / grp.length;
    const cr = grp.reduce((v, x) => v + isl.tiles[x]!.r, 0) / grp.length;
    let best = -1;
    let bestV = Infinity;
    for (const c of cand) {
      if (outlets.some((o) => hexDist(isl.tiles[c.i]!, isl.tiles[o]!) < 8)) continue;
      const t = isl.tiles[c.i]!;
      const dq = t.q - cq;
      const dr = t.r - cr;
      const v = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2 - 2 * c.score;
      if (v < bestV) {
        bestV = v;
        best = c.i;
      }
    }
    if (best >= 0) outlets.push(best);
  }
  if (outlets.length === 0 && cand.length > 0) outlets.push(cand[0]!.i);
  for (const e of extra) if (!outlets.includes(e)) outlets.push(e);
  const dist = new Float64Array(n).fill(Infinity);
  const heap = new MinHeap();
  for (const o of outlets) {
    dist[o] = 0;
    heap.push(0, o);
  }
  while (heap.size > 0) {
    const i = heap.pop();
    const di = dist[i]!;
    for (let d = 0; d < 6; d++) {
      const j = isl.nb[i * 6 + d]!;
      if (j < 0 || isl.coastal[j]) continue; // only outlets are coastal: rivers end head-on at an outlet
      const nd = di + step[i]!;
      if (nd < dist[j]!) {
        dist[j] = nd;
        heap.push(nd, j);
      }
    }
  }
  return { step, dist, outlets };
}

// ---------------------------------------------------------------- rivers: meandering walks on the field

/**
 * Springs on the peak plan's spring slots (river-generation.md, "Rivers on generation version 2"): only a slot has
 * spring art. A slot qualifies when the tile past its outflow edge is open land (not sea, coast, sand, mountain or bog).
 * The most inland first, then farthest-point with the spacing, up to `planned`.
 */
export function peakSprings(isl: IslandInput, beach: Int32Array, bog: Map<number, BogKind>, planned: number, p: V3Params): number[] {
  const ok = isl.springSlots.filter((s) => {
    const e = isl.nb[s.i * 6 + s.edge]!;
    return e >= 0 && !isl.coastal[e] && !bog.has(e) && !bog.has(s.i) && isl.terrain[e] !== 'mountain' && isl.terrain[e] !== 'sand';
  });
  const out: number[] = [];
  const near = new Float64Array(ok.length).fill(Infinity);
  while (out.length < planned) {
    let best = -1;
    for (let k = 0; k < ok.length; k++) {
      if (out.includes(ok[k]!.i)) continue;
      const b = beach[ok[k]!.i]!;
      if (best < 0 || (out.length === 0 ? b > beach[ok[best]!.i]! : near[k]! > near[best]! || (near[k] === near[best] && b > beach[ok[best]!.i]!))) best = k;
    }
    if (best < 0 || (out.length > 0 && near[best]! < p.springSpacing)) break;
    out.push(ok[best]!.i);
    for (let k = 0; k < ok.length; k++) near[k] = Math.min(near[k]!, hexDist(isl.tiles[ok[k]!.i]!, isl.tiles[ok[best]!.i]!));
  }
  return out;
}

export function generateV3(isl: IslandInput, p: V3Params = V3_DEFAULTS): IslandWater & { outlets: number[] } {
  const beach = beachDistance(isl);
  const { bog, lakes, mossPatches } = placeBogCells(isl, beach, p);
  const land = isl.terrain.filter((t) => t !== 'sea').length;
  const planned = Math.max(1, Math.min(p.maxSprings, Math.round(land / p.tilesPerSpring)));
  // springs (river-generation.md, step 3): range-edge mountain tiles of clusters of 2+, not touching the sea, most inland
  // first, then farthest-point with the spacing. A spring is always a mountain: only mountains have spring art
  const cand: number[] = [];
  for (let i = 0; i < isl.tiles.length; i++) {
    if (isl.terrain[i] !== 'mountain' || isl.coastal[i] || bog.has(i)) continue;
    let mtn = false;
    let open = false;
    for (let d = 0; d < 6; d++) {
      const j = isl.nb[i * 6 + d]!;
      if (j < 0) continue;
      if (isl.terrain[j] === 'mountain') mtn = true;
      else open = true;
    }
    if (mtn && open) cand.push(i);
  }
  const springs: number[] = [];
  {
    const near = new Float64Array(isl.tiles.length).fill(Infinity);
    while (springs.length < planned) {
      let best = -1;
      for (const c of cand) {
        if (springs.length === 0 ? best < 0 || beach[c]! > beach[best]! : best < 0 || near[c]! > near[best]! || (near[c] === near[best] && beach[c]! > beach[best]!)) best = c;
      }
      if (best < 0 || (springs.length > 0 && near[best]! < p.springSpacing)) break;
      springs.push(best);
      for (const c of cand) near[c] = Math.min(near[c]!, hexDist(isl.tiles[c]!, isl.tiles[best]!));
    }
  }
  // dry spots: inland ground more than 2 spacings from every spring; each pulls rivers through it like a lake does
  const drySpots: number[] = [];
  if (p.dryPull > 0) {
    const ground: number[] = [];
    for (let i = 0; i < isl.tiles.length; i++) {
      if (beach[i]! >= 5 && !bog.has(i) && isl.terrain[i] !== 'sand' && isl.terrain[i] !== 'mountain') ground.push(i);
    }
    const near = new Float64Array(isl.tiles.length).fill(Infinity);
    const mark = (s: number) => {
      for (const c of ground) near[c] = Math.min(near[c]!, hexDist(isl.tiles[c]!, isl.tiles[s]!));
    };
    for (const s of springs) mark(s);
    for (;;) {
      let best = -1;
      for (const c of ground) if (best < 0 || near[c]! > near[best]!) best = c;
      if (best < 0 || near[best]! < p.springSpacing * 2) break;
      drySpots.push(best);
      mark(best);
    }
  }
  const drySet = new Set(drySpots);
  if (p.riverAlgo === 'graph') {
    const g = graphRivers(isl, beach, bog, lakes, p.peakRules ? peakSprings(isl, beach, bog, planned, p) : springs, p);
    return { riverNext: g.riverNext, springs: g.starts, flow: g.flow, bog, lakes, mossPatches, outlets: g.outlets, mouths: g.mouths, drySpots: [], widen: g.widen };
  }
  let riverNext = new Map<number, number>();
  let widenTilesOut = new Set<number>();
  let flow = new Map<number, number>();
  let riverStarts: number[] = [];
  let outletsUsed: number[] = [];
  const lakeOf = new Map<number, V3Lake>();
  for (const l of lakes) for (const t of l.tiles) lakeOf.set(t, l);
  // at most 4 springs per delta: a delta that drains more gets a new outlet next to its springs and the island is traced
  // again (bounded; every round is one field build and the walks)
  const extra: number[] = [];
  for (let round = 0; round < 10; round++) {
    for (const l of lakes) l.role = 'still';
    const field = drainageField(isl, beach, bog, p, springs, extra);
    const { dist, step } = field;
    // lake pull: a second field seeded at the outlets (0) and at every lake (its sea cost minus lakePull, at least 0). All
    // step costs stay positive, so a river still only goes downhill; after a lake it follows the plain sea field (dist),
    // which has no lake bonus, so it can't be drawn back into the lake it left.
    const pull = new Float64Array(dist.length).fill(Infinity);
    {
      const heap = new MinHeap();
      for (const o of field.outlets) {
        pull[o] = 0;
        heap.push(0, o);
      }
      for (const l of lakes) {
        let exit = Infinity;
        for (const t of l.tiles) exit = Math.min(exit, dist[t]!);
        if (!Number.isFinite(exit)) continue;
        const v = Math.max(0, exit - p.lakePull);
        for (const t of l.tiles) {
          if (v < pull[t]!) {
            pull[t] = v;
            heap.push(v, t);
          }
        }
      }
      for (const w of drySpots) {
        const v = Math.max(0, dist[w]! - p.dryPull);
        if (v < pull[w]!) {
          pull[w] = v;
          heap.push(v, w);
        }
      }
      while (heap.size > 0) {
        const i = heap.pop();
        for (let d = 0; d < 6; d++) {
          const j = isl.nb[i * 6 + d]!;
          if (j < 0 || isl.coastal[j]) continue;
          const nd = pull[i]! + step[i]!;
          if (nd < pull[j]!) {
            pull[j] = nd;
            heap.push(nd, j);
          }
        }
      }
    }

    riverNext = new Map<number, number>();
    flow = new Map<number, number>();
    riverStarts = [];
    const isRiver = (i: number) => riverNext.has(i);

    let D: Float64Array = pull;
    const natural = (i: number): number => {
      let best = -1;
      let bestV = Infinity;
      for (let d = 0; d < 6; d++) {
        const j = isl.nb[i * 6 + d]!;
        if (j < 0) continue;
        const v = isl.coastal[j] ? (field.outlets.includes(j) ? step[j]! : Infinity) : D[j]! + step[j]!;
        if (v < bestV) {
          bestV = v;
          best = d;
        }
      }
      return best;
    };

    // creeks (bog.md, art rules 3, 4, 7): water on moss runs straight, never forks or joins, touches no other river, and
    // meets a lake only head-on through a shore tile. A moss or shore step is allowed only if the straight line it starts
    // ends in a lake or back on open land
    const onMoss = (i: number) => {
      const k = bog.get(i);
      return k === 'moss' || k === 'shore';
    };
    const creekOk = (j: number, d: number, onPath: Set<number>, fromLake = false): boolean => {
      let t = j;
      for (let g = 0; g < 64; g++) {
        if (t < 0 || isl.coastal[t] || isRiver(t) || onPath.has(t)) return false;
        for (let e = 0; e < 6; e++) {
          const k = isl.nb[t * 6 + e]!;
          if (k >= 0 && isRiver(k) && !onPath.has(k)) return false;
        }
        const n = isl.nb[t * 6 + d]!;
        if (bog.get(t) === 'shore' && !(fromLake && t === j)) return n >= 0 && lakeOf.has(n);
        if (n < 0) return false;
        if (!onMoss(n)) return !lakeOf.has(n) && Number.isFinite(dist[n]!) && isl.terrain[n] !== 'mountain';
        t = n;
      }
      return false;
    };
    const dirOf = (a: number, b: number) => {
      for (let d = 0; d < 6; d++) if (isl.nb[a * 6 + d] === b) return d;
      return -1;
    };

    // a stream reaching a bog widens first (river-generation.md, Widen: a Straight tile, stream in, river out, in the
    // second half of the stream run): a bog creek has a river's profile. Returns the path index of the widening tile, or -1
    const widenAt = (path: number[], next: number): number => {
      const run = [...path, next];
      for (let i = run.length - 2; i >= Math.max(1, Math.floor((run.length - 1) / 2)); i--) {
        const a = dirOf(run[i - 1]!, run[i]!);
        const b = dirOf(run[i]!, run[i + 1]!);
        if (a >= 0 && a === b && !onMoss(run[i]!)) return i;
      }
      return -1;
    };
    const widenTiles = new Set<number>();
    let pendingWiden = -1;

    const walk = (start: number, rng: number, steer: boolean): number[] | null => {
      pendingWiden = -1;
      D = lakeOf.has(start) ? dist : pull;
      const leftLake = new Set<number>();
      const path = [start];
      const onPath = new Set([start]);
      let side = hash2(isl.tiles[start]!.q, isl.tiles[start]!.r, rng + 113) < 0.5 ? 1 : -1;
      let stretch = 0;
      let at = 0;
      let len = p.meanderMinStretch + Math.floor(hash2(start, stretch, rng + 127) * (p.meanderMaxStretch - p.meanderMinStretch + 1));
      let cur = start;
      const limit = isl.tiles.length;
      for (let guard = 0; guard < limit; guard++) {
        if (field.outlets.includes(cur) || (isl.coastal[cur] && path.length > 1)) return path;
        if (drySet.has(cur)) D = dist; // through a dry spot: on to the sea
        const lake = lakeOf.get(cur);
        if (lake) {
          D = dist; // past a lake: the plain sea field
          // the lake and its shore are closed to this river once it leaves: a river enters a lake once
          for (const t of lake.tiles) {
            leftLake.add(t);
            for (let e = 0; e < 6; e++) {
              const n = isl.nb[t * 6 + e]!;
              if (n >= 0 && bog.get(n) === 'shore') leftLake.add(n);
            }
          }
          // through the lake: leave head-on through a shore tile whose straight creek reaches open land, the cheapest such
          let exitT = -1;
          let exitJ = -1;
          let exitV = Infinity;
          for (const t of lake.tiles) {
            for (let d = 0; d < 6; d++) {
              const j = isl.nb[t * 6 + d]!;
              if (j < 0 || bog.get(j) !== 'shore' || onPath.has(j)) continue;
              if (!creekOk(j, d, onPath, true)) continue;
              // value: the sea cost where the creek comes out on land
              let e = j;
              while (onMoss(e)) e = isl.nb[e * 6 + d]!;
              if (dist[e]! < exitV) {
                exitV = dist[e]!;
                exitT = t;
                exitJ = j;
              }
            }
          }
          if (exitT < 0) return null;
          if (exitT !== cur) {
            path.push(exitT);
            onPath.add(exitT);
          }
          path.push(exitJ);
          onPath.add(exitJ);
          cur = exitJ;
          continue;
        }
        // on a creek: straight on, nothing else
        if (onMoss(cur) && path.length > 1) {
          const d = dirOf(path[path.length - 2]!, cur);
          const n = d >= 0 ? isl.nb[cur * 6 + d]! : -1;
          if (n < 0 || onPath.has(n)) return null;
          path.push(n);
          onPath.add(n);
          cur = n;
          continue;
        }
        const nat = natural(cur);
        if (nat < 0) return null;
        // meander sideways only away from the beach: a turned target that heads within 3 of the beach is not taken
        const turned = (nat + side + 6) % 6;
        const turnedTile = isl.nb[cur * 6 + turned]!;
        const target = steer && p.meanderSteer > 0 && at >= len * 0.25 && at < len * 0.75 && turnedTile >= 0 && beach[turnedTile]! > 3 ? turned : nat;
        let best = -1;
        let bestV = Infinity;
        for (let d = 0; d < 6; d++) {
          const j = isl.nb[cur * 6 + d]!;
          if (j < 0 || onPath.has(j)) continue;
          if (leftLake.has(j) && !lakeOf.has(cur)) continue;
          if (isl.coastal[j] && !field.outlets.includes(j)) continue;
          if (!Number.isFinite(D[j]!) && !field.outlets.includes(j)) continue;
          if (onMoss(j) && !creekOk(j, d, onPath)) continue;
          if (onMoss(j) && !onMoss(cur) && pendingWiden < 0 && !lakeOf.has(path[0]!) && widenAt(path, j) < 0) continue;
          // never beside its own earlier course (except the last two tiles)
          let selfTouch = false;
          for (let e = 0; e < 6; e++) {
            const k = isl.nb[j * 6 + e]!;
            if (k >= 0 && onPath.has(k) && k !== cur && k !== path[path.length - 2]) selfTouch = true;
          }
          if (selfTouch) continue;
          // never beside another river without joining it (river-generation.md): a tile next to an earlier river is
          // taken only if it is that river's own tile (a join)
          if (!isRiver(j)) {
            let besideOther = false;
            for (let e = 0; e < 6; e++) {
              const k = isl.nb[j * 6 + e]!;
              if (k >= 0 && isRiver(k) && !onPath.has(k)) besideOther = true;
            }
            // beside an earlier river: allowed only as the approach to a join, which happens on the next step
            if (besideOther && onMoss(j)) continue;
            if (besideOther) {
              const v = (field.outlets.includes(j) ? 0 : D[j]!) + step[j]! + 2;
              if (v < bestV) {
                bestV = v;
                best = j;
              }
              continue;
            }
          }
          const turn = Math.min((d - target + 6) % 6, (target - d + 6) % 6);
          const steerCost = turn === 0 ? 0 : turn === 1 ? p.meanderSteer * 0.5 : p.meanderSteer;
          const v = (field.outlets.includes(j) ? 0 : D[j]!) + step[j]! + (steer ? steerCost : 0);
          if (v < bestV) {
            bestV = v;
            best = j;
          }
        }
        if (best < 0) return null;
        if (onMoss(best) && !onMoss(cur) && pendingWiden < 0 && !lakeOf.has(path[0]!)) pendingWiden = widenAt(path, best);
        path.push(best);
        onPath.add(best);
        cur = best;
        if (isRiver(best)) return path; // joined another river
        if (!onMoss(best)) for (let e = 0; e < 6; e++) {
          const k = isl.nb[best * 6 + e]!;
          if (k >= 0 && isRiver(k) && !onPath.has(k)) {
            path.push(k);
            return path; // the approach tile joins the river beside it
          }
        }
        at++;
        if (at >= len) {
          at = 0;
          stretch++;
          side = -side;
          len = p.meanderMinStretch + Math.floor(hash2(start, stretch, rng + 127) * (p.meanderMaxStretch - p.meanderMinStretch + 1));
        }
      }
      return null;
    };

    const commit = (path: number[], sinkAtLake: boolean) => {
      riverStarts.push(path[0]!);
      for (let k = 0; k < path.length; k++) {
        const t = path[k]!;
        const l = lakeOf.get(t);
        if (l && l.role === 'still') l.role = sinkAtLake ? 'sink' : 'river';
        if (sinkAtLake && l) {
          if (!riverNext.has(t)) riverNext.set(t, -1);
          flow.set(t, (flow.get(t) ?? 0) + 1);
          return;
        }
        if (riverNext.has(t) && k > 0) {
          // joined: add flow downstream
          let x = t;
          for (let g = 0; g < isl.tiles.length && x >= 0; g++) {
            flow.set(x, (flow.get(x) ?? 0) + 1);
            x = riverNext.get(x)!;
          }
          riverNext.set(path[k - 1]!, t);
          return;
        }
        riverNext.set(t, k + 1 < path.length ? path[k + 1]! : -1);
        flow.set(t, (flow.get(t) ?? 0) + 1);
      }
    };

    for (const s of springs) {
      if (isRiver(s)) continue;
      const path = walk(s, isl.seed, true) ?? walk(s, isl.seed, false);
      if (!path || path.length < 3) continue;
      const sink = hash2(isl.tiles[s]!.q, isl.tiles[s]!.r, isl.seed + 131) < p.sinkChance && path.some((t) => lakeOf.has(t));
      if (pendingWiden >= 0) widenTiles.add(path[pendingWiden]!);
      commit(path, sink);
    }
    // spawns: lakes no river reached may start one
    for (const l of lakes) {
      if (l.role !== 'still') continue;
      const t = isl.tiles[l.anchor]!;
      if (hash2(t.q, t.r, isl.seed + 137) >= p.spawnChance) continue;
      let low = l.tiles[0]!;
      for (const x of l.tiles) if (dist[x]! < dist[low]!) low = x;
      const path = walk(low, isl.seed + 1, true) ?? walk(low, isl.seed + 1, false);
      if (!path || path.length < 3) continue;
      l.role = 'spawn';
      commit(path, false);
    }

    outletsUsed = field.outlets;
    widenTilesOut = widenTiles;
    const per = new Map<number, number[]>();
    for (const sp of riverStarts) {
      let x = sp;
      const seen = new Set<number>();
      while ((riverNext.get(x) ?? -1) >= 0 && !seen.has(x)) {
        seen.add(x);
        x = riverNext.get(x)!;
      }
      if (!per.has(x)) per.set(x, []);
      per.get(x)!.push(sp);
    }
    let added = false;
    for (const [, sps] of per) {
      if (sps.length <= 4) continue;
      const cq = sps.reduce((v, x) => v + isl.tiles[x]!.q, 0) / sps.length;
      const cr = sps.reduce((v, x) => v + isl.tiles[x]!.r, 0) / sps.length;
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < isl.tiles.length; i++) {
        if (!isl.coastal[i] || isl.terrain[i] === 'mountain' || field.outlets.includes(i)) continue;
        if (field.outlets.some((o) => hexDist(isl.tiles[i]!, isl.tiles[o]!) < 4)) continue;
        const t = isl.tiles[i]!;
        const dq = t.q - cq;
        const dr = t.r - cr;
        const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) {
        extra.push(best);
        added = true;
      }
    }
    if (!added) break;
  }
  const mouths = new Set<number>();
  for (const [t, nx] of riverNext) if (nx < 0 && isl.coastal[t]) mouths.add(t);
  // width: everything below a widening tile is river (flow shown as at least 2)
  const shown = new Map(flow);
  for (const w of widenTilesOut) {
    let x = riverNext.get(w) ?? -1;
    for (let g = 0; g < isl.tiles.length && x >= 0; g++) {
      shown.set(x, Math.max(2, shown.get(x) ?? 0));
      x = riverNext.get(x) ?? -1;
    }
  }
  return { riverNext, springs: riverStarts, flow: shown, bog, lakes, mossPatches, outlets: outletsUsed, mouths: [...mouths], drySpots, widen: [...widenTilesOut] };
}
