# Push channel phase 2: server-side due-event schedulers (spec)

Verified against feat/push-channel-stream at b9fc6fb89 plus PR 871 (perf/visible-armies-endpoint). Paths relative to src/backend/src unless noted. [uncertain] = not fully traced.

## 0. Facts
- No single "due at" column: training NextUnitAt = StartedAt + PerUnitDuration*(Delivered+1) (Bjarnoy.Domain/Buildings/TrainingOrder.cs:46-51); Movement.ArrivesAt = DepartedAt + CumulativeHours[^1] (Movement.cs:141-144); food starvation = moment stock hits zero (Settlement.cs:1185-1193, LinkedStore.cs:416); field battles, camp ambushes, wall encounters are pairwise/route functions.
- DateTimeOffset comparisons in the existing services are done in memory (a leftover of the dropped SQLite provider; docs/tech/backend.md, "Comparing `DateTimeOffset` in memory"): the scheduler may filter in SQL on PostgreSQL (TradeService.cs:296-306, ArmyService.cs:1411-1413).
- World-wide in-memory scans already exist: FieldBattleService.TryResolveAsync (83-92), PlayerRealms.DueForRealmStepAsync (61-90), ResolveDueGatheringsAsync (ArmyService.cs:1407-1413).
- Reuse the pure domain predictors, no new rules: Settlement.NextCompletionAt (Settlement.cs:416-431), next-event loop in LinkedStore.SettleTo (LinkedStore.cs:104-131), Army.StarvesAt (Army.cs:274), MovementOccupancy.EarliestMeeting (Movement/MovementOccupancy.cs:85), CampAmbush.FindEarliest (World/Camps/CampAmbush.cs:35), WallEncounters.FindEarliest (Movement/WallEncounter.cs:20,43), Movement.RisenLandEncounterAt (ArmyService.cs:1716), RealmDecay.StepFor (Buildings/RealmDecay.cs:57), CampState.GarrisonAt (World/Camps/CampState.cs:36-70).
- Game time vs wall time: GameClock.ToWallTime(game) null while frozen (Domain/Economy/GameClock.cs:133). Locked worlds still advance and complete work: schedulers gate on !clock.FreezesTime, not AllowsCommands.
- No hosted service has metrics; only PushMetrics (static Meter), registered via .AddMeter in Bjarnoy.ServiceDefaults/Extensions.cs:57.
- Pattern: hosted service is only a loop; logic in a scoped service method tests call directly (CampAggressionHostedService → CampAggressionService.ProcessDueWorldsAsync; RealmStateHostedService → SettlementService.SweepRealmStateAsync); config switch tests turn off (Program.cs:232-242; BjarnoyApiFactory.cs:224-230); wait for first tick to avoid schema-not-ready (RealmStateHostedService.cs:33-35).
- Per-item unit of work: ConcurrentWriteExecutor.ExecuteAsync per item, ChangeTracker.Clear() in finally, ConcurrentUpdateException logged and skipped (SettlementService.cs:1898-1920, CampAggressionService.cs:98-121). Executor not re-entrant.

