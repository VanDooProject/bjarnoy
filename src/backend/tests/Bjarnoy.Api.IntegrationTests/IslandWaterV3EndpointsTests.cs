using System.Text.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.V3;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// A generation-version-3 world stores no rivers, bogs or inland lakes for its green islands: the server computes them per island
/// (<see cref="IslandWaterSource"/>) and every reader sees the same water <see cref="V3Water"/> makes.
/// </summary>
public sealed class IslandWaterV3EndpointsTests(ApiFixture fixture) : IClassFixture<ApiFixture>
{
    private const int Seed = 2;

    private readonly ApiFixture _fixture = fixture;

    private CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Serialize<T>(T value) => JsonSerializer.Serialize(value, ApiFixture.StrictJson);

    private async Task<WorldEntity> CreateV3WorldAsync()
    {
        var options = TestWorlds.For(Seed, 600) with { GenerationVersion = GenerationVersions.V3 };
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<WorldService>()
            .CreateWorldAsync($"v3-{Guid.CreateVersion7():N}"[..24], options, 100, cancellationToken: Ct);
    }

    private async Task<List<IslandEntity>> StoredIslandsAsync(Guid worldId)
    {
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Islands.AsNoTracking().Where(i => i.WorldId == worldId).OrderBy(i => i.Index).ToListAsync(Ct);
    }

    /// <summary>The islands as the generator makes them (index-stable for the world's options), with the water V3 makes of each green one.</summary>
    private static List<(GeneratedIsland Island, V3WaterResult Water)> Expected(WorldEntity world)
    {
        var options = world.ToGenerationOptions();
        var generated = new WorldGenerator(options).Generate();
        var sampler = new TerrainSampler(options);
        return
        [
            .. generated.Islands.Where(i => !i.IsWasted).Select(i =>
                (i, V3Water.Generate(i.Tiles, sampler.TerrainAt, sampler.PeakPlanAt(i.Tiles[0])!, options.Seed + (i.Index * 104_729)))),
        ];
    }

    [Fact]
    public async Task A_version_3_world_stores_no_rivers_bogs_or_inland_lakes_for_its_green_islands()
    {
        var world = await CreateV3WorldAsync();
        var stored = await StoredIslandsAsync(world.Id);

        Assert.Equal(GenerationVersions.V3, world.GenerationVersion);
        var green = stored.Where(i => !i.IsWasted).ToList();
        Assert.NotEmpty(green);
        Assert.All(green, i =>
        {
            Assert.Empty(i.RiverTiles);
            Assert.Empty(i.BogTiles);
            Assert.Empty(i.InlandLakeTiles);
        });
        Assert.Contains(green, i => i.StartPositions.Count > 0);
    }

    [Fact]
    public async Task The_terrain_chunks_carry_the_rivers_and_bogs_V3Water_makes_of_each_island()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateV3WorldAsync();
        var stored = (await StoredIslandsAsync(world.Id)).Where(i => !i.IsWasted).ToList();
        var expected = Expected(world);

        var manifest = (await client.GetFromJsonAsync<TerrainChunkManifestResponse>(
            $"/api/v1/worlds/{world.Id}/terrain-chunks", ApiFixture.StrictJson, Ct))!;
        var served = new List<IslandTerrainResponse>();
        foreach (var info in manifest.Chunks)
        {
            var chunk = (await client.GetFromJsonAsync<TerrainChunkResponse>(
                $"/api/v1/worlds/{world.Id}/terrain-chunks/{info.Index}", ApiFixture.StrictJson, Ct))!;
            served.AddRange(chunk.Islands);
        }

        Assert.Equal(stored.Select(i => i.Id), served.Select(i => i.Id));
        Assert.Equal(expected.Select(e => e.Island.Index), stored.Select(i => i.Index));
        for (var i = 0; i < served.Count; i++)
        {
            Assert.Equal(Serialize(expected[i].Water.Rivers.Select(RiverTileResponse.FromDomain)), Serialize(served[i].RiverTiles));
            Assert.Equal(Serialize(expected[i].Water.Bogs.Select(BogTileResponse.FromDomain)), Serialize(served[i].BogTiles));
        }

