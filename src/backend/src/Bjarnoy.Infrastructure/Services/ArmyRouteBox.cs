using System.Linq.Expressions;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// An axis-aligned box of hexes, for narrowing a read of the world's armies to the ones whose route (<see cref="ArmyEntity.RouteQMin"/>
/// and the other three) comes near. It only leaves out armies that cannot matter: a match still has to be checked hex by hex.
/// </summary>
public readonly record struct ArmyRouteBox(int QMin, int QMax, int RMin, int RMax)
{
    /// <summary>The smallest box around <paramref name="hexes"/>, or <see langword="null"/> for none.</summary>
    public static ArmyRouteBox? Around(IEnumerable<HexCoord> hexes)
    {
        ArgumentNullException.ThrowIfNull(hexes);
        return Around(hexes.Select(h => new SightDisc(h, 0)));
    }

    /// <summary>The smallest box around every hex of <paramref name="discs"/>, or <see langword="null"/> for none.</summary>
    public static ArmyRouteBox? Around(IEnumerable<SightDisc> discs)
    {
        ArgumentNullException.ThrowIfNull(discs);
        ArmyRouteBox? box = null;
        foreach (var (centre, radius) in discs)
        {
            var disc = new ArmyRouteBox(centre.Q - radius, centre.Q + radius, centre.R - radius, centre.R + radius);
            box = box is not { } b
                ? disc
                : new ArmyRouteBox(
                    Math.Min(b.QMin, disc.QMin), Math.Max(b.QMax, disc.QMax), Math.Min(b.RMin, disc.RMin), Math.Max(b.RMax, disc.RMax));
        }

        return box;
    }

    /// <summary>Whether an army's stored route box touches this one.</summary>
    public Expression<Func<ArmyEntity, bool>> Touches()
    {
        var (qMin, qMax, rMin, rMax) = this;
        return a => a.RouteQMin <= qMax && a.RouteQMax >= qMin && a.RouteRMin <= rMax && a.RouteRMax >= rMin;
    }
}
