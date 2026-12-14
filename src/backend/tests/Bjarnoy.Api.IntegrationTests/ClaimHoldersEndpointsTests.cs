using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// <c>GET /worlds/{id}/claim-holders</c> (<c>docs/tech/realm-claims.md</c>, "For the map"): the holder of every held hex the caller sees, from the
/// stored claims. Where two realms overlap the realm that covered the hex first holds it, not the older settlement. The caller here is a level 1
/// Longhouse: its visible area ends at +16 on the q axis.
/// </summary>
public sealed class ClaimHoldersEndpointsTests : IAsyncLifetime
{
    private readonly BjarnoyApiFactory _factory = BjarnoyApiFactory.Create();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync() => await _factory.MigrateAsync(Ct);

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        GC.SuppressFinalize(this);
    }

    private static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    private async Task<(Guid WorldId, SettlementResponse Own, HttpClient Client)> SetUpAsync()
    {
        var client = _factory.CreateClient();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 80, cancellationToken: Ct);
        var owner = Unique("owner");
        client.DefaultRequestHeaders.Add("X-Owner-Id", owner);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];
        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", owner), Ct);
        return (world.Id, await response.ReadStrictAsync<SettlementResponse>(Ct), client);
    }

    /// <summary>Plants a rival settlement of its own (anonymous) player and returns its id and player key.</summary>
    private async Task<(Guid Id, string PlayerKey)> PlantAsync(
        Guid worldId, Guid islandId, HexCoord centre, int longhouseLevel, params (HexCoord At, BuildingType Type, int Level)[] others)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        // Unique() keeps only the first characters of a v7 guid, i.e. the same millisecond twice: two rivals would share one player.
        var ownerId = $"rival-owner-{Guid.NewGuid():N}";
        var settlement = new SettlementEntity
        {
            WorldId = worldId,
            IslandId = islandId,
            UserId = SystemUserIds.Abandoned,
            Name = Unique("rival"),
            OwnerName = "Rival",
            OwnerId = ownerId,
            CentreQ = centre.Q,
            CentreR = centre.R,
            FoundedAt = DateTimeOffset.UnixEpoch,
            Buildings = [new PlacedBuildingEntity { Q = centre.Q, R = centre.R, Type = BuildingType.Longhouse, Level = longhouseLevel }],
        };
        foreach (var (at, type, level) in others)
        {
            settlement.Buildings.Add(new PlacedBuildingEntity { Q = at.Q, R = at.R, Type = type, Level = level });
        }

        db.Settlements.Add(settlement);
        await db.SaveChangesAsync(Ct);
        return (settlement.Id, PlayerRealms.PlayerKey(SystemUserIds.Abandoned, ownerId));
    }

    private async Task StoreCoverageAsync(Guid worldId, Guid islandId, string playerKey, IEnumerable<HexCoord> hexes, DateTimeOffset since)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        db.RealmClaimCoverage.AddRange(hexes.Select(h => new RealmClaimCoverageEntity
        {
            WorldId = worldId, IslandId = islandId, PlayerKey = playerKey, Q = h.Q, R = h.R, Since = since,
        }));
        await db.SaveChangesAsync(Ct);
    }

    private static async Task<ClaimHoldersResponse> HoldersAsync(HttpClient client, Guid worldId, string? islands = null) =>
        (await client.GetFromJsonAsync<ClaimHoldersResponse>(
            $"/api/v1/worlds/{worldId}/claim-holders{(islands is null ? "" : "?islands=" + islands)}", ApiFixture.StrictJson, Ct))!;

    private static HashSet<HexCoord> HexesOf(HexHolderResponse holder) =>
        [.. holder.Runs.SelectMany(run => Enumerable.Range(run.Q, run.Length).Select(q => new HexCoord(q, run.R)))];

    [Fact]
    public async Task Where_two_realms_overlap_the_realm_that_covered_the_hex_first_holds_it_and_the_rest_goes_to_its_own_holder()
    {
        var (worldId, own, client) = await SetUpAsync();
        using var _ = client;
        var older = new HexCoord(own.Q + 6, own.R);
        var olderTower = new HexCoord(own.Q + 8, own.R);
        var newer = new HexCoord(own.Q + 12, own.R);
        // The older settlement (planted first, smaller id) has a level 2 tower reaching into the newer one's ground: its disc covers q+6 .. q+10
        // and the newer settlement's covers q+9 .. q+15 (both along the row), so q+9 and q+10 lie in both.
        var (olderId, _) = await PlantAsync(worldId, own.IslandId, older, 2, (olderTower, BuildingType.Tower, 2));
        var (newerId, newerKey) = await PlantAsync(worldId, own.IslandId, newer, 2);
        // The newer realm has covered its whole disc since the epoch; the older one's claim reaches it only now (no stored rows).
        await StoreCoverageAsync(worldId, own.IslandId, newerKey, newer.WithinRadius(3), DateTimeOffset.UnixEpoch);

        var response = await HoldersAsync(client, worldId);

        var byHolder = response.Holders.ToDictionary(h => h.SettlementId);
        var olderHexes = HexesOf(byHolder[olderId]);
        var newerHexes = HexesOf(byHolder[newerId]);
        foreach (var contested in new[] { new HexCoord(own.Q + 9, own.R), new HexCoord(own.Q + 10, own.R) })
        {
            Assert.Contains(contested, newerHexes);
            Assert.DoesNotContain(contested, olderHexes);
        }

        Assert.Contains(older, olderHexes);
        Assert.Contains(new HexCoord(own.Q + 8, own.R), olderHexes);
        Assert.Contains(newer, newerHexes);
        Assert.Empty(olderHexes.Intersect(newerHexes));
        // Each holder's own linked realm (a single settlement each here), and the caller's own ground is listed too.
        Assert.Equal(olderId, byHolder[olderId].RealmId);
        Assert.Equal(newerId, byHolder[newerId].RealmId);
        Assert.Contains(new HexCoord(own.Q, own.R), HexesOf(byHolder[own.Id]));
    }

    [Fact]
    public async Task Claimed_at_the_same_moment_the_older_settlement_holds_the_overlap()
    {
        var (worldId, own, client) = await SetUpAsync();
        using var _ = client;
        var (olderId, _) = await PlantAsync(worldId, own.IslandId, new HexCoord(own.Q + 6, own.R), 2, (new HexCoord(own.Q + 8, own.R), BuildingType.Tower, 2));
        var (newerId, _) = await PlantAsync(worldId, own.IslandId, new HexCoord(own.Q + 12, own.R), 2);

        var byHolder = (await HoldersAsync(client, worldId)).Holders.ToDictionary(h => h.SettlementId);

        Assert.Contains(new HexCoord(own.Q + 9, own.R), HexesOf(byHolder[olderId]));
        Assert.DoesNotContain(new HexCoord(own.Q + 9, own.R), HexesOf(byHolder[newerId]));
    }

    [Fact]
    public async Task The_islands_query_limits_the_read_to_those_islands_and_the_callers_own_and_resolves_no_other_island()
    {
        var (worldId, own, client) = await SetUpAsync();
        using var _ = client;
        var neighbour = new HexCoord(own.Q + 6, own.R);
        var (neighbourId, _) = await PlantAsync(worldId, own.IslandId, neighbour, 2);
        var otherIsland = (await client.GetFullIslandsAsync(worldId, Ct))!.First(i => i.Id != own.IslandId && i.StartPositions.Count > 0);
        await PlantAsync(worldId, otherIsland.Id, new HexCoord(otherIsland.StartPositions[0].Q, otherIsland.StartPositions[0].R), 2);

        // An island the caller has not seen adds nothing; the own island is always read, whatever the query names.
        var response = await HoldersAsync(client, worldId, Guid.NewGuid().ToString());

        Assert.Contains(response.Holders, h => h.SettlementId == own.Id);
        Assert.Contains(response.Holders, h => h.SettlementId == neighbourId);
        // The other island has no claim state row: a resolve of it would be cached under the empty version.
        Assert.False(ResolvedClaimsCache.Shared.TryGetIsland(worldId, otherIsland.Id, Guid.Empty, out var other));

        // An empty query names no extra island: the caller's own island alone.
        var none = await HoldersAsync(client, worldId, "");
        Assert.Contains(none.Holders, h => h.SettlementId == own.Id);
    }

    [Fact]
    public async Task A_malformed_islands_query_is_a_400()
    {
        var (worldId, _, client) = await SetUpAsync();
        using var _ = client;

        var response = await client.GetAsync($"/api/v1/worlds/{worldId}/claim-holders?islands=nope", Ct);

        Assert.Equal(System.Net.HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Ground_out_of_the_callers_sight_is_not_listed()
    {
        var (worldId, own, client) = await SetUpAsync();
        using var _ = client;
        var (farId, _) = await PlantAsync(worldId, own.IslandId, new HexCoord(own.Q + 45, own.R), 2);

        var response = await HoldersAsync(client, worldId);

        Assert.DoesNotContain(response.Holders, h => h.SettlementId == farId);
    }

    [Fact]
    public async Task The_callers_own_settlement_response_lists_the_hexes_it_holds()
    {
        var (_, own, client) = await SetUpAsync();
        using var _ = client;

        var member = Assert.Single(own.Realm);
        var held = member.Held.SelectMany(run => Enumerable.Range(run.Q, run.Length).Select(q => new HexCoord(q, run.R))).ToHashSet();

        Assert.Contains(new HexCoord(own.Q, own.R), held);
        Assert.Equal(
            member.Discs.SelectMany(d => new HexCoord(d.Q, d.R).WithinRadius(d.Radius)).ToHashSet(),
            held);
    }
}
