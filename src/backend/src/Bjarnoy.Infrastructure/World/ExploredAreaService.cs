using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.World;

/// <summary>A hex disc a player currently has explored ground from: a settlement ring, a tower, an army's walked position.</summary>
public readonly record struct ExploredDisc(HexCoord Centre, int Radius);

/// <param name="Settlements">
/// The viewer's own settlements in this world, buildings loaded ("mine" for the callers) — never the guildmates'.
/// </param>
/// <param name="MemberOwnerIds">
/// The owner ids whose vision the viewer shares (<c>docs/design/map-fog-v2.md</c> §1a): the viewer's own first, then those of every
/// other member of the viewer's guild in this world. Just the viewer's own when they are in no guild. Every stored-chunk read of
/// the viewer queries these owners' rows.
/// </param>
/// <param name="VisionSources">
/// The settlement and tower <see cref="FogVisionSource"/>s the mask bakes its
/// two ramps from (armies contribute explored ground only, never a source —
/// §1c keeps their live vision out of the cached mask), of the viewer and of every guildmate.
/// </param>
/// <param name="OwnDiscs">
/// Every disc of ground the viewer's own realm currently explores: each settlement's and tower's explored ring and each in-transit
/// army's walked-over radius. The only discs ever OR-ed into the persisted chunks (<see cref="ExploredAreaService"/>), so ground the
/// viewer sees only through a guildmate never becomes their own history.
/// </param>
/// <param name="GuildmateDiscs">The same kind of discs, of the guildmates' realms. Empty outside a guild; never persisted for the viewer.</param>
/// <param name="LiveArmyDiscs">
/// The ground each in-transit army of the viewer and of their guildmates sees right now: the disc around its current hex (not the trail it walked).
/// Together with the settlement and tower sources' visible rings this is <see cref="SightDiscs"/>.
/// </param>
/// <param name="MergedChunks">
/// When the area was loaded with <c>persist: true</c>: the post-merge state of
/// every chunk the <paramref name="OwnDiscs"/> touch — what the viewer's own rows hold
/// now (or would, had a concurrent first insert not won the race), so a
/// caller reading the store next sees no older data. Empty otherwise. Own rows only, not the guildmates'.
/// </param>
public sealed record ExploredArea(
    Guid WorldId,
    string OwnerId,
    int WorldRadius,
    IReadOnlyList<SettlementEntity> Settlements,
    IReadOnlyList<string> MemberOwnerIds,
    IReadOnlyList<FogVisionSource> VisionSources,
    IReadOnlyList<ExploredDisc> OwnDiscs,
    IReadOnlyList<ExploredDisc> GuildmateDiscs,
    IReadOnlyList<ExploredDisc> LiveArmyDiscs,
    IReadOnlyDictionary<FogChunkCoord, ExploredChunkData> MergedChunks)
{
    /// <summary>
    /// Every disc of ground the viewer currently explores, theirs and their guildmates': consulted directly by
    /// <see cref="ExploredAreaService.ExploredAmongAsync"/>, so nothing ever materialises "the explored set" of a world.
    /// </summary>
    public IReadOnlyList<ExploredDisc> Discs { get; } = GuildmateDiscs.Count == 0 ? OwnDiscs : [.. OwnDiscs, .. GuildmateDiscs];

    /// <summary>
    /// What the owner sees right now (<c>docs/design/map-fog-v2.md</c> §1g): the visible rings of the settlement and tower sources plus
    /// the live disc of every marching army.
    /// </summary>
    public IReadOnlyList<SightDisc> SightDiscs =>
    [
        .. VisionSources.Select(v => new SightDisc(v.Coord, v.VisibleRadius)),
        .. LiveArmyDiscs.Select(d => new SightDisc(d.Centre, d.Radius)),
    ];

    /// <summary>
    /// Whether <paramref name="hex"/> is ground the owner sees now, for the part of the visible area that needs no stored history
    /// (<c>docs/design/map-fog-v2.md</c> §1h): inside one of the current explored discs, or within
    /// <see cref="FogVisionRadii.SourceMistOpaqueMargin"/> (straight-line) of a current settlement or tower explored ring, or within
    /// <see cref="FogVisionRadii.ArmyMistOpaqueMargin"/> of a live army's vision radius, where the fog is not yet fully opaque.
    /// Stored explored ground is not covered here (it needs the stored chunks): <see cref="ExploredAreaService.VisibleAmongAsync"/> adds
    /// the <see cref="FogVisionRadii.ArmyMistOpaqueMargin"/> around it.
    /// </summary>
    public bool IsVisibleNow(HexCoord hex)
    {
        if (InCurrentDiscs(hex))
        {
            return true;
        }

        foreach (var source in VisionSources)
        {
            if (HexCoord.EuclideanDistance(source.Coord, hex)
                <= source.ExploredRadius + FogVisionRadii.SourceMistOpaqueMargin + FogVisionRadii.ReachEpsilon)
            {
                return true;
            }
        }

        foreach (var army in LiveArmyDiscs)
        {
            if (HexCoord.EuclideanDistance(army.Centre, hex)
                <= army.Radius + FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon)
            {
                return true;
            }
        }

        return false;
    }

    public MaskBounds Bounds => FogMaskLayout.WorldBounds(WorldRadius);

    /// <summary>Whether <paramref name="hex"/> lies inside one of the current discs, the guildmates' included (no persisted history consulted).</summary>
    public bool InCurrentDiscs(HexCoord hex)
    {
        foreach (var disc in Discs)
        {
            if (HexCoord.Distance(disc.Centre, hex) <= disc.Radius)
            {
                return true;
            }
        }

        return false;
    }
}

