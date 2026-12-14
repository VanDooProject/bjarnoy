using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// A settlement's stored form.
/// </summary>
/// <remarks>
/// <para>
/// The resource columns are the lazy model on disk: a stock, a rate, a capacity
/// and the game instant the stock was last true. Nothing writes them on a read —
/// see <c>docs/tech/backend.md</c>, "the stock is only written when it changes".
/// </para>
/// <para>
/// All timestamps here are <em>game</em> time, not wall time: they are already
/// through <see cref="GameClock"/>, so a paused world simply stops producing
/// new ones. The only wall-clock timestamps in the schema are on the world's
/// own clock.
/// </para>
/// </remarks>
public class SettlementEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    private Guid? _realmId;

    /// <summary>
    /// The linked realm this settlement belongs to: the id of the oldest member of its linked group (<c>docs/design/economy.md</c>
    /// section 5), its own <see cref="Id"/> while it stands alone. Written with the group whenever it settles
    /// (<c>LinkedGroupSession</c>), so lists and labels read it instead of resolving the world's claims.
    /// </summary>
    public Guid RealmId
    {
        get => _realmId ?? Id;
        set => _realmId = value;
    }

    public Guid WorldId { get; set; }

    public WorldEntity? World { get; set; }

    public Guid IslandId { get; set; }

    public IslandEntity? Island { get; set; }

    public required string Name { get; set; }

    /// <summary>
    /// Who holds it. A display name for now: MECHANICS.md §9 has a player
    /// naming a settlement before there is an account to attach it to, and auth
    /// is not built yet.
    /// </summary>
    public required string OwnerName { get; set; }

    /// <summary>
    /// Stable identity of the founding player (a client-generated local id
    /// today, a real account id once auth exists). Distinct from
    /// <see cref="OwnerName"/>, which is decoration and may collide between
    /// players; this is what <c>SettlementService.FoundAsync</c> checks to
    /// refuse a second settlement for the same player in a world.
    /// </summary>
    public required string OwnerId { get; set; }

    /// <summary>
    /// Real, relational ownership: the account this settlement belongs to.
    /// Required — every settlement has one, even anonymous/unclaimed play,
    /// which is owned by the reserved <see cref="SystemUserIds.Abandoned"/>
    /// system user rather than left ownerless (see
    /// <c>SettlementService.FoundAsync</c>). Reassigned from that system user
    /// to a real account at registration when a client's existing local id
    /// (<see cref="OwnerId"/>) matches one or more settlements — see
    /// <c>AuthService.RegisterAsync</c> — not by founding itself, which stays
    /// anonymous-capable. <see cref="OwnerId"/>/<see cref="OwnerName"/> above
    /// are unrelated legacy client-local-id fields that stay as-is either way.
    /// </summary>
    public Guid UserId { get; set; }

    /// <summary>Hex the longhouse stands on.</summary>
    public int CentreQ { get; set; }

    public int CentreR { get; set; }

    public double StockWood { get; set; }

    public double StockStone { get; set; }

    public double StockFood { get; set; }

    public double StockIron { get; set; }

    public double RateWood { get; set; }

    public double RateStone { get; set; }

    public double RateFood { get; set; }

    public double RateIron { get; set; }

    public double CapacityWood { get; set; }

    public double CapacityStone { get; set; }

    public double CapacityFood { get; set; }

    public double CapacityIron { get; set; }

    /// <summary>Game instant the stock above was last true.</summary>
    public DateTimeOffset SettledAt { get; set; }

    public DateTimeOffset FoundedAt { get; set; }

    public List<PlacedBuildingEntity> Buildings { get; set; } = [];

    public List<BuildOrderEntity> Queue { get; set; } = [];

    public List<UnitStackEntity> Garrison { get; set; } = [];

    public List<TrainingOrderEntity> TrainingQueue { get; set; } = [];

    public List<RuneInstanceEntity> Runes { get; set; } = [];

    /// <summary>Game instant the running Town Square feast began; null when none runs.</summary>
    public DateTimeOffset? FeastStartedAt { get; set; }

    /// <summary>Game instant the running feast ends and grants its renown.</summary>
    public DateTimeOffset? FeastEndsAt { get; set; }

    /// <summary>Renown the running feast grants when it ends.</summary>
    public double FeastRenownGain { get; set; }

    /// <summary>
    /// Renown from finished feasts not yet moved onto the owner's account
    /// (<see cref="Settlement.PendingFeastRenown"/>); <c>RenownService</c>
    /// transfers and zeroes it.
    /// </summary>
    public double PendingFeastRenown { get; set; }

    /// <summary>Bitmask of claimed onboarding quests (<see cref="Settlement.ClaimedQuests"/>).</summary>
    public int ClaimedQuests { get; set; }

    /// <summary>Whether a hunt was ever dispatched from here (<see cref="Settlement.HuntStarted"/>).</summary>
    public bool HuntStarted { get; set; }

    /// <summary>Whether the garrison ever held the quest troops (<see cref="Settlement.TroopsTrained"/>).</summary>
    public bool TroopsTrained { get; set; }

    /// <summary>
    /// Optimistic-concurrency token (issue #341). Every request loads the
    /// whole settlement, acts on a domain snapshot and writes it all back, so
    /// without a token two overlapping requests silently overwrite each
    /// other's stock, queue and garrison. <c>GameDbContext</c> replaces it with
    /// a fresh value whenever the settlement <em>or any of its child rows</em>
    /// changes, so a save from a stale read fails with
    /// <c>DbUpdateConcurrencyException</c> and <c>ConcurrentWriteExecutor</c>
    /// re-runs the request against fresh state.
    /// </summary>
    public Guid Version { get; set; }

    public ResourceAmounts Stock => new(StockWood, StockStone, StockFood, StockIron);

    public ResourceAmounts Rate => new(RateWood, RateStone, RateFood, RateIron);

    public ResourceAmounts Capacity =>
        new(CapacityWood, CapacityStone, CapacityFood, CapacityIron);

    /// <summary>Maps a removed type that was merged into another onto its successor.</summary>
    private static BuildingType Merged(BuildingType type) =>
        type == BuildingType.FisherHut ? BuildingType.FishingHut : type;

    /// <summary>The hex <paramref name="army"/> departs from and returns to: its home garrison spot.</summary>
    public HexCoord HomeHexFor(Army army)
    {
        ArgumentNullException.ThrowIfNull(army);
        return army.HomeSpot;
    }

    /// <summary>This settlement as <see cref="FleetDocking"/> sees it (the buildings must be loaded).</summary>
    public FleetDockSite ToDockSite()
    {
        var working = Buildings.Where(b => b.Type.IsDock() && b.OutsideRealmSince == null).Select(b => new HexCoord(b.Q, b.R)).ToList();
        return new FleetDockSite(Id, OwnerId, UserId, new HexCoord(CentreQ, CentreR), working.Count > 0, working);
    }

    /// <summary>
    /// Rebuilds the domain aggregate from the stored columns. <paramref name="terrainAt"/> tells whether the centre can harbour
    /// ships (<see cref="Settlement.CentreHarboursShips"/>, never stored); without it the centre does not.
    /// </summary>
    public Settlement ToDomain(Func<HexCoord, Terrain>? terrainAt = null) => new()
    {
        Id = Id,
        Name = Name,
        Centre = new HexCoord(CentreQ, CentreR),
        CentreHarboursShips = terrainAt is not null && Army.CentreHarbours(new HexCoord(CentreQ, CentreR), terrainAt),
        Resources = ResourcePool.Create(Stock, Rate, Capacity, SettledAt),
        // Every write path (PlaceBuildingAsync, SetBuildingLevelAsync, PlanBuild's
        // own leveling) already clamps a level to BuildingCatalogue's 1..MaxLevelFor(type)
        // via TryGet before it ever reaches storage — this Math.Min is a second,
        // defensive clamp purely against a raw DB row (a manual edit, a future
        // write path that bypasses those methods), so ClaimRadius/LonghouseLevel
        // can never read an out-of-range value here even if one somehow lands in
        // the column.
        // A stored MagicTower (removed from the game, see
        // BuildingType.MagicTower) has no catalogue definition any more, so it
        // is dropped here rather than lingering as a building nothing can
        // total, upgrade or render; its queued orders go with it.
        // A stored FisherHut (merged into FishingHut) is converted, not
        // dropped: same hex, same level, same queued target level.
        Buildings =
        [
            .. Buildings
                .Where(b => BuildingCatalogue.MaxLevelFor(Merged(b.Type)) > 0)
                .OrderBy(b => b.Q).ThenBy(b => b.R)
                .Select(b => new PlacedBuilding(
                    new HexCoord(b.Q, b.R), Merged(b.Type), Math.Min(b.Level, BuildingCatalogue.MaxLevelFor(Merged(b.Type))), b.OutsideRealmSince, b.StandingSince)),
        ],
        Queue =
        [
            // A started order sorts by its own completion instant; a waiting
            // one (StartedAt null) sorts after every started one, by FIFO
            // QueuedAt — deterministic queue order is what makes SettleTo's
            // same-hex contiguity rule (issue #158 stage 1d) correct with no
            // extra bookkeeping.
            .. Queue.Where(o => BuildingCatalogue.MaxLevelFor(Merged(o.Type)) > 0)
                .OrderBy(o => o.StartedAt ?? DateTimeOffset.MaxValue).ThenBy(o => o.QueuedAt).ThenBy(o => o.Id)
                .Select(o => new BuildOrder
                {
                    Id = o.Id,
                    Type = Merged(o.Type),
                    TargetLevel = o.TargetLevel,
                    Kind = o.Kind,
                    Coord = new HexCoord(o.Q, o.R),
                    QueuedAt = o.QueuedAt,
                    BaseDuration = o.BaseDuration,
                    StartedAt = o.StartedAt,
                    CompletesAt = o.CompletesAt,
                }),
        ],
        SpotStacks =
        [
            .. Garrison.OrderBy(g => g.SpotQ).ThenBy(g => g.SpotR).ThenBy(g => g.UnitType)
                .Select(g => new SpotStack(new HexCoord(g.SpotQ, g.SpotR), g.UnitType, g.Count)),
        ],
        TrainingQueue =
        [
            .. TrainingQueue.OrderBy(o => o.StartedAt).Select(o => o.ToDomain()),
        ],
        Feast = FeastStartedAt is { } startedAt && FeastEndsAt is { } endsAt
            ? new Feast(startedAt, endsAt, FeastRenownGain)
            : null,
        PendingFeastRenown = PendingFeastRenown,
        ClaimedQuests = ClaimedQuests,
        OwnerRegistered = UserId != SystemUserIds.Abandoned,
        HuntStarted = HuntStarted,
        TroopsTrained = TroopsTrained,
        Runes =
        [
            .. Runes.OrderBy(r => r.Id).Select(r => new RuneInstance
            {
                Id = r.Id,
                Type = r.Type,
                Rarity = r.Rarity,
                SlottedAt = r.SlottedAtQ.HasValue && r.SlottedAtR.HasValue
                    ? new HexCoord(r.SlottedAtQ.Value, r.SlottedAtR.Value)
                    : null,
            }),
        ],
    };

    /// <summary>
    /// Writes a settled aggregate back onto the entity, reconciling the
    /// building and queue collections.
    /// </summary>
    public void ApplyDomain(Settlement settlement)
    {
        ArgumentNullException.ThrowIfNull(settlement);

        Name = settlement.Name;
        CentreQ = settlement.Centre.Q;
        CentreR = settlement.Centre.R;

        var pool = settlement.Resources;
        StockWood = pool.Stock.Wood;
        StockStone = pool.Stock.Stone;
        StockFood = pool.Stock.Food;
        StockIron = pool.Stock.Iron;
        RateWood = pool.RatePerHour.Wood;
        RateStone = pool.RatePerHour.Stone;
        RateFood = pool.RatePerHour.Food;
        RateIron = pool.RatePerHour.Iron;
        CapacityWood = pool.Capacity.Wood;
        CapacityStone = pool.Capacity.Stone;
        CapacityFood = pool.Capacity.Food;
        CapacityIron = pool.Capacity.Iron;
        SettledAt = pool.SettledAt;

        FeastStartedAt = settlement.Feast?.StartedAt;
        FeastEndsAt = settlement.Feast?.EndsAt;
        FeastRenownGain = settlement.Feast?.RenownGain ?? 0;
        PendingFeastRenown = settlement.PendingFeastRenown;
        ClaimedQuests = settlement.ClaimedQuests;
        HuntStarted = settlement.HuntStarted;
        TroopsTrained = settlement.TroopsTrained;

        SyncBuildings(settlement);
        SyncQueue(settlement);
        SyncGarrison(settlement);
        SyncTrainingQueue(settlement);
        SyncRunes(settlement);
    }

    private void SyncBuildings(Settlement settlement)
    {
        // A building razed to level 0 by catapults (issue #40 phase 5) drops
        // out of settlement.Buildings entirely — see SiegeResolver.Resolve —
        // and must be removed here too, freeing the hex on disk. Nothing
        // before phase 5 ever removed a building, so this had no prior case
        // to cover; same removal shape as SyncGarrison/SyncQueue below.
        var present = settlement.Buildings.Select(b => (b.Coord.Q, b.Coord.R)).ToHashSet();
        Buildings.RemoveAll(b => !present.Contains((b.Q, b.R)));

        foreach (var placed in settlement.Buildings)
        {
            var existing = Buildings.FirstOrDefault(
                b => b.Q == placed.Coord.Q && b.R == placed.Coord.R);

            if (existing is null)
            {
                Buildings.Add(new PlacedBuildingEntity
                {
                    SettlementId = Id,
                    IslandId = IslandId,
                    Q = placed.Coord.Q,
                    R = placed.Coord.R,
                    Type = placed.Type,
                    Level = placed.Level,
                    OutsideRealmSince = placed.OutsideRealmSince,
                    StandingSince = placed.StandingSince,
                });
            }
            else
            {
                existing.Type = placed.Type;
                existing.Level = placed.Level;
                existing.OutsideRealmSince = placed.OutsideRealmSince;
                existing.StandingSince = placed.StandingSince;
            }
        }
    }

    private void SyncQueue(Settlement settlement)
    {
        var keep = settlement.Queue.Select(o => o.Id).ToHashSet();

        // Completed orders leave the queue; EF deletes the rows via the
        // cascade configured on the relationship.
        Queue.RemoveAll(o => !keep.Contains(o.Id));

        foreach (var order in settlement.Queue)
        {
            var existing = Queue.FirstOrDefault(o => o.Id == order.Id);
            if (existing is null)
            {
                Queue.Add(new BuildOrderEntity
                {
                    Id = order.Id,
                    SettlementId = Id,
                    Type = order.Type,
                    TargetLevel = order.TargetLevel,
                    Kind = order.Kind,
                    Q = order.Coord.Q,
                    R = order.Coord.R,
                    QueuedAt = order.QueuedAt,
                    BaseDuration = order.BaseDuration,
                    StartedAt = order.StartedAt,
                    CompletesAt = order.CompletesAt,
                });
            }
            else
            {
                // A promotion updates an already-persisted waiting row in
                // place — StartedAt/CompletesAt go from null to a real
                // instant (issue #158) — rather than only ever adding/removing
                // whole rows, which is all this used to need to do.
                existing.StartedAt = order.StartedAt;
                existing.CompletesAt = order.CompletesAt;
            }
        }
    }

    private void SyncGarrison(Settlement settlement)
    {
        // A stack whose (spot, type) is no longer present (fully starved, left, or moved) simply drops out; the rest are
        // updated or added in place, same shape as SyncBuildings.
        var present = settlement.SpotStacks.Where(g => g.Count > 0).Select(g => (g.Coord.Q, g.Coord.R, g.Type)).ToHashSet();
        Garrison.RemoveAll(g => !present.Contains((g.SpotQ, g.SpotR, g.UnitType)));

        foreach (var stack in settlement.SpotStacks.Where(g => g.Count > 0))
        {
            var existing = Garrison.FirstOrDefault(g => g.SpotQ == stack.Coord.Q && g.SpotR == stack.Coord.R && g.UnitType == stack.Type);
            if (existing is null)
            {
                Garrison.Add(new UnitStackEntity
                {
                    SettlementId = Id,
                    SpotQ = stack.Coord.Q,
                    SpotR = stack.Coord.R,
                    UnitType = stack.Type,
                    Count = stack.Count,
                });
            }
            else
            {
                existing.Count = stack.Count;
            }
        }
    }

    private void SyncTrainingQueue(Settlement settlement)
    {
        var keep = settlement.TrainingQueue.Select(o => o.Id).ToHashSet();

        // Completed (or cancelled) orders leave the queue; EF deletes the
        // rows via the cascade configured on the relationship — same as
        // SyncQueue for build orders.
        TrainingQueue.RemoveAll(o => !keep.Contains(o.Id));

        foreach (var order in settlement.TrainingQueue)
        {
            var existing = TrainingQueue.FirstOrDefault(o => o.Id == order.Id);
            if (existing is not null)
            {
                // Units join the garrison one by one while the order stays queued, and cancelling an order moves the
                // orders behind it in the same building to an earlier start.
                existing.Delivered = order.Delivered;
                existing.StartedAt = order.StartedAt;
                existing.PerUnitDuration = order.PerUnitDuration;
                continue;
            }

            TrainingQueue.Add(new TrainingOrderEntity
            {
                Id = order.Id,
                SettlementId = Id,
                BuildingQ = order.BuildingCoord.Q,
                BuildingR = order.BuildingCoord.R,
                UnitType = order.UnitType,
                Count = order.Count,
                StartedAt = order.StartedAt,
                PerUnitDuration = order.PerUnitDuration,
                Delivered = order.Delivered,
            });
        }
    }

    private void SyncRunes(Settlement settlement)
    {
        // A rune is never destroyed once granted (issue #53 v1) — only its
        // Id set can shrink here, and only if a caller removed one from the
        // domain list entirely, which nothing does yet. Same add-or-update
        // shape as SyncGarrison/SyncTrainingQueue.
        var keep = settlement.Runes.Select(r => r.Id).ToHashSet();
        Runes.RemoveAll(r => !keep.Contains(r.Id));

        foreach (var rune in settlement.Runes)
        {
            var existing = Runes.FirstOrDefault(r => r.Id == rune.Id);
            if (existing is null)
            {
                Runes.Add(new RuneInstanceEntity
                {
                    Id = rune.Id,
                    SettlementId = Id,
                    Type = rune.Type,
                    Rarity = rune.Rarity,
                    SlottedAtQ = rune.SlottedAt?.Q,
                    SlottedAtR = rune.SlottedAt?.R,
                });
            }
            else
            {
                existing.SlottedAtQ = rune.SlottedAt?.Q;
                existing.SlottedAtR = rune.SlottedAt?.R;
            }
        }
    }
}

