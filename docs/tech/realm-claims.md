# Realm claims (stored holders)

Rule: `docs/design/combat.md` §1 (overlap: first claim keeps, released hex to the realm that covered it longest, tie: older
settlement) and `docs/design/economy.md` (towers connect through hexes the realm holds).

## Domain

`RealmClaims.Resolve(realms, previous, now, giants)` (`Bjarnoy.Domain/Buildings/RealmClaims.cs`) is the one place the rule
lives. A realm is one player's settlements on one island (`RealmKey(PlayerKey, IslandId)`). Input: every realm of one island
(one island: a claim covers only its realm's island (land, bog lakes and inland lakes) and the sea hexes bordering it, so realms of different islands never compete and an island resolves on its own) and the stored coverage rows; output: the holder of each hex, connected towers, active discs, and the new coverage rows.

- A coverage row `(realm, hex, since, held)` exists for every hex the realm's *connected* discs cover, held or not. `held` says the
  realm held the hex when the row was written (the resolve that wrote it).
- Rank of a realm on a hex: own beach camp first, then previous holder (the realm's stored row has `held`), then earliest `since`,
  then older settlement (smallest settlement id), then the realm key. `since` is the stored row's, else `now`. Who held a hex is
  stored because it cannot be derived from `since`: a realm that covers a hex earlier than its holder, but was cut off from it
  by ground another realm held, must not take it from the holder the moment it gets adjacent.
- The previous holder only keeps a hex if the flood reaches it (the hex is covered by the realm's active discs and touches ground
  the realm was assigned), so a realm cut off from a hex loses it.

### Calculation (one pass, always ends)

Hexes are handed out in rank order and never taken back (a best-first flood, like Dijkstra):

1. Every realm starts with its centre discs active (longhouse or beach camp of each member) and its centre hexes as seeds.
2. A priority queue holds candidates `(rank key, realm, hex)`. Seeds go in first. Pop the smallest:
   - the hex is already handed out, or the realm's active discs do not cover it: skip;
   - else the hex goes to the realm. A giant goes whole: only if the realm's active discs cover all 7 hexes and none of them
     is handed out yet; all 7 go to it at once.
   - If the hex is one of the realm's standing towers (level 1+), the tower is connected: its disc becomes active. Into the queue go
     (a) every newly covered hex that touches a hex the realm already got, and (b) every hex of a giant whose 7-hex footprint this
     disc makes fully covered, when any hex of the footprint is a hex the realm got or touches one. A giant's hexes count as covered
     only with the whole footprint, so (a) alone would miss a giant whose near hexes were covered, and rejected, before the disc
     covered the rest.
   - The hex's neighbours that the realm's active discs cover go into the queue.
3. When the queue is empty: holders, connected towers, active discs and the coverage rows (every hex each realm's active
   discs cover, with its `since`) are the result.

The same input gives the same output (ties end on realm key, then hex `(q, r)`), and every hex is handed out at most once, so
it ends after one pass. A tower's disc covers the hexes between the tower and a far hex at the same or a lower level, so a
realm's path to a hex is handed out before the hex in the usual case. The TS port (`src/frontend/src/lib/map/realmClaims.ts`)
is the same algorithm and shares the golden cases.

## Time of a coverage row

A row is written by the settle that makes the claim change, at the instant of the event: the due scheduler
(`SettlementDueSource`, `ArmyDueSource`, `docs/tech/backend.md` "Due schedulers") settles build and upgrade completions, raze,
decay steps and sieges at their due instant, in instant order per world, without anyone reading. `now` passed to `Resolve` is
that instant (`LinkedStore.SettleTo` steps through completions; an army settle uses the battle instant). Founding writes the
new realm's rows at the founding instant (`FoundAsync`, `FoundFromConvoyAsync`, `FoundCampFromConvoyAsync`).

A resolve that only reads (the initial `Relink` of `LinkedStore.Create`, every reader) never writes rows.

## When it resolves

A resolve only has to run when its input changed: a member's centre, or a claiming building (Longhouse, beach camp, Tower:
`RealmClaims.ClaimingTypes`) that appears, changes level or goes. Everything else an order or a settle step does leaves the claims
as they are, so:

- `LinkedStore.Relink` keeps the claims of its last resolve while the members' claim input is the same and the coverage it holds is
  that resolve's result (after a resolve that wrote rows, or after the read-only first resolve when the stored rows already are its
  result). The linked components are still rebuilt at every step, since a member joins the replay at its own `SettledAt`.
