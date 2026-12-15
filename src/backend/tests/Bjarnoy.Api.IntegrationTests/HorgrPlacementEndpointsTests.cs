using System.Net;
using System.Text.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Runes;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The hörgr a starting midgame places (<c>docs/design/runes.md</c>, "Hörgr") and how <c>GET /worlds/{id}/islands</c> ships them:
/// copies x 24 sleeping circles, every rune <c>copies</c> times, each on an empty land hex, sent under the camps' fog rule and
/// without their rune.
/// </summary>
public sealed class HorgrPlacementEndpointsTests : IAsyncLifetime
{
    private const int Copies = 2;

    /// <summary>A chunk far outside any test world: no vision disc ever reaches it.</summary>
    private static readonly FogChunkCoord FarChunk = new(900, 900);

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    /// <summary>A world with a midgame due now, a settlement on its first founded island, and the other islands out of reach.</summary>
    private async Task<(Guid WorldId, Guid HomeId, string Owner)> StartedWorldAsync()
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 80, cancellationToken: Ct);
        Guid homeId;
        var owner = Unique("owner");
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var islands = await db.Islands.Where(i => i.WorldId == world.Id && !i.IsWasted).OrderBy(i => i.Index).ToListAsync(Ct);
            var home = islands.First(i => i.StartPositions.Count > 0);
            homeId = home.Id;
            foreach (var other in islands.Where(i => i.Id != home.Id))
            {
                other.FogChunks = [FarChunk];
            }

            var row = await db.Worlds.SingleAsync(w => w.Id == world.Id, Ct);
            row.RuneCopies = Copies;
            row.BifrostWakeIntervalTicks = TimeSpan.FromHours(12).Ticks;
            row.BifrostLeadTimeTicks = TimeSpan.FromHours(48).Ticks;
            row.MidgameAt = _factory.Time.GetUtcNow();
            await db.SaveChangesAsync(Ct);

            using var client = ClientFor(owner);
            var plot = home.StartPositions[0];
            var response = await client.PostJsonAsync(
                $"/api/v1/worlds/{world.Id}/settlements",
                new FoundSettlementRequest(home.Id, plot.Q, plot.R, "Bjornstad", "Ulf", owner), Ct);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        }

        return (world.Id, homeId, owner);
    }

    private HttpClient ClientFor(string owner)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Add("X-Owner-Id", owner);
        return client;
    }

    private async Task TriggerAsync(Guid worldId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var fired = await scope.ServiceProvider.GetRequiredService<WorldService>().TriggerDueMidgamesAsync(Ct);
        Assert.Contains(worldId, fired.Select(w => w.Id));
    }

    private async Task<List<HorgrEntity>> StoredAsync(Guid worldId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().Set<HorgrEntity>()
            .AsNoTracking().Where(h => h.WorldId == worldId).ToListAsync(Ct);
    }

    [Fact]
    public async Task Starting_the_midgame_stores_copies_times_24_sleeping_hoergr_with_every_rune_copies_times()
    {
        var (worldId, _, _) = await StartedWorldAsync();
        Assert.Empty(await StoredAsync(worldId));

        await TriggerAsync(worldId);

        var stored = await StoredAsync(worldId);
        Assert.Equal(Copies * RuneFacts.Count, stored.Count);
        Assert.All(stored, h => Assert.Equal(HorgrState.Sleeping, h.State));
        foreach (var rune in RuneFacts.All)
        {
            Assert.Equal(Copies, stored.Count(h => h.Rune == rune));
        }

        Assert.Equal(stored.Count, stored.Select(h => (h.Q, h.R)).Distinct().Count());
    }

    [Fact]
    public async Task The_trigger_places_the_hoergr_once_and_a_second_scan_adds_none()
    {
        var (worldId, _, _) = await StartedWorldAsync();
        await TriggerAsync(worldId);
        var first = await StoredAsync(worldId);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            Assert.DoesNotContain(
                worldId, (await scope.ServiceProvider.GetRequiredService<WorldService>().TriggerDueMidgamesAsync(Ct)).Select(w => w.Id));
        }

        Assert.Equal(first.Select(h => h.Id).Order(), (await StoredAsync(worldId)).Select(h => h.Id).Order());
    }

    [Fact]
    public async Task Hoergr_stand_on_free_land_and_free_islands_are_used_before_the_settled_one()
    {
        var (worldId, homeId, _) = await StartedWorldAsync();

        await TriggerAsync(worldId);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var stored = await db.Set<HorgrEntity>().AsNoTracking().Where(h => h.WorldId == worldId).ToListAsync(Ct);
        var islands = await db.Islands.AsNoTracking().Where(i => i.WorldId == worldId).ToListAsync(Ct);
        var taken = (await db.PlacedBuildings.AsNoTracking().Where(b => b.Island!.WorldId == worldId).Select(b => new { b.Q, b.R }).ToListAsync(Ct))
            .Select(b => (b.Q, b.R)).ToHashSet();
        foreach (var island in islands)
        {
            taken.UnionWith(island.Camps.Select(c => (c.Q, c.R)));
            taken.UnionWith(island.RiverTiles.Select(t => (t.Q, t.R)));
            taken.UnionWith(island.BogTiles.Select(t => (t.Q, t.R)));
            taken.UnionWith(island.StartPositions.Select(p => (p.Q, p.R)));
            taken.UnionWith(island.Giants.SelectMany(g => Giant.Footprint(new HexCoord(g.Q, g.R))).Select(h => (h.Q, h.R)));
        }

        Assert.DoesNotContain(stored, h => taken.Contains((h.Q, h.R)));
        Assert.DoesNotContain(stored, h => islands.Single(i => i.Id == h.IslandId).IsWasted);

        // This world has more free islands than hörgr, so the settled island gets none.
        var freeIslands = islands.Count(i => !i.IsWasted && i.Id != homeId);
        Assert.True(freeIslands >= stored.Count);
        Assert.DoesNotContain(stored, h => h.IslandId == homeId);
        Assert.Equal(stored.Count, stored.Select(h => h.IslandId).Distinct().Count());
    }

    [Fact]
    public async Task A_seen_island_ships_its_sleeping_hoergr_without_the_rune_and_unseen_islands_ship_none()
    {
        var (worldId, homeId, owner) = await StartedWorldAsync();
        await TriggerAsync(worldId);
        var stored = await StoredAsync(worldId);
        var circleIsland = stored.First().IslandId;

        // Put one island with a hörgr into what the player has seen: it shares the home island's fog chunks.
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var home = await db.Islands.AsNoTracking().SingleAsync(i => i.Id == homeId, Ct);
            var seen = await db.Islands.SingleAsync(i => i.Id == circleIsland, Ct);
            seen.FogChunks = [.. home.FogChunks];
            await db.SaveChangesAsync(Ct);
        }

        using var client = ClientFor(owner);
        var islands = (await client.GetFullIslandsAsync(worldId, Ct))!;

        var withCircle = Assert.Single(islands, i => i.Id == circleIsland);
        var expected = stored.Where(h => h.IslandId == circleIsland).Select(h => (h.Q, h.R)).Order().ToList();
        Assert.Equal(expected, withCircle.Horgrs.Select(h => (h.Q, h.R)).Order().ToList());
        Assert.All(withCircle.Horgrs, h => Assert.Equal("sleeping", h.State));
        Assert.All(islands.Where(i => i.Id != circleIsland), i => Assert.Empty(i.Horgrs));

        var raw = await client.GetStringAsync($"/api/v1/worlds/{worldId}/islands", Ct);
        using var json = JsonDocument.Parse(raw);
        var circle = json.RootElement.EnumerateArray().First(i => i.GetProperty("id").GetGuid() == circleIsland).GetProperty("horgrs")[0];
        Assert.Equal(["auroraAt", "q", "r", "rune", "state", "wakesAt"], circle.EnumerateObject().Select(p => p.Name).Order());
        Assert.Equal(JsonValueKind.Null, circle.GetProperty("rune").ValueKind);
    }

    private static readonly TimeSpan Interval = TimeSpan.FromHours(12);
    private static readonly TimeSpan Lead = TimeSpan.FromHours(48);

    private async Task AdvanceBifrostAsync()
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<WorldService>().AdvanceBifrostAsync(Ct);
    }

    /// <summary>Starts the midgame, advances the Bifröst once and returns the started world.</summary>
    private async Task<(Guid WorldId, Guid HomeId, string Owner, DateTimeOffset Start)> BifrostWorldAsync()
    {
        var (worldId, homeId, owner) = await StartedWorldAsync();
        await TriggerAsync(worldId);
        await AdvanceBifrostAsync();
        await using var scope = _factory.Services.CreateAsyncScope();
        var start = (await scope.ServiceProvider.GetRequiredService<GameDbContext>().Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct))
            .MidgameStartedGameAt!.Value;
        return (worldId, homeId, owner, start);
    }

    [Fact]
    public async Task The_first_aurora_stands_at_the_midgame_start_and_wakes_its_circle_after_the_lead_time()
    {
        var (worldId, _, _, start) = await BifrostWorldAsync();

        var stood = Assert.Single(await StoredAsync(worldId), h => h.AuroraAt is not null);
        Assert.Equal(start, stood.AuroraAt);
        Assert.Equal(start + Lead, stood.WakesAt);
        Assert.Equal(HorgrState.Sleeping, stood.State);

        _factory.Time.Advance(Lead - TimeSpan.FromMinutes(1));
        await AdvanceBifrostAsync();
        Assert.Equal(HorgrState.Sleeping, (await StoredAsync(worldId)).Single(h => h.Id == stood.Id).State);

        _factory.Time.Advance(TimeSpan.FromMinutes(1));
        await AdvanceBifrostAsync();
        Assert.Equal(HorgrState.Awake, (await StoredAsync(worldId)).Single(h => h.Id == stood.Id).State);
    }

    [Fact]
    public async Task The_next_aurora_follows_after_the_wake_interval_over_the_seeded_pick_and_a_second_scan_changes_nothing()
    {
        var (worldId, _, _, start) = await BifrostWorldAsync();
        var first = Assert.Single(await StoredAsync(worldId), h => h.AuroraAt is not null);

        _factory.Time.Advance(Interval - TimeSpan.FromMinutes(1));
        await AdvanceBifrostAsync();
        Assert.Single(await StoredAsync(worldId), h => h.AuroraAt is not null);

        _factory.Time.Advance(TimeSpan.FromMinutes(1));
        await AdvanceBifrostAsync();
        await AdvanceBifrostAsync();

        var stored = await StoredAsync(worldId);
        var second = Assert.Single(stored, h => h.AuroraAt is not null && h.Id != first.Id);
        Assert.Equal(start + Interval, second.AuroraAt);
        Assert.Equal(start + Interval + Lead, second.WakesAt);

        var seed = (await StoredWorldAsync(worldId)).Seed;
        var remaining = stored.Where(h => h.Id != first.Id).Select(h => new HexCoord(h.Q, h.R)).ToList();
        Assert.Equal(Bifrost.PickHorgr(remaining, seed, 1), new HexCoord(second.Q, second.R));
    }

    [Fact]
    public async Task A_late_scan_catches_up_every_due_aurora_and_when_no_circle_sleeps_any_more_no_aurora_follows()
    {
        var (worldId, _, _, _) = await BifrostWorldAsync();

        _factory.Time.Advance(Interval * 200);
        await AdvanceBifrostAsync();

        var stored = await StoredAsync(worldId);
        Assert.Equal(Copies * RuneFacts.Count, stored.Count);
        Assert.All(stored, h => Assert.NotNull(h.AuroraAt));
        Assert.All(stored, h => Assert.Equal(HorgrState.Awake, h.State));
        Assert.Equal(stored.Count, stored.Select(h => h.AuroraAt).Distinct().Count());

        await AdvanceBifrostAsync();
        Assert.Equal(stored.Select(h => (h.Id, h.AuroraAt)).Order(), (await StoredAsync(worldId)).Select(h => (h.Id, h.AuroraAt)).Order());
    }

    private async Task<WorldEntity> StoredWorldAsync(Guid worldId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct);
    }

    [Fact]
    public async Task A_player_who_never_saw_the_island_gets_its_aurora_and_later_the_awake_circle_with_its_rune()
    {
        var (worldId, homeId, owner, _) = await BifrostWorldAsync();
        var stood = Assert.Single(await StoredAsync(worldId), h => h.AuroraAt is not null);
        Assert.NotEqual(homeId, stood.IslandId);

        using var client = ClientFor(owner);
        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        var circle = Assert.Single(Assert.Single(islands, i => i.Id == stood.IslandId).Horgrs);
        Assert.Equal((stood.Q, stood.R, "sleeping"), (circle.Q, circle.R, circle.State));
        Assert.Equal(stood.AuroraAt, circle.AuroraAt);
        Assert.Equal(stood.WakesAt, circle.WakesAt);
        Assert.Null(circle.Rune);

        // The other circles stay behind the fog of the islands the player has not seen.
        Assert.Equal(1, islands.Sum(i => i.Horgrs.Count));

        _factory.Time.Advance(Lead);
        await AdvanceBifrostAsync();

        var awake = Assert.Single(Assert.Single(await client.GetFullIslandsAsync(worldId, Ct), i => i.Id == stood.IslandId).Horgrs, h => h.State == "awake");
        Assert.Equal(RuneFacts.WireName(stood.Rune), awake.Rune);
    }

    [Fact]
    public async Task An_awake_circle_clears_the_fog_for_every_player_of_the_world_and_a_sleeping_one_does_not()
    {
        var (worldId, _, owner, _) = await BifrostWorldAsync();
        var stood = Assert.Single(await StoredAsync(worldId), h => h.AuroraAt is not null);
        var circle = new HexCoord(stood.Q, stood.R);
        var stranger = Unique("stranger");

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var explored = scope.ServiceProvider.GetRequiredService<ExploredAreaService>();
            foreach (var who in new[] { owner, stranger })
            {
                var asleep = (await explored.GetAsync(worldId, who, cancellationToken: Ct))!;
                Assert.DoesNotContain(asleep.VisionSources, v => v.Coord == circle);
                Assert.False(asleep.InCurrentDiscs(circle));
            }
        }

        _factory.Time.Advance(Lead);
        await AdvanceBifrostAsync();

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var explored = scope.ServiceProvider.GetRequiredService<ExploredAreaService>();
            var sight = Bifrost.AwakeVisionSource(circle);
            foreach (var who in new[] { owner, stranger })
            {
                var awake = (await explored.GetAsync(worldId, who, cancellationToken: Ct))!;
                Assert.Contains(awake.VisionSources, v => v == sight);
                Assert.True(awake.InCurrentDiscs(circle));
                Assert.True(awake.IsVisibleNow(circle));
                Assert.Contains(circle, await explored.ExploredAmongAsync(awake, [circle], Ct));
            }
        }
    }

    [Fact]
    public async Task The_scan_reports_the_world_it_changed_once_and_nothing_on_the_next_scan()
    {
        var (worldId, _, _) = await StartedWorldAsync();
        await TriggerAsync(worldId);
        await using var scope = _factory.Services.CreateAsyncScope();
        var worlds = scope.ServiceProvider.GetRequiredService<WorldService>();

        Assert.Equal([worldId], await worlds.AdvanceBifrostAsync(Ct));
        Assert.Empty(await worlds.AdvanceBifrostAsync(Ct));
    }
}
