// The first-claim rule for overlapping realms — a client-side port of the backend's
// `Bjarnoy.Domain.Buildings.RealmClaims` (docs/design/combat.md section 1, docs/design/economy.md chain rule,
// docs/tech/realm-claims.md). Same algorithm, same tie-breaks:
//   - a realm is one player's settlements on one island;
//   - a hex belongs to the realm that claimed it first for as long as that realm's claim still covers it; when it stops, the
//     realm that has covered it longest gets it; at the same moment the older settlement wins; a beach camp holds its own hex;
//   - a tower claims only while connected: a path of hexes its own realm HOLDS leads from one of its longhouses to the tower.
//
// Pure and order-independent. Only demo/offline mode and the docs example maps resolve claims here; with a server the holders
// arrive from it (`claim-holders`, `SettlementResponse.realm[].held`) and the map draws those. The caller stores `coverage` and
// hands it back as `previous` on the next call; nothing else is state.
import { neighbors, type AxialCoord } from '../hex/coords';
import { centreClaimDiscs, towerClaimRadiusForLevel, type ClaimDisc } from './shoreline';
import { giantCoverage } from './giantTiles';
import { claimsWithGiants } from './territory';

/** One settlement as the rule sees it: its longhouse hex and level, its beach camp flag and its standing towers (level 1 or more). */
export interface ClaimSettlementInput {
  id: string;
  q: number;
  r: number;
  level: number;
  isBeachCamp?: boolean;
  towers: ReadonlyArray<{ q: number; r: number; level: number }>;
}

/** One realm: all settlements of one player on one island. `key` identifies it and breaks ties between equally old realms. */
export interface ClaimRealmInput {
  key: string;
  settlements: readonly ClaimSettlementInput[];
}

/** A realm reaches a hex and has done so since `since` (any increasing number: a clock or a step counter). */
export interface ClaimCoverage {
  realm: string;
  q: number;
  r: number;
  since: number;
}

/** The holder of one hex: its realm and the realm's oldest settlement whose active disc covers it. */
export interface ClaimHolder {
  realm: string;
  settlementId: string;
}

export interface ClaimResolution {
  /** Every held hex (`"q,r"`) with its holder. */
  readonly holders: ReadonlyMap<string, ClaimHolder>;
  /** One row per (realm, hex) the realm's connected claim covers now, held or not; pass it back as `previous`. */
  readonly coverage: readonly ClaimCoverage[];
  /** Whether `realm` holds `at`. */
  holds(realm: string, at: AxialCoord): boolean;
  /** Whether the standing tower of `settlementId` on `at` is connected. */
  isTowerConnected(settlementId: string, at: AxialCoord): boolean;
  /** The settlement's centre disc (none for a destroyed longhouse) followed by its connected towers' discs. */
  discsOf(settlementId: string): ClaimDisc[];
  /** The hexes whose holder settlement is `settlementId`. */
  heldHexesOf(settlementId: string): AxialCoord[];
}

/** Hexes `(q .. q + length - 1, r)`: the compact way the server sends a set of hexes. */
export interface HexRun {
  q: number;
  r: number;
  length: number;
}

/** The hex keys (`"q,r"`) of a list of runs. */
export function expandRuns(runs: ReadonlyArray<HexRun>): Set<string> {
  const keys = new Set<string>();
  for (const run of runs) for (let i = 0; i < run.length; i++) keys.add(hexKey(run.q + i, run.r));
  return keys;
}

const MAX_ITERATIONS = 64;

type Rank = readonly [number, number, number];

interface RealmState {
  realm: ClaimRealmInput;
  age: string;
  centreDiscs: ClaimDisc[];
  centreHexes: AxialCoord[];
  beachCamps: Set<string>;
  towers: { id: string; q: number; r: number; level: number }[];
  activeTowers: Set<string>;
  covered: Set<string>;
  reach: Set<string>;
}

