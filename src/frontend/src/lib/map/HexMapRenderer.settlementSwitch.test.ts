// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';

// Owner bug: after switching realms, centring went back to the first settlement, because the renderer kept the settlement it was
// mounted with. `setSettlementId` points it at the new realm, so its camera home follows.
describe('HexMapRenderer.setSettlementId', () => {
  const settlement = (id: string, q: number, r: number) => ({
    id,
    ownerId: 'u1',
    ownerName: 'Ulf',
    name: id,
    q,
    r,
    level: 1,
    resources: { wood: 0, stone: 0, food: 0, iron: 0 },
    rates: { wood: 0, stone: 0, food: 0, iron: 0 },
    foundedAt: 0,
  });

  it('moves the camera home to the newly opened realm', () => {
    const model = new WorldModel();
    model.registerSettlement(settlement('first', 0, 0));
    model.registerSettlement(settlement('second', 40, -12));
    const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model, settlementId: 'first' } as never);
    const home = () => (renderer as unknown as { settlementCameraOrigin: () => { x: number; y: number } }).settlementCameraOrigin();
    const atFirst = home();

    renderer.setSettlementId('second');
    const atSecond = home();

    expect(atSecond).not.toEqual(atFirst);
    renderer.setSettlementId('first');
    expect(home()).toEqual(atFirst);
  });
});
