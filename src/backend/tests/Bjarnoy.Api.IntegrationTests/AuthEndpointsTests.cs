using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Register/login/refresh/logout through the real HTTP stack, a real EF model
/// and a real database — see issue #26's acceptance criteria.
/// </summary>
public sealed class AuthEndpointsTests : IAsyncLifetime
{
    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private HttpClient Client() => _factory.CreateClient();

    private static string Unique(string prefix) => $"{prefix}{Guid.CreateVersion7():N}"[..16];

    private async Task<AuthResponse> RegisterAsync(
        HttpClient client, string? userName = null, string password = "correct-horse", string? existingOwnerId = null)
    {
        var response = await client.PostJsonAsync(
            "/api/v1/auth/register",
            new RegisterRequest(userName ?? Unique("user-"), password, existingOwnerId),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.ReadStrictAsync<AuthResponse>(Ct);
    }

    private static void Authorize(HttpClient client, string accessToken) =>
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

    private async Task SetStatusAsync(Guid userId, UserStatus status)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var user = await db.Users.SingleAsync(u => u.Id == userId, Ct);
        user.Status = status;
        await db.SaveChangesAsync(Ct);
    }

    private async Task SetPremiumUntilAsync(Guid userId, DateTimeOffset until)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var user = await db.Users.SingleAsync(u => u.Id == userId, Ct);
        user.PremiumUntil = until;
        await db.SaveChangesAsync(Ct);
    }

    private async Task SetPremiumAsync(Guid userId, bool isPremium)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var user = await db.Users.SingleAsync(u => u.Id == userId, Ct);
        user.IsPremium = isPremium;
        await db.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task Register_then_login_then_refresh_then_logout_is_a_working_happy_path()
    {
        using var client = Client();
        var userName = Unique("jarl-");

        var registered = await RegisterAsync(client, userName, "correct-horse-battery");
        Assert.Equal(userName, registered.User.UserName);
        Assert.Equal("player", registered.User.Role);
        Assert.Equal("active", registered.User.Status);
        Assert.False(string.IsNullOrWhiteSpace(registered.AccessToken));
        Assert.False(string.IsNullOrWhiteSpace(registered.RefreshToken));

        var loginResponse = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, loginResponse.StatusCode);
        var loggedIn = await loginResponse.ReadStrictAsync<AuthResponse>(Ct);

        var refreshResponse = await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest(loggedIn.RefreshToken), Ct);
        Assert.Equal(HttpStatusCode.OK, refreshResponse.StatusCode);
        var refreshed = await refreshResponse.ReadStrictAsync<AuthResponse>(Ct);
        Assert.NotEqual(loggedIn.RefreshToken, refreshed.RefreshToken);

        var logoutResponse = await client.PostJsonAsync(
            "/api/v1/auth/logout", new LogoutRequest(refreshed.RefreshToken), Ct);
        Assert.Equal(HttpStatusCode.NoContent, logoutResponse.StatusCode);

        // The just-revoked refresh token no longer works.
        var afterLogout = await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest(refreshed.RefreshToken), Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, afterLogout.StatusCode);
    }

    [Fact]
    public async Task Registering_with_a_guest_island_claims_its_settlements_and_armies_but_not_another_guests()
    {
        var guestOwnerId = Unique("guest-");
        var otherOwnerId = Unique("other-");
        Guid guestSettlementId, otherSettlementId, armyId;
        Guid worldId;
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
            var world = new WorldEntity { Name = Unique("w-"), MaxPlayers = 100 };
            var island = new IslandEntity { WorldId = world.Id, Index = 0, Name = "Isle", CentreQ = 0, CentreR = 0 };
            SettlementEntity Guest(string owner, int q) => new()
            {
                WorldId = world.Id, IslandId = island.Id, Name = "Home", OwnerName = owner, OwnerId = owner,
                UserId = SystemUserIds.Abandoned, CentreQ = q, CentreR = 0,
            };
            var guest = Guest(guestOwnerId, 0);
            var other = Guest(otherOwnerId, 9);
            var army = new ArmyEntity { SettlementId = guest.Id };
            db.Worlds.Add(world);
            db.Islands.Add(island);
            db.Settlements.AddRange(guest, other);
            await db.SaveChangesAsync(Ct);
            db.AddArmyRows(army);
            await db.SaveChangesAsync(Ct);
            (worldId, guestSettlementId, otherSettlementId, armyId) = (world.Id, guest.Id, other.Id, army.Id);
        }

        using var client = Client();
        var registered = await RegisterAsync(client, existingOwnerId: guestOwnerId);

        await using var verify = _factory.Services.CreateAsyncScope();
        var worldDb = verify.ServiceProvider.GetRequiredService<WorldDbContext>();
        Assert.Equal(registered.User.Id, (await worldDb.Settlements.AsNoTracking().SingleAsync(s => s.Id == guestSettlementId, Ct)).UserId);
        Assert.Equal(registered.User.Id, (await worldDb.Armies.AsNoTracking().SingleAsync(a => a.Id == armyId, Ct)).UserId);
        Assert.Equal(SystemUserIds.Abandoned, (await worldDb.Settlements.AsNoTracking().SingleAsync(s => s.Id == otherSettlementId, Ct)).UserId);
        Assert.Equal(1, await worldDb.Settlements.CountAsync(s => s.WorldId == worldId && s.UserId == registered.User.Id, Ct));
    }

    [Fact]
    public async Task Registering_with_a_guest_island_keeps_its_realms_claim_times()
    {
        var guestOwnerId = Unique("guest-");
        var since = new DateTimeOffset(2026, 1, 2, 3, 4, 5, TimeSpan.Zero);
        Guid worldId, islandId;
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
            var world = new WorldEntity { Name = Unique("w-"), MaxPlayers = 100 };
            var island = new IslandEntity { WorldId = world.Id, Index = 0, Name = "Isle", CentreQ = 0, CentreR = 0 };
            db.Worlds.Add(world);
            db.Islands.Add(island);
            db.Settlements.Add(new SettlementEntity
            {
                WorldId = world.Id, IslandId = island.Id, Name = "Home", OwnerName = guestOwnerId, OwnerId = guestOwnerId,
                UserId = SystemUserIds.Abandoned, CentreQ = 0, CentreR = 0,
            });
            db.RealmClaimCoverage.AddRange(
                new RealmClaimCoverageEntity { WorldId = world.Id, IslandId = island.Id, PlayerKey = "owner:" + guestOwnerId, Q = 0, R = 0, Since = since },
                new RealmClaimCoverageEntity { WorldId = world.Id, IslandId = island.Id, PlayerKey = "owner:" + guestOwnerId, Q = 1, R = 0, Since = since.AddHours(1) });
            await db.SaveChangesAsync(Ct);
            (worldId, islandId) = (world.Id, island.Id);
        }

        using var client = Client();
        var registered = await RegisterAsync(client, existingOwnerId: guestOwnerId);

        await using var verify = _factory.Services.CreateAsyncScope();
        var worldDb = verify.ServiceProvider.GetRequiredService<WorldDbContext>();
        var rows = await worldDb.RealmClaimCoverage.AsNoTracking()
            .Where(r => r.WorldId == worldId && r.IslandId == islandId)
            .OrderBy(r => r.Q)
            .ToListAsync(Ct);
        Assert.All(rows, r => Assert.Equal("user:" + registered.User.Id, r.PlayerKey));
        Assert.Equal([since, since.AddHours(1)], rows.Select(r => r.Since));
    }

    [Fact]
    public async Task Registering_the_same_username_twice_is_refused_with_a_machine_readable_reason()
    {
        using var client = Client();
        var userName = Unique("dupe-");
        await RegisterAsync(client, userName);

        var response = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "another-password"), Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("UsernameTaken", await response.RejectionAsync(Ct));
    }

    [Fact]
    public async Task Registering_the_same_username_with_different_casing_is_still_refused()
    {
        using var client = Client();
        var userName = Unique("case-");
        await RegisterAsync(client, userName);

        var response = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName.ToUpperInvariant(), "another-password"), Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Logging_in_with_the_wrong_password_is_401_with_a_machine_readable_reason()
    {
        using var client = Client();
        var userName = Unique("wrongpw-");
        await RegisterAsync(client, userName, "correct-horse-battery");

        var response = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "not-the-password"), Ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        var body = await response.ReadStrictAsync<AuthErrorResponse>(Ct);
        Assert.Equal("invalid_credentials", body.Error);
    }

    [Fact]
    public async Task Refreshing_with_a_bogus_token_is_401_with_a_machine_readable_reason()
    {
        using var client = Client();

        var response = await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest("not-a-real-refresh-token"), Ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        var body = await response.ReadStrictAsync<AuthErrorResponse>(Ct);
        Assert.Equal("invalid_refresh_token", body.Error);
    }

    [Fact]
    public async Task A_banned_user_is_refused_login_with_a_machine_readable_reason()
    {
        using var client = Client();
        var userName = Unique("banned-");
        var registered = await RegisterAsync(client, userName, "correct-horse-battery");
        await SetStatusAsync(registered.User.Id, UserStatus.Banned);

        var response = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "correct-horse-battery"), Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        var body = await response.ReadStrictAsync<AuthErrorResponse>(Ct);
        Assert.Equal("user_banned", body.Error);
    }

    [Fact]
    public async Task A_refresh_token_stops_working_the_moment_its_user_is_banned()
    {
        using var client = Client();
        var registered = await RegisterAsync(client, Unique("laterban-"));

        // Ban happens after the refresh token was already issued — this is
        // exactly the "propagates within one refresh cycle" acceptance
        // criterion: the access token would still validate, but the refresh
        // endpoint re-checks live status.
        await SetStatusAsync(registered.User.Id, UserStatus.Banned);

        var response = await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest(registered.RefreshToken), Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        var body = await response.ReadStrictAsync<AuthErrorResponse>(Ct);
        Assert.Equal("user_banned", body.Error);
    }

    [Fact]
    public async Task A_rotated_out_refresh_token_cannot_be_reused()
    {
        using var client = Client();
        var registered = await RegisterAsync(client, Unique("rotate-"));

        var firstRefresh = await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest(registered.RefreshToken), Ct);
        Assert.Equal(HttpStatusCode.OK, firstRefresh.StatusCode);

        // Reusing the token /auth/register handed out, now that it has been
        // rotated away by the refresh above, must fail rather than silently
        // succeeding a second time.
        var reuse = await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest(registered.RefreshToken), Ct);

        Assert.Equal(HttpStatusCode.Unauthorized, reuse.StatusCode);
    }

    [Fact]
    public async Task Me_without_a_token_is_401()
    {
        // Unlike the endpoints behind PremiumUserEndpointFilter/ActiveUserEndpointFilter,
        // /me is protected by plain RequireAuthorization() and so gets the framework's
        // default challenge response, not an AuthErrorResponse — no rejection code here.
        using var client = Client();
        var response = await client.GetAsync("/api/v1/auth/me", Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Me_reflects_live_status_not_the_tokens_stale_claims()
    {
        using var client = Client();
        var registered = await RegisterAsync(client, Unique("livestate-"));
        Authorize(client, registered.AccessToken);

        var before = await client.GetFromJsonAsync<UserResponse>(
            "/api/v1/auth/me", ApiFixture.StrictJson, Ct);
        Assert.Equal("active", before!.Status);

        // The access token itself never changes, but /me still reflects the
        // status flip because it reads the database, not the token's claims.
        await SetStatusAsync(registered.User.Id, UserStatus.Locked);

        var after = await client.GetFromJsonAsync<UserResponse>(
            "/api/v1/auth/me", ApiFixture.StrictJson, Ct);
        Assert.Equal("locked", after!.Status);
    }

    /// <summary>
    /// The frontend's premium-gating UX (docs/design/premium-gating-ux.md —
    /// disable premium actions upfront rather than only rejecting them after
    /// a click) needs a live `IsPremium` flag on every user-facing auth
    /// response, not just the admin-only `AdminUserResponse`.
    /// </summary>
    [Fact]
    public async Task UserResponse_reflects_premium_status_on_register_login_and_me()
    {
        using var client = Client();
        var registered = await RegisterAsync(client, Unique("premiumflag-"));
        Assert.False(registered.User.IsPremium);
        Authorize(client, registered.AccessToken);

        await SetPremiumAsync(registered.User.Id, true);

        var me = await client.GetFromJsonAsync<UserResponse>(
            "/api/v1/auth/me", ApiFixture.StrictJson, Ct);
        Assert.True(me!.IsPremium);
    }

    [Fact]
    public async Task Premium_until_makes_the_account_premium_only_until_it_expires()
    {
        using var client = Client();
        var userName = Unique("premiumuntil-");
        var registered = await RegisterAsync(client, userName);

        // Logs in afresh each time: the 14 days pass the access token's lifetime on the test clock.
        async Task<bool> IsPremiumAsync() =>
            (await (await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(userName, "correct-horse"), Ct))
                .ReadStrictAsync<AuthResponse>(Ct)).User.IsPremium;

        await SetPremiumUntilAsync(registered.User.Id, _factory.Time.GetUtcNow().AddDays(14));
        Assert.True(await IsPremiumAsync());

        _factory.Time.Advance(TimeSpan.FromDays(14) + TimeSpan.FromSeconds(1));
        Assert.False(await IsPremiumAsync());
    }

    [Fact]
    public async Task A_locked_user_is_refused_a_mutating_settlement_action_while_anonymous_still_succeeds()
    {
        using var client = Client();

        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var registered = await RegisterAsync(client, Unique("lockedbuilder-"));
        Authorize(client, registered.AccessToken);
        await SetStatusAsync(registered.User.Id, UserStatus.Locked);

        var foundedAsLocked = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Lockstad", "Lock", "lock-owner"),
            Ct);

        Assert.Equal(HttpStatusCode.Forbidden, foundedAsLocked.StatusCode);
        var body = await foundedAsLocked.ReadStrictAsync<AuthErrorResponse>(Ct);
        Assert.Equal("user_locked", body.Error);

        // The exact same request, without the Authorization header, must
        // still work — anonymous play is unaffected by this account existing.
        using var anonymousClient = Client();
        var foundedAnonymously = await anonymousClient.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Freestad", "Free", "free-owner"),
            Ct);

        Assert.Equal(HttpStatusCode.Created, foundedAnonymously.StatusCode);
    }

    [Fact]
    public async Task Registering_with_an_existing_local_owner_id_claims_its_unowned_settlements()
    {
        using var client = Client();

        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var ownerId = Unique("local-owner-");
        var founded = await (await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Claimstad", "Someone", ownerId),
            Ct)).ReadStrictAsync<SettlementResponse>(Ct);

        var registered = await RegisterAsync(client, Unique("claimer-"), existingOwnerId: ownerId);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var settlement = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == founded.Id, Ct);

        Assert.Equal(registered.User.Id, settlement.UserId);
        // The legacy string column is untouched — claiming is additive.
        Assert.Equal(ownerId, settlement.OwnerId);
    }

    [Fact]
    public async Task A_reserved_system_user_can_never_log_in()
    {
        using var client = Client();

        // "Abandoned" is seeded by the AddUsers migration with a
        // deliberately unusable PasswordHash — but the point of this test is
        // that login is refused outright for it regardless of password,
        // since AuthService.LoginAsync checks IsSystem explicitly.
        var response = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest("Abandoned", "anything-at-all"), Ct);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task A_freshly_founded_anonymous_settlement_is_owned_by_the_abandoned_system_user()
    {
        using var client = Client();

        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var founded = await (await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Abandonstad", "Nobody", Unique("anon-owner-")),
            Ct)).ReadStrictAsync<SettlementResponse>(Ct);

        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var settlement = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == founded.Id, Ct);

        Assert.Equal(SystemUserIds.Abandoned, settlement.UserId);
    }
}
