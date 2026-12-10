using System.Net.Http.Headers;
using System.Net.Http.Json;
using Aspire.Hosting;
using Aspire.Hosting.ApplicationModel;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Playwright;
using Bjarnoy.TestSupport;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Issue #40's troop build-and-movement system, end to end through the real
/// frontend against the real live backend: queuing a unit in the Longhouse
/// training UI, and dispatching a garrisoned army via ArmyPanel's Move flow —
/// the two UI-heaviest, most-wired-together pieces of the troop system (see
/// the task notes: combat/siege/ships are left to the existing domain/
/// integration suites, which already cover that logic thoroughly; this is
/// about UI ↔ API ↔ DB wiring, not re-proving game rules).
/// </summary>
/// <remarks>
/// <para>
/// Both scenarios share one <see cref="DistributedApplicationTestingBuilder"/>
/// boot (Postgres + API + frontend), the same way every other test in this
/// project structures itself — one Fact, one full stack — rather than paying
/// that cost twice for two facts that would otherwise share nothing else.
/// </para>
/// <para>
/// A real Thrall's <c>TrainingDuration</c> is a fixed 10 minutes of *game*
/// time (<see cref="Bjarnoy.Domain.Units.UnitCatalogue"/>) — too slow to wait
/// out for real in a test. <c>Settlement.PlanTrain</c> now divides per-unit
/// training duration by the world's <c>SpeedFactor</c>, the same way
/// <c>PlanBuild</c> already divided build duration (previously it didn't —
/// a real inconsistency, fixed alongside this test rather than worked
/// around). This test uses the existing admin world-speed lever
/// (<c>PATCH /admin/worlds/{id}/settings</c>, the same control an admin has
/// in production for a slow-moving world) to set a speed factor of 20
/// (a 30-second Thrall) before queuing it — fast enough to keep this test
/// quick, but slow enough that the UI assertions checking the order is
/// still mid-training (the modal closing, the queue panel showing "0 / 1
/// trained") have a real window to observe that state before it completes;
/// an even higher factor was tried first and made training finish inside
/// Playwright's own command latency, racing those assertions — no test-only
/// "are we in CI" branch in game code, per this repo's CLAUDE.md; this is
/// the same lever, used the same way, a human admin already has.
/// </para>
/// <para>
/// The one legitimate shortcut this test does take is topping up the fresh
/// settlement's Iron via the existing admin god-mode grant
/// (<c>POST /admin/settlements/{id}/resources</c>, <c>AdminSettlementEndpoints</c>)
/// — a founding settlement starts with zero Iron
/// (<c>BuildingCatalogue.FoundingStock</c>) and only trickles it in at 2/hour
/// from the longhouse alone, which would make even *starting* a Thrall order
/// impractically slow to set up. Granting resources is an ordinary,
/// already-shipped admin capability (used exactly this way, through the same
/// lazy-settle path a player's own resources go through) — not something
/// invented for this test.
/// </para>
/// </remarks>
public class TroopTrainingAndDispatchTests(AppHostFixture fixture)
{
    [Fact]
    public async Task QueuingTrainingAndDispatchingAnArmyThroughTheRealFrontendWorksEndToEnd()
    {
        // Generous headroom for Aspire boot, npm/Vite cold start, and the UI
        // flow — training itself finishes in seconds once the world's speed
        // factor is bumped (see class remarks), not the real 10 minutes.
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

        // --- Found the starting settlement (shared helper — see its own doc comment) ---
        await LiveFrontendTestHelpers.FoundStartingSettlementAsync(page, frontendUrl);

        var world = Assert.Single(
            (await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken))!);

