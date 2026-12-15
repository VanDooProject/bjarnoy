using System.Collections.Concurrent;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Infrastructure.Services.PlotReservations;

public enum PlotSuggestionRejection
{
    None = 0,
    WorldNotFound,
    AlreadyFounded,
    NoPlotAvailable,
}

public sealed record PlotSuggestion(
    Guid IslandId,
    HexCoord Plot,
    IReadOnlyList<HexCoord> Alternatives,
    bool Reserved,
    DateTimeOffset? ReservedUntil);

public sealed record PlotSuggestionResult(
    PlotSuggestionRejection Rejection,
    PlotSuggestion? Suggestion = null,
    Guid? ExistingSettlementId = null)
{
    public bool Accepted => Rejection == PlotSuggestionRejection.None && Suggestion is not null;
}

/// <summary>
/// Backend-owned counterpart to the landing page's old client-side plot
/// finder (deleted from <c>world.ts</c>): decides which hex/island a visitor
/// is offered, pins it per <c>OwnerId</c> across reloads, and holds it with a
/// short exclusive reservation so concurrent signups (a school on one
/// network) can't collide or have their plot pulled out from under them —
/// see <c>docs/plans/landing-plot-reservation.md</c> for the full design.
/// </summary>
/// <remarks>
/// The suggestion algorithm reuses <see cref="Founding.CheckSpacing"/> — the
/// exact same rule <c>SettlementService.FoundAsync</c> enforces — so a
/// suggested plot can only ever be rejected at founding time by a genuine
/// race, not by the two rules disagreeing.
/// </remarks>
public sealed class PlotReservationService(
    WorldDbContext dbContext,
    IPlotReservationStore store,
    TimeProvider timeProvider,
    IOptions<PlotReservationOptions> options)
{
    /// <summary>
    /// How far apart two owners' pinned plots must be so that once either
    /// one founds, the other's plot still clears <c>FoundAsync</c>'s own
    /// spacing rule against the brand-new settlement:
    /// <c>SettlementService.MinimumSpacing (15) + FoundingSafetyMargin (2) = 17</c>,
    /// which is itself &gt; <c>MinimumSpacing</c> (15) &gt; a fresh level-1
    /// settlement's real claim radius + safety margin (2+2=4). See
    /// <c>PlotReservationSpacingTests</c> for the pinned chain.
    /// </summary>
    public static readonly int ReservationSpacing = SettlementService.MinimumSpacing + SettlementService.FoundingSafetyMargin;

    private static readonly ConcurrentDictionary<Guid, SemaphoreSlim> WorldLocks = new();

    /// <summary>What the suggestion needs of a green island: where it is and its foundable start positions.</summary>
    private sealed record FoundingIsland(Guid Id, int Index, int CentreQ, int CentreR, IReadOnlyList<Entities.HexPoint> Foundable);

    /// <summary>
    /// Every green island of a world with its foundable start positions, kept per world (<see cref="PerWorldCache{T}"/>, cleared on
    /// reseed by <see cref="WorldIslandCaches.Invalidate"/>): a world's islands do not change between reseeds, and reading them for
    /// each suggestion pulled every column of every island (tiles, camps, fog chunks) — seconds per call on a full-size world, the
    /// biggest single database cost under the load benchmark (docs/tech/performance.md).
    /// </summary>
    private static readonly PerWorldCache<IReadOnlyList<FoundingIsland>> FoundingIslands =
        WorldIslandCaches.Register(new PerWorldCache<IReadOnlyList<FoundingIsland>>());

    private readonly WorldDbContext _dbContext = dbContext;
    private readonly IPlotReservationStore _store = store;
    private readonly TimeProvider _timeProvider = timeProvider;
    private readonly PlotReservationOptions _options = options.Value;

    private static SemaphoreSlim LockFor(Guid worldId) => WorldLocks.GetOrAdd(worldId, static _ => new SemaphoreSlim(1, 1));

    public async Task<PlotSuggestionResult> GetOrRefreshAsync(
        Guid worldId,
        string ownerId,
        string ipKey,
        string fingerprintKey,
        CancellationToken cancellationToken = default)
    {
        var world = await _dbContext.Worlds
            .FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken)
            .ConfigureAwait(false);
        if (world is null)
        {
            return new PlotSuggestionResult(PlotSuggestionRejection.WorldNotFound);
        }

        var existingSettlementId = await _dbContext.Settlements
            .Where(s => s.WorldId == worldId && s.OwnerId == ownerId)
            .Select(s => (Guid?)s.Id)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);
        if (existingSettlementId is not null)
        {
            _store.Release(worldId, ownerId);
            return new PlotSuggestionResult(PlotSuggestionRejection.AlreadyFounded, ExistingSettlementId: existingSettlementId);
        }

        // Wasted islands carry no start positions anyway (so they'd never
        // actually be picked below), but excluding them here is explicit
        // about why: they're sea to a founding player, endboss-triggered or
        // not — the reveal only ever changes what renders, never what can be
        // founded on.
        var dbOptions = WorldIslandCaches.OptionsOf(_dbContext);
        var islands = await FoundingIslands.GetAsync(
            worldId, () => WorldIslandCaches.LoadAsync(dbOptions, db => LoadFoundingIslandsAsync(db, worldId)), cancellationToken)
            .ConfigureAwait(false);
        if (islands.Count == 0)
        {
            return new PlotSuggestionResult(PlotSuggestionRejection.NoPlotAvailable);
        }

        // The neighbours of an island are read when that island is looked at (the pinned one, or the next of the fresh pick), never the
        // whole world's: IsValid only runs for an island whose neighbours have been loaded.
        var neighboursByIsland = new Dictionary<Guid, List<Founding.NeighbourSnapshot>>();
        async Task LoadNeighboursAsync(Guid islandId)
        {
            if (!neighboursByIsland.ContainsKey(islandId))
            {
                neighboursByIsland[islandId] = await LoadNeighboursOfIslandAsync(worldId, islandId, cancellationToken).ConfigureAwait(false);
            }
        }

        bool IsValid(Guid islandId, HexCoord candidate) =>
            Founding.CheckSpacing(
                candidate,
                neighboursByIsland.GetValueOrDefault(islandId, []),
                SettlementService.MinimumSpacing,
                SettlementService.FoundingSafetyMargin) == Founding.SpacingVerdict.Ok
            && !_store.IsBlockedByOtherOwner(worldId, candidate, ownerId, ReservationSpacing);

        bool IsStartPosition(Guid islandId, HexCoord candidate) =>
            islands.Any(i => i.Id == islandId && i.Foundable.Any(p => p.Q == candidate.Q && p.R == candidate.R));

        (Guid IslandId, HexCoord Plot)? pin = null;

        var reservation = _store.GetReservation(worldId, ownerId);
        if (reservation is not null && IsStartPosition(reservation.IslandId, reservation.Plot))
        {
            await LoadNeighboursAsync(reservation.IslandId).ConfigureAwait(false);
        }

        if (reservation is not null
            && IsStartPosition(reservation.IslandId, reservation.Plot)
            && IsValid(reservation.IslandId, reservation.Plot))
        {
            pin = (reservation.IslandId, reservation.Plot);
        }
        else
        {
            var last = _store.GetLastSuggestion(worldId, ownerId);
            if (last is not null && IsStartPosition(last.IslandId, last.Plot))
            {
                await LoadNeighboursAsync(last.IslandId).ConfigureAwait(false);
            }

            if (last is not null
                && IsStartPosition(last.IslandId, last.Plot)
                && IsValid(last.IslandId, last.Plot))
            {
                pin = (last.IslandId, last.Plot);
            }
        }

        if (pin is null)
        {
            var sem = LockFor(worldId);
            await sem.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                // Re-check after acquiring the lock: another request racing
                // for the same world may have just taken the plot we're
                // about to walk into.
                pin = await ComputeFreshPinAsync(worldId, ownerId, islands, LoadNeighboursAsync, IsValid, cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                sem.Release();
            }
        }

        if (pin is null)
        {
            return new PlotSuggestionResult(PlotSuggestionRejection.NoPlotAvailable);
        }

        var (islandId, plot) = pin.Value;
        await LoadNeighboursAsync(islandId).ConfigureAwait(false);
        var island = islands.First(i => i.Id == islandId);
        // Docs/plans/landing-page-defects.md L3: these alternatives are only
        // ever advisory (the client's `nearbyStartCoords` highlights) and the
        // pre-founding preview crops to a small radius around the pinned
        // `plot` (WorldModel.previewCropTiles / HexMapRenderer's
        // PREVIEW_ISLAND_RADIUS), with the camera locked so a visitor can't
        // pan to find the rest. Ordering by the generator's score (the
        // StartPositions' own order) routinely picked alternatives scattered
        // across the whole island — highlighted hexes the locked preview
        // never draws. Order by hex distance from `plot` instead, so the
        // `.Take` below keeps the ones actually inside that crop.
        var alternatives = island.Foundable
            .Select(p => new HexCoord(p.Q, p.R))
            .Where(c => c != plot && IsValid(islandId, c))
            .OrderBy(c => c.DistanceTo(plot))
            .Take(_options.AlternativeCount)
            .ToList();

        var now = _timeProvider.GetUtcNow();
        _store.RememberSuggestion(new LastSuggestion(worldId, ownerId, islandId, plot, now + _options.LastSuggestionTtl));

        var settlementCount = await _dbContext.Settlements
            .CountAsync(s => s.WorldId == worldId, cancellationToken)
            .ConfigureAwait(false);
        var joinable = world.DetermineJoinability(settlementCount, now).Joinable;

        bool reserved = false;
        DateTimeOffset? reservedUntil = null;
        if (joinable
            && _store.CountLiveOwnersByIp(worldId, ipKey, ownerId) < _options.MaxReservationsPerIp
            && _store.CountLiveOwnersByFingerprint(worldId, fingerprintKey, ownerId) < _options.MaxReservationsPerFingerprint)
        {
            reservedUntil = now + _options.ReservationTtl;
            _store.UpsertReservation(new PlotReservation(worldId, ownerId, islandId, plot, ipKey, fingerprintKey, reservedUntil.Value));
            reserved = true;
        }

        return new PlotSuggestionResult(
            PlotSuggestionRejection.None,
            new PlotSuggestion(islandId, plot, alternatives, reserved, reservedUntil));
    }

    /// <summary>
    /// The island of the plot currently pinned to <paramref name="ownerId"/> — their live reservation, else the last
    /// plot offered — or null when there is none. Purely a read: it takes no reservation and refreshes nothing.
    /// </summary>
    public Guid? PinnedIslandId(Guid worldId, string ownerId) =>
        _store.GetReservation(worldId, ownerId)?.IslandId ?? _store.GetLastSuggestion(worldId, ownerId)?.IslandId;

    public void Release(Guid worldId, string ownerId) => _store.Release(worldId, ownerId);

    /// <summary>
    /// Islands ordered least-populated first (settlements plus other owners'
    /// live reservations), then by ring distance from the origin, then by
    /// index — spreads new players across islands ("one player per island as
    /// long as possible") while keeping the existing ring-outward-from-origin
    /// order as the tiebreak rather than replacing it.
    /// </summary>
    private async Task<(Guid IslandId, HexCoord Plot)?> ComputeFreshPinAsync(
        Guid worldId,
        string ownerId,
        IReadOnlyList<FoundingIsland> islands,
        Func<Guid, Task> loadNeighbours,
        Func<Guid, HexCoord, bool> isValid,
        CancellationToken cancellationToken)
    {
        var origin = new HexCoord(0, 0);
        // One grouped count instead of every settlement of the world.
        var settlementsByIsland = await _dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId)
            .GroupBy(s => s.IslandId)
            .Select(g => new { IslandId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(g => g.IslandId, g => g.Count, cancellationToken)
            .ConfigureAwait(false);
        var ordered = islands
            .Select(island => new
            {
                Island = island,
                Population = settlementsByIsland.GetValueOrDefault(island.Id)
                    + _store.LiveReservations(worldId, island.Id).Count(r => r.OwnerId != ownerId),
                Distance = origin.DistanceTo(new HexCoord(island.CentreQ, island.CentreR)),
            })
            .OrderBy(x => x.Population)
            .ThenBy(x => x.Distance)
            .ThenBy(x => x.Island.Index);

        foreach (var entry in ordered)
        {
            // An island with no settlement has no neighbours to read.
            if (settlementsByIsland.ContainsKey(entry.Island.Id))
            {
                await loadNeighbours(entry.Island.Id).ConfigureAwait(false);
            }

            foreach (var position in entry.Island.Foundable)
            {
                var candidate = new HexCoord(position.Q, position.R);
                if (isValid(entry.Island.Id, candidate))
                {
                    return (entry.Island.Id, candidate);
                }
            }
        }

        return null;
    }

    private static async Task<IReadOnlyList<FoundingIsland>> LoadFoundingIslandsAsync(WorldDbContext db, Guid worldId)
    {
        var rows = await db.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId && !i.IsWasted)
            .Select(i => new { i.Id, i.Index, i.CentreQ, i.CentreR, i.StartPositions, i.RiverTiles })
            .ToListAsync(CancellationToken.None)
            .ConfigureAwait(false);

        return
        [
            .. rows.Select(i => new FoundingIsland(
                i.Id, i.Index, i.CentreQ, i.CentreR, Entities.IslandEntity.WithoutRiverHexes(i.StartPositions, i.RiverTiles))),
        ];
    }

    /// <summary>The settlements of one island as spacing neighbours: their buildings and the claim discs of their realms (the island's claims only).</summary>
    private async Task<List<Founding.NeighbourSnapshot>> LoadNeighboursOfIslandAsync(
        Guid worldId, Guid islandId, CancellationToken cancellationToken)
    {
        var rows = await _dbContext.Settlements
            .Where(s => s.WorldId == worldId && s.IslandId == islandId)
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
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var settlementRows = rows
            .Select(r => new PlayerRealms.Row(
                r.Id, r.UserId, r.OwnerId, r.IslandId, new HexCoord(r.CentreQ, r.CentreR),
                [.. r.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))]))
            .ToList();
        var realms = (await PlayerRealms.ResolveStoredAsync(
            _dbContext, worldId, settlementRows,
            await PlayerRealms.GameNowAsync(_dbContext, worldId, _timeProvider.GetUtcNow(), cancellationToken).ConfigureAwait(false),
            giants: null, cancellationToken).ConfigureAwait(false)).Realms;

        return [.. settlementRows.Select(r => new Founding.NeighbourSnapshot(r.Centre, r.Buildings, realms[r.Id].DiscsOf(r.Id)))];
    }
}
