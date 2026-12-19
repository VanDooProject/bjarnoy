using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// What becomes due to an army without anybody asking (<c>docs/plans/push-channel-phase2.md</c>, 1b): the instant of
/// <see cref="ArmyDue.NextAt"/> for every army of the world that is out in the field, and the departure of every gathering. An item is
/// settled through <see cref="ArmyService.SettleDueAsync"/> / <see cref="ArmyService.SettleDueGatheringsAsync"/>, which are the
/// request paths' own settle (<c>SettleAndFoldAsync</c> and the save that publishes), so a scheduler pass and a player's read cannot
/// disagree; the events come from that code's own publishing. Each army is its own unit of work (<see cref="ConcurrentWriteExecutor"/>).
/// </summary>
public sealed class ArmyDueSource(
    WorldDbContext dbContext,
    ArmyService armies,
    CampService camps,
    ArmyDueCache cache,
    ConcurrentWriteExecutor executor,
    SightScanner sight,
    TimeProvider timeProvider) : IDueSource
{
    /// <summary>The kind of the gathering items (the army items carry the kinds of <see cref="ArmyDueKinds"/>).</summary>
    public const string GatherKind = ArmyDueKinds.Gather;

    /// <summary>
    /// Whether an event of this kind can move an army's due time: the armies' own events, a resync, the camps (an ambush depends on
    /// them) and the world's settlements (a wall that goes up stands in the way of every player's army).
    /// </summary>
    public static bool Nudges(PushKind kind) => kind is PushKind.Armies or PushKind.Resync or PushKind.Camps or PushKind.WorldSettlements;

    /// <summary>The broadcasts that make the army scheduler rescan the whole world: what they announce is no single realm's.</summary>
    public static bool NudgesWholeWorld(PushKind kind) => kind is PushKind.Resync or PushKind.Camps or PushKind.WorldSettlements;

    public async Task<IReadOnlyList<DueItem>> ScanAsync(Guid worldId, string? ownerId, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        var world = await dbContext.Worlds.AsNoTracking().FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);
        if (world is null)
        {
            return [];
        }

        var items = new List<DueItem>();
        await ScanGatheringsAsync(worldId, ownerId, items, cancellationToken).ConfigureAwait(false);

        // Every army in the field of the world, whoever asked: a field battle needs the other side, and the sight index every group's. Not tracked, one query.
        var entities = await dbContext.Armies
            .AsNoTracking()
            .Include(a => a.Stacks)
            .AsSplitQuery()
            .Where(a => a.WorldId == world.Id && !a.AtHome && !a.IsSupporting)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        foreach (var entity in entities)
        {
            entity.World = world;
        }

        await ScanArmiesAsync(world, ownerId, entities, items, cancellationToken).ConfigureAwait(false);
        items.AddRange(await sight.ScanAsync(world, ownerId, entities, gameNow, cancellationToken).ConfigureAwait(false));
        return items;
    }

    public async Task<DueOutcome> ProcessAsync(Guid worldId, DueItem item, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(item);

        try
        {
            if (SightScanner.Handles(item.Kind))
            {
                return sight.Process(worldId, item, gameNow);
            }

            if (item.Kind == GatherKind)
            {
                var resolved = await executor.ExecuteAsync(
                    ct => armies.SettleDueGatheringsAsync(worldId, gameNow, ct), cancellationToken).ConfigureAwait(false);
                return new DueOutcome(resolved);
            }

            var armyId = item.RefId!.Value;

            // The state the settle runs against: when it changes nothing, the scan must not come back with the same instant.
            var version = await dbContext.Armies.AsNoTracking().Where(a => a.Id == armyId).Select(a => (Guid?)a.Version)
                .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
            dbContext.ClearTracking();
            var changed = await executor.ExecuteAsync(
                ct => armies.SettleDueAsync(worldId, [armyId], gameNow, ct), cancellationToken).ConfigureAwait(false);
            if (changed == 0 && version is { } unchangedVersion)
            {
                cache.MarkUnchanged(worldId, armyId, unchangedVersion, gameNow);
            }

            return new DueOutcome(changed > 0);
        }
        finally
        {
            dbContext.ClearTracking();
        }
    }

    private async Task ScanGatheringsAsync(Guid worldId, string? ownerId, List<DueItem> items, CancellationToken cancellationToken)
    {
        var gatherings = await dbContext.Gatherings
            .AsNoTracking()
            .Where(g => g.Settlement!.WorldId == worldId && (ownerId == null || g.Settlement.OwnerId == ownerId))
            .Select(g => new { g.Id, g.DepartAt, g.SettlementId, g.Settlement!.OwnerId })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        items.AddRange(gatherings.Select(g => new DueItem(GatherKind, g.Id.ToString(), g.DepartAt, g.OwnerId, g.SettlementId)));
    }

    private async Task ScanArmiesAsync(WorldEntity world, string? ownerId, List<ArmyEntity> entities, List<DueItem> items, CancellationToken cancellationToken)
    {
        var targets = entities.Where(a => ownerId == null || a.OwnerId == ownerId).OrderBy(a => a.Id).ToList();
        if (targets.Count == 0)
        {
            if (ownerId is null)
            {
                cache.Prune(world.Id, new HashSet<Guid>());
            }

            return;
        }

        var now = world.ToClock().ToGameTime(timeProvider.GetUtcNow());
        var domains = entities.ToDictionary(a => a.Id, a => a.ToDomain());
        var byId = entities.ToDictionary(a => a.Id);
        var routes = entities.ToDictionary(a => a.Id, a => RouteBox.Of(domains[a.Id]));

        var relationOf = await GuildRelations.LoadForAsync(dbContext, world.Id, entities.Select(a => a.UserId), cancellationToken).ConfigureAwait(false);
        // An owner scan asks only about its own armies, so only the camps near their routes and the settlements at their
        // destinations are read; the whole-world scan (no owner) reads them all.
        var activeCamps = await LoadAmbushingCampsAsync(
            world.Id, now, ownerId is null ? null : targets.Select(a => MovementOf(domains[a.Id])).ToList(), cancellationToken).ConfigureAwait(false);
        var movingFleets = targets.Where(a => domains[a.Id] is { IsFleet: true, Mission: ArmyMission.Move }).ToList();
        var docks = movingFleets.Count > 0
            ? await LoadDockSitesAsync(
                world.Id, ownerId is null ? null : movingFleets.Select(a => MovementOf(domains[a.Id]).Path[^1]).ToHashSet(), cancellationToken).ConfigureAwait(false)
            : null;
        var risen = await armies.RisenLandAsync(world, cancellationToken).ConfigureAwait(false);

        // A land army that moves onto a garrison spot of its owner folds in there on arrival: only the settlements with a spot on a destination hex are read, once.
        var ownerSpots = new Dictionary<string, List<GarrisonRelocation.Candidate>>();
        Func<HexCoord, bool>? OwnSpotCheck(ArmyEntity entity, Army army)
        {
            if (army.IsFleet || army.Mission != ArmyMission.Move)
            {
                return null;
            }

            return hex => ownerSpots.TryGetValue(entity.OwnerId, out var spots)
                && spots.Any(c => c.Spot.Coord == hex && GarrisonRelocation.Fits(c.Spot, army.Stacks));
        }

        // Only an outbound, standing land move can fold in: its destination hexes narrow the settlements read to the ones with a spot there.
        var folding = targets
            .Where(a => domains[a.Id] is
            {
                IsFleet: false, Mission: ArmyMission.Move, GatheringId: null, Location: ArmyLocation.InTransit { Movement: { IsReturning: false, IsStranded: false } },
            })
            .ToList();
        if (folding.Count > 0)
        {
            var relocation = new GarrisonRelocation(dbContext);
            var hits = await relocation.SettlementsWithSpotNearAsync(
                world.Id, folding.Select(a => a.OwnerId).ToList(), folding.Select(a => MovementOf(domains[a.Id]).Path[^1]).ToHashSet(), cancellationToken).ConfigureAwait(false);
            if (hits.Count > 0)
            {
                var spotSampler = await WorldTerrain.SamplerAsync(dbContext, world, cancellationToken).ConfigureAwait(false);
                var spots = await relocation.SpotsOfAsync(hits.Select(h => h.SettlementId).ToList(), spotSampler.TerrainAt, cancellationToken).ConfigureAwait(false);
                var ownerOf = hits.ToDictionary(h => h.SettlementId, h => h.OwnerId);
                foreach (var spot in spots)
                {
                    var spotOwner = ownerOf[spot.SettlementId];
                    if (!ownerSpots.TryGetValue(spotOwner, out var list))
                    {
                        ownerSpots[spotOwner] = list = [];
                    }

                    list.Add(spot);
                }
            }
        }

        foreach (var entity in targets)
        {
            var army = domains[entity.Id];
            var route = routes[entity.Id];

            var hostile = entities
                .Where(o => o.Id != entity.Id && o.UserId != entity.UserId && GuildRelations.AreHostile(relationOf, entity.UserId, o.UserId))
                .Where(o => route.Overlaps(routes[o.Id]))
                .ToList();
            var siblings = army.Mission == ArmyMission.Move
                ? entities.Where(o => o.Id != entity.Id && o.UserId == entity.UserId && o.OwnerId == entity.OwnerId && o.Mission == (int)ArmyMission.Move).Select(o => domains[o.Id]).ToList()
                : [];
            var near = activeCamps.Camps.Where(c => c.Camp.IsWater == army.IsFleet && CampAmbushService.IsNearRoute(c.Camp, MovementOf(army))).ToList();

            var inputs = new ArmyDueInputs
            {
                SpeedFactor = world.SpeedFactor,
                IsDock = docks is null ? null : hex => FleetDocking.Resolve(
                    docks, entity.SettlementId, hex, entity.OwnerId, s => GuildRelations.AreHostile(relationOf, entity.UserId, s.UserId)).Outcome != FleetDockOutcome.None,
                IsOwnSpot = OwnSpotCheck(entity, army),
                Siblings = siblings,
                Hostile = hostile.Select(o => domains[o.Id]),
                FieldBattleWith = other => FieldBattleOf(world.Id, entity, domains[entity.Id], byId[other.Id], other),
                Camps = near.Select(c => (c.Camp, c.State)),
                InsideRealm = activeCamps.InsideRealm,
                WallEncounterAt = await armies.WallEncounterAtAsync(entity, now, cancellationToken).ConfigureAwait(false),
                Risen = risen,
                NotBefore = cache.UnchangedAt(world.Id, entity.Id, entity.Version),
            };

            if (ArmyDue.NextAt(army, inputs) is { } due)
            {
                items.Add(new DueItem(due.Kind, entity.Id.ToString(), due.At, entity.OwnerId, entity.Id));
            }
        }

        if (ownerId is null)
        {
            cache.Prune(world.Id, entities.Select(a => a.Id).ToHashSet());
        }
    }

    /// <summary>
    /// The meeting of two armies: from the cache when both are as they were when it was computed (<see cref="ArmyEntity.Version"/>), else
    /// asked again (<see cref="ArmyDue.FieldBattleAt"/>) and stored. The route and time prefilter already left out the pairs that cannot meet.
    /// </summary>
    private DateTimeOffset? FieldBattleOf(Guid worldId, ArmyEntity entity, Army army, ArmyEntity otherEntity, Army other)
    {
        var first = (entity.Id, entity.Version);
        var second = (otherEntity.Id, otherEntity.Version);
        if (cache.TryGet(worldId, first, second, out var stored))
        {
            return stored;
        }

        var at = ArmyDue.FieldBattleAt(army, other);
        cache.Set(worldId, first, second, at);
        return at;
    }

    private static Bjarnoy.Domain.Movement.Movement MovementOf(Army army) => ((ArmyLocation.InTransit)army.Location).Movement;

    /// <summary>
    /// The strong camps that are not under a building (a camp a building stands on attacks nobody), with the realm they are tested against.
    /// <paramref name="routes"/> (an owner scan) limits them to the islands of the camps near one of those routes; null reads every island's.
    /// </summary>
    private async Task<(IReadOnlyList<WorldCamp> Camps, Func<HexCoord, bool> InsideRealm)> LoadAmbushingCampsAsync(
        Guid worldId, DateTimeOffset now, IReadOnlyCollection<Bjarnoy.Domain.Movement.Movement>? routes, CancellationToken cancellationToken)
    {
        List<Guid>? islands = null;
        if (routes is not null)
        {
            islands = (await WorldCamps.AllAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false))
                .Where(c => c.Camp.Strong && routes.Any(m => CampAmbushService.IsNearRoute(c.Camp, m)))
                .Select(c => c.IslandId).Distinct().ToList();
            if (islands.Count == 0)
            {
                return ([], _ => false);
            }
        }

        var strong = (await camps.LoadCampsAsync(worldId, now, cancellationToken: cancellationToken, islandIds: islands).ConfigureAwait(false))
            .Where(c => c.Camp.Strong).ToList();
        if (strong.Count == 0)
        {
            return ([], _ => false);
        }

        var realm = await camps.LoadRealmAsync(worldId, now, cancellationToken, islands).ConfigureAwait(false);
        return ([.. strong.Where(c => !realm.HasBuilding(c.Camp.Coord))], realm.InsideRealm);
    }

    /// <summary>
    /// The settlements as a fleet that reaches one of their hexes sees them (<see cref="FleetDocking"/>). <paramref name="arrivals"/>
    /// (an owner scan) names the hexes the fleets arrive at: only the settlements with their centre or a working dock there are read
    /// (a settlement's <c>HasWorkingDock</c> still counts every dock it has); null reads every settlement.
    /// </summary>
    private async Task<List<FleetDockSite>> LoadDockSitesAsync(Guid worldId, IReadOnlySet<HexCoord>? arrivals, CancellationToken cancellationToken)
    {
        var settlementQuery = dbContext.Settlements.AsNoTracking().Where(s => s.WorldId == worldId);
        var dockQuery = dbContext.PlacedBuildings
            .AsNoTracking()
            .Where(b => BuildingTypeExtensions.DockTypes.Contains(b.Type) && b.OutsideRealmSince == null && b.Settlement!.WorldId == worldId);
        if (arrivals is not null)
        {
            // Columns only (a superset of the exact hexes); the exact test is Find's own, on the loaded hexes.
            var qs = arrivals.Select(h => h.Q).Distinct().ToList();
            var rs = arrivals.Select(h => h.R).Distinct().ToList();
            var dockSettlements = dbContext.PlacedBuildings
                .AsNoTracking()
                .Where(b => BuildingTypeExtensions.DockTypes.Contains(b.Type) && b.OutsideRealmSince == null && qs.Contains(b.Q) && rs.Contains(b.R)
                    && b.Settlement!.WorldId == worldId)
                .Select(b => b.SettlementId);
            settlementQuery = settlementQuery.Where(s => (qs.Contains(s.CentreQ) && rs.Contains(s.CentreR)) || dockSettlements.Contains(s.Id));
        }

        var settlements = await settlementQuery
            .Select(s => new { s.Id, s.OwnerId, s.UserId, s.CentreQ, s.CentreR })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = settlements.Select(s => s.Id).ToList();
        var docks = (await dockQuery
            .Where(b => arrivals == null || ids.Contains(b.SettlementId!.Value))
            .Select(b => new { b.SettlementId, b.Q, b.R })
            .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToLookup(d => d.SettlementId, d => new HexCoord(d.Q, d.R));
        return [.. settlements.Select(s =>
        {
            var hexes = docks[s.Id].ToList();
            return new FleetDockSite(s.Id, s.OwnerId, s.UserId, new HexCoord(s.CentreQ, s.CentreR), hexes.Count > 0, hexes);
        })];
    }

    /// <summary>
    /// Where and when an army can be: the box of every hex of its route (an axial hex is on a route only when its q and r are inside the box)
    /// and the span of time it is out (<see cref="Bjarnoy.Domain.Movement.Movement.DepartedAt"/> to the end of its way home, unbounded while
    /// it stands stranded, has no home to turn back to or waits in a gathering: the last hex of its path is then occupied for good,
    /// as <see cref="Bjarnoy.Domain.Movement.MovementOccupancy.Compute"/> says). Two armies whose boxes or spans do not overlap cannot meet, so the pair is never asked.
    /// </summary>
    internal readonly record struct RouteBox(int MinQ, int MaxQ, int MinR, int MaxR, DateTimeOffset From, DateTimeOffset Until)
    {
        public static RouteBox Of(Army army)
        {
            var movement = MovementOf(army);
            var hexes = movement.Path.Concat(movement.ReturnPath).ToList();
            var until = movement.IsStranded || !army.HasHome || army.GatheringId is not null
                ? DateTimeOffset.MaxValue
                : movement.IsReturning || movement.ReturnCumulativeHours.Count == 0
                    ? movement.ArrivesAt
                    : movement.ReturnArrivesAt > movement.ArrivesAt ? movement.ReturnArrivesAt : movement.ArrivesAt;
            return new RouteBox(hexes.Min(h => h.Q), hexes.Max(h => h.Q), hexes.Min(h => h.R), hexes.Max(h => h.R), movement.DepartedAt, until);
        }

        public bool Overlaps(RouteBox other) =>
            MinQ <= other.MaxQ && other.MinQ <= MaxQ && MinR <= other.MaxR && other.MinR <= MaxR
            && From <= other.Until && other.From <= Until;
    }
}
