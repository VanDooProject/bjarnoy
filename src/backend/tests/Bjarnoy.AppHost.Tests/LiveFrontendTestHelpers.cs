using System.Net.Http.Headers;
using System.Net.Http.Json;
using Aspire.Hosting;
using Aspire.Hosting.ApplicationModel;
using Aspire.Hosting.Testing;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.World;
using Microsoft.Playwright;
using Bjarnoy.TestSupport;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Shared browser-driving steps every AppHost e2e test needs before it can
/// get to whatever it's actually testing: founding the one starting
/// settlement a fresh live world hands a brand-new player. Extracted from
/// <see cref="FoundingSettlementPersistenceTests"/> (the original, and still
/// the regression test for the founding flow itself) so the troop-system e2e
/// tests (training, dispatch) don't each re-implement the same click-retry
/// dance just to get a settlement to work with.
/// </summary>
public static class LiveFrontendTestHelpers
{
    /// <summary>
    /// Whether the page is ready to hand over a founding click point:
    /// <c>window.__settlementRenderer()</c> (installed at the end of
    /// LandingView's <c>onMounted</c>) resolves to a renderer that is still
    /// previewing a plot. The canvas becoming visible is NOT the same signal —
    /// the hook is installed a few statements later, and in live mode that is
    /// behind <c>bootstrapLiveWorld</c>/<c>refreshPlotSuggestion</c>, so on a
    /// cold Vite dev server the two can be seconds apart.
    /// </summary>
    private const string ClickPointReadyScript = """
        () => {
          const renderer = window.__settlementRenderer?.();
          return !!(renderer && renderer.previewCenter);
        }
        """;

    /// <summary>
    /// Reads the live plot's exact screen point from the page's own renderer,
    /// the same way <c>e2e/helpers.ts</c>'s <c>claimLandfall</c> does:
    /// <c>window.__settlementRenderer().previewCenter</c> is LandingView's
    /// <c>previewCoord</c> (live mode: <c>world.plotSuggestion.plot</c>), and
    /// <c>hexCenterScreen</c> is the renderer's own camera math converting
    /// that coordinate to a screen point. Only ever called once
    /// <see cref="ClickPointReadyScript"/> has reported ready, so a null here
    /// means the preview went away again mid-flight rather than "not yet".
    /// </summary>
    private const string ClickPointScript = """
        () => {
          const renderer = window.__settlementRenderer?.();
          if (!renderer?.previewCenter) return null;
          const p = renderer.hexCenterScreen(renderer.previewCenter);
          return [p.x, p.y];
        }
        """;

    /// <summary>
    /// What the page can actually tell us about why a click point was not
    /// available, for the exception message. The original failure this exists
    /// for reported only "never founded" with an empty console, which cannot
    /// distinguish "the hook was never installed" from "the hook was there but
    /// the preview had already been torn down" — two completely different
    /// bugs, neither diagnosable from CI without this.
    /// </summary>
    private const string ClickPointDiagnosticsScript = """
        () => {
          const hook = window.__settlementRenderer;
          if (typeof hook !== 'function') return 'hook not installed';
          const renderer = hook();
          if (!renderer) return 'hook installed, but it resolved to no renderer (canvas unmounted?)';
          if (!renderer.previewCenter) return 'renderer present, but previewCenter is unset (already founded, or preview torn down)';
          return 'ready';
        }
        """;