/// <summary>A building standing on a hex.</summary>
public class PlacedBuildingEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    /// <summary>
    /// The settlement the building belongs to; null when it belongs to no one (its settlement ended with its Longhouse and no realm
    /// has taken it over yet, <c>docs/design/economy.md</c>). Such a building stays on <see cref="IslandId"/>.
    /// </summary>
    public Guid? SettlementId { get; set; }

    public SettlementEntity? Settlement { get; set; }

    /// <summary>
    /// The island the building stands on. Always set, owner or not: a building that belongs to no one is found through its island
    /// (and the island's world), not through a settlement.
    /// </summary>
    public Guid IslandId { get; set; }

    public IslandEntity? Island { get; set; }

    /// <summary>
    /// Set by <see cref="ReleaseToNoOne"/> and never stored: tells the context that a building taken out of its settlement is to
    /// stay, owned by no one, instead of being deleted (a building a settlement drops from its list, razed or decayed, has no settlement
    /// and no claim to stay).
    /// </summary>
    [System.ComponentModel.DataAnnotations.Schema.NotMapped]
    public bool IsReleasedToNoOne { get; private set; }

    /// <summary>
    /// Takes the building out of its settlement and keeps it, owned by no one (<c>docs/design/economy.md</c>: a destroyed Longhouse ends its
    /// settlement, the other buildings stay): it is marked outside every realm from <paramref name="at"/> (<see cref="OutsideRealmSince"/>)
    /// unless it already was, and decays from then until a realm takes it over.
    /// </summary>
    public void ReleaseToNoOne(DateTimeOffset at)
    {
        Settlement?.Buildings.Remove(this);
        Settlement = null;
        SettlementId = null;
        OutsideRealmSince ??= at;
        IsReleasedToNoOne = true;
    }

    /// <summary>A realm took the building over: it belongs to <paramref name="settlementId"/> from now on.</summary>
    public void TakeOver(Guid settlementId)
    {
        SettlementId = settlementId;
        IsReleasedToNoOne = false;
    }

    public int Q { get; set; }

    public int R { get; set; }

    public BuildingType Type { get; set; }

    public int Level { get; set; }

    /// <summary>
    /// Game instant the building's hex stopped being inside the player's realm (<see cref="PlacedBuilding.OutsideRealmSince"/>);
    /// null while it is inside.
    /// </summary>
    public DateTimeOffset? OutsideRealmSince { get; set; }

    /// <summary>
    /// For a palisade or gate, the game instant it became a standing wall (<see cref="PlacedBuilding.StandingSince"/>); null for every
    /// other building and for walls that stood before it was recorded.
    /// </summary>
    public DateTimeOffset? StandingSince { get; set; }

    /// <summary>The domain value of this building (stored columns as they are, no catalogue clamp).</summary>
    public PlacedBuilding ToPlacedBuilding() => new(new HexCoord(Q, R), Type, Level, OutsideRealmSince, StandingSince);
}

