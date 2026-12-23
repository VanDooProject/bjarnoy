import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generationResponse } from '../lib/map/testing/generationFixture';
import { isPendingOrder, makePendingOrder } from '../lib/hud/pendingBuild';
import type { UnitDefinitionResponse } from '../api/types';

// `refreshArmies` reads every army the player can see in one request (`GET /worlds/{id}/armies`); the store cuts the open realm's
// share out of it. Mirrors stores/unitCatalogue.test.ts's
// resetModules-per-test pattern since DEMO_MODE is baked in at import time.

const getVisibleArmies = vi.fn();
const listMySettlements = vi.fn();
const recallArmy = vi.fn();
const listSettlements = vi.fn();
const listRivalBuildings = vi.fn();
const listOwnBuildings = vi.fn();
const listOwnBuildOrders = vi.fn();
const getClaimHolders = vi.fn();
const foundSettlement = vi.fn();
const getTradeBoard = vi.fn();
const getMyTradeOffers = vi.fn();
const getShipments = vi.fn();
const getSettlement = vi.fn();
const claimQuest = vi.fn();
const renameSettlement = vi.fn();
const getSettlementView = vi.fn();
const getFogChunks = vi.fn();
const getFogOverview = vi.fn();
const decodeMaskPng = vi.fn();
const decodeChunkPng = vi.fn();
const pixelsToBitmap = vi.fn();
const getPlotSuggestion = vi.fn();
const releasePlotSuggestion = vi.fn();
const buildDemoFogMask = vi.fn();
const getWorld = vi.fn();
const getIslands = vi.fn();
const getTerrainChunks = vi.fn();
const listWorlds = vi.fn();
const getWorldMembership = vi.fn();
const dispatchArmy = vi.fn();
const fieldOrderArmy = vi.fn();
const getWorldCamps = vi.fn();
const queueBuild = vi.fn();
const razeBuilding = vi.fn();
/** The clock block every settlement response carries. */
const RUNNING_WORLD = { state: 'running', running: true, acceptsCommands: true, gameTime: '2026-01-01T00:00:00Z' };
const getRenown = vi.fn();
// The push stream needs `document` and `fetch`, which the node test environment lacks: stubbed at the module boundary.
// `openEventStream` records its options so a test can play server events into the store; eventStream.test.ts covers the real one.
const openEventStream = vi.fn();
const closeEventStream = vi.fn();

// The test environment is `node` (see vitest.config.ts), not `jsdom` — world.ts
// reads `localStorage.getItem('bjarnoy.worldId')` at module-level state-init
// time, so it needs a stand-in here the same way a browser would provide one.
vi.stubGlobal('localStorage', {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});

// The store's module graph (~120 modules: world model, generators, i18n
// bundles) is transformed by vite on first use. Under a full parallel run
// every worker queues on that one transformer, so whichever test imports the
// store first used to pay the whole cold cost inside its own 5 s budget and
// timed out. Pay it once here, in a hook with its own budget; `loadStoreModule`
// then only re-evaluates already-transformed modules.
beforeAll(async () => {
  await import('./world');
}, 60_000);

async function loadStoreModule(demoMode: boolean) {
  vi.resetModules();
  vi.doMock('../config', () => ({ DEMO_MODE: demoMode }));
  // Mirrors the real `ApiError` shape (status + problem) — see
  // stores/leaderboard.test.ts's own copy of the same mock. Needed by the
  // `refreshPlotSuggestion` tests below (409 + `problem.rejection`) and by
  // `recoverFromMissingWorld`/`recoverFromMissingSettlement`'s own tests
  // (404 + `problem.error`).
  class MockApiError extends Error {
    status: number;
    problem: { rejection?: string; existingSettlementId?: string; error?: string } | undefined;
    constructor(
      status: number,
      problem?: { rejection?: string; existingSettlementId?: string; error?: string },
    ) {
      super(`Request failed with status ${status}`);
      this.status = status;
      this.problem = problem;
    }
  }
  vi.doMock('../api/client', () => ({
    api: {
      getVisibleArmies: (...args: unknown[]) => getVisibleArmies(...args),
      recallArmy: (...args: unknown[]) => recallArmy(...args),
      listSettlements: (...args: unknown[]) => listSettlements(...args),
      // Unconfigured, the player owns no other realm.
      listMySettlements: async (...args: unknown[]) => (await listMySettlements(...args)) ?? [],
      // Unconfigured, the rival buildings read is an empty world.
      listRivalBuildings: async (...args: unknown[]) => (await listRivalBuildings(...args)) ?? [],
      listOwnBuildings: async (...args: unknown[]) => (await listOwnBuildings(...args)) ?? [],
      listOwnBuildOrders: async (...args: unknown[]) => (await listOwnBuildOrders(...args)) ?? [],
      // Unconfigured, nobody holds ground in the world.
      getClaimHolders: async (...args: unknown[]) => (await getClaimHolders(...args)) ?? { holders: [] },
      foundSettlement: (...args: unknown[]) => foundSettlement(...args),
      getTradeBoard: (...args: unknown[]) => getTradeBoard(...args),
      getMyTradeOffers: (...args: unknown[]) => getMyTradeOffers(...args),
      getShipments: (...args: unknown[]) => getShipments(...args),
      getSettlement: (...args: unknown[]) => getSettlement(...args),
      claimQuest: (...args: unknown[]) => claimQuest(...args),
      renameSettlement: (...args: unknown[]) => renameSettlement(...args),
      getSettlementView: (...args: unknown[]) => getSettlementView(...args),
      getFogChunks: (...args: unknown[]) => getFogChunks(...args),
      getFogOverview: (...args: unknown[]) => getFogOverview(...args),
      getPlotSuggestion: (...args: unknown[]) => getPlotSuggestion(...args),
      releasePlotSuggestion: (...args: unknown[]) => releasePlotSuggestion(...args),
      getWorld: (...args: unknown[]) => getWorld(...args),
      getIslands: (...args: unknown[]) => getIslands(...args),
      getTerrainChunks: (...args: unknown[]) => getTerrainChunks(...args),
      listWorlds: (...args: unknown[]) => listWorlds(...args),
      getWorldMembership: (...args: unknown[]) => getWorldMembership(...args),
      dispatchArmy: (...args: unknown[]) => dispatchArmy(...args),
      fieldOrderArmy: (...args: unknown[]) => fieldOrderArmy(...args),
      getWorldCamps: (...args: unknown[]) => getWorldCamps(...args),
      queueBuild: (...args: unknown[]) => queueBuild(...args),
      razeBuilding: (...args: unknown[]) => razeBuilding(...args),
      // Unconfigured, the renown read has nothing yet.
      getRenown: async (...args: unknown[]) => (await getRenown(...args)) ?? null,
    },
    ApiError: MockApiError,
    // Real implementations check `err instanceof ApiError && err.problem?.error
    // === '...'` — mirrored here against the same mocked class so
    // `recoverFromMissingWorld`/`recoverFromMissingSettlement`'s tests can
    // trigger them with a plain MockApiError.
    isWorldNotFound: (err: unknown) =>
      err instanceof MockApiError && err.problem?.error === 'world_not_found',
    isSettlementNotFound: (err: unknown) =>
      err instanceof MockApiError && err.problem?.error === 'settlement_not_found',
    isTerrainChunkNotFound: (err: unknown) =>
      err instanceof MockApiError && err.problem?.error === 'terrain_chunk_not_found',
    // `stores/auth.ts` wires its refresh/lock hooks onto this at module load
    // (`authHooks.getAccessToken = ...`) — world.ts now imports that store
    // for the field-order premium check below, so the mock needs a plain
    // object here for that assignment to land on, same as the real module.
    authHooks: {},
  }));
  // demoFogMask.ts's own bake needs ImageData/createImageBitmap, which this
  // test environment (node, not jsdom — see the localStorage stub above) has
  // no stand-in for — stub the module the same way api/client is stubbed
  // above, rather than the real bake. (See demoFogMask.test.ts for coverage
  // of the real bake body, with just those two globals stubbed.)
  vi.doMock('../lib/map/fog/demoFogMask', () => ({
    buildDemoFogMask: (...args: unknown[]) => buildDemoFogMask(...args),
    demoMaskBounds: () => ({ minU: -61, minV: -121, maxU: 62, maxV: 122, width: 123, height: 243 }),
  }));
  // fogChunkCodec.ts decodes PNGs and builds the window bitmap through
  // createImageBitmap/OffscreenCanvas/ImageData, none of which exist in this
  // node test environment — stubbed at the module boundary the same way. The
  // pure half (fogChunks.ts: window maths, stitching) runs for real here and
  // has its own suite (fogChunks.test.ts).
  vi.doMock('../lib/map/fog/fogChunkCodec', () => ({
    decodeChunkPng: (...args: unknown[]) => decodeChunkPng(...args),
    decodeMaskPng: (...args: unknown[]) => decodeMaskPng(...args),
    pixelsToBitmap: (...args: unknown[]) => pixelsToBitmap(...args),
  }));
  openEventStream.mockReset().mockImplementation(() => ({ close: closeEventStream }));
  closeEventStream.mockReset();
  vi.doMock('../api/eventStream', () => ({
    openEventStream: (...args: unknown[]) => openEventStream(...args),
  }));
  const { useWorldStore } = await import('./world');
  setActivePinia(createPinia());
  const store = useWorldStore();
  return store;
}

// Regression guard for a timeout flake: this store once imported
// HexMapRenderer just for the `fogPerfStats` record, which dragged Pixi,
// textures.ts, atlas.ts and every eagerly imported atlas manifest into the
// store's module graph — the first (cold) `loadStoreModule` took ~4s on its
// own and blew the 5s test timeout under a full parallel run. The store has
// no business loading the renderer; keep it that way. (The cold transform of
// the remaining graph is paid in the `beforeAll` above, not in this test.)
describe('useWorldStore module graph', () => {
  it('does not load pixi.js (the renderer) just by importing the store', async () => {
    let pixiLoaded = false;
    vi.doMock('pixi.js', () => {
      pixiLoaded = true;
      return {};
    });
    try {
      await loadStoreModule(true);
      expect(pixiLoaded).toBe(false);
    } finally {
      vi.doUnmock('pixi.js');
    }
  });
});

const NO_ARMIES = { own: [], guests: [], foreign: [] };

describe('useWorldStore refreshArmies', () => {
  const army = (id: string, settlementId: string | null) => ({ id, settlementId, stacks: [] });
  const guest = (armyId: string, hostSettlementId: string) => ({
    armyId,
    hostSettlementId,
    ownerSettlementId: 'owner-settlement-1',
    totalUpkeepPerHour: 4,
    stacks: [{ unit: 'spearman', count: 10 }],
  });

  it('is one request for the whole world: every army of the player, the guests and the foreign armies', async () => {
    getVisibleArmies.mockReset().mockResolvedValue({
      own: [army('a1', 'open'), army('a2', 'far'), army('h', null)],
      guests: [guest('g1', 'open')],
      foreign: [{ id: 'x' }],
    });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'open';

    await store.refreshArmies();

    expect(getVisibleArmies).toHaveBeenCalledTimes(1);
    expect(getVisibleArmies).toHaveBeenCalledWith('world-1', expect.any(String));
    expect(store.ownArmies.map((a) => a.id)).toEqual(['a1', 'a2', 'h']);
    expect(store.foreignArmies).toEqual([{ id: 'x' }]);
    expect(store.armiesFetchedAt).toBeGreaterThan(0);
    expect(store.guestArmiesFetchedAt).toBeGreaterThan(0);
  });

  it('`armies` is the open realm\'s armies plus the ones without a home; the other realms\' armies are found by id and in the send realms', async () => {
    getVisibleArmies.mockReset().mockResolvedValue({
      own: [army('a1', 'open'), army('a2', 'far'), army('h', null)],
      guests: [],
      foreign: [],
    });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'open';
    store.otherRealms = [{ realmId: 'far', name: 'Vik', garrison: [], garrisonSpots: [], buildings: [], availableFood: 0 }] as never;

    await store.refreshArmies();

    expect(store.armies.map((a) => a.id)).toEqual(['a1', 'h']);
    expect(store.armyById('a2')?.id).toBe('a2');
    expect(store.armyById('nope')).toBeUndefined();
    expect(store.sendRealms.map((r) => [r.realmId, r.armies.map((a) => a.id)])).toEqual([
      ['open', ['a1', 'h']],
      ['far', ['a2']],
    ]);
  });

  it('`guestArmies` holds only the guests stationed at the open settlement', async () => {
    getVisibleArmies.mockReset().mockResolvedValue({ own: [], guests: [guest('g1', 'open'), guest('g2', 'far')], foreign: [] });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'open';

    await store.refreshArmies();

    expect(store.guestArmies.map((g) => g.armyId)).toEqual(['g1']);
    expect(store.guestArmies[0]).toMatchObject({ ownerSettlementId: 'owner-settlement-1', stacks: [{ unit: 'spearman', count: 10 }] });
  });

  it('drops a selected army that is no longer there', async () => {
    getVisibleArmies.mockReset().mockResolvedValue({ own: [army('a1', 'open')], guests: [], foreign: [] });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'open';
    store.selectedArmyId = 'gone';

    await store.refreshArmies();

    expect(store.selectedArmyId).toBeNull();
  });

  it('reads nothing in demo mode, without a world or without a selected settlement', async () => {
    getVisibleArmies.mockReset();
    const demo = await loadStoreModule(true);
    demo.worldId = 'world-1';
    demo.selectedSettlementId = 'open';
    await demo.refreshArmies();
    const noWorld = await loadStoreModule(false);
    noWorld.selectedSettlementId = 'open';
    await noWorld.refreshArmies();
    const noSettlement = await loadStoreModule(false);
    noSettlement.worldId = 'world-1';
    await noSettlement.refreshArmies();

    expect(getVisibleArmies).not.toHaveBeenCalled();
    expect(demo.ownArmies).toEqual([]);
  });

  it('reads no camps and no realms: those have their own polls', async () => {
    getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
    getWorldCamps.mockReset().mockResolvedValue([]);
    getSettlement.mockReset();
    listMySettlements.mockReset().mockResolvedValue([]);
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'settlement-1';

    await store.refreshArmies();

    expect(getWorldCamps).not.toHaveBeenCalled();
    expect(listMySettlements).not.toHaveBeenCalled();
    expect(getSettlement).not.toHaveBeenCalled();
  });

  describe('without a live poll', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function startedStore() {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      getWorldCamps.mockReset().mockResolvedValue([]);
      getSettlement.mockReset().mockRejectedValue(new Error('not under test'));
      const store = await loadStoreModule(false);
      store.worldId = 'world-1';
      store.ownerId = 'player-1';
      store.selectedSettlementId = 'open';
      return { store, warn };
    }

    it('startHudSync reads the armies only through the stream, never on an interval', async () => {
      getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
      const { store, warn } = await startedStore();

      store.startHudSync();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(getVisibleArmies).not.toHaveBeenCalled();

      store.stopHudSync();
      warn.mockRestore();
    });
  });
});

const LONGHOUSE_SPOT = { kind: 'longhouse' as const, q: 0, r: 0, stacks: [{ unit: 'spearman', count: 10 }], guests: [], holdsLand: true, holdsShips: false };
const TOWER_SPOT = { kind: 'tower' as const, q: 6, r: 0, stacks: [{ unit: 'spearman', count: 4 }], guests: [], holdsLand: true, holdsShips: false };

// The garrison stands at several spots: the picked units are taken from the spot nearest the target first and sent as `from`.
describe('useWorldStore confirmDispatch from garrison spots', () => {
  async function composed(units: Record<string, number>, mission: 'move' | 'support' = 'move') {
    const store = await loadStoreModule(false);
    dispatchArmy.mockReset().mockResolvedValue({});
    store.selectedSettlementId = 'home-1';
    store.hud.garrisonSpots = [LONGHOUSE_SPOT, TOWER_SPOT];
    store.startDispatch();
    store.dispatchDraft!.mission = mission;
    store.dispatchDraft!.unitCounts = units;
    store.dispatchDraft!.provisions = 10;
    return store;
  }

  it('sends the units of the spot nearest the target as the one `from` group', async () => {
    const store = await composed({ spearman: 3 });
    store.addWaypoint({ q: 8, r: 0 });

    await store.confirmDispatch();

    expect(dispatchArmy).toHaveBeenCalledTimes(1);
    expect(dispatchArmy.mock.calls[0][1].from).toEqual([{ spot: { q: 6, r: 0 }, units: [{ unit: 'spearman', count: 3 }] }]);
    expect(dispatchArmy.mock.calls[0][1]).not.toHaveProperty('units');
  });

  it('sends a `from` group for every spot the units are taken from', async () => {
    const store = await composed({ spearman: 6 });
    store.addWaypoint({ q: 8, r: 0 });

    await store.confirmDispatch();

    expect(dispatchArmy).toHaveBeenCalledTimes(1);
    expect(dispatchArmy.mock.calls[0][1].from).toEqual([
      { spot: { q: 6, r: 0 }, units: [{ unit: 'spearman', count: 4 }] },
      { spot: { q: 0, r: 0 }, units: [{ unit: 'spearman', count: 2 }] },
    ]);
    expect(store.dispatchDraft).toBeNull();
  });

  it('sends a support to the host spot the ring named', async () => {
    const store = await composed({ spearman: 2 }, 'support');
    store.dispatchDraft!.targetSettlementId = 'host-1';
    store.dispatchDraft!.targetBuildingCoord = { q: 12, r: 3 };

    await store.confirmDispatch();

    expect(dispatchArmy.mock.calls[0][1]).toMatchObject({ mission: 'support', targetSettlementId: 'host-1', targetBuildingCoord: { q: 12, r: 3 } });
  });
});

// The movement rules (wide rivers and mountains stop a land army): a dispatch with no land route is
// refused by the API (409 UnreachableLeg) and the draft stays open with the reason, so the player can
// pick another target instead of losing the unit/provisions selection.
describe('useWorldStore confirmDispatch with no land route', () => {
  it('keeps the draft and shows the no-land-route message when the API refuses with UnreachableLeg', async () => {
    const store = await loadStoreModule(false);
    const { ApiError } = await import('../api/client');
    dispatchArmy.mockReset().mockRejectedValue(
      new ApiError(409, { title: 'The dispatch was refused.', detail: 'No land route: mountains and wide rivers can\'t be crossed.', rejection: 'UnreachableLeg' }),
    );
    store.selectedSettlementId = 'home-1';
    store.hud.garrisonSpots = [LONGHOUSE_SPOT];
    store.startDispatch();
    store.dispatchDraft!.unitCounts = { spearman: 2 };
    store.dispatchDraft!.provisions = 10;
    store.addWaypoint({ q: 5, r: 0 });

    await store.confirmDispatch();

    expect(dispatchArmy).toHaveBeenCalledTimes(1);
    expect(store.dispatchDraft).not.toBeNull();
    expect(store.dispatchDraft!.route).toEqual([{ q: 5, r: 0 }]);
    expect(store.dispatchDraft!.submitting).toBe(false);
    expect(store.dispatchDraft!.error).toBe("No land route: mountains and wide rivers can't be crossed.");
  });

  const NO_LAND_ROUTE = "No land route: mountains and wide rivers can't be crossed.";
  const ADD_SHIPS = `${NO_LAND_ROUTE} Add ships to sail there.`;

  async function refusedNoLandRoute() {
    const store = await loadStoreModule(false);
    const { ApiError } = await import('../api/client');
    const { useUnitCatalogueStore } = await import('./unitCatalogue');
    useUnitCatalogueStore().definitions = [
      { type: 'settler', class: 'civilian' },
      { type: 'spearman', class: 'infantry' },
      { type: 'karve', class: 'ship' },
    ] as unknown as UnitDefinitionResponse[];
    dispatchArmy.mockReset().mockRejectedValue(new ApiError(409, { title: 'The dispatch was refused.', rejection: 'UnreachableLeg' }));
    store.selectedSettlementId = 'home-1';
    return store;
  }

  it('suggests adding ships when a founding party has none and the garrison does', async () => {
    const store = await refusedNoLandRoute();
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'settler', count: 5 }, { unit: 'karve', count: 1 }] }];
    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'found' });

    await store.confirmDispatch();

    expect(store.dispatchDraft!.error).toBe(ADD_SHIPS);

    // With a ship aboard the order sails, so a refusal is not about ships missing.
    store.setDispatchUnitCount('karve', 1);
    await store.confirmDispatch();

    expect(store.dispatchDraft!.error).toBe(NO_LAND_ROUTE);
  });

  it('does not suggest ships the garrison does not have', async () => {
    const store = await refusedNoLandRoute();
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'settler', count: 5 }] }];
    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'found' });

    await store.confirmDispatch();

    expect(store.dispatchDraft!.error).toBe(NO_LAND_ROUTE);
  });

  it('does not suggest ships for a move, which a fleet ends on water', async () => {
    const store = await refusedNoLandRoute();
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'spearman', count: 2 }, { unit: 'karve', count: 1 }] }];
    store.startDispatchAt({ q: 4, r: -1 });
    store.dispatchDraft!.unitCounts = { spearman: 2 };
    store.dispatchDraft!.provisions = 10;

    await store.confirmDispatch();

    expect(store.dispatchDraft!.error).toBe(NO_LAND_ROUTE);
  });

  it("reads the ships from the garrison of the realm the dispatch leaves from", async () => {
    const store = await refusedNoLandRoute();
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'settler', count: 5 }, { unit: 'karve', count: 1 }] }];
    store.otherRealms = [
      {
        realmId: 'far',
        name: 'Vik',
        garrison: [{ unit: 'settler', count: 5 }],
        garrisonSpots: [{ ...LONGHOUSE_SPOT, q: 20, r: 20, stacks: [{ unit: 'settler', count: 5 }] }],
        buildings: [],
        availableFood: 77,
        armies: [],
      },
    ] as never;
    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'found', sourceRealmId: 'far' });

    await store.confirmDispatch();

    expect(store.dispatchDraft!.error).toBe(NO_LAND_ROUTE);
  });
});

// The "choose a target settlement" error names the mission with its translated label, not the raw
// mission key ('attack') the draft stores.
describe('useWorldStore confirmDispatch without a target settlement', () => {
  it('names the mission with its translated label', async () => {
    const store = await loadStoreModule(false);
    const { missionName } = await import('../i18n/catalogueNames');
    dispatchArmy.mockReset();
    store.selectedSettlementId = 'home-1';
    store.startDispatch();
    store.dispatchDraft!.mission = 'attack';
    store.dispatchDraft!.unitCounts = { spearman: 2 };

    await store.confirmDispatch();

    expect(dispatchArmy).not.toHaveBeenCalled();
    expect(store.dispatchDraft!.error).toContain(`(${missionName('attack')})`);
  });
});

// Issue #93: editing an arbitrary waypoint of a plotted route, not just
// popping the newest one — the map's drag-a-pin gesture and the panel's
// per-waypoint remove button both go through these.
describe('useWorldStore waypoint editing', () => {
  it('moves a waypoint by index, leaving the rest of the route alone', async () => {
    const store = await loadStoreModule(true);
    store.startDispatch();
    store.addWaypoint({ q: 1, r: 0 });
    store.addWaypoint({ q: 2, r: 0 });
    store.addWaypoint({ q: 3, r: 0 });

    store.moveWaypoint(1, { q: 9, r: 9 });

    expect(store.dispatchDraft!.route).toEqual([
      { q: 1, r: 0 },
      { q: 9, r: 9 },
      { q: 3, r: 0 },
    ]);
  });

  it('removes a waypoint by index, unlike removeLastWaypoint', async () => {
    const store = await loadStoreModule(true);
    store.startDispatch();
    store.addWaypoint({ q: 1, r: 0 });
    store.addWaypoint({ q: 2, r: 0 });
    store.addWaypoint({ q: 3, r: 0 });

    store.removeWaypoint(0);

    expect(store.dispatchDraft!.route).toEqual([{ q: 2, r: 0 }, { q: 3, r: 0 }]);
  });

  it('ignores an out-of-range index or a draft that is already gone', async () => {
    const store = await loadStoreModule(true);
    store.startDispatch();
    store.addWaypoint({ q: 1, r: 0 });

    store.moveWaypoint(5, { q: 9, r: 9 });
    store.removeWaypoint(-1);
    expect(store.dispatchDraft!.route).toEqual([{ q: 1, r: 0 }]);

    // A drag can still be in flight in the renderer when the draft is
    // cancelled underneath it.
    store.cancelDispatch();
    expect(() => store.moveWaypoint(0, { q: 4, r: 4 })).not.toThrow();
    expect(() => store.removeWaypoint(0)).not.toThrow();
  });
});

