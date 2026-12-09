using System.Net.Http.Json;
using System.Text.RegularExpressions;
using Aspire.Hosting;
using Aspire.Hosting.ApplicationModel;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Services;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Playwright;
using Bjarnoy.TestSupport;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Viewing a real, resolved battle report through the reports modal
/// (<c>ReportsModal.vue</c>/<c>ReportsView.vue</c>), end to end through the
/// real frontend against the real live backend — desktop chrome (the
/// floating × close button) and phone chrome (a fullscreen panel with a back
/// chevron, no close button) both driven against the exact same report.
/// </summary>
/// <remarks>
/// <para>
/// This lives here rather than in <c>src/frontend/e2e</c> because that
/// suite's own Playwright config only ever starts a backend-less
/// <c>vite preview</c> build of demo mode (see
/// <see cref="ProfileEditPersistenceTests"/>'s own remarks on the same
/// limitation): demo mode has no combat, no armies, and no reports endpoint
/// to speak of, so a report can never exist there to click on in the first
/// place. Proving the modal actually renders a real, backend-resolved
/// battle needs the real API, which only this AppHost suite boots.
/// </para>
/// <para>
/// A land army can only ever fight another settlement on the <em>same</em>
/// island — <c>HexPathfinder</c> paths land units over land only, and there
/// is no ferry/transport mechanic (see <c>Army</c>'s own class remarks), so
/// two settlements on different islands can never reach each other overland.
/// The default world's map comes from a random seed, though, so which (if
/// any) island has two start positions far enough apart to found two
/// unrelated settlements on is not knowable up front. This iterates
/// candidate seeds through the admin seed-preview endpoint (nothing
/// persisted, see <c>AdminWorldEndpoints.PreviewSeed</c>) until one produces
/// a non-Wasted island with two start positions whose corridor no land camp
/// guards (its ambush would turn the attack back on the way, see
/// <c>CampGuardsCorridor</c>) and that lie at least
/// <see cref="SettlementService.MinimumSpacing"/> hexes apart — the same
/// spacing rule <c>Settlement.FoundAsync</c> itself enforces between any two
/// settlements — and only then commits that seed via
/// <c>AdminWorldEndpoints.Reseed</c>, so the world this test actually plays
/// in is guaranteed to support the scenario instead of hoping the default
/// random seed happens to.
/// </para>
/// <para>
/// Both settlements are founded anonymously over plain HTTP, with no bearer
/// token attached — a founding request made through an authenticated
/// <see cref="HttpClient"/> would attach the new settlement to that account
/// rather than to the plain <c>OwnerId</c> string in the request body (see
/// <c>SettlementEndpoints.Found</c>'s <c>callerUserId</c> handling), and the
/// browser driving the desktop/phone assertions below only ever "logs in" by
/// having the right <c>localStorage</c> keys already present (the same keys
/// <c>stores/player.ts</c>/<c>stores/world.ts</c> use to restore a returning
/// player's session on reload) — it never goes through <c>LoginView</c> or a
/// JWT at all, since a plain anonymous player never does either. The rival
/// settlement is founded the same way, under an unrelated <c>ownerId</c>, so
/// it is never adopted by the same browser, and then claimed by registering an account for it (players without an account
/// never fight each other).
/// </para>
/// <para>
/// Both settlements are founded directly against
/// <c>POST /worlds/{worldId}/settlements</c> rather than through the
/// landing page's founding UI: that UI's own plot suggestion
/// (<c>PlotReservationService</c>) always steers a second visitor toward the
/// least-populated island in the world, i.e. deliberately never the island
/// the first settlement just landed on — exactly the opposite of what this
/// scenario needs.
/// </para>
/// </remarks>
public class ReportsModalTests(AppHostFixture fixture)
{
    // The map writes its camera into the hash (#q=..&r=..&z=..) once the view settles.
    private static readonly Regex SettlementUrl = new(@"/settlement(#q=[^#]*)?$");

    /// <summary>
    /// How many candidate seeds to try before giving up — see this class's
    /// own remarks. Each attempt is a single in-memory map generation
    /// (<c>WorldService.PreviewAsync</c>), not a database write, so this is
    /// cheap; in practice a qualifying seed has always turned up within the
    /// first handful of attempts.
    /// </summary>
    private const int MaxSeedAttempts = 200;

    /// <summary>How far the army's land route may stray from the straight line between the two settlements.</summary>
    private const int RouteSlack = 6;

