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

                await MoveClaimCoverageAsync(
                    PlayerRealms.PlayerKey(SystemUserIds.Abandoned, existingOwnerId),
                    PlayerRealms.PlayerKey(userId, existingOwnerId),
                    cancellationToken).ConfigureAwait(false);

                // The settlements' realm (PlayerKey) changed with their owner: the resolved claims readers hold of their islands are
                // stale. The islands' claim versions change in the same save as the moved rows (the version is a concurrency token,
                // so a writer of the same island in between makes the save conflict and the claim re-runs below). An island with no
                // state row yet gets one.
                var worldIds = toClaim.Select(s => s.WorldId).Distinct().ToList();
                var islands = toClaim.Select(s => (s.WorldId, s.IslandId)).Distinct().ToList();
                var states = (await worldDb.WorldClaimStates
                    .Where(s => worldIds.Contains(s.WorldId))
                    .ToListAsync(cancellationToken).ConfigureAwait(false))
                    .ToDictionary(s => (s.WorldId, s.IslandId));
                foreach (var island in islands)
                {
                    if (states.TryGetValue(island, out var state))
                    {
                        state.Version = Guid.NewGuid();
                    }
                    else
                    {
                        worldDb.WorldClaimStates.Add(new WorldClaimStateEntity { WorldId = island.WorldId, IslandId = island.IslandId, Version = Guid.NewGuid() });
                    }
                }

                await worldDb.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

                // RealmDirectory's per-settlement and per-(world,owner) cache entries for every settlement just
                // claimed are stale once this commits (UserId changed from Abandoned to this account): flush each
                // affected world so the next lookup re-reads the claimed row. Deferred to after the commit: inside a
                // unit of work a concurrent read in between would re-cache the stale Abandoned ownership.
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
                worldDb.ClearTracking();
            }
        }
    }

    /// <summary>
    /// The realm keeps its claim times when its key changes from the guest owner to the account
    /// (<c>docs/tech/realm-claims.md</c>, "Storage"): every coverage row of <paramref name="fromKey"/> moves to
    /// <paramref name="toKey"/>. Where the account already has a row on the same hex, the earlier time stays.
    /// </summary>
    private async Task MoveClaimCoverageAsync(string fromKey, string toKey, CancellationToken cancellationToken)
    {
        var rows = await worldDb.RealmClaimCoverage
            .Where(r => r.PlayerKey == fromKey)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (rows.Count == 0)
        {
            return;
        }

        var worldIds = rows.Select(r => r.WorldId).Distinct().ToList();
        var existing = (await worldDb.RealmClaimCoverage
                .Where(r => r.PlayerKey == toKey && worldIds.Contains(r.WorldId))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false))
            .ToDictionary(r => (r.WorldId, r.IslandId, r.Q, r.R));

        foreach (var row in rows)
        {
            worldDb.RealmClaimCoverage.Remove(row);
            if (existing.TryGetValue((row.WorldId, row.IslandId, row.Q, row.R), out var target))
            {
                if (row.Since < target.Since)
                {
                    target.Since = row.Since;
                }

                target.Held |= row.Held;
                continue;
            }

            worldDb.RealmClaimCoverage.Add(new RealmClaimCoverageEntity
            {
                WorldId = row.WorldId, IslandId = row.IslandId, PlayerKey = toKey, Q = row.Q, R = row.R, Since = row.Since, Held = row.Held,
            });
        }
    }
}
