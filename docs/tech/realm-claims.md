# Realm claims (stored holders)

Rule: `docs/design/combat.md` §1 (overlap: first claim keeps, released hex to the realm that covered it longest, tie: older
settlement) and `docs/design/economy.md` (towers connect through hexes the realm holds).

## Domain

`RealmClaims.Resolve(realms, previous, now, giants)` (`Bjarnoy.Domain/Buildings/RealmClaims.cs`) is the one place the rule
lives. A realm is one player's settlements on one island (`RealmKey(PlayerKey, IslandId)`). Input: every realm of the world
(all islands: realms of different islands simply compete like any other realms, also over sea hexes) and the stored coverage rows; output: the holder of each hex, connected towers, active discs, and the new coverage rows.

- A coverage row `(realm, hex, since)` exists for every hex the realm's *connected* discs cover, held or not.
- Rank on a hex: own beach camp, then earliest `since`, then older settlement. The holder is the best-ranked realm whose
  flood fill (from its longhouses, through hexes it may pass) reaches the hex.
- The result depends only on the input, never on the order of recomputes.

## Time of a coverage row

`now` passed to `Resolve` is the time of the event that changed the claim: the completion instant of a build or upgrade
while a settlement is stepped through its completions (`LinkedStore.SettleTo`), otherwise the time of the request. Settling
is lazy, so a realm can be settled after another realm that completed later. Its rows then carry the earlier time and it
outranks the later claimant: the hex moves to it when it settles. The final state is the one the rule gives for the real
order of events.

## Storage

- `realm_claim_coverage (world_id, island_id, player_key, q, r, since)`, primary key `(world_id, island_id, q, r, player_key)`
  (`island_id` is the island of the realm; a player's realms on two islands can cover the same sea hex).
- `world_claim_state (world_id, version)`: the concurrency token of one world's coverage. Every write of a world's rows bumps
  it; two requests recomputing the same world conflict and `ConcurrentWriteExecutor` retries the loser.
- Existing worlds: a migration creates the tables empty. The first recompute of a world fills them with `since` = the
  time of that recompute, settlement age deciding every overlap once (the old rule), first claim from then on.

## Reading

`ConnectedRealm` becomes a view over one realm of a resolved world (`ConnectedRealm.FromClaims`): `Holds(hex)` replaces
"inside a disc" for placement, the tower limit, decay (`OutsideRealmSince`), ownerless takeover, `TerritoryHolders`, link
detection and camps. `DiscsOf`/`AllDiscs` stay for vision (connected towers only) and founding spacing.

## Wiring (settle path)

- `WorldClaims` (`Bjarnoy.Infrastructure/Services/WorldClaims.cs`) loads a world's settlements of all players and islands (grouped by
  `PlayerRealms.PlayerKey` and island; only the columns the claims need: id, owner, island, centre, building type/level/coord) plus
  its coverage rows. `ResolveAsync` is read-only; `RecomputeAsync` also writes.
- `LinkedGroupLoader.LoadAsync` loads the world's other realms and the coverage once and gives them to `LinkedStore`
  (`RealmClaimContext`). Every `Relink` resolves `RealmClaims` with the store's current settlements as the own realm and `now` = the
  instant being stepped (completion instant during `SettleTo`, the cursor otherwise), and keeps the latest coverage.
  `LinkedGroupSession.WriteBackAsync` stores it: removed rows deleted, new rows inserted, unchanged rows kept, and
  `world_claim_state.version` replaced when anything changed. A concurrent writer of the same world from the same stored state
  fails the `UPDATE ... WHERE version = old` (`DbUpdateConcurrencyException`), or the insert of the same new row (primary key
  violation, listed in `ConcurrentWriteExecutor.WorldClaimPrimaryKeys`); `ConcurrentWriteExecutor` re-runs the request.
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
  `RivalVisibility` rule: `ExploredAreaService.VisibleAmongAsync`), the caller's own ground included. Shape:

  ```json
  { "holders": [ { "settlementId": "...", "realmId": "...", "runs": [ { "q": -3, "r": 0, "length": 7 } ] } ] }
  ```

  One entry per holder settlement; `realmId` is its linked group's oldest member (the key the client draws a rival border by); a run is the
  hexes `(q .. q + length - 1, r)`. A hex no realm holds is in no entry.
- `GET /settlements/{id}` (`realm[]`): every member keeps `discs` (vision, previews) and gets `held`, the same run encoding: the hexes it holds
  (the holder settlement of a hex is the realm's oldest settlement whose active disc covers it).
- Unchanged and still used: `claimRadius`, `outsideRealm`, `realm[].discs`.