const hexKey = (q: number, r: number) => `${q},${r}`;
const towerKey = (id: string, q: number, r: number) => `${id}|${q},${r}`;
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function compareRank(a: Rank, b: Rank): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** The hexes of `discs` as a set of keys, minus the ones of a giant whose 7 hexes are not all inside the discs. */
function coveredHexes(discs: readonly ClaimDisc[], giantAt: (c: AxialCoord) => AxialCoord | null): Set<string> {
  const raw = new Set<string>();
  for (const { q, r, radius } of discs) {
    for (let dq = -radius; dq <= radius; dq++) {
      for (let dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) raw.add(hexKey(q + dq, r + dr));
    }
  }
  const result = new Set<string>();
  for (const key of raw) {
    const [q, r] = key.split(',').map(Number);
    const anchor = giantAt({ q, r });
    if (anchor && !giantCoverage(anchor).every((g) => raw.has(hexKey(g.coord.q, g.coord.r)))) continue;
    result.add(key);
  }
  return result;
}

function discsOfState(st: RealmState): ClaimDisc[] {
  const list = [...st.centreDiscs];
  for (const t of st.towers) {
    if (st.activeTowers.has(towerKey(t.id, t.q, t.r))) list.push({ q: t.q, r: t.r, radius: towerClaimRadiusForLevel(t.level) });
  }
  return list;
}

/** Resolves every realm of the island (or world) at once. */
export function resolveClaims(
  realms: readonly ClaimRealmInput[],
  previous: readonly ClaimCoverage[],
  now: number,
  giantAt: (c: AxialCoord) => AxialCoord | null = () => null,
): ClaimResolution {
  const states: RealmState[] = realms
    .filter((r) => r.settlements.length > 0)
    .map((realm) => ({
      realm,
      age: realm.settlements.map((s) => s.id).sort(compareStrings)[0]!,
      centreDiscs: [],
      centreHexes: [],
      beachCamps: new Set<string>(),
      towers: [],
      activeTowers: new Set<string>(),
      covered: new Set<string>(),
      reach: new Set<string>(),
    }))
    .sort((a, b) => compareStrings(a.age, b.age) || compareStrings(a.realm.key, b.realm.key));

  const prevSince = new Map<string, number>();
  for (const row of previous) prevSince.set(`${row.realm}|${hexKey(row.q, row.r)}`, row.since);

  for (const st of states) {
    for (const s of st.realm.settlements) {
      const camp = s.isBeachCamp === true;
      const discs = centreClaimDiscs({ q: s.q, r: s.r }, s.level, camp);
      if (discs.length > 0) {
        st.centreDiscs.push(...discs);
        st.centreHexes.push({ q: s.q, r: s.r });
        if (camp) st.beachCamps.add(hexKey(s.q, s.r));
      }
      for (const t of s.towers) if (t.level >= 1) st.towers.push({ id: s.id, q: t.q, r: t.r, level: t.level });
    }
  }

  const sinceOf = (st: RealmState, key: string) => prevSince.get(`${st.realm.key}|${key}`) ?? now;
  // Rank on a hex: beach camp on its own hex, then covered longest, then older settlement (the realms are ordered by age).
  const rankKey = (st: RealmState, key: string, index: number): Rank => [st.beachCamps.has(key) ? 0 : 1, sinceOf(st, key), index];

  let firstIteration = true;
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    for (const st of states) st.covered = coveredHexes(discsOfState(st), giantAt);

    const coverers = new Map<string, number[]>();
    states.forEach((st, i) => {
      for (const key of st.covered) {
        const list = coverers.get(key);
        if (list) list.push(i);
        else coverers.set(key, [i]);
      }
    });

    const newReach: Set<string>[] = [];
    states.forEach((st, i) => {
      const forbidden = new Set<string>();
      let reach: Set<string>;
      for (;;) {
        reach = flood(st, i, coverers, states, forbidden, firstIteration, rankKey);
        let dropped = false;
        for (const key of [...reach]) {
          const [q, r] = key.split(',').map(Number);
          const anchor = giantAt({ q, r });
          if (anchor && !giantCoverage(anchor).every((g) => reach.has(hexKey(g.coord.q, g.coord.r)))) {
            for (const g of giantCoverage(anchor)) {
              const k = hexKey(g.coord.q, g.coord.r);
              if (!forbidden.has(k)) {
                forbidden.add(k);
                dropped = true;
              }
            }
          }
        }
        if (!dropped) break;
      }
      newReach.push(reach);
    });

    let changed = false;
    states.forEach((st, i) => {
      const active = new Set(st.towers.filter((t) => newReach[i]!.has(hexKey(t.q, t.r))).map((t) => towerKey(t.id, t.q, t.r)));
      if (!setEquals(active, st.activeTowers) || !setEquals(newReach[i]!, st.reach)) changed = true;
      st.activeTowers = active;
      st.reach = newReach[i]!;
    });
    firstIteration = false;
    if (!changed) break;
  }

  for (const st of states) st.covered = coveredHexes(discsOfState(st), giantAt);

  const holderRealm = new Map<string, string>();
  const ranked = new Map<string, Rank>();
  const coverage: ClaimCoverage[] = [];
  const discs = new Map<string, ClaimDisc[]>();
  const connected = new Set<string>();

  states.forEach((st, i) => {
    // Coverage runs on every hex the realm's connected claim covers, held or not: a realm that covers a hex another realm holds
    // keeps its own start time, so "covered longest" can pick it when the holder lets go.
    for (const key of st.covered) {
      const [q, r] = key.split(',').map(Number);
      coverage.push({ realm: st.realm.key, q, r, since: sinceOf(st, key) });
    }
    for (const key of st.reach) {
      const rank = rankKey(st, key, i);
      const best = ranked.get(key);
      if (!best || compareRank(rank, best) < 0) {
        ranked.set(key, rank);
        holderRealm.set(key, st.realm.key);
      }
    }
    for (const s of st.realm.settlements) {
      const list = centreClaimDiscs({ q: s.q, r: s.r }, s.level, s.isBeachCamp === true);
      for (const t of st.towers) {
        if (t.id !== s.id || !st.activeTowers.has(towerKey(t.id, t.q, t.r))) continue;
        list.push({ q: t.q, r: t.r, radius: towerClaimRadiusForLevel(t.level) });
        connected.add(towerKey(t.id, t.q, t.r));
      }
      discs.set(s.id, list);
    }
  });

  // Holder settlement: the realm's oldest member whose active discs claim the hex.
  const stateByKey = new Map(states.map((s) => [s.realm.key, s] as const));
  const holders = new Map<string, ClaimHolder>();
  for (const [key, realm] of holderRealm) {
    const [q, r] = key.split(',').map(Number);
    const members = [...stateByKey.get(realm)!.realm.settlements].sort((a, b) => compareStrings(a.id, b.id));
    const owner = members.find((m) => claimsWithGiants(discs.get(m.id) ?? [], { q, r }, giantAt)) ?? members[0]!;
    holders.set(key, { realm, settlementId: owner.id });
  }

  const heldBy = new Map<string, AxialCoord[]>();
  for (const [key, h] of holders) {
    const list = heldBy.get(h.settlementId) ?? [];
    list.push(parseHex(key));
    heldBy.set(h.settlementId, list);
  }

  return {
    holders,
    coverage,
    holds: (realm, at) => holders.get(hexKey(at.q, at.r))?.realm === realm,
    isTowerConnected: (id, at) => connected.has(towerKey(id, at.q, at.r)),
    discsOf: (id) => (discs.get(id) ?? []).map((d) => ({ ...d })),
    heldHexesOf: (id) => heldBy.get(id) ?? [],
  };
}

