// Mirrors `Bjarnoy.Domain.Tests.RealmClaimsTests` case by case: the client port must give the same holders as the backend rule.
import { describe, expect, it } from 'vitest';
import type { AxialCoord } from '../hex/coords';
import { giantCoverage } from './giantTiles';
import { isClaimableGround } from './claimGround';
import { resolveClaims, type ClaimCoverage, type ClaimRealmInput, type ClaimResolution } from './realmClaims';

/** No terrain: every hex can be claimed. */
const everywhere = () => true;

const KEY_A = 'a';
const KEY_B = 'b';
const KEY_C = 'c';
const ID_A = '00000000-0000-0000-0000-000000000001';
const ID_B = '00000000-0000-0000-0000-000000000002';
const ID_C = '00000000-0000-0000-0000-000000000003';

const H = (q: number, r: number): AxialCoord => ({ q, r });
const tower = (q: number, r: number, level: number) => ({ q, r, level });

function realm(key: string, id: string, centre: AxialCoord, level: number, ...towers: { q: number; r: number; level: number }[]): ClaimRealmInput {
  return { key, settlements: [{ id, q: centre.q, r: centre.r, level, towers }] };
}

function giantsAt(...anchors: AxialCoord[]): (c: AxialCoord) => AxialCoord | null {
  return (c) => anchors.find((a) => giantCoverage(a).some((g) => g.coord.q === c.q && g.coord.r === c.r)) ?? null;
}

/** Resolves one step at `minutes` and feeds the stored coverage back in. */
class Run {
  private previous: readonly ClaimCoverage[] = [];
  last!: ClaimResolution;
  private readonly giantAt?: (c: AxialCoord) => AxialCoord | null;
  constructor(giantAt?: (c: AxialCoord) => AxialCoord | null) {
    this.giantAt = giantAt;
  }
  step(minutes: number, ...realms: ClaimRealmInput[]): ClaimResolution {
    this.last = resolveClaims(realms, this.previous, minutes, this.giantAt ?? (() => null), everywhere);
    this.previous = this.last.coverage;
    return this.last;
  }
}

const row = (fromQ: number, toQ: number, r = 0) => Array.from({ length: toQ - fromQ + 1 }, (_, i) => H(fromQ + i, r));
const holderOf = (c: ClaimResolution, h: AxialCoord) => c.holders.get(`${h.q},${h.r}`);

