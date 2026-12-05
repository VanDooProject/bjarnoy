using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>TOTP two-factor through the real HTTP stack and database, with the app's own clock moved by hand.</summary>
public abstract class TwoFactorEndpointsTests : IAsyncLifetime
{
    private const string Password = "correct-horse-battery";
    private BjarnoyApiFactory _factory = null!;

    protected abstract BjarnoyApiFactory CreateFactory();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _factory = CreateFactory();
        await _factory.MigrateAsync(Ct);
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private static string Unique(string prefix) => $"{prefix}{Guid.CreateVersion7():N}"[..16];

    private HttpClient Client(string? accessToken = null)
    {
        var client = _factory.CreateClient();
        if (accessToken is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        }

        return client;
    }

    private async Task<(string UserName, AuthResponse Auth)> RegisterAsync()
    {
        var userName = Unique("tf-");
        using var client = Client();
        var response = await client.PostJsonAsync("/api/v1/auth/register", new RegisterRequest(userName, Password), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (userName, await response.ReadStrictAsync<AuthResponse>(Ct));
    }

    /// <summary>The authenticator's code for the step <paramref name="stepOffset"/> away from the app's clock.</summary>
    private string CodeFor(string secret, int stepOffset = 0) =>
        Totp.Compute(Totp.FromBase32(secret), Totp.StepAt(_factory.Time.GetUtcNow()) + stepOffset);

    /// <summary>Moves on to the next time step, so the next code is fresh and not a replay.</summary>
    private string NextCode(string secret)
    {
        _factory.Time.Advance(TimeSpan.FromSeconds(Totp.StepSeconds));
        return CodeFor(secret);
    }

    private static async Task AssertErrorAsync(HttpResponseMessage response, HttpStatusCode status, string error)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(error, (await response.ReadStrictAsync<AuthErrorResponse>(Ct)).Error);
    }

