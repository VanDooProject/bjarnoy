using Bjarnoy.Infrastructure.Scheduling;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// Holds a dedicated connection per database that <c>LISTEN</c>s on the push channel and runs what arrives through the node's
/// <see cref="InProcessEventBus"/>. When the connection fails it reconnects with a backoff; once LISTEN is back after a failure,
/// events may have been missed, so every local stream gets a <see cref="PushKind.Resync"/> and the schedulers rescan every world.
/// </summary>
/// <remarks>The connection must be direct or session-pooled: LISTEN does not survive a transaction-pooling PgBouncer.</remarks>
public sealed class PgNotifyListener : BackgroundService
{
    private readonly IPushDatabases _databases;
    private readonly InProcessEventBus _local;
    private readonly DueNudges _nudges;
    private readonly PushBusState _state;
    private readonly TimeProvider _time;
    private readonly ILogger<PgNotifyListener> _logger;
    private readonly string _channel;

    public PgNotifyListener(
        IPushDatabases databases,
        InProcessEventBus local,
        DueNudges nudges,
        PushBusState state,
        IOptions<PushBusOptions> options,
        TimeProvider time,
        ILogger<PgNotifyListener> logger)
    {
        _databases = databases;
        _local = local;
        _nudges = nudges;
        _state = state;
        _time = time;
        _logger = logger;
        _channel = options.Value.Channel;

        // Down from the start until the first LISTEN succeeds.
        foreach (var _ in databases.ListenConnectionStrings)
        {
            state.Register();
        }
    }

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Task.WhenAll(_databases.ListenConnectionStrings.Select(cs => ListenAsync(cs, stoppingToken)));

    private async Task ListenAsync(string connectionString, CancellationToken stoppingToken)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString)
        {
            Pooling = false,
            ApplicationName = "bjarnoy-push-listen",
            KeepAlive = 15,
        };

        var attempt = 0;
        var connectedBefore = false;
        while (!stoppingToken.IsCancellationRequested)
        {
            var up = false;
            try
            {
                await using var connection = new NpgsqlConnection(builder.ConnectionString);
                connection.Notification += (_, e) => OnNotification(e.Payload);
                await connection.OpenAsync(stoppingToken).ConfigureAwait(false);
                await using (var listen = connection.CreateCommand())
                {
                    listen.CommandText = $"LISTEN \"{_channel.Replace("\"", "\"\"", StringComparison.Ordinal)}\"";
                    await listen.ExecuteNonQueryAsync(stoppingToken).ConfigureAwait(false);
                }

                // Anything committed before this LISTEN took hold (while the node started, or while the connection was down) was not
                // heard: streams and schedulers catch up first, the listener counts as connected afterwards.
                if (connectedBefore)
                {
                    PushMetrics.Reconnected();
                    _logger.LogWarning("Push listener is connected again; resyncing the local streams and schedulers.");
                }

                connectedBefore = true;
                SignalGap();
                up = true;
                _state.SetConnected(connectionString, true);
                PushMetrics.ListenerUp();
                attempt = 0;

                while (!stoppingToken.IsCancellationRequested)
                {
                    await connection.WaitAsync(stoppingToken).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Push listener lost its connection; reconnecting.");
            }
            finally
            {
                if (up)
                {
                    PushMetrics.ListenerDown();
                }

                _state.SetConnected(connectionString, false);
            }

            try
            {
                await Task.Delay(PushBackoff.For(attempt++), _time, stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
        }
    }

    /// <summary>
    /// Events may have been missed: the schedulers rescan every world and every local stream gets a <see cref="PushKind.Resync"/>.
    /// Nudge first, then resync, the order <see cref="InProcessEventBus.Publish"/> uses for a resync broadcast, so a client that
    /// reacts to the resync finds the nudge already queued.
    /// </summary>
    private void SignalGap()
    {
        _nudges.NotifyAllWorlds();
        _local.ResyncAll();
    }

    /// <summary>Runs one received payload through the local bus. Never throws: it runs inside the connection's read loop.</summary>
    internal void OnNotification(string payload)
    {
        try
        {
            if (PushNotifyPayload.TryDecode(payload, out var worlds) is not { } decoded)
            {
                Reject(worlds);
                return;
            }

            PushMetrics.Received(
                string.Equals(decoded.Node, _state.NodeId, StringComparison.Ordinal),
                Math.Max(0, _time.GetUtcNow().ToUnixTimeMilliseconds() - decoded.UnixMs));
            foreach (var pushEvent in decoded.Events)
            {
                _local.Publish(pushEvent);
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Handling a push notification failed.");
        }
    }

    /// <summary>A payload this node cannot read: whatever it announced is unknown, so the worlds it names (all, if none) resync.</summary>
    private void Reject(IReadOnlyList<Guid> worlds)
    {
        PushMetrics.Rejected();
        _logger.LogWarning("Rejected an unreadable push payload; resyncing {Scope}.", worlds.Count == 0 ? "all worlds" : "its worlds");
        if (worlds.Count == 0)
        {
            SignalGap();
            return;
        }

        foreach (var world in worlds)
        {
            // A world broadcast resync also nudges the schedulers for the whole world.
            _local.Publish(new PushEvent(world, null, PushKind.Resync));
        }
    }
}
