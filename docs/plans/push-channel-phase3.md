# Push channel phase 3: sight entry, chunk index, exploration events

Status: decided (D1 = A, D2 = F1, D3 lag allowed with refetch on `fog`, `armies`, `resync`, D4 guildmates keep the stretch); implemented. Checked against `feat/push-army-scheduler` at 96ea0c400.
Paths are relative to `src/backend/src` unless noted. **[uncertain]** marks something not fully traced.

## 0. Findings that change the approved design

1. **The look-ahead cap breaks "exits need no server event."** `ForeignRouteStretch.Clip`
   (Domain/Movement/ForeignRouteStretch.cs:26-63) ends the stretch at the first hex out of sight, and also after at
   most `LookAheadHexes = 2` hexes past the current one. An army walking deep inside your sight gets a stretch that
   stops 2 hexes ahead. The 4 s poll hides this today. The client holds the marker on `progress.to` once the stretch
   has arrived (`foreignArmyLiveCoord`, src/frontend/src/lib/map/armyOverlay.ts:118-123), and nothing in the response
   says why a stretch ended.
   **D1:**
   - **(A, recommended)** keep map-fog-v2.md §1g ("a short stretch"). The scheduler refreshes viewers at every edge
     crossing of an army someone foreign currently sees, and when it leaves a viewer's sight. About 4-6 events per
     game hour per (visible army, viewing group). No client drop logic, no new response field.
   - **(B)** drop the cap so the stretch runs to the first out-of-sight hex. Rule change in §1g, plus an `exitsSight`
     flag and client drop logic. Standing armies and moving observers still need exit events.
2. **The viewer's own sight moves too.** Observer armies walking away from a standing foreign army give no target edge
   crossing. With (A) exits caused by observer movement are published too (symmetric difference of viewer sets).
3. **The trail of your own armies changes the fog mask at every hex.** `FogChunkService.GetChunksAsync`
   (Infrastructure/World/FogChunkService.cs:120) loads with `persist: true`; `OwnDiscs`/`GuildmateDiscs` include every
   hex reached on the current leg (ExploredAreaService.cs:329-349). Chunk-crossing events cannot keep it current.
   **D2:**
   - **(F1, recommended)** the client refetches the fog window at the next edge crossing of its own or a guildmate's
     in-transit army inside the window (it has the movement / stretch + `visionRadius`), at least 1 s apart.
   - **(F2)** the server publishes `fog` at every edge crossing of every in-field army.

Everything below assumes D1 = A and D2 = F1.

## 1. Current state

### 1a. Foreign armies
- `ForeignArmyService.GetAsync` (Infrastructure/Services/ForeignArmyService.cs:33-100): `ExploredAreaService.GetAsync(persist: false)`
  → `SightDiscs`; loads every in-field army of the world (`!AtHome && !IsSupporting && OwnerId != viewer`); keeps one when
  `Sight.Contains(sight, Movement.PositionAt(now))`; stretch via `ForeignRouteStretch.Clip`. Guildmates' armies are
  included as foreign with `SharedVisionRadius`.
- `ForeignArmyReads.ForCallerAsync` adds the relation (mine/guild/treaty/rival); a treaty change changes the response.
- Endpoints: `GET /worlds/{id}/armies` (ArmyEndpoints.cs:131-134, 313-351), `GET /worlds/{id}/foreign-armies` (WorldEndpoints.cs:78, 436-460).
- Sight = `ExploredArea.SightDiscs`: the `VisibleRadius` of every vision source plus the live disc of every in-transit army
  (`reached[^1]`, radius `ArmyVisionRadius`). Built in `AddVision` (ExploredAreaService.cs:291-350) for the viewer and every
  guildmate (`ResolveMemberOwnerIdsAsync` :240-285). Guild-shared live sight is already implemented; the "not done" notes in
  map-fog-v2.md §3:952-955 are stale.
