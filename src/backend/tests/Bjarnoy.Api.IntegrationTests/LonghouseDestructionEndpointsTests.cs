using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.Trade;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// A destroyed Longhouse ends its settlement (<c>docs/design/economy.md</c> section 5): the settlement is deleted, its other buildings belong
/// to no one, armies homed there get a new home, its trade offers go and carts on their way to it lose their cargo. The scene: the
/// owner (a registered player) has a home settlement six hexes west of a second settlement at (0, 0) with a Longhouse and a tower two
/// hexes east of it; an anonymous attacker marches on the Longhouse with catapults from the east and lands four hours in. Everything is
/// planted straight into the database, one hex an hour.
/// </summary>
public sealed class LonghouseDestructionEndpointsTests : IAsyncLifetime
{
    private const string Owner = "longhouse-owner";
    private const string AttackerOwner = "longhouse-attacker";
    private const string Password = "correct-horse-battery";

    private static readonly HexCoord Centre = new(0, 0);
    private static readonly HexCoord Tower = new(2, 0);
    private static readonly HexCoord HomeHex = new(-6, 0);
    private static readonly HexCoord AttackerHome = new(20, 0);

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Sqlite();

    private readonly Guid _towerRuneId = Guid.CreateVersion7();
    private readonly Guid _storedRuneId = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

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

    private sealed record Scene(
        Guid WorldId, Guid IslandId, Guid HomeId, Guid TargetId, Guid AttackerId, Guid AttackerArmyId, Guid OwnArmyId, Guid ShipmentId,
        Guid OfferId, string UserName);

    private SettlementEntity NewSettlement(Guid worldId, Guid islandId, string ownerId, Guid userId, HexCoord centre, DateTimeOffset foundedAt) => new()
    {
        WorldId = worldId,
        IslandId = islandId,
        Name = $"s-{Guid.CreateVersion7():N}",
        OwnerName = "Owner",
        OwnerId = ownerId,
        UserId = userId,
        CentreQ = centre.Q,
        CentreR = centre.R,
        SettledAt = _factory.Time.GetUtcNow(),
        FoundedAt = foundedAt,
        StockFood = 300,
        CapacityFood = 1000,
    };

    private ArmyEntity NewArmy(
        Guid settlementId, HexCoord home, (int Q, int R)[] path, (int Q, int R)[] returnPath, double provisions, (UnitType Unit, int Count)[] units)
    {
        var departedAt = _factory.Time.GetUtcNow();
        List<double> hours = [.. path.Select((_, i) => (double)i)];
        List<double> returnHours = [.. returnPath.Select((_, i) => (double)i)];
        return new ArmyEntity
        {
            SettlementId = settlementId,
            HomeSpotQ = home.Q,
            HomeSpotR = home.R,
            Mission = (int)ArmyMission.Move,
            AtHome = false,
            Provisions = provisions,
            DepartedAt = departedAt,
            Path = [.. path.Select(p => new HexPoint(p.Q, p.R))],
            CumulativeHours = hours,
            EdgeHours = hours,
            ReturnPath = [.. returnPath.Select(p => new HexPoint(p.Q, p.R))],
            ReturnCumulativeHours = returnHours,
            ReturnEdgeHours = returnHours,
            TurnAroundAt = departedAt + TimeSpan.FromHours(100),
            IsReturning = false,
            Stacks = [.. units.Select(u => new ArmyUnitStackEntity { UnitType = u.Unit, Count = u.Count })],
        };
    }

