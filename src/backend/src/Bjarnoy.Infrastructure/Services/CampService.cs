using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>A wildlife camp of a world with its stored (or pristine) state.</summary>
/// <param name="Camp">Family, rolled level and hex, from the island's <c>Camps</c> column.</param>
/// <param name="IslandId">The island the camp was generated on.</param>
/// <param name="State">The camp's <c>camp_states</c> row, or <see cref="CampState.Pristine"/> when it has none.</param>
public sealed record WorldCamp(Camp Camp, Guid IslandId, CampState State);

/// <summary>
/// Reads and writes wildlife camp state (<c>docs/design/wildlife-camps.md</c>, "State and API"): which camps a world
/// has, their lazily settled garrisons, and the realm/building facts the camp rules need. Every question
/// about a camp is a pure function in the domain (<see cref="CampState"/>); this only loads the inputs.
/// </summary>
public sealed class CampService(WorldDbContext dbContext)
{
    private readonly WorldDbContext _dbContext = dbContext;

    /// <summary>
    /// Every camp of <paramref name="worldId"/> (optionally one island's), joined with its state row.
    /// <paramref name="islandIds"/> narrows it to those islands' camps as well (null: no narrowing; empty: none).
    /// <paramref name="now"/> only dates the pristine state of a camp without a row; <paramref name="includeWasted"/>
    /// false leaves out the camps of wasted islands. Left null, the wasted islands count only once the world's endboss has
    /// triggered (they are hidden before, and so are their camps: none acts, none can be hunted).
    /// <paramref name="trackStates"/> loads the state rows tracked, with the <see cref="CampStateEntity.Version"/> they were read at: a fight
    /// that goes on to <see cref="UpsertStateAsync"/> must read the state this way, so a fight at the same camp that commits in between
    /// makes its save conflict (and retry) instead of overwriting the other one's state.
    /// </summary>
    public async Task<IReadOnlyList<WorldCamp>> LoadCampsAsync(
        Guid worldId,
        DateTimeOffset now,
        Guid? islandId = null,
        bool? includeWasted = null,
        CancellationToken cancellationToken = default,
        bool trackStates = false,
        IReadOnlyCollection<Guid>? islandIds = null)
    {
        var withWasted = includeWasted ?? await _dbContext.Worlds
            .AsNoTracking()
            .Where(w => w.Id == worldId)
            .Select(w => w.EndbossTriggeredAt != null)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);

        var layout = await WorldCamps.AllAsync(_dbContext, worldId, cancellationToken).ConfigureAwait(false);
        var camps = layout
            .Where(c => (islandId == null || c.IslandId == islandId)
                && (islandIds is null || islandIds.Contains(c.IslandId))
                && (withWasted || !c.IsWasted))
            .ToList();

        if (camps.Count == 0)
        {
            return [];
        }

        var statesQuery = (trackStates ? _dbContext.CampStates : _dbContext.CampStates.AsNoTracking())
            .Where(s => s.WorldId == worldId);
        if (islandId is not null || islandIds is not null)
        {
            // Only the rows of the camps asked for: a superset by column (the join below is exact), never the whole world's.
            var qs = camps.Select(c => c.Camp.Coord.Q).Distinct().ToList();
            var rs = camps.Select(c => c.Camp.Coord.R).Distinct().ToList();
            statesQuery = statesQuery.Where(s => qs.Contains(s.Q) && rs.Contains(s.R));
        }

        var states = await statesQuery.ToListAsync(cancellationToken).ConfigureAwait(false);
        var stateByHex = states.ToDictionary(s => new HexCoord(s.Q, s.R), s => s.ToDomain());

