// Generation version 2: the peak rule, island edition. A bit-exact port of
// `scripts/mountain-gen-v2/peak_rule.py` (`IslandPlan`), which is THE reference; the backend's
// `Bjarnoy.Domain.World.Peaks.PeakRule` is the C# twin. Read the Python's header for the rule itself and
// docs/design/world-generation-rules.md ("Generation version 2") for the design.
//
// Everything the rule compares is an integer (strengths and scores in millionths, hash rolls in [0, 100000)); the
// only floats are the island input's spine numbers (s, d, w, len), read as given and only compared. Iteration
// orders are fixed: the catalogue's list order, rotations 0..5, exits in catalogue order, cells by (q, r).
// A cell is held as one number, `peakKey(q, r)`, which sorts like (q, r) and steps by plain addition.
//
// Coordinates are the game's axial (q, r). Directions `k` index `PEAK_DIRS` = the game's `NEIGHBOR_DIRS`; a rotation
// turns `k` into `k + 1`.
import catalogueJson from '../../../../shared/peak-catalogue.json';
import type { PeakIslandInput } from './worldGenerator';

/** The six directions the rule steps by: the game's `NEIGHBOR_DIRS` order. */
export const PEAK_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

const DOT2 = [2, 1, -1, -2, -1, 1]; // 2 cos(60 (k - h)) by (k - h) mod 6

// hash salts (docs/design/river-generation.md, hash-offset registry): odd numbers 701..727
const SALT_CORE_ORDER = 701;
const SALT_CORE_PIECE = 703;
const SALT_CORE_ROT = 705;
const SALT_ARM_PIECES = 707;
const SALT_ARM_SUMMIT = 709;
const SALT_ARM_SUMMIT_SIZE = 711;
const SALT_SUMMIT_MIX = 713;
const SALT_SCORE = 715;
const SALT_FOOTHILL = 717;
const SALT_FOOTHILL_KIND = 719;
const SALT_FOOTHILL_ROT = 721;
const SALT_LOOK_ORDER = 723;
/** Roll of a shoulder hex that decides Corrie art (`>= 50000`). Exported for the per-hex art in `worldGenerator.ts`. */
export const SALT_SHOULDER = 725;
/** A shoulder hex draws as a Corrie when its `SALT_SHOULDER` roll is at least this. */
export const SHOULDER_CORRIE_FROM = 50000;

const S1 = 1_000_000; // strength 1.0
const GAP = 1; // open hexes between two ranges
const EDGE_GAP = 1; // island land hexes around every mountain hex
const CHAIN_DECAY_PIECE = 800; // per mille kept per piece
const CHAIN_DECAY_HEX = 985; // and per hex of it (at most HEX_DECAY_CAP hexes)
const HEX_DECAY_CAP = 4;
const ARM_SHARE = 800; // per mille of the parent's strength an arm starts with
const ARM_PIECES_MIN = 1;
const ARM_PIECES_MAX = 2;
const SUMMIT_MIN = 120_000;
const SUMMIT_MIX: ReadonlyArray<readonly [number, number]> = [
  [5, 25_000],
  [7, 65_000],
  [8, 100_000],
]; // cumulative rolls
const MAX_SAME_TURNS = 2;
const BIG_ABOVE = 620_000;
const ARM_SUMMIT_P = 50_000;
const ARM_SUMMIT_FLOWER_P = 45_000;
const END_BELOW = 200_000;
const FORK_BONUS_MAIN = 300_000;
const FORK_BONUS_ARM = 100_000;
const TIP_FORK_BONUS = 1_500_000;
const TURN_WEIGHT = 350_000; // 0.70 * DOT2 / 2
const SIZE_WEIGHT = 1_000_000;
const HASH_WEIGHT = 6; // 0.6 * roll / 100000, in millionths
const FOOTHILL_P = 12_000;
const CORE_TRIES = 40;
// island scaling
const RANGE_AREA = 450; // eligible hexes per range
const MAX_RANGES = 24;
const MIN_RANGE_OK = 100; // an island with fewer mountain-capable hexes gets no range
const SHARE_MIN = 130;
const SHARE_MAX = 200;
const SHARE_FULL_AT = 6000; // budget per mille of the eligible hexes, by island size
const TWO_LANES_ABOVE_W = 26.0; // TerrainSampler.SecondCrestMinWidth
const LANE_OFFSET = 0.35;
const CORE_BAND = 0.6; // share of a range's band its core may sit in
const CORE_LANE = 0.2; // |d - lane| / w a core may be off its lane

const CORES = ['peaksc_massif19', 'peaksc_massif12', 'peaksc_massif10', 'peaksc_flower_fork'];
const FOOTHILLS = ['peaks_single_s', 'peaks_knoll', 'peaks_twin'];
const LOOKS = [
  'peakt_cirque7',
  'peakt_meltwater7',
  'peakt_paternoster3',
  'peakt_saddle4',
  'peakspring_bend_crook',
  'peakspring_end_mouth',
  'peakspring_flower_snowmelt',
  'peakspring_pair_hollow',
  'peakspring_seep',
  'peakfall_melt1',
  'peakfall_ribbon7',
  'peakfall_saddle3',
  'peakfall_steps3',
];
const FULL_ONLY = ['peakfall_ribbon7'];
const PLAIN = ['peakspring_seep', 'peakspring_pair_hollow', 'peakspring_flower_snowmelt'];
const GORGE_PIECE = 'peaksc_bend';

// ---- cell keys: sort like (q, r) and step by addition
const OFF = 1048576;
const W = 2097152;
const DIRD = PEAK_DIRS.map(([q, r]) => q * W + r);

