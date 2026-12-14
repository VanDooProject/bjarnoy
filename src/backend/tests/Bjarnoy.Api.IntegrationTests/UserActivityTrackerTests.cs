using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// <see cref="UserActivityService"/> against a real database and the
/// factory's <see cref="TestTimeProvider"/> — the same clock the app itself
/// resolves <see cref="TimeProvider"/> to, so advancing it is how these tests
/// move "now"; flushes are driven by hand (the hosted loop is off in the test host).
/// </summary>
public sealed class UserActivityTrackerTests : IAsyncLifetime
{
    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private async Task<(Guid UserId, UserActivityOptions Options)> CreateUserAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var user = new UserEntity
        {
            UserName = $"activity-{Guid.CreateVersion7():N}",
            NormalizedUserName = $"activity-{Guid.CreateVersion7():N}".ToLowerInvariant(),
            PasswordHash = "unused",
            CreatedAt = _factory.Time.GetUtcNow(),
        };
        db.Users.Add(user);
        await db.SaveChangesAsync(Ct);

        var options = scope.ServiceProvider.GetRequiredService<IOptions<UserActivityOptions>>().Value;
        return (user.Id, options);
    }

    private async Task TrackAsync(Guid userId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var tracker = scope.ServiceProvider.GetRequiredService<IUserActivityTracker>();
        await tracker.TrackAsync(userId, Ct);
    }

    private async Task<int> FlushAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<UserActivityFlusher>().FlushAsync(Ct);
    }

    private async Task<UserActivityEntity?> GetActivityAsync(Guid userId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.UserActivities.AsNoTracking().SingleOrDefaultAsync(a => a.UserId == userId, Ct);
    }

    private async Task<List<UserActivitySessionEntity>> GetSessionsAsync(Guid userId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        // Ordered by Id, not StartedAtUtc — see UserActivityService's remark:
        // Id (UUIDv7) sorts chronologically.
        return await db.UserActivitySessions.AsNoTracking()
            .Where(s => s.UserId == userId)
            .OrderBy(s => s.Id)
            .ToListAsync(Ct);
    }

    [Fact]
    public async Task Tracking_alone_writes_nothing_until_the_flush()
    {
        var (userId, _) = await CreateUserAsync();

        await TrackAsync(userId);

        Assert.Null(await GetActivityAsync(userId));
        Assert.Empty(await GetSessionsAsync(userId));
    }

    [Fact]
    public async Task First_flush_creates_the_activity_row_and_a_session()
    {
        var (userId, _) = await CreateUserAsync();
        var pingAt = _factory.Time.GetUtcNow();
        await TrackAsync(userId);

        Assert.Equal(1, await FlushAsync());

        var activity = await GetActivityAsync(userId);
        Assert.NotNull(activity);
        Assert.Equal(pingAt, activity!.LastActiveAtUtc);
        var session = Assert.Single(await GetSessionsAsync(userId));
        Assert.Equal(pingAt, session.StartedAtUtc);
        Assert.Equal(pingAt, session.LastSeenAtUtc);
    }

    [Fact]
    public async Task Several_pings_in_one_interval_produce_one_write_with_the_latest_time()
    {
        var (userId, options) = await CreateUserAsync();
        var firstAt = _factory.Time.GetUtcNow();
        await TrackAsync(userId);
        _factory.Time.Advance(options.FlushInterval / 3);
        await TrackAsync(userId);
        _factory.Time.Advance(options.FlushInterval / 3);
        await TrackAsync(userId);
        var lastAt = _factory.Time.GetUtcNow();

        Assert.Equal(1, await FlushAsync());

        Assert.Equal(lastAt, (await GetActivityAsync(userId))!.LastActiveAtUtc);
        var session = Assert.Single(await GetSessionsAsync(userId));
        Assert.Equal(firstAt, session.StartedAtUtc);
        Assert.Equal(lastAt, session.LastSeenAtUtc);
    }

    [Fact]
    public async Task A_later_flush_within_the_gap_extends_the_session_in_place()
    {
        var (userId, options) = await CreateUserAsync();
        var firstAt = _factory.Time.GetUtcNow();
        await TrackAsync(userId);
        await FlushAsync();

        _factory.Time.Advance(options.FlushInterval + TimeSpan.FromSeconds(1));
        await TrackAsync(userId);
        await FlushAsync();

        var session = Assert.Single(await GetSessionsAsync(userId));
        Assert.Equal(firstAt, session.StartedAtUtc);
        Assert.Equal(_factory.Time.GetUtcNow(), session.LastSeenAtUtc);
        Assert.Equal(_factory.Time.GetUtcNow(), (await GetActivityAsync(userId))!.LastActiveAtUtc);
    }

    [Fact]
    public async Task A_ping_after_the_gap_threshold_opens_a_new_session()
    {
        var (userId, options) = await CreateUserAsync();
        await TrackAsync(userId);
        var firstSeenAt = _factory.Time.GetUtcNow();
        await FlushAsync();

        _factory.Time.Advance(options.GapThreshold + TimeSpan.FromSeconds(1));
        await TrackAsync(userId);
        await FlushAsync();

        var sessions = await GetSessionsAsync(userId);
        Assert.Equal(2, sessions.Count);
        Assert.Equal(firstSeenAt, sessions[0].StartedAtUtc);
        Assert.Equal(firstSeenAt, sessions[0].LastSeenAtUtc);
        Assert.Equal(_factory.Time.GetUtcNow(), sessions[1].StartedAtUtc);
        Assert.Equal(_factory.Time.GetUtcNow(), sessions[1].LastSeenAtUtc);
    }

    [Fact]
    public async Task A_gap_inside_one_batch_is_measured_from_the_batchs_first_ping()
    {
        var (userId, options) = await CreateUserAsync();
        await TrackAsync(userId);
        var firstSeenAt = _factory.Time.GetUtcNow();
        await FlushAsync();

        // Both pings land in the next batch; the first one is already past the gap.
        _factory.Time.Advance(options.GapThreshold + TimeSpan.FromMinutes(1));
        var secondStart = _factory.Time.GetUtcNow();
        await TrackAsync(userId);
        _factory.Time.Advance(TimeSpan.FromSeconds(30));
        await TrackAsync(userId);
        await FlushAsync();

        var sessions = await GetSessionsAsync(userId);
        Assert.Equal(2, sessions.Count);
        Assert.Equal(firstSeenAt, sessions[0].LastSeenAtUtc);
        Assert.Equal(secondStart, sessions[1].StartedAtUtc);
        Assert.Equal(_factory.Time.GetUtcNow(), sessions[1].LastSeenAtUtc);
    }

    [Fact]
    public async Task A_flush_with_nothing_pending_runs_no_query()
    {
        var commands = new CountingInterceptor();
        var dbOptions = new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(_factory.Services.GetRequiredService<IConfiguration>()[$"{DatabaseOptions.SectionName}:ConnectionString"])
            .AddInterceptors(commands)
            .Options;
        await using var db = new GameDbContext(dbOptions);
        var flusher = new UserActivityFlusher(
            db,
            new UserActivityBuffer(),
            Options.Create(new UserActivityOptions()),
            NullLogger<UserActivityFlusher>.Instance);

        Assert.Equal(0, await flusher.FlushAsync(Ct));

        Assert.Equal(0, commands.Count);
    }

    [Fact]
    public async Task A_failed_flush_keeps_the_entries_for_the_next_flush()
    {
        var (userId, _) = await CreateUserAsync();
        var pingAt = _factory.Time.GetUtcNow();
        var buffer = new UserActivityBuffer();
        buffer.Record(userId, pingAt);

        // A context whose commands always fail stands in for a database outage.
        var failing = new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql("Host=127.0.0.1;Port=1;Database=none;Timeout=1;Command Timeout=1")
            .Options;
        await using (var brokenDb = new GameDbContext(failing))
        {
            var broken = new UserActivityFlusher(
                brokenDb, buffer, Options.Create(new UserActivityOptions()), NullLogger<UserActivityFlusher>.Instance);
            Assert.Equal(0, await broken.FlushAsync(Ct));
        }

        // Pinged again meanwhile: the retry must carry the original first and the new last instant.
        var laterAt = pingAt.AddSeconds(20);
        buffer.Record(userId, laterAt);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var healthy = new UserActivityFlusher(
            db, buffer, Options.Create(new UserActivityOptions()), NullLogger<UserActivityFlusher>.Instance);
        Assert.Equal(1, await healthy.FlushAsync(Ct));

        Assert.Equal(laterAt, (await GetActivityAsync(userId))!.LastActiveAtUtc);
        var session = Assert.Single(await GetSessionsAsync(userId));
        Assert.Equal(pingAt, session.StartedAtUtc);
        Assert.Equal(laterAt, session.LastSeenAtUtc);
    }

    private sealed class CountingInterceptor : Microsoft.EntityFrameworkCore.Diagnostics.DbCommandInterceptor
    {
        public int Count { get; private set; }

        public override ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<System.Data.Common.DbDataReader>> ReaderExecutingAsync(
            System.Data.Common.DbCommand command,
            Microsoft.EntityFrameworkCore.Diagnostics.CommandEventData eventData,
            Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<System.Data.Common.DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Count++;
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
