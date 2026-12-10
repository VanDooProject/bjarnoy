using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// Publishes the <see cref="PushOutbox"/> after a successful save, and adds the events that follow from the rows
/// themselves, so no writer can forget them: a new report reaches its owners, a settlement that appears, goes or
/// changes hands reaches the whole world, a camp row that changes reaches the whole world.
/// </summary>
public sealed class PushOutboxInterceptor(IEventBus bus) : SaveChangesInterceptor
{
    private readonly IEventBus _bus = bus;

    internal IEventBus Bus => _bus;

    public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result)
    {
        Stage(eventData.Context);
        return base.SavingChanges(eventData, result);
    }

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        Stage(eventData.Context);
        return base.SavingChangesAsync(eventData, result, cancellationToken);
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

    public override void SaveChangesFailed(DbContextErrorEventData eventData)
    {
        (eventData.Context as GameDbContext)?.Outbox.OnSaveFailed();
        base.SaveChangesFailed(eventData);
    }

    public override Task SaveChangesFailedAsync(DbContextErrorEventData eventData, CancellationToken cancellationToken = default)
    {
        (eventData.Context as GameDbContext)?.Outbox.OnSaveFailed();
        return base.SaveChangesFailedAsync(eventData, cancellationToken);
    }

    private void Stage(DbContext? context)
    {
        if (context is not GameDbContext db)
        {
            return;
        }

        db.Outbox.Bus = _bus;
        StageRowEvents(db.ChangeTracker, db.Outbox);
    }

    private static void Saved(DbContext? context)
    {
        if (context is GameDbContext db)
        {
            db.Outbox.OnSaved(commitPending: db.UnitOfWorkActive);
        }
    }

    /// <summary>The events that follow from which rows this save touches (see the class remarks).</summary>
    internal static void StageRowEvents(ChangeTracker tracker, PushOutbox outbox)
    {
        foreach (var entry in tracker.Entries())
        {
            switch (entry.Entity)
            {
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
                    outbox.AddBroadcast(settlement.WorldId, PushKind.WorldSettlements);
                    outbox.Add(settlement.WorldId, settlement.OwnerId, PushKind.Settlement);
                    outbox.Add(settlement.WorldId, settlement.OwnerId, PushKind.Renown);
                    break;
                case TradeOfferEntity offer when TradeOfferChangesBoard(entry):
                    // The board lists open offers of every poster in range, so a post, a withdrawal or an accept reaches
                    // the whole world; the two parties' own lists are added by TradeService, which knows them.
                    outbox.AddBroadcast(offer.WorldId, PushKind.Trade);
                    break;
                case CampStateEntity campState when entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted:
                    outbox.AddBroadcast(campState.WorldId, PushKind.Camps);
                    break;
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