/** The one-number key of axial cell `(q, r)`; keys sort like `(q, r)` and `key + dq * 2097152 + dr` steps. */
export function peakKey(q: number, r: number): number {
  return (q + OFF) * W + (r + OFF);
}
function qOf(key: number): number {
  return Math.floor(key / W) - OFF;
}
function rOf(key: number): number {
  return key - Math.floor(key / W) * W - OFF;
}
function delta(q: number, r: number): number {
  return q * W + r;
}
function mod6(v: number): number {
  return ((v % 6) + 6) % 6;
}

/** Cell `(q, r)` turned `k` steps of `PEAK_DIRS` about the origin. */
function rotCell(q: number, r: number, k: number): [number, number] {
  let x = q;
  let z = r;
  for (let i = 0; i < k % 6; i++) {
    const nx = x + z;
    z = -x;
    x = nx;
  }
  return [x + 0, z + 0];
}

// ---- the catalogue
interface CatPiece {
  name: string;
  size: number;
  /** a 1-hex range piece's own base art (turned by `baseRot` on top of the piece's rotation), else null */
  base: string | null;
  baseRot: number;
  cells: Array<[number, number]>;
  exits: Array<{ c: [number, number]; k: number }>;
  straight: boolean;
  /** per rotation: the cell offsets as key deltas */
  rotCells: number[][];
  /** per rotation: exit cell offsets as key deltas and the exit's direction already rotated */
  rotExits: Array<Array<{ d: number; k: number }>>;
  /** per rotation: the rotated exit cells' offsets (same order as `exits`), to anchor a piece on an entry */
  rotExitCell: number[][];
}

interface CatLook {
  name: string;
  cells: Array<[number, number]>;
  exits: Array<{ c: [number, number]; k: number }>;
  outflowCell: [number, number];
  outflowEdge: number;
  readability: string[];
  base: string;
}

interface RawCatalogue {
  pieces: Array<{ name: string; size: number; cells: number[][]; exits: Array<[number[], number]>; base?: string; baseRot?: number }>;
  looks: Array<{
    name: string;
    cells: number[][];
    exits: Array<[number[], number]>;
    outflowCell: number[];
    outflowEdge: number;
    readability: string[];
    base: string;
  }>;
  sideBases: Array<{ base: string; edges: number[] }>;
  gorge: { piece: string; look: string; edges: number[]; base: string; baseRot: number };
}

function loadCatalogue() {
  const raw = catalogueJson as unknown as RawCatalogue;
  const pieces: CatPiece[] = [];
  const byName = new Map<string, CatPiece>();
  for (const p of raw.pieces) {
    const cells = p.cells.map((c) => [c[0], c[1]] as [number, number]);
    const exits = p.exits.map(([c, k]) => ({ c: [c[0], c[1]] as [number, number], k }));
    const rotCells: number[][] = [];
    const rotExits: Array<Array<{ d: number; k: number }>> = [];
    const rotExitCell: number[][] = [];
    for (let rot = 0; rot < 6; rot++) {
      rotCells.push(
        cells.map((c) => {
          const [q, r] = rotCell(c[0], c[1], rot);
          return delta(q, r);
        }),
      );
      const re = exits.map((e) => {
        const [q, r] = rotCell(e.c[0], e.c[1], rot);
        return { d: delta(q, r), k: (e.k + rot) % 6 };
      });
      rotExits.push(re);
      rotExitCell.push(re.map((e) => e.d));
    }
    const ks = exits.map((e) => e.k);
    const piece: CatPiece = {
      name: p.name,
      size: p.size,
      base: p.base ?? null,
      baseRot: p.baseRot ?? 0,
      cells,
      exits,
      straight: ks.some((k) => ks.includes((k + 3) % 6)),
      rotCells,
      rotExits,
      rotExitCell,
    };
    pieces.push(piece);
    byName.set(p.name, piece);
  }
  const looks = new Map<string, CatLook>();
  for (const lk of raw.looks) {
    looks.set(lk.name, {
      name: lk.name,
      cells: lk.cells.map((c) => [c[0], c[1]] as [number, number]),
      exits: lk.exits.map(([c, k]) => ({ c: [c[0], c[1]] as [number, number], k })),
      outflowCell: [lk.outflowCell[0], lk.outflowCell[1]],
      outflowEdge: lk.outflowEdge,
      readability: lk.readability,
      base: lk.base,
    });
  }
  return { pieces, byName, looks, sideBases: raw.sideBases, gorgeEdges: raw.gorge.edges, gorgeBase: raw.gorge.base, gorgeBaseRot: raw.gorge.baseRot, gorgeLook: raw.gorge.look };
}

const CAT = loadCatalogue();

/** Open edges (sorted, joined) -> the side base with rock on exactly those sides, and its rotation index. */
const SIDE_BASES: Map<string, { base: string; rot: number }> = (() => {
  const m = new Map<string, { base: string; rot: number }>();
  for (const b of CAT.sideBases) {
    for (let rot = 0; rot < 6; rot++) {
      const key = sideBaseKey(b.edges.map((k) => (k + rot) % 6));
      if (!m.has(key)) m.set(key, { base: b.base, rot });
    }
  }
  return m;
})();

function sideBaseKey(dirs: readonly number[]): string {
  return [...new Set(dirs)].sort((a, b) => a - b).join(',');
}

/**
 * The side base a range hex with open edges `dirs` (0-5) draws in place of the grass base: rock on the whole side of each
 * open edge, down to the block's bottom. A hex's open edges are its exits and its seams onto the piece's own hexes; the rock
 * under them belongs to the base, never to the piece's top sprite (it would draw over the next hex's base). One base per
 * pattern up to rotation (catalogue `sideBases`); `rot` is the rotation index it is drawn at.
 */
export function peakSideBase(dirs: readonly number[]): { base: string; rot: number } | undefined {
  return SIDE_BASES.get(sideBaseKey(dirs));
}

