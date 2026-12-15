using Bjarnoy.Domain.Buildings;

namespace Bjarnoy.Domain.World;

/// <summary>
/// What a world's settlements hold and where buildings stand, built once per request: whether a hex lies inside a realm
/// (some realm holds it, <see cref="ClaimHolders"/>) and whether a building stands on it.
/// The wildlife camp rules read both: an empty camp inside a realm never refills, and a building on a
/// camp's hex removes the camp from the map.
/// </summary>
public sealed class RealmIndex
{
    private readonly List<ClaimHolders> _holders = [];
    private readonly HashSet<HexCoord> _buildings = [];

    /// <summary>An index with no settlements: no hex is inside a realm and none holds a building.</summary>
    public static RealmIndex Empty { get; } = new();

    /// <summary>Adds one settlement on its own (no other realm known): the hexes its connected claim holds and its standing buildings.</summary>
    public RealmIndex Add(HexCoord centre, IReadOnlyList<PlacedBuilding> buildings, IClaimGround ground)
    {
        ArgumentNullException.ThrowIfNull(buildings);
        ArgumentNullException.ThrowIfNull(ground);

        var settlement = new RealmSettlement(Guid.NewGuid(), centre, buildings);
        var claims = RealmClaims.Resolve(
            [new ClaimRealm(new RealmKey("realm-index", Guid.Empty), [settlement])], [], DateTimeOffset.UnixEpoch, GiantIndex.Empty, ground);
        return Add(new ClaimHolders(claims), buildings);
    }

    /// <summary>Adds the world's resolved holders (<see cref="ClaimHolders"/>) and the standing <paramref name="buildings"/>.</summary>
    public RealmIndex Add(ClaimHolders holders, IEnumerable<PlacedBuilding> buildings)
    {
        ArgumentNullException.ThrowIfNull(holders);
        ArgumentNullException.ThrowIfNull(buildings);

        _holders.Add(holders);
        foreach (var building in buildings)
        {
            _buildings.Add(building.Coord);
        }

        return this;
    }

    /// <summary>True when some realm holds <paramref name="coord"/>.</summary>
    public bool InsideRealm(HexCoord coord) => _holders.Any(h => h.IsHeld(coord));

    /// <summary>True when a standing building (of any settlement) occupies <paramref name="coord"/>. PlacedBuilding coordinates are absolute world hexes.</summary>
    public bool HasBuilding(HexCoord coord) => _buildings.Contains(coord);
}
