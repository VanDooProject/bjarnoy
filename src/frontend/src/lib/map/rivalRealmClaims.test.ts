// A rival's realm as the client draws it (docs/design/map-fog-v2.md section 1h): the hexes the server says it holds
// (`claim-holders`), whoever is older; a hex nobody holds (a stray building, a wall outside the realm) has no border at all. Its
// claim discs (Longhouse disc plus the discs of the towers the server delivered) are only what founding spacing is measured against.
import { describe, expect, it } from 'vitest';
import { hexDistance, hexesInRadius, type AxialCoord } from '../hex/coords';
import { holderOfDiscs, holderOfHexes } from '../../test/claimHolders';
import { WorldModel } from './WorldModel';
import type { Settlement } from './types';

// UUIDv7 ids sort by creation time: OLDER < NEWER.
const OLDER = '01900000-0000-7000-8000-000000000001';
const NEWER = '01980000-0000-7000-8000-000000000002';

function rival(id: string, at: AxialCoord, level = 1): Settlement {
  return {
    id,
    ownerId: id,
    ownerName: `Owner ${id.slice(-1)}`,
    name: `Realm ${id.slice(-1)}`,
    q: at.q,
    r: at.r,
    level,
    resources: { wood: 0, stone: 0, food: 0, iron: 0 },
    rates: { wood: 0, stone: 0, food: 0, iron: 0 },
    foundedAt: 0,
    islandId: 'island-1',
  };
}

const building = (settlementId: string, q: number, r: number, type: string, level = 1, outsideRealm?: boolean) => ({
  q, r, type, level, settlementId, ownerUserId: `user-${settlementId.slice(-1)}` as string | null, outsideRealm,
});

function modelWith(...settlements: Settlement[]): WorldModel {
  const model = new WorldModel(20260825);
  for (const s of settlements) model.registerSettlement(s);
  return model;
}

describe('a rival\'s claim', () => {
  it('draws the hexes the server says it holds, and has its Longhouse disc plus the disc of every delivered tower as discs', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }));
    // A level 2 tower 6 hexes from the Longhouse (radius 2): the server delivers it, so its disc is listed.
    model.applyRivalBuildings([building(OLDER, 6, 0, 'tower', 2)]);
    model.claimAllTerritory();

    const discs = model.claimDiscsOf(OLDER);
    expect(discs).toEqual([
      { q: 0, r: 0, radius: 2 },
      { q: 6, r: 0, radius: 2 },
    ]);
    model.applyClaimHolders([holderOfDiscs(OLDER, discs)]);
    for (const c of hexesInRadius({ q: 6, r: 0 }, 2)) expect(model.realmBorderOwnerAt(c.q, c.r)).toBe(OLDER);
    for (const c of hexesInRadius({ q: 0, r: 0 }, 2)) expect(model.realmBorderOwnerAt(c.q, c.r)).toBe(OLDER);
    expect(model.realmBorderOwnerAt(3, 0)).toBeUndefined();
  });

  it('is part of allClaimDiscs, the discs founding spacing is measured against: every realm\'s Longhouse and tower discs', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }), rival(NEWER, { q: 40, r: 0 }));
    model.applyRivalBuildings([building(OLDER, 6, 0, 'tower', 2)]);
    model.claimAllTerritory();

    expect(model.allClaimDiscs()).toEqual([
      ...model.claimDiscsOf(OLDER),
      ...model.claimDiscsOf(NEWER),
    ]);
    expect(model.allClaimDiscs()).toContainEqual({ q: 6, r: 0, radius: 2 });
  });

  it('gives a tower that belongs to no one no disc: it claims nothing', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }));
    model.applyRivalBuildings([{ q: 12, r: 0, type: 'tower', level: 3, settlementId: null, ownerUserId: null }]);
    model.claimAllTerritory();

    expect(model.getTile(12, 0).buildingType).toBe('tower');
    expect(model.getTile(12, 0).ownerId).toBeUndefined();
    expect(model.allClaimDiscs()).toEqual([{ q: 0, r: 0, radius: 2 }]);
    expect(model.realmBorderOwnerAt(12, 0)).toBeUndefined();
    expect(model.rivalBuildingOwner(12, 0)).toBeNull();
  });

  it('takes its radii from the catalogue helpers: the tower disc grows with the tower level, the Longhouse disc with its level', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }, 2));
    model.applyRivalBuildings([building(OLDER, 8, 0, 'tower', 3), building(OLDER, -8, 0, 'tower', 1)]);
    model.claimAllTerritory();

    expect(model.claimDiscsOf(OLDER)).toEqual([
      { q: 0, r: 0, radius: 3 },
      { q: 8, r: 0, radius: 3 },
      { q: -8, r: 0, radius: 1 },
    ]);
  });

  it('forgets a tower the server no longer delivers', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }));
    model.applyRivalBuildings([building(OLDER, 6, 0, 'tower', 2)]);
    model.claimAllTerritory();
    model.applyRivalBuildings([]);
    model.claimAllTerritory();

    expect(model.claimDiscsOf(OLDER)).toEqual([{ q: 0, r: 0, radius: 2 }]);
    expect(model.realmBorderOwnerAt(6, 0)).toBeUndefined();
  });

  it('does not count a level 0 foundation or any other building type as a tower', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }));
    model.applyRivalBuildings([building(OLDER, 6, 0, 'tower', 0), building(OLDER, 7, 0, 'palisade', 3)]);
    model.claimAllTerritory();

    expect(model.claimDiscsOf(OLDER)).toEqual([{ q: 0, r: 0, radius: 2 }]);
  });

  it('draws the holder the server names for a hex two rivals\' discs both cover, not the older settlement', () => {
    const model = modelWith(rival(NEWER, { q: 0, r: 0 }), rival(OLDER, { q: 3, r: 0 }));
    const newerDisc = { q: 0, r: 0, radius: 2 };
    const shared = hexesInRadius({ q: 0, r: 0 }, 2).filter((c) => hexDistance(c, { q: 3, r: 0 }) <= 2);
    expect(shared.length).toBeGreaterThan(0);
    // The newer realm claimed the shared ground first: the server gives it to NEWER.
    const olderOnly = hexesInRadius({ q: 3, r: 0 }, 2).filter((c) => !shared.some((s) => s.q === c.q && s.r === c.r));
    model.applyClaimHolders([holderOfDiscs(NEWER, [newerDisc]), holderOfHexes(OLDER, olderOnly)]);

    for (const c of shared) expect(model.realmBorderOwnerAt(c.q, c.r)).toBe(NEWER);
    expect(model.realmBorderOwnerAt(5, 0)).toBe(OLDER);
  });

  it('moves a hex to the new holder when a later answer names another settlement for it, whatever the order of the entries', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }), rival(NEWER, { q: 12, r: 0 }));
    model.applyClaimHolders([holderOfDiscs(OLDER, [{ q: 0, r: 0, radius: 2 }]), holderOfDiscs(NEWER, [{ q: 12, r: 0, radius: 2 }])]);
    expect(model.realmBorderOwnerAt(2, 0)).toBe(OLDER);

    model.applyClaimHolders([holderOfDiscs(NEWER, [{ q: 12, r: 0, radius: 2 }, { q: 2, r: 0, radius: 0 }]), holderOfDiscs(OLDER, [{ q: 0, r: 0, radius: 1 }])]);
    expect(model.realmBorderOwnerAt(2, 0)).toBe(NEWER);
    expect(model.realmBorderOwnerAt(1, 0)).toBe(OLDER);
    expect(model.realmBorderOwnerAt(-2, 0)).toBeUndefined();
  });

  it('gives a building that lies outside every claim disc of its realm no border, while the building itself stays', () => {
    const model = modelWith(rival(OLDER, { q: 0, r: 0 }));
    model.applyRivalBuildings([building(OLDER, 9, 0, 'palisade', 1, true), building(OLDER, 1, 0, 'farm')]);
    model.applyClaimHolders([holderOfDiscs(OLDER, [{ q: 0, r: 0, radius: 2 }])]);

    expect(model.getTile(9, 0)).toMatchObject({ buildingType: 'palisade', ownerId: OLDER });
    expect(model.realmBorderOwnerAt(9, 0)).toBeUndefined();
    expect(model.realmBorderOwnerAt(1, 0)).toBe(OLDER);
  });
});

