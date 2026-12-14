using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Palisades;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>The palisade hexes a land army's pathfinding and a new wall's placement rules need, read from the world's placed buildings.</summary>
public static class WorldPalisades
{
    /// <summary>
    /// The key two armies share when they have the same owner: the owning account, or the settlement itself for an anonymous one (every
    /// anonymous settlement is owned by the one shared <see cref="SystemUserIds.Abandoned"/> user, which must not make them allies).
    /// </summary>
    public static Guid OwnerKeyOf(Guid userId, Guid settlementId) =>
        userId == SystemUserIds.Abandoned ? settlementId : userId;

    /// <summary>
    /// The key of a wall or bridge that belongs to no one (its settlement ended with its Longhouse): no account and no settlement shares it,
    /// so it opens for nobody and is nobody's friend's.
    /// </summary>
    public static readonly Guid NoOwnerKey = Guid.Empty;

    /// <summary><see cref="OwnerKeyOf(Guid, Guid)"/> for a building row, <see cref="NoOwnerKey"/> when it belongs to no settlement.</summary>
    public static Guid OwnerKeyOf(Guid? userId, Guid? settlementId) =>
        userId is { } user && settlementId is { } settlement ? OwnerKeyOf(user, settlement) : NoOwnerKey;

    /// <summary>
    /// Every wall hex of <paramref name="worldId"/> with the instant it stands from (<see cref="TimedWall.StandingFrom"/>), the one read of the
    /// world's walls that route planning (<see cref="IndexAsync"/>) and the re-routing of armies already marching (<c>ArmyService</c>) share:
    /// <list type="bullet">
    /// <item>a standing palisade or gate (level 1 or more) from its <see cref="PlacedBuildingEntity.StandingSince"/>, or since always when
    /// that was not recorded;</item>
    /// <item>a build order that raises a palisade or gate to a standing wall (or turns one kind into the other) from its
    /// <see cref="BuildOrderEntity.CompletesAt"/>, whether or not its owner's settlement was settled since (the order's completion is
    /// applied lazily, but the wall stands for every army from then); an order still to complete is in the list too, with its future
    /// instant, so a caller filters by the time it asks about;</item>
    /// <item>a raze order that takes a standing palisade or gate down to level 0 ends it at its <see cref="BuildOrderEntity.CompletesAt"/>
    /// (<see cref="TimedWall.StandingUntil"/>), applied or not, like a build order; a raze that leaves level 1 or more changes nothing;</item>
    /// <item>the standing Utgard wall hexes of the world's wasted islands (<c>islands.UtgardWalls</c>, level 1 or more; a breached
    /// level-0 hex is passable) since always, owned by <see cref="EndgameRules.JotnarOwnerKey"/>.</item>
    /// </list>
    /// Three small queries; a world with no wall returns an empty list. With <paramref name="area"/> only the walls inside it are read (what the
    /// routes of <see cref="HexArea.ForRoutesAmong"/> can meet); <see langword="null"/> reads the whole world.
    /// </summary>
    public static async Task<IReadOnlyList<TimedWall>> TimelineAsync(
        WorldDbContext db, Guid worldId, CancellationToken cancellationToken = default, HexArea? area = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        var (qMin, qMax, rMin, rMax) = Bounds(area);
        var rows = await db.PlacedBuildings
            .AsNoTracking()
            .Where(b => b.Island!.WorldId == worldId
                && (b.Type == BuildingType.Palisade || b.Type == BuildingType.PalisadeGate)
                && b.Q >= qMin && b.Q <= qMax && b.R >= rMin && b.R <= rMax)
            .Select(b => new { b.Q, b.R, b.Type, b.Level, b.SettlementId, UserId = (Guid?)b.Settlement!.UserId, OutsideRealm = b.OutsideRealmSince != null, b.StandingSince })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var orders = await db.BuildOrders
            .AsNoTracking()
            .Where(o => o.Settlement!.WorldId == worldId
                && (o.Type == BuildingType.Palisade || o.Type == BuildingType.PalisadeGate)
                && ((o.Kind == BuildOrderKind.Build && o.TargetLevel >= 1) || (o.Kind == BuildOrderKind.Raze && o.TargetLevel < 1))
                && o.CompletesAt != null
                && o.Q >= qMin && o.Q <= qMax && o.R >= rMin && o.R <= rMax)
            .Select(o => new { o.Q, o.R, o.Type, o.Kind, o.SettlementId, o.Settlement!.UserId, o.CompletesAt })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var utgardWalls = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && i.IsWasted)
            .Select(i => i.UtgardWalls)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var walls = new Dictionary<HexCoord, TimedWall>();
        var outsideRealm = rows.Where(r => r.OutsideRealm).Select(r => new HexCoord(r.Q, r.R)).ToHashSet();
        foreach (var row in rows.Where(r => r.Level >= 1))
        {
            var coord = new HexCoord(row.Q, row.R);
            walls[coord] = new TimedWall(
                new StandingWall(coord, row.Type == BuildingType.PalisadeGate, OwnerKeyOf(row.UserId, row.SettlementId), row.OutsideRealm),
                row.StandingSince ?? DateTimeOffset.MinValue);
        }

        // An order on a hex that already stands as the same kind of wall is an upgrade and changes nothing for an army.
        foreach (var order in orders.Where(o => o.Kind == BuildOrderKind.Build).OrderBy(o => o.CompletesAt))
        {
            var coord = new HexCoord(order.Q, order.R);
            var isGate = order.Type == BuildingType.PalisadeGate;
            if (walls.TryGetValue(coord, out var standing) && standing.Wall.IsGate == isGate)
            {
                continue;
            }

            walls[coord] = new TimedWall(
                new StandingWall(coord, isGate, OwnerKeyOf(order.UserId, order.SettlementId), outsideRealm.Contains(coord)),
                order.CompletesAt!.Value);
        }

