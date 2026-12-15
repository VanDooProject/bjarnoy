using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Movement;

/// <summary>
/// An axial box of hexes (both ends included): the part of a world whose walls and bridges a set of routes can touch, so a read of the
/// world's walls need not load the rest of the world. Pure.
/// </summary>
/// <remarks>
/// <see cref="HexPathfinder.Search"/> never leaves the box around its two endpoints, padded by <c>max(10, distance)</c>, so a route
/// between hexes of a point set only meets walls inside <see cref="ForRoutesAmong"/> of that set. A route from a hex found on such a route
/// (the hex an army meets a wall at, where gathering groups meet) to a hex of the set stays inside the box too: the padding
/// is a multiple of the set's diameter.
/// </remarks>
public readonly record struct HexArea(int QMin, int QMax, int RMin, int RMax)
{
    /// <summary>How many times <c>max(10, diameter)</c> the box is padded by: the route itself, and one more route from a hex found on it.</summary>
    public const int PaddingFactor = 4;

    /// <summary>Hexes beyond the padding the wall rules look at (a plain piece is a half-open end by its neighbours).</summary>
    public const int NeighbourMargin = 2;

    /// <summary>Whether <paramref name="hex"/> lies inside the box.</summary>
    public bool Contains(HexCoord hex) => hex.Q >= QMin && hex.Q <= QMax && hex.R >= RMin && hex.R <= RMax;

    /// <summary>Whether every hex of <paramref name="other"/> lies inside this box.</summary>
    public bool Covers(HexArea other) => other.QMin >= QMin && other.QMax <= QMax && other.RMin >= RMin && other.RMax <= RMax;

    /// <summary>
    /// The box every route between hexes of <paramref name="points"/> stays in (see the type's remarks), or <see langword="null"/> for no point.
    /// </summary>
    public static HexArea? ForRoutesAmong(IEnumerable<HexCoord> points)
    {
        ArgumentNullException.ThrowIfNull(points);
        var any = false;
        int qMin = int.MaxValue, qMax = int.MinValue, rMin = int.MaxValue, rMax = int.MinValue, sMin = int.MaxValue, sMax = int.MinValue;
        foreach (var p in points)
        {
            any = true;
            qMin = Math.Min(qMin, p.Q);
            qMax = Math.Max(qMax, p.Q);
            rMin = Math.Min(rMin, p.R);
            rMax = Math.Max(rMax, p.R);
            sMin = Math.Min(sMin, p.S);
            sMax = Math.Max(sMax, p.S);
        }

        if (!any)
        {
            return null;
        }

        // The largest hex distance between two of the points is the largest span over the three cube axes.
        var diameter = Math.Max(qMax - qMin, Math.Max(rMax - rMin, sMax - sMin));
        var padding = (PaddingFactor * Math.Max(10, diameter)) + NeighbourMargin;
        return new HexArea(qMin - padding, qMax + padding, rMin - padding, rMax + padding);
    }
}
