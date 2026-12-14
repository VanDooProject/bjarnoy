using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>One group of realms that see for each other, as the index holds it (<see cref="SightGroup"/> plus what it sees).</summary>
/// <param name="Static">The standing sight: the visible ring of every settlement and connected tower of the members.</param>
/// <param name="Hash">Identifies the standing sight and the members; a change of it is what the <c>vision</c> items announce.</param>
/// <param name="Unseen">The fog chunks of the islands the group has not seen yet (<c>ExploredAreaService.SeenIslandIdsAsync</c>'s rule).</param>
internal sealed record GroupSight(
    SightGroup Group,
    IReadOnlyList<SightDisc> Static,
    string Hash,
    IReadOnlySet<Guid> SeenIslands,
    IReadOnlySet<FogChunkCoord> Unseen)
{
    public string Key => Group.Key;

    public IReadOnlyList<string> Members => Group.Members;
}

/// <summary>An army in the field as the index holds it: the movement of its active leg and how far it sees.</summary>
internal sealed record ArmyEntry(Guid Id, string OwnerId, string GroupKey, Guid Version, Movement Movement, int Radius);

/// <summary>A rival claim disc or an ownerless building hex the exploration events watch; <see cref="OwnerId"/> is null for an ownerless building.</summary>
internal sealed record ZoneEntry(string? OwnerId, SightZone Zone);

/// <summary>An island and the fog chunks its land touches.</summary>
internal sealed record IslandEntry(Guid Id, IReadOnlyList<FogChunkCoord> Chunks);

/// <summary>What a scan found that a due item still has to announce: who is told, and when it was found.</summary>
internal sealed record PendingSight(string Kind, string Key, string ItemOwnerId, DateTimeOffset At, IReadOnlyList<string> Audience, Guid? RefId)
{
    public string Id => $"{Kind}:{Key}";
}

/// <summary>
/// What the army scheduler knows about who sees what in one world (<c>docs/plans/push-channel-phase3.md</c>, §2): the groups with their
/// standing sight, every army in the field, and the fog chunks they touch, so the next instant a foreign army enters, crosses or leaves
/// somebody's sight is found without looking at the world. Written only by the scheduler's scans (and the marks its own items make);
/// the request paths never read it. Every access goes through <see cref="Gate"/>.
/// </summary>
internal sealed class WorldSight
{
    private readonly Dictionary<string, HashSet<FogChunkCoord>> _staticChunksOfGroup = [];
    private readonly Dictionary<Guid, HashSet<FogChunkCoord>> _corridorOfArmy = [];

    public Lock Gate { get; } = new();

    public Dictionary<string, GroupSight> Groups { get; } = new(StringComparer.Ordinal);

    public Dictionary<string, string> GroupOfOwner { get; } = new(StringComparer.Ordinal);

    public Dictionary<Guid, ArmyEntry> Armies { get; } = [];

    /// <summary>Fog chunk to the groups with a standing disc that touches it.</summary>
    public Dictionary<FogChunkCoord, HashSet<string>> StaticByChunk { get; } = [];

    /// <summary>Fog chunk to the armies whose disc touches it on some hex of their way (the observer corridor).</summary>
    public Dictionary<FogChunkCoord, HashSet<Guid>> ObserversByChunk { get; } = [];

    public List<IslandEntry> Islands { get; set; } = [];

    public List<ZoneEntry> Zones { get; set; } = [];

    /// <summary>Items found by a scan and not processed yet, by item id: kept here so a rescan that drops the engine's copy can hand it out again.</summary>
    public Dictionary<string, PendingSight> Pending { get; } = new(StringComparer.Ordinal);

    public void SetGroup(GroupSight group)
    {
        if (Groups.TryGetValue(group.Key, out var old))
        {
            Unindex(old);
        }

        Groups[group.Key] = group;
        foreach (var owner in group.Members)
        {
            GroupOfOwner[owner] = group.Key;
        }

        var chunks = FogChunkLayout.ChunksOf(group.Static.SelectMany(d => d.Centre.WithinRadius(d.Radius))).ToHashSet();
        _staticChunksOfGroup[group.Key] = chunks;
        foreach (var chunk in chunks)
        {
            if (!StaticByChunk.TryGetValue(chunk, out var keys))
            {
                StaticByChunk[chunk] = keys = new HashSet<string>(StringComparer.Ordinal);
            }

            keys.Add(group.Key);
        }
    }

    public void RemoveGroup(string key)
    {
        if (Groups.Remove(key, out var old))
        {
            Unindex(old);
            foreach (var owner in old.Members.Where(o => GroupOfOwner.GetValueOrDefault(o) == key).ToList())
            {
                GroupOfOwner.Remove(owner);
            }
        }
    }

