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
    /// <summary>The settlements' realms (claim-based views, by settlement id) and who holds each hex of the resolved world.</summary>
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
    /// Every settlement of the world, resolved: all realms of the world, on every island, with the first-claim rule
    /// (<see cref="RealmClaims"/>) over the stored coverage, <paramref name="now"/> standing in for hexes no row exists for yet. Read-only.
    /// </summary>
    public static async Task<IReadOnlyDictionary<Guid, ConnectedRealm>> ForWorldAsync(
        WorldDbContext dbContext, Guid worldId, DateTimeOffset now, CancellationToken cancellationToken) =>
        (await ResolveWorldAsync(dbContext, worldId, now, cancellationToken: cancellationToken).ConfigureAwait(false)).Realms;

    /// <summary>
    /// <see cref="ForWorldAsync"/> together with who holds each hex (<see cref="ClaimHolders"/>): the one resolve a request does when
    /// it asks about hexes of several islands. Islands resolve independently, and each is kept in memory with the
    /// <c>world_claim_state.version</c> of its own row (<see cref="ResolvedClaimsCache"/>; a missing row is <see cref="Guid.Empty"/>):
    /// the versions are read, and only the islands whose version changed resolve again. The islands' results are merged
    /// (<see cref="Merge"/>), and the merge is kept for the exact versions it was built from.
    /// </summary>
    public static async Task<ResolvedClaims> ResolveWorldAsync(
        WorldDbContext dbContext, Guid worldId, DateTimeOffset now, IGiantIndex? giants = null,
        CancellationToken cancellationToken = default, ResolvedClaimsCache? cache = null, IClaimGround? ground = null)
    {
        cache ??= ResolvedClaimsCache.Shared;

        // The versions are read before the rows they vouch for: a write in between makes an entry look older, never newer.
        var stored = await dbContext.WorldClaimStates
            .AsNoTracking()
            .Where(s => s.WorldId == worldId)
            .Select(s => new { s.IslandId, s.Version })
            .ToDictionaryAsync(s => s.IslandId, s => s.Version, cancellationToken).ConfigureAwait(false);
        var islands = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId)
            .Select(s => s.IslandId)
            .Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var versions = islands.Order().Select(i => (Island: i, Version: stored.GetValueOrDefault(i))).ToList();

        if (cache.TryGetMerged(worldId, versions, out var merged))
        {
            return merged;
        }

        var parts = await ResolveIslandPartsAsync(dbContext, worldId, versions, now, giants, ground, cache, cancellationToken).ConfigureAwait(false);

        var result = Merge(parts);
        cache.SetMerged(worldId, versions, result);
        return result;
    }

    /// <summary>
    /// <see cref="ResolveWorldAsync"/> for only <paramref name="islandIds"/>: the versions of just those islands are read, the stale ones
    /// resolve through the same per-island cache entries, and the islands' results are merged (<see cref="Merge"/>). A reader that
    /// needs one or a few islands never resolves (or even reads the claims of) the rest of the world.
    /// </summary>
    public static async Task<ResolvedClaims> ResolveIslandsAsync(
        WorldDbContext dbContext, Guid worldId, IReadOnlyCollection<Guid> islandIds, DateTimeOffset now, IGiantIndex? giants = null,
        CancellationToken cancellationToken = default, ResolvedClaimsCache? cache = null, IClaimGround? ground = null)
    {
        ArgumentNullException.ThrowIfNull(islandIds);
        cache ??= ResolvedClaimsCache.Shared;
        var wanted = islandIds.Distinct().Order().ToList();
        if (wanted.Count == 0)
        {
            return new ResolvedClaims(new Dictionary<Guid, ConnectedRealm>(), ClaimHolders.Empty);
        }

        // Versions before the rows they vouch for (see ResolveWorldAsync).
        var stored = await dbContext.WorldClaimStates
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && wanted.Contains(s.IslandId))
            .Select(s => new { s.IslandId, s.Version })
            .ToDictionaryAsync(s => s.IslandId, s => s.Version, cancellationToken).ConfigureAwait(false);
        var versions = wanted.Select(i => (Island: i, Version: stored.GetValueOrDefault(i))).ToList();
        var parts = await ResolveIslandPartsAsync(dbContext, worldId, versions, now, giants, ground, cache, cancellationToken).ConfigureAwait(false);
        return Merge(parts);
    }

    /// <summary>The one per-island loop: each island from the cache at its version, or resolved and cached.</summary>
    private static async Task<List<ResolvedClaims>> ResolveIslandPartsAsync(
        WorldDbContext dbContext, Guid worldId, IReadOnlyList<(Guid Island, Guid Version)> versions, DateTimeOffset now,
        IGiantIndex? giants, IClaimGround? ground, ResolvedClaimsCache cache, CancellationToken cancellationToken)
    {
        var parts = new List<ResolvedClaims>(versions.Count);
        foreach (var (islandId, version) in versions)
        {
            if (cache.TryGetIsland(worldId, islandId, version, out var island))
            {
                parts.Add(island);
                continue;
            }

            giants ??= await WorldGiants.IndexAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
            ground ??= await WorldClaimGround.ForWorldAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
            var rows = await LoadRowsAsync(dbContext, worldId, islandId, cancellationToken).ConfigureAwait(false);
            var resolved = await ResolveIslandAsync(dbContext, worldId, islandId, rows, now, giants, ground, cancellationToken).ConfigureAwait(false);
            cache.SetIsland(worldId, islandId, version, resolved);
            parts.Add(resolved);
        }

        return parts;
    }

    /// <summary>The results of several islands as one: the union of the realms and the merged holders (<see cref="ClaimHolders.Merge"/>).</summary>
    public static ResolvedClaims Merge(IReadOnlyList<ResolvedClaims> parts)
    {
        ArgumentNullException.ThrowIfNull(parts);
        if (parts.Count == 1)
        {
            return parts[0];
        }

        var realms = new Dictionary<Guid, ConnectedRealm>();
        foreach (var part in parts)
        {
            foreach (var (id, realm) in part.Realms)
            {
                realms[id] = realm;
            }
        }

        return new ResolvedClaims(realms, ClaimHolders.Merge(parts.Select(p => p.Holders)));
    }

    /// <summary>Every settlement of one island as the resolve needs it: only the claiming buildings, untracked.</summary>
    private static async Task<List<Row>> LoadRowsAsync(
        WorldDbContext dbContext, Guid worldId, Guid islandId, CancellationToken cancellationToken)
    {
        var rows = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && s.IslandId == islandId)
            .Select(s => new
            {
                s.Id,
                s.UserId,
                s.OwnerId,
                s.IslandId,
                s.CentreQ,
                s.CentreR,
                // Only what the claims read: the realms resolved here keep no other building.
                Buildings = s.Buildings
                    .Where(b => RealmClaims.ClaimingTypes.Contains(b.Type))
                    .Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return
        [
            .. rows.Select(r => new Row(
                r.Id, r.UserId, r.OwnerId, r.IslandId, new HexCoord(r.CentreQ, r.CentreR),
                [.. r.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))])),
        ];
    }

    /// <summary>
    /// Resolves <paramref name="rows"/> (settlements of any islands of the world) against the stored coverage rows (no write): every
    /// settlement maps to the claim-based realm of its own player and island. Each island resolves on its own
    /// (<see cref="ResolveIslandAsync"/>), the results are merged.
    /// </summary>
    public static async Task<ResolvedClaims> ResolveStoredAsync(
        WorldDbContext dbContext, Guid worldId, IReadOnlyList<Row> rows, DateTimeOffset now, IGiantIndex? giants,
        CancellationToken cancellationToken, IClaimGround? ground = null)
    {
        giants ??= await WorldGiants.IndexAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
        ground ??= await WorldClaimGround.ForWorldAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);

        var parts = new List<ResolvedClaims>();
        foreach (var island in rows.GroupBy(r => r.IslandId).OrderBy(g => g.Key))
        {
            parts.Add(await ResolveIslandAsync(dbContext, worldId, island.Key, [.. island], now, giants, ground, cancellationToken).ConfigureAwait(false));
        }

        return parts.Count == 0 ? new ResolvedClaims(new Dictionary<Guid, ConnectedRealm>(), ClaimHolders.Empty) : Merge(parts);
    }

    /// <summary>
    /// The one resolve of one island: <paramref name="rows"/> (its settlements) against the island's stored coverage rows (no write).
    /// What <see cref="ResolveWorldAsync"/> caches and <see cref="ResolveStoredAsync"/> merges.
    /// </summary>
    private static async Task<ResolvedClaims> ResolveIslandAsync(
        WorldDbContext dbContext, Guid worldId, Guid islandId, IReadOnlyList<Row> rows, DateTimeOffset now, IGiantIndex giants,
        IClaimGround ground, CancellationToken cancellationToken)
    {
        var previous = (await dbContext.RealmClaimCoverage
                .AsNoTracking()
                .Where(c => c.WorldId == worldId && c.IslandId == islandId)
                .ToListAsync(cancellationToken).ConfigureAwait(false))
            .Select(c => new ClaimCoverage(new RealmKey(c.PlayerKey, c.IslandId), new HexCoord(c.Q, c.R), c.Since))
            .ToList();

        var realms = rows
            .GroupBy(r => new RealmKey(PlayerKey(r.UserId, r.OwnerId), r.IslandId))
            .Select(g => (Key: g.Key, Members: g.Select(r => new RealmSettlement(r.Id, r.Centre, r.Buildings)).ToList()))
            .ToList();
        var claims = RealmClaims.Resolve([.. realms.Select(r => new ClaimRealm(r.Key, r.Members))], previous, now, giants, ground);

        var result = new Dictionary<Guid, ConnectedRealm>();
        foreach (var (key, members) in realms)
        {
            var realm = ConnectedRealm.FromClaims(claims, key, members);
            foreach (var member in members)
            {
                result[member.Id] = realm;
            }
        }

        return new ResolvedClaims(result, new ClaimHolders(claims));
    }

    /// <summary>
    /// The settlements of <paramref name="worldId"/> that have a realm step due at <paramref name="now"/> (<see cref="RealmDecay.StepFor"/>:
    /// a building that left the realm, one the realm reaches again, one with a level to lose): one pass over the world's buildings,
    /// so the periodic sweep only loads the settlements it has to change. Realms are the claim-based ones over the stored coverage,
    /// read through the per-island cache (<see cref="ResolveWorldAsync"/>).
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
        // The cached resolve (ResolvedClaimsCache): only islands whose claims changed since it was last read are resolved again.
        var realms = (await ResolveWorldAsync(dbContext, worldId, now, giants, cancellationToken).ConfigureAwait(false)).Realms;

        return
        [
            .. settlements
                .Where(s => realms.ContainsKey(s.Id))
                .Where(s => s.Buildings.Any(b => RealmDecay.StepFor(b, realms[s.Id], giants, now, speedFactor).IsDue))
                .Select(s => s.Id),
        ];
    }

    /// <summary>
    /// The realm <paramref name="settled"/> belongs to: its own current state (<paramref name="settled"/>, which may be newer
    /// than the stored row) together with the same player's other settlements on the island, resolved against the world's other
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
    /// The realm of the stored settlement <paramref name="settlementId"/>, or null when it does not exist (see <see cref="ForSettlementAsync"/>):
    /// read through the island's cached resolve (<see cref="ResolveIslandsAsync"/>), since no change of it is in flight.
    /// </summary>
    public static async Task<ConnectedRealm?> ForStoredSettlementAsync(
        WorldDbContext dbContext, Guid settlementId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var entity = await dbContext.Settlements
            .AsNoTracking()
            .FirstOrDefaultAsync(s => s.Id == settlementId, cancellationToken).ConfigureAwait(false);
        if (entity is null)
        {
            return null;
        }

        // Nothing in flight: the settlement's island through the per-island cache (the same entry every reader of that island shares).
        var island = await ResolveIslandsAsync(dbContext, entity.WorldId, [entity.IslandId], now, cancellationToken: cancellationToken).ConfigureAwait(false);
        return island.Realms[entity.Id];
    }

    private static async Task<ConnectedRealm> ClaimRealmOfAsync(
        WorldDbContext dbContext, SettlementEntity entity, RealmSettlement? current, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var giants = await WorldGiants.IndexAsync(dbContext, entity.WorldId, cancellationToken).ConfigureAwait(false);
        var ground = await WorldClaimGround.ForWorldAsync(dbContext, entity.WorldId, cancellationToken).ConfigureAwait(false);
        var stored = await WorldClaimsStore.LoadRealmsAsync(
            dbContext, entity.WorldId, entity.IslandId,
            replacing: current is { } c ? new Dictionary<Guid, RealmSettlement> { [c.Id] = c } : null,
            cancellationToken: cancellationToken).ConfigureAwait(false);
        var coverage = await WorldClaimsStore.LoadCoverageAsync(dbContext, entity.WorldId, entity.IslandId, cancellationToken).ConfigureAwait(false);
        var claims = RealmClaims.Resolve(stored.Realms, coverage, now, giants, ground);

        var key = new RealmKey(PlayerKey(entity.UserId, entity.OwnerId), entity.IslandId);
        var members = stored.Realms.FirstOrDefault(r => r.Key == key)?.Settlements ?? [];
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
