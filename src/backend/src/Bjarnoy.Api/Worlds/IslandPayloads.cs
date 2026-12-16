using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.Worlds;

/// <summary>A response body serialized and gzip-compressed once, with the strong entity tag of those bytes.</summary>
public sealed record GzipPayload(byte[] Gzip, string ETag)
{
    public static GzipPayload Create<T>(T value, JsonSerializerOptions options)
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(value, options);
        using var buffer = new MemoryStream(json.Length / 8 + 64);
        using (var gzip = new GZipStream(buffer, CompressionLevel.Optimal, leaveOpen: true))
        {
            gzip.Write(json);
        }

        var bytes = buffer.ToArray();
        var etag = $"\"{Convert.ToHexString(SHA256.HashData(bytes))[..32].ToLowerInvariant()}\"";
        return new GzipPayload(bytes, etag);
    }

    /// <summary>The uncompressed JSON, for a client that does not accept gzip.</summary>
    public byte[] Decompress()
    {
        using var source = new MemoryStream(Gzip);
        using var gzip = new GZipStream(source, CompressionMode.Decompress);
        using var result = new MemoryStream();
        gzip.CopyTo(result);
        return result.ToArray();
    }
}

/// <summary>
/// The terrain of a world's islands cut into <see cref="IslandPayloads.TerrainChunkSize"/>-island chunks, each ready to send. A chunk is built
/// (and, for a version-3 world, its islands' water computed) when it is first asked for, and kept; the manifest needs no chunk built.
/// </summary>
public sealed class TerrainChunks
{
    private readonly string[] _etags;
    private readonly Func<int, Task<GzipPayload>> _build;
    private readonly Task<GzipPayload>?[] _chunks;
    private readonly object _gate = new();

    /// <param name="etags">The entity tag of each chunk, which the manifest lists before any chunk is built.</param>
    /// <param name="build">Builds a chunk; its payload's tag is <paramref name="etags"/>' tag of that chunk.</param>
    /// <param name="tagsKnownBeforeBuild">Whether a chunk's tag does not come from its bytes (so a request holding the tag needs no build).</param>
    public TerrainChunks(IReadOnlyList<string> etags, Func<int, Task<GzipPayload>> build, bool tagsKnownBeforeBuild = false)
    {
        TagsKnownBeforeBuild = tagsKnownBeforeBuild;
        _etags = [.. etags];
        _build = build;
        _chunks = new Task<GzipPayload>?[_etags.Length];
    }

    public int Count => _etags.Length;

    /// <summary>Whether <see cref="ETagOf"/> answers without the chunk being built and is the tag the chunk is served with.</summary>
    public bool TagsKnownBeforeBuild { get; }

    /// <summary>The tag of chunk <paramref name="index"/>, as the manifest lists it.</summary>
    public string ETagOf(int index) => _etags[index];

    public TerrainChunkManifestResponse Manifest() => new(
        IslandPayloads.TerrainChunkSize,
        Count,
        [.. _etags.Select((etag, i) => new TerrainChunkInfo(i, etag))]);

    /// <summary>Chunk <paramref name="index"/> (0 up to <see cref="Count"/> - 1), built on the first call and then kept; a failed build is dropped so the next call retries.</summary>
    public async Task<GzipPayload> ChunkAsync(int index, CancellationToken cancellationToken)
    {
        Task<GzipPayload> task;
        lock (_gate)
        {
            task = _chunks[index] ??= Task.Run(() => _build(index), CancellationToken.None);
        }

        try
        {
            return await task.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception) when (task.IsFaulted)
        {
            lock (_gate)
            {
                if (ReferenceEquals(_chunks[index], task))
                {
                    _chunks[index] = null;
                }
            }

            throw;
        }
    }
}

/// <summary>
/// The big, rarely changing parts of a world's islands — river, bog and inland-lake tiles, start positions — serialized and compressed once per
/// world and kept (<see cref="PerWorldCache{T}"/>), so serving them reads no island data and does no serialization. They only change
/// when a world is reseeded (<see cref="WorldIslandCaches.Invalidate"/>), which clears them.
/// </summary>
/// <remarks>
/// Wasted islands are hidden until the world's endboss has triggered, so every payload exists in two variants
/// (<c>wastedRevealed</c> false/true); chunking happens after that filter.
/// </remarks>
public static class IslandPayloads
{
    /// <summary>Islands per terrain chunk (by <see cref="Bjarnoy.Infrastructure.Entities.IslandEntity.Index"/> order).</summary>
    public const int TerrainChunkSize = 64;

    private static readonly PerWorldCache<TerrainChunks> TerrainHidden = WorldIslandCaches.Register(new PerWorldCache<TerrainChunks>());
    private static readonly PerWorldCache<TerrainChunks> TerrainRevealed = WorldIslandCaches.Register(new PerWorldCache<TerrainChunks>());
    private static readonly PerWorldCache<GzipPayload> StartsHidden = WorldIslandCaches.Register(new PerWorldCache<GzipPayload>());
    private static readonly PerWorldCache<GzipPayload> StartsRevealed = WorldIslandCaches.Register(new PerWorldCache<GzipPayload>());

