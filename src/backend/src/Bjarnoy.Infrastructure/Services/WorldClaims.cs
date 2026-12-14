using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The stored side of the first-claim rule (<see cref="RealmClaims"/>, <c>docs/tech/realm-claims.md</c>): the settlements of all
/// players on all islands grouped into realms, and the stored coverage rows.
/// </summary>
public static class WorldClaimsStore
{
    /// <summary>The realms of a world plus who owns each settlement (<see cref="SettlementEntity.OwnerId"/>, what push events go by).</summary>
    public sealed record Stored(IReadOnlyList<ClaimRealm> Realms, IReadOnlyDictionary<Guid, string> OwnerOf);

    /// <summary>
    /// Loads every settlement of one island of the world, of every player, grouped into realms by <see cref="PlayerRealms.PlayerKey"/>.
    /// Islands are independent (realm claims never reach another island), so one island is all a resolve needs. Only the columns and
    /// buildings the claims need (<see cref="RealmClaims.ClaimingTypes"/>), untracked.
    /// </summary>
    /// <param name="replacing">Settlements (by id) as the caller has them in memory, newer than the stored row: they replace the stored ones.</param>
    /// <param name="excluding">Settlements (by id) left out: the realm a <see cref="LinkedStore"/> brings itself.</param>
    /// <param name="removed">Settlements (by id) that are gone in this request but not yet deleted from the table.</param>
    public static async Task<Stored> LoadRealmsAsync(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        IReadOnlyCollection<Guid>? excluding = null,
        IReadOnlySet<Guid>? removed = null,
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
                s.IslandId,
                s.CentreQ,
                s.CentreR,
                Buildings = s.Buildings
                    .Where(b => RealmClaims.ClaimingTypes.Contains(b.Type))
                    .Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var realms = stored
            .Where(s => (excluding is null || !excluding.Contains(s.Id)) && (removed is null || !removed.Contains(s.Id)))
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

        return new Stored(realms, stored.ToDictionary(s => s.Id, s => s.OwnerId));
    }

    /// <summary>
    /// Gives every island of the worlds a fresh claim state version without touching the rows, for a change to settlements that no
    /// claims write accompanies (settlements reassigned to another account): readers that hold an island's resolved claims
    /// (<see cref="ResolvedClaimsCache"/>) resolve it again. An island with no state row is cached under <see cref="Guid.Empty"/>
    /// and gets its row with its first write.
    /// </summary>
    public static Task<int> InvalidateAsync(WorldDbContext dbContext, IReadOnlyCollection<Guid> worldIds, CancellationToken cancellationToken) =>
        dbContext.WorldClaimStates
            .Where(s => worldIds.Contains(s.WorldId))
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.Version, _ => Guid.NewGuid()), cancellationToken);

    /// <summary>
    /// Deletes the world's coverage rows and gives its claim state a fresh version, in one go (a reseed removes every settlement the
    /// rows were resolved from).
    /// </summary>
    public static async Task ClearAsync(WorldDbContext dbContext, Guid worldId, CancellationToken cancellationToken)
    {
        await dbContext.RealmClaimCoverage.Where(r => r.WorldId == worldId).ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        await InvalidateAsync(dbContext, [worldId], cancellationToken).ConfigureAwait(false);
    }

    /// <summary>The stored coverage rows of one island of the world, untracked.</summary>
    public static async Task<IReadOnlyCollection<ClaimCoverage>> LoadCoverageAsync(
        WorldDbContext dbContext, Guid worldId, Guid islandId, CancellationToken cancellationToken)
    {
        var rows = await dbContext.RealmClaimCoverage
            .AsNoTracking()
            .Where(r => r.WorldId == worldId && r.IslandId == islandId)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(r => new ClaimCoverage(new RealmKey(r.PlayerKey, r.IslandId), new HexCoord(r.Q, r.R), r.Since, r.Held))];
    }
}

