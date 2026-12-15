using System.Collections.Concurrent;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The resolved claims readers ask about, kept in memory with the <c>world_claim_state.version</c> they were resolved from
/// (<c>docs/tech/realm-claims.md</c>, "Cache"). One entry per (world, island): the island's version and its resolved claims, so a
/// write on one island leaves the entries of the others valid. Per world also the merged result, with the exact (island, version)
/// pairs it was built from. When more than <see cref="Capacity"/> worlds are held, the one used longest ago goes.
/// </summary>
public sealed class ResolvedClaimsCache(int capacity = ResolvedClaimsCache.DefaultCapacity)
{
    public const int DefaultCapacity = 64;

    private sealed record IslandEntry(Guid Version, PlayerRealms.ResolvedClaims Claims);

    private sealed record MergedEntry(IReadOnlyList<(Guid Island, Guid Version)> Versions, PlayerRealms.ResolvedClaims Claims);

    private sealed class WorldEntry
    {
        public ConcurrentDictionary<Guid, IslandEntry> Islands { get; } = new();

        public MergedEntry? Merged { get; set; }

        public long LastUsed { get; set; }
    }

    private readonly ConcurrentDictionary<Guid, WorldEntry> _worlds = new();
    private long _clock;
    private int _islandResolves;

    /// <summary>The cache the readers (<see cref="PlayerRealms.ResolveWorldAsync"/>) share.</summary>
    public static ResolvedClaimsCache Shared { get; } = new();

    public int Capacity { get; } = capacity;

    /// <summary>The worlds held.</summary>
    public int Count => _worlds.Count;

    /// <summary>How many islands were resolved because no entry of their version was held (<see cref="SetIsland"/> calls): a hook for tests.</summary>
    public int IslandResolves => Volatile.Read(ref _islandResolves);

    public bool TryGetIsland(Guid worldId, Guid islandId, Guid version, out PlayerRealms.ResolvedClaims claims)
    {
        if (_worlds.TryGetValue(worldId, out var world) && world.Islands.TryGetValue(islandId, out var entry) && entry.Version == version)
        {
            world.LastUsed = Interlocked.Increment(ref _clock);
            claims = entry.Claims;
            return true;
        }

        claims = null!;
        return false;
    }

    public void SetIsland(Guid worldId, Guid islandId, Guid version, PlayerRealms.ResolvedClaims claims)
    {
        Interlocked.Increment(ref _islandResolves);
        var world = Touch(worldId);
        world.Islands[islandId] = new IslandEntry(version, claims);
    }

    /// <summary>The merged result of the world, when it was built from exactly <paramref name="versions"/> (ordered by island).</summary>
    public bool TryGetMerged(Guid worldId, IReadOnlyList<(Guid Island, Guid Version)> versions, out PlayerRealms.ResolvedClaims claims)
    {
        if (_worlds.TryGetValue(worldId, out var world) && world.Merged is { } merged && merged.Versions.SequenceEqual(versions))
        {
            world.LastUsed = Interlocked.Increment(ref _clock);
            claims = merged.Claims;
            return true;
        }

        claims = null!;
        return false;
    }

    public void SetMerged(Guid worldId, IReadOnlyList<(Guid Island, Guid Version)> versions, PlayerRealms.ResolvedClaims claims) =>
        Touch(worldId).Merged = new MergedEntry(versions, claims);

    public void Clear() => _worlds.Clear();

    private WorldEntry Touch(Guid worldId)
    {
        var world = _worlds.GetOrAdd(worldId, _ => new WorldEntry());
        world.LastUsed = Interlocked.Increment(ref _clock);
        while (_worlds.Count > Capacity)
        {
            var oldest = _worlds.MinBy(e => e.Value.LastUsed);
            _worlds.TryRemove(oldest.Key, out _);
        }

        return world;
    }
}
