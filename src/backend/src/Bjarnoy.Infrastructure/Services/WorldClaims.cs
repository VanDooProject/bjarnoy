using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// One world as the first-claim rule (<see cref="RealmClaims"/>, <c>docs/tech/realm-claims.md</c>) needs it: the settlements of all
/// players on all islands grouped into realms, and the stored coverage rows. Loaded by <see cref="WorldClaims.LoadAsync"/>;
/// <see cref="Write"/> stores a resolved coverage back.
/// </summary>
public sealed class WorldClaimsSnapshot
{
    private readonly WorldDbContext _dbContext;
    private readonly IReadOnlyCollection<ClaimCoverage> _loaded;

    internal WorldClaimsSnapshot(
        WorldDbContext dbContext,
        Guid worldId,
        IReadOnlyList<ClaimRealm> realms,
        IReadOnlyCollection<ClaimCoverage> loaded)
    {
        _dbContext = dbContext;
        WorldId = worldId;
        Realms = realms;
        _loaded = loaded;
    }

    public Guid WorldId { get; }

    /// <summary>The world's realms as stored (minus the settlements the load left out), one per player and island.</summary>
    public IReadOnlyList<ClaimRealm> Realms { get; }

    /// <summary>The stored coverage rows of the world as they were when the snapshot was loaded.</summary>
    public IReadOnlyCollection<ClaimCoverage> Coverage => _loaded;

    /// <summary>
    /// Makes the tracked rows of the world equal to <paramref name="coverage"/> (rows removed, rows added, unchanged ones kept) and,
    /// when anything changed, gives the world a fresh <see cref="WorldClaimStateEntity.Version"/>: a concurrent write of the same
    /// world from the same stored state then fails with a <see cref="DbUpdateConcurrencyException"/> on save. Does not save. Needs a
    /// snapshot loaded <c>tracked</c>.
    /// </summary>
    /// <returns>Whether the rows changed (the caller then saves).</returns>
    public bool Write(IReadOnlyCollection<ClaimCoverage> coverage)
    {
        ArgumentNullException.ThrowIfNull(coverage);

        var wanted = new Dictionary<(string Player, Guid Island, int Q, int R), ClaimCoverage>();
        foreach (var c in coverage)
        {
            wanted[(c.Realm.Player, c.Realm.IslandId, c.Hex.Q, c.Hex.R)] = c;
        }

        var changed = false;
        var kept = new HashSet<(string, Guid, int, int)>();
        foreach (var row in _dbContext.RealmClaimCoverage.Local.Where(r => r.WorldId == WorldId).ToList())
        {
            var key = (row.PlayerKey, row.IslandId, row.Q, row.R);
            if (!wanted.TryGetValue(key, out var target))
            {
                _dbContext.RealmClaimCoverage.Remove(row);
                changed = true;
                continue;
            }

            kept.Add(key);
            if (row.Since != target.Since)
            {
                row.Since = target.Since;
                changed = true;
            }
        }

        foreach (var (key, target) in wanted)
        {
            if (kept.Contains(key))
            {
                continue;
            }

            _dbContext.RealmClaimCoverage.Add(new RealmClaimCoverageEntity
            {
                WorldId = WorldId,
                IslandId = key.Island,
                PlayerKey = key.Player,
                Q = key.Q,
                R = key.R,
                Since = target.Since,
            });
            changed = true;
        }

        if (!changed)
        {
            return false;
        }

        var state = _dbContext.WorldClaimStates.Local.FirstOrDefault(s => s.WorldId == WorldId);
        if (state is null)
        {
            _dbContext.WorldClaimStates.Add(new WorldClaimStateEntity { WorldId = WorldId, Version = Guid.NewGuid() });
        }
        else
        {
            state.Version = Guid.NewGuid();
        }

        return true;
    }
}