/** The look's piece name a crossed gorge draws as (catalogue `gorge.look`, e.g. `peakt_gorge1`). */
export const PEAK_GORGE_LOOK: string = CAT.gorgeLook;

// ---- the plan this module hands out
export type PeakRole = 'summit' | 'crest' | 'shoulder';
export type PeakPieceKind = 'core' | 'main' | 'arm' | 'foothill';

/** One exit of a placed piece: the piece's own hex and the direction (`NEIGHBOR_DIRS` index) it leaves by. */
export interface PeakExit {
  q: number;
  r: number;
  dir: number;
}

export interface PeakPiece {
  name: string;
  anchorQ: number;
  anchorR: number;
  rotation: number;
  /** range id: 0.. for a range, negative for a foothill */
  range: number;
  kind: PeakPieceKind;
  cells: Array<[number, number]>;
  exits: PeakExit[];
  /** the base art the piece's (single) hex draws instead of the grass tile's, turned by `baseRot` on top of `rotation`; null when none */
  base: string | null;
  baseRot: number;
}

/** The spring a piece offers: which look sits there, where its own origin lies, and the hex and edge the water leaves by. */
export interface PeakSpring {
  look: string;
  anchorQ: number;
  anchorR: number;
  rotation: number;
  cellQ: number;
  cellR: number;
  /** outflow edge (`NEIGHBOR_DIRS` index) */
  edge: number;
  tier: 'reads' | 'plain';
  /** the look's base art name (catalogue `base`) */
  base: string;
}

/** A one-hex bend piece the water can cut through: its hex, the two edges (`NEIGHBOR_DIRS` indices) and the gorge art. */
export interface PeakGorge {
  q: number;
  r: number;
  edgeA: number;
  edgeB: number;
  /** the gorge look's base art and its rotation (catalogue `gorge.base`, `gorge.baseRot`) */
  base: string;
  baseRot: number;
}

/** What the peak rule decided for one green island. */
export interface PeakPlan {
  cellCol: number;
  cellRow: number;
  pieces: PeakPiece[];
  /** `peakKey` of every cell of every placed piece, foothills included: the island's mountain hexes */
  mountains: Set<number>;
  /** role per mountain hex, by `peakKey` */
  roles: Map<number, PeakRole>;
  /** the shoulder hexes that draw as a Corrie (the others draw as a Table), by `peakKey` */
  corrieShoulders: Set<number>;
  springs: PeakSpring[];
  gorges: PeakGorge[];
}

/** Whether `(q, r)` is a mountain hex of the plan. */
export function peakPlanHas(plan: PeakPlan, q: number, r: number): boolean {
  return plan.mountains.has(peakKey(q, r));
}

/** The role of mountain hex `(q, r)`, `undefined` for any other hex. */
export function peakRoleAt(plan: PeakPlan, q: number, r: number): PeakRole | undefined {
  return plan.roles.get(peakKey(q, r));
}

// ---- the rule
type Hash2Int = (x: number, y: number, seed: number) => number;

interface Placed {
  wc: number[];
  we: Array<{ c: number; k: number }>;
}

interface Cand {
  score: number;
  idx: number;
  pi: number;
  rot: number;
  anchor: number;
  wc: number[];
  we: Array<{ c: number; k: number }>;
}

interface OpenExit {
  s: number;
  order: number;
  t: number;
  back: number;
  rid: number;
  heading: number;
  left: number | null;
  src: number;
  since: number;
  run: number;
}

interface RawPiece {
  piece: CatPiece;
  anchor: number;
  rot: number;
  cells: number[];
  exits: Array<{ c: number; k: number }>;
  range: number;
  kind: PeakPieceKind;
}

function turnSign(travel: number, k: number): number {
  const d = mod6(k - travel + 3) - 3;
  return d > 0 ? 1 : d < 0 ? -1 : 0;
}

function turnRun(run: number, sign: number): number {
  if (sign === 0) return 0;
  return run * sign > 0 ? run + sign : sign;
}

function wantSize(s: number): number {
  if (s > BIG_ABOVE) return 5;
  if (s > 550_000) return 4;
  if (s > 380_000) return 3;
  if (s > END_BELOW) return 2;
  return 0;
}

function decay(s: number, hexes: number): number {
  let v = Math.floor((s * CHAIN_DECAY_PIECE) / 1000);
  for (let i = 0; i < Math.min(hexes, HEX_DECAY_CAP); i++) v = Math.floor((v * CHAIN_DECAY_HEX) / 1000);
  return v;
}

const lookRotations = new Map<string, Array<{ rc: number[]; re: Array<{ d: number; k: number }> }>>();

/** The look's cells and exits turned `r` steps, as key deltas; computed once per look and rotation. */
function lookRotation(look: CatLook, r: number): { rc: number[]; re: Array<{ d: number; k: number }> } {
  let rots = lookRotations.get(look.name);
  if (rots === undefined) {
    rots = [];
    for (let i = 0; i < 6; i++) {
      rots.push({
        rc: look.cells.map((c) => {
          const [q, z] = rotCell(c[0], c[1], i);
          return delta(q, z);
        }),
        re: look.exits.map((e) => {
          const [q, z] = rotCell(e.c[0], e.c[1], i);
          return { d: delta(q, z), k: (e.k + i) % 6 };
        }),
      });
    }
    lookRotations.set(look.name, rots);
  }
  return rots[r];
}

/** Reusable per-cell marks for `keepsLandWhole`'s floods, sized to the largest box seen; a stamp tells this call's marks apart. */
interface FloodScratch {
  stamp: number;
  reachedAt: Int32Array;
  outsideAt: Int32Array;
  freeAt: Int32Array;
  freeVal: Uint8Array;
}
let floodScratchBuf: FloodScratch | null = null;
function floodScratch(size: number): FloodScratch {
  if (floodScratchBuf === null || floodScratchBuf.reachedAt.length < size || floodScratchBuf.stamp > 2_000_000_000) {
    const n = Math.max(size, floodScratchBuf?.reachedAt.length ?? 0);
    floodScratchBuf = { stamp: 0, reachedAt: new Int32Array(n), outsideAt: new Int32Array(n), freeAt: new Int32Array(n), freeVal: new Uint8Array(n) };
  }
  return floodScratchBuf;
}

