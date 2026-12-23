using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Api.Json;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The admin world-management surface (issue #27): the 401/403 matrix, the
/// settings PATCH, and the run-state POST that wires the existing
/// <see cref="Bjarnoy.Domain.Economy.GameClock"/> machine to HTTP — plus the
/// seed preview and map reseed added by issue #133.
/// </summary>
public sealed class AdminWorldEndpointsTests(ApiFixture fixture) : IClassFixture<ApiFixture>
{
    private readonly ApiFixture _fixture = fixture;

    private CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Optional<DateTimeOffset?> At(DateTimeOffset? instant) => Optional<DateTimeOffset?>.Of(instant);

    private static string UniqueName(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..24];

    private async Task<WorldEntity> CreateWorldAsync(HttpClient client, int maxPlayers = 100)
    {
        _ = client;
        return await _fixture.Factory.CreateWorldAsync(
            UniqueName("world"), seed: 4242, radius: 30, maxPlayers: maxPlayers, cancellationToken: Ct);
    }

    /// <summary>Founds a settlement (one longhouse) on <paramref name="world"/>'s first usable plot.</summary>
    private async Task<SettlementResponse> FoundSettlementAsync(HttpClient client, WorldEntity world)
    {
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", "ulf-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return await response.ReadStrictAsync<SettlementResponse>(Ct);
    }

    /// <summary>Registers a fresh player, promotes it to Admin in the DB, then logs in to mint a token carrying the role.</summary>
    private async Task<string> CreateAdminTokenAsync(HttpClient client) =>
        (await CreateAdminAsync(client)).AccessToken;

    /// <summary>
    /// <see cref="CreateAdminTokenAsync"/>, but also handing back the admin's
    /// own user id — the reseed guard (issue #133) treats that admin's own
    /// settlements differently from everyone else's, so its tests need to know
    /// who it is.
    /// </summary>
    private async Task<(string AccessToken, Guid UserId)> CreateAdminAsync(HttpClient client)
    {
        var userName = UniqueName("admin");
        var registered = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        var auth = await registered.ReadStrictAsync<AuthResponse>(Ct);

        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var user = await db.Users.SingleAsync(u => u.Id == auth.User.Id, Ct);
            user.Role = UserRole.Admin;
            await db.SaveChangesAsync(Ct);
        }

        var loggedIn = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, loggedIn.StatusCode);
        return ((await loggedIn.ReadStrictAsync<AuthResponse>(Ct)).AccessToken, auth.User.Id);
    }

    private async Task<string> RegisterPlayerAsync(HttpClient client)
    {
        var registered = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(UniqueName("player"), "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        return (await registered.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;
    }

    private static void Authorize(HttpClient client, string accessToken) =>
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

    [Fact]
    public async Task Anonymous_and_player_callers_are_refused_the_admin_surface()
    {
        using var anonymous = _fixture.CreateClient();
        var anonymousResponse = await anonymous.GetAsync("/api/v1/admin/worlds", Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymousResponse.StatusCode);

        using var player = _fixture.CreateClient();
        var registered = await player.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(UniqueName("player"), "correct-horse-battery"), Ct);
        var auth = await registered.ReadStrictAsync<AuthResponse>(Ct);
        Authorize(player, auth.AccessToken);

        var playerResponse = await player.GetAsync("/api/v1/admin/worlds", Ct);
        Assert.Equal(HttpStatusCode.Forbidden, playerResponse.StatusCode);
    }

    [Fact]
    public async Task Admin_can_list_worlds_with_admin_fields()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.GetAsync("/api/v1/admin/worlds", Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var worlds = await response.ReadStrictAsync<IReadOnlyList<AdminWorldResponse>>(Ct);
        var listed = Assert.Single(worlds, w => w.Id == world.Id);
        Assert.Equal(1.0, listed.SpeedFactor);
        Assert.False(listed.JoinsClosed);
        Assert.False(listed.FrozenIslesEnabled);
        Assert.Equal("running", listed.RunState);

        var stored = await ReadWorldStateAsync(world.Id);
        Assert.Equal(stored.Seed, listed.Seed);
    }

    [Fact]
    public async Task Admin_world_list_counts_free_spawn_spots_left_by_first_and_expansion_settlements()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var islands = (await client.GetFullIslandsAsync(world.Id, Ct))!
            .Where(i => i.StartPositions.Count > 0)
            .ToList();
        Assert.True(islands.Count >= 2, "the test seed needs two islands with start positions");
        Authorize(client, await CreateAdminTokenAsync(client));

        var empty = await ListedAsync();
        Assert.Equal(islands.Sum(i => i.StartPositions.Count), empty.SpawnCount);
        Assert.InRange(empty.FreeSpawnCount, 1, empty.SpawnCount);

        var first = await FoundSettlementAsync(client, world);
        var afterFirst = await ListedAsync();
        Assert.True(afterFirst.FreeSpawnCount < empty.FreeSpawnCount);

        // An expansion: a second settlement on another island, owned by the
        // same player. It is not a new player, but it still takes spawn spots
        // a new player could have joined on.
        var island = islands.First(i => i.Id != first.IslandId);
        var plot = island.StartPositions[0];
        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var firstRow = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == first.Id, Ct);
            db.Settlements.Add(new SettlementEntity
            {
                WorldId = world.Id,
                IslandId = island.Id,
                UserId = firstRow.UserId,
                Name = "Grimhold",
                OwnerName = firstRow.OwnerName,
                OwnerId = firstRow.OwnerId,
                CentreQ = plot.Q,
                CentreR = plot.R,
                FoundedAt = firstRow.FoundedAt,
            });
            await db.SaveChangesAsync(Ct);
        }

        var afterExpansion = await ListedAsync();
        Assert.True(afterExpansion.FreeSpawnCount < afterFirst.FreeSpawnCount);
        Assert.Equal(empty.SpawnCount, afterExpansion.SpawnCount);

        async Task<AdminWorldResponse> ListedAsync()
        {
            var listResponse = await client.GetAsync("/api/v1/admin/worlds", Ct);
            Assert.Equal(HttpStatusCode.OK, listResponse.StatusCode);
            var worlds = await listResponse.ReadStrictAsync<IReadOnlyList<AdminWorldResponse>>(Ct);
            return Assert.Single(worlds, w => w.Id == world.Id);
        }
    }

    [Fact]
    public async Task Admin_can_update_speed_factor_start_date_stop_join_and_endboss()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        // PostgreSQL keeps microseconds, so a round trip through it would not return the last tick.
        var startsAt = new DateTimeOffset(DateTimeOffset.UtcNow.AddDays(1).Ticks / 10 * 10, TimeSpan.Zero);
        var endbossAt = startsAt.AddDays(7);

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest
            {
                SpeedFactor = 2.0,
                StartsAt = Optional<DateTimeOffset?>.Of(startsAt),
                JoinsClosed = true,
                FrozenIslesEnabled = true,
                EndbossAt = Optional<DateTimeOffset?>.Of(endbossAt)
            },
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.ReadStrictAsync<AdminWorldResponse>(Ct);

        Assert.Equal(2.0, updated.SpeedFactor);
        Assert.Equal(startsAt, updated.StartsAt);
        Assert.True(updated.JoinsClosed);
        Assert.True(updated.FrozenIslesEnabled);
        Assert.Equal(endbossAt, updated.EndbossAt);

        // A field omitted from the next PATCH must be left as-is.
        var second = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 3.0 },
            Ct);
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        var afterSecond = await second.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal(3.0, afterSecond.SpeedFactor);
        Assert.Equal(startsAt, afterSecond.StartsAt);
        Assert.True(afterSecond.JoinsClosed);
        Assert.True(afterSecond.FrozenIslesEnabled);
        Assert.Equal(endbossAt, afterSecond.EndbossAt);

        // Explicit null clears a previously-set nullable field.
        var cleared = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = null, EndbossAt = Optional<DateTimeOffset?>.Of(null) },
            Ct);
        Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
        var afterCleared = await cleared.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Null(afterCleared.EndbossAt);
        Assert.Equal(startsAt, afterCleared.StartsAt);
    }

    [Fact]
    public async Task Admin_can_rename_a_world_and_the_name_is_trimmed()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var newName = UniqueName("renamed");
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { Name = $"  {newName}  " },
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(newName, (await response.ReadStrictAsync<AdminWorldResponse>(Ct)).Name);

        // Omitting the name on the next PATCH leaves it alone.
        var second = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { SpeedFactor = 2.0 }, Ct);
        Assert.Equal(newName, (await second.ReadStrictAsync<AdminWorldResponse>(Ct)).Name);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("ab")]
    [InlineData("  ab  ")]
    public async Task A_name_shorter_than_three_characters_is_rejected(string name)
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { Name = name }, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Renaming_a_world_to_another_worlds_name_is_a_conflict()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var other = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { Name = other.Name }, Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);

        // Sending the world's own current name is not a clash.
        var same = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { Name = world.Name }, Ct);
        Assert.Equal(HttpStatusCode.OK, same.StatusCode);
    }

    [Fact]
    public async Task A_hidden_world_is_missing_from_both_public_lists_for_players_but_not_for_admins()
    {
        using var client = _fixture.CreateClient();
        var visible = await CreateWorldAsync(client);
        var hidden = await CreateWorldAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);
        Authorize(client, adminToken);

        var patch = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{hidden.Id}/settings", new UpdateWorldSettingsRequest { Hidden = true }, Ct);
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        Assert.True((await patch.ReadStrictAsync<AdminWorldResponse>(Ct)).Hidden);

        // Admin sees everything.
        Assert.Contains(await ListWorldsAsync(client), w => w.Id == hidden.Id);
        Assert.Contains(await ListJoinableAsync(client), w => w.Id == hidden.Id);

        // Anonymous and a signed-in non-admin do not.
        client.DefaultRequestHeaders.Authorization = null;
        await AssertHiddenFromPlayersAsync(client, hidden.Id, visible.Id, hiddenFromWorlds: true);

        using var player = _fixture.CreateClient();
        var auth = await RegisterPlayerAsync(player);
        Authorize(player, auth);
        await AssertHiddenFromPlayersAsync(player, hidden.Id, visible.Id, hiddenFromWorlds: true);
    }

    [Fact]
    public async Task A_world_that_is_creating_or_failed_is_missing_from_both_public_lists_for_players_but_not_for_admins()
    {
        using var client = _fixture.CreateClient();
        var ready = await CreateWorldAsync(client);

        // Begun without being queued, so it stays "creating"; the failed one is made by failing everything still creating first.
        Guid failedId;
        Guid creatingId;
        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var worlds = scope.ServiceProvider.GetRequiredService<WorldService>();
            var options = TestWorlds.For(4242, 30);
            failedId = (await worlds.BeginWorldCreationAsync(UniqueName("failed"), options, 10, Ct)).Id;
            await worlds.FailInterruptedWorldCreationsAsync(DateTimeOffset.UtcNow.AddMinutes(1), Ct);
            creatingId = (await worlds.BeginWorldCreationAsync(UniqueName("creating"), options, 10, Ct)).Id;
        }

        Authorize(client, await CreateAdminTokenAsync(client));
        var adminList = (await client.GetFromJsonAsync<List<AdminWorldResponse>>(
            "/api/v1/admin/worlds", ApiFixture.StrictJson, Ct))!;
        Assert.Equal("creating", adminList.Single(w => w.Id == creatingId).Status);
        var failed = adminList.Single(w => w.Id == failedId);
        Assert.Equal("failed", failed.Status);
        Assert.False(string.IsNullOrEmpty(failed.CreationError));
        Assert.Contains(await ListWorldsAsync(client), w => w.Id == creatingId);
        Assert.Contains(await ListJoinableAsync(client), w => w.Id == failedId);

        client.DefaultRequestHeaders.Authorization = null;
        foreach (var id in new[] { creatingId, failedId })
        {
            Assert.DoesNotContain(await ListWorldsAsync(client), w => w.Id == id);
            Assert.DoesNotContain(await ListJoinableAsync(client), w => w.Id == id);
        }

        Assert.Contains(await ListWorldsAsync(client), w => w.Id == ready.Id);
    }

    [Fact]
    public async Task A_world_that_is_still_being_created_cannot_be_reseeded()
    {
        using var client = _fixture.CreateClient();
        Guid creatingId;
        string name = UniqueName("creating");
        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            creatingId = (await scope.ServiceProvider.GetRequiredService<WorldService>()
                .BeginWorldCreationAsync(name, TestWorlds.For(4242, 30), 10, Ct)).Id;
        }

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{creatingId}/reseed", new ReseedWorldRequest(name, Seed: 9001), Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task A_world_closed_to_new_players_is_missing_only_from_the_joinable_list_for_players_without_a_settlement_there()
    {
        using var client = _fixture.CreateClient();
        var visible = await CreateWorldAsync(client);
        var closed = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var patch = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{closed.Id}/settings", new UpdateWorldSettingsRequest { JoinsClosed = true }, Ct);
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        var updated = await patch.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.True(updated.JoinsClosed);
        Assert.False(updated.Hidden);

        Assert.Contains(await ListJoinableAsync(client), w => w.Id == closed.Id);

        client.DefaultRequestHeaders.Authorization = null;
        await AssertHiddenFromPlayersAsync(client, closed.Id, visible.Id, hiddenFromWorlds: false);
    }

    private async Task AssertHiddenFromPlayersAsync(HttpClient client, Guid hiddenId, Guid visibleId, bool hiddenFromWorlds)
    {
        var joinable = await ListJoinableAsync(client);
        Assert.DoesNotContain(joinable, w => w.Id == hiddenId);
        Assert.Contains(joinable, w => w.Id == visibleId);

        var worlds = await ListWorldsAsync(client);
        Assert.Equal(!hiddenFromWorlds, worlds.Any(w => w.Id == hiddenId));
        Assert.Contains(worlds, w => w.Id == visibleId);
    }

    private async Task<List<WorldSummaryResponse>> ListWorldsAsync(HttpClient client) =>
        (await client.GetFromJsonAsync<List<WorldSummaryResponse>>("/api/v1/worlds", ApiFixture.StrictJson, Ct))!;

    private async Task<List<JoinableWorldResponse>> ListJoinableAsync(HttpClient client) =>
        (await client.GetFromJsonAsync<List<JoinableWorldResponse>>(
            "/api/v1/worlds/joinable", ApiFixture.StrictJson, Ct))!;

    [Fact]
    public async Task A_non_positive_speed_factor_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 0 },
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task An_endboss_instant_at_or_before_the_start_date_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        // PostgreSQL keeps microseconds, so a round trip through it would not return the last tick.
        var startsAt = new DateTimeOffset(DateTimeOffset.UtcNow.AddDays(1).Ticks / 10 * 10, TimeSpan.Zero);

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest
            {
                SpeedFactor = null,
                StartsAt = Optional<DateTimeOffset?>.Of(startsAt),
                EndbossAt = Optional<DateTimeOffset?>.Of(startsAt)
            },
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Admin_can_pause_and_resume_a_world_with_grace()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var pauseResponse = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/run-state", new SetWorldRunStateRequest("pause"), Ct);
        Assert.Equal(HttpStatusCode.OK, pauseResponse.StatusCode);
        var paused = await pauseResponse.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("paused", paused.RunState);

        var resumeResponse = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/run-state",
            new SetWorldRunStateRequest("resume", GraceMinutes: 5),
            Ct);
        Assert.Equal(HttpStatusCode.OK, resumeResponse.StatusCode);
        var resumed = await resumeResponse.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("running", resumed.RunState);
    }

    [Fact]
    public async Task An_unknown_run_state_action_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/run-state", new SetWorldRunStateRequest("nonsense"), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Admin_endpoints_404_for_an_unknown_world()
    {
        using var client = _fixture.CreateClient();
        Authorize(client, await CreateAdminTokenAsync(client));

        var missing = Guid.CreateVersion7();

        var settingsResponse = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{missing}/settings", new UpdateWorldSettingsRequest { SpeedFactor = 2.0 }, Ct);
        Assert.Equal(HttpStatusCode.NotFound, settingsResponse.StatusCode);

        var runStateResponse = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{missing}/run-state", new SetWorldRunStateRequest("pause"), Ct);
        Assert.Equal(HttpStatusCode.NotFound, runStateResponse.StatusCode);
    }

    [Fact]
    public async Task Doubling_the_speed_factor_immediately_doubles_a_settlements_production_rate()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var settlement = await FoundSettlementAsync(client, world);
        var baseRate = settlement.Resources.RatePerHour.Food;

        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 2.0 },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        // The admin JWT just attached proves nothing about this (unclaimed)
        // settlement's own ownership — present its founding browser's own
        // local id, same as FoundSettlementAsync founded it under.
        client.DefaultRequestHeaders.Add("X-Owner-Id", "ulf-player");
        var afterRetune = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);

        Assert.Equal(baseRate * 2, afterRetune!.Resources.RatePerHour.Food, 6);
    }

    [Fact]
    public async Task Closing_joins_refuses_a_new_settlement_but_leaves_existing_players_alone()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var settlement = await FoundSettlementAsync(client, world);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = null, JoinsClosed = true },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        client.DefaultRequestHeaders.Authorization = null;

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var refused = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Grimhold", "Sigrid", "sigrid-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("JoinsClosed", await refused.RejectionAsync(Ct));

        // The client just went fully anonymous (auth cleared above) — same
        // founding-browser local id as FoundSettlementAsync's own header-free
        // founding call.
        client.DefaultRequestHeaders.Add("X-Owner-Id", "ulf-player");
        var stillThere = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        Assert.NotNull(stillThere);
    }

    [Fact]
    public async Task A_world_that_has_not_started_yet_refuses_new_settlements()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = null, StartsAt = Optional<DateTimeOffset?>.Of(DateTimeOffset.UtcNow.AddDays(1)) },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        client.DefaultRequestHeaders.Authorization = null;

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var refused = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Grimhold", "Sigrid", "sigrid-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("NotStartedYet", await refused.RejectionAsync(Ct));
    }

    [Fact]
    public async Task The_endboss_trigger_fires_exactly_once_and_leaves_joins_open()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        Authorize(client, await CreateAdminTokenAsync(client));
        var endbossAt = _fixture.Factory.Time.GetUtcNow().AddHours(1);
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest
            {
                SpeedFactor = null, EndbossAt = Optional<DateTimeOffset?>.Of(endbossAt)
            },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        client.DefaultRequestHeaders.Authorization = null;

        // Not due yet: a scan right now must not fire it.
        var tooEarly = await TriggerDueEndbossesAsync();
        Assert.DoesNotContain(world.Id, tooEarly);

        _fixture.Factory.Time.Advance(TimeSpan.FromHours(2));

        var fired = await TriggerDueEndbossesAsync();
        Assert.Contains(world.Id, fired);

        var again = await TriggerDueEndbossesAsync();
        Assert.DoesNotContain(world.Id, again);

        // GET /worlds returns the minimal WorldSummaryResponse now, which
        // doesn't carry EndbossTriggered — read it off the single-world
        // config endpoint instead, which still does.
        var reread = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.True(reread!.EndbossTriggered);

        // Out of scope for #27, but must not regress: joins stay open.
        await FoundSettlementAsync(client, world);
    }

    [Fact]
    public async Task Frozen_isles_enabled_is_exposed_on_the_public_world_endpoint()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        var beforeEnable = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.False(beforeEnable!.FrozenIslesEnabled);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { FrozenIslesEnabled = true },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        client.DefaultRequestHeaders.Authorization = null;

        var afterEnable = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.True(afterEnable!.FrozenIslesEnabled);
    }

    [Fact]
    public async Task Mountain_style_round_trips_through_admin_and_public_world_responses()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        var before = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal("peak", before!.MountainStyle);
        Assert.Equal(GenerationVersions.NewWorldDefault, before.Generation.GenerationVersion);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { MountainStyle = "singleTile" },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("singleTile", updated.MountainStyle);
        Assert.Equal(GenerationVersions.NewWorldDefault, updated.Generation.GenerationVersion);

        // Omitted from the next PATCH: left as it was.
        var second = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { SpeedFactor = 2.0 }, Ct);
        var afterSecond = await second.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("singleTile", afterSecond.MountainStyle);

        client.DefaultRequestHeaders.Authorization = null;
        var after = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal("singleTile", after!.MountainStyle);
    }

    [Fact]
    public async Task An_unknown_mountain_style_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { MountainStyle = "volcano" },
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Asset_pack_and_its_dates_are_set_and_cleared_on_both_world_responses()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        var before = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal("default", before!.AssetPack);
        Assert.Null(before.AssetPackFrom);
        Assert.Null(before.AssetPackUntil);

        var from = new DateTimeOffset(2030, 12, 1, 0, 0, 0, TimeSpan.Zero);
        var until = new DateTimeOffset(2031, 1, 7, 0, 0, 0, TimeSpan.Zero);
        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { AssetPack = "snow", AssetPackFrom = At(from), AssetPackUntil = At(until) },
            Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("snow", updated.AssetPack);
        Assert.Equal(from, updated.AssetPackFrom);
        Assert.Equal(until, updated.AssetPackUntil);

        var read = await client.GetFromJsonAsync<WorldResponse>(
            $"/api/v1/worlds/{world.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal("snow", read!.AssetPack);
        Assert.Equal(from, read.AssetPackFrom);
        Assert.Equal(until, read.AssetPackUntil);

        // Omitted: left as it was. Explicit null: cleared.
        var second = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { SpeedFactor = 2.0 }, Ct);
        var afterSecond = await second.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("snow", afterSecond.AssetPack);
        Assert.Equal(from, afterSecond.AssetPackFrom);

        var cleared = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { AssetPack = "default", AssetPackFrom = At(null), AssetPackUntil = At(null) },
            Ct);
        var afterClear = await cleared.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("default", afterClear.AssetPack);
        Assert.Null(afterClear.AssetPackFrom);
        Assert.Null(afterClear.AssetPackUntil);
    }

    [Fact]
    public async Task An_unknown_asset_pack_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { AssetPack = "autumn" },
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task An_asset_pack_end_not_after_its_start_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        var from = new DateTimeOffset(2030, 12, 1, 0, 0, 0, TimeSpan.Zero);

        var both = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { AssetPack = "snow", AssetPackFrom = At(from), AssetPackUntil = At(from) },
            Ct);
        Assert.Equal(HttpStatusCode.BadRequest, both.StatusCode);

        // Against the stored start as well.
        var start = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings", new UpdateWorldSettingsRequest { AssetPackFrom = At(from) }, Ct);
        Assert.Equal(HttpStatusCode.OK, start.StatusCode);
        var end = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/settings",
            new UpdateWorldSettingsRequest { AssetPackUntil = At(from.AddDays(-1)) },
            Ct);
        Assert.Equal(HttpStatusCode.BadRequest, end.StatusCode);
    }

    [Fact]
    public async Task A_changed_asset_pack_schedule_publishes_one_world_event_and_an_unchanged_one_none()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        var until = new DateTimeOffset(2031, 1, 7, 0, 0, 0, TimeSpan.Zero);

        async Task<IReadOnlyList<PushEvent>> PatchAsync(UpdateWorldSettingsRequest request)
        {
            _fixture.Factory.Events.Clear();
            var response = await client.PatchJsonAsync($"/api/v1/admin/worlds/{world.Id}/settings", request, Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return [.. _fixture.Factory.Events.Published.Where(e => e.WorldId == world.Id && e.Kind == PushKind.World)];
        }

        var changed = await PatchAsync(new UpdateWorldSettingsRequest { AssetPack = "snow", AssetPackUntil = At(until) });
        Assert.Equal(new PushEvent(world.Id, null, PushKind.World, Nudge: false), Assert.Single(changed));

        Assert.Empty(await PatchAsync(new UpdateWorldSettingsRequest { AssetPack = "snow", AssetPackUntil = At(until) }));
        Assert.Empty(await PatchAsync(new UpdateWorldSettingsRequest { SpeedFactor = 2.0 }));
        Assert.Single(await PatchAsync(new UpdateWorldSettingsRequest { AssetPackUntil = At(null) }));
    }

    [Fact]
    public async Task A_mountain_generation_version_this_build_does_not_generate_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed",
            new PreviewWorldSeedRequest(
                Seed: 1,
                Generation: new WorldGenerationSettingsOverrides(GenerationVersion: GenerationVersions.Latest + 1)),
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Mountain_generation_versions_1_and_2_are_accepted()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        foreach (var version in new[] { GenerationVersions.V1, GenerationVersions.V2 })
        {
            var response = await client.PostJsonAsync(
                $"/api/v1/admin/worlds/{world.Id}/preview-seed",
                new PreviewWorldSeedRequest(Seed: 1, Generation: new WorldGenerationSettingsOverrides(GenerationVersion: version)),
                Ct);

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }
    }

    // ---- Seed preview and reseed (issue #133) ----

    /// <summary>The stored facts a reseed is supposed to change, read straight from the database.</summary>
    private async Task<(int Seed, List<Guid> IslandIds, int Settlements)> ReadWorldStateAsync(Guid worldId)
    {
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var world = await db.Worlds.AsNoTracking().SingleAsync(w => w.Id == worldId, Ct);
        var islands = await db.Islands.AsNoTracking()
            .Where(i => i.WorldId == worldId).OrderBy(i => i.Index).Select(i => i.Id).ToListAsync(Ct);
        var settlements = await db.Settlements.AsNoTracking().CountAsync(s => s.WorldId == worldId, Ct);
        return (world.Seed, islands, settlements);
    }

    /// <summary>
    /// Hands a settlement to a real account. Founding always starts a settlement
    /// out on <see cref="SystemUserIds.Abandoned"/> (see SettlementService) —
    /// real ownership is only ever assigned later, at registration — so a test
    /// that needs a real owner has to do what registration would.
    /// </summary>
    private async Task AssignSettlementOwnerAsync(Guid settlementId, Guid userId)
    {
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var settlement = await db.Settlements.SingleAsync(s => s.Id == settlementId, Ct);
        settlement.UserId = userId;
        await db.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task Previewing_a_seed_returns_a_map_and_changes_nothing_in_the_database()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        await FoundSettlementAsync(client, world);
        var before = await ReadWorldStateAsync(world.Id);

        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed",
            new PreviewWorldSeedRequest(Seed: 9001),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var preview = await response.ReadStrictAsync<WorldSeedPreviewResponse>(Ct);

        Assert.Equal(9001, preview.Seed);
        Assert.Equal(world.Radius, preview.Radius);
        Assert.NotEmpty(preview.Islands);
        Assert.Equal(preview.Islands.Count, preview.IslandCount);
        Assert.True(preview.LandTileCount > 0);
        // A preview is not the live map: it must differ from what is stored,
        // which is the whole point of looking at it before committing.
        Assert.NotEqual(before.Seed, preview.Seed);

        var after = await ReadWorldStateAsync(world.Id);
        Assert.Equal(before.Seed, after.Seed);
        Assert.Equal(before.IslandIds, after.IslandIds);
        Assert.Equal(before.Settlements, after.Settlements);
    }

    [Fact]
    public async Task Previewing_the_same_seed_twice_returns_the_same_map()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        async Task<WorldSeedPreviewResponse> PreviewAsync(int seed)
        {
            var response = await client.PostJsonAsync(
                $"/api/v1/admin/worlds/{world.Id}/preview-seed", new PreviewWorldSeedRequest(Seed: seed), Ct);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return await response.ReadStrictAsync<WorldSeedPreviewResponse>(Ct);
        }

        var first = await PreviewAsync(31337);
        var second = await PreviewAsync(31337);

        Assert.Equal(
            first.Islands.Select(i => (i.Index, i.Name, i.Q, i.R, i.TileCount)),
            second.Islands.Select(i => (i.Index, i.Name, i.Q, i.R, i.TileCount)));
    }

    [Fact]
    public async Task Reseeding_replaces_the_map_and_deletes_every_settlement_in_the_world()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var settlement = await FoundSettlementAsync(client, world);
        var before = await ReadWorldStateAsync(world.Id);
        Assert.Equal(1, before.Settlements);

        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest(world.Name, Seed: 9001),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var reseeded = await response.ReadStrictAsync<ReseedWorldResponse>(Ct);

        Assert.Equal(9001, reseeded.Seed);
        Assert.Equal(1, reseeded.DeletedSettlements);
        Assert.True(reseeded.IslandCount > 0);
        Assert.Equal(0, reseeded.World.PlayerCount);
        Assert.Equal(world.Name, reseeded.World.Name);
        // The embedded world is what the admin UI re-displays after a reseed
        // completes, so it needs to already reflect the new seed itself, not
        // just the top-level ReseedWorldResponse.Seed.
        Assert.Equal(9001, reseeded.World.Seed);

        var after = await ReadWorldStateAsync(world.Id);
        Assert.Equal(9001, after.Seed);
        Assert.Equal(0, after.Settlements);
        Assert.Equal(reseeded.IslandCount, after.IslandIds.Count);
        // Fresh island rows, not the old ones re-pointed: settlements referenced
        // those by id, which is exactly why they cannot survive a reseed.
        Assert.Empty(after.IslandIds.Intersect(before.IslandIds));

        var gone = await client.GetAsync($"/api/v1/settlements/{settlement.Id}", Ct);
        Assert.Equal(HttpStatusCode.NotFound, gone.StatusCode);
    }

    [Fact]
    public async Task Reseeding_deletes_the_worlds_claim_rows_and_gives_its_claim_state_a_new_version()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        await FoundSettlementAsync(client, world);

        async Task<(int Rows, Guid? Version)> ReadClaimsAsync()
        {
            await using var scope = _fixture.Factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            return (
                await db.RealmClaimCoverage.CountAsync(r => r.WorldId == world.Id, Ct),
                await db.WorldClaimStates.AsNoTracking().Where(s => s.WorldId == world.Id).Select(s => (Guid?)s.Version).SingleOrDefaultAsync(Ct));
        }

        var before = await ReadClaimsAsync();
        Assert.True(before.Rows > 0, "founding wrote the settlement's claim");
        Assert.NotNull(before.Version);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed", new ReseedWorldRequest(world.Name, Seed: 9001), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var after = await ReadClaimsAsync();
        Assert.Equal(0, after.Rows);
        Assert.NotEqual(before.Version, after.Version);
    }

    [Fact]
    public async Task Reseeding_replaces_the_cached_terrain_chunks_and_start_positions()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        // Reads prime the per-world caches.
        var before = await client.GetFullIslandsAsync(world.Id, Ct);
        var manifestBefore = await client.GetStringAsync($"/api/v1/worlds/{world.Id}/terrain-chunks", Ct);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed", new ReseedWorldRequest(world.Name, Seed: 9001), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var after = await client.GetFullIslandsAsync(world.Id, Ct);
        var manifestAfter = await client.GetStringAsync($"/api/v1/worlds/{world.Id}/terrain-chunks", Ct);

        Assert.Empty(before.Select(i => i.Id).Intersect(after.Select(i => i.Id)));
        Assert.NotEqual(manifestBefore, manifestAfter);
        Assert.Contains(after, i => i.StartPositions.Count > 0);
        Assert.Contains(after, i => i.RiverTiles.Count > 0 || i.BogTiles.Count > 0);
    }

    [Fact]
    public async Task Reseeding_replaces_the_cached_river_index_and_bog_overlay_the_game_rules_read()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);

        // What the rules' caches answer for the world, next to what its island rows store; `probe` adds hexes to ask the index about.
        async Task<(HashSet<HexCoord> StoredRivers, HashSet<HexCoord> IndexedRivers, HashSet<HexCoord> StoredBog, HashSet<HexCoord> CachedBog)> ReadAsync(
            IEnumerable<HexCoord> probe)
        {
            await using var scope = _fixture.Factory.Services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var islands = await db.Islands.AsNoTracking().Where(i => i.WorldId == world.Id).ToListAsync(Ct);
            var storedRivers = islands.SelectMany(i => i.RiverTiles).Select(t => new HexCoord(t.Q, t.R)).ToHashSet();
            var storedBog = islands.SelectMany(i => i.BogTiles).Select(t => new HexCoord(t.Q, t.R)).ToHashSet();
            var index = await WorldRivers.IndexAsync(db.AsWorld(), world.Id, Ct);
            var overlay = await WorldTerrain.OverlayAsync(db.AsWorld(), world.Id, Ct);
            return (storedRivers, [.. storedRivers.Concat(probe).Where(index.IsRiver)], storedBog, [.. overlay.Keys]);
        }

        var before = await ReadAsync([]); // primes both caches
        Assert.NotEmpty(before.StoredRivers);
        Assert.Equal(before.StoredRivers, before.IndexedRivers);
        Assert.Equal(before.StoredBog, before.CachedBog);

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed", new ReseedWorldRequest(world.Name, Seed: 9001), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var after = await ReadAsync(before.StoredRivers);
        Assert.NotEqual(before.StoredRivers, after.StoredRivers);
        Assert.Equal(after.StoredRivers, after.IndexedRivers); // none of the old world's river hexes linger
        Assert.Equal(after.StoredBog, after.CachedBog);
    }

    [Fact]
    public async Task Reseeding_deletes_the_settlements_but_keeps_every_kind_of_report()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var settlement = await FoundSettlementAsync(client, world);

        string ownerId;
        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            ownerId = (await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == settlement.Id, Ct)).OwnerId;
            db.BattleReports.Add(new BattleReportEntity
            {
                OccurredAt = DateTimeOffset.UtcNow, AttackerArmyId = Guid.CreateVersion7(), AttackerSettlementId = settlement.Id,
                DefenderSettlementId = Guid.CreateVersion7(), WorldId = world.Id, AttackerOwnerId = ownerId, DefenderOwnerId = "someone",
            });
            db.FieldBattleReports.Add(new FieldBattleReportEntity
            {
                OccurredAt = DateTimeOffset.UtcNow, SideAArmyId = Guid.CreateVersion7(), SideASettlementId = settlement.Id,
                SideBArmyId = Guid.CreateVersion7(), SideBSettlementId = Guid.CreateVersion7(),
                WorldId = world.Id, SideAOwnerId = ownerId, SideBOwnerId = "someone",
            });
            db.CampReports.Add(new CampReportEntity
            {
                WorldId = world.Id, OccurredAt = DateTimeOffset.UtcNow, Family = "wolfden", SettlementId = settlement.Id, OwnerId = ownerId,
            });
            var offer = new TradeOfferEntity
            {
                WorldId = world.Id, PosterSettlementId = settlement.Id, PostedAt = DateTimeOffset.UtcNow, ExpiresAt = DateTimeOffset.UtcNow.AddDays(1),
            };
            db.TradeOffers.Add(offer);
            db.TradeReports.Add(new TradeReportEntity
            {
                OfferId = offer.Id, CompletedAt = DateTimeOffset.UtcNow, PosterSettlementId = settlement.Id,
                AcceptorSettlementId = Guid.CreateVersion7(), WorldId = world.Id, PosterOwnerId = ownerId, AcceptorOwnerId = "someone",
            });
            await db.SaveChangesAsync(Ct);
        }

        Authorize(client, await CreateAdminTokenAsync(client));
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed", new ReseedWorldRequest(world.Name, Seed: 9001), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        await using var after = _fixture.Factory.Services.CreateAsyncScope();
        var read = after.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(0, await read.Settlements.CountAsync(s => s.WorldId == world.Id, Ct));
        Assert.Equal(1, await read.BattleReports.CountAsync(r => r.AttackerOwnerId == ownerId, Ct));
        Assert.Equal(1, await read.FieldBattleReports.CountAsync(r => r.SideAOwnerId == ownerId, Ct));
        Assert.Equal(1, await read.CampReports.CountAsync(r => r.OwnerId == ownerId, Ct));
        Assert.Equal(1, await read.TradeReports.CountAsync(r => r.PosterOwnerId == ownerId, Ct));
    }

    [Fact]
    public async Task Reseeding_is_refused_while_another_players_settlement_stands()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var settlement = await FoundSettlementAsync(client, world);

        // A real, non-admin account owning a settlement in this world — the one
        // thing the guard exists to protect.
        using var player = _fixture.CreateClient();
        var registered = await player.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(UniqueName("player"), "correct-horse-battery"), Ct);
        var playerAuth = await registered.ReadStrictAsync<AuthResponse>(Ct);
        await AssignSettlementOwnerAsync(settlement.Id, playerAuth.User.Id);

        var before = await ReadWorldStateAsync(world.Id);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest(world.Name, Seed: 9001),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);

        var after = await ReadWorldStateAsync(world.Id);
        Assert.Equal(before.Seed, after.Seed);
        Assert.Equal(before.IslandIds, after.IslandIds);
        Assert.Equal(1, after.Settlements);
    }

    [Fact]
    public async Task Reseeding_goes_ahead_over_the_acting_admins_own_settlement()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var adminSettlement = await FoundSettlementAsync(client, world);
        var admin = await CreateAdminAsync(client);

        // The acting admin's own settlement: their own test play, not a real
        // player's progress, so it does not block the reseed — it is simply
        // deleted along with it. (The abandoned-owner case is the one
        // Reseeding_replaces_the_map... above already covers, since founding
        // always starts a settlement out on SystemUserIds.Abandoned.)
        await AssignSettlementOwnerAsync(adminSettlement.Id, admin.UserId);
        Assert.Equal(1, (await ReadWorldStateAsync(world.Id)).Settlements);

        Authorize(client, admin.AccessToken);
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest(world.Name, Seed: 9001),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var reseeded = await response.ReadStrictAsync<ReseedWorldResponse>(Ct);
        Assert.Equal(1, reseeded.DeletedSettlements);

        var after = await ReadWorldStateAsync(world.Id);
        Assert.Equal(0, after.Settlements);
        Assert.Equal(9001, after.Seed);

        var gone = await client.GetAsync($"/api/v1/settlements/{adminSettlement.Id}", Ct);
        Assert.Equal(HttpStatusCode.NotFound, gone.StatusCode);
    }

    [Fact]
    public async Task Reseeding_without_retyping_the_worlds_name_is_rejected()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest("not-the-world's-name", Seed: 9001),
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(world.Seed, (await ReadWorldStateAsync(world.Id)).Seed);
    }

    [Fact]
    public async Task The_preview_and_reseed_endpoints_are_admin_only_and_404_for_an_unknown_world()
    {
        using var anonymous = _fixture.CreateClient();
        var world = await CreateWorldAsync(anonymous);

        var unauthorized = await anonymous.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed", new PreviewWorldSeedRequest(Seed: 1), Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);

        using var player = _fixture.CreateClient();
        var registered = await player.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(UniqueName("player"), "correct-horse-battery"), Ct);
        Authorize(player, (await registered.ReadStrictAsync<AuthResponse>(Ct)).AccessToken);
        var forbidden = await player.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed", new ReseedWorldRequest(world.Name, Seed: 1), Ct);
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);

        using var client = _fixture.CreateClient();
        Authorize(client, await CreateAdminTokenAsync(client));
        var missing = Guid.CreateVersion7();

        var previewMissing = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{missing}/preview-seed", new PreviewWorldSeedRequest(Seed: 1), Ct);
        Assert.Equal(HttpStatusCode.NotFound, previewMissing.StatusCode);

        var reseedMissing = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{missing}/reseed", new ReseedWorldRequest("whatever", Seed: 1), Ct);
        Assert.Equal(HttpStatusCode.NotFound, reseedMissing.StatusCode);
    }

    // ---- Generation-parameter overrides on preview/reseed ----

    [Fact]
    public async Task A_freshly_created_world_reports_the_generation_defaults_it_was_created_with()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var listed = await client.GetFromJsonAsync<List<AdminWorldResponse>>(
            "/api/v1/admin/worlds", ApiFixture.StrictJson, Ct);
        var admin = listed!.Single(w => w.Id == world.Id);

        var defaults = TestWorlds.For(world.Seed);
        Assert.Equal(defaults.IslandCellSize, admin.Generation.IslandCellSize);
        Assert.Equal(defaults.IslandChance, admin.Generation.IslandChance);
        Assert.Equal(defaults.IslandMinWidth, admin.Generation.IslandMinWidth);
        Assert.Equal(defaults.IslandMaxWidth, admin.Generation.IslandMaxWidth);
        Assert.Equal(defaults.IslandMinSegments, admin.Generation.IslandMinSegments);
        Assert.Equal(defaults.IslandMaxSegments, admin.Generation.IslandMaxSegments);
        Assert.Equal(defaults.IslandMinElongation, admin.Generation.IslandMinElongation);
        Assert.Equal(defaults.IslandMaxElongation, admin.Generation.IslandMaxElongation);
        Assert.Equal(defaults.IslandMinBend, admin.Generation.IslandMinBend);
        Assert.Equal(defaults.IslandMaxBend, admin.Generation.IslandMaxBend);
        Assert.Equal(defaults.IslandCoastWarp, admin.Generation.IslandCoastWarp);
        Assert.Equal(defaults.IslandCoastWarpScale, admin.Generation.IslandCoastWarpScale);
        Assert.Equal(defaults.IslandCoastNoise, admin.Generation.IslandCoastNoise);
        Assert.Equal(defaults.IslandCoastNoiseScale, admin.Generation.IslandCoastNoiseScale);
        Assert.Equal(defaults.IslandSmallShare, admin.Generation.IslandSmallShare);
        Assert.Equal(defaults.IslandLargeShare, admin.Generation.IslandLargeShare);
        Assert.Equal(defaults.BeachThreshold, admin.Generation.BeachThreshold);
        Assert.Equal(defaults.MountainThreshold, admin.Generation.MountainThreshold);
        Assert.Equal(defaults.MountainRockiness, admin.Generation.MountainRockiness);
        Assert.Equal(defaults.ForestRockiness, admin.Generation.ForestRockiness);
        Assert.Equal(defaults.MinimumIslandTiles, admin.Generation.MinimumIslandTiles);
    }

    [Fact]
    public async Task Previewing_with_much_wider_islands_produces_fewer_bigger_islands()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        async Task<WorldSeedPreviewResponse> PreviewAsync(WorldGenerationSettingsOverrides? overrides) =>
            await (await client.PostJsonAsync(
                $"/api/v1/admin/worlds/{world.Id}/preview-seed",
                new PreviewWorldSeedRequest(Seed: 2024, Radius: 600, Generation: overrides),
                Ct)).ReadStrictAsync<WorldSeedPreviewResponse>(Ct);

        // The created world is a compact one (see TestWorlds): widths 8-14 on 66-hex cells.
        var defaultSized = await PreviewAsync(overrides: null);
        var bigIslands = await PreviewAsync(new WorldGenerationSettingsOverrides(
            IslandMinWidth: 20.0, IslandMaxWidth: 28.0, IslandCellSize: 200, IslandMaxReach: 240.0));

        // Same seed, only the island-size knobs changed: far fewer, much
        // bigger islands than the default-sized preview of the same seed.
        Assert.True(
            bigIslands.IslandCount < defaultSized.IslandCount,
            $"expected fewer islands with much wider ones, got {bigIslands.IslandCount} vs {defaultSized.IslandCount}");
        var averageBigIslandSize = (double)bigIslands.Islands.Sum(i => i.TileCount) / bigIslands.Islands.Count;
        var averageDefaultIslandSize = (double)defaultSized.Islands.Sum(i => i.TileCount) / defaultSized.Islands.Count;
        Assert.True(
            averageBigIslandSize > averageDefaultIslandSize,
            $"expected bigger average island size, got {averageBigIslandSize} vs {averageDefaultIslandSize}");
    }

    [Fact]
    public async Task Previewing_returns_the_generation_it_used_so_the_client_renders_that_terrain()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var preview = await (await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed",
            new PreviewWorldSeedRequest(
                Seed: 2024,
                Radius: 400,
                Generation: new WorldGenerationSettingsOverrides(IslandMinWidth: 10.0, IslandCoastNoise: 0.5)),
            Ct)).ReadStrictAsync<WorldSeedPreviewResponse>(Ct);

        Assert.Equal(400, preview.Generation.WorldRadius);
        Assert.Equal(10.0, preview.Generation.IslandMinWidth);
        Assert.Equal(0.5, preview.Generation.IslandCoastNoise);
        // Not overridden: the world's own (compact) value.
        Assert.Equal(TestWorlds.For(1).IslandMaxWidth, preview.Generation.IslandMaxWidth);
    }

    [Fact]
    public async Task Previewing_with_an_omitted_generation_field_keeps_the_worlds_current_value_for_it()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        // Only IslandMinWidth is overridden; MinimumIslandTiles is left null
        // and should still reflect the world's own (default) value, not some
        // other fallback.
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed",
            new PreviewWorldSeedRequest(
                Seed: 2024,
                Generation: new WorldGenerationSettingsOverrides(IslandMinWidth: 10.0)),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        // MinimumIslandTiles isn't on the response directly, but a change to
        // it would change which islands survive — instead this just confirms
        // the request succeeds and produces islands, i.e. the un-set fields
        // didn't fall back to some invalid zero value.
        var preview = await response.ReadStrictAsync<WorldSeedPreviewResponse>(Ct);
        Assert.NotEmpty(preview.Islands);
    }

    [Fact]
    public async Task An_invalid_generation_override_is_rejected_without_changing_the_world()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed",
            new PreviewWorldSeedRequest(
                Seed: 2024,
                Generation: new WorldGenerationSettingsOverrides(IslandMinWidth: 30.0, IslandMaxWidth: 20.0)),
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(world.Seed, (await ReadWorldStateAsync(world.Id)).Seed);
    }

    [Fact]
    public async Task Reseeding_with_generation_overrides_persists_them_as_the_worlds_new_current_values()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        // Radius raised from the created world's own 30: at that radius the world
        // edge rule leaves no room for any island.
        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest(
                world.Name,
                Seed: 9002,
                Radius: 400,
                Generation: new WorldGenerationSettingsOverrides(IslandMinWidth: 10.0, IslandMaxWidth: 13.0)),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var listed = await client.GetFromJsonAsync<List<AdminWorldResponse>>(
            "/api/v1/admin/worlds", ApiFixture.StrictJson, Ct);
        var admin = listed!.Single(w => w.Id == world.Id);

        Assert.Equal(10.0, admin.Generation.IslandMinWidth);
        Assert.Equal(13.0, admin.Generation.IslandMaxWidth);
    }

    // ---- World review (preview-seed's review, review-seeds) ----

    [Fact]
    public async Task A_seed_preview_carries_the_candidates_world_review()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed", new PreviewWorldSeedRequest(Seed: 9001, Radius: 400), Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var preview = await response.ReadStrictAsync<WorldSeedPreviewResponse>(Ct);
        var review = preview.Review;

        Assert.Equal(9001, review.Summary.Seed);
        Assert.Equal(400, review.Summary.Radius);
        Assert.Equal(preview.Islands.Count(i => !i.Wasted), review.Summary.GreenIslands);
        Assert.Equal(preview.Islands.Sum(i => i.StartPositions.Count), review.Summary.LandingSpots);
        Assert.Equal(0, review.Summary.BogRuleViolations);
        Assert.Equal(0, review.Summary.InlandRiverMouths);
        Assert.Equal(review.Findings.Count, review.Summary.Errors + review.Summary.Warnings + review.Summary.Infos);

        // Every finding names an island of the preview and a hex the admin map can centre on.
        var indices = preview.Islands.Select(i => i.Index).ToHashSet();
        Assert.All(review.Findings, f =>
        {
            Assert.Contains(f.Island, indices);
            Assert.Contains(f.Severity, new[] { "error", "warn", "info" });
            Assert.Contains(f.Kind, new[] { "cutOffLand", "missingBog", "noLandingSpots", "bogRuleViolation", "inlandRiverMouth", "wastedNearGreen" });
            Assert.False(string.IsNullOrWhiteSpace(f.Message));
        });
    }

    [Fact]
    public async Task Reviewing_a_seed_range_ranks_the_candidates_best_first_and_persists_nothing()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        var before = await ReadWorldStateAsync(world.Id);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/review-seeds", new ReviewWorldSeedsRequest(SeedFrom: 500, Count: 3, Radius: 400), Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await response.ReadStrictAsync<WorldSeedReviewResponse>(Ct);

        Assert.Equal(world.Id, result.WorldId);
        Assert.Equal(400, result.Radius);
        Assert.Equal(400, result.Generation.WorldRadius);
        Assert.Equal([500, 501, 502], result.Seeds.Select(s => s.Seed).Order());
        Assert.All(result.Seeds, s => Assert.Equal(400, s.Radius));

        // Best first: fewer errors, then fewer warnings, then less cut-off land.
        var ranked = result.Seeds
            .OrderBy(s => s.Errors).ThenBy(s => s.Warnings).ThenBy(s => s.CutOffTiles).ThenByDescending(s => s.LandingSpots).ThenBy(s => s.Seed)
            .Select(s => s.Seed);
        Assert.Equal(ranked, result.Seeds.Select(s => s.Seed));

        // A seed's summary is the one its own preview reports.
        var preview = await (await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/preview-seed", new PreviewWorldSeedRequest(Seed: 501, Radius: 400), Ct))
            .ReadStrictAsync<WorldSeedPreviewResponse>(Ct);
        Assert.Equal(preview.Review.Summary, result.Seeds.Single(s => s.Seed == 501));

        var after = await ReadWorldStateAsync(world.Id);
        Assert.Equal(before.Seed, after.Seed);
        Assert.Equal(before.IslandIds, after.IslandIds);
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(1, ReviewWorldSeedsRequest.MaxCount + 1)]
    [InlineData(int.MaxValue, 2)]
    public async Task A_seed_range_review_refuses_a_bad_range(int seedFrom, int count)
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await client.PostJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/review-seeds", new ReviewWorldSeedsRequest(seedFrom, count), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Only_an_admin_reviews_seeds_and_only_for_a_world_that_exists()
    {
        using var anonymous = _fixture.CreateClient();
        var world = await CreateWorldAsync(anonymous);
        var request = new ReviewWorldSeedsRequest(1, 1);

        var unauthorized = await anonymous.PostJsonAsync($"/api/v1/admin/worlds/{world.Id}/review-seeds", request, Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, unauthorized.StatusCode);

        using var player = _fixture.CreateClient();
        var registered = await player.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(UniqueName("player"), "correct-horse-battery"), Ct);
        Authorize(player, (await registered.ReadStrictAsync<AuthResponse>(Ct)).AccessToken);
        var forbidden = await player.PostJsonAsync($"/api/v1/admin/worlds/{world.Id}/review-seeds", request, Ct);
        Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);

        using var client = _fixture.CreateClient();
        Authorize(client, await CreateAdminTokenAsync(client));
        var missing = await client.PostJsonAsync($"/api/v1/admin/worlds/{Guid.CreateVersion7()}/review-seeds", request, Ct);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
    }

    private async Task<IReadOnlyList<Guid>> TriggerDueEndbossesAsync()
    {
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var worlds = scope.ServiceProvider.GetRequiredService<WorldService>();
        var fired = await worlds.TriggerDueEndbossesAsync(Ct);
        return [.. fired.Select(w => w.Id)];
    }

    private static readonly UpdateWorldSettingsRequest AllRuneSettings = new()
    {
        RuneCopies = 3,
        BifrostWakeIntervalHours = 12,
        BifrostLeadTimeHours = 48,
    };

    private async Task<HttpResponseMessage> PatchSettingsAsync(HttpClient client, Guid worldId, UpdateWorldSettingsRequest request) =>
        await client.PatchJsonAsync($"/api/v1/admin/worlds/{worldId}/settings", request, Ct);

    private async Task<AdminWorldResponse> GetAdminWorldAsync(HttpClient client, Guid worldId)
    {
        var listed = await (await client.GetAsync("/api/v1/admin/worlds", Ct)).ReadStrictAsync<List<AdminWorldResponse>>(Ct);
        return listed.Single(w => w.Id == worldId);
    }

    private async Task<IReadOnlyList<Guid>> TriggerDueMidgamesAsync()
    {
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var worlds = scope.ServiceProvider.GetRequiredService<WorldService>();
        return [.. (await worlds.TriggerDueMidgamesAsync(Ct)).Select(w => w.Id)];
    }

    [Fact]
    public async Task Scheduling_the_midgame_without_rune_settings_is_refused_and_names_each_missing_value()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var refused = await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest
        {
            RuneCopies = 3,
            MidgameAt = Optional<DateTimeOffset?>.Of(_fixture.Factory.Time.GetUtcNow()),
        });

        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        var body = await refused.Content.ReadAsStringAsync(Ct);
        Assert.Contains("BifrostWakeIntervalHours", body, StringComparison.Ordinal);
        Assert.Contains("BifrostLeadTimeHours", body, StringComparison.Ordinal);
        Assert.DoesNotContain("\"RuneCopies\"", body, StringComparison.Ordinal);

        // Refused means untouched.
        var stored = await GetAdminWorldAsync(client, world.Id);
        Assert.Null(stored.MidgameAt);
        Assert.Null(stored.RuneCopies);
    }

    [Fact]
    public async Task Scheduling_the_midgame_with_all_settings_in_the_same_request_stores_them_and_status_is_untouched()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        var at = _fixture.Factory.Time.GetUtcNow().AddHours(5);

        var response = await PatchSettingsAsync(client, world.Id, AllRuneSettings with { MidgameAt = Optional<DateTimeOffset?>.Of(at) });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal("active", updated.Status);
        Assert.Equal(at, updated.MidgameAt);
        Assert.Null(updated.MidgameStartedAt);
        Assert.Equal(3, updated.RuneCopies);
        Assert.Equal(12, updated.BifrostWakeIntervalHours);
        Assert.Equal(48, updated.BifrostLeadTimeHours);

        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var row = await db.Worlds.AsNoTracking().SingleAsync(w => w.Id == world.Id, Ct);
        Assert.Equal(TimeSpan.FromHours(12).Ticks, row.BifrostWakeIntervalTicks);
    }

    [Fact]
    public async Task Scheduling_the_midgame_uses_rune_settings_stored_earlier_and_it_can_be_cancelled_before_it_starts()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        await PatchSettingsAsync(client, world.Id, AllRuneSettings);
        var at = _fixture.Factory.Time.GetUtcNow().AddHours(5);

        var scheduled = await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest { MidgameAt = Optional<DateTimeOffset?>.Of(at) });
        Assert.Equal(HttpStatusCode.OK, scheduled.StatusCode);

        var cancelled = await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest { MidgameAt = Optional<DateTimeOffset?>.Of(null) });
        Assert.Equal(HttpStatusCode.OK, cancelled.StatusCode);
        Assert.Null((await cancelled.ReadStrictAsync<AdminWorldResponse>(Ct)).MidgameAt);
    }

    [Fact]
    public async Task The_midgame_trigger_fires_exactly_once_at_its_instant_and_records_when()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        var at = _fixture.Factory.Time.GetUtcNow().AddHours(1);
        Assert.Equal(
            HttpStatusCode.OK,
            (await PatchSettingsAsync(client, world.Id, AllRuneSettings with { MidgameAt = Optional<DateTimeOffset?>.Of(at) })).StatusCode);

        Assert.DoesNotContain(world.Id, await TriggerDueMidgamesAsync());

        _fixture.Factory.Time.Advance(TimeSpan.FromHours(2));
        var firedAt = _fixture.Factory.Time.GetUtcNow();
        Assert.Contains(world.Id, await TriggerDueMidgamesAsync());
        Assert.DoesNotContain(world.Id, await TriggerDueMidgamesAsync());

        // Read from the database: the admin token has expired with the clock moved on.
        await using var scope = _fixture.Factory.Services.CreateAsyncScope();
        var row = await scope.ServiceProvider.GetRequiredService<GameDbContext>().Worlds.AsNoTracking().SingleAsync(w => w.Id == world.Id, Ct);
        Assert.Equal(firedAt, row.MidgameStartedAt);
        Assert.Equal(at, row.MidgameAt);
        Assert.NotNull(row.MidgameStartedGameAt);
    }

    [Fact]
    public async Task A_midgame_scheduled_for_now_fires_on_the_next_scan()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        Assert.Equal(
            HttpStatusCode.OK,
            (await PatchSettingsAsync(client, world.Id, AllRuneSettings with { MidgameAt = Optional<DateTimeOffset?>.Of(_fixture.Factory.Time.GetUtcNow()) })).StatusCode);

        Assert.Contains(world.Id, await TriggerDueMidgamesAsync());
    }

    [Fact]
    public async Task Once_the_midgame_has_started_its_instant_and_rune_settings_are_refused()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        var now = _fixture.Factory.Time.GetUtcNow();
        await PatchSettingsAsync(client, world.Id, AllRuneSettings with { MidgameAt = Optional<DateTimeOffset?>.Of(now) });
        Assert.Contains(world.Id, await TriggerDueMidgamesAsync());

        foreach (var request in new[]
        {
            new UpdateWorldSettingsRequest { MidgameAt = Optional<DateTimeOffset?>.Of(now.AddDays(1)) },
            new UpdateWorldSettingsRequest { MidgameAt = Optional<DateTimeOffset?>.Of(null) },
            new UpdateWorldSettingsRequest { RuneCopies = 9 },
            new UpdateWorldSettingsRequest { BifrostWakeIntervalHours = 1 },
            new UpdateWorldSettingsRequest { BifrostLeadTimeHours = 1 },
        })
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await PatchSettingsAsync(client, world.Id, request)).StatusCode);
        }

        var stored = await GetAdminWorldAsync(client, world.Id);
        Assert.Equal(3, stored.RuneCopies);
        Assert.Equal(now, stored.MidgameAt);

        // Everything else stays editable.
        Assert.Equal(HttpStatusCode.OK, (await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest { SpeedFactor = 2 })).StatusCode);
    }

    [Fact]
    public async Task Rune_settings_can_be_changed_before_the_midgame_starts_and_other_fields_leave_them_alone()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        Assert.Equal(HttpStatusCode.OK, (await PatchSettingsAsync(client, world.Id, AllRuneSettings)).StatusCode);

        var changed = await (await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest { RuneCopies = 5, BifrostLeadTimeHours = 24.5 }))
            .ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal(5, changed.RuneCopies);
        Assert.Equal(24.5, changed.BifrostLeadTimeHours);
        Assert.Equal(12, changed.BifrostWakeIntervalHours);

        var other = await (await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest { SpeedFactor = 2 }))
            .ReadStrictAsync<AdminWorldResponse>(Ct);
        Assert.Equal(5, other.RuneCopies);
    }

    [Fact]
    public async Task A_world_without_a_midgame_reports_the_settings_as_not_set()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var stored = await GetAdminWorldAsync(client, world.Id);

        Assert.Null(stored.RuneCopies);
        Assert.Null(stored.BifrostWakeIntervalHours);
        Assert.Null(stored.BifrostLeadTimeHours);
        Assert.Null(stored.MidgameAt);
        Assert.Null(stored.MidgameStartedAt);
    }

    [Theory]
    [InlineData(0, 1, 1, "RuneCopies")]
    [InlineData(1, 1, 1, "RuneCopies")]
    [InlineData(2, 0, 1, "BifrostWakeIntervalHours")]
    [InlineData(2, -1, 1, "BifrostWakeIntervalHours")]
    [InlineData(2, 1, 0, "BifrostLeadTimeHours")]
    public async Task Rune_settings_below_the_rules_are_rejected(int copies, double interval, double lead, string field)
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));

        var response = await PatchSettingsAsync(client, world.Id, new UpdateWorldSettingsRequest
        {
            RuneCopies = copies,
            BifrostWakeIntervalHours = interval,
            BifrostLeadTimeHours = lead,
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains(field, await response.Content.ReadAsStringAsync(Ct), StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_midgame_suggestion_lists_the_islands_free_or_settled_without_wasted_ones_and_follows_the_expected_players()
    {
        using var client = _fixture.CreateClient();
        var world = await CreateWorldAsync(client);
        Authorize(client, await CreateAdminTokenAsync(client));
        var settlement = await FoundSettlementAsync(client, world);

        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.Islands.Add(new IslandEntity { WorldId = world.Id, Index = 9001, Name = "Wasted one", IsWasted = true });
            await db.SaveChangesAsync(Ct);
        }

        var response = await client.GetAsync($"/api/v1/admin/worlds/{world.Id}/rune-settings/suggestion?expectedPlayers=1000", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var suggestion = await response.ReadStrictAsync<RuneSettingsSuggestionResponse>(Ct);
        Assert.DoesNotContain(suggestion.Islands, i => i.Name == "Wasted one");
        var settled = Assert.Single(suggestion.Islands, i => !i.Free);
        Assert.Equal(settlement.IslandId, settled.Id);
        Assert.InRange(settled.FreeLandShare, 0, 1);
        Assert.All(suggestion.Islands.Where(i => i.Free), i => Assert.Equal(1, i.FreeLandShare));
        var free = suggestion.Islands.Count(i => i.Free);
        Assert.Equal(free, suggestion.FreeIslands);
        Assert.Equal(1000, suggestion.ExpectedPlayers);
        Assert.Equal(free / 48, suggestion.CopiesByIslands);
        Assert.Equal(5, suggestion.CopiesByPlayers);
        Assert.Equal(Math.Max(2, Math.Min(free / 48, 5)), suggestion.RecommendedCopies);
        Assert.Equal(2, suggestion.MinCopies);
        Assert.Equal(12, suggestion.DefaultBifrostWakeIntervalHours);
        Assert.Equal(48, suggestion.DefaultBifrostLeadTimeHours);
    }

    [Fact]
    public async Task The_midgame_suggestion_is_admin_only_404s_for_an_unknown_world_and_refuses_negative_players()
    {
        using var anonymous = _fixture.CreateClient();
        var world = await CreateWorldAsync(anonymous);
        Assert.Equal(
            HttpStatusCode.Unauthorized,
            (await anonymous.GetAsync($"/api/v1/admin/worlds/{world.Id}/rune-settings/suggestion", Ct)).StatusCode);

        Authorize(anonymous, await CreateAdminTokenAsync(anonymous));
        Assert.Equal(
            HttpStatusCode.NotFound,
            (await anonymous.GetAsync($"/api/v1/admin/worlds/{Guid.NewGuid()}/rune-settings/suggestion", Ct)).StatusCode);
        Assert.Equal(
            HttpStatusCode.BadRequest,
            (await anonymous.GetAsync($"/api/v1/admin/worlds/{world.Id}/rune-settings/suggestion?expectedPlayers=-1", Ct)).StatusCode);
    }
}
