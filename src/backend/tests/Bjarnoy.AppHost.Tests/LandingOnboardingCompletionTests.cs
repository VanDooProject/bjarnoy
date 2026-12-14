using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.RegularExpressions;
using Aspire.Hosting;
using Aspire.Hosting.ApplicationModel;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Playwright;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Issue #95's own test plan asked for the full happy path, not just one
/// guided building's countdown (that's <see cref="LandingBuildQueueTests"/>):
/// found the starting settlement, complete *both* guided buildings, and
/// confirm the landing page actually hands off — the onboarding tray clears
/// and the completion banner's explicit "Enter your settlement" button
/// routes to <c>/settlement</c> (design handoff "2a": this replaced the
/// forced nickname modal that used to gate the same hand-off — see
/// LandingView.vue/OnboardingBanner.vue). Regression coverage for a "stuck"
/// onboarding where the tray's progress moves but the handoff itself never
/// fires.
/// </summary>
/// <remarks>
/// Same reasoning as <see cref="LandingBuildQueueTests"/> for not driving the
/// ring menu's click-to-open UI here — queues both orders directly against
/// <c>POST /settlements/{id}/builds</c>, the same request
/// <c>queueBuildLive</c> sends, rather than a pixel-accurate click the
/// backend's real claim radius at level 1 (<c>Settlement.ClaimRadius</c>)
/// might reject depending on exactly where it lands.
/// </remarks>
public class LandingOnboardingCompletionTests(AppHostFixture fixture)
{
    [Fact]
    public async Task CompletingBothGuidedBuildingsHandsOffToSettlementViaTheCompletionBanner()
    {
        var cancellationToken = new CancellationTokenSource(TimeSpan.FromMinutes(6)).Token;

        await fixture.ResetAsync(cancellationToken);
        var app = fixture.App;
        var resourceNotifications = fixture.ResourceNotifications;

        var frontendUrl = app.GetEndpoint("frontend").ToString();
        using var apiClient = app.CreateHttpClient("api");

        using var playwright = await Playwright.CreateAsync();
        await using var browser = await playwright.Chromium.LaunchAsync();
        // Reduced motion, like OnboardingHappyPathTests: the "Name your jarl"
        // nudge bobs (ProfileNudge.vue's nudge-bob), and Playwright never
        // sees its "Later" button stable enough to click while it moves.
        var page = await browser.NewPageAsync(new BrowserNewPageOptions { ReducedMotion = ReducedMotion.Reduce });
        var consoleErrors = page.CollectConsoleErrors();
        var apiRequests = PageApiRequests.Record(page);

        await LiveFrontendTestHelpers.FoundStartingSettlementAsync(page, frontendUrl);

        var world = Assert.Single(
            (await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken))!);

