namespace Bjarnoy.Infrastructure.Push;

/// <summary>What the pg_notify bus knows about itself on this node: its id, and whether its listeners are connected.</summary>
public sealed class PushBusState(TimeProvider? timeProvider = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private readonly Lock _gate = new();
    private readonly HashSet<string> _connected = [];
    private int _listeners;
    private DateTimeOffset? _downSince;

    /// <summary>Short random id of this node; in every payload it sends, for the lag metric's <c>origin</c>.</summary>
    public string NodeId { get; } = Guid.NewGuid().ToString("N")[..8];

    /// <summary>Since when a listener is down, or null when all are connected.</summary>
    public DateTimeOffset? DownSince
    {
        get
        {
            lock (_gate)
            {
                return _downSince;
            }
        }
    }

    /// <summary>How long a listener has been down, or null when all are connected.</summary>
    public TimeSpan? DownFor
    {
        get
        {
            lock (_gate)
            {
                return _downSince is { } since ? _time.GetUtcNow() - since : null;
            }
        }
    }

    internal void Register()
    {
        lock (_gate)
        {
            _listeners++;
            _downSince ??= _time.GetUtcNow();
        }
    }

    internal void SetConnected(string database, bool connected)
    {
        lock (_gate)
        {
            if (connected)
            {
                _connected.Add(database);
            }
            else
            {
                _connected.Remove(database);
            }

            if (_connected.Count >= _listeners)
            {
                _downSince = null;
            }
            else
            {
                _downSince ??= _time.GetUtcNow();
            }
        }
    }
}
