import { describe, expect, it } from 'vitest';
import { isClaimableGround } from './claimGround';

describe('isClaimableGround', () => {
  // Land at distance 2 around a lake of radius 1 at the origin; everything further out is sea.
  const dist = (q: number, r: number) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
  const isLand = (q: number, r: number) => dist(q, r) === 2;
  const isSea = (q: number, r: number) => dist(q, r) > 2;

  it('claims land, the lakes inside the island and the sea next to land, not open sea', () => {
    expect(isClaimableGround({ q: 0, r: 0 }, isLand, isSea)).toBe(true);
    expect(isClaimableGround({ q: 1, r: 0 }, isLand, isSea)).toBe(true);
    expect(isClaimableGround({ q: 2, r: 0 }, isLand, isSea)).toBe(true);
    expect(isClaimableGround({ q: 3, r: 0 }, isLand, isSea)).toBe(true);
    expect(isClaimableGround({ q: 4, r: 0 }, isLand, isSea)).toBe(false);
  });
});
