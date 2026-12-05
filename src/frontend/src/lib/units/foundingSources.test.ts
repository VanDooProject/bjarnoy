import { describe, expect, it } from 'vitest';
import type { ArmyResponse, UnitDefinitionResponse } from '../../api/types';
import {
  armyFoundingBlock,
  campLockAcross,
  fieldOrderMissionOptions,
  foundingArmiesStandingAt,
  foundingSources,
  homeFoundingBlock,
  minLeaving,
  settlersForFoundingLock,
} from './foundingSources';
import type { SendRealm } from './sendSources';

const NOW = Date.parse('2026-11-09T12:00:00Z');
const NONE = { wood: 0, stone: 0, food: 0, iron: 0 };
const CAMP = { wood: 200, stone: 100, food: 0, iron: 0 };
// Only what the rules read: a camp builder carries 150, so two carry a camp cost (300).
const BY_TYPE = { campbuilder: { type: 'campbuilder', class: 'civilian', carryCapacity: 150 } } as unknown as Record<string, UnitDefinitionResponse>;

function army(id: string, stacks: { unit: string; count: number }[], overrides: Partial<ArmyResponse> = {}): ArmyResponse {
  return {
    id,
    settlementId: 's1',
    mission: 'move',
    targetSettlementId: null,
    atHome: false,
    supporting: false,
    position: { q: 4, r: 0 },
    provisions: 100,
    totalSpeed: 2,
    totalUpkeepPerHour: 1,
    visionRadius: 2,
    stacks,
    movement: {
      departedAt: '2026-11-09T08:00:00Z',
      path: [
        { q: 0, r: 0 },
        { q: 4, r: 0 },
      ],
      cumulativeHours: [0, 2],
      edgeHours: [0, 1],
      arrivesAt: '2026-11-09T10:00:00Z', // arrived: standing
      returnPath: [],
      returnCumulativeHours: [],
      returnEdgeHours: [],
      turnAroundAt: '2099-01-01T00:00:00Z',
      returnArrivesAt: '2099-01-02T00:00:00Z',
      isReturning: false,
      isStranded: false,
      isFleeing: false,
    },
    starvesAt: null,
    ...overrides,
  } as ArmyResponse;
}

function realm(id: string, overrides: Partial<SendRealm> = {}): SendRealm {
  return { realmId: id, name: id, current: id === 'r1', garrison: [], available: NONE, armies: [], ...overrides };
}

describe('minLeaving', () => {
  it('keeps five settlers on a founding and two builders on a camp, nothing else', () => {
    expect(minLeaving('found', 'settler')).toBe(5);
    expect(minLeaving('found', 'campbuilder')).toBe(0);
    expect(minLeaving('setupcamp', 'campbuilder')).toBe(2);
    expect(minLeaving('move', 'settler')).toBe(0);
  });
});

describe('homeFoundingBlock / armyFoundingBlock', () => {
  it('a garrison needs five settlers; a camp also needs its cost in the free stock', () => {
    expect(homeFoundingBlock('found', [{ unit: 'settler', count: 4 }], NONE, BY_TYPE)).toBe('needsSettlers');
    expect(homeFoundingBlock('found', [{ unit: 'settler', count: 5 }], NONE, BY_TYPE)).toBeNull();
    expect(homeFoundingBlock('setupcamp', [{ unit: 'campbuilder', count: 1 }], CAMP, BY_TYPE)).toBe('needsBuilders');
    expect(homeFoundingBlock('setupcamp', [{ unit: 'campbuilder', count: 2 }], { ...CAMP, wood: 199 }, BY_TYPE)).toBe('needsCampCost');
    expect(homeFoundingBlock('setupcamp', [{ unit: 'campbuilder', count: 2 }], CAMP, BY_TYPE)).toBeNull();
  });

  it('a field army needs five settlers and a home; a camp one cost in its loot', () => {
    expect(armyFoundingBlock('found', army('a', [{ unit: 'settler', count: 8 }]))).toBeNull();
    expect(armyFoundingBlock('found', army('a', [{ unit: 'settler', count: 8 }], { settlementId: null }))).toBe('needsHome');
    expect(armyFoundingBlock('found', army('a', [{ unit: 'settler', count: 4 }]))).toBe('needsSettlers');
    expect(armyFoundingBlock('setupcamp', army('a', [{ unit: 'campbuilder', count: 2 }]))).toBe('needsCampCost');
    expect(armyFoundingBlock('setupcamp', army('a', [{ unit: 'campbuilder', count: 2 }], { loot: { ...CAMP, stone: 99 } }))).toBe('needsCampCost');
    expect(armyFoundingBlock('setupcamp', army('a', [{ unit: 'campbuilder', count: 2 }], { loot: CAMP }))).toBeNull();
  });

  it('an army without a home cannot set up a camp either', () => {
    expect(armyFoundingBlock('setupcamp', army('a', [{ unit: 'campbuilder', count: 2 }], { loot: CAMP, settlementId: null }))).toBe('needsHome');
  });

  it('a garrison whose camp builders cannot carry the camp cost is blocked', () => {
    const weak = { campbuilder: { type: 'campbuilder', class: 'civilian', carryCapacity: 100 } } as unknown as Record<string, UnitDefinitionResponse>;
    expect(homeFoundingBlock('setupcamp', [{ unit: 'campbuilder', count: 2 }], CAMP, weak)).toBe('needsCampCarry');
  });
});

