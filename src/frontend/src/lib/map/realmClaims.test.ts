// Mirrors `Bjarnoy.Domain.Tests.RealmClaimsTests` case by case: the client port must give the same holders as the backend rule.
import { describe, expect, it } from 'vitest';
import type { AxialCoord } from '../hex/coords';
import { giantCoverage } from './giantTiles';
import { resolveClaims, type ClaimCoverage, type ClaimRealmInput, type ClaimResolution } from './realmClaims';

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
    this.last = resolveClaims(realms, this.previous, minutes, this.giantAt);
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
});
