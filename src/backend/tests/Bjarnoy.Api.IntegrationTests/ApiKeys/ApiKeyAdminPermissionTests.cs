using System.Net;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.TestSupport;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests.ApiKeys;

/// <summary>An API key's admin features reach only as far as the account it acts as, and key management is a permission of its own.</summary>
public sealed class ApiKeyAdminPermissionTests(ApiFixture fixture) : IClassFixture<ApiFixture>
{
    private readonly ApiKeyHarness _harness = new(fixture.Factory);
    private readonly AdminTestKit _kit = new(fixture.Factory);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private async Task<HttpResponseMessage> CreateKeyRawAsync(
        HttpClient admin, Guid ownerId, Dictionary<string, ApiKeyAccess> features, bool allWorlds = true, IReadOnlyList<Guid>? worldIds = null) =>
        await admin.PostJsonAsync(
            "/api/v1/admin/api-keys",
            new ApiKeySettingsRequest(
                ApiKeyHarness.Unique("key"), "test", ownerId, features, allWorlds, worldIds,
                fixture.Factory.Time.GetUtcNow() + TimeSpan.FromHours(1), null, null, null),
            Ct);

    [Fact]
    public async Task A_key_cannot_be_given_an_admin_feature_its_owner_does_not_hold_at_that_level()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var role = await _kit.CreateRoleAsync(("admin.users", ApiKeyAccess.Read));
        var (_, ownerId) = await _kit.CreateHolderAsync(role);

        var tooMuch = await CreateKeyRawAsync(sysadmin, ownerId, ApiKeyHarness.Features(("admin.users", ApiKeyAccess.ReadWrite)));
        Assert.Equal(HttpStatusCode.BadRequest, tooMuch.StatusCode);
        Assert.Contains("features", (await tooMuch.ReadStrictAsync<ValidationProblemDetails>(Ct)).Errors.Keys);

        var other = await CreateKeyRawAsync(sysadmin, ownerId, ApiKeyHarness.Features(("admin.reports", ApiKeyAccess.Read)));
        Assert.Equal(HttpStatusCode.BadRequest, other.StatusCode);

