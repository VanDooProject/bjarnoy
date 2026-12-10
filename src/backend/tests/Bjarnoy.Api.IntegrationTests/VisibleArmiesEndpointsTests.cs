using System.Net;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// <c>GET /worlds/{id}/armies</c>: every army the caller can see in one read — all their own (each settled as of now, the way
/// <c>GET /armies/{id}</c> settles one), the guests stationed at their settlements and the foreign armies in their sight. Armies are
/// planted straight into the database: what the read returns and settles is under test.
/// </summary>
public sealed class VisibleArmiesEndpointsTests : IAsyncLifetime
{
    private const string OwnerA = "owner-a";
    private const string OwnerB = "owner-b";
    private const string OwnerC = "owner-c";

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Sqlite();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    // All land around the origin, like GarrisonSpotEndpointsTests.
    private static WorldGenerationOptions LandOptions => new()
    {
        Seed = 14,
        Radius = 500,
        IslandCellSize = 100,
        IslandChance = 1.0,
        IslandMaxReach = 0.0,
        IslandMinGap = 0.0,
        IslandMinWidth = 100.0,
        IslandMaxWidth = 100.0,
        IslandMinSegments = 1,
        IslandMaxSegments = 1,
        IslandCoastWarp = 0.0,
        IslandCoastNoise = 0.0,
        IslandSmallShare = 0.0,
        IslandLargeShare = 0.0,
        BeachThreshold = 1.0,
        MountainThreshold = 0.0,
        MountainRockiness = 2.0,
        ForestRockiness = 2.0,
    };

    private static readonly HexCoord CentreA1 = new(0, 0);
    private static readonly HexCoord CentreA2 = new(20, 0);
    private static readonly HexCoord CentreB = new(3, 0);

    private sealed record Scene(Guid WorldId, Guid A1, Guid A2, Guid B);

    private async Task<Scene> SceneAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var world = new WorldEntity { Name = $"w-{Guid.CreateVersion7():N}", MaxPlayers = 100 };
        world.ApplyGenerationOptions(LandOptions);
        db.Worlds.Add(world);
        var island = new IslandEntity { WorldId = world.Id, Name = "Island", CentreQ = 0, CentreR = 0 };
        db.Islands.Add(island);

