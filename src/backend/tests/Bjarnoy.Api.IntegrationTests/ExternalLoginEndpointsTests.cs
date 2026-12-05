using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// External login through the real HTTP stack and database; only Discord's own endpoints (token + @me) are stubbed.
/// </summary>
public sealed class ExternalLoginEndpointsTests : IAsyncLifetime
{
    private readonly BjarnoyApiFactory _baseFactory = BjarnoyApiFactory.Sqlite();
    private readonly DiscordStub _discord = new();
    private WebApplicationFactory<Program> _factory = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await _baseFactory.MigrateAsync(Ct);
        _factory = _baseFactory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Auth:External:Discord:ClientId", "test-client");
            builder.UseSetting("Auth:External:Discord:ClientSecret", "test-secret");
            builder.ConfigureTestServices(services =>
                services.AddHttpClient<DiscordLoginProvider>().ConfigurePrimaryHttpMessageHandler(() => _discord));
        });
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        await _baseFactory.DisposeAsync();
        _discord.Dispose();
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

    /// <summary>Runs start → provider → callback and returns the raw Location the callback redirected to.</summary>
    private async Task<string> CallbackAsync(
        HttpClient client, string discordCode, string intent = "login", string? returnUrl = null,
        string? existingOwnerId = null, string? stateOverride = null, string? extraQuery = null)
    {
        var start = await client.PostJsonAsync(
            "/api/v1/auth/external/discord/start", new ExternalStartRequest(intent, returnUrl, existingOwnerId), Ct);
        Assert.Equal(HttpStatusCode.OK, start.StatusCode);
        var redirect = new Uri((await start.ReadStrictAsync<ExternalStartResponse>(Ct)).RedirectUrl);
        var query = System.Web.HttpUtility.ParseQueryString(redirect.Query);
        Assert.Equal("discord.com", redirect.Host);
        Assert.Equal("S256", query["code_challenge_method"]);
        Assert.Equal("identify", query["scope"]);

        var callback = await client.GetAsync(
            $"/api/v1/auth/external/discord/callback?code={discordCode}&state={Uri.EscapeDataString(stateOverride ?? query["state"]!)}{extraQuery}", Ct);
        Assert.Equal(HttpStatusCode.Redirect, callback.StatusCode);
        return callback.Headers.Location!.ToString();
    }

    private async Task<string> CodeAsync(
        HttpClient client, string discordCode, string intent = "login", string? returnUrl = null, string? existingOwnerId = null)
    {
        var location = await CallbackAsync(client, discordCode, intent, returnUrl, existingOwnerId);
        Assert.StartsWith("/auth/external/done?code=", location);
        return Uri.UnescapeDataString(location["/auth/external/done?code=".Length..]);
    }

    private async Task<HttpResponseMessage> CompleteAsync(HttpClient client, string code, string? userName = null) =>
        await client.PostJsonAsync("/api/v1/auth/external/complete", new ExternalCompleteRequest(code, userName), Ct);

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
        await AssertErrorAsync(await CompleteAsync(client, "nope"), HttpStatusCode.BadRequest, "invalidCode");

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
        var linked = await (await CompleteAsync(plain, code)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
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

        await AssertErrorAsync(await CompleteAsync(plain, code), HttpStatusCode.Conflict, "identityLinkedElsewhere");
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

        var tampered = await CallbackAsync(client, "lena", stateOverride: "not-the-state");
        Assert.Equal("/auth/external/done?error=invalidState", tampered);

        var startResponse = await client.PostJsonAsync(
            "/api/v1/auth/external/discord/start", new ExternalStartRequest("login"), Ct);
        var state = System.Web.HttpUtility.ParseQueryString(
            new Uri((await startResponse.ReadStrictAsync<ExternalStartResponse>(Ct)).RedirectUrl).Query)["state"]!;
        _baseFactory.Time.Advance(ExternalLoginService.StateLifetime + TimeSpan.FromSeconds(1));
        var expired = await client.GetAsync($"/api/v1/auth/external/discord/callback?code=lena&state={Uri.EscapeDataString(state)}", Ct);
        Assert.Equal("/auth/external/done?error=invalidState", expired.Headers.Location!.ToString());
    }

    [Fact]
    public async Task A_denied_authorisation_and_a_failing_provider_are_reported_distinctly()
    {
        using var client = Client();
        var denied = await CallbackAsync(client, "x", extraQuery: "&error=access_denied");
        Assert.Equal("/auth/external/done?error=cancelled", denied);

        // No stub user for this code: Discord's token endpoint answers 400.
        var failing = await CallbackAsync(client, "unknown-code");
        Assert.Equal("/auth/external/done?error=providerError", failing);
    }

    [Fact]
    public async Task A_state_is_single_use()
    {
        _discord.Users["mia"] = new("1014", "Mia", "mia");
        using var client = Client();
        var start = await client.PostJsonAsync("/api/v1/auth/external/discord/start", new ExternalStartRequest("login"), Ct);
        var state = System.Web.HttpUtility.ParseQueryString(
            new Uri((await start.ReadStrictAsync<ExternalStartResponse>(Ct)).RedirectUrl).Query)["state"]!;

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
        var discord = Assert.Single(providers.Providers);
        Assert.Equal(new ExternalProviderInfo("discord", "Discord"), discord);
    }

    [Fact]
    public async Task Unknown_providers_are_404()
    {
        using var client = Client();
        var response = await client.PostJsonAsync("/api/v1/auth/external/steam/start", new ExternalStartRequest("login"), Ct);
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

        var start = await client.PostJsonAsync("/api/v1/auth/external/discord/start", new ExternalStartRequest("login"), Ct);
        Assert.Equal(HttpStatusCode.NotFound, start.StatusCode);
    }

    /// <summary>Stands in for discord.com: <c>/oauth2/token</c> hands the code back as the token, <c>/users/@me</c> maps it to a user.</summary>
    private sealed class DiscordStub : HttpMessageHandler
    {
        public Dictionary<string, DiscordUser> Users { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.RequestUri!.AbsolutePath == "/api/oauth2/token")
            {
                var form = await request.Content!.ReadAsStringAsync(cancellationToken);
                var fields = System.Web.HttpUtility.ParseQueryString(form);
                Assert.Equal("authorization_code", fields["grant_type"]);
                Assert.Equal("test-client", fields["client_id"]);
                Assert.Equal("test-secret", fields["client_secret"]);
                Assert.False(string.IsNullOrEmpty(fields["code_verifier"]));
                Assert.EndsWith("/api/v1/auth/external/discord/callback", fields["redirect_uri"]);

                var code = fields["code"]!;
                return Users.ContainsKey(code)
                    ? Json(new { access_token = code, token_type = "Bearer" })
                    : new HttpResponseMessage(HttpStatusCode.BadRequest);
            }

            if (request.RequestUri.AbsolutePath == "/api/users/@me")
            {
                var user = Users[request.Headers.Authorization!.Parameter!];
                return Json(new { id = user.Id, username = user.Username, global_name = user.GlobalName });
            }

            return new HttpResponseMessage(HttpStatusCode.NotFound);
        }

        private static HttpResponseMessage Json(object body) =>
            new(HttpStatusCode.OK) { Content = JsonContent.Create(body) };
    }

    private sealed record DiscordUser(string Id, string GlobalName, string Username);
}