        var fine = await CreateKeyRawAsync(sysadmin, ownerId, ApiKeyHarness.Features(("admin.users", ApiKeyAccess.Read)));
        Assert.Equal(HttpStatusCode.Created, fine.StatusCode);
    }

    [Fact]
    public async Task A_world_scoped_admin_feature_must_be_held_in_every_world_the_key_covers()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var mine = await _kit.CreateWorldAsync(AdminTestKit.Unique("mine"));
        var other = await _kit.CreateWorldAsync(AdminTestKit.Unique("other"));
        var role = await _kit.CreateRoleAsync(("admin.worlds", ApiKeyAccess.Read));
        var (_, ownerId) = await _kit.CreateHolderAsync(role, worldIds: [mine]);
        var features = ApiKeyHarness.Features(("admin.worlds", ApiKeyAccess.Read));

        Assert.Equal(HttpStatusCode.Created, (await CreateKeyRawAsync(sysadmin, ownerId, features, allWorlds: false, worldIds: [mine])).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateKeyRawAsync(sysadmin, ownerId, features, allWorlds: false, worldIds: [mine, other])).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateKeyRawAsync(sysadmin, ownerId, features, allWorlds: true)).StatusCode);
    }

    [Fact]
    public async Task A_key_loses_its_admin_reach_when_its_owner_loses_the_permission()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var role = await _kit.CreateRoleAsync(("admin.users", ApiKeyAccess.Read));
        var (_, ownerId) = await _kit.CreateHolderAsync(role);
        var created = await (await CreateKeyRawAsync(sysadmin, ownerId, ApiKeyHarness.Features(("admin.users", ApiKeyAccess.Read))))
            .ReadStrictAsync<ApiKeyTokenResponse>(Ct);
        using var key = _harness.KeyClient(created.Token);

        Assert.Equal(HttpStatusCode.OK, (await key.GetAsync("/api/v1/admin/users", Ct)).StatusCode);

        await _kit.WithDbAsync(async db => await db.RoleAssignments.Where(a => a.UserId == ownerId).ExecuteDeleteAsync(Ct));

        var refused = await key.GetAsync("/api/v1/admin/users", Ct);
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("Missing permission admin.users:read.", (await refused.ReadStrictAsync<ProblemDetails>(Ct)).Title);
    }

    [Fact]
    public async Task A_sub_permission_needs_its_own_key_feature()
    {
        var (sysadmin, _) = await _kit.CreateSysadminAsync();
        var (_, targetId, _, _) = await _kit.CreateUserAsync("target");
        var created = await (await CreateKeyRawAsync(
                sysadmin, (await _kit.CreateSysadminAsync()).UserId, ApiKeyHarness.Features(("admin.users", ApiKeyAccess.ReadWrite))))
            .ReadStrictAsync<ApiKeyTokenResponse>(Ct);
        using var key = _harness.KeyClient(created.Token);

        // admin.users alone does not carry moderation: the status route is its own feature.
        var status = await key.PostJsonAsync($"/api/v1/admin/users/{targetId}/status", new SetUserStatusRequest("locked"), Ct);
        Assert.Equal(HttpStatusCode.Forbidden, status.StatusCode);
        Assert.Equal("API key lacks admin.users.moderation:write.", (await status.ReadStrictAsync<ProblemDetails>(Ct)).Title);
    }

    [Fact]
    public async Task Key_and_role_management_features_cannot_be_given_to_a_key()
    {
        var (sysadmin, sysadminId) = await _kit.CreateSysadminAsync();

        foreach (var feature in new[] { "admin.apikeys", "admin.roles" })
        {
            var response = await CreateKeyRawAsync(sysadmin, sysadminId, ApiKeyHarness.Features((feature, ApiKeyAccess.Read)));
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }

        var catalogue = await (await sysadmin.GetAsync("/api/v1/api-keys/features", Ct)).Content.ReadAsStringAsync(Ct);
        Assert.DoesNotContain("admin.apikeys", catalogue);
        Assert.DoesNotContain("admin.roles", catalogue);
        Assert.Contains("admin.users.security", catalogue);
    }

    [Fact]
    public async Task A_key_cannot_reach_the_roles_api_even_with_a_sysadmin_owner()
    {
        var (sysadmin, sysadminId) = await _kit.CreateSysadminAsync();
        var created = await (await CreateKeyRawAsync(sysadmin, sysadminId, ApiKeyHarness.Features(("admin.users", ApiKeyAccess.ReadWrite))))
            .ReadStrictAsync<ApiKeyTokenResponse>(Ct);
        using var key = _harness.KeyClient(created.Token);

        foreach (var path in new[] { "/api/v1/admin/roles", "/api/v1/admin/groups", "/api/v1/admin/role-assignments", "/api/v1/admin/permissions" })
        {
            var response = await key.GetAsync(path, Ct);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal("Not available to API keys.", (await response.ReadStrictAsync<ProblemDetails>(Ct)).Title);
        }
    }

    [Fact]
    public async Task Creating_and_revoking_keys_needs_admin_apikeys_which_the_default_admin_role_lacks()
    {
        var (admin, adminId) = await _kit.CreateHolderAsync(SystemRoleIds.Admin);
        var (sysadmin, _) = await _kit.CreateSysadminAsync();

        var create = await CreateKeyRawAsync(admin, adminId, ApiKeyHarness.Features(("worlds", ApiKeyAccess.Read)));
        Assert.Equal(HttpStatusCode.Forbidden, create.StatusCode);
        Assert.Equal("Missing permission admin.apikeys:write.", (await create.ReadStrictAsync<ProblemDetails>(Ct)).Title);
        Assert.Equal(HttpStatusCode.Forbidden, (await admin.GetAsync("/api/v1/admin/api-key-requests", Ct)).StatusCode);

        Assert.Equal(
            HttpStatusCode.Created,
            (await CreateKeyRawAsync(sysadmin, adminId, ApiKeyHarness.Features(("worlds", ApiKeyAccess.Read)))).StatusCode);
    }
}