    /// <summary>
    /// Whether a land camp guards the corridor between <paramref name="a"/> and <paramref name="b"/>: a camp ambushes an army
    /// whose route enters its guard range, which turns the attack back before it reaches the target and leaves no battle
    /// report. The corridor is every hex whose distances to both ends add up to at most the straight distance plus twice
    /// <see cref="RouteSlack"/>, widened by the camp's guard range.
    /// </summary>
    private static bool CampGuardsCorridor(PreviewIslandResponse island, TileCoordinate a, TileCoordinate b)
    {
        var from = new HexCoord(a.Q, a.R);
        var to = new HexCoord(b.Q, b.R);
        var straight = HexCoord.Distance(from, to);
        return island.Camps.Any(c =>
        {
            var camp = new HexCoord(c.Q, c.R);
            return c.GuardRange > 0
                && HexCoord.Distance(camp, from) + HexCoord.Distance(camp, to) <= straight + (2 * (RouteSlack + c.GuardRange));
        });
    }

    [Fact]
    public async Task ViewingAResolvedBattleReportThroughTheRealFrontendWorksOnDesktopAndPhone()
    {
        var cancellationToken = new CancellationTokenSource(TimeSpan.FromMinutes(6)).Token;

        await fixture.ResetAsync(cancellationToken);
        var app = fixture.App;
        var resourceNotifications = fixture.ResourceNotifications;

        var frontendUrl = app.GetEndpoint("frontend").ToString();
        using var apiClient = app.CreateHttpClient("api");

        using var adminHttpClient = await LiveFrontendTestHelpers.LoginAsAdminAsync(app, resourceNotifications, cancellationToken);

        // --- Find (and commit) a world map that actually supports two
        // unrelated settlements on the same island (see class remarks) ---
        var world = Assert.Single(
            (await apiClient.GetFromJsonAsync<WorldSummaryResponse[]>("/api/v1/worlds", cancellationToken))!);

        (int IslandIndex, TileCoordinate A, TileCoordinate B, int Seed)? found = null;
        for (var seed = 1; seed <= MaxSeedAttempts && found is null; seed++)
        {
            var previewResponse = await adminHttpClient.PostAsJsonAsync(
                $"/api/v1/admin/worlds/{world.Id}/preview-seed",
                new PreviewWorldSeedRequest(Seed: seed),
                cancellationToken);
            previewResponse.EnsureSuccessStatusCode();
            var preview = (await previewResponse.Content.ReadFromJsonAsync<WorldSeedPreviewResponse>(cancellationToken))!;

            // The preview keeps the world's own radius, so this also checks that
            // TestAppHost's --World:DefaultRadius actually reached the API's
            // startup world (otherwise every test silently pays for radius 4000).
            Assert.Equal(TestAppHost.WorldRadius, preview.Radius);

            foreach (var island in preview.Islands)
            {
                if (island.Wasted || island.StartPositions.Count < 2)
                {
                    continue;
                }

                for (var i = 0; i < island.StartPositions.Count && found is null; i++)
                {
                    for (var j = i + 1; j < island.StartPositions.Count; j++)
                    {
                        var a = island.StartPositions[i];
                        var b = island.StartPositions[j];
                        var distance = HexCoord.Distance(new HexCoord(a.Q, a.R), new HexCoord(b.Q, b.R));
                        if (distance >= SettlementService.MinimumSpacing && !CampGuardsCorridor(island, a, b))
                        {
                            found = (island.Index, a, b, seed);
                            break;
                        }
                    }
                }
            }
        }

        Assert.True(
            found is not null,
            $"No seed among the first {MaxSeedAttempts} produced a non-Wasted island with two unguarded start "
                + $"positions >= {SettlementService.MinimumSpacing} hexes apart.");

        var (islandIndex, playerStart, rivalStart, chosenSeed) = found!.Value;

        var reseedResponse = await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest(ConfirmWorldName: world.Name, Seed: chosenSeed),
            cancellationToken);
        reseedResponse.EnsureSuccessStatusCode();

        var islands = await apiClient.GetFullIslandsAsync(world.Id, cancellationToken);
        var targetIsland = Assert.Single(islands!, i => i.Index == islandIndex);

        // --- Found both settlements anonymously (see class remarks) ---
        var playerOwnerId = $"player_{Guid.NewGuid():N}";
        var rivalOwnerId = $"player_{Guid.NewGuid():N}";

        using var playerHttpClient = app.CreateHttpClient("api");
        using var rivalHttpClient = app.CreateHttpClient("api");

