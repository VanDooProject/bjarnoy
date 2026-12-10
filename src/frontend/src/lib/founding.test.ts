import { describe, expect, it } from 'vitest';
import { BEACH_CAMP_COST, campCostFor, campLock, CAMP_BUILDERS_PER_CAMP, foundingLock, foundingGroundAllows, foundingOfferAt, isCampSite, isHexClaimed, isHexFree, isShorelineHex, SETTLERS_PER_FOUNDING } from './founding';
import type { Terrain } from './map/types';

const renown = (canFoundAnother: boolean) => ({ total: 120.7, requiredForNextSettlement: 300.2, canFoundAnother });

describe('foundingLock', () => {
  it('is free when five settlers are home and renown allows another settlement', () => {
    expect(foundingLock(SETTLERS_PER_FOUNDING, renown(true))).toBeNull();
    expect(foundingLock(12, renown(true))).toBeNull();
  });

  it('locks on settlers first, even when renown is also missing or unknown', () => {
    expect(foundingLock(4, renown(true))).toEqual({ reason: 'settlers', have: 4, need: 5 });
    expect(foundingLock(0, renown(false))).toEqual({ reason: 'settlers', have: 0, need: 5 });
    expect(foundingLock(2, null)).toEqual({ reason: 'settlers', have: 2, need: 5 });
  });

  it('locks on renown with the totals when the server says no more settlements', () => {
    expect(foundingLock(5, renown(false))).toEqual({ reason: 'renown', total: 120.7, required: 300.2 });
  });

  it('reports unknown renown while it has not loaded', () => {
    expect(foundingLock(5, null)).toEqual({ reason: 'renownUnknown' });
  });
});

describe('isShorelineHex', () => {
  // Hex (0,0) is the subject; its neighbours are the six offsets, everything else is `fill`.
  const world = (own: Terrain, around: Partial<Record<string, Terrain>>, fill: Terrain = 'grass') =>
    (q: number, r: number): Terrain => (q === 0 && r === 0 ? own : (around[`${q},${r}`] ?? fill));

  it('is true for land with a sea neighbour, whatever its own terrain', () => {
    for (const own of ['sand', 'grass', 'forest', 'mountain', 'bog'] as const) {
      expect(isShorelineHex({ q: 0, r: 0 }, world(own, { '1,0': 'sea' }))).toBe(true);
    }
  });

  it('is false for inland land, and for a hex only touching a lake', () => {
    expect(isShorelineHex({ q: 0, r: 0 }, world('sand', {}))).toBe(false);
    expect(isShorelineHex({ q: 0, r: 0 }, world('grass', { '0,1': 'lake' }))).toBe(false);
  });

  it('is false for water itself', () => {
    expect(isShorelineHex({ q: 0, r: 0 }, world('sea', {}, 'sea'))).toBe(false);
    expect(isShorelineHex({ q: 0, r: 0 }, world('lake', { '1,0': 'sea' }))).toBe(false);
  });
});

describe('foundingGroundAllows', () => {
  it('takes grass and sand by land, and only sand by sea', () => {
    expect(foundingGroundAllows('grass', false)).toBe(true);
    expect(foundingGroundAllows('sand', false)).toBe(true);
    expect(foundingGroundAllows('grass', true)).toBe(false);
    expect(foundingGroundAllows('sand', true)).toBe(true);
  });

  it('refuses forest, mountain, bog and water either way', () => {
    for (const terrain of ['forest', 'mountain', 'bog', 'sea', 'lake', 'inlandlake'] as const) {
      expect(foundingGroundAllows(terrain, false)).toBe(false);
      expect(foundingGroundAllows(terrain, true)).toBe(false);
    }
  });
});

describe('isHexClaimed', () => {
  const disc = { q: 0, r: 0, radius: 3 };

  it('is true on the disc border and inside it, false right beyond', () => {
    expect(isHexClaimed({ q: 3, r: 0 }, [disc])).toBe(true);
    expect(isHexClaimed({ q: 0, r: 0 }, [disc])).toBe(true);
    expect(isHexClaimed({ q: 4, r: 0 }, [disc])).toBe(false);
  });

  it('counts every disc, a tower disc the Longhouse disc alone would clear included', () => {
    const tower = { q: 6, r: 0, radius: 2 };
    expect(isHexClaimed({ q: 7, r: 0 }, [disc])).toBe(false);
    expect(isHexClaimed({ q: 7, r: 0 }, [disc, tower])).toBe(true);
  });

  it('counts a radius-0 disc (a settlement centre, a ruin) as its own hex only', () => {
    expect(isHexClaimed({ q: 5, r: 5 }, [{ q: 5, r: 5, radius: 0 }])).toBe(true);
    expect(isHexClaimed({ q: 6, r: 5 }, [{ q: 5, r: 5, radius: 0 }])).toBe(false);
  });

  it('is false with no discs at all', () => {
    expect(isHexClaimed({ q: 0, r: 0 }, [])).toBe(false);
  });
});

describe('isHexFree', () => {
  it('is false under a building or a standing wildlife camp, true on bare ground or a removed camp', () => {
    expect(isHexFree({})).toBe(true);
    expect(isHexFree({ buildingType: 'tower' })).toBe(false);
    expect(isHexFree({ camp: {} })).toBe(false);
    expect(isHexFree({ camp: { removed: true } })).toBe(true);
  });
});

