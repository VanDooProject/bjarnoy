using System.Net.Http.Json;
using Aspire.Hosting;
using Aspire.Hosting.ApplicationModel;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Playwright;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Runs the exact orchestration a developer gets from `dotnet run` in
/// Bjarnoy.AppHost (Postgres, the API, and the Vue dev server, wired
/// together as AppHost.cs describes) and drives the real frontend with a
/// real browser.
/// </summary>
/// <remarks>
/// This is the regression test for the bug where opening the frontend Aspire
/// had just started still landed you in demo mode with nothing persisted:
/// unlike `npm run dev` on its own, the frontend here has a real API and
/// database behind it, so a green run proves both that Aspire actually wires
/// the frontend to the backend (VITE_DEMO_MODE / the vite.config.ts proxy —
/// see AppHost.cs's comments on the "frontend" resource) and that founding a
/// settlement through the real UI produces a row a second, independent HTTP
/// client can read back from the database.
/// </remarks>
public class FoundingSettlementPersistenceTests(AppHostFixture fixture)
{
    [Fact]
    public async Task FoundingASettlementThroughTheRealFrontendPersistsToTheDatabase()
    {
        var cancellationToken = new CancellationTokenSource(TimeSpan.FromMinutes(6)).Token;

        await fixture.ResetAsync(cancellationToken);
        var app = fixture.App;
        var resourceNotifications = fixture.ResourceNotifications;

        var frontendUrl = app.GetEndpoint("frontend").ToString();
        using var apiClient = app.CreateHttpClient("api");

        using var playwright = await Playwright.CreateAsync();
        await using var browser = await playwright.Chromium.LaunchAsync();
        var page = await browser.NewPageAsync();

        var consoleErrors = page.CollectConsoleErrors();

        // The frontend resource has no health check (unlike "api"), so
        // WaitForResourceHealthyAsync above only confirms the npm process
        // started — not that Vite has finished cold-starting (npm install,
        // then esbuild pre-bundling a Pixi.js-heavy dependency graph), which
        // routinely outlasts Playwright's 30s default navigation timeout in
        // a loaded CI container. This is also the regression case itself
        // (DemoModeBadge.vue wrongly defaulting to visible), and the
        // click-retry dance for a cold Vite dev server's mid-transition
        // camera — see LiveFrontendTestHelpers's own doc comment for the
        // full reasoning, preserved there since the other live-frontend e2e
        // tests share this same first step.
        await LiveFrontendTestHelpers.FoundStartingSettlementAsync(page, frontendUrl);

        // The shared Postgres is restored to its freshly seeded snapshot before this test, so exactly
        // one world exists at this point — bootstrapLiveWorld() created it,
        // since there was nothing for it to join. No status filter: a
        // freshly created world's WorldStatus is "active" (WorldEntity's
        // default), not "running" — that name belongs to the separate
        // WorldRunState field, which WorldResponse doesn't even expose.
        var worlds = await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken);
        var world = Assert.Single(worlds!);

        // GET .../settlements is fog-gated: an anonymous caller with no
        // realm sees nothing, and even a caller with a realm only sees their
        // own settlements plus whatever they've explored — so every read
        // below goes through the founding browser's own local id, the same
        // X-Owner-Id proof a real client would send.
        var firstOwnerId = await page.EvaluateAsync<string>("() => localStorage.getItem('bjarnoy.playerId')");
        apiClient.DefaultRequestHeaders.Add("X-Owner-Id", firstOwnerId);

        var settlements = await apiClient.GetFromJsonAsync<SettlementSummary[]>(
            $"/api/v1/worlds/{world.Id}/settlements", cancellationToken);
        Assert.Single(settlements!);

        // Same condition as a bare Assert.Empty, but it prints what actually
        // arrived. Assert.Empty truncates the collection in its message
        // ("Collection: [\"Failed to load resource: the server responded
        // with\"···]"), which for a console error is the half that carries no
        // information at all — the status code and the failing URL are in the
        // part it cuts off, so a CI-only failure here could not be diagnosed
        // without a round trip.
        Assert.True(
            consoleErrors.Count == 0,
            $"Unexpected console errors: [{string.Join(" | ", consoleErrors)}]");

        // The first player is done in the browser, so their page closes before
        // the second player's loads. Left open, it keeps drawing its map on the
        // browser's one GPU process (software GL in CI), and the second
        // founding's first settled frames compile shaders and upload textures
        // through that same process. With it open, the second founding's camera
        // ease took about twice as long locally, and on CI it ran past
        // FoundStartingSettlementAsync's 15 s settled-camera wait (always the
        // second player, never the first). ReportsModalTests closes each
        // phase's context for the same reason.
        await page.Context.CloseAsync();

        // Regression coverage for bootstrapLiveWorld() joining the wrong
        // (or no) world for a second player: a fresh browser context, like
        // a second person opening the site in another window, with its own
        // empty localStorage — it must join the world the first page's
        // client already created rather than trying (and 409-ing) to create
        // a second "Kettil Sea".
        await using var secondContext = await browser.NewContextAsync();
        var secondPage = await secondContext.NewPageAsync();
        var secondPageConsoleErrors = secondPage.CollectConsoleErrors();

        await LiveFrontendTestHelpers.FoundStartingSettlementAsync(secondPage, frontendUrl);

        var worldsAfterSecondPlayer = await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken);
        // Still exactly one world: the second session joined it rather than
        // racing to create another "Kettil Sea" and 409-ing.
        Assert.Single(worldsAfterSecondPlayer!);

        // Neither player's own fog necessarily covers the other's plot, so
        // the persisted total is read as the union of both realms' own
        // views rather than a single, possibly fog-gated, listing.
        var secondOwnerId = await secondPage.EvaluateAsync<string>("() => localStorage.getItem('bjarnoy.playerId')");
        using var secondApiClient = app.CreateHttpClient("api");
        secondApiClient.DefaultRequestHeaders.Add("X-Owner-Id", secondOwnerId);

        var settlementsForFirstOwner = await apiClient.GetFromJsonAsync<SettlementSummary[]>(
            $"/api/v1/worlds/{world.Id}/settlements", cancellationToken);
        var settlementsForSecondOwner = await secondApiClient.GetFromJsonAsync<SettlementSummary[]>(
            $"/api/v1/worlds/{world.Id}/settlements", cancellationToken);
        var distinctSettlementIds = settlementsForFirstOwner!.Select(s => s.Id)
            .Union(settlementsForSecondOwner!.Select(s => s.Id));
        Assert.Equal(2, distinctSettlementIds.Count());

        Assert.True(
            secondPageConsoleErrors.Count == 0,
            $"Unexpected console errors on the second player's page: [{string.Join(" | ", secondPageConsoleErrors)}]");
    }
}