        Assert.Contains(served, i => i.RiverTiles.Count > 0);
        Assert.Contains(served, i => i.BogTiles.Count > 0);
    }

    [Fact]
    public async Task The_game_rules_see_the_computed_rivers_and_bogs_and_no_start_position_stands_in_a_river()
    {
        var world = await CreateV3WorldAsync();
        var expected = Expected(world);
        var rivers = expected.SelectMany(e => e.Water.Rivers).Select(t => t.Coord).ToHashSet();
        var bogs = expected.SelectMany(e => e.Water.Bogs).ToDictionary(b => b.Coord, b => b.Kind);
        Assert.NotEmpty(rivers);
        Assert.NotEmpty(bogs);

        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var index = await WorldRivers.IndexAsync(db.AsWorld(), world.Id, Ct);
        var overlay = await WorldTerrain.OverlayAsync(db.AsWorld(), world.Id, Ct);

        Assert.All(rivers, c => Assert.True(index.IsRiver(c), $"{c} is a V3 river hex the rules do not know"));
        Assert.All(bogs, b => Assert.Equal(b.Value == BogTileKind.Lake ? Terrain.Lake : Terrain.Bog, overlay[b.Key]));

        var storedIslands = await StoredIslandsAsync(world.Id);
        foreach (var island in storedIslands.Where(i => !i.IsWasted))
        {
            Assert.All(island.FoundableStartPositions(), p => Assert.DoesNotContain(new HexCoord(p.Q, p.R), rivers));
            Assert.Equal(island.StartPositions.Count, island.FoundableStartPositions().Count);
        }
    }

    [Fact]
    public async Task An_island_is_computed_once_however_often_and_however_concurrently_it_is_asked_for()
    {
        var world = await CreateV3WorldAsync();
        var green = (await StoredIslandsAsync(world.Id)).Count(i => !i.IsWasted);
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var source = new IslandWaterSource(cache);

        async Task<IReadOnlyList<IslandWaterTiles>> ReadAsync()
        {
            await using var scope = _fixture.Factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            return await source.ForWorldAsync(db.AsWorld(), world.Id, includeWasted: false, Ct);
        }

        var concurrent = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => ReadAsync()));
        Assert.Equal(green, source.ComputeCount);

        var again = await ReadAsync();
        Assert.Equal(green, source.ComputeCount);
        Assert.All(concurrent, r => Assert.Equal(Serialize(again), Serialize(r)));
        Assert.Contains(again, i => i.Rivers.Count > 0);
    }

    [Fact]
    public async Task A_version_2_world_still_serves_its_stored_columns_and_computes_nothing()
    {
        var options = TestWorlds.For(Seed, 600) with { GenerationVersion = GenerationVersions.V2 };
        WorldEntity world;
        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            world = await scope.ServiceProvider.GetRequiredService<WorldService>()
                .CreateWorldAsync($"v2-{Guid.CreateVersion7():N}"[..24], options, 100, cancellationToken: Ct);
        }

        var stored = await StoredIslandsAsync(world.Id);
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var source = new IslandWaterSource(cache);
        await using var readScope = _fixture.Factory.Services.CreateAsyncScope();
        var db = readScope.ServiceProvider.GetRequiredService<GameDbContext>();
        var water = await source.ForWorldAsync(db.AsWorld(), world.Id, includeWasted: true, Ct);

        Assert.Equal(0, source.ComputeCount);
        Assert.Equal(stored.Select(i => i.Id), water.Select(w => w.IslandId));
        for (var i = 0; i < stored.Count; i++)
        {
            Assert.Equal(Serialize(stored[i].RiverTiles), Serialize(water[i].Rivers));
            Assert.Equal(Serialize(stored[i].BogTiles), Serialize(water[i].Bogs));
        }

        Assert.Contains(stored, i => i.RiverTiles.Count > 0);
    }
}