- `WorldClaimsState.Settled` leaves the state untouched for a store that still holds the claims it was created with and kept all its
  members, and `Write` returns at once when nothing changed since the last write: no merged resolve, no row diff, no push.

## Per request

One request can settle more than one group (trade accept: acceptor and poster; world speed retune: every realm). All of
them share one claims state per world and request (`WorldClaims` is scoped): the second group sees the first group's
settled realm, and the coverage is written once, at the end, as one diff against the stored rows. The state keeps, per realm,
the latest input a group settled and that realm's coverage rows; a group replaces only its own realm, whatever order the groups
write back in (trade accept loads acceptor then poster and writes back poster then acceptor). `Write` then resolves once more over
the merged realms with the merged rows as `previous`; holders, connected towers and the `held` flags come from that resolve, and
so do the rows written: every realm's connected-disc hexes, also those of a realm no group settled (a tower of it that reconnected
gets its rows, a disc it lost loses them). A row keeps the instant it had in the merged rows; a new row gets the resolve's instant.

## Cache

Readers do not resolve the world on every request. The resolved claims of each island are kept in memory with the
`world_claim_state.version` of that island's row they were resolved from; a reader loads the island versions (one small query) and
resolves only the islands whose version changed. A write on one island leaves the cached claims of every other island valid.

