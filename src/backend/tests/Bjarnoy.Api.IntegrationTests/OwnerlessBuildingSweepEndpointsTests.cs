using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Buildings that belong to no one (<c>docs/design/economy.md</c> section 5) in the realm sweep: a realm that reaches one takes it over and its
/// decay stops, the realm that holds the hex winning an overlap (the one that claimed it first, else the older settlement); outside every realm it decays and is gone at level 0; a tower that
/// belongs to no one claims nothing. Planted straight into the database, on the test clock.
/// </summary>
public sealed class OwnerlessBuildingSweepEndpointsTests : IAsyncLifetime
{
    private const int LumberjackLevel = 3;
    private static readonly HexCoord OlderCentre = new(0, 0);
    private static readonly HexCoord YoungerCentre = new(6, 0);

    // Between both Longhouses, inside the claims of both.
    private static readonly HexCoord Shared = new(3, 0);

    // Far from every realm.
    private static readonly HexCoord Far = new(40, 40);

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private static readonly TimeSpan Interval = BuildingCatalogue.DecayInterval(BuildingType.Lumberjack);

    private sealed record Scene(Guid WorldId, Guid IslandId, Guid OlderId, Guid YoungerId);

    private async Task<Scene> PlantRealmsAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var world = new WorldEntity { Name = $"w-{Guid.CreateVersion7():N}", MaxPlayers = 100 };
        world.ApplyGenerationOptions(new WorldGenerationOptions { Seed = 14, Radius = 500 });
        db.Worlds.Add(world);
        var island = new IslandEntity { WorldId = world.Id, Name = "Island", CentreQ = 0, CentreR = 0 }.WithLand();
        db.Islands.Add(island);
        var now = _factory.Time.GetUtcNow();
        var older = Realm(world.Id, island.Id, "older-owner", OlderCentre, now - TimeSpan.FromDays(3));
        var younger = Realm(world.Id, island.Id, "younger-owner", YoungerCentre, now - TimeSpan.FromDays(1));
        db.Settlements.AddRange(younger, older);
        await db.SaveChangesAsync(Ct);
        return new Scene(world.Id, island.Id, older.Id, younger.Id);
    }

    private SettlementEntity Realm(Guid worldId, Guid islandId, string ownerId, HexCoord centre, DateTimeOffset foundedAt)
    {
        var settlement = new SettlementEntity
        {
            // Ids are time-ordered like in production (the older settlement has the smaller id), whatever the order they are created in.
            Id = Guid.CreateVersion7(foundedAt),
            WorldId = worldId,
            IslandId = islandId,
            Name = $"s-{Guid.CreateVersion7():N}",
            OwnerName = "Owner",
            OwnerId = ownerId,
            UserId = SystemUserIds.Abandoned,
            CentreQ = centre.Q,
            CentreR = centre.R,
            SettledAt = foundedAt,
            FoundedAt = foundedAt,
            StockFood = 300,
            CapacityFood = 1000,
        };
        settlement.Buildings.Add(new PlacedBuildingEntity { Q = centre.Q, R = centre.R, Type = BuildingType.Longhouse, Level = 5 });
        return settlement;
    }

    /// <summary>A building that belongs to no one, left outside every realm just now.</summary>
    private async Task<Guid> PlantOwnerlessAsync(Scene scene, HexCoord at, BuildingType type, int level)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var building = new PlacedBuildingEntity
        {
            SettlementId = null,
            IslandId = scene.IslandId,
            Q = at.Q,
            R = at.R,
            Type = type,
            Level = level,
            OutsideRealmSince = _factory.Time.GetUtcNow(),
        };
        db.PlacedBuildings.Add(building);
        await db.SaveChangesAsync(Ct);
        return building.Id;
    }

    /// <summary>An ownerless rune slotted in the ownerless building <paramref name="buildingId"/> standing on <paramref name="at"/>.</summary>
    private async Task<Guid> PlantRuneAsync(Guid buildingId, HexCoord at)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var rune = new RuneInstanceEntity
        {
            SettlementId = null, BuildingId = buildingId, Type = RuneType.Fehu, Rarity = RuneRarity.Bound, SlottedAtQ = at.Q, SlottedAtR = at.R,
        };
        db.Runes.Add(rune);
        await db.SaveChangesAsync(Ct);
        return rune.Id;
    }

    private async Task<RuneInstanceEntity?> StoredRuneAsync(Guid id)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().Runes.AsNoTracking()
            .SingleOrDefaultAsync(r => r.Id == id, Ct);
    }

    private async Task SweepAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<SettlementService>().SweepRealmStateAsync(Ct);
    }

    private async Task<PlacedBuildingEntity?> StoredAsync(Guid id)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().PlacedBuildings.AsNoTracking()
            .SingleOrDefaultAsync(b => b.Id == id, Ct);
    }

    [Fact]
    public async Task A_building_inside_two_realms_claimed_at_once_goes_to_the_older_settlement_and_stops_decaying()
    {
        var scene = await PlantRealmsAsync();
        var id = await PlantOwnerlessAsync(scene, Shared, BuildingType.Lumberjack, LumberjackLevel);

        _factory.Time.Advance(Interval * 0.5);
        await SweepAsync();
        var taken = await StoredAsync(id);
        Assert.Equal(scene.OlderId, taken!.SettlementId);
        Assert.Null(taken.OutsideRealmSince);
        Assert.Equal(LumberjackLevel, taken.Level);

        // Many intervals later it is still there at its level: the clock no longer runs on it.
        _factory.Time.Advance(Interval * 5);
        await SweepAsync();
        var later = await StoredAsync(id);
        Assert.Equal(scene.OlderId, later!.SettlementId);
        Assert.Equal(LumberjackLevel, later.Level);
        Assert.Null(later.OutsideRealmSince);
    }

    [Fact]
    public async Task A_building_inside_two_realms_goes_to_the_realm_that_covered_the_hex_first_not_the_older_settlement()
    {
        var scene = await PlantRealmsAsync();
        // The younger realm has covered the shared hex since long before the older settlement's claim reached it (no rows for the older one).
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.RealmClaimCoverage.AddRange(YoungerCentre.WithinRadius(3).Select(h => new RealmClaimCoverageEntity
            {
                WorldId = scene.WorldId, IslandId = scene.IslandId, PlayerKey = PlayerRealms.PlayerKey(SystemUserIds.Abandoned, "younger-owner"),
                Q = h.Q, R = h.R, Since = DateTimeOffset.UnixEpoch,
            }));
            await db.SaveChangesAsync(Ct);
        }

        var id = await PlantOwnerlessAsync(scene, Shared, BuildingType.Lumberjack, LumberjackLevel);

        _factory.Time.Advance(Interval * 0.5);
        await SweepAsync();

        var taken = await StoredAsync(id);
        Assert.Equal(scene.YoungerId, taken!.SettlementId);
        Assert.Null(taken.OutsideRealmSince);
    }

    [Fact]
    public async Task A_building_outside_every_realm_loses_a_level_per_interval_and_is_deleted_at_level_0()
    {
        var scene = await PlantRealmsAsync();
        var id = await PlantOwnerlessAsync(scene, Far, BuildingType.Lumberjack, LumberjackLevel);

        _factory.Time.Advance(Interval * 1.5);
        await SweepAsync();
        var decayed = await StoredAsync(id);
        Assert.Null(decayed!.SettlementId);
        Assert.Equal(LumberjackLevel - 1, decayed.Level);
        Assert.NotNull(decayed.OutsideRealmSince);

        _factory.Time.Advance(Interval * 2);
        await SweepAsync();
        Assert.Null(await StoredAsync(id));
    }

    [Fact]
    public async Task A_tower_that_belongs_to_no_one_claims_nothing_so_the_building_next_to_it_decays()
    {
        var scene = await PlantRealmsAsync();
        var tower = await PlantOwnerlessAsync(scene, Far, BuildingType.Tower, 5);
        var lumberjack = await PlantOwnerlessAsync(scene, new HexCoord(Far.Q + 1, Far.R), BuildingType.Lumberjack, LumberjackLevel);

        _factory.Time.Advance(Interval * 1.5);
        await SweepAsync();

        var stored = await StoredAsync(lumberjack);
        Assert.Null(stored!.SettlementId);
        Assert.Equal(LumberjackLevel - 1, stored.Level);
        Assert.Null((await StoredAsync(tower))!.SettlementId);
    }

    [Fact]
    public async Task The_realm_that_takes_a_building_over_gets_the_rune_slotted_in_it()
    {
        var scene = await PlantRealmsAsync();
        var id = await PlantOwnerlessAsync(scene, Shared, BuildingType.Lumberjack, LumberjackLevel);
        var runeId = await PlantRuneAsync(id, Shared);

        _factory.Time.Advance(Interval * 0.5);
        await SweepAsync();

        var rune = await StoredRuneAsync(runeId);
        Assert.Equal(scene.OlderId, rune!.SettlementId);
        Assert.Null(rune.BuildingId);
        Assert.Equal((Shared.Q, Shared.R), (rune.SlottedAtQ, rune.SlottedAtR));
    }

    [Fact]
    public async Task A_building_that_decays_to_level_0_takes_its_rune_with_it()
    {
        var scene = await PlantRealmsAsync();
        var id = await PlantOwnerlessAsync(scene, Far, BuildingType.Lumberjack, LumberjackLevel);
        var runeId = await PlantRuneAsync(id, Far);

        _factory.Time.Advance(Interval * 1.5);
        await SweepAsync();
        Assert.NotNull(await StoredRuneAsync(runeId));

        _factory.Time.Advance(Interval * 2);
        await SweepAsync();
        Assert.Null(await StoredAsync(id));
        Assert.Null(await StoredRuneAsync(runeId));
    }
}
