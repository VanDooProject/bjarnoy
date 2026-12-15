using System.Net;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The one test with the due scheduler's hosted loop switched on (<c>DueSchedulers:Enabled</c>): it settles a finished build and
/// publishes it with nobody calling the scheduler and nobody reading the settlement.
/// </summary>
public sealed class DueSchedulerHostedTests : IAsyncLifetime
{
    private const string OwnerId = "ulf-player";

    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _factory.DueSchedulersEnabled = true;
        await _factory.MigrateAsync(Ct);
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    [Fact]
    public async Task The_hosted_loop_settles_and_publishes_a_finished_build_on_its_own()
    {
        using var client = _factory.CreateClient();
        var world = await _factory.CreateWorldAsync($"w-{Guid.CreateVersion7():N}"[..20], 21, 60, cancellationToken: Ct);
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
        var grass = new[] { (1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1) }
            .Select(o => new HexCoord(plot.Q + o.Item1, plot.R + o.Item2))
            .First(h => terrain.TryGetValue((h.Q, h.R), out var t) && t == "grass");

        var queued = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds", new QueueBuildRequest("reindeerherder", grass.Q, grass.R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, queued.StatusCode);

        _factory.Time.Advance(TimeSpan.FromHours(2));
        _factory.Events.Clear();

        // Nobody reads the settlement. The loop sleeps on the test clock, so moving it wakes the loop.
        var deadline = DateTime.UtcNow.AddSeconds(30);
        var built = false;
        while (!built && DateTime.UtcNow < deadline)
        {
            _factory.Time.Advance(TimeSpan.FromSeconds(5));
            await Task.Delay(100, Ct);
            await using var scope = _factory.Services.CreateAsyncScope();
            built = await scope.ServiceProvider.GetRequiredService<WorldDbContext>().PlacedBuildings
                .AsNoTracking()
                .AnyAsync(b => b.SettlementId == settlement.Id && b.Type == BuildingType.ReindeerHerder && b.Level == 1, Ct);
        }

        Assert.True(built, "the hosted scheduler did not settle the finished build");
        Assert.Contains(PushKind.Settlement, _factory.Events.KindsFor(world.Id, OwnerId));
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(world.Id, settlement.IslandId));
    }
}
