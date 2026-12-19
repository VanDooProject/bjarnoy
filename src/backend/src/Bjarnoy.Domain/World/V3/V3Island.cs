using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.World.V3;

/// <summary>
/// The V3 parameters (the approved "round 9: peak rules" configuration of the worldgen preview). Mirrors <c>V3Params</c> in
/// <c>src/frontend/src/lib/map/v3Island.ts</c>.
/// </summary>
internal sealed record V3Params
{
    /// <summary>Farthest-point spread of the bogs over usable ground: the next bog goes where the island is farthest from every bog, until none is this far.</summary>
    public int CellSpacing { get; init; } = 10;

    /// <summary>Moss radius around the lake anchor.</summary>
    public int MossRadius { get; init; } = 3;

    /// <summary>Clear hexes kept between two bogs.</summary>
    public int BogGap { get; init; } = 2;

    /// <summary>Largest drawn lake size; tight ground falls back to smaller lakes down to 3.</summary>
    public int LakeMax { get; init; } = 6;

    /// <summary>Target preferences in hexes: a join or a lake inlet counts this much closer, a new mouth this much further.</summary>
    public double JoinBonus { get; init; } = 4;

    public double LakeBonus { get; init; } = 8;

    public double MouthPenalty { get; init; } = 10;

    public double MouthSpacing { get; init; } = 6;

    /// <summary>Springs one delta (river mouth) may take.</summary>
    public int DeltaCap { get; init; } = 4;

    public int RouteTries { get; init; } = 6;

    public int RouteBudget { get; init; } = 20000;

    public double BogEdgeCost { get; init; } = 6;

    public double RiverGapCost { get; init; } = 3;

    public double ExploreCost { get; init; } = 100;

    public int MeanderPasses { get; init; } = 2;

    public int MeanderRun { get; init; } = 2;

    public double MeanderBig { get; init; } = 0.5;

    public int MeanderGap { get; init; } = 1;

    /// <summary>Min beach distance for any bog tile (R7: more than 2 from sand and sea).</summary>
    public int BogBeachMin { get; init; } = 3;

    /// <summary>Step cost beside the beach: x2 on the beach, x1 one in, x0.5, x0.25.</summary>
    public double ShoreCost { get; init; } = 12;

    /// <summary>Extra cost of a gorge hex.</summary>
    public double GorgeCost { get; init; } = 2.5;

    /// <summary>Share of river-less lakes that spawn a river, and of single-inlet lakes that become a sink.</summary>
    public double SpawnChance { get; init; } = 0.1;

    public double SinkChance { get; init; } = 0.05;

    /// <summary>Springs: one per this many land tiles, at most <see cref="MaxSprings"/>, at least <see cref="SpringSpacing"/> apart.</summary>
    public int TilesPerSpring { get; init; } = 170;

    public int MaxSprings { get; init; } = 48;

    public double SpringSpacing { get; init; } = 6;

    /// <summary>A stream widens on the first Straight tile at or after this share of its run's length (the spring is tile 0) that is not beside a mountain and has no gorge below it on its run; 2 or more turns the rule off.</summary>
    public double StreamWidenShare { get; init; } = 0.3;

    public static V3Params Default { get; } = new();
}

/// <summary>What a bog tile is before the art is picked.</summary>
internal enum V3BogKind : byte
{
    Moss = 0,
    Lake = 1,

    /// <summary>Moss touching the lake.</summary>
    Shore = 2,
}

internal enum V3LakeRole
{
    /// <summary>A river runs through.</summary>
    River,

    /// <summary>None runs through.</summary>
    Still,

    /// <summary>It starts a river.</summary>
    Spawn,

    /// <summary>A river ends in it.</summary>
    Sink,
}

internal sealed class V3Lake
{
    public int Anchor;
    public List<int> Tiles = [];
    public V3LakeRole Role;
}

/// <summary>A peak spring slot on a mountain of the island: the cell (index), its outflow edge and the slot's index in the plan.</summary>
internal readonly record struct V3SpringSlot(int Tile, int Edge, int Slot);