    /// <summary>
    /// Navigates <paramref name="page"/> to <paramref name="frontendUrl"/> and
    /// founds the starting settlement through the real UI, the same way a
    /// brand-new player does. Returns once the stepper confirms
    /// <c>player.hasFoundedSettlement</c> is true (mirrors
    /// <see cref="FoundingSettlementPersistenceTests"/>'s own click-retry loop
    /// and its reasoning — see that file for why the retry exists).
    /// </summary>
    /// <remarks>
    /// Close any other page of the same browser that still draws a map before
    /// calling this: the founding's first settled frames compile shaders and
    /// upload textures on the browser's one GPU process (software GL in CI),
    /// behind every other page's frames, and the settled-camera wait below can
    /// run out before they land.
    /// </remarks>
    public static async Task FoundStartingSettlementAsync(IPage page, string frontendUrl)
    {
        await page.GotoAsync($"{frontendUrl}#no-intro", new PageGotoOptions { Timeout = 120_000 });

        // This is the bug FoundingSettlementPersistenceTests exists for:
        // DemoModeBadge.vue only renders while config.ts's DEMO_MODE is true,
        // which it wrongly defaults to whenever the frontend doesn't know
        // about a real backend.
        await Assertions.Expect(page.GetByText("Demo mode")).Not.ToBeVisibleAsync(new() { Timeout = 15_000 });

        var firstStep = page.Locator("[data-testid=\"onboarding-checklist\"] .step").First;
        var canvas = page.Locator("canvas");
        // The canvas mounts only once PixiJS has a WebGL context and its
        // first frame ready — on a cold, unbundled Vite dev server under
        // headless Chromium with no real GPU, that first frame has taken
        // close to Playwright's 30s default actionability timeout on its
        // own. Wait for it explicitly, once, with real headroom.
        await canvas.WaitForAsync(new LocatorWaitForOptions { State = WaitForSelectorState.Visible, Timeout = 60_000 });

        // Diagnostic-only capture for the exception message below — not an
        // assertion on its own. Scoped to just this call (not the whole
        // test's own CollectConsoleErrors(), which a caller may also be
        // using for its own final assertion).
        var consoleMessages = new List<string>();
        void OnConsole(object? _, IConsoleMessage msg) => consoleMessages.Add($"[{msg.Type}] {msg.Text}");
        page.Console += OnConsole;

        // docs/plans/landing-page-defects.md's "Test debt this work must pay
        // off": this used to click a hardcoded `0.66 × width` pixel and lean
        // on the retry loop below to paper over the fact that the target
        // wasn't actually known — which silently broke the moment the
        // pre-founding camera framing changed (L4/L5). The click point now
        // comes from the renderer's own camera math instead.
        //
        // Waiting for the hook explicitly, rather than folding "not ready yet"
        // into the click retry: the canvas turning visible does NOT imply the
        // hook is installed (see ClickPointReadyScript), so a hook that was
        // merely slow used to burn all ten attempts silently and fail as
        // "never founded" with an empty console — indistinguishable from a
        // click that landed on the wrong hex. A dedicated wait with its own
        // generous timeout separates "the page never offered a plot" from
        // "the plot was offered and clicking it didn't found", and the
        // diagnostic below says which.
        try
        {
            await page.WaitForFunctionAsync(ClickPointReadyScript, null, new() { Timeout = 60_000 });
        }
        catch (PlaywrightException ex)
        {
            page.Console -= OnConsole;
            var state = await page.EvaluateAsync<string>(ClickPointDiagnosticsScript);
            throw new InvalidOperationException(
                $"The landing page never offered a founding plot ({state}). "
                + $"URL: {page.Url}. "
                + $"Recent console messages: [{string.Join(" | ", consoleMessages.TakeLast(20))}]",
                ex);
        }

        var founded = false;
        var foundedVia = "nothing";
        for (var attempt = 0; attempt < 10 && !founded; attempt++)
        {
            var box = await canvas.BoundingBoxAsync()
                ?? throw new InvalidOperationException("Map canvas never rendered a bounding box.");

            // Re-read every attempt rather than once before the loop: a failed
            // founding re-requests the suggestion (LandingView's `foundHere`
            // catch -> `refreshPreview`), which can legitimately move the plot
            // to a different hex between attempts.
            var point = await page.EvaluateAsync<double[]?>(ClickPointScript);
            if (point is null)
            {
                // Ready a moment ago but not now: the preview was torn down
                // mid-flight, which most likely means a previous attempt's
                // click DID found and the view has already flipped into
                // settlement mode. There is no plot left to click, so settle
                // it on the stepper rather than burning the remaining attempts
                // clicking into a view that can no longer found.
                try
                {
                    await Assertions.Expect(firstStep).ToHaveClassAsync(new System.Text.RegularExpressions.Regex(@"\bdone\b"), new() { Timeout = 10_000 });
                    founded = true;
                    foundedVia = "the preview was gone before a click";
                }
                catch (PlaywrightException)
                {
                    // Genuinely gone without founding — fall through to the
                    // diagnostic throw below.
                }

                break;
            }

            await page.Mouse.ClickAsync(box.X + (float)point[0], box.Y + (float)point[1]);
            try
            {
                await Assertions.Expect(firstStep).ToHaveClassAsync(new System.Text.RegularExpressions.Regex(@"\bdone\b"), new() { Timeout = 2_000 });
                founded = true;
                foundedVia = "a click on the plot";
            }
            catch (PlaywrightException)
            {
                await page.WaitForTimeoutAsync(1_000);
            }
        }

        if (!founded)
        {
            page.Console -= OnConsole;
            // LandingView.vue's own status line — "Making landfall…" while a
            // request is in flight, or the "You can't found there — pick one
            // of the glowing plots" hint when the click didn't land on an
            // exact, unclaimed start position (see startPositionAt, issue
            // #96) — is the difference between "the request never went out"
            // and "the click hit the wrong hex", so surface it rather than
            // leaving this exception to guess.
            var heroStatus = await page.Locator(".founding-col .status").AllTextContentsAsync();
            var recentConsole = consoleMessages.Count > 20
                ? consoleMessages.Skip(consoleMessages.Count - 20)
                : consoleMessages;
            throw new InvalidOperationException(
                "Clicking the starter plot never founded a settlement. "
                + $"Hero status: [{string.Join(" | ", heroStatus)}]. "
                + $"Recent console messages: [{string.Join(" | ", recentConsole)}]");
        }

        // Founding starts the renderer's founding ease (animateCameraTo):
        // until it lands every hex's hexCenterScreen is still sliding toward
        // the settlement framing, so a caller that reads a hex's screen point
        // right after this returns (ClickHexAsync) and clicks it hits
        // whatever hex has moved under that point by then — the ring opens on
        // the wrong hex or not at all. Same wait as the demo suite's
        // e2e/helpers.ts claimLandfall: no preview and not animating is the
        // settled camera.
        try
        {
            await page.WaitForFunctionAsync(SettledCameraScript, null, new() { Timeout = 15_000 });
        }
        catch (TimeoutException)
        {
            // Seen once on CI (2026-12-09) with no other trace: say which half never settled, so the next occurrence shows the cause.
            var state = await page.EvaluateAsync<string>(CameraStateScript);
            throw new InvalidOperationException(
                $"The camera never settled after founding (founded via {foundedVia}). State: {state}. "
                + $"Recent console messages: [{string.Join(" | ", consoleMessages.TakeLast(20))}]");
        }
        finally
        {
            page.Console -= OnConsole;
        }
    }

