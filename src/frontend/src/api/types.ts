// Mirrors src/backend/src/Bjarnoy.Api/Contracts/*.cs. Kept hand-written and
// minimal (only the fields the frontend actually reads/sends) rather than
// generated, since there is no OpenAPI-typed-client step wired up yet
// (docs/tech/backend.md mentions `openapi-typescript` as the intended path).

export interface WorldResponse {
  id: string;
  name: string;
  seed: number;
  radius: number;
  maxPlayers: number;
  status: string;
  islandCount: number;
  createdAt: string;
  joinable: boolean;
  joinableReason: string;
  startsAt: string | null;
  endbossTriggered: boolean;
  frozenIslesEnabled: boolean;
  mountainStyle: MountainStyle;
  speedFactor: number;
  generation: WorldGenerationResponse;
  movement: WorldMovementResponse;
}

/** How a world's mountains are drawn: art only, switchable on a running world. Mirrors the backend `MountainStyle` wire names. */
export type MountainStyle = 'singleTile' | 'peak';

/**
 * Mirrors `WorldSummaryResponse` — one row of `GET /worlds`, the minimal
 * public listing (name, joinability, seat counts). Deliberately narrower
 * than `WorldResponse`: no seed/radius/generation/movement, since a player
 * choosing a world from a list needs none of that map-reproducing data —
 * `getWorld` fetches the full config once a world is actually picked.
 */
export interface WorldSummaryResponse {
  id: string;
  name: string;
  status: string;
  joinable: boolean;
  joinableReason: string;
  playerCount: number;
  maxPlayers: number;
  freeSlots: number;
  startsAt: string | null;
}

/** Mirrors `WorldGenerationResponse` — see that record's own doc comments for field semantics. */
export interface WorldGenerationResponse {
  /** The world radius: an island that could cross it is not generated, so terrain depends on it. */
  worldRadius: number;
  islandCellSize: number;
  islandChance: number;
  islandMaxReach: number;
  islandMinGap: number;
  islandMinWidth: number;
  islandMaxWidth: number;
  islandMinSegments: number;
  islandMaxSegments: number;
  islandMinElongation: number;
  islandMaxElongation: number;
  islandMinBend: number;
  islandMaxBend: number;
  islandCoastWarp: number;
  islandCoastWarpScale: number;
  islandCoastNoise: number;
  islandCoastNoiseScale: number;
  islandSmallShare: number;
  islandLargeShare: number;
  beachThreshold: number;
  mountainThreshold: number;
  mountainRockiness: number;
  forestRockiness: number;
  generationVersion: number;
  /** A landing spot needs plain bog within this many hexes; 0 = rule and bog guarantee off (compact preset). */
  bogReach: number;
  /** Islands of at least this many land tiles get the bog guarantee; 0 = off. */
  bogGuaranteeMinTiles: number;
}

/** Mirrors `WorldMovementResponse` — see that record's own doc comments for field semantics. */
export interface WorldMovementResponse {
  land: Record<string, number>;
  sea: Record<string, number>;
  riverCrossingCost: number;
}

export interface TileCoordinate {
  q: number;
  r: number;
}

/** Mirrors `RiverTileResponse` — see that record's own doc comments for field semantics. */
export interface RiverTileResponse {
  q: number;
  r: number;
  shape: 'spring' | 'straight' | 'bend' | 'confluence' | 'mouth' | 'bend60';
  inDirections: string[];
  outDirection: string | null;
  /** `river` (default when absent), `stream` (half width) or `widen` (stream in, river out) or `riverstream` (a wide-Y join of a river and a stream). */
  width?: 'river' | 'stream' | 'widen' | 'riverstream';
}

/**
 * Mirrors `BogTileResponse` — one hex of an island's bogland (see `lib/map/bogGenerator.ts` and
 * `docs/design/bog.md`). A `lake` hex is terrain `lake`, every other kind terrain `bog`; `inDirections`/
 * `outDirection` are the flow of a creek, mouth or spring, `waterEdges` the lake neighbours of a shore or mouth.
 */
export interface BogTileResponse {
  q: number;
  r: number;
  kind: 'bog' | 'lake' | 'inlet' | 'shore' | 'half' | 'mouth' | 'creek' | 'creekspring';
  inDirections: string[];
  outDirection: string | null;
  waterEdges: string[];
}

/**
 * Mirrors `GiantResponse` — a 7-hex giant feature (anchor + its six
 * neighbours, see `lib/map/giantTiles.ts`'s `giantCoverage`) the server
 * generated with the world. `orientation` is the wire name
 * `TileOrientationExtensions.ToWireName` produces (e.g. `"E"`, `"NE"`), same
 * as `RiverTileResponse`'s own direction fields.
 */
export interface GiantResponse {
  family: string;
  q: number;
  r: number;
  orientation: string;
}

/**
 * Mirrors `CampResponse` — a wildlife camp (see `lib/map/campPlacement.ts` and
 * `docs/design/wildlife-camps.md`). Spawn and render only for now; every camp is
 * guarded. `orientation` is the tile's own rotation wire name.
 */
export interface CampResponse {
  family: string;
  q: number;
  r: number;
  level: number;
  orientation: string;
  strong: boolean;
  guardRange: number;
}

/** Mirrors `CampStateResponse` — a wildlife camp's live state (`GET /worlds/{id}/camps`). */
export interface CampStateResponse {
  q: number;
  r: number;
  family: string;
  /** The camp tile's own orientation, so a camp first learned about from this poll can be added to the model. */
  orientation: string;
  level: number;
  effectiveLevel: number;
  strong: boolean;
  guardRange: number;
  garrison: BeastCounts;
  fullGarrison: BeastCounts;
  empty: boolean;
  calmUntil: string | null;
  aggressive: boolean;
  clears: number;
  removed: boolean;
  leftover: ResourceLine;
}

export interface BeastCounts {
  young: number;
  adult: number;
  alpha: number;
}

export type BeastTier = 'young' | 'adult' | 'alpha';

export interface CampReportUnitLine {
  type: string;
  sent: number;
  lost: number;
}

export interface CampReportBeastLine {
  tier: BeastTier;
  before: number;
  /** Every beast of the tier that died; `volleyLost` of them fell to the army's volley before the fight. */
  lost: number;
  volleyLost: number;
}

/** Mirrors `CampReportResponse` — a wildlife camp fight (hunt, ambush or tower attack). */
export interface CampReportResponse {
  id: string;
  kind: 'hunt' | 'ambush' | 'tower';
  occurredAt: string;
  camp: { q: number; r: number; family: string; effectiveLevel: number };
  settlementId: string;
  armyId: string | null;
  winner: 'army' | 'camp';
  armyPower: number;
  campPower: number;
  /** The ranged attack of the army's Bowmen and Skirmishers before the fight (the beasts throw nothing back); 0 without ranged units. */
  armyVolleyPower: number;
  units: CampReportUnitLine[];
  beasts: CampReportBeastLine[];
  loot: ResourceLine;
  campCleared: boolean;
  tower: { q: number; r: number } | null;
  towerBurned: boolean;
  /** Whether the reading player has already opened this report. */
  read: boolean;
}

export interface ArmyReportUnitLine {
  type: string;
  count: number;
}

/**
 * Mirrors `ArmyReportResponse` — an army report that belongs to the player, not to a settlement: `stuck` (a wall blocks the army's way),
 * `fleetstuck` (the wasted lands rose in a fleet's way) or `starved` (it could not get home and its food ran out). `units` are the
 * troops lost (`starved`) or in the army (`stuck`, `fleetstuck`).
 */
export interface ArmyReportResponse {
  id: string;
  kind: 'stuck' | 'starved' | 'fleetstuck';
  occurredAt: string;
  armyId: string;
  hex: { q: number; r: number };
  mission: string;
  units: ArmyReportUnitLine[];
  /** Whether the reading player has already opened this report. */
  read: boolean;
}

/**
 * Mirrors `UtgardWallResponse` — one hex of an Utgard wall ring (see `lib/map/endgamePlacement.ts` and `docs/design/endgame.md`).
 * `piece` is the wall piece (`straight180`, `bend60`, `bend120`, `gate180`, `end` or `end_coast` on a sea hex); the atlas family is
 * `utgardwall_<piece>`. `level` is 2 full, 1 damaged, 0 breached rubble.
 */
export interface UtgardWallResponse {
  q: number;
  r: number;
  ring: 'inner' | 'outer';
  piece: string;
  orientation: string;
  isGate: boolean;
  level: number;
}

/** Mirrors `JotunTowerResponse` — a Jötun watchtower; `orientation` is the tile's own rotation wire name. */
export interface JotunTowerResponse {
  q: number;
  r: number;
  orientation: string;
}

/**
 * Mirrors `IslandResponse`: an island as `GET /worlds/{id}/islands` lists it. Its river and bog tiles come separately
 * (`TerrainChunkResponse`, `GET /worlds/{id}/terrain-chunks`): they are big and only change when the world is reseeded.
 */
export interface IslandResponse {
  id: string;
  index: number;
  name: string;
  q: number;
  r: number;
  tileCount: number;
  giants: GiantResponse[];
  camps: CampResponse[];
  /** The Utgard wall rings of a wasted island with Utgard (empty otherwise). */
  utgardWalls?: UtgardWallResponse[];
  /** The Jötun watchtowers of a wasted island with Utgard (empty otherwise). */
  jotunTowers?: JotunTowerResponse[];
  /** True for a wasted island — only ever present once the world's endboss has triggered (hidden before that). */
  wasted: boolean;
}

/** Mirrors `IslandTerrainResponse`: one island's river, bog and inland-lake tiles (empty lists when it has none). */
export interface IslandTerrainResponse {
  id: string;
  riverTiles: RiverTileResponse[];
  bogTiles: BogTileResponse[];
  /** Water this island encloses that the bog did not fill (empty when it has none) — drawn like the sea, see `drawsAsSea`. */
  inlandLakeTiles: TileCoordinate[];
}

/** Mirrors `TerrainChunkResponse`: the terrain of a fixed range of islands, in island index order. */
export interface TerrainChunkResponse {
  chunk: number;
  islands: IslandTerrainResponse[];
}

/** Mirrors `TerrainChunkManifestResponse`: how many chunks the world's terrain is cut into. */
export interface TerrainChunkManifestResponse {
  chunkSize: number;
  chunkCount: number;
  chunks: { index: number; eTag: string }[];
}

/** Mirrors `PlotSuggestionResponse` — the plot this visitor is offered right now, pinned across reloads. */
export interface PlotSuggestionResponse {
  islandId: string;
  plot: TileCoordinate;
  alternatives: TileCoordinate[];
  reserved: boolean;
  reservedUntil: string | null;
  /** Who's already standing on this island — replaces the pre-founding, world-wide settlement list now that `listSettlements` is fog-gated. */
  islandSettlements: SettlementSummary[];
}

