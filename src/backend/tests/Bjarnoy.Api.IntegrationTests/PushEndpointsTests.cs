using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.ApiKeys;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Api.Endpoints;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.TestSupport;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// <c>GET /api/v1/worlds/{id}/events</c>: who may open the stream, what it sends first, how events and pings reach it
/// and when it ends.
/// </summary>
public sealed class PushEndpointsTests : IAsyncLifetime
{
    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private HttpClient Client() => _factory.CreateClient();

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..24];

    private async Task<Guid> CreateWorldAsync() =>
        (await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct)).Id;

    private static Task<HttpResponseMessage> OpenAsync(HttpClient client, Guid worldId, CancellationToken ct) =>
        client.GetAsync($"/api/v1/worlds/{worldId}/events", HttpCompletionOption.ResponseHeadersRead, ct);

    /// <summary>Reads the stream's events one by one; each is its event name; the data of the last one read is in <see cref="LastData"/>.</summary>
    private sealed class EventReader(StreamReader reader)
    {
        public string LastData { get; private set; } = string.Empty;

        public async Task<string?> NextAsync(CancellationToken ct)
        {
            string? name = null;
            var data = string.Empty;
            while (await reader.ReadLineAsync(ct) is { } line)
            {
                if (line.StartsWith("event:", StringComparison.Ordinal))
                {
                    name = line["event:".Length..].Trim();
                }
                else if (line.StartsWith("data:", StringComparison.Ordinal))
                {
                    data = line["data:".Length..].Trim();
                }
                else if (line.Length == 0 && name is not null)
                {
                    LastData = data;
                    return name;
                }
            }

            return null;
        }

        public static async Task<EventReader> OpenAsync(HttpResponseMessage response, CancellationToken ct) =>
            new(new StreamReader(await response.Content.ReadAsStreamAsync(ct)));
    }

    private static async Task<T> WithinAsync<T>(Task<T> task, string what)
    {
        var finished = await Task.WhenAny(task, Task.Delay(TimeSpan.FromSeconds(20), Ct));
        Assert.True(finished == task, $"Timed out waiting for {what}.");
        return await task;
    }

    [Fact]
    public async Task A_missing_owner_header_is_a_400()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();

        using var response = await OpenAsync(client, worldId, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task A_realm_claimed_by_another_account_is_a_403_not_owner()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        var ownerId = Unique("owner");
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];
        (await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", ownerId), Ct)).EnsureSuccessStatusCode();
        (await client.PostJsonAsync("/api/v1/auth/register", new RegisterRequest(Unique("player"), "correct-horse-battery", ownerId), Ct))
            .EnsureSuccessStatusCode();

        // The realm now belongs to an account; a bare header id no longer opens its stream.
        using var stranger = Client();
        stranger.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        using var response = await OpenAsync(stranger, worldId, Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("not_owner", await response.ErrorCodeAsync(Ct));
    }

    [Fact]
    public async Task An_unknown_world_is_a_404()
    {
        using var client = Client();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));

        using var response = await OpenAsync(client, Guid.CreateVersion7(), Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task The_stream_has_event_stream_headers_a_proxy_does_not_transform_and_starts_with_a_resync()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using var response = await OpenAsync(client, worldId, cts.Token);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/event-stream", response.Content.Headers.ContentType?.MediaType);
        Assert.True(response.Headers.CacheControl?.NoCache);
        Assert.True(response.Headers.CacheControl?.NoTransform);
        Assert.False(response.Headers.CacheControl?.NoStore);
        Assert.Equal("no", Assert.Single(response.Headers.GetValues("X-Accel-Buffering")));
        var events = await EventReader.OpenAsync(response, cts.Token);
        Assert.Equal("resync", await WithinAsync(events.NextAsync(cts.Token), "the first event"));
        Assert.Equal(_factory.Time.GetUtcNow().ToUnixTimeMilliseconds().ToString(CultureInfo.InvariantCulture), events.LastData);
        await cts.CancelAsync();
    }

    [Fact]
    public async Task A_published_event_reaches_the_realm_it_is_for_and_not_another_realm()
    {
        using var client = Client();
        using var other = Client();
        var worldId = await CreateWorldAsync();
        var ownerId = Unique("owner");
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        other.DefaultRequestHeaders.Add("X-Owner-Id", Unique("other"));
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using var mine = await OpenAsync(client, worldId, cts.Token);
        using var theirs = await OpenAsync(other, worldId, cts.Token);
        var myEvents = await EventReader.OpenAsync(mine, cts.Token);
        var theirEvents = await EventReader.OpenAsync(theirs, cts.Token);
        Assert.Equal("resync", await WithinAsync(myEvents.NextAsync(cts.Token), "my resync"));
        Assert.Equal("resync", await WithinAsync(theirEvents.NextAsync(cts.Token), "their resync"));

        var bus = _factory.Services.GetRequiredService<IEventBus>();
        bus.Publish(new PushEvent(worldId, ownerId, PushKind.Armies));
        bus.Publish(new PushEvent(worldId, null, PushKind.Camps));

        Assert.Equal("armies", await WithinAsync(myEvents.NextAsync(cts.Token), "my armies event"));
        Assert.Equal("camps", await WithinAsync(myEvents.NextAsync(cts.Token), "my camps broadcast"));
        Assert.Equal("camps", await WithinAsync(theirEvents.NextAsync(cts.Token), "their camps broadcast"));
        await cts.CancelAsync();
    }

    [Fact]
    public async Task The_stream_holds_the_requested_islands_the_caller_has_seen_and_its_own_and_drops_unseen_ones()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        var ownerId = Unique("owner");
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        var islands = (await client.GetFullIslandsAsync(worldId, Ct))!.Where(i => i.StartPositions.Count > 0).Take(3).ToList();
        var (own, seen, unseen) = (islands[0], islands[1], islands[2]);
        var plot = own.StartPositions[0];
        (await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(own.Id, plot.Q, plot.R, "Bjornstad", "Ulf", ownerId), Ct)).EnsureSuccessStatusCode();
        var seenPlot = seen.StartPositions[0];
        await _factory.SeedExploredHexesAsync(worldId, ownerId, [new Bjarnoy.Domain.World.HexCoord(seenPlot.Q, seenPlot.R)], Ct);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        // What founding announced is out of the throttle window by now, so the events below go out at once.
        _factory.Time.Advance(InProcessEventBus.WorldSettlementsWindow + TimeSpan.FromSeconds(1));

        // Own island not asked for; a seen island and an unseen one asked for.
        using var response = await client.GetAsync(
            $"/api/v1/worlds/{worldId}/events?islands={seen.Id},{unseen.Id}", HttpCompletionOption.ResponseHeadersRead, cts.Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var events = await EventReader.OpenAsync(response, cts.Token);
        Assert.Equal("resync", await WithinAsync(events.NextAsync(cts.Token), "the resync"));

        var bus = _factory.Services.GetRequiredService<IEventBus>();
        bus.Publish(new PushEvent(worldId, null, PushKind.WorldSettlements, IslandId: unseen.Id));
        bus.Publish(new PushEvent(worldId, null, PushKind.WorldSettlements, IslandId: own.Id));
        bus.Publish(new PushEvent(worldId, null, PushKind.WorldSettlements, IslandId: seen.Id));
        bus.Publish(new PushEvent(worldId, null, PushKind.Reports));

        // The unseen island's event never arrives: the own and the seen island's do (the seen one may be held until the check is
        // done, so the reports marker can come before it), and nothing else.
        var received = new List<string?>();
        for (var i = 0; i < 3; i++)
        {
            received.Add(await WithinAsync(events.NextAsync(cts.Token), "an event"));
        }

        Assert.Equal(["reports", "worldSettlements", "worldSettlements"], received.Order(StringComparer.Ordinal));
        bus.Publish(new PushEvent(worldId, null, PushKind.Reports));
        Assert.Equal("reports", await WithinAsync(events.NextAsync(cts.Token), "the next world broadcast"));
        await cts.CancelAsync();
    }

    [Fact]
    public async Task The_first_resync_does_not_wait_for_the_seen_islands_check_and_island_events_are_held_until_it_is_done()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        var ownerId = Unique("owner");
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
        var islands = (await client.GetFullIslandsAsync(worldId, Ct))!.Where(i => i.StartPositions.Count > 0).Take(3).ToList();
        var (own, seen, unseen) = (islands[0], islands[1], islands[2]);
        var plot = own.StartPositions[0];
        (await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(own.Id, plot.Q, plot.R, "Bjornstad", "Ulf", ownerId), Ct)).EnsureSuccessStatusCode();
        var seenPlot = seen.StartPositions[0];
        await _factory.SeedExploredHexesAsync(worldId, ownerId, [new Bjarnoy.Domain.World.HexCoord(seenPlot.Q, seenPlot.R)], Ct);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        _factory.Time.Advance(InProcessEventBus.WorldSettlementsWindow + TimeSpan.FromSeconds(1));

        _factory.SeenIslandsReads.Arm();
        try
        {
            using var response = await client.GetAsync(
                $"/api/v1/worlds/{worldId}/events?islands={seen.Id},{unseen.Id}", HttpCompletionOption.ResponseHeadersRead, cts.Token);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var events = await EventReader.OpenAsync(response, cts.Token);

            // The check is held, yet the stream is open and has said resync.
            await _factory.SeenIslandsReads.Reached.WaitAsync(TimeSpan.FromSeconds(20), Ct);
            Assert.Equal("resync", await WithinAsync(events.NextAsync(cts.Token), "the resync"));

            // While it runs: the own island's event and a world broadcast are delivered, the requested islands' are held.
            var bus = _factory.Services.GetRequiredService<IEventBus>();
            bus.Publish(new PushEvent(worldId, null, PushKind.WorldSettlements, IslandId: seen.Id));
            bus.Publish(new PushEvent(worldId, null, PushKind.WorldSettlements, IslandId: unseen.Id));
            bus.Publish(new PushEvent(worldId, null, PushKind.WorldSettlements, IslandId: own.Id));
            bus.Publish(new PushEvent(worldId, null, PushKind.Reports));
            Assert.Equal("worldSettlements", await WithinAsync(events.NextAsync(cts.Token), "the own island's event"));
            Assert.Equal("reports", await WithinAsync(events.NextAsync(cts.Token), "the world broadcast"));

            // Once it is done, the seen island's held event arrives and the unseen island's is dropped.
            _factory.SeenIslandsReads.Release();
            Assert.Equal("worldSettlements", await WithinAsync(events.NextAsync(cts.Token), "the seen island's held event"));
            bus.Publish(new PushEvent(worldId, null, PushKind.Reports));
            Assert.Equal("reports", await WithinAsync(events.NextAsync(cts.Token), "the marker after the unseen island's event"));
            await cts.CancelAsync();
        }
        finally
        {
            _factory.SeenIslandsReads.Release();
        }
    }

    [Theory]
    [InlineData("not-a-guid")]
    [InlineData("00000000-0000-0000-0000-000000000001,")]
    public async Task A_malformed_islands_query_is_a_400(string islands)
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));

        using var response = await client.GetAsync(
            $"/api/v1/worlds/{worldId}/events?islands={islands}", HttpCompletionOption.ResponseHeadersRead, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task More_than_256_islands_in_the_query_is_a_400()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
        var many = string.Join(',', Enumerable.Range(0, IslandScope.MaxIslands + 1).Select(_ => Guid.CreateVersion7()));

        using var response = await client.GetAsync(
            $"/api/v1/worlds/{worldId}/events?islands={many}", HttpCompletionOption.ResponseHeadersRead, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task A_ping_follows_every_quiet_stretch_of_the_ping_interval()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using var response = await OpenAsync(client, worldId, cts.Token);
        var events = await EventReader.OpenAsync(response, cts.Token);
        Assert.Equal("resync", await WithinAsync(events.NextAsync(cts.Token), "the resync"));
        var resyncMs = long.Parse(events.LastData, CultureInfo.InvariantCulture);

        // The server arms its ping timer after the resync went out, so keep advancing until the ping arrives.
        var next = events.NextAsync(cts.Token);
        while (!next.IsCompleted)
        {
            _factory.Time.Advance(PushEndpoints.PingInterval);
            await Task.WhenAny(next, Task.Delay(50, Ct));
        }

        Assert.Equal("ping", await next);
        // The ping carries the server's clock, which has moved on from the resync's by at least the ping interval.
        var pingMs = long.Parse(events.LastData, CultureInfo.InvariantCulture);
        Assert.True(pingMs >= resyncMs + (long)PushEndpoints.PingInterval.TotalMilliseconds);
        await cts.CancelAsync();
    }

    [Fact]
    public async Task A_stream_opened_with_a_token_ends_when_the_token_expires()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        var auth = await (await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("player"), "correct-horse-battery", null), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using var response = await OpenAsync(client, worldId, cts.Token);
        var events = await EventReader.OpenAsync(response, cts.Token);
        Assert.Equal("resync", await WithinAsync(events.NextAsync(cts.Token), "the resync"));

        var next = events.NextAsync(cts.Token);
        _factory.Time.Advance(TimeSpan.FromHours(2));
        while (!next.IsCompleted)
        {
            await Task.WhenAny(next, Task.Delay(50, Ct));
        }

        // Pings may have gone out while the clock jumped; the stream must end after them.
        var last = await next;
        while (last is not null)
        {
            last = await WithinAsync(events.NextAsync(cts.Token), "the end of the stream");
        }

        await cts.CancelAsync();
    }

    [Fact]
    public async Task A_token_that_has_run_out_is_a_401_before_any_stream_starts()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        var auth = await (await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("player"), "correct-horse-battery", null), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));

        // Past `exp` but inside the validation's clock skew: authentication still lets the request through.
        _factory.Time.Advance(TimeSpan.FromMinutes(15) + TimeSpan.FromSeconds(10));
        using var response = await OpenAsync(client, worldId, Ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task A_stream_opened_with_an_api_key_ends_when_the_key_expires()
    {
        var harness = new ApiKeyHarness(_factory);
        var (admin, _, _) = await harness.CreateAdminAsync();
        var worldId = await CreateWorldAsync();
        var (_, playerId, _) = await harness.CreatePlayerAsync();
        _ = await harness.FoundSettlementAsync(worldId, playerId);
        var created = await harness.CreateKeyAsync(
            admin, ApiKeyHarness.Features(("settlements", ApiKeyAccess.Read)), playerId, lifetime: TimeSpan.FromMinutes(10));
        using var client = harness.KeyClient(created.Token);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using var response = await OpenAsync(client, worldId, cts.Token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var events = await EventReader.OpenAsync(response, cts.Token);
        Assert.Equal("resync", await WithinAsync(events.NextAsync(cts.Token), "the resync"));

        var next = events.NextAsync(cts.Token);
        _factory.Time.Advance(TimeSpan.FromMinutes(11));
        while (!next.IsCompleted)
        {
            await Task.WhenAny(next, Task.Delay(50, Ct));
        }

        var last = await next;
        while (last is not null)
        {
            last = await WithinAsync(events.NextAsync(cts.Token), "the end of the stream");
        }

        await cts.CancelAsync();
    }

    [Fact]
    public async Task A_sixth_stream_of_one_realm_is_refused_with_a_429_and_the_open_ones_stay()
    {
        using var client = Client();
        var worldId = await CreateWorldAsync();
        client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        var responses = new List<HttpResponseMessage>();
        var readers = new List<EventReader>();
        for (var i = 0; i < PushEndpoints.MaxStreamsPerRealm; i++)
        {
            var response = await OpenAsync(client, worldId, cts.Token);
            responses.Add(response);
            var reader = await EventReader.OpenAsync(response, cts.Token);
            readers.Add(reader);
            Assert.Equal("resync", await WithinAsync(reader.NextAsync(cts.Token), $"the resync of stream {i}"));
        }

        using var refused = await OpenAsync(client, worldId, cts.Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);

        // The oldest stream was not evicted: it still receives events.
        var bus = _factory.Services.GetRequiredService<IEventBus>();
        bus.Publish(new PushEvent(worldId, null, PushKind.Camps));
        Assert.Equal("camps", await WithinAsync(readers[0].NextAsync(cts.Token), "an event on the oldest stream"));

        // Closing one frees a place.
        responses[0].Dispose();
        HttpResponseMessage? reopened = null;
        for (var i = 0; i < 100 && reopened?.StatusCode != HttpStatusCode.OK; i++)
        {
            reopened?.Dispose();
            reopened = await OpenAsync(client, worldId, cts.Token);
            if (reopened.StatusCode != HttpStatusCode.OK)
            {
                await Task.Delay(50, Ct);
            }
        }

        Assert.Equal(HttpStatusCode.OK, reopened?.StatusCode);
        reopened?.Dispose();

        await cts.CancelAsync();
        foreach (var response in responses)
        {
            response.Dispose();
        }
    }

    [Fact]
    public async Task One_client_address_may_hold_a_limited_number_of_streams_across_realms()
    {
        var worldId = await CreateWorldAsync();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var responses = new List<HttpResponseMessage>();
        var clients = new List<HttpClient>();

        for (var i = 0; i < PushEndpoints.MaxStreamsPerAddress; i++)
        {
            var client = Client();
            clients.Add(client);
            client.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
            var response = await OpenAsync(client, worldId, cts.Token);
            responses.Add(response);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }

        using var another = Client();
        another.DefaultRequestHeaders.Add("X-Owner-Id", Unique("owner"));
        using var refused = await OpenAsync(another, worldId, cts.Token);
        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);

        await cts.CancelAsync();
        foreach (var response in responses)
        {
            response.Dispose();
        }

        foreach (var client in clients)
        {
            client.Dispose();
        }
    }
}