        // GET .../settlements and GET .../settlements/{id} are both
        // fog-gated/owner-only — the founding browser's own local id has to
        // go on the header before any of apiClient's settlement reads below
        // (including its own just-founded settlement) will see anything.
        var ownerId = await page.EvaluateAsync<string>("() => localStorage.getItem('bjarnoy.playerId')");
        apiClient.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);

        var settlements = await apiClient.GetFromJsonAsync<SettlementSummary[]>(
            $"/api/v1/worlds/{world.Id}/settlements", cancellationToken);
        var settlementId = Assert.Single(settlements!).Id;

        // --- Admin: top up Iron so the Thrall order is affordable (see class remarks) ---
        // Same technique AdminBootstrapLoginTests uses to reach the seeded
        // admin account: the "Log in as admin" dashboard link (AppHost.cs)
        // carries the generated one-time username/password as query params,
        // which is otherwise the only way to learn them from outside the
        // AppHost process.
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

        using var adminHttpClient = app.CreateHttpClient("api");
        var adminLogin = await adminHttpClient.PostAsJsonAsync(
            "/api/v1/auth/login",
            new LoginRequest(adminQuery["username"], adminQuery["password"]),
            cancellationToken);
        adminLogin.EnsureSuccessStatusCode();
        var adminAuth = (await adminLogin.Content.ReadFromJsonAsync<AuthResponse>(cancellationToken))!;
        adminHttpClient.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", adminAuth.AccessToken);

        var grantResponse = await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/settlements/{settlementId}/resources",
            new GrantResourcesRequest(Iron: 1000),
            cancellationToken);
        grantResponse.EnsureSuccessStatusCode();

        // --- Admin: place a Barracks — Thrall now trains there rather than
        // at the longhouse alone (UnitCatalogue.RequiredBuildingType), and
        // Settlement.PlanTrain checks for one standing anywhere in the
        // settlement, not specifically behind whichever ring the training UI
        // was opened from (see MapView.vue's own comment on that). This
        // still opens the Longhouse's ring below, same as before — it just
        // needs a Barracks to exist somewhere first.
        //
        // The Barracks hex and the later Move destination are picked independently, and the destination
        // is picked relative to the Longhouse: a trained unit joins the nearest garrison spot (Longhouse,
        // Tower or Dock; Settlement.NearestSpotFor), and a Barracks is none of those, so the thrall stands
        // at the Longhouse and the dispatch route starts at the centre, not at the Barracks. The world
        // seed is random per run, so a destination that merely looks near can sit behind a mountain or a
        // wide river from the centre and get refused as UnreachableLeg ("No land route"). A destination
        // joined to the centre by a chain of plain-land hexes (neither a river nor a mountain) is a route
        // the pathfinder always finds.
        var layout = await adminHttpClient.GetFromJsonAsync<AdminSettlementLayoutResponse>(
            $"/api/v1/admin/settlements/{settlementId}/layout", cancellationToken);
        var islands = await apiClient.GetFullIslandsAsync(world.Id, cancellationToken);
        var riverHexes = islands!.SelectMany(i => i.RiverTiles).Select(t => (t.Q, t.R)).ToHashSet();
        var centreHex = layout!.Hexes.Single(h => h.IsCentre);
        var plainLand = layout.Hexes
            .Where(h => !h.IsCentre
                && h.Terrain is "grass" or "sand" or "forest" or "bog"
                && !riverHexes.Contains((h.Q, h.R)))
            .ToDictionary(h => (h.Q, h.R));
        // Plain land the army can walk to from the centre, one neighbour step at a time.
        var walkable = new HashSet<(int Q, int R)>();
        var frontier = new Queue<(int Q, int R)>();
        frontier.Enqueue((centreHex.Q, centreHex.R));
        while (frontier.Count > 0)
        {
            var (q, r) = frontier.Dequeue();
            foreach (var (dq, dr) in new[] { (1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1) })
            {
                var next = (Q: q + dq, R: r + dr);
                if (plainLand.ContainsKey(next) && walkable.Add(next))
                {
                    frontier.Enqueue(next);
                }
            }
        }

        // Nearest to the centre first: the camera centres on the Longhouse,
        // so the Barracks and the destination stay well inside the canvas for the clicks below.
        var barracksHex = plainLand.Values
            .Where(h => h.Building is null && h.Terrain is "grass" or "sand")
            .OrderBy(h => HexDistance(h.Q, h.R, centreHex.Q, centreHex.R))
            .FirstOrDefault();
        Assert.True(barracksHex is not null, "No free grass or sand hex to place the Barracks on.");
        var destinationHex = walkable
            .Select(c => plainLand[c])
            .Where(h => h != barracksHex)
            .OrderBy(h => HexDistance(h.Q, h.R, centreHex.Q, centreHex.R))
            .FirstOrDefault();
        Assert.True(destinationHex is not null, "No plain land hex connected to the Longhouse to dispatch to.");
        var placeBarracksResponse = await adminHttpClient.PutAsJsonAsync(
            $"/api/v1/admin/settlements/{settlementId}/buildings/{barracksHex!.Q}/{barracksHex.R}",
            new PlaceBuildingRequest("barracks", 1),
            cancellationToken);
        placeBarracksResponse.EnsureSuccessStatusCode();

        // --- Admin: speed the world way up so the Thrall's real 10-minute
        // training timer resolves in seconds instead (see class remarks) ---
        var speedUpResponse = await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 20.0 },
            cancellationToken);
        speedUpResponse.EnsureSuccessStatusCode();

        // --- Navigate into the full settlement view (Longhouse ring menu lives here, not on the landing page) ---
        await page.GotoAsync($"{frontendUrl}settlement", new PageGotoOptions { Timeout = 120_000 });
        var canvas = page.Locator("canvas");
        await canvas.WaitForAsync(new LocatorWaitForOptions { State = WaitForSelectorState.Visible, Timeout = 60_000 });

        // --- Open the Barracks' ring menu (training belongs to the building) and queue one Thrall ---
        var trainUnitsBubble = page.GetByRole(AriaRole.Button, new() { Name = "Train units" });
        var ringOpened = false;
        for (var attempt = 0; attempt < 10 && !ringOpened; attempt++)
        {
            try
            {
                // ClickHexAsync itself waits for the renderer and for the map to take the click; a ring that has not
                // opened within the expect below is clicked again.
                await LiveFrontendTestHelpers.ClickHexAsync(page, barracksHex!.Q, barracksHex.R);
                await Assertions.Expect(trainUnitsBubble).ToBeVisibleAsync(new() { Timeout = 2_000 });
                ringOpened = true;
            }
            catch (PlaywrightException)
            {
                await page.WaitForTimeoutAsync(1_000);
            }
        }
        Assert.True(ringOpened, "Clicking the Barracks never opened its ring menu with a 'Train units' action.");

        await trainUnitsBubble.ClickAsync();

        // TrainingModal.vue: every row starts at 0; "+" picks one Thrall and the footer's single button places the order.
        var thrallRow = page.Locator(".unit-row").Filter(new LocatorFilterOptions { HasText = "thrall" });
        await Assertions.Expect(thrallRow).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await thrallRow.GetByRole(AriaRole.Button, new() { Name = "More", Exact = true }).ClickAsync();
        await page.GetByRole(AriaRole.Button, new() { Name = "Train 1 order", Exact = true }).ClickAsync();

        // The window stays open after Train and shows the new order in "Training here"; closing it is a separate step.
        await Assertions.Expect(page.GetByTestId("training-here")).ToContainTextAsync("1× Thrall", new() { Timeout = 15_000 });
        await page.Locator(".modal .close").ClickAsync();
        await Assertions.Expect(page.Locator(".unit-row"))
            .ToHaveCountAsync(0, new() { Timeout = 15_000 });

        // --- Verify the queued order, via the UI ... ---
        var trainingQueuePanel = page.Locator(".training-queue-panel");
        await Assertions.Expect(trainingQueuePanel.Locator(".status-row-name").First)
            .ToHaveTextAsync("1× Thrall", new() { Timeout = 15_000 });
        await Assertions.Expect(trainingQueuePanel).ToContainTextAsync("0 / 1 trained");

        // --- ... and independently, via the API ---
        var settlementAfterQueue = await apiClient.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlementId}", cancellationToken);
        var queuedOrder = Assert.Single(settlementAfterQueue!.TrainingQueue);
        Assert.Equal("thrall", queuedOrder.Unit);
        Assert.Equal(1, queuedOrder.Count);

        // --- Wait out training (~30 real seconds at 20x speed, see class remarks) ---
        SettlementResponse? settled = null;
        for (var attempt = 0; attempt < 60 && !cancellationToken.IsCancellationRequested; attempt++)
        {
            settled = await apiClient.GetFromJsonAsync<SettlementResponse>(
                $"/api/v1/settlements/{settlementId}", cancellationToken);
            if (settled!.TrainingQueue.Count == 0 && settled.Garrison.Any(g => g.Unit == "thrall" && g.Count >= 1))
            {
                break;
            }
            await Task.Delay(TimeSpan.FromSeconds(1), cancellationToken);
        }
        Assert.NotNull(settled);
        Assert.Empty(settled!.TrainingQueue);
        Assert.Contains(settled.Garrison, g => g.Unit == "thrall" && g.Count >= 1);

        // --- Dispatch that Thrall on a Move mission, through ArmyPanel ---
        // The frontend's own live poll (LIVE_POLL_MS, 4s) picks up the
        // completed garrison on its own; give it real headroom rather than
        // reloading the page (a reload would be a second, unrelated proof of
        // persistence — FoundingSettlementPersistenceTests already covers
        // that pattern for settlements).
        var garrisonRow = page.Locator(".garrison-row").Filter(new LocatorFilterOptions { HasText = "Thrall" });
        await Assertions.Expect(garrisonRow.Locator(".garrison-count"))
            .ToHaveTextAsync("1", new() { Timeout = 20_000 });

        await page.GetByRole(AriaRole.Button, new() { Name = "Dispatch army" }).ClickAsync();

        var unitPickerRow = page.Locator(".unit-picker-row").Filter(new LocatorFilterOptions { HasText = "Thrall" });
        await Assertions.Expect(unitPickerRow).ToBeVisibleAsync(new() { Timeout = 10_000 });
        await unitPickerRow.Locator("input.qty").FillAsync("1");

        // Click the exact hex picked next to the Barracks (see above) instead
        // of guessing pixel offsets: blind offsets can land on sea, a lake, a
        // mountain or a wide river, which the server refuses
        // (Army.PlanDispatch) and which leaves the draft open forever.
        var clickPoint = await page.EvaluateAsync<double[]?>(
            "([q, r]) => { const p = window.__settlementRenderer?.()?.hexCenterScreen({ q, r }); return p ? [p.x, p.y] : null; }",
            new[] { destinationHex!.Q, destinationHex.R });
        Assert.True(clickPoint is not null, "The settlement renderer hook was not available to resolve the click point.");
        var canvasBox = await canvas.BoundingBoxAsync()
            ?? throw new InvalidOperationException("Settlement canvas never rendered a bounding box.");
        await page.Mouse.ClickAsync(canvasBox.X + (float)clickPoint![0], canvasBox.Y + (float)clickPoint[1]);
        await Assertions.Expect(page.Locator(".waypoint-row"))
            .ToContainTextAsync($"({destinationHex!.Q}, {destinationHex.R})", new() { Timeout = 5_000 });

        var confirmButton = page.GetByRole(AriaRole.Button, new() { Name = "Confirm dispatch" });
        await Assertions.Expect(confirmButton).ToBeEnabledAsync(new() { Timeout = 5_000 });
        await confirmButton.ClickAsync();

        // confirmDispatch() clears dispatchDraft on success, which flips
        // ArmyPanel back to its list view — "Dispatch army" reappearing is
        // itself proof the POST succeeded (a rejection leaves the form open
        // with draft.error set instead).
        try
        {
            await Assertions.Expect(page.GetByRole(AriaRole.Button, new() { Name = "Dispatch army" }))
                .ToBeVisibleAsync(new() { Timeout = 15_000 });
        }
        catch (PlaywrightException)
        {
            // A refused dispatch leaves the form open with the server's reason
            // in .error-note; surface it instead of a bare locator timeout.
            var refusal = await page.Locator(".error-note").AllInnerTextsAsync();
            Assert.Fail($"Dispatch was not accepted. Panel error: {string.Join(" | ", refusal)}");
        }

        // --- Verify the dispatch, independently, via the API ---
        var armies = await apiClient.GetFromJsonAsync<ArmySummary[]>(
            $"/api/v1/settlements/{settlementId}/armies", cancellationToken);
        var army = Assert.Single(armies!);
        Assert.Equal("move", army.Mission);
        // AtHome/Supporting/InTransit are the only three places an army can
        // be (see ArmyResponse's own doc comment) — neither at home nor
        // supporting means it is on the road, which is what "InTransit"
        // means for a freshly dispatched Move order.
        Assert.False(army.AtHome);
        Assert.False(army.Supporting);

        Assert.Empty(consoleErrors);
    }

    private static int HexDistance(int q1, int r1, int q2, int r2) =>
        Math.Max(Math.Abs(q1 - q2), Math.Max(Math.Abs(r1 - r2), Math.Abs(q1 + r1 - q2 - r2)));
}