describe('resolveClaims (port of RealmClaims)', () => {
  it('first claim keeps hexes through tower upgrades (the screenshot case)', () => {
    const run = new Run();
    const A = (level: number) => (level === 0 ? realm(KEY_A, ID_A, H(-5, 0), 2) : realm(KEY_A, ID_A, H(-5, 0), 2, tower(-2, 0, level)));
    const B = (level: number) => realm(KEY_B, ID_B, H(5, 0), 2, tower(2, 0, level));

    let claims = run.step(0, A(1), B(1));
    const aHexes = [H(-2, 0), H(-1, 0), H(-3, 0), H(-1, -1), H(-2, 1), H(-5, 0)];
    for (const h of aHexes) expect(claims.holds(KEY_A, h)).toBe(true);

    for (const level of [3, 5]) {
      claims = run.step(level, A(1), B(level));
      for (const h of aHexes) expect(claims.holds(KEY_A, h), `A keeps ${h.q},${h.r} at B level ${level}`).toBe(true);
      expect(claims.holds(KEY_B, H(-2, 0))).toBe(false);
    }
    expect(claims.holds(KEY_B, H(0, 0))).toBe(true);

    const before = claims;
    claims = run.step(10, A(2), B(5));
    expect(claims.holds(KEY_B, H(0, 0))).toBe(true);
    expect(claims.holds(KEY_A, H(-1, 0))).toBe(true);
    expect(claims.holds(KEY_A, H(-4, 0))).toBe(true);
    for (const c of before.coverage.filter((x) => x.realm === KEY_B && before.holds(KEY_B, H(x.q, x.r)))) {
      expect(claims.holds(KEY_B, H(c.q, c.r)), `B keeps ${c.q},${c.r}`).toBe(true);
    }

    claims = run.step(20, A(0), B(5));
    expect(claims.holds(KEY_B, H(-1, 0))).toBe(true);
    expect(claims.holds(KEY_B, H(0, 0))).toBe(true);
    for (const h of [H(-2, 0), H(-3, 0), H(-5, 0)]) expect(claims.holds(KEY_A, h)).toBe(true);
  });

  it('a claim does not jump over a chain of held hexes', () => {
    const run = new Run();
    const band = Array.from({ length: 9 }, (_, i) => tower(0, -4 + i, 1));
    const a = realm(KEY_A, ID_A, H(1, -7), 2, ...band);
    const B = (level: number, ...extra: ReturnType<typeof tower>[]) => realm(KEY_B, ID_B, H(6, 0), 2, tower(3, 0, level), ...extra);

    let claims = run.step(0, a, B(2));
    for (const t of band) expect(claims.isTowerConnected(ID_A, t), `A's tower ${t.q},${t.r} connected`).toBe(true);
    expect(claims.holds(KEY_A, H(0, 0))).toBe(true);

    claims = run.step(1, a, B(5, tower(-2, 0, 1)));
    const beyond = claims.coverage.filter((c) => c.realm === KEY_B && c.q < -1);
    expect(beyond.length).toBeGreaterThan(0);
    expect(beyond.filter((c) => claims.holds(KEY_B, H(c.q, c.r)))).toEqual([]);
    expect(claims.isTowerConnected(ID_B, H(-2, 0))).toBe(false);
    expect(claims.isTowerConnected(ID_B, H(3, 0))).toBe(true);
  });

  it('a burned middle tower cuts off the tower behind it and the held ground stays with the other realm', () => {
    const run = new Run();
    const A = (level: number) => realm(KEY_A, ID_A, H(-8, 0), 2, tower(-5, 0, level));
    const B = (middle: boolean) =>
      middle ? realm(KEY_B, ID_B, H(6, 0), 2, tower(3, 0, 3), tower(0, 0, 3)) : realm(KEY_B, ID_B, H(6, 0), 2, tower(0, 0, 3));

    let claims = run.step(0, A(3), B(true));
    expect(claims.isTowerConnected(ID_B, H(0, 0))).toBe(true);
    expect(claims.holds(KEY_B, H(0, 0))).toBe(true);

    claims = run.step(1, A(5), B(true));
    expect(claims.holds(KEY_B, H(0, 0))).toBe(true);
    expect(claims.holds(KEY_B, H(-1, 0))).toBe(true);
    expect(claims.isTowerConnected(ID_B, H(0, 0))).toBe(true);

    claims = run.step(2, A(5), B(false));
    expect(claims.isTowerConnected(ID_B, H(0, 0))).toBe(false);
    expect(claims.holds(KEY_A, H(0, 0))).toBe(true);
    expect(claims.holds(KEY_A, H(-1, 0))).toBe(true);

    claims = run.step(3, A(5), B(true));
    expect(claims.holds(KEY_A, H(0, 0)), 'still A: it covered the hex first').toBe(true);
    expect(claims.isTowerConnected(ID_B, H(0, 0))).toBe(false);
    expect(claims.holds(KEY_B, H(1, 0))).toBe(true);
  });

  it('a released hex goes to the realm that covered it longest', () => {
    const run = new Run();
    const A = (level: number) => realm(KEY_A, ID_A, H(0, 0), level);
    // C is the older settlement of the two, so only "covered longest" (B covers first) can pick B.
    const B = (level: number) => realm(KEY_B, ID_C, H(6, 0), level);
    const C = (level: number) => realm(KEY_C, ID_B, H(3, 3), level);
    const contested = H(3, 0);

    let claims = run.step(0, A(2), B(1), C(1));
    expect(claims.holds(KEY_A, contested)).toBe(true);
    claims = run.step(1, A(2), B(2), C(1));
    claims = run.step(2, A(2), B(2), C(2));
    expect(claims.holds(KEY_A, contested)).toBe(true);

    claims = run.step(3, realm(KEY_A, ID_A, H(0, 0), 0), B(2), C(2));
    expect(holderOf(claims, contested)).toEqual({ realm: KEY_B, settlementId: ID_C });
  });

  it.each([true, false])('two realms reaching a free hex at the same moment: the older settlement wins (a is older: %s)', (aIsOlder) => {
    const idOfA = aIsOlder ? ID_A : ID_C;
    const claims = new Run().step(0, realm(KEY_A, idOfA, H(0, 0), 2), realm(KEY_B, ID_B, H(6, 0), 2));
    expect(holderOf(claims, H(3, 0))).toEqual(aIsOlder ? { realm: KEY_A, settlementId: ID_A } : { realm: KEY_B, settlementId: ID_B });
  });

  it('a realm that held a hex keeps it when an earlier coverer becomes adjacent (golden case, as in RealmClaimsTests)', () => {
    // H = (-2,0) is the western tip of B's tower disc. t0: A holds H's three neighbours but does not cover H. t1: B arrives and
    // covers H but cannot reach it. t2: A's tower on (-1,-1) reaches H (since 2, later than B's 1): A holds it. t3: A's other
    // towers fall, B floods in next to H: B covered it first, but A held it and still covers it.
    const run = new Run();
    const h = H(-2, 0);
    const A = (...towers: { q: number; r: number; level: number }[]) => realm(KEY_A, ID_A, H(0, -4), 2, ...towers);
    const B = () => realm(KEY_B, ID_B, H(6, 0), 2, tower(3, 0, 5));
    const pocket = [tower(0, -1, 1), tower(0, 0, 1), tower(-1, 1, 1)];

    let claims = run.step(0, A(...pocket));
    for (const n of [H(-1, 0), H(-1, -1), H(-2, 1)]) expect(claims.holds(KEY_A, n)).toBe(true);
    expect(claims.holds(KEY_A, h)).toBe(false);

    claims = run.step(1, A(...pocket), B());
    expect(claims.coverage.some((c) => c.realm === KEY_B && c.q === h.q && c.r === h.r && c.since === 1)).toBe(true);
    expect(holderOf(claims, h)).toBeUndefined();

    claims = run.step(2, A(...pocket, tower(-1, -1, 1)), B());
    expect(claims.holds(KEY_A, h)).toBe(true);
    expect(claims.coverage.some((c) => c.realm === KEY_A && c.q === h.q && c.r === h.r && c.since === 2 && c.held === true)).toBe(true);

    claims = run.step(3, A(tower(-1, -1, 1)), B());
    expect(claims.holds(KEY_B, H(-2, 1))).toBe(true);
    expect(claims.holds(KEY_A, h)).toBe(true);
    expect(claims.holds(KEY_B, h)).toBe(false);

    // A row that only says "A covered it" (not held) does not keep it: B covered it first.
    const withoutHeld = resolveClaims([A(tower(-1, -1, 1)), B()], claims.coverage.map((c) => ({ ...c, held: false })), 4, () => null, everywhere);
    expect(withoutHeld.holds(KEY_B, h)).toBe(true);
  });

  it('a giant whose footprint a connecting tower completes goes to the realm whole (golden case, as in RealmClaimsTests)', () => {
    const giant = H(3, 0);
    const footprint = giantCoverage(giant).map((g) => g.coord);

    const withoutTower = new Run(giantsAt(giant)).step(0, realm(KEY_A, ID_A, H(0, 0), 1));
    for (const h of footprint) expect(withoutTower.holds(KEY_A, h)).toBe(false);

    const claims = new Run(giantsAt(giant)).step(0, realm(KEY_A, ID_A, H(0, 0), 1, tower(1, 0, 3)));
    expect(claims.isTowerConnected(ID_A, H(1, 0))).toBe(true);
    for (const h of footprint) {
      expect(claims.holds(KEY_A, h), `${h.q},${h.r} is held with the giant`).toBe(true);
      expect(claims.coverage.some((c) => c.realm === KEY_A && c.q === h.q && c.r === h.r && c.held === true)).toBe(true);
    }
  });

  it('a giant only partly covered is not held, a fully covered one is', () => {
    const partly = H(3, 0);
    let claims = new Run(giantsAt(partly)).step(0, realm(KEY_A, ID_A, H(0, 0), 2));
    expect(claims.holds(KEY_A, H(1, 0))).toBe(true);
    expect(claims.holds(KEY_A, H(3, 0))).toBe(false);
    expect(claims.holds(KEY_A, H(2, 0))).toBe(false);
    for (const g of giantCoverage(partly)) expect(claims.coverage.some((c) => c.q === g.coord.q && c.r === g.coord.r)).toBe(false);

    const covered = H(1, 0);
    claims = new Run(giantsAt(covered)).step(0, realm(KEY_A, ID_A, H(0, 0), 2));
    for (const g of giantCoverage(covered)) expect(claims.holds(KEY_A, g.coord)).toBe(true);
  });

  it("a beach camp holds its own hex even inside an older realm", () => {
    const run = new Run();
    const a = realm(KEY_A, ID_A, H(0, 0), 2);
    run.step(0, a);
    const camp: ClaimRealmInput = { key: KEY_B, settlements: [{ id: ID_B, q: 2, r: 0, level: 1, isBeachCamp: true, towers: [] }] };
    const claims = run.step(1, a, camp);

    expect(claims.holds(KEY_B, H(2, 0))).toBe(true);
    expect(holderOf(claims, H(2, 0))?.settlementId).toBe(ID_B);
    expect(claims.holds(KEY_A, H(1, 0))).toBe(true);
  });

  it('the result does not depend on the order of the input', () => {
    const A = () => realm(KEY_A, ID_A, H(-5, 0), 2, tower(-2, 0, 2), tower(-6, 0, 1));
    const B = () => realm(KEY_B, ID_B, H(5, 0), 2, tower(2, 0, 5), tower(4, 1, 1));
    const C = () => realm(KEY_C, ID_C, H(0, 5), 2, tower(0, 2, 3));
    const digest = (c: ClaimResolution) =>
      c.coverage.map((x) => `${x.realm}${x.q},${x.r}@${x.since}`).sort().join(';');

    const one = new Run();
    const two = new Run();
    one.step(0, A(), B(), C());
    two.step(0, C(), B(), A());
    one.step(5, A(), B(), C());
    two.step(5, C(), A(), B());

    expect(digest(one.last)).toBe(digest(two.last));
    expect(row(-8, 8).map((h) => holderOf(one.last, h))).toEqual(row(-8, 8).map((h) => holderOf(two.last, h)));
  });

  it('crossed since values on contested hexes end in one deterministic answer (oscillation case)', () => {
    const R0 = () => realm('R0', ID_A, H(1, -2), 1, tower(3, 0, 2), tower(2, -3, 2));
    const R1 = () => realm('R1', ID_B, H(3, -1), 1, tower(5, -4, 2), tower(4, -3, 2));
    const previous: ClaimCoverage[] = [];
    // Crossed start times: each realm is older on the hexes around the other's towers.
    for (let q = -6; q <= 8; q++) {
      for (let r = -8; r <= 4; r++) {
        previous.push({ realm: 'R0', q, r, since: (q + 2 * r) % 2 === 0 ? 1 : 5 });
        previous.push({ realm: 'R1', q, r, since: (q + 2 * r) % 2 === 0 ? 5 : 1 });
      }
    }
    const digest = (c: ClaimResolution) =>
      [...c.holders].map(([k, h]) => `${k}=${h.realm}/${h.settlementId}`).sort().join(';');
    const one = resolveClaims([R0(), R1()], previous, 10, () => null, everywhere);
    const two = resolveClaims([R1(), R0()], [...previous].reverse(), 10, () => null, everywhere);
    expect(one.holders.size).toBeGreaterThan(0);
    expect(digest(one)).toBe(digest(two));
    expect(digest(resolveClaims([R0(), R1()], previous, 10, () => null, everywhere))).toBe(digest(one));
  });

  it('property: always ends, held hexes are covered by the holder and connected to a centre through held hexes', () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
    for (let n = 0; n < 300; n++) {
      const realmCount = int(1, 3);
      const realms: ClaimRealmInput[] = [];
      for (let i = 0; i < realmCount; i++) {
        const settlements = Array.from({ length: int(1, 2) }, (_, j) => {
          const q = int(-6, 6);
          const r = int(-6, 6);
          return {
            id: `00000000-0000-0000-0000-${String(i * 10 + j + 1).padStart(12, '0')}`,
            q,
            r,
            level: int(1, 3),
            towers: Array.from({ length: int(0, 3) }, () => tower(q + int(-5, 5), r + int(-5, 5), int(1, 4))),
          };
        });
        realms.push({ key: `r${i}`, settlements });
      }
      const previous: ClaimCoverage[] = [];
      for (const rm of realms) for (let k = 0; k < 20; k++) previous.push({ realm: rm.key, q: int(-8, 8), r: int(-8, 8), since: int(0, 5) });
      const res = resolveClaims(realms, previous, 6, () => null, everywhere);
      const centres = new Map(realms.map((rm) => [rm.key, new Set(rm.settlements.map((s) => `${s.q},${s.r}`))] as const));
      const covered = new Map<string, Set<string>>();
      for (const c of res.coverage) {
        if (!covered.has(c.realm)) covered.set(c.realm, new Set());
        covered.get(c.realm)!.add(`${c.q},${c.r}`);
      }
      for (const rm of realms) {
        const held = [...res.holders].filter(([, h]) => h.realm === rm.key).map(([k]) => k);
        const heldSet = new Set(held);
        for (const k of held) expect(covered.get(rm.key)?.has(k)).toBe(true);
        const seen = new Set<string>();
        const stack = held.filter((k) => centres.get(rm.key)!.has(k));
        for (const k of stack) seen.add(k);
        while (stack.length > 0) {
          const [q, r] = stack.pop()!.split(',').map(Number);
          for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]] as const) {
            const k = `${q! + d[0]},${r! + d[1]}`;
            if (heldSet.has(k) && !seen.has(k)) {
              seen.add(k);
              stack.push(k);
            }
          }
        }
        expect(seen.size).toBe(heldSet.size);
      }
    }
  });
});

