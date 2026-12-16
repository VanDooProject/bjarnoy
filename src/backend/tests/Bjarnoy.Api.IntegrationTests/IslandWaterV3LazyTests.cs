using System.Diagnostics;
using System.Text.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Api.Worlds;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.V3;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// A generation-version-3 world computes an island's water the first time something asks about that island: one river lookup, one bog
/// lookup or one terrain chunk computes only the island(s) involved, never the whole world, and what it computes is what
/// <see cref="V3Water.Generate"/> makes of that island.
/// </summary>
public sealed class IslandWaterV3LazyTests(ApiFixture fixture) : IClassFixture<ApiFixture>
{
    private const int Seed = 2;

    private readonly ApiFixture _fixture = fixture;

    private CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Serialize<T>(T value) => JsonSerializer.Serialize(value, ApiFixture.StrictJson);

    private async Task<WorldEntity> CreateV3WorldAsync(int radius = 600)
    {
        var options = TestWorlds.For(Seed, radius) with { GenerationVersion = GenerationVersions.V3 };
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<WorldService>()
            .CreateWorldAsync($"lazy-{Guid.CreateVersion7():N}"[..24], options, 100, cancellationToken: Ct);
    }

    /// <summary>The green islands as the generator makes them, each with the water <see cref="V3Water"/> makes of it.</summary>
    private static List<(GeneratedIsland Island, V3WaterResult Water)> Expected(WorldEntity world)
    {
        var options = world.ToGenerationOptions();
        var generated = new WorldGenerator(options).Generate();
        var sampler = new TerrainSampler(options);
        return
        [
            .. generated.Islands.Where(i => !i.IsWasted).Select(i =>
                (i, V3Water.Generate(i.Tiles, sampler.TerrainAt, sampler.PeakPlanAt(i.Tiles[0])!, IslandWater.IslandSeed(options, i.Index)))),
        ];
    }

    [Fact]
    public async Task One_river_lookup_computes_only_the_island_it_lies_on_and_sees_the_water_V3Water_makes_of_it()
    {
        var world = await CreateV3WorldAsync();
        var expected = Expected(world);
        var withRivers = expected.Where(e => e.Water.Rivers.Count > 0).ToList();
        Assert.True(withRivers.Count >= 2, "the test world needs at least two islands with a river");
        Assert.True(expected.Count > withRivers.Count || expected.Count > 2);
        var first = withRivers[0];
        var second = withRivers[1];

        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>().AsWorld();
        var index = await WorldRivers.IndexAsync(db, world.Id, Ct);
        Assert.Equal(0, IslandWaterSource.Shared.ComputeCountOf(world.Id));

        // One lookup on one island computes that island and no other.
        var river = first.Water.Rivers[0];
        var timer = Stopwatch.StartNew();
        Assert.True(index.IsRiver(river.Coord));
        TestContext.Current.SendDiagnosticMessage($"first river lookup of a version-3 world ({expected.Count} green islands, radius {world.Radius}): {timer.ElapsedMilliseconds} ms");
        Assert.Equal(1, IslandWaterSource.Shared.ComputeCountOf(world.Id));
        var storedLike = new RiverIndex(first.Water.Rivers);
        Assert.All(first.Water.Rivers, t =>
        {
            Assert.Equal(Serialize(RiverTileResponse.FromDomain(t)), Serialize(RiverTileResponse.FromDomain(index.TileAt(t.Coord)!.Value)));
            Assert.Equal(storedLike.IsWide(t.Coord), index.IsWide(t.Coord));
        });

        // Land without a river, sea and the same island again compute nothing.
        var dry = first.Island.Tiles.First(c => first.Water.Rivers.All(r => r.Coord != c));
        Assert.False(index.IsRiver(dry));
        Assert.False(index.IsRiver(new HexCoord(world.Radius - 1, 0)));
        Assert.Equal(1, IslandWaterSource.Shared.ComputeCountOf(world.Id));

        // A second island is computed when asked about, and only then.
        Assert.True(index.IsRiver(second.Water.Rivers[0].Coord));
        Assert.Equal(2, IslandWaterSource.Shared.ComputeCountOf(world.Id));
        Assert.All(expected.Except([first, second]).SelectMany(e => e.Water.Rivers).Take(1), t => Assert.True(index.IsRiver(t.Coord)));
        Assert.Equal(3, IslandWaterSource.Shared.ComputeCountOf(world.Id));
    }

