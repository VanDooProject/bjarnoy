using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// What a reader asks the island table for to get an island's water (<see cref="IslandWaterSource.ResolveAsync"/>): the stored water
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

/// <summary>Reads the island rows that <see cref="IslandWaterSource"/> needs.</summary>
public static class IslandWaterRows
{
    /// <summary>The columns <see cref="IslandWaterSource.ResolveAsync"/> needs from <paramref name="islands"/>, in one projection.</summary>
    public static IQueryable<IslandWaterRow> SelectWaterRows(this IQueryable<IslandEntity> islands)
    {
        ArgumentNullException.ThrowIfNull(islands);
        return islands.Select(i => new IslandWaterRow(
            i.Id, i.Index, i.CentreQ, i.CentreR, i.IsWasted, i.World!.GenerationVersion, i.RiverTiles, i.BogTiles, i.InlandLakeTiles));
    }

    /// <summary>
    /// The islands of <paramref name="worldId"/> whose water is stored (every island of a version-1 or -2 world, the wasted islands of a
    /// version-3 world), with their stored water, in index order. Nothing is computed.
    /// </summary>
    public static async Task<IReadOnlyList<IslandWaterTiles>> StoredForWorldAsync(
        WorldDbContext db, Guid worldId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        var rows = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && (i.IsWasted || i.World!.GenerationVersion < GenerationVersions.V3))
            .OrderBy(i => i.Index)
            .SelectWaterRows()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(r => new IslandWaterTiles(r.Id, r.Index, r.IsWasted, r.StoredRivers, r.StoredBogs, r.StoredInlandLakes))];
    }

    /// <summary>
    /// The river and bog tiles of <paramref name="worldId"/> on <paramref name="coords"/> only: from the stored columns, and for a
    /// version-3 world's green islands from the islands those hexes lie on (computed when not kept yet), not from the whole world.
    /// </summary>
    public static async Task<IslandWaterLookup> LookupAsync(
        this IslandWaterSource source, WorldDbContext db, Guid worldId, IReadOnlyCollection<HexCoord> coords, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(source);
        ArgumentNullException.ThrowIfNull(coords);
        var stored = await StoredForWorldAsync(db, worldId, cancellationToken).ConfigureAwait(false);
        var rivers = stored.SelectMany(i => i.Rivers).ToDictionary(t => new HexCoord(t.Q, t.R));
        var bogs = stored.SelectMany(i => i.Bogs).ToDictionary(t => new HexCoord(t.Q, t.R));
        var locator = await IslandWaterLocator.ForAsync(db, worldId, cancellationToken).ConfigureAwait(false);
        if (locator.Rows.Count > 0)
        {
            foreach (var coord in coords)
            {
                if (locator.EntryAt(source, coord) is not { } entry)
                {
                    continue;
                }

                foreach (var river in entry.Tiles.Rivers.Where(t => t.Q == coord.Q && t.R == coord.R))
                {
                    rivers[coord] = river;
                }

                foreach (var bog in entry.Tiles.Bogs.Where(t => t.Q == coord.Q && t.R == coord.R))
                {
                    bogs[coord] = bog;
                }
            }
        }

        return new IslandWaterLookup(rivers, bogs);
    }

    /// <summary>
    /// Every island of <paramref name="worldId"/> (the green ones only unless <paramref name="includeWasted"/>) with its water, in index order.
    /// This computes every green island of a version-3 world: use it only where the whole world is wanted.
    /// </summary>
    public static async Task<IReadOnlyList<IslandWaterTiles>> ForWorldAsync(
        this IslandWaterSource source, WorldDbContext db, Guid worldId, bool includeWasted, CancellationToken cancellationToken = default)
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

/// <summary>The river and bog tile (as the entity stores them) on some hexes of a world; see <see cref="IslandWaterRows.LookupAsync"/>.</summary>
public sealed class IslandWaterLookup(
    IReadOnlyDictionary<HexCoord, RiverTileRecord> rivers, IReadOnlyDictionary<HexCoord, BogTileRecord> bogs)
{
    public RiverTileRecord? RiverAt(HexCoord coord) => rivers.TryGetValue(coord, out var tile) ? tile : null;

    public BogTileRecord? BogAt(HexCoord coord) => bogs.TryGetValue(coord, out var tile) ? tile : null;
}

/// <summary>
/// One computed island's water in the two shapes its readers want: as the entity stores it (<see cref="Tiles"/>, what the terrain chunks
/// send) and as the rules look it up (<see cref="Rules"/>). Both belong to one cache entry, so they age out together.
/// </summary>
public sealed class IslandWaterEntry(IslandWaterTiles tiles, IslandRules rules)
{
    public IslandWaterTiles Tiles { get; } = tiles;

    public IslandRules Rules { get; } = rules;
}

