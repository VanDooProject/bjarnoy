using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Infrastructure.World;

/// <summary>The claim of a settlement as the fog rules read it, shared by the reads (<c>RivalVisibility</c>) and the scheduler's sight index.</summary>
public static class RivalClaims
{
    /// <summary>
    /// The claim discs of a settlement, read from the catalogue through <see cref="Settlement"/>: the Longhouse's disc around the centre and
    /// one per standing tower, each with the building it belongs to. No chain rule: a cut-off tower still claims what it shows.
    /// </summary>
    public static List<(PlacedBuildingEntity Building, (HexCoord Centre, int Radius) Disc)> ClaimDiscs(SettlementEntity settlement)
    {
        ArgumentNullException.ThrowIfNull(settlement);

        var discs = new List<(PlacedBuildingEntity, (HexCoord, int))>();
        foreach (var building in settlement.Buildings.Where(b => b.Level >= 1))
        {
            if (building.Type is BuildingType.Longhouse or BuildingType.BeachCamp
                && Settlement.CentreDisc(
                    new HexCoord(settlement.CentreQ, settlement.CentreR), building.Type == BuildingType.Longhouse ? building.Level : 0,
                    building.Type == BuildingType.BeachCamp) is { } centreDisc)
            {
                discs.Add((building, centreDisc));
            }
            else if (building.Type == BuildingType.Tower)
            {
                discs.Add((building, (new HexCoord(building.Q, building.R), Settlement.TowerClaimRadius(building.Level))));
            }
        }

        return discs;
    }
}
