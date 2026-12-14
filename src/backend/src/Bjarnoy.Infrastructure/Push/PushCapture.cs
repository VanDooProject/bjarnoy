using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// Turns what a save is about to write into <see cref="PushOutbox"/> events, for the places that settle armies, battles
/// and trade, where one save can change many players' armies and settlements. Call before the save.
/// </summary>
/// <remarks>
/// Only for writes that are a visible change by themselves: the army and battle paths write nothing when nothing is
/// due, so a refetch that triggers one of these saves finds nothing the next time and does not publish again.
/// </remarks>
internal static class PushCapture
{
    /// <summary>
    /// Armies (or their unit stacks) and settlements the context tracks as added, modified or deleted: <see cref="PushKind.Armies"/> and
    /// <see cref="PushKind.Settlement"/> for each army's owner (units moved in or out of the garrison), for the owner of the
    /// settlement the army is bound to as a guest or a target (its guests list and garrison changed), and
    /// <see cref="PushKind.Settlement"/> with <see cref="PushKind.Renown"/> for every changed settlement's owner.
    /// </summary>
    public static async Task ArmyAndSettlementChangesAsync(WorldDbContext db, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);

        var hostOwners = new Dictionary<Guid, string?>();
        foreach (var entry in db.ChangeTracker.Entries<SettlementEntity>())
        {
            if (entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted)
            {
                hostOwners[entry.Entity.Id] = entry.Entity.OwnerId;
                Settlement(db.Outbox, entry.Entity);
            }
        }

        // An army whose only change is in its unit stacks (losses it took) is changed all the same.
        var stackChanged = db.ArmiesWithChangedStacks();
        foreach (var entry in db.ChangeTracker.Entries<ArmyEntity>().ToList())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified or EntityState.Deleted)
                && !stackChanged.Contains(entry.Entity.Id))
            {
                continue;
            }

            var army = entry.Entity;
            db.Outbox.Add(army.WorldId, army.OwnerId, PushKind.Armies);
            db.Outbox.Add(army.WorldId, army.OwnerId, PushKind.Settlement);

            // The host of a guest army, or the target of an attack or a convoy, sees the army in its own lists.
            foreach (var hostId in new[] { army.TargetSettlementId, army.SettlementId }.OfType<Guid>().Distinct())
            {
                if (!hostOwners.TryGetValue(hostId, out var hostOwner))
                {
                    hostOwner = await db.Settlements
                        .AsNoTracking()
                        .Where(s => s.Id == hostId)
                        .Select(s => s.OwnerId)
                        .FirstOrDefaultAsync(cancellationToken)
                        .ConfigureAwait(false);
                    hostOwners[hostId] = hostOwner;
                }

                if (hostOwner is not null)
                {
                    db.Outbox.Add(army.WorldId, hostOwner, PushKind.Armies);
                    db.Outbox.Add(army.WorldId, hostOwner, PushKind.Settlement);
                }
            }
        }
    }

    private static void Settlement(PushOutbox outbox, SettlementEntity settlement)
    {
        outbox.Add(settlement.WorldId, settlement.OwnerId, PushKind.Settlement);
        outbox.Add(settlement.WorldId, settlement.OwnerId, PushKind.Renown);
    }
}