/// <summary>
/// One island's claims state for one request (<c>docs/tech/realm-claims.md</c>, "Per request"): the stored coverage rows (tracked),
/// the coverage the request has settled to so far, and the realms settled so far. Every group the request settles starts from it
/// and hands its result back (<see cref="Settled"/>); <see cref="Write"/> then makes the tracked rows equal to the latest coverage,
/// as one diff against what is stored, and gives the island one fresh <see cref="WorldClaimStateEntity.Version"/>.
/// </summary>
public sealed class WorldClaimsState
{
    private readonly WorldDbContext _dbContext;
    private readonly Dictionary<(string Player, Guid Island, int Q, int R), RealmClaimCoverageEntity> _rows;
    private readonly Dictionary<Guid, RealmSettlement> _settled = [];
    private readonly Dictionary<Guid, string> _ownerOf = [];

    // The realms of the world as the groups of this request saw them, and what each settled realm brought: its latest input and
    // its coverage rows. A later group replaces only its own realm, so the realm another group settled is never overwritten by a
    // stale view (docs/tech/realm-claims.md, "Per request").
    private readonly Dictionary<RealmKey, ClaimRealm> _realms = [];
    private readonly Dictionary<RealmKey, ClaimRealm> _settledRealms = [];
    private readonly Dictionary<RealmKey, IReadOnlyList<ClaimCoverage>> _settledRows = [];
    private readonly Dictionary<RealmKey, string> _loadedSignatures = [];
    private bool _foundedHere;
    private IReadOnlyCollection<ClaimCoverage> _baseCoverage;
    private IGiantIndex? _giants;
    private IClaimGround? _ground;
    private DateTimeOffset _settledAt;
    private bool _mergeDirty;

    // Whether anything since the last Write can change the rows, the holders or the realms: a group whose claims were resolved again,
    // a founding, a removed settlement or a whole-world recompute. A request whose groups only settled steps that changed no claiming
    // building (LinkedStore keeps the claims it loaded) writes nothing and resolves nothing.
    private bool _pending;
    private readonly HashSet<Guid> _removed = [];
    private WorldClaimStateEntity? _state;
    private RealmClaims? _before;
    private RealmClaims? _after;

    internal WorldClaimsState(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        Dictionary<(string, Guid, int, int), RealmClaimCoverageEntity> rows,
        WorldClaimStateEntity? state)
    {
        _dbContext = dbContext;
        WorldId = worldId;
        IslandId = islandId;
        _rows = rows;
        _state = state;
        _baseCoverage = Coverage = [.. rows.Values.Select(r => new ClaimCoverage(new RealmKey(r.PlayerKey, r.IslandId), new HexCoord(r.Q, r.R), r.Since, r.Held))];
    }

    public Guid WorldId { get; }

    /// <summary>The island this state resolves and writes: its realms and its coverage rows, nothing of another island.</summary>
    public Guid IslandId { get; }

    /// <summary>The coverage of the island as far as this request has settled it (the stored rows until the first group is settled).</summary>
    public IReadOnlyCollection<ClaimCoverage> Coverage { get; private set; }

    /// <summary>
    /// The island's realms as stored, minus <paramref name="excluding"/> (the group that brings its own), with the realms this request
    /// settled already in place of their stored rows: the later group sees the earlier one.
    /// </summary>
    public async Task<IReadOnlyList<ClaimRealm>> OtherRealmsAsync(
        IReadOnlyCollection<Guid>? excluding, CancellationToken cancellationToken)
    {
        var stored = await WorldClaimsStore.LoadRealmsAsync(
            _dbContext, WorldId, IslandId, _settled, excluding, _removed, cancellationToken).ConfigureAwait(false);
        foreach (var (id, owner) in stored.OwnerOf)
        {
            _ownerOf.TryAdd(id, owner);
        }

        return stored.Realms;
    }