function parseHex(key: string): AxialCoord {
  const [q, r] = key.split(',').map(Number);
  return { q: q!, r: r! };
}

function setEquals(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** The hexes `st` reaches: a flood fill from its longhouse centres through covered hexes no better-ranked realm present there takes. */
function flood(
  st: RealmState,
  index: number,
  coverers: ReadonlyMap<string, number[]>,
  states: readonly RealmState[],
  forbidden: ReadonlySet<string>,
  firstIteration: boolean,
  rankKey: (st: RealmState, key: string, index: number) => Rank,
): Set<string> {
  const passable = (key: string): boolean => {
    if (forbidden.has(key) || !st.covered.has(key)) return false;
    const mine = rankKey(st, key, index);
    for (const other of coverers.get(key) ?? []) {
      if (other === index) continue;
      const present = firstIteration || states[other]!.reach.has(key);
      if (present && compareRank(rankKey(states[other]!, key, other), mine) < 0) return false;
    }
    return true;
  };

  const reach = new Set<string>();
  const queue: AxialCoord[] = [];
  for (const c of st.centreHexes) {
    if (!reach.has(hexKey(c.q, c.r))) {
      reach.add(hexKey(c.q, c.r));
      queue.push(c);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    for (const n of neighbors(queue[head]!)) {
      const key = hexKey(n.q, n.r);
      if (!reach.has(key) && passable(key)) {
        reach.add(key);
        queue.push(n);
      }
    }
  }
  return reach;
}
