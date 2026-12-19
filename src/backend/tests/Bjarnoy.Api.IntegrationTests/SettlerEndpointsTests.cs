using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Settlement expansion end to end (issue #55): train settlers, accrue
/// renown, dispatch a founding convoy, and resolve it on arrival — mirroring
/// <see cref="SettlementEndpointsTests"/>/<see cref="AdminSettlementEndpointsTests"/>'s
/// harness shape (a real HTTP stack, a real EF model, the clock advanced by
/// hand).
/// </summary>
public sealed class SettlerEndpointsTests : IAsyncLifetime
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

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    private static readonly (int Dq, int Dr)[] AxialNeighbourOffsets =
    [
        (1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1),
    ];

    /// <summary>
    /// Axial hex distance — mirrors <c>HexCoord.DistanceTo</c> without pulling in the domain type here.
    private static int HexDistance(int q1, int r1, int q2, int r2)
    {
        var dq = q2 - q1;
        var dr = r2 - r1;
        return (Math.Abs(dq) + Math.Abs(dq + dr) + Math.Abs(dr)) / 2;
    }

    /// <summary>
    /// A land hex reachable overland from <paramref name="settlement"/>'s own hex (a real BFS over the world's actual generated
    /// terrain, not a guessed coordinate), at least a level-5 claim radius plus <c>MinimumSpacing</c> away: a convenient founding
    /// target well outside the home claim (settlers need no spacing, so the distance only keeps the tests clear of it).
    /// The *closest* qualifying hex, to keep the convoy's food/travel-time budget small.
    /// </summary>
    private async Task<TileCoordinate> FindOverlandFoundingTargetAsync(
        HttpClient client, Guid worldId, SettlementResponse settlement, params string[] grounds)
    {
        // Only grass and sand take a settlement (Founding.GroundAllows) unless a test asks for other ground to be refused.
        grounds = grounds.Length > 0 ? grounds : ["grass", "sand"];
        const int Window = 40;
        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{worldId}/tiles?qMin={settlement.Q - Window}&qMax={settlement.Q + Window}" +
            $"&rMin={settlement.R - Window}&rMax={settlement.R + Window}",
            ApiFixture.StrictJson, Ct);
        var terrainAt = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);

        var start = (settlement.Q, settlement.R);
        var visited = new HashSet<(int Q, int R)> { start };
        var queue = new Queue<(int Q, int R)>();
        queue.Enqueue(start);

        var minFoundingDistance = Settlement.ClaimRadiusForLonghouseLevel(5) + SettlementService.MinimumSpacing;

        (int Q, int R)? best = null;
        while (queue.Count > 0)
        {
            var (q, r) = queue.Dequeue();
            var distance = HexDistance(settlement.Q, settlement.R, q, r);
            if (distance >= minFoundingDistance
                && grounds.Contains(terrainAt[(q, r)])
                && (best is null || distance < HexDistance(settlement.Q, settlement.R, best.Value.Q, best.Value.R)))
            {
                best = (q, r);
            }

            foreach (var o in AxialNeighbourOffsets)
            {
                var next = (Q: q + o.Dq, R: r + o.Dr);
                if (visited.Contains(next))
                {
                    continue;
                }

                if (!terrainAt.TryGetValue(next, out var terrain) || terrain == "sea")
                {
                    continue;
                }

                visited.Add(next);
                queue.Enqueue(next);
            }
        }

        Assert.True(best is not null, "No land hex reachable overland lies far enough from home within the sampled window.");
        return new TileCoordinate(best!.Value.Q, best.Value.R);
    }

    private static void Authorize(HttpClient client, string accessToken) =>
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);

    /// <summary>
    /// Access tokens are minted and validated against this app's own
    /// injected <c>TimeProvider</c> (see <c>Program.cs</c>'s remarks on
    /// <see cref="JwtBearerOptions"/>), which is exactly what
    /// <see cref="_factory"/>'s <c>Time.Advance</c> moves — a 15-minute
    /// access token does not survive this test's multi-hour/day fast-
    /// forwards to let renown accrue or a founding convoy arrive. Refresh
    /// tokens live 30 days, comfortably longer than any skip here, so this
    /// exchanges the stale access token for a fresh one and re-authorizes
    /// <paramref name="client"/> in place. Returns the refreshed tokens
    /// (refresh tokens rotate on every use — see
    /// <c>AuthEndpointsTests.A_rotated_out_refresh_token_cannot_be_reused</c>
    /// — so a caller doing more than one time-skip must thread this call's
    /// result into the next one rather than reusing the original token).
    /// </summary>
    private async Task<AuthResponse> RefreshAsync(HttpClient client, string refreshToken)
    {
        var refreshed = await (await client.PostJsonAsync(
            "/api/v1/auth/refresh", new RefreshRequest(refreshToken), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);
        Authorize(client, refreshed.AccessToken);
        return refreshed;
    }

    private async Task<string> CreateAdminTokenAsync(HttpClient client)
    {
        var userName = Unique("admin");
        var registered = await (await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse-battery"), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var user = await db.Users.SingleAsync(u => u.Id == registered.User.Id, Ct);
            user.Role = UserRole.Admin;
            await db.SaveChangesAsync(Ct);
        }

        var loggedIn = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "correct-horse-battery"), Ct);
        return (await loggedIn.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;
    }

    /// <summary>
    /// Founds a first settlement anonymously, then registers a real account
    /// claiming it (see <c>AuthEndpointsTests.Registering_with_an_existing_local_owner_id_claims_its_unowned_settlements</c>),
    /// and — via a throwaway admin token — levels its Longhouse to 5 (settler
    /// settlers require it) and grants a large resource stock so training is
    /// never blocked on cost.
    /// </summary>
    private async Task<(Guid WorldId, SettlementResponse Settlement, AuthResponse Player, FullIslandResponse Island)>
        SetUpPlayerReadyToExpandAsync(HttpClient client)
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        // Largest island available, not just the first with enough start
        // positions: the golden-path test needs enough landmass for an
        // overland-foundable hex to exist at all (see
        // FindOverlandFoundingTargetAsync's remarks on the real minimum
        // distance), which a small island may not have.
        var island = islands!.Where(i => i.StartPositions.Count > 3).OrderByDescending(i => i.TileCount).First();

        var plot = island.StartPositions[0];

        var ownerId = Unique("local-owner-");
        var settlement = await (await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", ownerId),
            Ct)).ReadStrictAsync<SettlementResponse>(Ct);

        var player = await (await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("ulf-"), "correct-horse-battery", ownerId), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);

        var adminToken = await CreateAdminTokenAsync(client);
        Authorize(client, adminToken);

        var levelResponse = await client.PutJsonAsync(
            $"/api/v1/admin/settlements/{settlement.Id}/buildings/{plot.Q}/{plot.R}/level",
            // Longhouse 10: the Cart Workshop, and with it the Settler, opens at 10 (UnitCatalogue).
            new SetBuildingLevelRequest(10), Ct);
        Assert.Equal(HttpStatusCode.OK, levelResponse.StatusCode);

        var grantResponse = await client.PostJsonAsync(
            $"/api/v1/admin/settlements/{settlement.Id}/resources",
            new GrantResourcesRequest(Wood: 1_000_000, Stone: 1_000_000, Food: 1_000_000, Iron: 1_000_000), Ct);
        Assert.Equal(HttpStatusCode.OK, grantResponse.StatusCode);

        // Settler trains at a Cart Workshop (see
        // UnitCatalogue.RequiredBuildingType) at level 10 (the Camp Builder's level) — grant one before
        // TrainFiveSettlersAsync below.
        var layout = await client.GetFromJsonAsync<AdminSettlementLayoutResponse>(
            $"/api/v1/admin/settlements/{settlement.Id}/layout", ApiFixture.StrictJson, Ct);
        var grassHex = layout!.Hexes.First(h => !h.IsCentre && h.Building is null && h.Terrain == "grass");
        await client.PutJsonAsync(
            $"/api/v1/admin/settlements/{settlement.Id}/buildings/{grassHex.Q}/{grassHex.R}",
            new PlaceBuildingRequest("cartworkshop", 10), Ct);

        Authorize(client, player.AccessToken);

        return (world.Id, settlement, player, island);
    }

    /// <summary>
    /// Trains exactly 5 settlers and fast-forwards the clock until the
    /// batch completes. Returns the refreshed tokens (see
    /// <see cref="RefreshAsync"/>) so a caller doing a further time-skip
    /// afterwards refreshes from the current refresh token, not a rotated-out
    /// one.
    /// </summary>
    private async Task<AuthResponse> TrainFiveSettlersAsync(HttpClient client, Guid settlementId, string refreshToken)
    {
        var current = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlementId}", ApiFixture.StrictJson, Ct);
        var workshop = current!.Buildings.First(b => b.Type == "cartworkshop");
        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlementId}/units", new TrainUnitsRequest("settler", 5, workshop.Q, workshop.R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);

        // 5 settlers x 24 minutes each, per UnitCatalogue — well past the
        // 15-minute access token lifetime, so refresh before the next call.
        _factory.Time.Advance(TimeSpan.FromMinutes(121));
        var refreshed = await RefreshAsync(client, refreshToken);

        var settled = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlementId}", ApiFixture.StrictJson, Ct);
        Assert.Contains(settled!.Garrison, g => g.Unit == "settler" && g.Count == 5);

        return refreshed;
    }

    /// <summary>Trains exactly 2 camp builders and fast-forwards until the batch completes (see <see cref="TrainFiveSettlersAsync"/>).</summary>
    private async Task<AuthResponse> TrainCampBuildersAsync(HttpClient client, Guid settlementId, string refreshToken)
    {
        var current = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlementId}", ApiFixture.StrictJson, Ct);
        var workshop = current!.Buildings.First(b => b.Type == "cartworkshop");
        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlementId}/units", new TrainUnitsRequest("campbuilder", BeachCamp.RequiredBuilders, workshop.Q, workshop.R), Ct);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);

        // 2 camp builders x 12 minutes — past the 15-minute access token lifetime together with the wait.
        _factory.Time.Advance(TimeSpan.FromMinutes(25));
        var refreshed = await RefreshAsync(client, refreshToken);

        var settled = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlementId}", ApiFixture.StrictJson, Ct);
        Assert.Contains(settled!.Garrison, g => g.Unit == "campbuilder" && g.Count == BeachCamp.RequiredBuilders);
        return refreshed;
    }

    /// <summary>
    /// Whether a land army can march from <paramref name="from"/> to a hex, by the server's own pathfinder over the world's terrain and
    /// rivers (mountains and wide rivers block it), in at most <paramref name="maxSteps"/> steps (the provisions a test party carries
    /// cover a short march, not a long detour round a range), so a test never picks a target the generated map makes unreachable.
    /// </summary>
    private async Task<Func<HexCoord, bool>> WalkabilityAsync(Guid worldId, HexCoord from, int maxSteps = 25)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var world = await db.Worlds.SingleAsync(w => w.Id == worldId, Ct);
        var sampler = await WorldTerrain.SamplerAsync(db.AsWorld(), world, Ct);
        var rivers = await WorldRivers.IndexAsync(db.AsWorld(), worldId, Ct);
        return to => HexPathfinder.FindPath(from, to, sampler.TerrainAt, true, rivers.IsRiver, rivers.IsWide) is { } path && path.Count <= maxSteps;
    }

    /// <summary>
    /// The closest sand hex on a shore (a sea neighbour), at least <paramref name="minDistance"/> hexes from <paramref name="settlement"/>,
    /// that a land army can walk to from it (a BFS over the world's generated terrain, then the server's own pathfinder, since mountains
    /// and wide rivers block a march) and nothing stands on yet.
    /// </summary>
    private async Task<TileCoordinate> FindSandShoreTargetAsync(
        HttpClient client, Guid worldId, SettlementResponse settlement, int minDistance = 0)
    {
        const int Window = 40;
        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{worldId}/tiles?qMin={settlement.Q - Window}&qMax={settlement.Q + Window}" +
            $"&rMin={settlement.R - Window}&rMax={settlement.R + Window}",
            ApiFixture.StrictJson, Ct);
        var terrainAt = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);
        var occupied = settlement.Buildings.Select(b => (b.Q, b.R)).ToHashSet();

        var canWalk = await WalkabilityAsync(worldId, new HexCoord(settlement.Q, settlement.R));
        var start = (settlement.Q, settlement.R);
        var visited = new HashSet<(int Q, int R)> { start };
        var queue = new Queue<(int Q, int R)>();
        queue.Enqueue(start);
        while (queue.Count > 0)
        {
            var (q, r) = queue.Dequeue();
            if (terrainAt[(q, r)] == "sand" && !occupied.Contains((q, r))
                && HexDistance(settlement.Q, settlement.R, q, r) >= minDistance
                && AxialNeighbourOffsets.Any(o => terrainAt.TryGetValue((q + o.Dq, r + o.Dr), out var t) && t == "sea")
                && canWalk(new HexCoord(q, r)))
            {
                return new TileCoordinate(q, r);
            }

            foreach (var o in AxialNeighbourOffsets)
            {
                var next = (Q: q + o.Dq, R: r + o.Dr);
                if (visited.Contains(next) || !terrainAt.TryGetValue(next, out var terrain) || terrain is "sea" or "lake")
                {
                    continue;
                }

                visited.Add(next);
                queue.Enqueue(next);
            }
        }

        Assert.Fail("No sand shore hex is reachable overland within the sampled window.");
        return default!;
    }

    /// <summary>
    /// Trains the camp builders and dispatches them, carrying their own camp materials (and food for
    /// the trip and the build wait), at the closest free sand shore at least <paramref name="siteMinDistance"/> hexes away (far enough,
    /// and the camp stands alone instead of joining the home realm).
    /// </summary>
    private async Task<(Guid WorldId, SettlementResponse Settlement, AuthResponse Player, TileCoordinate Site, ArmyResponse Army, AuthResponse Tokens,
        SettlementResponse Before, SettlementResponse After)>
        DispatchCampBuildersAsync(HttpClient client, int siteMinDistance = 0)
    {
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        var tokens = await TrainCampBuildersAsync(client, settlement.Id, player.RefreshToken);
        var site = await FindSandShoreTargetAsync(client, worldId, settlement, siteMinDistance);
        var before = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);

        var dispatch = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest(
                [new(settlement.Spot(), [new UnitCountRequest("campbuilder", BeachCamp.RequiredBuilders)])],
                null, new HexPointRequest(site.Q, site.R), 80, "setupcamp"),
            Ct);
        Assert.True(dispatch.IsSuccessStatusCode, $"dispatch was refused: {await dispatch.Content.ReadAsStringAsync(Ct)}");
        var army = await dispatch.ReadStrictAsync<ArmyResponse>(Ct);
        var after = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        return (worldId, settlement, player, site, army, tokens, before!, after!);
    }

    [Fact]
    public async Task The_unit_catalogue_includes_the_settler()
    {
        using var client = Client();

        var catalogue = await client.GetFromJsonAsync<List<UnitDefinitionResponse>>(
            "/api/v1/units", ApiFixture.StrictJson, Ct);

        Assert.Contains(catalogue!, u => u.Type == "settler" && u.Class == "civilian");
    }

    [Fact]
    public async Task A_freshly_registered_players_renown_starts_at_zero_and_does_not_yet_allow_a_second_settlement()
    {
        using var client = Client();
        var (worldId, _, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);

        var renown = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        Assert.Equal(1, renown!.SettlementCount);
        Assert.Equal(80_000, renown.RequiredForNextSettlement);
        Assert.False(renown.CanFoundAnother);
    }

    [Fact]
    public async Task A_beach_camp_does_not_count_towards_the_renown_settlement_limit()
    {
        using var client = Client();
        var (worldId, _, player, _) = await SetUpPlayerReadyToExpandAsync(client);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var home = await db.Settlements.AsNoTracking().SingleAsync(s => s.WorldId == worldId, Ct);
            var camp = new SettlementEntity
            {
                WorldId = worldId,
                IslandId = home.IslandId,
                UserId = home.UserId,
                Name = "Strandlager",
                OwnerName = home.OwnerName,
                OwnerId = home.OwnerId,
                CentreQ = home.CentreQ + 40,
                CentreR = home.CentreR,
                FoundedAt = home.FoundedAt,
            };
            camp.Buildings.Add(new PlacedBuildingEntity { Q = camp.CentreQ, R = camp.CentreR, Type = BuildingType.BeachCamp, Level = 1 });
            db.Settlements.Add(camp);
            await db.SaveChangesAsync(Ct);
        }

        Authorize(client, player.AccessToken);
        var renown = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        Assert.Equal(1, renown!.SettlementCount);
        Assert.Equal(RenownThresholds.RequiredFor(2), renown.RequiredForNextSettlement);

        // The settlement list says which row is the camp: the flag, not the missing Longhouse level, tells.
        var mine = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements/mine", ApiFixture.StrictJson, Ct);
        Assert.Equal(2, mine!.Count);
        Assert.True(mine.Single(r => r.Name == "Strandlager").IsBeachCamp);
        Assert.False(mine.Single(r => r.Name != "Strandlager").IsBeachCamp);
    }

    [Fact]
    public async Task Renown_is_kept_per_world_and_reading_it_creates_only_that_worlds_row()
    {
        using var client = Client();
        var (worldId, _, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        var otherWorld = await _factory.CreateWorldAsync(Unique("w"), 22, 60, cancellationToken: Ct);

        await GrantRenownAsync(worldId, player.User.Id, 1234);
        Assert.Null(await RenownRows.FindAsync(_factory.Services, otherWorld.Id, player.User.Id, Ct));

        var here = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        var there = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{otherWorld.Id}/renown", ApiFixture.StrictJson, Ct);

        Assert.True(here!.Total >= 1234);
        Assert.Equal(0, there!.Total);

        // The first read in the other world created its own row; the first world's total stays put.
        var thereRow = await RenownRows.FindAsync(_factory.Services, otherWorld.Id, player.User.Id, Ct);
        Assert.NotNull(thereRow);
        Assert.Equal(0, thereRow.Total);
        var hereRow = await RenownRows.FindAsync(_factory.Services, worldId, player.User.Id, Ct);
        Assert.True(hereRow!.Total >= 1234);
    }

    [Fact]
    public async Task Renown_accrues_over_time_from_building_levels_but_buildings_alone_do_not_reach_the_second_settlement_soon()
    {
        using var client = Client();
        var (worldId, _, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);

        // Longhouse level 10 + a Cart Workshop => 11 renown/hour; 100 hours is
        // about a thousand renown, nowhere near the 80 000 the 2nd settlement needs.
        _factory.Time.Advance(TimeSpan.FromHours(100));
        await RefreshAsync(client, player.RefreshToken);

        var renown = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        Assert.True(renown!.Total >= 500);
        Assert.True(renown.Total < 80_000);
        Assert.False(renown.CanFoundAnother);
    }

    [Theory]
    [InlineData(true, 5.0)]
    [InlineData(false, 1.0)]
    public async Task Renown_hourly_rate_follows_the_world_speed_only_when_the_world_flag_is_on(bool followsSpeed, double expectedFactor)
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);

        var current = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        var levels = current!.Buildings.Sum(b => b.Level);

        Authorize(client, adminToken);
        var patched = await client.PatchJsonAsync(
            $"/api/v1/admin/worlds/{worldId}/settings",
            new UpdateWorldSettingsRequest { SpeedFactor = 5.0, RenownFollowsSpeed = followsSpeed },
            Ct);
        Assert.Equal(HttpStatusCode.OK, patched.StatusCode);
        Assert.Equal(followsSpeed, (await patched.ReadStrictAsync<AdminWorldResponse>(Ct)).RenownFollowsSpeed);

        Authorize(client, player.AccessToken);
        var renown = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        Assert.Equal(levels * RenownAccount.PointsPerLevelPerHour * expectedFactor, renown!.PerHour);
    }

    [Fact]
    public async Task A_new_world_does_not_let_renown_follow_the_world_speed()
    {
        using var client = Client();
        var (worldId, _, _, _) = await SetUpPlayerReadyToExpandAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);

        Authorize(client, adminToken);
        var worlds = await client.GetFromJsonAsync<List<AdminWorldResponse>>(
            "/api/v1/admin/worlds", ApiFixture.StrictJson, Ct);

        Assert.False(worlds!.Single(w => w.Id == worldId).RenownFollowsSpeed);
    }

    [Fact]
    public async Task Renown_reports_its_hourly_rate_and_the_renown_a_running_feast_still_owes()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);
        await PlaceTownSquareAsync(client, settlement.Id, adminToken, player.AccessToken);

        var before = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        var current = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);

        // One renown per standing building level per hour.
        Assert.Equal(current!.Buildings.Sum(b => b.Level) * RenownAccount.PointsPerLevelPerHour, before!.PerHour);
        Assert.True(before.PerHour > 0);
        Assert.Equal(0, before.PendingFeastRenown);

        var started = await client.PostAsync($"/api/v1/settlements/{settlement.Id}/feast", null, Ct);
        Assert.Equal(HttpStatusCode.Accepted, started.StatusCode);

        var during = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        Assert.Equal(Feasts.RenownFor(3), during!.PendingFeastRenown, 3);

        _factory.Time.Advance(TimeSpan.FromHours(13));
        var auth = await RefreshAsync(client, player.RefreshToken);
        var after = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        Assert.Equal(0, after!.PendingFeastRenown);
        Assert.True(after.Total >= Feasts.RenownFor(3));
        Assert.NotNull(auth);
    }

    private Task GrantRenownAsync(Guid worldId, Guid userId, double total) =>
        RenownRows.SetAsync(_factory.Services, worldId, userId, total, _factory.Time.GetUtcNow(), Ct);

    /// <summary>Places a level-3 Town Square (an admin bypass of its prerequisites) and returns to the player's token.</summary>
    private async Task PlaceTownSquareAsync(HttpClient client, Guid settlementId, string adminToken, string playerToken)
    {
        Authorize(client, adminToken);
        var layout = await client.GetFromJsonAsync<AdminSettlementLayoutResponse>(
            $"/api/v1/admin/settlements/{settlementId}/layout", ApiFixture.StrictJson, Ct);
        var hex = layout!.Hexes.Last(h => !h.IsCentre && h.Building is null && h.Terrain == "grass");
        var placed = await client.PutJsonAsync(
            $"/api/v1/admin/settlements/{settlementId}/buildings/{hex.Q}/{hex.R}",
            new PlaceBuildingRequest("townsquare", 3), Ct);
        Assert.True(placed.IsSuccessStatusCode, await placed.Content.ReadAsStringAsync(Ct));
        Authorize(client, playerToken);
    }

    [Fact]
    public async Task A_feast_needs_a_town_square()
    {
        using var client = Client();
        var (_, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);

        var response = await client.PostAsync($"/api/v1/settlements/{settlement.Id}/feast", null, Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains("NoTownSquare", await response.Content.ReadAsStringAsync(Ct));
    }

    [Fact]
    public async Task A_feast_is_paid_up_front_shown_on_the_settlement_and_refused_while_one_is_running()
    {
        using var client = Client();
        var (_, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);
        await PlaceTownSquareAsync(client, settlement.Id, adminToken, player.AccessToken);

        var before = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        Assert.Null(before!.Feast);
        Assert.Equal(3, before.NextFeast!.TownSquareLevel);
        Assert.Equal(1250, before.NextFeast.Cost.Wood, 3);
        Assert.Equal(12 * 3600, before.NextFeast.DurationSeconds, 3);

        var started = await client.PostAsync($"/api/v1/settlements/{settlement.Id}/feast", null, Ct);
        Assert.Equal(HttpStatusCode.Accepted, started.StatusCode);

        var during = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        Assert.NotNull(during!.Feast);
        Assert.Equal(before.NextFeast.RenownGain, during.Feast!.RenownGain, 3);
        Assert.True(during.Resources.Stock.Wood <= before.Resources.Stock.Wood - 1250 + 1);

        var second = await client.PostAsync($"/api/v1/settlements/{settlement.Id}/feast", null, Ct);
        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Contains("AlreadyRunning", await second.Content.ReadAsStringAsync(Ct));
    }

    [Fact]
    public async Task A_finished_feast_credits_its_renown_exactly_once()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);
        await PlaceTownSquareAsync(client, settlement.Id, adminToken, player.AccessToken);

        var gain = Feasts.RenownFor(3);
        var started = await client.PostAsync($"/api/v1/settlements/{settlement.Id}/feast", null, Ct);
        Assert.Equal(HttpStatusCode.Accepted, started.StatusCode);

        // Half way through: nothing granted yet (only building renown accrued).
        _factory.Time.Advance(TimeSpan.FromHours(6));
        var auth = await RefreshAsync(client, player.RefreshToken);
        var midway = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        Assert.True(midway!.Total < gain);

        _factory.Time.Advance(TimeSpan.FromHours(7));
        await RefreshAsync(client, auth.RefreshToken);
        var settledRead = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        Assert.Null(settledRead!.Feast);

        var after = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        var again = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        // 13 hours of building renown is at most a few hundred; the feast adds its gain once.
        Assert.InRange(after!.Total - midway.Total, gain, gain + 500);
        Assert.Equal(after.Total, again!.Total);
    }

    [Fact]
    public async Task A_feast_that_ended_without_anyone_reading_the_settlement_still_credits_its_renown()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var adminToken = await CreateAdminTokenAsync(client);
        await PlaceTownSquareAsync(client, settlement.Id, adminToken, player.AccessToken);
        await client.PostAsync($"/api/v1/settlements/{settlement.Id}/feast", null, Ct);

        _factory.Time.Advance(TimeSpan.FromHours(13));
        await RefreshAsync(client, player.RefreshToken);

        // Only the renown endpoint is read: it must find the finished feast itself.
        var renown = await client.GetFromJsonAsync<RenownResponse>(
            $"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        Assert.True(renown!.Total >= Feasts.RenownFor(3));
    }

    [Fact]
    public async Task Dispatching_a_founding_convoy_without_enough_renown_is_refused()
    {
        using var client = Client();
        var (_, settlement, player, island) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);

        var target = island.StartPositions[3];
        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), [new UnitCountRequest("settler", 5)])], null,
                // 5 Settlers carry at most 5 * 40 = 200 food
                // (FoodCarryCapacity); this must be the rejection under
                // test — a renown/slot gate, not carry capacity.
                new HexPointRequest(target.Q, target.R), 100, "found"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Founding_convoy_golden_path_trains_dispatches_and_founds_a_second_settlement()
    {
        using var client = Client();
        var (worldId, settlement, player, island) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);

        var afterTraining = await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);

        // Clear the renown threshold for a 2nd settlement (feasts and buildings
        // are covered on their own above; 80 000 renown is weeks of play).
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        _factory.Time.Advance(TimeSpan.FromHours(100));
        var afterRenownWait = await RefreshAsync(client, afterTraining.RefreshToken);
        await client.GetFromJsonAsync<RenownResponse>($"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);

        // See FindOverlandFoundingTargetAsync's remarks: the target must
        // clear 16 hexes from the founding settlement, not just its own
        // claim radius — island.StartPositions alone can sit well inside
        // that (they're curated "good building spot" tiles, clustered
        // together), so this walks the island's actual land connectivity via
        // the real /tiles terrain to find a genuinely reachable, far-enough hex,
        // rather than guessing at a coordinate.
        var target = await FindOverlandFoundingTargetAsync(client, worldId, settlement);

        _factory.Events.Clear();
        var dispatch = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), [new UnitCountRequest("settler", 5)])], null,
                // 5 Settlers carry at most 5 * 40 = 200 food
                // (FoodCarryCapacity) — a higher request is rejected before
                // Found-specific validation is ever reached.
                new HexPointRequest(target.Q, target.R), 200, "found"),
            Ct);

        Assert.True(dispatch.IsSuccessStatusCode, $"dispatch was refused: {await dispatch.Content.ReadAsStringAsync(Ct)}");
        var army = await dispatch.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal("found", army.Mission);
        Assert.Contains(PushKind.Armies, _factory.Events.KindsFor(worldId, await OwnerIdOfAsync(settlement.Id)));

        // Fast-forward well past arrival, then read the army to resolve it —
        // same lazy-resolve-on-read contract as an Attack mission's battle.
        _factory.Time.Advance(TimeSpan.FromDays(2));
        await RefreshAsync(client, afterRenownWait.RefreshToken);
        var armyAfter = await client.GetAsync($"/api/v1/armies/{army.Id}", Ct);
        Assert.Equal(HttpStatusCode.NotFound, armyAfter.StatusCode); // consumed by founding
        Assert.Contains(PushKind.WorldSettlements, _factory.Events.IslandBroadcastsIn(worldId, island.Id));

        var mine = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements/mine", ApiFixture.StrictJson, Ct);

        Assert.Equal(2, mine!.Count);
        Assert.Contains(mine, s => s.Q == target.Q && s.R == target.R);
    }
    private async Task<string> OwnerIdOfAsync(Guid settlementId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Settlements.AsNoTracking().Where(s => s.Id == settlementId).Select(s => s.OwnerId).SingleAsync(Ct);
    }

    [Fact]
    public async Task Retargeting_a_founding_convoy_tells_the_owner()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        var tokens = await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        _factory.Time.Advance(TimeSpan.FromHours(100));
        await RefreshAsync(client, tokens.RefreshToken);
        await client.GetFromJsonAsync<RenownResponse>($"/api/v1/worlds/{worldId}/renown", ApiFixture.StrictJson, Ct);
        var target = await FindOverlandFoundingTargetAsync(client, worldId, settlement);
        var army = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), [new UnitCountRequest("settler", 5)])], null,
                new HexPointRequest(target.Q, target.R), 200, "found"), Ct)).ReadStrictAsync<ArmyResponse>(Ct);
        var ownerId = await OwnerIdOfAsync(settlement.Id);
        _factory.Events.Clear();

        // The same hex again: the convoy is re-planned from where it stands, which is a write either way.
        var response = await client.PostJsonAsync(
            $"/api/v1/armies/{army.Id}/retarget-founding", new RetargetFoundingRequest(new HexPointRequest(target.Q, target.R)), Ct);

        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync(Ct));
        Assert.Contains(PushKind.Armies, _factory.Events.KindsFor(worldId, ownerId));
    }

    [Fact]
    public async Task A_founding_dispatch_on_forest_is_refused_for_the_ground()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        var forest = await FindOverlandFoundingTargetAsync(client, worldId, settlement, "forest");

        var dispatch = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), [new UnitCountRequest("settler", 5)])], null,
                new HexPointRequest(forest.Q, forest.R), 200, "found"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, dispatch.StatusCode);
        Assert.Equal("TargetGroundNotFoundable", await dispatch.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_convoy_whose_target_turned_into_bog_on_the_way_does_not_found_and_stands_there()
    {
        using var client = Client();
        var (worldId, settlement, player, island) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        var afterTraining = await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        _factory.Time.Advance(TimeSpan.FromHours(100));
        var tokens = await RefreshAsync(client, afterTraining.RefreshToken);
        var target = await FindOverlandFoundingTargetAsync(client, worldId, settlement);

        var dispatch = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), [new UnitCountRequest("settler", 5)])], null,
                new HexPointRequest(target.Q, target.R), 200, "found"),
            Ct);
        Assert.True(dispatch.IsSuccessStatusCode, $"dispatch was refused: {await dispatch.Content.ReadAsStringAsync(Ct)}");
        var army = await dispatch.ReadStrictAsync<ArmyResponse>(Ct);

        // The ground under the target changes before the convoy arrives (the same re-check as for the placement).
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var stored = await db.Islands.SingleAsync(i => i.Id == island.Id, Ct);
            stored.BogTiles = [.. stored.BogTiles, new BogTileRecord(target.Q, target.R, (int)BogTileKind.Bog, [], null, [])];
            await db.SaveChangesAsync(Ct);
        }

        // The world's terrain overlay is cached per world; a write behind the app's back needs the cache dropped.
        WorldIslandCaches.Invalidate(worldId);

        _factory.Time.Advance(OutboundTime(army) + TimeSpan.FromMinutes(5));
        await RefreshAsync(client, tokens.RefreshToken);

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);
        Assert.Equal(1, await SettlementCountAsync(worldId));
    }

    [Fact]
    public async Task The_foreign_claim_discs_hold_another_realms_tower_discs_next_to_its_longhouse_disc_and_none_of_the_founders_own()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var land = await LandHexesAroundAsync(client, worldId, settlement, "grass");
        var foreignCentre = land.First(h => h.DistanceTo(new HexCoord(settlement.Q, settlement.R)) > 20);
        var foreignTower = land.First(h => h.DistanceTo(foreignCentre) is > 0 and <= 2);
        await AddForeignRealmAsync(settlement.Id, foreignCentre, longhouseLevel: 3, (foreignTower, 1));
        await using var scope = _factory.Services.CreateAsyncScope();

        var discs = await scope.ServiceProvider.GetRequiredService<SettlementService>().GetForeignClaimDiscsAsync(worldId, player.User.Id, string.Empty, new HexCoord(settlement.Q, settlement.R), Ct);

        Assert.Contains(discs, d => d.Centre == foreignCentre && d.Radius == Settlement.ClaimRadiusForLonghouseLevel(3));
        Assert.Contains(discs, d => d.Centre == foreignTower && d.Radius > 0);
        Assert.DoesNotContain(discs, d => d.Centre == new HexCoord(settlement.Q, settlement.R));

        // Anonymous players all share the Abandoned user: another anonymous player's realm is still foreign, the own one is not.
        var service = scope.ServiceProvider.GetRequiredService<SettlementService>();
        var otherAnonymous = await service.GetForeignClaimDiscsAsync(worldId, SystemUserIds.Abandoned, "another-owner", new HexCoord(settlement.Q, settlement.R), Ct);
        Assert.Contains(otherAnonymous, d => d.Centre == foreignCentre);
        var sameAnonymous = await service.GetForeignClaimDiscsAsync(worldId, SystemUserIds.Abandoned, "foreign-owner", new HexCoord(settlement.Q, settlement.R), Ct);
        Assert.DoesNotContain(sameAnonymous, d => d.Centre == foreignCentre);
    }

    [Fact]
    public async Task The_foreign_claim_discs_are_those_of_the_target_hexs_island_only()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        var land = await LandHexesAroundAsync(client, worldId, settlement, "grass");
        var foreignCentre = land.First(h => h.DistanceTo(new HexCoord(settlement.Q, settlement.R)) > 20);
        var otherIsland = await WithDbAsync(db => db.Islands.AsNoTracking().Where(i => i.WorldId == worldId && i.Id != settlement.IslandId).Select(i => i.Id).FirstAsync(Ct));
        await AddForeignRealmOnIslandAsync(settlement.Id, otherIsland, foreignCentre, longhouseLevel: 3);
        await using var scope = _factory.Services.CreateAsyncScope();

        var discs = await scope.ServiceProvider.GetRequiredService<SettlementService>()
            .GetForeignClaimDiscsAsync(worldId, player.User.Id, string.Empty, new HexCoord(settlement.Q, settlement.R), Ct);

        Assert.DoesNotContain(discs, d => d.Centre == foreignCentre);
    }

    /// <summary>
    /// Adds another player's realm next to the world of <paramref name="homeSettlementId"/>: a settlement owned by the shared
    /// <see cref="SystemUserIds.Abandoned"/> user (anything but the founding player counts as foreign) with a Longhouse of
    /// <paramref name="longhouseLevel"/> at <paramref name="centre"/> and a tower per <paramref name="towers"/> entry.
    /// </summary>
    private async Task AddForeignRealmAsync(
        Guid homeSettlementId, HexCoord centre, int longhouseLevel, params (HexCoord Hex, int Level)[] towers) =>
        await AddForeignRealmOnIslandAsync(homeSettlementId, null, centre, longhouseLevel, towers);

    private async Task AddForeignRealmOnIslandAsync(
        Guid homeSettlementId, Guid? islandId, HexCoord centre, int longhouseLevel, params (HexCoord Hex, int Level)[] towers)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var homeRow = await db.Settlements.AsNoTracking().SingleAsync(x => x.Id == homeSettlementId, Ct);
        var foreign = new SettlementEntity
        {
            WorldId = homeRow.WorldId,
            IslandId = islandId ?? homeRow.IslandId,
            UserId = SystemUserIds.Abandoned,
            Name = "Fremde",
            OwnerName = "Fremde",
            OwnerId = "foreign-owner",
            CentreQ = centre.Q,
            CentreR = centre.R,
            FoundedAt = homeRow.FoundedAt,
        };
        foreign.Buildings.Add(new PlacedBuildingEntity { Q = centre.Q, R = centre.R, Type = BuildingType.Longhouse, Level = longhouseLevel });
        foreach (var (hex, level) in towers)
        {
            foreign.Buildings.Add(new PlacedBuildingEntity { Q = hex.Q, R = hex.R, Type = BuildingType.Tower, Level = level });
        }

        db.Settlements.Add(foreign);
        await db.SaveChangesAsync(Ct);

        // A real foreign realm arrives through a founding, which gives the world's claims a new version; readers keep the
        // resolved claims of the version they know.
        await WorldClaimsStore.InvalidateAsync(scope.ServiceProvider.GetRequiredService<WorldDbContext>(), [homeRow.WorldId], Ct);
    }

    /// <summary>What the founding tests dispatch: five settlers from the home settlement to <paramref name="target"/>.</summary>
    private static Task<HttpResponseMessage> DispatchFoundingAsync(HttpClient client, SettlementResponse home, HexCoord target) =>
        client.PostJsonAsync(
            $"/api/v1/settlements/{home.Id}/armies",
            new DispatchArmyRequest([new(home.Spot(), [new UnitCountRequest("settler", 5)])], null,
                new HexPointRequest(target.Q, target.R), 200, "found"),
            Ct);

    /// <summary>The coordinates of every building and settlement centre in the world, as the founding rule sees "not free".</summary>
    private async Task<HashSet<HexCoord>> OccupiedHexesAsync(Guid worldId) =>
        await WithDbAsync(async db =>
        {
            var buildings = await db.PlacedBuildings.AsNoTracking().Where(b => b.Island!.WorldId == worldId)
                .Select(b => new HexCoord(b.Q, b.R)).ToListAsync(Ct);
            var centres = await db.Settlements.AsNoTracking().Where(x => x.WorldId == worldId)
                .Select(x => new HexCoord(x.CentreQ, x.CentreR)).ToListAsync(Ct);
            return buildings.Concat(centres).ToHashSet();
        });

    /// <summary>Every land hex of the sampled window around <paramref name="settlement"/> whose terrain is one of <paramref name="grounds"/>.</summary>
    private async Task<List<HexCoord>> LandHexesAroundAsync(HttpClient client, Guid worldId, SettlementResponse settlement, params string[] grounds)
    {
        const int Window = 40;
        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{worldId}/tiles?qMin={settlement.Q - Window}&qMax={settlement.Q + Window}" +
            $"&rMin={settlement.R - Window}&rMax={settlement.R + Window}",
            ApiFixture.StrictJson, Ct);
        return [.. chunk!.Tiles.Where(t => grounds.Contains(t.Terrain)).Select(t => new HexCoord(t.Q, t.R))];
    }

    [Fact]
    public async Task A_found_dispatch_on_the_centre_of_a_settlement_is_refused_and_accepted_once_that_settlement_has_ended()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        var spot = await FindOverlandFoundingTargetAsync(client, worldId, settlement);
        var centre = new HexCoord(spot.Q, spot.R);

        // A settlement with its Longhouse on the hex: not free.
        await AddForeignRealmAsync(settlement.Id, centre, longhouseLevel: 1);
        var refused = await DispatchFoundingAsync(client, settlement, centre);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("TargetHexNotFoundable", await refused.RejectionAsync(Ct));

        // Its Longhouse is destroyed: the settlement and its centre building are gone and the hex is an ordinary free hex again.
        await WithDbAsync(async db =>
        {
            var ended = await db.Settlements.SingleAsync(x => x.WorldId == worldId && x.CentreQ == centre.Q && x.CentreR == centre.R, Ct);
            db.Settlements.Remove(ended);
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        // A real end goes through the army service, which gives the world's claims a new version in its save.
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            await WorldClaimsStore.InvalidateAsync(scope.ServiceProvider.GetRequiredService<WorldDbContext>(), [worldId], Ct);
        }

        Assert.DoesNotContain(centre, await OccupiedHexesAsync(worldId));

        var accepted = await DispatchFoundingAsync(client, settlement, centre);
        Assert.True(accepted.IsSuccessStatusCode, $"dispatch onto the free former centre was refused: {await accepted.Content.ReadAsStringAsync(Ct)}");
    }

    /// <summary>
    /// A foreign realm (Longhouse level 3) whose centre is a free land hex a founding convoy can reach, plus a free land hex inside
    /// its claim and one right outside it: the setup the "foreign claim" tests share.
    /// </summary>
    private async Task<(HexCoord Centre, HexCoord Inside, HexCoord JustOutside)> AddForeignRealmNearAsync(
        HttpClient client, Guid worldId, SettlementResponse settlement)
    {
        var spot = await FindOverlandFoundingTargetAsync(client, worldId, settlement);
        var centre = new HexCoord(spot.Q, spot.R);
        var radius = Settlement.ClaimRadiusForLonghouseLevel(3);
        var land = await LandHexesAroundAsync(client, worldId, settlement, "grass", "sand");
        var inside = land.Where(h => h.DistanceTo(centre) == 1).OrderBy(h => h.Q).ThenBy(h => h.R).First();
        // A river hex is never foundable whatever the claims, so the hex just outside the border must not be one.
        var rivers = await WithWorldDbAsync(db => WorldRivers.IndexAsync(db, worldId, Ct));
        var outside = land.Where(h => h.DistanceTo(centre) == radius + 1 && h.DistanceTo(new HexCoord(settlement.Q, settlement.R)) > 8
                && !rivers.IsRiver(h))
            .OrderBy(h => h.DistanceTo(new HexCoord(settlement.Q, settlement.R))).ThenBy(h => h.Q).ThenBy(h => h.R).First();
        await AddForeignRealmAsync(settlement.Id, centre, longhouseLevel: 3);
        return (centre, inside, outside);
    }

    [Fact]
    public async Task A_found_dispatch_inside_a_foreign_claim_is_refused_but_right_next_to_its_border_it_founds()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        var (_, inside, justOutside) = await AddForeignRealmNearAsync(client, worldId, settlement);

        var refused = await DispatchFoundingAsync(client, settlement, inside);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("TargetHexNotFoundable", await refused.RejectionAsync(Ct));

        var accepted = await DispatchFoundingAsync(client, settlement, justOutside);
        Assert.True(accepted.IsSuccessStatusCode, $"dispatch next to the border was refused: {await accepted.Content.ReadAsStringAsync(Ct)}");
    }

    [Fact]
    public async Task A_found_dispatch_inside_a_foreign_towers_disc_is_refused_though_its_longhouse_disc_alone_clears_it()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        var spot = await FindOverlandFoundingTargetAsync(client, worldId, settlement);
        var centre = new HexCoord(spot.Q, spot.R);
        var land = await LandHexesAroundAsync(client, worldId, settlement, "grass", "sand");
        var longhouseRadius = Settlement.ClaimRadiusForLonghouseLevel(3);
        const int TowerLevel = 10;
        var towerRadius = Settlement.TowerClaimRadius(TowerLevel);
        var towerHex = land.Where(h => h.DistanceTo(centre) == longhouseRadius).OrderBy(h => h.Q).ThenBy(h => h.R).First();
        var target = land
            .Where(h => h.DistanceTo(centre) > longhouseRadius && h.DistanceTo(towerHex) <= towerRadius
                && h.DistanceTo(new HexCoord(settlement.Q, settlement.R)) > 8)
            .OrderBy(h => h.DistanceTo(new HexCoord(settlement.Q, settlement.R))).ThenBy(h => h.Q).ThenBy(h => h.R).First();
        await AddForeignRealmAsync(settlement.Id, centre, longhouseLevel: 3, (towerHex, TowerLevel));

        var dispatch = await DispatchFoundingAsync(client, settlement, target);

        Assert.Equal(HttpStatusCode.Conflict, dispatch.StatusCode);
        Assert.Equal("TargetHexNotFoundable", await dispatch.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_found_dispatch_on_a_free_hex_inside_the_founders_own_claim_is_accepted_but_not_on_a_building()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        var home = new HexCoord(settlement.Q, settlement.R);
        var occupied = await OccupiedHexesAsync(worldId);
        var ownClaim = (await LandHexesAroundAsync(client, worldId, settlement, "grass", "sand"))
            .Where(h => h.DistanceTo(home) <= Settlement.ClaimRadiusForLonghouseLevel(10)).OrderBy(h => h.DistanceTo(home)).ThenBy(h => h.Q).ThenBy(h => h.R)
            .ToList();
        var built = ownClaim.First(h => occupied.Contains(h));
        var free = ownClaim.First(h => !occupied.Contains(h));

        var onBuilding = await DispatchFoundingAsync(client, settlement, built);
        Assert.Equal(HttpStatusCode.Conflict, onBuilding.StatusCode);
        Assert.Equal("TargetHexNotFoundable", await onBuilding.RejectionAsync(Ct));

        var onFree = await DispatchFoundingAsync(client, settlement, free);
        Assert.True(onFree.IsSuccessStatusCode, $"dispatch on a free hex of the own claim was refused: {await onFree.Content.ReadAsStringAsync(Ct)}");
    }

    [Fact]
    public async Task A_convoy_whose_target_fell_into_a_foreign_claim_on_the_way_does_not_found_and_stands_there()
    {
        using var client = Client();
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        var afterTraining = await TrainFiveSettlersAsync(client, settlement.Id, player.RefreshToken);
        await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        _factory.Time.Advance(TimeSpan.FromHours(100));
        var tokens = await RefreshAsync(client, afterTraining.RefreshToken);
        var target = await FindOverlandFoundingTargetAsync(client, worldId, settlement);
        var targetHex = new HexCoord(target.Q, target.R);

        var dispatch = await DispatchFoundingAsync(client, settlement, targetHex);
        Assert.True(dispatch.IsSuccessStatusCode, $"dispatch was refused: {await dispatch.Content.ReadAsStringAsync(Ct)}");
        var army = await dispatch.ReadStrictAsync<ArmyResponse>(Ct);

        // Another realm's claim reaches the target before the convoy does: its Longhouse stands next to it.
        var land = await LandHexesAroundAsync(client, worldId, settlement, "grass", "sand");
        var neighbour = land.Where(h => h.DistanceTo(targetHex) == 1).OrderBy(h => h.Q).ThenBy(h => h.R).First();
        await AddForeignRealmAsync(settlement.Id, neighbour, longhouseLevel: 3);

        _factory.Time.Advance(OutboundTime(army) + TimeSpan.FromMinutes(5));
        await RefreshAsync(client, tokens.RefreshToken);

        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);
        Assert.Equal(1, await WithDbAsync(db => db.Settlements.CountAsync(x => x.WorldId == worldId && x.UserId == player.User.Id, Ct)));
    }

    [Fact]
    public async Task The_unit_catalogue_includes_the_camp_builder_at_its_flat_price()
    {
        using var client = Client();

        var catalogue = await client.GetFromJsonAsync<List<UnitDefinitionResponse>>(
            "/api/v1/units", ApiFixture.StrictJson, Ct);

        var builder = Assert.Single(catalogue!, u => u.Type == "campbuilder");
        Assert.Equal("civilian", builder.Class);
        Assert.Equal(80, builder.TrainingCost.Wood);
        Assert.Equal(40, builder.TrainingCost.Stone);
        Assert.Equal(40, builder.TrainingCost.Food);
        Assert.Equal(20, builder.TrainingCost.Iron);
    }

    [Fact]
    public async Task Dispatching_camp_builders_charges_the_camp_cost_from_the_launching_settlement()
    {
        using var client = Client();
        var (_, settlement, player, site, army, _, before, after) = await DispatchCampBuildersAsync(client);

        Assert.Equal("setupcamp", army.Mission);
        Assert.Equal(ResourceAmountsResponse.From(BeachCamp.Cost), army.Loot);
        // 200 wood and 100 brick left the stock (80 food went with the army as provisions).
        Assert.InRange(before.Resources.Stock.Wood - after.Resources.Stock.Wood, 199, 201);
        Assert.InRange(before.Resources.Stock.Stone - after.Resources.Stock.Stone, 99, 101);
        Assert.InRange(before.Resources.Stock.Food - after.Resources.Stock.Food, 79, 81);
        Assert.Equal(site.Q, army.Movement!.Path[^1].Q);
        Assert.Equal(site.R, army.Movement.Path[^1].R);

        // The cost sits in the army's loot (not in the stock): the whole 200 wood / 100 brick, and the builders left the garrison.
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var entity = await db.Armies.AsNoTracking().Include(a => a.Stacks).SingleAsync(a => a.Id == army.Id, Ct);
        Assert.Equal(BeachCamp.Cost, entity.ToDomain().Loot);
        var home = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        Assert.DoesNotContain(home!.Garrison, g => g.Unit == "campbuilder");
        Assert.NotNull(player);
    }

    [Fact]
    public async Task A_camp_dispatch_with_one_builder_is_refused()
    {
        using var client = Client();
        var (_, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await TrainCampBuildersAsync(client, settlement.Id, player.RefreshToken);
        var site = await FindSandShoreTargetAsync(client, settlement.WorldId, settlement);

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), [new UnitCountRequest("campbuilder", 1)])], null, new HexPointRequest(site.Q, site.R), 40, "setupcamp"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains("WrongCampBuilderCount", await response.Content.ReadAsStringAsync(Ct));
    }

    /// <summary>Game hours the camp army walks to its site, from the dispatch response.</summary>
    private static TimeSpan OutboundTime(ArmyResponse army) => army.Movement!.ArrivesAt - army.Movement.DepartedAt;

    /// <summary>Far enough from the home settlement that a camp there does not touch its realm (the biggest claim radius plus the touching ring).</summary>
    private static readonly int UnlinkedSiteDistance = Settlement.MaxClaimRadius + 3;

    private async Task<int> SettlementCountAsync(Guid worldId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().Settlements.CountAsync(s => s.WorldId == worldId, Ct);
    }

    private async Task<List<SettlementSummary>> MySettlementsAsync(HttpClient client, Guid worldId) =>
        (await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements/mine", ApiFixture.StrictJson, Ct))!;

    [Fact]
    public async Task Camp_builders_standing_on_their_site_for_the_build_time_set_up_a_camp_with_the_troops_and_the_leftover_food()
    {
        using var client = Client();
        var (worldId, home, _, site, army, tokens, _, _) = await DispatchCampBuildersAsync(client, siteMinDistance: UnlinkedSiteDistance);
        var outbound = OutboundTime(army);

        // Arrived, but the camp is not up yet: the army still stands on the site and no settlement exists.
        _factory.Time.Advance(outbound + TimeSpan.FromMinutes(5));
        tokens = await RefreshAsync(client, tokens.RefreshToken);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);
        Assert.Equal(1, await SettlementCountAsync(worldId));

        // Arrival plus the 10 minute build time: the camp is up and the army is consumed.
        _factory.Time.Advance(TimeSpan.FromMinutes(6));
        await RefreshAsync(client, tokens.RefreshToken);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);

        var mine = await MySettlementsAsync(client, worldId);
        Assert.Equal(2, mine.Count);
        var summary = Assert.Single(mine, s => s.Q == site.Q && s.R == site.R);
        Assert.Equal(0, summary.LonghouseLevel);

        var camp = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{summary.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal($"{home.OwnerName}'s Camp", camp!.Name);
        var centre = Assert.Single(camp.Buildings);
        Assert.Equal("beachcamp", centre.Type);
        Assert.Equal((site.Q, site.R), (centre.Q, centre.R));
        // The two builders are used up, so nobody garrisons the camp.
        Assert.Empty(camp.Garrison);

        // The camp's food is what the army had left when the camp was finished: what it set out with, minus what it ate on the
        // way out and while the camp was built. The one camp cost was spent on the camp, not deposited.
        var upkeep = army.TotalUpkeepPerHour;
        var expectedFood = army.Provisions - upkeep * (outbound + BeachCamp.BuildDuration).TotalHours;
        Assert.InRange(camp.Resources.Stock.Food, expectedFood - 1, expectedFood + 1);
        Assert.Equal(0, camp.Resources.Stock.Wood);
        Assert.Equal(0, camp.Resources.Stock.Stone);
    }

    [Fact]
    public async Task A_beach_camps_food_pile_is_capped_at_two_thousand()
    {
        using var client = Client();
        var (worldId, home, _, _, _, _, _, _) = await DispatchCampBuildersAsync(client);
        // Far from the home realm, so the camp keeps a stock of its own.
        var site = new HexCoord(home.Q + 40, home.R);

        await using var scope = _factory.Services.CreateAsyncScope();
        var settlements = scope.ServiceProvider.GetRequiredService<SettlementService>();
        var owner = await scope.ServiceProvider.GetRequiredService<GameDbContext>().Settlements.AsNoTracking().SingleAsync(s => s.Id == home.Id, Ct);

        var camp = await settlements.FoundCampFromConvoyAsync(
            worldId, site, owner.UserId, owner.OwnerName, owner.OwnerId, "Camp", [], food: 5_000, default, _factory.Time.GetUtcNow(), Ct);

        Assert.Equal(BuildingCatalogue.BeachCampStorage, camp.ToDomain().Resources.At(_factory.Time.GetUtcNow()).Food);
    }

    [Fact]
    public async Task A_camp_touching_the_players_realm_joins_it_like_any_settlement_and_shares_its_stock()
    {
        using var client = Client();
        var (worldId, home, _, site, army, tokens, _, _) = await DispatchCampBuildersAsync(client);
        // The closest free sand shore depends on the generated terrain and can lie well outside the home's own claim. Give the realm
        // towers (their discs are part of the claim) towards the site until the site touches it, so the test does not hinge on the map.
        // Two claims link when their centres are at most the radii plus one apart; the camp's own radius is 0.
        await using (var towerScope = _factory.Services.CreateAsyncScope())
        {
            var homeClaim = Settlement.ClaimRadiusForLonghouseLevel(10);
            await RealmTowers.AddTowardsAsync(
                towerScope.ServiceProvider.GetRequiredService<GameDbContext>(), home.Id, new HexCoord(home.Q, home.R), homeClaim,
                centreReach: homeClaim + 1, towerReach: Settlement.TowerClaimRadius(BuildingCatalogue.MaxLevelFor(BuildingType.Tower)) + 1,
                new HexCoord(site.Q, site.R), Ct);
        }

        _factory.Time.Advance(OutboundTime(army) + BeachCamp.BuildDuration + TimeSpan.FromMinutes(1));
        await RefreshAsync(client, tokens.RefreshToken);
        // Reading the army settles it (lazy resolve on read).
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);

        Assert.Equal(2, await SettlementCountAsync(worldId));
        await using var scope = _factory.Services.CreateAsyncScope();
        var campId = await scope.ServiceProvider.GetRequiredService<GameDbContext>().Settlements.AsNoTracking()
            .Where(s => s.WorldId == worldId && s.CentreQ == site.Q && s.CentreR == site.R).Select(s => s.Id).SingleAsync(Ct);
        var camp = await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{campId}", ApiFixture.StrictJson, Ct);

        Assert.Equal(home.Id, camp!.RealmId);
        Assert.Equal(2, camp.LinkedMemberIds.Count);
        // One entry in the realm switcher: the oldest member's.
        Assert.Single(await MySettlementsAsync(client, worldId));
    }

    /// <summary>The army is gone, no camp stands, the builders are home again and the camp's cost is back in the stock.</summary>
    private async Task AssertCampCancelledAndCostHomeAsync(
        HttpClient client, Guid worldId, SettlementResponse home, ArmyResponse army, SettlementResponse afterDispatch)
    {
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);
        Assert.Equal(1, await SettlementCountAsync(worldId));

        var back = await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{home.Id}", ApiFixture.StrictJson, Ct);
        Assert.Contains(back!.Garrison, g => g.Unit == "campbuilder" && g.Count == BeachCamp.RequiredBuilders);
        // Production only adds to the stock and the storage cap only clamps it, so "the 200 / 100 are back" holds either way.
        Assert.True(back.Resources.Stock.Wood >= afterDispatch.Resources.Stock.Wood + 199, "the 200 wood did not come home");
        Assert.True(back.Resources.Stock.Stone >= afterDispatch.Resources.Stock.Stone + 99, "the 100 brick did not come home");
    }

    [Fact]
    public async Task A_camp_site_taken_while_the_army_stands_there_means_no_camp_and_the_army_brings_the_cost_home()
    {
        using var client = Client();
        var (worldId, home, _, site, army, tokens, _, afterDispatch) = await DispatchCampBuildersAsync(client);

        // Someone builds on the hex before the camp is up.
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var owner = await db.Settlements.SingleAsync(s => s.Id == home.Id, Ct);
            owner.Buildings.Add(new PlacedBuildingEntity { Q = site.Q, R = site.R, Type = BuildingType.Farm, Level = 1 });
            await db.SaveChangesAsync(Ct);
        }

        _factory.Time.Advance(OutboundTime(army) + TimeSpan.FromMinutes(11));
        tokens = await RefreshAsync(client, tokens.RefreshToken);
        var standing = await client.GetAsync($"/api/v1/armies/{army.Id}", Ct);
        Assert.Equal(HttpStatusCode.OK, standing.StatusCode);
        Assert.Equal(1, await SettlementCountAsync(worldId));
        // The shore was not free at completion: the army was recalled as of then, so it is returning (never builds later).
        Assert.True((await standing.ReadStrictAsync<ArmyResponse>(Ct)).Movement!.IsReturning);

        // The site frees up again: still no camp, the army just comes home.
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.PlacedBuildings.RemoveRange(db.PlacedBuildings.Where(b => b.Q == site.Q && b.R == site.R));
            await db.SaveChangesAsync(Ct);
        }

        _factory.Time.Advance(TimeSpan.FromDays(10));
        await RefreshAsync(client, tokens.RefreshToken);

        await AssertCampCancelledAndCostHomeAsync(client, worldId, home, army, afterDispatch);
    }

    [Fact]
    public async Task Recalling_the_army_during_the_build_cancels_the_camp_and_the_cost_comes_home()
    {
        using var client = Client();
        var (worldId, home, _, _, army, tokens, _, afterDispatch) = await DispatchCampBuildersAsync(client);

        _factory.Time.Advance(OutboundTime(army) + TimeSpan.FromMinutes(4));
        tokens = await RefreshAsync(client, tokens.RefreshToken);
        var recalled = await client.PostAsync($"/api/v1/armies/{army.Id}/recall", null, Ct);
        Assert.True(recalled.IsSuccessStatusCode, await recalled.Content.ReadAsStringAsync(Ct));

        // Well past arrival plus the build time and the way home: the recalled army never builds.
        _factory.Time.Advance(TimeSpan.FromDays(10));
        await RefreshAsync(client, tokens.RefreshToken);

        await AssertCampCancelledAndCostHomeAsync(client, worldId, home, army, afterDispatch);
    }

    // ---- a field order that founds ----

    /// <summary>The first grass hex next to <paramref name="settlement"/> (a short walk for the army that is later sent on).</summary>
    private async Task<TileCoordinate> FindGrassNeighbourAsync(HttpClient client, Guid worldId, SettlementResponse settlement)
    {
        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{worldId}/tiles?qMin={settlement.Q - 2}&qMax={settlement.Q + 2}&rMin={settlement.R - 2}&rMax={settlement.R + 2}",
            ApiFixture.StrictJson, Ct);
        var terrainAt = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);
        var occupied = settlement.Buildings.Select(b => (b.Q, b.R)).ToHashSet();
        var neighbour = AxialNeighbourOffsets
            .Select(o => (Q: settlement.Q + o.Dq, R: settlement.R + o.Dr))
            .First(h => terrainAt.TryGetValue(h, out var t) && t == "grass" && !occupied.Contains(h));
        return new TileCoordinate(neighbour.Q, neighbour.R);
    }

    /// <summary>Puts <paramref name="count"/> units straight into the settlement's garrison (a test shortcut past training).</summary>
    private async Task GrantUnitsAsync(SettlementResponse settlement, UnitType type, int count)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        db.UnitStacks.Add(new UnitStackEntity { SettlementId = settlement.Id, SpotQ = settlement.Q, SpotR = settlement.R, UnitType = type, Count = count });
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>
    /// A player who may found a second settlement, with <paramref name="settlers"/> settlers and <paramref name="axemen"/> axemen sent on a
    /// move next to home and standing there. Returns the standing army and the refreshed tokens.
    /// </summary>
    private async Task<(Guid WorldId, SettlementResponse Settlement, AuthResponse Player, ArmyResponse Standing, TileCoordinate Foundable, AuthResponse Tokens)>
        StandingSettlersAsync(HttpClient client, int settlers, int axemen, bool enoughRenown = true)
    {
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await GrantUnitsAsync(settlement, UnitType.Settler, settlers);
        if (axemen > 0)
        {
            await GrantUnitsAsync(settlement, UnitType.Axeman, axemen);
        }

        if (enoughRenown)
        {
            await GrantRenownAsync(worldId, player.User.Id, RenownThresholds.RequiredFor(2));
        }

        var neighbour = await FindGrassNeighbourAsync(client, worldId, settlement);
        var foundable = await FindOverlandFoundingTargetAsync(client, worldId, settlement);

        var units = new List<UnitCountRequest> { new("settler", settlers) };
        if (axemen > 0)
        {
            units.Add(new UnitCountRequest("axeman", axemen));
        }

        var dispatch = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest([new(settlement.Spot(), units)], null, new HexPointRequest(neighbour.Q, neighbour.R), 200),
            Ct);
        Assert.True(dispatch.IsSuccessStatusCode, $"setup dispatch was refused: {await dispatch.Content.ReadAsStringAsync(Ct)}");
        var army = await dispatch.ReadStrictAsync<ArmyResponse>(Ct);

        _factory.Time.Advance(TimeSpan.FromHours(1));
        var tokens = await RefreshAsync(client, player.RefreshToken);
        var standing = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{army.Id}", ApiFixture.StrictJson, Ct);
        Assert.True(_factory.Time.GetUtcNow() >= standing!.Movement!.ArrivesAt, "the army should be standing at its destination");
        return (worldId, settlement, player, standing, foundable, tokens);
    }

    private static Task<HttpResponseMessage> FoundOrderAsync(
        HttpClient client, Guid armyId, TileCoordinate target, IReadOnlyList<UnitCountRequest>? units = null) =>
        client.PostJsonAsync(
            $"/api/v1/armies/{armyId}/orders",
            new FieldOrderRequest(null, new HexPointRequest(target.Q, target.R), "found", Units: units), Ct);

    [Fact]
    public async Task A_split_of_a_standing_army_with_six_settlers_founds_with_five_and_the_sixth_garrisons_the_new_settlement()
    {
        using var client = Client();
        var (worldId, home, _, standing, target, tokens) = await StandingSettlersAsync(client, settlers: 6, axemen: 3);

        var ordered = await FoundOrderAsync(client, standing.Id, target, [new UnitCountRequest("settler", 6), new UnitCountRequest("axeman", 1)]);

        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));
        var army = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal("found", army.Mission);
        Assert.NotEqual(standing.Id, army.Id);
        // The two axemen that stayed behind keep standing.
        var remainder = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{standing.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal(2, remainder!.Stacks.Single(u => u.Unit == "axeman").Count);

        _factory.Time.Advance(TimeSpan.FromDays(2));
        await RefreshAsync(client, tokens.RefreshToken);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);

        var mine = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements/mine", ApiFixture.StrictJson, Ct);
        var founded = Assert.Single(mine!, s => s.Q == target.Q && s.R == target.R);
        var settlement = await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{founded.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal(1, settlement!.Garrison.Single(g => g.Unit == "settler").Count);
        Assert.Equal(1, settlement.Garrison.Single(g => g.Unit == "axeman").Count);
        Assert.NotEqual(home.Id, founded.Id);
    }

    private async Task SetArmyLootAsync(Guid armyId, double iron)
    {
        await WithDbAsync(async db =>
        {
            var entity = await db.Armies.SingleAsync(a => a.Id == armyId, Ct);
            entity.LootIron = iron;
            return await db.SaveChangesAsync(Ct);
        });
    }

    private async Task<SettlementResponse> FoundedByFieldOrderAsync(
        HttpClient client, double lootIron)
    {
        var (worldId, _, _, standing, target, tokens) = await StandingSettlersAsync(client, settlers: 5, axemen: 3);
        await SetArmyLootAsync(standing.Id, lootIron);

        var ordered = await FoundOrderAsync(client, standing.Id, target);
        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));

        _factory.Time.Advance(TimeSpan.FromDays(2));
        await RefreshAsync(client, tokens.RefreshToken);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{standing.Id}", Ct)).StatusCode); // consumed by founding
        var mine = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements/mine", ApiFixture.StrictJson, Ct);
        var founded = Assert.Single(mine!, s => s.Q == target.Q && s.R == target.R);
        return (await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{founded.Id}", ApiFixture.StrictJson, Ct))!;
    }

    [Fact]
    public async Task The_loot_of_a_founding_army_is_added_to_the_new_settlements_founding_stock()
    {
        using var client = Client();

        var settlement = await FoundedByFieldOrderAsync(client, lootIron: 40);

        // The founding stock has no iron: whatever iron stands there came with the army.
        Assert.InRange(settlement.Resources.Stock.Iron, 40, settlement.Resources.Capacity.Iron);
    }

    [Fact]
    public async Task The_loot_of_a_founding_army_is_capped_at_the_new_settlements_storage()
    {
        using var client = Client();

        var settlement = await FoundedByFieldOrderAsync(client, lootIron: 1_000_000);

        Assert.Equal(settlement.Resources.Capacity.Iron, settlement.Resources.Stock.Iron, 3);
    }

    [Fact]
    public async Task A_whole_standing_army_of_five_settlers_founds_when_ordered_to()
    {
        using var client = Client();
        var (worldId, _, _, standing, target, tokens) = await StandingSettlersAsync(client, settlers: 5, axemen: 0);

        var ordered = await FoundOrderAsync(client, standing.Id, target);

        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));
        Assert.Equal(standing.Id, (await ordered.ReadStrictAsync<ArmyResponse>(Ct)).Id);

        _factory.Time.Advance(TimeSpan.FromDays(2));
        await RefreshAsync(client, tokens.RefreshToken);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{standing.Id}", Ct)).StatusCode);
        var mine = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements/mine", ApiFixture.StrictJson, Ct);
        Assert.Contains(mine!, s => s.Q == target.Q && s.R == target.R);
    }

    [Fact]
    public async Task A_found_order_on_the_hex_the_army_stands_on_founds_there_at_once()
    {
        using var client = Client();
        var (worldId, _, _, standing, _, _) = await StandingSettlersAsync(client, settlers: 5, axemen: 0);
        var here = standing.Movement!.Path[^1];

        var ordered = await FoundOrderAsync(client, standing.Id, new TileCoordinate(here.Q, here.R));

        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));
        var army = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal(standing.Id, army.Id);
        Assert.Equal("found", army.Mission);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{standing.Id}", Ct)).StatusCode);
        Assert.Equal(1, await WithDbAsync(db => db.Settlements.CountAsync(x => x.WorldId == worldId && x.CentreQ == here.Q && x.CentreR == here.R, Ct)));
    }

    [Fact]
    public async Task A_split_ordered_to_found_on_the_hex_it_stands_on_founds_there_at_once_and_the_rest_moves_into_the_new_longhouse()
    {
        using var client = Client();
        var (worldId, _, _, standing, _, _) = await StandingSettlersAsync(client, settlers: 6, axemen: 3);
        var here = standing.Movement!.Path[^1];

        var ordered = await FoundOrderAsync(client, standing.Id, new TileCoordinate(here.Q, here.R), [new UnitCountRequest("settler", 5)]);

        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));
        var left = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.NotEqual(standing.Id, left.Id);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{left.Id}", Ct)).StatusCode);
        // The rest stands on the new settlement's longhouse, a garrison spot of its owner: it folds in there (docs/design/garrison.md).
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{standing.Id}", Ct)).StatusCode);
        var founded = Assert.Single(await WithDbAsync(db => db.Settlements.Where(x => x.WorldId == worldId && x.CentreQ == here.Q && x.CentreR == here.R).Select(x => x.Id).ToListAsync(Ct)));
        var settlement = await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{founded}", ApiFixture.StrictJson, Ct);
        Assert.Equal(1, settlement!.Garrison.Single(g => g.Unit == "settler").Count);
        Assert.Equal(3, settlement.Garrison.Single(g => g.Unit == "axeman").Count);
    }

    [Fact]
    public async Task A_found_order_with_fewer_than_five_settlers_leaving_is_refused()
    {
        using var client = Client();
        var (_, _, _, standing, target, _) = await StandingSettlersAsync(client, settlers: 6, axemen: 3);

        var ordered = await FoundOrderAsync(client, standing.Id, target, [new UnitCountRequest("settler", 4), new UnitCountRequest("axeman", 3)]);

        Assert.Equal(HttpStatusCode.Conflict, ordered.StatusCode);
        Assert.Equal("WrongSettlerCount", await ordered.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_found_order_without_the_renown_for_another_settlement_is_refused()
    {
        using var client = Client();
        var (_, _, _, standing, target, _) = await StandingSettlersAsync(client, settlers: 5, axemen: 0, enoughRenown: false);

        var ordered = await FoundOrderAsync(client, standing.Id, target);

        Assert.Equal(HttpStatusCode.Conflict, ordered.StatusCode);
        Assert.Equal("RenownOrSettlementSlotRequirementNotMet", await ordered.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_found_order_on_a_hex_inside_a_foreign_claim_is_refused_but_next_to_its_border_it_is_accepted()
    {
        using var client = Client();
        var (worldId, home, _, standing, _, _) = await StandingSettlersAsync(client, settlers: 5, axemen: 0);
        var (_, inside, justOutside) = await AddForeignRealmNearAsync(client, worldId, home);

        var refused = await FoundOrderAsync(client, standing.Id, new TileCoordinate(inside.Q, inside.R));
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("TargetHexNotFoundable", await refused.RejectionAsync(Ct));

        var accepted = await FoundOrderAsync(client, standing.Id, new TileCoordinate(justOutside.Q, justOutside.R));
        Assert.True(accepted.IsSuccessStatusCode, $"order next to the border was refused: {await accepted.Content.ReadAsStringAsync(Ct)}");
    }

    [Fact]
    public async Task A_standing_army_without_a_home_cannot_found()
    {
        using var client = Client();
        var (_, _, _, standing, target, _) = await StandingSettlersAsync(client, settlers: 5, axemen: 0);
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var entity = await db.Armies.SingleAsync(a => a.Id == standing.Id, Ct);
            entity.SettlementId = null;
            await db.SaveChangesAsync(Ct);
        }

        var ordered = await FoundOrderAsync(client, standing.Id, target);

        Assert.Equal(HttpStatusCode.Conflict, ordered.StatusCode);
        Assert.Equal("FoundingRequiresHome", await ordered.RejectionAsync(Ct));
    }

    // ---- camp materials travel with the builders; a field order can set up a camp ----

    /// <summary>A player ready to expand with <paramref name="builders"/> camp builders and <paramref name="thralls"/> thralls in the garrison.</summary>
    private async Task<(Guid WorldId, SettlementResponse Settlement, AuthResponse Player)> CampPartyAtHomeAsync(HttpClient client, int builders, int thralls)
    {
        var (worldId, settlement, player, _) = await SetUpPlayerReadyToExpandAsync(client);
        Authorize(client, player.AccessToken);
        await GrantUnitsAsync(settlement, UnitType.CampBuilder, builders);
        await GrantUnitsAsync(settlement, UnitType.Thrall, thralls);
        return (worldId, settlement, player);
    }

    private static Task<HttpResponseMessage> SendPartyAsync(
        HttpClient client, SettlementResponse settlement, int builders, int thralls, TileCoordinate to, string? mission = null, double provisions = 100) =>
        client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/armies",
            new DispatchArmyRequest(
                [new(settlement.Spot(), [new UnitCountRequest("campbuilder", builders), new UnitCountRequest("thrall", thralls)])],
                null, new HexPointRequest(to.Q, to.R), provisions, mission),
            Ct);

    private async Task<ResourceAmounts> LootOfAsync(Guid armyId) =>
        await WithDbAsync(async db => (await db.Armies.AsNoTracking().Include(a => a.Stacks).SingleAsync(a => a.Id == armyId, Ct)).ToDomain().Loot);

    private async Task<T> WithDbAsync<T>(Func<GameDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<GameDbContext>());
    }

    private async Task<T> WithWorldDbAsync<T>(Func<WorldDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<WorldDbContext>());
    }

    [Fact]
    public async Task A_move_with_four_camp_builders_takes_two_camp_costs_out_of_the_stock_into_its_loot()
    {
        using var client = Client();
        var (worldId, settlement, _) = await CampPartyAtHomeAsync(client, builders: 4, thralls: 10);
        var to = await FindGrassNeighbourAsync(client, worldId, settlement);
        var before = await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);

        var sent = await SendPartyAsync(client, settlement, 4, 10, to);

        Assert.True(sent.IsSuccessStatusCode, await sent.Content.ReadAsStringAsync(Ct));
        var army = await sent.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal("move", army.Mission);
        Assert.Equal(BeachCamp.Cost * 2, await LootOfAsync(army.Id));
        Assert.Equal(new ResourceAmountsResponse(400, 200, 0, 0), army.Loot);
        var after = await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{settlement.Id}", ApiFixture.StrictJson, Ct);
        Assert.InRange(before!.Resources.Stock.Wood - after!.Resources.Stock.Wood, 399, 401);
        Assert.InRange(before.Resources.Stock.Stone - after.Resources.Stock.Stone, 199, 201);
    }

    [Fact]
    public async Task An_army_with_camp_builders_cannot_set_out_when_the_realm_cannot_pay_their_materials()
    {
        using var client = Client();
        var (worldId, settlement, _) = await CampPartyAtHomeAsync(client, builders: 4, thralls: 10);
        var to = await FindGrassNeighbourAsync(client, worldId, settlement);
        await WithDbAsync(async db =>
        {
            var entity = await db.Settlements.SingleAsync(s => s.Id == settlement.Id, Ct);
            entity.StockWood = 300;
            entity.RateWood = 0;
            return await db.SaveChangesAsync(Ct);
        });

        var sent = await SendPartyAsync(client, settlement, 4, 10, to);

        Assert.Equal(HttpStatusCode.Conflict, sent.StatusCode);
        Assert.Equal("InsufficientResources", await sent.RejectionAsync(Ct));
    }

    /// <summary>
    /// A camp party sent on a move to a land hex next to a free sand shore far from home, and standing there. Returns the site and the
    /// standing army.
    /// </summary>
    private async Task<(Guid WorldId, SettlementResponse Home, TileCoordinate Site, ArmyResponse Standing, AuthResponse Tokens)>
        StandingCampPartyAsync(HttpClient client, int builders, int thralls)
    {
        var (worldId, settlement, player) = await CampPartyAtHomeAsync(client, builders, thralls);
        var site = await FindSandShoreTargetAsync(client, worldId, settlement, UnlinkedSiteDistance);
        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{worldId}/tiles?qMin={site.Q - 1}&qMax={site.Q + 1}&rMin={site.R - 1}&rMax={site.R + 1}",
            ApiFixture.StrictJson, Ct);
        var terrainAt = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);
        var canWalk = await WalkabilityAsync(worldId, new HexCoord(settlement.Q, settlement.R));
        var beside = AxialNeighbourOffsets
            .Select(o => (Q: site.Q + o.Dq, R: site.R + o.Dr))
            .First(h => terrainAt.TryGetValue(h, out var t) && t is not ("sea" or "lake" or "mountain") && canWalk(new HexCoord(h.Q, h.R)));

        var sent = await SendPartyAsync(client, settlement, builders, thralls, new TileCoordinate(beside.Q, beside.R));
        Assert.True(sent.IsSuccessStatusCode, $"setup dispatch was refused: {await sent.Content.ReadAsStringAsync(Ct)}");
        var army = await sent.ReadStrictAsync<ArmyResponse>(Ct);

        _factory.Time.Advance(OutboundTime(army) + TimeSpan.FromMinutes(1));
        var tokens = await RefreshAsync(client, player.RefreshToken);
        var standing = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{army.Id}", ApiFixture.StrictJson, Ct);
        Assert.False(standing!.Movement!.IsReturning);
        return (worldId, settlement, site, standing, tokens);
    }

    private static Task<HttpResponseMessage> CampOrderAsync(
        HttpClient client, Guid armyId, TileCoordinate site, IReadOnlyList<UnitCountRequest>? units = null) =>
        client.PostJsonAsync(
            $"/api/v1/armies/{armyId}/orders",
            new FieldOrderRequest(null, new HexPointRequest(site.Q, site.R), "setupcamp", Units: units), Ct);

    [Fact]
    public async Task A_field_order_sets_up_a_camp_and_the_extra_materials_and_builders_go_into_it()
    {
        using var client = Client();
        var (worldId, _, site, standing, tokens) = await StandingCampPartyAsync(client, builders: 4, thralls: 10);

        var ordered = await CampOrderAsync(client, standing.Id, site);

        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));
        var army = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal("setupcamp", army.Mission);
        Assert.Equal(BeachCamp.Cost * 2, await LootOfAsync(army.Id));
        // The response shows the loot the field army carries.
        Assert.Equal(new ResourceAmountsResponse(400, 200, 0, 0), army.Loot);

        _factory.Time.Advance(OutboundTime(army) + BeachCamp.BuildDuration + TimeSpan.FromMinutes(1));
        await RefreshAsync(client, tokens.RefreshToken);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{army.Id}", Ct)).StatusCode);

        var summary = Assert.Single(await MySettlementsAsync(client, worldId), s => s.Q == site.Q && s.R == site.R);
        var camp = await client.GetFromJsonAsync<SettlementResponse>($"/api/v1/settlements/{summary.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal(2, camp!.Garrison.Single(g => g.Unit == "campbuilder").Count);
        Assert.Equal(10, camp.Garrison.Single(g => g.Unit == "thrall").Count);
        // One camp cost was used up; the second set's materials are in the camp's piles.
        Assert.Equal(BeachCamp.Cost.Wood, camp.Resources.Stock.Wood, 3);
        Assert.Equal(BeachCamp.Cost.Stone, camp.Resources.Stock.Stone, 3);
    }

    [Fact]
    public async Task A_camp_order_without_a_camp_cost_in_the_loot_is_refused()
    {
        using var client = Client();
        var (_, _, site, standing, _) = await StandingCampPartyAsync(client, builders: 2, thralls: 5);
        await WithDbAsync(async db =>
        {
            var entity = await db.Armies.SingleAsync(a => a.Id == standing.Id, Ct);
            entity.LootStone = 0;
            return await db.SaveChangesAsync(Ct);
        });

        var ordered = await CampOrderAsync(client, standing.Id, site);

        Assert.Equal(HttpStatusCode.Conflict, ordered.StatusCode);
        Assert.Equal("CampCostNotCarried", await ordered.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_camp_order_with_a_single_builder_leaving_is_refused()
    {
        using var client = Client();
        var (_, _, site, standing, _) = await StandingCampPartyAsync(client, builders: 3, thralls: 10);

        var ordered = await CampOrderAsync(client, standing.Id, site, [new UnitCountRequest("campbuilder", 1), new UnitCountRequest("thrall", 5)]);

        Assert.Equal(HttpStatusCode.Conflict, ordered.StatusCode);
        Assert.Equal("WrongCampBuilderCount", await ordered.RejectionAsync(Ct));
    }

    [Fact]
    public async Task On_a_split_the_camp_cost_goes_with_the_builders_and_the_rest_stays_with_the_remainder()
    {
        using var client = Client();
        var (_, _, site, standing, _) = await StandingCampPartyAsync(client, builders: 4, thralls: 10);

        var ordered = await CampOrderAsync(client, standing.Id, site, [new UnitCountRequest("campbuilder", 2), new UnitCountRequest("thrall", 5)]);

        Assert.True(ordered.IsSuccessStatusCode, await ordered.Content.ReadAsStringAsync(Ct));
        var leaving = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.NotEqual(standing.Id, leaving.Id);
        Assert.Equal(BeachCamp.Cost, await LootOfAsync(leaving.Id));
        Assert.Equal(BeachCamp.Cost, await LootOfAsync(standing.Id));
    }
}