// Issue: mobile army dispatch — the ring's "Send army here"/"Attack"/
// "Support" bubble starts a draft already aimed at the tapped tile, instead
// of the blank one `startDispatch` leaves for ArmyPanel's own tabs/target
// list to fill in.
describe('useWorldStore startDispatchAt', () => {
  it('starts a Move draft with the tapped coord as its route', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 3, r: -2 });

    expect(store.dispatchDraft?.mission).toBe('move');
    expect(store.dispatchDraft?.route).toEqual([{ q: 3, r: -2 }]);
    expect(store.dispatchDraft?.targetSettlementId).toBeNull();
  });

  it('starts an Attack draft against the tile owner, with no route waypoint added', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 5, r: 1 }, { mission: 'attack', targetSettlementId: 'enemy-1' });

    expect(store.dispatchDraft?.mission).toBe('attack');
    expect(store.dispatchDraft?.targetSettlementId).toBe('enemy-1');
    expect(store.dispatchDraft?.route).toEqual([]);
  });

  it('starts a Support draft the same way for the player\'s own other settlement', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 0, r: 0 }, { mission: 'support', targetSettlementId: 'own-other-1' });

    expect(store.dispatchDraft?.mission).toBe('support');
    expect(store.dispatchDraft?.targetSettlementId).toBe('own-other-1');
  });

  it('starts a Support draft that names the tapped garrison spot of the host', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 4, r: 2 }, { mission: 'support', targetSettlementId: 'own-other-1', targetBuildingCoord: { q: 4, r: 2 } });

    expect(store.dispatchDraft?.targetBuildingCoord).toEqual({ q: 4, r: 2 });
  });

  it('starts a Hunt draft aimed at the camp hex, with no route waypoint', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 7, r: -3 }, { mission: 'hunt' });

    expect(store.dispatchDraft?.mission).toBe('hunt');
    expect(store.dispatchDraft?.targetCamp).toEqual({ q: 7, r: -3 });
    expect(store.dispatchDraft?.route).toEqual([]);
    expect(store.dispatchDraft?.targetSettlementId).toBeNull();
  });

  it('starts a Found draft: the tapped hex is the destination and five settlers are loaded', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'found' });

    expect(store.dispatchDraft?.mission).toBe('found');
    expect(store.dispatchDraft?.route).toEqual([{ q: 4, r: -1 }]);
    expect(store.dispatchDraft?.unitCounts).toEqual({ settler: 5 });
    expect(store.dispatchDraft?.targetSettlementId).toBeNull();
  });

  it('sends a Found draft as a found-mission dispatch to the tapped hex', async () => {
    const store = await loadStoreModule(false);
    dispatchArmy.mockReset().mockResolvedValue({});
    store.selectedSettlementId = 'home-1';
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'settler', count: 5 }, { unit: 'karve', count: 1 }, { unit: 'spearman', count: 3 }] }];
    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'found' });

    await store.confirmDispatch();

    expect(dispatchArmy).toHaveBeenCalledWith(
      'home-1',
      expect.objectContaining({ mission: 'found', destination: { q: 4, r: -1 }, from: [{ spot: { q: 0, r: 0 }, units: [{ unit: 'settler', count: 5 }] }] }),
      undefined,
    );
  });

  it('starts a Set up camp draft: the tapped hex is the destination and two camp builders are loaded', async () => {
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'setupcamp' });

    expect(store.dispatchDraft?.mission).toBe('setupcamp');
    expect(store.dispatchDraft?.route).toEqual([{ q: 4, r: -1 }]);
    expect(store.dispatchDraft?.unitCounts).toEqual({ campbuilder: 2 });
  });

  it('sends a Set up camp draft as a setupcamp-mission dispatch, builders fixed at two, ships and escorts addable', async () => {
    const store = await loadStoreModule(false);
    dispatchArmy.mockReset().mockResolvedValue({});
    store.selectedSettlementId = 'home-1';
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'campbuilder', count: 2 }, { unit: 'karve', count: 1 }] }];
    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'setupcamp' });

    store.setDispatchUnitCount('campbuilder', 7);
    store.setDispatchUnitCount('karve', 1);
    await store.confirmDispatch();

    expect(dispatchArmy).toHaveBeenCalledWith(
      'home-1',
      expect.objectContaining({ mission: 'setupcamp', destination: { q: 4, r: -1 } }),
      undefined,
    );
    const request = dispatchArmy.mock.calls[0][1] as { from: { units: { unit: string; count: number }[] }[] };
    expect(request.from[0].units).toEqual(
      expect.arrayContaining([{ unit: 'campbuilder', count: 2 }, { unit: 'karve', count: 1 }]),
    );
  });

  it('keeps a Found draft\'s settlers at five but lets ships and escorts be added to the dispatch', async () => {
    const store = await loadStoreModule(false);
    dispatchArmy.mockReset().mockResolvedValue({});
    store.selectedSettlementId = 'home-1';
    store.hud.garrisonSpots = [{ ...LONGHOUSE_SPOT, stacks: [{ unit: 'settler', count: 5 }, { unit: 'karve', count: 1 }, { unit: 'spearman', count: 3 }] }];
    store.startDispatchAt({ q: 4, r: -1 }, { mission: 'found' });

    store.setDispatchUnitCount('settler', 2);
    store.setDispatchUnitCount('karve', 1);
    store.setDispatchUnitCount('spearman', 3);
    expect(store.dispatchDraft?.unitCounts).toEqual({ settler: 5, karve: 1, spearman: 3 });

    await store.confirmDispatch();
    const request = dispatchArmy.mock.calls[0][1] as { from: { units: { unit: string; count: number }[] }[] };
    expect(request.from[0].units).toEqual(
      expect.arrayContaining([{ unit: 'settler', count: 5 }, { unit: 'karve', count: 1 }, { unit: 'spearman', count: 3 }]),
    );
  });

  it('switching the mission drops a hunt target', async () => {
    const store = await loadStoreModule(true);
    store.startDispatchAt({ q: 7, r: -3 }, { mission: 'hunt' });

    store.setDispatchMission('move');

    expect(store.dispatchDraft?.targetCamp).toBeNull();
  });

  it('starts an Attack draft on the wall owner with the wall hex as the preferred target building', async () => {
    getSettlementView.mockReset().mockResolvedValue({ buildings: [] });
    const store = await loadStoreModule(true);

    store.startDispatchAt({ q: 2, r: 5 }, { mission: 'attack', targetSettlementId: 'rival-1', targetBuildingCoord: { q: 2, r: 5 } });

    expect(store.dispatchDraft?.mission).toBe('attack');
    expect(store.dispatchDraft?.targetSettlementId).toBe('rival-1');
    expect(store.dispatchDraft?.targetBuildingCoord).toEqual({ q: 2, r: 5 });
    expect(store.dispatchDraft?.route).toEqual([]);
  });

  it('switching the target settlement drops the preferred building again', async () => {
    getSettlementView.mockReset().mockResolvedValue({ buildings: [] });
    const store = await loadStoreModule(true);
    store.startDispatchAt({ q: 2, r: 5 }, { mission: 'attack', targetSettlementId: 'rival-1', targetBuildingCoord: { q: 2, r: 5 } });

    store.setDispatchTarget('rival-2');

    expect(store.dispatchDraft?.targetBuildingCoord).toBeNull();
  });

  it('cancels an in-progress field order draft, mutually exclusive with dispatch', async () => {
    const store = await loadStoreModule(true);
    store.startFieldOrder('army-1');
    expect(store.fieldOrderDraft).not.toBeNull();

    store.startDispatchAt({ q: 1, r: 1 });

    expect(store.fieldOrderDraft).toBeNull();
    expect(store.dispatchDraft).not.toBeNull();
  });
});

// The premium-gating UX fix (docs/design/premium-gating-ux.md): a standing
// army's first click is the free "move on" destination — Army.PlanFieldOrder
// never charges premium for that one case — but a second click turns it into
// a waypointed order, which is premium-only. This used to only be caught
// server-side at Confirm; it's now refused right where the click is added,
// with `error` telling the player why, so a non-premium account never builds
// a route it can't submit in the first place.
describe('useWorldStore addFieldOrderWaypoint (premium gate)', () => {
  async function withAuth(isPremium: boolean) {
    const store = await loadStoreModule(true);
    const { useAuthStore } = await import('./auth');
    const auth = useAuthStore();
    auth.user = {
      id: 'u1',
      userName: 'ragnar',
      role: 'player',
      status: 'active',
      displayName: null,
      isPremium,
      preferredLocale: null,
    };
    return store;
  }

  it('lets a non-premium account plot exactly one free destination', async () => {
    const store = await withAuth(false);
    store.startFieldOrder('army-1');

    store.addFieldOrderWaypoint({ q: 1, r: 0 });

    expect(store.fieldOrderDraft!.route).toEqual([{ q: 1, r: 0 }]);
    expect(store.fieldOrderDraft!.error).toBeNull();
  });

  it('refuses a second stop for a non-premium account, explaining why instead of silently dropping it', async () => {
    const store = await withAuth(false);
    store.startFieldOrder('army-1');
    store.addFieldOrderWaypoint({ q: 1, r: 0 });

    store.addFieldOrderWaypoint({ q: 2, r: 0 });

    expect(store.fieldOrderDraft!.route).toEqual([{ q: 1, r: 0 }]);
    expect(store.fieldOrderDraft!.error).toMatch(/premium/i);
  });

  it('lets a premium account plot several stops', async () => {
    const store = await withAuth(true);
    store.startFieldOrder('army-1');

    store.addFieldOrderWaypoint({ q: 1, r: 0 });
    store.addFieldOrderWaypoint({ q: 2, r: 0 });
    store.addFieldOrderWaypoint({ q: 3, r: 0 });

    expect(store.fieldOrderDraft!.route).toEqual([
      { q: 1, r: 0 },
      { q: 2, r: 0 },
      { q: 3, r: 0 },
    ]);
    expect(store.fieldOrderDraft!.error).toBeNull();
  });

  it('takes ten waypoints plus the destination from a premium account and refuses the eleventh waypoint', async () => {
    const store = await withAuth(true);
    store.startFieldOrder('army-1');

    for (let i = 1; i <= 11; i++) store.addFieldOrderWaypoint({ q: i, r: 0 });
    expect(store.fieldOrderDraft!.route).toHaveLength(11);
    expect(store.fieldOrderDraft!.error).toBeNull();

    store.addFieldOrderWaypoint({ q: 12, r: 0 });

    expect(store.fieldOrderDraft!.route).toHaveLength(11);
    expect(store.fieldOrderDraft!.error).toMatch(/at most 5, or 10 with premium/i);
  });
});

describe('useWorldStore dispatch waypoint limit', () => {
  async function withAuth(isPremium: boolean) {
    const store = await loadStoreModule(true);
    const { useAuthStore } = await import('./auth');
    useAuthStore().user = {
      id: 'u1',
      userName: 'ragnar',
      role: 'player',
      status: 'active',
      displayName: null,
      isPremium,
      preferredLocale: null,
    };
    return store;
  }

  it('takes five waypoints plus the destination from a free account and refuses the sixth waypoint', async () => {
    const store = await withAuth(false);
    store.startDispatch();

    for (let i = 1; i <= 6; i++) store.addWaypoint({ q: i, r: 0 });
    expect(store.dispatchDraft!.route).toHaveLength(6);
    expect(store.dispatchDraft!.error).toBeNull();

    store.addWaypoint({ q: 7, r: 0 });

    expect(store.dispatchDraft!.route).toHaveLength(6);
    expect(store.dispatchDraft!.error).toMatch(/at most 5, or 10 with premium/i);
  });

  it('takes ten waypoints plus the destination from a premium account and refuses the eleventh waypoint', async () => {
    const store = await withAuth(true);
    store.startDispatch();

    for (let i = 1; i <= 11; i++) store.addWaypoint({ q: i, r: 0 });
    expect(store.dispatchDraft!.route).toHaveLength(11);

    store.addWaypoint({ q: 12, r: 0 });

    expect(store.dispatchDraft!.route).toHaveLength(11);
    expect(store.dispatchDraft!.error).toMatch(/at most 5, or 10 with premium/i);
  });

  it('counts every plotted hex of an attack route as a waypoint', async () => {
    const store = await withAuth(false);
    store.startDispatch();
    store.setDispatchMission('attack');

    for (let i = 1; i <= 6; i++) store.addWaypoint({ q: i, r: 0 });

    expect(store.dispatchDraft!.route).toHaveLength(5);
    expect(store.dispatchDraft!.error).toMatch(/at most 5/i);
  });
});

/** What `POST /settlements` answers: the whole settlement, as `GET /settlements/{id}` does. */
function foundingAnswer(island: { islandId: string; at: { q: number; r: number } }) {
  return {
    id: 'settlement-1',
    realmId: 'settlement-1',
    linkedMemberIds: ['settlement-1'],
    world: RUNNING_WORLD,
    ownerName: 'Astrid',
    name: "Astrid's realm",
    q: island.at.q,
    r: island.at.r,
    islandId: island.islandId,
    longhouseLevel: 1,
    resources: { stock: {}, ratePerHour: {}, capacity: {}, reserved: {} },
    construction: {},
    buildings: [{ q: island.at.q, r: island.at.r, type: 'longhouse', level: 1 }],
    queue: [],
    garrison: [],
    garrisonSpots: [],
    trainingQueue: [],
    feast: null,
    nextFeast: null,
    quests: [],
    realm: [
      {
        settlementId: 'settlement-1',
        discs: [{ ...island.at, radius: 1 }],
        held: [{ q: island.at.q - 1, r: island.at.r, length: 3 }],
      },
    ],
  };
}

// Issue #96: clicking a tile on the landing page used to found the
// settlement on whichever unclaimed start position was *nearest* the click,
// not the one actually clicked — so a click landed the longhouse on the
// same "suggested" tile almost every time. `foundStartingSettlementLive`
// must resolve the exact clicked hex (`startPositionAt`), never snap to the
// nearest one.
describe('useWorldStore founding a settlement (live mode)', () => {
  const NEAR_ISLAND = { islandId: 'island-near', at: { q: 0, r: 0 } };
  const FAR_ISLAND = { islandId: 'island-far', at: { q: 5, r: 5 } };

  function withIslands(store: Awaited<ReturnType<typeof loadStoreModule>>) {
    store.worldId = 'world-1';
    store.islands = [
      {
        id: NEAR_ISLAND.islandId,
        index: 0,
        name: 'Near',
        q: 0,
        r: 0,
        tileCount: 10,
        giants: [],
        camps: [],
        wasted: false,
      },
      {
        id: FAR_ISLAND.islandId,
        index: 1,
        name: 'Far',
        q: 5,
        r: 5,
        tileCount: 10,
        giants: [],
        camps: [],
        wasted: false,
      },
    ];
  }

  it('founds on the exact tile clicked, even when it is only an advisory alternative', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    getTradeBoard.mockReset().mockResolvedValue([]);
    getMyTradeOffers.mockReset().mockResolvedValue([]);
    getShipments.mockReset().mockResolvedValue([]);
    getPlotSuggestion.mockReset().mockResolvedValue({
      islandId: FAR_ISLAND.islandId,
      plot: NEAR_ISLAND.at,
      alternatives: [FAR_ISLAND.at],
      reserved: true,
      reservedUntil: null,
      islandSettlements: [],
    });
    foundSettlement.mockReset().mockResolvedValue(foundingAnswer(FAR_ISLAND));

    const store = await loadStoreModule(false);
    withIslands(store);

    // The player clicked the advisory alternative, not the suggestion's own
    // pinned plot — startPositionAt must resolve the exact hex clicked, not
    // snap to whichever one the backend pinned.
    await store.foundStartingSettlementLive('player-1', 'Astrid', "Astrid's realm", FAR_ISLAND.at);

    expect(foundSettlement).toHaveBeenCalledWith(
      'world-1',
      expect.objectContaining({ islandId: FAR_ISLAND.islandId, q: FAR_ISLAND.at.q, r: FAR_ISLAND.at.r }),
    );
  });

  it('re-requests the plot suggestion before founding, so a stale pin cannot be used', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    getPlotSuggestion.mockReset().mockResolvedValue({
      islandId: NEAR_ISLAND.islandId,
      plot: NEAR_ISLAND.at,
      alternatives: [],
      reserved: true,
      reservedUntil: null,
      islandSettlements: [],
    });
    foundSettlement.mockReset().mockResolvedValue(foundingAnswer(NEAR_ISLAND));

    const store = await loadStoreModule(false);
    withIslands(store);

    await store.foundStartingSettlementLive('player-1', 'Astrid', "Astrid's realm", NEAR_ISLAND.at);

    expect(getPlotSuggestion).toHaveBeenCalledWith('world-1', 'player-1');
  });

  // Seen on CI as OnboardingHappyPathTests: the first click on the guided hex after founding opened no ring, because the claims were
  // the server's from the bootstrap on and the founding answer's own were dropped until the first refetch.
  it('owns its ground from the founding answer on, without waiting for a refetch', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    getTradeBoard.mockReset().mockResolvedValue([]);
    getMyTradeOffers.mockReset().mockResolvedValue([]);
    getShipments.mockReset().mockResolvedValue([]);
    getPlotSuggestion.mockReset().mockResolvedValue({
      islandId: NEAR_ISLAND.islandId,
      plot: NEAR_ISLAND.at,
      alternatives: [],
      reserved: true,
      reservedUntil: null,
      islandSettlements: [],
    });
    foundSettlement.mockReset().mockResolvedValue(foundingAnswer(NEAR_ISLAND));

    const store = await loadStoreModule(false);
    withIslands(store);
    // The bootstrap's own claim-holders read: nobody holds anything yet, and the server decides from here on.
    store.model.applyClaimHolders([]);

    await store.foundStartingSettlementLive('player-1', 'Astrid', "Astrid's realm", NEAR_ISLAND.at);

    expect(store.model.getTile(1, 0).ownerId).toBe('settlement-1');
  });

  it('refuses to found on a hex the backend did not offer, without calling the API', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    getPlotSuggestion.mockReset().mockResolvedValue({
      islandId: NEAR_ISLAND.islandId,
      plot: NEAR_ISLAND.at,
      alternatives: [],
      reserved: true,
      reservedUntil: null,
      islandSettlements: [],
    });
    foundSettlement.mockReset();

    const store = await loadStoreModule(false);
    withIslands(store);

    await expect(
      store.foundStartingSettlementLive('player-1', 'Astrid', "Astrid's realm", { q: 9, r: 9 }),
    ).rejects.toThrow();
    expect(foundSettlement).not.toHaveBeenCalled();
  });
});

// landing-page-defects.md L6b: `foundStartingSettlementLive` used to POST
// the founding, then mirror the response into the local `WorldModel`, claim
// territory, sync the HUD and warm the trade cache, and only once ALL of
// that returned did `LandingView.foundHere` call `player.foundSettlement` —
// the write that actually matters, since it's what puts
// `bjarnoy.settlementId` into localStorage (what the router guard, and L7's
// whole recovery path, both check). A throw anywhere in that local
// reconciliation left the backend holding a settlement the browser had no
// record of: unrecoverable without clearing site data, and exactly the
// state that produces L7's permanent 409 loop on the next reload. This is a
// regression test for moving `player.foundSettlement` to fire the instant
// the POST resolves: run against the old ordering, `player.hasFoundedSettlement`
// stays false here because the simulated reconciliation failure throws
// before `LandingView.foundHere` ever gets to call it.
describe('useWorldStore founding a settlement (L6b: persist before reconciling)', () => {
  const ISLAND = { islandId: 'island-1', at: { q: 0, r: 0 } };

  it('marks the player founded with the settlement id even when reconciliation after the POST throws', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    getPlotSuggestion.mockReset().mockResolvedValue({
      islandId: ISLAND.islandId,
      plot: ISLAND.at,
      alternatives: [],
      reserved: true,
      reservedUntil: null,
      islandSettlements: [],
    });
    foundSettlement.mockReset().mockResolvedValue(foundingAnswer(ISLAND));

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.islands = [
      {
        id: ISLAND.islandId,
        index: 0,
        name: 'Island',
        q: 0,
        r: 0,
        tileCount: 10,
        giants: [],
        camps: [],
        wasted: false,
      },
    ];
    // Simulates a failure in the local reconciliation that follows a
    // successful founding POST — the backend already has the settlement at
    // this point, only the browser's own bookkeeping fails.
    vi.spyOn(store.model, 'registerSettlement').mockImplementation(() => {
      throw new Error('boom — simulated reconciliation failure');
    });

    const { AlreadyFoundedError } = await import('./world');
    let caught: unknown;
    try {
      await store.foundStartingSettlementLive('player-1', 'Astrid', "Astrid's realm", ISLAND.at);
    } catch (err) {
      caught = err;
    }

    // The failure surfaces as "your realm exists" (recover into it, same as
    // an AlreadyFounded 409), not a bare error `LandingView.foundHere` would
    // otherwise show as "that plot was just taken" — see
    // `foundStartingSettlementLive`'s own doc comment.
    expect(caught).toBeInstanceOf(AlreadyFoundedError);
    expect((caught as InstanceType<typeof AlreadyFoundedError>).settlementId).toBe('settlement-1');

    // The actual regression check: the player is marked founded with the
    // right id regardless of the reconciliation failure above — this is
    // what stops the settlement from being unrecorded on the client.
    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();
    expect(player.hasFoundedSettlement).toBe(true);
    expect(player.settlementId).toBe('settlement-1');
  });
});

// landing-page-defects.md L7: a 409 from `GET /worlds/{id}/plot-suggestion`
// used to escape `refreshPlotSuggestion` as an uncaught `ApiError`, aborting
// `LandingView.onMounted`/`refreshPreview` partway through and leaving the
// landing page with no map and no redirect, forever (every reload re-hit the
// same 409). The one existing recovery — `LandingView.foundHere`'s catch —
// called `router.push('/settlement')` straight away, which the router guard
// (`router/index.ts`) silently bounced back to `/` because
// `player.hasFoundedSettlement` was still false: the exact state a 409 like
// this leaves the player in. These cover the store-side half of the fix.
describe('useWorldStore refreshPlotSuggestion (L7: 409 recovery)', () => {
  it('returns alreadyFounded with the settlement id instead of throwing', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    const { ApiError: MockedApiError } = await import('../api/client');
    getPlotSuggestion.mockReset().mockRejectedValue(
      new MockedApiError(409, { rejection: 'AlreadyFounded', existingSettlementId: 'settlement-99' }),
    );

    const result = await store.refreshPlotSuggestion('player-1');

    expect(result).toEqual({ kind: 'alreadyFounded', settlementId: 'settlement-99' });
  });

  it('returns noPlotAvailable instead of throwing', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    const { ApiError: MockedApiError } = await import('../api/client');
    getPlotSuggestion.mockReset().mockRejectedValue(
      new MockedApiError(409, { rejection: 'NoPlotAvailable' }),
    );

    const result = await store.refreshPlotSuggestion('player-1');

    expect(result).toEqual({ kind: 'noPlotAvailable' });
  });

  it('rethrows a 500 — an unrecognised failure must stay loud, not get swallowed like the 409 used to', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    const { ApiError: MockedApiError } = await import('../api/client');
    getPlotSuggestion.mockReset().mockRejectedValue(new MockedApiError(500, { title: 'Internal Server Error' }));

    await expect(store.refreshPlotSuggestion('player-1')).rejects.toThrow();
  });

  it(
    "foundStartingSettlementLive's preflight throws AlreadyFoundedError, and applying its settlement id marks " +
      'the player founded — the exact state the router guard checks — rather than only asserting router.push ' +
      'was called, which is what let the original bug (a no-op push) through undetected',
    async () => {
      const store = await loadStoreModule(false);
      store.worldId = 'world-1';
      const { ApiError: MockedApiError } = await import('../api/client');
      getPlotSuggestion.mockReset().mockRejectedValue(
        new MockedApiError(409, { rejection: 'AlreadyFounded', existingSettlementId: 'settlement-99' }),
      );
      const { AlreadyFoundedError } = await import('./world');

      let caught: unknown;
      try {
        await store.foundStartingSettlementLive('player-1', 'Astrid', "Astrid's realm", { q: 0, r: 0 });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(AlreadyFoundedError);
      const settlementId = (caught as InstanceType<typeof AlreadyFoundedError>).settlementId;
      expect(settlementId).toBe('settlement-99');

      // Mirrors LandingView's `recoverAlreadyFounded`: mark the player
      // founded FIRST — that write (`hasFoundedSettlement`/
      // `bjarnoy.settlementId`) is what `router/index.ts`'s guard actually
      // reads before it lets `/settlement` load.
      const { usePlayerStore } = await import('./player');
      const player = usePlayerStore();
      player.foundSettlement(settlementId);

      expect(player.hasFoundedSettlement).toBe(true);
      expect(player.settlementId).toBe('settlement-99');
    },
  );
});

