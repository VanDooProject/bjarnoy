using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;

namespace Bjarnoy.Infrastructure.Tests.Persistence;

/// <summary>
/// <see cref="BjarnoyDbContext.ClearedWithTracking{T}"/>: the per-request bookkeeping of a scoped service (what
/// <c>ArmyService</c> keeps about ended settlements) is dropped when <see cref="ConcurrentWriteExecutor"/> re-runs the request on
/// the same service instance, so the retry never acts on what the failed attempt saw.
/// </summary>
public sealed class TrackingBookkeepingTests
{
    [Fact]
    public async Task A_retry_starts_with_the_bookkeeping_of_the_failed_attempt_dropped()
    {
        using var worldDb = new WorldDbContext(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql("Host=unused").Options);
        using var accountDb = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql("Host=unused").Options);
        var executor = new ConcurrentWriteExecutor(worldDb, accountDb, NullLogger<ConcurrentWriteExecutor>.Instance);
        var ended = worldDb.ClearedWithTracking(new List<Guid>(), l => l.Clear());

        var seenAtStart = new List<int>();
        var attempt = 0;
        await executor.ExecuteAsync(
            _ =>
            {
                seenAtStart.Add(ended.Count);
                ended.Add(Guid.NewGuid());
                if (++attempt == 1)
                {
                    throw new DbUpdateConcurrencyException("lost the race");
                }

                return Task.FromResult(0);
            },
            TestContext.Current.CancellationToken);

        Assert.Equal([0, 0], seenAtStart);
        Assert.Single(ended);
    }
}
