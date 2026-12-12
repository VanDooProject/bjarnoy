import { describe, expect, it } from 'vitest';
import {
  computeAvailability,
  isActionable,
  missingPrerequisites,
  waitingOrderStartsInSeconds,
  type QueuePlanOrder,
  nextSlotFreeInSeconds,
  resourceShortfall,
  resourcesReadyInSeconds,
  slotsNeeded,
  type RingAvailabilityInput,
} from './ringAvailability';

const RICH = { wood: 1000, stone: 1000, food: 1000, iron: 1000 };

function input(overrides: Partial<RingAvailabilityInput> = {}): RingAvailabilityInput {
  return {
    cost: { wood: 100, stone: 80 },
    available: RICH,
    slotsNeeded: 1,
    construction: { slots: 2, slotsUsed: 0, maxWaitingOrders: 0, waitingOrders: 0 },
    queue: [],
    locked: false,
    ...overrides,
  };
}

describe('slotsNeeded', () => {
  it('defaults to one slot and honours slotCost', () => {
    expect(slotsNeeded(undefined, 3)).toBe(1);
    expect(slotsNeeded({ slotCost: 1, occupiesMostSlots: false }, 3)).toBe(1);
    expect(slotsNeeded({ slotCost: 2, occupiesMostSlots: false }, 3)).toBe(2);
  });

  it('takes 90 % of the slots (rounded down) for an occupiesMostSlots level, whatever slotCost says', () => {
    expect(slotsNeeded({ slotCost: 1, occupiesMostSlots: true }, 2)).toBe(1);
    expect(slotsNeeded({ slotCost: 1, occupiesMostSlots: true }, 4)).toBe(3);
    expect(slotsNeeded({ slotCost: 1, occupiesMostSlots: true }, 10)).toBe(9);
  });
});

describe('resourceShortfall', () => {
  it('lists only the short resources, by how much', () => {
    expect(resourceShortfall({ wood: 100, stone: 80, iron: 5 }, { wood: 70, stone: 80, food: 0, iron: 0 })).toEqual({
      wood: 30,
      iron: 5,
    });
  });

  it('is empty without a cost or stock', () => {
    expect(resourceShortfall(undefined, RICH)).toEqual({});
    expect(resourceShortfall({ wood: 1 }, undefined)).toEqual({});
  });
});

describe('nextSlotFreeInSeconds', () => {
  it('is the soonest building order, ignoring waiting orders and unknown times', () => {
    expect(
      nextSlotFreeInSeconds([
        { state: 'building', completesInSeconds: 300 },
        { state: 'building', completesInSeconds: 190 },
        { state: 'waiting', completesInSeconds: null },
        { state: 'building', completesInSeconds: null },
      ]),
    ).toBe(190);
  });

  it('is null when nothing reports a time', () => {
    expect(nextSlotFreeInSeconds([])).toBeNull();
    expect(nextSlotFreeInSeconds([{ state: 'waiting', completesInSeconds: 10 }])).toBeNull();
  });
});

describe('resourcesReadyInSeconds', () => {
  const rates = { wood: 60, stone: 30, food: 0, iron: 10 };
  const cap = { wood: 1000, stone: 1000, food: 1000, iron: 1000 };

  it('is null when nothing is short', () => {
    expect(resourcesReadyInSeconds({}, rates, { wood: 5 }, cap)).toBeNull();
  });

  it('divides the shortfall by the hourly rate', () => {
    // 30 wood at 60/h = 30 min
    expect(resourcesReadyInSeconds({ wood: 30 }, rates, { wood: 100 }, cap)).toBe(1800);
  });

  it('waits for the slowest short resource', () => {
    // wood 30 / 60 per h = 1800s; stone 30 / 30 per h = 3600s
    expect(resourcesReadyInSeconds({ wood: 30, stone: 30 }, rates, { wood: 100, stone: 100 }, cap)).toBe(3600);
  });

  it('is null when a short resource has no production', () => {
    expect(resourcesReadyInSeconds({ food: 5 }, rates, { food: 50 }, cap)).toBeNull();
    expect(resourcesReadyInSeconds({ wood: 5 }, undefined, { wood: 50 }, cap)).toBeNull();
  });

  it('is null when the cost exceeds the storage cap', () => {
    expect(resourcesReadyInSeconds({ wood: 5 }, rates, { wood: 2000 }, cap)).toBeNull();
  });

  it('is carried by computeAvailability only while resources are short', () => {
    const short = computeAvailability(input({ available: { ...RICH, wood: 70 }, rates, storageCap: cap, premium: true }));
    expect(short.resourcesReadyInSeconds).toBe(1800);
    expect(computeAvailability(input({ rates, storageCap: cap, premium: true })).resourcesReadyInSeconds).toBeNull();
  });

  it('is a premium line: a free account gets no time, only the shortfall', () => {
    const free = computeAvailability(input({ available: { ...RICH, wood: 70 }, rates, storageCap: cap }));
    expect(free.resourcesReadyInSeconds).toBeNull();
    expect(free.shortfall).toEqual({ wood: 30 });
    expect(computeAvailability(input({ available: { ...RICH, wood: 70 }, rates, storageCap: cap, premium: false })).resourcesReadyInSeconds).toBeNull();
  });
});