/// <summary>
/// The shared source of truth behind a player's fog of war: which ground in a
/// world they have actually explored, per <c>docs/design/map-fog-v2.md</c>
/// §1e. Every fog-gated read — the fog chunks (<see cref="FogChunkService"/>),
/// <c>GET /settlements/{id}/view</c>, <c>GET /worlds/{worldId}/settlements</c>
/// and the world's rival walls and buildings (a rival's building hex is delivered when it lies in the visible area, §1h:
/// <see cref="ExploredAreaService.VisibleAmongAsync"/>; its towers and Longhouse when any hex of their claim disc does) — shares this
/// one computation of "which hexes has this owner explored"
/// rather than reimplementing it, which would both duplicate the ring/tower/
/// army-vision logic and risk the readings of "explored" drifting apart.
/// </summary>
/// <remarks>
/// <para>
/// Explored ground is the owner's persisted history — sparse 64 x 64-texel
/// chunks (<see cref="PlayerExploredChunkEntity"/>, <see cref="PersistedExploredBitset"/>),
/// one row per touched chunk, a fully explored chunk stored as a flag — OR
/// the discs they explore from right now (settlement and tower rings,
/// in-transit armies at <see cref="FogVisionRadii.ArmyVisionRadius"/>).
/// Nothing here iterates the world or builds a set of it: writes group the
/// current discs' hexes by chunk and touch only those rows, reads fetch only
/// the chunks asked for.
/// </para>
/// </remarks>
public sealed class ExploredAreaService(WorldDbContext dbContext, TimeProvider timeProvider)
{
    private readonly WorldDbContext _dbContext = dbContext;
    private readonly TimeProvider _timeProvider = timeProvider;

    /// <summary>
    /// <see langword="null"/> only when <paramref name="worldId"/> itself
    /// doesn't exist — an owner with no settlements and no explored history
    /// yet gets back an area with no sources, matching "an all-fog mask is
    /// not a rejection".
    /// </summary>
    /// <param name="persist">
    /// Whether the current discs are OR-ed into the stored chunks and saved
    /// back. Only the fog chunk read (the one read that owns "exploring")
    /// passes <see langword="true"/>. The fog-gated settlement reads use the
    /// discs directly without saving: they are polled alongside the fog
    /// chunks, and a second writer racing it to insert a new player's first
    /// chunk row would hit the primary key and 500 the request.
    /// </param>
    public async Task<ExploredArea?> GetAsync(
        Guid worldId, string ownerId, bool persist = false, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(ownerId);

        var world = await _dbContext.Worlds
            .AsNoTracking()
            .FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);

        if (world is null)
        {
            return null;
        }

        var memberOwnerIds = await ResolveMemberOwnerIdsAsync(worldId, ownerId, cancellationToken).ConfigureAwait(false);

        var allSettlements = await _dbContext.Settlements
            .AsNoTracking()
            .Include(s => s.Buildings)
            .Where(s => s.WorldId == worldId && memberOwnerIds.Contains(s.OwnerId))
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        // In-transit armies only — an AtHome army stands in its own
        // settlement's already-explored ring, a Supporting one stands
        // wherever it's supporting, neither needs its own walked-ground
        // contribution.
        var allTravellingArmies = await _dbContext.Armies
            .AsNoTracking()
            .Include(a => a.Stacks)
            .Where(a => !a.AtHome && !a.IsSupporting && a.WorldId == worldId && memberOwnerIds.Contains(a.OwnerId))
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        // Row timestamps below are bookkeeping and stay wall time; army movement times are game time.
        var now = _timeProvider.GetUtcNow();
        var gameNow = world.ToClock().ToGameTime(now);