        return
        [
            .. camps.Select(c => new WorldCamp(
                c.Camp, c.IslandId, stateByHex.TryGetValue(c.Camp.Coord, out var state) ? state : CampState.Pristine(c.Camp, now))),
        ];
    }

    /// <summary>The camp standing on <paramref name="coord"/> in <paramref name="worldId"/> with its state, or null when there is none.</summary>
    public async Task<WorldCamp?> FindCampAsync(
        Guid worldId, HexCoord coord, DateTimeOffset now, CancellationToken cancellationToken = default, bool trackStates = false)
    {
        // Only the camp's own island is read (its layout is cached), not every camp of the world.
        if (await WorldCamps.AtAsync(_dbContext, worldId, coord, cancellationToken).ConfigureAwait(false) is not { } layout)
        {
            return null;
        }

        var camps = await LoadCampsAsync(worldId, now, layout.IslandId, cancellationToken: cancellationToken, trackStates: trackStates).ConfigureAwait(false);
        return camps.FirstOrDefault(c => c.Camp.Coord == coord);
    }

    /// <summary>
    /// The world's realms and buildings (<see cref="RealmIndex"/>): inside a realm is a hex some realm holds (the stored claims,
    /// read-only, <paramref name="now"/> = game time of the request), and every standing building counts.
    /// <paramref name="islandIds"/> limits the buildings read to those islands (null: the whole world): enough for the camps
    /// standing on them, since a camp's hex and the buildings the rules look at are on its own island.
    /// </summary>
    public async Task<RealmIndex> LoadRealmAsync(
        Guid worldId, DateTimeOffset now, CancellationToken cancellationToken = default, IReadOnlyCollection<Guid>? islandIds = null)
    {
        // Realms are per island: with an island filter only those islands' claims are resolved.
        var resolved = islandIds is null
            ? await PlayerRealms.ResolveWorldAsync(_dbContext, worldId, now, cancellationToken: cancellationToken).ConfigureAwait(false)
            : await PlayerRealms.ResolveIslandsAsync(_dbContext, worldId, islandIds, now, cancellationToken: cancellationToken).ConfigureAwait(false);
        var holders = resolved.Holders;

        // Every building stands on its hex, one that belongs to no one too (it claims nothing).
        var buildings = _dbContext.PlacedBuildings
            .AsNoTracking()
            .Where(b => b.Island!.WorldId == worldId);
        if (islandIds is not null)
        {
            buildings = buildings.Where(b => islandIds.Contains(b.IslandId));
        }

        var standing = await buildings
            .Select(b => new { b.Q, b.R, b.Type, b.Level })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return new RealmIndex().Add(holders, standing.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level)));
    }

    /// <summary>
    /// The camp that blocks building on <paramref name="coord"/> at <paramref name="now"/> (<see cref="CampIndex.Blocking"/>):
    /// a guarded camp or Fenrir's brood. A cleared camp's hex is buildable. It answers for one hex because the build rule only asks
    /// about the build hex, so it reads that camp's layout (cached), its state row and the realm, never the whole world's camps.
    /// A camp on a wasted island is hidden (and so blocks nothing) until the world's endboss has triggered, as in <see cref="LoadCampsAsync"/>.
    /// </summary>
    public async Task<ICampIndex> LoadBlockingIndexAtAsync(
        Guid worldId, HexCoord coord, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        var layout = await WorldCamps.AtAsync(_dbContext, worldId, coord, cancellationToken).ConfigureAwait(false);
        if (layout is null)
        {
            return CampIndex.Empty;
        }

        if (layout.IsWasted)
        {
            var revealed = await _dbContext.Worlds
                .AsNoTracking()
                .Where(w => w.Id == worldId)
                .Select(w => w.EndbossTriggeredAt != null)
                .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
            if (!revealed)
            {
                return CampIndex.Empty;
            }
        }

        var row = await _dbContext.CampStates
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && s.Q == coord.Q && s.R == coord.R)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        var state = row?.ToDomain() ?? CampState.Pristine(layout.Camp, now);

        var realm = await LoadRealmAsync(worldId, now, cancellationToken, [layout.IslandId]).ConfigureAwait(false);
        return CampIndex.Blocking([(layout.Camp, state)], now, realm.InsideRealm);
    }

    /// <summary>
    /// Stores <paramref name="state"/> as the camp's row (insert or update); the caller saves changes, so the
    /// write commits together with whatever else the fight changed. The row is the one <see cref="LoadCampsAsync"/> tracked with
    /// <c>trackStates</c> (its <see cref="CampStateEntity.Version"/> is what the save is checked against) or, when the camp had none
    /// then, a new one: never re-read here, which would pick up a fight that committed since the state was read.
    /// </summary>
    public async Task UpsertStateAsync(
        Guid worldId, HexCoord coord, CampState state, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(state);

        // The row has no island column; the push outbox needs the island to announce the change to its viewers only.
        var layout = await WorldCamps.AtAsync(_dbContext, worldId, coord, cancellationToken).ConfigureAwait(false)
            ?? throw new InvalidOperationException($"World {worldId} has no camp at ({coord.Q}, {coord.R}).");

        var existing = _dbContext.CampStates.Local.FirstOrDefault(c => c.WorldId == worldId && c.Q == coord.Q && c.R == coord.R);
        if (existing is null)
        {
            var added = CampStateEntity.FromDomain(worldId, coord, state);
            added.IslandId = layout.IslandId;
            _dbContext.CampStates.Add(added);
        }
        else
        {
            existing.ApplyDomain(state);
            existing.IslandId = layout.IslandId;
        }
    }
}
