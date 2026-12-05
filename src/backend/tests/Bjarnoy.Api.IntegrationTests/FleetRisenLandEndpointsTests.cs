using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// <c>docs/design/endgame.md</c> "Movement": a fleet already under way when the endboss fires is dealt with at that instant. The world is the
/// seed-2 compact world (wasted islands included, as <c>IslandTerrainEndpointsTests</c>); the fleet is planted on a straight row of open sea
/// that crosses a wasted island's land, one hex an hour, planned before the reveal, and settled by reading it through the API.
/// </summary>
public sealed class FleetRisenLandEndpointsTests : IAsyncLifetime
{
    private const string Owner = "sailing-owner";

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Sqlite();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    /// <summary>
    /// A row of open sea (before the reveal) that crosses wasted land: <see cref="Home"/> three hexes west of the first hex that rises,
    /// <see cref="Far"/> three hexes east of the last, <see cref="Rising"/> the first risen hex. Sea after the reveal at both ends, and a way
    /// round exists once it has happened.
    /// </summary>
    private sealed record Row(HexCoord Home, HexCoord Far, HexCoord Rising, TerrainSampler Hidden, TerrainSampler Revealed);

    private static Row FindRow(WorldGenerationOptions options)
    {
        var hidden = new TerrainSampler(options);
        var revealed = new TerrainSampler(options).WithWastedRevealed();
        foreach (var wasted in HexCoord.Origin.WithinRadius(options.Radius).Where(c => hidden.TerrainAt(c) == Terrain.Sea && revealed.TerrainAt(c).IsLand()))
        {
            var west = wasted.Q;
            while (revealed.TerrainAt(new HexCoord(west - 1, wasted.R)) != Terrain.Sea)
            {
                west--;
            }

            var east = wasted.Q;
            while (revealed.TerrainAt(new HexCoord(east + 1, wasted.R)) != Terrain.Sea)
            {
                east++;
            }

            var home = new HexCoord(west - 3, wasted.R);
            var far = new HexCoord(east + 3, wasted.R);
            var row = Enumerable.Range(home.Q, far.Q - home.Q + 1).Select(q => new HexCoord(q, wasted.R)).ToList();
            if (row.All(h => hidden.TerrainAt(h) == Terrain.Sea)
                && row.Count > 8
                && revealed.TerrainAt(new HexCoord(west - 1, wasted.R)) == Terrain.Sea
                && revealed.TerrainAt(new HexCoord(east + 1, wasted.R)) == Terrain.Sea
                && row.Count(h => revealed.TerrainAt(h) != Terrain.Sea) > 0
                && HexPathfinder.FindPath(home, far, revealed.TerrainAt, isLandUnit: false) is { Count: > 0 })
            {
                return new Row(home, far, new HexCoord(west, wasted.R), hidden, revealed);
            }
        }

        throw new InvalidOperationException("no row of open sea crosses wasted land in this world");
    }

    private sealed record Scene(Guid WorldId, Guid ArmyId, DateTimeOffset Start, DateTimeOffset RevealAt);

    /// <summary>The fleet sails the row from <paramref name="home"/> to <paramref name="target"/> one hex an hour; the endboss fires one hour after it sets out.</summary>
    /// <param name="offset">The world's accumulated clock offset (game time = wall time minus it); the fleet sails on game time.</param>
    /// <param name="revealAfter">Game time after departure at which the endboss fires (default one hour).</param>
    /// <param name="turnAroundAfterArrival">How long the fleet stands on its destination before it turns home (default: never within the test).</param>
    private async Task<Scene> PlantAsync(
        Row row, HexCoord target, bool attack, TimeSpan offset = default, TimeSpan? revealAfter = null, TimeSpan? turnAroundAfterArrival = null)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var start = _factory.Time.GetUtcNow() - offset;
        var revealAt = start + (revealAfter ?? TimeSpan.FromHours(1));
        var world = new WorldEntity
        {
            Name = $"w-{Guid.CreateVersion7():N}",
            MaxPlayers = 100,
            ClockOffsetTicks = offset.Ticks,
            EndbossTriggeredGameAt = revealAt,
            EndbossTriggeredAt = revealAt + offset,
        };
        world.ApplyGenerationOptions(TestWorlds.For(2, 300));
        db.Worlds.Add(world);
        var island = new IslandEntity { WorldId = world.Id, Name = "Island", CentreQ = 0, CentreR = 0 };
        db.Islands.Add(island);

