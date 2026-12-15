using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Runes;

/// <summary>An island as the hörgr placement sees it.</summary>
/// <param name="Id">The island's id, handed back on its hörgr.</param>
/// <param name="Index">The island's stable index in its world; breaks ties deterministically.</param>
/// <param name="Free">No settlement on the island (<c>runes.md</c>, "Hörgr": free islands come first).</param>
/// <param name="FreeLandShare">Share of the island's land nobody has built on, 0 to 1; orders the settled islands.</param>
/// <param name="FreeHexes">The land hexes of the island that hold nothing a hörgr must not stand on.</param>
public sealed record HorgrIsland(Guid Id, int Index, bool Free, double FreeLandShare, IReadOnlyList<HexCoord> FreeHexes);

/// <summary>One placed hörgr: where it stands and which rune it holds.</summary>
public readonly record struct PlacedHorgr(Guid IslandId, HexCoord Coord, RuneType Rune);

/// <summary>
/// Places the hörgr of a world when its midgame starts (<c>docs/design/runes.md</c>, "Hörgr"): <c>copies</c> x 24 of them, one
/// rune each, so every rune has exactly <c>copies</c> hörgr. Pure: the same islands, copies and seed always give the same result.
/// </summary>
/// <remarks>
/// Order of islands: free islands first, then settled islands by most free land; inside a group the seed decides (for the settled
/// islands only between equal shares). The hörgr go round that order, one per island and pass; on a later pass an island gives its
/// next free hex, so an island with fewer free hexes than passes drops out. If all islands together hold fewer free hexes than
/// hörgr are due, the result is shorter than <c>copies</c> x 24.
/// </remarks>
public static class HorgrPlacement
{
    private const int IslandSalt = 7_919;
    private const int HexSalt = 104_729;
    private const int RuneSalt = 1_299_709;

    public static IReadOnlyList<PlacedHorgr> Place(IReadOnlyList<HorgrIsland> islands, int copies, int seed)
    {
        ArgumentNullException.ThrowIfNull(islands);
        ArgumentOutOfRangeException.ThrowIfNegative(copies);

        var total = copies * RuneFacts.Count;
        if (total == 0 || islands.Count == 0)
        {
            return [];
        }

        var ordered = OrderIslands(islands, seed);
        var queues = ordered.Select(island => new Queue<HexCoord>(ShuffledHexes(island, seed))).ToList();

        var spots = new List<(Guid IslandId, HexCoord Coord)>(total);
        while (spots.Count < total)
        {
            var progressed = false;
            for (var i = 0; i < ordered.Count && spots.Count < total; i++)
            {
                if (queues[i].TryDequeue(out var coord))
                {
                    spots.Add((ordered[i].Id, coord));
                    progressed = true;
                }
            }

            if (!progressed)
            {
                break;
            }
        }

        var placed = new List<PlacedHorgr>(spots.Count);
        for (var i = 0; i < spots.Count; i++)
        {
            placed.Add(new PlacedHorgr(spots[i].IslandId, spots[i].Coord, RuneAt(i, seed)));
        }

        return placed;
    }

    /// <summary>Free islands first (seeded order), then settled islands, most free land first (seeded order between equals).</summary>
    public static IReadOnlyList<HorgrIsland> OrderIslands(IReadOnlyList<HorgrIsland> islands, int seed) =>
    [
        .. islands
            .OrderByDescending(i => i.Free)
            .ThenByDescending(i => i.Free ? 0 : i.FreeLandShare)
            .ThenBy(i => ValueNoise.Hash2Int(i.Index, 0, seed + IslandSalt))
            .ThenBy(i => i.Index),
    ];

    private static IEnumerable<HexCoord> ShuffledHexes(HorgrIsland island, int seed) =>
        island.FreeHexes
            .Distinct()
            .OrderBy(h => ValueNoise.Hash2Int(h.Q, h.R, seed + HexSalt + island.Index))
            .ThenBy(h => h.Q)
            .ThenBy(h => h.R);

    /// <summary>
    /// The rune of the <paramref name="position"/>th hörgr: each block of 24 positions is a seeded permutation of the whole
    /// futhark, so every rune appears once per block and neighbours in the island order rarely repeat.
    /// </summary>
    private static RuneType RuneAt(int position, int seed)
    {
        var block = position / RuneFacts.Count;
        var slot = position % RuneFacts.Count;
        return RuneFacts.All
            .OrderBy(rune => ValueNoise.Hash2Int((int)rune, block, seed + RuneSalt))
            .ThenBy(rune => (int)rune)
            .ElementAt(slot);
    }
}
