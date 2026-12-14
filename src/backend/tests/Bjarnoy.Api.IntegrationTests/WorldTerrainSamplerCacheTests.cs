using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// <see cref="WorldTerrain"/> keeps a world's samplers between requests, so their island-shape and peak-plan caches stay warm.
/// A fresh sampler per request rebuilt an island's peak plan on every settlement read and build order, which was most of the API's
/// CPU under load (docs/tech/performance.md, "Load baseline").
/// </summary>
// The world caches are static and hold a few worlds (LRU): run alone so other classes' worlds cannot evict this one between
// two reads.
[Collection(nameof(WorldTerrainSamplerCacheTests))]
public sealed class WorldTerrainSamplerCacheTests(ApiFixture fixture) : IClassFixture<ApiFixture>
{
    private readonly ApiFixture _fixture = fixture;

    private CancellationToken Ct => TestContext.Current.CancellationToken;

    private Task<WorldEntity> CreateWorldAsync() =>
        _fixture.Factory.CreateWorldAsync($"sampler-{Guid.CreateVersion7():N}"[..24], 2, 300, 100, cancellationToken: Ct);

    private async Task<(TerrainSampler Sampler, TerrainSampler Unrevealed)> SamplersAsync(Guid worldId)
    {
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
        var world = await db.Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct);
        return (await WorldTerrain.SamplerAsync(db, world, Ct), await WorldTerrain.UnrevealedSamplerAsync(db, world, Ct));
    }

    [Fact]
    public async Task Requests_share_one_sampler_per_world_until_it_is_reseeded()
    {
        var world = await CreateWorldAsync();

        var (first, firstUnrevealed) = await SamplersAsync(world.Id);
        var (second, _) = await SamplersAsync(world.Id);
        Assert.Same(first, second);
        // Before the endboss the rules' sampler and the tile chunks' sampler are the same view of the world.
        Assert.Same(first, firstUnrevealed);

        WorldIslandCaches.Invalidate(world.Id);
        var (afterReseed, _) = await SamplersAsync(world.Id);
        Assert.NotSame(first, afterReseed);
    }

    [Fact]
    public async Task The_endboss_switches_the_rules_to_the_revealed_sampler_and_leaves_the_tiles_on_the_hidden_one()
    {
        var world = await CreateWorldAsync();
        var (hidden, _) = await SamplersAsync(world.Id);

        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
            var stored = await db.Worlds.SingleAsync(w => w.Id == world.Id, Ct);
            stored.EndbossTriggeredAt = _fixture.Factory.Time.GetUtcNow();
            await db.SaveChangesAsync(Ct);
        }

        var (revealed, unrevealed) = await SamplersAsync(world.Id);
        Assert.NotSame(hidden, revealed);
        Assert.Same(hidden, unrevealed);
    }

    [Fact]
    public async Task The_cached_sampler_answers_exactly_what_a_fresh_one_does()
    {
        var world = await CreateWorldAsync();
        var (cached, _) = await SamplersAsync(world.Id);

        IReadOnlyDictionary<HexCoord, Terrain> overlay;
        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            overlay = await WorldTerrain.OverlayAsync(scope.ServiceProvider.GetRequiredService<WorldDbContext>(), world.Id, Ct);
        }

        var fresh = new TerrainSampler(cached.Options).WithBogOverlay(overlay);

        // Every hex of a strip through the world centre, read twice from the cached sampler (warm caches must not change answers).
        for (var pass = 0; pass < 2; pass++)
        {
            for (var q = -150; q <= 150; q++)
            {
                for (var r = -6; r <= 6; r++)
                {
                    var hex = new HexCoord(q, r);
                    Assert.Equal(fresh.TerrainAt(hex), cached.TerrainAt(hex));
                }
            }
        }
    }
}

[CollectionDefinition(nameof(WorldTerrainSamplerCacheTests), DisableParallelization = true)]
public sealed class WorldTerrainSamplerCacheCollection;
