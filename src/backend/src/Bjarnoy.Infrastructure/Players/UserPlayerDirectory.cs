using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Players;

/// <summary><see cref="IPlayerDirectory"/> backed by the accounts table of <see cref="GameDbContext"/>.</summary>
public sealed class UserPlayerDirectory(GameDbContext db) : IPlayerDirectory
{
    public async Task<IReadOnlyDictionary<Guid, PlayerInfo>> GetAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken)
    {
        var ids = userIds.Distinct().ToArray();
        if (ids.Length == 0)
        {
            return new Dictionary<Guid, PlayerInfo>();
        }

        var rows = await db.Users.AsNoTracking()
            .Where(u => ids.Contains(u.Id))
            .Select(u => new PlayerInfo(u.Id, u.UserName, u.DisplayName, u.IsSystem, u.IsPremium, u.PremiumUntil, u.ExtraQueueSlots))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return rows.ToDictionary(p => p.UserId);
    }

    public async Task<PlayerInfo?> FindAsync(Guid userId, CancellationToken cancellationToken) =>
        (await GetAsync([userId], cancellationToken).ConfigureAwait(false)).GetValueOrDefault(userId);

    public async Task<bool> AllExistAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken)
    {
        var ids = userIds.Distinct().ToArray();
        if (ids.Length == 0)
        {
            return true;
        }

        return await db.Users.CountAsync(u => ids.Contains(u.Id), cancellationToken).ConfigureAwait(false) == ids.Length;
    }

    public async Task AddPremiumDaysAsync(Guid userId, int days, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // Tracked on purpose: the caller's SaveChangesAsync persists this together with its own changes.
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, cancellationToken).ConfigureAwait(false);
        if (user is null)
        {
            return;
        }

        // Stacks on whatever premium is left; real time, since premium is not part of the game clock.
        var from = user.PremiumUntil is { } current && current > now ? current : now;
        user.PremiumUntil = from.AddDays(days);
    }
}
