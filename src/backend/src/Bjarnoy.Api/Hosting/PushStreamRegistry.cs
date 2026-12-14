namespace Bjarnoy.Api.Hosting;

/// <summary>
/// Counts the open event streams and refuses one more past a limit: <see cref="Endpoints.PushEndpoints.MaxStreamsPerRealm"/>
/// for one (world, realm) and <see cref="Endpoints.PushEndpoints.MaxStreamsPerAddress"/> for one client address across
/// realms. A refused stream is not admitted at the expense of an older one; the client backs off instead.
/// </summary>
public sealed class PushStreamRegistry
{
    private readonly Lock _gate = new();
    private readonly Dictionary<(Guid WorldId, string OwnerId), int> _perRealm = [];
    private readonly Dictionary<string, int> _perAddress = [];

    /// <summary>
    /// Admits a stream and returns the registration to dispose when it ends, or null when the realm or the address already
    /// holds its limit.
    /// </summary>
    public IDisposable? TryRegister(Guid worldId, string ownerId, string address)
    {
        var realm = (worldId, ownerId);
        lock (_gate)
        {
            var realmCount = _perRealm.GetValueOrDefault(realm);
            var addressCount = _perAddress.GetValueOrDefault(address);
            if (realmCount >= Endpoints.PushEndpoints.MaxStreamsPerRealm
                || addressCount >= Endpoints.PushEndpoints.MaxStreamsPerAddress)
            {
                return null;
            }

            _perRealm[realm] = realmCount + 1;
            _perAddress[address] = addressCount + 1;
        }

        return new Registration(this, realm, address);
    }

    private void Remove((Guid WorldId, string OwnerId) realm, string address)
    {
        lock (_gate)
        {
            Decrement(_perRealm, realm);
            Decrement(_perAddress, address);
        }
    }

    private static void Decrement<TKey>(Dictionary<TKey, int> counts, TKey key) where TKey : notnull
    {
        if (counts.TryGetValue(key, out var count))
        {
            if (count <= 1)
            {
                counts.Remove(key);
            }
            else
            {
                counts[key] = count - 1;
            }
        }
    }

    private sealed class Registration(PushStreamRegistry owner, (Guid WorldId, string OwnerId) realm, string address) : IDisposable
    {
        private int _disposed;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 0)
            {
                owner.Remove(realm, address);
            }
        }
    }
}
