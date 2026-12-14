// Simulated players: setup (register, premium, found, targets), the poll loop and the build burst.
//
// Routes and shapes were read from the backend, not guessed (file:line in README.md's "Verified against" list).
import { containsGuid } from './api.mjs';
import { pool, randomHex, seededRandom, sleep } from './util.mjs';

const API = '/api/v1';
export const BUILDS_LABEL = 'POST /settlements/{id}/builds';
export const STEADY_LABEL = 'builds-steady';

// ---------------------------------------------------------------------------------------------- admin / world

export async function loginAdmin(api, stack) {
  const res = await api.call({
    method: 'POST',
    path: `${API}/auth/login`,
    body: { userName: stack.adminUser, password: stack.adminPassword },
    wantBody: true,
  });
  if (res.status !== 200 || !res.json?.accessToken) {
    throw new Error(`admin login failed: ${res.status} ${res.error ?? res.text.slice(0, 200)}`);
  }
  return res.json.accessToken;
}

/** The first joinable world: `/worlds/joinable` (JoinableWorldResponse), else `/worlds` (WorldSummaryResponse). */
export async function pickWorld(api, adminToken) {
  for (const route of ['/worlds/joinable', '/worlds']) {
    const res = await api.call({ path: `${API}${route}`, token: adminToken, wantBody: true });
    if (res.status === 200 && Array.isArray(res.json)) {
      const world = res.json.find((w) => w.joinable !== false && w.hidden !== true) ?? null;
      if (world) return { id: world.id, name: world.name, freeSlots: world.freeSlots ?? null };
    }
  }
  throw new Error('no joinable world found (is the stack up and the default world seeded?)');
}

/**
 * Creates `count` worlds through POST /admin/worlds (202, generated in the background) and waits until each is 'active'
 * and listed as joinable. Throws with the world's creationError, or on timeout.
 */
export async function createWorlds(api, adminToken, { count, radius, maxPlayers, runId, timeoutMs = 600_000, log = () => {} }) {
  const created = [];
  for (let i = 0; i < count; i++) {
    const body = { name: `Bench ${runId} ${i + 1}`, maxPlayers };
    if (radius) body.radius = radius;
    const res = await api.call({ method: 'POST', path: `${API}/admin/worlds`, token: adminToken, body, wantBody: true });
    if (res.status !== 202 || !res.json?.id) {
      throw new Error(`create world ${i + 1} failed: ${res.status} ${res.error ?? res.text.slice(0, 300)}`);
    }
    created.push({ id: res.json.id, name: res.json.name });
  }
  log(`created ${count} world(s), waiting for map generation`);
  const deadline = Date.now() + timeoutMs;
  const ready = new Map();
  while (ready.size < created.length) {
    if (Date.now() > deadline) {
      const waiting = created.filter((w) => !ready.has(w.id)).map((w) => w.name);
      throw new Error(`worlds not ready after ${Math.round(timeoutMs / 1000)} s: ${waiting.join(', ')}`);
    }
    await sleep(2000);
    const list = await api.call({ path: `${API}/admin/worlds`, token: adminToken, wantBody: true });
    if (list.status !== 200 || !Array.isArray(list.json)) continue;
    const joinable = await api.call({ path: `${API}/worlds/joinable`, token: adminToken, wantBody: true });
    const joinableIds = new Set(Array.isArray(joinable.json) ? joinable.json.filter((w) => w.joinable !== false).map((w) => w.id) : []);
    for (const w of created) {
      const info = list.json.find((x) => x.id === w.id);
      if (!info || ready.has(w.id)) continue;
      if (info.status === 'failed') throw new Error(`world ${w.name} failed to generate: ${info.creationError ?? 'no error given'}`);
      if (info.status === 'active' && joinableIds.has(w.id)) ready.set(w.id, { id: w.id, name: w.name, freeSlots: info.maxPlayers - info.playerCount, maxPlayers: info.maxPlayers });
    }
  }
  return created.map((w) => ready.get(w.id));
}

