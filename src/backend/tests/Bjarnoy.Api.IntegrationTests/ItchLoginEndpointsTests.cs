using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.TestSupport;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// itch.io login (implicit flow) through the real HTTP stack and database; only itch's <c>key/me</c> is stubbed.
/// The browser posts the fragment token to <c>/itch/token</c>, then completes like every other provider.
/// </summary>
public abstract class ItchLoginEndpointsTests : IAsyncLifetime
{
    private readonly ItchStub _itch = new();
    private BjarnoyApiFactory _baseFactory = null!;
    private WebApplicationFactory<Program> _factory = null!;

    protected abstract BjarnoyApiFactory CreateBaseFactory();

    private const string PublicBaseUrl = "https://bjarnoy.test";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _baseFactory = CreateBaseFactory();
        await _baseFactory.MigrateAsync(Ct);
        _factory = _baseFactory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Auth:External:Itch:ClientId", "itch-client");
            builder.UseSetting("Auth:External:PublicBaseUrl", PublicBaseUrl);
            builder.UseSetting("Auth:External:Discord:ClientId", "test-client");
            builder.UseSetting("Auth:External:Discord:ClientSecret", "test-secret");
            builder.ConfigureTestServices(services =>
                services.AddHttpClient<ItchLoginProvider>().ConfigurePrimaryHttpMessageHandler(() => _itch));
        });
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        await _baseFactory.DisposeAsync();
        _itch.Dispose();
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

    private async Task<(string State, string Nonce, Uri Redirect)> StartAsync(
        HttpClient client, string intent = "login", string? returnUrl = null)
    {
        var start = await client.PostJsonAsync(
            "/api/v1/auth/external/itch/start", new ExternalStartRequest(intent, returnUrl), Ct);
        Assert.Equal(HttpStatusCode.OK, start.StatusCode);
        var body = await start.ReadStrictAsync<ExternalStartResponse>(Ct);
        var redirect = new Uri(body.RedirectUrl);
        var query = System.Web.HttpUtility.ParseQueryString(redirect.Query);
        return (query["state"]!, body.BrowserNonce, redirect);
    }

    private Task<HttpResponseMessage> PostTokenAsync(HttpClient client, string token, string state) =>
        client.PostJsonAsync("/api/v1/auth/external/itch/token", new ExternalTokenRequest(token, state), Ct);

    private async Task<(string Code, string Nonce)> CodeAsync(HttpClient client, string token, string intent = "login")
    {
        var (state, nonce, _) = await StartAsync(client, intent);
        var response = await PostTokenAsync(client, token, state);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return ((await response.ReadStrictAsync<ExternalTokenResponse>(Ct)).Code, nonce);
    }

    private Task<HttpResponseMessage> CompleteAsync(HttpClient client, (string Code, string Nonce) pending, string? userName = null) =>
        client.PostJsonAsync("/api/v1/auth/external/complete", new ExternalCompleteRequest(pending.Code, pending.Nonce, userName), Ct);

    private static async Task AssertErrorAsync(HttpResponseMessage response, string error)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(error, (await response.ReadStrictAsync<AuthErrorResponse>(Ct)).Error);
    }

    [Fact]
    public async Task The_authorize_url_is_the_implicit_flow_pointing_at_the_frontend_done_route()
    {
        using var client = Client();
        var (state, _, redirect) = await StartAsync(client);

        Assert.Equal("itch.io", redirect.Host);
        Assert.Equal("/user/oauth", redirect.AbsolutePath);
        var query = System.Web.HttpUtility.ParseQueryString(redirect.Query);
        Assert.Equal("itch-client", query["client_id"]);
        Assert.Equal("token", query["response_type"]);
        Assert.Equal("profile:me", query["scope"]);
        Assert.Equal(state, query["state"]);
        Assert.Equal($"{PublicBaseUrl}/auth/external/done", query["redirect_uri"]);
        Assert.Null(query["code_challenge"]);
    }

    [Fact]
    public async Task The_redirect_uri_comes_from_config_even_with_a_foreign_host_header()
    {
        using var client = Client();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/auth/external/itch/start")
        {
            Content = JsonContent.Create(new ExternalStartRequest("login")),
        };
        request.Headers.Host = "evil.example";
        request.Headers.Add("X-Forwarded-Proto", "http");
        var response = await client.SendAsync(request, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var redirect = new Uri((await response.ReadStrictAsync<ExternalStartResponse>(Ct)).RedirectUrl);
        Assert.Equal(
            $"{PublicBaseUrl}/auth/external/done",
            System.Web.HttpUtility.ParseQueryString(redirect.Query)["redirect_uri"]);
    }

    [Fact]
    public async Task Itch_needs_the_public_base_url_to_count_as_configured()
    {
        await using var noBase = _baseFactory.WithWebHostBuilder(builder =>
            builder.UseSetting("Auth:External:Itch:ClientId", "itch-client"));
        using var client = noBase.CreateClient();
        var providers = await (await client.GetAsync("/api/v1/auth/external/providers", Ct))
            .ReadStrictAsync<ExternalProvidersResponse>(Ct);
        Assert.DoesNotContain(providers.Providers, p => p.Id == "itch");
    }

    [Fact]
    public async Task Itch_is_listed_and_its_api_callback_is_not_used()
    {
        using var client = Client();
        var providers = await (await client.GetAsync("/api/v1/auth/external/providers", Ct))
            .ReadStrictAsync<ExternalProvidersResponse>(Ct);
        Assert.Contains(providers.Providers, p => p.Id == "itch" && p.Name == "itch.io");

        var (state, _, _) = await StartAsync(client);
        var callback = await client.GetAsync($"/api/v1/auth/external/itch/callback?code=x&state={state}", Ct);
        Assert.Equal(HttpStatusCode.NotFound, callback.StatusCode);
    }

    [Fact]
    public async Task A_new_identity_asks_for_a_name_then_creates_the_account()
    {
        _itch.Users["tok-ada"] = new(5001, "ada_dev", "Ada the Dev");
        using var client = Client();
        var pending = await CodeAsync(client, "tok-ada");

        var first = await (await CompleteAsync(client, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("nameRequired", first.Status);
        Assert.Equal("itch", first.Provider);
        Assert.Equal("Ada the Dev", first.SuggestedUserName);

        var userName = Unique("ada-");
        var second = await (await CompleteAsync(client, pending, userName)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", second.Status);
        Assert.Equal(userName, second.Auth!.User.UserName);
    }

    [Fact]
    public async Task The_username_is_the_fallback_when_the_account_has_no_display_name()
    {
        _itch.Users["tok-bob"] = new(5002, "bob_dev", null);
        using var client = Client();
        var first = await (await CompleteAsync(client, await CodeAsync(client, "tok-bob")))
            .ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("bob_dev", first.SuggestedUserName);
    }

    [Fact]
    public async Task An_existing_identity_signs_in_to_the_same_account()
    {
        _itch.Users["tok-cy"] = new(5003, "cy", "Cy");
        using var client = Client();
        var userName = Unique("cy-");
        var created = await (await CompleteAsync(client, await CodeAsync(client, "tok-cy"), userName))
            .ReadStrictAsync<ExternalCompleteResponse>(Ct);

        // A later token for the same itch id (itch issues a fresh token per login) lands on the same account.
        _itch.Users["tok-cy-2"] = new(5003, "cy", "Cy renamed");
        var again = await (await CompleteAsync(client, await CodeAsync(client, "tok-cy-2")))
            .ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", again.Status);
        Assert.Equal(created.Auth!.User.Id, again.Auth!.User.Id);
    }

    [Fact]
    public async Task An_itch_identity_can_be_linked_to_a_password_account()
    {
        _itch.Users["tok-dee"] = new(5004, "dee", "Dee");
        using var plain = Client();
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("dee-"), "correct-horse"), Ct)).ReadStrictAsync<AuthResponse>(Ct);

        using var authed = Client(registered.AccessToken);
        var pending = await CodeAsync(authed, "tok-dee", intent: "link");
        var linked = await (await CompleteAsync(authed, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("linked", linked.Status);
        Assert.Equal("itch", linked.Provider);

        var viaItch = await (await CompleteAsync(plain, await CodeAsync(plain, "tok-dee")))
            .ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal(registered.User.Id, viaItch.Auth!.User.Id);
    }

    [Theory]
    [InlineData("unknown-token")]
    [InlineData(ItchStub.ServerErrorToken)]
    [InlineData(ItchStub.TimeoutToken)]
    [InlineData(ItchStub.MalformedToken)]
    [InlineData("")]
    public async Task A_token_itch_does_not_confirm_is_a_provider_error(string token)
    {
        using var client = Client();
        var (state, _, _) = await StartAsync(client);
        await AssertErrorAsync(await PostTokenAsync(client, token, state), "providerError");
    }

    [Fact]
    public async Task A_failed_verification_still_uses_up_the_state()
    {
        _itch.Users["tok-eve"] = new(5005, "eve", "Eve");
        using var client = Client();
        var (state, _, _) = await StartAsync(client);
        await AssertErrorAsync(await PostTokenAsync(client, "unknown-token", state), "providerError");
        await AssertErrorAsync(await PostTokenAsync(client, "tok-eve", state), "invalidState");
    }

    [Fact]
    public async Task A_replayed_state_is_invalid()
    {
        _itch.Users["tok-fay"] = new(5006, "fay", "Fay");
        using var client = Client();
        var (state, _, _) = await StartAsync(client);
        Assert.Equal(HttpStatusCode.OK, (await PostTokenAsync(client, "tok-fay", state)).StatusCode);
        await AssertErrorAsync(await PostTokenAsync(client, "tok-fay", state), "invalidState");
    }

    [Fact]
    public async Task An_expired_state_is_invalid()
    {
        _itch.Users["tok-gil"] = new(5007, "gil", "Gil");
        using var client = Client();
        var (state, _, _) = await StartAsync(client);
        _baseFactory.Time.Advance(ExternalLoginService.StateLifetime + TimeSpan.FromSeconds(1));
        await AssertErrorAsync(await PostTokenAsync(client, "tok-gil", state), "invalidState");
    }

    [Fact]
    public async Task An_unknown_state_is_invalid()
    {
        _itch.Users["tok-hal"] = new(5008, "hal", "Hal");
        using var client = Client();
        await AssertErrorAsync(await PostTokenAsync(client, "tok-hal", "never-issued"), "invalidState");
    }

    [Fact]
    public async Task A_state_started_for_another_provider_is_invalid()
    {
        _itch.Users["tok-ivy"] = new(5009, "ivy", "Ivy");
        using var client = Client();
        var start = await client.PostJsonAsync("/api/v1/auth/external/discord/start", new ExternalStartRequest("login"), Ct);
        var redirect = new Uri((await start.ReadStrictAsync<ExternalStartResponse>(Ct)).RedirectUrl);
        var discordState = System.Web.HttpUtility.ParseQueryString(redirect.Query)["state"]!;

        await AssertErrorAsync(await PostTokenAsync(client, "tok-ivy", discordState), "invalidState");
    }

    [Fact]
    public async Task The_code_needs_the_nonce_of_the_browser_that_started_the_flow()
    {
        _itch.Users["tok-jon"] = new(5010, "jon", "Jon");
        using var client = Client();
        var (code, _) = await CodeAsync(client, "tok-jon");
        await AssertErrorAsync(await CompleteAsync(client, (code, "some-other-nonce")), "invalidCode");
    }

    [Fact]
    public async Task Providers_without_a_token_flow_have_no_token_route()
    {
        using var client = Client();
        var response = await client.PostJsonAsync(
            "/api/v1/auth/external/discord/token", new ExternalTokenRequest("x", "y"), Ct);
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }
}

public sealed class ItchLoginEndpointsSqliteTests : ItchLoginEndpointsTests
{
    protected override BjarnoyApiFactory CreateBaseFactory() => BjarnoyApiFactory.Sqlite();
}

public sealed class ItchLoginEndpointsPostgreSqlTests(PostgreSqlFixture postgres)
    : ItchLoginEndpointsTests, IClassFixture<PostgreSqlFixture>
{
    protected override BjarnoyApiFactory CreateBaseFactory()
    {
        Assert.SkipWhen(postgres.SkipReason is not null, postgres.SkipReason ?? string.Empty);
        return BjarnoyApiFactory.PostgreSql(postgres.ConnectionString);
    }
}