/// <summary>One green island's water as the game rules look it up by hex.</summary>
/// <param name="Rivers">Its river tiles by hex.</param>
/// <param name="Overlay">The terrain its bog and inland lakes lay over the seed's (<see cref="Terrain.Bog"/>, <see cref="Terrain.Lake"/>, <see cref="Terrain.InlandLake"/>) by hex.</param>
/// <param name="BogKinds">The kind of each of its bog hexes.</param>
public sealed record IslandRules(
    Dictionary<HexCoord, RiverTile> Rivers,
    IReadOnlyDictionary<HexCoord, Terrain> Overlay,
    IReadOnlyDictionary<HexCoord, BogTileKind> BogKinds);

/// <summary>
/// The water of a world's islands. A version-1 or -2 island stores it (<see cref="IslandEntity.RiverTiles"/> and friends); a version-3
/// green island stores nothing: its water is computed from the world's options and the island (<see cref="IslandWater.Rebuild"/>) the
/// first time something asks for that island, and kept in an <see cref="IMemoryCache"/> keyed by (world, island) and shared by every
/// request. Island ids are new whenever a world's islands are replaced, so a reseed never meets an old entry (which just ages out).
/// </summary>
/// <remarks>
/// The readers are static helpers with a <see cref="WorldDbContext"/> in hand (<see cref="WorldRivers"/>, <see cref="WorldTerrain"/>,
/// the island payloads), so they all reach the one process-wide <see cref="Shared"/> instance. Its cache holds at most
/// <see cref="MaxCachedIslands"/> islands (each entry carries both the stored-shape and the lookup-shape copy of one island's water, and
/// nothing else keeps a copy), the least recently used first out; an evicted island is computed again when asked for again.
/// </remarks>
public sealed class IslandWaterSource
{
    /// <summary>How many islands' computed water the shared source keeps.</summary>
    public const int MaxCachedIslands = 1500;

    /// <summary>The process-wide source every static reader goes through.</summary>
    public static IslandWaterSource Shared { get; } = new(new MemoryCache(new MemoryCacheOptions { SizeLimit = MaxCachedIslands }));

    private static readonly TimeSpan SlidingExpiration = TimeSpan.FromMinutes(30);

    private readonly IMemoryCache _cache;
    private readonly SemaphoreSlim _cpu = new(WorldGenerator.MaxParallelism);
    // Bounds how many islands of the async batch path run on pool threads at once, so islands waiting for a CPU slot hold no thread.
    private readonly SemaphoreSlim _batch = new(WorldGenerator.MaxParallelism);
    private readonly object _gate = new();
    // Computations that have not finished, so a full cache that drops a fresh entry still lets racing callers share the one in flight.
    private readonly Dictionary<(Guid, Guid), Lazy<IslandWaterEntry>> _inFlight = [];
    private readonly ConcurrentDictionary<Guid, int> _computedPerWorld = new();
    private int _computed;

    public IslandWaterSource(IMemoryCache cache)
    {
        ArgumentNullException.ThrowIfNull(cache);
        _cache = cache;
    }

    /// <summary>How many islands this source has computed (a cache hit does not count).</summary>
    public int ComputeCount => Volatile.Read(ref _computed);

    /// <summary>How many islands of <paramref name="worldId"/> this source has computed.</summary>
    public int ComputeCountOf(Guid worldId) => _computedPerWorld.GetValueOrDefault(worldId);

    /// <summary>
    /// The water of exactly <paramref name="rows"/> (island rows of <paramref name="worldId"/>), in the same order: the stored columns for
    /// a version-1 or -2 island and for a wasted island, and for a version-3 green island the computed water, computed once however many
    /// requests ask at the same time. Islands not in <paramref name="rows"/> are not touched.
    /// </summary>
    public Task<IReadOnlyList<IslandWaterTiles>> ResolveAsync(
        WorldDbContext db, Guid worldId, IReadOnlyList<IslandWaterRow> rows, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        // Read the options here while the caller's context is alive: the locator outlives the request.
        return ResolveAsync(WorldIslandCaches.OptionsOf(db), worldId, rows, cancellationToken);
    }

    /// <summary>Like <see cref="ResolveAsync(WorldDbContext, Guid, IReadOnlyList{IslandWaterRow}, CancellationToken)"/>, for a caller that holds the database options (a cached loader) and no context of the request.</summary>
    public async Task<IReadOnlyList<IslandWaterTiles>> ResolveAsync(
        DbContextOptions<WorldDbContext> dbOptions, Guid worldId, IReadOnlyList<IslandWaterRow> rows, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbOptions);
        ArgumentNullException.ThrowIfNull(rows);

        var computed = new Task<IslandWaterEntry>?[rows.Count];
        IslandWaterLocator? locator = null;
        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            if (row.IsWasted || !IslandWater.IsComputedOnDemand(row.GenerationVersion))
            {
                continue;
            }