// Issue #98: the header's storage cap must reflect the backend's real
// per-resource capacity (`ResourcesResponse.Capacity`, the same cap
// `ResourcePool.Adjust` enforces server-side) instead of a synthetic
// longhouse-level-derived guess — otherwise a fully-clamped admin grant
// (e.g. 3000 clamped to a 750 cap) makes the header read "750 / 3,000" and
// look like most of the grant vanished.
// Regression for the landing-page bug: the "empty plot" preview used to show
// other players' already-existing buildings because refreshWorldSettlements
// painted every settlement world-wide with no island scoping. Rivals should
// only ever be painted (buildings + owner border) when they're on the same
// island as what's actually on screen — the world map is the one legitimate
// exception (worldMapActive).
describe('useWorldStore refreshWorldSettlements (island-scoped painting)', () => {
  it('paints only same-island rivals once a plot suggestion pins the current island', async () => {
    listSettlements.mockReset().mockResolvedValue([
      { id: 'rival-near', name: 'Near realm', ownerName: 'Astrid', q: 0, r: 0, labelQ: 0, labelR: 0, longhouseLevel: 1, islandId: 'island-near' },
      { id: 'rival-far', name: 'Far realm', ownerName: 'Bjorn', q: 40, r: 40, labelQ: 40, labelR: 40, longhouseLevel: 1, islandId: 'island-far' },
    ]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.plotSuggestion = {
      islandId: 'island-near',
      plot: { q: 0, r: 0 },
      alternatives: [],
      reserved: true,
      reservedUntil: null,
    };

    await store.refreshWorldSettlements();

    expect(store.model.getTile(0, 0)).toMatchObject({ buildingType: 'longhouse', ownerId: 'rival-near' });
    expect(store.model.getTile(40, 40).buildingType).toBeUndefined();
  });

  it('paints every rival once the world map is active', async () => {
    listSettlements.mockReset().mockResolvedValue([
      { id: 'rival-near', name: 'Near realm', ownerName: 'Astrid', q: 0, r: 0, labelQ: 0, labelR: 0, longhouseLevel: 1, islandId: 'island-near' },
      { id: 'rival-far', name: 'Far realm', ownerName: 'Bjorn', q: 40, r: 40, labelQ: 40, labelR: 40, longhouseLevel: 1, islandId: 'island-far' },
    ]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.setWorldMapActive(true);

    await store.refreshWorldSettlements();

    expect(store.model.getTile(0, 0)).toMatchObject({ buildingType: 'longhouse', ownerId: 'rival-near' });
    expect(store.model.getTile(40, 40)).toMatchObject({ buildingType: 'longhouse', ownerId: 'rival-far' });
  });
});

describe('useWorldStore refreshWorldSettlements (rival buildings)', () => {
  const wall = (q: number, r: number, ownerUserId: string | null = 'user-rival', type = 'palisade') => ({
    q, r, type, level: 2, settlementId: 'rival-near', ownerUserId,
  });

  it('hands the fetched rival buildings to the model on every refresh, replacing the previous set', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    listRivalBuildings.mockReset().mockResolvedValueOnce([wall(3, 1), wall(4, 1)]).mockResolvedValueOnce([wall(4, 1)]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';

    await store.refreshWorldSettlements();
    expect(store.model.getTile(3, 1).buildingType).toBe('palisade');
    expect(store.model.rivalBuildingOwner(4, 1)).toBe('user-rival');
    expect(listRivalBuildings).toHaveBeenCalledWith('world-1', undefined, []);

    await store.refreshWorldSettlements();
    expect(store.model.getTile(3, 1).buildingType).toBeUndefined();
    expect(store.model.getTile(4, 1).buildingType).toBe('palisade');
  });

  it('hands the fetched claim holders to the model on every refresh and drops a settlement the next answer no longer names', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    listRivalBuildings.mockReset().mockResolvedValue([]);
    getClaimHolders.mockReset()
      .mockResolvedValueOnce({ holders: [{ settlementId: 'rival-near', realmId: 'rival-near', runs: [{ q: 3, r: 1, length: 2 }] }] })
      .mockResolvedValueOnce({ holders: [] });

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'me';

    await store.refreshWorldSettlements();
    expect(getClaimHolders).toHaveBeenCalledWith('world-1', 'me', store.subscribedIslands());
    expect(store.model.holderOf(3, 1)).toBe('rival-near');
    expect(store.model.holderOf(4, 1)).toBe('rival-near');
    expect(store.model.holderOf(5, 1)).toBeUndefined();

    await store.refreshWorldSettlements();
    expect(store.model.holderOf(3, 1)).toBeUndefined();
  });

  // Regression: another own settlement drew no buildings until the player had opened it.
  it('draws the buildings of an own settlement that was never opened', async () => {
    listSettlements.mockReset().mockResolvedValue([
      { id: 'own-2', name: 'Second', ownerName: 'Me', q: 0, r: 0, labelQ: 0, labelR: 0, longhouseLevel: 1, islandId: 'island-near', mine: true },
    ]);
    listRivalBuildings.mockReset().mockResolvedValue([]);
    listOwnBuildings.mockReset().mockResolvedValueOnce([
      { q: 3, r: 1, type: 'farm', level: 2, settlementId: 'own-2', ownerUserId: null },
    ]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'me';
    await store.refreshWorldSettlements();

    expect(listOwnBuildings).toHaveBeenCalledWith('world-1', 'me');
    expect(store.model.getTile(3, 1)).toMatchObject({ buildingType: 'farm', buildingLevel: 2, ownerId: 'own-2' });
  });

  // The build queues of the player's other realms: the map draws their construction dials like the open settlement's.
  it('keeps the build queues of the other own realms and draws a dial for each running build, not for the open realm', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    listRivalBuildings.mockReset().mockResolvedValue([]);
    listOwnBuildings.mockReset().mockResolvedValue([]);
    const order = (q: number, r: number, completesInSeconds: number) => ({
      id: `o-${q}-${r}`, q, r, building: 'farm', targetLevel: 2, state: 'building', slotCost: 1,
      completesAtGameTime: null, completesInSeconds, totalSeconds: 100, kind: 'build',
    });
    listOwnBuildOrders.mockReset().mockResolvedValueOnce([
      { settlementId: 'own-1', queue: [order(1, 1, 40)] },
      { settlementId: 'own-2', queue: [order(7, 7, 60)] },
    ]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'own-1';
    const before = Date.now();
    await store.refreshWorldSettlements();

    const dials = store.constructionDials;
    expect(dials.map((d) => d.coord)).toEqual([{ q: 7, r: 7 }]);
    expect(dials[0].state).toBe('building');
    expect(dials[0].endMs! - dials[0].startMs!).toBe(100_000);
    expect(dials[0].endMs!).toBeGreaterThanOrEqual(before + 60_000);
  });

  it('draws a rival\'s non-wall buildings too, next to its longhouse', async () => {
    listSettlements.mockReset().mockResolvedValue([
      { id: 'rival-near', name: 'Near realm', ownerName: 'Astrid', q: 0, r: 0, labelQ: 0, labelR: 0, longhouseLevel: 1, islandId: 'island-near' },
    ]);
    listRivalBuildings.mockReset().mockResolvedValue([wall(3, 1, 'user-rival', 'tower'), wall(4, 1, 'user-rival', 'farm')]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.setWorldMapActive(true);
    await store.refreshWorldSettlements();

    expect(store.model.getTile(3, 1)).toMatchObject({ buildingType: 'tower', ownerId: 'rival-near' });
    expect(store.model.getTile(4, 1)).toMatchObject({ buildingType: 'farm', ownerId: 'rival-near' });
  });

  // A rival whose centre is unexplored but one of whose buildings is explored is listed by the server with its label on that
  // building's hex: the client registers it and labels it there, while the centre stays hidden by the fog.
  it('registers a rival seen through one building and anchors its label on that hex', async () => {
    listSettlements.mockReset().mockResolvedValue([
      { id: 'rival-near', name: 'Near realm', ownerName: 'Astrid', q: 30, r: 0, labelQ: 24, labelR: 0, longhouseLevel: 5, islandId: 'island-near', mine: false, relation: 'rival', realmId: 'rival-near' },
    ]);
    listRivalBuildings.mockReset().mockResolvedValue([wall(24, 0, 'user-rival', 'tower')]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.setWorldMapActive(true);
    store.model.setFogCoverage({ isExplored: (q: number, r: number) => q === 24 && r === 0 } as never);
    await store.refreshWorldSettlements();

    const rival = store.model.getSettlement('rival-near')!;
    expect(rival).toBeDefined();
    expect(store.model.labelHexOf(rival)).toEqual({ q: 24, r: 0 });
    expect(store.model.isExplored(24, 0)).toBe(true);
    expect(store.model.isExplored(30, 0)).toBe(false);
    expect(store.model.getTile(24, 0).buildingType).toBe('tower');
  });

  // Regression: startHudSync runs this poll next to refreshLiveSettlement; its
  // re-claim of the island used to reset the own longhouse tile to level 1, so
  // after onboarding the hall flipped between level-1 art and its real level.
  it('leaves the own longhouse at the level the settlement poll reported', async () => {
    getSettlement.mockReset().mockResolvedValue({
      id: 'settlement-1',
      realmId: 'settlement-1',
      linkedMemberIds: ['settlement-1'],
      world: RUNNING_WORLD,
      longhouseLevel: 15,
      resources: {
        stock: { wood: 0, stone: 0, food: 0, iron: 0 },
        ratePerHour: { wood: 0, stone: 0, food: 0, iron: 0 },
        capacity: { wood: 750, stone: 750, food: 900, iron: 375 },
        reserved: { wood: 0, stone: 0, food: 0, iron: 0 },
      },
      buildings: [{ q: 0, r: 0, type: 'longhouse', level: 15 }],
      queue: [],
      garrison: [],
      trainingQueue: [],
    });
    listSettlements.mockReset().mockResolvedValue([
      { id: 'rival-near', name: 'Near realm', ownerName: 'Astrid', q: 6, r: 0, labelQ: 6, labelR: 0, longhouseLevel: 7, islandId: 'island-home' },
    ]);
    listRivalBuildings.mockReset().mockResolvedValue([]);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.model.registerSettlement({
      id: 'settlement-1',
      ownerId: 'player-1',
      ownerName: 'Ulf',
      name: "Ulf's realm",
      q: 0,
      r: 0,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: Date.now(),
      islandId: 'island-home',
    });
    store.model.claimTerritory('settlement-1');
    store.selectedSettlementId = 'settlement-1';

    await store.refreshLiveSettlement();
    expect(store.model.getTile(0, 0).buildingLevel).toBe(15);

    await store.refreshWorldSettlements();
    expect(store.model.getTile(0, 0).buildingLevel).toBe(15);
    expect(store.model.getTile(6, 0).buildingLevel).toBe(7);
  });

  it('keeps the settlements refresh and the last wall set when the walls read fails', async () => {
    listSettlements.mockReset().mockResolvedValue([
      { id: 'rival-near', name: 'Near realm', ownerName: 'Astrid', q: 0, r: 0, labelQ: 0, labelR: 0, longhouseLevel: 1, islandId: 'island-near' },
    ]);
    listRivalBuildings.mockReset().mockResolvedValueOnce([wall(3, 1)]).mockRejectedValueOnce(new Error('boom'));

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    await store.refreshWorldSettlements();
    await store.refreshWorldSettlements();

    expect(store.model.getSettlement('rival-near')).toBeDefined();
    expect(store.model.getTile(3, 1).buildingType).toBe('palisade');
  });
});

// Backend fix: GET .../settlements became fog-gated, so an anonymous
// landing-page visitor (no realm of their own yet) legitimately gets nothing
// back from it any more — `PlotSuggestionResponse.islandSettlements` is what
// now carries their would-be neighbours instead, and `refreshPlotSuggestion`
// must register those into the model the same way `refreshWorldSettlements`
// registers its own summaries (shared `registerSettlementSummaries` helper).
describe('useWorldStore refreshPlotSuggestion (islandSettlements)', () => {
  it('registers and paints the suggested islands own settlements even with no world-wide list', async () => {
    // The fog-gated world list: an anonymous visitor with no realm yet sees
    // nothing from it at all.
    listSettlements.mockReset().mockResolvedValue([]);
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    // A claim covers land and its coastal ring only: the resident stands on the nearest land, not at the origin's open sea.
    const land = store.model.findLandfall({ q: 0, r: 0 })!;
    getPlotSuggestion.mockReset().mockResolvedValue({
      islandId: 'island-near',
      plot: { q: 0, r: 0 },
      alternatives: [],
      reserved: true,
      reservedUntil: null,
      islandSettlements: [
        { id: 'resident-1', name: 'Resident', ownerName: 'Astrid', q: land.q, r: land.r, longhouseLevel: 1, islandId: 'island-near' },
      ],
    });

    const outcome = await store.refreshPlotSuggestion('player-1');

    expect(outcome).toEqual({ kind: 'ok', changed: true });
    expect(store.model.getSettlement('resident-1')).toBeTruthy();
    // Painted immediately (not just registered) — refreshWorldSettlements
    // would otherwise have been the only thing painting this island, and it
    // has nothing to paint from any more for an anonymous visitor.
    expect(store.model.countBuildings('resident-1')).toBe(1);
  });
});

describe('useWorldStore refreshPlotSuggestion (camps)', () => {
  const suggestion = (islandId: string) => ({
    islandId,
    plot: { q: 0, r: 0 },
    alternatives: [],
    reserved: true,
    reservedUntil: null,
    islandSettlements: [],
  });

  it('reads the camps again when the suggested island changes, and not when it stays', async () => {
    listSettlements.mockReset().mockResolvedValue([]);
    getWorldCamps.mockReset().mockResolvedValue([]);
    getPlotSuggestion.mockReset().mockResolvedValue(suggestion('island-a'));
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';

    await store.refreshPlotSuggestion('player-1');
    expect(getWorldCamps).toHaveBeenCalledTimes(1);
    // The read is scoped to the subscribed islands, which include the pinned suggestion's island.
    expect(getWorldCamps.mock.calls[0]![3]).toContain('island-a');

    await store.refreshPlotSuggestion('player-1');
    expect(getWorldCamps).toHaveBeenCalledTimes(1);

    getPlotSuggestion.mockResolvedValue(suggestion('island-b'));
    await store.refreshPlotSuggestion('player-1');
    expect(getWorldCamps).toHaveBeenCalledTimes(2);
  });
});

describe('useWorldStore refreshLiveSettlement (storage capacity)', () => {
  it('uses the backend capacity for hud.storageCap, not the synthetic longhouse-level guess', async () => {
    getSettlement.mockReset().mockResolvedValue({
      id: 'settlement-1',
      realmId: 'settlement-1',
      linkedMemberIds: ['settlement-1'],
      world: RUNNING_WORLD,
      longhouseLevel: 1,
      resources: {
        stock: { wood: 750, stone: 0, food: 0, iron: 0 },
        ratePerHour: { wood: 0, stone: 0, food: 0, iron: 0 },
        capacity: { wood: 750, stone: 750, food: 900, iron: 375 },
      },
      buildings: [],
      queue: [],
      garrison: [],
      trainingQueue: [],
    });

    const store = await loadStoreModule(false);
    store.model.registerSettlement({
      id: 'settlement-1',
      ownerId: 'player-1',
      ownerName: 'Astrid',
      name: "Astrid's realm",
      q: 0,
      r: 0,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: Date.now(),
    });
    store.selectedSettlementId = 'settlement-1';

    await store.refreshLiveSettlement();

    expect(store.hud.storageCap).toEqual({ wood: 750, stone: 750, food: 900, iron: 375 });
    expect(store.hud.resources.wood).toBe(750);
  });

  // Regression: SettlementEndpoints.Get 404s exactly when no settlement
  // exists by that id (see SettlementEndpoints.SettlementNotFoundProblem).
  // refreshLiveSettlement had no try/catch at all, and startHudSync's poll
  // loop calls it unawaited (`void this.refreshLiveSettlement()`), so this
  // became an uncaught promise rejection every poll tick forever, once a
  // settlement's world got reseeded out from under it. It must instead
  // deselect the dead id and drop back to "not founded yet" rather than
  // throwing.
  it('deselects the settlement and resets onboarding when the backend reports settlement_not_found', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');
    getSettlement.mockReset().mockRejectedValue(
      new MockedApiError(404, { error: 'settlement_not_found' }),
    );
    store.worldId = 'world-1';
    store.selectedSettlementId = 'dead-settlement';

    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();
    player.foundSettlement('dead-settlement', 'world-1');

    await expect(store.refreshLiveSettlement()).resolves.toBeUndefined();

    expect(store.selectedSettlementId).toBeNull();
    expect(player.settlementId).toBeNull();
    expect(player.hasFoundedSettlement).toBe(false);
  });

  // A settlement ends when its Longhouse is destroyed; a player who owns another one must land in it, not in onboarding.
  it('switches to another settlement of the player when the open one is gone', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');
    const { useAuthStore } = await import('./auth');
    useAuthStore().user = { id: 'u1', userName: 'ragnar', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null } as never;
    getSettlement.mockReset().mockRejectedValue(new MockedApiError(404, { error: 'settlement_not_found' }));
    listMySettlements.mockReset().mockResolvedValue([
      { id: 'dead-settlement', realmId: 'dead-settlement', name: 'Gone', mine: true },
      { id: 'other-settlement', realmId: 'other-settlement', name: 'Vik', mine: true },
    ]);
    store.worldId = 'world-1';
    store.selectedSettlementId = 'dead-settlement';
    const switchTo = vi.spyOn(store, 'switchToSettlement').mockResolvedValue();

    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();
    player.foundSettlement('dead-settlement', 'world-1');

    await store.refreshLiveSettlement();

    expect(switchTo).toHaveBeenCalledWith('other-settlement');
    expect(player.hasFoundedSettlement).toBe(true);
  });

  it('still throws on an ordinary (non-settlement_not_found) failure, for the caller to handle', async () => {
    getSettlement.mockReset().mockRejectedValue(new Error('network error'));

    const store = await loadStoreModule(false);
    store.selectedSettlementId = 'settlement-1';

    await expect(store.refreshLiveSettlement()).rejects.toThrow('network error');
  });
});

describe('useWorldStore newestWorld', () => {
  // GET /worlds now answers with the minimal WorldSummaryResponse (no seed/
  // generation), so newestWorld must pick a world from that list and then
  // fetch its full config through getWorld before handing it back.
  it('picks the last summary in the servers list order, then fetches its full config', async () => {
    const store = await loadStoreModule(false);

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-older',
        name: 'Older Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
      {
        id: 'world-newest',
        name: 'Newest Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 1,
        maxPlayers: 100,
        freeSlots: 99,
        startsAt: null,
      },
    ]);
    const fullWorld = {
      id: 'world-newest',
      name: 'Newest Sea',
      seed: 7,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-02T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    };
    getWorld.mockReset().mockResolvedValue(fullWorld);

    const result = await store.newestWorld();

    expect(getWorld).toHaveBeenCalledWith('world-newest');
    expect(result).toEqual(fullWorld);
  });

  it('returns null without calling getWorld when no worlds exist yet', async () => {
    const store = await loadStoreModule(false);
    listWorlds.mockReset().mockResolvedValue([]);
    getWorld.mockReset();

    const result = await store.newestWorld();

    expect(result).toBeNull();
    expect(getWorld).not.toHaveBeenCalled();
  });
});

describe('useWorldStore bootstrapLiveWorld', () => {
  // Regression: the world `getWorld`/`newestWorld` just resolved can still be
  // gone by the time the very next call (`getIslands`) lands — observed live
  // on a preview deployment whose world kept getting reseeded out from under
  // it. That call had no try/catch at all, so it surfaced as an uncaught
  // rejection straight out of bootstrapLiveWorld instead of the same
  // world_not_found recovery fetchFogMask/refreshLiveSettlement already get.
  it('falls back to NoWorldYet instead of throwing when the world disappears before its islands load', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockRejectedValue(new MockedApiError(404, { error: 'world_not_found' }));

    await expect(store.bootstrapLiveWorld()).resolves.toBeUndefined();

    expect(store.worldId).toBeNull();
    expect(store.liveReady).toBe(false);
    expect(store.worldJoinable).toBe(false);
    expect(store.worldJoinableReason).toBe('NoWorldYet');
  });

  it('falls back to NoWorldYet when the world disappears before its terrain chunks load', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockRejectedValue(new MockedApiError(404, { error: 'world_not_found' }));

    await expect(store.bootstrapLiveWorld()).resolves.toBeUndefined();

    expect(store.worldId).toBeNull();
    expect(store.liveReady).toBe(false);
    expect(store.worldJoinableReason).toBe('NoWorldYet');
  });

  it('hands the river and bog tiles of the terrain chunks to the model once, matched to their island by id', async () => {
    const store = await loadStoreModule(false);

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([
      { id: 'island-a', index: 0, name: 'A', q: 0, r: 0, tileCount: 5, giants: [], camps: [], wasted: false },
      { id: 'island-w', index: 1, name: 'W', q: 9, r: 9, tileCount: 5, giants: [], camps: [], wasted: true },
    ]);
    getTerrainChunks.mockReset().mockResolvedValue([
      {
        id: 'island-w',
        riverTiles: [{ q: 9, r: 9, shape: 'straight', inDirections: ['N'], outDirection: 'S', width: 'stream' }],
        bogTiles: [],
      },
      {
        id: 'island-a',
        riverTiles: [{ q: 1, r: 2, shape: 'bend', inDirections: ['N'], outDirection: 'SE' }],
        bogTiles: [{ q: 3, r: 4, kind: 'bog', inDirections: [], outDirection: null, waterEdges: [] }],
      },
    ]);

    await store.bootstrapLiveWorld();

    expect(getTerrainChunks).toHaveBeenCalledWith('world-1');
    const model = store.model!;
    expect(model.getRiverTile(1, 2)).toMatchObject({ shape: 'bend', width: 'river', wasted: false });
    expect(model.getRiverTile(9, 9)).toMatchObject({ shape: 'straight', width: 'stream', wasted: true });
    expect(model.getBogTile(3, 4)).toMatchObject({ kind: 'bog' });
  });

  // A direct load of a modal route (`/reports/:id`) bootstraps from the modal's view and from the map behind it at once. Two
  // parallel runs would each build their own WorldModel, the later one replacing the model the other restored into.
  it('runs once for callers that arrive while a bootstrap is in flight', async () => {
    const store = await loadStoreModule(false);

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);
    listSettlements.mockReset().mockResolvedValue([]);
    getWorldCamps.mockReset().mockResolvedValue([]);
    listRivalBuildings.mockReset().mockResolvedValue([]);
    listOwnBuildings.mockReset().mockResolvedValue([]);
    listOwnBuildOrders.mockReset().mockResolvedValue([]);

    const first = store.bootstrapLiveWorld();
    const second = store.bootstrapLiveWorld();
    await Promise.all([first, second]);

    expect(listWorlds).toHaveBeenCalledTimes(1);
    expect(getWorld).toHaveBeenCalledTimes(1);
    expect(getIslands).toHaveBeenCalledTimes(1);
    expect(store.worldId).toBe('world-1');
    expect(store.liveReady).toBe(true);

    // Done, a later call is the usual no-op.
    await store.bootstrapLiveWorld();
    expect(getWorld).toHaveBeenCalledTimes(1);
  });

  it('still throws on an ordinary (non-world_not_found) getIslands failure', async () => {
    const store = await loadStoreModule(false);

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockRejectedValue(new Error('network error'));

    await expect(store.bootstrapLiveWorld()).rejects.toThrow('network error');
  });

  describe('a world reseeded between the chunk manifest and a chunk', () => {
    const arrangeWorld = () => {
      listWorlds.mockReset().mockResolvedValue([
        {
          id: 'world-1',
          name: 'Kettil Sea',
          status: 'Running',
          joinable: true,
          joinableReason: 'None',
          playerCount: 0,
          maxPlayers: 100,
          freeSlots: 100,
          startsAt: null,
        },
      ]);
      getWorld.mockReset().mockResolvedValue({
        id: 'world-1',
        name: 'Kettil Sea',
        seed: 1,
        radius: 30,
        maxPlayers: 100,
        status: 'Running',
        islandCount: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        joinable: true,
        joinableReason: 'None',
        startsAt: null,
        endbossTriggered: false,
        frozenIslesEnabled: false,
        assetPack: 'default',
        assetPackFrom: null,
        assetPackUntil: null,
        speedFactor: 1,
        generation: generationResponse(),
        movement: { land: {}, sea: {}, riverCrossingCost: 8 },
      });
    };

    it('reads the islands and the terrain again once, and uses the second answer', async () => {
      const store = await loadStoreModule(false);
      const { ApiError: MockedApiError } = await import('../api/client');
      arrangeWorld();
      getIslands
        .mockReset()
        .mockResolvedValueOnce([{ id: 'old', index: 0, name: 'Old', q: 0, r: 0, tileCount: 5, giants: [], camps: [], wasted: false }])
        .mockResolvedValueOnce([{ id: 'new', index: 0, name: 'New', q: 1, r: 1, tileCount: 5, giants: [], camps: [], wasted: false }]);
      getTerrainChunks
        .mockReset()
        .mockRejectedValueOnce(new MockedApiError(404, { error: 'terrain_chunk_not_found' }))
        .mockResolvedValueOnce([{ id: 'new', riverTiles: [], bogTiles: [{ q: 3, r: 4, kind: 'bog', inDirections: [], outDirection: null, waterEdges: [] }] }]);

      await store.bootstrapLiveWorld();

      expect(getIslands).toHaveBeenCalledTimes(2);
      expect(getTerrainChunks).toHaveBeenCalledTimes(2);
      expect(store.islands.map((i) => i.id)).toEqual(['new']);
      expect(store.model!.getBogTile(3, 4)).toMatchObject({ kind: 'bog' });
    });

    it('throws when the second read misses a chunk too', async () => {
      const store = await loadStoreModule(false);
      const { ApiError: MockedApiError } = await import('../api/client');
      arrangeWorld();
      getIslands.mockReset().mockResolvedValue([]);
      getTerrainChunks.mockReset().mockRejectedValue(new MockedApiError(404, { error: 'terrain_chunk_not_found' }));

      await expect(store.bootstrapLiveWorld()).rejects.toMatchObject({ status: 404 });

      expect(getTerrainChunks).toHaveBeenCalledTimes(2);
    });
  });

  it('propagates frozenIslesEnabled onto the world model', async () => {
    const store = await loadStoreModule(false);

    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: true,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);

    await store.bootstrapLiveWorld();

    expect(store.model?.isFrozenEnabled()).toBe(true);
  });

  it('lays every island’s inland lakes over the terrain', async () => {
    const store = await loadStoreModule(false);
    listWorlds.mockReset().mockResolvedValue([
      { id: 'world-1', name: 'Kettil Sea', status: 'Running', joinable: true, joinableReason: 'None', playerCount: 0, maxPlayers: 100, freeSlots: 100, startsAt: null },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([
      {
        id: 'island-1',
        index: 0,
        name: 'Near',
        q: 0,
        r: 0,
        tileCount: 10,
        startPositions: [],
        giants: [],
        camps: [],
        wasted: false,
      },
    ]);
    // The lakes ride with the terrain chunks, matched to the island by id, like the bog tiles.
    getTerrainChunks.mockReset().mockResolvedValue([
      { id: 'island-1', riverTiles: [], bogTiles: [], inlandLakeTiles: [{ q: 700, r: 700 }] },
    ]);

    await store.bootstrapLiveWorld();

    expect(store.model?.terrainOf(700, 700)).toBe('inlandlake');
    expect(store.model?.terrainOf(701, 700)).toBe('sea');
  });

  // Regression: see 'refreshCampStates' - /islands hides the camps of unseen islands from a caller it cannot identify.
  it('asks for the islands as the local player, so an account-less player gets the camps of the islands they have seen', async () => {
    const store = await loadStoreModule(false);
    // The landing page bootstraps before any realm is known: no `ownerId` yet, the browser's player id stands in.
    const { usePlayerStore } = await import('./player');
    expect(store.ownerId).toBeNull();
    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-1',
        name: 'Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-1',
      name: 'Kettil Sea',
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);

    await store.bootstrapLiveWorld();

    expect(getIslands).toHaveBeenCalledWith('world-1', usePlayerStore().id);
  });

  // Regression: a visitor's browser remembered a world that is no longer listed (hidden by an admin). `getWorld`
  // still answered for it, so the landing page bootstrapped into it, got NoPlotAvailable and showed "Not open yet"
  // while the newest world was open.
  function worldResponse(id: string) {
    return {
      id,
      name: id,
      seed: 1,
      radius: 30,
      maxPlayers: 100,
      status: 'active',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'none',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    };
  }
  const listedNewest = {
    id: 'world-new',
    name: 'world-new',
    status: 'active',
    joinable: true,
    joinableReason: 'none',
    playerCount: 0,
    maxPlayers: 100,
    freeSlots: 100,
    startsAt: null,
  };

  it('moves a visitor without a settlement off a remembered world that is no longer listed', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'world-old';
    listWorlds.mockReset().mockResolvedValue([listedNewest]);
    getWorld.mockReset().mockImplementation(async (id: string) => worldResponse(id));
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);

    await store.bootstrapLiveWorld();

    expect(store.worldId).toBe('world-new');
  });

  it('keeps a remembered world that is still listed, even when a newer one exists', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'world-old';
    listWorlds.mockReset().mockResolvedValue([{ ...listedNewest, id: 'world-old', name: 'world-old' }, listedNewest]);
    getWorld.mockReset().mockImplementation(async (id: string) => worldResponse(id));
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);

    await store.bootstrapLiveWorld();

    expect(store.worldId).toBe('world-old');
  });

  it('lists the worlds once when it moves off an unlisted remembered world', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'world-old';
    listWorlds.mockReset().mockResolvedValue([listedNewest]);
    getWorld.mockReset().mockImplementation(async (id: string) => worldResponse(id));
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);

    await store.bootstrapLiveWorld();

    expect(listWorlds).toHaveBeenCalledTimes(1);
  });

  it('keeps a remembered unlisted world for a player who has a settlement there', async () => {
    const store = await loadStoreModule(false);
    const { usePlayerStore } = await import('./player');
    usePlayerStore().foundSettlement('settlement-1');
    store.worldId = 'world-old';
    listWorlds.mockReset().mockResolvedValue([listedNewest]);
    getWorld.mockReset().mockImplementation(async (id: string) => worldResponse(id));
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);

    await store.bootstrapLiveWorld();

    expect(store.worldId).toBe('world-old');
  });
});

