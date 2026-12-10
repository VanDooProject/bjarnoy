namespace Bjarnoy.Api.Hosting;

/// <summary>
/// Keeps the open event streams of each (world, realm) and closes the oldest one when a realm opens more than
/// <see cref="Endpoints.PushEndpoints.MaxStreamsPerRealm"/>.
/// </summary>
public sealed class PushStreamRegistry
{
    private readonly Lock _gate = new();
    private readonly Dictionary<(Guid WorldId, string OwnerId), List<CancellationTokenSource>> _open = [];

    /// <summary>Registers an open stream; dispose the result when it ends. Closes the oldest one when the realm is over the limit.</summary>
    public IDisposable Register(Guid worldId, string ownerId, CancellationTokenSource stream)
    {
        var key = (worldId, ownerId);
        CancellationTokenSource? evicted = null;
        lock (_gate)
        {
            if (!_open.TryGetValue(key, out var streams))
            {
                _open[key] = streams = [];
            }

            streams.Add(stream);
            if (streams.Count > Endpoints.PushEndpoints.MaxStreamsPerRealm)
            {
                evicted = streams[0];
                streams.RemoveAt(0);
            }
        }

        // Outside the lock: cancelling runs the stream's continuations.
        evicted?.Cancel();
        return new Registration(this, key, stream);
    }

    private void Remove((Guid WorldId, string OwnerId) key, CancellationTokenSource stream)
    {
        lock (_gate)
        {
            if (_open.TryGetValue(key, out var streams) && streams.Remove(stream) && streams.Count == 0)
            {
                _open.Remove(key);
            }
        }
    }

    private sealed class Registration(PushStreamRegistry owner, (Guid WorldId, string OwnerId) key, CancellationTokenSource stream) : IDisposable
    {
        public void Dispose() => owner.Remove(key, stream);
    }
}
