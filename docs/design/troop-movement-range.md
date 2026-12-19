# Troop movement: range, and moving troops that already arrived

Tracked by [#156](https://github.com/VanDooProject/bjarnoy/issues/156). Background:
[#40](https://github.com/VanDooProject/bjarnoy/issues/40) §4 (the original troop
build & movement design, delivered by [#58](https://github.com/VanDooProject/bjarnoy/pull/58))
and the "troop movement" bullet in [#91](https://github.com/VanDooProject/bjarnoy/issues/91).

This document exists because the #40 design doc itself was never committed to the
repository — until now the food-range rule lived only in code comments and a closed
issue.

## 1. The range restriction is food, not distance

There is no hex-radius cap on troop movement anywhere in the code. The restriction
is **provisions**:

> Rejected unless provisions cover the whole round trip (outbound + precomputed
> return) at the army's upkeep rate.

Where it lives:

- `Army.PlanDispatch` (`src/backend/src/Bjarnoy.Domain/Armies/Army.cs`) validates it
  and rejects with `DispatchRejection.InsufficientProvisionsForRoundTrip`.
- `Movement.Create` (`src/backend/src/Bjarnoy.Domain/Movement/Movement.cs`) derives
  `TurnAroundAt` — the instant the remaining food exactly covers the way home — and
  `Army.SettleTo` turns the army around there, unprompted.
- `ArmyMission.Support` used to be a one-way-plus-reserve exception, because
  the host feeds a guest from arrival — but a recalled guest still walks home
  on its own provisions with nobody feeding it, so it now takes the same
  round-trip check as everything else (§4).

**Reach.** A full load of provisions is `FoodCarryCapacity` per unit, burned at `UpkeepPerHour` per unit
(`UnitCatalogue`). The round trip costs twice the outbound hours, so the one-way reach of a single unit type on a
full load, on plain ground or sea at world speed x1, is

> reach (hexes) = `FoodCarryCapacity` / (2 x `UpkeepPerHour`) x `Speed`

Targets: Karve 1600 hexes (600 / 3 x 8), Longship 800 (320 / 4 x 10), foot units at least 160 (Bowman and Axeman 160,
Berserker 160, Spearman 192, Thrall 200, Settler 320); lighter units reach further.

So "range" means *how far an army can go and still get back*. Everything below keeps
that rule rather than inventing a second one.

## 1a. Leftover provisions go home

When an army reaches home, its leftover provisions are deposited into the stock
of the garrison spot it folds into: the realm's shared stock at a settlement, the
camp's piles at a beach camp ([garrison.md](garrison.md)). What does not fit
under the stock cap is wasted.

## 1b. Looting food refills provisions

When an army wins a fight (raid, camp) and the target has food,
the army first refills its provisions to the full `FoodCarryCapacity` from the
target's food. This food is taken on top of the loot: it does not use the
army's loot capacity (`CarryCapacity`). The loot is then taken as before, up
to that capacity, from what the target has left. Loot is never eaten as
provisions.

- The refill goes with the loot: where a fight gives no loot, it gives no refill either.
- It is measured on the surviving units, passengers included (they eat on the way
  too).
- A won field battle refills from the loser's carried loot, never from its
  provisions, which stay untouched so the loser does not starve.

## 2. The gap

An army that has reached its destination is `ArmyLocation.InTransit` with
`IsReturning == false`, `now >= Movement.ArrivesAt` and `now < Movement.TurnAroundAt`.
It stands there burning provisions until it turns itself around, and the only order a
player can give it is **Recall**:

| Layer | State before this work |
|---|---|
| Domain | `PlanDispatch` (from home only), `Recall` (→ home), `SettleTo` (auto-return), plus the admin-only `TeleportTo`/`ShiftArrivalTo`. |
| API | dispatch / get / list / guests / recall. No onward-move endpoint. |
| Frontend | `components/hud/ArmyPanel.vue` renders one action per army row: Recall. |

Admins can already reposition an army through `PATCH /api/v1/admin/armies/{id}`;
players cannot.

## 2a. Armies that cannot get home

- An army that cannot get home stays where it is: it has no home, or no route home (for example a wall in the way).
  When its provisions run out, the whole army starves.
- An army without a home still takes field orders: move, attack, support, or go to one of your garrison spots. The spot
  it folds into becomes its home.
- A stranded army can be attacked in the field like any other army. When it starves, you get a starvation report:
  which army, where, and the troops lost.
- Only an army fleeing after a lost field battle is protected from field battles and camp ambushes, for at most
  6 hours. It can be given orders like any army in the field; once it gets one, it loses that protection.

## 3. Rules for a field order

| Situation | Allowed | Gate |
|---|---|---|
| At home | ordinary dispatch (unchanged) | free; waypoints free |
| Standing on its destination hex | **Move on** to a new destination | free; waypoints **premium** |
| In transit, outbound | **Append goal** — the current destination becomes a waypoint, the march continues | **premium** |
| Returning home | **Halt** | free |
| Supporting (guest) | Recall only | — |
| Any army on the move | **Halt** | free |
| Any field order | must pass the round-trip food check from where it stands | always |

An order takes at most 5 waypoints, or 10 with a premium account.

A waypoint, or a Move's destination, on ground the player has never explored doesn't have to suit the units. If it is water for a land army, or land for a fleet, the order isn't refused. The hex moves to the nearest hex the units can stand on (up to 50 hexes away), so the army marches along the shore. If there is a tie, the hex nearest the previous stop wins. On explored ground, including ground that is explored but out of sight, a hex that doesn't suit the units is still refused. Attack, Support, Raid and Hunt targets are not affected.

An in-flight field order may only *extend* the route, never divert it; Halt and
Recall are the only ways to stop or turn a movement. That makes **append** the same operation as **move on** with the current
destination auto-prepended as a waypoint — one domain method, one endpoint.

The food check uses `ProvisionsAt(now)` (what is left after the burn so far), not the
figure loaded at departure, and the rebuilt `Movement` recomputes `TurnAroundAt` from
the remainder. Provisions only ever decrease, except when an army sets out from a
garrison spot (a settlement or a beach camp) or picks up food in a won fight (§1b), so chained hops cannot be gamed: an army
may walk outward indefinitely as long as it can still afford the way home.

- A field order carries a mission: Move, Attack, Support, Hunt, Found or Set up camp, against the same targets
  and with the same checks as a dispatch from home (`PlanDispatch`'s target-settlement,
  shoreline, catapult-building and camp validation). Its premium gate is the one in the
  table: a standing army's order is free and waypoints are premium; an order for an army
  still marching is premium.
- A settlement is never founded on a river hex, of any width or shape: the river replaces the ground under it. The ring offers
  no Send settlers or Land here on a river hex, and a founding order for one is refused, at dispatch and again on arrival.
- Ground: a settlement founded by land (a convoy without ships) stands on grass or sand only; one founded by sea (a convoy
  with ships) on sand only. Forest, mountain and bog never take one. The ring offers no founding bubble on such a hex, and
  "Land here" only on a sand hex next to the sea (a grass shore hex gets Send settlers, by land). A founding order for other
  ground is refused (`TargetGroundNotFoundable`), at dispatch and again on arrival, where a convoy that finds the ground wrong
  stands like a Move army.
- Placement: settlers found on a free hex (no building on it) outside other realms' claims. A founding order for a hex
  another realm claims is refused, at dispatch and again on arrival. The ring offers no founding bubble on a hex any realm
  claims, your own included. Where the new settlement's claim reaches into another realm, the hex belongs to the older
  settlement ([combat.md](combat.md)). Start plots keep their own spacing (`SettlementService.MinimumSpacing`).
- A field order can also found a settlement if the units that leave include at least five settlers. Same rules as a founding
  sent from home: renown and settlement slot are checked when the order is given, the hex when it is given and again
  on arrival. Five settlers are used up; every other unit that leaves, extra settlers included, becomes the new settlement's
  garrison. What the army carries in its loot goes into the new settlement's stock on top of the founding stock, capped at
  its storage limits (the excess is wasted); the provisions do not. An army without a home can't found.
- A field order can also set up a beach camp if the units that leave include at least two camp builders and the army carries
  one camp cost (200 wood, 100 brick) in its loot. Two builders and one camp cost are used up, extra builders join the camp's
  garrison and the rest of the loot goes into the camp's piles.
- A field order to a standing army can take only part of it: the chosen units leave as a
  new army, and the rest keep standing where they are. The provisions are split by upkeep
  share, so the part that stays keeps its turn-around time. A marching army always moves
  whole.
- The part that leaves must be able to reach the target and afford the way home from
  there with its share of the provisions. The UI does not let the player pick an army (or
  a split) that cannot.
- An army supporting another settlement can't take a field order. It has to be recalled
  first.

Attacking *other armies* in the open field is not in scope — it needs a target type,
army-vs-army resolution and interception semantics of its own.

## 3a. Halt

- Any army on the move can be halted: on its way out, on its way home, or fleeing after a lost field battle. It walks on to the centre of the next hex on its route and stands there.
- A halted army stands like an army that has reached its destination: it can be recalled or given a field order, and it turns home on its own when its food only just covers the way back from where it stands.
- A land army halted on a garrison spot of one of your settlements folds in there, and that spot becomes its new home.
- A halted attack, raid, hunt, support or founding march loses its target.
- Halting an army fleeing after a lost field battle ends its protection.
- An army in a gathering that has not left home yet leaves the gathering and stays home.
- There is no time limit: an attack can be halted any time before it arrives.
- Every order given to an army on the move (halt, recall, field order) takes effect at the centre of the next hex on its route.

## 4. Guests must be able to walk home (implemented)

Support dispatch used to validate one-way plus a 2h reserve, not the round trip. A
guest does not burn its own provisions while hosted (`Settlement.SettleTo` feeds it;
`Army.ProvisionsAt` returns the raw field for `Supporting`), so at `Recall` it still
held roughly that reserve and then walked home on an empty stomach. `ProvisionsAt`
floors at zero, so it only survived because it could still get home (see §2a: only an army
that cannot get home starves).

Support now takes the same round-trip check as every other mission
(`Army.PlanDispatch`). The consequence is deliberate: support dispatches roughly
double in food, and long-range support may start hitting
`ProvisionsExceedCarryCapacity`, i.e. it needs provisioners along.

## 5. Rivers and mountains (implemented)

`HexPathfinder` knows `Terrain` (sea/sand/grass/forest/mountain/bog/lake) plus two
predicates the caller injects: `isRiver` and `isWideRiver`. Rivers are a separate,
persisted per-island dataset (`RiverGenerator` -> `IslandEntity.RiverTiles`, tile-based
with in/out directions); `WorldRivers.IndexAsync` loads them into a `RiverIndex`, which
is what `ArmyService` and `FieldBattleService` pass in (`RiverIndex.IsRiver`/`IsWide`).

The rules for **land armies** (fleets are unchanged):

| Hex | Land army |
| --- | --- |
| Sea, lake | impassable |
| Mountain | **impassable** |
| Wide river | **impassable**, unless a bridge stands on it (below) or it is a bear rapids ford |
| Bear rapids (wide river) | a ford: walkable at the stream price 1.0 + RiverCrossingCost (= 9) for every army, guarded or cleared |
| Stream (any river tile that is not wide) | walkable at a **flat `1.0 + RiverCrossingCost` (= 9)** over *any* land terrain, mountains included |
| Anything else | its terrain cost (grass 1.0, sand 1.1, forest 1.3, bog 2.0) |

**A step is billed half and half.** A step runs from one hex's centre to the next. The
half up to the shared edge is billed at half the price of the hex the army leaves, the
half from the edge to the centre at half the price of the hex it enters. So an army spends
exactly as long on each hex as that hex's price says, and its marker moves at the speed of
the hex under it. An army counts as standing on a hex from the moment it crosses that
hex's edge. Leaving a hex the army could no longer enter is billed at the price it had
before: a palisade built under the army at its ground (or stream) price, a wide river
whose bridge burnt under it at `1.0 + BurntBridgeLeaveCost` (= 12).

A river tile is **wide** when at least two of its arms are river width
(`RiverGenerator.IsWideRiver`, mirrored by `isWideRiverTile` in `riverGenerator.ts`): a
`river` run and a `riverstream` Y (a stream joining a river) are wide; a stream run, a
`widen` tile and a stream-stream confluence are streams. A stream is billed like any
hex, half wading in and half wading out, so stopping on it and marching on pays it once.
Because the flat cost replaces the terrain cost, every step still costs at least 1.0 and
the A* heuristic (plain hex distance) stays admissible.

Consequences:

- **A route can be impossible.** A target behind a mountain ring or a wide river has no
  land route; `FindPath` returns `null`. Valley streams (`river-generation.md`) exist so
  that every mountain-enclosed valley of 100+ hexes still has a walkable way out. The world review's cut-off check reads the same
  rule: a river tile that is not wide is walkable whatever ground is stored under it (a stream over a mountain is a way through),
  a wide river never is.
- **Refused, not planned.** A dispatch, field order or founding retarget with no route is
  refused with a 409 (`DispatchRejection.UnreachableLeg`, `FieldOrderRejection.UnreachableLeg`,
  `RetargetFoundingRejection.TargetNotReachable`) and the message "No land route: mountains
  and wide rivers can't be crossed."; the client maps the same codes to `apiErrors.rejections`
  in every locale and shows the text in the dispatch draft.
- **The found route is straightened.** After the search, stretches of the route are replaced by
  the straight hex line between their ends wherever every hex on that line is passable and the
  line costs no more than the stretch (same half-and-half step pricing, so travel time and
  provisions never get worse). On open sea this turns the two-leg shape (one diagonal, one
  axis-straight leg) into one straight line. `HexPathfinder.Smooth` and `smooth` in `hexPath.ts`
  do the same, on the same `HexCoord.Line` / `hexLine` hex line, so both sides return identical routes.
- **The drawn route never enters a hex the army does not travel through.** The route line on the
  map may be drawn simplified and may run along the edge of such a hex, but never crosses into it.
  `routeDisplayPointsOnMap` in `routeLine.ts` picks the straight segments greedily; a segment is
  allowed only if it does not enter the interior of any off-route hex (tolerance `1e-6 * TILE_H`).
  The geometry is worked out with the squashed top face stretched back into a regular hexagon, so
  every between-axis direction (horizontal on screen, and the two at ±60°) becomes one segment.
  The army marker rides the drawn line: each hex's display point is its centre projected onto the
  segment, and the marker moves between the display points of its leg. Game state stays per hex.
- **The search is capped.** `HexPathfinder` expands at most 250,000 nodes per order, shared by
  the searches the order makes (exceptions below): every leg through its waypoints, and a field order's way
  home (the TS twin `MAX_EXPANDED_NODES` in `hexPath.ts` matches for a single search); a long sea
  route that detours around land can need ~100,000 (a 534-hex fleet route against a 345-hex
  straight distance took 93,000, ~50 ms). Past the cap the search reports `LimitReached` and
  the order is refused as `RouteTooLong`.
  A dispatch from several garrison spots runs the first group's search to the first stop under
  the order's budget; once that has succeeded, the other groups' searches to the same stop each
  get a budget of their own. The departure re-plan of a gathering (it runs at a server tick, not on
  a player request) gives every search a full budget of its own. Routes already known are not searched again: a group's walk to the
  join hex is the first part of its own route, and the merged army's way from the join hex to the
  first stop is the rest of the anchor route. A refusal as `RouteTooLong` reports how far the
  planning got: the percent (floored) of the straight-line distance from start to goal that the
  nearest expanded hex covered, for the leg that ran out (API extension `routeProgressPercent`).
- **Route planning is rate-limited per player.** The endpoints that run the search (dispatch,
  recall, field orders, founding retarget, sending a guest home) share one sliding-window limit
  of 30 requests per minute per player (user id; the owner id without an account); the next one
  gets a 429 with `Retry-After` and the rejection `RouteRateLimited`, shown to the player as
  "Too many marching orders at once.". Configured under `RoutePlanningRateLimit`
  (`PermitLimit`, `WindowSeconds`, `Segments`).
- **Walls built after an army set out block it too.** When a wall now blocks an army's path, on its way out or
  on its way home, it looks for a new route from where it is. Only when there is none does it stop, at the last hex
  before the wall, and you get an "army stuck" report. An army stuck on its way out drops its target and stands
  there like after a move order. The other rules (rivers, mountains) only apply to routes planned from now on (a recall
  or retreat from where an army stands is planned afresh, so an army standing on a mountain can still leave it).
  - How it is settled: a wall stands from the instant its build order finished (`PlacedBuilding.StandingSince`, or the
    order's `CompletesAt` while the owner's settlement has not been settled since) until the instant a raze order takes it
    down to level 0 finishes (the order's `CompletesAt`, applied or not; `WorldPalisades.TimelineAsync`). A wall hex the
    army still has to enter is in its way from the first instant it blocks this army before the army would enter it, no
    earlier than the start of the leg (the way home of an outbound army counts from its turn-around;
    `WallEncounters.FindEarliest`, `WallBlocking.FirstBlockingIn`): a plain piece blocks while it is no half-open end, so
    from the later of its own instant and that of the neighbour that closed the end; a gate blocks while it does not open
    for the army. A gate's friendships and realm carry no instant, so a gate that already stood when the route was planned
    blocks only from the instant the army is settled to; an army that passed it before then is not sent back. A route
    remembers the instant it was planned (`Movement.RoutePlannedAt`): the way home planned at dispatch keeps that instant
    after the turn-around or the battle, so a wall built behind the army while it marched is found when it turns home, even
    when the army is first settled later; a leg that starts during a settle (a battle's way home) is checked in the same
    settle. Everything due
    before that instant is settled first (turn-around, fights, ambushes), then the army re-routes from where it is then
    (`Army.RerouteAroundWall`), with the same rules: the walls standing at that instant and its owner's gate rule. An outbound army that finds a way on gets a fresh leg and turn-around from the food it carries
    then, or turns home at once when that food no longer covers the round trip. A stranded army's path is the walk to the
    hex it stops on. Until it gets there, a new wall on the rest of the walk is found like on any leg (it goes home when a
    way home is open from where it is then, otherwise it stops before that wall too), and strong camps on the walk ambush it
    like any marching army. Its food is counted from the instant it is stranded, so it never starves before then.
- `FindPath` also takes the palisade hooks (default `null`, nothing blocked): `blocked`
  (every standing wall hex), `friendlyGate` (a gate of the army's own owner) and `halfOpen`
  (a wall's land end, charged the ground plus `HalfOpenEndCost` = 3). The rules apply in this order: wide
  river (unless a bridge or ford prices it) and mountain impassable, stream flat 9, half-open end ground + 3, blocked unless a friendly
  gate, terrain cost. `PalisadeIndex` (loaded per world like the rivers) and
  `palisadeRestrictions` (`lib/map/palisadeMovement.ts`) build them; `docs/design/economy.md`
  section 5 has the wall rules.

- **Bridges** open a wide river (`BridgeIndex`, loaded per world next to the palisades by
  `WorldBridges.RouteIndexAsync`; `FindPath`/`CumulativeHours` take it as `bridgeCost`, a
  per-owner lookup carried in `WallRules.BridgeCost`). Only a standing bridge (level 1 or
  more) counts, and only on a wide river hex; streams keep their flat price and fleets
  ignore bridges. A bridge counts from the instant its build order completes (at the level
  that order reaches) and stops counting when a raze order to level 0 completes, whether or not
  its owner's settlement was settled since (`WorldBridges.IndexAsync` takes the instant the
  route is planned at, as `WorldPalisades.IndexAsync` does). The bridge's price replaces the impassable verdict, and every price stays
  at least 1.0 so the heuristic stays admissible:

  | Bridge level | Price of the hex |
  | --- | --- |
  | 1, causeway | `1.0 + CausewayCrossingCost` (= 6), slower than any ground |
  | 2, footbridge | `1.0 + FootbridgeCrossingCost` (= 4), slower than the ground, quicker than the causeway |
  | 3, king's bridge | `1.0 + KingsBridgeCrossingCost` (= 1.5), every army |
  | 4, guarded bridge | `1.0 + KingsBridgeCrossingCost` (= 1.5) for the owner's armies and their friends (the gate rule), impassable for everyone else |

  A standing bridge on a bear rapids ford wins: the hex costs the bridge's price, and a guarded bridge stops everyone but its owner and their friends. With no standing bridge, the ford's stream price applies.

  `docs/design/economy.md` section 5 has the placement and burning rules.

Settlement founding and claim logic are not affected: they never path.

## 6. Showing the range on the map

A distance circle would lie — the tint has to honour terrain cost, rivers and the
impassable mountains and wide rivers of section 5 (`gamePathContext` in `lib/map/movementContext.ts`
builds the same rules `HexPathfinder` uses). The
client already has both: terrain is generated procedurally (`lib/map/worldGenerator.ts`,
mirroring the backend `TerrainSampler`) and river tiles arrive from the backend
(`WorldModel.setRiverTiles`).

The right algorithm is not A* per hex but **two Dijkstra flood-fills** — hours-from-army
and hours-from-home — tinting every hex where the sum is within the hours of food
remaining. The food radius bounds the fill, so it terminates naturally.

The hazard is two copies of the terrain cost table (C# and TypeScript) drifting apart
and the tint quietly disagreeing with the server. The costs should be served from the
backend, with a golden fixture shared between both test suites
(`src/shared/river-pathing-golden.json`, generated by `scripts/regen-goldens/river-pathing-golden.ts`;
it covers a wide river and a mountain stopping an army, a bear rapids ford crossed at 9 (and a bridge on it winning), a stream on a mountain costing 9, and walls: a gate for its owner and for an enemy, a half-open end at the ground + 3 and a sealed end).
