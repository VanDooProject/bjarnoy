using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Services;

/// <summary>
/// <see cref="IslandClaims"/> against PostgreSQL: two players on one island keep the claim they made first across recomputes
/// (<c>docs/design/combat.md</c> section 1), the coverage rows survive in the database, and a second write of the same island
/// from the same stored state is refused (<c>docs/tech/realm-claims.md</c>, "Storage").
/// </summary>
public sealed class IslandClaimsTests : IDisposable
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    // The older settlement (smaller id) is B's; A claims first anyway.
    private static readonly Guid IdB = Guid.Parse("00000000-0000-0000-0000-0000000000b1");
    private static readonly Guid IdA = Guid.Parse("00000000-0000-0000-0000-0000000000a2");
    private static readonly HexCoord Contested = new(-1, 0);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public IslandClaimsTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
    }

    public void Dispose() => _postgres.DropDatabase(_connectionString);

    private WorldDbContext NewContext() =>
        new(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);

    private static string KeyOf(string ownerId) => PlayerRealms.PlayerKey(SystemUserIds.Abandoned, ownerId);

    private static SettlementEntity Settlement(Guid id, Guid worldId, Guid islandId, string ownerId, int centreQ, params PlacedBuildingEntity[] more) => new()
    {
        Id = id,
        WorldId = worldId,
        IslandId = islandId,
        UserId = SystemUserIds.Abandoned,
        Name = ownerId,
        OwnerName = ownerId,
        OwnerId = ownerId,
        CentreQ = centreQ,
        CentreR = 0,
        FoundedAt = T0,
        Buildings = [new PlacedBuildingEntity { Q = centreQ, R = 0, Type = BuildingType.Longhouse, Level = 2 }, .. more],
    };

    /// <summary>A (id younger) has a level-1 tower at (-2, 0) reaching the contested hex; B (older) has only its longhouse.</summary>
    private async Task<(Guid World, Guid Island)> SeedAsync()
    {
        await using var db = NewContext();
        var worldId = Guid.CreateVersion7();
        var islandId = Guid.CreateVersion7();
        db.Worlds.Add(new WorldEntity { Id = worldId, Name = "Claims", Radius = 12 });
        db.Islands.Add(new IslandEntity { Id = islandId, WorldId = worldId, Name = "Shared Isle" });
        db.Settlements.Add(Settlement(IdA, worldId, islandId, "owner-a", -5,
            new PlacedBuildingEntity { Q = -2, R = 0, Type = BuildingType.Tower, Level = 1 }));
        db.Settlements.Add(Settlement(IdB, worldId, islandId, "owner-b", 5));
        await db.SaveChangesAsync(Ct);
        return (worldId, islandId);
    }

    private async Task GiveBATowerAsync(Guid worldId)
    {
        await using var db = NewContext();
        var b = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdB && s.WorldId == worldId, Ct);
        b.Buildings.Add(new PlacedBuildingEntity { Q = 2, R = 0, Type = BuildingType.Tower, Level = 5 });
        await db.SaveChangesAsync(Ct);
    }

    private async Task RecomputeAsync(Guid worldId, Guid islandId, DateTimeOffset now)
    {
        await using var db = NewContext();
        await IslandClaims.RecomputeAsync(db, worldId, islandId, now, GiantIndex.Empty, cancellationToken: Ct);
        await db.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task The_realm_that_claimed_a_hex_first_keeps_it_when_an_older_settlement_reaches_it_later()
    {
        var (worldId, islandId) = await SeedAsync();
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var b = new RealmKey(KeyOf("owner-b"), islandId);

        await RecomputeAsync(worldId, islandId, T0);
        await GiveBATowerAsync(worldId);
        await RecomputeAsync(worldId, islandId, T0.AddMinutes(10));

        // A second context stands in for the next request: everything it knows comes from the stored rows.
        await using var db = NewContext();
        var claims = await IslandClaims.ResolveAsync(db, worldId, islandId, T0.AddMinutes(20), GiantIndex.Empty, cancellationToken: Ct);
        Assert.True(claims.Holds(a, Contested), "A claimed the hex first and keeps it although B's settlement is older");
        Assert.False(claims.Holds(b, Contested));
        Assert.True(claims.Holds(b, new HexCoord(0, 0)), "ground only B covers is B's");

        var rows = await db.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct);
        Assert.Equal(T0, rows.Single(r => r.PlayerKey == a.Player && r.Q == Contested.Q && r.R == Contested.R).Since);
        Assert.Equal(
            T0.AddMinutes(10),
            rows.Single(r => r.PlayerKey == b.Player && r.Q == Contested.Q && r.R == Contested.R).Since);
        Assert.Single(await db.IslandClaimStates.AsNoTracking().Where(s => s.WorldId == worldId).ToListAsync(Ct));
    }

    [Fact]
    public async Task A_recompute_that_changes_nothing_writes_nothing()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);

        await using var db = NewContext();
        var before = (await db.IslandClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;
        await IslandClaims.RecomputeAsync(db, worldId, islandId, T0.AddHours(1), GiantIndex.Empty, cancellationToken: Ct);
        Assert.Equal(0, await db.SaveChangesAsync(Ct));

        await using var after = NewContext();
        Assert.Equal(before, (await after.IslandClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version);
    }

    [Fact]
    public async Task A_second_write_of_the_same_island_version_is_refused()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);

        await using var first = NewContext();
        await using var second = NewContext();
        var firstSnapshot = await IslandClaims.LoadAsync(first, worldId, islandId, tracked: true, cancellationToken: Ct);
        var secondSnapshot = await IslandClaims.LoadAsync(second, worldId, islandId, tracked: true, cancellationToken: Ct);

        var kept = firstSnapshot.Coverage.Where(c => c.Realm == a).ToList();
        Assert.True(firstSnapshot.Write([.. kept, new ClaimCoverage(a, new HexCoord(-7, 0), T0.AddMinutes(1))]));
        Assert.True(secondSnapshot.Write([.. kept, new ClaimCoverage(a, new HexCoord(-8, 0), T0.AddMinutes(2))]));

        await first.SaveChangesAsync(Ct);
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => second.SaveChangesAsync(Ct));
    }

    [Fact]
    public async Task Two_snapshots_of_one_island_in_one_context_write_the_same_rows_once()
    {
        // An arrival settles attacker and defender in one context: both sessions load and write the island.
        var (worldId, islandId) = await SeedAsync();
        await using var db = NewContext();
        var first = await IslandClaims.LoadAsync(db, worldId, islandId, tracked: true, cancellationToken: Ct);
        var second = await IslandClaims.LoadAsync(db, worldId, islandId, tracked: true, cancellationToken: Ct);
        var claims = RealmClaims.Resolve(first.Realms, first.Coverage, T0, GiantIndex.Empty);

        Assert.True(first.Write(claims.Coverage));
        Assert.False(second.Write(claims.Coverage), "the rows the first write added are already there");
        await db.SaveChangesAsync(Ct);

        await using var check = NewContext();
        Assert.Equal(claims.Coverage.Count, await check.RealmClaimCoverage.CountAsync(r => r.WorldId == worldId, Ct));
    }
}
