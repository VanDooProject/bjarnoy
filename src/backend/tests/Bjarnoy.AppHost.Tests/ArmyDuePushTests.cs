using System.Net.Http.Headers;
using System.Net.Http.Json;
using Aspire.Hosting;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// An army that lands is settled by the army scheduler and pushed to both players without anyone reading it: the defender
/// holds only the SSE stream open and makes no REST call, yet is told about its settlement, its armies and the report.
/// </summary>
public class ArmyDuePushTests(AppHostFixture fixture)
{
    /// <summary>How long after landing the defender's stream may take to name every change (scheduler tick plus nudge interval, with margin).</summary>
    private static readonly TimeSpan PushDeadline = TimeSpan.FromSeconds(20);

    /// <summary>How long the edit's own events may take to reach a stream after the edit returned.</summary>
    private static readonly TimeSpan EditSettle = TimeSpan.FromSeconds(1);

    [Fact]
    public async Task A_landing_army_is_settled_and_pushed_to_attacker_and_defender_without_any_request()
    {
        var cancellationToken = new CancellationTokenSource(TimeSpan.FromMinutes(6)).Token;

        await fixture.ResetAsync(cancellationToken);
        var app = fixture.App;

        using var apiClient = app.CreateHttpClient("api");
        using var adminHttpClient = await LiveFrontendTestHelpers.LoginAsAdminAsync(app, fixture.ResourceNotifications, cancellationToken);

        var world = Assert.Single(
            (await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken))!);
        var (islandId, playerStart, rivalStart) =
            await RivalIslandWorld.ReseedAsync(apiClient, adminHttpClient, world, cancellationToken);

        var playerOwnerId = $"player_{Guid.NewGuid():N}";
        var rivalOwnerId = $"player_{Guid.NewGuid():N}";
        using var playerHttpClient = app.CreateHttpClient("api");
        using var rivalHttpClient = app.CreateHttpClient("api");

