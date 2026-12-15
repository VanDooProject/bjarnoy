using Bjarnoy.Domain.Buildings;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// Publishes the <see cref="PushOutbox"/> after a successful save, and adds the events that follow from the rows
/// themselves, so no writer can forget them: a new report reaches its owners, a settlement that appears, goes or
/// changes hands reaches the whole world, a camp row that changes reaches the whole world, a building that appears, goes or
/// changes level reaches the world list (a longhouse also the trade board, its radius is the level), and a queued or started build order reaches its owner's.
/// </summary>
public sealed class PushOutboxInterceptor(IEventBus bus) : SaveChangesInterceptor
{
    private readonly IEventBus _bus = bus;

    internal IEventBus Bus => _bus;

    /// <remarks>
    /// The synchronous save cannot look up the world of a row whose settlement or island the context does not track (the lookup is
    /// a query, <see cref="SettlementLookup.ResolveMissingAsync"/>): such a row publishes nothing here, it never throws. No writer
    /// in <c>src</c> saves synchronously (every service and hosted service awaits <c>SaveChangesAsync</c>); a new one must
    /// track the settlement or save asynchronously.
    /// </remarks>
    public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result)
    {
        Stage(eventData.Context);
        return base.SavingChanges(eventData, result);
    }

    public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (eventData.Context is BjarnoyDbContext db)
        {
            db.Outbox.Bus = _bus;

            // A row whose settlement or island the context does not track cannot name its world: ask the database, once.
            var known = await SettlementLookup.ResolveMissingAsync(db.ChangeTracker, db, cancellationToken).ConfigureAwait(false);
            StageRowEvents(db.ChangeTracker, db.Outbox, known);
        }

        return await base.SavingChangesAsync(eventData, result, cancellationToken).ConfigureAwait(false);
    }

    public override int SavedChanges(SaveChangesCompletedEventData eventData, int result)
    {
        Saved(eventData.Context);
        return base.SavedChanges(eventData, result);
    }

    public override ValueTask<int> SavedChangesAsync(
        SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        Saved(eventData.Context);
        return base.SavedChangesAsync(eventData, result, cancellationToken);
    }

    private void Stage(DbContext? context)
    {
        if (context is not BjarnoyDbContext db)
        {
            return;
        }

        db.Outbox.Bus = _bus;
        StageRowEvents(db.ChangeTracker, db.Outbox);
    }

    private static void Saved(DbContext? context)
    {
        if (context is BjarnoyDbContext db)
        {
            db.Outbox.OnSaved(commitPending: db.UnitOfWorkActive);
        }
    }

    /// <summary>The events that follow from which rows this save touches (see the class remarks).</summary>
    internal static void StageRowEvents(ChangeTracker tracker, PushOutbox outbox, SettlementLookup? known = null)
    {
        var settlements = known ?? new SettlementLookup(tracker);
        foreach (var entry in tracker.Entries())
        {
            switch (entry.Entity)
            {
                case PlacedBuildingEntity building when BuildingChangesWorldView(entry):
                    StageBuildingChange(building, settlements, outbox);
                    break;
                case BuildOrderEntity order when BuildOrderChangesWorldView(entry):
                    // A running order is shown on the settlement in the world list ("building up"), but only to its owner.
                    if (settlements.Find(order.SettlementId, order.Settlement) is { } owner)
                    {
                        outbox.Add(owner.WorldId, owner.OwnerId, PushKind.WorldSettlements);
                    }

                    break;
                case BattleReportEntity battle when entry.State == EntityState.Added:
                    outbox.Add(battle.WorldId, battle.AttackerOwnerId, PushKind.Reports);
                    outbox.Add(battle.WorldId, battle.DefenderOwnerId, PushKind.Reports);
                    break;
                case FieldBattleReportEntity field when entry.State == EntityState.Added:
                    outbox.Add(field.WorldId, field.SideAOwnerId, PushKind.Reports);
                    outbox.Add(field.WorldId, field.SideBOwnerId, PushKind.Reports);
                    break;
                case CampReportEntity camp when entry.State == EntityState.Added:
                    outbox.Add(camp.WorldId, camp.OwnerId, PushKind.Reports);
                    break;
                case ArmyReportEntity army when entry.State == EntityState.Added:
                    outbox.Add(army.WorldId, army.OwnerId, PushKind.Reports);
                    break;
                case TradeReportEntity trade when entry.State == EntityState.Added:
                    outbox.Add(trade.WorldId, trade.PosterOwnerId, PushKind.Reports);
                    outbox.Add(trade.WorldId, trade.AcceptorOwnerId, PushKind.Reports);
                    break;
                case SettlementEntity settlement when SettlementChangesWorldView(entry):
                    outbox.AddIslandBroadcast(settlement.WorldId, settlement.IslandId, PushKind.WorldSettlements);
                    outbox.Add(settlement.WorldId, settlement.OwnerId, PushKind.Settlement);
                    outbox.Add(settlement.WorldId, settlement.OwnerId, PushKind.Renown);
                    break;
                case TradeOfferEntity offer when TradeOfferChangesBoard(entry):
                    // The board lists open offers of every poster in range, so a post, a withdrawal or an accept reaches
                    // the whole world; the two parties' own lists are added by TradeService, which knows them.
                    outbox.AddBroadcast(offer.WorldId, PushKind.Trade);
                    break;
                case RealmClaimCoverageEntity coverage when entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted:
                    // The outbox folds repeats, so a save that touches many hexes of an island announces it once.
                    outbox.AddIslandBroadcast(coverage.WorldId, coverage.IslandId, PushKind.Claims, nudge: false);
                    break;
                case CampStateEntity campState when entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted:
                    // The row has no island column: CampService.UpsertStateAsync names it. A row written any other way is a bug.
                    outbox.AddIslandBroadcast(
                        campState.WorldId,
                        campState.IslandId ?? throw new InvalidOperationException(
                            $"Camp state ({campState.Q}, {campState.R}) of world {campState.WorldId} was written without its island: use CampService.UpsertStateAsync."),
                        PushKind.Camps);
                    break;
            }
        }
    }

    /// <summary>
    /// A building that appears, disappears or changes level or type: the world list shows every settlement's buildings to the
    /// players who may see them, and the owner's own view. A tower or longhouse also moves the realm the camps are judged by.
    /// </summary>
    private static void StageBuildingChange(PlacedBuildingEntity building, SettlementLookup settlements, PushOutbox outbox)
    {
        var settlement = settlements.Find(building.SettlementId, building.Settlement);

        // A building that belongs to no one has no settlement to read the world from: its island names it.
        var worldId = settlement?.WorldId ?? settlements.WorldOfIsland(building.IslandId, building.Island);
        if (worldId is not { } world)
        {
            return;
        }

        outbox.AddIslandBroadcast(world, building.IslandId, PushKind.WorldSettlements);
        if (settlement is { } owner)
        {
            outbox.Add(world, owner.OwnerId, PushKind.WorldSettlements);
        }

        if (building.Type is BuildingType.Tower or BuildingType.Longhouse)
        {
            outbox.AddIslandBroadcast(world, building.IslandId, PushKind.Camps);
        }

        // The trade radius is 3 + the longhouse level (TradeRange): the board lists the offers in range of the viewer.
        if (building.Type == BuildingType.Longhouse)
        {
            outbox.AddBroadcast(world, PushKind.Trade);
        }
    }

    private static bool BuildingChangesWorldView(EntityEntry entry) => entry.State switch
    {
        EntityState.Added or EntityState.Deleted => true,
        EntityState.Modified => entry.Property(nameof(PlacedBuildingEntity.Level)).IsModified
            || entry.Property(nameof(PlacedBuildingEntity.Type)).IsModified,
        _ => false,
    };

    private static bool BuildOrderChangesWorldView(EntityEntry entry) => entry.State switch
    {
        EntityState.Added or EntityState.Deleted => true,
        EntityState.Modified => entry.Property(nameof(BuildOrderEntity.StartedAt)).IsModified,
        _ => false,
    };

    /// <summary>
    /// Finds the world and owner of a settlement from what the context already tracks, without a query: the navigation of the
    /// row when it is set, else the tracked settlement with that id. <see cref="ResolveMissingAsync"/> adds what the context does
    /// not track (a row written with only its foreign key), so every writer is covered, not just the ones that load the settlement.
    /// </summary>
    internal sealed class SettlementLookup(ChangeTracker tracker)
    {
        private readonly Dictionary<Guid, (Guid WorldId, string OwnerId)> _settlements = [];
        private readonly Dictionary<Guid, Guid> _islands = [];
        private bool _tracked;

        public (Guid WorldId, string OwnerId)? Find(Guid? settlementId, SettlementEntity? navigation)
        {
            if (navigation is not null)
            {
                return (navigation.WorldId, navigation.OwnerId);
            }

            if (settlementId is not { } id)
            {
                return null;
            }

            AddTracked();
            return _settlements.TryGetValue(id, out var found) ? found : null;
        }

        public Guid? WorldOfIsland(Guid islandId, IslandEntity? navigation)
        {
            if (navigation is not null)
            {
                return navigation.WorldId;
            }

            AddTracked();
            return _islands.TryGetValue(islandId, out var found) ? found : null;
        }

        /// <summary>Looks up (one query per kind, not tracked) the settlements and islands that changed rows name but the context does not hold.</summary>
        public static async Task<SettlementLookup> ResolveMissingAsync(ChangeTracker tracker, BjarnoyDbContext db, CancellationToken cancellationToken)
        {
            var lookup = new SettlementLookup(tracker);
            var settlementIds = new HashSet<Guid>();
            var islandIds = new HashSet<Guid>();
            foreach (var entry in tracker.Entries())
            {
                switch (entry.Entity)
                {
                    case PlacedBuildingEntity building when BuildingChangesWorldView(entry):
                        if (lookup.Find(building.SettlementId, building.Settlement) is null)
                        {
                            if (building.SettlementId is { } settlementId)
                            {
                                settlementIds.Add(settlementId);
                            }
                            else if (lookup.WorldOfIsland(building.IslandId, building.Island) is null)
                            {
                                islandIds.Add(building.IslandId);
                            }
                        }

                        break;
                    case BuildOrderEntity order when BuildOrderChangesWorldView(entry):
                        if (lookup.Find(order.SettlementId, order.Settlement) is null)
                        {
                            settlementIds.Add(order.SettlementId);
                        }

                        break;
                }
            }

            if (settlementIds.Count > 0)
            {
                var found = await db.Set<SettlementEntity>().AsNoTracking()
                    .Where(s => settlementIds.Contains(s.Id))
                    .Select(s => new { s.Id, s.WorldId, s.OwnerId })
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                foreach (var settlement in found)
                {
                    lookup._settlements[settlement.Id] = (settlement.WorldId, settlement.OwnerId);
                }
            }

            if (islandIds.Count > 0)
            {
                var found = await db.Set<IslandEntity>().AsNoTracking()
                    .Where(i => islandIds.Contains(i.Id))
                    .Select(i => new { i.Id, i.WorldId })
                    .ToListAsync(cancellationToken).ConfigureAwait(false);
                foreach (var island in found)
                {
                    lookup._islands[island.Id] = island.WorldId;
                }
            }

            return lookup;
        }

        private void AddTracked()
        {
            if (_tracked)
            {
                return;
            }

            _tracked = true;
            foreach (var entry in tracker.Entries<SettlementEntity>())
            {
                _settlements.TryAdd(entry.Entity.Id, (entry.Entity.WorldId, entry.Entity.OwnerId));
            }

            foreach (var entry in tracker.Entries<IslandEntity>())
            {
                _islands.TryAdd(entry.Entity.Id, entry.Entity.WorldId);
            }
        }
    }

    /// <summary>A new offer, or one whose state moved (withdrawn, accepted, expired, delivered); not the version touch of a delivery.</summary>
    private static bool TradeOfferChangesBoard(EntityEntry entry) => entry.State switch
    {
        EntityState.Added or EntityState.Deleted => true,
        EntityState.Modified => entry.Property(nameof(TradeOfferEntity.State)).IsModified,
        _ => false,
    };

    /// <summary>
    /// A settlement that appears or disappears, or whose owner, name or position another player sees changes. A
    /// stock or queue update is not one: <c>GET /worlds/{id}/settlements</c> does not show it.
    /// </summary>
    private static bool SettlementChangesWorldView(EntityEntry entry) => entry.State switch
    {
        EntityState.Added or EntityState.Deleted => true,
        EntityState.Modified => entry.Properties.Any(p => p.IsModified && p.Metadata.Name is
            nameof(SettlementEntity.Name) or nameof(SettlementEntity.OwnerName) or nameof(SettlementEntity.OwnerId)
            or nameof(SettlementEntity.UserId) or nameof(SettlementEntity.CentreQ) or nameof(SettlementEntity.CentreR)),
        _ => false,
    };
}
