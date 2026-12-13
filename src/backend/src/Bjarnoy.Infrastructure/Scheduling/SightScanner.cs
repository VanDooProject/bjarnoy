using System.Globalization;
using System.Text;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// The sight half of the army scheduler (<c>docs/plans/push-channel-phase3.md</c>): keeps the <see cref="SightIndex"/> up to date from
/// the scans of <see cref="ArmyDueSource"/>, finds the next <c>sight</c> and <c>explore</c> instant of every army, hands out the
/// <c>seen</c> and <c>vision</c> items a scan found, and processes the four kinds. The items settle nothing: they only publish, straight
/// through the bus (<see cref="PushEvent.Nudge"/> false) and without a unit of work, since there is nothing to write.
/// </summary>
public sealed class SightScanner(WorldDbContext dbContext, SightIndex index, IEventBus bus)
{
    private static readonly TimeSpan Tick = TimeSpan.FromTicks(1);

    private static readonly PushKind[] VisionKinds = [PushKind.ForeignArmies, PushKind.Fog, PushKind.Camps, PushKind.WorldSettlements];

    /// <summary>The kinds of item this class processes.</summary>
    public static bool Handles(string kind) =>
        kind is ArmyDueKinds.Sight or ArmyDueKinds.Seen or ArmyDueKinds.Explore or ArmyDueKinds.Vision;

    // ------------------------------------------------------------------------------------------------------------ scan

    /// <summary>
    /// Brings the index up to date with the world and returns the sight items: everything for a full scan (<paramref name="ownerId"/> null),
    /// for an owner scan the owner's group, its armies and the armies of others its sight touches.
    /// </summary>
    /// <param name="inField">Every army of the world that is out in the field (<c>!AtHome &amp;&amp; !IsSupporting</c>), stacks loaded.</param>
    public async Task<IReadOnlyList<DueItem>> ScanAsync(
        WorldEntity world, string? ownerId, IReadOnlyList<ArmyEntity> inField, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(world);
        ArgumentNullException.ThrowIfNull(inField);

        var sight = index.Find(world.Id);
        var full = ownerId is null || sight is null;
        string[] members = [];
        if (!full)
        {
            lock (sight!.Gate)
            {
                if (sight.GroupOfOwner.TryGetValue(ownerId!, out var key))
                {
                    members = [.. sight.Groups[key].Members];
                }
            }

            if (members.Length == 0)
            {
                // An owner the index has never seen: a realm founded since the last full scan, or nothing at all.
                if (!inField.Any(a => a.OwnerId == ownerId)
                    && !await dbContext.Settlements.AsNoTracking().AnyAsync(s => s.WorldId == world.Id && s.OwnerId == ownerId, cancellationToken).ConfigureAwait(false))
                {
                    return [];
                }

                full = true;
            }
        }

        var load = await LoadAsync(world, full ? null : members, inField, gameNow, cancellationToken).ConfigureAwait(false);
        sight ??= index.GetOrAdd(world.Id);
        var hadIndex = !full || sight.Groups.Count > 0;
        return Apply(world.Id, sight, load, full, ownerId, hadIndex, inField, gameNow);
    }

    /// <summary>What a scan reads from the database: the settlements of the groups it recomputes, and for a full scan the world's static data.</summary>
    private sealed record Loaded(
        IReadOnlyList<SettlementEntity> Settlements,
        IReadOnlyDictionary<Guid, Guid> GuildOf,
        IReadOnlyList<IslandEntry>? Islands,
        IReadOnlyList<ZoneEntry>? Zones,
        IReadOnlyList<(string OwnerId, FogChunkCoord Chunk)> Explored,
        IReadOnlyDictionary<Guid, ConnectedRealm> Realms);

