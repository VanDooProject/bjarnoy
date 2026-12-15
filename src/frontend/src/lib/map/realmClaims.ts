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

/**
 * A realm reaches a hex and has done so since `since` (any increasing number: a clock or a step counter); `held` says the realm
 * held the hex when the row was written (it keeps it while its claim still reaches it).
 */
export interface ClaimCoverage {
  realm: string;
  q: number;
  r: number;
  since: number;
  held?: boolean;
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

interface RealmState {
  realm: ClaimRealmInput;
  age: string;
  centreDiscs: ClaimDisc[];
  centreHexes: AxialCoord[];
  beachCamps: Set<string>;
  towersByHex: Map<string, { id: string; q: number; r: number; level: number }>;
  activeTowers: Set<string>;
  covered: Set<string>;
}

/** One queue entry: the rank key of (realm, hex) — camp, previous holder, since, settlement age, realm key, hex — and the realm it is for. */
interface Candidate {
  camp: number;
  previous: number;
  since: number;
  age: string;
  realmKey: string;
  q: number;
  r: number;
  state: RealmState;
}

const hexKey = (q: number, r: number) => `${q},${r}`;
const towerKey = (id: string, q: number, r: number) => `${id}|${q},${r}`;
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    a.camp - b.camp ||
    a.previous - b.previous ||
    a.since - b.since ||
    compareStrings(a.age, b.age) ||
    compareStrings(a.realmKey, b.realmKey) ||
    a.q - b.q ||
    a.r - b.r
  );
}

/** A binary min-heap over `compareCandidates`. */
class CandidateQueue {
  private readonly items: Candidate[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: Candidate): void {
    const items = this.items;
    let i = items.length;
    items.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (compareCandidates(items[i]!, items[parent]!) >= 0) break;
      [items[i], items[parent]] = [items[parent]!, items[i]!];
      i = parent;
    }
  }
  pop(): Candidate {
    const items = this.items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < items.length && compareCandidates(items[l]!, items[m]!) < 0) m = l;
        if (r < items.length && compareCandidates(items[r]!, items[m]!) < 0) m = r;
        if (m === i) break;
        [items[i], items[m]] = [items[m]!, items[i]!];
        i = m;
      }
    }
    return top;
  }
}

/**
 * The hexes of `discs` as a set of keys, minus the ones of a giant whose 7 hexes are not all inside the discs. A hex the ground
 * does not make claimable (open sea: water with no land neighbour) is never covered.
 */
