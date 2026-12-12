using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// What the army scheduler's scenario classes share: a planted world (one hex an hour along r = 0 on a single huge island), the
/// settlements and armies in it, a clock to move, <see cref="ArmyDueService.ProcessWorldAsync"/> without any player read, and what was
/// published.
/// </summary>
public abstract class ArmyScenarioBase : IAsyncLifetime
{
    protected const string Marcher = "marcher-owner";
    protected const string Defender = "defender-owner";

    protected BjarnoyApiFactory Factory { get; private set; } = null!;

    protected static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Switches on what a scenario class needs of the factory before the database is migrated.</summary>
    protected virtual void Configure(BjarnoyApiFactory factory)
    {
    }

    public async ValueTask InitializeAsync()
    {
        Factory = BjarnoyApiFactory.Create();
        Configure(Factory);
        await Factory.MigrateAsync(Ct);
    }

    public async ValueTask DisposeAsync()
    {
        if (Factory is not null)
        {
            await Factory.DisposeAsync();
        }

        GC.SuppressFinalize(this);
    }

    /// <summary>A single huge all-land island, as <c>ArmyStarvationEndpointsTests.LandOptions</c>.</summary>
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

    /// <summary>The planted world: its island, the account of every settlement that is not the marcher's (hostile to it) and the start instant.</summary>
    protected sealed record Plant(Guid WorldId, Guid IslandId, Guid OtherUser, DateTimeOffset Start);

    protected async Task<Plant> PlantWorldAsync(params CampRecord[] camps)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
        var world = new WorldEntity { Name = $"w-{Guid.CreateVersion7():N}", MaxPlayers = 100 };
        world.ApplyGenerationOptions(LandOptions);
        db.Worlds.Add(world);
        var island = new IslandEntity { WorldId = world.Id, Name = "Island", CentreQ = 0, CentreR = 0, Camps = [.. camps] };
        db.Islands.Add(island);
        // Accounts live in the account context; the world rows only carry the user id.
        var other = new UserEntity { UserName = $"u{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"U{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        var accounts = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        accounts.Users.Add(other);
        await accounts.SaveChangesAsync(Ct);
        await db.SaveChangesAsync(Ct);
        return new Plant(world.Id, island.Id, other.Id, Factory.Time.GetUtcNow());
    }

    /// <summary>A settlement with a Longhouse on its centre; the marcher's are anonymous, everybody else's belong to <see cref="Plant.OtherUser"/>.</summary>
    protected SettlementEntity NewSettlement(Plant plant, string ownerId, HexCoord centre, bool longhouse = true)
    {
        var settlement = new SettlementEntity
        {
            WorldId = plant.WorldId,
            IslandId = plant.IslandId,
            Name = $"s-{Guid.CreateVersion7():N}",
            OwnerName = "Owner",
            OwnerId = ownerId,
            UserId = ownerId == Marcher ? SystemUserIds.Abandoned : plant.OtherUser,
            CentreQ = centre.Q,
            CentreR = centre.R,
            SettledAt = plant.Start,
            FoundedAt = plant.Start - TimeSpan.FromDays(1),
            StockFood = 500,
            CapacityFood = 1000,
        };
        if (longhouse)
        {
            settlement.Buildings.Add(new PlacedBuildingEntity { SettlementId = settlement.Id, Q = centre.Q, R = centre.R, Type = BuildingType.Longhouse, Level = 1 });
        }

        return settlement;
    }

    protected static (int Q, int R)[] Line(int from, int to, int r = 0)
    {
        var step = from <= to ? 1 : -1;
        return [.. Enumerable.Range(0, Math.Abs(to - from) + 1).Select(i => (from + (i * step), r))];
    }

    /// <summary>An army on its way out along <paramref name="path"/> at one hex an hour, standing <paramref name="standHours"/> at its end before it turns round.</summary>
    protected ArmyEntity NewArmy(
        SettlementEntity home, (int Q, int R)[] path, (UnitType Unit, int Count)[] units, ArmyMission mission = ArmyMission.Move,
        double provisions = 1_000, double standHours = 100)
    {
        var departedAt = Factory.Time.GetUtcNow();
        List<double> hours = [.. path.Select((_, i) => (double)i)];
        var back = path.Reverse().ToArray();
        return new ArmyEntity
        {
            SettlementId = home.Id,
            HomeSpotQ = home.CentreQ,
            HomeSpotR = home.CentreR,
            Mission = (int)mission,
            AtHome = false,
            Provisions = provisions,
            DepartedAt = departedAt,
            RoutePlannedAt = departedAt,
            Path = [.. path.Select(p => new HexPoint(p.Q, p.R))],
            CumulativeHours = hours,
            EdgeHours = hours,
            ReturnPath = [.. back.Select(p => new HexPoint(p.Q, p.R))],
            ReturnCumulativeHours = hours,
            ReturnEdgeHours = hours,
            TurnAroundAt = departedAt + TimeSpan.FromHours(path.Length - 1 + standHours),
            IsReturning = false,
            Stacks = [.. units.Select(u => new ArmyUnitStackEntity { UnitType = u.Unit, Count = u.Count })],
        };
    }

    protected static DateTimeOffset ArrivesAt(ArmyEntity army) => army.DepartedAt + TimeSpan.FromHours(army.CumulativeHours[^1]);

    /// <summary>Plants accounts; they live in the account context, the world rows only carry their ids.</summary>
    protected async Task SaveUsersAsync(params UserEntity[] users)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var accounts = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        accounts.Users.AddRange(users);
        await accounts.SaveChangesAsync(Ct);
    }