    /// <summary>What <see cref="SettledCameraScript"/> looks at, as text for a failure message.</summary>
    private const string CameraStateScript = """
        () => {
          const renderer = window.__settlementRenderer?.();
          return JSON.stringify({
            url: location.pathname,
            hook: typeof window.__settlementRenderer,
            renderer: !!renderer,
            previewCenter: renderer?.previewCenter ?? null,
            cameraAnimating: renderer?.cameraAnimating ?? null,
            hidden: document.hidden,
          });
        }
        """;

    /// <summary>
    /// Whether the founding hand-off has finished on the canvas:
    /// <c>previewCenter</c> is cleared by the same <c>updateOptions</c> call
    /// that starts the camera ease, so no preview and not animating means the
    /// camera has settled on the new settlement.
    /// </summary>
    private const string SettledCameraScript = """
        () => {
          const renderer = window.__settlementRenderer?.();
          return !!renderer && !renderer.previewCenter && !renderer.cameraAnimating;
        }
        """;

    /// <summary>
    /// Clicks the hex at axial <paramref name="q"/>/<paramref name="r"/> —
    /// same technique <see cref="ClickPointScript"/> uses for the founding
    /// click, and the same one <c>e2e/pages/SettlementPage.ts</c>'s
    /// <c>clickHex</c>/<c>findHex</c> use in the demo Playwright suite:
    /// <c>window.__settlementRenderer().hexCenterScreen({q, r})</c> converts
    /// the hex to a screen point via the renderer's own camera math, added to
    /// the canvas's own bounding box. Opens whatever ring menu that hex
    /// offers (LandingView's onboarding ring, or SettlementView's full one) —
    /// the caller clicks the ring bubble it wants next.
    /// </summary>
    /// <remarks>
    /// <c>Mouse.ClickAsync</c> skips the hit-target check a locator click does, so the click goes to whatever is on top
    /// of that point. Right after founding that can be the map's status overlay ("Lifting the fog…", <c>hud.mapStatus.revealingMap</c> in
    /// <c>MapStatusOverlay.vue</c>): it covers the whole map and takes every pointer event until the first fog mask has
    /// arrived, so on a cold API a click there never reaches the map and no ring opens. Waits for the point to be on
    /// the canvas itself first, which is what "the map takes this click" means.
    /// </remarks>
    public static async Task ClickHexAsync(IPage page, int q, int r)
    {
        double[] point;
        try
        {
            var handle = await page.WaitForFunctionAsync(HexClickPointOnCanvasScript, new { q, r }, new() { Timeout = 60_000 });
            point = (await handle.JsonValueAsync<double[]>())!;
        }
        catch (PlaywrightException ex)
        {
            var covering = await page.EvaluateAsync<string>(HexClickPointCoverScript, new { q, r });
            throw new InvalidOperationException($"Hex {q},{r} never became clickable on the map: {covering}.", ex);
        }

        await page.Mouse.ClickAsync((float)point[0], (float)point[1]);
    }