- Settlement: `FogVisionRadii.ToVisionSource` (visible 2 + level/2 + 1 + Ravens; explored 2 + level/2 + 3 + Ravens; null when
  the Longhouse is destroyed; beach camps like level 1). Towers: connected only, visible level + 1 + Ravens. Armies: largest
  unit `VisionRadius` + home Ravens; guests and armies at home give none. Ravens = `Settlement.VisionBonusRings` (buildings
  only). **[uncertain]** whether any time-limited effect feeds it.

### 1b. Explored ground
- `player_explored_chunks` `(WorldId, OwnerId, ChunkU, ChunkV)`, 64×64 texels, about 2048 hexes per chunk.
- Written by `FogChunkService.GetChunksAsync` (persist) and `ArmyService.SaveAsync` → `StageWalkedLegsAsync` (finished legs).
  Hexes of the current leg are derived from route and clock on every read.

### 1c. Fog-gated reads
| Read | Changes when |
|---|---|
| `GET /fog-chunks` | own/guild sources; every hex reached by own/guild armies; guild join/leave |
| `GET /fog-overview` | same, coarse |
| `GET /camps` | camp writes (broadcast); seen islands grow (chunk level, `SeenIslandIdsAsync` :608-666); new sources; guild join |
| `GET /settlements`, `/rival-buildings`, `/walls` | rival writes (broadcast); own orders; guild/treaty (broadcast); **exploration growth: no event today** |

Visible area only grows between writes; a shrink always comes with a write. Exploration needs growth events only.

### 1d. Client polls (src/frontend/src/stores/world.ts)
`pollLive` every 4 s: `worldSettlements` (4 requests), `armies`, `camps`, `fetchFogMask`. `fetchFogOverview` every 30 s.
`PushKind.ForeignArmies` exists without a publisher.

### 1e. Guild changes
Join/leave/kick/treaty broadcast `WorldSettlements` only, which triggers a full army rescan (≤ 1 per 10 s). Nothing
invalidates fog, foreign armies or camps for members; phase 3 covers this through `vision`.

## 2. `SightIndex` (singleton, Infrastructure/Scheduling)

Pattern of `ArmyDueCache`, thread-safe, written only by the army scheduler during scans; request paths never read it.

```
WorldSight
  groups: groupKey ("g:<guildId>" | "o:<ownerId>") → GroupSight(Members, Static SightDisc[], Explored, Hash)
  ownerGroup, staticByChunk, observers (armyId → ObserverEntry(GroupKey, Version, Movement, Radius)),
  observersByChunk (observer corridor), armies (armyId → ArmyEntry), seenIslandChunks, islandChunks, rivalZones by chunk
```

- Groups: refactor `ResolveMemberOwnerIdsAsync` into pure `SightGroups.Resolve` used by both sides.
- Static discs: refactor `AddVision` into pure `RealmSight.For(settlements, travellingArmies, realms, gameNow)`.
- Observer corridor: chunks within `Radius` of the remaining path; re-indexed when `Version` changes.
- Build on the first full scan of a world (extra loads: settlements + buildings, guild memberships, islands, explored chunk
  keys, ownerless buildings). **[uncertain]** whether all-zero bit rows exist.
- Updates through the existing nudges (building → owner `WorldSettlements`, army → owner `Armies`, guild → broadcast):
  `ScanAsync(world, owner)` recomputes that owner's group, entries and affected sight items; `ScanAsync(world, null)` rebuilds and prunes.
- Memory: under 100k set entries at 500 groups / 2000 armies.

## 3. Due items and domain functions

### 3a. `Domain/Armies/ArmySight.cs`
`EdgeCrossings`, `ChunkCrossings`, `ViewersAt`, `Next(target, ownerGroup, after, horizon, candidates)`,
`NextExplore(m, radius, after, seenChunks, zones)`. Predicates equal the read side: `Sight.Contains` over `PositionAt`.
The owner's own group is excluded from foreign viewers; other members of the owner's group always see it. Horizon = next
chunk crossing (a pure horizon item publishes nothing and recomputes). Standing targets: next observer step that changes V.

