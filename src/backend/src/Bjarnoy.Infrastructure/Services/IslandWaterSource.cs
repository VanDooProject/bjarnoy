using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// What a reader asks the island table for to get an island's water (<see cref="IIslandWaterSource.ResolveAsync"/>): the stored water
/// columns, which are empty for an island whose world computes its water on demand, and what the computation needs.
/// </summary>
public sealed record IslandWaterRow(
    Guid Id,
    int Index,
    int CentreQ,
    int CentreR,
    bool IsWasted,
    int GenerationVersion,
    IReadOnlyList<RiverTileRecord> StoredRivers,
    IReadOnlyList<BogTileRecord> StoredBogs,
    IReadOnlyList<HexPoint> StoredInlandLakes);

/// <summary>One island's rivers, bogs and inland lakes as the entity stores them, wherever they came from.</summary>
public sealed record IslandWaterTiles(
    Guid IslandId,
    int Index,
    bool IsWasted,
    IReadOnlyList<RiverTileRecord> Rivers,
    IReadOnlyList<BogTileRecord> Bogs,
    IReadOnlyList<HexPoint> InlandLakes);

/// <summary>Where an island's rivers, bogland and inland lakes come from.</summary>
public interface IIslandWaterSource
{
    /// <summary>
    /// Every island of <paramref name="rows"/> (island rows of <paramref name="worldId"/>) with its water: the stored columns for a
    /// version-1 or -2 island, and for a version-3 green island the computed water, kept in memory per island, computed once however
    /// many requests ask at the same time. Wasted islands always use their stored columns.
    /// </summary>
    Task<IReadOnlyList<IslandWaterTiles>> ResolveAsync(WorldDbContext db, Guid worldId, IReadOnlyList<IslandWaterRow> rows, CancellationToken cancellationToken = default);
}

/// <summary>Reads the island rows that <see cref="IIslandWaterSource"/> needs.</summary>
public static class IslandWaterRows
{
    /// <summary>The columns <see cref="IIslandWaterSource.ResolveAsync"/> needs from <paramref name="islands"/>, in one projection.</summary>
    public static IQueryable<IslandWaterRow> SelectWaterRows(this IQueryable<IslandEntity> islands)
    {
        ArgumentNullException.ThrowIfNull(islands);
        return islands.Select(i => new IslandWaterRow(
            i.Id, i.Index, i.CentreQ, i.CentreR, i.IsWasted, i.World!.GenerationVersion, i.RiverTiles, i.BogTiles, i.InlandLakeTiles));
    }

    /// <summary>Every island of <paramref name="worldId"/> (the green ones only unless <paramref name="includeWasted"/>) with its water, in index order.</summary>
    public static async Task<IReadOnlyList<IslandWaterTiles>> ForWorldAsync(
        this IIslandWaterSource source, WorldDbContext db, Guid worldId, bool includeWasted, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentNullException.ThrowIfNull(db);
        var rows = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && (includeWasted || !i.IsWasted))
            .OrderBy(i => i.Index)
            .SelectWaterRows()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return await source.ResolveAsync(db, worldId, rows, cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>
/// The water of a world's islands. A version-1 or -2 island stores it (<see cref="IslandEntity.RiverTiles"/> and friends); a version-3
/// green island stores nothing: its water is computed from the world's options and the island (<see cref="IslandWater.Rebuild"/>), kept
/// in an <see cref="IMemoryCache"/> keyed by (world, island) and shared by every request. Island ids are new whenever a world's islands
/// are replaced, so a reseed never meets an old entry (which just ages out).
/// </summary>
/// <remarks>
/// The readers are static helpers with a <see cref="WorldDbContext"/> in hand (<see cref="WorldRivers"/>, <see cref="WorldTerrain"/>,
/// the island payloads), so they all reach the one process-wide <see cref="Shared"/> instance; the dependency-injection registration hands
/// out that same instance.
/// </remarks>
public sealed class IslandWaterSource : IIslandWaterSource
{
    /// <summary>The process-wide source every static reader goes through, and the one that is registered for injection.</summary>
    public static IslandWaterSource Shared { get; } = new(new MemoryCache(new MemoryCacheOptions()));

    private static readonly TimeSpan SlidingExpiration = TimeSpan.FromMinutes(30);

    private readonly IMemoryCache _cache;
    private readonly SemaphoreSlim _cpu = new(WorldGenerator.MaxParallelism);
    private readonly object _gate = new();
    private int _computed;

    public IslandWaterSource(IMemoryCache cache)
    {
        ArgumentNullException.ThrowIfNull(cache);
        _cache = cache;
    }

    /// <summary>How many islands this source has computed (a cache hit does not count).</summary>
    public int ComputeCount => Volatile.Read(ref _computed);

    public async Task<IReadOnlyList<IslandWaterTiles>> ResolveAsync(
        WorldDbContext db, Guid worldId, IReadOnlyList<IslandWaterRow> rows, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(rows);

        var tasks = new Task<IslandWaterTiles>?[rows.Count];
        WorldPlan? plan = null;
        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            if (row.IsWasted || !IslandWater.IsComputedOnDemand(row.GenerationVersion))
            {
                continue;
            }

            var key = (worldId, row.Id);
            if (!_cache.TryGetValue(key, out Lazy<Task<IslandWaterTiles>>? cached))
            {
                // A miss: the world's options are needed, read here while the caller's context is alive (the computation outlives the request).
                plan ??= await PlanAsync(db, worldId, cancellationToken).ConfigureAwait(false);
                cached = GetOrAdd(key, row, plan);
            }

            tasks[i] = cached!.Value;
        }

        var result = new IslandWaterTiles[rows.Count];
        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            result[i] = tasks[i] is { } task
                ? await Await(key: (worldId, row.Id), task, cancellationToken).ConfigureAwait(false)
                : new IslandWaterTiles(row.Id, row.Index, row.IsWasted, row.StoredRivers, row.StoredBogs, row.StoredInlandLakes);
        }

        return result;
    }

