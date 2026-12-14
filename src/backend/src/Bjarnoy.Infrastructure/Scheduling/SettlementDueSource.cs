using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Trade;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>The kinds of due item <see cref="SettlementDueSource"/> schedules (the <c>kind</c> tag of its metrics).</summary>
public static class SettlementDueKinds
{
    /// <summary>A build, upgrade or raze order completes.</summary>
    public const string Build = "build";

    /// <summary>The next unit of a training batch finishes.</summary>
    public const string Train = "train";

    /// <summary>A feast ends.</summary>
    public const string Feast = "feast";

    /// <summary>A lone settlement's food runs out.</summary>
    public const string Starve = "starve";

    /// <summary>The next event of a linked realm (its pooled food runs out, a member joins, an order completes).</summary>
    public const string Linked = "linked";

    /// <summary>A building outside the realm loses a level.</summary>
    public const string Decay = "decay";

    /// <summary>A cart arrives and delivers its cargo.</summary>
    public const string Shipment = "shipment";

    /// <summary>A cart whose destination no longer exists has walked the whole way: its cargo is lost.</summary>
    public const string LostShipment = "lostshipment";

    /// <summary>An open trade offer expires and its escrow goes back.</summary>
    public const string Offer = "offer";

    /// <summary>A wildlife camp regrows a beast, ends its calm or its endgame grace (publish only).</summary>
    public const string Camp = "camp";
}

