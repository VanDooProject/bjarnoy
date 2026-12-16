using System.Collections.Concurrent;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// For a world whose green islands' water is computed on demand (<see cref="IslandWater.IsComputedOnDemand"/>): which stored island lies at a
/// hex, so a rule that asks about one hex computes the water of that one island and not of the whole world. Kept once per world
/// (<see cref="PerWorldCache{T}"/>, cleared by <see cref="WorldIslandCaches.Invalidate"/> with the rest of the world's island caches), together
/// with the world's generation options and the one plain sampler every island of it is rebuilt with.
/// </summary>
/// <remarks>
/// A hex is mapped to its island by the scan world generation runs: the land boxes that cover the hex are scanned for landmasses
/// (<see cref="IslandWater.LandmassesIn"/>, flood fill from the lattice samples), a landmass is matched to the stored island whose centre it
/// holds, and every land hex and every enclosed-sea (inland lake) hex of it is recorded, so every later lookup in it is one dictionary read.
/// A box is scanned once. Open sea is covered by no box, or by boxes already scanned that left it unmapped, and maps to no island. One
/// limit of the box rule: an enclosed lake whose hexes lie outside every land box of the island around it is not found (a pocket sits
/// inside the island's own extent, which the boxes cover but for a ring closed by two overlapping shapes around a gap between their boxes).
/// </remarks>
public sealed class IslandWaterLocator
{
    private static readonly PerWorldCache<IslandWaterLocator> Cache = WorldIslandCaches.Register(new PerWorldCache<IslandWaterLocator>());

    private readonly Dictionary<HexCoord, IslandWaterRow> _byCentre;
    private readonly ConcurrentDictionary<HexCoord, IslandWaterRow> _islandAt = new();
    private readonly ConcurrentDictionary<(int MinCol, int MinRow, int MaxCol, int MaxRow), bool> _scanned = new();
    private readonly object _gate = new();
    private readonly Lazy<TerrainSampler> _sampler;

    private IslandWaterLocator(Guid worldId, WorldGenerationOptions options, IReadOnlyList<IslandWaterRow> rows)
    {
        WorldId = worldId;
        Options = options;
        _sampler = new Lazy<TerrainSampler>(() => new TerrainSampler(options));
        Rows = rows;
        _byCentre = rows.ToDictionary(r => new HexCoord(r.CentreQ, r.CentreR));
    }

    public Guid WorldId { get; }

    /// <summary>The world's generation options.</summary>
    public WorldGenerationOptions Options { get; }

    /// <summary>The plain sampler (no bog laid over it) every island of the world is rebuilt with, so shapes and peak plans are built once.</summary>
    public TerrainSampler Sampler => _sampler.Value;

    /// <summary>The world's green islands whose water is computed on demand, in index order. Empty for a world that stores its water.</summary>
    public IReadOnlyList<IslandWaterRow> Rows { get; }

    /// <summary>The locator of <paramref name="worldId"/>, built on first use (one island query).</summary>
    public static Task<IslandWaterLocator> ForAsync(WorldDbContext db, Guid worldId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        return ForAsync(WorldIslandCaches.OptionsOf(db), worldId, cancellationToken);
    }

    /// <summary>Like <see cref="ForAsync(WorldDbContext, Guid, CancellationToken)"/>, from the database options of a context.</summary>
    public static Task<IslandWaterLocator> ForAsync(DbContextOptions<WorldDbContext> options, Guid worldId, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(options);
        return Cache.GetAsync(worldId, () => WorldIslandCaches.LoadAsync(options, loadDb => LoadAsync(loadDb, worldId)), cancellationToken);
    }

    private static async Task<IslandWaterLocator> LoadAsync(WorldDbContext db, Guid worldId)
    {
        var rows = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && !i.IsWasted && i.World!.GenerationVersion >= GenerationVersions.V3)
            .OrderBy(i => i.Index)
            .SelectWaterRows()
            .ToListAsync(CancellationToken.None).ConfigureAwait(false);
        var world = await db.Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, CancellationToken.None).ConfigureAwait(false);
        return new IslandWaterLocator(worldId, world.ToGenerationOptions(), rows);
    }

    /// <summary>The stored green island that holds <paramref name="coord"/> (its land or the sea it encloses), or <see langword="null"/> at open sea.</summary>
    public IslandWaterRow? IslandAt(HexCoord coord)
    {
        if (_islandAt.TryGetValue(coord, out var known))
        {
            return known;
        }

        if (Rows.Count == 0)
        {
            return null;
        }

        var shapes = IslandWater.ShapesCovering(Sampler, coord);
        if (shapes.Count == 0 || shapes.All(IsScanned))
        {
            return null;
        }

        lock (_gate)
        {
            foreach (var shape in shapes)
            {
                if (IsScanned(shape))
                {
                    continue;
                }

                Scan(shape);
                _scanned[KeyOf(shape)] = true;
            }
        }

        return _islandAt.GetValueOrDefault(coord);
    }

    /// <summary>
    /// The water, as the rules look it up, of the green island that holds <paramref name="coord"/> (computed through <paramref name="source"/>
    /// when it is not kept yet), or <see langword="null"/> when no island does.
    /// </summary>
    public IslandRules? RulesAt(IslandWaterSource source, HexCoord coord) => EntryAt(source, coord)?.Rules;

    /// <summary>Like <see cref="RulesAt"/>, with the island's water as the entity stores it as well.</summary>
    public IslandWaterEntry? EntryAt(IslandWaterSource source, HexCoord coord) =>
        IslandAt(coord) is { } row ? source.Get(this, row) : null;

    private static (int, int, int, int) KeyOf(IslandShape shape) => (shape.MinCol, shape.MinRow, shape.MaxCol, shape.MaxRow);

    private bool IsScanned(IslandShape shape) => _scanned.ContainsKey(KeyOf(shape));

    private void Scan(IslandShape shape)
    {
        foreach (var mass in IslandWater.LandmassesIn(Sampler, shape))
        {
            // The island world generation stored for this landmass is the one whose centre it holds.
            var row = mass.Tiles.Select(t => _byCentre.GetValueOrDefault(t)).FirstOrDefault(r => r is not null);
            if (row is null)
            {
                continue;
            }

            foreach (var tile in mass.Tiles)
            {
                _islandAt[tile] = row;
            }

            foreach (var tile in mass.EnclosedWater)
            {
                _islandAt[tile] = row;
            }
        }
    }
}
