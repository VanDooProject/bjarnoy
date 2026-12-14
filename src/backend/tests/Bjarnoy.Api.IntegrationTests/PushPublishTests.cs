using System.Net;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The push stream replaces the HUD's safety polls, so every command that changes what a player sees must publish the
/// matching invalidation (docs/tech/backend.md, "Push stream"). One test per mutating settlement and army endpoint; the
/// trade, report and founding-convoy ones live next to their suites' set-ups.
/// </summary>
public sealed class PushPublishTests : IAsyncLifetime
{
    private const string OwnerId = "ulf-player";

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    private static readonly (int Dq, int Dr)[] NeighbourOffsets = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)];

    private sealed record Scene(HttpClient Client, Guid WorldId, SettlementResponse Settlement, IReadOnlyList<HexCoord> Grass);

    /// <summary>A founded settlement (the client carries its owner id) holding 20 axemen and plenty of stock, and its walkable neighbour hexes.</summary>
    private async Task<Scene> SetUpAsync(bool generousStock = true)
    {
        var client = _factory.CreateClient();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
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
            if (generousStock)
            {
                (await db.PlacedBuildings.SingleAsync(b => b.SettlementId == settlement.Id && b.Type == BuildingType.Longhouse, Ct)).Level = 10;
                var entity = await db.Settlements.SingleAsync(s => s.Id == settlement.Id, Ct);
                entity.StockWood = entity.StockStone = entity.StockFood = entity.StockIron = 100_000;
                entity.CapacityWood = entity.CapacityStone = entity.CapacityFood = entity.CapacityIron = 200_000;
                db.UnitStacks.Add(new UnitStackEntity { SettlementId = settlement.Id, SpotQ = settlement.Q, SpotR = settlement.R, UnitType = UnitType.Axeman, Count = 20 });
            }

            await db.SaveChangesAsync(Ct);
            return 0;
        });

        return new Scene(client, world.Id, settlement, grass);
    }

    private async Task<T> WithDbAsync<T>(Func<WorldDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<WorldDbContext>());
    }

    /// <summary>Places a finished building on a hex straight in the database, for the commands that need one standing.</summary>
    private Task PlaceAsync(Scene scene, HexCoord hex, BuildingType type, int level) => WithDbAsync(async db =>
    {
        db.PlacedBuildings.Add(new PlacedBuildingEntity { SettlementId = scene.Settlement.Id, Q = hex.Q, R = hex.R, Type = type, Level = level });
        await db.SaveChangesAsync(Ct);
        return 0;
    });

    private void AssertPublished(Scene scene, params PushKind[] kinds)
    {
        var published = _factory.Events.KindsFor(scene.WorldId, OwnerId);
        foreach (var kind in kinds)
        {
            Assert.Contains(kind, published);
        }
    }

    private void AssertNothingPublished(Scene scene) =>
        Assert.True(
            _factory.Events.Published.All(e => e.WorldId != scene.WorldId),
            "Published: " + string.Join(", ", _factory.Events.Published.Select(e => $"{e.OwnerId ?? "*"}:{e.Kind}")));

    private static HexPointRequest Point(HexCoord hex) => new(hex.Q, hex.R);

    // ------------------------------------------------------------- settlement

    [Fact]
    public async Task Founding_tells_the_founder_and_the_subscribers_of_its_island()
    {
        using var client = _factory.CreateClient();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];
        _factory.Events.Clear();

        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", OwnerId), Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var owner = _factory.Events.KindsFor(world.Id, OwnerId);
        Assert.Contains(PushKind.Settlement, owner);
        Assert.Contains(PushKind.Renown, owner);
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(world.Id, island.Id));
    }

    [Fact]
    public async Task The_endboss_trigger_tells_the_whole_world_to_resync()
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            await db.Worlds.Where(w => w.Id == world.Id)
                .ExecuteUpdateAsync(u => u.SetProperty(w => w.EndbossAt, _factory.Time.GetUtcNow().AddHours(-1)), Ct);
        }

        _factory.Events.Clear();
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var fired = await scope.ServiceProvider.GetRequiredService<WorldService>().TriggerDueEndbossesAsync(Ct);
            Assert.Contains(fired, w => w.Id == world.Id);
        }

        Assert.Contains(PushKind.Resync, _factory.Events.BroadcastsIn(world.Id));
    }

    [Fact]
    public async Task Queueing_a_build_and_cancelling_it_each_tell_the_owner()
    {
        var scene = await SetUpAsync();
        _factory.Events.Clear();

        var queued = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
        var order = await queued.ReadStrictAsync<BuildOrderResponse>(Ct);
        AssertPublished(scene, PushKind.Settlement);

        _factory.Events.Clear();
        var cancelled = await scene.Client.PostAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds/{order.Id}/cancel", null, Ct);
        Assert.Equal(HttpStatusCode.NoContent, cancelled.StatusCode);
        AssertPublished(scene, PushKind.Settlement);
    }

    [Fact]
    public async Task Razing_a_building_tells_the_owner()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.ReindeerHerder, 1);
        _factory.Events.Clear();

        var response = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/razes", new RazeBuildingRequest(scene.Grass[0].Q, scene.Grass[0].R), Ct);

        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync(Ct));
        AssertPublished(scene, PushKind.Settlement, PushKind.Renown);
    }

    [Fact]
    public async Task Training_units_and_cancelling_the_order_each_tell_the_owner()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.Barracks, 1);
        _factory.Events.Clear();

        var trained = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/units",
            new TrainUnitsRequest("thrall", 2, scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, trained.StatusCode);
        var order = Assert.Single((await trained.ReadStrictAsync<TrainUnitsResponse>(Ct)).Orders);
        AssertPublished(scene, PushKind.Settlement);

        _factory.Events.Clear();
        var cancelled = await scene.Client.PostAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/units/{order.Id}/cancel", null, Ct);
        Assert.True(cancelled.IsSuccessStatusCode, await cancelled.Content.ReadAsStringAsync(Ct));
        AssertPublished(scene, PushKind.Settlement);
    }

    [Fact]
    public async Task Renaming_tells_the_owner_and_the_island_which_lists_settlement_names()
    {
        var scene = await SetUpAsync(generousStock: false);
        _factory.Events.Clear();

        var response = await scene.Client.PutJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/name", new RenameSettlementRequest("Nyborg"), Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        AssertPublished(scene, PushKind.Settlement);
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
    }

    [Fact]
    public async Task Holding_a_feast_tells_the_owner()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.TownSquare, 3);
        _factory.Events.Clear();

        var response = await scene.Client.PostAsync($"/api/v1/settlements/{scene.Settlement.Id}/feast", null, Ct);

        Assert.True(response.StatusCode == HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync(Ct));
        AssertPublished(scene, PushKind.Settlement);
    }

    [Fact]
    public async Task Claiming_a_quest_tells_the_owner()
    {
        var scene = await SetUpAsync();
        await WithDbAsync(async db =>
        {
            (await db.PlacedBuildings.SingleAsync(b => b.SettlementId == scene.Settlement.Id && b.Type == BuildingType.Longhouse, Ct)).Level = 2;
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        _factory.Events.Clear();

        var response = await scene.Client.PostAsync($"/api/v1/settlements/{scene.Settlement.Id}/quests/longhouse2/claim", null, Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        AssertPublished(scene, PushKind.Settlement);
    }

    [Fact]
    public async Task Slotting_and_unslotting_a_rune_each_tell_the_owner()
    {
        var scene = await SetUpAsync();
        await PlaceAsync(scene, scene.Grass[0], BuildingType.ShrineOfThor, 1);
        var runeId = await WithDbAsync(async db =>
        {
            var rune = new RuneInstanceEntity { SettlementId = scene.Settlement.Id, Type = RuneType.Fehu, Rarity = RuneRarity.Carved };
            db.Runes.Add(rune);
            await db.SaveChangesAsync(Ct);
            return rune.Id;
        });
        _factory.Events.Clear();

        var slotted = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/runes/{runeId}/slot", new SlotRuneRequest(scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.OK, slotted.StatusCode);
        AssertPublished(scene, PushKind.Settlement);

        _factory.Events.Clear();
        var unslotted = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/runes/{runeId}/unslot", new { }, Ct);
        Assert.Equal(HttpStatusCode.OK, unslotted.StatusCode);
        AssertPublished(scene, PushKind.Settlement);
    }

    [Fact]
    public async Task Reading_a_settlement_with_nothing_due_publishes_nothing()
    {
        // A refetch triggered by an event must not publish again, or the client would refetch forever.
        var scene = await SetUpAsync(generousStock: false);
        _factory.Events.Clear();

        // Long enough for the stock to fill up and stop growing, which is the case that must not keep writing.
        _factory.Time.Advance(TimeSpan.FromDays(30));
        await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct);
        _factory.Events.Clear();

        for (var i = 0; i < 3; i++)
        {
            _factory.Time.Advance(TimeSpan.FromMinutes(7));
            Assert.Equal(HttpStatusCode.OK, (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct)).StatusCode);
            Assert.Equal(HttpStatusCode.OK, (await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}/armies", Ct)).StatusCode);
        }

        AssertNothingPublished(scene);
    }

    [Fact]
    public async Task A_finished_build_found_by_a_read_tells_the_owner_once()
    {
        var scene = await SetUpAsync();
        var queued = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
        _factory.Time.Advance(TimeSpan.FromHours(2));
        _factory.Events.Clear();

        await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct);
        AssertPublished(scene, PushKind.Settlement);

        _factory.Events.Clear();
        await scene.Client.GetAsync($"/api/v1/settlements/{scene.Settlement.Id}", Ct);
        AssertNothingPublished(scene);
    }

    // ----------------------------------------------------------------- what the world list shows

    private async Task ChangeBuildingAsync(Scene scene, HexCoord hex, Action<PlacedBuildingEntity> change)
    {
        await WithDbAsync(async db =>
        {
            // The settlement is tracked with its buildings, as every writer of a settlement loads it.
            var settlement = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            change(settlement.Buildings.Single(b => b.Q == hex.Q && b.R == hex.R));
            await db.SaveChangesAsync(Ct);
            return 0;
        });
    }

    [Fact]
    public async Task A_building_that_appears_changes_level_or_goes_tells_the_owner_and_the_world_list()
    {
        var scene = await SetUpAsync();
        var hex = scene.Grass[0];

        _factory.Events.Clear();
        await PlaceAsync(scene, hex, BuildingType.Farm, 1);
        AssertPublished(scene, PushKind.WorldSettlements);
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
        Assert.DoesNotContain(PushKind.Camps, _factory.Events.BroadcastsIn(scene.WorldId));

        _factory.Events.Clear();
        await ChangeBuildingAsync(scene, hex, b => b.Level = 2);
        AssertPublished(scene, PushKind.WorldSettlements);
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));

        _factory.Events.Clear();
        await WithDbAsync(async db =>
        {
            var settlement = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            db.PlacedBuildings.Remove(settlement.Buildings.Single(b => b.Q == hex.Q && b.R == hex.R));
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        AssertPublished(scene, PushKind.WorldSettlements);
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
    }

    [Fact]
    public async Task A_change_of_a_building_that_the_world_list_does_not_show_publishes_nothing()
    {
        var scene = await SetUpAsync();
        var hex = scene.Grass[0];
        await PlaceAsync(scene, hex, BuildingType.Farm, 1);
        _factory.Events.Clear();

        await ChangeBuildingAsync(scene, hex, b => b.OutsideRealmSince = _factory.Time.GetUtcNow());

        AssertNothingPublished(scene);
    }

    [Fact]
    public async Task A_tower_or_longhouse_that_changes_also_tells_its_island_about_its_camps()
    {
        var scene = await SetUpAsync();
        var hex = scene.Grass[0];

        _factory.Events.Clear();
        await PlaceAsync(scene, hex, BuildingType.Tower, 1);
        Assert.Contains(PushKind.Camps, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
        Assert.DoesNotContain(PushKind.Camps, _factory.Events.BroadcastsIn(scene.WorldId));

        _factory.Events.Clear();
        await ChangeBuildingAsync(scene, hex, b => b.Level = 2);
        Assert.Contains(PushKind.Camps, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
        Assert.DoesNotContain(PushKind.Camps, _factory.Events.BroadcastsIn(scene.WorldId));

        _factory.Events.Clear();
        await WithDbAsync(async db =>
        {
            var settlement = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            settlement.Buildings.Single(b => b.Type == BuildingType.Longhouse).Level = 9;
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        Assert.Contains(PushKind.Camps, _factory.Events.IslandBroadcastsIn(scene.WorldId, scene.Settlement.IslandId));
        Assert.DoesNotContain(PushKind.Camps, _factory.Events.BroadcastsIn(scene.WorldId));
    }

    [Fact]
    public async Task A_longhouse_that_changes_level_moves_the_trade_radius_and_tells_the_world_about_the_trade_board()
    {
        var scene = await SetUpAsync();
        _factory.Events.Clear();

        await WithDbAsync(async db =>
        {
            var settlement = await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            settlement.Buildings.Single(b => b.Type == BuildingType.Longhouse).Level = 9;
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        Assert.Contains(PushKind.Trade, _factory.Events.BroadcastsIn(scene.WorldId));

        // Another building does not move it.
        var hex = scene.Grass[0];
        await PlaceAsync(scene, hex, BuildingType.Farm, 1);
        _factory.Events.Clear();
        await ChangeBuildingAsync(scene, hex, b => b.Level = 2);
        Assert.DoesNotContain(PushKind.Trade, _factory.Events.BroadcastsIn(scene.WorldId));
    }

    [Fact]
    public async Task A_build_order_that_appears_starts_or_goes_tells_its_owner_about_the_world_list()
    {
        var scene = await SetUpAsync();
        _factory.Events.Clear();

        var queued = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", scene.Grass[0].Q, scene.Grass[0].R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);
        var order = await queued.ReadStrictAsync<BuildOrderResponse>(Ct);
        AssertPublished(scene, PushKind.WorldSettlements);

        _factory.Events.Clear();
        await WithDbAsync(async db =>
        {
            var settlement = await db.Settlements.Include(s => s.Queue).SingleAsync(s => s.Id == scene.Settlement.Id, Ct);
            settlement.Queue.Single(o => o.Id == order.Id).StartedAt = _factory.Time.GetUtcNow().AddMinutes(1);
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        AssertPublished(scene, PushKind.WorldSettlements);

        _factory.Events.Clear();
        var cancelled = await scene.Client.PostAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/builds/{order.Id}/cancel", null, Ct);
        Assert.Equal(HttpStatusCode.NoContent, cancelled.StatusCode);
        AssertPublished(scene, PushKind.WorldSettlements);
    }

    // ----------------------------------------------------------------- armies

    private async Task<HexCoord> FarHexAsync(Scene scene)
    {
        var home = new HexCoord(scene.Settlement.Q, scene.Settlement.R);
        return await WithDbAsync(async db =>
        {
            var world = await db.Worlds.SingleAsync(w => w.Id == scene.WorldId, Ct);
            var sampler = await WorldTerrain.SamplerAsync(db, world, Ct);
            return Enumerable.Range(-4, 9)
                .SelectMany(dr => Enumerable.Range(-4, 9).Select(dq => new HexCoord(home.Q + dq, home.R + dr)))
                .Where(h => h.DistanceTo(home) == 4 && sampler.TerrainAt(h) == Terrain.Grass)
                .First(h => HexPathfinder.FindPath(home, h, sampler.TerrainAt, true) is { Count: > 0 });
        });
    }

    private async Task<ArmyResponse> DispatchAsync(Scene scene, HexCoord to, int count = 10)
    {
        var response = await scene.Client.PostJsonAsync(
            $"/api/v1/settlements/{scene.Settlement.Id}/armies",
            new DispatchArmyRequest([new(await scene.Client.SpotOfAsync(scene.Settlement.Id, Ct), [new UnitCountRequest("axeman", count)])], null, Point(to), 100),
            Ct);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return await response.ReadStrictAsync<ArmyResponse>(Ct);
    }

    [Fact]
    public async Task Dispatching_an_army_tells_the_owner_about_armies_and_the_garrison()
    {
        var scene = await SetUpAsync();
        var to = await FarHexAsync(scene);
        _factory.Events.Clear();

        await DispatchAsync(scene, to);

        AssertPublished(scene, PushKind.Armies, PushKind.Settlement);
    }

    [Fact]
    public async Task Recalling_and_halting_an_army_each_tell_the_owner()
    {
        var scene = await SetUpAsync();
        var to = await FarHexAsync(scene);
        var army = await DispatchAsync(scene, to);
        _factory.Time.Advance((army.Movement!.ArrivesAt - army.Movement.DepartedAt) * 0.4);

        _factory.Events.Clear();
        var halted = await scene.Client.PostAsync($"/api/v1/armies/{army.Id}/halt", null, Ct);
        Assert.Equal(HttpStatusCode.OK, halted.StatusCode);
        AssertPublished(scene, PushKind.Armies);

        var second = await DispatchAsync(scene, to);
        _factory.Time.Advance((second.Movement!.ArrivesAt - second.Movement.DepartedAt) * 0.3);
        _factory.Events.Clear();
        var recalled = await scene.Client.PostAsync($"/api/v1/armies/{second.Id}/recall", null, Ct);
        Assert.Equal(HttpStatusCode.OK, recalled.StatusCode);
        AssertPublished(scene, PushKind.Armies);
    }

    [Fact]
    public async Task A_field_order_that_splits_an_army_tells_the_owner()
    {
        var scene = await SetUpAsync();
        var to = await FarHexAsync(scene);
        var army = await DispatchAsync(scene, to);
        _factory.Time.Advance(TimeSpan.FromHours(1));
        await scene.Client.GetAsync($"/api/v1/armies/{army.Id}", Ct);
        _factory.Events.Clear();

        var response = await scene.Client.PostJsonAsync(
            $"/api/v1/armies/{army.Id}/orders",
            new FieldOrderRequest(null, Point(new HexCoord(scene.Settlement.Q, scene.Settlement.R)), "move", Units: [new UnitCountRequest("axeman", 4)]), Ct);

        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync(Ct));
        AssertPublished(scene, PushKind.Armies);
    }

    [Fact]
    public async Task An_arriving_army_found_by_a_read_tells_the_owner_and_a_second_read_does_not()
    {
        var scene = await SetUpAsync();
        var to = await FarHexAsync(scene);
        var army = await DispatchAsync(scene, to);
        _factory.Time.Advance(TimeSpan.FromDays(2));
        _factory.Events.Clear();

        await scene.Client.GetAsync($"/api/v1/armies/{army.Id}", Ct);
        AssertPublished(scene, PushKind.Armies);

        _factory.Events.Clear();
        await scene.Client.GetAsync($"/api/v1/armies/{army.Id}", Ct);
        AssertNothingPublished(scene);
    }
}