class IslandPlan {
  private readonly land = new Set<number>();
  private readonly elig = new Map<number, PeakIslandInput['eligible'][number]>();
  private readonly len: number;
  private readonly ok = new Set<number>();
  private readonly owner = new Map<number, number>();
  private readonly reserved = new Map<number, number>();
  /** Union-find over the blocked hexes (`owner` or `reserved`, which only ever grow), with each component's (q, r) box. */
  private readonly blockedParent = new Map<number, number>();
  private readonly blockedBox = new Map<number, [number, number, number, number]>();
  readonly pieces: RawPiece[] = [];
  private exitsOpen: OpenExit[] = [];
  private order = 0;
  private readonly mainCells = new Set<number>();
  private readonly budget: number;
  private used = 0;
  private readonly nRanges: number;
  springs: Array<{ look: string; anchor: number; rot: number; cell: number; edge: number; tier: 'reads' | 'plain' }> = [];
  gorges: Array<{ cell: number; edges: number[] }> = [];

  private readonly seed: number;
  private readonly hash2Int: Hash2Int;

  constructor(seed: number, island: PeakIslandInput, hash2Int: Hash2Int) {
    this.seed = seed;
    this.hash2Int = hash2Int;
    for (const [q, r] of island.land) this.land.add(peakKey(q, r));
    for (const e of island.eligible) this.elig.set(peakKey(e.q, e.r), e);
    this.len = island.len;
    // where a mountain hex may go: eligible, with EDGE_GAP rings of island land around it
    for (const c of this.elig.keys()) {
      let all = true;
      for (let n = 1; n <= EDGE_GAP && all; n++) {
        for (let k = 0; k < 6; k++) {
          if (!this.land.has(c + n * DIRD[k])) {
            all = false;
            break;
          }
        }
      }
      if (all) this.ok.add(c);
    }
    const nOk = this.ok.size;
    const share = SHARE_MIN + Math.floor(((SHARE_MAX - SHARE_MIN) * Math.min(nOk, SHARE_FULL_AT)) / SHARE_FULL_AT);
    this.budget = Math.floor((nOk * share) / 1000);
    this.nRanges = Math.min(
      MAX_RANGES,
      Math.max(nOk >= MIN_RANGE_OK ? 1 : 0, Math.floor((nOk + Math.floor(RANGE_AREA / 2)) / RANGE_AREA)),
    );
  }

  private h(salt: number, a: number, b: number): number {
    return this.hash2Int(a, b, this.seed + salt);
  }

  private h3(salt: number, a: number, b: number, c: number): number {
    return this.hash2Int(this.hash2Int(a, b, this.seed + salt), c, this.seed + salt);
  }

  private hk(salt: number, key: number): number {
    return this.h(salt, qOf(key), rOf(key));
  }

  // ---- geometry
  private placed(pi: number, rot: number, anchor: number): Placed {
    const p = CAT.pieces[pi];
    return {
      wc: p.rotCells[rot].map((d) => anchor + d),
      we: p.rotExits[rot].map((e) => ({ c: anchor + e.d, k: e.k })),
    };
  }

  private clearOfOthers(cell: number, rid: number): boolean {
    for (let d = 1; d <= GAP; d++) {
      for (let k = 0; k < 6; k++) {
        const n = cell + d * DIRD[k];
        const o = this.owner.has(n) ? this.owner.get(n) : this.reserved.get(n);
        if (o !== undefined && o !== rid) return false;
      }
    }
    return true;
  }

  private canTake(
    wc: number[],
    we: Array<{ c: number; k: number }>,
    rid: number,
    entry: number | null,
    entryEdge: { c: number; k: number } | null,
  ): boolean {
    const cellset = new Set(wc);
    for (const c of wc) {
      if (!this.ok.has(c) || this.owner.has(c)) return false;
      if (this.reserved.has(c) && c !== entry) return false;
      if (!this.clearOfOthers(c, rid)) return false;
    }
    for (const { c, k } of we) {
      const t = c + DIRD[k];
      if (t === entry) continue;
      if (cellset.has(t)) return false;
      if (this.owner.has(t)) {
        if (!(entryEdge !== null && entryEdge.c === c && entryEdge.k === k)) return false;
        continue;
      }
      if (!this.ok.has(t) || this.reserved.has(t) || !this.clearOfOthers(t, rid)) return false;
    }
    return true;
  }

  private blockedRoot(c: number): number {
    let r = c;
    for (let p = this.blockedParent.get(r) as number; p !== r; p = this.blockedParent.get(r) as number) r = p;
    for (let x = c; x !== r; ) {
      const p = this.blockedParent.get(x) as number;
      this.blockedParent.set(x, r);
      x = p;
    }
    return r;
  }

  /** The (q, r) box of the blocked component holding `c`, or undefined when `c` is not blocked. */
  private blockedBoxOf(c: number): [number, number, number, number] | undefined {
    if (!this.blockedParent.has(c)) return undefined;
    return this.blockedBox.get(this.blockedRoot(c));
  }