        // A tower that is cut off from every longhouse of the player's realm on its island sees nothing: only connected towers add
        // vision and explored rings, the way only they claim ground. The connection is the stored claims' (RealmClaims, read-only):
        // a tower connects through hexes its realm holds, so the other players' realms on the island are resolved with them.
        var realms = (await PlayerRealms.ResolveWorldAsync(
            _dbContext, worldId, gameNow, islandIds: [.. allSettlements.Select(s => s.IslandId).Distinct()], cancellationToken: cancellationToken)
            .ConfigureAwait(false)).Realms;

        var sources = new List<FogVisionSource>();
        var ownDiscs = new List<ExploredDisc>();
        var guildmateDiscs = new List<ExploredDisc>();
        var liveArmyDiscs = new List<ExploredDisc>();
        foreach (var member in memberOwnerIds)
        {
            AddVision(
                allSettlements.Where(s => s.OwnerId == member).ToList(),
                allTravellingArmies.Where(a => a.OwnerId == member).ToList(),
                realms,
                gameNow,
                sources,
                member == ownerId ? ownDiscs : guildmateDiscs,
                liveArmyDiscs);
        }

        // Only the viewer's own discs are ever written: what a guildmate shows them stays the guildmate's history.
        var merged = persist
            ? await MergeAndSaveAsync(worldId, ownerId, ownDiscs, now, cancellationToken).ConfigureAwait(false)
            : new Dictionary<FogChunkCoord, ExploredChunkData>();