    /// <summary>
    /// The page point of hex <c>{q, r}</c>'s centre when the element there is the map canvas, else a falsy value (so
    /// <c>WaitForFunctionAsync</c> keeps polling).
    /// </summary>
    private const string HexClickPointOnCanvasScript = """
        (coord) => {
          const renderer = window.__settlementRenderer?.();
          const canvas = document.querySelector('canvas');
          if (!renderer || !canvas) return null;
          const p = renderer.hexCenterScreen(coord);
          const rect = canvas.getBoundingClientRect();
          const x = rect.left + p.x;
          const y = rect.top + p.y;
          return document.elementFromPoint(x, y) === canvas ? [x, y] : null;
        }
        """;

    /// <summary>What sits on top of hex <c>{q, r}</c>'s click point, for <see cref="ClickHexAsync"/>'s timeout message.</summary>
    private const string HexClickPointCoverScript = """
        (coord) => {
          const renderer = window.__settlementRenderer?.();
          const canvas = document.querySelector('canvas');
          if (!renderer || !canvas) return `renderer ${!!renderer}, canvas ${!!canvas}`;
          const p = renderer.hexCenterScreen(coord);
          const rect = canvas.getBoundingClientRect();
          const el = document.elementFromPoint(rect.left + p.x, rect.top + p.y);
          if (!el) return `point ${Math.round(rect.left + p.x)},${Math.round(rect.top + p.y)} is outside the viewport`;
          const owner = el.closest('[data-testid]');
          return `covered by <${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`
            + (owner ? ` in [data-testid=${owner.getAttribute('data-testid')}]` : '')
            + ` "${(el.textContent ?? '').trim().slice(0, 80)}"`;
        }
        """;

    /// <summary>
    /// Sets the map's "Smooth edges" setting (<c>lib/perf/antialiasPreference.ts</c>) to off, the way a player does: through
    /// its own localStorage key, before the app loads. MSAA multiplies the fill cost of every frame on CI's software
    /// renderer, and each frame the renderer is slow to produce is one more the page's animations (the ring's layer swap
    /// waits on them) have to wait for. Same as the demo suite's <c>antialias: 'off'</c> in <c>e2e/fixtures.ts</c>; only
    /// geometry edges change with it, so it is for tests whose assertions are DOM and game state.
    /// </summary>
    public static Task TurnSmoothEdgesOffAsync(IPage page) =>
        page.AddInitScriptAsync("() => { try { window.localStorage.setItem('bjarnoy.antialias', 'off'); } catch { /* storage blocked: stays on */ } }");

