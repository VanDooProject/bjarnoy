using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Services;

/// <summary>Renown is one row per (world, player) on the world side, written by the world context alone.</summary>
public sealed class RenownServiceTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2026, 3, 1, 10, 0, 0, TimeSpan.Zero);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public RenownServiceTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
    }

    public void Dispose()
    {
        _postgres.DropDatabase(_connectionString);
        GC.SuppressFinalize(this);
    }

    private WorldDbContext NewContext() =>
        new(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);

    private async Task<Guid> SeedWorldAsync()
    {
        await using var db = NewContext();
        var worldId = Guid.CreateVersion7();
        db.Worlds.Add(new WorldEntity { Id = worldId, Name = "w" + worldId.ToString("N"), Radius = 6 });
        await db.SaveChangesAsync(Ct);
        return worldId;
    }

    private static RenownService Service(WorldDbContext db) => new(db, TimeProvider.System);

    [Fact]
    public async Task The_first_accrual_creates_the_row_with_a_zero_total_settled_now()
    {
        var world = await SeedWorldAsync();
        var player = SystemUserIds.Abandoned;

        await using (var db = NewContext())
        {
            Assert.Equal(0, await Service(db).AccrueAsync(player, world, Now, Ct));
        }

        await using var check = NewContext();
        var row = await check.PlayerRenown.SingleAsync(r => r.WorldId == world && r.UserId == player, Ct);
        Assert.Equal(0, row.Total);
        Assert.Equal(Now, row.SettledAt);
    }

    [Fact]
    public async Task Renown_of_one_world_does_not_show_in_another()
    {
        var a = await SeedWorldAsync();
        var b = await SeedWorldAsync();
        var player = SystemUserIds.Abandoned;

        await using (var db = NewContext())
        {
            db.PlayerRenown.Add(new PlayerRenownEntity { WorldId = a, UserId = player, Total = 500, SettledAt = Now });
            await db.SaveChangesAsync(Ct);
        }

        await using var read = NewContext();
        var service = Service(read);
        Assert.Equal(500, await service.GetAsync(player, a, Ct));
        Assert.Equal(0, await service.GetAsync(player, b, Ct));
        Assert.Equal(500, await service.AccrueAsync(player, a, Now, Ct));
        Assert.Equal(0, await service.AccrueAsync(player, b, Now, Ct));
    }

    [Fact]
    public async Task An_accrual_that_changes_nothing_writes_nothing()
    {
        var world = await SeedWorldAsync();
        var player = SystemUserIds.Abandoned;

        await using (var db = NewContext())
        {
            db.PlayerRenown.Add(new PlayerRenownEntity { WorldId = world, UserId = player, Total = 10, SettledAt = Now });
            await db.SaveChangesAsync(Ct);
        }

        await using var before = NewContext();
        var versionBefore = (await before.PlayerRenown.AsNoTracking().SingleAsync(Ct)).Version;

        // Same instant, no buildings, no feasts: nothing to settle, so the row (and its concurrency token) stays untouched.
        await using (var db = NewContext())
        {
            Assert.Equal(10, await Service(db).AccrueAsync(player, world, Now, Ct));
            Assert.False(db.ChangeTracker.HasChanges());
        }

        await using var after = NewContext();
        Assert.Equal(versionBefore, (await after.PlayerRenown.AsNoTracking().SingleAsync(Ct)).Version);
    }
}