describe('foundingOfferAt', () => {
  const grassWithSeaEast = (q: number, r: number): Terrain => (q === 1 && r === 0 ? 'sea' : 'grass');
  const noRiver = () => undefined;
  const noGiant = () => undefined;
  const at = { q: 0, r: 0 };

  it('offers nothing on ground other than grass or sand', () => {
    for (const terrain of ['forest', 'mountain', 'bog'] as const) {
      expect(foundingOfferAt(at, () => terrain, noRiver, noGiant, [], false)).toBeNull();
    }
  });

  it('offers nothing on a river hex or a giant', () => {
    expect(foundingOfferAt(at, () => 'grass', () => ({}), noGiant, [], false)).toBeNull();
    expect(foundingOfferAt(at, () => 'grass', noRiver, () => ({}), [], false)).toBeNull();
  });

  it('offers "Land here" on a sand shore only; a grass shore is founded by land', () => {
    const sandShore = (q: number, r: number): Terrain => (q === 0 && r === 0 ? 'sand' : q === 1 && r === 0 ? 'sea' : 'grass');
    expect(foundingOfferAt(at, sandShore, noRiver, noGiant, [], false)).toBe('land-here');
    expect(foundingOfferAt(at, grassWithSeaEast, noRiver, noGiant, [], false)).toBe('send-settlers');
    expect(foundingOfferAt(at, grassWithSeaEast, noRiver, noGiant, [], true)).toBe('settle-here');
  });

  it('offers inland grass and sand as send-settlers, or settle-here under an own army', () => {
    expect(foundingOfferAt(at, () => 'sand', noRiver, noGiant, [], false)).toBe('send-settlers');
    expect(foundingOfferAt(at, () => 'grass', noRiver, noGiant, [], true)).toBe('settle-here');
  });

  it('offers nothing on a hex any claim disc covers, the own realm\'s included', () => {
    expect(foundingOfferAt(at, () => 'grass', noRiver, noGiant, [{ q: 2, r: 0, radius: 2 }], false)).toBeNull();
  });

  it('offers a bubble right beyond a claim border', () => {
    expect(foundingOfferAt(at, () => 'grass', noRiver, noGiant, [{ q: 3, r: 0, radius: 2 }], false)).toBe('send-settlers');
  });

  it('offers nothing on a hex with a building or a wildlife camp on it', () => {
    expect(foundingOfferAt({ ...at, buildingType: 'tower' }, () => 'grass', noRiver, noGiant, [], false)).toBeNull();
    expect(foundingOfferAt({ ...at, camp: {} }, () => 'grass', noRiver, noGiant, [], false)).toBeNull();
  });
});

describe('campLock', () => {
  const stock = (wood: number, stone: number) => ({ wood, stone, food: 0, iron: 0 });

  it('is free with two camp builders at home and the camp\'s wood and brick available', () => {
    expect(campLock(CAMP_BUILDERS_PER_CAMP, stock(200, 100))).toBeNull();
    expect(campLock(5, stock(900, 900))).toBeNull();
  });

  it('locks on camp builders first, even when resources are missing too', () => {
    expect(campLock(1, stock(0, 0))).toEqual({ reason: 'builders', have: 1, need: 2 });
  });

  it('locks on resources when wood or brick falls short', () => {
    expect(campLock(2, stock(199, 100))).toEqual({ reason: 'resources', cost: BEACH_CAMP_COST });
    expect(campLock(2, stock(200, 99))).toEqual({ reason: 'resources', cost: BEACH_CAMP_COST });
  });
});

describe('isCampSite', () => {
  const noGiant = () => null;
  const noRiver = () => undefined;
  // (0,0) is the subject, the sea lies east of it.
  const terrainOf = (q: number, r: number): Terrain => (q === 1 && r === 0 ? 'sea' : 'grass');
  const sand = { q: 0, r: 0, terrain: 'sand' as Terrain };

  it('takes a free sand hex on the shore', () => {
    expect(isCampSite(sand, terrainOf, noGiant, noRiver)).toBe(true);
  });

  it('refuses non-sand ground and sand away from the sea', () => {
    expect(isCampSite({ ...sand, terrain: 'grass' }, terrainOf, noGiant, noRiver)).toBe(false);
    expect(isCampSite(sand, () => 'grass', noGiant, noRiver)).toBe(false);
  });

  it('refuses a river hex of any width, even on shoreline sand', () => {
    expect(isCampSite(sand, terrainOf, noGiant, () => ({ width: 'stream' }))).toBe(false);
    expect(isCampSite(sand, terrainOf, noGiant, (c) => (c.q === 5 ? {} : undefined))).toBe(true);
  });

  it('refuses a hex with a building, a standing wildlife camp or a giant, but takes one whose camp is gone', () => {
    expect(isCampSite({ ...sand, buildingType: 'tower' }, terrainOf, noGiant, noRiver)).toBe(false);
    expect(isCampSite({ ...sand, camp: { removed: false } }, terrainOf, noGiant, noRiver)).toBe(false);
    expect(isCampSite({ ...sand, camp: { removed: true } }, terrainOf, noGiant, noRiver)).toBe(true);
    expect(isCampSite(sand, terrainOf, () => ({ q: 0, r: 0 }), noRiver)).toBe(false);
  });
});

describe('campCostFor', () => {
  it('is one camp cost per full set of two builders', () => {
    expect(campCostFor(1)).toEqual({ wood: 0, stone: 0, food: 0, iron: 0 });
    expect(campCostFor(2)).toEqual({ wood: 200, stone: 100, food: 0, iron: 0 });
    expect(campCostFor(5)).toEqual({ wood: 400, stone: 200, food: 0, iron: 0 });
  });
});