export async function loadCatalogue(api) {
  const res = await api.call({ path: `${API}/buildings`, wantBody: true });
  if (res.status !== 200 || !Array.isArray(res.json)) throw new Error(`GET /buildings failed: ${res.status}`);
  return prepareCatalogue(res.json);
}

const LAND = new Set(['sand', 'grass', 'forest', 'mountain']);

/**
 * Level-1 definitions that a plain land hex can take without special sites or prerequisites
 * (BuildingDefinitionResponse: allowedTerrain empty = any land unless requiresCoastalWater).
 */
export function prepareCatalogue(definitions) {
  const level1 = definitions.filter((d) => d.level === 1);
  const longhouse = level1.find((d) => String(d.type).toLowerCase() === 'longhouse');
  const placeable = level1.filter(
    (d) =>
      String(d.type).toLowerCase() !== 'longhouse' &&
      !d.newPlacementDisabled &&
      !d.requiresCoastalWater &&
      (d.prerequisites?.length ?? 0) === 0 &&
      (d.requiredLonghouseLevel ?? 1) <= 1 &&
      (d.requiresBogKinds?.length ?? 0) === 0 &&
      (d.requiresRiverShapes?.length ?? 0) === 0 &&
      !d.requiredSoil,
  );
  return {
    longhouseType: longhouse?.type ?? 'longhouse',
    placeable: placeable.map((d) => ({
      type: d.type,
      terrain: new Set(d.allowedTerrain ?? []),
      anyLand: (d.allowedTerrain ?? []).length === 0,
    })),
  };
}

function allowsTerrain(def, terrain) {
  return def.terrain.has(terrain) || (def.anyLand && LAND.has(terrain));
}

// ---------------------------------------------------------------------------------------------- setup

export function hexDistance(aq, ar, bq, br) {
  const dq = aq - bq;
  const dr = ar - br;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

/**
 * 60-ish build triggers shaped like a player spam-clicking quick build/upgrade: every free claimed hex gets a building its
 * terrain allows, the list then wraps around (repeat clicks on the same hex), and every 10th trigger is a Longhouse upgrade
 * on the centre. Acceptance is the server's call; nothing here predicts it.
 */
export function buildTriggers({ centre, tiles, occupied, catalogue, count, seed }) {
  const rng = seededRandom(seed);
  const hexes = tiles
    .filter((t) => LAND.has(t.terrain) && !occupied.has(`${t.q},${t.r}`) && !(t.q === centre.q && t.r === centre.r))
    .map((t) => ({ ...t, d: hexDistance(t.q, t.r, centre.q, centre.r) }))
    .filter((t) => t.d >= 1 && t.d <= centre.claimRadius)
    .sort((a, b) => a.d - b.d || a.q - b.q || a.r - b.r);

  const assigned = [];
  for (const hex of hexes) {
    const options = catalogue.placeable.filter((def) => allowsTerrain(def, hex.terrain));
    if (options.length === 0) continue;
    const pick = options[Math.floor(rng() * options.length)];
    assigned.push({ building: pick.type, q: hex.q, r: hex.r });
  }

  const longhouse = { building: catalogue.longhouseType, q: centre.q, r: centre.r };
  const triggers = [];
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    if (assigned.length === 0 || i % 10 === 9) {
      triggers.push(longhouse);
    } else {
      triggers.push(assigned[cursor % assigned.length]);
      cursor += 1;
    }
  }
  return { triggers, distinctHexes: assigned.length };
}

/**
 * Registers, upgrades, founds and arms one player. Throws on failure; the caller isolates it so the run continues.
 * `timings` collects per-step wall times for the setup table.
 */
