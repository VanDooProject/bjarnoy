using System.Net;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>Admin control over an account's sign-in: SSO links and live sessions.</summary>
public sealed class AdminUserSecurityEndpointsTests : IClassFixture<ApiFixture>
{
    private readonly AdminTestKit _kit;

    public AdminUserSecurityEndpointsTests(ApiFixture fixture) => _kit = new AdminTestKit(fixture.Factory);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private Task LinkAsync(Guid userId, string provider, string providerUserId) =>
        _kit.WithDbAsync(async db =>
        {
            db.UserExternalLogins.Add(new UserExternalLoginEntity
            {
                UserId = userId,
                Provider = provider,
                ProviderUserId = providerUserId,
                DisplayName = $"{provider} name",
                LinkedAt = DateTimeOffset.UtcNow,
            });
            await db.SaveChangesAsync(Ct);
        });

    private async Task<HttpStatusCode> RefreshAsync(string refreshToken)
    {
        using var anonymous = _kit.Factory.CreateClient();
        return (await anonymous.PostJsonAsync("/api/v1/auth/refresh", new RefreshRequest(refreshToken), Ct)).StatusCode;
    }

    [Fact]
    public async Task An_admin_lists_a_users_sign_in_links()
    {
        var (admin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, _, _) = await _kit.CreateUserAsync("subject");
        await LinkAsync(userId, "discord", AdminTestKit.Unique("d"));

        var links = await (await admin.GetAsync($"/api/v1/admin/users/{userId}/external-logins", Ct))
            .ReadStrictAsync<List<AdminExternalLoginResponse>>(Ct);

        var link = Assert.Single(links);
        Assert.Equal("discord", link.Provider);
        Assert.Equal("discord name", link.DisplayName);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.GetAsync($"/api/v1/admin/users/{Guid.NewGuid()}/external-logins", Ct)).StatusCode);
    }

    [Fact]
    public async Task Removing_the_last_login_method_is_allowed_and_ends_the_sessions()
    {
        var (admin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, _, auth) = await _kit.CreateUserAsync("ssoonly");
        // An account made through SSO has no password; the link is its only way in.
        await _kit.WithDbAsync(async db =>
            await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(s => s.SetProperty(u => u.PasswordHash, (string?)null), Ct));
        await LinkAsync(userId, "steam", AdminTestKit.Unique("s"));

        var response = await admin.DeleteAsync($"/api/v1/admin/users/{userId}/external-logins/steam", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False((await response.ReadStrictAsync<AdminUnlinkResponse>(Ct)).HasLoginMethodLeft);
        Assert.Equal(0, await _kit.WithDbAsync(db => db.UserExternalLogins.CountAsync(l => l.UserId == userId, Ct)));
        Assert.Equal(HttpStatusCode.Unauthorized, await RefreshAsync(auth.RefreshToken));
    }

    [Fact]
    public async Task Removing_one_of_several_login_methods_reports_that_the_account_can_still_sign_in()
    {
        var (admin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, _, _) = await _kit.CreateUserAsync("withpassword");
        await LinkAsync(userId, "discord", AdminTestKit.Unique("d"));

        var response = await admin.DeleteAsync($"/api/v1/admin/users/{userId}/external-logins/discord", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True((await response.ReadStrictAsync<AdminUnlinkResponse>(Ct)).HasLoginMethodLeft);
    }

    [Fact]
    public async Task Removing_a_link_that_does_not_exist_is_not_found()
    {
        var (admin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, _, _) = await _kit.CreateUserAsync("nolink");

        Assert.Equal(HttpStatusCode.NotFound, (await admin.DeleteAsync($"/api/v1/admin/users/{userId}/external-logins/steam", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await admin.DeleteAsync($"/api/v1/admin/users/{Guid.NewGuid()}/external-logins/steam", Ct)).StatusCode);
    }

    [Fact]
    public async Task Ending_all_sessions_revokes_every_refresh_token_of_the_user_only()
    {
        var (admin, _) = await _kit.CreateSysadminAsync();
        var (_, userId, userName, first) = await _kit.CreateUserAsync("subject");
        using var login = _kit.Factory.CreateClient();
        var second = await (await login.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, AdminTestKit.Password), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);
        var (_, _, _, bystander) = await _kit.CreateUserAsync("bystander");

        var response = await admin.PostAsync($"/api/v1/admin/users/{userId}/sessions/revoke", null, Ct);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, await RefreshAsync(first.RefreshToken));
        Assert.Equal(HttpStatusCode.Unauthorized, await RefreshAsync(second.RefreshToken));
        Assert.Equal(HttpStatusCode.OK, await RefreshAsync(bystander.RefreshToken));
        Assert.Equal(HttpStatusCode.NotFound, (await admin.PostAsync($"/api/v1/admin/users/{Guid.NewGuid()}/sessions/revoke", null, Ct)).StatusCode);
    }

    [Fact]
    public async Task The_sign_in_controls_need_the_security_permission_and_refuse_api_keys()
    {
        var (moderator, _) = await _kit.CreateHolderAsync(SystemRoleIds.Moderator);
        var (_, userId, _, auth) = await _kit.CreateUserAsync("subject");

        Assert.Equal(HttpStatusCode.Forbidden, (await moderator.PostAsync($"/api/v1/admin/users/{userId}/sessions/revoke", null, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await moderator.DeleteAsync($"/api/v1/admin/users/{userId}/external-logins/steam", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, await RefreshAsync(auth.RefreshToken));
    }
}