  /** Records `c` as blocked (owned or reserved) and joins it to the blocked components beside it. */
  private markBlocked(c: number): void {
    if (this.blockedParent.has(c)) return;
    const q = qOf(c);
    const r = rOf(c);
    this.blockedParent.set(c, c);
    this.blockedBox.set(c, [q, q, r, r]);
    for (const d of DIRD) {
      const n = c + d;
      if (!this.blockedParent.has(n)) continue;
      const a = this.blockedRoot(c);
      const b = this.blockedRoot(n);
      if (a === b) continue;
      const ba = this.blockedBox.get(a) as [number, number, number, number];
      const bb = this.blockedBox.get(b) as [number, number, number, number];
      this.blockedParent.set(b, a);
      this.blockedBox.delete(b);
      this.blockedBox.set(a, [Math.min(ba[0], bb[0]), Math.max(ba[1], bb[1]), Math.min(ba[2], bb[2]), Math.max(ba[3], bb[3])]);
    }
  }

  // ---- the pass guarantee
  private keepsLandWhole(wc: number[], we: Array<{ c: number; k: number }>, entryEdge: { c: number; k: number } | null): boolean {
    const news: number[] = [];
    const seen = new Set<number>();
    for (const c of wc) {
      if (!this.owner.has(c) && !this.reserved.has(c) && !seen.has(c)) {
        news.push(c);
        seen.add(c);
      }
    }
    for (const { c, k } of we) {
      if (entryEdge !== null && entryEdge.c === c && entryEdge.k === k) continue;
      const t = c + DIRD[k];
      if (!this.owner.has(t) && !this.reserved.has(t) && !seen.has(t)) {
        news.push(t);
        seen.add(t);
      }
    }
    if (news.length === 0) return true;

    const blocked = (c: number) => this.owner.has(c) || this.reserved.has(c) || seen.has(c);

    // the mountain blob the new hexes join (every range and foothill touching them); a pocket of free land
    // it could close off lies inside its (q, r) box, since mountains never touch non-land (EDGE_GAP). The blob is the
    // new hexes plus every blocked component beside them, so its box is theirs and those components' boxes.
    let qmin = Infinity;
    let qmax = -Infinity;
    let rmin = Infinity;
    let rmax = -Infinity;
    for (const c of news) {
      const q = qOf(c);
      const r = rOf(c);
      if (q < qmin) qmin = q;
      if (q > qmax) qmax = q;
      if (r < rmin) rmin = r;
      if (r > rmax) rmax = r;
      for (const d of DIRD) {
        const box = this.blockedBoxOf(c + d);
        if (box === undefined) continue;
        if (box[0] < qmin) qmin = box[0];
        if (box[1] > qmax) qmax = box[1];
        if (box[2] < rmin) rmin = box[2];
        if (box[3] > rmax) rmax = box[3];
      }
    }

    const free = (c: number) => this.land.has(c) && !blocked(c);

    const border: number[] = [];
    for (const c of news) {
      for (const d of DIRD) {
        const n = c + d;
        if (free(n)) border.push(n);
      }
    }
    // every free hex beside the new ones must still reach free land outside the box. The floods stay inside the box,
    // so they mark the box's cells in reusable stamped arrays (`floodScratch`) instead of building Sets of keys.
    const qW = qmax - qmin + 1;
    const rH = rmax - rmin + 1;
    const sc = floodScratch(qW * rH);
    const call = ++sc.stamp;
    const idxOf = (c: number) => (qOf(c) - qmin) * rH + (rOf(c) - rmin);
    const inBox = (c: number) => {
      const q = qOf(c);
      const r = rOf(c);
      return q >= qmin && q <= qmax && r >= rmin && r <= rmax;
    };
    /** `free(c)` for a cell inside the box, asked once per call. */
    const freeIn = (i: number, c: number) => {
      if (sc.freeAt[i] !== call) {
        sc.freeAt[i] = call;
        sc.freeVal[i] = free(c) ? 1 : 0;
      }
      return sc.freeVal[i] === 1;
    };
    for (const b of border) {
      const bIn = inBox(b);
      const bi = bIn ? idxOf(b) : -1;
      if (bIn && sc.outsideAt[bi] === call) continue;
      const flood = ++sc.stamp;
      if (bIn) sc.reachedAt[bi] = flood;
      const reached: number[] = bIn ? [bi] : [];
      const st = [b];
      let escaped = false;
      while (st.length > 0 && !escaped) {
        const c = st.pop() as number;
        for (const d of DIRD) {
          const n = c + d;
          if (!inBox(n)) {
            // the flood leaves the box: free land outside it (a hex outside the box is never in `outside`)
            if (n !== b && free(n)) {
              escaped = true;
              break;
            }
            continue;
          }
          const i = idxOf(n);
          if (sc.reachedAt[i] === flood || !freeIn(i, n)) continue;
          if (sc.outsideAt[i] === call) {
            escaped = true;
            break;
          }
          sc.reachedAt[i] = flood;
          reached.push(i);
          st.push(n);
        }
      }
      if (!escaped) return false;
      for (const i of reached) sc.outsideAt[i] = call;
    }
    return true;
  }

  // ---- placing
  /** The spine axis at t, turned to agree with hd (a main way follows the spine). */
  private headingAt(t: number, hd: number): number {
    const e = this.elig.get(t);
    if (e === undefined) return hd;
    const a = e.axis;
    return DOT2[mod6(a - hd)] > 0 ? a : a + 3;
  }