    private async Task<string> SetupAsync(HttpClient authed)
    {
        var response = await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(Password), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.ReadStrictAsync<TwoFactorSetupResponse>(Ct)).Secret;
    }

    /// <summary>Registers an account and switches two-factor on.</summary>
    private async Task<(string UserName, AuthResponse Auth, string Secret, IReadOnlyList<string> RecoveryCodes)> EnabledAccountAsync()
    {
        var (userName, auth) = await RegisterAsync();
        using var authed = Client(auth.AccessToken);
        var secret = await SetupAsync(authed);
        var enable = await authed.PostJsonAsync("/api/v1/auth/2fa/enable", new TwoFactorCodeRequest(CodeFor(secret)), Ct);
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        var codes = (await enable.ReadStrictAsync<TwoFactorRecoveryCodesResponse>(Ct)).RecoveryCodes;
        return (userName, auth, secret, codes);
    }

    private async Task<string> ChallengeAsync(string userName)
    {
        using var client = Client();
        var response = await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.ReadStrictAsync<TwoFactorRequiredResponse>(Ct);
        Assert.Equal("twoFactorRequired", body.Status);
        return body.Challenge;
    }

    private async Task<HttpResponseMessage> CompleteAsync(string challenge, string code)
    {
        using var client = Client();
        return await client.PostJsonAsync("/api/v1/auth/login/2fa", new TwoFactorLoginRequest(challenge, code), Ct);
    }

    [Fact]
    public async Task Setup_enable_and_disable_walk_through_their_states()
    {
        var (userName, auth) = await RegisterAsync();
        using var authed = Client(auth.AccessToken);

        var status = await (await authed.GetAsync("/api/v1/auth/2fa", Ct)).ReadStrictAsync<TwoFactorStatusResponse>(Ct);
        Assert.Equal(new TwoFactorStatusResponse(false, 0), status);

        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/enable", new TwoFactorCodeRequest("123456"), Ct),
            HttpStatusCode.Conflict, "setupRequired");
        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest("not-the-password"), Ct),
            HttpStatusCode.BadRequest, "invalidPassword");
        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(), Ct),
            HttpStatusCode.BadRequest, "invalidPassword");

        var setup = await (await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(Password), Ct))
            .ReadStrictAsync<TwoFactorSetupResponse>(Ct);
        Assert.Equal(32, setup.Secret.Length);
        Assert.Equal(Totp.SecretBytes, Totp.FromBase32(setup.Secret).Length);
        Assert.StartsWith($"otpauth://totp/Bjarn%C3%B8y:{userName}?secret={setup.Secret}&issuer=Bjarn%C3%B8y", setup.OtpauthUri);

        // Pending until confirmed: login does not ask for a code yet.
        Assert.False((await authed.GetFromJsonAsync<TwoFactorStatusResponse>("/api/v1/auth/2fa", Ct))!.Enabled);
        using (var plain = Client())
        {
            var login = await plain.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
            Assert.NotNull((await login.ReadStrictAsync<AuthResponse>(Ct)).AccessToken);
        }

        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/enable", new TwoFactorCodeRequest("000000"), Ct),
            HttpStatusCode.BadRequest, "invalidCode");

        var enable = await authed.PostJsonAsync("/api/v1/auth/2fa/enable", new TwoFactorCodeRequest(CodeFor(setup.Secret)), Ct);
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        var codes = (await enable.ReadStrictAsync<TwoFactorRecoveryCodesResponse>(Ct)).RecoveryCodes;
        Assert.Equal(10, codes.Count);
        Assert.Equal(10, codes.Distinct().Count());
        Assert.All(codes, c => Assert.Matches("^[A-Z2-7]{5}-[A-Z2-7]{5}$", c));

        Assert.Equal(
            new TwoFactorStatusResponse(true, 10),
            await authed.GetFromJsonAsync<TwoFactorStatusResponse>("/api/v1/auth/2fa", Ct));
        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(Password), Ct),
            HttpStatusCode.Conflict, "alreadyEnabled");

        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest("000000"), Ct),
            HttpStatusCode.BadRequest, "invalidCode");
        var disable = await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest(NextCode(setup.Secret)), Ct);
        Assert.Equal(HttpStatusCode.NoContent, disable.StatusCode);
        Assert.Equal(
            new TwoFactorStatusResponse(false, 0),
            await authed.GetFromJsonAsync<TwoFactorStatusResponse>("/api/v1/auth/2fa", Ct));
        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest("000000"), Ct),
            HttpStatusCode.Conflict, "notEnabled");

        // Disabled again: a plain password login.
        using var again = Client();
        var relogin = await again.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
        Assert.NotNull((await relogin.ReadStrictAsync<AuthResponse>(Ct)).AccessToken);
    }

    [Fact]
    public async Task The_secret_is_stored_encrypted()
    {
        var (_, auth) = await RegisterAsync();
        using var authed = Client(auth.AccessToken);
        var secret = await SetupAsync(authed);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var stored = await db.Users.Where(u => u.Id == auth.User.Id).Select(u => u.TotpSecretEncrypted).SingleAsync(Ct);
        Assert.NotNull(stored);
        Assert.DoesNotContain(secret, stored);
    }

    [Fact]
    public async Task Unauthenticated_callers_cannot_use_the_management_endpoints()
    {
        using var anonymous = Client();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/api/v1/auth/2fa", Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.Unauthorized,
            (await anonymous.PostJsonAsync("/api/v1/auth/2fa/setup", new TwoFactorSetupRequest(Password), Ct)).StatusCode);
    }

    [Theory]
    [InlineData(-2, false)]
    [InlineData(-1, true)]
    [InlineData(0, true)]
    [InlineData(1, true)]
    [InlineData(2, false)]
    public async Task A_code_is_accepted_one_step_either_side_of_now_and_no_further(int stepOffset, bool accepted)
    {
        var (_, auth) = await RegisterAsync();
        using var authed = Client(auth.AccessToken);
        var secret = await SetupAsync(authed);

        var response = await authed.PostJsonAsync("/api/v1/auth/2fa/enable", new TwoFactorCodeRequest(CodeFor(secret, stepOffset)), Ct);

        Assert.Equal(accepted ? HttpStatusCode.OK : HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task A_code_cannot_be_used_twice_nor_can_an_older_step_after_a_newer_one()
    {
        var (userName, _, secret, _) = await EnabledAccountAsync();

        // The enable above used this step already.
        await AssertErrorAsync(await CompleteAsync(await ChallengeAsync(userName), CodeFor(secret)), HttpStatusCode.Unauthorized, "invalidCode");

        var next = NextCode(secret);
        var ok = await CompleteAsync(await ChallengeAsync(userName), next);
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);

        await AssertErrorAsync(await CompleteAsync(await ChallengeAsync(userName), next), HttpStatusCode.Unauthorized, "invalidCode");
        await AssertErrorAsync(
            await CompleteAsync(await ChallengeAsync(userName), CodeFor(secret, -1)), HttpStatusCode.Unauthorized, "invalidCode");
    }

    [Fact]
    public async Task A_password_login_with_two_factor_on_returns_a_challenge_not_a_session()
    {
        var (userName, auth, secret, _) = await EnabledAccountAsync();
        using var client = Client();

        var login = await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        using var json = JsonDocument.Parse(await login.Content.ReadAsStringAsync(Ct));
        Assert.Equal("twoFactorRequired", json.RootElement.GetProperty("status").GetString());
        Assert.False(json.RootElement.TryGetProperty("accessToken", out _));
        Assert.False(json.RootElement.TryGetProperty("refreshToken", out _));

        // A wrong password still reads as before.
        await AssertErrorAsync(
            await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, "wrong-password-here"), Ct),
            HttpStatusCode.Unauthorized, "invalid_credentials");

        var complete = await CompleteAsync(json.RootElement.GetProperty("challenge").GetString()!, NextCode(secret));
        Assert.Equal(HttpStatusCode.OK, complete.StatusCode);
        var session = await complete.ReadStrictAsync<AuthResponse>(Ct);
        Assert.Equal(auth.User.Id, session.User.Id);
        Assert.False(string.IsNullOrEmpty(session.AccessToken));
        Assert.False(string.IsNullOrEmpty(session.RefreshToken));
    }

    [Fact]
    public async Task A_challenge_is_single_use_and_unknown_ones_are_refused()
    {
        var (userName, _, secret, _) = await EnabledAccountAsync();
        var challenge = await ChallengeAsync(userName);

        Assert.Equal(HttpStatusCode.OK, (await CompleteAsync(challenge, NextCode(secret))).StatusCode);
        await AssertErrorAsync(await CompleteAsync(challenge, NextCode(secret)), HttpStatusCode.Unauthorized, "invalidChallenge");
        await AssertErrorAsync(await CompleteAsync("not-a-challenge", "123456"), HttpStatusCode.Unauthorized, "invalidChallenge");
    }

    [Fact]
    public async Task A_challenge_expires_after_five_minutes()
    {
        var (userName, _, secret, _) = await EnabledAccountAsync();
        var challenge = await ChallengeAsync(userName);

        _factory.Time.Advance(TwoFactorService.ChallengeLifetime + TimeSpan.FromSeconds(1));

        await AssertErrorAsync(await CompleteAsync(challenge, CodeFor(secret)), HttpStatusCode.Unauthorized, "invalidChallenge");
    }

    [Fact]
    public async Task A_challenge_is_burned_after_five_wrong_codes()
    {
        var (userName, _, secret, _) = await EnabledAccountAsync();
        var challenge = await ChallengeAsync(userName);

        for (var i = 0; i < TwoFactorService.MaxChallengeFailures; i++)
        {
            await AssertErrorAsync(await CompleteAsync(challenge, "000000"), HttpStatusCode.Unauthorized, "invalidCode");
        }

        await AssertErrorAsync(await CompleteAsync(challenge, NextCode(secret)), HttpStatusCode.Unauthorized, "invalidChallenge");
        // A new password login hands out a fresh one that works.
        Assert.Equal(HttpStatusCode.OK, (await CompleteAsync(await ChallengeAsync(userName), CodeFor(secret))).StatusCode);
    }

    [Fact]
    public async Task More_than_ten_wrong_codes_in_fifteen_minutes_lock_the_account_out_until_the_window_passes()
    {
        var (userName, _, secret, _) = await EnabledAccountAsync();

        for (var challenges = 0; challenges < 2; challenges++)
        {
            var challenge = await ChallengeAsync(userName);
            for (var i = 0; i < TwoFactorService.MaxChallengeFailures; i++)
            {
                await AssertErrorAsync(await CompleteAsync(challenge, "000000"), HttpStatusCode.Unauthorized, "invalidCode");
            }
        }

        // Even the right code is refused now.
        await AssertErrorAsync(
            await CompleteAsync(await ChallengeAsync(userName), NextCode(secret)), HttpStatusCode.TooManyRequests, "tooManyAttempts");

        _factory.Time.Advance(TwoFactorService.FailureWindow);
        Assert.Equal(HttpStatusCode.OK, (await CompleteAsync(await ChallengeAsync(userName), NextCode(secret))).StatusCode);
    }

    [Fact]
    public async Task Wrong_codes_on_the_management_endpoints_count_toward_the_same_limit()
    {
        var (_, auth, secret, _) = await EnabledAccountAsync();
        using var authed = Client(auth.AccessToken);

        for (var i = 0; i < TwoFactorService.MaxFailuresPerWindow; i++)
        {
            await AssertErrorAsync(
                await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest("000000"), Ct),
                HttpStatusCode.BadRequest, "invalidCode");
        }

        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest(NextCode(secret)), Ct),
            HttpStatusCode.TooManyRequests, "tooManyAttempts");
    }

    [Fact]
    public async Task A_recovery_code_logs_in_once_in_any_spelling()
    {
        var (userName, auth, _, codes) = await EnabledAccountAsync();

        var complete = await CompleteAsync(await ChallengeAsync(userName), codes[0].ToLowerInvariant().Replace("-", " ", StringComparison.Ordinal));
        Assert.Equal(HttpStatusCode.OK, complete.StatusCode);

        await AssertErrorAsync(await CompleteAsync(await ChallengeAsync(userName), codes[0]), HttpStatusCode.Unauthorized, "invalidCode");

        using var authed = Client((await complete.ReadStrictAsync<AuthResponse>(Ct)).AccessToken);
        Assert.Equal(9, (await authed.GetFromJsonAsync<TwoFactorStatusResponse>("/api/v1/auth/2fa", Ct))!.RecoveryCodesLeft);
        Assert.Equal(auth.User.Id, (await authed.GetFromJsonAsync<UserResponse>("/api/v1/auth/me", Ct))!.Id);
    }

    [Fact]
    public async Task Regenerating_recovery_codes_invalidates_the_old_ones()
    {
        var (userName, auth, secret, oldCodes) = await EnabledAccountAsync();
        using var authed = Client(auth.AccessToken);

        await AssertErrorAsync(
            await authed.PostJsonAsync("/api/v1/auth/2fa/recovery-codes", new TwoFactorCodeRequest("000000"), Ct),
            HttpStatusCode.BadRequest, "invalidCode");

        var response = await authed.PostJsonAsync("/api/v1/auth/2fa/recovery-codes", new TwoFactorCodeRequest(NextCode(secret)), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var newCodes = (await response.ReadStrictAsync<TwoFactorRecoveryCodesResponse>(Ct)).RecoveryCodes;
        Assert.Equal(10, newCodes.Count);
        Assert.Empty(newCodes.Intersect(oldCodes));

        await AssertErrorAsync(await CompleteAsync(await ChallengeAsync(userName), oldCodes[0]), HttpStatusCode.Unauthorized, "invalidCode");
        Assert.Equal(HttpStatusCode.OK, (await CompleteAsync(await ChallengeAsync(userName), newCodes[0])).StatusCode);
    }

    [Fact]
    public async Task Disabling_with_a_recovery_code_works_and_clears_everything()
    {
        var (userName, auth, _, codes) = await EnabledAccountAsync();
        using var authed = Client(auth.AccessToken);

        Assert.Equal(
            HttpStatusCode.NoContent,
            (await authed.PostJsonAsync("/api/v1/auth/2fa/disable", new TwoFactorCodeRequest(codes[3]), Ct)).StatusCode);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(0, await db.UserRecoveryCodes.CountAsync(c => c.UserId == auth.User.Id, Ct));
        var user = await db.Users.SingleAsync(u => u.Id == auth.User.Id, Ct);
        Assert.Null(user.TotpSecretEncrypted);
        Assert.Null(user.TotpEnabledAt);
        _ = userName;
    }

    [Fact]
    public async Task An_admin_reset_turns_two_factor_off_and_only_admins_may_do_it()
    {
        var (userName, auth, _, codes) = await EnabledAccountAsync();
        var adminToken = await AdminTokenAsync();
        var path = $"/api/v1/admin/users/{auth.User.Id}/two-factor/reset";

        using var anonymous = Client();
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsync(path, null, Ct)).StatusCode);
        using var player = Client(auth.AccessToken);
        Assert.Equal(HttpStatusCode.Forbidden, (await player.PostAsync(path, null, Ct)).StatusCode);
        Assert.Equal(10, (await player.GetFromJsonAsync<TwoFactorStatusResponse>("/api/v1/auth/2fa", Ct))!.RecoveryCodesLeft);

        // A challenge handed out before the reset must not survive it.
        var challenge = await ChallengeAsync(userName);

        using var admin = Client(adminToken);
        var listed = await admin.GetFromJsonAsync<PagedAdminUsersResponse>($"/api/v1/admin/users?search={userName}", Ct);
        Assert.True(listed!.Items.Single().TwoFactorEnabled);

        Assert.Equal(HttpStatusCode.NoContent, (await admin.PostAsync(path, null, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PostAsync($"/api/v1/admin/users/{Guid.NewGuid()}/two-factor/reset", null, Ct)).StatusCode);

        listed = await admin.GetFromJsonAsync<PagedAdminUsersResponse>($"/api/v1/admin/users?search={userName}", Ct);
        Assert.False(listed!.Items.Single().TwoFactorEnabled);
        Assert.Equal(new TwoFactorStatusResponse(false, 0), await player.GetFromJsonAsync<TwoFactorStatusResponse>("/api/v1/auth/2fa", Ct));
        await AssertErrorAsync(await CompleteAsync(challenge, codes[0]), HttpStatusCode.Unauthorized, "invalidChallenge");

        using var plain = Client();
        var login = await plain.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
        Assert.False(string.IsNullOrEmpty((await login.ReadStrictAsync<AuthResponse>(Ct)).AccessToken));
    }

    private async Task<string> AdminTokenAsync()
    {
        var (userName, auth) = await RegisterAsync();
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var user = await db.Users.SingleAsync(u => u.Id == auth.User.Id, Ct);
            user.Role = UserRole.Admin;
            await db.SaveChangesAsync(Ct);
        }

        // The role rides in the token, so log in again.
        using var client = Client();
        var login = await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, Password), Ct);
        return (await login.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;
    }
}

public sealed class TwoFactorEndpointsSqliteTests : TwoFactorEndpointsTests
{
    protected override BjarnoyApiFactory CreateFactory() => BjarnoyApiFactory.Sqlite();
}

/// <summary>The same suite on the production provider; skipped, not failed, when Docker is unavailable.</summary>
public sealed class TwoFactorEndpointsPostgreSqlTests(PostgreSqlFixture postgres)
    : TwoFactorEndpointsTests, IClassFixture<PostgreSqlFixture>
{
    protected override BjarnoyApiFactory CreateFactory()
    {
        Assert.SkipWhen(postgres.SkipReason is not null, postgres.SkipReason ?? string.Empty);
        return BjarnoyApiFactory.PostgreSql(postgres.ConnectionString);
    }
}