/// <summary>A build in progress. Completes by clock; nothing advances it.</summary>
public class BuildOrderEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid SettlementId { get; set; }

    public SettlementEntity? Settlement { get; set; }

    public int Q { get; set; }

    public int R { get; set; }

    public BuildingType Type { get; set; }

    public int TargetLevel { get; set; }

    /// <summary>Whether the order builds a level or razes one — <see cref="BuildOrder.Kind"/>.</summary>
    public BuildOrderKind Kind { get; set; }

    /// <summary>When the player ordered it — <see cref="BuildOrder.QueuedAt"/>.</summary>
    public DateTimeOffset QueuedAt { get; set; }

    /// <summary>The catalogue's unscaled duration for this order's level — <see cref="BuildOrder.BaseDuration"/>.</summary>
    public TimeSpan BaseDuration { get; set; }

    /// <summary>Game instant, not wall time. <see langword="null"/> while waiting for a construction slot.</summary>
    public DateTimeOffset? StartedAt { get; set; }

    /// <summary>Game instant the order becomes a building. <see langword="null"/> while waiting.</summary>
    public DateTimeOffset? CompletesAt { get; set; }
}

/// <summary>Some number of one unit type standing at one garrison spot of a settlement.</summary>
public class UnitStackEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid SettlementId { get; set; }

    public SettlementEntity? Settlement { get; set; }

    /// <summary>The hex of the garrison spot (longhouse, tower or dock) the units stand at.</summary>
    public int SpotQ { get; set; }

    public int SpotR { get; set; }

    public UnitType UnitType { get; set; }

    public int Count { get; set; }
}