  private put(
    pi: number,
    rot: number,
    anchor: number,
    rid: number,
    strength: number,
    heading: number,
    entryEdge: { c: number; k: number } | null,
    left: number | null,
    since: number,
    run: number,
  ): void {
    const { wc, we } = this.placed(pi, rot, anchor);
    const piece = CAT.pieces[pi];
    const size = piece.size;
    for (const c of wc) {
      this.owner.set(c, rid);
      this.reserved.delete(c);
      this.markBlocked(c);
    }
    this.pieces.push({
      piece,
      anchor,
      rot,
      cells: wc,
      exits: we,
      range: rid,
      kind: entryEdge === null ? 'core' : left === null ? 'main' : 'arm',
    });
    this.used += wc.length;
    const onward = we.filter((e) => !(entryEdge !== null && e.c === entryEdge.c && e.k === entryEdge.k));
    if (onward.length === 0) return;
    let best = onward[0];
    for (const e of onward) if (DOT2[mod6(e.k - heading)] > DOT2[mod6(best.k - heading)]) best = e;
    const mains = [best];
    if (entryEdge === null) {
      let worst = onward[0];
      for (const e of onward) if (DOT2[mod6(e.k - heading)] < DOT2[mod6(worst.k - heading)]) worst = e;
      mains.push(worst);
    }
    const sOn = decay(strength, wc.length);
    const sinceOn = size >= 5 ? 0 : Math.max(since, 0) + 1;
    if (left === null) for (const c of wc) this.mainCells.add(c);
    for (const e of onward) {
      const c = e.c;
      const k = e.k;
      const t = c + DIRD[k];
      this.reserved.set(t, rid);
      this.markBlocked(t);
      const isMain = mains.some((m) => m.c === c && m.k === k);
      const s = isMain ? sOn : Math.floor((sOn * ARM_SHARE) / 1000);
      let hd: number;
      if (isMain) {
        hd = DOT2[mod6(k - heading)] >= 0 ? heading : (heading + 3) % 6;
        hd = mod6(this.headingAt(t, hd));
      } else {
        hd = k;
      }
      let lf: number | null;
      if (left === null) {
        lf = isMain
          ? null
          : ARM_PIECES_MIN + Math.floor((this.hk(SALT_ARM_PIECES, t) * (ARM_PIECES_MAX - ARM_PIECES_MIN + 1)) / 100000);
      } else {
        lf = isMain ? left - 1 : Math.min(1, left - 1);
      }
      this.order += 1;
      let runOn: number;
      if (isMain && lf === null && entryEdge !== null) {
        runOn = turnRun(run, turnSign((entryEdge.k + 3) % 6, k));
      } else {
        runOn = 0;
      }
      this.exitsOpen.push({
        s,
        order: this.order,
        t,
        back: (k + 3) % 6,
        rid,
        heading: hd,
        left: lf,
        src: c,
        since: isMain && lf === null ? sinceOn : 0,
        run: runOn,
      });
    }
  }