            locator ??= await IslandWaterLocator.ForAsync(dbOptions, worldId, cancellationToken).ConfigureAwait(false);
            computed[i] = ComputeInBatchAsync(locator, row);
        }

        await Task.WhenAll(computed.OfType<Task>()).WaitAsync(cancellationToken).ConfigureAwait(false);
        var result = new IslandWaterTiles[rows.Count];
        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            result[i] = computed[i] is { } task
                ? task.Result.Tiles
                : new IslandWaterTiles(row.Id, row.Index, row.IsWasted, row.StoredRivers, row.StoredBogs, row.StoredInlandLakes);
        }

        return result;
    }

    private async Task<IslandWaterEntry> ComputeInBatchAsync(IslandWaterLocator locator, IslandWaterRow row)
    {
        // The slot is taken before the thread is: islands waiting their turn hold no pool thread.
        await _batch.WaitAsync(CancellationToken.None).ConfigureAwait(false);
        try
        {
            return await Task.Run(() => Get(locator, row), CancellationToken.None).ConfigureAwait(false);
        }
        finally
        {
            _batch.Release();
        }
    }

    /// <summary>
    /// The water of the green version-3 island <paramref name="row"/> of <paramref name="locator"/>'s world, computed on this thread when it
    /// is not kept yet (about 5 to 50 ms for an island). Racing callers share one computation.
    /// </summary>
    public IslandWaterEntry Get(IslandWaterLocator locator, IslandWaterRow row)
    {
        ArgumentNullException.ThrowIfNull(locator);
        ArgumentNullException.ThrowIfNull(row);

        var key = (locator.WorldId, row.Id);
        var lazy = GetOrAdd(key, locator, row);
        try
        {
            var entry = lazy.Value;
            Finished(key, lazy);
            return entry;
        }
        catch (Exception)
        {
            // Drop a failed computation (and only that one) so the next request tries again.
            lock (_gate)
            {
                if (_cache.TryGetValue(key, out Lazy<IslandWaterEntry>? current) && ReferenceEquals(current, lazy))
                {
                    _cache.Remove(key);
                }

                if (_inFlight.TryGetValue(key, out var flying) && ReferenceEquals(flying, lazy))
                {
                    _inFlight.Remove(key);
                }
            }

            throw;
        }
    }

    private void Finished((Guid, Guid) key, Lazy<IslandWaterEntry> lazy)
    {
        lock (_gate)
        {
            if (_inFlight.TryGetValue(key, out var flying) && ReferenceEquals(flying, lazy))
            {
                _inFlight.Remove(key);
            }
        }
    }

    private Lazy<IslandWaterEntry> GetOrAdd((Guid WorldId, Guid IslandId) key, IslandWaterLocator locator, IslandWaterRow row)
    {
        // The lock makes "look up, else add" one step, so racing first requests share one Lazy and the island is computed once.
        lock (_gate)
        {
            if (_cache.TryGetValue(key, out Lazy<IslandWaterEntry>? existing))
            {
                return existing!;
            }

            if (_inFlight.TryGetValue(key, out var flying))
            {
                return flying;
            }

            var lazy = new Lazy<IslandWaterEntry>(() => Compute(locator, row), LazyThreadSafetyMode.ExecutionAndPublication);
            _inFlight[key] = lazy;
            _cache.Set(key, lazy, new MemoryCacheEntryOptions { SlidingExpiration = SlidingExpiration, Size = 1 });
            return lazy;
        }
    }

    private IslandWaterEntry Compute(IslandWaterLocator locator, IslandWaterRow row)
    {
        _cpu.Wait();
        try
        {
            var water = IslandWater.Rebuild(locator.Options, locator.Sampler, row.Index, new HexCoord(row.CentreQ, row.CentreR));
            Interlocked.Increment(ref _computed);
            _computedPerWorld.AddOrUpdate(locator.WorldId, 1, static (_, n) => n + 1);
            var tiles = new IslandWaterTiles(
                row.Id,
                row.Index,
                row.IsWasted,
                [.. water.Rivers.Select(IslandWaterMapping.ToRiverTileRecord)],
                [.. water.Bogs.Select(IslandWaterMapping.ToBogTileRecord)],
                [.. water.InlandLakes.Select(c => new HexPoint(c.Q, c.R))]);
            return new IslandWaterEntry(tiles, IslandWaterMapping.ToRules(water));
        }
        finally
        {
            _cpu.Release();
        }
    }
}

/// <summary>The domain's water tiles as the entity's plain-numeric records.</summary>
internal static class IslandWaterMapping
{
    public static IslandRules ToRules(IslandWaterData water)
    {
        var overlay = new Dictionary<HexCoord, Terrain>();
        var kinds = new Dictionary<HexCoord, BogTileKind>();
        foreach (var tile in water.Bogs)
        {
            overlay[tile.Coord] = tile.Kind == BogTileKind.Lake ? Terrain.Lake : Terrain.Bog;
            kinds[tile.Coord] = tile.Kind;
        }

        // Green island: its inland lakes are water to the rules at once (a wasted island's only once revealed).
        foreach (var coord in water.InlandLakes)
        {
            overlay[coord] = Terrain.InlandLake;
        }

        return new IslandRules(water.Rivers.ToDictionary(t => t.Coord), overlay, kinds);
    }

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
