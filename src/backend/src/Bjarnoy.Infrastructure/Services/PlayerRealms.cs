using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Loads and groups the settlements the chain rule resolves together (<see cref="ConnectedRealm"/>): all of one
/// player's settlements on one island. Every place that derives a claim or vision from towers goes through here so
/// they all agree.
/// </summary>
public static class PlayerRealms
{
    /// <summary>The settlements' realms (claim-based views, by settlement id) and who holds each hex of the resolved islands.</summary>
    public sealed record ResolvedClaims(IReadOnlyDictionary<Guid, ConnectedRealm> Realms, ClaimHolders Holders);

    /// <summary>One settlement row as the grouping needs it.</summary>
    public readonly record struct Row(
        Guid Id, Guid UserId, string OwnerId, Guid IslandId, HexCoord Centre, IReadOnlyList<PlacedBuilding> Buildings);

    /// <summary>
    /// Who a settlement belongs to for the chain rule: its account, or, for anonymous play (all owned by the shared
    /// <see cref="SystemUserIds.Abandoned"/> user), its client-local owner id.
    /// </summary>
    public static string PlayerKey(Guid userId, string ownerId) =>
        userId == SystemUserIds.Abandoned ? "owner:" + ownerId : "user:" + userId;

    /// <summary>
    /// The game time of <paramref name="worldId"/> at the wall-clock instant <paramref name="utcNow"/>: the <c>now</c> the claim-based
    /// readers below take.
    /// </summary>
    public static async Task<DateTimeOffset> GameNowAsync(
        WorldDbContext dbContext, Guid worldId, DateTimeOffset utcNow, CancellationToken cancellationToken)
    {
        var world = await dbContext.Worlds.AsNoTracking().FirstAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);
        return world.ToClock().ToGameTime(utcNow);
    }

    /// <summary>
    /// Every settlement of the world, resolved: each island with the first-claim rule (<see cref="RealmClaims"/>) over the stored
    /// coverage, <paramref name="now"/> standing in for hexes no row exists for yet. Read-only.
    /// </summary>
    public static async Task<IReadOnlyDictionary<Guid, ConnectedRealm>> ForWorldAsync(
        WorldDbContext dbContext, Guid worldId, DateTimeOffset now, CancellationToken cancellationToken) =>
        (await ResolveWorldAsync(dbContext, worldId, now, cancellationToken: cancellationToken).ConfigureAwait(false)).Realms;

    /// <summary>
    /// <see cref="ForWorldAsync"/> together with who holds each hex (<see cref="ClaimHolders"/>): the one resolve a request does when
    /// it asks about hexes of several islands. <paramref name="islandIds"/> limits it to those islands (all when null).
    /// </summary>
    public static async Task<ResolvedClaims> ResolveWorldAsync(
        WorldDbContext dbContext, Guid worldId, DateTimeOffset now, IGiantIndex? giants = null,
        IReadOnlyCollection<Guid>? islandIds = null, CancellationToken cancellationToken = default)
    {
        var rows = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && (islandIds == null || islandIds.Contains(s.IslandId)))
            .Select(s => new
            {
                s.Id,
                s.UserId,
                s.OwnerId,
                s.IslandId,
                s.CentreQ,
                s.CentreR,
                Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return await ResolveStoredAsync(
            dbContext, worldId,
            [.. rows.Select(r => new Row(
                r.Id, r.UserId, r.OwnerId, r.IslandId, new HexCoord(r.CentreQ, r.CentreR),
                [.. r.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))]))],
            now, giants, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Resolves <paramref name="rows"/> (all settlements of the islands in question), island by island against the stored coverage
    /// rows (no write): every settlement maps to the claim-based realm of its own player and island.
    /// </summary>
    public static async Task<ResolvedClaims> ResolveStoredAsync(
        WorldDbContext dbContext, Guid worldId, IReadOnlyList<Row> rows, DateTimeOffset now, IGiantIndex? giants,
        CancellationToken cancellationToken)
    {
        giants ??= await WorldGiants.IndexAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
        var islandIds = rows.Select(r => r.IslandId).Distinct().ToList();
        var coverage = (await dbContext.RealmClaimCoverage
                .AsNoTracking()
                .Where(c => c.WorldId == worldId && islandIds.Contains(c.IslandId))
                .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(c => c.IslandId);

        var result = new Dictionary<Guid, ConnectedRealm>();
        var islands = new List<RealmClaims>();
        foreach (var island in rows.GroupBy(r => r.IslandId))
        {
            var realms = island
                .GroupBy(r => PlayerKey(r.UserId, r.OwnerId))
                .Select(g => (Key: new RealmKey(g.Key, island.Key), Members: g.Select(r => new RealmSettlement(r.Id, r.Centre, r.Buildings)).ToList()))
                .ToList();
            var previous = coverage[island.Key]
                .Select(c => new ClaimCoverage(new RealmKey(c.PlayerKey, c.IslandId), new HexCoord(c.Q, c.R), c.Since))
                .ToList();
            var claims = RealmClaims.Resolve([.. realms.Select(r => new ClaimRealm(r.Key, r.Members))], previous, now, giants);
            islands.Add(claims);
            foreach (var (key, members) in realms)
            {
                var realm = ConnectedRealm.FromClaims(claims, key, members);
                foreach (var member in members)
                {
                    result[member.Id] = realm;
                }
            }
        }

        return new ResolvedClaims(result, new ClaimHolders(islands));
    }

    /// <summary>
    /// The settlements of <paramref name="worldId"/> that have a realm step due at <paramref name="now"/> (<see cref="RealmDecay.StepFor"/>:
    /// a building that left the realm, one the realm reaches again, one with a level to lose): one pass over the world's buildings,
    /// so the periodic sweep only loads the settlements it has to change. Realms are the claim-based ones over the stored coverage
    /// (<see cref="ForWorldAsync"/>).
    /// </summary>
    public static async Task<IReadOnlyList<Guid>> DueForRealmStepAsync(
        WorldDbContext dbContext, Guid worldId, IGiantIndex giants, DateTimeOffset now, double speedFactor, CancellationToken cancellationToken)
    {
        var rows = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId)
            .Select(s => new
            {
                s.Id,
                s.UserId,
                s.OwnerId,
                s.IslandId,
                s.CentreQ,
                s.CentreR,
                Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level, b.OutsideRealmSince }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var settlements = rows.Select(r => new Row(
            r.Id, r.UserId, r.OwnerId, r.IslandId, new HexCoord(r.CentreQ, r.CentreR),
            [.. r.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level, b.OutsideRealmSince))])).ToList();
        var realms = (await ResolveStoredAsync(dbContext, worldId, settlements, now, giants, cancellationToken).ConfigureAwait(false)).Realms;

        return
        [
            .. settlements
                .Where(s => s.Buildings.Any(b => RealmDecay.StepFor(b, realms[s.Id], giants, now, speedFactor).IsDue))
                .Select(s => s.Id),
        ];
    }

    /// <summary>
    /// The realm <paramref name="settled"/> belongs to: its own current state (<paramref name="settled"/>, which may be newer
    /// than the stored row) together with the same player's other settlements on the island, resolved against the island's other
    /// realms and stored coverage (<see cref="RealmClaims"/>), <paramref name="now"/> standing in for hexes no row exists for yet.
    /// Read-only.
    /// </summary>
    public static async Task<ConnectedRealm> ForSettlementAsync(
        WorldDbContext dbContext, SettlementEntity entity, Settlement settled, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var self = settled.AsRealmSettlement();
        return await ClaimRealmOfAsync(dbContext, entity, self, now, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// The realm of the stored settlement <paramref name="settlementId"/>, or null when it does not exist (see <see cref="ForSettlementAsync"/>).
    /// </summary>
    public static async Task<ConnectedRealm?> ForStoredSettlementAsync(
        WorldDbContext dbContext, Guid settlementId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var entity = await dbContext.Settlements
            .AsNoTracking()
            .FirstOrDefaultAsync(s => s.Id == settlementId, cancellationToken).ConfigureAwait(false);
        return entity is null
            ? null
            : await ClaimRealmOfAsync(dbContext, entity, null, now, cancellationToken).ConfigureAwait(false);
    }

    private static async Task<ConnectedRealm> ClaimRealmOfAsync(
        WorldDbContext dbContext, SettlementEntity entity, RealmSettlement? current, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var giants = await WorldGiants.IndexAsync(dbContext, entity.WorldId, cancellationToken).ConfigureAwait(false);
        var snapshot = await IslandClaims.LoadAsync(
            dbContext, entity.WorldId, entity.IslandId, tracked: false,
            replacing: current is { } c ? new Dictionary<Guid, RealmSettlement> { [c.Id] = c } : null,
            cancellationToken: cancellationToken).ConfigureAwait(false);
        var claims = RealmClaims.Resolve(snapshot.Realms, snapshot.Coverage, now, giants);

        var key = new RealmKey(PlayerKey(entity.UserId, entity.OwnerId), entity.IslandId);
        var members = snapshot.Realms.FirstOrDefault(r => r.Key == key)?.Settlements ?? [];
        return ConnectedRealm.FromClaims(claims, key, members);
    }

    /// <summary>
    /// Every settlement of the player <paramref name="entity"/> belongs to on its island (itself included): the set the chain
    /// rule resolves together and the linked realms (<see cref="LinkedGroups"/>) are formed from. <paramref name="tracked"/>
    /// loads the rows into the change tracker (a write path) instead of read-only.
    /// </summary>
    public static IQueryable<SettlementEntity> PlayerIslandSet(WorldDbContext dbContext, SettlementEntity entity, bool tracked)
    {
        var worldId = entity.WorldId;
        var islandId = entity.IslandId;
        var userId = entity.UserId;
        var ownerId = entity.OwnerId;
        var anonymous = userId == SystemUserIds.Abandoned;
        var query = dbContext.Settlements
            .Where(s => s.WorldId == worldId && s.IslandId == islandId
                && (anonymous ? s.UserId == userId && s.OwnerId == ownerId : s.UserId == userId));
        return tracked ? query : query.AsNoTracking();
    }

    /// <summary>Read-only <see cref="PlayerIslandSet"/>.</summary>
    public static IQueryable<SettlementEntity> GroupOf(WorldDbContext dbContext, SettlementEntity entity) =>
        PlayerIslandSet(dbContext, entity, tracked: false);

    /// <summary>The same player's other settlements on <paramref name="entity"/>'s island, as stored.</summary>
    public static async Task<IReadOnlyList<RealmSettlement>> SiblingsAsync(
        WorldDbContext dbContext, SettlementEntity entity, CancellationToken cancellationToken)
    {
        var rows = await GroupOf(dbContext, entity)
            .Where(s => s.Id != entity.Id)
            .Select(s => new
            {
                s.Id,
                s.CentreQ,
                s.CentreR,
                Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return
        [
            .. rows.Select(r => new RealmSettlement(
                r.Id,
                new HexCoord(r.CentreQ, r.CentreR),
                [.. r.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))])),
        ];
    }
}