        var settlements = allSettlements.Where(s => s.OwnerId == ownerId).ToList();
        return new ExploredArea(
            worldId, ownerId, world.Radius, settlements, memberOwnerIds, sources, ownDiscs, guildmateDiscs, liveArmyDiscs, merged);
    }

    /// <summary>
    /// The viewer's own owner id first, then the owner ids of every other member of the viewer's (undisbanded) guild in
    /// <paramref name="worldId"/> (<c>docs/design/map-fog-v2.md</c> §1a). A member's owner ids are those of the settlements and armies
    /// their account holds in this world. Just the viewer's own when they are in no guild, or are anonymous (no account to be a member).
    /// </summary>
    private async Task<IReadOnlyList<string>> ResolveMemberOwnerIdsAsync(
        Guid worldId, string ownerId, CancellationToken cancellationToken)
    {
        var viewerUserId = await _dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && s.OwnerId == ownerId && s.UserId != SystemUserIds.Abandoned)
            .Select(s => (Guid?)s.UserId)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        viewerUserId ??= await _dbContext.Armies
            .AsNoTracking()
            .Where(a => a.WorldId == worldId && a.OwnerId == ownerId && a.UserId != SystemUserIds.Abandoned)
            .Select(a => (Guid?)a.UserId)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (viewerUserId is null)
        {
            return [ownerId];
        }

        var guildId = await _dbContext.GuildMemberships
            .AsNoTracking()
            .Where(m => m.UserId == viewerUserId && m.Guild!.WorldId == worldId && m.Guild.DisbandedAt == null)
            .Select(m => (Guid?)m.GuildId)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (guildId is null)
        {
            return [ownerId];
        }

        var memberUserIds = _dbContext.GuildMemberships
            .Where(m => m.GuildId == guildId)
            .Select(m => m.UserId);
        var fromSettlements = await _dbContext.Settlements
            .AsNoTracking()
            .Where(s => s.WorldId == worldId && memberUserIds.Contains(s.UserId))
            .Select(s => s.OwnerId)
            .Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var fromArmies = await _dbContext.Armies
            .AsNoTracking()
            .Where(a => a.WorldId == worldId && memberUserIds.Contains(a.UserId))
            .Select(a => a.OwnerId)
            .Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return [ownerId, .. fromSettlements.Concat(fromArmies).Where(o => o != ownerId).Distinct().Order(StringComparer.Ordinal)];
    }

    /// <summary>
    /// Adds one owner's vision sources, explored discs and live army discs. The one place a realm's sight is derived, for the viewer
    /// and for each guildmate alike.
    /// </summary>
    private static void AddVision(
        IReadOnlyList<SettlementEntity> settlements,
        IReadOnlyList<ArmyEntity> travellingArmies,
        IReadOnlyDictionary<Guid, ConnectedRealm> realms,
        DateTimeOffset gameNow,
        List<FogVisionSource> sources,
        List<ExploredDisc> discs,
        List<ExploredDisc> liveArmyDiscs)
    {
        var ravensBySettlement = new Dictionary<Guid, int>();
        foreach (var settlement in settlements)
        {
            var domain = settlement.ToDomain();
            var level = domain.LonghouseLevel;
            // Odin's Ravens: extra rings on the claim's own disc and on every tower's.
            var ravens = domain.VisionBonusRings;
            ravensBySettlement[settlement.Id] = ravens;
            var centre = new HexCoord(settlement.CentreQ, settlement.CentreR);
            // A settlement whose Longhouse is destroyed sees nothing around its centre (no source, no explored disc).
            if (FogVisionRadii.ToVisionSource(centre, level, ravens, domain.IsBeachCamp) is { } centreSource)
            {
                sources.Add(centreSource);
                discs.Add(new ExploredDisc(centre, centreSource.ExploredRadius));
            }

            foreach (var tower in settlement.Buildings.Where(b => b.Type == BuildingType.Tower))
            {
                var towerCoord = new HexCoord(tower.Q, tower.R);
                if (!realms[settlement.Id].IsTowerConnected(settlement.Id, towerCoord))
                {
                    continue;
                }

                sources.Add(FogVisionRadii.ToTowerVisionSource(towerCoord, tower.Level, ravens));
                discs.Add(new ExploredDisc(towerCoord, FogVisionRadii.TowerExploredRadius(tower.Level) + ravens));
            }
        }

        // Every hex an army has crossed on its active leg counts, not only the one it stands on: a poll that comes
        // late (server restart, closed browser) must not leave gaps in the trail. Hexes are deduped per radius, so
        // overlapping armies of one realm cost one disc per hex.
        var armyHexes = new HashSet<(HexCoord Hex, int Radius)>();
        foreach (var armyEntity in travellingArmies)
        {
            // The army's origin settlement's Ravens widen its walked-ground reveal too (an army without a home has none).
            var domainArmy = armyEntity.ToDomain();
            var ravens = armyEntity.SettlementId is { } homeId ? ravensBySettlement.GetValueOrDefault(homeId) : 0;
            var armyRadius = FogVisionRadii.ArmyVisionRadius(domainArmy.Stacks, ravens);
            var reached = domainArmy.HexesReachedBy(domainArmy.HomeSpot, gameNow);
            foreach (var hex in reached)
            {
                armyHexes.Add((hex, armyRadius));
            }

            // The last hex reached is where the army stands now: what it sees right now.
            liveArmyDiscs.Add(new ExploredDisc(reached[^1], armyRadius));
        }

        discs.AddRange(armyHexes.Select(h => new ExploredDisc(h.Hex, h.Radius)));
    }

    /// <summary>
    /// The stored chunks of <paramref name="ownerIds"/> (the viewer and their guildmates, <see cref="ExploredArea.MemberOwnerIds"/>)
    /// inside an inclusive chunk rectangle — a range scan on the primary key — OR-ed per chunk. Untouched chunks
    /// have no entry.
    /// </summary>
    public async Task<Dictionary<FogChunkCoord, ExploredChunkData>> LoadRectAsync(
        Guid worldId,
        IReadOnlyList<string> ownerIds,
        FogChunkCoord min,
        FogChunkCoord max,
        CancellationToken cancellationToken = default)
    {
        var rows = await _dbContext.PlayerExploredChunks
            .AsNoTracking()
            .Where(c => c.WorldId == worldId && ownerIds.Contains(c.OwnerId)
                && c.ChunkU >= min.U && c.ChunkU <= max.U
                && c.ChunkV >= min.V && c.ChunkV <= max.V)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return UnionByChunk(rows);
    }

    /// <summary>
    /// Which of <paramref name="candidates"/> the owner has explored — the
    /// fog gate for another realm's settlements and buildings. Answers from
    /// the current discs first, then reads only the stored chunks the rest
    /// fall in; the cost scales with the candidates, never with the world.
    /// </summary>
    public async Task<HashSet<HexCoord>> ExploredAmongAsync(
        ExploredArea area, IEnumerable<HexCoord> candidates, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(area);
        ArgumentNullException.ThrowIfNull(candidates);

        var explored = new HashSet<HexCoord>();
        var remaining = new HashSet<HexCoord>();
        foreach (var hex in candidates)
        {
            if (area.InCurrentDiscs(hex))
            {
                explored.Add(hex);
            }
            else
            {
                remaining.Add(hex);
            }
        }

        explored.UnionWith(await StoredExploredAmongAsync(area, remaining, cancellationToken).ConfigureAwait(false));
        return explored;
    }

    /// <summary>
    /// Which of <paramref name="candidates"/> lie in the owner's visible area (<c>docs/design/map-fog-v2.md</c> §1h): their stored
    /// explored ground plus what they see now, widened to where the fog is not yet fully opaque: <see cref="ExploredArea.IsVisibleNow"/>
    /// for the current sources, and <see cref="FogVisionRadii.ArmyMistOpaqueMargin"/> (straight-line) around every stored explored hex,
    /// where the fog fades out from stored ground the way it does from a marching army. The gate for another realm's buildings. One
    /// stored-chunk read covers every candidate the current sources do not answer.
    /// </summary>
    public async Task<HashSet<HexCoord>> VisibleAmongAsync(
        ExploredArea area, IEnumerable<HexCoord> candidates, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(area);
        ArgumentNullException.ThrowIfNull(candidates);

        var visible = new HashSet<HexCoord>();
        var remaining = new HashSet<HexCoord>();
        foreach (var hex in candidates)
        {
            if (area.IsVisibleNow(hex))
            {
                visible.Add(hex);
            }
            else
            {
                remaining.Add(hex);
            }
        }

        visible.UnionWith(await StoredVisibleAmongAsync(area, remaining, cancellationToken).ConfigureAwait(false));
        return visible;
    }

    /// <summary>
    /// For each group of hexes (in the order given), the first one in the owner's visible area (see <see cref="VisibleAmongAsync"/>),
    /// or <see langword="null"/> when none is. Walks each group only up to its first visible hex, answers from the current sources
    /// first and reads the stored chunks once for everything left, so a whole realm's claim discs cost one query.
    /// </summary>
    public async Task<HexCoord?[]> FirstVisibleAmongAsync(
        ExploredArea area, IReadOnlyList<IReadOnlyList<HexCoord>> orderedGroups, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(area);
        ArgumentNullException.ThrowIfNull(orderedGroups);

        var first = new HexCoord?[orderedGroups.Count];
        var pending = new List<int>();
        for (var i = 0; i < orderedGroups.Count; i++)
        {
            foreach (var hex in orderedGroups[i])
            {
                if (area.IsVisibleNow(hex))
                {
                    first[i] = hex;
                    break;
                }
            }

            if (first[i] is null)
            {
                pending.Add(i);
            }
        }

        if (pending.Count == 0)
        {
            return first;
        }

        // Only a group with no hex visible by current sources reaches here, so none of these hexes is answered by them. One read of the
        // stored chunks any hex's neighbourhood touches; a group none of whose chunks the owner has a row for is skipped without walking its hexes.
        var chunksOf = pending.ToDictionary(i => i, i => orderedGroups[i].SelectMany(NeighbourhoodChunks).ToHashSet());
        var data = await LoadChunkDataAsync(
            area.WorldId, area.MemberOwnerIds, chunksOf.Values.SelectMany(c => c), cancellationToken).ConfigureAwait(false);
        foreach (var i in pending)
        {
            if (!chunksOf[i].Any(data.ContainsKey))
            {
                continue;
            }

            foreach (var hex in orderedGroups[i])
            {
                if (IsNearStored(hex, data))
                {
                    first[i] = hex;
                    break;
                }
            }
        }

        return first;
    }

    /// <summary>
    /// The straight-line offsets (nearest first) within which a stored explored hex makes a hex visible: the mist is not fully opaque
    /// that far from it (<see cref="FogVisionRadii.ArmyMistOpaqueMargin"/>, the same as a marching army's, which is the ramp the mask bakes
    /// around stored ground).
    /// </summary>
    private static readonly IReadOnlyList<HexOffset> StoredVisionOffsets =
        HexOffsets.Within(FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon);

    private static readonly int StoredVisionSteps =
        HexOffsets.ReachSteps(FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon);

    /// <summary>
    /// Every chunk a stored explored hex within the visibility margin of <paramref name="hex"/> can lie in: the texel box around it
    /// (u +- steps, v +- 2 x steps, since an axial offset is the texel delta (dq, 2dr + dq)).
    /// </summary>
    private static IEnumerable<FogChunkCoord> NeighbourhoodChunks(HexCoord hex)
    {
        var texel = FogMaskLayout.ToTexel(hex);
        var min = FogChunkLayout.ChunkOf(new MaskTexel(texel.U - StoredVisionSteps, texel.V - (2 * StoredVisionSteps)));
        var max = FogChunkLayout.ChunkOf(new MaskTexel(texel.U + StoredVisionSteps, texel.V + (2 * StoredVisionSteps)));
        for (var v = min.V; v <= max.V; v++)
        {
            for (var u = min.U; u <= max.U; u++)
            {
                yield return new FogChunkCoord(u, v);
            }
        }
    }

    /// <summary>Whether any hex within the visibility margin of <paramref name="hex"/> (itself included) is explored in <paramref name="data"/>.</summary>
    private static bool IsNearStored(HexCoord hex, IReadOnlyDictionary<FogChunkCoord, ExploredChunkData> data)
    {
        foreach (var (offset, _) in StoredVisionOffsets)
        {
            var target = hex + offset;
            var chunk = FogChunkLayout.ChunkOf(target);
            if (data.TryGetValue(chunk, out var chunkData) && PersistedExploredBitset.Contains(chunk, chunkData, target))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>The candidates within the visibility margin of the owner's stored explored ground; the current sources are the caller's business.</summary>
    private async Task<HashSet<HexCoord>> StoredVisibleAmongAsync(
        ExploredArea area, HashSet<HexCoord> remaining, CancellationToken cancellationToken)
    {
        var visible = new HashSet<HexCoord>();
        if (remaining.Count == 0)
        {
            return visible;
        }

        var data = await LoadChunkDataAsync(
            area.WorldId, area.MemberOwnerIds, remaining.SelectMany(NeighbourhoodChunks), cancellationToken).ConfigureAwait(false);
        if (data.Count == 0)
        {
            return visible;
        }

        foreach (var hex in remaining)
        {
            if (IsNearStored(hex, data))
            {
                visible.Add(hex);
            }
        }

        return visible;
    }

    /// <summary>The candidates that lie in the owner's stored explored chunks; the current sources are the caller's business.</summary>
    private async Task<HashSet<HexCoord>> StoredExploredAmongAsync(
        ExploredArea area, HashSet<HexCoord> remaining, CancellationToken cancellationToken)
    {
        var explored = new HashSet<HexCoord>();
        if (remaining.Count == 0)
        {
            return explored;
        }

        var wanted = PersistedExploredBitset.GroupByChunk(remaining);
        var rows = await LoadChunkDataAsync(area.WorldId, area.MemberOwnerIds, wanted.Keys, cancellationToken)
            .ConfigureAwait(false);

        foreach (var (chunk, hexes) in wanted)
        {
            if (!rows.TryGetValue(chunk, out var data))
            {
                continue;
            }

            foreach (var hex in hexes)
            {
                if (PersistedExploredBitset.Contains(chunk, data, hex))
                {
                    explored.Add(hex);
                }
            }
        }

        return explored;
    }

    /// <summary>
    /// The ids of the world's islands the owner has "seen": an island counts when the owner has explored anything in
    /// at least one fog chunk its land touches (<see cref="IslandEntity.FogChunks"/>) — a chunk-level check, deliberately
    /// imprecise. A chunk counts when one of the current discs reaches into it or when the owner's persisted history has
    /// any explored texel there. <paramref name="alsoSeenIslandId"/> is counted as seen without any exploring (the island
    /// of a pre-founding plot suggestion). The cost scales with the islands' chunk lists and the discs, never the world.
    /// </summary>
    public async Task<HashSet<Guid>> SeenIslandIdsAsync(
        ExploredArea area, Guid? alsoSeenIslandId = null, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(area);

        var islands = await _dbContext.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == area.WorldId)
            .Select(i => new { i.Id, i.FogChunks })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var seen = new HashSet<Guid>();
        if (alsoSeenIslandId is { } pinned)
        {
            seen.Add(pinned);
        }

        var discChunks = FogChunkLayout.ChunksOf(area.Discs.SelectMany(d => d.Centre.WithinRadius(d.Radius))).ToHashSet();
        var remaining = new List<(Guid Id, List<FogChunkCoord> Chunks)>();
        foreach (var island in islands)
        {
            if (seen.Contains(island.Id))
            {
                continue;
            }

            if (island.FogChunks.Any(discChunks.Contains))
            {
                seen.Add(island.Id);
            }
            else if (island.FogChunks.Count > 0)
            {
                remaining.Add((island.Id, island.FogChunks));
            }
        }

        if (remaining.Count == 0)
        {
            return seen;
        }

        var rows = await LoadChunkDataAsync(
            area.WorldId, area.MemberOwnerIds, remaining.SelectMany(r => r.Chunks), cancellationToken)
            .ConfigureAwait(false);
        var exploredChunks = rows
            .Where(r => r.Value.IsFull || (r.Value.Bits is not null && r.Value.Bits.Any(b => b != 0)))
            .Select(r => r.Key)
            .ToHashSet();

        foreach (var (id, chunks) in remaining)
        {
            if (chunks.Any(exploredChunks.Contains))
            {
                seen.Add(id);
            }
        }

        return seen;
    }

    /// <summary>
    /// ORs <paramref name="discs"/> into the owner's stored chunks and saves what grew (see <see cref="StageDiscsAsync"/>).
    /// Returns the post-merge state of every touched chunk.
    /// </summary>
    public Task<Dictionary<FogChunkCoord, ExploredChunkData>> MergeDiscsAsync(
        Guid worldId, string ownerId, IReadOnlyList<ExploredDisc> discs, CancellationToken cancellationToken = default)
        => MergeAndSaveAsync(worldId, ownerId, discs, _timeProvider.GetUtcNow(), cancellationToken);

    /// <summary>
    /// Like <see cref="MergeDiscsAsync"/> but only tracks the grown or new chunk rows on the context — the caller's own
    /// <c>SaveChanges</c> (inside its unit of work) persists them together with its other changes. A concurrent first insert
    /// of the same chunk then surfaces as a unique violation that <see cref="ConcurrentWriteExecutor"/> retries.
    /// </summary>
    public async Task<Dictionary<FogChunkCoord, ExploredChunkData>> StageDiscsAsync(
        Guid worldId, string ownerId, IReadOnlyList<ExploredDisc> discs, CancellationToken cancellationToken = default)
        => (await StageAsync(worldId, ownerId, discs, _timeProvider.GetUtcNow(), cancellationToken).ConfigureAwait(false)).Merged;

    /// <summary>
    /// Stages the ground every given army walked on the legs it finished (<see cref="ArmyEntity.WalkedLegs"/>, filled by
    /// <see cref="ArmyEntity.ApplyDomain"/> and <see cref="ArmyEntity.RecordWalkedToEnd"/>) as explored, at the army vision
    /// radius incl. its origin settlement's Ravens, and clears the lists. Call it right before the save that persists those armies.
    /// </summary>
    public async Task StageWalkedLegsAsync(IEnumerable<ArmyEntity> armies, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(armies);

        var walking = armies.Where(a => a.WalkedLegs.Count > 0).ToList();
        if (walking.Count == 0)
        {
            return;
        }

        var settlementIds = walking.Select(a => a.SettlementId).Distinct().ToList();
        var settlements = await _dbContext.Settlements
            .AsNoTracking()
            .Include(s => s.Buildings)
            .Where(s => settlementIds.Contains(s.Id))
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var byOwner = new Dictionary<(Guid WorldId, string OwnerId), HashSet<(HexCoord Hex, int Radius)>>();
        foreach (var army in walking)
        {
            var settlement = settlements.FirstOrDefault(s => s.Id == army.SettlementId);
            if (settlement is not null)
            {
                var radius = FogVisionRadii.ArmyVisionRadius(
                    army.Stacks.Select(s => new UnitStack(s.UnitType, s.Count)), settlement.ToDomain().VisionBonusRings);
                var key = (settlement.WorldId, settlement.OwnerId);
                if (!byOwner.TryGetValue(key, out var hexes))
                {
                    byOwner[key] = hexes = [];
                }

                foreach (var hex in army.WalkedLegs.SelectMany(l => l.Hexes))
                {
                    hexes.Add((hex, radius));
                }
            }

            army.WalkedLegs.Clear();
        }

        foreach (var ((worldId, ownerId), hexes) in byOwner)
        {
            await StageDiscsAsync(worldId, ownerId, [.. hexes.Select(h => new ExploredDisc(h.Hex, h.Radius))], cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private async Task<Dictionary<FogChunkCoord, ExploredChunkData>> MergeAndSaveAsync(
        Guid worldId,
        string ownerId,
        IReadOnlyList<ExploredDisc> discs,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var (merged, inserting) = await StageAsync(worldId, ownerId, discs, now, cancellationToken).ConfigureAwait(false);

        if (!_dbContext.ChangeTracker.HasChanges())
        {
            return merged;
        }

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException ex) when (inserting && !_dbContext.UnitOfWorkActive
            && (ConcurrentWriteExecutor.IsExploredChunkInsertRace(ex) || !ConcurrentWriteExecutor.IsRetryable(ex)))
        {
            // Two concurrent fog requests for a new player both saw no row
            // for a chunk and both inserted; the primary key let one win.
            // The loser's bits are the same ground (the store only ever
            // grows and both were computed from the same inputs), so
            // dropping this save loses nothing — the next poll merges into
            // the winner's row. `merged` above is what this request reports.
            foreach (var entry in _dbContext.ChangeTracker.Entries<PlayerExploredChunkEntity>().ToList())
            {
                entry.State = EntityState.Detached;
            }
        }

        return merged;
    }

    /// <summary>ORs the discs' hexes into the tracked chunk rows (adding rows where there are none); nothing is saved.</summary>
    private async Task<(Dictionary<FogChunkCoord, ExploredChunkData> Merged, bool Inserting)> StageAsync(
        Guid worldId,
        string ownerId,
        IReadOnlyList<ExploredDisc> discs,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var merged = new Dictionary<FogChunkCoord, ExploredChunkData>();
        if (discs.Count == 0)
        {
            return (merged, false);
        }

        var wanted = GroupDiscsByChunk(discs);
        var rows = await LoadChunkRowsAsync(worldId, ownerId, wanted.Keys, tracked: true, cancellationToken)
            .ConfigureAwait(false);

        var inserting = false;
        foreach (var (chunk, next, grew) in MergeDiscs(
            wanted, c => rows.TryGetValue(c, out var r) ? ToData(r) : ExploredChunkData.None))
        {
            merged[chunk] = next;
            if (!grew)
            {
                continue;
            }

            var hasRow = rows.TryGetValue(chunk, out var row);
            if (!hasRow)
            {
                row = new PlayerExploredChunkEntity
                {
                    WorldId = worldId,
                    OwnerId = ownerId,
                    ChunkU = chunk.U,
                    ChunkV = chunk.V,
                };
                _dbContext.PlayerExploredChunks.Add(row);
                inserting = true;
            }

            row!.Bits = next.Bits;
            row.IsFull = next.IsFull;
            row.UpdatedAt = now;
        }

        return (merged, inserting);
    }

    /// <summary>The hexes of every disc, grouped by the fog chunk each lies in. The one disc-to-chunks step of every merge.</summary>
    public static Dictionary<FogChunkCoord, List<HexCoord>> GroupDiscsByChunk(IEnumerable<ExploredDisc> discs)
        => PersistedExploredBitset.GroupByChunk(discs.SelectMany(d => d.Centre.WithinRadius(d.Radius)).Distinct());

    /// <summary>
    /// ORs each chunk's grouped hexes into <paramref name="existing"/>'s data for it, in memory. The one merge both the
    /// persisting path (<see cref="StageAsync"/>) and read-only views (the fog overview) use.
    /// </summary>
    public static IEnumerable<(FogChunkCoord Chunk, ExploredChunkData Next, bool Grew)> MergeDiscs(
        IReadOnlyDictionary<FogChunkCoord, List<HexCoord>> wanted, Func<FogChunkCoord, ExploredChunkData> existing)
    {
        foreach (var (chunk, hexes) in wanted)
        {
            var next = PersistedExploredBitset.Merge(chunk, existing(chunk), hexes, out var grew);
            yield return (chunk, next, grew);
        }
    }

    /// <summary>The tracked or untracked rows of one owner for the given chunks — the write path's load (a single owner's own rows).</summary>
    private async Task<Dictionary<FogChunkCoord, PlayerExploredChunkEntity>> LoadChunkRowsAsync(
        Guid worldId,
        string ownerId,
        IEnumerable<FogChunkCoord> chunks,
        bool tracked,
        CancellationToken cancellationToken)
    {
        var rows = await QueryChunkRowsAsync(worldId, [ownerId], chunks, tracked, cancellationToken).ConfigureAwait(false);
        return rows.ToDictionary(r => new FogChunkCoord(r.ChunkU, r.ChunkV));
    }

    /// <summary>The stored data of the given chunks across <paramref name="ownerIds"/>, OR-ed per chunk. The read path's load.</summary>
    private async Task<Dictionary<FogChunkCoord, ExploredChunkData>> LoadChunkDataAsync(
        Guid worldId,
        IReadOnlyList<string> ownerIds,
        IEnumerable<FogChunkCoord> chunks,
        CancellationToken cancellationToken)
        => UnionByChunk(await QueryChunkRowsAsync(worldId, ownerIds, chunks, tracked: false, cancellationToken).ConfigureAwait(false));

    private async Task<List<PlayerExploredChunkEntity>> QueryChunkRowsAsync(
        Guid worldId,
        IReadOnlyList<string> ownerIds,
        IEnumerable<FogChunkCoord> chunks,
        bool tracked,
        CancellationToken cancellationToken)
    {
        var wanted = chunks.ToHashSet();
        if (wanted.Count == 0)
        {
            return [];
        }

        // Two IN lists (columns, rows) narrow the primary-key scan; the exact
        // pairs are filtered in memory. Rows only exist where the owners have
        // explored, so the over-fetch of the cross product is bounded by
        // their own history.
        var us = wanted.Select(c => c.U).Distinct().ToList();
        var vs = wanted.Select(c => c.V).Distinct().ToList();

        var query = _dbContext.PlayerExploredChunks
            .Where(c => c.WorldId == worldId && ownerIds.Contains(c.OwnerId)
                && us.Contains(c.ChunkU) && vs.Contains(c.ChunkV));
        if (!tracked)
        {
            query = query.AsNoTracking();
        }

        var rows = await query.ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Where(r => wanted.Contains(new FogChunkCoord(r.ChunkU, r.ChunkV)))];
    }

    /// <summary>One entry per chunk: the rows of every owner for it OR-ed together (<see cref="PersistedExploredBitset.Union"/>).</summary>
    private static Dictionary<FogChunkCoord, ExploredChunkData> UnionByChunk(IEnumerable<PlayerExploredChunkEntity> rows)
    {
        var result = new Dictionary<FogChunkCoord, ExploredChunkData>();
        foreach (var row in rows)
        {
            var coord = new FogChunkCoord(row.ChunkU, row.ChunkV);
            result[coord] = result.TryGetValue(coord, out var existing)
                ? PersistedExploredBitset.Union(existing, ToData(row))
                : ToData(row);
        }

        return result;
    }

    private static ExploredChunkData ToData(PlayerExploredChunkEntity row) => new(row.Bits, row.IsFull);
}
