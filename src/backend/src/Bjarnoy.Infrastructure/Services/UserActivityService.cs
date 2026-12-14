namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Tuning for <see cref="UserActivityService"/> and <see cref="UserActivityFlusher"/>, bound from the
/// <c>UserActivity</c> config section — see <see cref="Auth.JwtOptions"/> for
/// the same convention.
/// </summary>
public sealed class UserActivityOptions
{
    public const string SectionName = "UserActivity";

    /// <summary>
    /// How long a gap in pings is still considered "the same session". A ping
    /// arriving sooner than this after the user's last one extends their
    /// current <see cref="UserActivitySessionEntity"/> in place; a later one
    /// opens a new session row.
    /// </summary>
    public TimeSpan GapThreshold { get; set; } = TimeSpan.FromMinutes(30);

    /// <summary>
    /// How often the pings collected in memory (<see cref="UserActivityBuffer"/>)
    /// are written to the database in one batch by
    /// <see cref="UserActivityFlusher"/>. A crash loses at most this much
    /// last-active data.
    /// </summary>
    public TimeSpan FlushInterval { get; set; } = TimeSpan.FromSeconds(60);

    /// <summary>
    /// How long a <see cref="UserActivitySessionEntity"/> is kept before a
    /// retention job may delete it. Unused until that later PR lands; defined
    /// here now so the config shape (and any deployed <c>UserActivity</c>
    /// section) does not need to change out from under it.
    /// </summary>
    public int RetentionDays { get; set; } = 180;
}

/// <summary>
/// Records that a user did something, right now. One call site is the
/// authenticated-request endpoint filter (<c>UserActivityEndpointFilter</c>);
/// another is the refresh-token exchange, which resolves a user id from a
/// DB-backed token rather than a validated JWT and so is not covered by that
/// filter.
/// </summary>
public interface IUserActivityTracker
{
    Task TrackAsync(Guid userId, CancellationToken cancellationToken = default);
}

/// <summary>
/// Records a user's ping in the in-memory <see cref="UserActivityBuffer"/>;
/// <see cref="UserActivityFlusher"/> writes the collected pings to the
/// database in one batch per <see cref="UserActivityOptions.FlushInterval"/>.
/// </summary>
/// <remarks>
/// Nothing here touches the database, so tracking on every authenticated
/// request costs a dictionary update. The buffer lives per API node and is lost
/// on a crash (at most one flush interval of last-active data); a graceful stop
/// flushes it first.
/// </remarks>
public sealed class UserActivityService(UserActivityBuffer buffer, TimeProvider timeProvider) : IUserActivityTracker
{
    public Task TrackAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        buffer.Record(userId, timeProvider.GetUtcNow());
        return Task.CompletedTask;
    }
}