    /// <summary>
    /// Builds <paramref name="building"/> through the open ring menu the way a player does: the Build hub, then
    /// <paramref name="category"/>, then the building bubble. The onboarding ring is the map's own two-lane ring
    /// (<c>useBuildRing</c>). A category that holds only this one building on the hex is not offered: the building then
    /// stands on the Build lane itself, so pass <c>null</c> as the category. Waits for each layer swap to land, as
    /// RingMenu ignores navigation clicks until it has.
    /// </summary>
    public static async Task BuildThroughRingAsync(IPage page, string? category, string building)
    {
        await page.EvaluateAsync(RingTimelineScript);
        var swapped = page.Locator(".ring-backdrop:not([data-swapping])");
        var build = page.Locator(".ring-bubble", new PageLocatorOptions { HasText = "Build" }).First;
        await Assertions.Expect(build).ToBeVisibleAsync(new() { Timeout = 10_000 });
        await build.ClickAsync();
        await ExpectSwapLandedAsync(page, swapped, "Build");
        if (category is not null)
        {
            var categoryBubble = page.Locator(".ring-bubble:not(.back):not(.child)", new PageLocatorOptions { HasText = category }).First;
            await Assertions.Expect(categoryBubble).ToBeVisibleAsync(new() { Timeout = 10_000 });
            await categoryBubble.ClickAsync();
            await ExpectSwapLandedAsync(page, swapped, category);
        }
        var buildingBubble = page.Locator(category is null ? ".ring-bubble:not(.back):not(.child)" : ".ring-bubble.child", new PageLocatorOptions { HasText = building }).First;
        await Assertions.Expect(buildingBubble).ToBeVisibleAsync(new() { Timeout = 10_000 });
        await buildingBubble.ClickAsync();
    }

    /// <summary>
    /// How long a layer swap may take to land. The swap is only Web Animations (~0.25 s under reduced motion, under 1 s
    /// otherwise), but they finish a frame at a time, and on CI's software renderer one frame of the map takes hundreds of
    /// ms: swaps were seen at 4.4 and 5.5 s there, past Playwright's 5 s default. Same budget as this class's other
    /// element waits.
    /// </summary>
    private const float SwapLandedTimeoutMs = 10_000;

    /// <summary>
    /// Waits for the layer swap after clicking <paramref name="clicked"/> to land. On a timeout the exception carries what
    /// the page showed: a count of 0 means either the ring is gone or it is stuck mid-swap (<c>data-swapping</c> never
    /// cleared), and only the DOM state plus the timeline from <see cref="RingTimelineScript"/> can tell those apart —
    /// this flake (the ring "closing" right after Build) could not be reproduced locally, only on CI.
    /// </summary>
    private static async Task ExpectSwapLandedAsync(IPage page, ILocator swapped, string clicked)
    {
        try
        {
            await Assertions.Expect(swapped).ToHaveCountAsync(1, new() { Timeout = SwapLandedTimeoutMs });
        }
        catch (PlaywrightException ex)
        {
            string state;
            try
            {
                state = await page.EvaluateAsync<string>(RingStateScript);
            }
            catch (PlaywrightException diagnosticsFailed)
            {
                state = $"(ring state unavailable: {diagnosticsFailed.Message})";
            }
            throw new InvalidOperationException($"The ring's layer swap after clicking \"{clicked}\" never landed. Ring state: {state}", ex);
        }
    }

    /// <summary>
    /// Records, from now until the next navigation, the pointer events the page receives (with their target) and every
    /// ring backdrop mount, unmount and <c>data-swapping</c> change, timestamped, into <c>window.__ringTimeline</c>.
    /// Read only by <see cref="RingStateScript"/> when a swap wait fails. Re-running it keeps the existing recorder.
    /// </summary>
    private const string RingTimelineScript = """
        () => {
          if (window.__ringTimeline) return;
          const log = (window.__ringTimeline = []);
          const at = () => Math.round(performance.now());
          const describe = (el) => (el && el.nodeType === 1 ? `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || '').trim().slice(0, 24)}"` : String(el));
          for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'contextmenu']) {
            window.addEventListener(type, (e) => log.push(`${at()} ${type} ${Math.round(e.clientX ?? -1)},${Math.round(e.clientY ?? -1)} ${describe(e.target)}`), true);
          }
          const isRing = (n) => n.nodeType === 1 && (n.matches('.ring-backdrop') || n.querySelector('.ring-backdrop'));
          new MutationObserver((records) => {
            for (const r of records) {
              if (r.type === 'attributes') log.push(`${at()} data-swapping=${r.target.getAttribute('data-swapping')}`);
              for (const n of r.addedNodes) if (isRing(n)) log.push(`${at()} ring mounted`);
              for (const n of r.removedNodes) if (isRing(n)) log.push(`${at()} ring removed`);
            }
          }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-swapping'] });
        }
        """;

