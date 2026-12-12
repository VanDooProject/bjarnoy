using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>
/// One settlement as the chain rule sees it: its id, its longhouse hex and what stands on it. All of one player's
/// settlements on one island are resolved together (<see cref="ConnectedRealm.Resolve"/>).
/// </summary>
public readonly record struct RealmSettlement(Guid Id, HexCoord Centre, IReadOnlyList<PlacedBuilding> Buildings);

/// <summary>
/// The chain rule (<c>docs/design/economy.md</c> section 5, "Towers have to be chained to a longhouse"): a tower claims
/// its ground only while it is <em>connected</em>, i.e. it stands on ground claimed by one of the player's longhouses
/// or by a tower that is itself connected. All of the player's longhouses on the island count, so a chain reached by a
/// longhouse from either end stays connected when a tower in the middle falls.
/// </summary>
/// <remarks>
/// Pure: the caller hands over every settlement of one player on one island (and nothing else; another player's
/// longhouse never connects your towers, a tower on another island never connects). Starting from every longhouse disc
/// (<see cref="Settlement.LonghouseDisc"/>; a settlement whose Longhouse is destroyed has none), any standing tower (level 1 or more) whose own hex lies
/// inside a disc already reached joins, and its disc (<see cref="Settlement.TowerClaimRadius"/>) with it, until nothing
/// changes. A level-0 stub claims nothing (radius 0) and never joins. The client mirrors this in
/// <c>lib/map/realmChain.ts</c>.
/// </remarks>
public sealed class ConnectedRealm
{
    private readonly Dictionary<Guid, List<(HexCoord Centre, int Radius)>> _discsBySettlement;
    private readonly List<(HexCoord Centre, int Radius)> _allDiscs;
    private readonly HashSet<(Guid SettlementId, HexCoord Coord)> _connectedTowers;
    private readonly Func<HexCoord, bool>? _holds;
    private readonly Func<Guid, IEnumerable<HexCoord>>? _heldHexesOf;

    private ConnectedRealm(
        Dictionary<Guid, List<(HexCoord Centre, int Radius)>> discsBySettlement,
        HashSet<(Guid SettlementId, HexCoord Coord)> connectedTowers,
        Func<HexCoord, bool>? holds = null,
        Func<Guid, IEnumerable<HexCoord>>? heldHexesOf = null)
    {
        _discsBySettlement = discsBySettlement;
        _connectedTowers = connectedTowers;
        _holds = holds;
        _heldHexesOf = heldHexesOf;
        _allDiscs = [.. discsBySettlement.Values.SelectMany(d => d)];
    }

    /// <summary>Every connected disc of the player's settlements on the island (longhouse discs and connected towers' discs).</summary>
    public IReadOnlyList<(HexCoord Centre, int Radius)> AllDiscs => _allDiscs;

    /// <summary>The ids of the settlements this realm was resolved from.</summary>
    public IReadOnlyCollection<Guid> SettlementIds => _discsBySettlement.Keys;

    /// <summary>The connected discs <paramref name="settlementId"/> contributes: its longhouse disc first (none when its Longhouse is destroyed), then its connected towers'.</summary>
    public IReadOnlyList<(HexCoord Centre, int Radius)> DiscsOf(Guid settlementId) =>
        _discsBySettlement.TryGetValue(settlementId, out var discs) ? discs : [];

    /// <summary>Whether the standing tower (level 1 or more) of <paramref name="settlementId"/> on <paramref name="coord"/> is connected.</summary>
    public bool IsTowerConnected(Guid settlementId, HexCoord coord) => _connectedTowers.Contains((settlementId, coord));

    /// <summary>
    /// Whether the realm holds <paramref name="coord"/>: it is the realm that owns the hex under the first-claim rule
    /// (<see cref="RealmClaims"/>, <c>docs/design/combat.md</c> section 1). For a standing tower this equals
    /// <see cref="IsTowerConnected"/>; for a level-0 stub or a queued tower it says whether the hex it stands on is held, which is
    /// what counts it against the tower limit. A realm made by <see cref="Resolve"/> (no other realm known) holds every hex inside
    /// its connected discs; <paramref name="giants"/> then keeps a giant's hex out unless a disc covers its whole footprint (a
    /// realm made by <see cref="FromClaims"/> has that already in its claims).
    /// </summary>
    public bool Holds(HexCoord coord, IGiantIndex? giants = null)
    {
        if (_holds is not null)
        {
            return _holds(coord);
        }

        return giants is null
            ? _allDiscs.Any(d => d.Centre.DistanceTo(coord) <= d.Radius)
            : Territory.Claims(_allDiscs, coord, giants);
    }

    /// <summary>
    /// The hexes <paramref name="settlementId"/> holds: those the realm holds whose holder settlement it is (the realm's oldest
    /// settlement whose connected claim covers the hex). A realm made by <see cref="Resolve"/> holds every hex inside its discs.
    /// </summary>
    public IEnumerable<HexCoord> HeldHexesOf(Guid settlementId) =>
        _heldHexesOf is not null
            ? _heldHexesOf(settlementId)
            : DiscsOf(settlementId).SelectMany(d => d.Centre.WithinRadius(d.Radius)).Distinct();