    private async Task<Loaded> LoadAsync(
        WorldEntity world, string[]? members, IReadOnlyList<ArmyEntity> inField, DateTimeOffset gameNow, CancellationToken cancellationToken)
    {
        var settlements = await dbContext.Settlements
            .AsNoTracking()
            .Include(s => s.Buildings)
            .Where(s => s.WorldId == world.Id && (members == null || members.Contains(s.OwnerId)))
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var explored = (await dbContext.PlayerExploredChunks
            .AsNoTracking()
            .Where(c => c.WorldId == world.Id && (members == null || members.Contains(c.OwnerId)))
            .Select(c => new { c.OwnerId, c.ChunkU, c.ChunkV })
            .ToListAsync(cancellationToken).ConfigureAwait(false))
            .Select(c => (c.OwnerId, new FogChunkCoord(c.ChunkU, c.ChunkV))).ToList();

        // Tower connectivity is the stored claims' (read-only): a tower connects through hexes its realm holds, so the whole world's realms are resolved.
        var realms = (await PlayerRealms.ResolveWorldAsync(dbContext, world.Id, gameNow, cancellationToken: cancellationToken).ConfigureAwait(false)).Realms;

        if (members is not null)
        {
            return new Loaded(settlements, new Dictionary<Guid, Guid>(), null, null, explored, realms);
        }

        var guildOf = (await dbContext.GuildMemberships
            .AsNoTracking()
            .Where(m => m.Guild!.WorldId == world.Id && m.Guild.DisbandedAt == null)
            .Select(m => new { m.UserId, m.GuildId })
            .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToDictionary(m => m.UserId, m => m.GuildId);

        var islands = (await dbContext.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == world.Id)
            .Select(i => new { i.Id, i.FogChunks })
            .ToListAsync(cancellationToken).ConfigureAwait(false))
            .Select(i => new IslandEntry(i.Id, i.FogChunks)).ToList();

        var zones = new List<ZoneEntry>();
        foreach (var settlement in settlements)
        {
            zones.AddRange(RivalClaims.ClaimDiscs(settlement, realms[settlement.Id]).Select(c => new ZoneEntry(settlement.OwnerId, new SightZone(c.Disc.Centre, c.Disc.Radius))));
        }

        var ownerless = await dbContext.PlacedBuildings
            .AsNoTracking()
            .Where(b => b.SettlementId == null && b.Island!.WorldId == world.Id)
            .Select(b => new { b.Q, b.R })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        zones.AddRange(ownerless.Select(b => new ZoneEntry(null, new SightZone(new HexCoord(b.Q, b.R), 0))));

        return new Loaded(settlements, guildOf, islands, zones, explored, realms);
    }

