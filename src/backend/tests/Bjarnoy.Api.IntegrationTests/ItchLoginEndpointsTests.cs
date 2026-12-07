using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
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

    private Task<HttpResponseMessage> CompleteAsync(
        HttpClient client, (string Code, string Nonce) pending, string? userName = null, string? password = null, string? totpCode = null) =>
        client.PostJsonAsync(
            "/api/v1/auth/external/complete",
            new ExternalCompleteRequest(pending.Code, pending.Nonce, userName, password, totpCode),
            Ct);

    private const string Password = "correct-horse";

    /// <summary>A new itch identity ends up as an account named <paramref name="userName"/> with <see cref="Password"/>.</summary>
    private async Task<AuthResponse> SignUpAsync(string token, string userName)
    {
        using var client = Client();
        var pending = await CodeAsync(client, token);
        var response = await (await CompleteAsync(client, pending, userName, Password)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", response.Status);
        return response.Auth!;
    }

    private async Task<ExternalCompleteResponse> SecondFactorAsync(string token, string? password = null, string? totpCode = null)
    {
        using var client = Client();
        var pending = await CodeAsync(client, token);
        return await (await CompleteAsync(client, pending, password: password, totpCode: totpCode))
            .ReadStrictAsync<ExternalCompleteResponse>(Ct);
    }

    private string CodeFor(string secret, int stepOffset = 0) =>
        Totp.Compute(Totp.FromBase32(secret), Totp.StepAt(_baseFactory.Time.GetUtcNow()) + stepOffset);

    /// <summary>Switches two-factor on for the account; returns the authenticator secret.</summary>
    private async Task<string> EnableTotpAsync(AuthResponse auth)
    {
        using var authed = Client(auth.AccessToken);
        var setup = await (await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(Password), Ct))
            .ReadStrictAsync<TwoFactorSetupResponse>(Ct);
        var enable = await authed.PostJsonAsync(
            "/api/v1/auth/2fa/enable", new TwoFactorEnableRequest(CodeFor(setup.Secret), auth.RefreshToken), Ct);
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        return setup.Secret;
    }

    private async Task SetPasswordHashAsync(Guid userId, string? hash)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(s => s.SetProperty(u => u.PasswordHash, hash), Ct);
    }

    private async Task<string?> PasswordHashAsync(Guid userId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Users.Where(u => u.Id == userId).Select(u => u.PasswordHash).SingleAsync(Ct);
    }

    private static async Task AssertErrorAsync(
        HttpResponseMessage response, string error, HttpStatusCode status = HttpStatusCode.BadRequest)
    {
        Assert.Equal(status, response.StatusCode);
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
    public async Task A_new_identity_asks_for_a_name_and_a_password_then_creates_the_account()
    {
        _itch.Users["tok-ada"] = new(5001, "ada_dev", "Ada the Dev");
        using var client = Client();
        var pending = await CodeAsync(client, "tok-ada");

        var first = await (await CompleteAsync(client, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("nameRequired", first.Status);
        Assert.Equal("itch", first.Provider);
        Assert.Equal("Ada the Dev", first.SuggestedUserName);
        Assert.True(first.PasswordRequired);

        var userName = Unique("ada-");
        await AssertErrorAsync(await CompleteAsync(client, pending, userName), "invalidPassword");
        await AssertErrorAsync(await CompleteAsync(client, pending, userName, "short"), "invalidPassword");

        var second = await (await CompleteAsync(client, pending, userName, Password)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", second.Status);
        Assert.Equal(userName, second.Auth!.User.UserName);

        // The password is the account's own: it logs in on the password form too.
        var login = await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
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
    public async Task A_known_identity_needs_the_accounts_password_before_it_signs_in()
    {
        _itch.Users["tok-cy"] = new(5003, "cy", "Cy");
        var created = await SignUpAsync("tok-cy", Unique("cy-"));

        // A later token for the same itch id (itch issues a fresh token per login) is only half a login.
        _itch.Users["tok-cy-2"] = new(5003, "cy", "Cy renamed");
        using var client = Client();
        var pending = await CodeAsync(client, "tok-cy-2");

        var asked = await (await CompleteAsync(client, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("secondFactorRequired", asked.Status);
        Assert.Equal("itch", asked.Provider);
        Assert.Equal(["password"], asked.Methods);
        Assert.Null(asked.Auth);

        await AssertErrorAsync(await CompleteAsync(client, pending, password: "wrong-password"), "invalidSecondFactor");

        // The code survives a wrong input.
        var again = await (await CompleteAsync(client, pending, password: Password)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", again.Status);
        Assert.Equal(created.User.Id, again.Auth!.User.Id);
    }

    [Fact]
    public async Task An_account_with_two_factor_can_confirm_with_a_code_and_lists_both_methods()
    {
        _itch.Users["tok-dan"] = new(5011, "dan", "Dan");
        var auth = await SignUpAsync("tok-dan", Unique("dan-"));
        var secret = await EnableTotpAsync(auth);
        _baseFactory.Time.Advance(TimeSpan.FromSeconds(Totp.StepSeconds));

        var asked = await SecondFactorAsync("tok-dan");
        Assert.Equal("secondFactorRequired", asked.Status);
        Assert.Equal(["password", "totp"], asked.Methods);

        var signedIn = await SecondFactorAsync("tok-dan", totpCode: CodeFor(secret));
        Assert.Equal("signedIn", signedIn.Status);
        Assert.Equal(auth.User.Id, signedIn.Auth!.User.Id);

        // The same step is not accepted twice.
        await AssertErrorAsync(
            await CompleteAsync(Client(), await CodeAsync(Client(), "tok-dan"), totpCode: CodeFor(secret)), "invalidSecondFactor");
    }

    [Fact]
    public async Task A_wrong_totp_code_and_a_totp_code_without_two_factor_are_both_invalid()
    {
        _itch.Users["tok-eli"] = new(5012, "eli", "Eli");
        await SignUpAsync("tok-eli", Unique("eli-"));

        using var client = Client();
        var pending = await CodeAsync(client, "tok-eli");
        await AssertErrorAsync(await CompleteAsync(client, pending, totpCode: "123456"), "invalidSecondFactor");
    }

    [Fact]
    public async Task An_itch_identity_can_be_linked_to_a_password_account()
    {
        _itch.Users["tok-dee"] = new(5004, "dee", "Dee");
        using var plain = Client();
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("dee-"), Password), Ct)).ReadStrictAsync<AuthResponse>(Ct);

        using var authed = Client(registered.AccessToken);
        var pending = await CodeAsync(authed, "tok-dee", intent: "link");
        var linked = await (await CompleteAsync(authed, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("linked", linked.Status);
        Assert.Equal("itch", linked.Provider);

        var viaItch = await SecondFactorAsync("tok-dee", password: Password);
        Assert.Equal(registered.User.Id, viaItch.Auth!.User.Id);
    }

    [Fact]
    public async Task Linking_itch_needs_an_account_with_a_password_or_two_factor()
    {
        _itch.Users["tok-fin"] = new(5013, "fin", "Fin");
        using var plain = Client();
        var registered = await (await plain.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("fin-"), Password), Ct)).ReadStrictAsync<AuthResponse>(Ct);
        var oldHash = await PasswordHashAsync(registered.User.Id);
        using var authed = Client(registered.AccessToken);

        // Started while it still has a password; the password is gone by the time it completes.
        var pending = await CodeAsync(authed, "tok-fin", intent: "link");
        await SetPasswordHashAsync(registered.User.Id, null);
        await AssertErrorAsync(await CompleteAsync(authed, pending), "secondFactorMissing", HttpStatusCode.Conflict);

        // Refused up front too, before the player is sent to itch.
        var start = await authed.PostJsonAsync("/api/v1/auth/external/itch/start", new ExternalStartRequest("link"), Ct);
        await AssertErrorAsync(start, "secondFactorMissing", HttpStatusCode.Conflict);

        // The refusal left the code usable.
        await SetPasswordHashAsync(registered.User.Id, oldHash);
        var linked = await (await CompleteAsync(authed, pending)).ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("linked", linked.Status);
    }

    [Fact]
    public async Task Two_factor_cannot_be_switched_off_while_it_is_the_only_second_factor_of_an_itch_account()
    {
        _itch.Users["tok-gus"] = new(5014, "gus", "Gus");
        var auth = await SignUpAsync("tok-gus", Unique("gus-"));
        var secret = await EnableTotpAsync(auth);
        var oldHash = await PasswordHashAsync(auth.User.Id);
        using var authed = Client(auth.AccessToken);

        await SetPasswordHashAsync(auth.User.Id, null);
        _baseFactory.Time.Advance(TimeSpan.FromSeconds(Totp.StepSeconds));
        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest(CodeFor(secret)), Ct),
            "lastSecondFactor", HttpStatusCode.Conflict);

        // With a password as well, switching it off is fine.
        await SetPasswordHashAsync(auth.User.Id, oldHash);
        var disabled = await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest(CodeFor(secret)), Ct);
        Assert.Equal(HttpStatusCode.NoContent, disabled.StatusCode);
    }

    [Fact]
    public async Task Five_wrong_inputs_burn_the_completion_code()
    {
        _itch.Users["tok-hal2"] = new(5015, "hal2", "Hal");
        await SignUpAsync("tok-hal2", Unique("hal-"));
        using var client = Client();
        var pending = await CodeAsync(client, "tok-hal2");

        for (var i = 0; i < ExternalLoginService.MaxSecondFactorFailures; i++)
        {
            await AssertErrorAsync(await CompleteAsync(client, pending, password: "wrong-password"), "invalidSecondFactor");
        }

        // Even the right password finds the code burned.
        await AssertErrorAsync(await CompleteAsync(client, pending, password: Password), "invalidCode");
    }

    [Fact]
    public async Task Parallel_wrong_passwords_on_one_code_are_checked_at_most_five_times()
    {
        _itch.Users["tok-ivy2"] = new(5016, "ivy2", "Ivy");
        await SignUpAsync("tok-ivy2", Unique("ivy-"));
        using var client = Client();
        var pending = await CodeAsync(client, "tok-ivy2");

        var responses = await Task.WhenAll(Enumerable.Range(0, 20)
            .Select(_ => CompleteAsync(client, pending, password: "wrong-password")));
        var errors = await Task.WhenAll(responses.Select(ErrorOfAsync));

        Assert.Equal(ExternalLoginService.MaxSecondFactorFailures, errors.Count(e => e == "invalidSecondFactor"));
        Assert.Equal(20 - ExternalLoginService.MaxSecondFactorFailures, errors.Count(e => e == "invalidCode"));
        await AssertErrorAsync(await CompleteAsync(client, pending, password: Password), "invalidCode");
    }

    [Fact]
    public async Task Wrong_passwords_and_wrong_codes_share_the_per_account_limit()
    {
        _itch.Users["tok-jay"] = new(5017, "jay", "Jay");
        var auth = await SignUpAsync("tok-jay", Unique("jay-"));
        await EnableTotpAsync(auth);

        // Each completion code takes five wrong inputs, so ten wrong guesses (five passwords, five codes) need two of them.
        using var client = Client();
        var first = await CodeAsync(client, "tok-jay");
        for (var i = 0; i < 5; i++)
        {
            await AssertErrorAsync(await CompleteAsync(client, first, password: "wrong-password"), "invalidSecondFactor");
        }

        var second = await CodeAsync(client, "tok-jay");
        for (var i = 0; i < 5; i++)
        {
            await AssertErrorAsync(await CompleteAsync(client, second, totpCode: "000000"), "invalidSecondFactor");
        }

        // The account's ten are spent: not even the right password is looked at, and the code keeps its attempt.
        var third = await CodeAsync(client, "tok-jay");
        var limited = await CompleteAsync(client, third, password: Password);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.Equal("tooManyAttempts", (await limited.ReadStrictAsync<AuthErrorResponse>(Ct)).Error);

        // The window passes.
        _baseFactory.Time.Advance(TwoFactorService.FailureWindow + TimeSpan.FromSeconds(1));
        var signedIn = await (await CompleteAsync(client, await CodeAsync(client, "tok-jay"), password: Password))
            .ReadStrictAsync<ExternalCompleteResponse>(Ct);
        Assert.Equal("signedIn", signedIn.Status);
    }

    [Fact]
    public async Task Parallel_wrong_passwords_over_several_codes_are_checked_at_most_ten_times_in_total()
    {
        _itch.Users["tok-kit"] = new(5018, "kit", "Kit");
        await SignUpAsync("tok-kit", Unique("kit-"));
        using var client = Client();
        var pendings = new List<(string Code, string Nonce)>();
        for (var i = 0; i < 6; i++)
        {
            pendings.Add(await CodeAsync(client, "tok-kit"));
        }

        // 6 codes x 5 attempts would be 30 checks if only the codes limited them.
        var responses = await Task.WhenAll(
            pendings.SelectMany(p => Enumerable.Range(0, 5).Select(_ => CompleteAsync(client, p, password: "wrong-password"))));
        var errors = await Task.WhenAll(responses.Select(ErrorOfAsync));

        Assert.Equal(30, errors.Length);
        Assert.All(errors, e => Assert.Contains(e, new[] { "invalidSecondFactor", "tooManyAttempts" }));
        var checkedInParallel = errors.Count(e => e == "invalidSecondFactor");

        Assert.InRange(checkedInParallel, 0, TwoFactorService.MaxFailuresPerWindow);

        // Whatever the burst let through, the account's total of checked wrong inputs in the window is ten.
        var checkedInTotal = checkedInParallel;
        while (true)
        {
            var response = await CompleteAsync(client, await CodeAsync(client, "tok-kit"), password: "wrong-password");
            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                break;
            }

            Assert.Equal("invalidSecondFactor", await ErrorOfAsync(response));
            checkedInTotal++;
            Assert.True(checkedInTotal <= TwoFactorService.MaxFailuresPerWindow);
        }

        Assert.Equal(TwoFactorService.MaxFailuresPerWindow, checkedInTotal);
    }

    [Fact]
    public async Task A_right_password_gives_its_reservation_back()
    {
        _itch.Users["tok-lou"] = new(5019, "lou", "Lou");
        await SignUpAsync("tok-lou", Unique("lou-"));

        // Many successful confirmations never add up to the limit: only wrong inputs stay on the account.
        for (var i = 0; i < TwoFactorService.MaxFailuresPerWindow + 3; i++)
        {
            var response = await SecondFactorAsync("tok-lou", password: Password);
            Assert.Equal("signedIn", response.Status);
        }
    }

    private static async Task<string?> ErrorOfAsync(HttpResponseMessage response) =>
        response.IsSuccessStatusCode ? null : (await response.ReadStrictAsync<AuthErrorResponse>(Ct)).Error;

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