describe('useWorldStore restoreLiveSettlement', () => {
  // Regression: observed live on a preview deployment — a page reload with a
  // stale persisted settlement id (stores/player.ts's bjarnoy.settlementId,
  // for a world/settlement that no longer exists) crashed MapView/
  // LandingView's mount, because this call had no try/catch
  // at all, unlike refreshLiveSettlement right above.
  it('deselects the settlement and resets onboarding when the backend reports settlement_not_found', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');
    store.liveReady = true;
    getSettlement.mockReset().mockRejectedValue(
      new MockedApiError(404, { error: 'settlement_not_found' }),
    );
    store.worldId = 'world-1';

    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();
    player.foundSettlement('dead-settlement', 'world-1');

    await expect(
      store.restoreLiveSettlement(player.id, 'dead-settlement'),
    ).resolves.toBeUndefined();

    expect(store.selectedSettlementId).toBeNull();
    expect(player.settlementId).toBeNull();
    expect(player.hasFoundedSettlement).toBe(false);
  });

  it('still throws on an ordinary (non-settlement_not_found) failure', async () => {
    const store = await loadStoreModule(false);
    store.liveReady = true;
    getSettlement.mockReset().mockRejectedValue(new Error('network error'));

    await expect(
      store.restoreLiveSettlement('player-1', 'settlement-1'),
    ).rejects.toThrow('network error');
  });
});

/** A fog-chunks response for `range`, every chunk empty unless overridden by `chunks`. */
function fogChunksResponse(
  range: { cuMin: number; cuMax: number; cvMin: number; cvMax: number },
  etag: string,
  chunks: Record<string, { version: string; png: string | null }> = {},
) {
  const list = [];
  for (let cv = range.cvMin; cv <= range.cvMax; cv++) {
    for (let cu = range.cuMin; cu <= range.cuMax; cu++) {
      list.push({ cu, cv, ...(chunks[`${cu},${cv}`] ?? { version: '0', png: null }) });
    }
  }
  return { notModified: false, etag, data: { chunkSize: 64, ...range, chunks: list } };
}

/** What the default window (no viewport, no settlement) is: the origin's chunk plus a one-chunk margin. */
const ORIGIN_WINDOW = { cuMin: -1, cuMax: 1, cvMin: -1, cvMax: 1 };

function resetFogMocks() {
  getFogChunks.mockReset();
  decodeChunkPng.mockReset().mockImplementation(async () => new Uint8ClampedArray(64 * 64 * 4));
  pixelsToBitmap
    .mockReset()
    .mockImplementation(async (_pixels: unknown, width: number, height: number) => ({ width, height, close: vi.fn() }));
}

describe('useWorldStore fetchFogOverview', () => {
  const OVERVIEW = { factor: 8, minU: -64, minV: -128, width: 4, height: 6, version: 'v1', png: 'PNG-O' };

  function resetOverviewMocks() {
    resetFogMocks();
    getFogOverview.mockReset();
    decodeMaskPng.mockReset().mockImplementation(async (_png: unknown, w: number, h: number) => new Uint8ClampedArray(w * h * 4));
  }

  it('is a no-op in demo mode', async () => {
    resetOverviewMocks();
    const store = await loadStoreModule(true);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogOverview();

    expect(getFogOverview).not.toHaveBeenCalled();
    expect(store.fogOverviewBitmap).toBeNull();
  });

  it('is a no-op before a world/owner is known', async () => {
    resetOverviewMocks();
    const store = await loadStoreModule(false);

    await store.fetchFogOverview();

    expect(getFogOverview).not.toHaveBeenCalled();
  });

  it('stores the decoded overview and its bounds in detailed-texel units', async () => {
    resetOverviewMocks();
    getFogOverview.mockResolvedValueOnce({ notModified: false, etag: '"o1"', data: OVERVIEW });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogOverview();

    expect(getFogOverview).toHaveBeenCalledWith('world-1', 'player-1', null);
    expect(decodeMaskPng).toHaveBeenCalledWith('PNG-O', 4, 6);
    expect(pixelsToBitmap).toHaveBeenCalledWith(expect.any(Uint8ClampedArray), 4, 6);
    expect(store.fogOverviewBitmap).not.toBeNull();
    expect(store.fogOverviewBounds).toEqual({ minU: -64, minV: -128, maxU: -32, maxV: -80, width: 32, height: 48 });
  });

  it('fetches once more when an event lands while a fetch is in flight', async () => {
    resetOverviewMocks();
    let resolveFirst!: (v: unknown) => void;
    getFogOverview
      .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ notModified: true });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    const first = store.fetchFogOverview();
    const during = store.fetchFogOverview(); // the event: the first fetch may have read before it
    expect(getFogOverview).toHaveBeenCalledTimes(1);

    resolveFirst({ notModified: false, etag: '"o1"', data: OVERVIEW });
    await Promise.all([first, during]);

    expect(getFogOverview).toHaveBeenCalledTimes(2);
    expect(getFogOverview).toHaveBeenLastCalledWith('world-1', 'player-1', '"o1"');
    // Not a latch: a single call afterwards is a single fetch.
    getFogOverview.mockResolvedValueOnce({ notModified: true });
    await store.fetchFogOverview();
    expect(getFogOverview).toHaveBeenCalledTimes(3);
  });

  it('keeps the held overview on a 304 and sends the ETag it got', async () => {
    resetOverviewMocks();
    getFogOverview
      .mockResolvedValueOnce({ notModified: false, etag: '"o1"', data: OVERVIEW })
      .mockResolvedValueOnce({ notModified: true });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogOverview();
    const held = store.fogOverviewBitmap;
    await store.fetchFogOverview();

    expect(getFogOverview).toHaveBeenLastCalledWith('world-1', 'player-1', '"o1"');
    expect(store.fogOverviewBitmap).toBe(held);
    expect(pixelsToBitmap).toHaveBeenCalledTimes(1);
  });

  it('closes the replaced bitmap and keeps the old one when a refetch fails', async () => {
    resetOverviewMocks();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getFogOverview
      .mockResolvedValueOnce({ notModified: false, etag: '"o1"', data: OVERVIEW })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ notModified: false, etag: '"o2"', data: { ...OVERVIEW, version: 'v2' } });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogOverview();
    const first = store.fogOverviewBitmap!;
    await store.fetchFogOverview();
    expect(store.fogOverviewBitmap).toBe(first);
    expect(first.close).not.toHaveBeenCalled();

    await store.fetchFogOverview();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(store.fogOverviewBitmap).not.toBe(first);
    warn.mockRestore();
  });

  it('rebuilds the fog coverage when the overview arrives, without touching the window mask', async () => {
    resetOverviewMocks();
    getFogChunks.mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
    // One overview block (u 300..308, v 0..8) fully explored; the rest unknown.
    const far = { ...OVERVIEW, minU: 300, minV: 0, width: 4, height: 6 };
    decodeMaskPng.mockImplementation(async (_png: unknown, w: number, h: number) => {
      const pixels = new Uint8ClampedArray(w * h * 4).fill(255);
      pixels[0] = 0;
      return pixels;
    });
    getFogOverview.mockResolvedValueOnce({ notModified: false, etag: '"o1"', data: far });
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();
    const windowBitmap = store.fogMaskBitmap;
    const before = store.fogCoverage!;
    // Hex (300, -150) has texel (300, 0): past the window, inside the overview's first block.
    expect(before.isExplored(300, -150)).toBe(false);

    await store.fetchFogOverview();

    expect(store.fogCoverage).not.toBe(before);
    expect(store.fogCoverage!.isExplored(300, -150)).toBe(true);
    expect(store.fogCoverage!.isOpaque(300, -150)).toBe(false);
    expect(store.fogCoverage!.signature).not.toBe(before.signature);
    // The window texture itself is untouched: same bitmap, not re-stitched.
    expect(store.fogMaskBitmap).toBe(windowBitmap);
  });

  it('builds the coverage with the held overview when the window arrives after it', async () => {
    resetOverviewMocks();
    const far = { ...OVERVIEW, minU: 300, minV: 0, width: 4, height: 6 };
    decodeMaskPng.mockImplementation(async (_png: unknown, w: number, h: number) => {
      const pixels = new Uint8ClampedArray(w * h * 4).fill(255);
      pixels[0] = 0;
      return pixels;
    });
    getFogOverview.mockResolvedValueOnce({ notModified: false, etag: '"o1"', data: far });
    getFogChunks.mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogOverview();
    expect(store.fogCoverage).toBeNull();
    await store.fetchFogMask();

    expect(store.fogCoverage!.isExplored(300, -150)).toBe(true);
  });

  it('drops an overview that resolves after the world switched', async () => {
    resetOverviewMocks();
    let resolve!: (value: unknown) => void;
    getFogOverview.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    const pending = store.fetchFogOverview();
    store.worldId = 'world-2';
    resolve({ notModified: false, etag: '"o1"', data: OVERVIEW });
    await pending;

    expect(store.fogOverviewBitmap).toBeNull();
    expect(store.fogOverviewBounds).toBeNull();
    // The stale ETag was not kept either: the new world asks unconditionally.
    getFogOverview.mockResolvedValueOnce({ notModified: false, etag: '"o2"', data: OVERVIEW });
    await store.fetchFogOverview();
    expect(getFogOverview).toHaveBeenLastCalledWith('world-2', 'player-1', null);
  });

  describe('refetching', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('is not polled: a running HUD sync asks for the overview only through push events', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      resetOverviewMocks();
      getFogChunks.mockResolvedValue(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
      getFogOverview.mockResolvedValue({ notModified: true });
      const store = await loadStoreModule(false);
      store.worldId = 'world-1';
      store.ownerId = 'player-1';

      store.startHudSync();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(getFogOverview).not.toHaveBeenCalled();

      store.stopHudSync();
      warn.mockRestore();
    });
  });
});

