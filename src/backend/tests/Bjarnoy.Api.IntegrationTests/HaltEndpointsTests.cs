using System.Net;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Halt end to end (<c>POST /armies/{id}/halt</c>, docs/design/troop-movement-range.md section 3a): an army on the move walks on to the
/// next hex centre and stands there; an army that stands (or is unknown) has nothing to halt.
/// </summary>
public sealed class HaltEndpointsTests : IAsyncLifetime
{
    private const string OwnerId = "ulf-player";

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Sqlite();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private HttpClient Client() => _factory.CreateClient();

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    private static readonly (int Dq, int Dr)[] NeighbourOffsets = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)];

    private sealed record Setup(
        Guid WorldId, Guid IslandId, SettlementResponse Settlement, IReadOnlyList<HexCoord> GrassNeighbours);

    /// <summary>A founded settlement (the client carries its owner id) holding 20 axemen, and its walkable neighbour hexes.</summary>
    private async Task<Setup> SetUpAsync(HttpClient client)
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var founded = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", OwnerId),
            Ct);
        Assert.Equal(HttpStatusCode.Created, founded.StatusCode);
        var settlement = await founded.ReadStrictAsync<SettlementResponse>(Ct);
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", OwnerId);

        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{world.Id}/tiles?qMin={plot.Q - 2}&qMax={plot.Q + 2}&rMin={plot.R - 2}&rMax={plot.R + 2}",
            SqliteApiFixture.StrictJson, Ct);
        var terrain = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);
        var grass = NeighbourOffsets
            .Select(o => new HexCoord(plot.Q + o.Dq, plot.R + o.Dr))
            .Where(h => terrain.TryGetValue((h.Q, h.R), out var t) && t == "grass")
            .ToList();
        Assert.True(grass.Count >= 3, "the start plot needs three walkable neighbours for these tests");

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.UnitStacks.Add(new UnitStackEntity { SettlementId = settlement.Id, SpotQ = settlement.Q, SpotR = settlement.R, UnitType = UnitType.Axeman, Count = 20 });
            await db.SaveChangesAsync(Ct);
        }

        return new Setup(world.Id, island.Id, settlement, grass);
    }

    private static HexPointRequest Point(HexCoord hex) => new(hex.Q, hex.R);

    private async Task<T> WithDbAsync<T>(Func<GameDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await query(db);
    }

    /// <summary>A walkable hex four hexes from <paramref name="home"/>, reachable on foot.</summary>
    private async Task<HexCoord> FarHexAsync(Setup setup, HexCoord home) =>
        await WithDbAsync(async db =>
        {
            var world = await db.Worlds.SingleAsync(w => w.Id == setup.WorldId, Ct);
            var sampler = await WorldTerrain.SamplerAsync(db, world, Ct);
            return Enumerable.Range(-4, 9)
                .SelectMany(dr => Enumerable.Range(-4, 9).Select(dq => new HexCoord(home.Q + dq, home.R + dr)))
                .Where(h => h.DistanceTo(home) == 4 && sampler.TerrainAt(h) == Terrain.Grass)
                .First(h => HexPathfinder.FindPath(home, h, sampler.TerrainAt, true) is { Count: > 0 });
        });

    /// <summary>Dispatches 10 axemen on a Move four hexes away and lets <paramref name="fraction"/> of the walk pass: an army in the middle of its leg.</summary>
    private async Task<ArmyResponse> MarchingArmyAsync(HttpClient client, Setup setup, double fraction)
    {
        var to = await FarHexAsync(setup, new HexCoord(setup.Settlement.Q, setup.Settlement.R));
        var dispatched = await client.PostJsonAsync(
            $"/api/v1/settlements/{setup.Settlement.Id}/armies",
            new DispatchArmyRequest([new(await client.SpotOfAsync(setup.Settlement.Id, Ct), [new UnitCountRequest("axeman", 10)])], null, Point(to), 100),
            Ct);
        Assert.Equal(HttpStatusCode.Created, dispatched.StatusCode);
        var army = await dispatched.ReadStrictAsync<ArmyResponse>(Ct);

        _factory.Time.Advance((army.Movement!.ArrivesAt - army.Movement.DepartedAt) * fraction);
        return army;
    }

    private static Task<HttpResponseMessage> HaltAsync(HttpClient client, Guid armyId) =>
        client.PostAsync($"/api/v1/armies/{armyId}/halt", null, Ct);

    [Fact]
    public async Task Halting_an_army_on_the_march_stands_it_on_the_next_hex_centre_of_its_route()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var army = await MarchingArmyAsync(client, setup, 0.4);
        var oldPath = army.Movement!.Path;

        var response = await HaltAsync(client, army.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var halted = await response.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal(army.Id, halted.Id);
        Assert.Equal("move", halted.Mission);
        Assert.False(halted.Movement!.IsReturning);
        Assert.Contains(halted.Movement.Path[^1], oldPath);
        Assert.NotEqual(oldPath[^1], halted.Movement.Path[^1]);
        Assert.Equal(halted.Movement.Path[^1], halted.Movement.ReturnPath[0]);
        Assert.Equal(new HexPointResponse(setup.Settlement.Q, setup.Settlement.R), halted.Movement.ReturnPath[^1]);
        Assert.True(halted.Movement.TurnAroundAt >= halted.Movement.ArrivesAt);

        // It stands there afterwards, still halted.
        _factory.Time.Advance(TimeSpan.FromMinutes(30));
        var later = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{army.Id}", SqliteApiFixture.StrictJson, Ct);
        Assert.Equal(halted.Movement.Path[^1], later!.Position);
    }

    [Fact]
    public async Task Halting_an_army_that_is_already_standing_is_refused_with_NothingToHalt()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var army = await MarchingArmyAsync(client, setup, 0.4);
        Assert.Equal(HttpStatusCode.OK, (await HaltAsync(client, army.Id)).StatusCode);
        _factory.Time.Advance(TimeSpan.FromHours(1));

        var again = await HaltAsync(client, army.Id);

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal("NothingToHalt", await again.RejectionAsync(Ct));
    }

    [Fact]
    public async Task An_army_on_its_way_home_can_be_halted()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var army = await MarchingArmyAsync(client, setup, 0.6);
        var recalled = await client.PostAsync($"/api/v1/armies/{army.Id}/recall", null, Ct);
        Assert.Equal(HttpStatusCode.OK, recalled.StatusCode);
        var home = await recalled.ReadStrictAsync<ArmyResponse>(Ct);
        _factory.Time.Advance((home.Movement!.ArrivesAt - _factory.Time.GetUtcNow()) * 0.3);

        var response = await HaltAsync(client, army.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var halted = await response.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.False(halted.Movement!.IsReturning);
        Assert.Contains(halted.Movement.Path[^1], home.Movement.Path);
    }

    [Fact]
    public async Task An_unknown_army_has_nothing_to_halt_and_answers_404()
    {
        using var client = Client();
        await SetUpAsync(client);

        var response = await HaltAsync(client, Guid.CreateVersion7());

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task An_army_that_got_home_during_the_settle_answers_404()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var army = await MarchingArmyAsync(client, setup, 0.4);
        _factory.Time.Advance(TimeSpan.FromDays(3));

        var response = await HaltAsync(client, army.Id);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }
}
