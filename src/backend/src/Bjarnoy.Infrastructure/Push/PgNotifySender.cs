using System.Collections.Concurrent;
using System.Text;
using System.Threading.Channels;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>Sends NOTIFY payloads to the database named by <paramref name="connectionString"/>; throws when it cannot.</summary>
public delegate Task PushNotifySend(string connectionString, string channel, IReadOnlyList<string> payloads, CancellationToken cancellationToken);

/// <summary>
/// The one sender of a node: <see cref="PgNotifyEventBus.Publish"/> queues, this loop drains the queue and sends after the commit
/// that made the events true (never inside a transaction). When the database does not take a send, it retries the same batch with a
/// backoff while the bounded queue fills; what overflows is not kept, only its world ids, and after the next successful send each
/// of those worlds gets one <see cref="PushKind.Resync"/> broadcast.
/// </summary>
public sealed class PgNotifySender : BackgroundService
{
    /// <summary>Events the queue holds before it starts dropping.</summary>
    public const int QueueCapacity = 10_000;

    private const int BatchSize = 500;
    private static readonly TimeSpan FlushOnShutdown = TimeSpan.FromSeconds(2);

    private readonly Channel<PushEvent> _queue = Channel.CreateBounded<PushEvent>(
        new BoundedChannelOptions(QueueCapacity) { FullMode = BoundedChannelFullMode.Wait, SingleReader = true });

    private readonly ConcurrentDictionary<Guid, bool> _lostWorlds = new();
    private readonly IPushDatabases _databases;
    private readonly PushBusState _state;
    private readonly TimeProvider _time;
    private readonly ILogger<PgNotifySender> _logger;
    private readonly PushNotifySend _send;
    private readonly NpgsqlNotifySender? _ownSender;
    private readonly string _channel;

    public PgNotifySender(
        IPushDatabases databases,
        PushBusState state,
        IOptions<PushBusOptions> options,
        TimeProvider time,
        ILogger<PgNotifySender> logger,
        PushNotifySend? send = null)
    {
        _databases = databases;
        _state = state;
        _time = time;
        _logger = logger;
        _channel = options.Value.Channel;
        if (send is null)
        {
            _ownSender = new NpgsqlNotifySender();
            send = _ownSender.SendAsync;
        }

        _send = send;
    }

    /// <summary>Closes the pooled send connections once the sender has stopped (and flushed).</summary>
    public override void Dispose()
    {
        _ownSender?.Dispose();
        base.Dispose();
        GC.SuppressFinalize(this);
    }

    /// <summary>Queues the event; never blocks. A full queue drops it and remembers its world for a resync.</summary>
    public void Enqueue(PushEvent pushEvent)
    {
        if (_queue.Writer.TryWrite(pushEvent))
        {
            PushMetrics.SetSendQueue(_queue.Reader.Count);
            return;
        }

        PushMetrics.Lost(1);
        _lostWorlds[pushEvent.WorldId] = true;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var attempt = 0;
        List<PushEvent>? pending = null;
        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                if (pending is null)
                {
                    if (!await _queue.Reader.WaitToReadAsync(stoppingToken).ConfigureAwait(false))
                    {
                        return;
                    }

                    pending = Take();
                }

                // A batch that went out is not sent again when only the resync of the lost worlds has to be retried.
                if (pending.Count > 0 && await TrySendAsync(pending, stoppingToken).ConfigureAwait(false))
                {
                    pending = [];
                }

                if (pending.Count == 0 && await SendLostWorldsAsync(stoppingToken).ConfigureAwait(false))
                {
                    pending = null;
                    attempt = 0;
                    continue;
                }

                await Task.Delay(PushBackoff.For(attempt++), _time, stoppingToken).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutting down: flushed below.
        }
        finally
        {
            await FlushAsync(pending).ConfigureAwait(false);
        }
    }

    private List<PushEvent> Take()
    {
        var batch = new List<PushEvent>();
        while (batch.Count < BatchSize && _queue.Reader.TryRead(out var next))
        {
            batch.Add(next);
        }

        PushMetrics.SetSendQueue(_queue.Reader.Count);
        return batch;
    }

    private async Task<bool> TrySendAsync(List<PushEvent> events, CancellationToken cancellationToken)
    {
        try
        {
            foreach (var group in events.GroupBy(e => _databases.ConnectionStringFor(e.WorldId)))
            {
                var payloads = PushNotifyPayload.Encode([.. group], _state.NodeId, _time.GetUtcNow().ToUnixTimeMilliseconds());
                await _send(group.Key, _channel, payloads, cancellationToken).ConfigureAwait(false);
                foreach (var payload in payloads)
                {
                    PushMetrics.Sent(Encoding.UTF8.GetByteCount(payload));
                }
            }

            return true;
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            PushMetrics.SendFailed();
            _logger.LogWarning(ex, "Sending {Count} push events through NOTIFY failed; will retry.", events.Count);
            return false;
        }
    }

    private async Task<bool> SendLostWorldsAsync(CancellationToken cancellationToken)
    {
        if (_lostWorlds.IsEmpty)
        {
            return true;
        }

        var worlds = _lostWorlds.Keys.ToList();
        foreach (var world in worlds)
        {
            _lostWorlds.TryRemove(world, out _);
        }

        if (await TrySendAsync([.. worlds.Select(w => new PushEvent(w, null, PushKind.Resync))], cancellationToken).ConfigureAwait(false))
        {
            return true;
        }

        foreach (var world in worlds)
        {
            _lostWorlds[world] = true;
        }

        return false;
    }

    private async Task FlushAsync(List<PushEvent>? pending)
    {
        using var deadline = new CancellationTokenSource(FlushOnShutdown);
        try
        {
            var events = pending ?? [];
            _queue.Writer.TryComplete();
            while (_queue.Reader.TryRead(out var next))
            {
                events.Add(next);
            }

            for (var offset = 0; offset < events.Count && !deadline.IsCancellationRequested; offset += BatchSize)
            {
                if (!await TrySendAsync(events.GetRange(offset, Math.Min(BatchSize, events.Count - offset)), deadline.Token).ConfigureAwait(false))
                {
                    return;
                }
            }

            // Worlds whose events were dropped on overflow still owe their resync: the other nodes' streams would never hear of it.
            await SendLostWorldsAsync(deadline.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // Out of time.
        }
    }
}

/// <summary>The real send: <c>SELECT pg_notify(@c, @p)</c> per payload in one batch, on a pooled data source per database.</summary>
internal sealed class NpgsqlNotifySender : IDisposable
{
    private readonly ConcurrentDictionary<string, NpgsqlDataSource> _sources = new();

    public void Dispose()
    {
        foreach (var source in _sources.Values)
        {
            source.Dispose();
        }

        _sources.Clear();
    }

    public async Task SendAsync(string connectionString, string channel, IReadOnlyList<string> payloads, CancellationToken cancellationToken)
    {
        var source = _sources.GetOrAdd(connectionString, static cs =>
            new NpgsqlDataSourceBuilder(new NpgsqlConnectionStringBuilder(cs) { ApplicationName = "bjarnoy-push-send" }.ConnectionString).Build());

        await using var connection = await source.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var batch = new NpgsqlBatch(connection);
        foreach (var payload in payloads)
        {
            var command = new NpgsqlBatchCommand("SELECT pg_notify(@c, @p)");
            command.Parameters.AddWithValue("c", channel);
            command.Parameters.AddWithValue("p", payload);
            batch.BatchCommands.Add(command);
        }

        await batch.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
