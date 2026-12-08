using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// External login through the real HTTP stack and database; only Discord's own endpoints (token + @me) are stubbed.
/// </summary>
public abstract partial class ExternalLoginEndpointsTests : IAsyncLifetime
{
    private readonly DiscordStub _discord = new();
    private readonly SteamStub _steam = new();
    private readonly LinkReadGate _linkReads = new();
    private const string PublicBaseUrl = "https://bjarnoy.test";
    private BjarnoyApiFactory _baseFactory = null!;
    private WebApplicationFactory<Program> _factory = null!;

    /// <summary>The database the application runs on in this variant of the suite.</summary>
    protected abstract BjarnoyApiFactory CreateBaseFactory();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _baseFactory = CreateBaseFactory();
        await _baseFactory.MigrateAsync(Ct);
        _factory = _baseFactory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Auth:External:Discord:ClientId", "test-client");
            builder.UseSetting("Auth:External:Discord:ClientSecret", "test-secret");
            builder.UseSetting("Auth:External:Steam:ApiKey", SteamStub.ApiKey);
            builder.UseSetting("Auth:External:PublicBaseUrl", PublicBaseUrl);
            builder.ConfigureTestServices(services =>
            {
                services.AddHttpClient<DiscordLoginProvider>().ConfigurePrimaryHttpMessageHandler(() => _discord);
                services.AddHttpClient<SteamLoginProvider>().ConfigurePrimaryHttpMessageHandler(() => _steam);
                services.ConfigureDbContext<GameDbContext>(options => options.AddInterceptors(_linkReads));
            });
        });
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        await _baseFactory.DisposeAsync();
        _discord.Dispose();
        _steam.Dispose();
        GC.SuppressFinalize(this);
    }

    private static string Unique(string prefix) => $"{prefix}{Guid.CreateVersion7():N}"[..16];

    private HttpClient Client(string? accessToken = null)
    {
        var client = _factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
        if (accessToken is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        }

        return client;
    }

    /// <summary>What the browser holds after the provider round trip: the code from the done URL and its own nonce.</summary>
    private sealed record Pending(string Code, string Nonce);

    /// <summary>Runs start → provider → callback and returns the nonce and the raw Location the callback redirected to.</summary>
    private async Task<(string Nonce, string Location)> CallbackAsync(
        HttpClient client, string discordCode, string intent = "login", string? returnUrl = null,
        string? existingOwnerId = null, string? stateOverride = null, string? extraQuery = null)
    {
        var (state, nonce) = await StartAsync(client, discordCode, intent, returnUrl, existingOwnerId);
        var callback = await client.GetAsync(
            $"/api/v1/auth/external/discord/callback?code={discordCode}&state={Uri.EscapeDataString(stateOverride ?? state)}{extraQuery}", Ct);
        Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
        return (nonce, callback.Headers.Location!.ToString());
    }

    private async Task<(string State, string Nonce)> StartAsync(
        HttpClient client, string discordCode, string intent = "login", string? returnUrl = null, string? existingOwnerId = null)
    {
        var start = await client.PostJsonAsync(
            "/api/v1/auth/external/discord/start", new ExternalStartRequest(intent, returnUrl, existingOwnerId), Ct);
        Assert.Equal(HttpStatusCode.OK, start.StatusCode);
        var body = await start.ReadStrictAsync<ExternalStartResponse>(Ct);
        Assert.False(string.IsNullOrEmpty(body.BrowserNonce));
        var redirect = new Uri(body.RedirectUrl);
        var query = System.Web.HttpUtility.ParseQueryString(redirect.Query);
        Assert.Equal("discord.com", redirect.Host);
        Assert.Equal("S256", query["code_challenge_method"]);
        Assert.Equal("identify", query["scope"]);
        Assert.Equal($"{PublicBaseUrl}/api/v1/auth/external/discord/callback", query["redirect_uri"]);

        // The stub checks the verifier the server later presents against this challenge.
        _discord.Challenges[discordCode] = query["code_challenge"]!;
        return (query["state"]!, body.BrowserNonce);
    }

    private async Task<Pending> CodeAsync(
        HttpClient client, string discordCode, string intent = "login", string? returnUrl = null, string? existingOwnerId = null)
    {
        var (nonce, location) = await CallbackAsync(client, discordCode, intent, returnUrl, existingOwnerId);
        Assert.StartsWith("/auth/external/done?code=", location);
        return new Pending(Uri.UnescapeDataString(location["/auth/external/done?code=".Length..]), nonce);
    }

    private async Task<HttpResponseMessage> CompleteAsync(HttpClient client, Pending pending, string? userName = null) =>
        await client.PostJsonAsync("/api/v1/auth/external/complete", new ExternalCompleteRequest(pending.Code, pending.Nonce, userName), Ct);

    private async Task<AuthResponse> SignUpAsync(string discordCode, string userName, string? existingOwnerId = null)
    {
        using var client = Client();
        var code = await CodeAsync(client, discordCode, existingOwnerId: existingOwnerId);
        var response = await CompleteAsync(client, code, userName);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", body.Status);
        return body.Auth!;
    }

    private static async Task AssertErrorAsync(HttpResponseMessage response, HttpStatusCode status, string error)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(error, (await response.ReadStrictAsync<AuthErrorResponse>(Ct)).Error);
    }

    [Fact]
    public async Task A_new_identity_asks_for_a_name_with_a_suggestion_then_creates_the_account()
    {
        _discord.Users["alice"] = new("1001", "Alice the Bold", "alice99");
        using var client = Client();
        var code = await CodeAsync(client, "alice", returnUrl: "/world/map");

        var first = await (await CompleteAsync(client, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("nameRequired", first.Status);
        Assert.Equal("discord", first.Provider);
        Assert.Equal("Alice the Bold", first.SuggestedUserName);

        // The code survives the name prompt.
        var userName = Unique("alice-");
        var second = await (await CompleteAsync(client, code, userName)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", second.Status);
        Assert.Equal("/world/map", second.ReturnUrl);
        Assert.Equal(userName, second.Auth!.User.UserName);

        using var authed = Client(second.Auth.AccessToken);
        var me = await authed.GetAsync("/api/v1/auth/me", Ct);
        Assert.Equal(HttpStatusCode.OK, me.StatusCode);

        var links = await (await authed.GetAsync("/api/v1/auth/external/links", Ct)).ReadStrictAsync<ExternalLinksResponse>(Ct);
        Assert.False(links.HasPassword);
        var link = Assert.Single(links.Links);
        Assert.Equal("discord", link.Provider);
        Assert.Equal("Alice the Bold", link.DisplayName);

        // A provider-only account has no password to log in with.
        var passwordLogin = await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, "anything-at-all"), Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, passwordLogin.StatusCode);
    }

    [Fact]
    public async Task A_short_display_name_gives_no_suggestion_and_a_bad_chosen_name_is_refused()
    {
        _discord.Users["bo"] = new("1002", "Bo", "bo");
        using var client = Client();
        var code = await CodeAsync(client, "bo");

        var prompt = await (await CompleteAsync(client, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal(string.Empty, prompt.SuggestedUserName);

        await AssertErrorAsync(await CompleteAsync(client, code, "ab"), HttpStatusCode.BadRequest, "invalidUserName");
    }

    [Fact]
    public async Task A_known_identity_signs_in_and_the_code_is_single_use()
    {
        _discord.Users["carol"] = new("1003", "Carol", "carol");
        var created = await SignUpAsync("carol", Unique("carol-"));

        using var client = Client();
        var code = await CodeAsync(client, "carol", returnUrl: "/settings");
        var response = await CompleteAsync(client, code);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", body.Status);
        Assert.Equal("/settings", body.ReturnUrl);
        Assert.Equal(created.User.Id, body.Auth!.User.Id);

        await AssertErrorAsync(await CompleteAsync(client, code), HttpStatusCode.BadRequest, "invalidCode");
    }

    [Fact]
    public async Task An_unknown_code_is_invalid_and_an_expired_one_is_too()
    {
        _discord.Users["dave"] = new("1004", "Dave", "dave");
        using var client = Client();
        await AssertErrorAsync(
            await client.PostJsonAsync("/api/v1/auth/external/complete", new ExternalCompleteRequest("nope", "nonce"), Ct),
            HttpStatusCode.BadRequest, "invalidCode");

        var code = await CodeAsync(client, "dave");
        _baseFactory.Time.Advance(ExternalLoginService.CodeLifetime + TimeSpan.FromSeconds(1));
        await AssertErrorAsync(await CompleteAsync(client, code), HttpStatusCode.BadRequest, "invalidCode");
    }

    [Fact]
    public async Task A_taken_name_is_refused_and_the_code_stays_usable()
    {
        _discord.Users["erin"] = new("1005", "Erin", "erin");
        var taken = Unique("taken-");
        using var plain = Client();
        var register = await plain.PostJsonAsync("/api/v1/auth/register", new RegisterRequest(taken, "correct-horse"), Ct);
        Assert.Equal(HttpStatusCode.OK, register.StatusCode);

        var code = await CodeAsync(plain, "erin");
        await AssertErrorAsync(await CompleteAsync(plain, code, taken.ToUpperInvariant()), HttpStatusCode.Conflict, "userNameTaken");

        var ok = await CompleteAsync(plain, code, Unique("erin-"));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
    }

    [Fact]
    public async Task Signing_up_claims_the_guest_island_of_the_browser()
    {
        _discord.Users["frida"] = new("1006", "Frida", "frida");
        using var client = Client();
        var world = await _baseFactory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];
        var ownerId = Unique("local-owner-");
        var founded = await (await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Fridastad", "Frida", ownerId), Ct))
            .ReadStrictAsync<SettlementResponse>(Ct);

        var auth = await SignUpAsync("frida", Unique("frida-"), ownerId);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var settlement = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == founded.Id, Ct);
        Assert.Equal(auth.User.Id, settlement.UserId);
    }

    [Fact]
    public async Task Linking_while_logged_in_adds_the_identity_and_it_then_logs_in()
    {
        _discord.Users["gwen"] = new("1007", "Gwen", "gwen");
        using var plain = Client();
        var userName = Unique("gwen-");
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);

        using var authed = Client(registered.AccessToken);
        var code = await CodeAsync(authed, "gwen", intent: "link", returnUrl: "/settings");
        var linked = await (await CompleteAsync(authed, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("linked", linked.Status);
        Assert.Equal("discord", linked.Provider);
        Assert.Equal("/settings", linked.ReturnUrl);

        var links = await (await authed.GetAsync("/api/v1/auth/external/links", Ct)).ReadStrictAsync<ExternalLinksResponse>(Ct);
        Assert.True(links.HasPassword);
        Assert.Single(links.Links);

        var viaDiscord = await (await CompleteAsync(plain, await CodeAsync(plain, "gwen"))).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal(registered.User.Id, viaDiscord.Auth!.User.Id);
    }

    [Fact]
    public async Task Link_start_needs_a_login()
    {
        using var client = Client();
        var response = await client.PostJsonAsync(
            "/api/v1/auth/external/discord/start", new ExternalStartRequest("link"), Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task An_identity_already_on_another_account_cannot_be_linked()
    {
        _discord.Users["hans"] = new("1008", "Hans", "hans");
        await SignUpAsync("hans", Unique("hans-"));

        using var plain = Client();
        var other = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("other-"), "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);
        using var authed = Client(other.AccessToken);
        var code = await CodeAsync(authed, "hans", intent: "link");

        await AssertErrorAsync(await CompleteAsync(authed, code), HttpStatusCode.Conflict, "identityLinkedElsewhere");
    }

    [Fact]
    public async Task An_account_cannot_hold_two_identities_of_one_provider()
    {
        _discord.Users["ida"] = new("1009", "Ida", "ida");
        _discord.Users["ida2"] = new("1010", "Ida Two", "ida2");
        var auth = await SignUpAsync("ida", Unique("ida-"));

        using var authed = Client(auth.AccessToken);
        var code = await CodeAsync(authed, "ida2", intent: "link");
        await AssertErrorAsync(await CompleteAsync(authed, code), HttpStatusCode.Conflict, "providerAlreadyLinked");
    }

    [Fact]
    public async Task A_banned_account_cannot_sign_in_through_a_provider()
    {
        _discord.Users["jon"] = new("1011", "Jon", "jon");
        var auth = await SignUpAsync("jon", Unique("jon-"));
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            (await db.Users.SingleAsync(u => u.Id == auth.User.Id, Ct)).Status = UserStatus.Banned;
            await db.SaveChangesAsync(Ct);
        }

        using var client = Client();
        var code = await CodeAsync(client, "jon");
        await AssertErrorAsync(await CompleteAsync(client, code), HttpStatusCode.Forbidden, "accountDisabled");
    }

    [Fact]
    public async Task The_last_login_method_cannot_be_unlinked_until_a_password_is_set()
    {
        _discord.Users["kai"] = new("1012", "Kai Tester", "kai");
        var userName = Unique("kai-");
        var auth = await SignUpAsync("kai", userName);
        using var authed = Client(auth.AccessToken);

        await AssertErrorAsync(
            await authed.DeleteAsync("/api/v1/auth/external/links/discord", Ct), HttpStatusCode.Conflict, "lastLoginMethod");

        var tooShort = await authed.PostJsonAsync("/api/v1/auth/password", new SetPasswordRequest("short"), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, tooShort.StatusCode);

        var set = await authed.PostJsonAsync("/api/v1/auth/password", new SetPasswordRequest("brand-new-password"), Ct);
        Assert.Equal(HttpStatusCode.NoContent, set.StatusCode);

        using var plain = Client();
        var login = await plain.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, "brand-new-password"), Ct);
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        Assert.Equal(HttpStatusCode.NoContent, (await authed.DeleteAsync("/api/v1/auth/external/links/discord", Ct)).StatusCode);
        var links = await (await authed.GetAsync("/api/v1/auth/external/links", Ct)).ReadStrictAsync<ExternalLinksResponse>(Ct);
        Assert.True(links.HasPassword);
        Assert.Empty(links.Links);
    }

    [Fact]
    public async Task A_provider_login_never_asks_for_the_two_factor_code_but_a_password_login_does()
    {
        _discord.Users["tess"] = new("1031", "Tess Tester", "tess");
        var userName = Unique("tess-");
        var auth = await SignUpAsync("tess", userName);
        using var authed = Client(auth.AccessToken);

        // Provider-only account: setup needs no password.
        var setup = await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(), Ct);
        Assert.Equal(HttpStatusCode.OK, setup.StatusCode);
        var secret = (await setup.ReadStrictAsync<TwoFactorSetupResponse>(Ct)).Secret;
        var code = Totp.Compute(Totp.FromBase32(secret), Totp.StepAt(_baseFactory.Time.GetUtcNow()));
        Assert.Equal(
            HttpStatusCode.OK, (await authed.PostJsonAsync("/api/v1/auth/2fa/enable", new TwoFactorCodeRequest(code), Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.NoContent,
            (await authed.PostJsonAsync("/api/v1/auth/password", new SetPasswordRequest("brand-new-password"), Ct)).StatusCode);

        using var client = Client();
        var viaDiscord = await CompleteAsync(client, await CodeAsync(client, "tess"));
        Assert.Equal(HttpStatusCode.OK, viaDiscord.StatusCode);
        var body = await viaDiscord.ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", body.Status);
        Assert.Equal(auth.User.Id, body.Auth!.User.Id);

        var viaPassword = await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, "brand-new-password"), Ct);
        Assert.Equal("twoFactorRequired", (await viaPassword.ReadStrictAsync<TwoFactorRequiredResponse>(Ct)).Status);
    }

    [Fact]
    public async Task Changing_an_existing_password_needs_the_current_one()
    {
        using var plain = Client();
        var userName = Unique("pw-");
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);
        using var authed = Client(registered.AccessToken);

        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/password", new SetPasswordRequest("another-password"), Ct),
            HttpStatusCode.BadRequest, "invalidPassword");
        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/password", new SetPasswordRequest("another-password", "wrong-one-here"), Ct),
            HttpStatusCode.BadRequest, "invalidPassword");

        Assert.Equal(
            HttpStatusCode.NoContent,
            (await authed.PostJsonAsync("/api/v1/auth/password", new SetPasswordRequest("another-password", "correct-horse"), Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.OK,
            (await plain.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, "another-password"), Ct)).StatusCode);
    }

    [Fact]
    public async Task A_tampered_or_expired_state_is_reported_as_invalid_state()
    {
        _discord.Users["lena"] = new("1013", "Lena", "lena");
        using var client = Client();

        var (_, tampered) = await CallbackAsync(client, "lena", stateOverride: "not-the-state");
        Assert.Equal("/auth/external/done?error=invalidState", tampered);

        var (state, _) = await StartAsync(client, "lena");
        _baseFactory.Time.Advance(ExternalLoginService.StateLifetime + TimeSpan.FromSeconds(1));
        var expired = await client.GetAsync($"/api/v1/auth/external/discord/callback?code=lena&state={Uri.EscapeDataString(state)}", Ct);
        Assert.Equal("/auth/external/done?error=invalidState", expired.Headers.Location!.ToString());
    }

    [Fact]
    public async Task A_denied_authorisation_and_a_failing_provider_are_reported_distinctly()
    {
        using var client = Client();
        var (_, denied) = await CallbackAsync(client, "x", extraQuery: "&error=access_denied");
        Assert.Equal("/auth/external/done?error=cancelled", denied);

        // No stub user for this code: Discord's token endpoint answers 400.
        var (_, unknown) = await CallbackAsync(client, "unknown-code");
        Assert.Equal("/auth/external/done?error=providerError", unknown);

        // Discord answering 500, or timing out, is a provider error too, never a 500 of ours.
        var (_, serverError) = await CallbackAsync(client, DiscordStub.ServerErrorCode);
        Assert.Equal("/auth/external/done?error=providerError", serverError);
        var (_, timedOut) = await CallbackAsync(client, DiscordStub.TimeoutCode);
        Assert.Equal("/auth/external/done?error=providerError", timedOut);
    }

    [Fact]
    public async Task A_state_is_single_use()
    {
        _discord.Users["mia"] = new("1014", "Mia", "mia");
        using var client = Client();
        var (state, _) = await StartAsync(client, "mia");

        var first = await client.GetAsync($"/api/v1/auth/external/discord/callback?code=mia&state={Uri.EscapeDataString(state)}", Ct);
        Assert.StartsWith("/auth/external/done?code=", first.Headers.Location!.ToString());
        var replay = await client.GetAsync($"/api/v1/auth/external/discord/callback?code=mia&state={Uri.EscapeDataString(state)}", Ct);
        Assert.Equal("/auth/external/done?error=invalidState", replay.Headers.Location!.ToString());
    }

    [Theory]
    [InlineData("//evil.example/x")]
    [InlineData("https://evil.example/x")]
    [InlineData("/\\evil.example")]
    [InlineData("relative")]
    public async Task A_return_url_that_is_not_a_local_path_falls_back_to_root(string returnUrl)
    {
        _discord.Users["noa"] = new("1015", "Noa", "noa");
        using var client = Client();
        var code = await CodeAsync(client, "noa", returnUrl: returnUrl);
        var prompt = await (await CompleteAsync(client, code, Unique("noa-"))).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("/", prompt.ReturnUrl);
    }

    [Fact]
    public async Task A_configured_provider_is_listed()
    {
        using var client = Client();
        var providers = await (await client.GetAsync("/api/v1/auth/external/providers", Ct)).ReadStrictAsync<ExternalProvidersResponse>(Ct);
        Assert.Equal(
            [new ExternalProviderInfo("discord", "Discord"), new ExternalProviderInfo("steam", "Steam")],
            providers.Providers.OrderBy(p => p.Id));
    }

    [Fact]
    public async Task A_provider_with_credentials_but_no_public_base_url_is_not_listed_and_start_is_404()
    {
        await using var noBase = BjarnoyApiFactory.Sqlite();
        await noBase.MigrateAsync(Ct);
        await using var factory = noBase.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Auth:External:Discord:ClientId", "test-client");
            builder.UseSetting("Auth:External:Discord:ClientSecret", "test-secret");
            builder.UseSetting("Auth:External:Steam:ApiKey", SteamStub.ApiKey);
        });
        using var client = factory.CreateClient();

        var providers = await (await client.GetAsync("/api/v1/auth/external/providers", Ct)).ReadStrictAsync<ExternalProvidersResponse>(Ct);
        Assert.Empty(providers.Providers);
        foreach (var provider in new[] { "discord", "steam" })
        {
            var start = await client.PostJsonAsync($"/api/v1/auth/external/{provider}/start", new ExternalStartRequest("login"), Ct);
            Assert.Equal(HttpStatusCode.NotFound, start.StatusCode);
        }
    }

    [Fact]
    public async Task The_callback_url_comes_from_config_not_from_the_request_host()
    {
        using var client = Client();
        foreach (var provider in new[] { "discord", "steam" })
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/auth/external/{provider}/start")
            {
                Content = JsonContent.Create(new ExternalStartRequest("login")),
            };
            request.Headers.Host = "evil.example";
            request.Headers.Add("X-Forwarded-Proto", "http");
            var response = await client.SendAsync(request, Ct);
            var body = await response.ReadStrictAsync<ExternalStartResponse>(Ct);

            var query = System.Web.HttpUtility.ParseQueryString(new Uri(body.RedirectUrl).Query);
            var callback = provider == "discord" ? query["redirect_uri"]! : query["openid.return_to"]!;
            Assert.StartsWith($"{PublicBaseUrl}/api/v1/auth/external/{provider}/callback", callback);
            Assert.DoesNotContain("evil.example", body.RedirectUrl);
        }
    }

    [Fact]
    public async Task Unknown_providers_are_404()
    {
        using var client = Client();
        var response = await client.PostJsonAsync("/api/v1/auth/external/itch/start", new ExternalStartRequest("login"), Ct);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Without_credentials_no_provider_is_listed_and_start_is_404()
    {
        await using var bare = BjarnoyApiFactory.Sqlite();
        await bare.MigrateAsync(Ct);
        using var client = bare.CreateClient();

        var providers = await (await client.GetAsync("/api/v1/auth/external/providers", Ct)).ReadStrictAsync<ExternalProvidersResponse>(Ct);
        Assert.Empty(providers.Providers);

        foreach (var provider in new[] { "discord", "steam" })
        {
            var start = await client.PostJsonAsync($"/api/v1/auth/external/{provider}/start", new ExternalStartRequest("login"), Ct);
            Assert.Equal(HttpStatusCode.NotFound, start.StatusCode);
        }
    }

    [Fact]
    public async Task A_wrong_or_missing_browser_nonce_is_refused_and_the_code_stays_usable()
    {
        _discord.Users["nils"] = new("1016", "Nils", "nils");
        using var client = Client();
        var pending = await CodeAsync(client, "nils");

        var wrong = await client.PostJsonAsync(
            "/api/v1/auth/external/complete", new ExternalCompleteRequest(pending.Code, "someone-elses-nonce", Unique("nils-")), Ct);
        await AssertErrorAsync(wrong, HttpStatusCode.BadRequest, "invalidCode");

        // A body without the nonce at all never reaches the exchange.
        var missing = await client.PostAsJsonAsync("/api/v1/auth/external/complete", new { code = pending.Code }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);

        var ok = await CompleteAsync(client, pending, Unique("nils-"));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
    }

    [Fact]
    public async Task A_nonce_from_another_flow_does_not_complete_this_code()
    {
        _discord.Users["olga"] = new("1017", "Olga", "olga");
        _discord.Users["olga-attacker"] = new("1018", "Attacker", "attacker");
        using var victim = Client();
        using var attacker = Client();
        var victimFlow = await CodeAsync(victim, "olga");
        var attackerFlow = await CodeAsync(attacker, "olga-attacker");

        // The attacker holds the victim's code (it came through a URL) but only their own nonce.
        var forged = await attacker.PostJsonAsync(
            "/api/v1/auth/external/complete", new ExternalCompleteRequest(victimFlow.Code, attackerFlow.Nonce, Unique("evil-")), Ct);
        await AssertErrorAsync(forged, HttpStatusCode.BadRequest, "invalidCode");
    }

    [Fact]
    public async Task A_link_can_only_be_completed_by_the_account_it_was_started_for()
    {
        _discord.Users["pia"] = new("1019", "Pia", "pia");
        using var plain = Client();
        var owner = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("owner-"), "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);
        var other = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("other-"), "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);
        using var ownerClient = Client(owner.AccessToken);
        using var otherClient = Client(other.AccessToken);
        var pending = await CodeAsync(ownerClient, "pia", intent: "link");

        // Without a login, and as somebody else: refused, and the code is not used up.
        await AssertErrorAsync(await CompleteAsync(plain, pending), HttpStatusCode.Unauthorized, "authentication_required");
        await AssertErrorAsync(await CompleteAsync(otherClient, pending), HttpStatusCode.Forbidden, "forbidden");

        var linked = await (await CompleteAsync(ownerClient, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("linked", linked.Status);

        var otherLinks = await (await otherClient.GetAsync("/api/v1/auth/external/links", Ct)).ReadStrictAsync<ExternalLinksResponse>(Ct);
        Assert.Empty(otherLinks.Links);
    }

    [Fact]
    public async Task A_banned_account_linking_consumes_the_code()
    {
        _discord.Users["quin"] = new("1020", "Quin", "quin");
        using var plain = Client();
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("quin-"), "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);
        using var authed = Client(registered.AccessToken);
        var pending = await CodeAsync(authed, "quin", intent: "link");
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            (await db.Users.SingleAsync(u => u.Id == registered.User.Id, Ct)).Status = UserStatus.Banned;
            await db.SaveChangesAsync(Ct);
        }

        await AssertErrorAsync(await CompleteAsync(authed, pending), HttpStatusCode.Forbidden, "accountDisabled");
        await AssertErrorAsync(await CompleteAsync(authed, pending), HttpStatusCode.BadRequest, "invalidCode");
    }

    [Fact]
    public async Task Parallel_completions_of_one_code_sign_in_exactly_once()
    {
        _discord.Users["rune"] = new("1021", "Rune", "rune");
        await SignUpAsync("rune", Unique("rune-"));
        using var client = Client();
        var pending = await CodeAsync(client, "rune");

        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => CompleteAsync(client, pending)));

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        foreach (var loser in responses.Where(r => r.StatusCode != HttpStatusCode.OK))
        {
            await AssertErrorAsync(loser, HttpStatusCode.BadRequest, "invalidCode");
        }
    }

    [Fact]
    public async Task Parallel_signups_with_one_code_create_exactly_one_account()
    {
        _discord.Users["sven"] = new("1022", "Sven", "sven");
        using var client = Client();
        var pending = await CodeAsync(client, "sven");
        var names = Enumerable.Range(0, 6).Select(i => $"sven-{i}-{Guid.CreateVersion7():N}"[..24]).ToList();

        var responses = await Task.WhenAll(names.Select(name => CompleteAsync(client, pending, name)));

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        foreach (var loser in responses.Where(r => r.StatusCode != HttpStatusCode.OK))
        {
            await AssertErrorAsync(loser, HttpStatusCode.BadRequest, "invalidCode");
        }

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(1, await db.Users.CountAsync(u => names.Contains(u.UserName), Ct));
        Assert.Equal(1, await db.UserExternalLogins.CountAsync(l => l.ProviderUserId == "1022", Ct));
    }

    [Fact]
    public async Task Two_codes_for_one_new_identity_completed_in_parallel_make_exactly_one_account()
    {
        _discord.Users["tora"] = new("1023", "Tora", "tora");
        using var client = Client();
        var first = await CodeAsync(client, "tora");
        var second = await CodeAsync(client, "tora");
        var nameA = Unique("tora-a-");
        var nameB = Unique("tora-b-");

        var responses = await Task.WhenAll(CompleteAsync(client, first, nameA), CompleteAsync(client, second, nameB));

        // Whichever commits first creates the account. The other either lost the unique-index race (a clean
        // invalidCode) or arrived after the commit and signed in as that same account; never a 500.
        Assert.Contains(responses, r => r.StatusCode == HttpStatusCode.OK);
        var signedIn = new List<Guid>();
        foreach (var response in responses)
        {
            if (response.StatusCode == HttpStatusCode.OK)
            {
                signedIn.Add((await response.ReadStrictAsync<ExternalCompleteResponse>(Ct)).Auth!.User.Id);
            }
            else
            {
                await AssertErrorAsync(response, HttpStatusCode.BadRequest, "invalidCode");
            }
        }

        Assert.Single(signedIn.Distinct());

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(1, await db.UserExternalLogins.CountAsync(l => l.ProviderUserId == "1023", Ct));
        Assert.Equal(1, await db.Users.CountAsync(u => u.UserName == nameA || u.UserName == nameB, Ct));
    }

    [Fact]
    public async Task Two_identities_choosing_one_name_in_parallel_leave_one_account_and_a_name_taken_refusal()
    {
        _discord.Users["wim"] = new("1026", "Wim", "wim");
        _discord.Users["xena"] = new("1027", "Xena", "xena");
        using var client = Client();
        var wim = await CodeAsync(client, "wim");
        var xena = await CodeAsync(client, "xena");
        var name = Unique("shared-");

        // Whether the second one is stopped by the name check or by the unique index on the normalised name, it must
        // end as a plain userNameTaken, on both providers.
        var responses = await Task.WhenAll(CompleteAsync(client, wim, name), CompleteAsync(client, xena, name.ToUpperInvariant()));

        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        var loser = Assert.Single(responses, r => r.StatusCode != HttpStatusCode.OK);
        await AssertErrorAsync(loser, HttpStatusCode.Conflict, "userNameTaken");
    }

    [Fact]
    public async Task Parallel_callbacks_with_one_state_yield_one_code_and_invalid_state_for_the_rest()
    {
        _discord.Users["uma"] = new("1024", "Uma", "uma");
        using var client = Client();
        var (state, _) = await StartAsync(client, "uma");

        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ =>
            client.GetAsync($"/api/v1/auth/external/discord/callback?code=uma&state={Uri.EscapeDataString(state)}", Ct)));

        var locations = responses.Select(r => r.Headers.Location!.ToString()).ToList();
        Assert.All(responses, r => Assert.Equal(HttpStatusCode.Redirect, r.StatusCode));
        Assert.Single(locations, l => l.StartsWith("/auth/external/done?code=", StringComparison.Ordinal));
        Assert.All(
            locations.Where(l => !l.StartsWith("/auth/external/done?code=", StringComparison.Ordinal)),
            l => Assert.Equal("/auth/external/done?error=invalidState", l));
    }

    [Fact]
    public async Task Starting_a_flow_prunes_expired_states_and_codes()
    {
        _discord.Users["vera"] = new("1025", "Vera", "vera");
        using var client = Client();
        var oldCode = await CodeAsync(client, "vera");
        var (oldState, _) = await StartAsync(client, "vera");
        _baseFactory.Time.Advance(ExternalLoginService.StateLifetime + ExternalLoginService.CodeLifetime + TimeSpan.FromSeconds(1));

        var (newState, _) = await StartAsync(client, "vera");

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var oldCodeHash = AuthService.HashToken(oldCode.Code);
        var oldStateHash = AuthService.HashToken(oldState);
        var newStateHash = AuthService.HashToken(newState);
        Assert.False(await db.ExternalLoginCodes.AnyAsync(c => c.CodeHash == oldCodeHash, Ct));
        Assert.False(await db.ExternalLoginStates.AnyAsync(s => s.StateHash == oldStateHash, Ct));
        Assert.True(await db.ExternalLoginStates.AnyAsync(s => s.StateHash == newStateHash, Ct));
    }
}

public sealed class ExternalLoginEndpointsSqliteTests : ExternalLoginEndpointsTests
{
    protected override BjarnoyApiFactory CreateBaseFactory() => BjarnoyApiFactory.Sqlite();
}

/// <summary>The same suite on the production provider; skipped, not failed, when Docker is unavailable.</summary>
public sealed class ExternalLoginEndpointsPostgreSqlTests(PostgreSqlFixture postgres)
    : ExternalLoginEndpointsTests, IClassFixture<PostgreSqlFixture>
{
    protected override BjarnoyApiFactory CreateBaseFactory()
    {
        Assert.SkipWhen(postgres.SkipReason is not null, postgres.SkipReason ?? string.Empty);
        return BjarnoyApiFactory.PostgreSql(postgres.ConnectionString);
    }
}
