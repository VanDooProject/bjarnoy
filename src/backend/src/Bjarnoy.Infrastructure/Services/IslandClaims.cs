using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// One island as the first-claim rule (<see cref="RealmClaims"/>, <c>docs/tech/realm-claims.md</c>) needs it: the settlements of all
/// players grouped into realms, and the stored coverage rows. Loaded by <see cref="IslandClaims.LoadAsync"/>; <see cref="Write"/>
/// stores a resolved coverage back.
/// </summary>
public sealed class IslandClaimsSnapshot
{
    private readonly WorldDbContext _dbContext;
    private readonly IReadOnlyCollection<ClaimCoverage> _loaded;

    internal IslandClaimsSnapshot(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        IReadOnlyList<ClaimRealm> realms,
        IReadOnlyCollection<ClaimCoverage> loaded)
    {
        _dbContext = dbContext;
        WorldId = worldId;
        IslandId = islandId;
        Realms = realms;
        _loaded = loaded;
    }

    public Guid WorldId { get; }

    public Guid IslandId { get; }

    /// <summary>The island's realms as stored (minus the settlements the load left out), one per player.</summary>
    public IReadOnlyList<ClaimRealm> Realms { get; }

    /// <summary>The stored coverage rows of the island as they were when the snapshot was loaded.</summary>
    public IReadOnlyCollection<ClaimCoverage> Coverage => _loaded;

    /// <summary>
    /// Makes the tracked rows of the island equal to <paramref name="coverage"/> (rows removed, rows added, unchanged ones kept) and,
    /// when anything changed, gives the island a fresh <see cref="IslandClaimStateEntity.Version"/>: a concurrent write of the same
    /// island from the same stored state then fails with a <see cref="DbUpdateConcurrencyException"/> on save. Does not save. Needs a
    /// snapshot loaded <c>tracked</c>.
    /// </summary>
    /// <returns>Whether the rows changed (the caller then saves).</returns>
    public bool Write(IReadOnlyCollection<ClaimCoverage> coverage)
    {
        ArgumentNullException.ThrowIfNull(coverage);

        var wanted = new Dictionary<(string Player, int Q, int R), ClaimCoverage>();
        foreach (var c in coverage.Where(c => c.Realm.IslandId == IslandId))
        {
            wanted[(c.Realm.Player, c.Hex.Q, c.Hex.R)] = c;
        }

        var changed = false;
        var kept = new HashSet<(string, int, int)>();
        foreach (var row in _dbContext.RealmClaimCoverage.Local.Where(r => r.WorldId == WorldId && r.IslandId == IslandId).ToList())
        {
            var key = (row.PlayerKey, row.Q, row.R);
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

            var row = new RealmClaimCoverageEntity
            {
                WorldId = WorldId,
                IslandId = IslandId,
                PlayerKey = key.Player,
                Q = key.Q,
                R = key.R,
                Since = target.Since,
            };
            _dbContext.RealmClaimCoverage.Add(row);
            changed = true;
        }

        if (!changed)
        {
            return false;
        }

        var state = _dbContext.IslandClaimStates.Local.FirstOrDefault(s => s.WorldId == WorldId && s.IslandId == IslandId);
        if (state is null)
        {
            _dbContext.IslandClaimStates.Add(new IslandClaimStateEntity { WorldId = WorldId, IslandId = IslandId, Version = Guid.NewGuid() });
        }
        else
        {
            state.Version = Guid.NewGuid();
        }

        return true;
    }
}

