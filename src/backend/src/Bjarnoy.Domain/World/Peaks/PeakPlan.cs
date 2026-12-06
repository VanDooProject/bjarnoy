namespace Bjarnoy.Domain.World.Peaks;

/// <summary>
/// The directions of the peak rule (<c>scripts/mountain-gen-v2/peak_rule.py</c>, <c>DIRA</c>): the game's own frame,
/// so a direction index is a <see cref="HexCoord.Directions"/> index and a rotation turns k into k + 1.
/// </summary>
public static class PeakFrame
{
    /// <summary>The six directions as (q, r) steps, the order of <see cref="HexCoord.Directions"/>.</summary>
    internal static readonly HexCoord[] Dirs =
    [
        new(1, 0), new(1, -1), new(0, -1), new(-1, 0), new(-1, 1), new(0, 1),
    ];
}

/// <summary>Which kind of piece a range piece is: the range's core, a piece of its main way, a piece of an arm, or a foothill.</summary>
public enum PeakPieceKind
{
    Core,
    Main,
    Arm,
    Foothill,
}

/// <summary>What a mountain hex is within its piece (the singleTile art picks the shape from it).</summary>
public enum PeakCellRole
{
    Summit,
    Crest,
    Shoulder,
}

/// <summary>Whether a spring slot's look reads well in its placed rotation or is the plain fallback of the piece's shape.</summary>
public enum PeakSpringTier
{
    Reads,
    Plain,
}

/// <summary>A piece exit: the cell it leaves from and the direction (a <see cref="HexCoord.Directions"/> index).</summary>
public readonly record struct PeakExit(HexCoord Cell, int Dir);

/// <summary>
/// One placed piece of a peak plan. <paramref name="Base"/>: the base art its (single) hex draws instead of the grass
/// tile's, turned by <paramref name="BaseRot"/> on top of <paramref name="Rotation"/>; null when it has none.
/// </summary>
public sealed record PeakPiece(
    string Name,
    HexCoord Anchor,
    int Rotation,
    int Range,
    PeakPieceKind Kind,
    IReadOnlyList<HexCoord> Cells,
    IReadOnlyList<PeakExit> Exits,
    string? Base = null,
    int BaseRot = 0);

/// <summary>A spring slot: the look the water rule offers, where it sits and the edge its water leaves by.</summary>
public sealed record PeakSpring(
    string Look,
    HexCoord LookAnchor,
    int LookRotation,
    HexCoord Cell,
    int Edge,
    PeakSpringTier Tier);

/// <summary>A gorge: a single-hex bend piece and the two edges the gorge runs through.</summary>
public sealed record PeakGorge(HexCoord Cell, int EdgeA, int EdgeB);

/// <summary>
/// The peak rule's answer for one green island (mountain generation version 2): every placed piece, the role of every
/// mountain hex, the shoulders drawn as corries, the spring slots and the gorges.
/// </summary>
public sealed class PeakPlan
{
    internal PeakPlan(
        IReadOnlyList<PeakPiece> pieces,
        IReadOnlyDictionary<HexCoord, PeakCellRole> roles,
        IReadOnlySet<HexCoord> shoulders,
        IReadOnlyList<PeakSpring> springs,
        IReadOnlyList<PeakGorge> gorges)
    {
        Pieces = pieces;
        Roles = roles;
        Shoulders = shoulders;
        Springs = springs;
        Gorges = gorges;
        Mountains = new HashSet<HexCoord>(roles.Keys);
    }

    /// <summary>Every placed piece, in placement order.</summary>
    public IReadOnlyList<PeakPiece> Pieces { get; }

    /// <summary>The role of every mountain hex.</summary>
    public IReadOnlyDictionary<HexCoord, PeakCellRole> Roles { get; }

    /// <summary>The shoulder hexes drawn as corries (the others are tables).</summary>
    public IReadOnlySet<HexCoord> Shoulders { get; }

    /// <summary>The spring slots, in piece order.</summary>
    public IReadOnlyList<PeakSpring> Springs { get; }

    /// <summary>The gorges, in piece order.</summary>
    public IReadOnlyList<PeakGorge> Gorges { get; }

    /// <summary>Every mountain hex of the island: all cells of all pieces, foothills included.</summary>
    public IReadOnlySet<HexCoord> Mountains { get; }

    /// <summary>The mountain shape a mountain hex is drawn with under the singleTile art (<see langword="null"/> off the plan).</summary>
    public MountainShape? ShapeAt(HexCoord coord)
    {
        if (!Roles.TryGetValue(coord, out var role))
        {
            return null;
        }

        return role switch
        {
            PeakCellRole.Summit => MountainShape.Cone,
            PeakCellRole.Crest => MountainShape.Saddleback,
            _ => Shoulders.Contains(coord) ? MountainShape.Corrie : MountainShape.Table,
        };
    }
}

/// <summary>One hex of a green island where the peak rule may put a mountain. Mirrors <c>PeakEligibleCell</c> in <c>worldGenerator.ts</c>.</summary>
public readonly record struct PeakEligibleCell(int Q, int R, double S, double D, double W, int Axis);

/// <summary>What the peak rule reads of one green island. Mirrors <c>PeakIslandInput</c> in <c>worldGenerator.ts</c>.</summary>
public sealed record PeakIslandInput(
    int CellCol,
    int CellRow,
    double Len,
    IReadOnlyList<HexCoord> Land,
    IReadOnlyList<PeakEligibleCell> Eligible)
{
    /// <summary>
    /// The digest both ports compute over their own island input (<c>input_digest</c> in <c>peak_rule.py</c>):
    /// <c>h = (h * 31 + v) mod 2^32</c> over q, r of every land hex, then q, r, axis, floor(1000 s), floor(1000 d),
    /// floor(1000 w) of every eligible hex.
    /// </summary>
    public uint Digest()
    {
        uint h = 0;
        foreach (var c in Land)
        {
            h = Mix(h, c.Q);
            h = Mix(h, c.R);
        }

        foreach (var e in Eligible)
        {
            h = Mix(h, e.Q);
            h = Mix(h, e.R);
            h = Mix(h, e.Axis);
            h = Mix(h, (int)Math.Floor(e.S * 1000));
            h = Mix(h, (int)Math.Floor(e.D * 1000));
            h = Mix(h, (int)Math.Floor(e.W * 1000));
        }

        return h;
    }

    private static uint Mix(uint h, int v) => unchecked((h * 31) + (uint)v);
}
