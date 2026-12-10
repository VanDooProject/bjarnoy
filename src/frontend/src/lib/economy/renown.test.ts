import { describe, expect, it } from 'vitest';
import type { RenownResponse } from '../../api/types';
import { projectRenown } from './renown';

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
