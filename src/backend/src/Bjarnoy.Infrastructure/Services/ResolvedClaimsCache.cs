using System.Collections.Concurrent;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// The resolved claims of the worlds readers ask about, kept in memory with the <c>world_claim_state.version</c> they were resolved
/// from (<c>docs/tech/realm-claims.md</c>, "Cache"): a reader loads the version row and resolves only when it changed. One entry
/// per world; when more than <see cref="Capacity"/> worlds are held, the one used longest ago goes.
/// </summary>
public sealed class ResolvedClaimsCache(int capacity = ResolvedClaimsCache.DefaultCapacity)
{
    public const int DefaultCapacity = 64;

    private sealed record Entry(Guid Version, PlayerRealms.ResolvedClaims Claims, long LastUsed);

    private readonly ConcurrentDictionary<Guid, Entry> _entries = new();
    private long _clock;

    /// <summary>The cache the readers (<see cref="PlayerRealms.ResolveWorldAsync"/>) share.</summary>
    public static ResolvedClaimsCache Shared { get; } = new();

    public int Capacity { get; } = capacity;

    public int Count => _entries.Count;

    public bool TryGet(Guid worldId, Guid version, out PlayerRealms.ResolvedClaims claims)
    {
        if (_entries.TryGetValue(worldId, out var entry) && entry.Version == version)
        {
            _entries[worldId] = entry with { LastUsed = Interlocked.Increment(ref _clock) };
            claims = entry.Claims;
            return true;
        }

        claims = null!;
        return false;
    }

    public void Set(Guid worldId, Guid version, PlayerRealms.ResolvedClaims claims)
    {
        _entries[worldId] = new Entry(version, claims, Interlocked.Increment(ref _clock));
        while (_entries.Count > Capacity)
        {
            var oldest = _entries.MinBy(e => e.Value.LastUsed);
            _entries.TryRemove(oldest.Key, out _);
        }
    }

    public void Clear() => _entries.Clear();
}
