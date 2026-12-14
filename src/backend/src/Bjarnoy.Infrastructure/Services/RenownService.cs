using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Renown (issue #55 §3): rolls a player's total forward, lazily, the same
/// "SettleTo on read" shape <see cref="SettlementService"/> itself uses for a
/// settlement's resource pool.
/// </summary>
/// <remarks>
/// <para>
/// See <see cref="RenownAccount"/>'s remarks for the v1 accrual
/// simplification this rests on: the level total used for a whole elapsed
/// stretch is whatever it is <em>now</em>, not a true per-change history.
/// Called on every path that needs an accurate-enough renown figure —
/// reading it directly, and before a founding-mission dispatch's threshold
/// check (<c>ArmyService.DispatchAsync</c>) — which keeps the error small in
/// practice without needing a continuous accrual model.
/// </para>
/// <para>
/// Renown is kept per player per world (<see cref="PlayerRenownEntity"/>, table <c>player_renown</c>): the building-level
/// sum, the feasts and the elapsed-time checkpoint all belong to one world, so a player in two worlds has two independent
/// totals. A missing row means a total of 0 accruing from the player's first settlement in the world; the first accrual creates it.
/// </para>
/// </remarks>
public sealed class RenownService(WorldDbContext worldDb, TimeProvider timeProvider)
{
    private readonly WorldDbContext _worldDb = worldDb;
    private readonly TimeProvider _timeProvider = timeProvider;

    /// <summary>
    /// Rolls <paramref name="userId"/>'s renown forward to <paramref name="now"/>
    /// (game time) against the current total building-level count across
    /// every settlement they own in <paramref name="worldId"/>, persisting the
    /// result, and returns the up-to-date total. Settlements are not
    /// themselves settled here — a stretch of building completions the caller
    /// never separately read stays uncounted for renown until something else
    /// reads/settles those settlements (see the type-level remarks); this
    /// only ever reads <see cref="SettlementEntity.Buildings"/> as currently
    /// stored.
    /// </summary>
    public async Task<double> AccrueAsync(Guid userId, Guid worldId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var row = await _worldDb.PlayerRenown
            .FirstOrDefaultAsync(r => r.WorldId == worldId && r.UserId == userId, cancellationToken).ConfigureAwait(false);

        var totalLevels = await CountBuildingLevelsAsync(userId, worldId, cancellationToken).ConfigureAwait(false);

        var feastRenown = await CollectFeastRenownAsync(userId, worldId, now, cancellationToken).ConfigureAwait(false);

        var speedFactor = await GetSpeedFactorAsync(worldId, cancellationToken).ConfigureAwait(false);

        var account = new RenownAccount { Total = row?.Total ?? 0, SettledAt = row?.SettledAt ?? await FirstFoundedAtAsync(userId, worldId, now, cancellationToken).ConfigureAwait(false) };
        var settled = account.SettleTo(now, totalLevels, speedFactor);
        settled = settled with { Total = settled.Total + feastRenown };

        // The row and the settlements' zeroed PendingFeastRenown (CollectFeastRenownAsync) live in the same world
        // context: one save, and only when something changed.
        if (row is null)
        {
            _worldDb.PlayerRenown.Add(new PlayerRenownEntity
            {
                WorldId = worldId,
                UserId = userId,
                Total = settled.Total,
                SettledAt = settled.SettledAt,
            });
        }
        else
        {
            row.Total = settled.Total;
            row.SettledAt = settled.SettledAt;
        }

        if (_worldDb.ChangeTracker.HasChanges())
        {
            await _worldDb.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return settled.Total;
    }

    /// <summary>
    /// Where a player's accrual starts when they have no renown row yet: the founding of their oldest settlement in
    /// <paramref name="worldId"/> (so renown does not wait for the first read to start counting), else <paramref name="now"/>.
    /// </summary>
    private async Task<DateTimeOffset> FirstFoundedAtAsync(Guid userId, Guid worldId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var founded = await _worldDb.Settlements.AsNoTracking()
            .Where(s => s.UserId == userId && s.WorldId == worldId)
            .Select(s => (DateTimeOffset?)s.FoundedAt)
            .OrderBy(f => f)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);

        return founded is { } at && at < now ? at : now;
    }

    /// <summary>Total building levels across the player's settlements in <paramref name="worldId"/> — what renown accrues against.</summary>
    private async Task<int> CountBuildingLevelsAsync(Guid userId, Guid worldId, CancellationToken cancellationToken) =>
        await _worldDb.Settlements
            .Where(s => s.UserId == userId && s.WorldId == worldId)
            .SelectMany(s => s.Buildings)
            .SumAsync(b => (int?)b.Level, cancellationToken).ConfigureAwait(false) ?? 0;

    /// <summary>
    /// The factor building renown is multiplied by: the world's
    /// <c>SpeedFactor</c> when its <c>RenownFollowsSpeed</c> flag is on, else
    /// 1.0 (also when the world is not found).
    /// </summary>
    private async Task<double> GetSpeedFactorAsync(Guid worldId, CancellationToken cancellationToken) =>
        await _worldDb.Worlds.AsNoTracking()
            .Where(w => w.Id == worldId)
            .Select(w => (double?)(w.RenownFollowsSpeed ? w.SpeedFactor : 1.0))
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false) ?? 1.0;

    /// <summary>
    /// Renown per hour the player currently accrues from buildings in
    /// <paramref name="worldId"/> (total building levels ×
    /// <see cref="RenownAccount.PointsPerLevelPerHour"/> × the world's
    /// <c>SpeedFactor</c> when its <c>RenownFollowsSpeed</c> flag is on),
    /// feasts excluded.
    /// </summary>
    public async Task<double> GetPerHourAsync(Guid userId, Guid worldId, CancellationToken cancellationToken = default) =>
        await CountBuildingLevelsAsync(userId, worldId, cancellationToken).ConfigureAwait(false)
        * RenownAccount.PointsPerLevelPerHour
        * await GetSpeedFactorAsync(worldId, cancellationToken).ConfigureAwait(false);

    /// <summary>
    /// Renown still to arrive from feasts: the gain of every feast still
    /// running across the player's settlements in <paramref name="worldId"/>
    /// plus any finished-but-uncollected <see cref="SettlementEntity.PendingFeastRenown"/>.
    /// Read-only; <see cref="AccrueAsync(Guid, Guid, DateTimeOffset, CancellationToken)"/>
    /// is what credits it.
    /// </summary>
    public async Task<double> GetPendingFeastRenownAsync(Guid userId, Guid worldId, CancellationToken cancellationToken = default)
    {
        var rows = await _worldDb.Settlements
            .AsNoTracking()
            .Where(s => s.UserId == userId && s.WorldId == worldId)
            .Select(s => new { s.PendingFeastRenown, s.FeastEndsAt, s.FeastRenownGain })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return rows.Sum(r => r.PendingFeastRenown + (r.FeastEndsAt is not null ? r.FeastRenownGain : 0));
    }

    /// <summary>
    /// Takes the renown of every feast the player's settlements in
    /// <paramref name="worldId"/> have finished: a feast whose end has passed is
    /// ended first (whether or not anything settled that settlement since),
    /// then each settlement's <see cref="SettlementEntity.PendingFeastRenown"/>
    /// is summed and zeroed on the tracked entities. The caller saves.
    /// </summary>
    private async Task<double> CollectFeastRenownAsync(
        Guid userId, Guid worldId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // The end instant is compared here, not in the query (a leftover
        // from SQLite support; can move into SQL).
        var owed = await _worldDb.Settlements
            .Where(s => s.UserId == userId && s.WorldId == worldId
                && (s.PendingFeastRenown > 0 || s.FeastEndsAt != null))
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var total = 0.0;
        foreach (var settlement in owed)
        {
            if (settlement.FeastEndsAt is { } endsAt && endsAt <= now)
            {
                settlement.PendingFeastRenown += settlement.FeastRenownGain;
                settlement.FeastStartedAt = null;
                settlement.FeastEndsAt = null;
                settlement.FeastRenownGain = 0;
            }

            total += settlement.PendingFeastRenown;
            settlement.PendingFeastRenown = 0;
        }

        return total;
    }

    /// <summary>The player's stored renown total in <paramref name="worldId"/>, without accruing further — for display alongside other already-fresh data.</summary>
    public async Task<double> GetAsync(Guid userId, Guid worldId, CancellationToken cancellationToken = default)
    {
        var total = await _worldDb.PlayerRenown.AsNoTracking()
            .Where(r => r.WorldId == worldId && r.UserId == userId)
            .Select(r => (double?)r.Total)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);

        return total ?? 0;
    }

    /// <summary>Convenience: accrues against "now" (wall clock) — used where no particular world's game clock is already in scope.</summary>
    public async Task<double> AccrueAsync(Guid userId, Guid worldId, CancellationToken cancellationToken = default)
    {
        // Feasts end in the world's game time, so the wall clock is mapped
        // through the world's clock (identical at speed 1.0).
        var world = await _worldDb.Worlds.AsNoTracking().FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken)
            .ConfigureAwait(false);
        var wall = _timeProvider.GetUtcNow();
        var now = world is null ? wall : world.ToClock().ToGameTime(wall);

        return await AccrueAsync(userId, worldId, now, cancellationToken).ConfigureAwait(false);
    }
}