    [Fact]
    public async Task One_bog_lookup_and_one_terrain_sample_compute_only_the_island_they_lie_on()
    {
        var world = await CreateV3WorldAsync();
        var expected = Expected(world);
        var island = expected.First(e => e.Water.Bogs.Count > 0 && e.Water.Bogs.Any(b => b.Kind != BogTileKind.Lake));
        Assert.True(expected.Count > 1);

        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>().AsWorld();
        var sampler = await WorldTerrain.SamplerAsync(db, world, Ct);
        Assert.Equal(0, IslandWaterSource.Shared.ComputeCountOf(world.Id));

        Assert.All(island.Water.Bogs, b =>
            Assert.Equal(b.Kind == BogTileKind.Lake ? Terrain.Lake : Terrain.Bog, sampler.TerrainAt(b.Coord)));
        var plain = island.Water.Bogs.First(b => b.Kind != BogTileKind.Lake);
        Assert.Equal(plain.Kind, await WorldTerrain.BogKindAtAsync(db, world.Id, plain.Coord, Ct));
        Assert.Equal(1, IslandWaterSource.Shared.ComputeCountOf(world.Id));

        // The enclosed sea of the island is an inland lake to the rules, found from a hex that is sea to the seed.
        var generated = island.Island;
        var inland = EnclosedWaterOf(world, generated);
        Assert.All(inland, c => Assert.Equal(Terrain.InlandLake, sampler.TerrainAt(c)));
        Assert.Null(await WorldTerrain.BogKindAtAsync(db, world.Id, new HexCoord(world.Radius - 1, 0), Ct));
        Assert.Equal(1, IslandWaterSource.Shared.ComputeCountOf(world.Id));
    }

    private static List<HexCoord> EnclosedWaterOf(WorldEntity world, GeneratedIsland island) =>
        [.. island.InlandLakeTiles.Select(t => new HexCoord(t.Q, t.R))];

    [Fact]
    public async Task One_terrain_chunk_computes_only_its_own_islands_and_the_manifest_computes_none()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateV3WorldAsync(radius: 1500);
        var expected = Expected(world);
        Assert.True(expected.Count > IslandPayloads.TerrainChunkSize, $"{expected.Count} islands do not fill two chunks");

        var manifest = (await client.GetFromJsonAsync<TerrainChunkManifestResponse>(
            $"/api/v1/worlds/{world.Id}/terrain-chunks", ApiFixture.StrictJson, Ct))!;
        Assert.True(manifest.Chunks.Count >= 2);
        Assert.Equal(0, IslandWaterSource.Shared.ComputeCountOf(world.Id));

        var timer = Stopwatch.StartNew();
        var chunk = (await client.GetFromJsonAsync<TerrainChunkResponse>(
            $"/api/v1/worlds/{world.Id}/terrain-chunks/1", ApiFixture.StrictJson, Ct))!;
        timer.Stop();
        TestContext.Current.SendDiagnosticMessage($"first terrain chunk request of a radius-1500 version-3 world ({expected.Count} green islands): {timer.ElapsedMilliseconds} ms");

        var inChunk = expected.Skip(IslandPayloads.TerrainChunkSize).Take(IslandPayloads.TerrainChunkSize).ToList();
        Assert.Equal(inChunk.Count, chunk.Islands.Count);
        Assert.Equal(inChunk.Count, IslandWaterSource.Shared.ComputeCountOf(world.Id));
        for (var i = 0; i < inChunk.Count; i++)
        {
            Assert.Equal(Serialize(inChunk[i].Water.Rivers.Select(RiverTileResponse.FromDomain)), Serialize(chunk.Islands[i].RiverTiles));
            Assert.Equal(Serialize(inChunk[i].Water.Bogs.Select(BogTileResponse.FromDomain)), Serialize(chunk.Islands[i].BogTiles));
        }

        // The tag in the manifest is the tag the chunk is served with.
        using var again = await client.GetAsync($"/api/v1/worlds/{world.Id}/terrain-chunks/1", Ct);
        Assert.Equal(manifest.Chunks[1].ETag, again.Headers.ETag?.ToString().Replace("W/", string.Empty));
        Assert.Equal(inChunk.Count, IslandWaterSource.Shared.ComputeCountOf(world.Id));
    }

    [Fact]
    public void A_computed_chunks_tag_follows_the_builds_of_the_domain_the_infrastructure_and_the_api()
    {
        var ids = IslandPayloads.ComputedChunkModuleIds;
        Assert.Contains(typeof(IslandWater).Module.ModuleVersionId, ids);
        Assert.Contains(typeof(IslandWaterSource).Module.ModuleVersionId, ids);
        Assert.Contains(typeof(IslandTerrainResponse).Module.ModuleVersionId, ids);
        Assert.Equal(3, ids.Distinct().Count());
    }

    [Fact]
    public async Task A_cold_computed_chunk_answers_a_matching_if_none_match_with_304_and_computes_nothing()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateV3WorldAsync(radius: 1500);
        var manifest = (await client.GetFromJsonAsync<TerrainChunkManifestResponse>(
            $"/api/v1/worlds/{world.Id}/terrain-chunks", ApiFixture.StrictJson, Ct))!;

        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/worlds/{world.Id}/terrain-chunks/1");
        request.Headers.TryAddWithoutValidation("If-None-Match", manifest.Chunks[1].ETag);
        using var response = await client.SendAsync(request, Ct);

        Assert.Equal(System.Net.HttpStatusCode.NotModified, response.StatusCode);
        Assert.Equal(0, IslandWaterSource.Shared.ComputeCountOf(world.Id));
    }
}