    private async Task<IslandWaterTiles> Await((Guid WorldId, Guid IslandId) key, Task<IslandWaterTiles> task, CancellationToken cancellationToken)
    {
        try
        {
            return await task.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception) when (task.IsFaulted)
        {
            // Drop a failed computation so the next request tries again.
            _cache.Remove(key);
            throw;
        }
    }

    private Lazy<Task<IslandWaterTiles>> GetOrAdd((Guid WorldId, Guid IslandId) key, IslandWaterRow row, WorldPlan plan)
    {
        // The lock makes "look up, else add" one step, so racing first requests share one Lazy and the island is computed once.
        lock (_gate)
        {
            if (_cache.TryGetValue(key, out Lazy<Task<IslandWaterTiles>>? existing))
            {
                return existing!;
            }

            var lazy = new Lazy<Task<IslandWaterTiles>>(() => Task.Run(() => ComputeAsync(row, plan)), LazyThreadSafetyMode.ExecutionAndPublication);
            _cache.Set(key, lazy, new MemoryCacheEntryOptions { SlidingExpiration = SlidingExpiration });
            return lazy;
        }
    }

    private async Task<IslandWaterTiles> ComputeAsync(IslandWaterRow row, WorldPlan plan)
    {
        await _cpu.WaitAsync().ConfigureAwait(false);
        try
        {
            var water = IslandWater.Rebuild(plan.Options, plan.Sampler, row.Index, new HexCoord(row.CentreQ, row.CentreR));
            Interlocked.Increment(ref _computed);
            return new IslandWaterTiles(
                row.Id,
                row.Index,
                row.IsWasted,
                [.. water.Rivers.Select(IslandWaterMapping.ToRiverTileRecord)],
                [.. water.Bogs.Select(IslandWaterMapping.ToBogTileRecord)],
                [.. water.InlandLakes.Select(c => new HexPoint(c.Q, c.R))]);
        }
        finally
        {
            _cpu.Release();
        }
    }

    // One sampler for all the islands a request misses, so the islands' shapes and peak plans are built once for them.
    private sealed record WorldPlan(WorldGenerationOptions Options, TerrainSampler Sampler);

    private static async Task<WorldPlan> PlanAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken)
    {
        var world = await db.Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);
        var options = world.ToGenerationOptions();
        return new WorldPlan(options, new TerrainSampler(options));
    }
}

/// <summary>The domain's water tiles as the entity's plain-numeric records.</summary>
internal static class IslandWaterMapping
{
    public static RiverTileRecord ToRiverTileRecord(RiverTile tile) => new(
        tile.Coord.Q,
        tile.Coord.R,
        (int)tile.Shape,
        [.. tile.InDirections.Select(d => (int)d)],
        tile.OutDirection is { } outDirection ? (int)outDirection : null,
        (int)tile.Width);

    public static BogTileRecord ToBogTileRecord(BogTile tile) => new(
        tile.Coord.Q,
        tile.Coord.R,
        (int)tile.Kind,
        [.. tile.InDirections.Select(d => (int)d)],
        tile.OutDirection is { } outDirection ? (int)outDirection : null,
        [.. tile.WaterEdges.Select(d => (int)d)]);
}