describe('useWorldStore fetchFogMask', () => {
  it('is a no-op in demo mode', async () => {
    resetFogMocks();

    const store = await loadStoreModule(true);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();

    expect(getFogChunks).not.toHaveBeenCalled();
    expect(store.fogMaskBitmap).toBeNull();
  });

  it('is a no-op before a world/owner is known', async () => {
    resetFogMocks();

    const store = await loadStoreModule(false);

    await store.fetchFogMask();

    expect(getFogChunks).not.toHaveBeenCalled();
  });

  it('asks for the chunk window around the player before the renderer has reported a viewport, and stitches it into one bitmap', async () => {
    resetFogMocks();
    getFogChunks.mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"', { '0,0': { version: 'a', png: 'PNG-A' } }));

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();

    expect(getFogChunks).toHaveBeenCalledWith('world-1', 'player-1', ORIGIN_WINDOW, null);
    // Only the one non-empty chunk was decoded; the eight empty ones need no image.
    expect(decodeChunkPng).toHaveBeenCalledTimes(1);
    expect(decodeChunkPng).toHaveBeenCalledWith('PNG-A');
    // One window bitmap, placed by the window's own texel bounds.
    expect(pixelsToBitmap).toHaveBeenCalledWith(expect.any(Uint8ClampedArray), 192, 192);
    expect(store.fogMaskBounds).toEqual({ minU: -64, minV: -64, maxU: 128, maxV: 128, width: 192, height: 192 });
    expect(store.fogMaskBitmap).not.toBeNull();
    // The coverage is built from the same stitched window.
    expect(store.fogCoverage).not.toBeNull();
  });

  it('decodes only the chunks whose version changed and closes the bitmap it replaces', async () => {
    resetFogMocks();
    getFogChunks
      .mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"', { '0,0': { version: 'a1', png: 'PNG-A1' } }))
      .mockResolvedValueOnce(
        fogChunksResponse(ORIGIN_WINDOW, '"e2"', {
          '0,0': { version: 'a1', png: 'PNG-A1' },
          '1,0': { version: 'b1', png: 'PNG-B1' },
        }),
      );

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();
    const first = store.fogMaskBitmap as unknown as { close: ReturnType<typeof vi.fn> };
    await store.fetchFogMask();

    // Chunk (0,0) kept its version: not decoded a second time. (1,0) is new.
    expect(decodeChunkPng.mock.calls.map((c) => c[0])).toEqual(['PNG-A1', 'PNG-B1']);
    expect(first.close).toHaveBeenCalledOnce();
    expect(store.fogMaskBitmap).not.toBe(first);
  });

  it('sends the previous ETag for the same window and keeps the bitmap on a 304', async () => {
    resetFogMocks();
    getFogChunks
      .mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'))
      .mockResolvedValueOnce({ notModified: true });

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();
    const bitmap = store.fogMaskBitmap;
    await store.fetchFogMask();

    expect(getFogChunks).toHaveBeenLastCalledWith('world-1', 'player-1', ORIGIN_WINDOW, '"e1"');
    expect(store.fogMaskBitmap).toBe(bitmap);
    expect(pixelsToBitmap).toHaveBeenCalledTimes(1);
  });

  it('leaves the previous bitmap in place if the fetch fails', async () => {
    resetFogMocks();
    getFogChunks
      .mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'))
      .mockRejectedValueOnce(new Error('network error'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();
    const bitmap = store.fogMaskBitmap;
    await store.fetchFogMask();

    expect(store.fogMaskBitmap).toBe(bitmap);
    warn.mockRestore();
  });

  it('records a failed fetch on fogMaskError so a view with no bitmap yet can say why, and clears it on success', async () => {
    resetFogMocks();
    const failure = new Error('network error');
    getFogChunks
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();
    expect(store.fogMaskBitmap).toBeNull();
    expect(store.fogMaskError).toBe(failure);

    await store.fetchFogMask();
    expect(store.fogMaskError).toBeNull();
    expect(store.fogMaskBitmap).not.toBeNull();
    warn.mockRestore();
  });

  it('refuses a response cut for a different chunk size instead of stitching it wrongly', async () => {
    resetFogMocks();
    const response = fogChunksResponse(ORIGIN_WINDOW, '"e1"');
    response.data.chunkSize = 32;
    getFogChunks.mockResolvedValueOnce(response);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();

    expect(store.fogMaskBitmap).toBeNull();
    expect(store.fogMaskError).toBeInstanceOf(Error);
    warn.mockRestore();
  });

  // Regression: the demo fog poll runs on a fixed timer with no
  // regard for how long the previous fetch actually took — a fetch slower
  // than the poll interval (a slow network, or demo mode's own
  // refreshDemoFogMask CPU-bound bake — see that describe block below) used
  // to let the next tick start a second, overlapping fetch right on top of
  // it. Each overlap adds concurrent work that makes the next one slower
  // still, which is exactly the kind of unbounded pile-up that could stall a
  // page for tens of seconds under load (observed hanging a ring-menu e2e
  // test's build click — see ring-menu.spec.ts's "hovering a building shows
  // its cost..." test). `maskFetchInFlight` already existed (read by
  // FogPerfPanel) but was only ever set, never checked — this is what
  // actually wires it up as a guard.
  it('does not start a second fetch while one is still in flight', async () => {
    resetFogMocks();
    let resolveFirst: (v: unknown) => void;
    const firstCall = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    getFogChunks.mockReturnValueOnce(firstCall);

    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    const firstFetch = store.fetchFogMask();
    const secondFetch = store.fetchFogMask(); // fired before the first resolves
    expect(getFogChunks).toHaveBeenCalledTimes(1);

    resolveFirst!(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
    await Promise.all([firstFetch, secondFetch]);
    expect(getFogChunks).toHaveBeenCalledTimes(1);

    // Once the in-flight fetch has actually settled, a later poll tick must
    // still go through — this isn't a one-shot latch.
    getFogChunks.mockResolvedValueOnce({ notModified: true });
    await store.fetchFogMask();
    expect(getFogChunks).toHaveBeenCalledTimes(2);
  });

  describe('as the camera moves (requestFogViewport)', () => {
    async function loadedStore() {
      resetFogMocks();
      getFogChunks.mockResolvedValue({ notModified: true });
      getFogChunks.mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
      const store = await loadStoreModule(false);
      store.worldId = 'world-1';
      store.ownerId = 'player-1';
      store.worldRadius = 4000;
      await store.fetchFogMask();
      getFogChunks.mockClear();
      return store;
    }

    it('does nothing while the viewport stays inside the loaded window', async () => {
      vi.useFakeTimers();
      try {
        const store = await loadedStore();

        store.requestFogViewport({ cuMin: -1, cuMax: 1, cvMin: 0, cvMax: 0 });
        await vi.advanceTimersByTimeAsync(1000);

        expect(getFogChunks).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('debounces a viewport that left the window into one fetch of a window around it', async () => {
      vi.useFakeTimers();
      try {
        const store = await loadedStore();
        getFogChunks.mockResolvedValue(
          fogChunksResponse({ cuMin: 4, cuMax: 6, cvMin: 4, cvMax: 6 }, '"e2"'),
        );

        // A fast pan across several chunk boundaries reports several rectangles ...
        store.requestFogViewport({ cuMin: 2, cuMax: 2, cvMin: 2, cvMax: 2 });
        store.requestFogViewport({ cuMin: 3, cuMax: 3, cvMin: 3, cvMax: 3 });
        store.requestFogViewport({ cuMin: 5, cuMax: 5, cvMin: 5, cvMax: 5 });
        expect(getFogChunks).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1000);

        // ... and costs exactly one request, for where the camera came to rest.
        expect(getFogChunks).toHaveBeenCalledTimes(1);
        expect(getFogChunks).toHaveBeenCalledWith(
          'world-1', 'player-1', { cuMin: 4, cuMax: 6, cvMin: 4, cvMax: 6 }, null);
        expect(store.fogMaskBounds).toMatchObject({ minU: 256, minV: 256, maxU: 448, maxV: 448 });
      } finally {
        vi.useRealTimers();
      }
    });

    it('never fetches for a viewport in demo mode (the demo mask is the whole demo world)', async () => {
      resetFogMocks();
      vi.useFakeTimers();
      try {
        const store = await loadStoreModule(true);
        store.worldId = 'world-1';
        store.ownerId = 'player-1';

        store.requestFogViewport({ cuMin: 9, cuMax: 9, cvMin: 9, cvMax: 9 });
        await vi.advanceTimersByTimeAsync(1000);

        expect(getFogChunks).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // Regression: WorldEndpoints.GetFogChunks 404s exactly when the world itself
  // is gone (see WorldEndpoints.WorldNotFoundProblem) — before this, that
  // just fell into fetchFogMask's ordinary "leave the previous bitmap in
  // place" catch, so a client whose world stopped existing kept asking after
  // the same dead id forever (the reported "fog covers the whole map and
  // never clears" symptom). It must instead drop the stale id and rejoin
  // whatever world is actually running.
  it('drops the world id and rejoins the newest world when the backend reports world_not_found', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');
    const staleBitmap = { close: vi.fn() };
    getFogChunks.mockReset().mockRejectedValue(new MockedApiError(404, { error: 'world_not_found' }));
    listWorlds.mockReset().mockResolvedValue([
      {
        id: 'world-2',
        name: 'New Kettil Sea',
        status: 'Running',
        joinable: true,
        joinableReason: 'None',
        playerCount: 0,
        maxPlayers: 100,
        freeSlots: 100,
        startsAt: null,
      },
    ]);
    getWorld.mockReset().mockResolvedValue({
      id: 'world-2',
      name: 'New Kettil Sea',
      seed: 2,
      radius: 30,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    });
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);
    listSettlements.mockReset().mockResolvedValue([]);

    store.worldId = 'world-1';
    store.ownerId = 'player-1';
    store.liveReady = true;
    store.fogMaskBitmap = staleBitmap as unknown as ImageBitmap;

    await store.fetchFogMask();

    // Recovery runs fire-and-forget from fetchFogMask's own catch (see that
    // code's comment on why), so `fetchFogMask()` resolving doesn't mean
    // `recoverFromMissingWorld`'s chain of awaits (bootstrapLiveWorld ->
    // listWorlds -> getIslands -> refreshWorldSettlements) has settled yet.
    await vi.waitFor(() => expect(store.worldId).toBe('world-2'));

    expect(store.liveReady).toBe(true);
    // The dead world's mask is gone too, not just left stale — recovery
    // starts this store back at "no mask fetched yet for the new world".
    expect(staleBitmap.close).toHaveBeenCalledOnce();
    expect(store.fogMaskBitmap).toBeNull();
  });
});

describe('useWorldStore refreshDemoFogMask', () => {
  it('is a no-op outside demo mode', async () => {
    buildDemoFogMask.mockReset();
    const store = await loadStoreModule(false);

    await store.refreshDemoFogMask();

    expect(buildDemoFogMask).not.toHaveBeenCalled();
  });

  // Same regression as fetchFogMask's own "does not start a second fetch"
  // test above, but for the poll that actually caused the observed hang:
  // demoFogMask.ts's bake is real synchronous CPU work (a texel loop over
  // DEMO_MASK_RADIUS) plus an async `createImageBitmap`, not a network wait,
  // so it is the more likely of the two to run long enough to overlap its
  // own next poll tick under load.
  it('does not start a second bake while one is still in flight', async () => {
    buildDemoFogMask.mockReset();
    let resolveFirst: (bitmap: unknown) => void;
    const firstBake = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    buildDemoFogMask.mockReturnValueOnce(firstBake);

    const store = await loadStoreModule(true);

    const firstRefresh = store.refreshDemoFogMask();
    const secondRefresh = store.refreshDemoFogMask(); // fired before the first resolves
    expect(buildDemoFogMask).toHaveBeenCalledTimes(1);

    resolveFirst!({ bitmap: { close: vi.fn() }, coverage: {} });
    await Promise.all([firstRefresh, secondRefresh]);
    expect(buildDemoFogMask).toHaveBeenCalledTimes(1);

    // Once the in-flight bake has settled, a later poll must still go through
    // — this isn't a one-shot latch. The fog has to actually move for that,
    // since an unchanged fog is now skipped (see the test below); founding a
    // settlement claims territory, which is exactly what moves it.
    buildDemoFogMask.mockResolvedValueOnce({ bitmap: { close: vi.fn() }, coverage: {} });
    store.model.foundSettlement('player-1', 'You', 'Second', { q: 20, r: 20 });
    await store.refreshDemoFogMask();
    expect(buildDemoFogMask).toHaveBeenCalledTimes(2);
  });

  // The bake is ~30ms of main thread over a ~30k-texel grid, and it was polled
  // on the same four-second interval as live mode's mask *fetch* — so with the
  // camera sitting perfectly still, demo mode dropped a frame every four
  // seconds re-deriving a bitmap identical to the one already on screen. Fog
  // moves when territory is claimed or a settlement's vision grows, not on a
  // timer, so the poll now compares WorldModel.fogSignature() first.
  it('skips the bake when nothing the fog is drawn from has changed', async () => {
    buildDemoFogMask.mockReset();
    buildDemoFogMask.mockResolvedValue({ bitmap: { close: vi.fn() }, coverage: {} });
    const store = await loadStoreModule(true);

    await store.refreshDemoFogMask();
    expect(buildDemoFogMask).toHaveBeenCalledTimes(1);

    // Several more poll ticks with nothing happening in between.
    await store.refreshDemoFogMask();
    await store.refreshDemoFogMask();
    await store.refreshDemoFogMask();
    expect(buildDemoFogMask).toHaveBeenCalledTimes(1);

    // ...and it is not a latch: claiming territory moves the fog, so the next
    // tick bakes again.
    store.model.foundSettlement('player-1', 'You', 'Outpost', { q: 30, r: 30 });
    await store.refreshDemoFogMask();
    expect(buildDemoFogMask).toHaveBeenCalledTimes(2);
  });

  // A bake that produced nothing (no settlement founded yet, so there is no
  // fog to draw) must not record its signature — otherwise the very first
  // real bake, once a settlement exists, would be skipped and the map would
  // render with no fog at all until something else happened to change it.
  it('does not let a bail-out suppress the first real bake', async () => {
    buildDemoFogMask.mockReset();
    buildDemoFogMask.mockResolvedValueOnce(null);
    const store = await loadStoreModule(true);

    await store.refreshDemoFogMask();
    expect(buildDemoFogMask).toHaveBeenCalledTimes(1);
    expect(store.fogMaskBitmap).toBeNull();

    buildDemoFogMask.mockResolvedValueOnce({ bitmap: { close: vi.fn() }, coverage: {} });
    await store.refreshDemoFogMask();
    expect(buildDemoFogMask).toHaveBeenCalledTimes(2);
    expect(store.fogMaskBitmap).not.toBeNull();
    expect(store.fogCoverage).not.toBeNull();
  });
});

// Issue #158: construction slots/reservations have no backend to ask in
// demo mode — the local WorldModel simulation places buildings instantly
// and has no queue at all. Every new `hud` field must default to something
// safe (no reservation, no waiting queue) rather than erroring or leaving
// stale/undefined state, and refreshLiveSettlement — the only place these
// fields are ever refreshed from the backend — must stay a true no-op.
// "Join another world" (store half — UI comes later): `joinWorld` must wipe
// whatever per-world/per-settlement state the previously-joined world left
// behind, point the store at the new world, and either restore an existing
// realm there or leave the player free to found a fresh one.
describe('useWorldStore joinWorld', () => {
  function worldFixture(id: string) {
    return {
      id,
      name: 'New World',
      seed: 1,
      radius: 50,
      maxPlayers: 100,
      status: 'Running',
      islandCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      assetPack: 'default',
      assetPackFrom: null,
      assetPackUntil: null,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    };
  }

  it('joins the new world even when a bootstrap of the old one is still in flight', async () => {
    getWorld.mockReset().mockImplementation(async (id: string) => worldFixture(id));
    let releaseIslands: (value: unknown[]) => void = () => {};
    getIslands.mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { releaseIslands = resolve; }))
      .mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);
    listSettlements.mockReset().mockResolvedValue([]);
    getWorldCamps.mockReset().mockResolvedValue([]);
    getWorldMembership.mockReset().mockResolvedValue({ worldId: 'world-2', settlementId: null, settlementName: null });
    const summary = (id: string) => ({
      id, name: id, status: 'Running', joinable: true, joinableReason: 'None',
      playerCount: 0, maxPlayers: 100, freeSlots: 100, startsAt: null,
    });
    // The old run sees only world-1; world-2 opens for the join.
    listWorlds.mockReset().mockResolvedValueOnce([summary('world-1')]).mockResolvedValue([summary('world-1'), summary('world-2')]);

    const store = await loadStoreModule(false);
    const oldRun = store.bootstrapLiveWorld();
    await vi.waitFor(() => expect(getIslands).toHaveBeenCalledTimes(1));
    const join = store.joinWorld('world-2');
    // Let the join reach its own bootstrap while the old run still waits on its islands.
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseIslands([]);
    await Promise.all([oldRun, join]);

    expect(getWorld).toHaveBeenLastCalledWith('world-2');
    expect(store.worldId).toBe('world-2');
    expect(store.liveReady).toBe(true);
  });

  it('switches to a world with an existing realm and restores it immediately', async () => {
    getWorld.mockReset().mockResolvedValue(worldFixture('world-2'));
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);
    listSettlements.mockReset().mockResolvedValue([]);
    getWorldMembership.mockReset().mockResolvedValue({
      worldId: 'world-2',
      settlementId: 'settlement-42',
      settlementName: "Astrid's realm",
    });
    getSettlement.mockReset().mockResolvedValue({
      id: 'settlement-42',
      realmId: 'settlement-42',
      linkedMemberIds: ['settlement-42'],
      world: RUNNING_WORLD,
      ownerName: 'Astrid',
      name: "Astrid's realm",
      q: 3,
      r: 4,
      longhouseLevel: 1,
      resources: { stock: {}, ratePerHour: {} },
      islandId: 'island-2',
      buildings: [],
      queue: [],
      garrison: [],
      trainingQueue: [],
    });
    getTradeBoard.mockReset().mockResolvedValue([]);
    getMyTradeOffers.mockReset().mockResolvedValue([]);
    getShipments.mockReset().mockResolvedValue([]);

    const store = await loadStoreModule(false);

    await store.joinWorld('world-2');

    expect(getWorldMembership).toHaveBeenCalledWith('world-2', expect.any(String));
    expect(store.worldId).toBe('world-2');
    expect(store.liveReady).toBe(true);
    expect(store.selectedSettlementId).toBe('settlement-42');

    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();
    expect(player.hasFoundedSettlement).toBe(true);
    expect(player.settlementId).toBe('settlement-42');
  });

  it('switches to a brand-new world with no realm, leaving no stale state from the previous world behind', async () => {
    getWorld.mockReset().mockResolvedValue(worldFixture('world-3'));
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);
    listSettlements.mockReset().mockResolvedValue([]);
    getSettlement.mockReset();
    getWorldMembership.mockReset().mockResolvedValue({
      worldId: 'world-3',
      settlementId: null,
      settlementName: null,
    });

    const store = await loadStoreModule(false);
    // Stale state left over from a previously-joined world/settlement.
    store.worldId = 'world-1';
    store.selectedSettlementId = 'old-settlement';
    store.plotSuggestion = {
      islandId: 'old-island',
      plot: { q: 0, r: 0 },
      alternatives: [],
      reserved: true,
      reservedUntil: null,
    };
    store.islands = [
      { id: 'old-island', index: 0, name: 'Old', q: 0, r: 0, tileCount: 1, giants: [], camps: [], wasted: false },
    ];
    store.armies = [{ id: 'old-army' } as never];
    store.liveReady = true;

    await store.joinWorld('world-3');

    expect(store.worldId).toBe('world-3');
    expect(store.liveReady).toBe(true);
    expect(store.selectedSettlementId).toBeNull();
    expect(store.plotSuggestion).toBeNull();
    expect(store.armies).toEqual([]);
    expect(getSettlement).not.toHaveBeenCalled();

    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();
    expect(player.hasFoundedSettlement).toBe(false);
    expect(player.settlementId).toBeNull();
  });

  it('is a no-op in demo mode', async () => {
    getWorldMembership.mockReset();
    const store = await loadStoreModule(true);
    const originalWorldId = store.worldId;

    await store.joinWorld('world-9');

    expect(getWorldMembership).not.toHaveBeenCalled();
    expect(store.worldId).toBe(originalWorldId);
  });
});

describe('useWorldStore asset pack schedule', () => {
  const summary = {
    id: 'world-1', name: 'world-1', status: 'Running', joinable: true, joinableReason: 'None',
    playerCount: 0, maxPlayers: 100, freeSlots: 100, startsAt: null,
  };

  function worldRead(assetPack: 'default' | 'snow', assetPackUntil: string | null = null) {
    return {
      id: 'world-1',
      name: 'World',
      seed: 1,
      radius: 50,
      joinable: true,
      joinableReason: 'None',
      startsAt: null,
      endbossTriggered: false,
      frozenIslesEnabled: false,
      mountainStyle: 'singleTile',
      assetPack,
      assetPackFrom: null,
      assetPackUntil,
      speedFactor: 1,
      generation: generationResponse(),
      movement: { land: {}, sea: {}, riverCrossingCost: 8 },
    };
  }

  async function liveStore() {
    listWorlds.mockReset().mockResolvedValue([summary]);
    getIslands.mockReset().mockResolvedValue([]);
    getTerrainChunks.mockReset().mockResolvedValue([]);
    listSettlements.mockReset().mockResolvedValue([]);
    getWorldCamps.mockReset().mockResolvedValue([]);
    const store = await loadStoreModule(false);
    const { worldAssetPack } = await import('../lib/map/assetPack');
    return { store, worldAssetPack };
  }

  it('takes over the world\'s schedule when it joins it, and clears it when there is no world', async () => {
    getWorld.mockReset().mockResolvedValue(worldRead('snow', '2027-01-07T00:00:00Z'));
    const { store, worldAssetPack } = await liveStore();

    await store.bootstrapLiveWorld();
    expect(worldAssetPack()).toEqual({ pack: 'snow', from: null, until: '2027-01-07T00:00:00Z' });

    getWorld.mockReset().mockRejectedValue(new Error('gone'));
    listWorlds.mockResolvedValue([]);
    await store.recoverFromMissingWorld();
    expect(worldAssetPack().pack).toBe('default');
  });

  it.each(['world', 'resync'])('reads the world again for the schedule on a %s event', async (kind) => {
    vi.useFakeTimers();
    try {
      getWorld.mockReset().mockResolvedValue(worldRead('default'));
      const { store, worldAssetPack } = await liveStore();
      await store.bootstrapLiveWorld();
      store.ownerId = 'owner-1';
      store.startEventStream();

      getWorld.mockResolvedValue(worldRead('snow'));
      const options = openEventStream.mock.calls.at(-1)![0] as { onEvent: (kind: string) => void };
      options.onEvent(kind);
      await vi.advanceTimersByTimeAsync(300);

      expect(worldAssetPack().pack).toBe('snow');
      store.stopEventStream();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('construction slots/reservations degrade gracefully in demo mode', () => {
  it('reports a zero-reservation, non-premium construction summary with no backend call', async () => {
    getSettlement.mockReset();
    const store = await loadStoreModule(true);

    expect(store.hud.reserved).toEqual({ wood: 0, stone: 0, food: 0, iron: 0 });
    expect(store.hud.available).toEqual(store.hud.resources);
    expect(store.hud.construction).toEqual({
      slots: 2,
      slotsUsed: 0,
      maxWaitingOrders: 0,
      waitingOrders: 0,
      maxOrdersPerHex: 1,
      towerLimit: 0,
      towersHeld: 0,
    });

    store.selectedSettlementId = 'settlement-1';
    await store.refreshLiveSettlement();

    expect(getSettlement).not.toHaveBeenCalled();
    // Still the same safe defaults after the no-op call.
    expect(store.hud.reserved).toEqual({ wood: 0, stone: 0, food: 0, iron: 0 });
    expect(store.hud.construction.maxWaitingOrders).toBe(0);
  });
});

describe('useWorldStore poll failure reporting', () => {
  async function loadWithConnection() {
    const store = await loadStoreModule(false);
    const { useConnectionStatusStore } = await import('./connectionStatus');
    return { store, connection: useConnectionStatusStore() };
  }

  it('trackPoll reports a failing poll instead of rejecting, and a later success clears it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, connection } = await loadWithConnection();
    const failure = new Error('503');
    const poll = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);

    await expect(store.trackPoll('trade', poll)).resolves.toBeUndefined();
    expect(connection.issues.trade?.error).toBe(failure);
    expect(connection.issues.trade?.failures).toBe(1);

    await store.trackPoll('trade', poll);
    expect(connection.issues.trade).toBeUndefined();
    warn.mockRestore();
  });

  it('trackPoll does not start a poll again while the previous one of the same key is still pending', async () => {
    const { store } = await loadWithConnection();
    let finish!: () => void;
    const first = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const second = vi.fn().mockResolvedValue(undefined);

    const running = store.trackPoll('armies', first);
    await store.trackPoll('armies', second);
    expect(second).not.toHaveBeenCalled();
    // Another key is independent.
    await store.trackPoll('trade', second);
    expect(second).toHaveBeenCalledTimes(1);

    finish();
    await running;
    await store.trackPoll('armies', second);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('trackPoll frees its key after a failing poll', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store } = await loadWithConnection();
    await store.trackPoll('renown', vi.fn().mockRejectedValue(new Error('x')));
    const again = vi.fn().mockResolvedValue(undefined);
    await store.trackPoll('renown', again);
    expect(again).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a settlement refresh a push event started records its failure under the "settlement" key', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, connection } = await loadWithConnection();
    const failure = new Error('boom');
    getSettlement.mockReset().mockRejectedValue(failure);
    store.selectedSettlementId = 'settlement-1';
    store.ownerId = 'player-1';
    store.worldId = 'world-1';

    store.startEventStream();
    const options = openEventStream.mock.calls.at(-1)![0] as { onEvent: (kind: string) => void };
    options.onEvent('settlement');
    await vi.waitFor(() => expect(connection.issues.settlement?.error).toBe(failure), { timeout: 2000 });
    store.stopEventStream();
    warn.mockRestore();
  });

  it('syncHud grows the shown renown by the reported rate and unlocks the founding once the threshold is reached', async () => {
    vi.useFakeTimers();
    const { store } = await loadWithConnection();
    const { useAuthStore } = await import('./auth');
    useAuthStore().user = { id: 'u1', userName: 'astrid', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    getRenown.mockReset().mockResolvedValue({
      total: 100,
      settlementCount: 1,
      requiredForNextSettlement: 130,
      canFoundAnother: false,
      perHour: 20,
      pendingFeastRenown: 0,
    });
    store.worldId = 'world-1';
    await store.refreshRenown();
    expect(store.hud.renown?.total).toBe(100);

    vi.setSystemTime(Date.now());
    const base = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(base + 3_600_000);
    store.syncHud();
    expect(store.hud.renown?.total).toBeCloseTo(120);
    expect(store.hud.renown?.canFoundAnother).toBe(false);

    vi.spyOn(performance, 'now').mockReturnValue(base + 2 * 3_600_000);
    store.syncHud();
    expect(store.hud.renown?.total).toBeCloseTo(140);
    expect(store.hud.renown?.canFoundAnother).toBe(true);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('syncHud freezes the shown renown while the world is paused and goes on from there when it runs again', async () => {
    vi.useFakeTimers();
    const { store } = await loadWithConnection();
    const { useAuthStore } = await import('./auth');
    useAuthStore().user = { id: 'u1', userName: 'astrid', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    getRenown.mockReset().mockResolvedValue({
      total: 100,
      settlementCount: 1,
      requiredForNextSettlement: 1000,
      canFoundAnother: false,
      perHour: 20,
      pendingFeastRenown: 0,
    });
    store.worldId = 'world-1';
    store.selectedSettlementId = 'settlement-1';
    await store.refreshRenown();

    const base = performance.now();
    const hour = 3_600_000;
    const now = vi.spyOn(performance, 'now');
    const settlement = {
      id: 'settlement-1', realmId: 'settlement-1', linkedMemberIds: ['settlement-1'], longhouseLevel: 1, buildings: [], queue: [],
      garrison: [], garrisonSpots: [], trainingQueue: [], feast: null, nextFeast: null, quests: [],
      resources: { stock: {}, ratePerHour: {}, capacity: {}, reserved: {} },
      construction: { slots: 2, slotsUsed: 0, maxWaitingOrders: 0, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 0 },
    };
    const apply = (running: boolean) =>
      store.applySettlementResponse({
        ...settlement,
        world: { ...RUNNING_WORLD, state: running ? 'running' : 'paused', running },
      } as never);

    // Half an hour runs, then the world is paused for ten hours: the shown figure stays where the pause caught it.
    now.mockReturnValue(base + hour / 2);
    apply(false);
    now.mockReturnValue(base + 10 * hour);
    store.syncHud();
    expect(store.hud.renown?.total).toBeCloseTo(110);

    // It runs again: only the time that really ran counts.
    apply(true);
    store.syncHud();
    expect(store.hud.renown?.total).toBeCloseTo(110);
    now.mockReturnValue(base + 11 * hour);
    store.syncHud();
    expect(store.hud.renown?.total).toBeCloseTo(130);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('drops a renown answer that lands after the player switched worlds', async () => {
    const { store } = await loadWithConnection();
    let answer: (value: unknown) => void = () => {};
    const { useAuthStore } = await import('./auth');
    useAuthStore().user = { id: 'u1', userName: 'astrid', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    getRenown.mockReset().mockReturnValue(new Promise((resolve) => (answer = resolve)));
    store.worldId = 'world-1';

    const pending = store.refreshRenown();
    store.worldId = 'world-2';
    answer({ total: 400, requiredForNextSettlement: 300, canFoundAnother: true });
    await pending;

    expect(store.hud.renown).toBeNull();
  });

  // Regression: the landing/onboarding flow runs the same poll for a visitor without a login, and the renown endpoint 401s.
  it('does not request the renown for an anonymous visitor', async () => {
    const { store } = await loadWithConnection();
    getRenown.mockReset();
    store.worldId = 'world-1';

    await store.refreshRenown();

    expect(getRenown).not.toHaveBeenCalled();
  });

  it('reports a failed fog mask fetch under "fogMask" and clears it on the next success', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, connection } = await loadWithConnection();
    const failure = new Error('network error');
    resetFogMocks();
    getFogChunks
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(fogChunksResponse(ORIGIN_WINDOW, '"e1"'));
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.fetchFogMask();
    expect(connection.issues.fogMask?.error).toBe(failure);

    await store.fetchFogMask();
    expect(connection.issues.fogMask).toBeUndefined();
    warn.mockRestore();
  });
});

describe('useWorldStore claimQuest (onboarding quests)', () => {
  const quest = (id: string, completed: boolean, claimed = false) => ({
    id,
    completed,
    claimed,
    reward: { wood: 250, stone: 200, food: 150, iron: 0 },
  });

  function settlementResponse(quests: unknown[], wood: number) {
    return {
      id: 'settlement-1',
      realmId: 'settlement-1',
      linkedMemberIds: ['settlement-1'],
      world: RUNNING_WORLD,
      longhouseLevel: 2,
      resources: {
        stock: { wood, stone: 0, food: 0, iron: 0 },
        ratePerHour: { wood: 0, stone: 0, food: 0, iron: 0 },
        capacity: { wood: 750, stone: 750, food: 900, iron: 375 },
      },
      buildings: [],
      queue: [],
      garrison: [],
      trainingQueue: [],
      quests,
    };
  }

  function register(store: Awaited<ReturnType<typeof loadStoreModule>>, level = 1) {
    store.model.registerSettlement({
      id: 'settlement-1',
      ownerId: 'player-1',
      ownerName: 'Astrid',
      name: "Astrid's realm",
      q: 0,
      r: 0,
      level,
      resources: { wood: 100, stone: 100, food: 100, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      capacity: { wood: 500, stone: 500, food: 500, iron: 500 },
      foundedAt: Date.now(),
    });
    store.selectedSettlementId = 'settlement-1';
  }

  it('live: posts the claim, then refreshes the settlement so the quest reads claimed', async () => {
    claimQuest.mockReset().mockResolvedValue(undefined);
    getSettlement.mockReset().mockResolvedValue(
      settlementResponse([quest('longhouse2', true, true)], 500),
    );
    const store = await loadStoreModule(false);
    register(store, 2);
    store.ownerId = 'player-1';

    await store.claimQuest('longhouse2');

    expect(claimQuest).toHaveBeenCalledWith('settlement-1', 'longhouse2', 'player-1');
    expect(getSettlement).toHaveBeenCalledTimes(1);
    expect(store.hud.quests).toEqual([quest('longhouse2', true, true)]);
    expect(store.hud.resources.wood).toBe(500);
  });

  it('live: claiming a premium quest marks the signed-in account premium', async () => {
    claimQuest.mockReset().mockResolvedValue(undefined);
    getSettlement.mockReset().mockResolvedValue(settlementResponse([], 100));
    const store = await loadStoreModule(false);
    register(store);
    store.ownerId = 'player-1';
    store.hud.quests = [{ ...quest('register', true), premiumDays: 14 }];
    const { useAuthStore } = await import('./auth');
    const auth = useAuthStore();
    auth.user = { id: 'u1', userName: 'astrid', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null };

    await store.claimQuest('register');

    expect(auth.isPremium).toBe(true);
  });

  it('live: a rejected claim propagates and does not refresh', async () => {
    const store = await loadStoreModule(false);
    const { ApiError: MockedApiError } = await import('../api/client');
    claimQuest.mockReset().mockRejectedValue(new MockedApiError(409, { rejection: 'AlreadyClaimed' }));
    getSettlement.mockReset();
    register(store);

    await expect(store.claimQuest('longhouse2')).rejects.toMatchObject({ problem: { rejection: 'AlreadyClaimed' } });
    expect(getSettlement).not.toHaveBeenCalled();
  });

  it('live: mirrors the quest list of the settlement response', async () => {
    getSettlement.mockReset().mockResolvedValue(
      settlementResponse([quest('producers3', false), quest('longhouse2', true)], 0),
    );
    const store = await loadStoreModule(false);
    register(store);

    await store.refreshLiveSettlement();

    expect(store.hud.quests.map((q) => q.id)).toEqual(['producers3', 'longhouse2']);
  });

  it('demo: a quest is not claimable until its condition holds', async () => {
    claimQuest.mockReset();
    const store = await loadStoreModule(true);
    register(store, 1);
    store.syncHud();

    await expect(store.claimQuest('longhouse2')).rejects.toMatchObject({ rejection: 'NotCompleted' });
    expect(claimQuest).not.toHaveBeenCalled();
  });

  it('demo: claiming pays the reward locally, clamped to storage, exactly once', async () => {
    const store = await loadStoreModule(true);
    register(store, 2);
    store.syncHud();
    expect(store.hud.quests.find((q) => q.id === 'longhouse2')).toMatchObject({ completed: true, claimed: false });

    await store.claimQuest('longhouse2');

    // 100 + 250 wood, 100 + 200 stone, 100 + 150 food; all within the 500 cap.
    expect(store.hud.resources).toMatchObject({ wood: 350, stone: 300, food: 250 });
    expect(store.hud.quests.find((q) => q.id === 'longhouse2')?.claimed).toBe(true);
    await expect(store.claimQuest('longhouse2')).rejects.toMatchObject({ rejection: 'AlreadyClaimed' });
    expect(store.hud.resources.wood).toBe(350);
  });

  it('demo: the reward is clamped to the storage capacity', async () => {
    const store = await loadStoreModule(true);
    register(store, 3);
    store.model.getSettlement('settlement-1')!.resources = { wood: 400, stone: 400, food: 400, iron: 0 };
    store.syncHud();

    await store.claimQuest('longhouse2');

    expect(store.hud.resources).toMatchObject({ wood: 500, stone: 500, food: 500 });
  });
});

describe('useWorldStore refreshCampStates', () => {
  const campState = {
    q: 2,
    r: 1,
    family: 'wolfden',
    orientation: 'SE',
    level: 2,
    effectiveLevel: 2,
    strong: true,
    guardRange: 4,
    garrison: { young: 0, adult: 0, alpha: 0 },
    fullGarrison: { young: 4, adult: 9, alpha: 1 },
    empty: true,
    calmUntil: null,
    aggressive: false,
    clears: 1,
    removed: false,
    leftover: { wood: 0, stone: 0, food: 5, iron: 0 },
  };

  it('merges the live camp state onto the model and bumps the version once per real change', async () => {
    getWorldCamps.mockReset().mockResolvedValue([campState]);
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.model.setCamps([{ family: 'wolfden', coord: { q: 2, r: 1 }, level: 2, orientation: 'SE' }]);

    await store.refreshCampStates();

    expect(getWorldCamps).toHaveBeenCalledWith('world-1', expect.any(String), undefined, expect.any(Array));
    expect(store.model.campAt({ q: 2, r: 1 })?.empty).toBe(true);
    expect(store.campStatesVersion).toBe(1);

    await store.refreshCampStates();
    expect(store.campStatesVersion).toBe(1);
  });

  // Regression: an account-less player is identified by X-Owner-Id alone, and the server cuts the camps of /islands and
  // /camps off to the islands the caller has seen: without the header it answered no camps, so the map drew none.
  it('sends the local player id, which identifies an account-less player to the server', async () => {
    getWorldCamps.mockReset().mockResolvedValue([]);
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';

    await store.refreshCampStates();

    expect(getWorldCamps).toHaveBeenCalledWith('world-1', 'player-1', undefined, expect.any(Array));
  });

  // The landing page bootstraps the world before it knows any settlement, so `ownerId` is still null: the browser's own
  // player id has to identify the caller then (an account-less visitor sees the camps of their pinned island).
  it('falls back to the browser player id while no realm is loaded yet', async () => {
    getWorldCamps.mockReset().mockResolvedValue([]);
    const store = await loadStoreModule(false);
    const { usePlayerStore } = await import('./player');
    store.worldId = 'world-1';
    expect(store.ownerId).toBeNull();

    await store.refreshCampStates();

    expect(getWorldCamps).toHaveBeenCalledWith('world-1', usePlayerStore().id, undefined, expect.any(Array));
  });

  it('adds a camp it first learns about from the poll (a newly seen island) with its state', async () => {
    getWorldCamps.mockReset().mockResolvedValue([{ ...campState, family: 'bearrapids', orientation: 'NE', strong: true }]);
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    expect(store.model.campAt({ q: 2, r: 1 })).toBeUndefined();

    await store.refreshCampStates();

    expect(store.model.campAt({ q: 2, r: 1 })).toMatchObject({
      family: 'bearrapids',
      orientation: 'NE',
      level: 2,
      empty: true,
      clears: 1,
    });
    expect(store.campStatesVersion).toBe(1);

    await store.refreshCampStates();
    expect(store.campStatesVersion).toBe(1);
  });

  it('survives a failed fetch and never calls the endpoint in demo mode', async () => {
    getWorldCamps.mockReset().mockRejectedValue(new Error('down'));
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    await expect(store.refreshCampStates()).resolves.toBeUndefined();
    expect(store.campStatesVersion).toBe(0);

    getWorldCamps.mockReset();
    const demo = await loadStoreModule(true);
    demo.worldId = 'world-1';
    await demo.refreshCampStates();
    expect(getWorldCamps).not.toHaveBeenCalled();
  });
});

describe('useWorldStore queueBuildOptimistic (W3)', () => {
  function settlementResponse(overrides: { wood?: number; queue?: unknown[] } = {}) {
    return {
      id: 'settlement-1',
      realmId: 'settlement-1',
      linkedMemberIds: ['settlement-1'],
      world: RUNNING_WORLD,
      longhouseLevel: 1,
      resources: {
        stock: { wood: overrides.wood ?? 500, stone: 300, food: 200, iron: 0 },
        ratePerHour: { wood: 0, stone: 0, food: 0, iron: 0 },
        capacity: { wood: 750, stone: 750, food: 900, iron: 375 },
        reserved: { wood: 0, stone: 0, food: 0, iron: 0 },
      },
      construction: { slots: 2, slotsUsed: 1, maxWaitingOrders: 0, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 0 },
      buildings: [],
      queue: overrides.queue ?? [],
      garrison: [],
      trainingQueue: [],
    };
  }
  const realOrder = {
    id: 'order-1', q: 3, r: -2, building: 'lumberjack', targetLevel: 1, state: 'building', slotCost: 1,
    completesAtGameTime: 'x', completesInSeconds: 120, totalSeconds: 120,
  };

  async function setup() {
    const store = await loadStoreModule(false);
    store.model.registerSettlement({
      id: 'settlement-1', ownerId: 'player-1', ownerName: 'Astrid', name: 'Realm', q: 0, r: 0, level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 }, rates: { wood: 0, stone: 0, food: 0, iron: 0 }, foundedAt: Date.now(),
    });
    store.selectedSettlementId = 'settlement-1';
    getSettlement.mockReset().mockResolvedValue(settlementResponse());
    await store.refreshLiveSettlement(); // stock: wood 500
    queueBuild.mockReset();
    return store;
  }
  const at = { q: 3, r: -2 };

  it('puts a pending "…" order on the hex before the request resolves', async () => {
    const store = await setup();
    let release!: () => void;
    queueBuild.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));
    const { constructionDialsFromQueue } = await import('../lib/map/constructionDial');

    const done = store.queueBuildOptimistic('lumberjack', at);
    expect(store.hud.queue).toHaveLength(1);
    expect(store.hud.queue[0]).toMatchObject({ q: 3, r: -2, building: 'lumberjack', state: 'waiting', completesInSeconds: null });
    // The dial for it has no timing and is `pending` (the renderer draws the sweep and dots, not a queue number).
    expect(constructionDialsFromQueue(store.hud.queue, Date.now())).toEqual([
      { coord: at, startMs: null, endMs: null, state: 'pending', queuePosition: null, raze: false },
    ]);

    getSettlement.mockResolvedValue(settlementResponse({ queue: [realOrder] }));
    release();
    await done;
  });

  it('replaces the pending entry with the real order once confirmed', async () => {
    const store = await setup();
    queueBuild.mockResolvedValue(undefined);
    getSettlement.mockResolvedValue(settlementResponse({ wood: 400, queue: [realOrder] }));

    await store.queueBuildOptimistic('lumberjack', at, { wood: 100 });

    expect(queueBuild).toHaveBeenCalledWith('settlement-1', { building: 'lumberjack', q: 3, r: -2 }, undefined);
    expect(store.hud.queue.map((o) => o.id)).toEqual(['order-1']);
  });

  it('records the confirmed spend, only for resources whose stock really dropped', async () => {
    const store = await setup();
    queueBuild.mockResolvedValue(undefined);
    getSettlement.mockResolvedValue(settlementResponse({ wood: 400, queue: [realOrder] }));

    await store.queueBuildOptimistic('lumberjack', at, { wood: 100, stone: 50 });

    // Brick stayed at 300 (a reserved waiting order spends nothing yet).
    expect(store.hud.lastSpend?.cost).toEqual({ wood: 100 });
  });

  it('does not record a spend without a cost, or when nothing dropped', async () => {
    const store = await setup();
    queueBuild.mockResolvedValue(undefined);
    getSettlement.mockResolvedValue(settlementResponse({ queue: [realOrder] }));
    await store.queueBuildOptimistic('lumberjack', at);
    await store.queueBuildOptimistic('lumberjack', at, { wood: 100 });
    expect(store.hud.lastSpend).toBeNull();
  });

  it('removes the pending entry and rethrows on a refusal, without a spend or a refresh', async () => {
    const store = await setup();
    const refusal = new Error('No free construction slot.');
    queueBuild.mockRejectedValue(refusal);
    getSettlement.mockClear();

    await expect(store.queueBuildOptimistic('lumberjack', at, { wood: 100 })).rejects.toBe(refusal);

    expect(store.hud.queue).toEqual([]);
    expect(store.hud.lastSpend).toBeNull();
    expect(store.hud.resources.wood).toBe(500);
    expect(getSettlement).not.toHaveBeenCalled();
  });

  it('keeps the pending entry when a poll refresh lands while the request is still in flight', async () => {
    const store = await setup();
    let release!: () => void;
    queueBuild.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));

    const done = store.queueBuildOptimistic('lumberjack', at);
    await store.refreshLiveSettlement(); // the poll, answering before the build was accepted
    expect(store.hud.queue.map((o) => o.building)).toEqual(['lumberjack']);
    expect(store.hud.queue[0].id.startsWith('pending:')).toBe(true);

    getSettlement.mockResolvedValue(settlementResponse({ wood: 400, queue: [realOrder] }));
    release();
    await done;
    expect(store.hud.queue.map((o) => o.id)).toEqual(['order-1']);
  });

  it('removes the pending entry on a refusal even if a poll happened meanwhile', async () => {
    const store = await setup();
    let reject!: (e: Error) => void;
    queueBuild.mockReturnValue(new Promise<void>((_, r) => (reject = r)));
    const done = store.queueBuildOptimistic('lumberjack', at);
    await store.refreshLiveSettlement();
    reject(new Error('nope'));
    await expect(done).rejects.toThrow('nope');
    expect(store.hud.queue).toEqual([]);
  });

  it('treats the build as confirmed when only the follow-up refresh fails', async () => {
    const store = await setup();
    queueBuild.mockResolvedValue(undefined);
    getSettlement.mockRejectedValue(new Error('network error'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(store.queueBuildOptimistic('lumberjack', at)).resolves.toBeUndefined();
    expect(store.hud.queue).toEqual([]);
    warn.mockRestore();
  });

  describe('razeBuildingLive', () => {
    const razeOrder = {
      id: 'raze-1', q: 3, r: -2, building: 'lumberjack', kind: 'raze', targetLevel: 1, state: 'building', slotCost: 1,
      completesAtGameTime: 'x', completesInSeconds: 90, totalSeconds: 90,
    };

    async function setupWithLumberjack(level: number) {
      const store = await setup();
      razeBuilding.mockReset();
      store.hud.buildings = [{ q: 3, r: -2, type: 'lumberjack', level }];
      return store;
    }

    it('puts a pending raze order (the level after the raze) on the hex while the request runs', async () => {
      const store = await setupWithLumberjack(2);
      let release!: () => void;
      razeBuilding.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));

      const done = store.razeBuildingLive(at);
      expect(store.hud.queue).toHaveLength(1);
      expect(store.hud.queue[0]).toMatchObject({ q: 3, r: -2, building: 'lumberjack', kind: 'raze', targetLevel: 1, state: 'waiting' });

      getSettlement.mockResolvedValue(settlementResponse({ queue: [razeOrder] }));
      release();
      await done;
      expect(razeBuilding).toHaveBeenCalledWith('settlement-1', { q: 3, r: -2 }, undefined);
      expect(store.hud.queue.map((o) => o.id)).toEqual(['raze-1']);
    });

    it('razing level 1 targets level 0, and records no spend (a raze costs nothing)', async () => {
      const store = await setupWithLumberjack(1);
      let release!: () => void;
      razeBuilding.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));

      const done = store.razeBuildingLive(at);
      expect(store.hud.queue[0]).toMatchObject({ kind: 'raze', targetLevel: 0 });
      getSettlement.mockResolvedValue(settlementResponse({ queue: [] }));
      release();
      await done;

      expect(store.hud.lastSpend).toBeNull();
    });

    it('removes the pending order and rethrows on a refusal, without a refresh', async () => {
      const store = await setupWithLumberjack(2);
      const refusal = new Error('This hex already has an order.');
      razeBuilding.mockRejectedValue(refusal);
      getSettlement.mockClear();

      await expect(store.razeBuildingLive(at)).rejects.toBe(refusal);

      expect(store.hud.queue).toEqual([]);
      expect(getSettlement).not.toHaveBeenCalled();
    });

    it('refuses a hex without a building', async () => {
      const store = await setup();
      razeBuilding.mockReset();
      await expect(store.razeBuildingLive(at)).rejects.toThrow();
      expect(razeBuilding).not.toHaveBeenCalled();
    });
  });

  describe('upgradeBuildingLive', () => {
    const upgradeOrder = { ...realOrder, id: 'upgrade-1', targetLevel: 3 };

    async function setupWithLumberjack(level: number) {
      const store = await setup();
      store.hud.buildings = [{ q: 3, r: -2, type: 'lumberjack', level }];
      return store;
    }

    it('puts a pending order for the next level on the hex before the request resolves', async () => {
      const store = await setupWithLumberjack(2);
      let release!: () => void;
      queueBuild.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));

      const done = store.upgradeBuildingLive(at);
      expect(store.hud.queue).toHaveLength(1);
      expect(store.hud.queue[0]).toMatchObject({ q: 3, r: -2, building: 'lumberjack', kind: 'build', targetLevel: 3, state: 'waiting' });
      expect(store.hud.queue[0].id.startsWith('pending:')).toBe(true);

      getSettlement.mockResolvedValue(settlementResponse({ wood: 400, queue: [upgradeOrder] }));
      release();
      await done;
      expect(queueBuild).toHaveBeenCalledWith('settlement-1', { building: 'lumberjack', q: 3, r: -2 }, undefined);
      expect(store.hud.queue.map((o) => o.id)).toEqual(['upgrade-1']);
    });

    it('targets the level after an upgrade already running on the hex', async () => {
      const store = await setupWithLumberjack(2);
      store.hud.queue = [{ ...upgradeOrder, kind: 'build', state: 'building', targetLevel: 3 }];
      let release!: () => void;
      queueBuild.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));

      const done = store.upgradeBuildingLive(at);
      expect(store.hud.queue[1]).toMatchObject({ kind: 'build', targetLevel: 4, state: 'waiting' });

      getSettlement.mockResolvedValue(settlementResponse({ queue: [upgradeOrder] }));
      release();
      await done;
    });

    it('two quick upgrades in a row, the first not answered yet, order level n+1 and then n+2', async () => {
      const store = await setupWithLumberjack(2);
      queueBuild.mockReturnValue(new Promise<void>(() => {}));

      void store.upgradeBuildingLive(at);
      void store.upgradeBuildingLive(at);

      // The second one starts from the first one's optimistic entry, not from the built level.
      expect(store.hud.queue.map((o) => o.targetLevel)).toEqual([3, 4]);
      expect(queueBuild).toHaveBeenCalledTimes(2);
    });

    it('records the confirmed spend for the resources that really dropped', async () => {
      const store = await setupWithLumberjack(2);
      queueBuild.mockResolvedValue(undefined);
      getSettlement.mockResolvedValue(settlementResponse({ wood: 400, queue: [upgradeOrder] }));

      await store.upgradeBuildingLive(at, { wood: 100, stone: 50 });

      expect(store.hud.lastSpend?.cost).toEqual({ wood: 100 });
    });

    it('removes the pending order and rethrows on a refusal, without a spend or a refresh', async () => {
      const store = await setupWithLumberjack(2);
      const refusal = new Error('No free construction slot.');
      queueBuild.mockRejectedValue(refusal);
      getSettlement.mockClear();

      await expect(store.upgradeBuildingLive(at, { wood: 100 })).rejects.toBe(refusal);

      expect(store.hud.queue).toEqual([]);
      expect(store.hud.lastSpend).toBeNull();
      expect(getSettlement).not.toHaveBeenCalled();
    });

    it('refuses a hex without a building', async () => {
      const store = await setup();
      await expect(store.upgradeBuildingLive(at)).rejects.toThrow();
      expect(queueBuild).not.toHaveBeenCalled();
    });
  });

  it('recordSpend ignores an empty cost', async () => {
    const store = await setup();
    store.recordSpend({});
    store.recordSpend({ wood: 0 });
    expect(store.hud.lastSpend).toBeNull();
    store.recordSpend({ wood: 30 });
    expect(store.hud.lastSpend?.cost).toEqual({ wood: 30 });
  });
});

describe('useWorldStore live realm membership', () => {
  const summary = (id: string, mine: boolean, realmId = id, relation: 'guild' | 'treaty' | 'rival' = 'rival') => ({
    id, realmId, name: id, ownerName: 'Astrid', q: 0, r: 0, labelQ: 0, labelR: 0, longhouseLevel: 1, isBeachCamp: false, islandId: 'island-1', mine,
    relation: mine ? ('mine' as const) : relation,
  });

  it("registers the player's own settlements under the player id and everyone else as rivals", async () => {
    const store = await loadStoreModule(false);
    store.ownerId = 'player-1';

    store.registerSettlementSummaries([summary('own-other', true), summary('rival', false)]);

    expect(store.model.getSettlement('own-other')?.ownerId).toBe('player-1');
    expect(store.model.getSettlement('rival')?.ownerId).toBe('rival');
  });

  it('keeps the own, guild or treaty relation on the settlement and leaves rivals without', async () => {
    const store = await loadStoreModule(false);
    store.ownerId = 'player-1';

    store.registerSettlementSummaries([
      summary('mate', false, 'mate', 'guild'),
      summary('partner', false, 'partner', 'treaty'),
      summary('rival', false),
      summary('own-other', true),
    ]);

    expect(store.model.getSettlement('mate')?.relation).toBe('guild');
    expect(store.model.getSettlement('partner')?.relation).toBe('treaty');
    expect(store.model.getSettlement('rival')?.relation).toBeUndefined();
    expect(store.model.getSettlement('own-other')?.relation).toBe('mine');
  });

  it("forwards the response's realm to the model", async () => {
    const realm = [{ settlementId: 'settlement-1', discs: [{ q: 0, r: 0, radius: 1 }] }];
    getSettlement.mockReset().mockResolvedValue({
      id: 'settlement-1',
      realmId: 'settlement-1',
      linkedMemberIds: ['settlement-1'],
      world: RUNNING_WORLD,
      longhouseLevel: 1,
      resources: {
        stock: { wood: 0, stone: 0, food: 0, iron: 0 },
        ratePerHour: { wood: 0, stone: 0, food: 0, iron: 0 },
        capacity: { wood: 750, stone: 750, food: 900, iron: 375 },
      },
      buildings: [],
      queue: [],
      garrison: [],
      trainingQueue: [],
      realm,
    });
    const store = await loadStoreModule(false);
    store.model.registerSettlement({
      id: 'settlement-1', ownerId: 'player-1', ownerName: 'Astrid', name: 'Astrid', q: 0, r: 0, level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 }, rates: { wood: 0, stone: 0, food: 0, iron: 0 }, foundedAt: Date.now(),
    });
    store.selectedSettlementId = 'settlement-1';
    const spy = vi.spyOn(store.model, 'applyServerSnapshot');

    await store.refreshLiveSettlement();

    expect(spy).toHaveBeenCalledWith('settlement-1', expect.objectContaining({ realm }));
  });
});