    /// <summary>
    /// Takes over what <paramref name="store"/> settled: its members as they are now (<paramref name="members"/>: id and owner), and
    /// its realm's input and coverage rows. Only the realm of this group is replaced; the realms and rows other groups settled
    /// stay. The first call also keeps the claims as stored, to tell what changed.
    /// </summary>
    public void Settled(LinkedStore store, IEnumerable<(Guid Id, string OwnerId)> members)
    {
        ArgumentNullException.ThrowIfNull(store);
        ArgumentNullException.ThrowIfNull(members);

        var list = members.ToList();
        foreach (var (id, owner) in list)
        {
            _settled[id] = store.Outcome(id).Settlement.AsRealmSettlement();
            _ownerOf[id] = owner;
            _removed.Remove(id);
        }

        if (store.Claims is null || store.ClaimContext is not { } context)
        {
            return;
        }

        _before ??= store.InitialClaims;
        if (store.InitialRealm is { } loaded)
        {
            _loadedSignatures.TryAdd(loaded.Key, Signature(loaded));
        }

        foreach (var other in context.OtherRealms)
        {
            _realms.TryAdd(other.Key, other);
        }

        // The store still holds the claims it was created with and every member is still there: its realm's input and rows are as
        // stored, nothing to merge or write. (Members left out are settlements that ended: their realm changed.)
        if (ReferenceEquals(store.Claims, store.InitialClaims)
            && !_settledRealms.ContainsKey(context.Key)
            && list.Count == store.MemberIds.Count
            && store.MemberIds.All(id => list.Exists(m => m.Id == id)))
        {
            return;
        }

        _settledRealms[context.Key] = new ClaimRealm(context.Key, [.. list.Select(m => _settled[m.Id])]);
        _settledRows[context.Key] = [.. store.Coverage.Where(c => c.Realm == context.Key)];
        _giants = store.Giants;
        _ground = context.Ground;
        _settledAt = _settledAt > store.Cursor ? _settledAt : store.Cursor;
        _mergeDirty = true;
        _pending = true;
        Coverage = Merged();
    }

    /// <summary>
    /// What the claims and every reader of them (<see cref="ResolvedClaimsCache"/>) take from a realm: its members and, per member,
    /// the buildings that claim (centre building, towers) with their levels.
    /// </summary>
    private static string Signature(ClaimRealm realm) =>
        string.Join(
            ";",
            realm.Settlements.OrderBy(s => s.Id).Select(s =>
                $"{s.Id}@{s.Centre.Q},{s.Centre.R}:" + string.Join(
                    ",",
                    s.Buildings
                        .Where(b => RealmClaims.ClaimingTypes.Contains(b.Type))
                        .OrderBy(b => b.Coord.Q).ThenBy(b => b.Coord.R).ThenBy(b => b.Type)
                        .Select(b => $"{(int)b.Type}={b.Coord.Q}/{b.Coord.R}/{b.Level}"))));

    /// <summary>Whether a realm this request settled no longer has the members or claiming buildings it was loaded with.</summary>
    private bool RealmsChanged() =>
        _foundedHere || _settledRealms.Any(
            r => _loadedSignatures.TryGetValue(r.Key, out var loaded) && loaded != Signature(r.Value));

    /// <summary>The stored rows of the realms no group settled, and the rows of the realms the groups settled.</summary>
    private List<ClaimCoverage> Merged() =>
        [.. _baseCoverage.Where(c => !_settledRows.ContainsKey(c.Realm)), .. _settledRows.Values.SelectMany(rows => rows)];

    /// <summary>
    /// One resolve over the merged realms with the merged rows as <c>previous</c>: who holds what and which towers connect after all
    /// groups of the request settled (the realms are the latest each group settled, so the result does not depend on the order the
    /// groups wrote back in). The coverage written is the result's: every realm's connected-disc hexes with <c>Held</c> from the
    /// result, the instants kept from the merged rows where a row for the realm and hex exists (the resolve carries them over), the
    /// result's instant for a hex without one. Realms no group settled follow the result too, so a tower of one that reconnected
    /// gets its rows and one that lost a disc loses them.
    /// </summary>
    private void ResolveMerged()
    {
        var realms = _realms.Values.Where(r => !_settledRealms.ContainsKey(r.Key)).Concat(_settledRealms.Values).ToList();
        var rows = Merged();
        var final = RealmClaims.Resolve(realms, rows, _settledAt, _giants!, _ground!);
        _after = final;
        _baseCoverage = Coverage = final.Coverage;
        _settledRows.Clear();
        _mergeDirty = false;
    }

    /// <summary>
    /// Resolves every stored realm of the island at <paramref name="now"/> against the coverage this request has so far and makes the
    /// result the coverage to write: an island recompute for callers that settle no <see cref="LinkedStore"/> (tools, tests).
    /// </summary>
    public async Task<RealmClaims> RecomputeAsync(DateTimeOffset now, IGiantIndex giants, IClaimGround ground, CancellationToken cancellationToken)
    {
        var realms = await OtherRealmsAsync(null, cancellationToken).ConfigureAwait(false);
        var claims = RealmClaims.Resolve(realms, Coverage, now, giants, ground);
        _before ??= claims;
        _after = claims;
        Authoritative(realms, claims);
        return claims;
    }

