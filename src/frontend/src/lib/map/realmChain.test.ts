import { describe, expect, it } from 'vitest';
import { realmFromDiscs, resolveRealm, type RealmSettlementInput } from './realmChain';

const everywhere = () => true;

// Longhouse level 2 claims radius 3; a level-2 tower claims radius 2 (mirrors ConnectedRealmTests.cs).
const settlement = (id: string, q: number, towerQs: number[] = [], towerLevel = 2): RealmSettlementInput => ({
  id,
  q,
  r: 0,
  level: 2,
  towers: towerQs.map((tq) => ({ q: tq, r: 0, level: towerLevel })),
});
const at = (q: number) => ({ q, r: 0 });

describe('resolveRealm with a beach camp', () => {
  const camp = (id: string, q: number): RealmSettlementInput => ({ id, q, r: 0, level: 0, isBeachCamp: true, towers: [] });

  it('gives a camp a disc of its own hex only', () => {
    const realm = resolveRealm([camp('c', 10)], everywhere);

    expect(realm.discsOf('c')).toEqual([{ q: 10, r: 0, radius: 0 }]);
    expect(realm.holds(at(10))).toBe(true);
    expect(realm.holds(at(11))).toBe(false);
  });

  it('keeps a Longhouse-less settlement without a camp disc-less', () => {
    expect(resolveRealm([{ id: 'x', q: 10, r: 0, level: 0, towers: [] }], everywhere).discsOf('x')).toEqual([]);
  });

  it('lets a tower stand on the camp hex neighbourhood only through its own disc: a tower beside a camp is not connected by it', () => {
    const realm = resolveRealm([camp('c', 10), settlement('a', 0, [7], 1)], everywhere);

    // the camp's radius-0 disc does not reach the tower at 7, which the longhouse at 0 (radius 3) does not reach either
    expect(realm.isTowerConnected('a', at(7))).toBe(false);
  });
});

describe('resolveRealm (the chain rule)', () => {
  it('keeps a straight chain from the longhouse connected', () => {
    const realm = resolveRealm([settlement('a', 0, [3, 5, 7])], everywhere);
    for (const q of [3, 5, 7]) expect(realm.isTowerConnected('a', at(q))).toBe(true);
    expect(realm.holds(at(9))).toBe(true);
    expect(realm.holds(at(10))).toBe(false);
  });

  it('drops the far side of a chain broken in the middle', () => {
    const realm = resolveRealm([settlement('a', 0, [3, 7])], everywhere);
    expect(realm.isTowerConnected('a', at(3))).toBe(true);
    expect(realm.isTowerConnected('a', at(7))).toBe(false);
    expect(realm.holds(at(7))).toBe(false);
    expect(realm.holds(at(9))).toBe(false);
    expect(realm.holds(at(5))).toBe(true);
  });

  it('keeps a chain reached by a second longhouse on the far side', () => {
    const realm = resolveRealm([settlement('a', 0, [3]), settlement('b', 10, [7])], everywhere);
    expect(realm.isTowerConnected('b', at(7))).toBe(true);
    expect(realm.holds(at(5))).toBe(true);
    expect(realm.holds(at(9))).toBe(true);
  });

  it('connects a tower standing on another own settlement\'s ground through it', () => {
    const realm = resolveRealm([settlement('a', 0), settlement('b', 20, [2])], everywhere);
    expect(realm.isTowerConnected('b', at(2))).toBe(true);
    expect(realm.discsOf('b')).toContainEqual({ q: 2, r: 0, radius: 2 });
    expect(realm.discsOf('a')).not.toContainEqual({ q: 2, r: 0, radius: 2 });
  });

  it('reconnects the far tower once the middle one is rebuilt', () => {
    expect(resolveRealm([settlement('a', 0, [3, 7])], everywhere).isTowerConnected('a', at(7))).toBe(false);
    expect(resolveRealm([settlement('a', 0, [3, 5, 7])], everywhere).isTowerConnected('a', at(7))).toBe(true);
  });

  it('never lets a level-0 stub connect anything', () => {
    const realm = resolveRealm([
      { id: 'a', q: 0, r: 0, level: 2, towers: [{ q: 3, r: 0, level: 0 }, { q: 6, r: 0, level: 2 }] },
    ], everywhere);
    expect(realm.isTowerConnected('a', at(3))).toBe(false);
    expect(realm.isTowerConnected('a', at(6))).toBe(false);
  });

  it('does not connect towers through another player\'s longhouse (separate resolves)', () => {
    const mine = resolveRealm([settlement('a', 0, [8])], everywhere);
    const theirs = resolveRealm([settlement('b', 8)], everywhere);
    expect(mine.isTowerConnected('a', at(8))).toBe(false);
    expect(theirs.holds(at(8))).toBe(true);
    expect(mine.holds(at(8))).toBe(false);
  });

  it('counts only connected tower hexes against the limit', () => {
    const realm = resolveRealm([settlement('a', 0, [3, 7])], everywhere);
    expect(realm.countConnected([at(3), at(7), at(3)])).toBe(1);
  });

  describe('a settlement whose Longhouse is destroyed (level 0)', () => {
    const razed = (id: string, q: number, towerQs: number[] = []): RealmSettlementInput => ({ ...settlement(id, q, towerQs), level: 0 });

    it('contributes no disc, not even its centre hex', () => {
      const realm = resolveRealm([razed('a', 0)], everywhere);
      expect(realm.discsOf('a')).toEqual([]);
      expect(realm.allDiscs).toEqual([]);
      expect(realm.holds(at(0))).toBe(false);
    });

    it('keeps its tower connected when another own Longhouse claims the tower\'s hex', () => {
      const realm = resolveRealm([razed('a', 0, [8]), settlement('b', 10)], everywhere);
      expect(realm.isTowerConnected('a', at(8))).toBe(true);
      expect(realm.discsOf('a')).toEqual([{ q: 8, r: 0, radius: 2 }]);
      expect(realm.holds(at(0))).toBe(false);
    });

    it('cuts off its tower when only its own gone Longhouse reached it', () => {
      const realm = resolveRealm([razed('a', 0, [2, 4])], everywhere);
      expect(realm.isTowerConnected('a', at(2))).toBe(false);
      expect(realm.isTowerConnected('a', at(4))).toBe(false);
      expect(realm.allDiscs).toEqual([]);
    });

    it('is still reached by a chain of another settlement\'s connected towers', () => {
      const realm = resolveRealm([razed('a', 0, [6]), settlement('b', 10, [8])], everywhere);
      expect(realm.isTowerConnected('a', at(6))).toBe(true);
      expect(realm.holds(at(4))).toBe(true);
      expect(realm.holds(at(0))).toBe(false);
    });
  });
});