/** Mirrors `JoinableWorldResponse` — one row of `GET /worlds/joinable`, the "join another world" picker. Public: no `X-Owner-Id` needed. */
export interface JoinableWorldResponse {
  id: string;
  name: string;
  playerCount: number;
  maxPlayers: number;
  freeSlots: number;
  joinable: boolean;
  joinableReason: string;
  startsAt: string | null;
  speedFactor: number;
  createdAt: string;
  status: string;
  /** Hidden from players: only admins are sent hidden worlds. */
  hidden: boolean;
}

/** Mirrors `WorldMembershipResponse` — whether `X-Owner-Id` already has a realm in this world (`GET /worlds/{worldId}/membership`). */
export interface WorldMembershipResponse {
  worldId: string;
  settlementId: string | null;
  settlementName: string | null;
}

export interface ResourceLine {
  wood: number;
  stone: number;
  food: number;
  iron: number;
}

export interface ResourcesResponse {
  stock: ResourceLine;
  ratePerHour: ResourceLine;
  capacity: ResourceLine;
  /** Earmarked for the premium waiting build queue (issue #158) — still in `stock`, still capped by `capacity`, but unspendable on anything voluntary. */
  reserved: ResourceLine;
  /** `stock` minus `reserved`, floored at zero — what the player can actually spend right now. */
  available: ResourceLine;
}

/**
 * Construction-slot summary (issue #158). `maxWaitingOrders === 0` means the
 * settlement has no waiting queue: its account has neither premium nor extra
 * queue slots (`Settlement.MaxWaitingOrdersFor`). `maxOrdersPerHex` is the same trick for the
 * (currently always-off) per-hex stacking tier.
 */
export interface ConstructionResponse {
  slots: number;
  slotsUsed: number;
  maxWaitingOrders: number;
  waitingOrders: number;
  maxOrdersPerHex: number;
  /** How many towers the realm may hold: the settlement's limit, or a linked realm's members' limits added up. */
  towerLimit: number;
  /** The towers counting against `towerLimit` (connected standing plus queued, the whole linked realm's) — what a new tower is checked against. */
  towersHeld: number;
}

export interface PlacedBuildingResponse {
  q: number;
  r: number;
  type: string;
  level: number;
  /** Which art-pack rotation to render with — set only for a building whose art has a fixed connection to something around it (e.g. the fishing hut's dock). */
  orientation?: string | null;
  /**
   * Game instant the building's hex stopped being inside the player's realm — from then on it has no function and loses levels
   * (docs/design/economy.md section 5, "Buildings outside the realm decay"). Null/absent while it is inside. The server owns the
   * rule; the client only shows it (`lib/map/realmDecay.ts`).
   */
  outsideRealmSince?: string | null;
  /** Seconds until the next level is lost while outside the realm; null while inside, with a frozen world clock, or in a rival's view. */
  nextLevelLossInSeconds?: number | null;
  /** The linked-realm member the building belongs to (the oldest member's read lists every member's); absent in a rival's view. */
  settlementId?: string | null;
}

/** Mirrors `OwnBuildOrdersResponse` (`GET /worlds/{id}/own-build-orders`): the build queue of one of the player's realms, named by its oldest member. */
export interface OwnBuildOrders {
  settlementId: string;
  queue: BuildOrderResponse[];
}

export interface BuildOrderResponse {
  id: string;
  q: number;
  r: number;
  building: string;
  /**
   * `'build'` for a new building or an upgrade, `'raze'` for tearing one level down (docs/design/construction-slots.md,
   * "Razing"). Cancelling either goes through the same cancel endpoint.
   */
  kind: 'build' | 'raze';
  /** The level the building has once the order completes; for a raze the level after it (0 = the building is removed). */
  targetLevel: number;
  /** `'building'` while under construction, `'waiting'` while queued behind a full set of construction slots (the premium queue) — issue #158. */
  state: 'building' | 'waiting';
  /** Construction slots this order occupies once building — every slot the settlement has, for a Longhouse upgrade; otherwise 1. */
  slotCost: number;
  /** Null while `state === 'waiting'` — it has not started, so there is no real completion instant yet. */
  completesAtGameTime: string | null;
  completesInSeconds: number | null;
  /** The order's full build duration, poll-invariant — see issue #99. For a waiting order this is an estimate (base duration at the world's current speed), since the real duration is only decided at promotion. */
  totalSeconds: number;
}

/** A garrison line: how many of one unit type currently stand at a settlement. */
export interface UnitStackResponse {
  unit: string;
  count: number;
}

/** The places a garrison stands: the longhouse, a tower, a dock (a harbour). */
export type GarrisonSpotKind = 'longhouse' | 'tower' | 'dock' | 'beachcamp';

/**
 * One garrison spot of a settlement (`docs/design/garrison.md`): the units standing there, the guests (supporting armies of
 * others) and what it can hold. Every spot is listed, the longhouse first, empty ones included.
 */
export interface GarrisonSpotResponse {
  kind: GarrisonSpotKind;
  q: number;
  r: number;
  stacks: UnitStackResponse[];
  guests: UnitStackResponse[];
  holdsLand: boolean;
  holdsShips: boolean;
}

/**
 * One queued training batch. `completedCount` units are already trained and
 * have joined the garrison (see the backend's `TrainingOrder` remarks);
 * `completesInSeconds` is null while the world is
 * frozen, same as `BuildOrderResponse.completesInSeconds`.
 */
export interface TrainingOrderResponse {
  id: string;
  unit: string;
  /** The building hex that trains this part; one building trains one part at a time, the rest wait behind it. */
  q: number;
  r: number;
  count: number;
  completedCount: number;
  /** Game instant the part starts training — in the past (and `startsInSeconds` 0) once it runs. */
  startsAtGameTime: string;
  /** Seconds until the part starts: 0 once started, null while the world clock is frozen. */
  startsInSeconds: number | null;
  completesAtGameTime: string;
  completesInSeconds: number | null;
  /** The batch's full duration, poll-invariant — see issue #99. */
  totalSeconds: number;
}

export interface WorldClockResponse {
  state: string;
  running: boolean;
  acceptsCommands: boolean;
  gameTime: string;
}

/** A Town Square feast in progress (economy.md section 6). */
export interface FeastResponse {
  startedAtGameTime: string;
  endsAtGameTime: string;
  /** Null while the world clock is frozen. */
  endsInSeconds: number | null;
  /** Renown the account gains when it ends. */
  renownGain: number;
}

/** What a feast would cost and grant at the standing Town Square's level. */
export interface FeastOfferResponse {
  townSquareLevel: number;
  cost: ResourceLine;
  durationSeconds: number;
  renownGain: number;
}

/**
 * An onboarding quest and where the settlement stands on it (economy.md
 * section 7). Mirrors `QuestResponse`; the reward is wood/stone/food, paid
 * once per settlement on claim and clamped to storage.
 */
export interface QuestResponse {
  id: string;
  completed: boolean;
  claimed: boolean;
  reward: ResourceLine;
  /** Counted progress toward the goal; null/absent for a quest without one. */
  progress?: { current: number; target: number } | null;
  /** Days of premium the claim grants instead of resources (the register quest); 0/absent for a resource quest. */
  premiumDays?: number;
}

/** One connected claim disc of a realm, exactly as the server resolves it. */
export interface ClaimDiscResponse {
  q: number;
  r: number;
  radius: number;
}

/** One settlement of the caller's realm with its connected claim discs (longhouse disc first, then each connected tower's disc). */
export interface RealmMemberResponse {
  settlementId: string;
  discs: ClaimDiscResponse[];
  /** The hexes this member holds (docs/tech/realm-claims.md): the part of its discs the realm owns under the first-claim rule. */
  held: HexRunResponse[];
}

/** Hexes `(q .. q + length - 1, r)`: a horizontal run, the compact way the server sends a set of hexes. */
export interface HexRunResponse {
  q: number;
  r: number;
  length: number;
}

/** The hexes one settlement holds and the realm it belongs to (`GET /worlds/{id}/claim-holders`). */
export interface HexHolderResponse {
  settlementId: string;
  /** The oldest member of the settlement's linked group: the key a rival's border is drawn by. */
  realmId: string;
  runs: HexRunResponse[];
}

/** Who holds the hexes the caller sees: one entry per holder settlement, a hex nobody holds is in no entry. */
export interface ClaimHoldersResponse {
  holders: HexHolderResponse[];
}

export interface SettlementResponse {
  id: string;
  /** The oldest member of the linked realm this settlement belongs to; equals `id` when it is the oldest or unlinked. */
  realmId: string;
  /** Every member of the linked realm, oldest first, including this settlement. */
  linkedMemberIds: string[];
  worldId: string;
  islandId: string;
  name: string;
  ownerName: string;
  q: number;
  r: number;
  longhouseLevel: number;
  claimRadius: number;
  resources: ResourcesResponse;
  construction: ConstructionResponse;
  buildings: PlacedBuildingResponse[];
  queue: BuildOrderResponse[];
  /** Units standing at this settlement (issue #55: includes trained `settler`). */
  garrison: UnitStackResponse[];
  /** The garrison split by the spot it stands at (longhouse first); `garrison` is the total over all of them. */
  garrisonSpots: GarrisonSpotResponse[];
  trainingQueue: TrainingOrderResponse[];
  /** The running feast, if any. */
  feast: FeastResponse | null;
  /** Cost and gain of the next feast; null without a Town Square. */
  nextFeast: FeastOfferResponse | null;
  /** The onboarding quests, in presentation order. */
  quests: QuestResponse[];
  world: WorldClockResponse;
  /** Every settlement of the selected settlement's realm (itself first) with its connected claim discs; only the caller's own. */
  realm: RealmMemberResponse[];
}

export interface SettlementSummary {
  id: string;
  /** The oldest member of the linked realm; `name` is that member's (the realm's) name. */
  realmId: string;
  name: string;
  ownerName: string;
  q: number;
  r: number;
  longhouseLevel: number;
  islandId: string;
  /** Whether the settlement belongs to the caller. */
  mine: boolean;
  /** How the owner stands to the caller: `mine`, `guild` (same guild), `treaty` (guild with an active peace treaty) or `rival`. */
  relation: 'mine' | 'guild' | 'treaty' | 'rival';
  /**
   * The hex the label goes on, decided by the server: the centre for the caller's own settlements and for a rival whose centre is
   * explored, else the explored standing building of a rival closest to its centre.
   */
  labelQ: number;
  labelR: number;
  /** The settlement is a beach camp: a one-hex settlement with no Longhouse (so no Longhouse level to read it from). */
  isBeachCamp: boolean;
}

/**
 * Mirrors `RivalBuildingResponse` (`GET /worlds/{id}/rival-buildings`): one building of another player's settlement (level 0: under construction) on a
 * hex the caller has explored (every building type, the caller's own settlements left out). `ownerUserId` is null for an anonymous
 * settlement. `GET /worlds/{id}/own-buildings` answers the same shape for the caller's own settlements. A building that belongs to no one
 * (its settlement ended with its Longhouse) has a null `settlementId` and a null `ownerUserId`.
 */