    /// <summary>The coverage of an island resolve replaces what the groups settled so far.</summary>
    private void Authoritative(IEnumerable<ClaimRealm> realms, RealmClaims claims)
    {
        _pending = true;
        _realms.Clear();
        foreach (var realm in realms)
        {
            _realms[realm.Key] = realm;
        }

        _settledRealms.Clear();
        _settledRows.Clear();
        _mergeDirty = false;
        _baseCoverage = Coverage = claims.Coverage;
    }

    /// <summary>A settlement of this request is gone (a beach camp that was destroyed): the other groups no longer see it.</summary>
    public void Removed(Guid settlementId)
    {
        _settled.Remove(settlementId);
        _removed.Add(settlementId);
        _pending = true;
    }

    /// <summary>
    /// A settlement is founded: the claims before it and with it, resolved at the founding instant <paramref name="at"/>. The new
    /// realm's rows are written at that instant.
    /// </summary>
    internal void Founded(Guid settlementId, string ownerId, IReadOnlyList<ClaimRealm> realms, RealmClaims before, RealmClaims after)
    {
        _ownerOf[settlementId] = ownerId;
        _before ??= before;
        _after = after;
        _foundedHere = true;
        Authoritative(realms, after);
    }

    /// <summary>
    /// Makes the tracked rows equal to <see cref="Coverage"/> (rows removed, rows added, unchanged ones kept), gives the island a
    /// fresh <see cref="WorldClaimStateEntity.Version"/> once when the coverage or what it holds changed, and queues the push
    /// events of a changed holder. Does not save: a concurrent write of the same world from the same stored state then fails on save
    /// with a <see cref="DbUpdateConcurrencyException"/> (or the insert of the same new row) and <see cref="ConcurrentWriteExecutor"/>
    /// re-runs the request. Idempotent: the groups of one request call it after each of their write-backs.
    /// </summary>
    /// <returns>Whether the rows or the version changed (the caller then saves).</returns>
    public bool Write()
    {
        if (!_pending)
        {
            return false;
        }

        _pending = false;
        if (_mergeDirty)
        {
            ResolveMerged();
        }

        var wanted = new Dictionary<(string Player, Guid Island, int Q, int R), ClaimCoverage>();
        foreach (var c in Coverage)
        {
            wanted[(c.Realm.Player, c.Realm.IslandId, c.Hex.Q, c.Hex.R)] = c;
        }

        var changed = false;
        foreach (var (key, row) in _rows.ToList())
        {
            if (!wanted.TryGetValue(key, out var target))
            {
                _dbContext.RealmClaimCoverage.Remove(row);
                _rows.Remove(key);
                changed = true;
            }
            else if (row.Since != target.Since || row.Held != target.Held)
            {
                row.Since = target.Since;
                row.Held = target.Held;
                changed = true;
            }
        }

        foreach (var (key, target) in wanted)
        {
            if (_rows.ContainsKey(key))
            {
                continue;
            }

            var row = new RealmClaimCoverageEntity
            {
                WorldId = WorldId,
                IslandId = key.Island,
                PlayerKey = key.Player,
                Q = key.Q,
                R = key.R,
                Since = target.Since,
                Held = target.Held,
            };
            _dbContext.RealmClaimCoverage.Add(row);
            _rows[key] = row;
            changed = true;
        }

        var holdersChanged = _before is not null && _after is not null && Differs(_before, _after);

        // A settlement that joined the world, or a tower or longhouse that changed level inside ground the realm already covered,
        // moves neither rows nor holders, yet readers' resolved claims (members, disc radii) are stale.
        var realmsChanged = RealmsChanged();
        if (!changed && !holdersChanged && !realmsChanged)
        {
            return false;
        }

        // The version is the island's: a missing row (cached under Guid.Empty) is created with a fresh version.
        if (_state is null)
        {
            _state = new WorldClaimStateEntity { WorldId = WorldId, IslandId = IslandId, Version = Guid.NewGuid() };
            _dbContext.WorldClaimStates.Add(_state);
            changed = true;
        }
        else if (!_dbContext.Entry(_state).Property(s => s.Version).IsModified)
        {
            _state.Version = Guid.NewGuid();
            changed = true;
        }

        // What was pushed is the new "before", and what was written is the new "loaded": a later write of the same request pushes
        // and bumps only what changed after this one.
        if (holdersChanged)
        {
            Publish(_before!, _after!);
            _before = _after;
        }

        _foundedHere = false;
        foreach (var (key, realm) in _settledRealms)
        {
            if (_loadedSignatures.ContainsKey(key))
            {
                _loadedSignatures[key] = Signature(realm);
            }
        }

        return changed;
    }