    /// <summary>
    /// Plants the scene: the owner's home settlement and the target (Longhouse level 1 and a level 3 tower), one army of the target out on
    /// the road south, an offer the target posted, a cart of the home settlement on its way to the target (ten hours to go) and the
    /// attacker, who lands on the Longhouse four hours in.
    /// </summary>
    private async Task<Scene> PlantAsync()
    {
        using var client = _factory.CreateClient();
        var userName = $"jarl{Guid.CreateVersion7():N}"[..20];
        var registered = await (await client.PostJsonAsync("/api/v1/auth/register", new RegisterRequest(userName, Password), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var world = new WorldEntity { Name = $"w-{Guid.CreateVersion7():N}", MaxPlayers = 100 };
        world.ApplyGenerationOptions(LandOptions);
        db.Worlds.Add(world);
        var island = new IslandEntity { WorldId = world.Id, Name = "Island", CentreQ = 0, CentreR = 0 };
        db.Islands.Add(island);

        var now = _factory.Time.GetUtcNow();
        var home = NewSettlement(world.Id, island.Id, Owner, registered.User.Id, HomeHex, now - TimeSpan.FromDays(2));
        home.Buildings.Add(new PlacedBuildingEntity { Q = HomeHex.Q, R = HomeHex.R, Type = BuildingType.Longhouse, Level = 1 });
        var target = NewSettlement(world.Id, island.Id, Owner, registered.User.Id, Centre, now - TimeSpan.FromDays(1));
        target.Name = "Falls";
        target.Buildings.Add(new PlacedBuildingEntity { Q = Centre.Q, R = Centre.R, Type = BuildingType.Longhouse, Level = 1 });
        target.Buildings.Add(new PlacedBuildingEntity { Q = Tower.Q, R = Tower.R, Type = BuildingType.Tower, Level = 3 });
        target.Runes.Add(new RuneInstanceEntity
        {
            Id = _towerRuneId, Type = RuneType.Fehu, Rarity = RuneRarity.Carved, SlottedAtQ = Tower.Q, SlottedAtR = Tower.R,
        });
        target.Runes.Add(new RuneInstanceEntity { Id = _storedRuneId, Type = RuneType.Jera, Rarity = RuneRarity.Carved });
        var attacker = NewSettlement(world.Id, island.Id, AttackerOwner, SystemUserIds.Abandoned, AttackerHome, now - TimeSpan.FromDays(1));
        db.Settlements.AddRange(home, target, attacker);

        // Lands on the Longhouse four hours in; ten catapults raze a level 1 Longhouse several times over.
        var attack = NewArmy(
            attacker.Id, AttackerHome, [(4, 0), (3, 0), (2, 0), (1, 0), (0, 0)], [(0, 0), (1, 0), (2, 0), (3, 0), (4, 0)], 1_000,
            [(UnitType.Axeman, 10), (UnitType.Catapult, 10)]);
        attack.Mission = (int)ArmyMission.Attack;
        attack.TargetSettlementId = target.Id;
        attack.TargetBuildingQ = Centre.Q;
        attack.TargetBuildingR = Centre.R;
        db.AddArmyRows(attack);

        // The target's own army, ten hexes down a road south, with food to walk back to the home settlement.
        (int Q, int R)[] south = [.. Enumerable.Range(0, 11).Select(i => (0, i))];
        var own = NewArmy(target.Id, Centre, south, [.. south.Reverse()], 100, [(UnitType.Spearman, 5)]);
        db.AddArmyRows(own);

        var offer = new TradeOfferEntity
        {
            WorldId = world.Id,
            PosterSettlementId = target.Id,
            OfferedResource = TradeResource.Wood,
            OfferedAmount = 10,
            RequestedResource = TradeResource.Stone,
            RequestedAmount = 10,
            PostedAt = now,
            ExpiresAt = now + TimeSpan.FromDays(1),
            State = TradeOfferState.Accepted,
        };
        db.TradeOffers.Add(offer);
        var shipment = new ShipmentEntity
        {
            OfferId = offer.Id,
            FromSettlementId = home.Id,
            ToSettlementId = target.Id,
            CargoResource = TradeResource.Stone,
            CargoAmount = 10,
            Carts = 1,
            FromQ = HomeHex.Q,
            FromR = HomeHex.R,
            ToQ = Centre.Q,
            ToR = Centre.R,
            DepartedAt = now,
            ArrivesAt = now + TimeSpan.FromHours(10),
            ReturnArrivesAtGameTime = now + TimeSpan.FromHours(20),
        };
        db.Shipments.Add(shipment);

        await db.SaveChangesAsync(Ct);
        return new Scene(world.Id, island.Id, home.Id, target.Id, attacker.Id, attack.Id, own.Id, shipment.Id, offer.Id, userName);
    }

    private async Task<T> InDbAsync<T>(Func<GameDbContext, Task<T>> read)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await read(scope.ServiceProvider.GetRequiredService<GameDbContext>());
    }

    private async Task<HttpClient> OwnerClientAsync(Scene scene)
    {
        var client = _factory.CreateClient();
        var auth = await (await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(scene.UserName, Password), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        return client;
    }

    /// <summary>Moves the clock on to just after the attacker lands and reads its army, which settles the attack.</summary>
    private async Task LandTheAttackAsync(Scene scene)
    {
        _factory.Time.Advance(TimeSpan.FromHours(4.5));
        using var attacker = _factory.CreateClient();
        attacker.DefaultRequestHeaders.Add("X-Owner-Id", AttackerOwner);
        var read = await attacker.GetAsync($"/api/v1/armies/{scene.AttackerArmyId}", Ct);
        Assert.Contains(read.StatusCode, new[] { HttpStatusCode.OK, HttpStatusCode.NotFound });
    }

    [Fact]
    public async Task Razing_the_longhouse_deletes_the_settlement_frees_its_centre_and_leaves_the_tower_to_no_one()
    {
        var scene = await PlantAsync();

        await LandTheAttackAsync(scene);

        Assert.False(await InDbAsync(db => db.Settlements.AnyAsync(s => s.Id == scene.TargetId, Ct)));
        // The Longhouse is gone with the settlement: its hex holds nothing, no ruin and no building row.
        Assert.False(await InDbAsync(db => db.PlacedBuildings.AnyAsync(b => b.IslandId == scene.IslandId && b.Q == Centre.Q && b.R == Centre.R, Ct)));

        var tower = await InDbAsync(db => db.PlacedBuildings.AsNoTracking().SingleAsync(b => b.Q == Tower.Q && b.R == Tower.R, Ct));
        Assert.Null(tower.SettlementId);
        Assert.Equal(scene.IslandId, tower.IslandId);
        Assert.Equal(3, tower.Level);
        Assert.NotNull(tower.OutsideRealmSince);

        // The battle report names the settlement that is gone; the owner still has it.
        using var owner = await OwnerClientAsync(scene);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"/api/v1/settlements/{scene.TargetId}", Ct)).StatusCode);
        var mine = await owner.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{scene.WorldId}/settlements/mine", SqliteApiFixture.StrictJson, Ct);
        Assert.Equal([scene.HomeId], mine!.Select(s => s.Id));
        var reports = await owner.GetFromJsonAsync<List<BattleReportResponse>>(
            $"/api/v1/worlds/{scene.WorldId}/reports", SqliteApiFixture.StrictJson, Ct);
        Assert.Equal(scene.TargetId, Assert.Single(reports!).DefenderSettlementId);
    }

    [Fact]
    public async Task A_rune_slotted_in_the_tower_survives_the_razing_with_no_owner_and_a_stored_rune_is_lost()
    {
        var scene = await PlantAsync();

        await LandTheAttackAsync(scene);

        var tower = await InDbAsync(db => db.PlacedBuildings.AsNoTracking().SingleAsync(b => b.Q == Tower.Q && b.R == Tower.R, Ct));
        var rune = await InDbAsync(db => db.Runes.AsNoTracking().SingleAsync(r => r.Id == _towerRuneId, Ct));
        Assert.Null(rune.SettlementId);
        Assert.Equal(tower.Id, rune.BuildingId);
        Assert.Equal((Tower.Q, Tower.R), (rune.SlottedAtQ, rune.SlottedAtR));
        Assert.Equal(RuneType.Fehu, rune.Type);

        Assert.False(await InDbAsync(db => db.Runes.AnyAsync(r => r.Id == _storedRuneId, Ct)));
    }

    [Fact]
    public async Task An_army_homed_in_the_razed_settlement_gets_the_owners_other_settlement_as_its_home()
    {
        var scene = await PlantAsync();

        await LandTheAttackAsync(scene);

        var army = await InDbAsync(db => db.Armies.SingleAsync(a => a.Id == scene.OwnArmyId, Ct));
        Assert.Equal(scene.HomeId, army.SettlementId);
        Assert.Equal((HomeHex.Q, HomeHex.R), (army.HomeSpotQ, army.HomeSpotR));
    }

    [Fact]
    public async Task The_razed_settlements_trade_offers_are_gone_and_a_cart_on_its_way_to_it_loses_its_cargo_on_arrival()
    {
        var scene = await PlantAsync();

        await LandTheAttackAsync(scene);

        Assert.False(await InDbAsync(db => db.TradeOffers.AnyAsync(o => o.Id == scene.OfferId, Ct)));
        var cart = await InDbAsync(db => db.Shipments.AsNoTracking().SingleAsync(s => s.Id == scene.ShipmentId, Ct));
        Assert.Null(cart.ToSettlementId);
        Assert.Equal(scene.HomeId, cart.FromSettlementId);
        Assert.Null(cart.DeliveredAt);

        // It travels the whole way (ten hours from the start, five and a half in now), and then its cargo is lost.
        _factory.Time.Advance(TimeSpan.FromHours(4));
        using var owner = await OwnerClientAsync(scene);
        var early = await owner.GetFromJsonAsync<List<ShipmentResponse>>(
            $"/api/v1/settlements/{scene.HomeId}/shipments", SqliteApiFixture.StrictJson, Ct);
        Assert.Null(Assert.Single(early!).ToSettlementId);
        Assert.Null((await InDbAsync(db => db.Shipments.AsNoTracking().SingleAsync(s => s.Id == scene.ShipmentId, Ct))).DeliveredAt);

        _factory.Time.Advance(TimeSpan.FromHours(2));
        using var lateOwner = await OwnerClientAsync(scene);
        await lateOwner.GetFromJsonAsync<List<ShipmentResponse>>($"/api/v1/settlements/{scene.HomeId}/shipments", SqliteApiFixture.StrictJson, Ct);
        Assert.NotNull((await InDbAsync(db => db.Shipments.AsNoTracking().SingleAsync(s => s.Id == scene.ShipmentId, Ct))).DeliveredAt);
    }
}