    public static Task<TerrainChunks> TerrainAsync(
        DbContextOptions<WorldDbContext> dbOptions, JsonSerializerOptions json, Guid worldId, bool wastedRevealed, CancellationToken cancellationToken) =>
        (wastedRevealed ? TerrainRevealed : TerrainHidden).GetAsync(
            worldId, () => LoadTerrainAsync(dbOptions, json, worldId, wastedRevealed), cancellationToken);

    public static Task<GzipPayload> StartPositionsAsync(
        DbContextOptions<WorldDbContext> dbOptions, JsonSerializerOptions json, Guid worldId, bool wastedRevealed, CancellationToken cancellationToken) =>
        (wastedRevealed ? StartsRevealed : StartsHidden).GetAsync(
            worldId, () => LoadStartPositionsAsync(dbOptions, json, worldId, wastedRevealed), cancellationToken);

    // The cached task outlives the request that started it, so it reads through a DbContext of its own, not the request's.
    private static async Task<TerrainChunks> LoadTerrainAsync(DbContextOptions<WorldDbContext> dbOptions, JsonSerializerOptions json, Guid worldId, bool wastedRevealed)
    {
        // The chunks are built after this request, so they keep options that do not hold its scope.
        dbOptions = WorldIslandCaches.Detached(dbOptions);
        var rows = await WorldIslandCaches.LoadAsync(dbOptions, db => db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && (wastedRevealed || !i.IsWasted))
            .OrderBy(i => i.Index)
            .SelectWaterRows()
            .ToListAsync(CancellationToken.None)).ConfigureAwait(false);

        var layout = Enumerable.Range(0, (rows.Count + TerrainChunkSize - 1) / TerrainChunkSize)
            .Select(chunk => rows.Skip(chunk * TerrainChunkSize).Take(TerrainChunkSize).ToList())
            .ToList();

        // A chunk's water is read (version 3: computed, for the chunk's islands only) when the chunk is asked for.
        async Task<GzipPayload> BuildAsync(int chunk)
        {
            var water = await IslandWaterSource.Shared.ResolveAsync(dbOptions, worldId, layout[chunk], CancellationToken.None).ConfigureAwait(false);
            return GzipPayload.Create(
                new TerrainChunkResponse(chunk, [.. water.Select(r => IslandTerrainResponse.From(r.IslandId, r.Rivers, r.Bogs, r.InlandLakes))]), json);
        }

        if (rows.Any(r => IslandWater.IsComputedOnDemand(r.GenerationVersion)))
        {
            // The tag of a computed chunk cannot be the hash of its bytes (the manifest lists it before the chunk exists). Its content follows
            // from the island ids (new on every reseed) and the code that made the water and its bytes, which the builds' module ids stand for (Docker builds carry no git revision).
            var etags = layout.Select(chunk => ComputedChunkETag(wastedRevealed, chunk)).ToList();
            return new TerrainChunks(etags, async index => (await BuildAsync(index).ConfigureAwait(false)) with { ETag = etags[index] }, tagsKnownBeforeBuild: true);
        }

        var built = new List<GzipPayload>(layout.Count);
        for (var chunk = 0; chunk < layout.Count; chunk++)
        {
            built.Add(await BuildAsync(chunk).ConfigureAwait(false));
        }

        return new TerrainChunks([.. built.Select(p => p.ETag)], index => Task.FromResult(built[index]));
    }

    /// <summary>
    /// The builds whose code decides a computed chunk's bytes: the generator (Domain), the mapping to the stored records (Infrastructure) and
    /// the response shapes and JSON options (Api). A deploy that changes any of them changes every computed chunk's tag.
    /// </summary>
    public static IReadOnlyList<Guid> ComputedChunkModuleIds { get; } =
    [
        typeof(IslandWater).Module.ModuleVersionId,
        typeof(IslandWaterSource).Module.ModuleVersionId,
        typeof(IslandTerrainResponse).Module.ModuleVersionId,
    ];

    private static string ComputedChunkETag(bool wastedRevealed, IReadOnlyList<IslandWaterRow> chunk)
    {
        var text = string.Join(
            ';',
            [.. ComputedChunkModuleIds.Select(id => id.ToString("N")), wastedRevealed ? "revealed" : "hidden", .. chunk.Select(r => $"{r.Id:N}")]);
        return $"\"c-{Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text)))[..32].ToLowerInvariant()}\"";
    }

    private static async Task<GzipPayload> LoadStartPositionsAsync(DbContextOptions<WorldDbContext> dbOptions, JsonSerializerOptions json, Guid worldId, bool wastedRevealed)
    {
        // The chunks are built after this request, so they keep options that do not hold its scope.
        dbOptions = WorldIslandCaches.Detached(dbOptions);
        var rows = await WorldIslandCaches.LoadAsync(dbOptions, db => db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && (wastedRevealed || !i.IsWasted))
            .OrderBy(i => i.Index)
            .Select(i => new { i.Id, i.StartPositions })
            .ToListAsync(CancellationToken.None)).ConfigureAwait(false);

        // The stored list as is, like the island list always carried it (not FoundableStartPositions).
        IReadOnlyList<IslandStartPositionsResponse> response =
            [.. rows.Select(r => new IslandStartPositionsResponse(r.Id, [.. r.StartPositions.Select(p => new TileCoordinate(p.Q, p.R))]))];
        return GzipPayload.Create(response, json);
    }
}