describe('useWorldStore linked realms', () => {
  const emptyRes = { wood: 0, stone: 0, food: 0, iron: 0 };
  function response(id: string, realmId: string, linkedMemberIds: string[]) {
    return {
      id, realmId, linkedMemberIds, world: RUNNING_WORLD, name: 'Realm', ownerName: 'Astrid', q: 0, r: 0, longhouseLevel: 1, islandId: 'island-1',
      resources: { stock: { ...emptyRes }, ratePerHour: { ...emptyRes }, capacity: { ...emptyRes }, reserved: { ...emptyRes } },
      construction: { slots: 2, slotsUsed: 0, maxWaitingOrders: 0, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 0 },
      buildings: [], queue: [], garrison: [], trainingQueue: [], feast: null, nextFeast: null, quests: [],
    };
  }
  const settlement = (id: string, realmId?: string) => ({
    id, ownerId: 'player-1', ownerName: 'Astrid', name: id, q: 0, r: 0, level: 1,
    resources: { ...emptyRes }, rates: { ...emptyRes }, foundedAt: Date.now(), realmId,
  });

  it('isRealmSettlement is true for the selected settlement and its linked members, false for others and empty ids', async () => {
    const store = await loadStoreModule(false);
    store.selectedSettlementId = 'old';
    store.linkedMemberIds = ['old', 'new'];

    expect(store.isRealmSettlement('old')).toBe(true);
    expect(store.isRealmSettlement('new')).toBe(true);
    expect(store.isRealmSettlement('rival')).toBe(false);
    expect(store.isRealmSettlement(undefined)).toBe(false);
    expect(store.isRealmSettlement(null)).toBe(false);
  });

  it('refreshLiveSettlement keeps the linked members of the selected realm', async () => {
    const store = await loadStoreModule(false);
    store.model.registerSettlement(settlement('old'));
    store.selectedSettlementId = 'old';
    getSettlement.mockReset().mockResolvedValue(response('old', 'old', ['old', 'new']));

    await store.refreshLiveSettlement();

    expect(store.linkedMemberIds).toEqual(['old', 'new']);
    expect(store.isRealmSettlement('new')).toBe(true);
  });

  it('refreshLiveSettlement redirects a newer member to the realm id through the settlement switch', async () => {
    const store = await loadStoreModule(false);
    store.liveReady = true;
    store.worldId = 'world-1';
    store.model.registerSettlement(settlement('new'));
    store.selectedSettlementId = 'new';
    getSettlement.mockReset().mockImplementation(async (id: string) =>
      id === 'new' ? response('new', 'old', ['old', 'new']) : response('old', 'old', ['old', 'new']));
    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();

    await store.refreshLiveSettlement();

    expect(store.selectedSettlementId).toBe('old');
    expect(player.settlementId).toBe('old');
    expect(store.linkedMemberIds).toEqual(['old', 'new']);
  });

  it('restoreLiveSettlement of a newer member lands on the realm id', async () => {
    const store = await loadStoreModule(false);
    store.liveReady = true;
    store.worldId = 'world-1';
    getSettlement.mockReset().mockImplementation(async (id: string) =>
      id === 'new' ? response('new', 'old', ['old', 'new']) : response('old', 'old', ['old', 'new']));
    const { usePlayerStore } = await import('./player');
    const player = usePlayerStore();

    await store.restoreLiveSettlement(player.id, 'new');

    expect(store.selectedSettlementId).toBe('old');
    expect(player.settlementId).toBe('old');
  });

  it('switchToSettlement shows the new realm\'s HUD state at once, not the previous realm\'s, without waiting for a poll', async () => {
    const store = await loadStoreModule(false);
    store.liveReady = true;
    store.worldId = 'world-1';
    const order = (id: string, building: string) => ({
      id, q: 1, r: 1, building, kind: 'build' as const, targetLevel: 1, state: 'building' as const,
      slotCost: 1, completesAtGameTime: null, completesInSeconds: 60, totalSeconds: 60,
    });
    const realmA = {
      ...response('A', 'A', ['A']),
      buildings: [{ q: 1, r: 0, type: 'sawmill', level: 2 }],
      queue: [order('order-a', 'sawmill')],
      resources: { stock: { ...emptyRes }, ratePerHour: { ...emptyRes }, capacity: { ...emptyRes }, reserved: { ...emptyRes, wood: 40 } },
      construction: { slots: 2, slotsUsed: 1, maxWaitingOrders: 0, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 1 },
      garrison: [{ unit: 'spearman', count: 5 }],
    };
    const realmB = {
      ...response('B', 'B', ['B']),
      buildings: [{ q: 3, r: 3, type: 'quarry', level: 1 }],
      queue: [order('order-b', 'quarry')],
      resources: { stock: { ...emptyRes }, ratePerHour: { ...emptyRes }, capacity: { ...emptyRes }, reserved: { ...emptyRes, stone: 7 } },
      construction: { slots: 3, slotsUsed: 0, maxWaitingOrders: 0, waitingOrders: 0, maxOrdersPerHex: 1, towerLimit: 0, towersHeld: 0 },
      garrison: [{ unit: 'archer', count: 2 }],
      trainingQueue: [{ id: 'train-b', unit: 'archer', q: 3, r: 3, count: 2, completedCount: 0, startsAtGameTime: '', startsInSeconds: 0, completesAtGameTime: '', completesInSeconds: 5 }],
    };
    getSettlement.mockReset().mockImplementation(async (id: string) => (id === 'A' ? realmA : realmB));
    getTradeBoard.mockReset().mockResolvedValue([]);
    getMyTradeOffers.mockReset().mockResolvedValue([]);
    getShipments.mockReset().mockResolvedValue([]);
    getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
    await store.restoreLiveSettlement('player-1', 'A');
    store.hud.queue.push(makePendingOrder('tower', { q: 2, r: 2 }));
    expect(store.hud.queue.some(isPendingOrder)).toBe(true);
    const poll = vi.spyOn(store, 'refreshLiveSettlement');
    store.dispatchDraft = { stale: true } as never;
    store.selectedArmyId = 'army-a';
    // The army poll the restore of A started has to be done: a poll still running would swallow the one of the switch (trackPoll's in-flight guard).
    await vi.waitFor(() => expect(store.armiesFetchedAt).toBeGreaterThan(0));

    await store.switchToSettlement('B');

    expect(poll).not.toHaveBeenCalled();
    expect(store.selectedSettlementId).toBe('B');
    expect(store.hud.buildings).toEqual(realmB.buildings);
    expect(store.hud.queue.map((o) => o.id)).toEqual(['order-b']);
    expect(store.hud.reserved.stone).toBe(7);
    expect(store.hud.reserved.wood).toBe(0);
    expect(store.hud.construction.slots).toBe(3);
    expect(store.hud.garrison).toEqual(realmB.garrison);
    expect(store.hud.trainingQueue.map((o) => o.id)).toEqual(['train-b']);
    expect(store.dispatchDraft).toBeNull();
    expect(store.selectedArmyId).toBeNull();
    expect(getVisibleArmies).toHaveBeenCalledWith('world-1', expect.anything());
  });

  it('a poll for the old realm that resolves after a switch does not overwrite the new realm\'s HUD', async () => {
    const store = await loadStoreModule(false);
    store.liveReady = true;
    store.worldId = 'world-1';
    const realmA = { ...response('A', 'A', ['A']), buildings: [{ q: 1, r: 0, type: 'sawmill', level: 2 }], garrison: [{ unit: 'spearman', count: 5 }] };
    const realmB = { ...response('B', 'B', ['B']), buildings: [{ q: 3, r: 3, type: 'quarry', level: 1 }], garrison: [{ unit: 'archer', count: 2 }] };
    getSettlement.mockReset().mockImplementation(async (id: string) => (id === 'A' ? realmA : realmB));
    getTradeBoard.mockReset().mockResolvedValue([]);
    getMyTradeOffers.mockReset().mockResolvedValue([]);
    getShipments.mockReset().mockResolvedValue([]);
    getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
    await store.restoreLiveSettlement('player-1', 'A');
    let resolveA!: (v: unknown) => void;
    getSettlement.mockImplementation((id: string) =>
      id === 'A' ? new Promise((resolve) => { resolveA = resolve; }) : Promise.resolve(realmB));
    const stalePoll = store.refreshLiveSettlement();

    await store.switchToSettlement('B');
    resolveA(realmA);
    await stalePoll;

    expect(store.selectedSettlementId).toBe('B');
    expect(store.hud.buildings).toEqual(realmB.buildings);
    expect(store.hud.garrison).toEqual(realmB.garrison);
  });

  it('an army poll for the old realm that resolves after a switch leaves the new realm\'s armies alone', async () => {
    const store = await loadStoreModule(false);
    store.liveReady = true;
    store.worldId = 'world-1';
    getSettlement.mockReset().mockImplementation(async (id: string) => response(id, id, [id]));
    getTradeBoard.mockReset().mockResolvedValue([]);
    getMyTradeOffers.mockReset().mockResolvedValue([]);
    getShipments.mockReset().mockResolvedValue([]);
    getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
    await store.restoreLiveSettlement('player-1', 'A');
    let resolveA!: (v: unknown) => void;
    getVisibleArmies.mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }));
    const staleArmies = store.refreshArmies();

    await store.switchToSettlement('B');
    resolveA({ own: [{ id: 'army-a', settlementId: 'A', stacks: [] }], guests: [], foreign: [] });
    await staleArmies;

    expect(store.armies).toEqual([]);
  });

  it('registerSettlementSummaries stores the realmId', async () => {
    const store = await loadStoreModule(false);
    store.registerSettlementSummaries([
      { id: 'r2', realmId: 'r1', name: 'Rival', ownerName: 'Bo', q: 5, r: 5, labelQ: 5, labelR: 5, longhouseLevel: 1, isBeachCamp: false, islandId: 'i', mine: false, relation: 'rival' },
    ]);

    expect(store.model.getSettlement('r2')?.realmId).toBe('r1');
  });

  it('listAttackableSettlements excludes the own realm and lists one entry per realmId, oldest member first', async () => {
    const store = await loadStoreModule(false);
    store.selectedSettlementId = 'old';
    store.linkedMemberIds = ['old', 'new'];
    store.model.registerSettlement(settlement('old', 'old'));
    store.model.registerSettlement(settlement('new', 'old'));
    store.model.registerSettlement({ ...settlement('rival-new', 'rival-old'), ownerId: 'rival-new', ownerName: 'Bo', name: 'Rivals' });
    store.model.registerSettlement({ ...settlement('rival-old', 'rival-old'), ownerId: 'rival-old', ownerName: 'Bo', name: 'Rivals' });
    store.model.registerSettlement({ ...settlement('solo', 'solo'), ownerId: 'solo', ownerName: 'Cy', name: 'Solo' });

    const ids = store.listAttackableSettlements('attack').map((s) => s.id).sort();

    expect(ids).toEqual(['rival-old', 'solo']);
  });

  it('listAttackableSettlements leaves friends out of an attack but keeps them for a support', async () => {
    // Regression: the Attack target list offered the player's other settlements, guildmates and peace partners, which the server
    // refuses (CannotAttackFriendlySettlement).
    const store = await loadStoreModule(false);
    store.selectedSettlementId = 'home';
    store.model.registerSettlement(settlement('home', 'home'));
    store.model.registerSettlement({ ...settlement('other-own', 'other-own'), relation: 'mine' });
    store.model.registerSettlement({ ...settlement('guildmate', 'guildmate'), ownerId: 'guildmate', relation: 'guild' });
    store.model.registerSettlement({ ...settlement('peace', 'peace'), ownerId: 'peace', relation: 'treaty' });
    store.model.registerSettlement({ ...settlement('rival', 'rival'), ownerId: 'rival' });

    expect(store.listAttackableSettlements('attack').map((s) => s.id)).toEqual(['rival']);
    expect(store.listAttackableSettlements('support').map((s) => s.id).sort()).toEqual(['guildmate', 'other-own', 'peace', 'rival']);
  });
});