  private fillExit(
    s: number,
    t: number,
    back: number,
    rid: number,
    heading: number,
    src: number,
    left: number | null,
    floorIn = 2,
    since = 0,
    run = 0,
  ): boolean {
    let floor = floorIn;
    const over = this.used >= this.budget;
    let want = s < END_BELOW || over || left === 0 ? 0 : wantSize(s);
    const summit = left === null && want > 0 && floor === 2 && since >= 1 && s >= SUMMIT_MIN;
    const armOpen =
      left !== null &&
      since >= 0 &&
      this.mainCells.has(src) &&
      want > 0 &&
      floor === 2 &&
      this.hk(SALT_ARM_SUMMIT, t) < ARM_SUMMIT_P;
    if (armOpen) {
      floor = 5;
      want = this.hk(SALT_ARM_SUMMIT_SIZE, t) < ARM_SUMMIT_FLOWER_P ? 5 : 7;
    } else if (left === 1 && floor === 2 && want > 0 && since >= 0) {
      floor = 1;
    }
    if (summit) {
      floor = 5;
      const r = this.hk(SALT_SUMMIT_MIX, t);
      for (const [size, upto] of SUMMIT_MIX) {
        if (r < upto) {
          want = size;
          break;
        }
      }
    }
    const entryEdge = { c: t, k: back };
    const cands: Cand[] = [];
    const tq = qOf(t);
    const tr = rOf(t);
    for (let pi = 0; pi < CAT.pieces.length; pi++) {
      const piece = CAT.pieces[pi];
      if (piece.straight) continue;
      const size = piece.size;
      if (want === 0) {
        if (size !== 0) continue;
      } else if (size > want + 1 || size < floor) {
        continue;
      }
      for (let rot = 0; rot < 6; rot++) {
        for (let ei = 0; ei < piece.exits.length; ei++) {
          if ((piece.exits[ei].k + rot) % 6 !== back) continue;
          const anchor = t - piece.rotExitCell[rot][ei];
          const { wc, we } = this.placed(pi, rot, anchor);
          if (!this.canTake(wc, we, rid, t, entryEdge)) continue;
          if (size > 0 && this.used + wc.length > this.budget) continue;
          const onward = we.filter((e) => !(e.c === entryEdge.c && e.k === entryEdge.k)).map((e) => e.k);
          if (left === null && onward.length > 0 && want > 0) {
            let kMain = onward[0];
            for (const k of onward) if (DOT2[mod6(k - heading)] > DOT2[mod6(kMain - heading)]) kMain = k;
            if (Math.abs(turnRun(run, turnSign((back + 3) % 6, kMain))) > MAX_SAME_TURNS) continue;
          }
          let turn = 0;
          if (onward.length > 0) {
            turn = -Infinity;
            for (const k of onward) turn = Math.max(turn, DOT2[mod6(k - heading)]);
          }
          let score =
            -SIZE_WEIGHT * Math.abs(size - want) + TURN_WEIGHT * turn + HASH_WEIGHT * this.h3(SALT_SCORE, tq, tr, pi * 6 + rot);
          if (piece.exits.length >= 3 && want >= 2) score += left === null ? FORK_BONUS_MAIN : FORK_BONUS_ARM;
          if (floor === 1 && size === 1 && piece.exits.length >= 3) score += TIP_FORK_BONUS;
          cands.push({ score, idx: cands.length, pi, rot, anchor, wc, we });
        }
      }
    }
    // best score first; equal scores keep the enumeration order (the study's `score > best`)
    cands.sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const cd of cands) {
      if (!this.keepsLandWhole(cd.wc, cd.we, entryEdge)) continue;
      this.put(cd.pi, cd.rot, cd.anchor, rid, s, heading, entryEdge, left, since, run);
      return true;
    }
    if (floor === 5) return this.fillExit(s, t, back, rid, heading, src, left, 2, -9, run);
    if (want > 0 && floor > 1) return this.fillExit(s, t, back, rid, heading, src, left, 1, since, run);
    return want > 0 && this.fillExit(0, t, back, rid, heading, src, 0);
  }

  // ---- cores
  private coreCandidates(i: number): number[] {
    let anyWide = false;
    for (const e of this.elig.values()) {
      if (e.w > TWO_LANES_ABOVE_W) {
        anyWide = true;
        break;
      }
    }
    const lanes = anyWide ? 2 : 1;
    const bands = Math.floor((this.nRanges + lanes - 1) / lanes);
    const band = Math.floor(i / lanes);
    const lane = i % lanes;
    const half = this.len / (2 * bands);
    const sI = half * (2 * band + 1);
    const off = lanes === 1 ? 0.0 : lane === 0 ? LANE_OFFSET : -LANE_OFFSET;
    const out: Array<{ h: number; c: number }> = [];
    for (const c of [...this.ok].sort((a, b) => a - b)) {
      const e = this.elig.get(c) as PeakIslandInput['eligible'][number];
      if (Math.abs(e.s - sI) <= half * CORE_BAND && Math.abs(e.d - off * e.w) <= CORE_LANE * e.w) {
        out.push({ h: this.hk(SALT_CORE_ORDER, c), c });
      }
    }
    out.sort((a, b) => a.h - b.h || a.c - b.c);
    return out.slice(0, CORE_TRIES).map((o) => o.c);
  }

  private placeCore(rid: number): boolean {
    const cores = CORES.map((n) => CAT.pieces.findIndex((p) => p.name === n));
    for (const c of this.coreCandidates(rid)) {
      const first = Math.floor((this.hk(SALT_CORE_PIECE, c) * CORES.length) / 100000);
      const r0 = Math.floor((this.hk(SALT_CORE_ROT, c) * 6) / 100000);
      for (let j = 0; j < CORES.length; j++) {
        const pi = cores[(first + j) % CORES.length];
        for (let dr = 0; dr < 6; dr++) {
          const rot = (r0 + dr) % 6;
          const { wc, we } = this.placed(pi, rot, c);
          if (this.used + wc.length > this.budget) continue;
          if (!this.canTake(wc, we, rid, null, null) || !this.keepsLandWhole(wc, we, null)) continue;
          this.put(pi, rot, c, rid, S1, (this.elig.get(c) as PeakIslandInput['eligible'][number]).axis, null, null, 0, 0);
          return true;
        }
      }
    }
    return false;
  }

  run(): this {
    for (let rid = 0; rid < this.nRanges; rid++) this.placeCore(rid);
    while (this.exitsOpen.length > 0) {
      this.exitsOpen.sort(
        (a, b) => Number(a.left !== null) - Number(b.left !== null) || b.s - a.s || a.order - b.order,
      );
      const e = this.exitsOpen.shift() as OpenExit;
      if (!this.fillExit(e.s, e.t, e.back, e.rid, e.heading, e.src, e.left, 2, e.since, e.run)) {
        throw new Error(`exit at ${qOf(e.t)},${rOf(e.t)} could not be closed`);
      }
    }
    // foothills: a single peak on a hex touching a range, two never touching
    const ranges = new Set<number>();
    for (const [c, r] of this.owner) if (r >= 0) ranges.add(c);
    for (const c of [...this.ok].sort((a, b) => a - b)) {
      if (this.owner.has(c)) continue;
      if (!DIRD.some((d) => ranges.has(c + d))) continue;
      if (DIRD.some((d) => (this.owner.get(c + d) ?? 0) < 0)) continue;
      if (this.hk(SALT_FOOTHILL, c) >= FOOTHILL_P) continue;
      if (!this.keepsLandWhole([c], [], null)) continue;
      const rid = -1 - this.pieces.length;
      const name = FOOTHILLS[Math.floor((this.hk(SALT_FOOTHILL_KIND, c) * 3) / 100000)];
      const rot = Math.floor((this.hk(SALT_FOOTHILL_ROT, c) * 6) / 100000);
      this.owner.set(c, rid);
      this.markBlocked(c);
      this.pieces.push({
        piece: CAT.byName.get(name) as CatPiece,
        anchor: c,
        rot,
        cells: [c],
        exits: [],
        range: rid,
        kind: 'foothill',
      });
    }
    this.checkClosed();
    this.waterSlots();
    return this;
  }

  private checkClosed(): void {
    const edges = new Set<number>();
    for (const p of this.pieces) for (const e of p.exits) edges.add(e.c * 8 + e.k);
    for (const p of this.pieces) {
      for (const e of p.exits) {
        if (!edges.has((e.c + DIRD[e.k]) * 8 + (e.k + 3) % 6)) {
          throw new Error(`open exit at ${qOf(e.c)},${rOf(e.c)} dir ${e.k}`);
        }
      }
    }
    if (this.reserved.size > 0) throw new Error('reservations left');
  }

  // ---- cell roles (singleTile art) and water slots
  roles(): Map<number, PeakRole> {
    const out = new Map<number, PeakRole>();
    for (const p of this.pieces) {
      const cells = new Set(p.cells);
      const exitCells = new Set(p.exits.map((e) => e.c));
      for (const c of p.cells) {
        let role: PeakRole;
        if (p.kind === 'foothill') role = 'summit';
        else if (p.cells.length <= 2) role = 'crest';
        else if (c === p.anchor || DIRD.every((d) => cells.has(c + d))) role = 'summit';
        else if (exitCells.has(c)) role = 'crest';
        else role = 'shoulder';
        out.set(c, role);
      }
    }
    return out;
  }

  /** The placements of `look` that cover exactly the piece's cells and exits, as (offset key, rotation). */
  private fits(look: CatLook, wcells: number[], wexits: Array<{ c: number; k: number }>): Array<{ off: number; r: number }> {
    const res: Array<{ off: number; r: number }> = [];
    // A look covers as many cells and exits as each of its rotations: one of another size never fits, so skip the sets.
    const r0 = lookRotation(look, 0);
    if (r0.rc.length !== wcells.length || r0.re.length !== wexits.length) return res;
    const tc = new Set(wcells);
    const te = new Set(wexits.map((e) => e.c * 8 + e.k));
    for (let r = 0; r < 6; r++) {
      const { rc, re } = lookRotation(look, r);
      const c0 = rc[0];
      for (const w of wcells) {
        const off = w - c0;
        const cs = new Set(rc.map((d) => off + d));
        if (cs.size !== tc.size || ![...cs].every((c) => tc.has(c))) continue;
        const es = new Set(re.map((e) => (off + e.d) * 8 + e.k));
        if (es.size !== te.size || ![...es].every((e) => te.has(e))) continue;
        res.push({ off, r });
      }
    }
    return res;
  }

  /**
   * Per placed range piece, the spring the water rule offers there: the looks of its slot readable in the placed
   * rotation (FULL_ONLY looks only at full), else a PLAIN spring of the shape, in hashed order; the first whose
   * outflow faces free land is the slot.
   */
  private waterSlots(): void {
    this.springs = [];
    this.gorges = [];
    for (const p of this.pieces) {
      if (p.kind === 'foothill') continue;
      if (p.piece.name === GORGE_PIECE) {
        this.gorges.push({ cell: p.anchor, edges: CAT.gorgeEdges.map((k) => (k + p.rot) % 6) });
      }
      let opts: Array<{ n: string; a: number; r: number }> = [];
      let tier: 'reads' | 'plain' = 'reads';
      for (const n of LOOKS) {
        const lk = CAT.looks.get(n) as CatLook;
        for (const { off, r } of this.fits(lk, p.cells, p.exits)) {
          const band = lk.readability[r];
          if (band === 'full' || (band === 'good' && !FULL_ONLY.includes(n))) opts.push({ n, a: off, r });
        }
      }
      if (opts.length === 0) {
        tier = 'plain';
        for (const n of PLAIN) {
          for (const { off, r } of this.fits(CAT.looks.get(n) as CatLook, p.cells, p.exits)) opts.push({ n, a: off, r });
        }
      }
      if (opts.length === 0) continue;
      const k = Math.floor((this.hk(SALT_LOOK_ORDER, p.anchor) * opts.length) / 100000);
      opts = [...opts.slice(k), ...opts.slice(0, k)];
      for (const { n, a, r } of opts) {
        const lk = CAT.looks.get(n) as CatLook;
        const [oq, oz] = rotCell(lk.outflowCell[0], lk.outflowCell[1], r);
        const oc = a + delta(oq, oz);
        const edge = (lk.outflowEdge + r) % 6;
        const t = oc + DIRD[edge];
        if (this.land.has(t) && !this.owner.has(t)) {
          this.springs.push({ look: n, anchor: a, rot: r, cell: oc, edge, tier });
          break;
        }
      }
    }
  }

  /** The hexes whose `SALT_SHOULDER` roll makes a shoulder a Corrie, among the plan's shoulders. */
  corrieShoulders(roles: Map<number, PeakRole>): Set<number> {
    const out = new Set<number>();
    for (const [c, role] of roles) if (role === 'shoulder' && this.hk(SALT_SHOULDER, c) >= SHOULDER_CORRIE_FROM) out.add(c);
    return out;
  }
}