### 3b. New kinds (`ArmyDueKinds`)
| Kind | Key | Due | Process (no DB write) |
|---|---|---|---|
| `sight` | armyId | `ArmySight.Next` | verify `Version`; publish `ForeignArmies` to V(now) ∪ (V(before) \ V(now)) minus owner |
| `seen` | `armyId:version` | now | emitted when an indexed army's `Version` changed or it vanished; publish to groups that saw the old position or see the new one |
| `explore` | armyId | `ArmySight.NextExplore` | publish `Camps` (island chunk reached) or `WorldSettlements` (rival zone reached) to the army's group |
| `vision` | `groupKey:hash` | now | group's static sight hash changed; publish `ForeignArmies`, `Fog`, `Camps`, `WorldSettlements` to old and new members |

Publish directly through `IEventBus` (`Nudge: false`). New `PushKind.Fog` (`"fog"`), excluded from `DueNudges.Nudges`.

### 3c. Engine fit
Items keyed `Kind:Key`, one per kind per army; lazy chain via `Replacement`; owner rescans may overwrite other owners'
sight items by id; stale items re-verify and publish nothing. Instants strictly after `gameNow`. Processed outside
`ConcurrentWriteExecutor`. Metric `bjarnoy.sight.published{kind}`.

### 3d. Rival zones and island chunks
Zones: claim discs (`RivalVisibility.ClaimDiscs`, moved to a shared layer) plus ownerless building hexes; conservative
Euclidean test `≤ disc.Radius + armyRadius + ArmyMistOpaqueMargin + ε`. Island chunks as in `SeenIslandIdsAsync`.

## 4. Polls after phase 3
| Poll | Replaced by |
|---|---|
| `armies` | own: 2b events; foreign: `sight`/`seen`/`vision`; treaty changes publish `ForeignArmies` from `GuildService` |
| `camps` | broadcasts + `explore`/`vision`; client refetches camps after pinning a plot suggestion **[uncertain]** |
| `worldSettlements` | broadcasts, owner events, `explore`/`vision` |
| `fetchFogMask` | `fog` event + F1 timer; camera pans unchanged |
| `fetchFogOverview` 30 s | `fog`, `armies`, `resync` (D3: lag of the in-progress trail allowed, or F1 timer ≤ 1 per 30 s) |

`syncHud` 1 s, demo fog poll and fog viewport on pan stay.

## 5. Tests
- Domain `ArmySightTests`: edge crossings sweep, chunk crossings at 63→64 incl. negatives, entry at `Next` (−1 tick none),
  refresh/exit, standing target with approaching/leaving observer, horizon, guild/owner exclusion, `NextExplore` brute force.
- Integration `ForeignSightSchedulerTests` (PostgreSQL): entry, observer approach, `seen` on order/halt and
  destruction/fold, per-edge refresh and exit, tower/guild join `vision`, camp and rival reveal, empty sea publishes nothing,
  treaty change, `PushPublishTests`, one hosted-loop case.
- AppHost `ForeignArmySightPushTests`: B gets `foreignArmies` without REST calls; a page session shows no `/armies`,
  `/camps`, `/settlements`, `/fog-chunks` traffic without an event or pan.
- Frontend: no live interval, `fog` handler, F1 timer.

## 6. Risks
- Client refetch load: each `foreignArmies` runs `GET /armies` (O(N)). Throttle owner `ForeignArmies` events to ≤ 1 per
  1 s per (world, owner), first immediate, trailing fold (updates backend.md:320).
- Large guilds: per-edge refresh to every member (D4: full route for guildmates, a §1g rule change).
- Guild membership changes take effect with up to 10 s lag.
- Camp beasts: **[uncertain]** whether camp aggression creates marching armies.
- Multi-node (phase 4, done): events from the scheduler reach API nodes through pg_notify; nudges from API nodes reach the
  worker the same way (`docs/plans/push-channel-phase4.md`).

## Open owner decisions
D1 (stretch + per-edge refresh vs longer stretch), D2 (own trail fog: client timer vs server events),
D3 (overview lag), D4 (full route for guildmates).
