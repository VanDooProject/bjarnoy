using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Writes the pings collected in <see cref="UserActivityBuffer"/> to the
/// database in one batch: upserts <see cref="UserActivityEntity.LastActiveAtUtc"/>
/// and extends or opens a <see cref="UserActivitySessionEntity"/> per user.
/// </summary>
/// <remarks>
/// Called once per <see cref="UserActivityOptions.FlushInterval"/> by the hosted
/// flush loop and once more on graceful shutdown; tests call it by hand.
/// </remarks>
public sealed class UserActivityFlusher(
    GameDbContext dbContext,
    UserActivityBuffer buffer,
    IOptions<UserActivityOptions> options,
    ILogger<UserActivityFlusher> logger)
{
    private readonly UserActivityOptions _options = options.Value;

    /// <summary>
    /// Writes every pending ping. Returns the number of users written; 0 when
    /// nothing was pending or the write failed (the entries go back into the
    /// buffer and the next flush retries them).
    /// </summary>
    public async Task<int> FlushAsync(CancellationToken cancellationToken = default)
    {
        var drained = buffer.Drain();
        if (drained.Count == 0)
        {
            return 0;
        }

        try
        {
            var userIds = drained.Keys.ToList();

            var activities = await dbContext.UserActivities
                .Where(a => userIds.Contains(a.UserId))
                .ToDictionaryAsync(a => a.UserId, cancellationToken);

            // Newest session per user, ordered by Id (UUIDv7, so creation order; only the newest
            // session is ever extended in place).
            var sessions = (await dbContext.UserActivitySessions
                    .Where(s => userIds.Contains(s.UserId)
                        && !dbContext.UserActivitySessions.Any(o => o.UserId == s.UserId && o.Id > s.Id))
                    .ToListAsync(cancellationToken))
                .ToDictionary(s => s.UserId);

            foreach (var (userId, ping) in drained)
            {
                if (activities.TryGetValue(userId, out var activity))
                {
                    if (ping.Last > activity.LastActiveAtUtc)
                    {
                        activity.LastActiveAtUtc = ping.Last;
                    }
                }
                else
                {
                    dbContext.UserActivities.Add(new UserActivityEntity { UserId = userId, LastActiveAtUtc = ping.Last });
                }

                if (sessions.TryGetValue(userId, out var session) && ping.First - session.LastSeenAtUtc < _options.GapThreshold)
                {
                    if (ping.Last > session.LastSeenAtUtc)
                    {
                        session.LastSeenAtUtc = ping.Last;
                    }
                }
                else
                {
                    dbContext.UserActivitySessions.Add(new UserActivitySessionEntity
                    {
                        UserId = userId,
                        StartedAtUtc = ping.First,
                        LastSeenAtUtc = ping.Last,
                    });
                }
            }

            await dbContext.SaveChangesAsync(cancellationToken);
            return drained.Count;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            dbContext.ChangeTracker.Clear();
            buffer.Merge(drained);
            logger.LogWarning(ex, "Flushing {Count} user activity entries failed; they stay buffered for the next flush.", drained.Count);
            return 0;
        }
        catch (OperationCanceledException)
        {
            // Cancelled mid-write: keep the data for whoever flushes next.
            dbContext.ChangeTracker.Clear();
            buffer.Merge(drained);
            throw;
        }
    }
}