    protected async Task SaveAsync(Action<WorldDbContext> plant)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
        plant(db);
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>Plants <paramref name="settlements"/> and <paramref name="armies"/> (an army's home must be one of the settlements or planted before).</summary>
    protected Task PlantAsync(IEnumerable<SettlementEntity> settlements, params ArmyEntity[] armies) => SaveAsync(db =>
    {
        db.Settlements.AddRange(settlements);
        db.AddArmyRows(armies);
    });

    protected async Task<T> WithDbAsync<T>(Func<WorldDbContext, Task<T>> query)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<WorldDbContext>());
    }

    /// <summary>Settles what is due in <paramref name="worldId"/> now, through the scheduler's own service and no player read.</summary>
    protected virtual async Task<int> ProcessAsync(Guid worldId)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<ArmyDueService>().ProcessWorldAsync(worldId, Ct);
    }

    protected void AssertPublished(Guid worldId, string ownerId, params PushKind[] kinds)
    {
        var published = Factory.Events.KindsFor(worldId, ownerId);
        foreach (var kind in kinds)
        {
            Assert.Contains(kind, published);
        }
    }

    protected void AssertNothingPublished(Guid worldId) =>
        Assert.True(
            Factory.Events.Published.All(e => e.WorldId != worldId),
            "Published: " + string.Join(", ", Factory.Events.Published.Select(e => $"{e.OwnerId ?? "*"}:{e.Kind}")));

    /// <summary>
    /// Moves the clock to <paramref name="dueAt"/>: one second before, the scheduler finds nothing to settle (and says nothing); then it
    /// steps over the instant and forgets what was published.
    /// </summary>
    protected async Task ReachAsync(Guid worldId, DateTimeOffset dueAt)
    {
        Factory.Time.Advance(dueAt - Factory.Time.GetUtcNow() - TimeSpan.FromSeconds(1));
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(worldId));
        AssertNothingPublished(worldId);
        Factory.Time.Advance(TimeSpan.FromSeconds(2));
        Factory.Events.Clear();
    }

    /// <summary>
    /// Everything that was due is settled: a second pass settles nothing and publishes nothing, and the predictor itself finds nothing
    /// that is due now (an item it keeps indexing as due after the settle would be backed off as stuck by the loop).
    /// </summary>
    protected async Task AssertSettledForGoodAsync(Guid worldId)
    {
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(worldId));
        AssertNothingPublished(worldId);

        await using var scope = Factory.Services.CreateAsyncScope();
        var world = await scope.ServiceProvider.GetRequiredService<WorldDbContext>().Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct);
        var now = Factory.Time.GetUtcNow();
        var items = await scope.ServiceProvider.GetRequiredService<ArmyDueSource>().ScanAsync(worldId, null, world.ToClock().ToGameTime(now), Ct);
        Assert.True(items.All(i => i.DueAt > now), "still due: " + string.Join(", ", items.Where(i => i.DueAt <= now).Select(i => $"{i.Kind}@{i.DueAt:O}")));
    }

}
