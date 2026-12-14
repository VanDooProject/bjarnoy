namespace Bjarnoy.Infrastructure.Services;

/// <summary>The first and last ping of one user seen since the buffer was last drained.</summary>
public readonly record struct UserActivityPing(DateTimeOffset First, DateTimeOffset Last);

/// <summary>
/// Collects user pings in memory until <see cref="UserActivityFlusher"/> writes
/// them to the database. Singleton, thread-safe; one instance per API node.
/// </summary>
public sealed class UserActivityBuffer
{
    private readonly object _gate = new();
    private Dictionary<Guid, UserActivityPing> _pending = [];

    /// <summary>Notes a ping: keeps the earliest and latest instant per user since the last drain.</summary>
    public void Record(Guid userId, DateTimeOffset at)
    {
        lock (_gate)
        {
            _pending[userId] = _pending.TryGetValue(userId, out var existing)
                ? new UserActivityPing(at < existing.First ? at : existing.First, at > existing.Last ? at : existing.Last)
                : new UserActivityPing(at, at);
        }
    }

    /// <summary>Atomically takes every pending entry; the buffer is empty afterwards.</summary>
    public IReadOnlyDictionary<Guid, UserActivityPing> Drain()
    {
        lock (_gate)
        {
            var taken = _pending;
            _pending = [];
            return taken;
        }
    }

    /// <summary>Puts drained entries back (a failed flush), combined with anything recorded meanwhile.</summary>
    public void Merge(IReadOnlyDictionary<Guid, UserActivityPing> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        lock (_gate)
        {
            foreach (var (userId, ping) in entries)
            {
                _pending[userId] = _pending.TryGetValue(userId, out var existing)
                    ? new UserActivityPing(
                        ping.First < existing.First ? ping.First : existing.First,
                        ping.Last > existing.Last ? ping.Last : existing.Last)
                    : ping;
            }
        }
    }
}
