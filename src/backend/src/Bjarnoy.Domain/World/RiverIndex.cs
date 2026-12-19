using System.Collections.Concurrent;

namespace Bjarnoy.Domain.World;

/// <summary>
/// A world's river tiles as the two lookups a land army's pathfinding needs
/// (<see cref="Movement.HexPathfinder.FindPath"/>'s <c>isRiver</c> and <c>isWideRiver</c>):
/// built from the persisted tiles; one instance per world is kept and shared (<c>WorldRivers</c>), so it is thread-safe.
/// </summary>
public sealed class RiverIndex
{
    private readonly Dictionary<HexCoord, RiverTile> _tiles;
    // Concurrent: one index per world is cached and shared by every request (WorldRivers).
    private readonly ConcurrentDictionary<HexCoord, bool> _wide = new();
    private readonly Func<HexCoord, Dictionary<HexCoord, RiverTile>?>? _islandRivers;

    /// <param name="fords">The world's ford hexes: the bear rapids camps' hexes (wide river a land army wades at the stream price, <c>BridgeIndex</c>). Default: none.</param>
    /// <param name="islandRivers">
    /// For islands whose rivers are computed on first use instead of held up front: the rivers (by hex) of the island that
    /// <paramref name="tiles"/> does not cover and that lies at the asked hex, or <see langword="null"/> for none. The dictionary must not change
    /// once returned (a river never crosses to another island, so the wide-river rule only ever reads the one island's tiles).
    /// </param>
    public RiverIndex(IEnumerable<RiverTile> tiles, IEnumerable<HexCoord>? fords = null, Func<HexCoord, Dictionary<HexCoord, RiverTile>?>? islandRivers = null)
    {
        _islandRivers = islandRivers;
        ArgumentNullException.ThrowIfNull(tiles);
        Fords = fords is null ? new HashSet<HexCoord>() : fords.ToHashSet();
        _tiles = [];
        foreach (var tile in tiles)
        {
            _tiles[tile.Coord] = tile;
        }
    }

    /// <summary>The ford hexes of the world: every bear rapids camp's hex, guarded or cleared. <see cref="IsWide"/> still says wide for them.</summary>
    public IReadOnlySet<HexCoord> Fords { get; }

    /// <summary>The tile on <paramref name="hex"/>, or <see langword="null"/>.</summary>
    public RiverTile? TileAt(HexCoord hex) => TileAndNeighbours(hex, out _);

    /// <summary>True when a river tile stands on <paramref name="hex"/>.</summary>
    public bool IsRiver(HexCoord hex) => TileAndNeighbours(hex, out _) is not null;

    /// <summary>True when the river tile on <paramref name="hex"/> is wide (impassable to a land army); the rule is <c>RiverGenerator.IsWideRiver</c> (at least two river-width arms), the one valley streams are generated against.</summary>
    public bool IsWide(HexCoord hex)
    {
        if (_wide.TryGetValue(hex, out var known))
        {
            return known;
        }

        return TileAndNeighbours(hex, out var around) is { } tile && _wide.GetOrAdd(hex, _ => RiverGenerator.IsWideRiver(tile, around!));
    }

    // The tile on the hex and the tiles around it (the stored index, or the lazily computed island's).
    private RiverTile? TileAndNeighbours(HexCoord hex, out Dictionary<HexCoord, RiverTile>? around)
    {
        if (_tiles.TryGetValue(hex, out var tile))
        {
            around = _tiles;
            return tile;
        }

        around = _islandRivers?.Invoke(hex);
        return around is not null && around.TryGetValue(hex, out tile) ? tile : null;
    }
}