export async function setupPlayer(ctx, index) {
  const { api, adminToken, worlds, runId, catalogue, burstSize, resources } = ctx;
  const world = worlds[index % worlds.length]; // round-robin over the worlds
  const timings = [];
  const step = async (name, fn) => {
    const t0 = performance.now();
    try {
      return await fn();
    } finally {
      timings.push({ step: name, ms: performance.now() - t0 });
    }
  };

  const userName = `bench-${runId}-${index}`;
  const password = randomHex(12);

  const auth = await step('register', async () => {
    const res = await api.call({ method: 'POST', path: `${API}/auth/register`, body: { userName, password }, wantBody: true });
    if (res.status !== 200 || !res.json?.accessToken) {
      throw new Error(`register ${res.status} ${res.rejection ?? res.error ?? res.text.slice(0, 160)}`);
    }
    return res.json;
  });
  const userId = auth.user.id;
  const token = auth.accessToken;
  const ownerId = userId; // the founding OwnerId; with a JWT the account is what proves ownership

  await step('premium', async () => {
    const res = await api.call({ method: 'POST', path: `${API}/admin/users/${userId}/premium`, token: adminToken, body: { isPremium: true } });
    if (res.status !== 200) throw new Error(`premium ${res.status}`);
  });
  await step('extra-queue-slots', async () => {
    const res = await api.call({ method: 'POST', path: `${API}/admin/users/${userId}/extra-queue-slots`, token: adminToken, body: { extraQueueSlots: 20 } });
    if (res.status !== 200) throw new Error(`extra-queue-slots ${res.status}`);
  });

  const settlement = await step('found', () => foundSettlement({ api, world, token, ownerId, userName, runId, index }));

  await step('grant-resources', () => grantResources(api, adminToken, settlement.id, resources));

  const centre = { q: settlement.q, r: settlement.r, claimRadius: Math.min(settlement.claimRadius ?? 2, 12) };
  const tiles = await step('tiles', async () => {
    const res = await api.call({
      path: `${API}/worlds/${world.id}/tiles?qMin=${centre.q - centre.claimRadius}&qMax=${centre.q + centre.claimRadius}&rMin=${centre.r - centre.claimRadius}&rMax=${centre.r + centre.claimRadius}`,
      wantBody: true,
    });
    if (res.status !== 200 || !Array.isArray(res.json?.tiles)) throw new Error(`tiles ${res.status}`);
    return res.json.tiles;
  });

  const occupied = new Set((settlement.buildings ?? []).map((b) => `${b.q},${b.r}`));
  const { triggers, distinctHexes } = buildTriggers({ centre, tiles, occupied, catalogue, count: burstSize, seed: 1000 + index });

  return {
    index,
    userName,
    password,
    userId,
    ownerId,
    token,
    settlementId: settlement.id,
    islandId: settlement.islandId,
    worldId: world.id,
    centre,
    triggers,
    distinctHexes,
    timings,
  };
}

async function foundSettlement({ api, world, token, ownerId, userName, runId, index }) {
  const retryable = new Set(['PlotTaken', 'TooCloseToNeighbour', 'PlotReserved']);
  let lastRejection = 'none';
  for (let round = 0; round < 8; round++) {
    if (round > 0) await sleep(100 + Math.random() * 500); // neighbours founding at the same time: back off, ask again
    const sug = await api.call({
      path: `${API}/worlds/${world.id}/plot-suggestion`,
      token,
      ownerId, // the endpoint falls back to X-Owner-Id for a JWT user without a realm yet
      wantBody: true,
    });
    if (sug.status !== 200 || !sug.json?.plot) throw new Error(`plot-suggestion ${sug.status} ${sug.text.slice(0, 160)}`);
    const candidates = [sug.json.plot, ...(sug.json.alternatives ?? [])];
    for (const plot of candidates) {
      const res = await api.call({
        method: 'POST',
        path: `${API}/worlds/${world.id}/settlements`,
        token,
        body: {
          islandId: sug.json.islandId,
          q: plot.q,
          r: plot.r,
          name: `Bench ${runId}-${index}`,
          ownerName: userName,
          ownerId,
        },
        wantBody: true,
      });
      if (res.status === 201 && res.json?.id) return res.json;
      lastRejection = res.rejection ?? String(res.status);
      if (res.status === 409 && retryable.has(res.rejection)) continue;
      throw new Error(`found refused: ${res.status} ${lastRejection} ${res.text.slice(0, 160)}`);
    }
    // Every candidate was taken: drop our reservation and ask again.
    await api.call({ method: 'DELETE', path: `${API}/worlds/${world.id}/plot-suggestion`, token, ownerId });
  }
  throw new Error(`could not find a free plot (last rejection ${lastRejection})`);
}