    private static bool Differs(RealmClaims before, RealmClaims after)
    {
        if (!HolderMap(before).DictionaryEqual(HolderMap(after)))
        {
            return true;
        }

        return !before.ConnectedTowers().ToHashSet().SetEquals(after.ConnectedTowers());
    }

    private static Dictionary<HexCoord, (RealmKey, Guid)> HolderMap(RealmClaims claims) =>
        claims.Holders().ToDictionary(h => h.Hex, h => (h.Realm, h.SettlementId));

    /// <summary>The world's settlements list refetches, and so does every owner whose held hexes changed.</summary>
    private void Publish(RealmClaims before, RealmClaims after)
    {
        _dbContext.Outbox.AddBroadcast(WorldId, PushKind.WorldSettlements);

        var was = HolderMap(before);
        var now = HolderMap(after);
        var owners = new HashSet<string>(StringComparer.Ordinal);
        foreach (var hex in was.Keys.Union(now.Keys))
        {
            was.TryGetValue(hex, out var a);
            now.TryGetValue(hex, out var b);
            if (a == b)
            {
                continue;
            }

            foreach (var settlement in new[] { a.Item2, b.Item2 })
            {
                if (settlement != Guid.Empty && _ownerOf.TryGetValue(settlement, out var owner))
                {
                    owners.Add(owner);
                }
            }
        }

        foreach (var owner in owners)
        {
            _dbContext.Outbox.Add(WorldId, owner, PushKind.Settlement);
        }
    }
}

internal static class DictionaryComparison
{
    public static bool DictionaryEqual<TKey, TValue>(this Dictionary<TKey, TValue> a, Dictionary<TKey, TValue> b)
        where TKey : notnull =>
        a.Count == b.Count && a.All(p => b.TryGetValue(p.Key, out var v) && EqualityComparer<TValue>.Default.Equals(p.Value, v));
}

/// <summary>
/// The claims state of the islands one request touches (<see cref="WorldClaimsState"/>, one per world and island), scoped: every group
/// the request settles on an island shares it. A cleared change tracker (a retry of <see cref="ConcurrentWriteExecutor"/>, a scheduler's next item) drops it, so the
/// next use loads the stored rows again.
/// </summary>
public sealed class WorldClaims
{
    private readonly WorldDbContext _dbContext;
    private readonly Dictionary<(Guid World, Guid Island), WorldClaimsState> _states = [];

    public WorldClaims(WorldDbContext dbContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        _dbContext = dbContext;
        dbContext.TrackingCleared += _states.Clear;
    }

    /// <summary>The island's state for this request: loaded once (its rows and its version tracked), then shared.</summary>
    public async Task<WorldClaimsState> StateAsync(Guid worldId, Guid islandId, CancellationToken cancellationToken = default)
    {
        if (_states.TryGetValue((worldId, islandId), out var existing))
        {
            return existing;
        }

        // The version first, then the rows it vouches for: a write in between makes the state look older than its rows, so a save
        // from it conflicts instead of overwriting the newer write (the order PlayerRealms.ResolveWorldAsync reads in).
        var version = await _dbContext.WorldClaimStates
            .FirstOrDefaultAsync(s => s.WorldId == worldId && s.IslandId == islandId, cancellationToken).ConfigureAwait(false);
        var rows = await _dbContext.RealmClaimCoverage
            .Where(r => r.WorldId == worldId && r.IslandId == islandId)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var state = new WorldClaimsState(
            _dbContext, worldId, islandId, rows.ToDictionary(r => (r.PlayerKey, r.IslandId, r.Q, r.R)), version);
        _states[(worldId, islandId)] = state;
        return state;
    }