export interface RivalBuilding {
  q: number;
  r: number;
  type: string;
  level: number;
  settlementId: string | null;
  ownerUserId: string | null;
  /** The building's hex lies outside its owner's realm: a gate there has no function and is open to every army. */
  outsideRealm?: boolean;
}

/**
 * Mirrors `SettlementViewResponse` — the fog-gated read of any settlement
 * whose ground the caller has explored (`GET /settlements/{id}/view`):
 * identity, position and buildings only, no stock/rates/queue/garrison.
 * `buildings` is already filtered server-side to hexes the caller has
 * actually explored.
 */
export interface SettlementViewResponse {
  id: string;
  name: string;
  ownerName: string;
  q: number;
  r: number;
  longhouseLevel: number;
  islandId: string;
  buildings: PlacedBuildingResponse[];
}

// Settlement expansion (issue #55) — mirrors the settler additions to
// SettlementContracts.cs and ArmyContracts.cs. `UnitStackResponse`,
// `TrainingOrderResponse`, `TrainUnitsRequest`, `UnitDefinitionResponse`,
// `DispatchArmyRequest`, `MovementResponse`, `ArmyResponse` and `ArmySummary`
// are declared once, further down, alongside the rest of the troop system's
// types (issue #40) — a founding convoy is just an army on a `'found'`
// mission, so it rides those same shapes rather than duplicating them; see
// `HexPoint` there too (used in place of what used to be `HexPointRequest`).
// `mission` on `DispatchArmyRequest` is `"move" | "attack" | "support" |
// "raid" | "found"` — `found` requires exactly 5 `settler` in `units`
// (plus, for a sea convoy, enough Karve/Snekkja capacity to carry them) and
// no `targetSettlementId`; `destination` is the target hex to colonise.

export interface RetargetFoundingRequest {
  target: HexPoint;
}