describe('missingPrerequisites', () => {
  it('judges each prerequisite on the highest level of its type', () => {
    expect(
      missingPrerequisites(
        [
          { type: 'barracks', level: 2 },
          { type: 'farm', level: 1 },
        ],
        { barracks: 1, farm: 3 },
      ),
    ).toEqual([{ type: 'barracks', level: 2 }]);
  });

  it('counts an absent type as level 0', () => {
    expect(missingPrerequisites([{ type: 'barracks', level: 1 }], {})).toEqual([{ type: 'barracks', level: 1 }]);
  });

  it('is empty when there are none', () => {
    expect(missingPrerequisites(undefined, {})).toEqual([]);
  });
});

describe('computeAvailability', () => {
  it('is ready with enough resources and a free slot', () => {
    const a = computeAvailability(input());
    expect(a.state).toBe('ready');
    expect(a.slots).toEqual({ needed: 1, total: 2, free: 2, short: false });
    expect(a.nextSlotFreeInSeconds).toBeNull();
  });

  it('is locked whatever else holds', () => {
    expect(computeAvailability(input({ locked: true, available: { wood: 0, stone: 0, food: 0, iron: 0 } })).state).toBe('locked');
  });

  it('is waiting when the available stock is short, and says by how much', () => {
    const a = computeAvailability(input({ available: { wood: 70, stone: 80, food: 0, iron: 0 } }));
    expect(a.state).toBe('waiting');
    expect(a.shortfall).toEqual({ wood: 30 });
  });

  it('stays waiting when resources are short even though the premium queue has room', () => {
    const a = computeAvailability(
      input({
        available: { wood: 0, stone: 0, food: 0, iron: 0 },
        construction: { slots: 2, slotsUsed: 2, maxWaitingOrders: 3, waitingOrders: 0 },
      }),
    );
    expect(a.state).toBe('waiting');
  });

  it('is waiting when no slot is free and there is no waiting queue (non-premium), with the next-free time', () => {
    const a = computeAvailability(
      input({
        construction: { slots: 3, slotsUsed: 3, maxWaitingOrders: 0, waitingOrders: 0 },
        queue: [
          { state: 'building', completesInSeconds: 192 },
          { state: 'building', completesInSeconds: 600 },
        ],
      }),
    );
    expect(a.state).toBe('waiting');
    expect(a.slots).toMatchObject({ free: 0, short: true });
    expect(a.nextSlotFreeInSeconds).toBe(192);
  });

  it('is waiting when the waiting queue is full too', () => {
    const a = computeAvailability(input({ construction: { slots: 2, slotsUsed: 2, maxWaitingOrders: 2, waitingOrders: 2 } }));
    expect(a.state).toBe('waiting');
    expect(a.queue).toEqual({ hasRoom: false, waiting: 2, max: 2, locked: false });
  });

  it('queues when slots are full but the premium waiting queue has room', () => {
    const a = computeAvailability(input({ construction: { slots: 2, slotsUsed: 2, maxWaitingOrders: 3, waitingOrders: 1 } }));
    expect(a.state).toBe('queues');
    expect(a.queue).toEqual({ hasRoom: true, waiting: 1, max: 3, locked: false });
  });

  it('locks the queue without premium while earlier orders still wait', () => {
    const locked = computeAvailability(input({ construction: { slots: 3, slotsUsed: 1, maxWaitingOrders: 0, waitingOrders: 1 } }));
    expect(locked.state).toBe('waiting');
    expect(locked.queue).toEqual({ hasRoom: false, waiting: 1, max: 0, locked: true });
    const noWaiting = computeAvailability(input({ construction: { slots: 2, slotsUsed: 2, maxWaitingOrders: 0, waitingOrders: 0 } }));
    expect(noWaiting.queue.locked).toBe(false);
    const premium = computeAvailability(input({ construction: { slots: 2, slotsUsed: 2, maxWaitingOrders: 2, waitingOrders: 1 } }));
    expect(premium.queue.locked).toBe(false);
  });

  it('needs several free slots for a multi-slot building', () => {
    const construction = { slots: 3, slotsUsed: 2, maxWaitingOrders: 0, waitingOrders: 0 };
    expect(computeAvailability(input({ slotsNeeded: 1, construction })).state).toBe('ready');
    const two = computeAvailability(input({ slotsNeeded: 2, construction }));
    expect(two.state).toBe('waiting');
    expect(two.slots).toEqual({ needed: 2, total: 3, free: 1, short: true });
  });

  it('queues behind an order already waiting even when it would fit the free slots (FIFO)', () => {
    const a = computeAvailability(input({ construction: { slots: 3, slotsUsed: 1, maxWaitingOrders: 3, waitingOrders: 1 } }));
    expect(a.state).toBe('queues');
    expect(a.slots).toEqual({ needed: 1, total: 3, free: 2, short: true });
  });

  it('treats an unfinished earlier order on the same hex as not fitting now', () => {
    expect(computeAvailability(input({ hexBusy: true })).state).toBe('waiting');
  });

  it('never reports negative free slots', () => {
    const a = computeAvailability(input({ construction: { slots: 2, slotsUsed: 5, maxWaitingOrders: 0, waitingOrders: 0 } }));
    expect(a.slots.free).toBe(0);
  });
});