/// <summary>
/// What becomes due in a settlement without anybody asking (<c>docs/plans/push-channel-phase2.md</c>, 1a): every instant the lazy
/// settle would apply, found by projection queries over the world and settled through the code the request paths use
/// (<see cref="SettlementService.GetGroupAsync"/>, <see cref="TradeService.SettleDeliveriesAsync"/>,
/// <see cref="TradeService.SettleExpiriesAsync"/>), so a scheduler pass and a player's read cannot disagree; the event comes from
/// that code's own publishing. Camps write nothing: the change is time alone, so the item only announces it.
/// </summary>
public sealed class SettlementDueSource(
    WorldDbContext dbContext,
    SettlementService settlements,
    TradeService trade,
    CampService camps,
    LinkedGroupLoader groups,
    ConcurrentWriteExecutor executor,
    TimeProvider timeProvider) : IDueSource
{
    /// <summary>Whether an event of this kind can move a settlement due time. Army events do not: armies have their own scheduler.</summary>
    public static bool Nudges(PushKind kind) => kind != PushKind.Armies;

    public async Task<IReadOnlyList<DueItem>> ScanAsync(Guid worldId, string? ownerId, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        var world = await dbContext.Worlds.AsNoTracking().FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);
        if (world is null)
        {
            return [];
        }

        var items = new List<DueItem>();
        await ScanOrdersAsync(worldId, ownerId, items, cancellationToken).ConfigureAwait(false);
        await ScanSettlementsAsync(worldId, ownerId, world.SpeedFactor, items, cancellationToken).ConfigureAwait(false);
        await ScanTradeAsync(worldId, ownerId, items, cancellationToken).ConfigureAwait(false);
        if (ownerId is null)
        {
            await ScanCampsAsync(world, items, cancellationToken).ConfigureAwait(false);
        }

        return items;
    }

    public async Task<DueOutcome> ProcessAsync(Guid worldId, DueItem item, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(item);

        try
        {
            switch (item.Kind)
            {
                case SettlementDueKinds.Camp:
                    return await ProcessCampAsync(worldId, item, gameNow, cancellationToken).ConfigureAwait(false);

                case SettlementDueKinds.Shipment:
                    var delivered = await executor.ExecuteAsync(
                        ct => trade.SettleDeliveriesAsync(item.RefId!.Value, ct), cancellationToken).ConfigureAwait(false);
                    return new DueOutcome(delivered > 0);

                case SettlementDueKinds.LostShipment:
                    var lost = await executor.ExecuteAsync(
                        ct => trade.SettleLostShipmentsAsync(item.RefId!.Value, ct), cancellationToken).ConfigureAwait(false);
                    return new DueOutcome(lost > 0);

                case SettlementDueKinds.Offer:
                    var expired = await executor.ExecuteAsync(
                        ct => trade.SettleExpiriesAsync(item.RefId!.Value, ct), cancellationToken).ConfigureAwait(false);
                    return new DueOutcome(expired > 0);

                default:
                    // Orders, feasts, starvation (alone or linked) and decay are all settled by loading the player's group to
                    // now, which is what a read of the settlement does.
                    var changed = await executor.ExecuteAsync(
                        async ct =>
                        {
                            var session = await settlements.GetGroupAsync(item.RefId!.Value, ct).ConfigureAwait(false);
                            return session is { ChangedMembers.Count: > 0 };
                        },
                        cancellationToken).ConfigureAwait(false);
                    return new DueOutcome(changed);
            }
        }
        finally
        {
            dbContext.ClearTracking();
        }
    }

    private async Task ScanOrdersAsync(Guid worldId, string? ownerId, List<DueItem> items, CancellationToken cancellationToken)
    {
        var builds = await dbContext.BuildOrders
            .AsNoTracking()
            .Where(o => o.CompletesAt != null && o.Settlement!.WorldId == worldId && (ownerId == null || o.Settlement.OwnerId == ownerId))
            .Select(o => new { o.Id, o.SettlementId, o.CompletesAt, o.Settlement!.OwnerId })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        items.AddRange(builds.Select(o => new DueItem(
            SettlementDueKinds.Build, o.Id.ToString(), o.CompletesAt!.Value, o.OwnerId, o.SettlementId)));

        var training = await dbContext.TrainingOrders
            .AsNoTracking()
            .Where(t => t.Delivered < t.Count && t.Settlement!.WorldId == worldId && (ownerId == null || t.Settlement.OwnerId == ownerId))
            .Select(t => new { Order = t, t.Settlement!.OwnerId })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        foreach (var row in training)
        {
            if (row.Order.ToDomain().NextUnitAt is { } at)
            {
                items.Add(new DueItem(SettlementDueKinds.Train, row.Order.Id.ToString(), at, row.OwnerId, row.Order.SettlementId));
            }
        }
    }

    private async Task ScanSettlementsAsync(Guid worldId, string? ownerId, double speedFactor, List<DueItem> items, CancellationToken cancellationToken)
    {
        var rows = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && (ownerId == null || s.OwnerId == ownerId)
                && (s.FeastEndsAt != null || s.RateFood < 0))
            .Select(s => new
            {
                s.Id, s.OwnerId, s.UserId, s.IslandId, s.FeastEndsAt, s.StockFood, s.RateFood, s.CapacityFood, s.SettledAt,
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        foreach (var row in rows.Where(r => r.FeastEndsAt != null))
        {
            items.Add(new DueItem(SettlementDueKinds.Feast, row.Id.ToString(), row.FeastEndsAt!.Value, row.OwnerId, row.Id));
        }

        await ScanStarvationAsync(worldId, [.. rows.Where(r => r.RateFood < 0).Select(r => (r.Id, r.OwnerId, r.UserId, r.IslandId, r.StockFood, r.RateFood, r.CapacityFood, r.SettledAt))], items, cancellationToken)
            .ConfigureAwait(false);

        var decaying = await dbContext.PlacedBuildings
            .AsNoTracking()
            .Where(b => b.OutsideRealmSince != null && b.Level >= 1 && b.SettlementId != null
                && b.Settlement!.WorldId == worldId && (ownerId == null || b.Settlement.OwnerId == ownerId))
            .Select(b => new { b.Id, b.SettlementId, b.Type, b.OutsideRealmSince, b.Settlement!.OwnerId })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        items.AddRange(decaying.Select(b => new DueItem(
            SettlementDueKinds.Decay,
            b.Id.ToString(),
            b.OutsideRealmSince!.Value + BuildingCatalogue.DecayInterval(b.Type, speedFactor),
            b.OwnerId,
            b.SettlementId)));
    }

    /// <summary>
    /// A lone settlement starves when its own food runs out. Settlements of one player on one island share a store: their pooled
    /// food runs out at an instant no single row shows, so the group is loaded once and asked (<see cref="LinkedStore.NextEventAt"/>).
    /// </summary>
    private async Task ScanStarvationAsync(
        Guid worldId,
        List<(Guid Id, string OwnerId, Guid UserId, Guid IslandId, double StockFood, double RateFood, double CapacityFood, DateTimeOffset SettledAt)> starving,
        List<DueItem> items,
        CancellationToken cancellationToken)
    {
        if (starving.Count == 0)
        {
            return;
        }

        // The settlements a starving one may be linked with: the same player's on its island (PlayerRealms.PlayerIslandSet).
        var userIds = starving.Select(s => s.UserId).Distinct().ToList();
        var peers = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && userIds.Contains(s.UserId))
            .Select(s => new { s.Id, s.UserId, s.IslandId, s.OwnerId, s.SettledAt, s.StockFood, s.RateFood, s.CapacityFood })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        string GroupKey(Guid userId, Guid islandId, string ownerId) =>
            $"{userId}/{islandId}/{(userId == SystemUserIds.Abandoned ? ownerId : string.Empty)}";

        var groupSizes = peers.GroupBy(p => GroupKey(p.UserId, p.IslandId, p.OwnerId)).ToDictionary(g => g.Key, g => g.Count());
        var linkedGroups = new HashSet<string>(StringComparer.Ordinal);
        foreach (var settlement in starving.OrderBy(s => s.Id))
        {
            var key = GroupKey(settlement.UserId, settlement.IslandId, settlement.OwnerId);
            if (groupSizes[key] <= 1)
            {
                AddLoneStarvation(items, settlement.Id, settlement.OwnerId, settlement.StockFood, settlement.RateFood, settlement.CapacityFood, settlement.SettledAt);
                continue;
            }

            if (!linkedGroups.Add(key))
            {
                continue;
            }

            // Several settlements of one player on one island are not necessarily linked: the island set is only the candidates.
            // Loaded at the latest SettledAt of all of them, so no member is still ahead of the cursor (an inactive slot would
            // make NextEventAt answer with its past JoinedAt, an item that is due again right after it was settled).
            var members = peers.Where(p => GroupKey(p.UserId, p.IslandId, p.OwnerId) == key).ToList();
            var settledFrom = members.Max(m => m.SettledAt);
            var session = await groups.LoadAsync(settlement.Id, settleTo: settledFrom, ct: cancellationToken).ConfigureAwait(false);
            if (session is not null)
            {
                var store = session.Store;
                var linked = false;
                foreach (var member in members.OrderBy(m => m.Id))
                {
                    if (store.ComponentOf(member.Id).Count > 1)
                    {
                        linked = true;
                    }
                    else
                    {
                        // A member of no linked component starves on its own, as a lone settlement does: from its own row, not
                        // from the loaded store, which already applied a starvation that lies before the latest SettledAt.
                        AddLoneStarvation(items, member.Id, member.OwnerId, member.StockFood, member.RateFood, member.CapacityFood, member.SettledAt);
                    }
                }

                if (linked && store.NextEventAt() is { } due)
                {
                    items.Add(new DueItem(SettlementDueKinds.Linked, settlement.Id.ToString(), due, settlement.OwnerId, settlement.Id));
                }
            }

            dbContext.ClearTracking();
        }
    }

    private static void AddLoneStarvation(
        List<DueItem> items, Guid id, string ownerId, double stockFood, double rateFood, double capacityFood, DateTimeOffset settledAt)
    {
        var pool = ResourcePool.Create(
            new ResourceAmounts(0, 0, stockFood, 0),
            new ResourceAmounts(0, 0, rateFood, 0),
            new ResourceAmounts(0, 0, capacityFood, 0),
            settledAt);
        if (pool.FoodRunsOutAt is { } at)
        {
            items.Add(new DueItem(SettlementDueKinds.Starve, id.ToString(), at, ownerId, id));
        }
    }

    private async Task ScanTradeAsync(Guid worldId, string? ownerId, List<DueItem> items, CancellationToken cancellationToken)
    {
        var shipments = await (
            from shipment in dbContext.Shipments.AsNoTracking()
            join receiver in dbContext.Settlements.AsNoTracking() on shipment.ToSettlementId equals receiver.Id
            where shipment.DeliveredAt == null && receiver.WorldId == worldId && (ownerId == null || receiver.OwnerId == ownerId)
            select new { shipment.Id, shipment.ArrivesAt, receiver.OwnerId, ReceiverId = receiver.Id })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        items.AddRange(shipments.Select(s => new DueItem(
            SettlementDueKinds.Shipment, s.Id.ToString(), s.ArrivesAt, s.OwnerId, s.ReceiverId)));

        // Shipments to a settlement that is gone (the receiver column is set to null) are the sender's to settle.
        var lost = await (
            from shipment in dbContext.Shipments.AsNoTracking()
            join sender in dbContext.Settlements.AsNoTracking() on shipment.FromSettlementId!.Value equals sender.Id
            where shipment.ToSettlementId == null && shipment.DeliveredAt == null && sender.WorldId == worldId
                && (ownerId == null || sender.OwnerId == ownerId)
            select new { shipment.Id, shipment.ArrivesAt, sender.OwnerId, SenderId = sender.Id })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        items.AddRange(lost.Select(s => new DueItem(
            SettlementDueKinds.LostShipment, s.Id.ToString(), s.ArrivesAt, s.OwnerId, s.SenderId)));

        var offers = await (
            from offer in dbContext.TradeOffers.AsNoTracking()
            join poster in dbContext.Settlements.AsNoTracking() on offer.PosterSettlementId equals poster.Id
            where offer.WorldId == worldId && offer.State == TradeOfferState.Open && (ownerId == null || poster.OwnerId == ownerId)
            select new { offer.Id, offer.ExpiresAt, poster.OwnerId, PosterId = poster.Id })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        items.AddRange(offers.Select(o => new DueItem(
            SettlementDueKinds.Offer, o.Id.ToString(), o.ExpiresAt, o.OwnerId, o.PosterId)));
    }

    private async Task ScanCampsAsync(WorldEntity world, List<DueItem> items, CancellationToken cancellationToken)
    {
        var now = world.ToClock().ToGameTime(timeProvider.GetUtcNow());
        var worldCamps = await camps.LoadCampsAsync(world.Id, now, cancellationToken: cancellationToken).ConfigureAwait(false);
        RealmIndex? realm = null;
        foreach (var camp in worldCamps)
        {
            var next = await NextCampChangeAsync(world.Id, camp, now, realm, null, cancellationToken).ConfigureAwait(false);
            realm = next.Realm;
            if (next.At is { } at)
            {
                items.Add(CampItem(camp, at));
            }
        }
    }

    private async Task<DueOutcome> ProcessCampAsync(Guid worldId, DueItem item, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        // Nothing to write: the camp's garrison and calm are a function of time. The event tells the viewers to read them again.
        // Not a nudge: this pass returns the camp's replacement itself, a rescan would only find the same.
        var islandId = item.RefId ?? throw new InvalidOperationException("A camp due item names its island.");
        dbContext.Outbox.AddIslandBroadcast(worldId, islandId, PushKind.Camps, nudge: false);
        dbContext.Outbox.PublishNow();

        var camp = (await camps.LoadCampsAsync(worldId, gameNow, islandId, cancellationToken: cancellationToken).ConfigureAwait(false))
            .FirstOrDefault(c => CampKey(c.Camp) == item.Key);
        if (camp is null)
        {
            return new DueOutcome(true, []);
        }

        var next = await NextCampChangeAsync(worldId, camp, gameNow, null, camp.IslandId, cancellationToken).ConfigureAwait(false);
        return new DueOutcome(true, next.At is { } at ? [CampItem(camp, at)] : []);
    }

    /// <summary>
    /// The next change of <paramref name="camp"/> after <paramref name="now"/>. Whether a cleared camp is inside a realm decides if
    /// it regrows, so the realm is loaded (once, and handed back for the next camp; <paramref name="realmIslandId"/> limits its buildings to the camp's island, null reads the world's) only when the camp is cleared and empty.
    /// </summary>
    private async Task<(DateTimeOffset? At, RealmIndex? Realm)> NextCampChangeAsync(
        Guid worldId, WorldCamp camp, DateTimeOffset now, RealmIndex? realm, Guid? realmIslandId, CancellationToken cancellationToken)
    {
        var inside = false;
        if (camp.State.Snapshot.IsEmpty && camp.State.ClearedAt is not null)
        {
            realm ??= await camps.LoadRealmAsync(
                worldId, now, cancellationToken, realmIslandId is { } island ? [island] : null).ConfigureAwait(false);
            inside = realm.InsideRealm(camp.Camp.Coord);
        }

        return (camp.State.NextChangeAt(camp.Camp, now, inside), realm);
    }

    private static string CampKey(Camp camp) => $"{camp.Coord.Q},{camp.Coord.R}";

    private static DueItem CampItem(WorldCamp camp, DateTimeOffset at) =>
        new(SettlementDueKinds.Camp, CampKey(camp.Camp), at, null, camp.IslandId);
}