export async function grantResources(api, adminToken, settlementId, amount) {
  const res = await api.call({
    method: 'POST',
    path: `${API}/admin/settlements/${settlementId}/resources`,
    token: adminToken,
    body: { wood: amount, stone: amount, food: amount, iron: amount },
  });
  if (res.status !== 200) throw new Error(`grant resources ${res.status}`);
}

export async function setupAll(ctx, count, concurrency, log) {
  const indices = Array.from({ length: count }, (_, i) => i);
  const results = await pool(indices, concurrency, async (i) => {
    const player = await setupPlayer(ctx, i);
    return player;
  });
  const players = [];
  const failures = [];
  results.forEach((r, i) => {
    if (r.ok) players.push(r.value);
    else {
      failures.push({ index: i, error: String(r.error?.message ?? r.error) });
      log(`setup of player ${i} failed: ${r.error?.message ?? r.error}`);
    }
  });
  return { players, failures };
}

// ---------------------------------------------------------------------------------------------- polling

/**
 * Turns the browser's recorded GETs into a poll template.
 * Keeps URLs seen at least twice (a poll, not a one-off load), swaps the browser player's ids for tokens and drops
 * any URL that still carries another GUID.
 *
 * @param {Array<{t:number, url:string, headers:object}>} requests browser requests in the capture window (url relative to base)
 */