describe('isActionable', () => {
  it('lets ready and queueing bubbles through and blocks locked and waiting ones', () => {
    expect(isActionable('ready')).toBe(true);
    expect(isActionable('queues')).toBe(true);
    expect(isActionable(undefined)).toBe(true);
    expect(isActionable('waiting')).toBe(false);
    expect(isActionable('locked')).toBe(false);
  });
});

describe('waitingOrderStartsInSeconds', () => {
  const o = (id: string, over: Partial<QueuePlanOrder> = {}): QueuePlanOrder => ({
    id, q: Number(id.replace(/\D/g, '')) || 0, r: 0, state: 'building', slotCost: 1, completesInSeconds: 60, totalSeconds: 100, ...over,
  });
  const w = (id: string, over: Partial<QueuePlanOrder> = {}) => o(id, { state: 'waiting', completesInSeconds: null, ...over });

  it('starts once enough slots are free', () => {
    const queue = [o('a1', { completesInSeconds: 10 }), o('a2', { completesInSeconds: 30 }), w('w3', { slotCost: 2 })];
    expect(waitingOrderStartsInSeconds(queue, 2, 2, 'w3')).toBe(30);
  });

  it('waits behind the orders ahead of it, strictly first in, first out', () => {
    // w3 starts at 10 and runs 100; w4 needs both slots, so it waits for w3 (110) though a2 frees one at 30.
    const queue = [o('a1', { completesInSeconds: 10 }), o('a2', { completesInSeconds: 30 }), w('w3'), w('w4', { slotCost: 2 })];
    expect(waitingOrderStartsInSeconds(queue, 2, 2, 'w3')).toBe(10);
    expect(waitingOrderStartsInSeconds(queue, 2, 2, 'w4')).toBe(110);
  });

  it('waits for an earlier order on its own hex', () => {
    const queue = [o('a1', { completesInSeconds: 50 }), w('w2', { q: 1 })];
    expect(waitingOrderStartsInSeconds(queue, 3, 1, 'w2')).toBe(50);
  });

  it('counts an order whose time is already up as done', () => {
    expect(waitingOrderStartsInSeconds([o('a1', { completesInSeconds: -5 }), w('w2')], 1, 1, 'w2')).toBe(0);
  });

  it('is unknown while slots are taken by orders it cannot see (a linked realm\'s other members)', () => {
    expect(waitingOrderStartsInSeconds([o('a1', { completesInSeconds: 10 }), w('w2')], 2, 2, 'w2')).toBeNull();
  });

  it('is unknown for a running order without a time and for orders that do not wait', () => {
    expect(waitingOrderStartsInSeconds([o('a1', { completesInSeconds: null }), w('w2')], 1, 1, 'w2')).toBeNull();
    expect(waitingOrderStartsInSeconds([o('a1')], 1, 1, 'a1')).toBeNull();
  });
});