    /// <summary>Forgets the shared state and detaches its rows (a request that gives up what it settled).</summary>
    public void Discard()
    {
        _states.Clear();
        foreach (var entry in _dbContext.ChangeTracker.Entries()
            .Where(e => e.Entity is RealmClaimCoverageEntity or WorldClaimStateEntity).ToList())
        {
            entry.State = EntityState.Detached;
        }
    }

    /// <summary>
    /// Resolves the world as stored at <paramref name="now"/>, one island after the other (the islands that have settlements or coverage
    /// rows), and writes the coverage each ends on (the caller saves): for a change to the world's settlements that no settled group
    /// brings along, such as a settlement that ended.
    /// </summary>
    /// <returns>Whether rows or the version changed.</returns>
    public async Task<bool> RecomputeWorldAsync(Guid worldId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var withSettlements = await _dbContext.Settlements
            .Where(s => s.WorldId == worldId).Select(s => s.IslandId).Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var withRows = await _dbContext.RealmClaimCoverage
            .Where(r => r.WorldId == worldId).Select(r => r.IslandId).Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var giants = await WorldGiants.IndexAsync(_dbContext, worldId, cancellationToken).ConfigureAwait(false);
        var ground = await WorldClaimGround.ForWorldAsync(_dbContext, worldId, cancellationToken).ConfigureAwait(false);

        var changed = false;
        foreach (var islandId in withSettlements.Union(withRows).Order())
        {
            var state = await StateAsync(worldId, islandId, cancellationToken).ConfigureAwait(false);
            await state.RecomputeAsync(now, giants, ground, cancellationToken).ConfigureAwait(false);
            changed |= state.Write();
        }

        return changed;
    }

    /// <summary>
    /// A settlement is founded (not saved yet): resolves the world at the founding instant <paramref name="at"/> with and without
    /// it and writes the new realm's rows at that instant, so the caller's save stores the settlement and its claim together.
    /// </summary>
    public async Task FoundAsync(
        Guid worldId, Guid settlementId, string ownerId, RealmKey key, RealmSettlement founded, DateTimeOffset at,
        CancellationToken cancellationToken = default)
    {
        var state = await StateAsync(worldId, key.IslandId, cancellationToken).ConfigureAwait(false);
        var realms = await state.OtherRealmsAsync(null, cancellationToken).ConfigureAwait(false);
        var giants = await WorldGiants.IndexAsync(_dbContext, worldId, cancellationToken).ConfigureAwait(false);
        var ground = await WorldClaimGround.ForWorldAsync(_dbContext, worldId, cancellationToken).ConfigureAwait(false);

        var existing = realms.FirstOrDefault(r => r.Key == key);
        var withFounded = realms.Where(r => r.Key != key)
            .Append(new ClaimRealm(key, [.. existing?.Settlements ?? [], founded]))
            .ToList();

        var before = RealmClaims.Resolve(realms, state.Coverage, at, giants, ground);
        var after = RealmClaims.Resolve(withFounded, state.Coverage, at, giants, ground);
        state.Founded(settlementId, ownerId, withFounded, before, after);
        state.Write();
    }

    /// <summary>
    /// The resolved claims of one island as stored, without writing anything: every settlement of the island as stored (<paramref name="replacing"/>
    /// swapped in), the stored coverage as <c>previous</c>, <paramref name="now"/> for hexes no row exists for yet.
    /// </summary>
    public static async Task<RealmClaims> ResolveAsync(
        WorldDbContext dbContext,
        Guid worldId,
        Guid islandId,
        DateTimeOffset now,
        IGiantIndex giants,
        IClaimGround ground,
        IReadOnlyDictionary<Guid, RealmSettlement>? replacing = null,
        CancellationToken cancellationToken = default)
    {
        var stored = await WorldClaimsStore.LoadRealmsAsync(dbContext, worldId, islandId, replacing, cancellationToken: cancellationToken).ConfigureAwait(false);
        var coverage = await WorldClaimsStore.LoadCoverageAsync(dbContext, worldId, islandId, cancellationToken).ConfigureAwait(false);
        return RealmClaims.Resolve(stored.Realms, coverage, now, giants, ground);
    }
}
