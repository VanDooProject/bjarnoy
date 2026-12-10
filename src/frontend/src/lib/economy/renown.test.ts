import { describe, expect, it } from 'vitest';
import type { RenownResponse } from '../../api/types';
import { createRenownProjection, projectRenown } from './renown';

const base: RenownResponse = {
  total: 100,
  settlementCount: 1,
  requiredForNextSettlement: 130,
  canFoundAnother: false,
  perHour: 20,
  pendingFeastRenown: 5,
};

describe('projectRenown', () => {
  it('adds perHour for every elapsed hour and keeps the rest', () => {
    const projected = projectRenown(base, 0.5);
    expect(projected.total).toBeCloseTo(110);
    expect(projected.perHour).toBe(20);
    expect(projected.pendingFeastRenown).toBe(5);
    expect(projected.requiredForNextSettlement).toBe(130);
  });

  it('allows another settlement once the grown total reaches the threshold', () => {
    expect(projectRenown(base, 1.4).canFoundAnother).toBe(false);
    expect(projectRenown(base, 1.5).canFoundAnother).toBe(true);
  });

  it('returns the reported figure when no time passed or nothing accrues', () => {
    expect(projectRenown(base, 0)).toBe(base);
    const idle = { ...base, perHour: 0 };
    expect(projectRenown(idle, 10)).toBe(idle);
  });
});

describe('createRenownProjection', () => {
  const HOUR = 3_600_000;

  it('grows the reported figure with the elapsed time while the world runs', () => {
    const projection = createRenownProjection();
    expect(projection.project(0)).toBeNull();
    projection.set(base, 0);
    expect(projection.project(HOUR)?.total).toBeCloseTo(120);
  });

  it('stands still while the world is paused and goes on from there when it runs again', () => {
    const projection = createRenownProjection();
    projection.set(base, 0);
    projection.setRunning(false, HOUR / 2);
    expect(projection.project(HOUR / 2)?.total).toBeCloseTo(110);
    expect(projection.project(5 * HOUR)?.total).toBeCloseTo(110);

    // Resumed after 4.5 more hours of standstill: only the half hour that really ran counts, then it grows again.
    projection.setRunning(true, 5 * HOUR);
    expect(projection.project(5 * HOUR)?.total).toBeCloseTo(110);
    expect(projection.project(6 * HOUR)?.total).toBeCloseTo(130);
  });

  it('shows a figure reported during a pause as it is', () => {
    const projection = createRenownProjection();
    projection.setRunning(false, 0);
    projection.set(base, HOUR);
    expect(projection.project(3 * HOUR)?.total).toBe(100);
  });
});