// The ring's army bubbles open the source picker; a field army picked there composes its order in `fieldOrderDraft`, the home garrison
// hands over to the dispatch flow the ring used to start directly.
describe('useWorldStore send picker', () => {
  function army(id: string, overrides: Record<string, unknown> = {}) {
    return {
      id,
      settlementId: 'home-1',
      mission: 'move',
      targetSettlementId: null,
      atHome: false,
      supporting: false,
      position: { q: 10, r: 0 },
      provisions: 100,
      totalSpeed: 2,
      totalUpkeepPerHour: 10,
      stacks: [
        { unit: 'spearman', count: 6 },
        { unit: 'archer', count: 4 },
      ],
      movement: {
        departedAt: '2020-01-01T00:00:00Z',
        path: [{ q: 0, r: 0 }, { q: 10, r: 0 }],
        cumulativeHours: [0, 5],
        edgeHours: [0, 2.5],
        arrivesAt: '2020-01-01T05:00:00Z', // long arrived: standing
        returnPath: [],
        returnCumulativeHours: [],
        returnEdgeHours: [],
        turnAroundAt: '2099-01-01T00:00:00Z',
        returnArrivesAt: '2099-01-02T00:00:00Z',
        isReturning: false,
      },
      ...overrides,
    };
  }

  it('opens aimed at the tapped target, with no source selected and no draft running', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.startDispatch();

    store.openSendPicker({ q: 3, r: -2 });

    expect(store.sendPicker).toEqual({ mission: 'move', coord: { q: 3, r: -2 }, targetSettlementId: null, targetRealmId: null, targetBuildingCoord: null, selectedId: null });
    expect(store.dispatchDraft).toBeNull();
    expect(store.fieldOrderDraft).toBeNull();
  });

  it('home hands over to a dispatch draft with the ring\'s mission and target, and closes the picker', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.openSendPicker({ q: 5, r: 1 }, { mission: 'attack', targetSettlementId: 'enemy-1' });

    store.selectSendSource('home:home-1');

    expect(store.sendPicker).toBeNull();
    expect(store.dispatchDraft?.mission).toBe('attack');
    expect(store.dispatchDraft?.targetSettlementId).toBe('enemy-1');
  });

  // The player's other realm 'other-1': its garrison and field army are sources of the picker like the open realm's.
  function withOtherRealm(store: Awaited<ReturnType<typeof loadStoreModule>>) {
    store.otherRealms = [
      {
        realmId: 'other-1',
        name: 'Vik',
        garrison: [{ unit: 'spearman', count: 5 }],
        garrisonSpots: [LONGHOUSE_SPOT],
        buildings: [],
        availableFood: 123,
      },
    ] as never;
    store.ownArmies = [...store.armies, army('other-army', { settlementId: 'other-1' })] as never;
  }

  it('another realm\'s home sends a move to the garrison spot of the realm that owns the tapped hex, from its own settlement, without changing the open realm', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    withOtherRealm(store);
    store.openSendPicker({ q: 4, r: 2 }, { targetRealmId: 'home-1', targetBuildingCoord: { q: 4, r: 2 } });

    store.selectSendSource('home:other-1');

    expect(store.dispatchDraft).toMatchObject({
      mission: 'move',
      route: [{ q: 4, r: 2 }],
      targetSettlementId: null,
      targetBuildingCoord: null,
      sourceRealmId: 'other-1',
    });
    expect(store.dispatchSource).toMatchObject({ realmId: 'other-1', availableFood: 123, garrison: [{ unit: 'spearman', count: 5 }] });
    expect(store.selectedSettlementId).toBe('home-1');
  });

  it('the owning realm\'s own home is a plain move there', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    withOtherRealm(store);
    store.openSendPicker({ q: 4, r: 2 }, { targetRealmId: 'home-1', targetBuildingCoord: { q: 4, r: 2 } });

    store.selectSendSource('home:home-1');

    expect(store.dispatchDraft).toMatchObject({ mission: 'move', route: [{ q: 4, r: 2 }], sourceRealmId: null });
  });

  it('another realm\'s field army gets a move field order to the garrison spot; the owning realm\'s army a move to the tapped hex', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('own-army')] as never;
    withOtherRealm(store);
    store.openSendPicker({ q: 4, r: 2 }, { targetRealmId: 'home-1', targetBuildingCoord: { q: 1, r: 1 } });

    store.selectSendSource('other-army');
    expect(store.fieldOrderDraft).toMatchObject({
      armyId: 'other-army',
      mission: 'move',
      targetSettlementId: null,
      targetBuildingCoord: null,
      route: [{ q: 1, r: 1 }],
    });

    store.selectSendSource('own-army');
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'own-army', mission: 'move', route: [{ q: 4, r: 2 }], targetSettlementId: null });
  });

  it('home on a plain move plots the tapped hex as the destination', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.openSendPicker({ q: 3, r: -2 });

    store.selectSendSource('home:home-1');

    expect(store.dispatchDraft?.route).toEqual([{ q: 3, r: -2 }]);
  });

  it('a standing army is composed with every unit selected (splittable); a marching one moves whole', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [
      army('standing'),
      army('marching', { movement: { ...army('x').movement, arrivesAt: '2099-01-01T00:00:00Z' } }),
    ] as never;
    store.openSendPicker({ q: 3, r: -2 });

    store.selectSendSource('standing');
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'standing', mission: 'move', route: [{ q: 3, r: -2 }], units: { spearman: 6, archer: 4 } });

    store.selectSendSource('marching');
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'marching', units: null });
    expect(store.sendPicker?.selectedId).toBe('marching');
  });

  it('an attack names its target and leaves the route empty (the server derives the destination)', async () => {
    getSettlementView.mockReset().mockResolvedValue({ buildings: [] });
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('a')] as never;
    store.openSendPicker({ q: 5, r: 1 }, { mission: 'attack', targetSettlementId: 'enemy-1' });

    store.selectSendSource('a');

    expect(store.fieldOrderDraft).toMatchObject({ mission: 'attack', targetSettlementId: 'enemy-1', route: [] });
  });

  it('a retarget moves the target and re-composes the selected army\'s order for it', async () => {
    getSettlementView.mockReset().mockResolvedValue({ buildings: [] });
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('a')] as never;
    store.openSendPicker({ q: 3, r: -2 });
    store.selectSendSource('a');

    store.retargetSendPicker({ q: 7, r: 0 });
    expect(store.sendPicker).toEqual({ mission: 'move', coord: { q: 7, r: 0 }, targetSettlementId: null, targetRealmId: null, targetBuildingCoord: null, selectedId: 'a' });
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'a', mission: 'move', route: [{ q: 7, r: 0 }] });

    store.retargetSendPicker({ q: 5, r: 1 }, { mission: 'attack', targetSettlementId: 'enemy-1' });
    expect(store.sendPicker).toMatchObject({ mission: 'attack', coord: { q: 5, r: 1 }, targetSettlementId: 'enemy-1' });
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'a', mission: 'attack', targetSettlementId: 'enemy-1', route: [] });
  });

  it('a retarget keeps the units the player picked, or drops the army when it cannot go', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('a')] as never;
    store.openSendPicker({ q: 3, r: -2 });
    store.selectSendSource('a');
    store.setFieldOrderUnitCount('spearman', 2);

    store.retargetSendPicker({ q: 7, r: 0 });
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'a', route: [{ q: 7, r: 0 }], units: { spearman: 2, archer: 4 } });

    store.retargetSendPicker({ q: 9, r: 0 }, {}, false);
    expect(store.sendPicker).toMatchObject({ coord: { q: 9, r: 0 }, selectedId: null });
    expect(store.fieldOrderDraft).toBeNull();
  });

  it('a retarget with no army selected only moves the target', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.openSendPicker({ q: 3, r: -2 }, { mission: 'hunt' });

    store.retargetSendPicker({ q: 1, r: 1 });

    expect(store.sendPicker).toEqual({ mission: 'move', coord: { q: 1, r: 1 }, targetSettlementId: null, targetRealmId: null, targetBuildingCoord: null, selectedId: null });
    expect(store.fieldOrderDraft).toBeNull();
  });

  it('unselecting drops the field order but keeps the picker open', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('a')] as never;
    store.openSendPicker({ q: 3, r: -2 });
    store.selectSendSource('a');

    store.selectSendSource(null);

    expect(store.fieldOrderDraft).toBeNull();
    expect(store.sendPicker).not.toBeNull();
  });

  it('closing drops the order it was composing', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('a')] as never;
    store.openSendPicker({ q: 3, r: -2 });
    store.selectSendSource('a');

    store.closeSendPicker();

    expect(store.sendPicker).toBeNull();
    expect(store.fieldOrderDraft).toBeNull();
  });

  it('the unit count is clamped to what the army holds', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.ownArmies = store.armies = [army('a')] as never;
    store.openSendPicker({ q: 3, r: -2 });
    store.selectSendSource('a');

    store.setFieldOrderUnitCount('spearman', 99);
    expect(store.fieldOrderDraft?.units?.spearman).toBe(6);
    store.setFieldOrderUnitCount('spearman', -3);
    expect(store.fieldOrderDraft?.units?.spearman).toBe(0);
  });
});

describe('useWorldStore confirmFieldOrder from the send picker', () => {
  async function composed(mission: 'move' | 'attack' = 'move') {
    const store = await loadStoreModule(false);
    store.selectedSettlementId = 'home-1';
    fieldOrderArmy.mockReset().mockResolvedValue({});
    store.ownArmies = store.armies = [
      {
        id: 'a',
        settlementId: 'home-1',
        mission: 'move',
        targetSettlementId: null,
        atHome: false,
        supporting: false,
        position: { q: 10, r: 0 },
        provisions: 100,
        totalSpeed: 2,
        totalUpkeepPerHour: 10,
        stacks: [
          { unit: 'spearman', count: 6 },
          { unit: 'archer', count: 4 },
        ],
        movement: {
          departedAt: '2020-01-01T00:00:00Z',
          path: [{ q: 0, r: 0 }, { q: 10, r: 0 }],
          cumulativeHours: [0, 5],
          edgeHours: [0, 2.5],
          arrivesAt: '2020-01-01T05:00:00Z',
          returnPath: [],
          returnCumulativeHours: [],
          returnEdgeHours: [],
          turnAroundAt: '2099-01-01T00:00:00Z',
          returnArrivesAt: '2099-01-02T00:00:00Z',
          isReturning: false,
        },
      },
    ] as never;
    if (mission === 'attack') {
      getSettlementView.mockReset().mockResolvedValue({ buildings: [] });
      store.openSendPicker({ q: 5, r: 1 }, { mission: 'attack', targetSettlementId: 'enemy-1' });
    } else {
      store.openSendPicker({ q: 3, r: -2 });
    }
    store.selectSendSource('a');
    return store;
  }

  it('sends the whole army without a units list when every unit is selected', async () => {
    const store = await composed();

    await store.confirmFieldOrder();

    expect(fieldOrderArmy).toHaveBeenCalledWith('a', { destination: { q: 3, r: -2 }, mission: 'move' }, undefined);
    expect(store.fieldOrderDraft).toBeNull();
    expect(store.sendPicker).toBeNull();
  });

  it('splits: only the chosen units leave', async () => {
    const store = await composed();
    store.setFieldOrderUnitCount('archer', 0);
    store.setFieldOrderUnitCount('spearman', 2);

    await store.confirmFieldOrder();

    expect(fieldOrderArmy.mock.calls[0]![1]).toEqual({
      destination: { q: 3, r: -2 },
      mission: 'move',
      units: [{ unit: 'spearman', count: 2 }],
    });
  });

  it('an attack sends the target settlement and the preferred building, not a destination', async () => {
    const store = await composed('attack');
    store.setActiveTargetBuilding({ q: 4, r: 4 });

    await store.confirmFieldOrder();

    expect(fieldOrderArmy.mock.calls[0]![1]).toEqual({
      mission: 'attack',
      targetSettlementId: 'enemy-1',
      targetBuildingCoord: { q: 4, r: 4 },
    });
  });

  it('with no unit left it sends nothing and says so', async () => {
    const store = await composed();
    store.setFieldOrderUnitCount('archer', 0);
    store.setFieldOrderUnitCount('spearman', 0);

    await store.confirmFieldOrder();

    expect(fieldOrderArmy).not.toHaveBeenCalled();
    expect(store.fieldOrderDraft?.error).toBeTruthy();
  });

  it('keeps the order open with the server\'s reason when it is refused', async () => {
    const store = await composed();
    const { ApiError } = await import('../api/client');
    fieldOrderArmy.mockReset().mockRejectedValue(new ApiError(409, { title: 'Refused.', detail: 'x', rejection: 'UnreachableLeg' }));

    await store.confirmFieldOrder();

    expect(store.fieldOrderDraft?.error).toBe("No land route: mountains and wide rivers can't be crossed.");
    expect(store.sendPicker).not.toBeNull();
  });
});

// The send picker lists the garrison and field armies of every realm the player owns: the store keeps them for the realms other than the
// open one, and a dispatch from such a realm's garrison goes to that realm's own settlement.
describe('useWorldStore other realms as send sources', () => {
  // The own-settlements list is an authorized endpoint: the tests that read it run as a logged-in player (the module registry is reset per
  // store load, so the auth store has to be the one loaded after it).
  async function loggedIn() {
    const { useAuthStore } = await import('./auth');
    useAuthStore().user = { id: 'u1', userName: 'ragnar', role: 'player', status: 'active', displayName: null, isPremium: false, preferredLocale: null } as never;
  }

  function summary(id: string, realmId: string, name: string) {
    return { id, realmId, name, mine: true };
  }
  function realmResponse(id: string, name: string, garrison: { unit: string; count: number }[]) {
    return {
      id,
      name,
      garrison,
      garrisonSpots: [{ ...LONGHOUSE_SPOT, stacks: garrison }],
      buildings: [],
      resources: { available: { food: 77 } },
    };
  }

  it('reads the garrison of each other realm, one entry per realm, and skips the open one and its linked members', async () => {
    const store = await loadStoreModule(false);
    await loggedIn();
    store.worldId = 'w1';
    store.selectedSettlementId = 'open';
    listMySettlements.mockReset().mockResolvedValue([
      summary('open', 'open', 'Bjarnoy'),
      summary('open-new', 'open', 'Bjarnoy'),
      summary('far', 'far', 'Vik'),
      summary('far-new', 'far', 'Vik'),
    ]);
    getSettlement.mockReset().mockImplementation(async (id: string) => realmResponse(id, 'Vik', [{ unit: 'spearman', count: 4 }]));
    getVisibleArmies.mockReset();

    await store.refreshOtherRealms();

    expect(getSettlement).toHaveBeenCalledTimes(1);
    expect(getSettlement.mock.calls[0]![0]).toBe('far');
    expect(store.otherRealms).toEqual([
      {
        realmId: 'far',
        name: 'Vik',
        garrison: [{ unit: 'spearman', count: 4 }],
        garrisonSpots: [expect.objectContaining({ kind: 'longhouse' })],
        buildings: [],
        availableFood: 77,
        available: expect.objectContaining({ food: 77 }),
      },
    ]);
    expect(store.sendRealms.map((r) => [r.realmId, r.current])).toEqual([['open', true], ['far', false]]);
    // The armies are not read per realm any more: they come with the one read of the world's armies.
    expect(getVisibleArmies).not.toHaveBeenCalled();
  });

  it("keeps a realm's last snapshot when its read fails, and drops a realm the player no longer has", async () => {
    const store = await loadStoreModule(false);
    await loggedIn();
    store.worldId = 'w1';
    store.selectedSettlementId = 'open';
    listMySettlements.mockReset().mockResolvedValue([summary('a', 'a', 'A'), summary('b', 'b', 'B')]);
    getSettlement.mockReset().mockImplementation(async (id: string) => realmResponse(id, id, [{ unit: 'spearman', count: 1 }]));
    await store.refreshOtherRealms();
    // One read of the player's settlements feeds both the header's realm list and the other-realm snapshots.
    expect(listMySettlements).toHaveBeenCalledTimes(1);
    expect(store.realmList.map((r) => r.id)).toEqual(['a', 'b']);

    getSettlement.mockReset().mockImplementation(async (id: string) => {
      if (id === 'a') throw new Error('boom');
      return realmResponse(id, id, [{ unit: 'spearman', count: 9 }]);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.refreshOtherRealms();
    expect(store.otherRealms.map((r) => [r.realmId, r.garrison[0]!.count])).toEqual([['a', 1], ['b', 9]]);

    listMySettlements.mockReset().mockResolvedValue([summary('b', 'b', 'B')]);
    await store.refreshOtherRealms();
    warn.mockRestore();
    expect(store.otherRealms.map((r) => r.realmId)).toEqual(['b']);
  });

  it('reads nothing for a visitor who is not logged in (the endpoint would 401)', async () => {
    const store = await loadStoreModule(false);
    store.worldId = 'w1';
    store.selectedSettlementId = 'open';
    listMySettlements.mockReset();

    await store.refreshOtherRealms();

    expect(listMySettlements).not.toHaveBeenCalled();
    expect(store.otherRealms).toEqual([]);
  });

  it('reads nothing in demo mode', async () => {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'open';
    listMySettlements.mockReset();

    await store.refreshOtherRealms();

    expect(listMySettlements).not.toHaveBeenCalled();
  });

  it("a dispatch from another realm's garrison posts to that realm's settlement, with that realm's spots, and keeps the open realm", async () => {
    const store = await loadStoreModule(false);
    dispatchArmy.mockReset().mockResolvedValue({});
    getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
    store.worldId = 'w1';
    store.selectedSettlementId = 'open';
    store.hud.garrisonSpots = [];
    store.otherRealms = [
      {
        realmId: 'far',
        name: 'Vik',
        garrison: [{ unit: 'spearman', count: 4 }],
        garrisonSpots: [{ ...LONGHOUSE_SPOT, q: 20, r: 20, stacks: [{ unit: 'spearman', count: 4 }] }],
        buildings: [],
        availableFood: 77,
      },
    ] as never;
    // The refresh after the dispatch is not under test here.
    vi.spyOn(store, 'refreshLiveSettlement').mockResolvedValue();
    store.startDispatchAt({ q: 3, r: 3 }, { sourceRealmId: 'far' });
    store.dispatchDraft!.unitCounts = { spearman: 2 };
    store.dispatchDraft!.provisions = 5;

    await store.confirmDispatch();

    expect(dispatchArmy).toHaveBeenCalledTimes(1);
    expect(dispatchArmy.mock.calls[0]![0]).toBe('far');
    expect(dispatchArmy.mock.calls[0]![1].from).toEqual([{ spot: { q: 20, r: 20 }, units: [{ unit: 'spearman', count: 2 }] }]);
    expect(store.selectedSettlementId).toBe('open');
  });

  it('refuses a dispatch whose source realm is gone instead of sending it from the open realm', async () => {
    const store = await loadStoreModule(false);
    dispatchArmy.mockReset().mockResolvedValue({});
    store.selectedSettlementId = 'open';
    store.startDispatchAt({ q: 3, r: 3 }, { sourceRealmId: 'gone' });
    store.dispatchDraft!.unitCounts = { spearman: 2 };

    await store.confirmDispatch();

    expect(dispatchArmy).not.toHaveBeenCalled();
    expect(store.dispatchDraft!.error).not.toBeNull();
  });
});

describe('useWorldStore renameSettlement', () => {
  function register(store: Awaited<ReturnType<typeof loadStoreModule>>) {
    store.model.registerSettlement({
      id: 'settlement-1',
      ownerId: 'player-1',
      ownerName: 'Astrid',
      name: "Astrid's realm",
      q: 0,
      r: 0,
      level: 1,
      resources: { wood: 0, stone: 0, food: 0, iron: 0 },
      rates: { wood: 0, stone: 0, food: 0, iron: 0 },
      foundedAt: Date.now(),
    });
    store.selectedSettlementId = 'settlement-1';
    store.ownerId = 'player-1';
    store.syncHud();
  }

  it('live: puts the name to the backend and shows the name it stored, in the model and the bar', async () => {
    renameSettlement.mockReset().mockResolvedValue({ name: 'Nyhavn' });
    const store = await loadStoreModule(false);
    register(store);

    await store.renameSettlement('  Nyhavn ');

    expect(renameSettlement).toHaveBeenCalledWith('settlement-1', 'Nyhavn', 'player-1');
    expect(store.model.getSettlement('settlement-1')?.name).toBe('Nyhavn');
    expect(store.hud.settlementName).toBe('Nyhavn');
  });

  it('live: a refusal propagates and leaves the name alone', async () => {
    renameSettlement.mockReset().mockRejectedValue(new Error('nope'));
    const store = await loadStoreModule(false);
    register(store);

    await expect(store.renameSettlement('Nyhavn')).rejects.toThrow('nope');
    expect(store.hud.settlementName).toBe("Astrid's realm");
  });

  it('demo: renames the local model without a backend call', async () => {
    renameSettlement.mockReset();
    const store = await loadStoreModule(true);
    register(store);

    await store.renameSettlement(' Nyhavn ');

    expect(renameSettlement).not.toHaveBeenCalled();
    expect(store.hud.settlementName).toBe('Nyhavn');
  });
});

// "Send settlers" / "Land here" / "Settle here" / "Set up camp": the store starts the founding from whoever can do it.
describe('useWorldStore startFoundingAt', () => {
  const GONE = '2020-01-01T05:00:00Z'; // long arrived: standing
  function field(id: string, stacks: { unit: string; count: number }[], overrides: Record<string, unknown> = {}) {
    return {
      id,
      settlementId: 'home-1',
      mission: 'move',
      targetSettlementId: null,
      atHome: false,
      supporting: false,
      position: { q: 10, r: 0 },
      provisions: 100,
      loot: { wood: 0, stone: 0, food: 0, iron: 0 },
      totalSpeed: 2,
      totalUpkeepPerHour: 10,
      stacks,
      movement: {
        departedAt: '2020-01-01T00:00:00Z',
        path: [{ q: 0, r: 0 }, { q: 10, r: 0 }],
        cumulativeHours: [0, 5],
        edgeHours: [0, 2.5],
        arrivesAt: GONE,
        returnPath: [],
        returnCumulativeHours: [],
        returnEdgeHours: [],
        turnAroundAt: '2099-01-01T00:00:00Z',
        returnArrivesAt: '2099-01-02T00:00:00Z',
        isReturning: false,
      },
      ...overrides,
    };
  }
  const SETTLERS = [{ unit: 'settler', count: 6 }, { unit: 'spearman', count: 3 }];
  const NO_STOCK = { wood: 0, stone: 0, food: 0, iron: 0 };

  async function setup() {
    const store = await loadStoreModule(true);
    store.selectedSettlementId = 'home-1';
    store.hud.garrison = [];
    store.hud.available = { ...NO_STOCK };
    return store;
  }

  it('one realm garrison with five settlers starts its dispatch form directly', async () => {
    const store = await setup();
    store.hud.garrison = [{ unit: 'settler', count: 7 }];

    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    expect(store.sendPicker).toBeNull();
    expect(store.dispatchDraft).toMatchObject({ mission: 'found', route: [{ q: 3, r: 1 }], sourceRealmId: null, unitCounts: { settler: 5 } });
  });

  it('a lone other realm with the settlers starts from that realm', async () => {
    const store = await setup();
    store.otherRealms = [
      { realmId: 'other-1', name: 'Vik', garrison: [{ unit: 'settler', count: 5 }], garrisonSpots: [], buildings: [], availableFood: 10, available: { ...NO_STOCK }, armies: [] },
    ] as never;

    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    expect(store.dispatchDraft).toMatchObject({ mission: 'found', sourceRealmId: 'other-1' });
  });

  it('a lone field army with the settlers opens the picker with it selected, every unit chosen', async () => {
    const store = await setup();
    store.armies = [field('walker', SETTLERS)] as never;
    store.ownArmies = store.armies;

    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    expect(store.sendPicker).toMatchObject({ mission: 'found', selectedId: 'walker' });
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'walker', mission: 'found', route: [{ q: 3, r: 1 }], units: { settler: 6, spearman: 3 } });
  });

  it('a marching army goes whole', async () => {
    const store = await setup();
    store.armies = [field('walker', SETTLERS, { movement: { ...field('x', []).movement, arrivesAt: '2099-01-01T00:00:00Z' } })] as never;
    store.ownArmies = store.armies;

    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'walker', units: null });
  });

  it('two sources open the picker for the mission without choosing', async () => {
    const store = await setup();
    store.hud.garrison = [{ unit: 'settler', count: 5 }];
    store.armies = [field('walker', SETTLERS)] as never;
    store.ownArmies = store.armies;

    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    expect(store.sendPicker).toMatchObject({ mission: 'found', coord: { q: 3, r: 1 }, selectedId: null });
    expect(store.dispatchDraft).toBeNull();
    expect(store.fieldOrderDraft).toBeNull();
  });

  it('an army standing on the hex takes it over the other sources', async () => {
    const store = await setup();
    store.hud.garrison = [{ unit: 'settler', count: 5 }];
    store.armies = [field('here', SETTLERS), field('elsewhere', SETTLERS, { position: { q: 20, r: 0 }, movement: { ...field('x', []).movement, path: [{ q: 0, r: 0 }, { q: 20, r: 0 }] } })] as never;
    store.ownArmies = store.armies;

    store.startFoundingAt({ q: 10, r: 0 }, 'found');

    expect(store.sendPicker?.selectedId).toBe('here');
    expect(store.fieldOrderDraft).toMatchObject({ armyId: 'here', route: [{ q: 10, r: 0 }] });
  });

  it('an army without a home, or one with fewer than five settlers, is no source', async () => {
    const store = await setup();
    store.hud.garrison = [{ unit: 'settler', count: 5 }];
    store.armies = [field('homeless', SETTLERS, { settlementId: null }), field('few', [{ unit: 'settler', count: 4 }])] as never;
    store.ownArmies = store.armies;

    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    expect(store.dispatchDraft).toMatchObject({ mission: 'found' });
    expect(store.sendPicker).toBeNull();
  });

  it('a camp needs the builders and its cost: at home in the stock, in a field army in its loot', async () => {
    const store = await setup();
    store.hud.garrison = [{ unit: 'campbuilder', count: 2 }];
    store.hud.available = { wood: 199, stone: 100, food: 0, iron: 0 };
    store.armies = [
      field('poor', [{ unit: 'campbuilder', count: 2 }]),
      field('rich', [{ unit: 'campbuilder', count: 2 }], { loot: { wood: 200, stone: 100, food: 0, iron: 0 } }),
    ] as never;
    store.ownArmies = store.armies;

    store.startFoundingAt({ q: 3, r: 1 }, 'setupcamp');

    expect(store.sendPicker).toMatchObject({ mission: 'setupcamp', selectedId: 'rich' });
    expect(store.fieldOrderDraft).toMatchObject({ mission: 'setupcamp', route: [{ q: 3, r: 1 }], units: { campbuilder: 2 } });
  });

  it('settlers cannot be trimmed below five, camp builders below two', async () => {
    const store = await setup();
    store.armies = [field('walker', SETTLERS)] as never;
    store.ownArmies = store.armies;
    store.startFoundingAt({ q: 3, r: 1 }, 'found');

    store.setFieldOrderUnitCount('settler', 1);
    store.setFieldOrderUnitCount('spearman', 1);

    expect(store.fieldOrderDraft?.units).toEqual({ settler: 5, spearman: 1 });

    store.setFieldOrderUnitCount('settler', 99);
    expect(store.fieldOrderDraft?.units?.settler).toBe(6);
  });

  it('confirming sends the found order with the chosen units', async () => {
    fieldOrderArmy.mockReset().mockResolvedValue({});
    const store = await setup();
    store.armies = [field('walker', SETTLERS)] as never;
    store.ownArmies = store.armies;
    store.startFoundingAt({ q: 3, r: 1 }, 'found');
    store.setFieldOrderUnitCount('spearman', 0);

    await store.confirmFieldOrder();

    expect(fieldOrderArmy).toHaveBeenCalledWith(
      'walker',
      { destination: { q: 3, r: 1 }, mission: 'found', units: [{ unit: 'settler', count: 6 }] },
      undefined,
    );
  });
});