        var playerFound = await playerHttpClient.PostAsJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, playerStart.Q, playerStart.R, "Playertown", "Attacker", playerOwnerId),
            cancellationToken);
        playerFound.EnsureSuccessStatusCode();
        var playerSettlement = (await playerFound.Content.ReadFromJsonAsync<SettlementResponse>(cancellationToken))!;

        var rivalFound = await rivalHttpClient.PostAsJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, rivalStart.Q, rivalStart.R, "Rivaltown", "Defender", rivalOwnerId),
            cancellationToken);
        rivalFound.EnsureSuccessStatusCode();
        var rivalSettlement = (await rivalFound.Content.ReadFromJsonAsync<SettlementResponse>(cancellationToken))!;

        // The defender registers, claiming its settlement: players without an account never fight each other.
        var register = await rivalHttpClient.PostAsJsonAsync(
            "/api/v1/auth/register",
            new RegisterRequest($"rival{Guid.NewGuid():N}"[..20], "rival-password-1", rivalOwnerId),
            cancellationToken);
        register.EnsureSuccessStatusCode();
        var auth = (await register.Content.ReadFromJsonAsync<AuthResponse>(cancellationToken))!;
        rivalHttpClient.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        rivalHttpClient.DefaultRequestHeaders.Add("X-Owner-Id", rivalOwnerId);
        playerHttpClient.DefaultRequestHeaders.Add("X-Owner-Id", playerOwnerId);

        (await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 50.0 },
            cancellationToken)).EnsureSuccessStatusCode();
        (await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/settlements/{playerSettlement.Id}/garrison",
            new AdjustGarrisonRequest("spearman", new HexPointRequest(playerSettlement.Q, playerSettlement.R), 10),
            cancellationToken)).EnsureSuccessStatusCode();

        var dispatch = await playerHttpClient.PostAsJsonAsync(
            $"/api/v1/settlements/{playerSettlement.Id}/armies",
            new DispatchArmyRequest(
                From: [new(new HexPointRequest(playerSettlement.Q, playerSettlement.R), [new UnitCountRequest("spearman", 10)])],
                Waypoints: null,
                Destination: null,
                Provisions: 50,
                Mission: "attack",
                TargetSettlementId: rivalSettlement.Id),
            cancellationToken);
        Assert.Equal(System.Net.HttpStatusCode.Created, dispatch.StatusCode);
        var army = (await dispatch.Content.ReadFromJsonAsync<ArmyResponse>(cancellationToken))!;

        // Both players only listen from here on: the streams are opened before the army lands and no REST call follows.
        using var defenderStream = await EventStream.OpenAsync(app, world.Id, rivalHttpClient.DefaultRequestHeaders, cancellationToken);
        using var attackerStream = await EventStream.OpenAsync(app, world.Id, playerHttpClient.DefaultRequestHeaders, cancellationToken);
        await defenderStream.WaitForAsync(["resync"], PushDeadline, cancellationToken);
        await attackerStream.WaitForAsync(["resync"], PushDeadline, cancellationToken);

        // Landing 0.1 game minutes (six seconds) from now leaves time to tell the edit's own events apart from the battle's.
        (await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/armies/{army.Id}",
            new AdminEditArmyRequest(ArriveInMinutes: 0.1),
            cancellationToken)).EnsureSuccessStatusCode();

        // The edit's own save already told the streams about the army (and, for the defender, its settlement and armies): forget that.
        await attackerStream.WaitForAsync(["armies"], PushDeadline, cancellationToken);
        await Task.Delay(EditSettle, cancellationToken);
        defenderStream.Clear();
        attackerStream.Clear();

        // Only the battle can produce a report; what the landing changes for the defender's realm must come after it was cleared.
        await defenderStream.WaitForAsync(["reports"], PushDeadline, cancellationToken);
        await attackerStream.WaitForAsync(["reports"], PushDeadline, cancellationToken);
        await defenderStream.WaitForAsync(["settlement", "armies"], PushDeadline, cancellationToken);
        await attackerStream.WaitForAsync(["armies"], PushDeadline, cancellationToken);

        // The push is not the only thing that has to be true: one read at the end shows the defender the battle it was told about.
        var reports = await rivalHttpClient.GetFromJsonAsync<BattleReportResponse[]>(
            $"/api/v1/worlds/{world.Id}/reports", cancellationToken);
        var report = Assert.Single(reports!);
        Assert.Equal("attacker", report.Winner);
        Assert.Equal(rivalSettlement.Id, report.DefenderSettlementId);
    }

    /// <summary>One open <c>GET /worlds/{id}/events</c> stream on a raw client, collecting the event names it receives.</summary>
    private sealed class EventStream : IDisposable
    {
        private readonly HttpClient _client;
        private readonly HttpResponseMessage _response;
        private readonly StreamReader _reader;
        private readonly HashSet<string> _seen = [];
        private readonly List<string> _timeline = [];
        private readonly System.Diagnostics.Stopwatch _clock = System.Diagnostics.Stopwatch.StartNew();
        private readonly Task _pump;
        private readonly CancellationTokenSource _stop = new();

        private EventStream(HttpClient client, HttpResponseMessage response, StreamReader reader)
        {
            _client = client;
            _response = response;
            _reader = reader;
            _pump = Task.Run(PumpAsync);
        }

        public static async Task<EventStream> OpenAsync(
            DistributedApplication app, Guid worldId, HttpRequestHeaders headers, CancellationToken cancellationToken)
        {
            // A separate client with no timeout: the stream is meant to stay open.
            var client = app.CreateHttpClient("api");
            client.Timeout = Timeout.InfiniteTimeSpan;
            var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/worlds/{worldId}/events");
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
            request.Headers.Authorization = headers.Authorization;
            if (headers.TryGetValues("X-Owner-Id", out var owner))
            {
                request.Headers.Add("X-Owner-Id", owner);
            }

            var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            response.EnsureSuccessStatusCode();
            var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellationToken));
            return new EventStream(client, response, reader);
        }

        private async Task PumpAsync()
        {
            try
            {
                while (await _reader.ReadLineAsync(_stop.Token) is { } line)
                {
                    if (line.StartsWith("event:", StringComparison.Ordinal))
                    {
                        lock (_seen)
                        {
                            _seen.Add(line["event:".Length..].Trim());
                            _timeline.Add($"{_clock.Elapsed.TotalSeconds:0.0}s {line["event:".Length..].Trim()}");
                        }
                    }
                }
            }
            catch (OperationCanceledException)
            {
            }
            catch (IOException)
            {
            }
        }

        private string[] Timeline()
        {
            lock (_seen)
            {
                return [.. _timeline];
            }
        }

        /// <summary>Forgets what the stream has named so far.</summary>
        public void Clear()
        {
            lock (_seen)
            {
                _seen.Clear();
            }
        }

        /// <summary>Waits until every named event has arrived on this stream at least once.</summary>
        public async Task WaitForAsync(string[] names, TimeSpan timeout, CancellationToken cancellationToken)
        {
            using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            limit.CancelAfter(timeout);
            while (true)
            {
                string[] snapshot;
                lock (_seen)
                {
                    snapshot = [.. _seen];
                }

                if (names.All(snapshot.Contains))
                {
                    return;
                }

                try
                {
                    await Task.Delay(200, limit.Token);
                }
                catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                {
                    Assert.Fail($"Within {timeout.TotalSeconds:0} s the stream named [{string.Join(", ", snapshot)}], missing [{string.Join(", ", names.Except(snapshot))}]. Timeline at {_clock.Elapsed.TotalSeconds:0.0}s: {string.Join("; ", Timeline())}.");
                }
            }
        }

        public void Dispose()
        {
            _stop.Cancel();
            _response.Dispose();
            _client.Dispose();
            _stop.Dispose();
        }
    }
}