## 1a. Settlements (SettlementDueScheduler)
| Kind | Due instant | Settled through |
|---|---|---|
| Build/upgrade/raze completion | BuildOrderEntity.CompletesAt (Entities/SettlementEntity.cs:547), null while waiting | LinkedGroupLoader.LoadAsync (272-339, settles to game now at :307) + session.WriteBackAsync + SaveChangesAsync, like SettlementService.GetGroupAsync (688-706) |
| Training unit/batch | TrainingOrderEntity.StartedAt + PerUnitDuration*(Delivered+1) (SettlementEntity.cs:588-597) | same |
| Waiting-order promotion | inside completion loop (Settlement.cs:867-874) | same |
| Feast end | SettlementEntity.FeastEndsAt (:121), applied Settlement.cs:926-933 | same (+Renown) |
| Starvation single | SettledAt + (-StockFood/RateFood) when RateFood<0 (SettlementEntity.cs:78-103) | same |
| Starvation linked realm | LinkedStore.FoodCrossing(group) (LinkedStore.cs:416), not derivable from one row | same |
| Realm decay step | PlacedBuildingEntity.OutsideRealmSince + DecayInterval (RealmDecay.cs:57-79; Settlement.cs:2443-2450) | LoadAsync applies realm when OutsideRealmSince set (LinkedGroupLoader.cs:322-336). Keep RealmStateHostedService (15 min) for Leave/ReturnToRealm |
| Trade shipment arrival | ShipmentEntity.ArrivesAt, DeliveredAt==null (Entities/TradeEntity.cs:107,117); both legs separate rows; ReturnArrivesAtGameTime has no server effect | TradeService.SettleDeliveriesAsync(toSettlementId) (377-457) → TryCompleteOfferAsync (465-519). Saves twice → inside executor |
| Offer expiry | TradeOfferEntity.ExpiresAt, State==Open (TradeEntity.cs:40-42) | TradeService.SettleExpiriesAsync(posterSettlementId) (522-562), private → make internal/public |
| Camp regrowth / calm end (publish only) | CampStateEntity (Entities/CampEntities.cs:13-53); GarrisonAt steps at regrowFrom + RegrowDuration*n/full (CampState.cs:53-66; CampRules.cs:16-22,78-81), CalmUntil (118-119), endgame grace end (53-55) | nothing to write; publish AddBroadcast(world, Camps). Add pure CampState.NextChangeAt |