        // A raze to nothing ends the wall it takes down (one order per hex, so a raze never meets a build order on the same hex).
        foreach (var raze in orders.Where(o => o.Kind == BuildOrderKind.Raze))
        {
            var coord = new HexCoord(raze.Q, raze.R);
            if (walls.TryGetValue(coord, out var standing))
            {
                walls[coord] = standing with { StandingUntil = raze.CompletesAt };
            }
        }

        foreach (var wall in utgardWalls.SelectMany(w => w).Where(w => w.Level >= 1))
        {
            var coord = new HexCoord(wall.Q, wall.R);
            if (area is { } box && !box.Contains(coord))
            {
                continue;
            }

            walls.TryAdd(coord, new TimedWall(new StandingWall(coord, wall.IsGate, EndgameRules.JotnarOwnerKey), DateTimeOffset.MinValue));
        }

        return [.. walls.Values];
    }

    /// <summary>
    /// Every wall hex of <paramref name="worldId"/> standing at <paramref name="now"/> (<see cref="TimelineAsync"/>) as a <see cref="PalisadeIndex"/>
    /// — one read per request at each call site that builds a land route, like <see cref="WorldRivers.IndexAsync"/>. A wall whose build order
    /// completed by <paramref name="now"/> counts even when its owner's settlement was not settled since.
    /// </summary>
    public static async Task<PalisadeIndex> IndexAsync(
        WorldDbContext db, Guid worldId, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool> isWideRiver, DateTimeOffset now,
        CancellationToken cancellationToken = default, HexArea? area = null)
    {
        var timeline = await TimelineAsync(db, worldId, cancellationToken, area).ConfigureAwait(false);
        return await IndexAtAsync(db, worldId, timeline, now, terrainAt, isWideRiver, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>The box <paramref name="area"/> as SQL bounds; no area is the whole (int) plane.</summary>
    internal static (int QMin, int QMax, int RMin, int RMax) Bounds(HexArea? area) =>
        area is { } box ? (box.QMin, box.QMax, box.RMin, box.RMax) : (int.MinValue, int.MaxValue, int.MinValue, int.MaxValue);

    /// <summary>The walls of <paramref name="timeline"/> standing at <paramref name="at"/> as a <see cref="PalisadeIndex"/>, with the world's friendships for its gates.</summary>
    public static async Task<PalisadeIndex> IndexAtAsync(
        WorldDbContext db, Guid worldId, IReadOnlyList<TimedWall> timeline, DateTimeOffset at, Func<HexCoord, Terrain> terrainAt,
        Func<HexCoord, bool> isWideRiver, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(timeline);
        var standing = timeline.Where(w => w.StandsAt(at)).Select(w => w.Wall).ToList();

        // Only a gate cares who the friends are, so a world without one skips the guild queries.
        var areFriends = standing.Any(w => w.IsGate)
            ? await FriendsAsync(db, worldId, standing.Where(w => w.IsGate).Select(w => w.OwnerKey), cancellationToken).ConfigureAwait(false)
            : null;

        var rivers = await WorldRivers.IndexAsync(db, worldId, cancellationToken).ConfigureAwait(false);
        return new PalisadeIndex(standing, terrainAt, isWideRiver, areFriends, rivers.IsRiver);
    }

    /// <summary>
    /// Who a gate (or a guarded bridge) also opens for besides its owner: two accounts are friends when they are in the same guild or in guilds with an active
    /// peace treaty. An anonymous settlement's key (the settlement itself) is in no guild and so nobody's friend.
    /// </summary>
    /// <param name="gateOwners">The owner keys of the gates (or guarded bridges) asked about: every pair a wall rule asks has one of them, so only their guilds are read.</param>
    internal static async Task<Func<Guid, Guid, bool>> FriendsAsync(
        WorldDbContext db, Guid worldId, IEnumerable<Guid> gateOwners, CancellationToken cancellationToken)
    {
        var relationOf = await GuildRelations.LoadForAsync(db, worldId, gateOwners, cancellationToken).ConfigureAwait(false);
        return (a, b) => relationOf(a, b) != GuildRelation.None;
    }

    /// <summary>
    /// The wall hexes on and around <paramref name="coord"/> (a foundation included: it is already a hex the wall's pieces are drawn
    /// against) for <c>Settlement.PlanBuild</c>'s placement rules, of any settlement in the world.
    /// </summary>
    public static async Task<PalisadeLayout> NearAsync(
        WorldDbContext db, Guid worldId, HexCoord coord, Func<HexCoord, Terrain> terrainAt,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        int q = coord.Q, r = coord.R;
        var rows = await db.PlacedBuildings
            .AsNoTracking()
            .Where(b => b.Island!.WorldId == worldId
                && (b.Type == BuildingType.Palisade || b.Type == BuildingType.PalisadeGate)
                && b.Q >= q - 1 && b.Q <= q + 1 && b.R >= r - 1 && b.R <= r + 1)
            .Select(b => new { b.Q, b.R, b.Type })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var walls = rows.Select(x => new HexCoord(x.Q, x.R)).ToHashSet();
        var gates = rows.Where(x => x.Type == BuildingType.PalisadeGate).Select(x => new HexCoord(x.Q, x.R)).ToHashSet();
        return new PalisadeLayout(walls, gates, terrainAt);
    }
}