export function templateFromBrowser(requests, browser) {
  const groups = new Map();
  for (const r of requests) {
    if (!r.url.startsWith(`${API}/`)) continue;
    const key = r.url;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const entries = [];
  const dropped = [];
  for (const [url, list] of groups) {
    if (list.length < 2) continue;
    const tokenized = url.split(browser.settlementId).join('{settlementId}').split(browser.worldId).join('{worldId}');
    if (containsGuid(tokenized)) {
      dropped.push(url);
      continue;
    }
    const times = list.map((r) => r.t).sort((a, b) => a - b);
    const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    const gap = gaps[Math.floor(gaps.length / 2)];
    const periodMs = gap >= 2500 && gap <= 6000 ? 4000 : Math.max(1000, Math.round(gap / 1000) * 1000);
    entries.push({
      path: tokenized,
      periodMs,
      auth: list.some((r) => r.headers.authorization),
      owner: list.some((r) => r.headers['x-owner-id']),
      seen: list.length,
    });
  }
  return { entries, dropped };
}

/**
 * The poll set of pollLive()/startHudSync in src/frontend/src/stores/world.ts, used with --no-browser.
 * Paths from src/frontend/src/api/client.ts. fog-chunks' window is a guess (a small window around the world origin).
 */
export function fallbackTemplate({ push = true } = {}) {
  const get = (path, extra = {}) => ({ path: `${API}${path}`, periodMs: 4000, auth: true, owner: true, seen: 0, ...extra });
  // With the push channel the client polls only the messages store (MESSAGE_POLL_MS in src/frontend/src/stores/messages.ts);
  // everything else is refetched on push events (PUSH_REFRESH).
  if (push) {
    return {
      entries: [get('/conversations?page=1&pageSize=20', { periodMs: 15_000 }), get('/conversations/unread-count', { periodMs: 15_000 })],
      dropped: [],
    };
  }
  return {
    entries: [
      get('/settlements/{settlementId}'),
      get('/worlds/{worldId}/settlements'),
      get('/worlds/{worldId}/rival-buildings'),
      get('/worlds/{worldId}/own-buildings'),
      get('/worlds/{worldId}/own-build-orders'),
      get('/settlements/{settlementId}/trade-offers/board'),
      get('/settlements/{settlementId}/trade-offers/mine'),
      get('/settlements/{settlementId}/shipments'),
      get('/worlds/{worldId}/armies'),
      get('/worlds/{worldId}/settlements/mine'), // refreshOtherRealms -> refreshMyRealms
      get('/worlds/{worldId}/camps'),
      get('/worlds/{worldId}/renown'),
      get('/worlds/{worldId}/fog-chunks?cuMin=-2&cuMax=2&cvMin=-2&cvMax=2'),
      get('/worlds/{worldId}/fog-overview', { periodMs: 30_000 }), // FOG_OVERVIEW_POLL_MS
    ],
    dropped: [],
  };
}

/**
 * What the client refetches per push event kind: startEventStream() in src/frontend/src/stores/world.ts, with the URLs of
 * the refresh* actions it calls (refreshLiveSettlement, refreshOtherRealms -> refreshMyRealms, refreshArmies,
 * refreshRivalSettlements, refreshOwnBuildings, refreshClaimHolders, refreshTradeAsync, refreshCampStates, refreshRenown, the reports store, fetchFogMask and
 * fetchFogOverview). fog-chunks' window is a guess (a small window around the world origin).
 */
const FOG = ['/worlds/{worldId}/fog-chunks?cuMin=-2&cuMax=2&cvMin=-2&cvMax=2', '/worlds/{worldId}/fog-overview'];
const RIVALS = ['/worlds/{worldId}/rival-buildings', '/worlds/{worldId}/settlements'];
const CLAIMS = ['/worlds/{worldId}/claim-holders'];
const PUSH_REFRESH = {
  settlement: ['/settlements/{settlementId}', '/worlds/{worldId}/settlements/mine', '/worlds/{worldId}/own-build-orders', '/worlds/{worldId}/own-buildings'],
  armies: ['/worlds/{worldId}/armies', ...FOG],
  foreignArmies: ['/worlds/{worldId}/armies'],
  fog: [...FOG, ...RIVALS, ...CLAIMS],
  reports: ['/worlds/{worldId}/reports', '/worlds/{worldId}/army-reports', '/worlds/{worldId}/camp-reports', '/worlds/{worldId}/field-reports', '/worlds/{worldId}/trade-reports'],
  renown: ['/worlds/{worldId}/renown'],
  trade: ['/settlements/{settlementId}/trade-offers/board', '/settlements/{settlementId}/trade-offers/mine', '/settlements/{settlementId}/shipments'],
  worldSettlements: RIVALS,
  claims: CLAIMS,
  camps: ['/worlds/{worldId}/camps'],
};
PUSH_REFRESH.resync = [...new Set(Object.values(PUSH_REFRESH).flat())];
/** The world reads that take an `islands` query. */
const ISLAND_READS = new Set([
  '/worlds/{worldId}/rival-buildings',
  '/worlds/{worldId}/settlements',
  '/worlds/{worldId}/camps',
  '/worlds/{worldId}/claim-holders',
]);
/** PUSH_COALESCE_MS in src/frontend/src/lib/push/pushDispatcher.ts. */
const PUSH_COALESCE_MS = 250;

/** Counters of every player's push stream, for the report. */
export const pushStats = { connects: 0, connectFailures: 0, drops: 0, events: {}, refetches: 0 };

export class SimPlayer {
  constructor({ player, api, template, tickMs = 4000, push = false, orderEverySeconds = 0 }) {
    this.orderEveryMs = orderEverySeconds * 1000;
    this.orderCursor = 0;
    this.push = push;
    this.pushQueued = new Map(); // url -> 'scheduled' | 'running' | 'rerun'
    this.stream = null;
    this.player = player;
    this.api = api;
    this.tickMs = tickMs;
    this.entries = template.entries.map((e) => ({
      ...e,
      resolved: e.path.split('{settlementId}').join(player.settlementId).split('{worldId}').join(player.worldId),
      nextDue: 0,
      inflight: false,
      etag: null,
    }));
    this.timers = [];
    this.stopped = false;
  }

  /** Starts after a random 0..tickMs jitter, then every tickMs (LIVE_POLL_MS); with push, also holds the event stream. */
  start() {
    if (this.push) this.openStream(0);
    const jitter = Math.floor(Math.random() * this.tickMs);
    this.timers.push(
      setTimeout(() => {
        if (this.stopped) return;
        this.tick();
        this.timers.push(setInterval(() => this.tick(), this.tickMs));
      }, jitter),
    );
  }

  /** One build order every `orderEveryMs` (first after a random 0..orderEveryMs jitter), round-robin over the player's burst triggers. */
  startOrders() {
    if (!(this.orderEveryMs > 0) || this.player.triggers.length === 0) return;
    this.orderTimers = [
      setTimeout(() => {
        if (this.stopped) return;
        void this.postOrder();
        this.orderTimers.push(setInterval(() => void this.postOrder(), this.orderEveryMs));
      }, Math.random() * this.orderEveryMs),
    ];
  }

  stopOrders() {
    for (const t of this.orderTimers ?? []) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.orderTimers = [];
  }

  async postOrder() {
    const p = this.player;
    const trigger = p.triggers[this.orderCursor++ % p.triggers.length];
    await this.api.call({
      method: 'POST',
      path: `${API}/settlements/${p.settlementId}/builds`,
      client: p.userId,
      token: p.token,
      ownerId: p.ownerId,
      body: trigger,
      label: STEADY_LABEL,
    });
  }

  stop() {
    this.stopOrders();
    this.stopped = true;
    if (this.stream) this.stream.destroy();
    this.stream = null;
    for (const t of this.timers) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers = [];
  }

  tick() {
    if (this.stopped) return;
    const now = Date.now();
    for (const entry of this.entries) {
      if (entry.inflight || now < entry.nextDue - 250) continue; // a tick's URL is skipped while its previous request is in flight
      entry.nextDue = now + entry.periodMs;
      entry.inflight = true;
      void this.fire(entry);
    }
  }

  /** GET /worlds/{id}/events, held open like openEventStream() in src/frontend/src/api/eventStream.ts (reconnects with backoff). */
  openStream(attempt) {
    if (this.stopped) return;
    const retry = () => {
      if (this.stopped) return;
      const ms = Math.min(1000 * 2 ** attempt, 30_000) * (0.5 + Math.random() * 0.5);
      this.timers.push(setTimeout(() => this.openStream(attempt + 1), ms));
    };
    this.stream = this.api.stream({
      // islands=<its own island>: the stream only pushes worldSettlements of the islands it subscribes to (src/frontend/src/lib/islandsQuery.ts).
      path: `${API}/worlds/${this.player.worldId}/events?islands=${encodeURIComponent(this.player.islandId)}`,
      client: this.player.userId,
      token: this.player.token,
      ownerId: this.player.ownerId,
      onOpen: (status) => {
        if (status === 200) pushStats.connects++;
        else pushStats.connectFailures++;
      },
      onEvent: (kind) => {
        pushStats.events[kind] = (pushStats.events[kind] ?? 0) + 1;
        this.onPush(kind);
      },
      onClose: (failed) => {
        if (this.stopped) return;
        pushStats.drops++;
        if (failed) retry();
        else this.openStream(0);
      },
    });
  }

  onPush(kind) {
    for (const path of PUSH_REFRESH[kind] ?? []) {
      let url = API + path.split('{settlementId}').join(this.player.settlementId).split('{worldId}').join(this.player.worldId);
      // The same narrowing the client sends on these world reads (withIslands in src/frontend/src/lib/islandsQuery.ts).
      if (ISLAND_READS.has(path)) url += `?islands=${encodeURIComponent(this.player.islandId)}`;
      const state = this.pushQueued.get(url);
      if (state === 'scheduled' || state === 'rerun') continue;
      if (state === 'running') {
        this.pushQueued.set(url, 'rerun'); // trackPoll: an event during the read runs it again
        continue;
      }
      this.pushQueued.set(url, 'scheduled');
      this.timers.push(setTimeout(() => this.refetch(url), PUSH_COALESCE_MS));
    }
  }

  async refetch(url) {
    if (this.stopped) return;
    this.pushQueued.set(url, 'running');
    pushStats.refetches++;
    try {
      await this.api.call({ path: url, client: this.player.userId, token: this.player.token, ownerId: this.player.ownerId });
    } finally {
      const again = this.pushQueued.get(url) === 'rerun';
      this.pushQueued.delete(url);
      if (again && !this.stopped) {
        this.pushQueued.set(url, 'scheduled');
        void this.refetch(url);
      }
    }
  }

  async fire(entry) {
    try {
      const res = await this.api.call({
        path: entry.resolved,
        client: this.player.userId,
        token: entry.auth ? this.player.token : undefined,
        ownerId: entry.owner ? this.player.ownerId : undefined,
        headers: entry.etag ? { 'If-None-Match': entry.etag } : {},
      });
      if (res.status === 200 && res.headers.etag) entry.etag = res.headers.etag;
    } finally {
      entry.inflight = false;
    }
  }
}

// ---------------------------------------------------------------------------------------------- burst

/**
 * Every player fires its triggers at the same moment, spread evenly over `windowMs`.
 * Returns one outcome per trigger plus first/last timing; resolves early (with what it has) on abort.
 */
export async function fireBurst({ players, api, windowMs, signal }) {
  const cancels = [];
  const waits = [];
  const startedAt = Date.now();
  for (const p of players) {
    const n = p.triggers.length;
    p.triggers.forEach((trigger, j) => {
      const delay = n > 1 ? Math.round((j * windowMs) / n) : 0;
      waits.push(
        new Promise((resolve) => {
          const timer = setTimeout(async () => {
            const res = await api.call({
              method: 'POST',
              path: `${API}/settlements/${p.settlementId}/builds`,
              client: p.userId,
              token: p.token,
              ownerId: p.ownerId,
              body: trigger,
              label: BUILDS_LABEL,
            });
            resolve({ status: res.status, rejection: res.rejection, error: res.error, start: Date.now() - res.ms, end: Date.now() });
          }, delay);
          cancels.push(() => {
            clearTimeout(timer);
            resolve(null);
          });
        }),
      );
    });
  }
  // One listener for all triggers (a listener per trigger would trip the max-listeners warning).
  const onAbort = () => cancels.forEach((cancel) => cancel());
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const outcomes = (await Promise.all(waits)).filter(Boolean);
  signal?.removeEventListener('abort', onAbort);
  return { startedAt, outcomes };
}

export function tallyBurst(burst) {
  const tally = { fired: burst.outcomes.length, accepted: 0, rejected: {}, otherStatus: {}, serverErrors: 0, networkErrors: 0 };
  for (const o of burst.outcomes) {
    if (o.error || o.status === 0) tally.networkErrors += 1;
    else if (o.status === 202 || o.status === 200 || o.status === 201) tally.accepted += 1;
    else if (o.status === 409) tally.rejected[o.rejection ?? 'unknown'] = (tally.rejected[o.rejection ?? 'unknown'] ?? 0) + 1;
    else tally.otherStatus[o.status] = (tally.otherStatus[o.status] ?? 0) + 1;
    if (o.status >= 500) tally.serverErrors += 1;
  }
  const within = (ms) => burst.outcomes.filter((o) => !o.error && o.status > 0 && o.end - o.start <= ms).length;
  tally.within1s = tally.fired > 0 ? within(1000) / tally.fired : NaN;
  tally.within5s = tally.fired > 0 ? within(5000) / tally.fired : NaN;
  const ends = burst.outcomes.map((o) => o.end);
  const starts = burst.outcomes.map((o) => o.start);
  if (ends.length > 0) {
    const firstStart = Math.min(...starts);
    const firstEnd = Math.min(...ends);
    const lastEnd = Math.max(...ends);
    tally.firstToLastResponseMs = lastEnd - firstEnd;
    tally.firstRequestToLastResponseMs = lastEnd - firstStart;
  }
  return tally;
}

/** Admin: finish every build queue so the next burst starts empty (training untouched), concurrency-bounded. */
export async function clearQueues({ players, api, adminToken, concurrency = 8 }) {
  return pool(players, concurrency, async (p) => {
    const res = await api.call({
      method: 'POST',
      path: `${API}/admin/settlements/${p.settlementId}/queue/complete`,
      token: adminToken,
      body: { builds: true, training: false },
    });
    if (res.status !== 200) throw new Error(`queue/complete ${res.status}`);
  });
}

export async function regrantAll({ players, api, adminToken, amount, concurrency = 8 }) {
  return pool(players, concurrency, (p) => grantResources(api, adminToken, p.settlementId, amount));
}

export { sleep };