/// <summary>
/// Loads a world's realms and stored coverage, resolves them with <see cref="RealmClaims.Resolve"/> and stores the new coverage
/// (<c>realm_claim_coverage</c>, versioned by <c>world_claim_state</c>). All realms of the world, on every island, compete in the
/// one resolve.
/// </summary>
public static class WorldClaims
{
    /// <summary>
    /// Loads every settlement of the world, of every player and island, grouped into realms by <see cref="PlayerRealms.PlayerKey"/>
    /// and island, and the world's stored coverage rows.
    /// </summary>
    /// <param name="replacing">
    /// Settlements (by id) as the caller has them in memory, newer than the stored row: they replace the stored ones.
    /// </param>
    /// <param name="excluding">
    /// Settlements (by id) left out of <see cref="WorldClaimsSnapshot.Realms"/>: the realm a <see cref="LinkedStore"/> brings itself.
    /// </param>
    /// <param name="tracked">
    /// Loads the coverage rows and the world's state row into the change tracker, so <see cref="WorldClaimsSnapshot.Write"/> can
    /// store a new coverage under the state's concurrency token. Settlements are never tracked.
    /// </param>
    public static async Task<WorldClaimsSnapshot> LoadAsync(
        WorldDbContext dbContext,
        Guid worldId,
        bool tracked,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        IReadOnlyCollection<Guid>? excluding = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        // Only the columns the claims need, once per request.
        var stored = await dbContext.Settlements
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
                Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var realms = stored
            .Where(s => excluding is null || !excluding.Contains(s.Id))
            .Select(s => (
                Key: new RealmKey(PlayerRealms.PlayerKey(s.UserId, s.OwnerId), s.IslandId),
                Settlement: replacing is not null && replacing.TryGetValue(s.Id, out var current)
                    ? current
                    : new RealmSettlement(
                        s.Id,
                        new HexCoord(s.CentreQ, s.CentreR),
                        [.. s.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))])))
            .GroupBy(s => s.Key)
            .Select(g => new ClaimRealm(g.Key, [.. g.Select(s => s.Settlement)]))
            .ToList();

        var rowQuery = dbContext.RealmClaimCoverage.Where(r => r.WorldId == worldId);
        var stateQuery = dbContext.WorldClaimStates.Where(s => s.WorldId == worldId);
        if (!tracked)
        {
            rowQuery = rowQuery.AsNoTracking();
            stateQuery = stateQuery.AsNoTracking();
        }

        var rows = await rowQuery.ToListAsync(cancellationToken).ConfigureAwait(false);
        if (tracked)
        {
            // Tracks the world's state row: its version is the concurrency token the write replaces.
            await stateQuery.FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        }

        return new WorldClaimsSnapshot(
            dbContext, worldId, realms,
            [.. rows.Select(r => new ClaimCoverage(new RealmKey(r.PlayerKey, r.IslandId), new HexCoord(r.Q, r.R), r.Since))]);
    }

    /// <summary>
    /// The resolved claims of the world as stored, without writing anything: every settlement as stored (<paramref name="replacing"/>
    /// swapped in), the stored coverage as <c>previous</c>, <paramref name="now"/> for hexes no row exists for yet.
    /// </summary>
    public static async Task<RealmClaims> ResolveAsync(
        WorldDbContext dbContext,
        Guid worldId,
        DateTimeOffset now,
        IGiantIndex giants,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        CancellationToken cancellationToken = default)
    {
        var snapshot = await LoadAsync(dbContext, worldId, tracked: false, replacing, cancellationToken: cancellationToken).ConfigureAwait(false);
        return RealmClaims.Resolve(snapshot.Realms, snapshot.Coverage, now, giants);
    }

    /// <summary>
    /// <see cref="ResolveAsync"/>, then stores the resulting coverage on the tracked rows (see <see cref="WorldClaimsSnapshot.Write"/>).
    /// The caller saves; a concurrent recompute of the same world makes that save fail with a
    /// <see cref="DbUpdateConcurrencyException"/>, which <see cref="ConcurrentWriteExecutor"/> retries.
    /// </summary>
    public static async Task<RealmClaims> RecomputeAsync(
        WorldDbContext dbContext,
        Guid worldId,
        DateTimeOffset now,
        IGiantIndex giants,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        CancellationToken cancellationToken = default)
    {
        var snapshot = await LoadAsync(dbContext, worldId, tracked: true, replacing, cancellationToken: cancellationToken).ConfigureAwait(false);
        var claims = RealmClaims.Resolve(snapshot.Realms, snapshot.Coverage, now, giants);
        snapshot.Write(claims.Coverage);
        return claims;
    }
}