function coveredHexes(
  discs: readonly ClaimDisc[],
  giantAt: (c: AxialCoord) => AxialCoord | null,
  isClaimable: (c: AxialCoord) => boolean,
): Set<string> {
  const raw = new Set<string>();
  for (const { q, r, radius } of discs) {
    for (let dq = -radius; dq <= radius; dq++) {
      for (let dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) {
        if (isClaimable({ q: q + dq, r: r + dr })) raw.add(hexKey(q + dq, r + dr));
      }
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
  for (const t of st.towersByHex.values()) {
    if (st.activeTowers.has(towerKey(t.id, t.q, t.r))) list.push({ q: t.q, r: t.r, radius: towerClaimRadiusForLevel(t.level) });
  }
  return list;
}

/**
 * Resolves every realm of the island (or world) at once: a best-first flood (docs/tech/realm-claims.md, "Calculation"). Hexes
 * are handed out in rank order and never taken back, so it ends after one pass. A disc covers only what `isClaimable` accepts
 * (`claimGround.ts`: land and the coastal ring); the backend's `IClaimGround` is the same rule.
 */
export function resolveClaims(
  realms: readonly ClaimRealmInput[],
  previous: readonly ClaimCoverage[],
  now: number,
  giantAt: (c: AxialCoord) => AxialCoord | null,
  isClaimable: (c: AxialCoord) => boolean,
): ClaimResolution {
  const states: RealmState[] = realms
    .filter((r) => r.settlements.length > 0)
    .map((realm) => ({
      realm,
      age: realm.settlements.map((s) => s.id).sort(compareStrings)[0]!,
      centreDiscs: [],
      centreHexes: [],
      beachCamps: new Set<string>(),
      towersByHex: new Map<string, { id: string; q: number; r: number; level: number }>(),
      activeTowers: new Set<string>(),
      covered: new Set<string>(),
    }))
    .sort((a, b) => compareStrings(a.age, b.age) || compareStrings(a.realm.key, b.realm.key));

  const prevSince = new Map<string, number>();
  const prevHeld = new Set<string>();
  for (const row of previous) {
    const id = `${row.realm}|${hexKey(row.q, row.r)}`;
    prevSince.set(id, row.since);
    if (row.held) prevHeld.add(id);
  }

  for (const st of states) {
    for (const s of [...st.realm.settlements].sort((a, b) => compareStrings(a.id, b.id))) {
      const camp = s.isBeachCamp === true;
      const discs = centreClaimDiscs({ q: s.q, r: s.r }, s.level, camp);
      if (discs.length > 0) {
        st.centreDiscs.push(...discs);
        st.centreHexes.push({ q: s.q, r: s.r });
        if (camp) st.beachCamps.add(hexKey(s.q, s.r));
      }
      for (const t of s.towers) {
        const key = hexKey(t.q, t.r);
        if (t.level >= 1 && !st.towersByHex.has(key)) st.towersByHex.set(key, { id: s.id, q: t.q, r: t.r, level: t.level });
      }
    }
    st.covered = coveredHexes(discsOfState(st), giantAt, isClaimable);
  }

  const sinceOf = (st: RealmState, key: string) => prevSince.get(`${st.realm.key}|${key}`) ?? now;
  const candidate = (st: RealmState, q: number, r: number): Candidate => {
    const key = hexKey(q, r);
    return {
      camp: st.beachCamps.has(key) ? 0 : 1,
      previous: prevHeld.has(`${st.realm.key}|${key}`) ? 0 : 1,
      since: sinceOf(st, key),
      age: st.age, realmKey: st.realm.key, q, r, state: st,
    };
  };

  const holderRealm = new Map<string, RealmState>();
  const assigned = new Map<RealmState, Set<string>>(states.map((st) => [st, new Set<string>()] as const));
  const queue = new CandidateQueue();
  for (const st of states) for (const c of st.centreHexes) queue.push(candidate(st, c.q, c.r));

  while (queue.size > 0) {
    const { state: st, q, r } = queue.pop();
    const key = hexKey(q, r);
    if (holderRealm.has(key) || !st.covered.has(key)) continue;

    const anchor = giantAt({ q, r });
    const group = anchor ? giantCoverage(anchor).map((g) => g.coord) : [{ q, r }];
    if (group.some((g) => holderRealm.has(hexKey(g.q, g.r)) || !st.covered.has(hexKey(g.q, g.r)))) continue;

    const mine = assigned.get(st)!;
    for (const g of group) {
      const gk = hexKey(g.q, g.r);
      holderRealm.set(gk, st);
      mine.add(gk);
    }

    for (const g of group) {
      const gk = hexKey(g.q, g.r);
      const tower = st.towersByHex.get(gk);
      const towerId = tower ? towerKey(tower.id, tower.q, tower.r) : null;
      if (tower && towerId && !st.activeTowers.has(towerId)) {
        // The tower is connected: its disc becomes active. Into the queue go (a) every newly covered hex that touches the realm's
        // ground, and (b) every hex of a giant whose 7-hex footprint this disc makes fully covered, when any hex of the footprint is
        // in the realm's ground or touches it (docs/tech/realm-claims.md, "Calculation"). A giant's hexes count as covered only with
        // the whole footprint, so a giant that becomes fully covered has all its hexes newly covered.
        st.activeTowers.add(towerId);
        const before = st.covered;
        st.covered = coveredHexes(discsOfState(st), giantAt, isClaimable);
        const touches = (c: AxialCoord) => neighbors(c).some((n) => mine.has(hexKey(n.q, n.r)));
        const giantsDone = new Set<string>();
        for (const k of st.covered) {
          if (before.has(k)) continue;
          const c = parseHex(k);
          if (touches(c)) queue.push(candidate(st, c.q, c.r));
          const anchor = giantAt(c);
          if (!anchor) continue;
          const anchorKey = hexKey(anchor.q, anchor.r);
          if (giantsDone.has(anchorKey)) continue;
          giantsDone.add(anchorKey);
          const footprint = giantCoverage(anchor).map((g) => g.coord);
          if (footprint.some((f) => mine.has(hexKey(f.q, f.r)) || touches(f))) {
            for (const f of footprint) queue.push(candidate(st, f.q, f.r));
          }
        }
      }
      for (const n of neighbors(g)) if (st.covered.has(hexKey(n.q, n.r))) queue.push(candidate(st, n.q, n.r));
    }
  }

  const coverage: ClaimCoverage[] = [];
  const discs = new Map<string, ClaimDisc[]>();
  const connected = new Set<string>();

  for (const st of states) {
    // Coverage runs on every hex the realm's connected claim covers, held or not: a realm that covers a hex another realm holds
    // keeps its own start time, so "covered longest" can pick it when the holder lets go.
    for (const key of st.covered) {
      const [q, r] = key.split(',').map(Number);
      coverage.push({ realm: st.realm.key, q: q!, r: r!, since: sinceOf(st, key), held: assigned.get(st)!.has(key) });
    }
    for (const s of st.realm.settlements) {
      const list = centreClaimDiscs({ q: s.q, r: s.r }, s.level, s.isBeachCamp === true);
      for (const t of st.towersByHex.values()) {
        if (t.id !== s.id || !st.activeTowers.has(towerKey(t.id, t.q, t.r))) continue;
        list.push({ q: t.q, r: t.r, radius: towerClaimRadiusForLevel(t.level) });
        connected.add(towerKey(t.id, t.q, t.r));
      }
      discs.set(s.id, list);
    }
  }

  // Holder settlement: the realm's oldest member whose active discs claim the hex.
  const holders = new Map<string, ClaimHolder>();
  for (const [key, st] of holderRealm) {
    const [q, r] = key.split(',').map(Number);
    const members = [...st.realm.settlements].sort((a, b) => compareStrings(a.id, b.id));
    const owner = members.find((m) => claimsWithGiants(discs.get(m.id) ?? [], { q: q!, r: r! }, giantAt)) ?? members[0]!;
    holders.set(key, { realm: st.realm.key, settlementId: owner.id });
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