    private static List<DueItem> Apply(
        Guid worldId,
        WorldSight sight,
        Loaded load,
        bool full,
        string? ownerId,
        bool hadIndex,
        IReadOnlyList<ArmyEntity> inField,
        DateTimeOffset gameNow)
    {
        lock (sight.Gate)
        {
            var oldGroups = new Dictionary<string, GroupSight>(sight.Groups, StringComparer.Ordinal);
            var oldGroupOfOwner = new Dictionary<string, string>(sight.GroupOfOwner, StringComparer.Ordinal);

            if (full)
            {
                sight.Islands = [.. load.Islands!];
                sight.Zones = [.. load.Zones!];
            }

            // The groups to recompute, and the armies in them.
            IReadOnlyCollection<SightGroup> groups;
            if (full)
            {
                var owners = load.Settlements.Select(s => (s.OwnerId, s.UserId)).Concat(inField.Select(a => (a.OwnerId, a.UserId)));
                groups = [.. SightGroups.Resolve(owners, load.GuildOf, SystemUserIds.Abandoned).Values.DistinctBy(g => g.Key)];
            }
            else
            {
                groups = [oldGroups[sight.GroupOfOwner[ownerId!]].Group];
            }

            var targetKeys = groups.Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
            var scopeOwners = groups.SelectMany(g => g.Members).ToHashSet(StringComparer.Ordinal);

            var newGroups = new List<GroupSight>();
            var newArmies = new List<ArmyEntry>();
            foreach (var group in groups)
            {
                var vision = new List<RealmVision>();
                foreach (var member in group.Members)
                {
                    vision.Add(RealmSight.For(
                        [.. load.Settlements.Where(s => s.OwnerId == member)],
                        [.. inField.Where(a => a.OwnerId == member)],
                        load.Realms,
                        gameNow));
                }

                var statics = vision.SelectMany(v => v.Sources).Select(s => new SightDisc(s.Coord, s.VisibleRadius)).ToList();
                var seenChunks = FogChunkLayout.ChunksOf(vision.SelectMany(v => v.Discs).SelectMany(d => d.Centre.WithinRadius(d.Radius))).ToHashSet();
                seenChunks.UnionWith(load.Explored.Where(e => group.Members.Contains(e.OwnerId)).Select(e => e.Chunk));
                newGroups.Add(NewGroup(group, statics, vision.SelectMany(v => v.Sources), seenChunks, sight.Islands));

                foreach (var (member, v) in group.Members.Zip(vision))
                {
                    foreach (var army in inField.Where(a => a.OwnerId == member))
                    {
                        if (army.ToDomain().Location is ArmyLocation.InTransit transit)
                        {
                            newArmies.Add(new ArmyEntry(army.Id, army.OwnerId, group.Key, army.Version, transit.Movement, v.ArmyRadii[army.Id]));
                        }
                    }
                }
            }

            // A full scan rebuilds every group, so every army of the index is diffed: one whose group key changed (a guild joined or left)
            // is not in the recomputed groups under its old key, and would otherwise keep a stale entry and never announce its change.
            var oldArmies = sight.Armies.Values.Where(a => full || targetKeys.Contains(a.GroupKey)).ToDictionary(a => a.Id);
            var newById = newArmies.ToDictionary(a => a.Id);

            // Who saw an army that changed, before and after: what the seen items announce.
            var pending = new List<PendingSight>();
            var oldAudience = new Dictionary<Guid, HashSet<string>>();
            if (hadIndex)
            {
                foreach (var (id, old) in oldArmies)
                {
                    if (!newById.TryGetValue(id, out var now) || now.Version != old.Version)
                    {
                        oldAudience[id] = AudienceOf(sight, old, gameNow);
                    }
                }
            }

            foreach (var vanished in oldArmies.Keys.Where(id => !newById.ContainsKey(id)))
            {
                sight.RemoveArmy(vanished);
            }

            if (full)
            {
                foreach (var gone in oldGroups.Keys.Where(k => !targetKeys.Contains(k)).ToList())
                {
                    sight.RemoveGroup(gone);
                }
            }

            foreach (var group in newGroups)
            {
                sight.SetGroup(group);
            }

            foreach (var entry in newArmies)
            {
                sight.SetArmy(entry);
            }

            if (hadIndex)
            {
                foreach (var (id, old) in oldArmies)
                {
                    var audience = oldAudience.GetValueOrDefault(id) ?? [];
                    if (newById.TryGetValue(id, out var now))
                    {
                        if (now.Version == old.Version)
                        {
                            continue;
                        }

                        audience.UnionWith(AudienceOf(sight, now, gameNow));
                        pending.Add(Seen(now.Id, now.Version, now.OwnerId, gameNow, audience));
                    }
                    else
                    {
                        pending.Add(Seen(old.Id, old.Version, old.OwnerId, gameNow, audience));
                    }
                }

                foreach (var (id, now) in newById.Where(n => !oldArmies.ContainsKey(n.Key)))
                {
                    pending.Add(Seen(id, now.Version, now.OwnerId, gameNow, AudienceOf(sight, now, gameNow)));
                }

                // A group whose standing sight or members changed: everything fog-gated is stale for the old and the new members alike.
                foreach (var group in newGroups)
                {
                    var changedOwners = group.Members
                        .Where(m => oldGroupOfOwner.TryGetValue(m, out var oldKey) && (oldKey != group.Key || oldGroups[oldKey].Hash != group.Hash))
                        .ToList();
                    if (changedOwners.Count == 0)
                    {
                        continue;
                    }

                    var audience = group.Members.Concat(changedOwners.SelectMany(m => oldGroups[oldGroupOfOwner[m]].Members)).Distinct().ToList();
                    pending.Add(new PendingSight(ArmyDueKinds.Vision, $"{group.Key}:{group.Hash}", group.Members[0], gameNow, audience, null));
                }
            }

            foreach (var p in pending.Where(p => p.Audience.Count > 0 || p.Kind == ArmyDueKinds.Vision))
            {
                sight.Pending[p.Id] = p;
            }

            // The items: the sight and explore of every army in the groups recomputed, the sight of the armies of others they can touch,
            // and what a scan found and no item has announced yet.
            var items = new List<DueItem>();
            var scopeArmies = newArmies;
            var affected = sight.Armies.Values
                .Where(a => full || (!targetKeys.Contains(a.GroupKey) && Touches(sight, a, targetKeys, gameNow)))
                .Concat(scopeArmies.Where(_ => !full))
                .DistinctBy(a => a.Id);
            foreach (var entry in affected)
            {
                if (SightItem(sight, entry, gameNow) is { } due)
                {
                    items.Add(due);
                }
            }

            foreach (var entry in scopeArmies)
            {
                if (ExploreItem(sight, entry, gameNow) is { } due)
                {
                    items.Add(due);
                }
            }

            items.AddRange(sight.Pending.Values
                .Where(p => full || scopeOwners.Contains(p.ItemOwnerId))
                .Select(p => new DueItem(p.Kind, p.Key, p.At, p.ItemOwnerId, p.RefId)));
            return items;
        }
    }

