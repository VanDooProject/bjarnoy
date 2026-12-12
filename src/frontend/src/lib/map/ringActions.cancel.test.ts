import { describe, expect, it } from 'vitest';
import { cancelLabelKey, cancellableOrder } from './ringActions';

const order = (id: string, q: number, r: number, kind: 'build' | 'raze' = 'build') => ({ id, q, r, kind });

describe('cancellableOrder', () => {
  it('offers the newest order on the hex', () => {
    const queue = [order('a', 1, 1), order('b', 2, 2), order('c', 1, 1)];
    expect(cancellableOrder(queue, { q: 1, r: 1 })?.id).toBe('c');
  });

  it('offers a raze when it is the newest', () => {
    expect(cancellableOrder([order('a', 1, 1), order('b', 1, 1, 'raze')], { q: 1, r: 1 })?.id).toBe('b');
  });

  it('offers nothing on a hex without an order', () => {
    expect(cancellableOrder([order('a', 1, 1)], { q: 3, r: 3 })).toBeUndefined();
  });
});

describe('cancelLabelKey', () => {
  it('names a queued new building (level 1, nothing standing yet) a build', () => {
    expect(cancelLabelKey({ kind: 'build', targetLevel: 1 })).toBe('hud.ringMenu.actions.cancelBuild');
  });

  it('names a queued higher level an upgrade', () => {
    expect(cancelLabelKey({ kind: 'build', targetLevel: 3 })).toBe('hud.ringMenu.actions.cancelUpgrade');
  });

  it('names a queued raze a raze', () => {
    expect(cancelLabelKey({ kind: 'raze', targetLevel: 1 })).toBe('hud.ringMenu.actions.cancelRaze');
  });
});