        var playerFoundResponse = await playerHttpClient.PostAsJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(targetIsland.Id, playerStart.Q, playerStart.R, "Playertown", "Attacker", playerOwnerId),
            cancellationToken);
        playerFoundResponse.EnsureSuccessStatusCode();
        var playerSettlement =
            (await playerFoundResponse.Content.ReadFromJsonAsync<SettlementResponse>(cancellationToken))!;

        var rivalFoundResponse = await rivalHttpClient.PostAsJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(targetIsland.Id, rivalStart.Q, rivalStart.R, "Rivaltown", "Defender", rivalOwnerId),
            cancellationToken);
        rivalFoundResponse.EnsureSuccessStatusCode();
        var rivalSettlement =
            (await rivalFoundResponse.Content.ReadFromJsonAsync<SettlementResponse>(cancellationToken))!;

        // The rival then registers, claiming Rivaltown for its account: players without an account never fight each other, so the
        // anonymous attacker may only attack a settlement that belongs to an account.
        var rivalRegisterResponse = await rivalHttpClient.PostAsJsonAsync(
            "/api/v1/auth/register",
            new RegisterRequest($"rival{Guid.NewGuid():N}"[..20], "rival-password-1", rivalOwnerId),
            cancellationToken);
        rivalRegisterResponse.EnsureSuccessStatusCode();

        playerHttpClient.DefaultRequestHeaders.Add("X-Owner-Id", playerOwnerId);

        // --- Speed the world up before dispatch (travel time is fixed at
        // dispatch, not re-evaluated later — see Army.PlanDispatch's
        // speedFactor parameter) so a handful of hexes' travel time needs
        // only a token amount of provisions, comfortably inside both the
        // garrison's food-carry capacity and the settlement's founding food
        // stock (BuildingCatalogue.FoundingStock) ---
        var speedUpResponse = await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 50.0 },
            cancellationToken);
        speedUpResponse.EnsureSuccessStatusCode();

        // --- Garrison the attacker with a real land unit (Spearman needs no
        // building beyond what AdjustGarrisonAsync's admin god-mode already
        // bypasses — see UnitCatalogue.Get(UnitType.Spearman)) ---
        var garrisonResponse = await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/settlements/{playerSettlement.Id}/garrison",
            new AdjustGarrisonRequest("spearman", new HexPointRequest(playerSettlement.Q, playerSettlement.R), 10),
            cancellationToken);
        garrisonResponse.EnsureSuccessStatusCode();

        // --- Dispatch an attack on the undefended rival ---
        var dispatchResponse = await playerHttpClient.PostAsJsonAsync(
            $"/api/v1/settlements/{playerSettlement.Id}/armies",
            new DispatchArmyRequest(
                From: [new(new HexPointRequest(playerSettlement.Q, playerSettlement.R), [new UnitCountRequest("spearman", 10)])],
                Waypoints: null,
                Destination: null,
                Provisions: 50,
                Mission: "attack",
                TargetSettlementId: rivalSettlement.Id),
            cancellationToken);
        if (dispatchResponse.StatusCode != System.Net.HttpStatusCode.Created)
        {
            var body = await dispatchResponse.Content.ReadAsStringAsync(cancellationToken);
            Assert.Fail($"Dispatching the attack was refused ({dispatchResponse.StatusCode}): {body}");
        }

        var army = (await dispatchResponse.Content.ReadFromJsonAsync<ArmyResponse>(cancellationToken))!;

        // --- Admin: land the army immediately instead of waiting out its
        // real travel time ---
        var landResponse = await adminHttpClient.PatchAsJsonAsync(
            $"/api/v1/admin/armies/{army.Id}",
            new AdminEditArmyRequest(ArriveInMinutes: 0),
            cancellationToken);
        landResponse.EnsureSuccessStatusCode();

        // --- Reading the army is what actually resolves the battle (there is
        // no background worker — see Army.SettleArrival's callers); only
        // after this has the report been created ---
        var arrivedArmyResponse = await playerHttpClient.GetAsync(
            $"/api/v1/armies/{army.Id}", cancellationToken);
        arrivedArmyResponse.EnsureSuccessStatusCode();

        var reports = await playerHttpClient.GetFromJsonAsync<BattleReportResponse[]>(
            $"/api/v1/worlds/{playerSettlement.WorldId}/reports", cancellationToken);
        var report = Assert.Single(reports!);
        // The rival garrison is empty, so any attacker with positive attack
        // power wins outright (BattleResolver.Resolve) — the attacker here
        // (10 Spearmen) certainly has some.
        Assert.Equal("attacker", report.Winner);

        var reportId = report.Id;

        var screenshotsDir = Path.Combine(AppContext.BaseDirectory, "screenshots");
        Directory.CreateDirectory(screenshotsDir);

        using var playwright = await Playwright.CreateAsync();
        await using var browser = await playwright.Chromium.LaunchAsync();

        // --- Desktop: the Reports row in the avatar menu opens the modal over the settlement view ---
        var desktopContext = await browser.NewContextAsync();
        var desktopPage = await desktopContext.NewPageAsync();
        var desktopConsoleErrors = desktopPage.CollectConsoleErrors();

        await desktopPage.AddInitScriptAsync(BuildLoginInitScript(playerOwnerId, playerSettlement.Id.ToString()));
        await desktopPage.GotoAsync($"{frontendUrl}settlement", new PageGotoOptions { Timeout = 120_000 });

        var canvas = desktopPage.Locator("canvas");
        await canvas.WaitForAsync(new LocatorWaitForOptions { State = WaitForSelectorState.Visible, Timeout = 60_000 });

        // --- Desktop unread flow: the column button carries the unread count, the panel lists the report as unread,
        // opening it marks it read everywhere, and a reload keeps it read (the state lives on the backend) ---
        var panelToggle = desktopPage.Locator("[data-testid=\"hud-panel-toggle-reports\"]");
        var panelBadge = desktopPage.Locator("[data-testid=\"hud-panel-badge-reports\"]");
        var menuBadge = desktopPage.Locator("[data-testid=\"account-menu-badge\"], [data-testid=\"returning-player-badge\"]");
        await Assertions.Expect(panelBadge).ToHaveTextAsync("1", new() { Timeout = 15_000 });
        await Assertions.Expect(menuBadge).ToHaveTextAsync("1", new() { Timeout = 15_000 });

        // The mark-read request is held back until the page has been reloaded, so the reload happens while it
        // is still in flight: the read state must survive a reload right after opening a report.
        var releaseMarkRead = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var markReadContinued = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await desktopPage.RouteAsync("**/reports/*/*/read", async route =>
        {
            await releaseMarkRead.Task;
            try { await route.ContinueAsync(); } catch (PlaywrightException) { /* a plain fetch is already gone with the page */ }
            markReadContinued.TrySetResult();
        });

        await panelToggle.ClickAsync();
        var reportsPanel = desktopPage.Locator("[data-testid=\"reports-panel\"]");
        await Assertions.Expect(reportsPanel).ToBeVisibleAsync(new() { Timeout = 15_000 });
        var unreadRow = reportsPanel.Locator("[data-unread=\"true\"]");
        await Assertions.Expect(unreadRow).ToHaveCountAsync(1);

        await unreadRow.Locator("[data-testid=\"report-row\"]").ClickAsync();
        var panelOpenedModal = desktopPage.Locator("[data-testid=\"reports-modal\"]");
        await Assertions.Expect(panelOpenedModal).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await Assertions.Expect(panelOpenedModal.Locator("[data-testid=\"report-detail\"]")).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await panelOpenedModal.Locator(".close-button").ClickAsync();
        await Assertions.Expect(panelOpenedModal).Not.ToBeVisibleAsync(new() { Timeout = 15_000 });

        await Assertions.Expect(panelBadge).ToHaveCountAsync(0, new() { Timeout = 15_000 });
        await Assertions.Expect(menuBadge).ToHaveCountAsync(0, new() { Timeout = 15_000 });
        await Assertions.Expect(reportsPanel.Locator("[data-unread=\"true\"]")).ToHaveCountAsync(0);

        // Reload while the mark-read request is still held, then let it go: it has to reach the backend anyway.
        await desktopPage.ReloadAsync(new PageReloadOptions { Timeout = 120_000 });
        await canvas.WaitForAsync(new LocatorWaitForOptions { State = WaitForSelectorState.Visible, Timeout = 60_000 });
        releaseMarkRead.SetResult();
        await markReadContinued.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
        await desktopPage.UnrouteAsync("**/reports/*/*/read");
        var readOnBackend = false;
        for (var attempt = 0; attempt < 30 && !readOnBackend; attempt++)
        {
            var current = await playerHttpClient.GetFromJsonAsync<BattleReportResponse[]>(
                $"/api/v1/worlds/{playerSettlement.WorldId}/reports", cancellationToken);
            readOnBackend = current!.Single().Read;
            if (!readOnBackend) await Task.Delay(500, cancellationToken);
        }
        Assert.True(readOnBackend, "Opening a report right before a reload must still mark it read on the backend.");

        await desktopPage.ReloadAsync(new PageReloadOptions { Timeout = 120_000 });
        await canvas.WaitForAsync(new LocatorWaitForOptions { State = WaitForSelectorState.Visible, Timeout = 60_000 });
        await Assertions.Expect(panelToggle).ToBeVisibleAsync(new() { Timeout = 30_000 });
        await Assertions.Expect(panelBadge).ToHaveCountAsync(0);
        await Assertions.Expect(menuBadge).ToHaveCountAsync(0);

        // Reports sits in the avatar menu (HudNav), not inline in the bar. This
        // player is a local, account-less one (BuildLoginInitScript), so the
        // avatar spot is the returning-player trigger; an account would show
        // the account-menu trigger instead. Same rule as e2e's clickHudMenuEntry.
        var accountMenuTrigger = desktopPage.Locator(
            "[data-testid=\"account-menu-trigger\"], [data-testid=\"returning-player-trigger\"]");
        await Assertions.Expect(accountMenuTrigger).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await accountMenuTrigger.ClickAsync();
        var reportsLink = desktopPage.Locator("[data-testid=\"menu-entry-reports\"]");
        await Assertions.Expect(reportsLink).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await reportsLink.ClickAsync();

        var reportsModal = desktopPage.Locator("[data-testid=\"reports-modal\"]");
        await Assertions.Expect(reportsModal).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await desktopPage.WaitForURLAsync(url => new Uri(url).Query == "?reports", new PageWaitForURLOptions { Timeout = 10_000 });
        await Assertions.Expect(reportsModal.Locator(".close-button")).ToBeVisibleAsync();

        var reportRow = reportsModal.Locator("[data-testid=\"report-row\"]").Filter(new LocatorFilterOptions { HasText = "Victory" });
        await Assertions.Expect(reportRow).ToBeVisibleAsync(new() { Timeout = 15_000 });
        await reportsModal.ScreenshotAsync(new LocatorScreenshotOptions
        {
            Path = Path.Combine(screenshotsDir, "reports-modal-desktop-list.png"),
        });

        // A row expands in place, under its own header: the list stays, and the URL does not change.
        await reportRow.ClickAsync();
        await Assertions.Expect(reportsModal.Locator("[data-testid=\"report-detail\"]")).ToBeVisibleAsync(new() { Timeout = 15_000 });
        Assert.Equal("?reports", new Uri(desktopPage.Url).Query);
        await reportsModal.ScreenshotAsync(new LocatorScreenshotOptions
        {
            Path = Path.Combine(screenshotsDir, "reports-modal-desktop-detail.png"),
        });

        await reportRow.ClickAsync();
        await Assertions.Expect(reportsModal.Locator("[data-testid=\"report-detail\"]")).Not.ToBeVisibleAsync(new() { Timeout = 15_000 });

        await reportsModal.Locator(".close-button").ClickAsync();
        await Assertions.Expect(reportsModal).Not.ToBeVisibleAsync(new() { Timeout = 15_000 });
        await desktopPage.WaitForURLAsync(url => SettlementUrl.IsMatch(url), new PageWaitForURLOptions { Timeout = 10_000 });
        await Assertions.Expect(canvas).ToBeVisibleAsync();

        Assert.Empty(desktopConsoleErrors);

        // --- Phone: the chip under the building-info switch opens the reports sheet ---
        var chipContext = await browser.NewContextAsync(new BrowserNewContextOptions
        {
            ViewportSize = new ViewportSize { Width = 390, Height = 844 },
            HasTouch = true,
            IsMobile = true,
        });
        var chipPage = await chipContext.NewPageAsync();
        var chipConsoleErrors = chipPage.CollectConsoleErrors();
        await chipPage.AddInitScriptAsync(BuildLoginInitScript(playerOwnerId, playerSettlement.Id.ToString()));
        await chipPage.GotoAsync($"{frontendUrl}settlement", new PageGotoOptions { Timeout = 120_000 });

        var chip = chipPage.Locator("[data-testid=\"reports-chip\"]");
        await Assertions.Expect(chip).ToBeVisibleAsync(new() { Timeout = 60_000 });
        var infoToggleBox = await chipPage.Locator("[data-testid=\"building-info-toggle\"]").BoundingBoxAsync();
        var chipBox = await chip.BoundingBoxAsync();
        if (infoToggleBox is not null && chipBox is not null)
        {
            Assert.InRange(chipBox.X, infoToggleBox.X - 1, infoToggleBox.X + 1);
            Assert.InRange(chipBox.Y - (infoToggleBox.Y + infoToggleBox.Height), 7, 9);
        }

        await chip.TapAsync();
        await Assertions.Expect(chipPage.Locator("[data-testid=\"reports-sheet\"]")).ToBeVisibleAsync(new() { Timeout = 15_000 });
        Assert.Empty(chipConsoleErrors);

        // --- Phone: a deep link straight into the report detail renders the
        // modal fullscreen over the (also freshly restored) settlement view ---
        var phoneContext = await browser.NewContextAsync(new BrowserNewContextOptions
        {
            ViewportSize = new ViewportSize { Width = 390, Height = 844 },
            HasTouch = true,
            IsMobile = true,
        });
        var phonePage = await phoneContext.NewPageAsync();
        var phoneConsoleErrors = phonePage.CollectConsoleErrors();

        await phonePage.AddInitScriptAsync(BuildLoginInitScript(playerOwnerId, playerSettlement.Id.ToString()));
        await phonePage.GotoAsync($"{frontendUrl}settlement?report={reportId}", new PageGotoOptions { Timeout = 120_000 });

        var phoneModal = phonePage.Locator("[data-testid=\"reports-modal\"]");
        await Assertions.Expect(phoneModal).ToBeVisibleAsync(new() { Timeout = 30_000 });

        var modalBox = await phoneModal.BoundingBoxAsync()
            ?? throw new InvalidOperationException("The mobile reports modal never rendered a bounding box.");
        Assert.InRange(modalBox.X, -1, 1);
        Assert.InRange(modalBox.Width, 385, 395);

        await Assertions.Expect(phoneModal.Locator(".back-button")).ToBeVisibleAsync();
        Assert.Equal(0, await phoneModal.Locator(".close-button").CountAsync());
        await Assertions.Expect(phoneModal.Locator("[data-testid=\"report-detail\"]")).ToBeVisibleAsync(new() { Timeout = 15_000 });

        await phoneModal.ScreenshotAsync(new LocatorScreenshotOptions
        {
            Path = Path.Combine(screenshotsDir, "reports-modal-phone-detail.png"),
        });

        var overflows = await phoneModal.EvaluateAsync<bool>("el => el.scrollWidth > el.clientWidth + 1");
        Assert.False(overflows, "The mobile reports panel overflows its own viewport width.");

        await phoneModal.Locator(".back-button").TapAsync();
        await Assertions.Expect(phoneModal).Not.ToBeVisibleAsync(new() { Timeout = 15_000 });
        await phonePage.WaitForURLAsync(url => SettlementUrl.IsMatch(url), new PageWaitForURLOptions { Timeout = 10_000 });

        Assert.Empty(phoneConsoleErrors);
    }

    /// <summary>
    /// Sets the same <c>localStorage</c> keys a returning player's reload
    /// restores from (see <c>stores/player.ts</c>'s <c>stablePlayerId</c>/
    /// <c>persistedSettlementId</c>/<c>persistedOnboardingComplete</c>) —
    /// this is how an anonymous, already-founded player is "logged in" for
    /// this test's two browser contexts, rather than through
    /// <c>LoginView</c>/a JWT, which a plain anonymous player never uses
    /// either (see this class's own remarks).
    /// </summary>
    /// <remarks>
    /// Plain statements, not a <c>() => { ... }</c> function: Playwright .NET's
    /// <c>AddInitScriptAsync(string)</c> evaluates the string as script source
    /// (unlike the JS API, which also accepts a function and calls it), so a
    /// bare arrow function would only be defined, never run — the keys would
    /// never be set and the router would bounce <c>/settlement</c> to the
    /// landing page, where the in-game HUD (and its Reports link) never shows.
    /// </remarks>
    private static string BuildLoginInitScript(string ownerId, string settlementId) => $"""
        localStorage.setItem('bjarnoy.playerId', {System.Text.Json.JsonSerializer.Serialize(ownerId)});
        localStorage.setItem('bjarnoy.settlementId', {System.Text.Json.JsonSerializer.Serialize(settlementId)});
        localStorage.setItem('bjarnoy.onboardingComplete', '1');
        """;
}
