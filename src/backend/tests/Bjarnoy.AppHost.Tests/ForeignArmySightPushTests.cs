using System.Net.Http.Headers;
using System.Net.Http.Json;
using Aspire.Hosting;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;
using Microsoft.Playwright;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// A foreign army that comes into a realm's sight is pushed to that realm's player (<c>docs/plans/push-channel-phase3.md</c>): the
/// defender holds only the SSE stream open and makes no REST call, yet is told <c>foreignArmies</c> by the army scheduler's sight items.
/// A page session on the live frontend, in turn, makes none of the requests the old live poll made while nothing happens.
/// </summary>
public class ForeignArmySightPushTests(AppHostFixture fixture)
{
    /// <summary>How long after the dispatch the defender's stream may take to name the army (scheduler tick plus nudge interval, with margin).</summary>
    private static readonly TimeSpan PushDeadline = TimeSpan.FromSeconds(20);

    /// <summary>Longer than two periods of the 4 s poll that used to run, so one that still ran would show.</summary>
    private static readonly TimeSpan QuietWindow = TimeSpan.FromSeconds(10);

    /// <summary>
    /// How long the page has to reach one <see cref="QuietWindow"/> without a formerly polled read. The load does not end at a fixed
    /// point: a busy main thread runs the first <c>resync</c>'s refetch, and the fog window's rerun behind it, seconds late, and the
    /// second founding above makes the server send a <c>camps</c> event once its 30 s throttle window ends. Each is a short burst,
    /// once; a poll never leaves a window this long free.
    /// </summary>
    private static readonly TimeSpan QuietDeadline = TimeSpan.FromSeconds(60);

    /// <summary>The reads the old live poll repeated every few seconds; a quiet page makes none of them again.</summary>
    private static readonly string[] FormerlyPolled = ["/armies", "/camps", "/settlements", "/fog-chunks", "/fog-overview"];

    [Fact]
    public async Task A_foreign_army_walking_into_sight_is_pushed_to_the_defender_and_an_idle_page_polls_nothing()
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

        // --- An idle page session: after its first load it asks the backend for none of the formerly polled reads ---
        var frontendUrl = app.GetEndpoint("frontend").ToString();
        using var playwright = await Playwright.CreateAsync();
        await using var browser = await playwright.Chromium.LaunchAsync();
        var page = await browser.NewPageAsync();
        var requests = new List<string>();
        page.Request += (_, request) =>
        {
            if (request.Method == "GET")
            {
                lock (requests)
                {
                    requests.Add(request.Url);
                }
            }
        };

        await page.AddInitScriptAsync($"""
            localStorage.setItem('bjarnoy.playerId', {System.Text.Json.JsonSerializer.Serialize(playerOwnerId)});
            localStorage.setItem('bjarnoy.settlementId', {System.Text.Json.JsonSerializer.Serialize(playerSettlement.Id.ToString())});
            localStorage.setItem('bjarnoy.onboardingComplete', '1');
            """);
        await page.GotoAsync($"{frontendUrl}settlement", new PageGotoOptions { Timeout = 120_000 });
        await page.Locator("canvas").WaitForAsync(new LocatorWaitForOptions { State = WaitForSelectorState.Visible, Timeout = 60_000 });

        List<string> Polled()
        {
            lock (requests)
            {
                return [.. requests.Where(url => url.Contains("/api/v1/", StringComparison.Ordinal) && FormerlyPolled.Any(path => url.Contains(path, StringComparison.Ordinal)))];
            }
        }

        // No wait for network idle here: the page holds its push stream open from the moment the renderer has framed the view, and
        // an open stream never lets the network go idle, so that wait only passed when the view framed after the art had loaded.
        // The stream's first event refetches everything shown: wait until that burst has started (a settlements or armies read after
        // the stream's open, which only the `resync` makes: the map page opens the stream once the renderer has framed the view, which
        // can be after the page's own first reads, and the fog window that camera asks for can be read before the `resync` lands).
        string[] resyncReads = ["/settlements", "/armies"];
        bool BurstStarted()
        {
            lock (requests)
            {
                var opened = requests.FindLastIndex(url => url.Contains($"/api/v1/worlds/{world.Id}/events", StringComparison.Ordinal));
                return opened >= 0 && requests.Skip(opened + 1).Any(url => url.Contains("/api/v1/", StringComparison.Ordinal) && resyncReads.Any(path => url.Contains(path, StringComparison.Ordinal)));
            }
        }

        var burstDeadline = DateTime.UtcNow + PushDeadline;
        while (!BurstStarted())
        {
            Assert.True(DateTime.UtcNow < burstDeadline, "The page's push stream never delivered its first refetch.");
            await Task.Delay(100, cancellationToken);
        }

        // From then on the page goes quiet: one QuietWindow passes without any formerly polled read. Reads that come late but once (the
        // burst's tail, a pushed event) only move the window's start; a poll would keep asking until the deadline.
        var burstStart = Polled().Count;
        var seen = burstStart;
        var quietSince = DateTime.UtcNow;
        var quietDeadline = DateTime.UtcNow + QuietDeadline;
        while (DateTime.UtcNow - quietSince < QuietWindow)
        {
            var late = Polled().Skip(burstStart).TakeLast(10);
            Assert.True(
                DateTime.UtcNow < quietDeadline,
                $"The idle page never went {QuietWindow.TotalSeconds:0} s without a formerly polled read; its last reads: {string.Join(", ", late)}.");
            await Task.Delay(200, cancellationToken);
            var now = Polled().Count;
            if (now != seen)
            {
                seen = now;
                quietSince = DateTime.UtcNow;
            }
        }

        // --- The attack walks into the defender's sight; the defender only listens ---
        (await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 50.0 },
            cancellationToken)).EnsureSuccessStatusCode();
        (await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/settlements/{playerSettlement.Id}/garrison",
            new AdjustGarrisonRequest("spearman", new HexPointRequest(playerSettlement.Q, playerSettlement.R), 10),
            cancellationToken)).EnsureSuccessStatusCode();

        using var defenderStream = await EventStream.OpenAsync(app, world.Id, rivalHttpClient.DefaultRequestHeaders, cancellationToken);
        await defenderStream.WaitForAsync(["resync"], PushDeadline, cancellationToken);
        defenderStream.Clear();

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

        // Landing at 35 % of the way's own duration from now puts the army 65 % along it: still outside the defender's sight (a Longhouse
        // sees a few hexes of a way of eighteen or more), and about a minute from stepping into it.
        var journey = army.Movement!.ArrivesAt - army.Movement.DepartedAt;
        var remaining = journey * 0.35;
        (await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/armies/{army.Id}",
            new AdminEditArmyRequest(ArriveInMinutes: remaining.TotalMinutes),
            cancellationToken)).EnsureSuccessStatusCode();

        // The dispatch and the edit are the army's only Version changes. It stands outside everybody's sight after both (the one read here
        // is the proof), so neither can have told the defender anything: a `seen` item has no audience. What the stream names from here on
        // is the army stepping into sight.
        var inSightNow = await rivalHttpClient.GetFromJsonAsync<ForeignArmyResponse[]>($"/api/v1/worlds/{world.Id}/foreign-armies", cancellationToken);
        Assert.Empty(inSightNow!);
        defenderStream.Clear();

        await defenderStream.WaitForAsync(["foreignArmies"], remaining + PushDeadline, cancellationToken);
    }
}
