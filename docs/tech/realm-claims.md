# Realm claims (stored holders)

Rule: `docs/design/combat.md` §1 (overlap: first claim keeps, released hex to the realm that covered it longest, tie: older
settlement) and `docs/design/economy.md` (towers connect through hexes the realm holds).

## Domain

`RealmClaims.Resolve(realms, previous, now, giants)` (`Bjarnoy.Domain/Buildings/RealmClaims.cs`) is the one place the rule
lives. A realm is one player's settlements on one island (`RealmKey(PlayerKey, IslandId)`). Input: every realm of the island
and the stored coverage rows; output: the holder of each hex, connected towers, active discs, and the new coverage rows.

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

- `realm_claim_coverage (world_id, island_id, player_key, q, r, since)`, primary key `(world_id, q, r, player_key)`.
- `island_claim_state (world_id, island_id, version)`: the concurrency token of one island's coverage. Every write of an
  island's rows bumps it; two requests recomputing the same island conflict and `ConcurrentWriteExecutor` retries the loser.
- Existing worlds: a migration creates the tables empty. The first recompute of an island fills them with `since` = the
  time of that recompute, settlement age deciding every overlap once (the old rule), first claim from then on.

## Reading

`ConnectedRealm` becomes a view over one realm of a resolved island (`ConnectedRealm.FromClaims`): `Holds(hex)` replaces
"inside a disc" for placement, the tower limit, decay (`OutsideRealmSince`), ownerless takeover, `TerritoryHolders`, link
detection and camps. `DiscsOf`/`AllDiscs` stay for vision (connected towers only) and founding spacing.