`PlayerRealms.ResolveWorldAsync` (and so every reader that goes through it) reads the
`(island_id, version)` rows of the world, plus the islands that have settlements, before the rows they vouch for. An island without a
state row has version `Guid.Empty` and is cached under it; its first write creates the row with a fresh version, which invalidates the
entry. `ResolvedClaimsCache` (singleton in the process) holds per world one entry per island (version and that island's `ResolvedClaims`)
and the merged world result with the exact `(island, version)` pairs it was built from, at most 64 worlds, the one used longest ago is
dropped. All pairs equal: the merged `ResolvedClaims` are returned and nothing else is read. Otherwise each island with a changed version is
resolved on its own (`PlayerRealms.ResolveIslandAsync`: its settlements with the claiming buildings, its coverage rows) and stored under the
version read before the rows; the world result is the union of the islands' `Realms` and `ClaimHolders.Merge` of their holders. Readers that
hand in their own settlement rows (`ResolveStoredAsync`) do not use the cache; they resolve per island too, through the same function.

A reader that needs only some islands calls `PlayerRealms.ResolveIslandsAsync(worldId, islandIds, ...)`: it reads the versions of just those
islands, resolves the stale ones through the same per-island cache entries (one shared loop with `ResolveWorldAsync`) and merges them. It
does not read or resolve any other island and does not use the merged world entry.

## Push

A write that changes a holder publishes `worldSettlements` (world broadcast) and `settlement` to the owners whose held hexes
changed, through `db.Outbox` (`docs/tech/backend.md`, "How an event gets out"). The client refetches `claim-holders` on
`worldSettlements`.

## Storage

- `realm_claim_coverage (world_id, island_id, player_key, q, r, since, held)`, primary key `(world_id, island_id, q, r, player_key)`
  (`island_id` is the island of the realm; a player's realms on two islands can cover the same sea hex).
- `world_claim_state (world_id, island_id, version)`, primary key `(world_id, island_id)`: the concurrency token of one island's coverage and
  the key of the readers' cache. Every write of an island's rows bumps its row (created on the first write); two requests recomputing the
  same island conflict and `ConcurrentWriteExecutor` retries the loser, while writes on different islands of one world do not touch each
  other's row.
- A reseed (`WorldService`, which deletes the world's settlements) deletes the world's coverage rows and gives every `world_claim_state` row of
  the world a new version in the same transaction, so readers resolve again and the new map starts with no rows.
- Existing worlds: the tables start empty. The first write of a world fills them with `since` = that instant for every
  realm and `held` = false, so settlement age decides every overlap once; first claim from then on.

## Reading

`ConnectedRealm` becomes a view over one realm of a resolved world (`ConnectedRealm.FromClaims`): `Holds(hex)` replaces
"inside a disc" for placement, the tower limit, decay (`OutsideRealmSince`), ownerless takeover, `TerritoryHolders`, link
detection and camps. `DiscsOf`/`AllDiscs` stay for vision (connected towers only) and founding spacing.

## Wiring (settle path)

- `WorldClaims` (`Bjarnoy.Infrastructure/Services/WorldClaims.cs`) is scoped: one `WorldClaimsState` per island and request, loaded on first
  use (the island's `world_claim_state` row first, then its coverage rows, tracked: a write in between makes the save conflict). The state keeps, per realm, the latest realm input and the coverage
  rows a group settled (`Settled` replaces only the realms of that group). It is dropped when the context's tracking is cleared through `BjarnoyDbContext.ClearTracking()` (the one way to clear
  it: a `ConcurrentWriteExecutor` retry, a scheduler's next item, a lost write race), so the next use loads the stored rows again; rows that merely leave the
  tracker (a deleted settlement after its save) do not drop it. `WorldClaimsStore` is the read side: the realms of a world
  (grouped by `PlayerRealms.PlayerKey` and island; only the columns the claims need: id, owner, island, centre, building type/level/coord)
  and its coverage rows, untracked.
- `LinkedGroupLoader.LoadAsync` takes the world's state and gives `LinkedStore` the world's other realms (stored, with the realms the
  request settled already in place of their rows) and the state's coverage (`RealmClaimContext`). `LinkedStore.Create` resolves read-only
  and never writes rows. Every `Relink` of a settle step resolves `RealmClaims` with the store's current settlements as the own realm
  and `now` = the instant being stepped (completion instant during `SettleTo`, the cursor otherwise) and keeps the latest coverage.
  After the settle the group hands its result to the state, so the next group of the request starts from it.
- `LinkedGroupSession.WriteBackAsync` hands the store to the state again and calls `WorldClaimsState.Write`: the tracked rows are made equal
  to the latest coverage (removed rows deleted, new rows inserted, changed `since` updated, unchanged rows kept), and
  the island's `world_claim_state.version` gets a fresh value (the row is created when missing) once, when the rows, a holder or a connected tower changed, or when a settled realm no longer has
  the members, centre levels or tower positions and levels it was loaded with, or a settlement was founded (readers' resolved claims hold the
  members and disc radii too, and a change inside ground the realm already holds moves no row and no holder). Calling it again after another group
  wrote back, or after the first write was saved, changes and pushes nothing more (what was pushed becomes the new "before", what was
  written the new "loaded"). A concurrent writer of the same island from the same stored state fails the `UPDATE ... WHERE version = old`
  (`DbUpdateConcurrencyException`), or the insert of the same new row (primary key violation, listed in
  `ConcurrentWriteExecutor.WorldClaimPrimaryKeys`); `ConcurrentWriteExecutor` re-runs the request.
- Founding (`SettlementService.FoundAsync`, `FoundFromConvoyAsync`, `FoundCampFromConvoyAsync`) calls `WorldClaims.FoundAsync` before the save:
  the world is resolved at the founding instant without and with the new settlement, the new realm's rows are written at that instant and
  saved together with the settlement.
- Push: `WorldClaimsState.Write` compares the holders (and connected towers) the state started from (the claims of the first store's
  read-only resolve, or the world before a founding) with the latest ones. When a holder differs it adds `worldSettlements` (broadcast) and
  `settlement` for the owner of every settlement that held or holds a changed hex to `db.Outbox`; the interceptor publishes them after the
  save.
- A change to the world's settlements that no settled group carries writes the rows itself: a settlement that ended (`ArmyService`, a razed
  Longhouse or a fallen camp) is dropped from its group (`Drop`) after the group's store kept the claims as loaded, ended settlement included
  (`WorldClaimsState.Settled`); once the delete is saved `SettlementService.RecomputeClaimsAsync` resolves every island with settlements or coverage rows, one at a time, at the instant it ended (the battle instant, not the
  request's clock) and saves rows and version; the push goes to the owners whose held hexes changed, the ended settlement's owner included.
  Settlements handed to an account (`GuestIslandClaim`, the realm key changes) move the realm's coverage rows and give
  the islands of those settlements a new version in the same save (the tracked `world_claim_state` rows, created when missing, the version
  being the concurrency token), so cached claims are resolved again and a writer of the same island in between makes the save retry.
- `PlayerRealms.ForSettlementAsync` / `ForStoredSettlementAsync` / `ForWorldAsync` / `DueForRealmStepAsync` resolve read-only against the
  stored coverage with `now` = the game time of the request.
- `ConnectedRealm.FromClaims` is the view; `Holds` replaces "inside a disc" in `Settlement.PlanBuild`, `Settlement.PlaceBuilding`,
  `RealmDecay.IsInside` and the tower limit (`Settlement.TowersHeld`).

## Readers (who asks "who holds this hex")

Every reader resolves once per request against the stored coverage, read-only, `now` = game time of the request
(`PlayerRealms.ResolveWorldAsync` -> `ResolvedClaims(Realms, Holders)`; one `RealmClaims.Resolve` over every realm of the world;
`Holders` is a `ClaimHolders`, a thin wrapper over that one `RealmClaims`). A hex covered by realms of different islands goes by the
same first-claim rule as any overlap; there is no tie rule across islands.

- `TerritoryHolders.HolderOf` / `WorldTerritory`: the holder of a hex is `RealmClaims.TryGetHolder` (realm + settlement); the defence bonus is
  `FieldBattleResolver.ClaimAt` for that settlement. There is no "oldest settlement id wins" any more; a beach camp's hex is the camp's
  (already in `RealmClaims`).
- Fleet target (`ArmyService.ResolveTargetSettlementAsync` -> `Army.PlanDispatch(targetHolds)`): the building the fleet is sent at must be a
  hex the target's realm holds (`ConnectedRealm.Holds`) and on its shore.
- Ownerless buildings (`OwnerlessBuildings.TakenBy`, `OwnerlessBuildingSweep`): the holder settlement of the realm that holds the hex takes it;
  a hex no realm holds has no taker.
- Wildlife camps (`RealmIndex.InsideRealm`, `CampService.LoadRealmAsync`): inside a realm = some realm holds the hex.
- Link detection (`LinkedGroups.Components`, `LinkedGroups.RealmIds`, `LinkedStore.BookingMemberFor`, `LinkedRealmNames`): a member's claimed
  hexes are the hexes of its active discs that its realm holds; ground another realm claimed first does not link. The `realmId` the lists
  send is the oldest member of the linked group over these claims.
- Vision (`ExploredAreaService.AddVision`) and rival reveal (`RivalVisibility.ClaimDiscs`): the active discs of the claims (a tower counts when
  `IsTowerConnected`).
- Founding spacing (`Founding`, `SettlementService.GetForeignClaimDiscsAsync`, `WorldService.GetSpawnCapacityAsync`,
  `PlotReservationService`) stays disc-based on purpose (a distance rule, not a holder rule) but reads the claims' active discs (connected
  towers).

## For the map

- `GET /worlds/{worldId}/claim-holders` (caller must resolve to a realm): the holder of every held hex in the caller's visible area (the
  `RivalVisibility` rule: `ExploredAreaService.VisibleAmongAsync`), the caller's own ground included. The optional `islands` query
  (`IslandScope`, narrowed to the islands the caller has seen) limits the read: only those islands and the islands of the caller's own
  settlements are resolved (`ResolveIslandsAsync`), and only the holder settlements that show are loaded for the realm labels. The client
  sends its subscribed islands. Shape:

  ```json
  { "holders": [ { "settlementId": "...", "realmId": "...", "runs": [ { "q": -3, "r": 0, "length": 7 } ] } ] }
  ```

  One entry per holder settlement; `realmId` is its linked group's oldest member (the key the client draws a rival border by); a run is the
  hexes `(q .. q + length - 1, r)`. A hex no realm holds is in no entry.
- `GET /settlements/{id}` (`realm[]`): every member keeps `discs` (vision, previews) and gets `held`, the same run encoding: the hexes it holds
  (the holder settlement of a hex is the realm's oldest settlement whose active disc covers it).
- Unchanged and still used: `claimRadius`, `outsideRealm`, `realm[].discs`.