describe('the ground a disc can cover', () => {
  // A one-ring island at the origin: seven land hexes, the water ring around them is the coast, everything further out is open sea.
  const isLand = (q: number, r: number) => Math.max(Math.abs(q), Math.abs(r), Math.abs(-q - r)) <= 1;
  const island = (c: AxialCoord) => isClaimableGround(c, isLand);
  const distance = (c: AxialCoord) => Math.max(Math.abs(c.q), Math.abs(c.r), Math.abs(-c.q - c.r));
  const hexesWithin = (radius: number) => {
    const out: AxialCoord[] = [];
    for (let q = -radius; q <= radius; q++) for (let r = -radius; r <= radius; r++) if (distance(H(q, r)) <= radius) out.push(H(q, r));
    return out;
  };

  it('claims land and the coastal ring but not open sea', () => {
    const claims = resolveClaims([realm(KEY_A, ID_A, H(0, 0), 3)], [], 0, () => null, island);

    const [disc] = claims.discsOf(ID_A);
    expect(disc!.radius).toBeGreaterThanOrEqual(3);
    for (const h of hexesWithin(2)) expect(claims.holds(KEY_A, h), `${h.q},${h.r}`).toBe(true);
    for (const h of hexesWithin(disc!.radius).filter((c) => distance(c) >= 3)) expect(claims.holds(KEY_A, h), `${h.q},${h.r}`).toBe(false);
    expect(claims.coverage.every((c) => distance(c) <= 2)).toBe(true);
  });

  it('does not connect a tower standing on open sea', () => {
    const claims = resolveClaims([realm(KEY_A, ID_A, H(0, 0), 3, tower(3, 0, 1))], [], 0, () => null, island);

    expect(claims.isTowerConnected(ID_A, H(3, 0))).toBe(false);
    expect(claims.holds(KEY_A, H(3, 0))).toBe(false);
  });
});