        SettlementEntity Settlement(string ownerId, Guid userId, HexCoord centre) => new()
        {
            WorldId = world.Id,
            IslandId = island.Id,
            Name = $"s-{Guid.CreateVersion7():N}",
            OwnerName = "Owner",
            OwnerId = ownerId,
            UserId = userId,
            CentreQ = centre.Q,
            CentreR = centre.R,
            SettledAt = start,
            StockFood = 500,
            CapacityFood = 1000,
        };

        var homeSettlement = Settlement(Owner, SystemUserIds.Abandoned, row.Home);
        db.Settlements.Add(homeSettlement);
        SettlementEntity? defender = null;
        if (attack)
        {
            var defenderUser = new UserEntity { UserName = "defender", NormalizedUserName = "DEFENDER", PasswordHash = "hash" };
            db.Users.Add(defenderUser);
            defender = Settlement("defender-owner", defenderUser.Id, target);
            db.Settlements.Add(defender);
        }

        var path = Enumerable.Range(row.Home.Q, target.Q - row.Home.Q + 1).Select(q => new HexPoint(q, row.Home.R)).ToList();
        var back = Enumerable.Reverse(path).ToList();
        List<double> hours = [.. path.Select((_, i) => (double)i)];
        var army = new ArmyEntity
        {
            SettlementId = homeSettlement.Id,
            HomeSpotQ = row.Home.Q,
            HomeSpotR = row.Home.R,
            Mission = (int)(attack ? ArmyMission.Attack : ArmyMission.Move),
            TargetSettlementId = defender?.Id,
            AtHome = false,
            Provisions = 1_000,
            DepartedAt = start,
            RoutePlannedAt = start,
            Path = path,
            CumulativeHours = hours,
            EdgeHours = hours,
            ReturnPath = back,
            ReturnCumulativeHours = hours,
            ReturnEdgeHours = hours,
            TurnAroundAt = start + TimeSpan.FromHours(path.Count - 1) + (turnAroundAfterArrival ?? TimeSpan.FromHours(200)),
            IsReturning = false,
            Stacks = [new ArmyUnitStackEntity { UnitType = UnitType.Karve, Count = 5 }],
        };
        db.AddArmyRows(army);
        await db.SaveChangesAsync(Ct);
        return new Scene(world.Id, army.Id, start, revealAt);
    }

    private HttpClient Client()
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Owner);
        return client;
    }

    private async Task<ArmyResponse> ArmyAsync(HttpClient client, Guid armyId) =>
        (await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{armyId}", SqliteApiFixture.StrictJson, Ct))!;

    private async Task<List<ArmyReportResponse>> ReportsAsync(HttpClient client, Guid worldId) =>
        (await client.GetFromJsonAsync<List<ArmyReportResponse>>($"/api/v1/worlds/{worldId}/army-reports", SqliteApiFixture.StrictJson, Ct))!;

    private static HexPointResponse P(HexCoord hex) => new(hex.Q, hex.R);

    [Fact]
    public async Task A_fleet_whose_route_crosses_the_rising_wasted_land_sails_round_it_from_where_it_was_at_the_reveal()
    {
        var row = FindRow(TestWorlds.For(2, 300));
        var scene = await PlantAsync(row, row.Far, attack: false);
        using var client = Client();

        _factory.Time.Advance(TimeSpan.FromHours(3));
        var army = await ArmyAsync(client, scene.ArmyId);

        var movement = army.Movement!;
        var wasWhere = new HexCoord(row.Home.Q + 1, row.Home.R);
        Assert.False(movement.IsReturning);
        Assert.False(movement.IsStranded);
        Assert.Equal(scene.RevealAt, movement.DepartedAt);
        Assert.Equal(P(wasWhere), movement.Path[0]);
        Assert.Equal(P(row.Far), movement.Path[^1]);
        Assert.Equal(P(row.Home), movement.ReturnPath[^1]);
        Assert.All(movement.Path.Concat(movement.ReturnPath), h => Assert.Equal(Terrain.Sea, row.Revealed.TerrainAt(new HexCoord(h.Q, h.R))));
        Assert.Empty(await ReportsAsync(client, scene.WorldId));

        // Later reads keep that route.
        _factory.Time.Advance(TimeSpan.FromHours(1));
        var later = await ArmyAsync(client, scene.ArmyId);
        Assert.Equal(movement.Path, later.Movement!.Path);
        Assert.Equal(scene.RevealAt, later.Movement.DepartedAt);
    }

    [Fact]
    public async Task A_fleet_whose_target_rose_drops_it_stands_where_it_is_and_its_owner_gets_a_fleet_stuck_report()
    {
        var row = FindRow(TestWorlds.For(2, 300));
        var scene = await PlantAsync(row, row.Rising, attack: true);
        using var client = Client();

        _factory.Time.Advance(TimeSpan.FromHours(3));
        var army = await ArmyAsync(client, scene.ArmyId);

        var stoppedAt = new HexCoord(row.Home.Q + 1, row.Home.R);
        Assert.Equal("move", army.Mission);
        Assert.Equal(P(stoppedAt), army.Position);
        var movement = army.Movement!;
        Assert.False(movement.IsStranded);
        Assert.False(movement.IsReturning);
        Assert.Equal([P(stoppedAt)], movement.Path);
        Assert.Equal(P(row.Home), movement.ReturnPath[^1]);

        var report = Assert.Single(await ReportsAsync(client, scene.WorldId));
        Assert.Equal("fleetstuck", report.Kind);
        Assert.Equal(scene.ArmyId, report.ArmyId);
        Assert.Equal(P(stoppedAt), report.Hex);
        Assert.Equal(scene.RevealAt, report.OccurredAt);
        Assert.Equal([new ArmyReportUnitLineResponse("karve", 5)], report.Units);
    }

    [Fact]
    public async Task On_a_world_with_a_clock_offset_the_fleet_is_dealt_with_at_the_game_instant_not_the_wall_instant()
    {
        var row = FindRow(TestWorlds.For(2, 300));
        var offset = TimeSpan.FromHours(10);
        var scene = await PlantAsync(row, row.Far, attack: false, offset);
        using var client = Client();

        // 3 game hours after departure: the endboss fired 1 game hour in, but only 11 wall hours after departure.
        _factory.Time.Advance(TimeSpan.FromHours(3));
        var army = await ArmyAsync(client, scene.ArmyId);

        var movement = army.Movement!;
        Assert.Equal(scene.RevealAt, movement.DepartedAt);
        Assert.Equal(P(new HexCoord(row.Home.Q + 1, row.Home.R)), movement.Path[0]);
        Assert.Equal(P(row.Far), movement.Path[^1]);
        Assert.All(movement.Path.Concat(movement.ReturnPath), h => Assert.Equal(Terrain.Sea, row.Revealed.TerrainAt(new HexCoord(h.Q, h.R))));
    }

    [Fact]
    public async Task A_fleet_standing_on_its_destination_keeps_its_stand_and_takes_a_new_way_home_when_it_turns_around()
    {
        var row = FindRow(TestWorlds.For(2, 300));
        var hoursOut = row.Far.Q - row.Home.Q;
        // The endboss fires half an hour after it arrives; it turns home four hours after arriving.
        var scene = await PlantAsync(
            row, row.Far, attack: false, revealAfter: TimeSpan.FromHours(hoursOut + 0.5), turnAroundAfterArrival: TimeSpan.FromHours(4));
        using var client = Client();

        _factory.Time.Advance(TimeSpan.FromHours(hoursOut + 2));
        var standing = (await ArmyAsync(client, scene.ArmyId)).Movement!;
        Assert.False(standing.IsReturning);
        Assert.Equal(scene.Start, standing.DepartedAt);
        Assert.Equal(P(row.Far), standing.Path[^1]);

        _factory.Time.Advance(TimeSpan.FromHours(3));
        var army = await ArmyAsync(client, scene.ArmyId);

        var movement = army.Movement!;
        Assert.True(movement.IsReturning);
        Assert.Equal(scene.Start + TimeSpan.FromHours(hoursOut + 4), movement.DepartedAt);
        Assert.Equal(P(row.Far), movement.Path[0]);
        Assert.Equal(P(row.Home), movement.Path[^1]);
        Assert.All(movement.Path, h => Assert.Equal(Terrain.Sea, row.Revealed.TerrainAt(new HexCoord(h.Q, h.R))));
        Assert.Empty(await ReportsAsync(client, scene.WorldId));
    }
}