// Docs/design/economy.md, "A linked group is one realm": the members of a rival's linked group (same `realmId`) share one border,
// while two different rival realms that touch still each draw their own.
describe('a rival\'s linked realm border', () => {
  it('shares the realm key between linked members and keeps it apart from another realm', () => {
    const linked = modelWith({ ...rival(OLDER, { q: 0, r: 0 }), realmId: OLDER }, { ...rival(NEWER, { q: 4, r: 0 }), realmId: OLDER });
    const hexesOf = (centre: AxialCoord, others: AxialCoord[]) => hexesInRadius(centre, 2).filter((c) => others.every((o) => hexDistance(o, c) > 2));
    linked.applyClaimHolders([
      holderOfHexes(OLDER, hexesOf({ q: 0, r: 0 }, [])),
      holderOfHexes(NEWER, hexesOf({ q: 4, r: 0 }, [{ q: 0, r: 0 }]), OLDER),
    ]);
    expect(linked.realmBorderOwnerAt(2, 0)).toBe(OLDER);
    expect(linked.realmBorderOwnerAt(3, 0)).toBe(NEWER);
    expect(linked.realmBorderKeyAt(2, 0)).toBe(linked.realmBorderKeyAt(3, 0));

    const apart = modelWith({ ...rival(OLDER, { q: 0, r: 0 }), realmId: OLDER }, { ...rival(NEWER, { q: 4, r: 0 }), realmId: NEWER });
    apart.applyClaimHolders([
      holderOfHexes(OLDER, hexesInRadius({ q: 0, r: 0 }, 2)),
      holderOfHexes(NEWER, hexesInRadius({ q: 4, r: 0 }, 2).filter((c) => hexDistance(c, { q: 0, r: 0 }) > 2)),
    ]);
    expect(apart.realmBorderKeyAt(2, 0)).not.toBe(apart.realmBorderKeyAt(3, 0));
  });
});
