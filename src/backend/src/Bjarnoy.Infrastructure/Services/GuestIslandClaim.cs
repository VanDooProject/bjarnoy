using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The world side of registering: hands every unclaimed settlement and army a browser's guest island still carries
/// to the new account. Runs after the account row is committed, because the settlements' <c>UserId</c> has a foreign
/// key to <c>users</c> and the world context saves on its own connection.
/// </summary>
public sealed class GuestIslandClaim(WorldDbContext worldDb)
{
    /// <summary>
    /// Claims every settlement and army still carrying <paramref name="existingOwnerId"/> and the
    /// <see cref="SystemUserIds.Abandoned"/> owner for <paramref name="userId"/> and saves. The caller has committed
    /// the account already, so a lost write race on a settlement re-runs the claim here rather than the whole
    /// registration. Returns the worlds touched.
    /// </summary>
    public async Task<IReadOnlyList<Guid>> ClaimAsync(Guid userId, string? existingOwnerId, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(existingOwnerId))
        {
            return [];
        }

        for (var attempt = 1; ; attempt++)
        {
            try
            {
                var toClaim = await worldDb.Settlements
                    .Where(s => s.OwnerId == existingOwnerId && s.UserId == SystemUserIds.Abandoned)
                    .ToListAsync(cancellationToken)
                    .ConfigureAwait(false);

                foreach (var settlement in toClaim)
                {
                    settlement.UserId = userId;
                }

                // An army carries its owner itself (it can outlive its home), so it is claimed with the settlements.
                var armiesToClaim = await worldDb.Armies
                    .Where(a => a.OwnerId == existingOwnerId && a.UserId == SystemUserIds.Abandoned)
                    .ToListAsync(cancellationToken)
                    .ConfigureAwait(false);

                foreach (var army in armiesToClaim)
                {
                    army.UserId = userId;
                }

                await worldDb.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

                // RealmDirectory's per-settlement and per-(world,owner) cache entries for every settlement just
                // claimed are stale once this commits (UserId changed from Abandoned to this account): flush each
                // affected world so the next lookup re-reads the claimed row. Deferred to after the commit: inside a
                // unit of work a concurrent read in between would re-cache the stale Abandoned ownership.
                var worldIds = toClaim.Select(s => s.WorldId).Distinct().ToList();

                // The settlements' realm (PlayerKey) changed with their owner: the resolved claims readers hold are stale.
                await WorldClaimsStore.InvalidateAsync(worldDb, worldIds, cancellationToken).ConfigureAwait(false);
                foreach (var worldId in worldIds)
                {
                    worldDb.OnCommitted(() => RealmDirectory.InvalidateWorld(worldId));
                }

                return worldIds;
            }
            catch (Exception ex) when (ConcurrentWriteExecutor.IsRetryable(ex) && attempt < ConcurrentWriteExecutor.MaxAttempts)
            {
                // Inside a unit of work the failed save ran in the world context's lazy transaction, which Postgres
                // has aborted: roll it back so the next attempt opens a fresh one.
                await worldDb.RollbackUnitOfWorkAsync().ConfigureAwait(false);
                worldDb.ChangeTracker.Clear();
            }
        }
    }
}
