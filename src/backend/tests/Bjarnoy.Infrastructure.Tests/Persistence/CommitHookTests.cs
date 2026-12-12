using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;

namespace Bjarnoy.Infrastructure.Tests.Persistence;

/// <summary>
/// <see cref="WorldDbContext.OnCommitted"/>: side effects such as a cache
/// invalidation must run only after the unit of work has committed, once, and
/// never for an attempt that was rolled back and retried.
/// </summary>
public sealed class CommitHookTests : IDisposable
{
    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly WorldDbContext _db;
    private readonly GameDbContext _account;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public CommitHookTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        _db = new WorldDbContext(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);
        _account = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options);
    }

    public void Dispose()
    {
        _db.Dispose();
        _account.Dispose();
        _postgres.DropDatabase(_connectionString);
        GC.SuppressFinalize(this);
    }

    private ConcurrentWriteExecutor Executor() =>
        new(_db, _account, NullLogger<ConcurrentWriteExecutor>.Instance);

    [Fact]
    public void Without_a_unit_of_work_the_action_runs_immediately()
    {
        var ran = 0;

        _db.OnCommitted(() => ran++);

        Assert.Equal(1, ran);
    }

    [Fact]
    public async Task Inside_a_unit_of_work_the_action_runs_after_the_commit_not_before()
    {
        var ran = 0;
        var ranBeforeReturn = -1;

        await Executor().ExecuteAsync(
            ct =>
            {
                _db.OnCommitted(() => ran++);
                ranBeforeReturn = ran;
                return Task.FromResult(0);
            },
            Ct);

        Assert.Equal(0, ranBeforeReturn);
        Assert.Equal(1, ran);
    }

    [Fact]
    public async Task The_action_runs_after_the_transaction_committed()
    {
        var committedWhenRun = false;

        await Executor().ExecuteAsync(
            async ct =>
            {
                // Saving opens the lazy transaction.
                _db.Worlds.Add(new Bjarnoy.Infrastructure.Entities.WorldEntity { Name = "W", Radius = 3 });
                await _db.SaveChangesAsync(ct);
                _db.OnCommitted(() => committedWhenRun = _db.Database.CurrentTransaction is null);
                return 0;
            },
            Ct);

        Assert.True(committedWhenRun);
    }

    [Fact]
    public async Task A_retried_attempts_action_is_dropped_and_the_successful_attempts_runs_exactly_once()
    {
        var attempts = 0;
        var ran = new List<int>();

        await Executor().ExecuteAsync(
            ct =>
            {
                var attempt = ++attempts;
                _db.OnCommitted(() => ran.Add(attempt));
                if (attempt == 1)
                {
                    throw new DbUpdateConcurrencyException("lost the race");
                }

                return Task.FromResult(0);
            },
            Ct);

        Assert.Equal(2, attempts);
        Assert.Equal([2], ran);
    }

    [Fact]
    public async Task A_failed_request_never_runs_its_action()
    {
        var ran = 0;

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor().ExecuteAsync<int>(
            ct =>
            {
                _db.OnCommitted(() => ran++);
                throw new InvalidOperationException("boom");
            },
            Ct));

        Assert.Equal(0, ran);
    }

    [Fact]
    public async Task Both_contexts_commit_with_the_unit_of_work_world_first()
    {
        var order = new List<string>();
        var worldName = $"w-{Guid.NewGuid():N}";
        var userName = $"u-{Guid.NewGuid():N}";

        await Executor().ExecuteAsync(
            async ct =>
            {
                _db.Worlds.Add(new Bjarnoy.Infrastructure.Entities.WorldEntity { Name = worldName, Radius = 3 });
                await _db.SaveChangesAsync(ct);
                _account.Users.Add(new Bjarnoy.Infrastructure.Entities.UserEntity { UserName = userName, NormalizedUserName = userName, PasswordHash = "h" });
                await _account.SaveChangesAsync(ct);
                _db.OnCommitted(() => order.Add("world"));
                _account.OnCommitted(() => order.Add("account"));

                // Nothing is visible to another connection before the unit of work ends.
                await using var other = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options);
                Assert.False(await other.Worlds.AnyAsync(w => w.Name == worldName, ct));
                Assert.False(await other.Users.AnyAsync(u => u.UserName == userName, ct));
                return 0;
            },
            Ct);

        Assert.Equal(["world", "account"], order);
        Assert.True(await _db.Worlds.AnyAsync(w => w.Name == worldName, Ct));
        Assert.True(await _account.Users.AnyAsync(u => u.UserName == userName, Ct));
    }

    [Fact]
    public async Task A_failed_request_rolls_back_both_contexts()
    {
        var worldName = $"w-{Guid.NewGuid():N}";
        var userName = $"u-{Guid.NewGuid():N}";

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor().ExecuteAsync<int>(
            async ct =>
            {
                _db.Worlds.Add(new Bjarnoy.Infrastructure.Entities.WorldEntity { Name = worldName, Radius = 3 });
                await _db.SaveChangesAsync(ct);
                _account.Users.Add(new Bjarnoy.Infrastructure.Entities.UserEntity { UserName = userName, NormalizedUserName = userName, PasswordHash = "h" });
                await _account.SaveChangesAsync(ct);
                throw new InvalidOperationException("boom");
            },
            Ct));

        await using var other = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options);
        Assert.False(await other.Worlds.AnyAsync(w => w.Name == worldName, Ct));
        Assert.False(await other.Users.AnyAsync(u => u.UserName == userName, Ct));
    }
}