        // GET .../settlements is fog-gated (a caller with no resolvable
        // realm just sees an empty list) — the founding browser's own local
        // id has to go on the header before asking for even its own
        // just-founded settlement.
        var ownerId = await page.EvaluateAsync<string>("() => localStorage.getItem('bjarnoy.playerId')");
        apiClient.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);

        var settlements = await apiClient.GetFromJsonAsync<SettlementSummary[]>(
            $"/api/v1/worlds/{world.Id}/settlements", cancellationToken);
        var settlement = Assert.Single(settlements!);

        // The two guided buildings the tray tracks (reindeerherder, lumberjack — see
        // LandingView.vue's GUIDED_BUILD_TERRAIN), each on the nearest hex of its terrain
        // in the level-1 claim that the backend accepts (FindGuidedBuildHexAsync: not a
        // river or camp hex).
        var centre = new HexCoord(settlement.Q, settlement.R);
        var grassTile = await LiveFrontendTestHelpers.FindGuidedBuildHexAsync(
            apiClient, world.Id, centre, "grass", cancellationToken);
        var forestTile = await LiveFrontendTestHelpers.FindGuidedBuildHexAsync(
            apiClient, world.Id, centre, "forest", cancellationToken);

        // --- Admin: tune the world's speed to a fixed order duration (OrderSeconds, below).
        var frontendEvent = await resourceNotifications.WaitForResourceAsync(
            "frontend",
            evt => evt.Snapshot.Urls.Any(u => u.DisplayProperties?.DisplayName == "Log in as admin"),
            cancellationToken);
        var adminLoginUrl = frontendEvent.Snapshot.Urls
            .First(u => u.DisplayProperties?.DisplayName == "Log in as admin").Url;
        var adminQuery = new Uri(adminLoginUrl).Query.TrimStart('?')
            .Split('&')
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(pair => pair[0], pair => Uri.UnescapeDataString(pair[1]));

        // The world's speed sets how long the longer of the two level-1 orders takes: OrderSeconds, a
        // duration this test owns instead of inheriting from the catalogue's pacing. Same reasoning as
        // LandingBuildQueueTests: the construction card can only appear with a settlement poll that
        // *starts* after the orders exist (the one in flight at queue time answers with the old, empty
        // queue), so the worst case is that response + one full LIVE_POLL_MS (4 s) + the next response,
        // handled between the map's frames, which CI's software renderer blocks for up to ~1 s each. A
        // 10 s budget flaked there (card rendered, main thread still blocked at the timeout). The orders
        // have to outlast the 20 s budget below, so the card cannot come and go inside it, and finish
        // inside the 60 s wait for it to clear. PlanBuild divides BuildDuration by
        // the SpeedFactor when an order is planned, so this is set before queuing.
        const double OrderSeconds = 40;
        var longestBuild = Math.Max(
            BuildingCatalogue.BuildTime(BuildingType.ReindeerHerder, 1).TotalSeconds,
            BuildingCatalogue.BuildTime(BuildingType.Lumberjack, 1).TotalSeconds);
        var speedFactor = longestBuild / OrderSeconds;

        using var adminHttpClient = app.CreateHttpClient("api");
        var adminLogin = await adminHttpClient.PostAsJsonAsync(
            "/api/v1/auth/login",
            new LoginRequest(adminQuery["username"], adminQuery["password"]),
            cancellationToken);
        adminLogin.EnsureSuccessStatusCode();
        var adminAuth = (await adminLogin.Content.ReadFromJsonAsync<AuthResponse>(cancellationToken))!;
        adminHttpClient.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", adminAuth.AccessToken);

        var speedUpResponse = await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = speedFactor },
            cancellationToken);
        speedUpResponse.EnsureSuccessStatusCode();

        apiClient.DefaultRequestHeaders.Remove("X-Owner-Id");
        apiClient.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);

        var queuedFarm = await apiClient.PostAsJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", grassTile.Q, grassTile.R),
            cancellationToken);
        await LiveFrontendTestHelpers.EnsureSuccessWithBodyAsync(queuedFarm, cancellationToken);

        var queuedLumberjack = await apiClient.PostAsJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("lumberjack", forestTile.Q, forestTile.R),
            cancellationToken);
        await LiveFrontendTestHelpers.EnsureSuccessWithBodyAsync(queuedLumberjack, cancellationToken);

        // startHudSync()'s poll (already running since founding) picks both
        // orders up with no reload/click. Reindeer Herder and Lumberjack share the same
        // BuildDuration at level 1 (the same BuildTime curve in BuildingCatalogue.cs),
        // so queued back-to-back like this they resolve within the same poll
        // tick rather than at two cleanly separate, assertable moments — and
        // by design, the tick that finishes the second one also flips
        // onboarding complete and swaps the checklist for the completion
        // banner in that same reactive update
        // (OnboardingChecklist.vue's `v-if="!guidance.complete"`). So there's
        // no reliable frame to catch an individual tray row's "Placed" text
        // in between; the construction card clearing (both orders resolved)
        // plus the completion banner below are what actually confirm both
        // are done.
        var statusCard = page.Locator(".status-card");
        await Assertions.Expect(statusCard).ToBeVisibleAsync(new() { Timeout = 20_000 });
        await LiveFrontendTestHelpers.ExpectStatusCardHiddenAsync(page, apiRequests, 60_000); // rest of the 40 s orders + the poll that sees them finished

        var settlementAfterCompletion = await apiClient.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", cancellationToken);
        Assert.Empty(settlementAfterCompletion!.Queue);
        Assert.Contains(settlementAfterCompletion.Buildings, b => b.Type == "reindeerherder");
        Assert.Contains(settlementAfterCompletion.Buildings, b => b.Type == "lumberjack");

        // Onboarding is complete (both guided buildings actually standing —
        // onboardingGuidance.deriveOnboardingGuidance's `complete`) the
        // moment both rows flip. For an anonymous player the "Name your
        // jarl" nudge is the one call to action first; the completion banner
        // (OnboardingBanner.vue) and its "Enter your settlement" hand-off
        // follow once the nudge is answered.
        var profileNudge = page.GetByTestId("profile-nudge");
        await Assertions.Expect(profileNudge).ToBeVisibleAsync(new() { Timeout = 10_000 });
        var completionBanner = page.GetByTestId("onboarding-banner");
        await Assertions.Expect(completionBanner).ToHaveCountAsync(0);

        await page.GetByTestId("profile-nudge-later").ClickAsync();
        await Assertions.Expect(profileNudge).ToHaveCountAsync(0);
        await Assertions.Expect(completionBanner).ToBeVisibleAsync(new() { Timeout = 10_000 });
        await Assertions.Expect(completionBanner).ToContainTextAsync("Three buildings built");

        await page.GetByTestId("onboarding-continue").ClickAsync();

        await Assertions.Expect(page).ToHaveURLAsync(
            new Regex(@"/settlement(#q=[^#]*)?$"), new PageAssertionsToHaveURLOptions { Timeout = 10_000 });

        Assert.Empty(consoleErrors);
    }
}
