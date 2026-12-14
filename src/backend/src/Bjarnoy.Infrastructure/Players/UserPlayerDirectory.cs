using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Players;

/// <summary><see cref="IPlayerDirectory"/> backed by the accounts table of <see cref="GameDbContext"/>.</summary>
/// <remarks>
/// Keeps what it read for the rest of the request (it is scoped), misses included, so one request reads each account row once.
/// A re-run after a lost write race clears the account context's tracking, and with it these rows: the re-run reads them again.
/// </remarks>
public sealed class UserPlayerDirectory : IPlayerDirectory
{
    private readonly GameDbContext _db;

    /// <summary>Accounts read in this request; <see langword="null"/> for an id that is not an account.</summary>
    private readonly Dictionary<Guid, PlayerInfo?> _read;

    public UserPlayerDirectory(GameDbContext db)
    {
        _db = db;
        _read = db.ClearedWithTracking(new Dictionary<Guid, PlayerInfo?>(), d => d.Clear());
    }

    public async Task<IReadOnlyDictionary<Guid, PlayerInfo>> GetAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken)
    {
        var ids = userIds.Distinct().ToArray();
        var missing = ids.Where(id => !_read.ContainsKey(id)).ToArray();
        if (missing.Length > 0)
        {
            var rows = await _db.Users.AsNoTracking()
                .Where(u => missing.Contains(u.Id))
                .Select(u => new PlayerInfo(u.Id, u.UserName, u.DisplayName, u.IsSystem, u.IsPremium, u.PremiumUntil, u.ExtraQueueSlots, u.Status))
                .ToListAsync(cancellationToken).ConfigureAwait(false);
            foreach (var id in missing)
            {
                _read[id] = null;
            }

            foreach (var row in rows)
            {
                _read[row.UserId] = row;
            }
        }

        var found = new Dictionary<Guid, PlayerInfo>(ids.Length);
        foreach (var id in ids)
        {
            if (_read[id] is { } info)
            {
                found[id] = info;
            }
        }

        return found;
    }

    public async Task<PlayerInfo?> FindAsync(Guid userId, CancellationToken cancellationToken) =>
        (await GetAsync([userId], cancellationToken).ConfigureAwait(false)).GetValueOrDefault(userId);

    public async Task<bool> AllExistAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken)
    {
        var ids = userIds.Distinct().ToArray();
        return (await GetAsync(ids, cancellationToken).ConfigureAwait(false)).Count == ids.Length;
    }

    public async Task AddPremiumDaysAsync(Guid userId, int days, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var user = await _db.Users.FirstOrDefaultAsync(u => u.Id == userId, cancellationToken).ConfigureAwait(false);
        if (user is null)
        {
            return;
        }

        // Stacks on whatever premium is left; real time, since premium is not part of the game clock.
        var from = user.PremiumUntil is { } current && current > now ? current : now;
        user.PremiumUntil = from.AddDays(days);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        // The rest of this request (the response's queue cap) sees the new premium.
        _read.Remove(userId);
    }
}
