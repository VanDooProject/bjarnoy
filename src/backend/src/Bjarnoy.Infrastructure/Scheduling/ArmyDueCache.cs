namespace Bjarnoy.Infrastructure.Scheduling;

/// <summary>
/// The field battle predictions of the army scheduler, kept between its scans (the source itself is built fresh for every call and holds
/// nothing): the meeting of two armies is a function of their two states alone, so it is stored under the pair of
/// <see cref="Entities.ArmyEntity.Version"/>s it was computed from and asked again only when either army was written
/// (<c>docs/plans/push-channel-phase2.md</c> §6.5). Thread-safe; one instance for the process.
/// </summary>
public sealed class ArmyDueCache
{
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, Dictionary<(Guid Low, Guid High), (Guid LowVersion, Guid HighVersion, DateTimeOffset? At)>> _worlds = [];

    private readonly Dictionary<Guid, Dictionary<Guid, (Guid Version, DateTimeOffset At)>> _unchanged = [];

    /// <summary>How many pair predictions are stored (tests and metrics).</summary>
    public int Count
    {
        get
        {
            lock (_gate)
            {
                return _worlds.Values.Sum(w => w.Count);
            }
        }
    }

    /// <summary>The stored meeting of the two armies when it was computed from exactly these versions.</summary>
    public bool TryGet(Guid worldId, (Guid Id, Guid Version) first, (Guid Id, Guid Version) second, out DateTimeOffset? at)
    {
        var (low, high) = Order(first, second);
        lock (_gate)
        {
            if (_worlds.TryGetValue(worldId, out var pairs)
                && pairs.TryGetValue((low.Id, high.Id), out var entry)
                && entry.LowVersion == low.Version && entry.HighVersion == high.Version)
            {
                at = entry.At;
                return true;
            }
        }

        at = null;
        return false;
    }

    public void Set(Guid worldId, (Guid Id, Guid Version) first, (Guid Id, Guid Version) second, DateTimeOffset? at)
    {
        var (low, high) = Order(first, second);
        lock (_gate)
        {
            if (!_worlds.TryGetValue(worldId, out var pairs))
            {
                _worlds[worldId] = pairs = [];
            }

            pairs[(low.Id, high.Id)] = (low.Version, high.Version, at);
        }
    }

    /// <summary>
    /// Remembers that settling the army (as <paramref name="version"/> of it) at <paramref name="at"/> changed nothing: the instants up to
    /// then are not due again (<see cref="Bjarnoy.Domain.Armies.ArmyDueInputs.NotBefore"/>) until the army is written.
    /// </summary>
    public void MarkUnchanged(Guid worldId, Guid armyId, Guid version, DateTimeOffset at)
    {
        lock (_gate)
        {
            if (!_unchanged.TryGetValue(worldId, out var armies))
            {
                _unchanged[worldId] = armies = [];
            }

            armies[armyId] = (version, at);
        }
    }

    /// <summary>The instant a settle of the army (as <paramref name="version"/> of it) changed nothing at, or <see langword="null"/>.</summary>
    public DateTimeOffset? UnchangedAt(Guid worldId, Guid armyId, Guid version)
    {
        lock (_gate)
        {
            return _unchanged.TryGetValue(worldId, out var armies) && armies.TryGetValue(armyId, out var entry) && entry.Version == version
                ? entry.At
                : null;
        }
    }

    /// <summary>Drops every pair that involves an army that is not in <paramref name="liveArmyIds"/> any more (after a full scan).</summary>
    public void Prune(Guid worldId, IReadOnlySet<Guid> liveArmyIds)
    {
        lock (_gate)
        {
            if (_unchanged.TryGetValue(worldId, out var unchanged))
            {
                foreach (var id in unchanged.Keys.Where(id => !liveArmyIds.Contains(id)).ToList())
                {
                    unchanged.Remove(id);
                }
            }

            if (!_worlds.TryGetValue(worldId, out var pairs))
            {
                return;
            }

            foreach (var key in pairs.Keys.Where(k => !liveArmyIds.Contains(k.Low) || !liveArmyIds.Contains(k.High)).ToList())
            {
                pairs.Remove(key);
            }
        }
    }

    private static ((Guid Id, Guid Version) Low, (Guid Id, Guid Version) High) Order((Guid Id, Guid Version) a, (Guid Id, Guid Version) b) =>
        a.Id.CompareTo(b.Id) <= 0 ? (a, b) : (b, a);
}