// "Move on" on the army panel composes a plain move; an army that holds settlers or camp builders can switch it to a founding or a camp.
describe('useWorldStore setFieldOrderMission', () => {
  const standing = {
    id: 'walker',
    settlementId: 'home-1',
    mission: 'move',
    targetSettlementId: null,
    atHome: false,
    supporting: false,
    position: { q: 10, r: 0 },
    loot: { wood: 200, stone: 100, food: 0, iron: 0 },
    movement: {
      departedAt: '2020-01-01T00:00:00Z',
      path: [{ q: 0, r: 0 }, { q: 10, r: 0 }],
      cumulativeHours: [0, 5],
      edgeHours: [0, 2.5],
      arrivesAt: '2020-01-01T05:00:00Z',
      returnPath: [],
      returnCumulativeHours: [],
      returnEdgeHours: [],
      turnAroundAt: '2099-01-01T00:00:00Z',
      returnArrivesAt: '2099-01-02T00:00:00Z',
      isReturning: false,
    },
  };

  it('keeps the route and lifts the split to five settlers when switching to Settle, and back to a plain move', async () => {
    const store = await loadStoreModule(true);
    store.armies = [{ ...standing, stacks: [{ unit: 'settler', count: 8 }, { unit: 'spearman', count: 6 }] }] as never;
    store.ownArmies = store.armies;
    store.startFieldOrder('walker');
    store.addFieldOrderWaypoint({ q: 11, r: 0 });
    store.fieldOrderDraft!.units = { settler: 2, spearman: 6 };

    store.setFieldOrderMission('found');

    expect(store.fieldOrderDraft).toMatchObject({ mission: 'found', route: [{ q: 11, r: 0 }], units: { settler: 5, spearman: 6 } });
    store.setFieldOrderUnitCount('settler', 1);
    expect(store.fieldOrderDraft!.units!.settler).toBe(5);

    store.setFieldOrderMission('move');
    expect(store.fieldOrderDraft).toMatchObject({ mission: 'move', route: [{ q: 11, r: 0 }] });
  });

  it('switches to Set up camp only for an army with two builders and a camp cost in its loot', async () => {
    const store = await loadStoreModule(true);
    store.armies = [
      { ...standing, id: 'camp', stacks: [{ unit: 'campbuilder', count: 3 }] },
      { ...standing, id: 'poor', stacks: [{ unit: 'campbuilder', count: 3 }], loot: { wood: 10, stone: 0, food: 0, iron: 0 } },
    ] as never;
    store.ownArmies = store.armies;

    store.startFieldOrder('camp');
    store.setFieldOrderMission('setupcamp');
    expect(store.fieldOrderDraft!.mission).toBe('setupcamp');
    expect(store.fieldOrderDraft!.units).toBeNull();

    store.startFieldOrder('poor');
    store.setFieldOrderMission('setupcamp');
    expect(store.fieldOrderDraft!.mission).toBe('move');
  });

  it('ignores Settle for an army without five settlers', async () => {
    const store = await loadStoreModule(true);
    store.armies = [{ ...standing, stacks: [{ unit: 'settler', count: 4 }] }] as never;
    store.ownArmies = store.armies;
    store.startFieldOrder('walker');

    store.setFieldOrderMission('found');

    expect(store.fieldOrderDraft!.mission).toBe('move');
  });
});

describe('useWorldStore push stream', () => {
  async function started() {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    const store = await loadStoreModule(false);
    const { useConnectionStatusStore } = await import('./connectionStatus');
    const refreshes = {
      armies: vi.spyOn(store, 'refreshArmies').mockResolvedValue(undefined),
      settlement: vi.spyOn(store, 'refreshLiveSettlement').mockResolvedValue(undefined),
      otherRealms: vi.spyOn(store, 'refreshOtherRealms').mockResolvedValue(undefined),
      rivalSettlements: vi.spyOn(store, 'refreshRivalSettlements').mockResolvedValue(undefined),
      ownBuildings: vi.spyOn(store, 'refreshOwnBuildings').mockResolvedValue(undefined),
      claimHolders: vi.spyOn(store, 'refreshClaimHolders').mockResolvedValue(undefined),
      trade: vi.spyOn(store, 'refreshTradeAsync').mockResolvedValue(undefined),
      camps: vi.spyOn(store, 'refreshCampStates').mockResolvedValue(undefined),
      renown: vi.spyOn(store, 'refreshRenown').mockResolvedValue(undefined),
    };
    vi.spyOn(store, 'fetchFogMask').mockResolvedValue(undefined);
    vi.spyOn(store, 'fetchFogOverview').mockResolvedValue(undefined);
    const { useReportsStore } = await import('./reports');
    const reportsRefresh = vi.spyOn(useReportsStore(), 'refresh').mockResolvedValue(undefined);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';
    store.startEventStream();
    const options = openEventStream.mock.calls[0][0] as {
      worldId: string;
      ownerId: string;
      onEvent: (kind: string) => void;
      onConnected: () => void;
      onConnectFailed: (err: unknown) => void;
    };
    return { store, options, refreshes, reportsRefresh, connection: useConnectionStatusStore(), warn };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens the stream for the current world and owner', async () => {
    const { options, warn } = await started();
    expect(options.worldId).toBe('world-1');
    expect(options.ownerId).toBe('player-1');
    warn.mockRestore();
  });

  it.each([
    ['armies', 'armies'],
    ['foreignArmies', 'armies'],
    ['renown', 'renown'],
    ['trade', 'trade'],
    ['worldSettlements', 'rivalSettlements'],
    ['claims', 'claimHolders'],
    ['camps', 'camps'],
  ] as const)('a %s event refreshes only %s', async (kind, target) => {
    const { options, refreshes, reportsRefresh, warn } = await started();
    options.onEvent(kind);
    await vi.advanceTimersByTimeAsync(500);
    for (const [name, spy] of Object.entries(refreshes)) {
      expect(spy, name).toHaveBeenCalledTimes(name === target ? 1 : 0);
    }
    expect(reportsRefresh).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // The push storm at scale: every island event used to make each client read five endpoints, now each kind reads only its own.
  describe('reads per event', () => {
    async function readsAfter(kind: string) {
      const { options, refreshes, warn } = await started();
      for (const spy of Object.values(refreshes)) if ('mockRestore' in spy) spy.mockRestore();
      listSettlements.mockReset().mockResolvedValue([]);
      listRivalBuildings.mockReset().mockResolvedValue([]);
      listOwnBuildings.mockReset().mockResolvedValue([]);
      listOwnBuildOrders.mockReset().mockResolvedValue([]);
      getClaimHolders.mockReset().mockResolvedValue({ holders: [] });
      options.onEvent(kind);
      await vi.advanceTimersByTimeAsync(500);
      warn.mockRestore();
      return {
        settlements: listSettlements.mock.calls.length,
        rival: listRivalBuildings.mock.calls.length,
        ownBuildings: listOwnBuildings.mock.calls.length,
        ownOrders: listOwnBuildOrders.mock.calls.length,
        claimHolders: getClaimHolders.mock.calls.length,
      };
    }

    it('a worldSettlements event reads the settlements and the rival buildings only', async () => {
      expect(await readsAfter('worldSettlements')).toEqual({ settlements: 1, rival: 1, ownBuildings: 0, ownOrders: 0, claimHolders: 0 });
    });

    it('a settlement event also reads the own buildings and build orders, not the rivals or claim holders', async () => {
      const reads = await readsAfter('settlement');
      expect(reads).toMatchObject({ settlements: 0, rival: 0, ownBuildings: 1, ownOrders: 1, claimHolders: 0 });
    });

    it('a claims event reads the claim holders only', async () => {
      expect(await readsAfter('claims')).toEqual({ settlements: 0, rival: 0, ownBuildings: 0, ownOrders: 0, claimHolders: 1 });
    });

    it('resync reads all of them', async () => {
      expect(await readsAfter('resync')).toEqual({ settlements: 1, rival: 1, ownBuildings: 1, ownOrders: 1, claimHolders: 1 });
    });
  });

  it('a settlement event refreshes the own realm and the other realms, nothing else', async () => {
    const { options, refreshes, reportsRefresh, warn } = await started();
    options.onEvent('settlement');
    await vi.advanceTimersByTimeAsync(500);
    for (const [name, spy] of Object.entries(refreshes)) {
      expect(spy, name).toHaveBeenCalledTimes(name === 'settlement' || name === 'otherRealms' || name === 'ownBuildings' ? 1 : 0);
    }
    expect(reportsRefresh).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // Regression: hud.renown was only loaded by the Town Square modal, so the map's founding bubble stayed on
  // "Checking your renown…" for anyone who had not opened it. The stream's resync on connect loads it now (no poll).
  it('the stream loads the renown so the founding lock does not stay unknown', async () => {
    const { options, refreshes, warn } = await started();
    options.onEvent('resync');
    await vi.advanceTimersByTimeAsync(500);
    expect(refreshes.renown).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a reports event reloads the reports', async () => {
    const { options, reportsRefresh, warn } = await started();
    options.onEvent('reports');
    await vi.advanceTimersByTimeAsync(500);
    expect(reportsRefresh).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a burst of the same event is one refresh', async () => {
    const { options, refreshes, warn } = await started();
    for (let i = 0; i < 5; i++) options.onEvent('trade');
    await vi.advanceTimersByTimeAsync(500);
    expect(refreshes.trade).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('resync refreshes everything', async () => {
    const { store, options, refreshes, reportsRefresh, warn } = await started();
    options.onEvent('resync');
    await vi.advanceTimersByTimeAsync(500);
    for (const [name, spy] of Object.entries(refreshes)) expect(spy, name).toHaveBeenCalledTimes(1);
    expect(reportsRefresh).toHaveBeenCalledTimes(1);
    expect(store.fetchFogMask).toHaveBeenCalled();
    expect(store.fetchFogOverview).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('an event that arrives while its refresh runs triggers one more refresh', async () => {
    const { store, options, refreshes, warn } = await started();
    let finish!: () => void;
    refreshes.trade.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    options.onEvent('trade');
    await vi.advanceTimersByTimeAsync(500);
    expect(refreshes.trade).toHaveBeenCalledTimes(1);
    options.onEvent('trade');
    await vi.advanceTimersByTimeAsync(500);
    expect(refreshes.trade).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshes.trade).toHaveBeenCalledTimes(2);
    store.stopEventStream();
    warn.mockRestore();
  });

  it('reports the stream health under the key stream', async () => {
    const { options, connection, warn } = await started();
    const failure = new Error('down');
    options.onConnectFailed(failure);
    expect(connection.issues.stream?.error).toBe(failure);
    options.onConnected();
    expect(connection.issues.stream).toBeUndefined();
    warn.mockRestore();
  });

  it('stopEventStream closes the stream and clears its health', async () => {
    const { store, options, connection, refreshes, warn } = await started();
    options.onConnectFailed(new Error('down'));
    store.stopEventStream();
    expect(closeEventStream).toHaveBeenCalledTimes(1);
    expect(connection.issues.stream).toBeUndefined();
    options.onEvent('trade');
    await vi.advanceTimersByTimeAsync(500);
    expect(refreshes.trade).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('startHudSync opens the stream and stopHudSync closes it; nothing is read on a timer', async () => {
    const { store, refreshes, warn } = await started();
    store.stopEventStream();
    openEventStream.mockClear();
    store.startHudSync();
    expect(openEventStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    for (const [name, spy] of Object.entries(refreshes)) expect(spy, name).not.toHaveBeenCalled();
    expect(store.fetchFogMask).not.toHaveBeenCalled();
    expect(store.fetchFogOverview).not.toHaveBeenCalled();
    store.stopHudSync();
    expect(closeEventStream).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('startHudSync with a view to wait for opens the stream once it settles, and not at all after a stop', async () => {
    const { store, warn } = await started();
    store.stopEventStream();
    openEventStream.mockClear();
    let framed!: () => void;
    store.startHudSync(new Promise<void>((resolve) => (framed = resolve)));
    await vi.advanceTimersByTimeAsync(0);
    expect(openEventStream).not.toHaveBeenCalled();
    framed();
    await vi.advanceTimersByTimeAsync(0);
    expect(openEventStream).toHaveBeenCalledTimes(1);

    store.stopHudSync();
    openEventStream.mockClear();
    let late!: () => void;
    store.startHudSync(new Promise<void>((resolve) => (late = resolve)));
    store.stopHudSync();
    late();
    await vi.advanceTimersByTimeAsync(0);
    expect(openEventStream).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a fog event refetches the fog window, the fog overview, the rival settlements and the claim holders, nothing else', async () => {
    const { store, options, refreshes, reportsRefresh, warn } = await started();
    options.onEvent('fog');
    await vi.advanceTimersByTimeAsync(500);
    expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
    expect(store.fetchFogOverview).toHaveBeenCalledTimes(1);
    // Rival buildings and claim holders are filtered to explored ground, which the fog event says has changed.
    for (const [name, spy] of Object.entries(refreshes)) {
      expect(spy, name).toHaveBeenCalledTimes(name === 'rivalSettlements' || name === 'claimHolders' ? 1 : 0);
    }
    expect(reportsRefresh).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('an armies event also refetches the fog overview and window, a foreignArmies event neither', async () => {
    const { store, options, warn } = await started();
    options.onEvent('foreignArmies');
    await vi.advanceTimersByTimeAsync(500);
    expect(store.fetchFogOverview).not.toHaveBeenCalled();
    expect(store.fetchFogMask).not.toHaveBeenCalled();
    options.onEvent('armies');
    await vi.advanceTimersByTimeAsync(500);
    expect(store.fetchFogOverview).toHaveBeenCalledTimes(1);
    // The trail timer may have fired before the server flipped the leg's last hex: the event asks again (and reruns when busy).
    expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
    expect(store.fetchFogMask).toHaveBeenCalledWith(true);
    warn.mockRestore();
  });

  describe('the fog trail timer', () => {
    const T0 = Date.parse('2026-01-01T00:00:00Z');

    // A 4-hex walk of one hour: with no schedule the edges are crossed at the midpoints, +10, +30 and +50 minutes.
    function walker(extra: Record<string, unknown> = {}) {
      return {
        id: 'a1',
        atHome: false,
        supporting: false,
        movement: {
          path: [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }],
          departedAt: new Date(T0).toISOString(),
          arrivesAt: new Date(T0 + 3_600_000).toISOString(),
        },
        ...extra,
      };
    }

    async function armed() {
      const ctx = await started();
      vi.setSystemTime(T0);
      ctx.store.startHudSync();
      ctx.store.fogWindow = ORIGIN_WINDOW as never;
      ctx.store.ownArmies = [walker()] as never;
      (ctx.store.fetchFogMask as ReturnType<typeof vi.fn>).mockClear();
      return ctx;
    }

    it('refetches the fog window at the next edge crossing of an own army, then at the one after', async () => {
      const { store, warn } = await armed();
      store.armFogTrailTimer();
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(store.fetchFogMask).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
      store.armFogTrailTimer();
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(2);
      store.stopHudSync();
      warn.mockRestore();
    });

    it('refetches a moment after the crossing, not at it', async () => {
      const { store, warn } = await armed();
      store.armFogTrailTimer();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(store.fetchFogMask).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
      store.stopHudSync();
      warn.mockRestore();
    });

    it('fires at the crossing on server time when the client clock runs ahead', async () => {
      const { store, warn } = await armed();
      // The client clock is 5 minutes ahead of the server: the first crossing (server +10 min) is 15 minutes away, not 10.
      const { noteServerTime, resetServerClock } = await import('../lib/time/serverClock');
      noteServerTime(T0 - 5 * 60_000, T0);
      store.armFogTrailTimer();
      await vi.advanceTimersByTimeAsync(14 * 60_000);
      expect(store.fetchFogMask).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
      resetServerClock();
      store.stopHudSync();
      warn.mockRestore();
    });

    it('keeps at least one second between two refetches', async () => {
      const { store, warn } = await armed();
      // Two crossings 500 ms apart (+250 ms and +750 ms).
      store.ownArmies = [walker({
        movement: {
          path: [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }],
          departedAt: new Date(T0).toISOString(),
          arrivesAt: new Date(T0 + 1000).toISOString(),
        },
      })] as never;
      store.armFogTrailTimer();
      // The first crossing (+250 ms) is fetched 250 ms after it, at +500 ms.
      await vi.advanceTimersByTimeAsync(600);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
      store.armFogTrailTimer();
      // The second (+750 ms, fetched at +1000 ms) waits for the one-second gap: +1500 ms.
      await vi.advanceTimersByTimeAsync(600);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(400);
      expect(store.fetchFogMask).toHaveBeenCalledTimes(2);
      store.stopHudSync();
      warn.mockRestore();
    });

    it('is re-armed by refreshArmies', async () => {
      const { store, refreshes, warn } = await armed();
      refreshes.armies.mockRestore();
      store.selectedSettlementId = 'open';
      const armSpy = vi.spyOn(store, 'armFogTrailTimer');
      getVisibleArmies.mockReset().mockResolvedValue(NO_ARMIES);
      await store.refreshArmies();
      expect(armSpy).toHaveBeenCalled();
      store.stopHudSync();
      warn.mockRestore();
    });

    it('arms nothing for an army that stays at home, a leg outside the window or after stopHudSync', async () => {
      const { store, warn } = await armed();
      store.ownArmies = [walker({ atHome: true })] as never;
      store.armFogTrailTimer();
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(store.fetchFogMask).not.toHaveBeenCalled();

      store.ownArmies = [walker()] as never;
      store.armFogTrailTimer();
      store.stopHudSync();
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(store.fetchFogMask).not.toHaveBeenCalled();
      store.armFogTrailTimer();
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(store.fetchFogMask).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  it('opens no stream in demo mode', async () => {
    const store = await loadStoreModule(true);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';
    store.startEventStream();
    expect(openEventStream).not.toHaveBeenCalled();
  });
});

describe('useWorldStore island subscription', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function liveStore() {
    const store = await loadStoreModule(false);
    store.worldId = 'world-1';
    store.ownerId = 'player-1';
    store.resetPerWorldCaches();
    store.worldId = 'world-1';
    store.ownerId = 'player-1';
    // Two islands far apart; the camera frames one at a time.
    store.model.setIslands([
      { id: 'near', name: 'Near', q: 0, r: 0 },
      { id: 'far', name: 'Far', q: 100000, r: 0 },
    ]);
    store.myRealms = [{ islandId: 'own-island' } as never];
    listSettlements.mockReset().mockResolvedValue([]);
    listRivalBuildings.mockReset().mockResolvedValue([]);
    return store;
  }

  const frameOn = (x: number, y: number) => ({ camera: { x, y, zoom: 1 }, viewport: { width: 800, height: 600 } });

  type StreamOptions = { islands: string[]; onEvent: (kind: string) => void };
  const lastOptions = () => openEventStream.mock.calls.at(-1)![0] as StreamOptions;

  it('opens the stream and reads with the own islands, then opens a new stream when a new island comes into view', async () => {
    vi.useFakeTimers();
    const store = await liveStore();
    store.startEventStream();
    expect(lastOptions().islands).toEqual(['own-island']);

    await store.refreshWorldSettlements();
    expect(listSettlements).toHaveBeenLastCalledWith('world-1', 'player-1', ['own-island']);
    expect(listRivalBuildings).toHaveBeenLastCalledWith('world-1', 'player-1', ['own-island']);

    // The first frame of the world is noted at once (the stream is replaced without waiting for the debounce).
    store.noteCameraView(frameOn(84, 22));
    expect(openEventStream).toHaveBeenCalledTimes(2);
    expect(lastOptions().islands).toEqual(['near', 'own-island']);

    // The same island again changes nothing.
    store.noteCameraView(frameOn(84, 22));
    vi.advanceTimersByTime(1000);
    expect(openEventStream).toHaveBeenCalledTimes(2);

    await store.refreshWorldSettlements();
    expect(listSettlements).toHaveBeenLastCalledWith('world-1', 'player-1', ['near', 'own-island']);
    store.stopEventStream();
  });

  it('takes the first camera frame at once and debounces the later ones', async () => {
    vi.useFakeTimers();
    const store = await liveStore();
    store.noteCameraView(frameOn(84, 22));
    expect(store.subscribedIslands()).toEqual(['near', 'own-island']);

    store.noteCameraView(frameOn(100000 * 64, 22));
    store.noteCameraView(frameOn(84, 22));
    store.noteCameraView(frameOn(84, 22));
    vi.advanceTimersByTime(999);
    expect(store.subscribedIslands()).toEqual(['near', 'own-island']);
  });

  it('opens the stream for a grown island set before closing the old one and answers its resync with the world settlements, camps and claim holders only', async () => {
    vi.useFakeTimers();
    const store = await liveStore();
    const full = vi.spyOn(store, 'refreshArmies').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshLiveSettlement').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshOtherRealms').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshTradeAsync').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshCampStates').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshRenown').mockResolvedValue(undefined);
    vi.spyOn(store, 'fetchFogMask').mockResolvedValue(undefined);
    vi.spyOn(store, 'fetchFogOverview').mockResolvedValue(undefined);
    const { useReportsStore } = await import('./reports');
    vi.spyOn(useReportsStore(), 'refresh').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshOwnBuildings').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshClaimHolders').mockResolvedValue(undefined);
    const settlements = vi.spyOn(store, 'refreshRivalSettlements').mockResolvedValue(undefined);
    const claimHolders = vi.spyOn(store, 'refreshClaimHolders').mockResolvedValue(undefined);
    const closes: string[] = [];
    openEventStream.mockImplementation((o: StreamOptions) => ({ close: () => closes.push(o.islands.join(',')) }));
    store.startEventStream();
    const first = lastOptions();
    first.onEvent('resync');
    await vi.advanceTimersByTimeAsync(300);
    settlements.mockClear();
    claimHolders.mockClear();
    full.mockClear();

    store.noteCameraView(frameOn(84, 22));
    const second = lastOptions();
    expect(second.islands).toEqual(['near', 'own-island']);
    // The old stream stays open until the new one has delivered its first event.
    expect(closes).toEqual([]);
    second.onEvent('resync');
    expect(closes).toEqual(['own-island']);
    await vi.advanceTimersByTimeAsync(300);
    expect(settlements).toHaveBeenCalledTimes(1);
    expect(claimHolders).toHaveBeenCalledTimes(1);
    expect(full).not.toHaveBeenCalled();

    // A later resync of that stream (after a drop and reconnect) refetches everything.
    second.onEvent('resync');
    await vi.advanceTimersByTimeAsync(300);
    expect(full).toHaveBeenCalled();
    store.stopEventStream();
  });

  it('keeps the full refresh for the first stream of a page and for a reconnect', async () => {
    vi.useFakeTimers();
    const store = await liveStore();
    const full = vi.spyOn(store, 'refreshArmies').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshLiveSettlement').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshOtherRealms').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshTradeAsync').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshCampStates').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshRenown').mockResolvedValue(undefined);
    vi.spyOn(store, 'fetchFogMask').mockResolvedValue(undefined);
    vi.spyOn(store, 'fetchFogOverview').mockResolvedValue(undefined);
    const { useReportsStore } = await import('./reports');
    vi.spyOn(useReportsStore(), 'refresh').mockResolvedValue(undefined);
    vi.spyOn(store, 'refreshWorldSettlements').mockResolvedValue(undefined);
    store.startEventStream();
    lastOptions().onEvent('resync');
    await vi.advanceTimersByTimeAsync(300);
    expect(full).toHaveBeenCalledTimes(1);
    lastOptions().onEvent('resync');
    await vi.advanceTimersByTimeAsync(300);
    expect(full).toHaveBeenCalledTimes(2);
    store.stopEventStream();
  });

  it('forgets the shown islands when the world changes', async () => {
    vi.useFakeTimers();
    const store = await liveStore();
    store.noteCameraView(frameOn(84, 22));
    expect(store.subscribedIslands()).toEqual(['near', 'own-island']);
    store.resetPerWorldCaches();
    store.myRealms = [];
    expect(store.subscribedIslands()).toEqual([]);
  });
});
