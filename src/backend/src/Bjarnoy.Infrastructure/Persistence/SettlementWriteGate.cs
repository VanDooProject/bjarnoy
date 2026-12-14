namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>
/// Lets one request at a time run its unit of work against a given settlement, in this API instance.
/// </summary>
/// <remarks>
/// <para>
/// <see cref="ConcurrentWriteExecutor"/> keeps concurrent writers correct (a lost race is re-run against fresh state), but it
/// does not make them cheap: when a player fires many orders at one settlement within a second or two (the quick build and
/// quick upgrade buttons, measured with 60 in 3 s in docs/tech/performance.md), every request loads the settlement, all but
/// one lose the race, re-run, lose again, and after <see cref="ConcurrentWriteExecutor.MaxAttempts"/> answer 409 having
/// burnt three times the work. Queuing them on the settlement instead runs each once, in arrival order.
/// </para>
/// <para>
/// Only an optimisation, never what makes a write correct: another instance, or a request that writes a linked settlement it
/// did not name, still goes through the version check and the retry. The gate holds one entry per settlement with a request
/// in flight and drops it when the last one leaves.
/// </para>
/// </remarks>
public sealed class SettlementWriteGate
{
    private sealed class Entry
    {
        public readonly SemaphoreSlim Semaphore = new(1, 1);
        public int Users;
    }

    private readonly Dictionary<Guid, Entry> _entries = [];
    private readonly bool _enabled;

    public SettlementWriteGate()
        : this(enabled: true)
    {
    }

    private SettlementWriteGate(bool enabled) => _enabled = enabled;

    /// <summary>
    /// A gate that lets every request straight through: for tests that stand in for a second API instance (which this
    /// instance's gate never sees) by running a competing write from inside a request that holds the settlement's turn.
    /// </summary>
    public static SettlementWriteGate PassThrough() => new(enabled: false);

    /// <summary>How many settlements have a request inside or waiting right now (for tests and diagnostics).</summary>
    public int ActiveSettlements
    {
        get
        {
            lock (_entries)
            {
                return _entries.Count;
            }
        }
    }

    /// <summary>Waits for <paramref name="settlementId"/>'s turn; dispose the result to hand the turn on.</summary>
    public async Task<IDisposable> EnterAsync(Guid settlementId, CancellationToken cancellationToken)
    {
        if (!_enabled)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return NoTurn.Instance;
        }

        Entry entry;
        lock (_entries)
        {
            if (!_entries.TryGetValue(settlementId, out entry!))
            {
                entry = new Entry();
                _entries[settlementId] = entry;
            }

            entry.Users++;
        }

        try
        {
            await entry.Semaphore.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            Leave(settlementId, entry, release: false);
            throw;
        }

        return new Turn(this, settlementId, entry);
    }

    private void Leave(Guid settlementId, Entry entry, bool release)
    {
        if (release)
        {
            entry.Semaphore.Release();
        }

        lock (_entries)
        {
            if (--entry.Users == 0)
            {
                _entries.Remove(settlementId);
                entry.Semaphore.Dispose();
            }
        }
    }

    private sealed class NoTurn : IDisposable
    {
        public static readonly NoTurn Instance = new();

        public void Dispose()
        {
        }
    }

    private sealed class Turn(SettlementWriteGate gate, Guid settlementId, Entry entry) : IDisposable
    {
        private int _disposed;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 0)
            {
                gate.Leave(settlementId, entry, release: true);
            }
        }
    }
}