/// <summary>One island, indexed: tile <c>i</c> has neighbour <c>Nb[i * 6 + d]</c> (-1: sea or another island). Mirrors <c>V3Island</c> in <c>v3Island.ts</c>.</summary>
internal sealed class V3Island
{
    public int[] Q = [];
    public int[] R = [];
    public Terrain[] Terrain = [];
    public int[] Nb = [];

    /// <summary>Tile has a sea neighbour.</summary>
    public byte[] Coastal = [];

    public List<V3SpringSlot> SpringSlots = [];

    /// <summary>Per tile the gorge's two edges, -1 when the tile is no gorge.</summary>
    public int[] GorgeA = [];

    public int[] GorgeB = [];
    public int Seed;
    private int _minQ;
    private int _minR;
    private int _w;
    private int _h;
    private int[] _grid = [];

    public int N => Q.Length;

    public bool IsGorge(int i) => GorgeA[i] >= 0;

    /// <summary>Index of the tile at (q, r), -1 off the island.</summary>
    public int At(int q, int r)
    {
        var x = q - _minQ;
        var y = r - _minR;
        if ((uint)x >= (uint)_w || (uint)y >= (uint)_h)
        {
            return -1;
        }

        return _grid[(y * _w) + x];
    }

    public HexCoord Coord(int i) => new(Q[i], R[i]);

    /// <summary>Builds the island from its tiles, which must be sorted by (Q, R) (the index order breaks ties).</summary>
    public static V3Island Build(
        IReadOnlyList<HexCoord> tiles,
        Func<HexCoord, Terrain> terrainOf,
        IReadOnlyList<PeakSpring> springs,
        IReadOnlyList<PeakGorge> gorges,
        int seed)
    {
        var n = tiles.Count;
        var isl = new V3Island
        {
            Q = new int[n],
            R = new int[n],
            Terrain = new Terrain[n],
            Nb = new int[n * 6],
            Coastal = new byte[n],
            GorgeA = new int[n],
            GorgeB = new int[n],
            Seed = seed,
        };
        Array.Fill(isl.Nb, -1);
        Array.Fill(isl.GorgeA, -1);
        Array.Fill(isl.GorgeB, -1);
        int minQ = int.MaxValue, maxQ = int.MinValue, minR = int.MaxValue, maxR = int.MinValue;
        for (var i = 0; i < n; i++)
        {
            isl.Q[i] = tiles[i].Q;
            isl.R[i] = tiles[i].R;
            isl.Terrain[i] = terrainOf(tiles[i]);
            minQ = Math.Min(minQ, tiles[i].Q);
            maxQ = Math.Max(maxQ, tiles[i].Q);
            minR = Math.Min(minR, tiles[i].R);
            maxR = Math.Max(maxR, tiles[i].R);
        }

        isl._minQ = minQ;
        isl._minR = minR;
        isl._w = maxQ - minQ + 1;
        isl._h = maxR - minR + 1;
        isl._grid = new int[isl._w * isl._h];
        Array.Fill(isl._grid, -1);
        for (var i = 0; i < n; i++)
        {
            isl._grid[((isl.R[i] - minR) * isl._w) + (isl.Q[i] - minQ)] = i;
        }

        for (var i = 0; i < n; i++)
        {
            for (var d = 0; d < 6; d++)
            {
                var j = isl.At(isl.Q[i] + HexCoord.Directions[d].Q, isl.R[i] + HexCoord.Directions[d].R);
                if (j >= 0)
                {
                    isl.Nb[(i * 6) + d] = j;
                }
                else
                {
                    isl.Coastal[i] = 1;
                }
            }
        }

        for (var slot = 0; slot < springs.Count; slot++)
        {
            var j = isl.At(springs[slot].Cell.Q, springs[slot].Cell.R);
            if (j >= 0 && isl.Terrain[j] == World.Terrain.Mountain)
            {
                isl.SpringSlots.Add(new V3SpringSlot(j, springs[slot].Edge, slot));
            }
        }

        foreach (var g in gorges)
        {
            var j = isl.At(g.Cell.Q, g.Cell.R);
            if (j >= 0)
            {
                isl.GorgeA[j] = g.EdgeA;
                isl.GorgeB[j] = g.EdgeB;
            }
        }

        return isl;
    }
}
