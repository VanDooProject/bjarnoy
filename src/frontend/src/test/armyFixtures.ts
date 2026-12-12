// Armies as the API sends them, for the tests of everything that shows an army: a marching own army of 77 spearmen, and a marching
// foreign one. Every field can be overridden.
import type { ArmyResponse, ForeignArmyResponse } from '../api/types';

/** The instant the fixtures' marches are measured from: an hour into a four-hour leg. */
export const ARMY_FIXTURE_NOW = Date.parse('2026-01-01T01:00:00Z');

export function ownArmy(overrides: Partial<ArmyResponse> = {}): ArmyResponse {
  return {
    id: 'own-1',
    settlementId: 's1',
    mission: 'move',
    targetSettlementId: null,
    atHome: false,
    supporting: false,
    position: { q: 0, r: 0 },
    provisions: 120,
    totalSpeed: 4,
    visionRadius: 2,
    totalUpkeepPerHour: 6,
    stacks: [{ unit: 'spearman', count: 77 }],
    movement: {
      departedAt: '2026-01-01T00:00:00Z',
      path: [{ q: 0, r: 0 }, { q: 4, r: 0 }],
      cumulativeHours: [0, 4],
      edgeHours: [0, 4],
      arrivesAt: '2026-01-01T04:00:00Z',
      returnPath: [{ q: 4, r: 0 }, { q: 0, r: 0 }],
      returnCumulativeHours: [0, 4],
      returnEdgeHours: [0, 4],
      turnAroundAt: '2026-01-01T04:00:00Z',
      returnArrivesAt: '2026-01-01T08:00:00Z',
      isReturning: false,
      isStranded: false,
      isFleeing: false,
    },
    starvesAt: null,
    ...overrides,
  };
}

export function foreignArmy(overrides: Partial<ForeignArmyResponse> = {}): ForeignArmyResponse {
  return {
    id: 'foe-1',
    settlementId: null,
    relation: 'rival',
    isFleet: false,
    position: { q: 2, r: 2 },
    // One step east along a row: the marker heads east.
    movement: {
      departedAt: '2026-01-01T00:00:00Z',
      path: [{ q: 2, r: 2 }, { q: 4, r: 1 }],
      cumulativeHours: [0, 4],
      edgeHours: [0, 4],
      arrivesAt: '2026-01-01T04:00:00Z',
    },
    stacks: [{ unit: 'spearman', count: 62 }],
    visionRadius: null,
    ...overrides,
  };
}