export interface RenownResponse {
  total: number;
  settlementCount: number;
  requiredForNextSettlement: number;
  canFoundAnother: boolean;
  /** Renown per hour the standing building levels accrue (feasts excluded). */
  perHour: number;
  /** Renown running (or uncollected) feasts will still add. */
  pendingFeastRenown: number;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/TradeContracts.cs — see
// TradeEndpoints for the endpoints these are used against.

export interface PostTradeOfferRequest {
  offeredResource: string;
  offeredAmount: number;
  requestedResource: string;
  requestedAmount: number;
  guildOnly?: boolean;
}

export interface AcceptTradeOfferRequest {
  acceptorSettlementId: string;
}

export interface CancelTradeOfferRequest {
  settlementId: string;
}

/** `state` is one of: 'open' | 'accepted' | 'delivered' | 'cancelled' | 'expired'. */
export interface TradeOfferResponse {
  id: string;
  posterSettlementId: string;
  offeredResource: string;
  offeredAmount: number;
  requestedResource: string;
  requestedAmount: number;
  guildOnly: boolean;
  state: string;
  postedAtGameTime: string;
  expiresAtGameTime: string;
}

export interface ShipmentResponse {
  id: string;
  /** Null once the offer is gone (its poster's settlement ended); the carts go on. */
  offerId: string | null;
  /** Null once the sending settlement ended. */
  fromSettlementId: string | null;
  /** Null once the receiving settlement ended: the carts still arrive and the cargo is lost. */
  toSettlementId: string | null;
  cargoResource: string;
  cargoAmount: number;
  carts: number;
  fromQ: number;
  fromR: number;
  toQ: number;
  toR: number;
  departedAtGameTime: string;
  arrivesAtGameTime: string;
  returnArrivesAtGameTime: string;
  delivered: boolean;
}

export interface TradeAcceptResponse {
  offer: TradeOfferResponse;
  toAcceptor: ShipmentResponse;
  toPoster: ShipmentResponse;
}

/** Mirrors `TradeReportResponse` in TradeContracts.cs — a completed trade, visible to both settlements. */
export interface TradeReportResponse {
  id: string;
  offerId: string;
  completedAt: string;
  posterSettlementId: string;
  acceptorSettlementId: string;
  offeredResource: string;
  offeredAmount: number;
  requestedResource: string;
  requestedAmount: number;
  guildTrade: boolean;
  travelHours: number;
  /** The side the reading player traded on (a player's reports cover all their settlements); null when neither. */
  viewerSide: 'poster' | 'acceptor' | null;
  /** Whether the reading player has already opened this report. */
  read: boolean;
}

export interface CreateWorldRequest {
  name: string;
  seed?: number;
  radius?: number;
  maxPlayers?: number;
}

export interface FoundSettlementRequest {
  islandId: string;
  q: number;
  r: number;
  name: string;
  ownerName: string;
  /** Stable local player id (see `stores/player.ts`); one settlement per id per world. */
  ownerId: string;
}

export interface QueueBuildRequest {
  building: string;
  q: number;
  r: number;
}

export interface TrainUnitsRequest {
  unit: string;
  count: number;
  /** The building hex that trains (or the one the split starts from). */
  q: number;
  r: number;
  /** `here`: all in this building; `evenly`/`fastest`: spread over every building of its type ('fastest' is premium-only). */
  split: 'here' | 'evenly' | 'fastest';
}

export interface TrainUnitsResponse {
  orders: TrainingOrderResponse[];
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AuthContracts.cs.

export interface RegisterRequest {
  userName: string;
  password: string;
  /** The local player id (`stablePlayerId()` in `stores/player.ts`), so any settlement founded under it gets claimed. */
  existingOwnerId?: string | null;
}

export interface LoginRequest {
  userName: string;
  password: string;
}

export interface UserResponse {
  id: string;
  userName: string;
  status: string;
  displayName: string | null;
  isPremium: boolean;
  /**
   * The admin permissions the account holds, id to level: the all-worlds level, or for a world-scoped permission held only
   * in some worlds the highest level it has in any of them. `{}` for a player. The UI shows the admin area from this;
   * the server enforces the real rule on every call.
   */
  permissions: Record<string, ApiKeyAccess>;
  /** World-scoped permission id to the worlds it is held in; `null` = all worlds. Other permissions have no entry. */
  adminWorldIds: Record<string, string[] | null>;
  /** One of `SupportedLocale` (`i18n/locale.ts`); `null` if unset. */
  preferredLocale: string | null;
}

// External (OAuth) login — `/auth/external/*`, see docs/design for the contract.
export type ExternalProviderId = 'discord' | 'steam' | 'itch';
export type ExternalIntent = 'login' | 'link';

export interface ExternalProviderInfo {
  id: ExternalProviderId;
  name: string;
}

export interface ExternalStartResponse {
  redirectUrl: string;
  /** Binds the callback to this browser: kept in sessionStorage and sent back on `/complete`. */
  browserNonce: string;
}

export interface ExternalCompleteRequest {
  code: string;
  browserNonce: string | null;
  userName?: string;
}

export interface ExternalStartRequest {
  intent: ExternalIntent;
  returnUrl?: string;
  existingOwnerId?: string | null;
}

export type ExternalCompleteResponse =
  | { status: 'signedIn'; auth: AuthResponse; returnUrl: string }
  | { status: 'nameRequired'; provider: ExternalProviderId; suggestedUserName: string }
  | { status: 'linked'; provider: ExternalProviderId; returnUrl: string };

export interface ExternalLink {
  provider: ExternalProviderId;
  displayName: string;
  linkedAt: string;
}

export interface ExternalLinksResponse {
  hasPassword: boolean;
  links: ExternalLink[];
}

export interface SetPasswordRequest {
  newPassword: string;
  currentPassword?: string;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  user: UserResponse;
}

/** `POST /auth/login` for an account with two-factor on: no session yet, a code goes to `POST /auth/login/2fa`. */
export interface TwoFactorRequiredResponse {
  status: 'twoFactorRequired';
  challenge: string;
}

export interface TwoFactorStatusResponse {
  enabled: boolean;
  recoveryCodesLeft: number;
}

export interface TwoFactorSetupResponse {
  /** Base32, for typing into an authenticator app by hand. */
  secret: string;
  /** What the QR code encodes. */
  otpauthUri: string;
}

export interface TwoFactorRecoveryCodesResponse {
  recoveryCodes: string[];
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AdminWorldContracts.cs.

export interface AdminWorldResponse {
  id: string;
  name: string;
  status: string;
  maxPlayers: number;
  playerCount: number;
  /** How many new players could still found on the map right now; nearby start positions block each other. */
  freeSpawnCount: number;
  spawnCount: number;
  speedFactor: number;
  startsAt: string | null;
  joinsClosed: boolean;
  frozenIslesEnabled: boolean;
  mountainStyle: MountainStyle;
  /** Whether the renown buildings earn follows the world speed factor. */
  renownFollowsSpeed: boolean;
  /** Left out of every public world list for non-admins. */
  hidden: boolean;
  endbossAt: string | null;
  endbossTriggeredAt: string | null;
  runState: string;
  runStateSince: string;
  createdAt: string;
  seed: number;
  generation: WorldGenerationSettings;
  /** Why generation failed; set only when `status` is `failed`. */
  creationError: string | null;
  /** Copies of each rune in this world; null while not set. */
  runeCopies: number | null;
  /** Bifröst pacing in hours (null while not set). */
  /** Hours between two circles waking. */
  bifrostWakeIntervalHours: number | null;
  /** Hours the aurora shows on the map before its circle wakes. */
  bifrostLeadTimeHours: number | null;
  /** When the midgame starts (set by an admin, may be now); null while none is scheduled. */
  midgameAt: string | null;
  /** When the midgame actually started; null until it has. The midgame settings are fixed from then on. */
  midgameStartedAt: string | null;
}

/** One island on the midgame wizard's map (`MidgameIslandResponse`). */
export interface MidgameIslandResponse {
  id: string;
  index: number;
  name: string;
  q: number;
  r: number;
  /** No settlement on it. */
  free: boolean;
  /** Share of its land without a building, 0 to 1; approximate. */
  freeLandShare: number;
}

/** What the midgame wizard shows for a world (`GET /admin/worlds/{id}/rune-settings/suggestion`). */
export interface RuneSettingsSuggestionResponse {
  /** Islands with no settlement that are not wasted. */
  freeIslands: number;
  expectedPlayers: number;
  copiesByIslands: number;
  copiesByPlayers: number;
  recommendedCopies: number;
  minCopies: number;
  defaultBifrostWakeIntervalHours: number;
  defaultBifrostLeadTimeHours: number;
  /** Every island that is not wasted, in island order. */
  islands: MidgameIslandResponse[];
}

/**
 * The world's current island/mountain generation parameters (everything in
 * `WorldGenerationOptions` but the seed and radius, which the admin UI
 * already surfaces separately) — read-only; see
 * `WorldGenerationSettingsOverrides` for the settable counterpart sent on
 * preview/reseed requests.
 */
export interface WorldGenerationSettings {
  islandCellSize: number;
  islandChance: number;
  islandMinWidth: number;
  islandMaxWidth: number;
  islandMinSegments: number;
  islandMaxSegments: number;
  islandMinElongation: number;
  islandMaxElongation: number;
  islandMinBend: number;
  islandMaxBend: number;
  islandCoastWarp: number;
  islandCoastWarpScale: number;
  islandCoastNoise: number;
  islandCoastNoiseScale: number;
  islandSmallShare: number;
  islandLargeShare: number;
  beachThreshold: number;
  mountainThreshold: number;
  mountainRockiness: number;
  forestRockiness: number;
  generationVersion: number;
  minimumIslandTiles: number;
  islandMaxReach: number;
  islandMinGap: number;
}

/**
 * Same fields as `WorldGenerationSettings`, all optional: a preview/reseed
 * request only overrides the ones it sends, leaving every other parameter at
 * the world's current value.
 */
export interface WorldGenerationSettingsOverrides {
  islandCellSize?: number;
  islandChance?: number;
  islandMinWidth?: number;
  islandMaxWidth?: number;
  islandMinSegments?: number;
  islandMaxSegments?: number;
  islandMinElongation?: number;
  islandMaxElongation?: number;
  islandMinBend?: number;
  islandMaxBend?: number;
  islandCoastWarp?: number;
  islandCoastWarpScale?: number;
  islandCoastNoise?: number;
  islandCoastNoiseScale?: number;
  islandSmallShare?: number;
  islandLargeShare?: number;
  beachThreshold?: number;
  mountainThreshold?: number;
  mountainRockiness?: number;
  forestRockiness?: number;
  generationVersion?: number;
  minimumIslandTiles?: number;
  islandMaxReach?: number;
  islandMinGap?: number;
}

/**
 * All fields optional: only send what should change. `startsAt`/`endbossAt`
 * are omitted from the request body (not sent as `null`) when left
 * unchanged — send explicit `null` to clear them, matching the backend's
 * `Optional<T>` PATCH semantics (see `Bjarnoy.Api.Json.Optional`).
 */
export interface UpdateWorldSettingsRequest {
  name?: string;
  speedFactor?: number;
  startsAt?: string | null;
  joinsClosed?: boolean;
  frozenIslesEnabled?: boolean;
  /** Art only: no reseed. */
  mountainStyle?: MountainStyle;
  renownFollowsSpeed?: boolean;
  hidden?: boolean;
  endbossAt?: string | null;
  /** Scheduling a midgame (a value, may be now) needs the three settings below, sent here or already stored; refused once started. */
  midgameAt?: string | null;
  runeCopies?: number;
  bifrostWakeIntervalHours?: number;
  bifrostLeadTimeHours?: number;
}

/** `action`: one of `pause`, `maintenance`, `lock`, `resume`. */
export interface SetWorldRunStateRequest {
  action: string;
  graceMinutes?: number;
}

/** Issue #133: a candidate map to look at. `seed` omitted means "draw one at random". */
export interface PreviewWorldSeedRequest {
  seed?: number;
  radius?: number;
  generation?: WorldGenerationSettingsOverrides;
}

/**
 * A generated-but-not-stored island. Deliberately has no `id`, unlike
 * `IslandResponse`: nothing was persisted, so there is nothing to have one.
 */
export interface PreviewIslandResponse {
  index: number;
  name: string;
  q: number;
  r: number;
  tileCount: number;
  startPositions: TileCoordinate[];
  riverTiles: RiverTileResponse[];
  giants: GiantResponse[];
  camps: CampResponse[];
  bogTiles: BogTileResponse[];
  utgardWalls?: UtgardWallResponse[];
  jotunTowers?: JotunTowerResponse[];
  /** True for an island generated from the wasted-island terrain layer (its river tiles are lava streams). */
  wasted: boolean;
}

export interface WorldSeedPreviewResponse {
  worldId: string;
  seed: number;
  radius: number;
  islandCount: number;
  landTileCount: number;
  islands: PreviewIslandResponse[];
  /** The full generation constants (world radius included) the candidate was generated with. */
  generation: WorldGenerationResponse;
  /** The candidate's world review: cut-off land, missing bogs, islands without landing spots, broken generator guarantees. */
  review: WorldReviewResponse;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AdminWorldReviewContracts.cs.

export type WorldReviewFindingKind =
  | 'cutOffLand'
  | 'missingBog'
  | 'noLandingSpots'
  | 'bogRuleViolation'
  | 'inlandRiverMouth'
  | 'wastedNearGreen';

export type WorldReviewSeverity = 'error' | 'warn' | 'info';

/** The counts of a world review. `cutOffShare`/`worstIslandCutOffShare` are fractions (0.02 = 2%). */
export interface WorldReviewSummary {
  seed: number;
  radius: number;
  greenIslands: number;
  wastedIslands: number;
  landTiles: number;
  landingSpots: number;
  islandsWithLandingCandidate: number;
  islandsWithoutLandingSpots: number;
  islandsMissingBog: number;
  /** Reported cut-off regions (at least the backend's minimum region size). */
  cutOffRegions: number;
  /** Every cut-off walkable hex, small regions included. */
  cutOffTiles: number;
  cutOffShare: number;
  worstIslandCutOffShare: number;
  bogRuleViolations: number;
  inlandRiverMouths: number;
  wastedNearGreen: number;
  errors: number;
  warnings: number;
  infos: number;
}

export interface WorldReviewFinding {
  kind: WorldReviewFindingKind;
  severity: WorldReviewSeverity;
  /** The island's index in the preview (`PreviewIslandResponse.index`). */
  island: number;
  /** A representative hex the preview map can centre on. */
  q: number;
  r: number;
  /** Hexes involved (a cut-off region's size, a violation count, a distance), or 0. */
  size: number;
  /** A short English description from the backend. */
  message: string;
}

export interface WorldReviewResponse {
  summary: WorldReviewSummary;
  /** Worst first. */
  findings: WorldReviewFinding[];
}

/** Reviews `count` (at most 8) consecutive seeds from `seedFrom`; radius/generation as in `PreviewWorldSeedRequest`. */
export interface ReviewWorldSeedsRequest {
  seedFrom: number;
  count?: number;
  radius?: number;
  generation?: WorldGenerationSettingsOverrides;
}

export interface WorldSeedReviewResponse {
  worldId: string;
  radius: number;
  /** Best first: fewest errors, then warnings, then cut-off land, then most landing spots. */
  seeds: WorldReviewSummary[];
  generation: WorldGenerationResponse;
}

/**
 * Regenerates a world's map, destroying every settlement in it.
 * `confirmWorldName` must be the world's exact name, re-typed by the admin —
 * the backend refuses the request otherwise.
 */
export interface ReseedWorldRequest {
  confirmWorldName: string;
  seed?: number;
  radius?: number;
  generation?: WorldGenerationSettingsOverrides;
}

export interface ReseedWorldResponse {
  world: AdminWorldResponse;
  seed: number;
  islandCount: number;
  deletedSettlements: number;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AdminUserContracts.cs.

/**
 * One autocomplete hit. `kind: 'user'` is a registered account (with `userId`); `kind: 'anonymous'` is a player without
 * an account, identified by `settlementId` (`userName` then holds the jarl name). `via` says what matched.
 */
export interface AdminUserLookupResponse {
  kind: 'user' | 'anonymous';
  userId: string | null;
  userName: string;
  displayName: string | null;
  status: string | null;
  via: 'user' | 'settlement' | 'jarl';
  matchedName: string | null;
  worldName: string | null;
  settlementId: string | null;
  settlementName: string | null;
}

export interface AdminUserResponse {
  id: string;
  userName: string;
  displayName: string | null;
  /** The account holds `admin.sysadmin` in all worlds. */
  isSysadmin: boolean;
  /** The account holds any admin permission: then only a sysadmin may lock it out. */
  hasAdminPermissions: boolean;
  /** Names of the roles the account holds, directly or through a group. */
  roles: string[];
  status: string;
  statusReason: string | null;
  statusChangedAt: string | null;
  settlementCount: number;
  createdAt: string;
  lastLoginAt: string | null;
  isPremium: boolean;
  twoFactorEnabled: boolean;
  /** Admin-granted places in the waiting build queue of every settlement the account owns (with or without premium). */
  extraQueueSlots: number;
}

export interface AdminUserSettlementSummary {
  id: string;
  worldId: string;
  worldName: string;
  name: string;
}

export interface AdminUserDetailResponse {
  id: string;
  userName: string;
  displayName: string | null;
  isSysadmin: boolean;
  hasAdminPermissions: boolean;
  roles: string[];
  status: string;
  statusReason: string | null;
  statusChangedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  settlements: AdminUserSettlementSummary[];
}

export interface PagedAdminUsersResponse {
  items: AdminUserResponse[];
  totalCount: number;
  page: number;
  pageSize: number;
}

/** All fields optional: only send what should change. */
export interface UpdateAdminUserRequest {
  displayName?: string;
}

/** `status`: one of `active`, `locked`, `banned`. */
export interface SetUserStatusRequest {
  status: string;
  reason?: string;
}

export interface SetUserPremiumRequest {
  isPremium: boolean;
}

export interface SetUserRenownRequest {
  worldId: string;
  renown: number;
}

/** One player's stored renown total in a world; players without a row have 0. */
export interface AdminWorldRenownEntry {
  userId: string;
  renown: number;
}

export interface SetUserExtraQueueSlotsRequest {
  extraQueueSlots: number;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AdminSettlementContracts.cs.

export interface AdminSettlementSummary {
  id: string;
  worldId: string;
  worldName: string;
  name: string;
  ownerName: string;
  q: number;
  r: number;
  longhouseLevel: number;
}

export interface PagedAdminSettlementsResponse {
  items: AdminSettlementSummary[];
  totalCount: number;
  page: number;
  pageSize: number;
}

/** Signed deltas; a negative value removes resources. Omitted components default to 0. */
export interface GrantResourcesRequest {
  wood?: number;
  stone?: number;
  food?: number;
  iron?: number;
}

export interface SetBuildingLevelRequest {
  level: number;
}

/** Which of a settlement's two queues an admin's instant build should finish. */
export interface CompleteQueuesRequest {
  builds?: boolean;
  training?: boolean;
}

export interface CompleteQueuesResponse {
  completedBuilds: number;
  completedTraining: number;
  settlement: SettlementResponse;
}

export interface PlaceBuildingRequest {
  building: string;
  level: number;
}

/** An admin's accepted building placement: the settlement as it stands, and what the placement did that the normal rules refuse. */
export interface AdminPlaceBuildingResponse {
  settlement: SettlementResponse;
  /** Codes the editor words itself: `placedOnRiverHex` (the placement went through all the same). */
  warnings: string[];
}

/** Signed: a positive count creates units, a negative one removes them. */
export interface AdjustGarrisonRequest {
  unit: string;
  /** The garrison spot the units are created at or removed from. */
  spot: HexPoint;
  count: number;
}

/** One hex of a settlement's claimed area, as the graphical editor paints it. */
export interface AdminSettlementHexResponse {
  q: number;
  r: number;
  terrain: string;
  isCoastalWater: boolean;
  building: string | null;
  level: number | null;
  isCentre: boolean;
  /** The island's persisted bog tile on this hex (kind, creek flow, lake-shore edges), if any. */
  bog?: BogTileResponse | null;
  /** The island's persisted river tile on this hex (shape, flow, width), if any. */
  river?: RiverTileResponse | null;
}

export interface AdminSettlementLayoutResponse {
  settlementId: string;
  claimRadius: number;
  hexes: AdminSettlementHexResponse[];
  buildingTypes: string[];
  maxLevel: number;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AdminArmyContracts.cs.

export interface AdminUnitCountRequest {
  unit: string;
  count: number;
}

export interface AdminEditArmyRequest {
  units?: AdminUnitCountRequest[];
  provisions?: number;
  /** Retimes the current journey to land this many game-minutes from now; 0 lands it at once. */
  arriveInMinutes?: number;
  position?: { q: number; r: number };
}

export interface AdminArmyResponse {
  army: ArmyResponse;
  worldId: string;
  /** Null for an army without a home. */
  settlementName: string | null;
  ownerName: string;
  /** Loot the army carries home and has not deposited yet. */
  loot: ResourceLine;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/ConversationContracts.cs.

export type ConversationKind = 'direct' | 'group' | 'guild';

export interface UserBriefResponse {
  id: string;
  userName: string;
  displayName: string | null;
}

export interface GuildBriefResponse {
  id: string;
  name: string;
  tag: string;
}

export interface ConversationLastMessageResponse {
  id: string;
  senderUserId: string;
  senderName: string;
  bodyPreview: string;
  attachmentCount: number;
  sentAt: string;
}

export interface ConversationItemResponse {
  id: string;
  kind: ConversationKind;
  /** The group's name; null for the other kinds. */
  name: string | null;
  guild: GuildBriefResponse | null;
  /** A direct chat's other player. */
  otherUser: UserBriefResponse | null;
  /** The first two members besides the caller. */
  membersPreview: UserBriefResponse[];
  memberCount: number;
  lastMessage: ConversationLastMessageResponse | null;
  unreadCount: number;
  createdAt: string;
  /** Every member; only on the single-conversation read. */
  members?: UserBriefResponse[] | null;
}

export interface PagedConversationItemsResponse {
  items: ConversationItemResponse[];
  page: number;
  pageSize: number;
}

export interface UnreadCountResponse {
  unread: number;
}

/** A player a group may be started with, and the tag of the guild that makes them eligible. */
export interface GroupCandidateResponse {
  id: string;
  userName: string;
  displayName: string | null;
  guildTag: string;
}

export interface CreateGroupRequest {
  name: string;
  memberUserIds: string[];
}

export interface ShareReportRequest {
  worldId: string;
  kind: string;
  reportId: string;
}

export interface SendConversationMessageRequest {
  body?: string;
  reports?: ShareReportRequest[];
}

/** The report card a message attachment carries; PR C renders it. Every field the report kind lacks is null. */
export interface ReportAttachmentSummary {
  attachmentId: string;
  kind: string;
  reportId: string;
  worldId: string;
  occurredAt: string | null;
  /** `victory`, `defeat`, `tie` (a field battle nobody won) or `other`. */
  outcome: string | null;
  mission: string | null;
  route: { from: string | null; to: string | null } | null;
  troops: { type: string; sent: number | null; lost: number }[] | null;
  loot: ResourceLine | null;
}

export interface ConversationMessageResponse {
  id: string;
  conversationId: string;
  senderUserId: string;
  senderUserName: string;
  senderDisplayName: string | null;
  body: string;
  sentAt: string;
  attachments: ReportAttachmentSummary[];
  /** Only on the caller's own direct-chat messages, when the other player read it and the caller may see that. */
  readAt: string | null;
  readReceiptVisible: boolean;
}

/** `kind` is `battle`, `field`, `camp`, `army` or `trade`; `report` is that kind's own response, as the sharer's side sees it; `worldId` the world it is from; `sharerUserId`/`sharerName` who shared it. */
export type SharedReportResponse = { worldId: string; sharerUserId: string; sharerName: string } & (
  | { kind: 'battle'; report: BattleReportResponse }
  | { kind: 'field'; report: FieldBattleReportResponse }
  | { kind: 'camp'; report: CampReportResponse }
  | { kind: 'army'; report: ArmyReportResponse }
  | { kind: 'trade'; report: TradeReportResponse }
);

export interface PagedConversationMessagesResponse {
  items: ConversationMessageResponse[];
  totalCount: number;
  page: number;
  pageSize: number;
}

export interface MarkReadResponse {
  markedRead: number;
}

export interface ReportMessageRequest {
  reason: string;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/ProfileContracts.cs.

export interface ProfileResponse {
  id: string;
  userName: string;
  displayName: string | null;
  /** Plain text with significant whitespace (ASCII art) — render escaped, `white-space: pre`. */
  bio: string | null;
  createdAt: string;
  settlementCount: number;
}

/** `bio: null` (or empty) clears the bio. */
export interface UpdateBioRequest {
  bio: string | null;
}

/** `preferredLocale: null` clears the saved preference. */
export interface UpdateLocaleRequest {
  preferredLocale: string | null;
}

export interface ReportProfileRequest {
  reason: string;
  note?: string | null;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/ChatContracts.cs — the
// generic moderation queue behind both chat message reports and profile
// reports (previously a separate ProfileReportResponse/profile_reports
// system, unified onto this one queue).

export interface ReportResponse {
  id: string;
  reporterUserId: string;
  reporterUserName: string;
  reportedUserId: string;
  reportedUserName: string;
  /** One of `chatMessage`, `profileBio`. */
  sourceType: string;
  sourceId: string;
  contextSnapshot: string;
  reason: string;
  note: string | null;
  createdAt: string;
  /** One of `pending`, `resolved`, `dismissed`, `actioned`. */
  status: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface PagedReportsResponse {
  items: ReportResponse[];
  totalCount: number;
  page: number;
  pageSize: number;
}

/** `outcome`: one of `resolved`, `dismissed`, `actioned`. */
export interface ResolveReportRequest {
  outcome: string;
  note?: string | null;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/AdminActivityContracts.cs.

export interface ActivityBucket {
  bucketStart: string;
  activeUserCount: number;
}

/** `bucket`: one of `day`, `hour` (echoes the request, defaulting to `day`). */
export interface ActivitySummaryResponse {
  from: string;
  to: string;
  bucket: string;
  buckets: ActivityBucket[];
}

/** `lastActiveAtUtc` is null for a user who has never been tracked — sorted after everyone with activity. */
export interface AdminActivityUser {
  userId: string;
  userName: string;
  displayName: string | null;
  lastActiveAtUtc: string | null;
}

export interface PagedAdminActivityUsersResponse {
  items: AdminActivityUser[];
  totalCount: number;
  page: number;
  pageSize: number;
}

export interface ActivitySessionWindow {
  startedAtUtc: string;
  lastSeenAtUtc: string;
}

/**
 * `totalActiveDuration` is a .NET `TimeSpan` serialized by System.Text.Json's
 * default converter — an ISO-8601-ish `"d.hh:mm:ss.fffffff"` string, NOT a
 * plain number of seconds. Don't parse it as one; either parse the string
 * format properly or derive a total from `sessions` client-side.
 */
export interface AdminUserActivityDetailResponse {
  userId: string;
  from: string;
  to: string;
  sessionCount: number;
  totalActiveDuration: string;
  sessions: ActivitySessionWindow[];
}

export interface ProblemDetails {
  title?: string;
  detail?: string;
  status?: number;
  /**
   * Machine-readable rejection reason, present on FoundSettlement's and
   * QueueBuild's 409s — see `Bjarnoy.Infrastructure.Services.FoundingRejection`
   * and `Bjarnoy.Domain.Buildings.BuildRejection`. Several distinct
   * rejections (AlreadyFounded/PlotTaken/TooCloseToNeighbour;
   * NoFreeSlot/QueueFull/AlreadyQueuedOnHex; ...) share the same 409 status
   * but call for very different frontend reactions — `NoFreeSlot` in
   * particular (issue #158) is the premium-upsell moment — so this is what
   * actually distinguishes them.
   */
  rejection?: string;
  /**
   * `AuthErrorResponse`'s snake_case error code (`user_banned`, `user_locked`,
   * `not_owner`, `authentication_required`, `premium_required`) — a
   * completely separate wire shape from the RFC 7807 fields above, but the
   * backend serializes both under the same JSON body on error responses, so
   * it's typed here rather than as a second interface callers would need to
   * union in.
   */
  error?: string;
  /** Present on the plot-suggestion endpoint's `AlreadyFounded` 409 — the caller's existing settlement id. */
  existingSettlementId?: string;
  /** Present on a `RouteTooLong` 409 — how far (whole percent of the straight-line distance) the route search got before it gave up. */
  routeProgressPercent?: number;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/LeaderboardContracts.cs.

export type LeaderboardScope = 'user' | 'settlement' | 'guild';

export type LeaderboardCategory =
  | 'score'
  | 'biggestSettlement'
  | 'weeklyScoreGained'
  | 'weeklyFightsWon'
  | 'weeklyFightsLost'
  | 'weeklyResourcesLooted'
  | 'biggestArmy';

/**
 * `reason` is set only when `available` is false — one of `noBattleSystemYet`,
 * `noArmySystemYet`, `noGuildSystemYet`, `noWeeklyWindowsYet`, `notComputedYet`,
 * or `unknownBoard` (issue #43 §5).
 */
export interface LeaderboardBoardInfoResponse {
  scope: LeaderboardScope;
  category: LeaderboardCategory;
  available: boolean;
  reason: string | null;
  computedAt: string | null;
  entryCount: number | null;
  /** The caller's rank on this board; `null` when anonymous, the board is dark, or the caller has no entry. */
  myRank: number | null;
}

export interface WeeklyWindowResponse {
  periodStart: string;
  periodEnd: string;
}

export interface LeaderboardDirectoryResponse {
  boards: LeaderboardBoardInfoResponse[];
  weeklyWindows: WeeklyWindowResponse[];
}

/** `delta`: `previousRank` minus `rank` — positive means the subject moved up. `null` for a new entrant. */
export interface LeaderboardEntryResponse {
  rank: number;
  subjectId: string;
  subjectName: string;
  value: number;
  previousRank: number | null;
  delta: number | null;
}

export interface LeaderboardBoardResponse {
  scope: LeaderboardScope;
  category: LeaderboardCategory;
  available: boolean;
  reason: string | null;
  isFinal: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  computedAt: string | null;
  items: LeaderboardEntryResponse[];
  nextAfterRank: number | null;
}

export interface WeeklyStatResponse {
  periodStart: string;
  periodEnd: string;
  isFinal: boolean;
  scoreGained: number;
}

export interface WeeklyStatsPageResponse {
  items: WeeklyStatResponse[];
  nextCursor: string | null;
}

export interface LeaderboardMeResponse {
  myRank: number;
  items: LeaderboardEntryResponse[];
}

/**
 * Another building the settlement must already have standing, at `level` or
 * higher, before this one may be placed — see BuildingPrerequisiteResponse.
 */
export interface BuildingPrerequisiteResponse {
  type: string;
  level: number;
  /** Set when the prerequisite applies only on islands of that soil (the meadery's Farm on wheat, Pumpkin Farm on pumpkin); absent: every island. */
  soil?: IslandSoil | null;
}

/** The crop an island's soil grows — `SoilType` on the backend. */
export type IslandSoil = 'wheat' | 'pumpkin';

/** A single (building type, level) entry from the tech-tree catalogue — see `GET /api/v1/buildings`. */
export interface BuildingDefinitionResponse {
  type: string;
  level: number;
  cost: ResourceLine;
  buildSeconds: number;
  productionPerHour: ResourceLine;
  storageCapacity: ResourceLine;
  /** Empty both for "any land" and for a requiresCoastalWater building — check that flag first. */
  allowedTerrain: string[];
  /** Placed on shallow (coastal) water instead of any land terrain — see BuildingDefinition.RequiresCoastalWater. */
  requiresCoastalWater: boolean;
  /** Land terrain AND (as an exception) coastal water: the palisade's sea end. */
  alsoOnCoastalWater?: boolean;
  /** Also stands on an inland-lake hex beside land (the fishing hut) — see BuildingDefinition.AlsoOnInlandLakeShore. */
  alsoOnInlandLakeShore?: boolean;
  requiredLonghouseLevel: number;
  /** Construction slots one order for this building occupies while building — ignored when `occupiesMostSlots` is set. */
  slotCost: number;
  /** When set, an order for this level always occupies every slot the settlement currently has (the Longhouse's rule). */
  occupiesMostSlots: boolean;
  /**
   * Radius (in hexes) of the claim disc this building/level contributes, or
   * 0 for a building that contributes none — see BuildingDefinition.ClaimRadius.
   * Non-zero only for `longhouse` (the settlement's own centre-disc radius)
   * and `tower` (that tower's own satellite-disc radius, centred on the
   * tower itself).
   */
  claimRadius: number;
  /**
   * Other buildings that must stand before this one may be placed — *all* of
   * them, not any one. Empty when there are none. These gate placement, so
   * they are listed on the level whose construction they gate: level 1 for
   * every building today, and every level for `greatstorehouse` (a flat
   * level-10-only tier).
   */
  prerequisites: BuildingPrerequisiteResponse[];
  /**
   * The island soil the building can be newly placed on (farm, crop mill: `wheat`; pumpkin farm: `pumpkin`), or null for any island.
   * Levelling one already standing is never refused by it.
   */
  requiredSoil?: IslandSoil | null;
  /**
   * The build ring's group this building is listed under (`resource`, `military`, `logistics`, `defense`, `religion`, `water`), or
   * null for the one building the ring never lists (the longhouse). The ring is built from it (`lib/map/placementRules.ts`).
   */
  ringCategory: string | null;
  /** The building's position within its ring category (ascending). */
  ringOrder: number;
  /** Can no longer be placed anew (the quarry); standing ones keep working. */
  newPlacementDisabled: boolean;
  /** Bog tile kinds the building must stand on (bog-ore works, clay brickworks: `bog`; hammer forge: `creek`). Empty: no such requirement. */
  requiresBogKinds: string[];
  /** Bog tile kinds a land building may also stand on (the tower and the walls: plain moss, `bog`). */
  alsoOnBogKinds: string[];
  /** Bog tile kinds a coastal-water building may stand on instead of coastal water (the fishing hut: `half`). */
  lakeShoreKinds: string[];
  /** River tile shapes the building's own hex must have (sawmill, crop mill, bridge). Empty: it never stands on a river hex. */
  requiresRiverShapes: string[];
  /** River art variants that disqualify an otherwise matching shape (the sawmill: `loop`). */
  excludedRiverVariants: string[];
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/GuildContracts.cs.

export type GuildRole = 'leader' | 'officer' | 'member';

export type GuildBoardTopicKind = 'discussion' | 'announcement' | 'report';

export type PeaceTreatyStatus = 'proposed' | 'active' | 'rejected' | 'withdrawn' | 'broken';

export interface CreateGuildRequest {
  name: string;
  tag: string;
  description?: string | null;
}

export interface SetGuildMemberRoleRequest {
  role: GuildRole;
}

export interface CreateGuildTopicRequest {
  title: string;
  kind: GuildBoardTopicKind;
  body: string;
}

export interface CreateGuildPostRequest {
  body: string;
}

export interface ProposeTreatyRequest {
  targetGuildId: string;
}

export interface GuildMemberResponse {
  userId: string;
  role: GuildRole;
  joinedAt: string;
}

/** The member cap and treaty cap a guild currently has — see `GuildRules` on the backend. */
export interface GuildCapsResponse {
  memberCap: number;
  maxActivePeaceTreaties: number;
}

export interface GuildResponse {
  id: string;
  worldId: string;
  name: string;
  tag: string;
  description: string | null;
  memberCount: number;
  createdAt: string;
  members: GuildMemberResponse[];
}

export interface GuildBoardPostResponse {
  id: string;
  authorUserId: string;
  body: string;
  createdAt: string;
}

/** `kind: 'report'` flags this topic for a future game-event-reports feature — not implemented yet. */
export interface GuildBoardTopicResponse {
  id: string;
  guildId: string;
  authorUserId: string;
  title: string;
  kind: GuildBoardTopicKind;
  pinned: boolean;
  locked: boolean;
  createdAt: string;
  posts: GuildBoardPostResponse[];
}

export interface GuildTreatyResponse {
  id: string;
  proposerGuildId: string;
  targetGuildId: string;
  status: PeaceTreatyStatus;
  proposedAt: string;
  respondedAt: string | null;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/ArmyContracts.cs (issue #40
// phase 2: dispatching an army on a "move" mission, waypoint editing, and
// live position/path rendering). Only Move-mission fields are used by any
// UI this phase builds, but the request/response shapes themselves already
// cover attack/support/raid too (Mission/TargetSettlementId/TargetBuildingCoord)
// so a later phase can add that UI without reshaping these types.

export interface HexPoint {
  q: number;
  r: number;
}

export interface UnitCountRequest {
  unit: string;
  count: number;
}

/** One group of a dispatch: the units that leave from one garrison spot. */
export interface DispatchFromSpot {
  spot: HexPoint;
  units: UnitCountRequest[];
}

/**
 * `waypoints`: ordered intermediate hexes, empty/omitted for a direct route.
 * `destination`: required for `mission: 'move'` (the default); ignored for
 * attack/support/raid, whose destination is the target settlement's own hex
 * (a fleet attack/raid sails to `targetBuildingCoord` instead). `provisions`: food loaded onto the army, capped by carry capacity
 * and what the settlement can afford.
 */
export interface DispatchArmyRequest {
  /** The units split by the garrison spot each group leaves from. */
  from: DispatchFromSpot[];
  waypoints?: HexPoint[];
  destination?: HexPoint;
  provisions: number;
  mission?: string;
  targetSettlementId?: string;
  /** Attack: the building to hit. Support: the host's garrison spot the army joins (required). */
  targetBuildingCoord?: HexPoint;
}

/**
 * Sends an army already out in the field onward (issue #156 phase 1) — "move on" when it's standing at its destination, "append
 * goal" when it's still travelling — on any mission, and a standing army optionally only in part. Mirrors `FieldOrderRequest`.
 * `destination` is required for move and hunt (the camp's hex); an attack or support derives it from `targetSettlementId`.
 * `units` omitted sends the whole army; fewer split it (a standing army only).
 */
export interface FieldOrderRequest {
  waypoints?: HexPoint[];
  destination?: HexPoint;
  mission?: 'move' | 'attack' | 'support' | 'hunt' | 'found' | 'setupcamp';
  targetSettlementId?: string;
  targetBuildingCoord?: HexPoint;
  units?: { unit: string; count: number }[];
}

/**
 * Mirrors `MovementResponse` — the full outbound route, start and destination
 * included.
 *
 * `cumulativeHours` is the per-hex schedule for `path` (`[0]` is always 0,
 * same length as `path`), and `returnCumulativeHours` the same for
 * `returnPath` measured from `turnAroundAt`. `edgeHours` (`returnEdgeHours`)
 * is when the army crosses the edge into each hex (`[0]` is 0, same length,
 * each between its two hex centres' cumulative hours): a step is billed half
 * at the hex left and half at the hex entered. Issue #94 exposed them so the
 * map can interpolate an army's live position per leg (see
 * `lib/units/armyProgress.ts`) — legs cost wildly different amounts of time
 * on mixed terrain, so spreading the trip evenly over the path drifts away
 * from the authoritative `position` the backend reports.
 */
export interface MovementResponse {
  departedAt: string;
  path: HexPoint[];
  cumulativeHours: number[];
  edgeHours: number[];
  arrivesAt: string;
  returnPath: HexPoint[];
  returnCumulativeHours: number[];
  returnEdgeHours: number[];
  turnAroundAt: string;
  returnArrivesAt: string;
  isReturning: boolean;
  /** The army cannot get home and stays on the last hex of `path` (that hex alone, or the walk there when a wall closed its way); `ArmyResponse.starvesAt` is when its food runs out and the whole army dies. */
  isStranded: boolean;
  /** The army is fleeing after a lost field battle (on its way home or stranded): it takes field orders from where it is, and an order ends its flee protection. */
  isFleeing: boolean;
}

/**
 * Mirrors `ForeignMovementResponse`: the short stretch of a foreign army's route its viewer may see (`docs/design/map-fog-v2.md` §1g),
 * rebased to start at the hex the marker last passed — same fields and meaning as `MovementResponse` for that stretch alone, no return route.
 */
export interface ForeignMovementResponse {
  departedAt: string;
  path: HexPoint[];
  cumulativeHours: number[];
  edgeHours: number[];
  arrivesAt: string;
}

/**
 * Mirrors `ForeignArmyResponse` (`GET /worlds/{id}/foreign-armies`): a marching army of another player inside the viewer's sight. Only
 * which realm it belongs to, flag or ship, where it is, its next stretch of route and its units (`stacks`): no mission, target or provisions.
 */
export interface ForeignArmyResponse {
  id: string;
  /** Null for an army without a home. */
  settlementId: string | null;
  /** How the army's owner stands to the viewer (never the owner's ids): picks its colour, for an army without a home too. */
  relation: 'mine' | 'guild' | 'treaty' | 'rival';
  isFleet: boolean;
  position: HexPoint;
  movement: ForeignMovementResponse;
  /** The units the army is made of, exact; what a viewer sees when they point at or tap its marker. */
  stacks: ArmyUnitStackResponse[];
  /**
   * How far the army sees, for the live fog. Only for an army whose owner shares vision with the viewer (a guildmate,
   * docs/design/map-fog-v2.md §1a); null otherwise, so a rival's radius never leaks.
   */
  visionRadius: number | null;
}

/**
 * Mirrors `ArmyResponse`. `atHome`/`supporting` are mutually exclusive with
 * `movement` being non-null (an army is either in transit, at home, or a
 * guest garrison elsewhere). `position` is already resolved server-side
 * (`Movement.PositionAt`) to the last hex actually reached — no client-side
 * A* or interpolation needed to know "where is it now", though the frontend
 * may still interpolate visually between `position` and the next `path`
 * point for smoother rendering between polls (see `ArmyPanel.vue`).
 */
export interface ArmyResponse {
  id: string;
  /** The army's home settlement; null for an army without a home (its beach camp was destroyed): it cannot be recalled, it still takes field orders. */
  settlementId: string | null;
  mission: string;
  targetSettlementId: string | null;
  atHome: boolean;
  supporting: boolean;
  position: HexPoint;
  provisions: number;
  /** What the army carries off its raids and set-out: a camp builders' army starts with one camp cost per full set of builders. */
  loot?: ResourceLine;
  totalSpeed: number;
  totalUpkeepPerHour: number;
  /** Rings of the map the army sees around itself while it travels: its best-sighted unit type plus the home settlement's Odin's Ravens (`ArmyResponse.VisionRadius`). The live fog layer draws it as is. */
  visionRadius: number;
  stacks: ArmyUnitStackResponse[];
  movement: MovementResponse | null;
  /** When the provisions of an army that cannot get home run out and the whole army dies; null for every other army. */
  starvesAt: string | null;
  /** Set while this army is one group of a gathering army from several garrison spots; all groups of one army share it. */
  gatheringId?: string | null;
  /** The hex the groups of a gathering army meet on. */
  gatherHex?: HexPoint | null;
  /** When the gathering leaves the meeting hex for its target (`Gathering.DepartAt`); a group that has arrived waits there until then. */
  gatherDepartsAt?: string | null;
}

export interface ArmyUnitStackResponse {
  unit: string;
  count: number;
}

/** An army as it appears in a settlement's army list — lighter than `ArmyResponse`. */
export interface ArmySummary {
  id: string;
  /** The army's home settlement; null for an army without a home, which every realm of its owner lists. */
  settlementId: string | null;
  mission: string;
  atHome: boolean;
  supporting: boolean;
  position: HexPoint;
}

/**
 * Mirrors `GuestArmySummary` (issue #40 phase 4) — a Support army as its
 * *host* settlement sees it: counts only, with no route or provisions (the host can only send a
 * guest home, via `sendGuestHome`; its owner recalls it from their own
 * settlement's `armies`). `ownerSettlementId`
 * is the guest's home, not its current location (which is always the
 * settlement it stands at).
 */
export interface GuestArmySummary {
  armyId: string;
  /** Null for a guest without a home. */
  ownerSettlementId: string | null;
  totalUpkeepPerHour: number;
  stacks: ArmyUnitStackResponse[];
}

/** Mirrors `GuestArmyAtResponse`: a guest army with the host settlement it stands at. */
export interface GuestArmyAtResponse extends GuestArmySummary {
  hostSettlementId: string;
}

/** Mirrors `VisibleArmiesResponse` (`GET /worlds/{id}/armies`): everything the caller sees of armies in one world. */
export interface VisibleArmiesResponse {
  /** Every army of the caller in the world, any realm and the ones without a home. */
  own: ArmyResponse[];
  /** The guests stationed at any of the caller's settlements. */
  guests: GuestArmyAtResponse[];
  /** Other players' armies inside the caller's sight. */
  foreign: ForeignArmyResponse[];
}

// Issue #40 phase 3 (frontend): battle reports. Mirrors
// `BattleReportAttackerLineResponse`/`BattleReportDefenderLineResponse`/
// `BattleReportSiegeResponse`/`BattleReportResponse` in ArmyContracts.cs.

export interface BattleReportAttackerLine {
  unit: string;
  sent: number;
  /** Every loss of the fight; `volleyLost` of them fell to the volley before the main fight. */
  lost: number;
  survived: number;
  volleyLost: number;
}

export interface BattleReportDefenderLine {
  unit: string;
  /** Every loss of the fight; `volleyLost` of them fell to the volley before the main fight. */
  lost: number;
  survived: number;
  volleyLost: number;
}

/**
 * The building-damage section of a report (backend phase 5) — present only
 * when catapult damage actually happened. Passed through and displayed
 * generically (this phase builds no catapult-targeting UI of its own).
 */
export interface BattleReportSiege {
  targetCoord: HexPoint;
  targetType: string;
  levelBefore: number;
  levelAfter: number;
  settlementRazed: boolean;
}

/**
 * The fight at sea of a fleet's attack: its ships against the defender's ships. Mirrors `BattleReportShipFightResponse`.
 * `winner` is `'attacker'` or `'defender'`.
 */
export interface BattleReportShipFight {
  attackerLines: BattleReportAttackerLine[];
  defenderLines: BattleReportDefenderLine[];
  attackPower: number;
  defensePower: number;
  winner: string;
}

/**
 * Mirrors `BattleReportResponse`. `mission` is `'attack'` or `'raid'`
 * (backend phase 7) — this phase's dispatch UI only offers Attack, but a
 * report can still come back as a Raid (e.g. from another player), so it's
 * rendered with its own label rather than assumed to always be an Attack.
 * `winner` is `'attacker'` or `'defender'` (no draw): the whole attack's, the attacker unless a fight was lost.
 *
 * A land army fights one fight, a fleet two: `attackPower`/`defensePower`/`attackerLines`/`defenderLines`/`siege` are the
 * land fight (the only fight of a land army, empty for a fleet that fought none) and `shipFight` the fight at sea (`null` for
 * a land army, a target without ships and reports stored before ships fought separately). `drowned` are the passengers the
 * surviving ships could not carry, `fireShipsBurned` the Fire Hulks the fire used up and `fireSiege` the building it burned.
 */
export interface BattleReportResponse {
  id: string;
  occurredAt: string;
  attackerArmyId: string;
  attackerSettlementId: string;
  defenderSettlementId: string;
  mission: string;
  winner: string;
  attackPower: number;
  defensePower: number;
  /** The ranged attack of each side in the land fight's volley before the main fight; 0 without ranged units. */
  attackerVolleyPower: number;
  defenderVolleyPower: number;
  seed: number;
  lootTaken: ResourceLine;
  attackerLines: BattleReportAttackerLine[];
  defenderLines: BattleReportDefenderLine[];
  siege: BattleReportSiege | null;
  shipFight: BattleReportShipFight | null;
  drowned: ArmyUnitStackResponse[];
  fireShipsBurned: number;
  fireSiege: BattleReportSiege | null;
  /** The side the reading player fought on (a player's reports cover all their settlements); null when neither. */
  viewerSide: 'attacker' | 'defender' | null;
  /** Whether the reading player has already opened this report. */
  read: boolean;
}

// Issue #206 (frontend): in-flight field battles — army-vs-army interception
// mid-march. Mirrors `FieldBattleReportLineResponse`/`FieldBattleReportResponse`
// in ArmyContracts.cs. Deliberately reuses `BattleReportCard.vue`'s shape
// (issue #206's own ask) minus the siege section: a field battle is fought
// entirely in the open between two symmetric sides (`sideA`/`sideB`, no
// attacker/defender asymmetry — see `FieldBattleReportSide`), so there is
// nothing for a catapult to have hit.

export interface FieldBattleReportLine {
  side: 'sidea' | 'sideb';
  isLoss: boolean;
  unit: string;
  count: number;
  /** On a loss line: how many of `count` fell to the volley before the fight. */
  volleyCount: number;
}

/** `winner` is `'sidea'`, `'sideb'`, or `'tie'` (see `FieldBattleWinner`). */
export interface FieldBattleReportResponse {
  id: string;
  occurredAt: string;
  hex: HexPoint;
  sideAArmyId: string;
  sideASettlementId: string;
  /** Settlement/owner names of each side; null when that settlement no longer exists. */
  sideAName: string | null;
  sideAOwnerName: string | null;
  sideBArmyId: string;
  sideBSettlementId: string;
  sideBName: string | null;
  sideBOwnerName: string | null;
  winner: string;
  sideAPower: number;
  sideBPower: number;
  /** The ranged attack of each side in the volley before the fight; 0 without ranged units. */
  sideAVolleyPower: number;
  sideBVolleyPower: number;
  sideAWasDefending: boolean;
  sideBWasDefending: boolean;
  seed: number;
  lootTaken: ResourceLine;
  lines: FieldBattleReportLine[];
  /** The side the reading player fought on (a player's reports cover all their settlements); null when neither. */
  viewerSide: 'sidea' | 'sideb' | null;
  /** Whether the reading player has already opened this report. */
  read: boolean;
}

// Issue #40 phase 7 (frontend): the premium fight simulator. Mirrors
// `SimulatorRequest`/`SimulatorResponse` in SimulatorContracts.cs exactly.
// `POST /simulator` is gated by `PremiumUserEndpointFilter` — see
// `api/client.ts`'s `simulate` and `lib/units/simulator.ts` for how the
// 401 (unauthenticated) / 403 `{ error: "premium_required" }` responses are
// told apart from an ordinary error.

/**
 * `attackerStacks`: the hypothetical attacking force (at least one stack).
 * `defenderStacks`: the hypothetical home garrison; omit/empty for an
 * undefended settlement. `guestDefenderStacks`: optional Support-style
 * guest stacks folded into the defense alongside `defenderStacks`, mirroring
 * a real battle. `towerLevel` defaults to 0 (no Tower). `landAttackBonusPercent`/
 * `shipAttackBonusPercent` default to 0 (no Shrine of Thor/Njörd favour) —
 * the simulator models no real settlement, so these stand in for it the same
 * way `towerLevel` stands in for a real Tower. `mission` is `'attack'`
 * (default) or `'raid'`. `seed` lets a caller replay the exact same
 * simulated outcome; omit to have the server pick one.
 */
export interface SimulatorRequest {
  attackerStacks: UnitCountRequest[];
  defenderStacks?: UnitCountRequest[];
  guestDefenderStacks?: UnitCountRequest[];
  towerLevel?: number;
  landAttackBonusPercent?: number;
  shipAttackBonusPercent?: number;
  mission?: string;
  seed?: number;
}

/**
 * Mirrors `SimulatorResponse` — deliberately the same field shape as
 * `BattleReportResponse` minus the persistence-only identity fields no
 * simulated battle has (no `id`, `occurredAt`, army/settlement ids), so the
 * same report-rendering markup (`BattleReportCard.vue`) can display either —
 * a fleet's ship fight and land fight included, from the one `AttackResolver` a real attack uses.
 */
export interface SimulatorResponse {
  mission: string;
  winner: string;
  attackPower: number;
  defensePower: number;
  attackerVolleyPower: number;
  defenderVolleyPower: number;
  seed: number;
  lootTaken: ResourceLine;
  attackerLines: BattleReportAttackerLine[];
  defenderLines: BattleReportDefenderLine[];
  siege: BattleReportSiege | null;
  /**
   * A fleet's fight at sea and what followed (the drowned passengers; the Fire Hulks burned and their fire damage are always
   * zero/`null` here, a simulated attack names no building). `attackPower`/`defensePower`/the lines are the land fight.
   */
  shipFight: BattleReportShipFight | null;
  drowned: ArmyUnitStackResponse[];
  fireShipsBurned: number;
  fireSiege: BattleReportSiege | null;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/SettlementContracts.cs's
// UnitDefinitionResponse (issue #40 phase 1: unit catalogue, training queue).

/** One unit type's stats and training prerequisites — see `GET /api/v1/units`. */
export interface UnitDefinitionResponse {
  type: string;
  /** `infantry` | `cavalry` | `siege` | `ship` | `civilian` (`UnitClass`, lowercased on the wire). */
  class: string;
  attack: number;
  defense: number;
  /** Hexes per hour. Unused by anything this phase builds (army movement is a later phase). */
  speed: number;
  /** Rings of the map an army sees around itself while it travels, as far as its best-sighted unit type (`UnitDefinition.VisionRadius`). */
  visionRadius: number;
  carryCapacity: number;
  foodCarryCapacity: number;
  /** Slots this unit takes aboard a ship (0 for ships). */
  cargoSlots: number;
  /** Slots this ship offers to land troops (0 for every other unit). */
  shipSlots: number;
  upkeepPerHour: number;
  /** True for the units that strike in the volley before a land fight (Bowman, Skirmisher). */
  ranged: boolean;
  trainingCost: ResourceLine;
  trainingSeconds: number;
  requiredLonghouseLevel: number;
  /** Another unit type that must itself be available (a prerequisite chain), or null. */
  requiredUnitType: string | null;
  /** The building type whose ring trains this unit (`UnitDefinition.RequiredBuildingType`, e.g. `"longhouse"`, `"barracks"`, `"cartworkshop"`) — at least one must stand for the unit to be trainable. */
  requiredBuildingType: string;
  /** The minimum level of the building the order is placed in (`UnitDefinition.RequiredBuildingLevel`). */
  requiredBuildingLevel: number;
  /** For a fire craft: how many take one building level off a building in the water (`UnitDefinition.FireCraftPerLevel`); 0 for every other unit. */
  fireCraftPerLevel: number;
  /** What this siege engine can damage (`UnitDefinition.SiegeTargets`): `"walls"`, `"towers"`, `"buildings"`; empty for a unit without siege power. */
  siegeTargets: string[];
}

/** Mirrors `FogChunkResponse` — one 64 x 64-texel chunk of the fog mask (map-fog-v2.md §3). `png` is base64, or null for an empty (fully unknown) chunk. */
export interface FogChunkResponse {
  cu: number;
  cv: number;
  /** Changes exactly when this chunk's pixels would; "0" for an empty chunk. */
  version: string;
  png: string | null;
}

/** Mirrors `FogChunksResponse` — `GET /worlds/{worldId}/fog-chunks`: every chunk of the requested inclusive rectangle. */
export interface FogChunksResponse {
  chunkSize: number;
  cuMin: number;
  cuMax: number;
  cvMin: number;
  cvMax: number;
  chunks: FogChunkResponse[];
}

/**
 * Mirrors `FogOverviewResponse` — `GET /worlds/{worldId}/fog-overview`: the whole world as one coarse mask. Overview
 * texel (i, j) covers detailed mask texels `u in [minU + i * factor, minU + (i + 1) * factor)`, `v` likewise. `png` is a
 * base64 RGBA8 PNG of `width` x `height` texels, channels like a chunk's (R unknown, G out-of-sight, B lump = 0).
 */
export interface FogOverviewResponse {
  factor: number;
  minU: number;
  minV: number;
  width: number;
  height: number;
  version: string;
  png: string;
}

// Mirrors src/backend/src/Bjarnoy.Api/Contracts/ApiKeyContracts.cs (debug API
// keys, docs/tech/api-keys.md). Only the admin-facing parts are used here.

/** Access level one feature is granted at; serialised as the enum name. */
export type ApiKeyAccess = 'None' | 'Read' | 'ReadWrite';

/** Feature id (e.g. `settlements`, `admin.users`) -> access level. */
export type ApiKeyFeatureMap = Record<string, ApiKeyAccess>;

/** One row of `GET /api-keys/features`. */
export interface ApiKeyFeatureInfo {
  id: string;
  worldScoped: boolean;
  admin: boolean;
  description: string;
}

/** One row of `GET /admin/permissions`: an admin permission a role can hold. */
export interface AdminPermissionInfo {
  id: string;
  worldScoped: boolean;
  description: string;
}

/** Permission id to level; a missing id means none. */
export type PermissionMap = Record<string, ApiKeyAccess>;

export interface AdminRoleResponse {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: PermissionMap;
  assignmentCount: number;
}

export interface SaveRoleRequest {
  name: string;
  description: string | null;
  permissions: PermissionMap;
}

export interface AdminGroupResponse {
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
}

export interface SaveGroupRequest {
  name: string;
  description: string | null;
}

export interface AdminGroupMemberResponse {
  userId: string;
  userName: string;
  displayName: string | null;
}

export interface AdminRoleAssignmentResponse {
  id: string;
  roleId: string;
  roleName: string;
  userId: string | null;
  userName: string | null;
  groupId: string | null;
  groupName: string | null;
  worldIds: string[];
  /** Case-insensitive globs on the world name; `*` alone is all worlds. */
  worldPatterns: string[];
  /** The worlds the assignment covers right now. */
  matchedWorldIds: string[];
}

export interface CreateRoleAssignmentRequest {
  roleId: string;
  userId?: string;
  groupId?: string;
  worldIds: string[];
  worldPatterns: string[];
}

export interface UpdateRoleAssignmentRequest {
  worldIds: string[];
  worldPatterns: string[];
}

export interface WorldPatternPreviewEntry {
  worldId: string;
  name: string;
}

export interface AdminUserPermissionEntry {
  id: string;
  /** The level in all worlds, or null when held only in some worlds. */
  allWorlds: ApiKeyAccess | null;
  worlds: { worldId: string; access: ApiKeyAccess }[];
}

export interface AdminUserPermissionsResponse {
  isSysadmin: boolean;
  permissions: AdminUserPermissionEntry[];
  groups: { id: string; name: string }[];
}

export interface AdminExternalLoginResponse {
  provider: string;
  displayName: string;
  createdAt: string;
}

export interface AdminUnlinkResponse {
  hasLoginMethodLeft: boolean;
}

/** The scope shape shared by keys, requests and every create/edit body. */
export interface ApiKeyScope {
  features: ApiKeyFeatureMap;
  allWorlds: boolean;
  worldIds: string[];
}

export type ApiKeyStatus = 'Active' | 'Expired' | 'Revoked';

/** A player without an account a key may act as (`X-Act-As: jarl:<label>`); the settlement fields come from the admin list only. */
export interface ApiKeyAnonymousAccount {
  id: string;
  label: string;
  isPrimary: boolean;
  settlementName?: string | null;
  worldName?: string | null;
  /** True once that player registered: the grant no longer works. */
  claimed?: boolean | null;
}

/** An anonymous account of an approved request; `settlementId` lets the approval form hand it back. */
export interface ApprovedAnonymousAccount {
  settlementId: string | null;
  label: string;
  isPrimary: boolean;
}

/** An anonymous account in a create / edit / approve body: an existing grant by `id`, or a new one from a settlement. */
export interface AnonymousAccountInput {
  id?: string;
  settlementId?: string;
  primary: boolean;
}

/** An account a key may act as besides its owner (picked per request with `X-Act-As`). */
export interface ApiKeyAccount {
  userId: string;
  userName: string;
}

export interface ApiKeyResponse extends ApiKeyScope {
  id: string;
  name: string;
  purpose: string | null;
  /** `bjk_<keyId>_…` — enough to recognise a key, never enough to use it. */
  keyHint: string;
  ownerUserId: string;
  ownerUserName: string;
  createdByUserId: string;
  createdByUserName: string | null;
  status: ApiKeyStatus;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  replacedByApiKeyId: string | null;
  autoRenewUntil: string | null;
  requestsPerMinute: number;
  /** Code (`XXXX-XXXX`) of the request this key was collected from; only the admin key list fills it in. */
  requestUserCode?: string | null;
  additionalAccounts?: ApiKeyAccount[];
  /** False for a key whose accounts are all anonymous: the owner is only the sponsor. */
  ownerCanAct?: boolean;
  anonymousAccounts?: ApiKeyAnonymousAccount[];
}

/** Create / recreate response: the only time the token is ever returned. */
export interface ApiKeyTokenResponse {
  token: string;
  apiKey: ApiKeyResponse;
}

/** Body of `POST /admin/api-keys` and `PUT /admin/api-keys/{id}`. */
export interface SaveApiKeyRequest extends ApiKeyScope {
  name: string;
  purpose?: string | null;
  ownerUserId?: string | null;
  /** Further accounts besides the owner; omitted keeps the current ones on update. */
  additionalUserIds?: string[];
  anonymousAccounts?: AnonymousAccountInput[];
  ownerCanAct?: boolean;
  expiresAt: string;
  requestsPerMinute?: number | null;
}

export type ApiKeyRequestKind = 'New' | 'Renewal';
export type ApiKeyRequestStatus = 'Pending' | 'Approved' | 'Denied' | 'Completed' | 'Expired';

export interface ApiKeyRequestResponse extends ApiKeyScope {
  id: string;
  userCode: string;
  kind: ApiKeyRequestKind;
  status: ApiKeyRequestStatus;
  name: string;
  purpose: string | null;
  description: string | null;
  contextUrl: string | null;
  requestedOwnerUserName: string | null;
  requestedAdditionalUserNames: string[];
  requestsPerMinute: number | null;
  lifetimeMinutes: number;
  renewsApiKeyId: string | null;
  requesterIp: string | null;
  requesterUserAgent: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedByUserId: string | null;
  decidedByUserName: string | null;
  apiKeyId: string | null;
  completedAt: string | null;
  /** What the admin decided; null until approval and after a denial. */
  approved: ApiKeyApprovedSettings | null;
}

/** The settings an admin approved a key request with. */
export interface ApiKeyApprovedSettings extends ApiKeyScope {
  ownerUserId: string;
  ownerUserName: string | null;
  requestsPerMinute: number;
  lifetimeMinutes: number;
  autoRenewUntil: string | null;
  additionalAccounts: ApiKeyAccount[];
  ownerCanAct: boolean;
  anonymousAccounts: ApprovedAnonymousAccount[];
}

/** Body of `POST /admin/api-key-requests/{id}/approve`; every field overrides the request. */
export interface ApproveApiKeyRequestBody {
  ownerUserId?: string | null;
  additionalUserIds?: string[];
  anonymousAccounts?: AnonymousAccountInput[];
  ownerCanAct?: boolean;
  features?: ApiKeyFeatureMap;
  allWorlds?: boolean;
  worldIds?: string[];
  lifetimeMinutes?: number;
  requestsPerMinute?: number | null;
  autoRenewMinutes?: number | null;
}