describe('realmFromDiscs (the realm the server resolved)', () => {
  const heldQs = new Set([0, 1, 5, 7, 22]);
  const realm = realmFromDiscs(
    [
      { settlementId: 'a', discs: [{ q: 0, r: 0, radius: 3 }, { q: 5, r: 0, radius: 2 }] },
      { settlementId: 'b', discs: [{ q: 20, r: 0, radius: 3 }] },
    ],
    (h) => heldQs.has(h.q) && h.r === 0,
  );

  it('hands each member its own discs, longhouse disc first', () => {
    expect(realm.discsOf('a')).toEqual([{ q: 0, r: 0, radius: 3 }, { q: 5, r: 0, radius: 2 }]);
    expect(realm.discsOf('b')).toEqual([{ q: 20, r: 0, radius: 3 }]);
    expect(realm.discsOf('unknown')).toEqual([]);
    expect(realm.allDiscs).toHaveLength(3);
  });

  it('connects a tower when a disc of the realm is centred on it', () => {
    expect(realm.isTowerConnected('a', at(5))).toBe(true);
    expect(realm.isTowerConnected('a', at(6))).toBe(false);
  });

  it('connects a linked member\'s tower read under the oldest member: the server lists its disc under the member that built it', () => {
    // The oldest member's read carries every member's buildings, so the map asks for 'b's tower as 'a's.
    const linked = realmFromDiscs(
      [
        { settlementId: 'a', discs: [{ q: 0, r: 0, radius: 3 }] },
        { settlementId: 'b', discs: [{ q: 6, r: 0, radius: 3 }, { q: 10, r: 0, radius: 2 }] },
      ],
      () => true,
    );
    expect(linked.isTowerConnected('a', at(10))).toBe(true);
    expect(linked.isTowerConnected('b', at(10))).toBe(true);
    // A cut-off tower of the member has no disc in the realm, so it stays cut off under the oldest member too.
    expect(linked.isTowerConnected('a', at(14))).toBe(false);
  });

  it('holds and counts the hexes the realm holds, not every hex inside a disc', () => {
    expect(realm.holds(at(7))).toBe(true);
    expect(realm.holds(at(8))).toBe(false);
    expect(realm.holds(at(22))).toBe(true);
    // 2 is inside a disc of the realm but held by another realm: it does not count against the tower limit.
    expect(realm.holds(at(2))).toBe(false);
    expect(realm.countConnected([at(5), at(5), at(7), at(12), at(2)])).toBe(2);
  });
});

describe('realmFromDiscs with a destroyed Longhouse', () => {
  it('reads a tower disc that comes first as connected (there is no longhouse disc to skip)', () => {
    const realm = realmFromDiscs([{ settlementId: 'a', discs: [{ q: 8, r: 0, radius: 2 }] }], () => false);
    expect(realm.isTowerConnected('a', at(8))).toBe(true);
    expect(realm.holds(at(0))).toBe(false);
  });
});
