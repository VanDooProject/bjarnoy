using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Settlers;

/// <summary>
/// Settlement expansion (issue #55): the settler unit, the placement rule a new settlement's hex must clear,
/// and the pure "how many settlers does founding need" constant every
/// other piece of this feature (dispatch validation, arrival resolution)
/// shares.
/// </summary>
public static class Founding
{
    /// <summary>
    /// Settlers that must stand together on the target hex to found a
    /// settlement — five settlers, so one founding party is a real
    /// investment. Exactly this many, not "at least": a dispatch requesting a
    /// different count is rejected outright (see
    /// <see cref="Armies.Army.PlanDispatch"/>'s <see cref="Armies.DispatchRejection.WrongSettlerCount"/>)
    /// so arrival never has to decide what to do with a leftover settler.
    /// </summary>
    public const int RequiredSettlers = 5;

    /// <summary>
    /// Whether a settlement may be founded on <paramref name="terrain"/>: grass or sand when the settlers come by land, sand only
    /// when they come by sea (<paramref name="byFleet"/>: the convoy holds ships). The one ground rule every founding check shares.
    /// </summary>
    public static bool GroundAllows(Terrain terrain, bool byFleet) =>
        terrain == Terrain.Sand || (!byFleet && terrain == Terrain.Grass);

    /// <summary>
    /// Whether settlers may found a settlement on <paramref name="target"/> (issue #55 §4): the hex is free
    /// (<paramref name="isOccupied"/>: no building (of any player or of no one; a settlement centre holds its Longhouse), no wildlife camp) and
    /// lies outside every claim disc of <paramref name="foreignClaimDiscs"/>, the discs of every realm but the founding
    /// player's own (Longhouse discs and connected tower discs alike, allies included). A free hex inside the founding player's own
    /// claim is fine. There is no spacing to a border: a settlement may be founded right next to another realm's claim. Start plots
    /// keep their own spacing (<c>SettlementService.MinimumSpacing</c>).
    /// </summary>
    /// <param name="foreignClaimDiscs">The claim discs of every realm other than the founding player's.</param>
    /// <param name="isOccupied">
    /// Whether anything but bare ground stands on a hex (see <see cref="BeachCamp.CheckSite"/>, which takes the same lookup), or
    /// <see langword="null"/> when nothing stands anywhere.
    /// </param>
    /// <param name="giants">
    /// This world's giant index (the territory rule), or <see langword="null"/> for none on hand. A giant hex is never foundable.
    /// </param>
    /// <param name="isRiver">
    /// The world's river lookup (<see cref="RiverIndex.IsRiver"/>), or <see langword="null"/> for none on hand. A river hex of
    /// any shape and width is never foundable: the river replaces the ground under it.
    /// </param>
    public static bool IsHexFoundable(
        HexCoord target,
        IEnumerable<(HexCoord Centre, int Radius)> foreignClaimDiscs,
        Func<HexCoord, bool>? isOccupied = null,
        IGiantIndex? giants = null,
        Func<HexCoord, bool>? isRiver = null)
    {
        ArgumentNullException.ThrowIfNull(foreignClaimDiscs);

        if (isRiver?.Invoke(target) == true || isOccupied?.Invoke(target) == true)
        {
            return false;
        }

        if ((giants ?? GiantIndex.Empty).TryGetGiant(target, out _))
        {
            return false;
        }

        return foreignClaimDiscs.All(disc => target.DistanceTo(disc.Centre) > disc.Radius);
    }

    /// <summary>
    /// A same-island neighbour's centre and buildings, as needed by
    /// <see cref="CheckSpacing"/>'s phase 2 (<see cref="Settlement.ClaimDiscsFor"/>).
    /// </summary>
    /// <param name="Centre">The neighbour's longhouse hex.</param>
    /// <param name="Buildings">What stands in it.</param>
    /// <param name="Discs">
    /// The neighbour's connected claim discs when its player's other settlements on the island are known
    /// (<see cref="ConnectedRealm.DiscsOf"/>: a tower can be connected through a sibling settlement). <see langword="null"/>
    /// resolves the neighbour alone (<see cref="Settlement.ClaimDiscsFor"/>).
    /// </param>
    public readonly record struct NeighbourSnapshot(
        HexCoord Centre,
        IReadOnlyList<PlacedBuilding> Buildings,
        IReadOnlyList<(HexCoord Centre, int Radius)>? Discs = null)
    {
        /// <summary>The neighbour's claim discs: <see cref="Discs"/> when known, else its own connected ones.</summary>
        public IEnumerable<(HexCoord Centre, int Radius)> ClaimDiscs => Discs ?? Settlement.ClaimDiscsFor(Centre, Buildings);
    }

    public enum SpacingVerdict
    {
        Ok,
        PlotTaken,
        TooClose,
    }

    /// <summary>
    /// The tower-aware, two-phase spacing check <c>SettlementService.FoundAsync</c>
    /// and the landing-page plot-suggestion service both need to agree on
    /// byte-for-byte: phase 1 is a cheap centre-to-centre distance filter
    /// against <paramref name="minimumSpacing"/>; phase 2 catches a neighbour
    /// whose real claimed territory (<see cref="Settlement.ClaimDiscsFor"/>,
    /// towers and any tower chain included) reaches further than phase 1's
    /// centre-only radius would suggest. <paramref name="safetyMargin"/> is
    /// added to every claim-disc radius in phase 2, same as <c>FoundAsync</c>'s
    /// own <c>FoundingSafetyMargin</c>.
    /// </summary>
    public static SpacingVerdict CheckSpacing(
        HexCoord candidate,
        IEnumerable<NeighbourSnapshot> sameIslandNeighbours,
        int minimumSpacing,
        int safetyMargin)
    {
        ArgumentNullException.ThrowIfNull(sameIslandNeighbours);

        foreach (var neighbour in sameIslandNeighbours)
        {
            var distance = candidate.DistanceTo(neighbour.Centre);
            if (distance == 0)
            {
                return SpacingVerdict.PlotTaken;
            }

            if (distance < minimumSpacing)
            {
                return SpacingVerdict.TooClose;
            }

            var withinRealTerritory = neighbour.ClaimDiscs
                .Any(disc => disc.Centre.DistanceTo(candidate) <= disc.Radius + safetyMargin);
            if (withinRealTerritory)
            {
                return SpacingVerdict.TooClose;
            }
        }

        return SpacingVerdict.Ok;
    }
}
