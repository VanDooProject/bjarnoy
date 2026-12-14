using System.Collections.Concurrent;
using System.Text;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.TestSupport;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Npgsql;

namespace Bjarnoy.Infrastructure.Tests.Push;

/// <summary>
/// The pg_notify bus on a real database: two nodes (each its own local bus, sender and listener) share one database, as two API
/// replicas do. Every event, the publisher's own included, reaches the streams of every node through LISTEN.
/// </summary>
public sealed class PgNotifyEventBusTests : IAsyncLifetime
{
    private static readonly Guid World = Guid.CreateVersion7();
    private static readonly Guid OtherWorld = Guid.CreateVersion7();

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly List<Node> _nodes = [];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public PgNotifyEventBusTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
    }

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;

    public async ValueTask DisposeAsync()
    {
        foreach (var node in _nodes)
        {
            await node.DisposeAsync();
        }

        NpgsqlConnection.ClearAllPools();
        _postgres.DropDatabase(_connectionString);
        GC.SuppressFinalize(this);
    }

    private Node CreateNode(TimeProvider? time = null)
    {
        var node = new Node(_connectionString, time ?? TimeProvider.System);
        _nodes.Add(node);
        return node;
    }

    private async Task<Node> StartNodeAsync(TimeProvider? time = null)
    {
        var node = CreateNode(time);
        await node.StartAsync(Ct);
        return node;
    }

    private sealed class Node : IAsyncDisposable
    {
        public Node(string connectionString, TimeProvider time)
        {
            var options = Options.Create(new PushBusOptions());
            Nudges = new DueNudges();
            Local = new InProcessEventBus(time, Nudges, countPublished: false);
            State = new PushBusState(time);
            var databases = new SinglePushDatabase(connectionString);
            Sender = new PgNotifySender(databases, State, options, time, NullLogger<PgNotifySender>.Instance);
            Listener = new PgNotifyListener(databases, Local, Nudges, State, options, time, NullLogger<PgNotifyListener>.Instance);
            Bus = new PgNotifyEventBus(Local, Sender);
        }

        public DueNudges Nudges { get; }

        public InProcessEventBus Local { get; }

        public PushBusState State { get; }

        public PgNotifySender Sender { get; }

        public PgNotifyListener Listener { get; }

        public PgNotifyEventBus Bus { get; }

        public async Task StartAsync(CancellationToken cancellationToken)
        {
            await Sender.StartAsync(cancellationToken);
            await Listener.StartAsync(cancellationToken);

            // LISTEN must be in place before a test publishes: a NOTIFY sent earlier is simply not heard.
            await Until(() => State.DownSince is null, "the listener to connect");
        }

        public Received Subscribe(Guid world, string owner, params Guid[] islands) => new(Local.Subscribe(world, owner, islands.ToHashSet()));

        public async ValueTask DisposeAsync()
        {
            await Sender.StopAsync(CancellationToken.None);
            await Listener.StopAsync(CancellationToken.None);
            Sender.Dispose();
            Listener.Dispose();
        }
    }

    /// <summary>What one subscription has been handed so far.</summary>
    private sealed class Received : IDisposable
    {
        private readonly IEventSubscription _subscription;
        private readonly ConcurrentQueue<PushEvent> _events = new();

        public Received(IEventSubscription subscription)
        {
            _subscription = subscription;
            _ = Task.Run(async () =>
            {
                try
                {
                    await foreach (var e in subscription.ReadAllAsync(CancellationToken.None))
                    {
                        _events.Enqueue(e);
                    }
                }
                catch (OperationCanceledException)
                {
                    // Closed.
                }
            });
        }

        public IReadOnlyList<PushEvent> Events => [.. _events];

        public IReadOnlyList<PushKind> Kinds => [.. _events.Select(e => e.Kind)];

        public void Dispose() => _subscription.Dispose();
    }

    private static async Task Until(Func<bool> condition, string what)
    {
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (!condition())
        {
            if (DateTime.UtcNow > deadline)
            {
                Assert.Fail($"Timed out waiting for {what}.");
            }

            await Task.Delay(20, Ct);
        }
    }

    [Fact]
    public async Task An_event_reaches_the_subscriber_on_the_publishing_node_and_on_the_other_node_exactly_once()
    {
        var a = await StartNodeAsync();
        var b = await StartNodeAsync();
        using var onA = a.Subscribe(World, "ulf");
        using var onB = b.Subscribe(World, "ulf");

        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));
        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Armies));

        await Until(() => onA.Events.Count >= 2 && onB.Events.Count >= 2, "both nodes to hear both events");
        await Task.Delay(300, Ct);
        Assert.Equal([PushKind.Settlement, PushKind.Armies], onA.Kinds);
        Assert.Equal([PushKind.Settlement, PushKind.Armies], onB.Kinds);
    }

    [Fact]
    public async Task Publishing_does_not_deliver_locally_before_the_notification_comes_back()
    {
        var a = await StartNodeAsync();
        using var onA = a.Subscribe(World, "ulf");

        // The listener of A is stopped: nothing is delivered although A published, so the only path is LISTEN.
        await a.Listener.StopAsync(Ct);
        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));
        await Task.Delay(500, Ct);

        Assert.Empty(onA.Events);
    }

    [Fact]
    public async Task Events_go_to_their_owner_a_broadcast_to_the_whole_world_and_nothing_to_other_worlds()
    {
        var a = await StartNodeAsync();
        var b = await StartNodeAsync();
        using var ulf = b.Subscribe(World, "ulf");
        using var sigrid = b.Subscribe(World, "sigrid");
        using var elsewhere = b.Subscribe(OtherWorld, "ulf");

        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));
        a.Bus.Publish(new PushEvent(World, null, PushKind.Trade));
        a.Bus.Publish(new PushEvent(World, "sigrid", PushKind.Reports));

        await Until(() => ulf.Events.Count >= 2 && sigrid.Events.Count >= 2, "the events to arrive");
        await Task.Delay(300, Ct);
        Assert.Equal([PushKind.Settlement, PushKind.Trade], ulf.Kinds);
        Assert.Equal([PushKind.Trade, PushKind.Reports], sigrid.Kinds);
        Assert.Empty(elsewhere.Events);
    }

    [Fact]
    public async Task A_throttled_event_published_on_several_nodes_reaches_a_stream_once_leading_and_once_trailing()
    {
        var time = new FakeTimeProvider();
        var a = await StartNodeAsync(time);
        var b = await StartNodeAsync(time);
        using var onB = b.Subscribe(World, "ulf");

        for (var i = 0; i < 5; i++)
        {
            a.Bus.Publish(new PushEvent(World, "ulf", PushKind.ForeignArmies));
            b.Bus.Publish(new PushEvent(World, "ulf", PushKind.ForeignArmies));
        }

        // Each node's sender keeps its order, so once the markers are in, the army events before them are in too.
        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Fog));
        b.Bus.Publish(new PushEvent(World, "ulf", PushKind.Fog));
        await Until(() => onB.Kinds.Count(k => k == PushKind.Fog) == 2, "the markers to arrive");

        time.Advance(InProcessEventBus.ForeignArmiesWindow);
        await Task.Delay(300, Ct);
        Assert.Equal(2, onB.Kinds.Count(k => k == PushKind.ForeignArmies));
    }

    [Fact]
    public async Task Events_nudge_the_schedulers_of_every_node_unless_the_publisher_said_not_to()
    {
        var a = await StartNodeAsync();
        var b = await StartNodeAsync();
        using var onB = b.Subscribe(World, "marker");
        using var nudgesOnB = b.Nudges.Subscribe();

        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));
        a.Bus.Publish(new PushEvent(World, "quiet", PushKind.Settlement, Nudge: false));
        a.Bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements));
        a.Bus.Publish(new PushEvent(World, "marker", PushKind.Fog));
        await Until(() => onB.Kinds.Contains(PushKind.Fog), "the events to arrive");

        var nudge = Assert.Single(nudgesOnB.Drain());
        Assert.Equal(World, nudge.WorldId);
        Assert.False(nudge.FullWorld);
        Assert.Equal(["ulf"], nudge.Owners);

        // A whole-world broadcast (camps) makes the schedulers rescan the world.
        a.Bus.Publish(new PushEvent(World, null, PushKind.Camps));
        await Until(() => onB.Kinds.Contains(PushKind.Camps), "the camps broadcast to arrive");
        Assert.True(Assert.Single(nudgesOnB.Drain()).FullWorld);
    }

    [Fact]
    public async Task After_the_listener_lost_its_connection_streams_get_a_resync_and_the_schedulers_rescan_every_world_and_later_events_still_arrive()
    {
        var a = await StartNodeAsync();
        var b = await StartNodeAsync();
        using var onB = b.Subscribe(World, "ulf");
        using var nudgesOnB = b.Nudges.Subscribe();
        Assert.DoesNotContain(PushKind.Resync, onB.Kinds);

        await TerminateListenersAsync();

        await Until(() => onB.Kinds.Contains(PushKind.Resync), "the resync after the reconnect");
        nudgesOnB.Drain(out var allWorlds);
        Assert.True(allWorlds);

        a.Bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));
        await Until(() => onB.Kinds.Contains(PushKind.Settlement), "an event after the reconnect");
    }

    [Fact]
    public async Task A_stream_opened_before_the_first_LISTEN_gets_a_resync_and_the_schedulers_rescan_every_world_once_it_succeeds()
    {
        var node = CreateNode();
        using var stream = node.Subscribe(World, "ulf");
        using var nudges = node.Nudges.Subscribe();
        Assert.Empty(stream.Events);

        await node.StartAsync(Ct);

        // The nudge is queued before the stream hears the resync, so whoever reacts to the resync finds it.
        await Until(() => stream.Kinds.Contains(PushKind.Resync), "the resync after the first LISTEN");
        nudges.Drain(out var allWorlds);
        Assert.True(allWorlds);
    }

    private async Task TerminateListenersAsync()
    {
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(Ct);
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = 'bjarnoy-push-listen' AND datname = current_database()";
        Assert.True((long)(await command.ExecuteScalarAsync(Ct))! >= 2);
    }

    [Fact]
    public async Task A_batch_larger_than_one_notification_arrives_complete()
    {
        var a = await StartNodeAsync();
        var b = await StartNodeAsync();
        using var last = b.Subscribe(World, "owner-399");
        using var nudgesOnB = b.Nudges.Subscribe();

        for (var i = 0; i < 400; i++)
        {
            a.Bus.Publish(new PushEvent(World, $"owner-{i}", PushKind.Settlement));
        }

        await Until(() => last.Events.Count == 1, "the last event to arrive");
        var nudged = new HashSet<string>();
        await Until(
            () =>
            {
                foreach (var nudge in nudgesOnB.Drain())
                {
                    nudged.UnionWith(nudge.Owners);
                }

                return nudged.Count == 400;
            },
            "the scheduler nudges of all 400 events");
    }

    [Fact]
    public async Task A_payload_of_an_unknown_version_resyncs_the_worlds_it_names_and_rescans_them()
    {
        var b = await StartNodeAsync();
        using var named = b.Subscribe(World, "ulf");
        using var other = b.Subscribe(OtherWorld, "ulf");
        using var nudgesOnB = b.Nudges.Subscribe();

        await NotifyAsync($$"""{"v":2,"n":"x","t":1,"e":[["{{World}}",null,"settlement",1]]}""");

        await Until(() => named.Kinds.Contains(PushKind.Resync), "the resync");
        Assert.Empty(other.Events);
        var nudge = Assert.Single(nudgesOnB.Drain());
        Assert.Equal(World, nudge.WorldId);
        Assert.True(nudge.FullWorld);
    }

    [Fact]
    public async Task A_payload_that_cannot_be_read_resyncs_every_local_world_and_rescans_them_all()
    {
        var b = await StartNodeAsync();
        using var one = b.Subscribe(World, "ulf");
        using var two = b.Subscribe(OtherWorld, "ulf");
        using var nudgesOnB = b.Nudges.Subscribe();

        await NotifyAsync("not json at all");

        await Until(() => one.Kinds.Contains(PushKind.Resync) && two.Kinds.Contains(PushKind.Resync), "both worlds to resync");
        nudgesOnB.Drain(out var allWorlds);
        Assert.True(allWorlds);
    }

    private async Task NotifyAsync(string payload)
    {
        await using var connection = new NpgsqlConnection(_connectionString);
        await connection.OpenAsync(Ct);
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT pg_notify(@c, @p)";
        command.Parameters.AddWithValue("c", PushBusOptions.DefaultChannel);
        command.Parameters.AddWithValue("p", payload);
        await command.ExecuteNonQueryAsync(Ct);
    }

    [Fact]
    public void A_batch_is_split_into_payloads_below_the_limit_and_decodes_to_the_same_events_in_order()
    {
        var events = Enumerable.Range(0, 1000)
            .Select(i => new PushEvent(World, i % 7 == 0 ? null : $"owner-{i}-ä\"x", (PushKind)(i % 10), i % 3 != 0))
            .ToList();

        var payloads = PushNotifyPayload.Encode(events, "node0001", 1234);

        Assert.True(payloads.Count > 1);
        Assert.All(payloads, p => Assert.True(Encoding.UTF8.GetByteCount(p) < PushNotifyPayload.MaxBytes));
        var decoded = payloads.SelectMany(p => PushNotifyPayload.TryDecode(p, out _)!.Events).ToList();
        Assert.Equal(events, decoded);
        Assert.Equal("node0001", PushNotifyPayload.TryDecode(payloads[0], out _)!.Node);
    }

    [Fact]
    public void The_island_of_an_island_broadcast_survives_the_payload_round_trip_and_events_without_one_decode_without_one()
    {
        var island = Guid.CreateVersion7();
        var events = new List<PushEvent>
        {
            new(World, null, PushKind.WorldSettlements, true, island),
            new(World, null, PushKind.WorldSettlements),
            new(World, "ulf", PushKind.Settlement, false),
        };

        var payload = Assert.Single(PushNotifyPayload.Encode(events, "node0001", 1234));

        Assert.Equal(events, PushNotifyPayload.TryDecode(payload, out _)!.Events);
    }

    [Fact]
    public async Task An_island_broadcast_crosses_nodes_to_the_subscriptions_holding_the_island_only()
    {
        var a = await StartNodeAsync();
        var b = await StartNodeAsync();
        var island = Guid.CreateVersion7();
        using var holder = b.Subscribe(World, "ulf", island);
        using var other = b.Subscribe(World, "sigrid");

        a.Bus.Publish(new PushEvent(World, null, PushKind.WorldSettlements, IslandId: island));
        a.Bus.Publish(new PushEvent(World, null, PushKind.Trade));

        await Until(() => holder.Events.Count >= 2 && other.Events.Count >= 1, "the events to arrive");
        await Task.Delay(300, Ct);
        Assert.Equal([PushKind.WorldSettlements, PushKind.Trade], holder.Kinds);
        Assert.Equal([PushKind.Trade], other.Kinds);
    }

    [Fact]
    public async Task When_the_send_queue_overflows_the_dropped_worlds_get_one_resync_after_the_next_successful_send()
    {
        var time = new FakeTimeProvider();
        var failing = true;
        var sent = new ConcurrentQueue<PushEvent>();
        var firstSend = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        PushNotifySend send = (_, _, payloads, _) =>
        {
            firstSend.TrySetResult();
            if (failing)
            {
                throw new InvalidOperationException("database down");
            }

            foreach (var payload in payloads)
            {
                foreach (var e in PushNotifyPayload.TryDecode(payload, out _)!.Events)
                {
                    sent.Enqueue(e);
                }
            }

            return Task.CompletedTask;
        };

        var sender = new PgNotifySender(
            new SinglePushDatabase("Host=unused"), new PushBusState(time), Options.Create(new PushBusOptions()), time,
            NullLogger<PgNotifySender>.Instance, send);
        await sender.StartAsync(Ct);

        // The first event is taken and keeps failing; the queue behind it fills up and then overflows for the other worlds.
        var kept = Guid.CreateVersion7();
        var lostOne = Guid.CreateVersion7();
        var lostTwo = Guid.CreateVersion7();
        sender.Enqueue(new PushEvent(kept, "ulf", PushKind.Settlement));
        await firstSend.Task.WaitAsync(TimeSpan.FromSeconds(15), Ct);
        for (var i = 0; i < PgNotifySender.QueueCapacity; i++)
        {
            sender.Enqueue(new PushEvent(kept, "ulf", PushKind.Armies));
        }

        sender.Enqueue(new PushEvent(lostOne, "ulf", PushKind.Settlement));
        sender.Enqueue(new PushEvent(lostTwo, null, PushKind.Camps));
        sender.Enqueue(new PushEvent(lostOne, "sigrid", PushKind.Armies));

        failing = false;
        await Until(() =>
        {
            time.Advance(TimeSpan.FromMinutes(1));
            return sent.Count(e => e.Kind == PushKind.Resync) >= 2;
        }, "the resyncs of the lost worlds");

        await sender.StopAsync(Ct);
        var resyncs = sent.Where(e => e.Kind == PushKind.Resync).ToList();
        Assert.Equal(2, resyncs.Count);
        Assert.All(resyncs, r => Assert.True(r.OwnerId is null && r.Nudge));
        Assert.Equal(new HashSet<Guid> { lostOne, lostTwo }, resyncs.Select(r => r.WorldId).ToHashSet());
        Assert.Equal(PgNotifySender.QueueCapacity + 1, sent.Count(e => e.WorldId == kept));
    }

    [Fact]
    public async Task Disposing_the_sender_closes_its_pooled_send_connections()
    {
        var node = await StartNodeAsync();
        using var onNode = node.Subscribe(World, "ulf");
        node.Bus.Publish(new PushEvent(World, "ulf", PushKind.Settlement));
        await Until(() => onNode.Kinds.Contains(PushKind.Settlement), "the event to arrive");
        Assert.True(await SendConnectionsAsync() >= 1);

        await node.Sender.StopAsync(Ct);
        node.Sender.Dispose();

        await Until(() => SendConnectionsAsync().GetAwaiter().GetResult() == 0, "the send connections to close");
    }

    private async Task<long> SendConnectionsAsync()
    {
        await using var connection = new NpgsqlConnection(new NpgsqlConnectionStringBuilder(_connectionString) { Pooling = false }.ConnectionString);
        await connection.OpenAsync(Ct);
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'bjarnoy-push-send' AND datname = current_database()";
        return (long)(await command.ExecuteScalarAsync(Ct))!;
    }

    [Fact]
    public async Task On_shutdown_the_queue_is_flushed_and_the_worlds_that_lost_events_get_their_resync()
    {
        var time = new FakeTimeProvider();
        var failing = true;
        var sent = new ConcurrentQueue<PushEvent>();
        var firstSend = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        PushNotifySend send = (_, _, payloads, _) =>
        {
            firstSend.TrySetResult();
            if (failing)
            {
                throw new InvalidOperationException("database down");
            }

            foreach (var payload in payloads)
            {
                foreach (var e in PushNotifyPayload.TryDecode(payload, out _)!.Events)
                {
                    sent.Enqueue(e);
                }
            }

            return Task.CompletedTask;
        };

        var sender = new PgNotifySender(
            new SinglePushDatabase("Host=unused"), new PushBusState(time), Options.Create(new PushBusOptions()), time,
            NullLogger<PgNotifySender>.Instance, send);
        await sender.StartAsync(Ct);

        var kept = Guid.CreateVersion7();
        var lost = Guid.CreateVersion7();
        sender.Enqueue(new PushEvent(kept, "ulf", PushKind.Settlement));
        await firstSend.Task.WaitAsync(TimeSpan.FromSeconds(15), Ct);
        for (var i = 0; i < PgNotifySender.QueueCapacity; i++)
        {
            sender.Enqueue(new PushEvent(kept, "ulf", PushKind.Armies));
        }

        sender.Enqueue(new PushEvent(lost, "ulf", PushKind.Settlement));

        // The database is back, but the backoff has not elapsed: only the shutdown flush can send now.
        failing = false;
        await sender.StopAsync(Ct);

        Assert.Equal(PgNotifySender.QueueCapacity + 1, sent.Count(e => e.WorldId == kept));
        var resync = Assert.Single(sent, e => e.Kind == PushKind.Resync);
        Assert.Equal(lost, resync.WorldId);
        Assert.True(resync.OwnerId is null && resync.Nudge);
    }
}