Finding due items: in-memory due index per world. Full scan at startup, on broadcast nudge, on slow reconcile timer (10 min, server-side index hygiene, not a client poll). Projection queries with translatable predicates (build orders with CompletesAt != null via Settlement.WorldId; training orders; settlements with FeastEndsAt != null || RateFood < 0; buildings with OutsideRealmSince != null; shipments DeliveredAt == null joined to receiver's WorldId; offers WorldId==w && State==Open; camp states). Carry SettlementEntity.Version. Owner-scoped rescan via settlements(WorldId, OwnerId) index. Add pure LinkedStore.NextEventAt() factored from LinkedStore.cs:110-131, cache by (settlementId, Version). No due-time index/migration for this.

## 1b. Armies (ArmyDueScheduler)
**Implemented (phase 2b):** `ArmyDueSource` (Infrastructure/Scheduling) on the shared engine, `Bjarnoy.Domain.Armies.ArmyDue.NextAt`, `ArmyService.SettleDueAsync` / `SettleDueGatheringsAsync`, `Version` tokens on armies and camp states (migration `AddArmyAndCampStateVersions`), the field-battle pair cache (`ArmyDueCache`, keyed by army Version, with a route bounding-box and time-window prefilter), and the nudges (Armies owner events rescan the owner; Resync, Camps and WorldSettlements rescan the world). All kinds in the table below are covered, each with an integration scenario on PostgreSQL (`ArmyDueSchedulerTests`) and the AppHost test `ArmyDuePushTests`.

Columns in Entities/ArmyEntity.cs (39-194); before 2b there was no concurrency token on armies.
| Kind | Due instant | Settled by |
|---|---|---|
| Attack/Raid arrival → battle | outbound ArrivesAt (ArmyService.cs:1931-1936) | SettleAndFoldAsync (1333-1371) → SettleStepAsync (1881) → ResolveBattleAsync (2198) |
| Hunt arrival | ArrivesAt (1938-1943) | ResolveHuntAsync |
| Found arrival | ArrivesAt (1955-1960) | ResolveFoundingAsync |
| SetUpCamp done | ArrivesAt + BeachCamp.ScaledBuildDuration (1947-1953) | ResolveCampAsync |
| Support arrival | ArrivesAt (1962-1982) | Army.SettleSupportArrival |
| Homeless move / fleet docking / hostile harbour | ArrivesAt (1986-2047) | fold or ResolveBattleAsync |
| Join of standing armies | later ArrivesAt (2049, JoinStandingArmiesAsync 2094) | same |
| Turn-around | Movement.TurnAroundAt or after GatherDepartAt (Army.cs:1764-1801); plain Move reaching destination earlier is not a change | Army.SettleTo |
| Return home / fold | returning ArrivesAt (Army.cs:1803-1808) | FoldHomeAsync |
| Stranded/homeless starvation | Army.StarvesAt (Army.cs:274-277) | Starve |
| Gathering departure | GatheringEntity.DepartAt (Entities/GatheringEntity.cs:29) | ResolveDueGatheringsAsync (1396-1433, private); expose SettleDueGatheringsAsync(worldId, now) (caller null) + SaveAsync |
| Field battle | min over hostile pairs of MovementOccupancy.EarliestMeeting(... notBefore = max immunities), skipped past StarvesAt (FieldBattleService.cs:96-138) | FieldBattleService.TryResolveAsync in SettleStepAsync; exactly once via FieldBattleClaimEntity |
| Camp ambush | CampAmbush.FindEarliest(movement, strong camps..., DepartedAt-1tick, MaxValue) (CampAmbushService.cs:44-80) | CampAmbushService.TryResolveAsync |
| Wall built after departure | WallEncounters.FindEarliest(movement, timeline, MaxValue) | wall branch in SettleAndFoldCoreAsync (1634-1689) |
| Risen land (fleets) | movement.RisenLandEncounterAt (1701-1719) | same core |

Query: Armies.Where(WorldId==w && !AtHome && !IsSupporting).Include(Stacks) + Gatherings of the world. Owner rescans via armies(WorldId, OwnerId). One pure domain function Bjarnoy.Domain.Armies.ArmyDue.NextAt(army, others, camps, walls, risen, speedFactor); required test: settle at NextAt-1 tick → no change; at NextAt → change. Entry: like PR 871's ArmyService.GetSettledForOwnerAsync, add SettleDueAsync(worldId, armyIds, now), each army in its own executor attempt. SaveAsync (154-161) already runs PushCapture.
Migration (both providers): ArmyEntity.Version and CampStateEntity.Version concurrency tokens (or add PK_camp_states to ConcurrentWriteExecutor.SettlementChildUniqueIndexes, ConcurrentWriteExecutor.cs:82-87).

## 1c. Renown: client-side projection
GET renown returns total + perHour (Api/Contracts/SettlementContracts.cs:682-692); AccrueAsync is linear (RenownService.cs:60-89). Client projects total + perHour*elapsed game hours; perHour changes come with published events (building levels, feast end, founding). canFoundAnother derived locally ([uncertain] check RenownThresholds.AllowsAnotherSettlement). Stop while frozen (pause/resume broadcast Resync). AccrueAsync stays non-publishing.

## 2. Scheduler
- Generic BackgroundService loop DueScheduler, two registrations with IDueSource (ScanAsync(world, ownerFilter?), ProcessAsync(world, item)); logic in scoped SettlementDueService/ArmyDueService.ProcessWorldAsync(worldId) that tests call. Config DueSchedulers:Enabled (default true), false in BjarnoyApiFactory. Run in API process for now (world-worker later).
- Wake: per world nextDueWall = clock.ToWallTime(minDueGame) (null if frozen). Sleep min(nextDue, now+30s) or nudge: Task.WhenAny(Task.Delay(delay, timeProvider, ct), nudges.WaitAsync(ct)). TimeProvider everywhere.
- Nudge: a singleton DueNudges fed from bus publishes (decorator or hook in InProcessEventBus.Publish); owner events → owner rescan; broadcast/Resync → full world rescan. Plus slow reconcile full scan every 10 min.
- Batching: per world, instant order; settlement items grouped by linked group (skip other members, SweepRealmStateAsync pattern); armies in instant order; cap 200 items/world/iteration. Each item own DI scope + executor + ChangeTracker.Clear().
- Concurrency: request paths run under WithConcurrencyRetry → ConcurrentWriteExecutor; scheduler vs GET race: loser retries and finds nothing due, only winner publishes. After 3 attempts log, count, back off.
- Multi-world: read world list each loop; skip FreezesTime; isolate failures per world.
- Startup catch-up: full scan, process due<=now in order, batched; settle to now is correct.
- Watermark: if after a successful settle the item still predicts <= now, exponential backoff 5s..5min and count stuck.
- Metrics: meter Bjarnoy.Scheduling (register in ServiceDefaults), tag scheduler=settlement|army: bjarnoy.due.settled (kind), bjarnoy.due.lag (histogram), conflicts, failures, stuck, scan_duration (scope), pending (gauge), wakeups (reason=due|cap|nudge).

## 3. Publishing
Existing: WriteBackCore Settlement+Renown per changed member (LinkedGroupLoader.cs:154-155), Armies for relocated garrisons (:219) and guests (:252); PushCapture; interceptor row rules.
Add in phase 2:
- Interceptor: PlacedBuildingEntity Added/Deleted/Modified(Level|Type) → worldSettlements broadcast (rival buildings) + owner worldSettlements; BuildOrderEntity Added/Deleted/Modified(StartedAt) → owner worldSettlements; Tower/Longhouse completion → camps broadcast. [uncertain: Settlement navigation loaded on every write path — resolve WorldId/OwnerId robustly].
- Scheduler camps broadcast for regrowth/calm end.
- Throttle world broadcasts per (world, kind), trailing edge: worldSettlements ≤ 1/5 s, camps ≤ 1/30 s.
- GuildService publishes nothing today: guild join/leave/treaty → worldSettlements for affected owners (relation field) — add.

## 4. Frontend polls after phase 2
**Implemented (2a and 2b):** the settlement, otherRealms, renown and trade polls are gone; `pollLive` polls worldSettlements, armies, camps and the fog mask.

Remove: settlement, otherRealms (map `settlement` event to settlement + otherRealms refresh), renown (projection), trade (cart positions interpolate client-side).
Keep until phase 3: worldSettlements (exploration-dependent visibility; may slow to 30 s), camps (seen-island filter grows with exploration), armies (foreign armies in same response), fogMask, fogOverview.
Update docs/plans/push-channel.md phase table and docs/tech/backend.md (incl. "An idle world costs nothing" at :214).

## 5. Tests
- Unit (Infrastructure.Tests, FakeTimeProvider, fake IDueSource): sleeps until nextDue; 30 s cap; nudge wakes; frozen skipped, Locked processed; catch-up order + cap; item throw isolated; ConcurrentUpdateException backoff; stuck backoff; broadcast→full scan, owner→owner scan; metrics via MeterListener.
- Domain (Domain.Tests): ArmyDue.NextAt vs SettleTo edges for each kind; LinkedStore.NextEventAt equals first change incl. pooled food; CampState.NextChangeAt.
- Integration (Api.IntegrationTests, PostgreSQL): per kind — arrange via API, factory.Time.Advance, factory.Events.Clear(), call ProcessWorldAsync without player reads, assert events (RecordingEventBus), run again → nothing. Kinds: build/upgrade/raze, training unit and batch, feast end, starvation single + linked, decay step, trade first and second leg, offer expiry (escrow refunded), camp regrowth/calm end (throttle), attack/raid incl. destroy → worldSettlements, hunt, ambush, found, support arrival, turn-around + return fold, stranded starvation, gathering departure, field battle, wall encounter, paused world then resume catch-up, race GET vs scheduler (SettlementRaceInterceptor) → one completion one publish, race two hunt settles → one report, one test with DueSchedulers:Enabled=true proving the hosted loop runs.
- AppHost (Bjarnoy.AppHost.Tests, CI=true): two players; defender opens the stream on a raw HttpClient; attacker attacks; admin PATCH /api/v1/admin/armies/{id} ArriveInMinutes=0.1; defender makes no REST call; within ~20 s defender stream gets reports, settlement, armies; attacker armies/reports.

## 6. Risks
1. Double settlement where armies have no token (hunt, ambush random outcomes, founding unique index) → Version migrations above; audit army writers outside the executor.
2. Predictor vs settle disagreement → watermark backoff, stuck metric, domain equivalence tests, reconcile scan.
3. Loops: timestamp-only settles publish nothing; support-arrival one-shot echo is fine; AccrueAsync non-publishing.
4. Broadcast load → throttles above.
5. Large worlds: field battle prediction O(n²) — recompute only pairs involving changed armies (cache by army Version), prefilter by route bounding box/time window.
6. Multiple API replicas would each run schedulers; correctness relies on point 1 until world-worker lock. Phase 4: extra replicas set `DueSchedulers__Enabled=false`.
7. Realm sweep cadence: fold decay instants into the scheduler; consider nudging the sweep on realm-moving completions.