function coordOf(key: number): [number, number] {
  return [qOf(key), rOf(key)];
}

/**
 * Runs the peak rule on one green island. `hash2Int` is `worldGenerator.ts`'s `hash2Int` (passed in so this module
 * does not import its caller); `seed` is the world seed. Mirrors `PeakRule.Build` (backend).
 */
export function buildPeakPlan(seed: number, island: PeakIslandInput, hash2Int: Hash2Int): PeakPlan {
  const ip = new IslandPlan(seed, island, hash2Int).run();
  const roles = ip.roles();
  const mountains = new Set<number>(roles.keys());
  const pieces: PeakPiece[] = ip.pieces.map((p) => ({
    name: p.piece.name,
    anchorQ: qOf(p.anchor),
    anchorR: rOf(p.anchor),
    rotation: p.rot,
    range: p.range,
    kind: p.kind,
    cells: p.cells.map(coordOf),
    exits: p.exits.map((e) => ({ q: qOf(e.c), r: rOf(e.c), dir: e.k })),
    base: p.piece.base,
    baseRot: p.piece.baseRot,
  }));
  return {
    cellCol: island.cellCol,
    cellRow: island.cellRow,
    pieces,
    mountains,
    roles,
    corrieShoulders: ip.corrieShoulders(roles),
    springs: ip.springs.map((s) => ({
      look: s.look,
      anchorQ: qOf(s.anchor),
      anchorR: rOf(s.anchor),
      rotation: s.rot,
      cellQ: qOf(s.cell),
      cellR: rOf(s.cell),
      edge: s.edge,
      tier: s.tier,
      base: (CAT.looks.get(s.look) as CatLook).base,
    })),
    gorges: ip.gorges.map((g) => ({
      q: qOf(g.cell),
      r: rOf(g.cell),
      edgeA: g.edges[0],
      edgeB: g.edges[1],
      base: CAT.gorgeBase,
      baseRot: CAT.gorgeBaseRot,
    })),
  };
}
