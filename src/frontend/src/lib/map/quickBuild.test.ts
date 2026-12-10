import { describe, expect, it } from 'vitest';
import type { RingBuilding, RingCategory } from '../../components/hud/RingMenu.vue';
import { computeAvailability } from './ringAvailability';
import { quickBuildFit, type QuickBuildInput } from './quickBuild';

const STOCK = { wood: 100, stone: 100, food: 100, iron: 100 };
const CONSTRUCTION = { slots: 2, slotsUsed: 0, maxWaitingOrders: 0, waitingOrders: 0 };

/** The key itself, with its arguments: enough to tell which sentence a verdict carries. */
const t: QuickBuildInput['t'] = (key, named) => (named ? `${key} ${JSON.stringify(named)}` : key);

function building(id: string, over: Partial<RingBuilding> & { stock?: typeof STOCK; locked?: boolean; construction?: typeof CONSTRUCTION } = {}): RingBuilding {
  const cost = over.cost ?? { wood: 40 };
  const { stock, locked, construction, ...rest } = over;
  return {
    id,
    label: id,
    cost,
    locks: [],
    availability: computeAvailability({ cost: cost as never, available: stock ?? STOCK, slotsNeeded: 1, construction: construction ?? CONSTRUCTION, queue: [], locked: !!locked }),
    ...rest,
  };
}
const category = (...buildings: RingBuilding[]): RingCategory => ({ id: 'resource', label: 'Resource', color: 'red', buildings });

function fit(over: Partial<QuickBuildInput> = {}) {
  return quickBuildFit({
    type: 'farm',
    ownGround: true,
    hexBusy: false,
    buildAction: { id: 'build', label: 'Build' },
    categories: [category(building('farm'))],
    stock: STOCK,
    t,
    ...over,
  });
}

describe('quickBuildFit', () => {
  it('a listed, actionable building fits and carries its card', () => {
    const verdict = fit();
    expect(verdict.fits).toBe(true);
    expect(verdict.building?.id).toBe('farm');
  });

  it('a building waiting for a slot that the queue can take still fits', () => {
    const queued = building('farm', { construction: { slots: 1, slotsUsed: 1, maxWaitingOrders: 3, waitingOrders: 0 } });
    expect(queued.availability?.state).toBe('queues');
    expect(fit({ categories: [category(queued)] }).fits).toBe(true);
  });

  it('a type the hex does not list, or no Build action, or ground that is not the realm\'s own bare ground is "can\'t be built here"', () => {
    expect(fit({ type: 'tower' })).toEqual({ fits: false, reason: 'hud.quickBuild.cannotBuildHere' });
    expect(fit({ buildAction: undefined })).toEqual({ fits: false, reason: 'hud.quickBuild.cannotBuildHere' });
    expect(fit({ ownGround: false })).toEqual({ fits: false, reason: 'hud.quickBuild.cannotBuildHere' });
  });

  it('a hex with an order still queued on it (a new building waiting for a slot) says so', () => {
    expect(fit({ hexBusy: true })).toEqual({ fits: false, reason: 'hud.ringMenu.actions.hexBusy' });
  });

  it('a locked Build action gives its own hint', () => {
    const verdict = fit({ buildAction: { id: 'build', label: 'Build', disabled: true, hint: 'A giant stands here' } });
    expect(verdict).toEqual({ fits: false, reason: 'A giant stands here' });
  });

  it('a progression lock gives its sentence', () => {
    const locked = building('farm', { locks: ['Requires Longhouse level 2'], locked: true });
    expect(fit({ categories: [category(locked)] })).toMatchObject({ fits: false, reason: 'Requires Longhouse level 2' });
  });

  it('missing resources say what is missing, like the Upgrade bubble', () => {
    const poor = building('farm', { cost: { wood: 150 } });
    const verdict = fit({ categories: [category(poor)] });
    expect(verdict.fits).toBe(false);
    expect(verdict.reason).toContain('hud.ringMenu.actions.notEnough');
    expect(verdict.reason).toContain('50 ');
    expect(verdict.building?.id).toBe('farm');
  });

  it('no free slot and no room in the queue says so', () => {
    const full = building('farm', { construction: { slots: 1, slotsUsed: 1, maxWaitingOrders: 0, waitingOrders: 0 } });
    expect(fit({ categories: [category(full)] })).toMatchObject({ fits: false, reason: 'hud.ringMenu.card.badgeNoSlot' });
  });

  it('a bubble the ring marks disabled does not fit', () => {
    const off = building('farm', { disabled: true, hint: 'Not here' });
    expect(fit({ categories: [category(off)] })).toMatchObject({ fits: false, reason: 'Not here' });
  });
});
