// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { HexMapRenderer } from './HexMapRenderer';
import { WorldModel } from './WorldModel';

// Regression (quick-upgrade.spec.ts flake): the building HUD took a blocked quick upgrade's flash over only in the next frame
// observer call. With the loop paced (framePacing.ts) that came about a second later, and the 1.5 s refusal, timed from the click,
// played cut short or not at all. The renderer now tells the HUD the moment a call replaces one of its lists.
describe('HexMapRenderer.setHudListObserver', () => {
  const renderer = () => new HexMapRenderer({ mode: 'settlement', worldModel: new WorldModel(), settlementId: 's' } as never);
  const hex = { q: 3, r: -1 };

  it('reports a blocked quick upgrade with the flash already in the list', () => {
    const r = renderer();
    const seen: string[][] = [];
    r.setHudListObserver(() => seen.push(r.blockedMarkerList.map((b) => b.key)));
    r.flashBlockedMarker(hex);
    expect(seen).toEqual([['3,-1']]);
  });

  it('reports a refused order and a new set of orders with the dial list already replaced', () => {
    const r = renderer();
    const seen: number[] = [];
    r.setHudListObserver(() => seen.push(r.constructionDialList.length));
    r.setConstructionDials([{ coord: hex, startMs: null, endMs: null, state: 'pending', queuePosition: null }]);
    r.rejectConstructionDial({ q: 5, r: 0 });
    expect(seen).toEqual([1, 2]);
  });

  it('tells nobody once the observer is cleared', () => {
    const r = renderer();
    let calls = 0;
    r.setHudListObserver(() => calls++);
    r.setHudListObserver(null);
    r.flashBlockedMarker(hex);
    expect(calls).toBe(0);
  });
});
