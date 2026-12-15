using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Services;

/// <summary>
/// <see cref="WorldClaims"/> against PostgreSQL: two players on one island keep the claim they made first across recomputes
/// (<c>docs/design/combat.md</c> section 1), the coverage rows survive in the database, and a second write of the same world
/// from the same stored state is refused (<c>docs/tech/realm-claims.md</c>, "Storage").
/// </summary>
public sealed class WorldClaimsTests : IDisposable
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    // The older settlement (smaller id) is B's; A claims first anyway.
    private static readonly Guid IdB = Guid.Parse("00000000-0000-0000-0000-0000000000b1");
    private static readonly Guid IdA = Guid.Parse("00000000-0000-0000-0000-0000000000a2");
    private static readonly Guid IdNew = Guid.Parse("00000000-0000-0000-0000-0000000000f9");
    private static readonly HexCoord Contested = new(-1, 0);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public WorldClaimsTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
    }

    public void Dispose() => _postgres.DropDatabase(_connectionString);

    private WorldDbContext NewContext(IEventBus? bus = null)
    {
        var options = new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString);
        if (bus is not null)
        {
            options.AddInterceptors(new PushOutboxInterceptor(bus));
        }

        return new WorldDbContext(options.Options);
    }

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
        db.Worlds.Add(new WorldEntity { Id = worldId, Name = "Claims", Radius = 12 }.WithTerrain());
        db.Islands.Add(new IslandEntity { Id = islandId, WorldId = worldId, Name = "Shared Isle" }.WithLand());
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
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await state.RecomputeAsync(now, GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        state.Write();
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
        var claims = await WorldClaims.ResolveAsync(db, worldId, islandId, T0.AddMinutes(20), GiantIndex.Empty, ClaimGround.Everywhere, cancellationToken: Ct);
        Assert.True(claims.Holds(a, Contested), "A claimed the hex first and keeps it although B's settlement is older");
        Assert.False(claims.Holds(b, Contested));
        Assert.True(claims.Holds(b, new HexCoord(0, 0)), "ground only B covers is B's");

        var rows = await db.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct);
        Assert.Equal(T0, rows.Single(r => r.PlayerKey == a.Player && r.Q == Contested.Q && r.R == Contested.R).Since);
        Assert.Equal(
            T0.AddMinutes(10),
            rows.Single(r => r.PlayerKey == b.Player && r.Q == Contested.Q && r.R == Contested.R).Since);
        Assert.Single(await db.WorldClaimStates.AsNoTracking().Where(s => s.WorldId == worldId).ToListAsync(Ct));
    }

    [Fact]
    public async Task Realms_loaded_from_storage_carry_only_the_buildings_the_claims_read()
    {
        await using var seed = NewContext();
        var worldId = Guid.CreateVersion7();
        var islandId = Guid.CreateVersion7();
        seed.Worlds.Add(new WorldEntity { Id = worldId, Name = "Claims", Radius = 12 }.WithTerrain());
        seed.Islands.Add(new IslandEntity { Id = islandId, WorldId = worldId, Name = "Shared Isle" }.WithLand());
        seed.Settlements.Add(Settlement(IdA, worldId, islandId, "owner-a", -5,
            new PlacedBuildingEntity { Q = -2, R = 0, Type = BuildingType.Tower, Level = 1 },
            new PlacedBuildingEntity { Q = -4, R = 0, Type = BuildingType.Farm, Level = 3 },
            new PlacedBuildingEntity { Q = -6, R = 0, Type = BuildingType.Sawmill, Level = 2 }));
        await seed.SaveChangesAsync(Ct);

        await using var db = NewContext();
        var stored = await WorldClaimsStore.LoadRealmsAsync(db, worldId, islandId, cancellationToken: Ct);

        var buildings = Assert.Single(Assert.Single(stored.Realms).Settlements).Buildings;
        Assert.Equal([BuildingType.Longhouse, BuildingType.Tower], buildings.Select(b => b.Type).Order());

        // The readers' resolve loads the same way, and the tower still connects.
        var resolved = await PlayerRealms.ResolveWorldAsync(db, worldId, T0, GiantIndex.Empty, Ct, new ResolvedClaimsCache());
        Assert.True(resolved.Realms[IdA].IsTowerConnected(IdA, new HexCoord(-2, 0)));
    }

    /// <summary>Moves B's settlement to a second island of the same world (land around the origin on both: their discs overlap).</summary>
    private async Task<Guid> MoveBToSecondIslandAsync(Guid worldId)
    {
        var otherIsland = Guid.CreateVersion7();
        await using var setup = NewContext();
        setup.Islands.Add(new IslandEntity { Id = otherIsland, WorldId = worldId, Name = "Far Isle", Index = 1 }.WithLand());
        var b = await setup.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdB, Ct);
        b.IslandId = otherIsland;
        await setup.SaveChangesAsync(Ct);
        return otherIsland;
    }

    [Fact]
    public async Task Realms_of_two_islands_never_compete_even_where_their_discs_overlap()
    {
        var (worldId, islandId) = await SeedAsync();
        var otherIsland = await MoveBToSecondIslandAsync(worldId);
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var bKey = new RealmKey(KeyOf("owner-b"), otherIsland);

        await RecomputeAsync(worldId, islandId, T0);
        await RecomputeAsync(worldId, otherIsland, T0);
        await GiveBATowerAsync(worldId);
        await RecomputeAsync(worldId, otherIsland, T0.AddMinutes(10));

        await using var db = NewContext();
        var onA = await WorldClaims.ResolveAsync(db, worldId, islandId, T0.AddMinutes(20), GiantIndex.Empty, ClaimGround.Everywhere, cancellationToken: Ct);
        var onB = await WorldClaims.ResolveAsync(db, worldId, otherIsland, T0.AddMinutes(20), GiantIndex.Empty, ClaimGround.Everywhere, cancellationToken: Ct);
        Assert.True(onA.Holds(a, Contested));
        Assert.True(onB.Holds(bKey, Contested), "B's tower reaches the hex on its own island, A's realm is on another island");
        Assert.Equal(2, (await db.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId && r.Q == Contested.Q && r.R == Contested.R).ToListAsync(Ct)).Count);
    }

    [Fact]
    public async Task Loading_an_island_returns_only_that_islands_realms_and_rows()
    {
        var (worldId, islandId) = await SeedAsync();
        var otherIsland = await MoveBToSecondIslandAsync(worldId);
        await RecomputeAsync(worldId, islandId, T0);
        await RecomputeAsync(worldId, otherIsland, T0);

        await using var db = NewContext();
        var first = await WorldClaimsStore.LoadRealmsAsync(db, worldId, islandId, cancellationToken: Ct);
        var second = await WorldClaimsStore.LoadRealmsAsync(db, worldId, otherIsland, cancellationToken: Ct);

        Assert.Equal(islandId, Assert.Single(first.Realms).Key.IslandId);
        Assert.Equal([IdA], first.OwnerOf.Keys);
        Assert.Equal(otherIsland, Assert.Single(second.Realms).Key.IslandId);
        Assert.Equal([IdB], second.OwnerOf.Keys);

        var rowsFirst = await WorldClaimsStore.LoadCoverageAsync(db, worldId, islandId, Ct);
        var rowsSecond = await WorldClaimsStore.LoadCoverageAsync(db, worldId, otherIsland, Ct);
        Assert.NotEmpty(rowsFirst);
        Assert.NotEmpty(rowsSecond);
        Assert.All(rowsFirst, r => Assert.Equal(islandId, r.Realm.IslandId));
        Assert.All(rowsSecond, r => Assert.Equal(otherIsland, r.Realm.IslandId));
    }

    [Fact]
    public async Task Writing_one_island_leaves_the_rows_of_another_island_untouched()
    {
        var (worldId, islandId) = await SeedAsync();
        var otherIsland = await MoveBToSecondIslandAsync(worldId);
        await RecomputeAsync(worldId, islandId, T0);
        await RecomputeAsync(worldId, otherIsland, T0);

        async Task<List<(string Player, int Q, int R, DateTimeOffset Since, bool Held)>> RowsOfAsync(Guid island)
        {
            await using var read = NewContext();
            return (await read.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId && r.IslandId == island).ToListAsync(Ct))
                .Select(r => (r.PlayerKey, r.Q, r.R, r.Since, r.Held)).Order().ToList();
        }

        var bBefore = await RowsOfAsync(otherIsland);
        var aBefore = await RowsOfAsync(islandId);

        // A's island gets a tower and is recomputed later: its rows change, B's island is not read or written.
        await using (var change = NewContext())
        {
            var a = await change.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdA, Ct);
            a.Buildings.Add(new PlacedBuildingEntity { Q = -3, R = 0, Type = BuildingType.Tower, Level = 5 });
            await change.SaveChangesAsync(Ct);
        }

        await RecomputeAsync(worldId, islandId, T0.AddMinutes(30));

        Assert.Equal(bBefore, await RowsOfAsync(otherIsland));
        Assert.NotEqual(aBefore, await RowsOfAsync(islandId));
        await using var check = NewContext();
        Assert.Equal(new[] { islandId, otherIsland }.Order(), (await check.WorldClaimStates.AsNoTracking().Where(s => s.WorldId == worldId).Select(s => s.IslandId).ToListAsync(Ct)).Order());
    }

    [Fact]
    public async Task Recomputing_the_world_resolves_every_island_with_settlements_or_rows_and_bumps_each_islands_version()
    {
        var (worldId, islandId) = await SeedAsync();
        var otherIsland = await MoveBToSecondIslandAsync(worldId);

        await using (var db = NewContext())
        {
            Assert.True(await new WorldClaims(db).RecomputeWorldAsync(worldId, T0, Ct));
            await db.SaveChangesAsync(Ct);
        }

        await using var read = NewContext();
        var islands = await read.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).Select(r => r.IslandId).Distinct().ToListAsync(Ct);
        Assert.Equal(new[] { islandId, otherIsland }.Order(), islands.Order());
        Assert.Equal(
            new[] { islandId, otherIsland }.Order(),
            (await read.WorldClaimStates.AsNoTracking().Where(s => s.WorldId == worldId).Select(s => s.IslandId).ToListAsync(Ct)).Order());
    }

    [Fact]
    public async Task A_recompute_that_changes_nothing_writes_nothing()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);

        await using var db = NewContext();
        var before = (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await state.RecomputeAsync(T0.AddHours(1), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        Assert.False(state.Write());
        Assert.Equal(0, await db.SaveChangesAsync(Ct));

        await using var after = NewContext();
        Assert.Equal(before, (await after.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version);
    }

    [Fact]
    public async Task A_second_write_of_the_same_world_version_is_refused()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        await GiveBATowerAsync(worldId);

        await using var first = NewContext();
        await using var second = NewContext();
        var firstState = await new WorldClaims(first).StateAsync(worldId, islandId, Ct);
        var secondState = await new WorldClaims(second).StateAsync(worldId, islandId, Ct);

        await firstState.RecomputeAsync(T0.AddMinutes(1), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        await secondState.RecomputeAsync(T0.AddMinutes(2), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        Assert.True(firstState.Write());
        Assert.True(secondState.Write());

        await first.SaveChangesAsync(Ct);
        await Assert.ThrowsAnyAsync<DbUpdateException>(() => second.SaveChangesAsync(Ct));
    }

    [Fact]
    public async Task Two_writes_of_one_state_in_one_request_leave_the_same_rows_and_one_version()
    {
        var (worldId, islandId) = await SeedAsync();
        await using var db = NewContext();
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        var claims = await state.RecomputeAsync(T0, GiantIndex.Empty, ClaimGround.Everywhere, Ct);

        Assert.True(state.Write());
        Assert.False(state.Write(), "the rows the first write added are already there");
        await db.SaveChangesAsync(Ct);

        await using var check = NewContext();
        Assert.Equal(claims.Coverage.Count, await check.RealmClaimCoverage.CountAsync(r => r.WorldId == worldId, Ct));
        Assert.Single(await check.WorldClaimStates.AsNoTracking().Where(s => s.WorldId == worldId).ToListAsync(Ct));
    }

    private static Settlement DomainSettlement(Guid id, int centreQ, IReadOnlyList<PlacedBuilding> extra, IReadOnlyList<BuildOrder>? queue = null) => new()
    {
        Id = id,
        Name = "s",
        Centre = new HexCoord(centreQ, 0),
        Buildings = [new PlacedBuilding(new HexCoord(centreQ, 0), BuildingType.Longhouse, 2), .. extra],
        Queue = queue ?? [],
        Resources = ResourcePool.Create(ResourceAmounts.Zero, ResourceAmounts.Zero, ResourceAmounts.Zero, T0),
    };

    private static BuildOrder TowerOrder(HexCoord at, int minutes, int level = 3) => new()
    {
        Id = Guid.CreateVersion7(),
        Type = BuildingType.Tower,
        TargetLevel = level,
        Coord = at,
        QueuedAt = T0,
        BaseDuration = TimeSpan.FromMinutes(minutes),
        StartedAt = T0,
        CompletesAt = T0.AddMinutes(minutes),
    };

    /// <summary>Settles one realm of the world as a group of the request: its own store against the state's other realms and coverage.</summary>
    private static async Task<LinkedStore> SettleGroupAsync(
        WorldClaimsState state, RealmKey key, Settlement member, string ownerId, DateTimeOffset to)
    {
        var others = await state.OtherRealmsAsync([member.Id], Ct);
        var store = LinkedStore.Create(
            [new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty, new RealmClaimContext(key, others, state.Coverage, ClaimGround.Everywhere));
        store.SettleTo(to);
        state.Settled(store, [(member.Id, ownerId)]);
        return store;
    }

    [Fact]
    public async Task A_group_settled_without_a_claim_change_writes_nothing_and_pushes_nothing()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        Guid version;
        await using (var before = NewContext())
        {
            version = (await before.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;
        }

        // A's stored realm settles an hour on (an order or a read): no longhouse or tower changed, so the stored rows are its claims.
        var bus = new RecordingEventBus();
        await using var db = NewContext(bus);
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        var store = await SettleGroupAsync(
            state, new RealmKey(KeyOf("owner-a"), islandId), DomainSettlement(IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1)]),
            "owner-a", T0.AddHours(1));

        Assert.Same(store.InitialClaims, store.Claims);
        Assert.False(state.Write());
        Assert.False(db.ChangeTracker.HasChanges());
        await db.SaveChangesAsync(Ct);

        Assert.Equal(version, (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version);
        Assert.Empty(bus.BroadcastsIn(worldId));
    }

    [Fact]
    public async Task Two_groups_settled_in_one_request_do_not_overwrite_each_others_coverage()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var b = new RealmKey(KeyOf("owner-b"), islandId);

        // One request settles A (its first-claim rows must survive) and then B (its new tower reaches free ground): B's group
        // must start from the coverage A's group ended on, and the rows are written once.
        await using var db = NewContext();
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await SettleGroupAsync(
            state, a, DomainSettlement(IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1)]),
            "owner-a", T0.AddMinutes(10));
        var storeB = await SettleGroupAsync(
            state, b, DomainSettlement(IdB, 5, [new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 0)], [TowerOrder(new HexCoord(2, 0), 6)]),
            "owner-b", T0.AddMinutes(10));

        Assert.True(state.Write());
        Assert.False(state.Write());
        await db.SaveChangesAsync(Ct);

        await using var check = NewContext();
        var rows = await check.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct);
        Assert.Contains(rows, r => r.PlayerKey == a.Player && r.Q == Contested.Q && r.R == 0 && r.Since == T0);
        Assert.Contains(rows, r => r.PlayerKey == b.Player && r.Q == 0 && r.R == 0 && r.Since == T0.AddMinutes(6));
        Assert.Equal(storeB.Coverage.Count, rows.Count);
        Assert.Single(await check.WorldClaimStates.AsNoTracking().Where(s => s.WorldId == worldId).ToListAsync(Ct));
    }

    [Fact]
    public async Task Groups_that_write_back_in_the_reverse_order_of_their_load_keep_each_others_settle_step_rows()
    {
        // Trade accept: the groups load acceptor (A), then poster (B, who sees A's settle), and write back poster, then acceptor.
        // A's store never saw B's tower complete; its write-back must not take B's rows away again.
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var b = new RealmKey(KeyOf("owner-b"), islandId);

        await using var db = NewContext();
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        var settlementA = DomainSettlement(
            IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1), new PlacedBuilding(new HexCoord(-3, 0), BuildingType.Tower, 0)],
            [TowerOrder(new HexCoord(-3, 0), 4)]);
        var settlementB = DomainSettlement(
            IdB, 5, [new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 0)], [TowerOrder(new HexCoord(2, 0), 6)]);
        var storeA = await SettleGroupAsync(state, a, settlementA, "owner-a", T0.AddMinutes(10));
        var storeB = await SettleGroupAsync(state, b, settlementB, "owner-b", T0.AddMinutes(10));

        state.Settled(storeB, [(IdB, "owner-b")]);
        state.Write();
        state.Settled(storeA, [(IdA, "owner-a")]);
        state.Write();
        await db.SaveChangesAsync(Ct);

        await using var check = NewContext();
        var rows = await check.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct);
        Assert.Contains(rows, r => r.PlayerKey == a.Player && r.Q == 0 && r.R == 0 && r.Since == T0.AddMinutes(4));
        Assert.Contains(rows, r => r.PlayerKey == b.Player && r.Q == 0 && r.R == 0 && r.Since == T0.AddMinutes(6));
        Assert.Contains(rows, r => r.PlayerKey == b.Player && r.Q == 1 && r.R == 0 && r.Since == T0.AddMinutes(6));
    }

    [Fact]
    public async Task A_realm_no_group_settled_follows_the_final_resolve_when_a_settled_realm_loses_a_tower()
    {
        // B's second tower on (-1, 0) lies on ground A's tower holds, so it is not connected and covers nothing yet. A's tower is cut
        // by a siege that does not end the settlement (the group write-back); only A's realm is settled, B's rows must still
        // follow the final resolve: the reconnected tower's disc gets rows and holds.
        var (worldId, islandId) = await SeedAsync();
        await GiveBATowerAsync(worldId);
        await using (var setup = NewContext())
        {
            var b = await setup.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdB, Ct);
            b.Buildings.Add(new PlacedBuildingEntity { Q = -1, R = 0, Type = BuildingType.Tower, Level = 3 });
            await setup.SaveChangesAsync(Ct);
        }

        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var keyB = new RealmKey(KeyOf("owner-b"), islandId);
        await using var beforeDb = NewContext();
        var rowsBefore = await beforeDb.RealmClaimCoverage.AsNoTracking()
            .Where(r => r.WorldId == worldId && r.PlayerKey == keyB.Player).ToListAsync(Ct);

        var cutAt = T0.AddMinutes(15);
        await using var db = NewContext();
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await SettleGroupAsync(state, a, DomainSettlement(IdA, -5, []), "owner-a", cutAt);
        Assert.True(state.Write());
        await db.SaveChangesAsync(Ct);

        await using var check = NewContext();
        var after = await check.RealmClaimCoverage.AsNoTracking()
            .Where(r => r.WorldId == worldId && r.PlayerKey == keyB.Player).ToListAsync(Ct);
        var added = after.Where(r => !rowsBefore.Any(o => o.Q == r.Q && o.R == r.R)).ToList();
        Assert.NotEmpty(added);
        Assert.All(added, r => Assert.Equal(cutAt, r.Since));
        Assert.Contains(added, r => r.Held);
    }

    [Fact]
    public async Task A_write_after_a_saved_write_with_nothing_new_changes_nothing_and_pushes_nothing_again()
    {
        // A's settlement ends, the holders of B's reconnected tower change: the first write bumps the version and pushes once; after it is saved, writing
        // the state again (another group's write-back, the next step of the same request) has nothing new to bump or push.
        var (worldId, islandId) = await SeedAsync();
        await GiveBATowerAsync(worldId);
        await using (var setup = NewContext())
        {
            var b = await setup.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdB, Ct);
            b.Buildings.Add(new PlacedBuildingEntity { Q = -1, R = 0, Type = BuildingType.Tower, Level = 3 });
            await setup.SaveChangesAsync(Ct);
        }

        await RecomputeAsync(worldId, islandId, T0);
        var bus = new RecordingEventBus();
        await using var db = NewContext(bus);
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        var store = await SettleGroupAsync(
            state, new RealmKey(KeyOf("owner-a"), islandId), DomainSettlement(IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1)]),
            "owner-a", T0.AddMinutes(15));
        state.Removed(IdA);
        state.Settled(store, []);

        Assert.True(state.Write());
        await db.SaveChangesAsync(Ct);
        var version = (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;
        var broadcasts = bus.BroadcastsIn(worldId).Count(k => k == PushKind.WorldSettlements);
        Assert.Equal(1, broadcasts);

        Assert.False(state.Write());
        await db.SaveChangesAsync(Ct);

        Assert.Equal(version, (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version);
        Assert.Equal(1, bus.BroadcastsIn(worldId).Count(k => k == PushKind.WorldSettlements));
    }

    [Fact]
    public async Task A_write_after_a_saved_founding_does_not_bump_the_version_again()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);

        await using var db = NewContext();
        var claims = new WorldClaims(db);
        var founded = new RealmSettlement(IdNew, new HexCoord(-4, 0), [new PlacedBuilding(new HexCoord(-4, 0), BuildingType.Longhouse, 1)]);
        await claims.FoundAsync(worldId, IdNew, "owner-a", a, founded, T0.AddMinutes(5), Ct);
        db.Settlements.Add(Settlement(IdNew, worldId, islandId, "owner-a", -4));
        await db.SaveChangesAsync(Ct);
        var version = (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;

        Assert.False((await claims.StateAsync(worldId, islandId, Ct)).Write());
        await db.SaveChangesAsync(Ct);
        Assert.Equal(version, (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version);
    }

    [Fact]
    public async Task A_settlement_founded_inside_the_realms_own_claim_is_seen_by_readers_at_once()
    {
        // The new settlement's disc lies inside ground its realm covers and holds already: no row and no holder changes.
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var cache = new ResolvedClaimsCache();
        await using (var warm = NewContext())
        {
            var first = await PlayerRealms.ResolveWorldAsync(warm, worldId, T0, cache: cache, cancellationToken: Ct);
            Assert.DoesNotContain(IdNew, first.Realms.Keys);
        }

        await using (var db = NewContext())
        {
            var founded = new RealmSettlement(IdNew, new HexCoord(-4, 0), [new PlacedBuilding(new HexCoord(-4, 0), BuildingType.Longhouse, 1)]);
            var existing = (await WorldClaimsStore.LoadRealmsAsync(db, worldId, islandId, cancellationToken: Ct)).Realms.Single(r => r.Key == a);
            Assert.DoesNotContain(existing.Settlements, s => s.Id == IdNew);
            await new WorldClaims(db).FoundAsync(worldId, IdNew, "owner-a", a, founded, T0.AddMinutes(5), Ct);
            db.Settlements.Add(Settlement(IdNew, worldId, islandId, "owner-a", -4));
            await db.SaveChangesAsync(Ct);
        }

        await using var read = NewContext();
        var after = await PlayerRealms.ResolveWorldAsync(read, worldId, T0.AddMinutes(6), cache: cache, cancellationToken: Ct);
        Assert.Contains(IdNew, after.Realms.Keys);
        Assert.True(after.Realms[IdNew].Holds(new HexCoord(-4, 0)));
    }

    [Fact]
    public async Task A_tower_level_change_inside_the_realms_own_coverage_updates_the_resolved_disc_radius()
    {
        var (worldId, islandId) = await SeedAsync();
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var tower = new HexCoord(-4, 0);
        await using (var setup = NewContext())
        {
            var settlement = await setup.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdA, Ct);
            settlement.Buildings.Add(new PlacedBuildingEntity { Q = tower.Q, R = tower.R, Type = BuildingType.Tower, Level = 1 });
            await setup.SaveChangesAsync(Ct);
        }

        await RecomputeAsync(worldId, islandId, T0);
        var cache = new ResolvedClaimsCache();
        await using (var warm = NewContext())
        {
            var first = await PlayerRealms.ResolveWorldAsync(warm, worldId, T0, cache: cache, cancellationToken: Ct);
            Assert.Contains(first.Realms[IdA].DiscsOf(IdA), d => d.Centre == tower && d.Radius == 1);
        }

        // The tower grows to level 2: its disc stays inside the longhouse's, so no coverage row and no holder changes.
        await using (var db = NewContext())
        {
            var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
            var settlement = DomainSettlement(
                IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1), new PlacedBuilding(tower, BuildingType.Tower, 1)],
                [TowerOrder(tower, 4, 2)]);
            var store = await SettleGroupAsync(state, a, settlement, "owner-a", T0.AddMinutes(10));
            Assert.Equal(2, store.Outcome(IdA).Settlement.Buildings.Single(b => b.Coord == tower).Level);
            state.Settled(store, [(IdA, "owner-a")]);
            var entity = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdA, Ct);
            entity.Buildings.Single(b => b.Q == tower.Q && b.R == tower.R).Level = 2;
            Assert.True(state.Write());
            await db.SaveChangesAsync(Ct);
        }

        await using var read = NewContext();
        var after = await PlayerRealms.ResolveWorldAsync(read, worldId, T0.AddMinutes(11), cache: cache, cancellationToken: Ct);
        Assert.Contains(after.Realms[IdA].DiscsOf(IdA), d => d.Centre == tower && d.Radius == 2);
    }

    [Fact]
    public async Task The_state_survives_a_save_that_deletes_rows_and_is_dropped_when_the_tracking_is_cleared()
    {
        var (worldId, islandId) = await SeedAsync();
        await using var db = NewContext();
        var claims = new WorldClaims(db);
        var state = await claims.StateAsync(worldId, islandId, Ct);

        // A deleted row leaves the tracker as Detached after the save: that is no reason to forget what this request settled.
        db.Settlements.Remove(await db.Settlements.SingleAsync(s => s.Id == IdB, Ct));
        await db.SaveChangesAsync(Ct);
        Assert.Same(state, await claims.StateAsync(worldId, islandId, Ct));

        // A retry or the next scheduler item clears the tracker through ClearTracking: the rows the state holds are gone with it.
        db.ClearTracking();
        Assert.NotSame(state, await claims.StateAsync(worldId, islandId, Ct));
    }

    [Fact]
    public async Task A_settlement_that_ends_pushes_the_owners_whose_held_hexes_change_the_ended_owner_included()
    {
        // A holds the contested hex first; B's tower reaches it later. A's settlement ends (its Longhouse is razed at T0+15 while the
        // request settles to T0+20): the delete is saved, then the claims are resolved at the instant it ended.
        var (worldId, islandId) = await SeedAsync();
        await GiveBATowerAsync(worldId);
        await RecomputeAsync(worldId, islandId, T0);
        var a = new RealmKey(KeyOf("owner-a"), islandId);
        var b = new RealmKey(KeyOf("owner-b"), islandId);
        var bus = new RecordingEventBus();
        var endedAt = T0.AddMinutes(15);

        await using var db = NewContext(bus);
        var claims = new WorldClaims(db);
        var state = await claims.StateAsync(worldId, islandId, Ct);
        var store = await SettleGroupAsync(
            state, a, DomainSettlement(IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1)]), "owner-a", T0.AddMinutes(20));

        state.Removed(IdA);
        state.Settled(store, []);
        state.Write();
        db.Settlements.Remove(await db.Settlements.SingleAsync(s => s.Id == IdA, Ct));
        await db.SaveChangesAsync(Ct);
        await claims.RecomputeWorldAsync(worldId, endedAt, Ct);
        await db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.WorldSettlements, bus.BroadcastsIn(worldId));
        Assert.Contains(PushKind.Settlement, bus.KindsFor(worldId, "owner-a"));
        Assert.Contains(PushKind.Settlement, bus.KindsFor(worldId, "owner-b"));

        await using var check = NewContext();
        var after = await WorldClaims.ResolveAsync(check, worldId, islandId, T0.AddMinutes(30), GiantIndex.Empty, ClaimGround.Everywhere, cancellationToken: Ct);
        Assert.True(after.Holds(b, Contested), "the ended realm's hex went to the realm that covers it");
        Assert.DoesNotContain(await check.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct), r => r.PlayerKey == a.Player);
    }

    [Fact]
    public async Task An_ended_settlement_pushes_from_the_claims_its_group_loaded_and_the_world_resolves_at_the_instant_it_ended()
    {
        // B's second tower on (-3, 0) lies on ground A holds, so it is not connected and covers nothing yet. A's settlement ends at T0+15;
        // B's tower connects then, and the rows of its disc start at that instant.
        var (worldId, islandId) = await SeedAsync();
        await GiveBATowerAsync(worldId);
        await using (var setup = NewContext())
        {
            var b = await setup.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == IdB, Ct);
            b.Buildings.Add(new PlacedBuildingEntity { Q = -3, R = 0, Type = BuildingType.Tower, Level = 2 });
            await setup.SaveChangesAsync(Ct);
        }

        await RecomputeAsync(worldId, islandId, T0);
        var keyB = new RealmKey(KeyOf("owner-b"), islandId);
        var farHex = new HexCoord(-5, 0);
        await using (var before = NewContext())
        {
            var rows = await before.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId && r.PlayerKey == keyB.Player).ToListAsync(Ct);
            Assert.DoesNotContain(rows, r => r.Q == farHex.Q && r.R == farHex.R);
        }

        var bus = new RecordingEventBus();
        var endedAt = T0.AddMinutes(15);
        await using var db = NewContext(bus);
        var claims = new WorldClaims(db);
        var state = await claims.StateAsync(worldId, islandId, Ct);
        var store = await SettleGroupAsync(
            state, new RealmKey(KeyOf("owner-a"), islandId), DomainSettlement(IdA, -5, [new PlacedBuilding(new HexCoord(-2, 0), BuildingType.Tower, 1)]),
            "owner-a", endedAt);
        state.Removed(IdA);
        state.Settled(store, []);
        state.Write();
        db.Settlements.Remove(await db.Settlements.SingleAsync(s => s.Id == IdA, Ct));
        await db.SaveChangesAsync(Ct);
        await claims.RecomputeWorldAsync(worldId, endedAt, Ct);
        await db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.WorldSettlements, bus.BroadcastsIn(worldId));
        Assert.Contains(PushKind.Settlement, bus.KindsFor(worldId, "owner-a"));
        Assert.Contains(PushKind.Settlement, bus.KindsFor(worldId, "owner-b"));

        await using var check = NewContext();
        var row = await check.RealmClaimCoverage.AsNoTracking()
            .SingleAsync(r => r.WorldId == worldId && r.PlayerKey == keyB.Player && r.Q == farHex.Q && r.R == farHex.R, Ct);
        Assert.Equal(endedAt, row.Since);
    }

    /// <summary>Runs <paramref name="action"/> once, right after the first query that reads <paramref name="table"/> has returned.</summary>
    private sealed class AfterReadInterceptor(string table, Func<Task> action) : Microsoft.EntityFrameworkCore.Diagnostics.DbCommandInterceptor
    {
        private bool _done;

        public override async ValueTask<System.Data.Common.DbDataReader> ReaderExecutedAsync(
            System.Data.Common.DbCommand command,
            Microsoft.EntityFrameworkCore.Diagnostics.CommandExecutedEventData eventData,
            System.Data.Common.DbDataReader result,
            CancellationToken cancellationToken = default)
        {
            if (!_done && command.CommandText.Contains(table, StringComparison.Ordinal))
            {
                _done = true;
                await action().ConfigureAwait(false);
            }

            return result;
        }
    }

    [Fact]
    public async Task A_write_between_reading_the_rows_and_the_version_of_a_state_makes_its_save_conflict()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        await GiveBATowerAsync(worldId);

        // Another request writes the world's claims while this one loads its state.
        var interceptor = new AfterReadInterceptor("realm_claim_coverage", async () =>
        {
            await using var other = NewContext();
            await other.WorldClaimStates.Where(s => s.WorldId == worldId && s.IslandId == islandId)
                .ExecuteUpdateAsync(set => set.SetProperty(s => s.Version, _ => Guid.NewGuid()), Ct);
        });
        var options = new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).AddInterceptors(interceptor);
        await using var db = new WorldDbContext(options.Options);

        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await state.RecomputeAsync(T0.AddMinutes(10), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        Assert.True(state.Write());
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => db.SaveChangesAsync(Ct));
    }

    [Fact]
    public async Task A_write_that_changes_a_holder_publishes_the_world_list_and_the_owners_whose_hexes_changed()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var bus = new RecordingEventBus();

        await using var db = NewContext(bus);
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await SettleGroupAsync(
            state, new RealmKey(KeyOf("owner-b"), islandId),
            DomainSettlement(IdB, 5, [new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 0)], [TowerOrder(new HexCoord(2, 0), 6)]),
            "owner-b", T0.AddMinutes(10));
        Assert.True(state.Write());
        await db.SaveChangesAsync(Ct);

        Assert.Contains(PushKind.WorldSettlements, bus.BroadcastsIn(worldId));
        Assert.Contains(PushKind.Settlement, bus.KindsFor(worldId, "owner-b"));
        Assert.DoesNotContain(PushKind.Settlement, bus.KindsFor(worldId, "owner-a"));
    }

    [Fact]
    public async Task A_write_that_changes_no_holder_publishes_nothing()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var bus = new RecordingEventBus();

        await using var db = NewContext(bus);
        var state = await new WorldClaims(db).StateAsync(worldId, islandId, Ct);
        await SettleGroupAsync(
            state, new RealmKey(KeyOf("owner-b"), islandId), DomainSettlement(IdB, 5, []), "owner-b", T0.AddMinutes(10));
        Assert.False(state.Write());
        await db.SaveChangesAsync(Ct);

        Assert.Empty(bus.Published);
    }

    [Fact]
    public async Task Readers_resolve_a_world_again_only_when_its_claim_version_changed()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var cache = new ResolvedClaimsCache();

        await using var db = NewContext();
        var first = await PlayerRealms.ResolveWorldAsync(db, worldId, T0, cache: cache, cancellationToken: Ct);
        Assert.Same(first, await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(1), cache: cache, cancellationToken: Ct));

        // Same version: the cached claims are served (the settlement table is not read again).
        await GiveBATowerAsync(worldId);
        Assert.Same(first, await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(2), cache: cache, cancellationToken: Ct));
        Assert.False(first.Realms[IdB].IsTowerConnected(IdB, new HexCoord(2, 0)));

        // A write of the world's claims gives it a new version: the next read resolves again.
        await RecomputeAsync(worldId, islandId, T0.AddMinutes(10));
        var after = await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(11), cache: cache, cancellationToken: Ct);
        Assert.NotSame(first, after);
        Assert.True(after.Realms[IdB].IsTowerConnected(IdB, new HexCoord(2, 0)));
        Assert.Equal(1, cache.Count);
    }

    private static readonly Guid IdC = Guid.Parse("00000000-0000-0000-0000-0000000000c3");
    private static readonly Guid IdD = Guid.Parse("00000000-0000-0000-0000-0000000000d4");

    /// <summary>The seeded world plus a second island with two players' settlements of its own.</summary>
    private async Task<(Guid World, Guid Island1, Guid Island2)> SeedTwoIslandsAsync()
    {
        var (worldId, island1) = await SeedAsync();
        var island2 = Guid.CreateVersion7();
        await using var db = NewContext();
        db.Islands.Add(new IslandEntity { Id = island2, WorldId = worldId, Name = "Second Isle", Index = 1 }.WithLandAround(new HexCoord(40, 0), 12, replace: true));
        db.Settlements.Add(Settlement(IdC, worldId, island2, "owner-c", 35,
            new PlacedBuildingEntity { Q = 38, R = 0, Type = BuildingType.Tower, Level = 1 }));
        db.Settlements.Add(Settlement(IdD, worldId, island2, "owner-d", 45));
        await db.SaveChangesAsync(Ct);
        return (worldId, island1, island2);
    }

    private async Task GiveTowerAsync(Guid settlementId)
    {
        await using var db = NewContext();
        var settlement = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == settlementId, Ct);
        settlement.Buildings.Add(new PlacedBuildingEntity { Q = settlement.CentreQ - 3, R = 0, Type = BuildingType.Tower, Level = 5 });
        await db.SaveChangesAsync(Ct);
    }

    private async Task<Guid> IslandVersionAsync(Guid worldId, Guid islandId)
    {
        await using var db = NewContext();
        return (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId && s.IslandId == islandId, Ct)).Version;
    }

    [Fact]
    public async Task An_island_whose_claims_were_never_written_is_cached_under_the_empty_version_and_its_first_write_invalidates_it()
    {
        var (worldId, islandId) = await SeedAsync();
        var cache = new ResolvedClaimsCache();

        await using var db = NewContext();
        var first = await PlayerRealms.ResolveWorldAsync(db, worldId, T0, cache: cache, cancellationToken: Ct);

        Assert.True(cache.TryGetIsland(worldId, islandId, Guid.Empty, out _));
        Assert.Equal(1, cache.IslandResolves);
        Assert.Same(first, await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(1), cache: cache, cancellationToken: Ct));
        Assert.Equal(1, cache.IslandResolves);

        await RecomputeAsync(worldId, islandId, T0);
        var version = await IslandVersionAsync(worldId, islandId);
        Assert.NotEqual(Guid.Empty, version);
        var after = await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(2), cache: cache, cancellationToken: Ct);

        Assert.Equal(2, cache.IslandResolves);
        Assert.NotSame(first, after);
        Assert.True(cache.TryGetIsland(worldId, islandId, version, out _));
    }

    [Fact]
    public async Task A_write_on_one_island_leaves_the_cached_claims_of_the_other_islands_valid()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);
        var cache = new ResolvedClaimsCache();

        await using var db = NewContext();
        await PlayerRealms.ResolveWorldAsync(db, worldId, T0, cache: cache, cancellationToken: Ct);
        Assert.Equal(2, cache.IslandResolves);
        var version2 = await IslandVersionAsync(worldId, island2);
        Assert.True(cache.TryGetIsland(worldId, island2, version2, out var island2Before));

        await GiveBATowerAsync(worldId);
        await RecomputeAsync(worldId, island1, T0.AddMinutes(10));
        var after = await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(11), cache: cache, cancellationToken: Ct);

        Assert.Equal(3, cache.IslandResolves);
        Assert.Equal(version2, await IslandVersionAsync(worldId, island2));
        Assert.True(cache.TryGetIsland(worldId, island2, version2, out var island2After));
        Assert.Same(island2Before, island2After);
        Assert.True(after.Realms[IdB].IsTowerConnected(IdB, new HexCoord(2, 0)));
        Assert.Equal(1, cache.Count);
    }

    [Fact]
    public async Task Resolving_one_island_returns_that_islands_claims_of_the_world_resolve_and_leaves_the_other_islands_unresolved()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);

        await using var db = NewContext();
        var world = await PlayerRealms.ResolveWorldAsync(db, worldId, T0, cache: new ResolvedClaimsCache(), cancellationToken: Ct);
        var cache = new ResolvedClaimsCache();
        var one = await PlayerRealms.ResolveIslandsAsync(db, worldId, [island1], T0, cache: cache, cancellationToken: Ct);

        Assert.Equal(1, cache.IslandResolves);
        Assert.False(cache.TryGetIsland(worldId, island2, await IslandVersionAsync(worldId, island2), out _));
        var onIsland = world.Realms.Keys.Where(id => one.Realms.ContainsKey(id)).ToList();
        Assert.NotEmpty(onIsland);
        Assert.Equal(onIsland.Order(), one.Realms.Keys.Order());
        Assert.True(one.Realms.Count < world.Realms.Count);
        var oneHolders = one.Holders.Holders().ToList();
        Assert.NotEmpty(oneHolders);
        foreach (var (hex, realm, settlementId) in oneHolders)
        {
            Assert.True(world.Holders.TryGetHolder(hex, out var holder, out var holderSettlement));
            Assert.Equal((realm, settlementId), (holder, holderSettlement));
        }

        // Asking for both islands is the world resolve, and the island already held is not resolved again.
        var both = await PlayerRealms.ResolveIslandsAsync(db, worldId, [island2, island1], T0, cache: cache, cancellationToken: Ct);
        Assert.Equal(2, cache.IslandResolves);
        Assert.Equal(world.Realms.Keys.Order(), both.Realms.Keys.Order());
        Assert.Equal(world.Holders.Holders().Count(), both.Holders.Holders().Count());
    }

    [Fact]
    public async Task The_camp_realm_of_some_islands_holds_only_their_ground_and_leaves_the_other_islands_unresolved()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);
        var version2 = await IslandVersionAsync(worldId, island2);

        await using var db = NewContext();
        var narrow = await new CampService(db).LoadRealmAsync(worldId, T0, Ct, [island1]);

        Assert.True(narrow.InsideRealm(new HexCoord(5, 0)));
        Assert.False(narrow.InsideRealm(new HexCoord(35, 0)));
        Assert.False(ResolvedClaimsCache.Shared.TryGetIsland(worldId, island2, version2, out _));

        var whole = await new CampService(db).LoadRealmAsync(worldId, T0, Ct);
        Assert.True(whole.InsideRealm(new HexCoord(35, 0)));
    }

    [Fact]
    public async Task The_ownerless_sweep_resolves_only_the_islands_its_buildings_stand_on()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);
        var version2 = await IslandVersionAsync(worldId, island2);
        await using (var seed = NewContext())
        {
            seed.PlacedBuildings.Add(new PlacedBuildingEntity
            {
                SettlementId = null, IslandId = island1, Q = 6, R = 0, Type = BuildingType.Lumberjack, Level = 1, OutsideRealmSince = T0,
            });
            await seed.SaveChangesAsync(Ct);
        }

        await using var db = NewContext();
        var takers = await OwnerlessBuildingSweep.RunAsync(db, worldId, GiantIndex.Empty, T0, 1.0, decay: false, Ct);

        Assert.NotEmpty(takers);
        Assert.All(takers, id => Assert.Contains(id, new[] { IdA, IdB }));
        Assert.False(ResolvedClaimsCache.Shared.TryGetIsland(worldId, island2, version2, out _));
    }

    [Fact]
    public async Task The_realm_of_a_stored_settlement_is_its_islands_cached_resolve_and_leaves_the_other_islands_unresolved()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);
        var version2 = await IslandVersionAsync(worldId, island2);

        await using var db = NewContext();
        var realm = await PlayerRealms.ForStoredSettlementAsync(db, IdB, T0, Ct);
        var world = await PlayerRealms.ResolveWorldAsync(db, worldId, T0, cache: new ResolvedClaimsCache(), cancellationToken: Ct);

        Assert.NotNull(realm);
        Assert.Equal(world.Realms[IdB].AllDiscs, realm.AllDiscs);
        Assert.Equal(world.Realms[IdB].HeldHexesOf(IdB).ToHashSet(), realm.HeldHexesOf(IdB).ToHashSet());
                Assert.False(ResolvedClaimsCache.Shared.TryGetIsland(worldId, island2, version2, out _));
        Assert.Null(await PlayerRealms.ForStoredSettlementAsync(db, Guid.NewGuid(), T0, Ct));
    }

    [Fact]
    public async Task The_merged_world_claims_equal_the_claims_resolved_island_by_island_from_the_stored_rows()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);
        await GiveBATowerAsync(worldId);
        await RecomputeAsync(worldId, island1, T0.AddMinutes(10));

        await using var db = NewContext();
        var merged = await PlayerRealms.ResolveWorldAsync(db, worldId, T0.AddMinutes(20), cache: new ResolvedClaimsCache(), cancellationToken: Ct);

        var giants = GiantIndex.Empty;
        var ground = await WorldClaimGround.ForWorldAsync(db, worldId, Ct);
        var direct = new List<(HexCoord, RealmKey, Guid)>();
        foreach (var island in new[] { island1, island2 })
        {
            var claims = await WorldClaims.ResolveAsync(db, worldId, island, T0.AddMinutes(20), giants, ground, cancellationToken: Ct);
            direct.AddRange(claims.Holders());
        }

        Assert.NotEmpty(direct);
        Assert.Equal(direct.Count, merged.Holders.Holders().Count());
        foreach (var (hex, realm, settlementId) in direct)
        {
            Assert.True(merged.Holders.TryGetHolder(hex, out var holder, out var holderSettlement));
            Assert.Equal((realm, settlementId), (holder, holderSettlement));
        }

        Assert.Equal([IdA, IdB, IdC, IdD], merged.Realms.Keys.Order());
        Assert.True(merged.Realms[IdB].IsTowerConnected(IdB, new HexCoord(2, 0)));
    }

    [Fact]
    public async Task Writes_on_different_islands_of_one_world_do_not_conflict_but_two_on_the_same_island_do()
    {
        var (worldId, island1, island2) = await SeedTwoIslandsAsync();
        await RecomputeAsync(worldId, island1, T0);
        await RecomputeAsync(worldId, island2, T0);
        await GiveTowerAsync(IdB);
        await GiveTowerAsync(IdD);

        await using var first = NewContext();
        await using var second = NewContext();
        var firstState = await new WorldClaims(first).StateAsync(worldId, island1, Ct);
        var secondState = await new WorldClaims(second).StateAsync(worldId, island2, Ct);
        await firstState.RecomputeAsync(T0.AddMinutes(10), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        await secondState.RecomputeAsync(T0.AddMinutes(10), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        Assert.True(firstState.Write());
        Assert.True(secondState.Write());
        await first.SaveChangesAsync(Ct);
        await second.SaveChangesAsync(Ct);

        await GiveTowerAsync(IdA);
        await using var third = NewContext();
        await using var fourth = NewContext();
        var thirdState = await new WorldClaims(third).StateAsync(worldId, island1, Ct);
        var fourthState = await new WorldClaims(fourth).StateAsync(worldId, island1, Ct);
        await thirdState.RecomputeAsync(T0.AddMinutes(20), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        await fourthState.RecomputeAsync(T0.AddMinutes(20), GiantIndex.Empty, ClaimGround.Everywhere, Ct);
        Assert.True(thirdState.Write());
        Assert.True(fourthState.Write());
        await third.SaveChangesAsync(Ct);
        await Assert.ThrowsAnyAsync<DbUpdateException>(() => fourth.SaveChangesAsync(Ct));
    }

    [Fact]
    public void The_cache_holds_a_bounded_number_of_worlds_and_drops_the_one_used_longest_ago()
    {
        var cache = new ResolvedClaimsCache(2);
        var claims = new PlayerRealms.ResolvedClaims(new Dictionary<Guid, ConnectedRealm>(), ClaimHolders.Empty);
        var (w1, w2, w3, island, version) = (Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7());

        cache.SetIsland(w1, island, version, claims);
        cache.SetIsland(w2, island, version, claims);
        Assert.True(cache.TryGetIsland(w1, island, version, out _));
        cache.SetIsland(w3, island, version, claims);

        Assert.Equal(2, cache.Count);
        Assert.True(cache.TryGetIsland(w1, island, version, out _));
        Assert.False(cache.TryGetIsland(w2, island, version, out _));
        Assert.False(cache.TryGetIsland(w1, island, Guid.CreateVersion7(), out _));
    }

    [Fact]
    public async Task A_settlement_that_ended_leaves_the_stored_rows_when_the_world_is_recomputed_and_readers_resolve_again()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        var b = new RealmKey(KeyOf("owner-b"), islandId);
        var cache = new ResolvedClaimsCache();
        await using (var read = NewContext())
        {
            Assert.True((await PlayerRealms.ResolveWorldAsync(read, worldId, T0, cache: cache, cancellationToken: Ct)).Realms.ContainsKey(IdB));
        }

        await using var db = NewContext();
        db.Settlements.Remove(await db.Settlements.SingleAsync(s => s.Id == IdB, Ct));
        await db.SaveChangesAsync(Ct);
        Assert.True(await new WorldClaims(db).RecomputeWorldAsync(worldId, T0.AddMinutes(5), Ct));
        await db.SaveChangesAsync(Ct);

        await using var check = NewContext();
        Assert.DoesNotContain(await check.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct), r => r.PlayerKey == b.Player);
        Assert.False((await PlayerRealms.ResolveWorldAsync(check, worldId, T0.AddMinutes(6), cache: cache, cancellationToken: Ct)).Realms.ContainsKey(IdB));
    }

    [Fact]
    public async Task Invalidating_a_world_gives_its_claim_state_a_new_version_and_leaves_the_rows()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);

        await using var db = NewContext();
        var before = (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;
        var rows = await db.RealmClaimCoverage.AsNoTracking().CountAsync(r => r.WorldId == worldId, Ct);

        Assert.Equal(1, await WorldClaimsStore.InvalidateAsync(db, [worldId], Ct));

        Assert.NotEqual(before, (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version);
        Assert.Equal(rows, await db.RealmClaimCoverage.AsNoTracking().CountAsync(r => r.WorldId == worldId, Ct));
    }

    private async Task<Guid> ReadVersionAsync(Guid worldId)
    {
        await using var db = NewContext();
        return (await db.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct)).Version;
    }

    [Fact]
    public async Task Claiming_a_guest_island_moves_the_rows_and_changes_the_claim_version_in_one_save()
    {
        var (worldId, islandId) = await SeedAsync();
        await RecomputeAsync(worldId, islandId, T0);
        Guid userId;
        await using (var setup = NewContext())
        {
            var user = new UserEntity { UserName = $"u-{Guid.NewGuid()}", NormalizedUserName = $"u-{Guid.NewGuid()}", PasswordHash = "h" };
            setup.AddUsers(user);
            await setup.SaveChangesAsync(Ct);
            userId = user.Id;
        }

        // Another request writes the world's claims after the claim loaded the state row: the claim's save has to conflict
        // and re-run (the version is the concurrency token), it must not overwrite the other writer's version afterwards.
        var before = await ReadVersionAsync(worldId);
        var bumped = 0;
        var interceptor = new AfterReadInterceptor("world_claim_state", async () =>
        {
            bumped++;
            await using var other = NewContext();
            await other.WorldClaimStates.Where(s => s.WorldId == worldId && s.IslandId == islandId)
                .ExecuteUpdateAsync(set => set.SetProperty(s => s.Version, _ => Guid.NewGuid()), Ct);
        });
        var options = new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).AddInterceptors(interceptor);
        await using var db = new WorldDbContext(options.Options);

        var worlds = await new GuestIslandClaim(db).ClaimAsync(userId, "owner-a", Ct);

        Assert.Equal([worldId], worlds);
        Assert.Equal(1, bumped);
        await using var check = NewContext();
        var after = await check.WorldClaimStates.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct);
        Assert.NotEqual(before, after.Version);
        var rows = await check.RealmClaimCoverage.AsNoTracking().Where(r => r.WorldId == worldId).ToListAsync(Ct);
        Assert.DoesNotContain(rows, r => r.PlayerKey == KeyOf("owner-a"));
        Assert.Contains(rows, r => r.PlayerKey == PlayerRealms.PlayerKey(userId, "owner-a"));
    }
}