    private static GroupSight NewGroup(
        SightGroup group, IReadOnlyList<SightDisc> statics, IEnumerable<FogVisionSource> sources, HashSet<FogChunkCoord> seenChunks, IReadOnlyList<IslandEntry> islands)
    {
        var seen = islands.Where(i => i.Chunks.Any(seenChunks.Contains)).Select(i => i.Id).ToHashSet();
        var unseen = islands.Where(i => !seen.Contains(i.Id)).SelectMany(i => i.Chunks).ToHashSet();
        var signature = new StringBuilder(group.Key);
        foreach (var member in group.Members)
        {
            signature.Append('|').Append(member);
        }

        foreach (var source in sources.OrderBy(s => s.Coord.Q).ThenBy(s => s.Coord.R).ThenBy(s => s.VisibleRadius).ThenBy(s => s.ExploredRadius))
        {
            signature.Append(CultureInfo.InvariantCulture, $"|{source.Coord.Q},{source.Coord.R},{source.VisibleRadius},{source.ExploredRadius}");
        }

        return new GroupSight(group, statics, Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(signature.ToString())))[..16], seen, unseen);
    }

    private static PendingSight Seen(Guid armyId, Guid version, string ownerId, DateTimeOffset at, IEnumerable<string> audience) =>
        new(ArmyDueKinds.Seen, $"{armyId}:{version}", ownerId, at, [.. audience.Where(o => o != ownerId).Distinct()], armyId);

    /// <summary>The owner ids that see <paramref name="entry"/> at <paramref name="at"/> (its owner left out): the foreign groups, and the other members of its own.</summary>
    private static HashSet<string> AudienceOf(WorldSight sight, ArmyEntry entry, DateTimeOffset at)
    {
        var chunk = FogChunkLayout.ChunkOf(entry.Movement.PositionAt(at));
        var mates = sight.Groups.TryGetValue(entry.GroupKey, out var own) && own.Members.Count > 1;
        var keys = ArmySight.ViewersAt(entry.Movement, at, sight.Candidates([chunk]), entry.GroupKey, mates);
        return OwnersOf(sight, keys, entry.OwnerId);
    }

    private static HashSet<string> OwnersOf(WorldSight sight, IEnumerable<string> groupKeys, string except)
    {
        var owners = new HashSet<string>(StringComparer.Ordinal);
        foreach (var key in groupKeys)
        {
            if (sight.Groups.TryGetValue(key, out var group))
            {
                owners.UnionWith(group.Members);
            }
        }

        owners.Remove(except);
        return owners;
    }

    /// <summary>Whether a group of <paramref name="keys"/> is among the viewers that can see where <paramref name="entry"/> is or goes next.</summary>
    private static bool Touches(WorldSight sight, ArmyEntry entry, HashSet<string> keys, DateTimeOffset at)
    {
        var chunk = FogChunkLayout.ChunkOf(entry.Movement.PositionAt(at));
        return sight.Candidates([chunk]).Any(v => keys.Contains(v.Key));
    }

    private static DueItem? SightItem(WorldSight sight, ArmyEntry entry, DateTimeOffset after)
    {
        var mates = sight.Groups.TryGetValue(entry.GroupKey, out var own) && own.Members.Count > 1;
        var chunk = FogChunkLayout.ChunkOf(entry.Movement.PositionAt(after));
        var horizon = ArmySight.ChunkCrossings(entry.Movement, after, DateTimeOffset.MaxValue).Select(c => (DateTimeOffset?)c.At).FirstOrDefault()
            ?? DateTimeOffset.MaxValue;
        return ArmySight.Next(entry.Movement, entry.GroupKey, mates, after, horizon, sight.Candidates([chunk])) is { } due
            ? new DueItem(ArmyDueKinds.Sight, entry.Id.ToString(), due.At, entry.OwnerId, entry.Id)
            : null;
    }

    private static DueItem? ExploreItem(WorldSight sight, ArmyEntry entry, DateTimeOffset after) =>
        ExploreAfter(sight, entry, after) is { } due
            ? new DueItem(ArmyDueKinds.Explore, entry.Id.ToString(), due.At, entry.OwnerId, entry.Id)
            : null;

    private static ExploreDueAt? ExploreAfter(WorldSight sight, ArmyEntry entry, DateTimeOffset after)
    {
        if (!sight.Groups.TryGetValue(entry.GroupKey, out var group))
        {
            return null;
        }

        IReadOnlyList<SightZone> zones = [.. sight.Zones.Where(z => z.OwnerId is null || !group.Members.Contains(z.OwnerId)).Select(z => z.Zone)];
        return ArmySight.NextExplore(entry.Movement, entry.Radius, after, group.Unseen, zones);
    }

    // -------------------------------------------------------------------------------------------------------- process

    /// <summary>Announces what <paramref name="item"/> stands for and finds what follows it. Reads and writes nothing in the database.</summary>
    public DueOutcome Process(Guid worldId, DueItem item, DateTimeOffset gameNow)
    {
        ArgumentNullException.ThrowIfNull(item);

        if (index.Find(worldId) is not { } sight)
        {
            return new DueOutcome(false, []);
        }

        var events = new List<(string Owner, PushKind Kind)>();
        IReadOnlyList<DueItem> next = [];
        lock (sight.Gate)
        {
            switch (item.Kind)
            {
                case ArmyDueKinds.Sight:
                    next = ProcessSight(sight, item, gameNow, events);
                    break;
                case ArmyDueKinds.Explore:
                    next = ProcessExplore(sight, item, gameNow, events);
                    break;
                default:
                    if (sight.Pending.Remove(item.Id, out var pending))
                    {
                        var kinds = item.Kind == ArmyDueKinds.Vision ? VisionKinds : [PushKind.ForeignArmies];
                        events.AddRange(pending.Audience.SelectMany(owner => kinds.Select(kind => (owner, kind))));
                    }

                    break;
            }
        }

        foreach (var (owner, kind) in events)
        {
            bus.Publish(new PushEvent(worldId, owner, kind, Nudge: false));
        }

        if (events.Count > 0)
        {
            SchedulingMetrics.SightPublished(item.Kind, events.Count);
        }

        return new DueOutcome(events.Count > 0, next);
    }

    private static IReadOnlyList<DueItem> ProcessSight(WorldSight sight, DueItem item, DateTimeOffset gameNow, List<(string, PushKind)> events)
    {
        if (!Guid.TryParse(item.Key, out var armyId) || !sight.Armies.TryGetValue(armyId, out var entry))
        {
            return [];
        }

        var mates = sight.Groups.TryGetValue(entry.GroupKey, out var own) && own.Members.Count > 1;
        var before = item.DueAt - Tick;
        var now = gameNow < item.DueAt ? item.DueAt : gameNow;
        var chunks = new[] { FogChunkLayout.ChunkOf(entry.Movement.PositionAt(before)), FogChunkLayout.ChunkOf(entry.Movement.PositionAt(now)) };
        var change = ArmySight.ChangeBetween(entry.Movement, before, now, sight.Candidates(chunks), entry.GroupKey, mates);
        events.AddRange(OwnersOf(sight, change.Audience, entry.OwnerId).Select(owner => (owner, PushKind.ForeignArmies)));
        return SightItem(sight, entry, now) is { } due ? [due] : [];
    }

    private static IReadOnlyList<DueItem> ProcessExplore(WorldSight sight, DueItem item, DateTimeOffset gameNow, List<(string, PushKind)> events)
    {
        if (!Guid.TryParse(item.Key, out var armyId) || !sight.Armies.TryGetValue(armyId, out var entry) || !sight.Groups.TryGetValue(entry.GroupKey, out var group))
        {
            return [];
        }

        // Everything revealed up to now, not only the first: a pass that comes late finds several reveals behind it, and the item that
        // follows is computed after now, so a reveal left unannounced here would never be.
        var camps = false;
        var settlements = false;
        var after = item.DueAt - Tick;
        while (ExploreAfter(sight, entry, after) is { } due && due.At <= gameNow)
        {
            after = due.At;
            if (due.Reveal.HasFlag(ExploreReveal.Camps))
            {
                camps = true;
                var reached = sight.Islands.Where(i => i.Chunks.Any(due.IslandChunks.Contains)).Select(i => i.Id).ToHashSet();
                var seen = new HashSet<Guid>(group.SeenIslands);
                seen.UnionWith(reached);
                var unseen = sight.Islands.Where(i => !seen.Contains(i.Id)).SelectMany(i => i.Chunks).ToHashSet();
                group = group with { SeenIslands = seen, Unseen = unseen };
                sight.Groups[group.Key] = group;
            }

            settlements |= due.Reveal.HasFlag(ExploreReveal.Settlements);
        }

        if (camps)
        {
            events.AddRange(group.Members.Select(owner => (owner, PushKind.Camps)));
        }

        if (settlements)
        {
            events.AddRange(group.Members.Select(owner => (owner, PushKind.WorldSettlements)));
        }

        return ExploreItem(sight, entry, gameNow) is { } next ? [next] : [];
    }
}
