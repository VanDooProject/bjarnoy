using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Movement;

/// <summary>One standing bridge of the world: where, how far built (1 to 4) and whose (the opaque owner key two armies of one owner share, as in <see cref="StandingWall"/>).</summary>
/// <remarks>A bridge whose hex lies outside its owner's realm (<paramref name="OutsideRealm"/>) has no function and is open to every army, a guarded one included.</remarks>
public readonly record struct StandingBridge(HexCoord Coord, int Level, Guid OwnerKey, bool OutsideRealm = false);

/// <summary>From <paramref name="From"/> on a bridge hex stands at <paramref name="Level"/> (0: no bridge, or a foundation that does not open the river).</summary>
public readonly record struct BridgeStage(DateTimeOffset From, int Level);

/// <summary>
/// One bridge hex of the world over time: the stages its level goes through (a standing level since always, then the level each finished
/// build or raze order leaves it at from the order's completion instant). A bridge order is applied lazily, when its owner's settlement is
/// next settled, but the bridge opens (or closes) the river for every army from the instant the order completes; the timeline carries that
/// instant, like <see cref="TimedWall"/> does for a palisade. Orders still to complete are in it too, with their future instants, so a caller
/// asks for the instant it plans at (<see cref="StandingAt"/>).
/// </summary>
/// <param name="Stages">The level changes in the order they happen (earliest first), the first one from <see cref="DateTimeOffset.MinValue"/>.</param>
public sealed record TimedBridge(HexCoord Coord, Guid OwnerKey, bool OutsideRealm, IReadOnlyList<BridgeStage> Stages)
{
    /// <summary>The bridge's level at <paramref name="at"/> (0 when none stands then).</summary>
    public int LevelAt(DateTimeOffset at)
    {
        var level = 0;
        foreach (var stage in Stages)
        {
            if (stage.From > at)
            {
                break;
            }

            level = stage.Level;
        }

        return level;
    }

    /// <summary>The bridge as it stands at <paramref name="at"/>, or <see langword="null"/> when none does (level 0).</summary>
    public StandingBridge? StandingAt(DateTimeOffset at) =>
        LevelAt(at) is >= 1 and var level ? new StandingBridge(Coord, level, OwnerKey, OutsideRealm) : null;
}

/// <summary>
/// A world's standing bridges as the movement rules need them: built once per request from the persisted buildings, only bridges of level 1
/// or more count (a foundation does not open the river).
/// </summary>
/// <remarks>
/// A wide river is impassable to land armies; a bridge on it opens it (<c>docs/design/economy.md</c> section 5). By level: 1 (causeway) costs
/// <c>1.0 + <see cref="HexPathfinder.CausewayCrossingCost"/></c>, 2 (footbridge) <c>1.0 + <see cref="HexPathfinder.FootbridgeCrossingCost"/></c>,
/// 3 (king's bridge) <c>1.0 + <see cref="HexPathfinder.KingsBridgeCrossingCost"/></c>, all for every army, the owner's included; 4 (guarded
/// bridge) the king's bridge price for the owner's armies and their friends (the same guild, or guilds at peace, like a palisade gate) and impassable for everyone else. Fleets are unaffected.
/// A ford (a bear rapids hex, <c>docs/design/troop-movement-range.md</c> section 5) opens its wide river at the stream price <c>1.0 + <see cref="HexPathfinder.RiverCrossingCost"/></c>
/// for every army; a standing bridge on the ford hex wins over it (its own price, a guarded one's refusal included).
/// </remarks>
public sealed class BridgeIndex
{
    /// <summary>The highest bridge level, the guarded one that only the owner and their friends cross.</summary>
    public const int GuardedLevel = 4;

    private readonly Dictionary<HexCoord, StandingBridge> _bridges = [];
    private readonly HashSet<HexCoord> _fords;
    private readonly Func<HexCoord, Terrain> _terrainAt;
    private readonly Func<Guid, Guid, bool> _areFriends;

    /// <param name="areFriends">Whether two owner keys are friends (same guild, or guilds at peace); a key is always its own friend. Default: nobody is.</param>
    /// <param name="fords">The ford hexes (wide river hexes an army wades at the stream price when no bridge stands on them). Default: none.</param>
    public BridgeIndex(
        IEnumerable<StandingBridge> bridges, Func<HexCoord, Terrain> terrainAt, Func<Guid, Guid, bool>? areFriends = null,
        IEnumerable<HexCoord>? fords = null)
    {
        ArgumentNullException.ThrowIfNull(bridges);
        _terrainAt = terrainAt ?? throw new ArgumentNullException(nameof(terrainAt));
        _areFriends = areFriends ?? ((_, _) => false);
        _fords = fords is null ? [] : [.. fords];
        foreach (var bridge in bridges.Where(b => b.Level >= 1))
        {
            _bridges[bridge.Coord] = bridge;
        }
    }

    /// <summary>True when no bridge stands and no ford lies anywhere in the world.</summary>
    public bool IsEmpty => _bridges.Count == 0 && _fords.Count == 0;

    /// <summary>The standing bridge on <paramref name="hex"/>, if any.</summary>
    public StandingBridge? BridgeAt(HexCoord hex) => _bridges.TryGetValue(hex, out var bridge) ? bridge : null;

    /// <summary>
    /// What an army of <paramref name="ownerKey"/> pays to enter the (wide river) hex <paramref name="hex"/> over its bridge, or at its ford, or
    /// <see langword="null"/> when there is neither or it is a guarded bridge the army may not cross. A standing bridge on a ford hex wins over the ford.
    /// </summary>
    public double? CrossingCost(HexCoord hex, Guid ownerKey)
    {
        if (!_bridges.TryGetValue(hex, out var bridge))
        {
            return _fords.Contains(hex) ? 1.0 + HexPathfinder.RiverCrossingCost : null;
        }

        return bridge.Level switch
        {
            1 => 1.0 + HexPathfinder.CausewayCrossingCost,
            2 => 1.0 + HexPathfinder.FootbridgeCrossingCost,
            3 => 1.0 + HexPathfinder.KingsBridgeCrossingCost,
            _ => bridge.OutsideRealm || bridge.OwnerKey == ownerKey || _areFriends(bridge.OwnerKey, ownerKey)
                ? 1.0 + HexPathfinder.KingsBridgeCrossingCost
                : null,
        };
    }

    /// <summary>The bridge lookup for an army of <paramref name="ownerKey"/> (<see cref="HexPathfinder.FindPath"/>'s <c>bridgeCost</c>), or <see langword="null"/> when no bridge stands and no ford lies.</summary>
    public Func<HexCoord, double?>? ForOwner(Guid ownerKey) => IsEmpty ? null : hex => CrossingCost(hex, ownerKey);
}

/// <summary>
/// The per-owner route rules of a world's palisades and bridges together: what every call site that builds a land route asks for once
/// per request and binds to the army's owner.
/// </summary>
public sealed class LandRouteIndex(PalisadeIndex walls, BridgeIndex bridges)
{
    /// <summary>The route rules for an army of <paramref name="ownerKey"/>, or <see langword="null"/> when neither a wall, a bridge nor a ford stands.</summary>
    public WallRules? ForOwner(Guid ownerKey)
    {
        var wallRules = walls.ForOwner(ownerKey);
        var bridgeCost = bridges.ForOwner(ownerKey);
        if (bridgeCost is null)
        {
            return wallRules;
        }

        return (wallRules ?? new WallRules(_ => false, _ => false, _ => false)) with { BridgeCost = bridgeCost };
    }
}
