using System.Net;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.TestSupport;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Two API nodes on one database with <c>Push:Bus=PgNotify</c>: what node A writes reaches the event stream and the due
/// schedulers' nudges of node B (<c>docs/plans/push-channel-phase4.md</c>).
/// </summary>
public sealed class PushMultiNodeTests : IAsyncLifetime
{
    private readonly BjarnoyApiFactory _a = BjarnoyApiFactory.Create();
    private BjarnoyApiFactory _b = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _a.PushBus = PushBusMode.PgNotify;
        await _a.MigrateAsync(Ct);
        _b = BjarnoyApiFactory.PostgreSql(_a.ConnectionString);
        _b.PushBus = PushBusMode.PgNotify;

        // LISTEN must be in place on both nodes before anything is published: a NOTIFY sent earlier is not heard.
        foreach (var node in new[] { _a, _b })
        {
            var state = node.Services.GetRequiredService<PushBusState>();
            var deadline = DateTime.UtcNow.AddSeconds(20);
            while (state.DownSince is not null)
            {
                Assert.True(DateTime.UtcNow < deadline, "the push listener did not connect");
                await Task.Delay(20, Ct);
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _b.DisposeAsync();
        await _a.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..24];

    /// <summary>Founds a settlement for <paramref name="ownerId"/> through node A's API, which publishes the write's events.</summary>
    private async Task FoundThroughAAsync(Guid worldId, string ownerId)
    {
        using var client = _a.CreateClient();
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];
        (await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", ownerId), Ct)).EnsureSuccessStatusCode();
    }

    private static async Task<string?> NextEventAsync(StreamReader reader, CancellationToken ct)
    {
        string? name = null;
        while (await reader.ReadLineAsync(ct) is { } line)
        {
            if (line.StartsWith("event:", StringComparison.Ordinal))
            {
                name = line["event:".Length..].Trim();
            }
            else if (line.Length == 0 && name is not null)
            {
                return name;
            }
        }

        return null;
    }

    [Fact]
    public async Task A_write_on_node_A_reaches_an_event_stream_open_on_node_B()
    {
        var world = await _a.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var ownerId = Unique("owner");
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        cts.CancelAfter(TimeSpan.FromSeconds(30));

        using var client = _b.CreateClient();
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        using var response = await client.GetAsync($"/api/v1/worlds/{world.Id}/events", HttpCompletionOption.ResponseHeadersRead, cts.Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cts.Token));
        Assert.Equal("resync", await NextEventAsync(reader, cts.Token));

        _a.Events.Clear();
        await FoundThroughAAsync(world.Id, ownerId);

        // Everything node A published for this owner or for the whole world arrives on node B's stream.
        var expected = _a.Events.KindsFor(world.Id, ownerId).Concat(_a.Events.BroadcastsIn(world.Id))
            .Select(PushKindNames.ToWire).ToHashSet();
        Assert.NotEmpty(expected);
        var seen = new HashSet<string>();
        while (!expected.IsSubsetOf(seen))
        {
            seen.Add((await NextEventAsync(reader, cts.Token))!);
        }
    }

    [Fact]
    public async Task A_write_on_node_A_nudges_the_due_schedulers_of_node_B()
    {
        var world = await _a.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var ownerId = Unique("owner");
        using var nudges = _b.Services.GetRequiredService<DueNudges>().Subscribe();

        await FoundThroughAAsync(world.Id, ownerId);

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        cts.CancelAfter(TimeSpan.FromSeconds(30));
        await nudges.WaitAsync(cts.Token);
        var nudge = nudges.Drain().Single(n => n.WorldId == world.Id);
        Assert.True(nudge.FullWorld || nudge.Owners.Contains(ownerId));
    }

    [Fact]
    public async Task A_listener_that_could_not_reconnect_at_once_retries_on_real_time_although_the_application_clock_is_fake()
    {
        var state = _b.Services.GetRequiredService<PushBusState>();
        var database = new NpgsqlConnectionStringBuilder(_a.ConnectionString).Database!;

        // The maintenance database: connections to a database can only be disallowed from another one.
        await using var admin = new NpgsqlConnection(new NpgsqlConnectionStringBuilder(_a.ConnectionString) { Database = "postgres", Pooling = false }.ConnectionString);
        await admin.OpenAsync(Ct);

        // No new connection is accepted: the listener's first retry is immediate and fails, the next one waits out a backoff.
        await ExecuteAsync(admin, $"ALTER DATABASE \"{database}\" WITH ALLOW_CONNECTIONS false");
        try
        {
            await ExecuteAsync(admin, $"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'bjarnoy-push-listen' AND datname = '{database}'");
            await Task.Delay(500, Ct);
            Assert.NotNull(state.DownSince);
        }
        finally
        {
            await ExecuteAsync(admin, $"ALTER DATABASE \"{database}\" WITH ALLOW_CONNECTIONS true");
        }

        var deadline = DateTime.UtcNow.AddSeconds(20);
        while (state.DownSince is not null)
        {
            Assert.True(DateTime.UtcNow < deadline, "the listener did not reconnect: its backoff never elapsed");
            await Task.Delay(50, Ct);
        }
    }

    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = sql;
        await command.ExecuteNonQueryAsync(Ct);
    }
}
