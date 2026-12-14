using System.Net;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Field orders end to end (<c>POST /armies/{id}/orders</c>, docs/design/troop-movement-range.md section 3): an army that
/// stands in the field is sent on an Attack or a Hunt and is settled by that mission on arrival exactly like a dispatched
/// one, and a standing army can send only part of itself, leaving the rest standing on its own movement.
/// </summary>
public sealed class FieldOrderEndpointsTests : IAsyncLifetime
{
    private const string OwnerId = "ulf-player";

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

    private static readonly (int Dq, int Dr)[] NeighbourOffsets = [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)];

    private sealed record Setup(
        Guid WorldId, Guid IslandId, SettlementResponse Settlement, IReadOnlyList<HexCoord> GrassNeighbours);

    /// <summary>A founded settlement (the client carries its owner id) holding 20 axemen, and its walkable neighbour hexes.</summary>
    private async Task<Setup> SetUpAsync(HttpClient client)
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var founded = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", OwnerId),
            Ct);
        Assert.Equal(HttpStatusCode.Created, founded.StatusCode);
        var settlement = await founded.ReadStrictAsync<SettlementResponse>(Ct);
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", OwnerId);

        var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
            $"/api/v1/worlds/{world.Id}/tiles?qMin={plot.Q - 2}&qMax={plot.Q + 2}&rMin={plot.R - 2}&rMax={plot.R + 2}",
            ApiFixture.StrictJson, Ct);
        var terrain = chunk!.Tiles.ToDictionary(t => (t.Q, t.R), t => t.Terrain);
        var grass = NeighbourOffsets
            .Select(o => new HexCoord(plot.Q + o.Dq, plot.R + o.Dr))
            .Where(h => terrain.TryGetValue((h.Q, h.R), out var t) && t == "grass")
            .ToList();
        Assert.True(grass.Count >= 3, "the start plot needs three walkable neighbours for these tests");

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.UnitStacks.Add(new UnitStackEntity { SettlementId = settlement.Id, SpotQ = settlement.Q, SpotR = settlement.R, UnitType = UnitType.Axeman, Count = 20 });
            await db.SaveChangesAsync(Ct);
        }

        return new Setup(world.Id, island.Id, settlement, grass);
    }

    /// <summary>The registered sender of a guild-relation test, if any: its access token lapses after 15 game minutes, so it logs in again after the clock moves.</summary>
    private string? _senderName;

    private async Task RefreshSenderTokenAsync(HttpClient client)
    {
        if (_senderName is null)
        {
            return;
        }

        var login = await (await client.PostJsonAsync("/api/v1/auth/login", new LoginRequest(_senderName, "correct-horse-battery"), Ct))
            .ReadStrictAsync<AuthResponse>(Ct);
        client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", login.AccessToken);
    }

    private static HexPointRequest Point(HexCoord hex) => new(hex.Q, hex.R);

    /// <summary>Dispatches <paramref name="count"/> axemen on a Move to <paramref name="to"/> and lets them arrive (standing there).</summary>
    private async Task<ArmyResponse> StandingArmyAsync(HttpClient client, Guid settlementId, HexCoord to, int count = 10)
    {
        var dispatched = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlementId}/armies",
            new DispatchArmyRequest([new(await client.SpotOfAsync(settlementId, Ct), [new UnitCountRequest("axeman", count)])], null, Point(to), count * 10),
            Ct);
        Assert.Equal(HttpStatusCode.Created, dispatched.StatusCode);
        var army = await dispatched.ReadStrictAsync<ArmyResponse>(Ct);

        _factory.Time.Advance(TimeSpan.FromHours(1));
        await RefreshSenderTokenAsync(client);
        var arrived = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{army.Id}", ApiFixture.StrictJson, Ct);
        Assert.True(_factory.Time.GetUtcNow() >= arrived!.Movement!.ArrivesAt, "the army should be standing at its destination");
        Assert.False(arrived.Movement.IsReturning);
        Assert.Equal(new HexPointResponse(to.Q, to.R), arrived.Position);
        return arrived;
    }

    private static Task<HttpResponseMessage> OrderAsync(HttpClient client, Guid armyId, FieldOrderRequest request) =>
        client.PostJsonAsync($"/api/v1/armies/{armyId}/orders", request, Ct);

    private async Task<T> WithDbAsync<T>(Func<GameDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await query(db);
    }

    /// <summary>An undefended settlement of another (abandoned) owner on a walkable hex a few hexes from <paramref name="home"/>.</summary>
    private async Task<(Guid Id, HexCoord Centre)> AddRivalAsync(Setup setup, HexCoord home)
    {
        return await WithDbAsync(async db =>
        {
            var world = await db.Worlds.SingleAsync(w => w.Id == setup.WorldId, Ct);
            var sampler = await WorldTerrain.SamplerAsync(db.AsWorld(), world, Ct);
            var centre = Enumerable.Range(-4, 9)
                .SelectMany(dr => Enumerable.Range(-4, 9).Select(dq => new HexCoord(home.Q + dq, home.R + dr)))
                .Where(h => h.DistanceTo(home) is >= 3 and <= 4 && sampler.TerrainAt(h) == Terrain.Grass)
                .First(h => HexPathfinder.FindPath(home, h, sampler.TerrainAt, true) is { Count: > 0 });

            var (production, capacity) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 1)]);
            var entity = new SettlementEntity
            {
                WorldId = setup.WorldId,
                IslandId = setup.IslandId,
                Name = Unique("rival"),
                OwnerName = "Rival",
                OwnerId = Unique("rival-owner"),
                UserId = SystemUserIds.Abandoned,
                CentreQ = centre.Q,
                CentreR = centre.R,
                FoundedAt = _factory.Time.GetUtcNow(),
            };
            entity.ApplyDomain(new Settlement
            {
                Id = entity.Id,
                Name = entity.Name,
                Centre = centre,
                Buildings = [new PlacedBuilding(centre, BuildingType.Longhouse, 1)],
                Resources = ResourcePool.Create(capacity * 0.9, production, capacity, _factory.Time.GetUtcNow()),
            });
            db.Settlements.Add(entity);
            await db.SaveChangesAsync(Ct);
            return (entity.Id, centre);
        });
    }

    [Fact]
    public async Task A_standing_army_sent_on_an_attack_fights_on_arrival_like_a_dispatched_one()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0]);
        var (rivalId, rivalCentre) = await AddRivalAsync(setup, setup.GrassNeighbours[0]);
        // Two anonymous players never fight each other, so the rival belongs to a registered account.
        await WithDbAsync(async db =>
        {
            var rivalUser = new UserEntity { UserName = Unique("rival"), NormalizedUserName = Unique("RIVAL").ToUpperInvariant(), PasswordHash = "hash" };
            db.Users.Add(rivalUser);
            (await db.Settlements.SingleAsync(x => x.Id == rivalId, Ct)).UserId = rivalUser.Id;
            await db.SaveChangesAsync(Ct);
            RealmDirectory.InvalidateWorld(setup.WorldId);
            return 0;
        });

        var ordered = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "attack", rivalId));

        Assert.Equal(HttpStatusCode.OK, ordered.StatusCode);
        var army = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal(standing.Id, army.Id);
        Assert.Equal("attack", army.Mission);
        Assert.Equal(rivalId, army.TargetSettlementId);
        Assert.Equal(setup.GrassNeighbours[0], new HexCoord(army.Movement!.Path[0].Q, army.Movement.Path[0].R));
        Assert.Equal(new HexPointResponse(rivalCentre.Q, rivalCentre.R), army.Movement.Path[^1]);

        Assert.Empty(await WithDbAsync(db => db.BattleReports.ToListAsync(Ct)));

        // Arrival settles by the new mission: the fight happens, reported against the army's home settlement.
        _factory.Time.Advance(TimeSpan.FromHours(6));
        await client.GetAsync($"/api/v1/armies/{army.Id}", Ct);

        var report = Assert.Single(await WithDbAsync(db => db.BattleReports.ToListAsync(Ct)));
        Assert.Equal(army.Id, report.AttackerArmyId);
        Assert.Equal(setup.Settlement.Id, report.AttackerSettlementId);
        Assert.Equal(rivalId, report.DefenderSettlementId);
    }

    [Fact]
    public async Task An_attack_order_names_its_target_like_a_dispatch_and_refuses_what_a_dispatch_refuses()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0]);

        var none = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "attack"));
        Assert.Equal(HttpStatusCode.Conflict, none.StatusCode);
        Assert.Equal("TargetSettlementRequired", await none.RejectionAsync(Ct));

        var own = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "attack", setup.Settlement.Id));
        Assert.Equal("CannotAttackFriendlySettlement", await own.RejectionAsync(Ct));

        var missing = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "attack", Guid.NewGuid()));
        Assert.Equal(HttpStatusCode.Conflict, missing.StatusCode);
        Assert.Equal("TargetSettlementNotFound", await missing.RejectionAsync(Ct));

        // Founding needs settlers among the units that leave: this army is made of axemen.
        var found = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, Point(setup.GrassNeighbours[1]), "found"));
        Assert.Equal("WrongSettlerCount", await found.RejectionAsync(Ct));

        var unknown = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "conquer"));
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);

        var noDestination = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null));
        Assert.Equal("DestinationRequired", await noDestination.RejectionAsync(Ct));
    }

    public enum Relation
    {
        Stranger,

        /// <summary>Another settlement of the sender's own.</summary>
        OwnOther,
        Guildmate,
        PeaceTreaty,
    }

    /// <summary>A sender with a rival settlement nearby; for the guild relations both are real accounts (the client carries the sender's token).</summary>
    private async Task<(Setup Setup, Guid RivalId, Guid SenderUser, Guid RivalUser)> SetUpPairAsync(HttpClient client, bool realAccounts)
    {
        var setup = await SetUpAsync(client);
        var (rivalId, _) = await AddRivalAsync(setup, new HexCoord(setup.Settlement.Q, setup.Settlement.R));
        if (!realAccounts)
        {
            return (setup, rivalId, Guid.Empty, Guid.Empty);
        }

        async Task<AuthResponse> RegisterAsync(string name) =>
            await (await client.PostJsonAsync("/api/v1/auth/register", new RegisterRequest(name, "correct-horse-battery"), Ct))
                .ReadStrictAsync<AuthResponse>(Ct);
        _senderName = Unique("sender");
        var me = await RegisterAsync(_senderName);
        var other = await RegisterAsync(Unique("rival"));
        await WithDbAsync(async db =>
        {
            (await db.Settlements.SingleAsync(x => x.Id == setup.Settlement.Id, Ct)).UserId = me.User.Id;
            (await db.Settlements.SingleAsync(x => x.Id == rivalId, Ct)).UserId = other.User.Id;
            await db.SaveChangesAsync(Ct);
            RealmDirectory.InvalidateWorld(setup.WorldId); // the realm lookups cached the anonymous owners
            return 0;
        });
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", me.AccessToken);
        return (setup, rivalId, me.User.Id, other.User.Id);
    }

    private Task BefriendAsync(Guid worldId, Guid userA, Guid userB, bool treaty) =>
        WithDbAsync(async db =>
        {
            GuildEntity Guild(string tag, params Guid[] members)
            {
                var guild = new GuildEntity { WorldId = worldId, Name = $"Guild {tag}", Tag = tag };
                foreach (var member in members)
                {
                    guild.Memberships.Add(new GuildMembershipEntity { UserId = member });
                }

                db.Guilds.Add(guild);
                return guild;
            }

            if (treaty)
            {
                var a = Guild("AAA", userA);
                var b = Guild("BBB", userB);
                db.GuildPeaceTreaties.Add(new GuildPeaceTreatyEntity
                {
                    ProposerGuildId = a.Id, TargetGuildId = b.Id, ProposedByUserId = userA, Status = PeaceTreatyStatus.Active,
                });
            }
            else
            {
                Guild("MATE", userA, userB);
            }

            await db.SaveChangesAsync(Ct);
            return 0;
        });

    [Theory]
    [InlineData(Relation.OwnOther, "attack")]
    [InlineData(Relation.OwnOther, "raid")]
    [InlineData(Relation.Guildmate, "attack")]
    [InlineData(Relation.Guildmate, "raid")]
    [InlineData(Relation.PeaceTreaty, "attack")]
    [InlineData(Relation.PeaceTreaty, "raid")]
    public async Task An_attack_or_raid_order_is_refused_against_any_settlement_of_a_friend(Relation relation, string mission)
    {
        using var client = Client();
        var (setup, rivalId, me, rival) = await SetUpPairAsync(client, realAccounts: relation != Relation.OwnOther);
        if (relation == Relation.OwnOther)
        {
            await WithDbAsync(async db =>
            {
                (await db.Settlements.SingleAsync(x => x.Id == rivalId, Ct)).OwnerId = OwnerId;
                await db.SaveChangesAsync(Ct);
                return 0;
            });
        }
        else
        {
            await BefriendAsync(setup.WorldId, me, rival, treaty: relation == Relation.PeaceTreaty);
        }

        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0]);
        var refused = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, mission, rivalId));

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("CannotAttackFriendlySettlement", await refused.RejectionAsync(Ct));
    }

    [Fact]
    public async Task An_attack_dispatch_is_refused_against_a_guildmates_settlement_but_not_a_strangers()
    {
        using var client = Client();
        var (setup, rivalId, me, rival) = await SetUpPairAsync(client, realAccounts: true);
        DispatchArmyRequest Dispatch() => new(
            [new(setup.Settlement.Spot(), [new UnitCountRequest("axeman", 5)])], null, null, 50, "attack", rivalId);

        var stranger = await client.PostJsonAsync($"/api/v1/settlements/{setup.Settlement.Id}/armies", Dispatch(), Ct);
        Assert.Equal(HttpStatusCode.Created, stranger.StatusCode);

        await BefriendAsync(setup.WorldId, me, rival, treaty: false);
        var mate = await client.PostJsonAsync($"/api/v1/settlements/{setup.Settlement.Id}/armies", Dispatch(), Ct);
        Assert.Equal(HttpStatusCode.Conflict, mate.StatusCode);
        Assert.Equal("CannotAttackFriendlySettlement", await mate.RejectionAsync(Ct));
    }

    [Fact]
    public async Task An_attack_dispatch_and_an_attack_order_are_refused_against_a_protected_settlement_until_it_attacks_back()
    {
        using var client = Client();
        var (setup, rivalId, me, rival) = await SetUpPairAsync(client, realAccounts: true);
        DispatchArmyRequest Dispatch() => new(
            [new(setup.Settlement.Spot(), [new UnitCountRequest("axeman", 5)])], null, null, 50, "attack", rivalId);

        // The sender's Longhouse is 7 levels above the rival's, whose owner is active.
        await WithDbAsync(async db =>
        {
            var longhouse = await db.PlacedBuildings.SingleAsync(
                b => b.SettlementId == setup.Settlement.Id && b.Type == BuildingType.Longhouse, Ct);
            longhouse.Level = 8;
            db.UserActivities.Add(new UserActivityEntity { UserId = rival, LastActiveAtUtc = _factory.Time.GetUtcNow() });
            await db.SaveChangesAsync(Ct);
            return 0;
        });

        var refused = await client.PostJsonAsync($"/api/v1/settlements/{setup.Settlement.Id}/armies", Dispatch(), Ct);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("TargetProtectedBySizeGap", await refused.RejectionAsync(Ct));

        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0]);
        var order = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "raid", rivalId));
        Assert.Equal("TargetProtectedBySizeGap", await order.RejectionAsync(Ct));

        // The rival attacked the sender's account an hour ago: revenge lifts the protection.
        await WithDbAsync(async db =>
        {
            db.BattleReports.Add(new BattleReportEntity
            {
                WorldId = setup.WorldId,
                AttackerSettlementId = rivalId,
                AttackerOwnerId = (await db.Settlements.SingleAsync(x => x.Id == rivalId, Ct)).OwnerId,
                DefenderSettlementId = setup.Settlement.Id,
                DefenderOwnerId = (await db.Settlements.SingleAsync(x => x.Id == setup.Settlement.Id, Ct)).OwnerId,
                OccurredAt = _factory.Time.GetUtcNow(),
            });
            db.UserActivities.Single(a => a.UserId == rival).LastActiveAtUtc = _factory.Time.GetUtcNow();
            await db.SaveChangesAsync(Ct);
            return 0;
        });
        await RefreshSenderTokenAsync(client);

        var allowed = await client.PostJsonAsync($"/api/v1/settlements/{setup.Settlement.Id}/armies", Dispatch(), Ct);
        Assert.Equal(HttpStatusCode.Created, allowed.StatusCode);
    }

    [Fact]
    public async Task A_beach_camp_counts_as_a_second_settlement_and_lifts_the_size_gap_protection()
    {
        using var client = Client();
        var (setup, rivalId, me, rival) = await SetUpPairAsync(client, realAccounts: true);
        DispatchArmyRequest Dispatch() => new(
            [new(setup.Settlement.Spot(), [new UnitCountRequest("axeman", 5)])], null, null, 50, "attack", rivalId);

        // The sender's Longhouse is 7 levels above the rival's, whose owner is active and also holds a beach camp.
        await WithDbAsync(async db =>
        {
            var longhouse = await db.PlacedBuildings.SingleAsync(
                b => b.SettlementId == setup.Settlement.Id && b.Type == BuildingType.Longhouse, Ct);
            longhouse.Level = 8;
            db.UserActivities.Add(new UserActivityEntity { UserId = rival, LastActiveAtUtc = _factory.Time.GetUtcNow() });
            var home = await db.Settlements.AsNoTracking().SingleAsync(s => s.Id == rivalId, Ct);
            var camp = new SettlementEntity
            {
                WorldId = home.WorldId,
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
            return 0;
        });
        await RefreshSenderTokenAsync(client);

        var allowed = await client.PostJsonAsync($"/api/v1/settlements/{setup.Settlement.Id}/armies", Dispatch(), Ct);
        Assert.Equal(HttpStatusCode.Created, allowed.StatusCode);
    }

    [Fact]
    public async Task An_army_whose_target_became_a_friend_on_its_way_turns_home_on_arrival_without_a_fight()
    {
        using var client = Client();
        var (setup, rivalId, me, rival) = await SetUpPairAsync(client, realAccounts: true);
        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0]);
        var ordered = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, null, "attack", rivalId));
        Assert.Equal(HttpStatusCode.OK, ordered.StatusCode);
        var army = await ordered.ReadStrictAsync<ArmyResponse>(Ct);

        // The two join a guild while the army is marching.
        await BefriendAsync(setup.WorldId, me, rival, treaty: false);
        _factory.Time.Advance(army.Movement!.ArrivesAt - _factory.Time.GetUtcNow() + TimeSpan.FromMinutes(1));
        await RefreshSenderTokenAsync(client);
        var arrived = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{army.Id}", ApiFixture.StrictJson, Ct);

        Assert.Empty(await WithDbAsync(db => db.BattleReports.ToListAsync(Ct)));
        Assert.True(arrived!.Movement!.IsReturning, "the army turned around at the target");
        Assert.Equal(new ArmyUnitStackResponse("axeman", 10), Assert.Single(arrived.Stacks));
    }

    [Fact]
    public async Task Two_of_ones_armies_standing_on_the_same_hex_join_into_the_one_that_stood_there_first()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var hex = setup.GrassNeighbours[0];
        async Task<ArmyResponse> SendAsync(string unit, int count, double provisions)
        {
            var response = await client.PostJsonAsync(
                $"/api/v1/settlements/{setup.Settlement.Id}/armies",
                new DispatchArmyRequest([new(await client.SpotOfAsync(setup.Settlement.Id, Ct), [new UnitCountRequest(unit, count)])], null, Point(hex), provisions),
                Ct);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return await response.ReadStrictAsync<ArmyResponse>(Ct);
        }

        var first = await SendAsync("axeman", 6, 60);
        _factory.Time.Advance(TimeSpan.FromMinutes(5));
        var second = await SendAsync("axeman", 4, 40);
        Assert.Equal(2, (await WithDbAsync(db => db.Armies.ToListAsync(Ct))).Count);

        // Both stand on the hex by now (the second arrived 5 minutes later): the second joins the first.
        _factory.Time.Advance(TimeSpan.FromHours(1));
        var kept = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{first.Id}", ApiFixture.StrictJson, Ct);

        Assert.Equal(new ArmyUnitStackResponse("axeman", 10), Assert.Single(kept!.Stacks));
        Assert.Equal(first.Movement!.TurnAroundAt, kept.Movement!.TurnAroundAt);
        Assert.Equal(first.Movement.Path, kept.Movement.Path);
        var remaining = await WithDbAsync(db => db.Armies.ToListAsync(Ct));
        Assert.Equal(first.Id, Assert.Single(remaining).Id);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/armies/{second.Id}", Ct)).StatusCode);
    }

    [Fact]
    public async Task An_army_still_marching_does_not_join_one_standing_on_its_destination()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var hex = setup.GrassNeighbours[0];
        var standing = await StandingArmyAsync(client, setup.Settlement.Id, hex, count: 6);

        // Passing through on the way somewhere else (the destination is beyond this hex): never joins.
        var far = setup.GrassNeighbours[1];
        var dispatched = await client.PostJsonAsync(
            $"/api/v1/settlements/{setup.Settlement.Id}/armies",
            new DispatchArmyRequest([new(await client.SpotOfAsync(setup.Settlement.Id, Ct), [new UnitCountRequest("axeman", 4)])], null, Point(far), 40),
            Ct);
        Assert.Equal(HttpStatusCode.Created, dispatched.StatusCode);
        var other = await dispatched.ReadStrictAsync<ArmyResponse>(Ct);
        _factory.Time.Advance(TimeSpan.FromHours(1));
        await client.GetAsync($"/api/v1/armies/{other.Id}", Ct);
        var first = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{standing.Id}", ApiFixture.StrictJson, Ct);

        Assert.Equal(new ArmyUnitStackResponse("axeman", 6), Assert.Single(first!.Stacks));
        Assert.Equal(2, (await WithDbAsync(db => db.Armies.ToListAsync(Ct))).Count);
    }

    [Fact]
    public async Task A_standing_army_sent_on_a_hunt_fights_the_camp_on_arrival()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var campHex = setup.GrassNeighbours[1];
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var island = await db.Islands.SingleAsync(i => i.Id == setup.IslandId, Ct);
            island.Camps = [new CampRecord(campHex.Q, campHex.R, CampFamilies.Harewarren, 1, 0)];
            await db.SaveChangesAsync(Ct);
        }

        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0]);

        var empty = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, Point(setup.GrassNeighbours[2]), "hunt"));
        Assert.Equal(HttpStatusCode.Conflict, empty.StatusCode);
        Assert.Equal("NoCampAtDestination", await empty.RejectionAsync(Ct));

        var ordered = await OrderAsync(client, standing.Id, new FieldOrderRequest(null, Point(campHex), "hunt"));
        Assert.Equal(HttpStatusCode.OK, ordered.StatusCode);
        var army = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.Equal("hunt", army.Mission);

        // Arrival fights the camp, then the survivors walk home (the row is folded away again).
        _factory.Time.Advance(TimeSpan.FromHours(4));
        var read = await client.GetAsync($"/api/v1/armies/{army.Id}", Ct);
        Assert.Equal(HttpStatusCode.NotFound, read.StatusCode);

        var reports = await client.GetFromJsonAsync<List<CampReportResponse>>(
            $"/api/v1/worlds/{setup.Settlement.WorldId}/camp-reports", ApiFixture.StrictJson, Ct);
        var report = Assert.Single(reports!);
        Assert.Equal("hunt", report.Kind);
        Assert.Equal(army.Id, report.ArmyId);
        Assert.Equal((campHex.Q, campHex.R), (report.Camp.Q, report.Camp.R));
    }

    [Fact]
    public async Task Sending_part_of_a_standing_army_creates_a_second_army_and_leaves_the_rest_standing()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);
        var standing = await StandingArmyAsync(client, setup.Settlement.Id, setup.GrassNeighbours[0], count: 10);
        var before = standing.Movement!;
        var foodBefore = standing.Provisions;

        var ordered = await OrderAsync(client, standing.Id, new FieldOrderRequest(
            null, Point(setup.GrassNeighbours[1]), Units: [new UnitCountRequest("axeman", 4)]));

        Assert.Equal(HttpStatusCode.OK, ordered.StatusCode);
        var left = await ordered.ReadStrictAsync<ArmyResponse>(Ct);
        Assert.NotEqual(standing.Id, left.Id);
        Assert.Equal(setup.Settlement.Id, left.SettlementId);
        Assert.Equal("move", left.Mission);
        Assert.Equal(new ArmyUnitStackResponse("axeman", 4), Assert.Single(left.Stacks));
        Assert.Equal(setup.GrassNeighbours[0], new HexCoord(left.Movement!.Path[0].Q, left.Movement.Path[0].R));
        Assert.Equal(setup.GrassNeighbours[1], new HexCoord(left.Movement.Path[^1].Q, left.Movement.Path[^1].R));

        // Two army rows for the settlement; the one that stayed is untouched but for its smaller size and share of the food.
        var armies = await WithDbAsync(db => db.Armies.Include(a => a.Stacks).Where(a => a.SettlementId == setup.Settlement.Id).ToListAsync(Ct));
        Assert.Equal(2, armies.Count);

        var remainder = await client.GetFromJsonAsync<ArmyResponse>($"/api/v1/armies/{standing.Id}", ApiFixture.StrictJson, Ct);
        Assert.Equal(new ArmyUnitStackResponse("axeman", 6), Assert.Single(remainder!.Stacks));
        Assert.False(remainder.Movement!.IsReturning);
        Assert.False(remainder.AtHome);
        Assert.Equal(before.Path, remainder.Movement.Path);
        Assert.Equal(before.DepartedAt, remainder.Movement.DepartedAt);
        Assert.True(
            Math.Abs((before.TurnAroundAt - remainder.Movement.TurnAroundAt).TotalMilliseconds) < 1,
            "the part that stays turns around exactly when the whole army would have");
        Assert.Equal(foodBefore, left.Provisions + remainder.Provisions, precision: 6);
        Assert.Equal(foodBefore * 0.4, left.Provisions, precision: 6);
    }

    [Fact]
    public async Task Splitting_is_refused_for_a_marching_army_and_for_an_unavailable_selection()
    {
        using var client = Client();
        var setup = await SetUpAsync(client);

        // Still marching (not yet arrived): the whole army only.
        var dispatched = await client.PostJsonAsync(
            $"/api/v1/settlements/{setup.Settlement.Id}/armies",
            new DispatchArmyRequest([new(setup.Settlement.Spot(), [new UnitCountRequest("axeman", 10)])], null, Point(setup.GrassNeighbours[0]), 100),
            Ct);
        var marching = await dispatched.ReadStrictAsync<ArmyResponse>(Ct);
        var tooEarly = await OrderAsync(client, marching.Id, new FieldOrderRequest(
            null, Point(setup.GrassNeighbours[1]), Units: [new UnitCountRequest("axeman", 4)]));
        Assert.Equal(HttpStatusCode.Conflict, tooEarly.StatusCode);
        Assert.Equal("SplitRequiresStandingArmy", await tooEarly.RejectionAsync(Ct));

        _factory.Time.Advance(TimeSpan.FromHours(1));
        await client.GetAsync($"/api/v1/armies/{marching.Id}", Ct);

        var tooMany = await OrderAsync(client, marching.Id, new FieldOrderRequest(
            null, Point(setup.GrassNeighbours[1]), Units: [new UnitCountRequest("axeman", 11)]));
        Assert.Equal("InvalidUnitSelection", await tooMany.RejectionAsync(Ct));

        var notInArmy = await OrderAsync(client, marching.Id, new FieldOrderRequest(
            null, Point(setup.GrassNeighbours[1]), Units: [new UnitCountRequest("spearman", 1)]));
        Assert.Equal("InvalidUnitSelection", await notInArmy.RejectionAsync(Ct));

        var nothing = await OrderAsync(client, marching.Id, new FieldOrderRequest(
            null, Point(setup.GrassNeighbours[1]), Units: []));
        Assert.Equal("InvalidUnitSelection", await nothing.RejectionAsync(Ct));

        // Refused orders changed nothing.
        Assert.Single(await WithDbAsync(db => db.Armies.Where(a => a.SettlementId == setup.Settlement.Id).ToListAsync(Ct)));
    }
}