    /// <summary>The ring's DOM at the moment a swap wait failed, its running animations, and the recorded timeline.</summary>
    private const string RingStateScript = """
        () => {
          const backdrops = [...document.querySelectorAll('.ring-backdrop')].map((b) => ({
            swapping: b.getAttribute('data-swapping'),
            bubbles: [...b.querySelectorAll('.ring-bubble')].map((x) => `${[...x.classList].join('.')} "${(x.textContent || '').trim()}"`),
            animations: b.getAnimations({ subtree: true }).map((a) => `${a.playState}@${Math.round(a.currentTime ?? -1)}`),
          }));
          return JSON.stringify({ now: Math.round(performance.now()), backdrops, timeline: (window.__ringTimeline || []).slice(-60) });
        }
        """;

    /// <summary>
    /// Logs in as the seeded admin account and returns an <see cref="HttpClient"/>
    /// carrying its bearer token — the "Log in as admin" dashboard-URL trick
    /// <see cref="TroopTrainingAndDispatchTests"/> and several other tests each
    /// re-implement inline (the generated one-time admin username/password is
    /// otherwise only discoverable from outside the AppHost process via that
    /// query string — see <c>AppHost.cs</c>). Extracted here as a single
    /// reusable helper for new tests to build on, without touching any of
    /// those existing call sites' own inline copies.
    /// </summary>
    public static async Task<HttpClient> LoginAsAdminAsync(
        DistributedApplication app, ResourceNotificationService resourceNotifications, CancellationToken cancellationToken)
    {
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

        var adminHttpClient = app.CreateHttpClient("api");
        var adminLogin = await adminHttpClient.PostAsJsonAsync(
            "/api/v1/auth/login",
            new LoginRequest(adminQuery["username"], adminQuery["password"]),
            cancellationToken);
        adminLogin.EnsureSuccessStatusCode();
        var adminAuth = (await adminLogin.Content.ReadFromJsonAsync<AuthResponse>(cancellationToken))!;
        adminHttpClient.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", adminAuth.AccessToken);

        return adminHttpClient;
    }

    /// <summary>
    /// The hex nearest <paramref name="centre"/> within the level-1 claim (radius 2) where a guided building of
    /// <paramref name="terrain"/> ("grass" for the Reindeer Herder, "forest" for the Lumberjack) can actually be queued:
    /// that terrain, not a river hex and not a camp hex — the two refusals of <c>Settlement.PlanBuild</c> a plain terrain
    /// check misses. A start position only promises one forest and two grass neighbours by terrain; about one start in
    /// twenty has a river or a camp on the first of them, and every test of a run shares the run's one random-seed world,
    /// so a "first grass neighbour" pick failed all guided-build tests of such a run together (409 on the queue POST, or
    /// no Reindeer Herder in the ring). <paramref name="apiClient"/> must carry the founder's <c>X-Owner-Id</c>: camps
    /// ship only for an island the caller has seen.
    /// </summary>
    public static async Task<HexCoord> FindGuidedBuildHexAsync(
        HttpClient apiClient, Guid worldId, HexCoord centre, string terrain, CancellationToken cancellationToken)
    {
        const int claimRadius = 2;
        var chunk = await apiClient.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{worldId}/tiles?qMin={centre.Q - claimRadius}&qMax={centre.Q + claimRadius}"
            + $"&rMin={centre.R - claimRadius}&rMax={centre.R + claimRadius}",
            cancellationToken);
        var islands = await apiClient.GetFullIslandsAsync(worldId, cancellationToken);
        var island = islands!.Single(i => i.StartPositions.Any(p => p.Q == centre.Q && p.R == centre.R));
        var blocked = island.RiverTiles.Select(t => new HexCoord(t.Q, t.R))
            .Concat(island.Camps.Select(c => new HexCoord(c.Q, c.R)))
            .ToHashSet();