    /// <summary>Same as <see cref="Holds"/>: the hex is held by the realm.</summary>
    public bool Covers(HexCoord coord) => Holds(coord);

    /// <summary>
    /// The number of distinct tower hexes among <paramref name="towerHexes"/> (a settlement's standing towers and queued
    /// tower orders) that are connected, i.e. count against its tower limit.
    /// </summary>
    public int CountConnected(IEnumerable<HexCoord> towerHexes) => towerHexes.Distinct().Count(h => Holds(h));

    /// <summary>
    /// The highest level among <paramref name="buildings"/>' towers that are connected (0 when none is): the tower level the
    /// siege defence bonus reads. A cut-off tower gives no bonus.
    /// </summary>
    public int HighestConnectedTowerLevel(Guid settlementId, IEnumerable<PlacedBuilding> buildings) =>
        buildings
            .Where(b => b.Type == BuildingType.Tower && IsTowerConnected(settlementId, b.Coord))
            .Select(b => b.Level)
            .DefaultIfEmpty(0)
            .Max();

    /// <summary>
    /// The realm of <paramref name="key"/> as a view over <paramref name="claims"/>, the resolved claims of the whole island:
    /// the discs and connected towers of <paramref name="members"/> (the realm's settlements) are the active ones of the claims,
    /// and <see cref="Holds"/> asks the claims who holds the hex.
    /// </summary>
    public static ConnectedRealm FromClaims(RealmClaims claims, RealmKey key, IEnumerable<RealmSettlement> members)
    {
        ArgumentNullException.ThrowIfNull(claims);
        ArgumentNullException.ThrowIfNull(members);

        var discs = new Dictionary<Guid, List<(HexCoord Centre, int Radius)>>();
        var connected = new HashSet<(Guid, HexCoord)>();
        foreach (var member in members)
        {
            discs[member.Id] = [.. claims.ActiveDiscsOf(member.Id)];
            foreach (var building in member.Buildings)
            {
                if (building.Type == BuildingType.Tower && claims.IsTowerConnected(member.Id, building.Coord))
                {
                    connected.Add((member.Id, building.Coord));
                }
            }
        }

        return new ConnectedRealm(discs, connected, hex => claims.Holds(key, hex), claims.HeldHexesOf);
    }

    /// <summary>Resolves one player's settlements on one island.</summary>
    public static ConnectedRealm Resolve(IEnumerable<RealmSettlement> settlements)
    {
        ArgumentNullException.ThrowIfNull(settlements);

        var list = settlements.ToList();
        var discs = new Dictionary<Guid, List<(HexCoord Centre, int Radius)>>();
        var pending = new List<(Guid Id, HexCoord Coord, int Level)>();
        var reached = new List<(HexCoord Centre, int Radius)>();

        foreach (var settlement in list)
        {
            var longhouseLevel = settlement.Buildings.FirstOrDefault(b => b.Type == BuildingType.Longhouse).Level;
            var centreDisc = Settlement.CentreDisc(settlement.Centre, longhouseLevel, Settlement.HasBeachCampAt(settlement.Buildings, settlement.Centre));
            discs[settlement.Id] = [];
            if (centreDisc is { } disc)
            {
                discs[settlement.Id].Add(disc);
                reached.Add(disc);
            }

            foreach (var building in settlement.Buildings)
            {
                if (building.Type == BuildingType.Tower && building.Level >= 1)
                {
                    pending.Add((settlement.Id, building.Coord, building.Level));
                }
            }
        }

        var connected = new HashSet<(Guid, HexCoord)>();
        var progressed = true;
        while (progressed)
        {
            progressed = false;
            for (var i = pending.Count - 1; i >= 0; i--)
            {
                var (id, coord, level) = pending[i];
                if (!reached.Any(d => d.Centre.DistanceTo(coord) <= d.Radius))
                {
                    continue;
                }

                var disc = (coord, Settlement.TowerClaimRadius(level));
                discs[id].Add(disc);
                reached.Add(disc);
                connected.Add((id, coord));
                pending.RemoveAt(i);
                progressed = true;
            }
        }

        return new ConnectedRealm(discs, connected);
    }

    /// <summary>
    /// Resolves many players' islands at once: <paramref name="settlements"/> are grouped by <c>Key</c> (the caller's
    /// player-and-island key) and every settlement maps to the realm of its own group.
    /// </summary>
    public static IReadOnlyDictionary<Guid, ConnectedRealm> ResolveGroups<TKey>(
        IEnumerable<(TKey Key, RealmSettlement Settlement)> settlements)
        where TKey : notnull
    {
        ArgumentNullException.ThrowIfNull(settlements);

        var result = new Dictionary<Guid, ConnectedRealm>();
        foreach (var group in settlements.GroupBy(s => s.Key))
        {
            var members = group.Select(s => s.Settlement).ToList();
            var realm = Resolve(members);
            foreach (var member in members)
            {
                result[member.Id] = realm;
            }
        }

        return result;
    }
}