/// <summary>
/// Loads an island's realms and stored coverage, resolves them with <see cref="RealmClaims.Resolve"/> and stores the new coverage
/// (<c>realm_claim_coverage</c>, versioned by <c>island_claim_state</c>).
/// </summary>
public static class IslandClaims
{
    /// <summary>
    /// Loads every settlement on the island of every player, grouped into realms by <see cref="PlayerRealms.PlayerKey"/>, and the
    /// island's stored coverage rows.
    /// </summary>
    /// <param name="replacing">
    /// Settlements (by id) as the caller has them in memory, newer than the stored row: they replace the stored ones.
    /// </param>
    /// <param name="excluding">
    /// Settlements (by id) left out of <see cref="IslandClaimsSnapshot.Realms"/>: the realm a <see cref="LinkedStore"/> brings itself.
    /// </param>
    /// <param name="tracked">
    /// Loads the coverage rows and the island's state row into the change tracker, so <see cref="IslandClaimsSnapshot.Write"/> can
    /// store a new coverage under the state's concurrency token. Settlements are never tracked.
    /// </param>
    public static async Task<IslandClaimsSnapshot> LoadAsync(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        bool tracked,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        IReadOnlyCollection<Guid>? excluding = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        var stored = await dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && s.IslandId == islandId)
            .Select(s => new
            {
                s.Id,
                s.UserId,
                s.OwnerId,
                s.CentreQ,
                s.CentreR,
                Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var realms = stored
            .Where(s => excluding is null || !excluding.Contains(s.Id))
            .Select(s => (
                Player: PlayerRealms.PlayerKey(s.UserId, s.OwnerId),
                Settlement: replacing is not null && replacing.TryGetValue(s.Id, out var current)
                    ? current
                    : new RealmSettlement(
                        s.Id,
                        new HexCoord(s.CentreQ, s.CentreR),
                        [.. s.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))])))
            .GroupBy(s => s.Player)
            .Select(g => new ClaimRealm(new RealmKey(g.Key, islandId), [.. g.Select(s => s.Settlement)]))
            .ToList();

        var rowQuery = dbContext.RealmClaimCoverage.Where(r => r.WorldId == worldId && r.IslandId == islandId);
        var stateQuery = dbContext.IslandClaimStates.Where(s => s.WorldId == worldId && s.IslandId == islandId);
        if (!tracked)
        {
            rowQuery = rowQuery.AsNoTracking();
            stateQuery = stateQuery.AsNoTracking();
        }

        var rows = await rowQuery.ToListAsync(cancellationToken).ConfigureAwait(false);
        if (tracked)
        {
            // Tracks the island's state row: its version is the concurrency token the write replaces.
            await stateQuery.FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        }

        return new IslandClaimsSnapshot(
            dbContext, worldId, islandId, realms,
            [.. rows.Select(r => new ClaimCoverage(new RealmKey(r.PlayerKey, r.IslandId), new HexCoord(r.Q, r.R), r.Since))]);
    }

    /// <summary>
    /// The resolved claims of the island as stored, without writing anything: every settlement as stored (<paramref name="replacing"/>
    /// swapped in), the stored coverage as <c>previous</c>, <paramref name="now"/> for hexes no row exists for yet.
    /// </summary>
    public static async Task<RealmClaims> ResolveAsync(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        DateTimeOffset now,
        IGiantIndex giants,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        CancellationToken cancellationToken = default)
    {
        var snapshot = await LoadAsync(dbContext, worldId, islandId, tracked: false, replacing, cancellationToken: cancellationToken).ConfigureAwait(false);
        return RealmClaims.Resolve(snapshot.Realms, snapshot.Coverage, now, giants);
    }

    /// <summary>
    /// <see cref="ResolveAsync"/>, then stores the resulting coverage on the tracked rows (see <see cref="IslandClaimsSnapshot.Write"/>).
    /// The caller saves; a concurrent recompute of the same island makes that save fail with a
    /// <see cref="DbUpdateConcurrencyException"/>, which <see cref="ConcurrentWriteExecutor"/> retries.
    /// </summary>
    public static async Task<RealmClaims> RecomputeAsync(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        DateTimeOffset now,
        IGiantIndex giants,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        CancellationToken cancellationToken = default)
    {
        var snapshot = await LoadAsync(dbContext, worldId, islandId, tracked: true, replacing, cancellationToken: cancellationToken).ConfigureAwait(false);
        var claims = RealmClaims.Resolve(snapshot.Realms, snapshot.Coverage, now, giants);
        snapshot.Write(claims.Coverage);
        return claims;
    }
}