        return chunk!.Tiles
            .Select(t => (Coord: new HexCoord(t.Q, t.R), t.Terrain))
            .Where(t => t.Terrain == terrain && !blocked.Contains(t.Coord))
            .Select(t => t.Coord)
            .Where(c => centre.DistanceTo(c) is >= 1 and <= claimRadius)
            .OrderBy(c => centre.DistanceTo(c))
            .ThenBy(c => c.Q)
            .ThenBy(c => c.R)
            .First();
    }

    /// <summary>
    /// <see cref="HttpResponseMessage.EnsureSuccessStatusCode"/> with the response body in the failure: a refused build
    /// answers 409 with a ProblemDetails whose <c>rejection</c> names the rule, and the bare status code hides it.
    /// </summary>
    public static async Task EnsureSuccessWithBodyAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        if (!response.IsSuccessStatusCode)
        {
            var body = await response.Content.ReadAsStringAsync(cancellationToken);
            throw new HttpRequestException(
                $"{(int)response.StatusCode} ({response.StatusCode}) from {response.RequestMessage?.Method} "
                + $"{response.RequestMessage?.RequestUri}: {body}",
                null,
                response.StatusCode);
        }
    }

    /// <summary>
    /// Waits for the HUD's construction card (<c>.status-card</c>) to hide. It only hides once a settlement poll
    /// answer with the finished queue is applied (<c>applySettlementResponse</c> in <c>stores/world.ts</c>), so when
    /// it doesn't, the failure carries what the page asked the API (see <see cref="PageApiRequests"/>) and the HUD
    /// state it is drawing from (<see cref="HudStateScript"/>): enough to tell a poll that never went out from one that
    /// never came back or one that came back with the old queue.
    /// </summary>
    public static async Task ExpectStatusCardHiddenAsync(IPage page, PageApiRequests apiRequests, float timeout)
    {
        try
        {
            await Assertions.Expect(page.Locator(".status-card")).ToBeHiddenAsync(new() { Timeout = timeout });
        }
        catch (Exception ex) when (ex is PlaywrightException or TimeoutException)
        {
            string hud;
            try
            {
                // Bounded: a wedged page must not hide the original failure behind the runner's timeout.
                hud = await page.EvaluateAsync<string>(HudStateScript).WaitAsync(TimeSpan.FromSeconds(5));
            }
            catch (PlaywrightException readFailure)
            {
                hud = $"(could not read: {readFailure.Message})";
            }
            catch (System.TimeoutException)
            {
                hud = "(could not read: the page did not answer within 5 s)";
            }
            throw new InvalidOperationException(
                $"The construction card did not hide within {timeout / 1000:0.#} s.\n"
                + $"HUD state: {hud}\n"
                + $"API requests: {apiRequests.Describe()}",
                ex);
        }
    }

    /// <summary>
    /// The world store's HUD queue and the connection store's failing polls, read through the Pinia instance the app
    /// already hangs off its root element (<c>#app.__vue_app__</c>, set by Vue's <c>mount</c> in every build). The poll
    /// in-flight set (<c>pollsInFlight</c>) is module-private and not readable here; a settlement request still pending
    /// in the API request list is its trace.
    /// </summary>
    private const string HudStateScript = """
        () => {
          const pinia = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia;
          const world = pinia?.state.value.world;
          const issues = pinia?.state.value.connectionStatus?.issues ?? {};
          const now = Date.now();
          return JSON.stringify({
            now,
            url: location.pathname,
            hidden: document.hidden,
            pinia: !!pinia,
            selectedSettlementId: world?.selectedSettlementId ?? null,
            queueFetchedAt: world?.hud?.queueFetchedAt ?? null,
            queueAgeMs: world?.hud?.queueFetchedAt ? now - world.hud.queueFetchedAt : null,
            queue: world?.hud?.queue ?? null,
            buildings: (world?.hud?.buildings ?? []).map((b) => `${b.type}@${b.q},${b.r} L${b.level}`),
            failingPolls: Object.fromEntries(Object.entries(issues).map(([key, issue]) =>
              [key, { at: issue.at, failures: issue.failures, error: String(issue.error) }])),
            statusCards: [...document.querySelectorAll('.status-card')].map((el) => el.innerText.replace(/\s+/g, ' ').trim()),
          });
        }
        """;
}