        var a1 = MakeSettlement(world.Id, island.Id, OwnerA, CentreA1);
        var a2 = MakeSettlement(world.Id, island.Id, OwnerA, CentreA2);
        var b = MakeSettlement(world.Id, island.Id, OwnerB, CentreB);
        db.Settlements.AddRange(a1, a2, b);
        await db.SaveChangesAsync(Ct);
        return new Scene(world.Id, a1.Id, a2.Id, b.Id);
    }

    private SettlementEntity MakeSettlement(Guid worldId, Guid islandId, string ownerId, HexCoord centre)
    {
        var settlement = new SettlementEntity
        {
            WorldId = worldId,
            IslandId = islandId,
            Name = $"s-{Guid.CreateVersion7():N}",
            OwnerName = "Owner",
            OwnerId = ownerId,
            UserId = SystemUserIds.Abandoned,
            CentreQ = centre.Q,
            CentreR = centre.R,
            SettledAt = _factory.Time.GetUtcNow(),
            StockFood = 50,
            CapacityFood = 1000,
        };
        settlement.Buildings.Add(new PlacedBuildingEntity { SettlementId = settlement.Id, Q = centre.Q, R = centre.R, Type = BuildingType.Longhouse, Level = 1 });
        return settlement;
    }

    /// <summary>An army on a leg of <paramref name="path"/> (one hex an hour), outbound or (<paramref name="returning"/>) heading home.</summary>
    private ArmyEntity Army(Guid? homeId, HexCoord? homeSpot, ArmyMission mission, bool returning, int count, params HexCoord[] path)
    {
        var departedAt = _factory.Time.GetUtcNow();
        var points = path.Select(p => new HexPoint(p.Q, p.R)).ToList();
        var hours = Enumerable.Range(0, points.Count).Select(i => (double)i).ToList();
        return new ArmyEntity
        {
            SettlementId = homeId,
            HomeSpotQ = homeSpot?.Q ?? 0,
            HomeSpotR = homeSpot?.R ?? 0,
            Mission = (int)mission,
            AtHome = false,
            Provisions = 100,
            DepartedAt = departedAt,
            Path = points,
            CumulativeHours = hours,
            EdgeHours = hours,
            ReturnPath = [.. points.AsEnumerable().Reverse()],
            ReturnCumulativeHours = hours,
            ReturnEdgeHours = hours,
            TurnAroundAt = returning ? departedAt : departedAt + TimeSpan.FromHours(100),
            IsReturning = returning,
            Stacks = [new ArmyUnitStackEntity { UnitType = UnitType.Spearman, Count = count }],
        };
    }

    private async Task<T> WithDbAsync<T>(Func<GameDbContext, Task<T>> body)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await body(scope.ServiceProvider.GetRequiredService<GameDbContext>());
    }

    private HttpClient ClientFor(string? ownerId)
    {
        var client = _factory.CreateClient();
        if (ownerId is not null)
        {
            client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        }

        return client;
    }

    private static async Task<VisibleArmiesResponse> ReadAsync(HttpClient client, Guid worldId) =>
        (await client.GetFromJsonAsync<VisibleArmiesResponse>($"/api/v1/worlds/{worldId}/armies", SqliteApiFixture.StrictJson, Ct))!;

    [Fact]
    public async Task Every_army_of_the_caller_is_returned_with_full_detail_across_realms_and_without_a_home_but_not_anothers()
    {
        var scene = await SceneAsync();
        var fromA1 = Army(scene.A1, CentreA1, ArmyMission.Move, false, 5, CentreA1, new HexCoord(1, 0));
        var fromA2 = Army(scene.A2, CentreA2, ArmyMission.Move, false, 7, CentreA2, new HexCoord(21, 0));
        var homeless = Army(null, null, ArmyMission.Move, false, 3, new HexCoord(10, 0), new HexCoord(11, 0));
        var others = Army(scene.B, CentreB, ArmyMission.Move, false, 4, CentreB, new HexCoord(4, 0));
        await WithDbAsync(async db =>
        {
            db.AddArmyRows(fromA1, fromA2, others);
            homeless.WorldId = scene.WorldId;
            homeless.OwnerId = OwnerA;
            homeless.UserId = SystemUserIds.Abandoned;
            db.Armies.Add(homeless);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        _factory.Time.Advance(TimeSpan.FromHours(0.5));
        using var client = ClientFor(OwnerA);

        var visible = await ReadAsync(client, scene.WorldId);

        Assert.Equal(
            new[] { fromA1.Id, fromA2.Id, homeless.Id }.Order(),
            visible.Own.Select(a => a.Id).Order());
        Assert.DoesNotContain(visible.Own, a => a.Id == others.Id);
        var a2 = visible.Own.Single(a => a.Id == fromA2.Id);
        Assert.Equal(scene.A2, a2.SettlementId);
        Assert.Equal([new ArmyUnitStackResponse("spearman", 7)], a2.Stacks);
        Assert.True(a2.Provisions > 0);
        Assert.NotNull(a2.Movement);
        Assert.Equal(new HexPointResponse(CentreA2.Q, CentreA2.R), a2.Movement.Path[0]);
        Assert.Null(visible.Own.Single(a => a.Id == homeless.Id).SettlementId);
    }

    [Fact]
    public async Task An_army_whose_journey_is_over_is_folded_home_by_the_read()
    {
        var scene = await SceneAsync();
        var returning = Army(scene.A1, CentreA1, ArmyMission.Move, true, 5, new HexCoord(1, 0), CentreA1);
        var marching = Army(scene.A2, CentreA2, ArmyMission.Move, false, 7, CentreA2, new HexCoord(21, 0));
        await WithDbAsync(async db =>
        {
            db.AddArmyRows(returning, marching);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        _factory.Time.Advance(TimeSpan.FromHours(1.1));
        using var client = ClientFor(OwnerA);

        var visible = await ReadAsync(client, scene.WorldId);

        var left = Assert.Single(visible.Own);
        Assert.Equal(marching.Id, left.Id);
        await WithDbAsync(async db =>
        {
            Assert.False(await db.Armies.AnyAsync(a => a.Id == returning.Id, Ct));
            var garrison = await db.UnitStacks.AsNoTracking().Where(s => s.SettlementId == scene.A1).ToListAsync(Ct);
            Assert.Equal(5, garrison.Single(s => s.UnitType == UnitType.Spearman).Count);
            return 0;
        });
    }

    [Fact]
    public async Task An_attack_whose_arrival_has_passed_is_resolved_by_the_read()
    {
        var scene = await SceneAsync();
        var attack = Army(
            scene.A1, CentreA1, ArmyMission.Attack, false, 5, CentreA1, new HexCoord(1, 0), new HexCoord(2, 0), CentreB);
        attack.TargetSettlementId = scene.B;
        await WithDbAsync(async db =>
        {
            // Hostility is decided by account: both scene owners are unclaimed (the abandoned system account) and so friends,
            // so the defender needs an account of its own for the attack to fight.
            var defender = new UserEntity { UserName = "defender", NormalizedUserName = "DEFENDER", PasswordHash = "hash" };
            db.Users.Add(defender);
            (await db.Settlements.SingleAsync(s => s.Id == scene.B, Ct)).UserId = defender.Id;
            db.AddArmyRows(attack);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        _factory.Time.Advance(TimeSpan.FromHours(3.5));
        using var client = ClientFor(OwnerA);

        await ReadAsync(client, scene.WorldId);

        var report = await WithDbAsync(db => db.BattleReports.AsNoTracking().SingleAsync(r => r.DefenderSettlementId == scene.B, Ct));
        Assert.Equal(OwnerA, report.AttackerOwnerId);
    }

    [Fact]
    public async Task A_guest_army_at_the_callers_settlement_is_listed_with_its_host_and_hidden_from_a_third_player()
    {
        var scene = await SceneAsync();
        var guest = Army(scene.B, CentreB, ArmyMission.Support, false, 6, CentreA1);
        guest.IsSupporting = true;
        guest.TargetSettlementId = scene.A1;
        guest.TargetBuildingQ = CentreA1.Q;
        guest.TargetBuildingR = CentreA1.R;
        await WithDbAsync(async db =>
        {
            db.AddArmyRows(guest);
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        using var host = ClientFor(OwnerA);
        var seenByHost = await ReadAsync(host, scene.WorldId);
        using var third = ClientFor(OwnerC);
        var seenByThird = await ReadAsync(third, scene.WorldId);

        var listed = Assert.Single(seenByHost.Guests);
        Assert.Equal(scene.A1, listed.HostSettlementId);
        Assert.Equal(guest.Id, listed.ArmyId);
        Assert.Equal(scene.B, listed.OwnerSettlementId);
        Assert.Equal([new ArmyUnitStackResponse("spearman", 6)], listed.Stacks);
        Assert.Empty(seenByHost.Own);
        Assert.Empty(seenByThird.Guests);
    }

    [Fact]
    public async Task A_foreign_army_marching_through_the_callers_sight_is_listed_as_foreign()
    {
        var scene = await SceneAsync();
        // B's army walks along A1's row, standing 2 hexes east of A1 after 1.2 h: inside the ring A1 sees.
        var passing = Army(scene.B, CentreB, ArmyMission.Move, false, 4, new HexCoord(3, 0), new HexCoord(2, 0), new HexCoord(1, 0), new HexCoord(0, 0));
        await WithDbAsync(async db =>
        {
            db.AddArmyRows(passing);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        _factory.Time.Advance(TimeSpan.FromHours(1.2));
        using var client = ClientFor(OwnerA);

        var visible = await ReadAsync(client, scene.WorldId);

        var seen = Assert.Single(visible.Foreign);
        Assert.Equal(passing.Id, seen.Id);
        Assert.Equal(scene.B, seen.SettlementId);
        Assert.Empty(visible.Own);
    }

    [Fact]
    public async Task A_caller_that_resolves_to_no_realm_gets_three_empty_lists()
    {
        var scene = await SceneAsync();
        using var client = ClientFor(null);

        var visible = await ReadAsync(client, scene.WorldId);

        Assert.Empty(visible.Own);
        Assert.Empty(visible.Guests);
        Assert.Empty(visible.Foreign);
    }

    [Fact]
    public async Task An_unknown_world_is_not_found()
    {
        using var client = ClientFor(OwnerA);

        var response = await client.GetAsync($"/api/v1/worlds/{Guid.CreateVersion7()}/armies", Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }
}
