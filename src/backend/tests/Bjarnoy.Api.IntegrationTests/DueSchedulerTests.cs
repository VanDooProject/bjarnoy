using System.Net;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Trade;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The settlement due scheduler (<c>docs/plans/push-channel-phase2.md</c>, 1a): everything that becomes due in a world is settled
/// and published without anybody reading it. Each test arranges through the API, moves the clock, runs
/// <see cref="SettlementDueService.ProcessWorldAsync"/> with no player read in between and looks at the database and at what was
/// published; running it again must find nothing.
/// </summary>
public sealed class DueSchedulerTests : IAsyncLifetime
{
    private const string OwnerId = "ulf-player";

    private static readonly (int Dq, int Dr)[] NeighbourOffsets = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)];

    private BjarnoyApiFactory Factory { get; set; } = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        Factory = BjarnoyApiFactory.Create();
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

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    private sealed record Scene(HttpClient Client, Guid WorldId, SettlementResponse Settlement, IReadOnlyList<HexCoord> Grass);

    /// <summary>A founded settlement holding 20 axemen and plenty of stock, with its walkable neighbour hexes.</summary>
    private async Task<Scene> SetUpAsync()
    {
        var client = Factory.CreateClient();
        var world = await Factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var settlement = await (await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", OwnerId), Ct))
            .ReadStrictAsync<SettlementResponse>(Ct);
        client.DefaultRequestHeaders.Add("X-Owner-Id", OwnerId);

        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{world.Id}/tiles?qMin={plot.Q - 2}&qMax={plot.Q + 2}&rMin={plot.R - 2}&rMax={plot.R + 2}",
            ApiFixture.StrictJson, Ct);
        var terrain = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);
        var grass = NeighbourOffsets
            .Select(o => new HexCoord(plot.Q + o.Dq, plot.R + o.Dr))
            .Where(h => terrain.TryGetValue((h.Q, h.R), out var t) && t == "grass")
            .ToList();
        Assert.True(grass.Count >= 4, "the start plot needs four walkable neighbours for these tests");

        await WithDbAsync(async db =>
        {
            (await db.PlacedBuildings.SingleAsync(b => b.SettlementId == settlement.Id && b.Type == BuildingType.Longhouse, Ct)).Level = 10;
            var entity = await db.Settlements.SingleAsync(s => s.Id == settlement.Id, Ct);
            entity.StockWood = entity.StockStone = entity.StockFood = entity.StockIron = 100_000;
            entity.CapacityWood = entity.CapacityStone = entity.CapacityFood = entity.CapacityIron = 200_000;
            db.UnitStacks.Add(new UnitStackEntity { SettlementId = settlement.Id, SpotQ = settlement.Q, SpotR = settlement.R, UnitType = UnitType.Axeman, Count = 20 });
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        return new Scene(client, world.Id, settlement, grass);
    }

    private async Task<T> WithDbAsync<T>(Func<WorldDbContext, Task<T>> query)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<WorldDbContext>());
    }

    private Task PlaceAsync(Scene scene, HexCoord hex, BuildingType type, int level) => WithDbAsync(async db =>
    {
        db.PlacedBuildings.Add(new PlacedBuildingEntity { SettlementId = scene.Settlement.Id, Q = hex.Q, R = hex.R, Type = type, Level = level });
        await db.SaveChangesAsync(Ct);
        return 0;
    });

    /// <summary>Settles what is due in <paramref name="worldId"/> now, through the scheduler's own service and no player read.</summary>
    private async Task<int> ProcessAsync(Guid worldId)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<SettlementDueService>().ProcessWorldAsync(worldId, Ct);
    }

    private void AssertPublished(Guid worldId, string ownerId, params PushKind[] kinds)
    {
        var published = Factory.Events.KindsFor(worldId, ownerId);
        foreach (var kind in kinds)
        {
            Assert.Contains(kind, published);
        }
    }

    private void AssertNothingPublished(Guid worldId) =>
        Assert.True(
            Factory.Events.Published.All(e => e.WorldId != worldId),
            "Published: " + string.Join(", ", Factory.Events.Published.Select(e => $"{e.OwnerId ?? "*"}:{e.Kind}")));

    /// <summary>Nothing is due any more: a second pass settles nothing and publishes nothing.</summary>
    private async Task AssertSettledForGoodAsync(Guid worldId)
    {
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(worldId));
        AssertNothingPublished(worldId);
    }

    private DateTimeOffset GameNow(WorldEntity world) => world.ToClock().ToGameTime(Factory.Time.GetUtcNow());

    // ------------------------------------------------------------- orders

    [Fact]
    public async Task A_finished_build_is_settled_and_published_without_anybody_reading_the_settlement()
    {
        var scene = await SetUpAsync();
        var queued = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
        Factory.Time.Advance(TimeSpan.FromHours(2));
        Factory.Events.Clear();

        var settled = await ProcessAsync(scene.WorldId);

        Assert.True(settled >= 1);
        await WithDbAsync(async db =>
        {
            var herder = await db.PlacedBuildings.AsNoTracking()
                .SingleAsync(b => b.SettlementId == scene.Settlement.Id && b.Type == BuildingType.ReindeerHerder, Ct);
            Assert.Equal(1, herder.Level);
            Assert.Empty(await db.BuildOrders.Where(o => o.SettlementId == scene.Settlement.Id).ToListAsync(Ct));
            return 0;
        });
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement, PushKind.Renown, PushKind.WorldSettlements);
        Assert.Contains(PushKind.WorldSettlements, Factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    [Fact]
    public async Task A_finished_upgrade_raises_the_level()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.ReindeerHerder, 1);
        var queued = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
        Factory.Time.Advance(TimeSpan.FromHours(4));
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        Assert.Equal(2, await StoredLevelAsync(scene, scene.Grass[0]));
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    [Fact]
    public async Task A_finished_raze_lowers_the_level_and_pays_the_refund()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.ReindeerHerder, 2);
        var razed = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/razes", new RazeBuildingRequest(scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.True(razed.IsSuccessStatusCode, await razed.Content.ReadAsStringAsync(Ct));
        Factory.Time.Advance(TimeSpan.FromHours(4));
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        Assert.Equal(1, await StoredLevelAsync(scene, scene.Grass[0]));
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    private Task<int?> StoredLevelAsync(Scene scene, HexCoord hex) => WithDbAsync(async db =>
        (int?)(await db.PlacedBuildings.AsNoTracking()
            .Where(b => b.SettlementId == scene.Settlement.Id && b.Q == hex.Q && b.R == hex.R)
            .Select(b => (int?)b.Level)
            .SingleOrDefaultAsync(Ct)));

    [Fact]
    public async Task Training_finishes_one_unit_at_a_time_and_each_is_settled_when_it_is_done()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.Barracks, 1);
        var trained = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/units",
            new TrainUnitsRequest("thrall", 2, scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, trained.StatusCode);
        var perUnit = await WithDbAsync(db => db.TrainingOrders.Where(t => t.SettlementId == scene.Settlement.Id).Select(t => t.PerUnitDuration).SingleAsync(Ct));

        // The first unit: the batch is not done, the unit joins the garrison.
        Factory.Time.Advance(perUnit + TimeSpan.FromSeconds(1));
        Factory.Events.Clear();
        Assert.True(await ProcessAsync(scene.WorldId) >= 1);
        Assert.Equal(1, await ThrallsAsync(scene));
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        Assert.Single(await WithDbAsync(db => db.TrainingOrders.Where(t => t.SettlementId == scene.Settlement.Id).ToListAsync(Ct)));

        // The batch: the second unit joins and the order is gone.
        Factory.Time.Advance(perUnit);
        Factory.Events.Clear();
        Assert.True(await ProcessAsync(scene.WorldId) >= 1);
        Assert.Equal(2, await ThrallsAsync(scene));
        Assert.Empty(await WithDbAsync(db => db.TrainingOrders.Where(t => t.SettlementId == scene.Settlement.Id).ToListAsync(Ct)));
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    private Task<int> ThrallsAsync(Scene scene) => WithDbAsync(db =>
        db.UnitStacks.Where(u => u.SettlementId == scene.Settlement.Id && u.UnitType == UnitType.Thrall).SumAsync(u => u.Count, Ct));

    [Fact]
    public async Task A_feast_ends_by_itself()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.TownSquare, 3);
        var feast = await scene.Client.PostAsync($"/api/v1/settlements/{scene.Settlement.Id}/feast", null, Ct);
        Assert.Equal(HttpStatusCode.Accepted, feast.StatusCode);
        var endsAt = await WithDbAsync(async db => (await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct)).FeastEndsAt);
        Assert.NotNull(endsAt);
        Factory.Time.Advance(endsAt!.Value - GameNow(await WithDbAsync(db => db.Worlds.AsNoTracking().SingleAsync(w => w.Id == scene.WorldId, Ct))) + TimeSpan.FromSeconds(1));
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        var stored = await WithDbAsync(db => db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct));
        Assert.Null(stored.FeastEndsAt);
        Assert.True(stored.PendingFeastRenown > 0);
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement, PushKind.Renown);
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    // ------------------------------------------------------------- starvation

    [Fact]
    public async Task A_settlement_that_runs_out_of_food_starves_by_itself()
    {
        var scene = await SetUpAsync();
        await WithDbAsync(async db =>
        {
            (await db.Settlements.SingleAsync(s => s.Id == scene.Settlement.Id, Ct)).StockFood = 10;
            (await db.UnitStacks.SingleAsync(u => u.SettlementId == scene.Settlement.Id, Ct)).Count = 600;
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        // One read re-rates the settlement for the new garrison; from here on nobody looks.
        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();
        Assert.True((await WithDbAsync(db => db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct))).RateFood < 0);
        Factory.Time.Advance(TimeSpan.FromHours(3));
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        Assert.True(await WithDbAsync(db => db.UnitStacks.Where(u => u.SettlementId == scene.Settlement.Id).SumAsync(u => u.Count, Ct)) < 600);
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    [Fact]
    public async Task A_settlement_that_shares_its_island_with_an_unlinked_one_still_starves_by_itself()
    {
        var scene = await SetUpAsync();
        var peer = await AddLinkedSettlementAsync(scene, gap: 3);
        await AssertUnlinkedAsync(scene, peer);
        await WithDbAsync(async db =>
        {
            (await db.Settlements.SingleAsync(s => s.Id == scene.Settlement.Id, Ct)).StockFood = 10;
            (await db.UnitStacks.SingleAsync(u => u.SettlementId == scene.Settlement.Id, Ct)).Count = 600;
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();
        Assert.True((await WithDbAsync(db => db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct))).RateFood < 0);
        Factory.Time.Advance(TimeSpan.FromHours(3));
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        Assert.True(await WithDbAsync(db => db.UnitStacks.Where(u => u.SettlementId == scene.Settlement.Id).SumAsync(u => u.Count, Ct)) < 600);
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    [Fact]
    public async Task A_peer_that_was_settled_later_does_not_leave_an_item_that_is_due_again_right_after_it_was_settled()
    {
        var scene = await SetUpAsync();
        var peer = await AddLinkedSettlementAsync(scene, gap: 3);
        await AssertUnlinkedAsync(scene, peer);
        await WithDbAsync(async db =>
        {
            (await db.Settlements.SingleAsync(s => s.Id == scene.Settlement.Id, Ct)).StockFood = 10;
            (await db.UnitStacks.SingleAsync(u => u.SettlementId == scene.Settlement.Id, Ct)).Count = 600;
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();

        // The peer was written 30 minutes after the starving settlement: at the starving one's SettledAt it is not a member yet.
        await WithDbAsync(async db =>
        {
            var starving = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            (await db.Settlements.SingleAsync(s => s.Id == peer, Ct)).SettledAt = starving.SettledAt.AddMinutes(30);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        Factory.Time.Advance(TimeSpan.FromHours(3));

        // Nothing links the two, so no linked item may be indexed, least of all one due at the peer's own SettledAt (the instant
        // it joins a store loaded at the starving one's SettledAt): that instant is past and settling never moves it.
        await using var scope = Factory.Services.CreateAsyncScope();
        var source = scope.ServiceProvider.GetRequiredService<SettlementDueSource>();
        Assert.DoesNotContain(await source.ScanAsync(scene.WorldId, null, Factory.Time.GetUtcNow(), Ct), i => i.Kind == SettlementDueKinds.Linked);

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        var world = await scope.ServiceProvider.GetRequiredService<WorldDbContext>().Worlds.AsNoTracking().SingleAsync(w => w.Id == scene.WorldId, Ct);
        var now = GameNow(world);
        Assert.DoesNotContain(await source.ScanAsync(scene.WorldId, null, now, Ct), i => i.DueAt <= now);
    }

    /// <summary>The two settlements share their island but not a store.</summary>
    private async Task AssertUnlinkedAsync(Scene scene, Guid peer)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var session = await scope.ServiceProvider.GetRequiredService<LinkedGroupLoader>().LoadAsync(scene.Settlement.Id, ct: Ct);
        Assert.NotNull(session);
        Assert.Equal(2, session.Store.MemberIds.Count);
        Assert.Single(session.Store.ComponentOf(scene.Settlement.Id));
        Assert.Single(session.Store.ComponentOf(peer));
    }

    [Fact]
    public async Task A_linked_realm_starves_when_its_pooled_food_runs_out()
    {
        var scene = await SetUpAsync();
        var second = await AddLinkedSettlementAsync(scene);
        await WithDbAsync(async db =>
        {
            var members = await db.Settlements.Where(s => s.WorldId == scene.WorldId).ToListAsync(Ct);
            foreach (var member in members)
            {
                member.StockFood = 5;
            }

            (await db.UnitStacks.SingleAsync(u => u.SettlementId == scene.Settlement.Id, Ct)).Count = 800;
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        // One read settles and re-rates the group; from here on nobody looks.
        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();
        var rates = await WithDbAsync(db => db.Settlements.AsNoTracking().Where(s => s.WorldId == scene.WorldId).Select(s => s.RateFood).ToListAsync(Ct));
        Assert.True(rates.Sum() < 0, $"pooled food rate {rates.Sum()}");
        Assert.Equal(2, rates.Count);
        Factory.Time.Advance(TimeSpan.FromHours(3));
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        Assert.True(await WithDbAsync(db => db.UnitStacks.Where(u => u.SettlementId == scene.Settlement.Id).SumAsync(u => u.Count, Ct)) < 800);
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        _ = second;
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    /// <summary>A second settlement of the same player whose longhouse disc touches the first one's: they share one store.</summary>
    private async Task<Guid> AddLinkedSettlementAsync(Scene scene, int gap = 0)
    {
        return await WithDbAsync(async db =>
        {
            var first = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            var world = await db.Worlds.SingleAsync(w => w.Id == scene.WorldId, Ct);
            var sampler = await WorldTerrain.SamplerAsync(db, world, Ct);
            var rivers = await WorldRivers.IndexAsync(db, scene.WorldId, Ct);
            bool Plain(HexCoord c) => sampler.TerrainAt(c) is Terrain.Grass or Terrain.Sand or Terrain.Forest && !rivers.IsRiver(c);

            // The first longhouse is level 10 now (the scene's stock needs it); the second one's disc must touch that disc.
            var centre = new HexCoord(first.CentreQ, first.CentreR);
            var reach = Settlement.ClaimRadiusForLonghouseLevel(10);
            var distance = reach + Settlement.ClaimRadiusForLonghouseLevel(1) + 1 + gap;
            var newestCentre = centre.WithinRadius(distance)
                .Where(h => centre.DistanceTo(h) == distance && Plain(h))
                .OrderBy(h => h.Q).ThenBy(h => h.R)
                .First();

            var speed = world.SpeedFactor;
            var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 1)]);
            var entity = new SettlementEntity
            {
                WorldId = scene.WorldId,
                IslandId = first.IslandId,
                Name = "Lillestad",
                OwnerName = first.OwnerName,
                OwnerId = first.OwnerId,
                UserId = first.UserId,
                FoundedAt = first.FoundedAt.AddMinutes(10),
            };
            entity.ApplyDomain(new Settlement
            {
                Id = entity.Id,
                Name = entity.Name,
                Centre = newestCentre,
                Buildings = [new PlacedBuilding(newestCentre, BuildingType.Longhouse, 1)],
                Resources = ResourcePool.Create(ResourceAmounts.Zero, production * speed, capacity, first.SettledAt),
            });
            db.Settlements.Add(entity);
            await db.SaveChangesAsync(Ct);
            return entity.Id;
        });
    }

    // ------------------------------------------------------------- decay

    [Fact]
    public async Task A_building_outside_the_realm_loses_a_level_when_its_interval_has_passed()
    {
        var scene = await SetUpAsync();
        var centre = new HexCoord(scene.Settlement.Q, scene.Settlement.R);
        var reach = Settlement.ClaimRadiusForLonghouseLevel(10);
        var tower = new HexCoord(centre.Q + reach, centre.R);
        var lumberjack = new HexCoord(centre.Q + reach + 1, centre.R);
        await WithDbAsync(async db =>
        {
            // Back to level 1 so the tower is what chains the lumberjack in.
            (await db.PlacedBuildings.SingleAsync(b => b.SettlementId == scene.Settlement.Id && b.Type == BuildingType.Longhouse, Ct)).Level = 1;
            var settlement = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            reach = Settlement.ClaimRadiusForLonghouseLevel(1);
            tower = new HexCoord(centre.Q + reach, centre.R);
            lumberjack = new HexCoord(centre.Q + reach + 1, centre.R);
            settlement.Buildings.Add(new PlacedBuildingEntity { SettlementId = settlement.Id, Q = tower.Q, R = tower.R, Type = BuildingType.Tower, Level = 5 });
            settlement.Buildings.Add(new PlacedBuildingEntity { SettlementId = settlement.Id, Q = lumberjack.Q, R = lumberjack.R, Type = BuildingType.Lumberjack, Level = 3 });
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();

        // The tower falls and the lumberjack is marked as outside the realm by the next read (what a player would see).
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var razed = await scope.ServiceProvider.GetRequiredService<SettlementService>().RazeBuildingAsync(scene.Settlement.Id, tower, Ct);
            Assert.Equal(AdminEditOutcome.Applied, razed.Outcome);
        }

        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();
        Assert.NotNull(await WithDbAsync(db => db.PlacedBuildings.AsNoTracking().Where(b => b.Type == BuildingType.Lumberjack).Select(b => b.OutsideRealmSince).SingleAsync(Ct)));

        Factory.Time.Advance(BuildingCatalogue.DecayInterval(BuildingType.Lumberjack) * 1.5);
        Factory.Events.Clear();

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);

        Assert.Equal(2, await StoredLevelAsync(scene, lumberjack));
        AssertPublished(scene.WorldId, OwnerId, PushKind.Settlement);
        Assert.Contains(PushKind.WorldSettlements, Factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
        await AssertSettledForGoodAsync(scene.WorldId);
    }

    // ------------------------------------------------------------- trade

    private sealed record TradeScene(Guid WorldId, HttpClient Client, SettlementResponse Poster, string PosterOwner, Guid Acceptor, string AcceptorOwner, TradeOfferResponse Offer);

    private static void SetOwner(HttpClient client, string ownerId)
    {
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
    }

    /// <summary>Two settlements in one world and an open offer of the first (wood 200 for iron 100).</summary>
    private async Task<TradeScene> SetUpTradeAsync()
    {
        var scene = await SetUpAsync();
        var acceptorOwner = Unique("owner");
        var acceptor = await WithDbAsync(async db =>
        {
            var first = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            var coord = new HexCoord(scene.Settlement.Q + 1, scene.Settlement.R);
            var (production, _) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 5)]);
            var now = Factory.Time.GetUtcNow();
            var entity = new SettlementEntity
            {
                WorldId = scene.WorldId,
                IslandId = first.IslandId,
                Name = Unique("v"),
                OwnerName = "Bera",
                OwnerId = acceptorOwner,
                UserId = SystemUserIds.Abandoned,
                FoundedAt = now,
            };
            entity.ApplyDomain(new Settlement
            {
                Id = entity.Id,
                Name = entity.Name,
                Centre = coord,
                Buildings = [new PlacedBuilding(coord, BuildingType.Longhouse, 5)],
                Resources = ResourcePool.Create(ResourceAmounts.Uniform(1000), production, ResourceAmounts.Uniform(10_000), now),
            });
            db.Settlements.Add(entity);
            await db.SaveChangesAsync(Ct);
            return entity.Id;
        });

        var offer = await (await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false), Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);
        return new TradeScene(scene.WorldId, scene.Client, scene.Settlement, OwnerId, acceptor, acceptorOwner, offer);
    }

    private async Task AcceptAsync(TradeScene trade)
    {
        SetOwner(trade.Client, trade.AcceptorOwner);
        (await trade.Client.PostJsonAsync($"/api/v1/trade-offers/{trade.Offer.Id}/accept", new AcceptTradeOfferRequest(trade.Acceptor), Ct)).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task Both_legs_of_a_trade_are_delivered_when_the_carts_arrive_and_the_second_completes_the_trade()
    {
        var trade = await SetUpTradeAsync();
        await AcceptAsync(trade);

        // Separate the two arrivals so that the legs are settled one after the other.
        var shipments = await WithDbAsync(async db =>
        {
            var rows = await db.Shipments.Where(s => s.OfferId == trade.Offer.Id).ToListAsync(Ct);
            var toPoster = rows.Single(s => s.ToSettlementId == trade.Poster.Id);
            toPoster.ArrivesAt += TimeSpan.FromMinutes(30);
            await db.SaveChangesAsync(Ct);
            return rows.Select(s => (s.Id, s.ToSettlementId, s.ArrivesAt)).ToList();
        });
        var first = shipments.Single(s => s.ToSettlementId == trade.Acceptor);
        var second = shipments.Single(s => s.ToSettlementId == trade.Poster.Id);
        var acceptorWoodBefore = await WithDbAsync(async db => (await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == trade.Acceptor, Ct)).StockWood);

        // First leg: the poster's wood reaches the acceptor.
        var world = await WithDbAsync(db => db.Worlds.AsNoTracking().SingleAsync(w => w.Id == trade.WorldId, Ct));
        Factory.Time.Advance(first.ArrivesAt - GameNow(world) + TimeSpan.FromSeconds(1));
        Factory.Events.Clear();
        Assert.Equal(1, await ProcessAsync(trade.WorldId));

        Assert.NotNull(await DeliveredAtAsync(first.Id));
        Assert.Null(await DeliveredAtAsync(second.Id));
        Assert.True((await WithDbAsync(db => db.Settlements.AsNoTracking().SingleAsync(s => s.Id == trade.Acceptor, Ct))).StockWood >= acceptorWoodBefore + 199);
        Assert.Equal(TradeOfferState.Accepted, await OfferStateAsync(trade.Offer.Id));
        AssertPublished(trade.WorldId, trade.AcceptorOwner, PushKind.Trade, PushKind.Settlement);
        AssertPublished(trade.WorldId, trade.PosterOwner, PushKind.Trade);

        // Second leg: the acceptor's iron reaches the poster; with it the trade is complete and both are told in their reports.
        Factory.Time.Advance(TimeSpan.FromMinutes(31));
        Factory.Events.Clear();
        Assert.Equal(1, await ProcessAsync(trade.WorldId));

        Assert.NotNull(await DeliveredAtAsync(second.Id));
        Assert.Equal(TradeOfferState.Delivered, await OfferStateAsync(trade.Offer.Id));
        Assert.Equal(1, await WithDbAsync(db => db.TradeReports.CountAsync(r => r.OfferId == trade.Offer.Id, Ct)));
        AssertPublished(trade.WorldId, trade.PosterOwner, PushKind.Trade, PushKind.Settlement, PushKind.Reports);
        AssertPublished(trade.WorldId, trade.AcceptorOwner, PushKind.Reports);
        await AssertSettledForGoodAsync(trade.WorldId);
    }

    [Fact]
    public async Task A_cart_whose_destination_is_gone_loses_its_cargo_when_it_arrives_without_the_sender_reading()
    {
        var trade = await SetUpTradeAsync();
        await AcceptAsync(trade);

        // The acceptor's settlement is gone: the poster's cart keeps walking to a receiver that is null now.
        var lost = await WithDbAsync(async db =>
        {
            var shipment = await db.Shipments.SingleAsync(s => s.OfferId == trade.Offer.Id && s.ToSettlementId == trade.Acceptor, Ct);
            shipment.ToSettlementId = null;
            await db.SaveChangesAsync(Ct);
            return (shipment.Id, shipment.ArrivesAt);
        });
        var world = await WithDbAsync(db => db.Worlds.AsNoTracking().SingleAsync(w => w.Id == trade.WorldId, Ct));

        // Not there yet: nothing happens.
        Factory.Time.Advance(lost.ArrivesAt - GameNow(world) - TimeSpan.FromMinutes(1));
        Assert.Equal(0, await ProcessAsync(trade.WorldId));
        Assert.Null(await DeliveredAtAsync(lost.Id));

        Factory.Time.Advance(TimeSpan.FromMinutes(2));
        Factory.Events.Clear();
        Assert.True(await ProcessAsync(trade.WorldId) >= 1);

        Assert.Equal(lost.ArrivesAt, await DeliveredAtAsync(lost.Id));
        AssertPublished(trade.WorldId, trade.PosterOwner, PushKind.Trade);
        await AssertSettledForGoodAsync(trade.WorldId);
    }

    private Task<DateTimeOffset?> DeliveredAtAsync(Guid shipmentId) => WithDbAsync(async db =>
        (await db.Shipments.AsNoTracking().SingleAsync(s => s.Id == shipmentId, Ct)).DeliveredAt);

    private Task<TradeOfferState> OfferStateAsync(Guid offerId) => WithDbAsync(async db =>
        (await db.TradeOffers.AsNoTracking().SingleAsync(o => o.Id == offerId, Ct)).State);

    [Fact]
    public async Task An_open_offer_expires_by_itself_and_its_escrow_goes_back()
    {
        var trade = await SetUpTradeAsync();
        var world = await WithDbAsync(db => db.Worlds.AsNoTracking().SingleAsync(w => w.Id == trade.WorldId, Ct));

        // The escrow is left out of the poster's stock, which is then empty, so the refund is what the stock shows afterwards.
        await WithDbAsync(async db =>
        {
            (await db.TradeOffers.SingleAsync(o => o.Id == trade.Offer.Id, Ct)).ExpiresAt = GameNow(world) + TimeSpan.FromSeconds(30);
            var settlement = await db.Settlements.SingleAsync(s => s.Id == trade.Poster.Id, Ct);
            settlement.StockWood = 0;
            settlement.SettledAt = GameNow(world);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        Factory.Time.Advance(TimeSpan.FromSeconds(31));
        Factory.Events.Clear();

        Assert.Equal(1, await ProcessAsync(trade.WorldId));

        Assert.Equal(TradeOfferState.Expired, await OfferStateAsync(trade.Offer.Id));
        var woodAfter = (await WithDbAsync(db => db.Settlements.AsNoTracking().SingleAsync(s => s.Id == trade.Poster.Id, Ct))).StockWood;
        Assert.True(woodAfter >= 200, $"escrow not refunded: stock is {woodAfter}");
        AssertPublished(trade.WorldId, trade.PosterOwner, PushKind.Trade, PushKind.Settlement);
        Assert.Contains(PushKind.Trade, Factory.Events.BroadcastsIn(trade.WorldId));
        await AssertSettledForGoodAsync(trade.WorldId);
    }

    // ------------------------------------------------------------- camps

    private async Task<(Camp Camp, WorldEntity World, Guid IslandId)> SeedCampStateAsync(Guid worldId, Func<Camp, DateTimeOffset, CampStateEntity> state)
    {
        return await WithDbAsync(async db =>
        {
            var world = await db.Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct);
            var islands = await db.Islands.AsNoTracking().Where(i => i.WorldId == worldId && !i.IsWasted)
                .Select(i => new { i.Id, i.Camps }).ToListAsync(Ct);
            var (islandId, camp) = islands
                .SelectMany(i => i.Camps.Select(c => (IslandId: i.Id, Camp: new Camp(new HexCoord(c.Q, c.R), c.Family, c.Level, (TileOrientation)c.Orientation))))
                .First(c => !c.Camp.IsEndgame && !c.Camp.IsWater);
            var row = state(camp, GameNow(world));
            row.IslandId = islandId;
            row.WorldId = worldId;
            row.Q = camp.Coord.Q;
            row.R = camp.Coord.R;
            db.CampStates.Add(row);
            await db.SaveChangesAsync(Ct);
            return (camp, world, islandId);
        });
    }

    private DueEngine<SettlementDueSource> Engine => Factory.Services.GetRequiredService<DueEngine<SettlementDueSource>>();

    [Fact]
    public async Task A_camp_that_regrows_a_beast_or_ends_its_calm_is_announced_to_the_world_and_the_bus_folds_the_bursts()
    {
        var world = await Factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var (camp, _, islandId) = await SeedCampStateAsync(world.Id, (camp, now) => new CampStateEntity
        {
            Young = 0,
            Adult = 1,
            Alpha = 0,
            SnapshotAt = now,
            CalmUntil = now + TimeSpan.FromHours(3),
        });
        var seeded = await WithDbAsync(db => db.CampStates.AsNoTracking().SingleAsync(s => s.WorldId == world.Id, Ct));
        var bus = Factory.Services.GetRequiredService<IEventBus>();
        using var watcher = bus.Subscribe(world.Id, "watcher", new HashSet<Guid> { islandId });

        // The scheduler indexes the camp (nothing is due yet) and sleeps until its next beast.
        var indexed = await Engine.IterateAsync(Ct);
        Assert.Equal(0, indexed.Processed);
        var state = seeded.ToDomain();
        var nextAt = state.NextChangeAt(camp, state.SnapshotAt, insideRealm: false)!.Value;
        Assert.True(indexed.Delay <= TimeSpan.FromSeconds(30));

        // The beast grows: the camps of the world are announced, once, and the loop knows the next step.
        Factory.Time.Advance(nextAt - state.SnapshotAt);
        Factory.Events.Clear();
        var woke = await Engine.IterateAsync(Ct);
        Assert.Equal(1, woke.Processed);
        Assert.Equal([PushKind.Camps], Factory.Events.IslandBroadcastsIn(world.Id, islandId));
        Assert.Empty(Factory.Events.BroadcastsIn(world.Id));

        // What the scheduler publishes goes through the bus' throttle: the first camps event reached the watcher at once, the ones
        // that follow inside the 30 s window come as one, when the window is over.
        await using var events = watcher.ReadAllAsync(Ct).GetAsyncEnumerator(Ct);
        Assert.True(await events.MoveNextAsync());
        Assert.Equal(PushKind.Camps, events.Current.Kind);
        bus.Publish(new PushEvent(world.Id, null, PushKind.Camps, IslandId: islandId));
        bus.Publish(new PushEvent(world.Id, null, PushKind.Camps, IslandId: islandId));
        var held = events.MoveNextAsync().AsTask();
        await Task.Delay(200, Ct);
        Assert.False(held.IsCompleted);

        Factory.Time.Advance(InProcessEventBus.CampsWindow);
        Assert.True(await held.WaitAsync(TimeSpan.FromSeconds(10), Ct));
        Assert.Equal(PushKind.Camps, events.Current.Kind);
    }

    [Fact]
    public async Task A_camp_that_is_fully_grown_announces_the_end_of_its_calm()
    {
        var world = await Factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var (_, _, grownIsland) = await SeedCampStateAsync(world.Id, (camp, now) =>
        {
            var full = CampGarrison.Full(camp, camp.Level);
            return new CampStateEntity
            {
                Young = full.Young,
                Adult = full.Adult,
                Alpha = full.Alpha,
                SnapshotAt = now,
                CalmUntil = now + TimeSpan.FromHours(2),
            };
        });

        Assert.Equal(0, (await Engine.IterateAsync(Ct)).Processed);
        Factory.Time.Advance(TimeSpan.FromHours(2) + TimeSpan.FromSeconds(1));
        Factory.Events.Clear();

        Assert.Equal(1, (await Engine.IterateAsync(Ct)).Processed);
        Assert.Contains(PushKind.Camps, Factory.Events.IslandBroadcastsIn(world.Id, grownIsland));

        // The scheduler's own announcement does not wake the schedulers: it already holds the camp's replacement.
        Assert.All(Factory.Events.Published.Where(e => e.WorldId == world.Id && e.Kind == PushKind.Camps), e => Assert.False(e.Nudge));

        Factory.Events.Clear();
        Assert.Equal(0, (await Engine.IterateAsync(Ct)).Processed);
        AssertNothingPublished(world.Id);
    }

    // ------------------------------------------------------------- paused worlds and races

    [Fact]
    public async Task A_paused_world_settles_nothing_and_the_resume_catches_up()
    {
        var scene = await SetUpAsync();
        var queued = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
        var (startedAt, completesAt) = await WithDbAsync(async db =>
        {
            var order = await db.BuildOrders.AsNoTracking().SingleAsync(o => o.SettlementId == scene.Settlement.Id, Ct);
            return (order.StartedAt!.Value, order.CompletesAt!.Value);
        });

        // Halfway through the build the world is paused, and days go by.
        Factory.Time.Advance((completesAt - startedAt) / 2);
        await SetClockAsync(scene.WorldId, clock => clock.Pause(Factory.Time.GetUtcNow()));
        Factory.Time.Advance(TimeSpan.FromDays(3));
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(scene.WorldId));
        AssertNothingPublished(scene.WorldId);
        Assert.Equal(0, await StoredLevelAsync(scene, scene.Grass[0]) ?? 0);

        // Resumed: the freeze did not count, so the second half of the build is still ahead.
        await SetClockAsync(scene.WorldId, clock => clock.TransitionTo(WorldRunState.Running, Factory.Time.GetUtcNow()));
        Assert.Equal(0, await ProcessAsync(scene.WorldId));
        Assert.Equal(0, await StoredLevelAsync(scene, scene.Grass[0]) ?? 0);

        Factory.Time.Advance(((completesAt - startedAt) / 2) + TimeSpan.FromMinutes(1));
        Assert.True(await ProcessAsync(scene.WorldId) >= 1);
        Assert.Equal(1, await StoredLevelAsync(scene, scene.Grass[0]));
    }

    [Fact]
    public async Task A_locked_world_still_completes_its_work()
    {
        var scene = await SetUpAsync();
        (await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct)).EnsureSuccessStatusCode();
        await SetClockAsync(scene.WorldId, clock => clock.TransitionTo(WorldRunState.Locked, Factory.Time.GetUtcNow()));
        Factory.Time.Advance(TimeSpan.FromHours(2));

        Assert.True(await ProcessAsync(scene.WorldId) >= 1);
        Assert.Equal(1, await StoredLevelAsync(scene, scene.Grass[0]));
    }

    private Task SetClockAsync(Guid worldId, Func<GameClock, GameClock> change) => WithDbAsync(async db =>
    {
        var world = await db.Worlds.SingleAsync(w => w.Id == worldId, Ct);
        world.ApplyClock(change(world.ToClock()));
        await db.SaveChangesAsync(Ct);
        return 0;
    });

    [Fact]
    public async Task A_read_that_settles_first_leaves_the_scheduler_nothing_to_do_and_nothing_to_publish()
    {
        var scene = await SetUpAsync();
        (await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct)).EnsureSuccessStatusCode();
        Factory.Time.Advance(TimeSpan.FromHours(2));
        Factory.Events.Clear();

        (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode();
        Assert.Equal(1, Factory.Events.Published.Count(e => e.OwnerId == OwnerId && e.Kind == PushKind.Settlement));

        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(scene.WorldId));
        AssertNothingPublished(scene.WorldId);
        Assert.Equal(1, await StoredLevelAsync(scene, scene.Grass[0]));
    }

    [Fact]
    public async Task A_read_that_beats_the_scheduler_between_its_load_and_its_save_leaves_one_completion_and_one_publish()
    {
        var scene = await SetUpAsync();
        (await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct)).EnsureSuccessStatusCode();
        Factory.Time.Advance(TimeSpan.FromHours(2));
        Factory.Events.Clear();

        // The scheduler has loaded the settlement and is about to save when the player's read settles and commits first.
        Factory.Race.Arm(
            scene.Settlement.Id,
            async () => (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).EnsureSuccessStatusCode(),
            repeat: false);
        var settled = await ProcessAsync(scene.WorldId);
        Factory.Race.Disarm();

        // The read won; the scheduler's retry found nothing due.
        Assert.Equal(1, Factory.Race.Fired);
        Assert.Equal(0, settled);
        Assert.Equal(1, await StoredLevelAsync(scene, scene.Grass[0]));
        Assert.Single(await WithDbAsync(db => db.PlacedBuildings.Where(b => b.SettlementId == scene.Settlement.Id && b.Type == BuildingType.ReindeerHerder).ToListAsync(Ct)));
        Assert.Equal(1, Factory.Events.Published.Count(e => e.OwnerId == OwnerId && e.Kind == PushKind.Settlement));
    }

    [Fact]
    public async Task A_read_and_the_scheduler_at_the_same_time_leave_one_completion_and_one_publish()
    {
        var scene = await SetUpAsync();
        (await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct)).EnsureSuccessStatusCode();
        Factory.Time.Advance(TimeSpan.FromHours(2));
        Factory.Events.Clear();

        var read = scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct);
        var process = ProcessAsync(scene.WorldId);
        await Task.WhenAll(read, process);

        (await read).EnsureSuccessStatusCode();
        Assert.Single(await WithDbAsync(db => db.PlacedBuildings.Where(b => b.SettlementId == scene.Settlement.Id && b.Type == BuildingType.ReindeerHerder).ToListAsync(Ct)));
        Assert.Equal(1, Factory.Events.Published.Count(e => e.OwnerId == OwnerId && e.Kind == PushKind.Settlement));
    }
}