/// <summary>A batch of units being trained. Completes by clock, same as <see cref="BuildOrderEntity"/>.</summary>
public class TrainingOrderEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid SettlementId { get; set; }

    public SettlementEntity? Settlement { get; set; }

    /// <summary>The hex of the building that trains this part.</summary>
    public int BuildingQ { get; set; }

    public int BuildingR { get; set; }

    public UnitType UnitType { get; set; }

    public int Count { get; set; }

    /// <summary>Game instant, not wall time. In the future while the building still trains earlier parts.</summary>
    public DateTimeOffset StartedAt { get; set; }

    /// <summary>Time to train a single unit; the batch trains one after another.</summary>
    public TimeSpan PerUnitDuration { get; set; }

    /// <summary>How many units of this order already joined the garrison.</summary>
    public int Delivered { get; set; }

    /// <summary>The domain value of this order (its <see cref="TrainingOrder.NextUnitAt"/> is when the next unit finishes).</summary>
    public TrainingOrder ToDomain() => new()
    {
        Id = Id,
        BuildingCoord = new HexCoord(BuildingQ, BuildingR),
        UnitType = UnitType,
        Count = Count,
        StartedAt = StartedAt,
        PerUnitDuration = PerUnitDuration,
        Delivered = Delivered,
    };
}

/// <summary>
/// A rune a settlement holds — in storage (<see cref="SlottedAtQ"/>/
/// <see cref="SlottedAtR"/> both null) or slotted into the shrine standing on
/// that hex (issue #53).
/// </summary>
public class RuneInstanceEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    /// <summary>
    /// The settlement that holds the rune; null while the rune is ownerless: it was slotted in a building that belongs to no one
    /// (<see cref="BuildingId"/>) when its settlement ended, and goes to the realm that takes the building over
    /// (<c>docs/design/economy.md</c>).
    /// </summary>
    public Guid? SettlementId { get; set; }

    public SettlementEntity? Settlement { get; set; }

    /// <summary>
    /// The building an ownerless rune stays slotted in; set only while <see cref="SettlementId"/> is null. The rune goes with the
    /// building when it decays away or is deleted.
    /// </summary>
    public Guid? BuildingId { get; set; }

    public PlacedBuildingEntity? Building { get; set; }

    public RuneType Type { get; set; }

    public RuneRarity Rarity { get; set; }

    public int? SlottedAtQ { get; set; }

    public int? SlottedAtR { get; set; }
}