describe('foundingSources', () => {
  it('lists every garrison and field army that holds a full convoy, the open realm first', () => {
    const realms = [
      realm('r1', { garrison: [{ unit: 'settler', count: 2 }], armies: [army('walker', [{ unit: 'settler', count: 6 }])] }),
      realm('r2', { garrison: [{ unit: 'settler', count: 5 }] }),
    ];

    expect(foundingSources('found', realms, BY_TYPE)).toEqual([
      { kind: 'field', realmId: 'r1', armyId: 'walker' },
      { kind: 'home', realmId: 'r2', armyId: null },
    ]);
  });

  it('leaves out an army that is supporting, heading home or at home', () => {
    const settlers = [{ unit: 'settler', count: 6 }];
    const realms = [
      realm('r1', {
        armies: [
          army('supporting', settlers, { supporting: true }),
          army('home', settlers, { atHome: true }),
          army('returning', settlers, { movement: { ...army('x', []).movement!, isReturning: true } }),
        ],
      }),
    ];

    expect(foundingSources('found', realms, BY_TYPE)).toEqual([]);
  });
});

describe('foundingArmiesStandingAt', () => {
  const settlers = [{ unit: 'settler', count: 6 }];

  it('finds the standing armies on the hex, not marching ones or ones elsewhere', () => {
    const realms = [
      realm('r1', {
        armies: [
          army('here', settlers),
          army('marching', settlers, { movement: { ...army('x', []).movement!, arrivesAt: '2099-01-01T00:00:00Z' } }),
          army('elsewhere', settlers, { movement: { ...army('x', []).movement!, path: [{ q: 0, r: 0 }, { q: 9, r: 9 }] } }),
        ],
      }),
    ];

    expect(foundingArmiesStandingAt('found', realms, { q: 4, r: 0 }, NOW).map((a) => a.id)).toEqual(['here']);
  });
});

describe('the ring locks across every source', () => {
  it('settlers: a field army with a convoy unlocks the bubble; otherwise the open realm\'s count is what the hint shows', () => {
    const open = realm('r1', { garrison: [{ unit: 'settler', count: 2 }] });
    expect(settlersForFoundingLock([open], BY_TYPE)).toBe(2);
    expect(settlersForFoundingLock([{ ...open, armies: [army('walker', [{ unit: 'settler', count: 5 }])] }], BY_TYPE)).toBe(5);
    expect(settlersForFoundingLock([open, realm('r2', { garrison: [{ unit: 'settler', count: 9 }] })], BY_TYPE)).toBe(5);
  });

  it('camp: none while any source can set one up, else the open realm\'s shortfall', () => {
    const open = realm('r1', { garrison: [{ unit: 'campbuilder', count: 1 }], available: CAMP });
    expect(campLockAcross([open], BY_TYPE)).toEqual({ reason: 'builders', have: 1, need: 2 });
    const withArmy = { ...open, armies: [army('walker', [{ unit: 'campbuilder', count: 2 }], { loot: CAMP })] };
    expect(campLockAcross([withArmy], BY_TYPE)).toBeNull();
    expect(campLockAcross([realm('r1', { garrison: [{ unit: 'campbuilder', count: 2 }], available: NONE })], BY_TYPE)).toMatchObject({ reason: 'resources' });
  });
});

describe('fieldOrderMissionOptions', () => {
  it('offers only the plain move to an army that can neither found nor set up a camp', () => {
    expect(fieldOrderMissionOptions(army('a', [{ unit: 'spearman', count: 10 }]))).toEqual(['move']);
    expect(fieldOrderMissionOptions(army('a', [{ unit: 'settler', count: 4 }]))).toEqual(['move']);
  });

  it('adds Settle from five settlers and Set up camp from two builders that carry one camp cost', () => {
    expect(fieldOrderMissionOptions(army('a', [{ unit: 'settler', count: 5 }]))).toEqual(['move', 'found']);
    expect(fieldOrderMissionOptions(army('a', [{ unit: 'campbuilder', count: 2 }], { loot: CAMP }))).toEqual(['move', 'setupcamp']);
    expect(fieldOrderMissionOptions(army('a', [{ unit: 'campbuilder', count: 2 }], { loot: { ...CAMP, stone: 99 } }))).toEqual(['move']);
    expect(
      fieldOrderMissionOptions(army('a', [{ unit: 'settler', count: 5 }, { unit: 'campbuilder', count: 2 }], { loot: CAMP })),
    ).toEqual(['move', 'found', 'setupcamp']);
  });

  it('does not offer Settle to an army that lost its home', () => {
    expect(fieldOrderMissionOptions(army('a', [{ unit: 'settler', count: 5 }], { settlementId: null }))).toEqual(['move']);
  });
});
