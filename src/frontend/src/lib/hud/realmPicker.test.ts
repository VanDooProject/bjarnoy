import { describe, expect, it } from 'vitest';
import {
  emptyQueueCount,
  marksEmptyQueue,
  groupRealmsByIsland,
  islandOutline,
  ISLAND_OUTLINES,
  longhousesOfRealm,
  summarizeRealm,
  type PickerRealmInput,
} from './realmPicker';
import type { ArmyResponse, BuildOrderResponse } from '../../api/types';

const realm = (id: string, name: string, islandId: string | null, isBeachCamp = false): PickerRealmInput => ({ id, name, islandId, isBeachCamp, q: 0, r: 0 });
const order = (state: 'building' | 'waiting', building: string, targetLevel: number, completesInSeconds: number | null): BuildOrderResponse =>
  ({ id: `${building}${targetLevel}`, q: 0, r: 0, building, kind: 'build', targetLevel, state, slotCost: 1, completesAtGameTime: null, completesInSeconds, totalSeconds: 100 }) as BuildOrderResponse;
const army = (atHome: boolean) => ({ id: 'a', atHome }) as ArmyResponse;

describe('groupRealmsByIsland', () => {
  const islands = [
    { id: 'i1', name: 'Vik' },
    { id: 'i2', name: 'Arnes' },
    { id: 'i3', name: 'Skerry' },
  ];

  it('puts the current realm island first and the others by name', () => {
    const groups = groupRealmsByIsland([realm('a', 'Hrafn', 'i1'), realm('b', 'Sker', 'i3'), realm('c', 'Nyhavn', 'i2')], islands, 'a');
    expect(groups.map((g) => g.name)).toEqual(['Vik', 'Arnes', 'Skerry']);
    expect(groups.map((g) => g.current)).toEqual([true, false, false]);
  });

  it('sorts by island name when the current realm is on a later island', () => {
    const groups = groupRealmsByIsland([realm('a', 'Hrafn', 'i1'), realm('b', 'Sker', 'i3'), realm('c', 'Nyhavn', 'i2')], islands, 'b');
    expect(groups.map((g) => g.name)).toEqual(['Skerry', 'Arnes', 'Vik']);
  });

  it('nests several realms under their island, by name, and keeps a lone realm alone', () => {
    const groups = groupRealmsByIsland([realm('a', 'Zed', 'i1'), realm('b', 'Alf', 'i1', true), realm('c', 'Nyhavn', 'i2')], islands, 'a');
    expect(groups[0]!.realms.map((r) => r.name)).toEqual(['Alf', 'Zed']);
    expect(groups[0]!.realms.map((r) => r.current)).toEqual([false, true]);
    expect(groups[1]!.realms).toHaveLength(1);
  });

  it('lists realms with an unknown island last, without a name', () => {
    const groups = groupRealmsByIsland([realm('a', 'Hrafn', null), realm('b', 'Sker', 'i3')], islands, 'b');
    expect(groups.map((g) => g.name)).toEqual(['Skerry', null]);
  });
});

describe('longhousesOfRealm', () => {
  const s = (id: string, realmId: string, name: string, level: number, isBeachCamp = false) => ({ id, realmId, name, longhouseLevel: level, isBeachCamp });

  it('lists the realm members without beach camps, highest level first', () => {
    const list = [s('a', 'a', 'Hrafn', 4), s('a2', 'a', 'Skuld', 7), s('a3', 'a', 'Camp', 1, true), s('b', 'b', 'Other', 9), s('a4', 'a', 'Alf', 4)];
    expect(longhousesOfRealm(list, 'a')).toEqual([
      { id: 'a2', name: 'Skuld', level: 7 },
      { id: 'a4', name: 'Alf', level: 4 },
      { id: 'a', name: 'Hrafn', level: 4 },
    ]);
  });

  it('is empty for a realm that is only a beach camp', () => {
    expect(longhousesOfRealm([s('c', 'c', 'Camp', 1, true)], 'c')).toEqual([]);
  });
});

describe('summarizeRealm', () => {
  const now = 1_000_000;

  it('reads the first order under construction, with the time left since the queue was read', () => {
    const status = summarizeRealm(
      { queue: [order('waiting', 'barracks', 2, null), order('building', 'storehouse', 3, 120), order('building', 'farm', 1, 10)], queueFetchedAt: now - 20_000, armies: [], garrison: [] },
      now,
    );
    expect(status.building).toEqual({ building: 'storehouse', targetLevel: 3, remainingSeconds: 100 });
    expect(status.queueEmpty).toBe(false);
  });

  it('never reports negative time left', () => {
    const status = summarizeRealm({ queue: [order('building', 'farm', 1, 5)], queueFetchedAt: now - 60_000, armies: null, garrison: null }, now);
    expect(status.building!.remainingSeconds).toBe(0);
  });

  it('an empty queue is flagged; only waiting orders are not empty but have nothing building', () => {
    expect(summarizeRealm({ queue: [], queueFetchedAt: now, armies: null, garrison: null }, now)).toMatchObject({ queueEmpty: true, building: null });
    expect(summarizeRealm({ queue: [order('waiting', 'farm', 1, null)], queueFetchedAt: now, armies: null, garrison: null }, now)).toMatchObject({ queueEmpty: false, building: null });
  });

  it('counts armies out and the garrison total, and leaves unknown parts null', () => {
    const known = summarizeRealm(
      { queue: null, queueFetchedAt: 0, armies: [army(false), army(true), army(false)], garrison: [{ unit: 'spear', count: 5 }, { unit: 'bow', count: 3 }] },
      now,
    );
    expect(known).toEqual({ building: null, queueEmpty: null, armiesOut: 2, garrison: 8 });
  });
});

describe('emptyQueueCount', () => {
  it('counts realms with a known empty queue only, and never a beach camp', () => {
    const realms = [
      { id: 'a', isBeachCamp: false },
      { id: 'b', isBeachCamp: false },
      { id: 'c', isBeachCamp: false },
      { id: 'd', isBeachCamp: false },
      { id: 'camp', isBeachCamp: true },
    ];
    const statuses = new Map([
      ['a', { queueEmpty: true }],
      ['b', { queueEmpty: false }],
      ['c', { queueEmpty: null }],
      ['d', { queueEmpty: true }],
      ['camp', { queueEmpty: true }],
    ]);
    expect(emptyQueueCount(realms, statuses)).toBe(2);
  });
  it('marks no beach camp, whatever its queue', () => {
    expect(marksEmptyQueue({ isBeachCamp: true }, { queueEmpty: true })).toBe(false);
    expect(marksEmptyQueue({ isBeachCamp: false }, { queueEmpty: true })).toBe(true);
    expect(marksEmptyQueue({ isBeachCamp: false }, undefined)).toBe(false);
  });
});

describe('islandOutline', () => {
  it('always gives the same outline for the same island, from the hand-made set', () => {
    expect(islandOutline('island-1')).toBe(islandOutline('island-1'));
    expect(ISLAND_OUTLINES).toContain(islandOutline('island-1'));
  });

  it('uses more than one of the outlines across islands', () => {
    const used = new Set(Array.from({ length: 40 }, (_, i) => islandOutline(`island-${i}`)));
    expect(used.size).toBeGreaterThan(1);
  });
});