    public void SetArmy(ArmyEntry entry)
    {
        RemoveArmy(entry.Id);
        Armies[entry.Id] = entry;
        var corridor = FogChunkLayout.ChunksOf(entry.Movement.Path.SelectMany(h => h.WithinRadius(entry.Radius))).ToHashSet();
        _corridorOfArmy[entry.Id] = corridor;
        foreach (var chunk in corridor)
        {
            if (!ObserversByChunk.TryGetValue(chunk, out var ids))
            {
                ObserversByChunk[chunk] = ids = [];
            }

            ids.Add(entry.Id);
        }
    }

    public void RemoveArmy(Guid id)
    {
        if (!Armies.Remove(id) || !_corridorOfArmy.Remove(id, out var corridor))
        {
            return;
        }

        foreach (var chunk in corridor)
        {
            if (ObserversByChunk.TryGetValue(chunk, out var ids) && ids.Remove(id) && ids.Count == 0)
            {
                ObserversByChunk.Remove(chunk);
            }
        }
    }

    public bool OwnerSeesAlone(string ownerGroupKey) => Groups.TryGetValue(ownerGroupKey, out var g) && g.Members.Count < 2;

    /// <summary>
    /// The viewers that can see a hex of any of <paramref name="chunks"/> at some time: the groups with a standing disc touching one of
    /// them, with the armies whose way does. An army of a group that has no standing disc there is a viewer of its own.
    /// </summary>
    public IReadOnlyList<SightViewer> Candidates(IEnumerable<FogChunkCoord> chunks)
    {
        var statics = new HashSet<string>(StringComparer.Ordinal);
        var observers = new HashSet<Guid>();
        foreach (var chunk in chunks)
        {
            if (StaticByChunk.TryGetValue(chunk, out var keys))
            {
                statics.UnionWith(keys);
            }

            if (ObserversByChunk.TryGetValue(chunk, out var ids))
            {
                observers.UnionWith(ids);
            }
        }

        var byGroup = new Dictionary<string, List<SightObserver>>(StringComparer.Ordinal);
        foreach (var id in observers)
        {
            var army = Armies[id];
            if (!byGroup.TryGetValue(army.GroupKey, out var list))
            {
                byGroup[army.GroupKey] = list = [];
            }

            list.Add(new SightObserver(army.Id, army.Movement, army.Radius));
        }

        var viewers = new List<SightViewer>();
        foreach (var key in statics.Concat(byGroup.Keys).Distinct(StringComparer.Ordinal))
        {
            if (Groups.TryGetValue(key, out var group))
            {
                viewers.Add(new SightViewer(key, group.Static, byGroup.GetValueOrDefault(key) ?? []));
            }
        }

        return viewers;
    }

    private void Unindex(GroupSight group)
    {
        if (!_staticChunksOfGroup.Remove(group.Key, out var chunks))
        {
            return;
        }

        foreach (var chunk in chunks)
        {
            if (StaticByChunk.TryGetValue(chunk, out var keys) && keys.Remove(group.Key) && keys.Count == 0)
            {
                StaticByChunk.Remove(chunk);
            }
        }
    }
}

/// <summary>
/// The sight index of every world the army scheduler runs for (<see cref="WorldSight"/>); a singleton like <see cref="ArmyDueCache"/>,
/// written by the scheduler only. A world's entry is built by its first full scan.
/// </summary>
public sealed class SightIndex
{
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, WorldSight> _worlds = [];

    internal WorldSight? Find(Guid worldId)
    {
        lock (_gate)
        {
            return _worlds.GetValueOrDefault(worldId);
        }
    }

    internal WorldSight GetOrAdd(Guid worldId)
    {
        lock (_gate)
        {
            if (!_worlds.TryGetValue(worldId, out var world))
            {
                _worlds[worldId] = world = new WorldSight();
            }

            return world;
        }
    }

    /// <summary>Forgets a world (it is gone, or the index is to be rebuilt from nothing).</summary>
    public void Remove(Guid worldId)
    {
        lock (_gate)
        {
            _worlds.Remove(worldId);
        }
    }

    /// <summary>How many armies in the field the index holds for <paramref name="worldId"/> (for tests and metrics).</summary>
    public int ArmyCount(Guid worldId) => Find(worldId) is { } world ? Locked(world, () => world.Armies.Count) : 0;

    private static T Locked<T>(WorldSight world, Func<T> read)
    {
        lock (world.Gate)
        {
            return read();
        }
    }
}
