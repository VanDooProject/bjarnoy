import { effectScope, ref, shallowRef } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { useRendererFollowsRealm, type FollowsRealmRenderer } from './useRendererFollowsRealm';

// Owner bug: picking another realm always centred on the first settlement, because the map renderer kept the settlement it was
// mounted with. MapView wires the open realm into the renderer through this.
describe('useRendererFollowsRealm', () => {
  const setup = (id: string | null, withRenderer = true) => {
    const realmId = ref<string | null>(id);
    const fake = { setSettlementId: vi.fn() };
    const renderer = shallowRef<FollowsRealmRenderer | null>(withRenderer ? fake : null);
    const scope = effectScope();
    scope.run(() => useRendererFollowsRealm(() => realmId.value, () => renderer.value));
    return { realmId, renderer, fake, scope };
  };

  it('points the renderer at the new realm right away, before anything centres on it', () => {
    const { realmId, fake } = setup('first');
    fake.setSettlementId.mockClear();
    realmId.value = 'second';
    // Synchronous: a focus-home emitted in the same tick already aims at the new realm.
    expect(fake.setSettlementId).toHaveBeenCalledWith('second');
  });

  it('catches up a switch made before the renderer existed (still mounting, or before a retry)', () => {
    const { realmId, renderer, fake } = setup('first', false);
    realmId.value = 'second';
    expect(fake.setSettlementId).not.toHaveBeenCalled();
    renderer.value = fake;
    expect(fake.setSettlementId).toHaveBeenCalledWith('second');
  });

  it('ignores a cleared realm (the canvas goes away then)', () => {
    const { realmId, fake } = setup('first');
    fake.setSettlementId.mockClear();
    realmId.value = null;
    expect(fake.setSettlementId).not.toHaveBeenCalled();
  });
});
