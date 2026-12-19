// V3 river and bog generation, cross-language (frontend half): `src/shared/v3-water-golden.json` is read by this suite and by
// `Bjarnoy.Domain.Tests.V3WaterTests`. Each side generates the rivers, bogs and spring looks of the same real island (tiles with
// terrain, the peak plan's spring slots and gorges, the island seed) with its OWN production implementation and asserts the
// frozen, order-sensitive lists. Never regenerate it to make this pass.
import { describe, expect, it } from 'vitest';
import { generateV3Water } from './v3Water';
import { v3Input, v3Scenarios, type V3Scenario } from './v3WaterFixture';

describe('v3-water golden fixture (V3 river and bog generation parity)', () => {
  it('has scenarios with confluences, lakes and a river-stream join', () => {
    expect(v3Scenarios.length).toBeGreaterThanOrEqual(4);
    expect(v3Scenarios.some((s) => s.rivers.some((r) => r.shape === 'confluence'))).toBe(true);
    expect(v3Scenarios.some((s) => s.rivers.some((r) => r.width === 'riverstream'))).toBe(true);
    expect(v3Scenarios.some((s) => s.bogs.some((b) => b.kind === 'mouth'))).toBe(true);
    for (const s of v3Scenarios) expect(s.springLooks.length).toBeGreaterThan(0);
  });

  it.each(v3Scenarios)('$name: matches the shared golden fixture', (scenario: V3Scenario) => {
    const input = v3Input(scenario);
    const actual = generateV3Water(input.tiles, input.terrainOf, input.plan, input.seed);

    expect(actual.rivers).toEqual(scenario.rivers);
    expect(actual.bogs).toEqual(scenario.bogs);
    const looks = [...actual.springLooks.values()]
      .map((s) => [s.cellQ, s.cellR, s.look, s.anchorQ, s.anchorR, s.rotation, s.edge, s.tier])
      .sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
    expect(looks).toEqual(scenario.springLooks);
  }, 60_000);
});
