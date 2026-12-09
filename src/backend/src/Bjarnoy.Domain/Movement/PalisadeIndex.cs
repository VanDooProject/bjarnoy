using Bjarnoy.Domain.Palisades;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Movement;

/// <summary>One standing wall hex of the world: where, whether it is a gate, and whose (an opaque key two armies of one owner share: the account, or the settlement itself for an anonymous one).</summary>
/// <remarks>A gate whose hex lies outside its owner's realm (<paramref name="OutsideRealm"/>) has no function and is open to every army.</remarks>
public readonly record struct StandingWall(HexCoord Coord, bool IsGate, Guid OwnerKey, bool OutsideRealm = false);

/// <summary>
/// A wall hex and the game instants it stands from and until: armies already marching react to it from then on
/// (<c>docs/design/troop-movement-range.md</c> §5). <paramref name="StandingFrom"/> is <see cref="DateTimeOffset.MinValue"/> for a wall whose
/// instant is not known (it stood before the instant was recorded); <paramref name="StandingUntil"/> is the instant a raze order takes it down
/// (exclusive), <see langword="null"/> while none does.
/// </summary>
public readonly record struct TimedWall(StandingWall Wall, DateTimeOffset StandingFrom, DateTimeOffset? StandingUntil = null)
{
    /// <summary>Whether the wall stands at <paramref name="at"/>: from <see cref="StandingFrom"/> on, and before <see cref="StandingUntil"/>.</summary>
    public bool StandsAt(DateTimeOffset at) => StandingFrom <= at && (StandingUntil is not { } until || at < until);
}

/// <summary>
/// What a land army's pathfinding takes from the world's palisades (<see cref="HexPathfinder.FindPath"/>'s <c>blocked</c>,
/// <c>friendlyGate</c> and <c>halfOpen</c>), bound to one army's owner. <paramref name="BridgeCost"/> is the same for the world's bridges
/// (<see cref="HexPathfinder.FindPath"/>'s <c>bridgeCost</c>, <see cref="BridgeIndex.ForOwner"/>); the type is named for the palisade but is
/// the one bundle of per-owner route rules every route-building call site passes along.
/// </summary>
public sealed record WallRules(
    Func<HexCoord, bool> Blocked,
    Func<HexCoord, bool> FriendlyGate,
    Func<HexCoord, bool> HalfOpen,
    Func<HexCoord, double?>? BridgeCost = null);

/// <summary>
/// A world's standing palisade hexes as the movement rules need them: built once per request from the persisted buildings (like
/// <see cref="RiverIndex"/>), only hexes of level 1 or more count (a foundation does not block).
/// </summary>
/// <remarks>
/// Every wall hex blocks land armies, the owner's included, with two exceptions (<c>docs/design/economy.md</c> section 5): a gate is
/// passable for its owner's armies and their friends (<c>areFriends</c>: the same guild, or guilds at peace), and a land end (a plain palisade hex with exactly one wall neighbour) is half open, passable for
/// every army at <see cref="HexPathfinder.HalfOpenEndCost"/>, unless it touches a mountain without a river on it or a wide river (a sealed end, which
/// blocks like any wall hex). The sea end stands on a sea hex a land army never enters anyway. Fleets are unaffected.
/// </remarks>
public sealed class PalisadeIndex
{
    private readonly Dictionary<HexCoord, StandingWall> _walls = [];
    private readonly HashSet<HexCoord> _wallHexes = [];
    private readonly Dictionary<HexCoord, bool> _halfOpen = [];
    private readonly Func<HexCoord, Terrain> _terrainAt;
    private readonly Func<HexCoord, bool> _isWideRiver;
    private readonly Func<HexCoord, bool> _isRiver;
    private readonly Func<Guid, Guid, bool> _areFriends;

    /// <param name="areFriends">Whether two owner keys are friends (same guild, or guilds at peace); a key is always its own friend. Default: nobody is.</param>
    /// <param name="isRiver">Which hexes carry a river tile of any width (<see cref="RiverIndex.IsRiver"/>): a mountain with a river on it does not seal a wall end. Default: no river.</param>
    public PalisadeIndex(
        IEnumerable<StandingWall> walls, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool> isWideRiver,
        Func<Guid, Guid, bool>? areFriends = null, Func<HexCoord, bool>? isRiver = null)
    {
        _isRiver = isRiver ?? (_ => false);
        _areFriends = areFriends ?? ((_, _) => false);
        ArgumentNullException.ThrowIfNull(walls);
        _terrainAt = terrainAt ?? throw new ArgumentNullException(nameof(terrainAt));
        _isWideRiver = isWideRiver ?? throw new ArgumentNullException(nameof(isWideRiver));
        foreach (var wall in walls)
        {
            _walls[wall.Coord] = wall;
            _wallHexes.Add(wall.Coord);
        }
    }

    /// <summary>True when no wall stands anywhere in the world.</summary>
    public bool IsEmpty => _walls.Count == 0;

    /// <summary>True when a standing wall hex (gate or plain) is on <paramref name="hex"/>.</summary>
    public bool IsWall(HexCoord hex) => _wallHexes.Contains(hex);

    /// <summary>True when a plain palisade hex on <paramref name="hex"/> is a half-open land end.</summary>
    public bool IsHalfOpen(HexCoord hex)
    {
        if (!_walls.TryGetValue(hex, out var wall) || wall.IsGate)
        {
            return false;
        }

        if (_halfOpen.TryGetValue(hex, out var cached))
        {
            return cached;
        }

        // A sea end stands on water and is never a land end; a land end has exactly one wall neighbour.
        var halfOpen = _terrainAt(hex) != Terrain.Sea
            && PalisadeRules.WallNeighbourCount(hex, _wallHexes) == 1
            && !PalisadeRules.IsSealedEnd(hex, _terrainAt, _isWideRiver, _isRiver);
        _halfOpen[hex] = halfOpen;
        return halfOpen;
    }

    /// <summary>The wall rules for an army of <paramref name="ownerKey"/> , or <see langword="null"/> when there is no wall to take into account.</summary>
    public WallRules? ForOwner(Guid ownerKey) => IsEmpty
        ? null
        : new WallRules(
            IsWall,
            hex => _walls.TryGetValue(hex, out var wall) && wall.IsGate && (wall.OutsideRealm || wall.OwnerKey == ownerKey || _areFriends(wall.OwnerKey, ownerKey)),
            IsHalfOpen);
}
