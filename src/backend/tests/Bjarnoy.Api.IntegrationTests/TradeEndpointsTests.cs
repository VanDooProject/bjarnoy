using System.Net;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Microsoft.EntityFrameworkCore;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The trade board end to end: through HTTP, the EF model and a real
/// database, with the clock under the test's control — same shape as
/// <see cref="SettlementEndpointsTests"/>.
/// </summary>
public sealed class TradeEndpointsTests : IAsyncLifetime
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

    /// <summary>
    /// Trade requires <see cref="Bjarnoy.Domain.Trade.TradeCartCatalogue.RequiredLonghouseLevel"/>
    /// (2) — a freshly founded settlement's longhouse is level 1, so every
    /// trade test needs this bumped first. Setting the placed building's
    /// level directly (a DB write, not a real build queue completion) is
    /// enough: <c>Settlement.LonghouseLevel</c>/<c>CartCount</c>/<c>TradeRadius</c>
    /// all derive from the buildings list at read time, not from the stored
    /// resource rate, which this deliberately leaves untouched.
    /// </summary>
    private async Task BumpLonghouseAsync(Guid settlementId, int level) => await WithDbAsync(async db =>
    {
        var longhouse = await db.PlacedBuildings
            .FirstAsync(b => b.SettlementId == settlementId && b.Type == BuildingType.Longhouse, Ct);
        longhouse.Level = level;
        await db.SaveChangesAsync(Ct);
        return true;
    });

    private async Task<(Guid WorldId, SettlementResponse Settlement, string OwnerId)> FoundAsync(
        HttpClient client, int seed = 21, int radius = 60)
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), seed, radius, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);

        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];
        var ownerId = Unique("owner");

        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, Unique("v"), "Ulf", ownerId),
            Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var settlement = await response.ReadStrictAsync<SettlementResponse>(Ct);
        await BumpLonghouseAsync(settlement.Id, 5);
        return (world.Id, settlement, ownerId);
    }

    /// <summary>
    /// <c>GET /settlements/{id}</c>, the trade board/mine/shipments/reports
    /// reads below, and battle/field-report reads elsewhere in this suite
    /// are all owner-gated (SettlementOwnershipEndpointFilter/
    /// ReportOwnershipEndpointFilter) — this suite reads from two different
    /// settlements on the same client, so every such read swaps in the
    /// right settlement's own owner id first rather than relying on
    /// whatever header the client happens to already carry.
    /// </summary>
    private static void SetOwner(HttpClient client, string ownerId)
    {
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", ownerId);
    }

    private async Task<SettlementResponse?> GetSettlementAsync(HttpClient client, Guid settlementId, string ownerId)
    {
        SetOwner(client, ownerId);
        return await client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{settlementId}", ApiFixture.StrictJson, Ct);
    }

    /// <summary>
    /// Creates a second settlement one hex from <paramref name="near"/>,
    /// directly via the DbContext rather than the founding HTTP endpoint —
    /// the founding API can only place a settlement on one of the world
    /// generator's own precomputed start positions (and requires it be at
    /// least <c>SettlementService.MinimumSpacing</c> hexes from every other
    /// settlement), neither of which a test can rely on lining up with a
    /// specific hex next to <paramref name="near"/>. Longhouse level 5
    /// matches <see cref="FoundAsync"/>'s post-founding bump, so no
    /// separate <see cref="BumpLonghouseAsync"/> call is needed here.
    /// </summary>
    private async Task<(SettlementResponse Settlement, string OwnerId)> FoundAdjacentAsync(
        HttpClient client, Guid worldId, SettlementResponse near)
    {
        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        var islandId = islands!.First().Id;
        var coord = new HexCoord(near.Q + 1, near.R);
        var ownerId = Unique("owner");

        var settlementId = await WithDbAsync(async db =>
        {
            var (production, _) = BuildingCatalogue.Totals([(BuildingType.Longhouse, 5)]);
            var now = _factory.Time.GetUtcNow();

            var entity = new SettlementEntity
            {
                WorldId = worldId,
                IslandId = islandId,
                Name = Unique("v"),
                OwnerName = "Bera",
                OwnerId = ownerId,
                UserId = SystemUserIds.Abandoned,
                FoundedAt = now,
            };
            entity.ApplyDomain(new Settlement
            {
                Id = entity.Id,
                Name = entity.Name,
                Centre = coord,
                Buildings = [new PlacedBuilding(coord, BuildingType.Longhouse, 5)],
                // A generous, uniform stock/capacity rather than
                // BuildingCatalogue.FoundingStock (which is zero on iron) —
                // this settlement needs to be able to pay whatever resource
                // a test's offer happens to request, not just what a real
                // founding starts with.
                Resources = ResourcePool.Create(
                    ResourceAmounts.Uniform(1000), production, ResourceAmounts.Uniform(10_000), now),
            });

            db.Settlements.Add(entity);
            await db.SaveChangesAsync(Ct);
            return entity.Id;
        });

        var settlement = await GetSettlementAsync(client, settlementId, ownerId);
        return (settlement!, ownerId);
    }

    private Task<List<TradeOfferEntitySnapshot>> ReadOffersAsync(Guid settlementId) => WithDbAsync(db =>
        db.TradeOffers.AsNoTracking()
            .Where(o => o.PosterSettlementId == settlementId)
            .Select(o => new TradeOfferEntitySnapshot(o.Id, o.State.ToString()))
            .ToListAsync(Ct));

    private async Task<T> WithDbAsync<T>(Func<GameDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await query(db);
    }

    private sealed record TradeOfferEntitySnapshot(Guid Id, string State);

    [Fact]
    public async Task Posting_an_offer_escrows_the_offered_goods_and_returns_it_open()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        var before = await GetSettlementAsync(client, settlement.Id, ownerId);

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var offer = await response.ReadStrictAsync<TradeOfferResponse>(Ct);

        Assert.Equal("open", offer.State);
        Assert.Equal(settlement.Id, offer.PosterSettlementId);
        Assert.Equal("wood", offer.OfferedResource);
        Assert.Equal(200, offer.OfferedAmount);

        var after = await GetSettlementAsync(client, settlement.Id, ownerId);

        Assert.True(after!.Resources.Stock.Wood <= before!.Resources.Stock.Wood - 200 + 1);
    }

    [Fact]
    public async Task Posting_beyond_the_ratio_is_refused_and_nothing_is_spent()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        var before = await GetSettlementAsync(client, settlement.Id, ownerId);

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 500, "iron", 100, GuildOnly: false),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("RatioExceeded", await response.RejectionAsync(Ct));

        var after = await GetSettlementAsync(client, settlement.Id, ownerId);
        Assert.Equal(before!.Resources.Stock.Wood, after!.Resources.Stock.Wood, 4);
    }

    [Fact]
    public async Task An_unknown_resource_name_is_a_bad_request()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        SetOwner(client, ownerId);
        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/trade-offers",
            new PostTradeOfferRequest("gold", 100, "iron", 100, GuildOnly: false),
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Cancelling_an_open_offer_refunds_the_escrow()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        var before = await GetSettlementAsync(client, settlement.Id, ownerId);

        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/cancel",
            new CancelTradeOfferRequest(settlement.Id),
            Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var cancelled = await response.ReadStrictAsync<TradeOfferResponse>(Ct);
        Assert.Equal("cancelled", cancelled.State);

        var after = await GetSettlementAsync(client, settlement.Id, ownerId);
        Assert.Equal(before!.Resources.Stock.Wood, after!.Resources.Stock.Wood, 4);
    }

    [Fact]
    public async Task Cancelling_someone_elses_offer_is_refused()
    {
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (stranger, _) = await FoundAdjacentAsync(client, worldId, poster);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/cancel",
            new CancelTradeOfferRequest(stranger.Id),
            Ct);

        // The caller holds the poster's id but names the stranger's
        // settlement in the body — refused at the ownership gate now, before
        // the service's own "must be the poster" check ever runs.
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Cancelling_an_offer_while_posing_as_its_poster_is_forbidden()
    {
        // Regression: CancelTradeOfferRequest.SettlementId was trusted as-is,
        // so anyone could withdraw anyone's offer by naming the poster.
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (_, strangerOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        SetOwner(client, strangerOwnerId);
        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/cancel",
            new CancelTradeOfferRequest(poster.Id),
            Ct);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);

        SetOwner(client, posterOwnerId);
        var mine = await client.GetFromJsonAsync<List<TradeOfferResponse>>(
            $"/api/v1/settlements/{poster.Id}/trade-offers/mine", ApiFixture.StrictJson, Ct);
        Assert.Equal("open", Assert.Single(mine!).State);
    }

    [Fact]
    public async Task Accepting_an_offer_as_a_settlement_you_do_not_own_is_forbidden_and_escrows_nothing()
    {
        // Regression: AcceptTradeOfferRequest.AcceptorSettlementId was
        // trusted as-is, so anyone could escrow another settlement's goods.
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (victim, victimOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        var victimBefore = await GetSettlementAsync(client, victim.Id, victimOwnerId);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        // Still holding the poster's id, but naming the victim as acceptor.
        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/accept",
            new AcceptTradeOfferRequest(victim.Id),
            Ct);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);

        var victimAfter = await GetSettlementAsync(client, victim.Id, victimOwnerId);
        Assert.Equal(victimBefore!.Resources.Stock.Iron, victimAfter!.Resources.Stock.Iron, 4);
    }

    [Fact]
    public async Task The_board_excludes_the_posters_own_offer()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        SetOwner(client, ownerId);
        await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct);

        var board = await client.GetFromJsonAsync<List<TradeOfferResponse>>(
            $"/api/v1/settlements/{settlement.Id}/trade-offers/board", ApiFixture.StrictJson, Ct);

        Assert.Empty(board!);

        var mine = await client.GetFromJsonAsync<List<TradeOfferResponse>>(
            $"/api/v1/settlements/{settlement.Id}/trade-offers/mine", ApiFixture.StrictJson, Ct);
        Assert.Single(mine!);
    }

    [Fact]
    public async Task The_board_lists_an_open_offer_until_it_expires_and_then_leaves_it_out()
    {
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (viewer, viewerOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        SetOwner(client, viewerOwnerId);
        var before = await client.GetFromJsonAsync<List<TradeOfferResponse>>(
            $"/api/v1/settlements/{viewer.Id}/trade-offers/board", ApiFixture.StrictJson, Ct);
        Assert.Contains(before!, o => o.Id == posted.Id);

        _factory.Time.Advance(Bjarnoy.Domain.Trade.TradeOffer.DefaultLifetime + TimeSpan.FromMinutes(1));
        var after = await client.GetFromJsonAsync<List<TradeOfferResponse>>(
            $"/api/v1/settlements/{viewer.Id}/trade-offers/board", ApiFixture.StrictJson, Ct);
        Assert.DoesNotContain(after!, o => o.Id == posted.Id);
    }

    [Fact]
    public async Task Accepting_a_nonexistent_offer_is_not_found()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        SetOwner(client, ownerId);
        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{Guid.CreateVersion7()}/accept",
            new AcceptTradeOfferRequest(settlement.Id),
            Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task A_settlement_cannot_accept_its_own_offer()
    {
        using var client = Client();
        var (_, settlement, ownerId) = await FoundAsync(client);

        SetOwner(client, ownerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/accept",
            new AcceptTradeOfferRequest(settlement.Id),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("OwnOffer", await response.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_guild_only_offer_cannot_be_accepted_yet()
    {
        // No Guild domain exists in this codebase yet (see TradeService's
        // remarks) — accepting a GuildOnly offer is always refused until
        // real membership resolution replaces the hardcoded false.
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (acceptor, acceptorOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: true),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        SetOwner(client, acceptorOwnerId);
        var response = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/accept",
            new AcceptTradeOfferRequest(acceptor.Id),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("GuildOnlyOffer", await response.RejectionAsync(Ct));
    }

    [Fact]
    public async Task Accepting_dispatches_two_shipments_and_delivery_completes_the_trade()
    {
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (acceptor, acceptorOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        var posterBefore = await GetSettlementAsync(client, poster.Id, posterOwnerId);
        var acceptorBefore = await GetSettlementAsync(client, acceptor.Id, acceptorOwnerId);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        SetOwner(client, acceptorOwnerId);
        var board = await client.GetFromJsonAsync<List<TradeOfferResponse>>(
            $"/api/v1/settlements/{acceptor.Id}/trade-offers/board", ApiFixture.StrictJson, Ct);
        Assert.Contains(board!, o => o.Id == posted.Id);

        var acceptResponse = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/accept",
            new AcceptTradeOfferRequest(acceptor.Id),
            Ct);
        Assert.Equal(HttpStatusCode.OK, acceptResponse.StatusCode);
        var accepted = await acceptResponse.ReadStrictAsync<TradeAcceptResponse>(Ct);

        Assert.Equal("accepted", accepted.Offer.State);
        Assert.Equal("wood", accepted.ToAcceptor.CargoResource);
        Assert.Equal(200, accepted.ToAcceptor.CargoAmount);
        Assert.Equal("iron", accepted.ToPoster.CargoResource);
        Assert.Equal(100, accepted.ToPoster.CargoAmount);
        Assert.False(accepted.ToAcceptor.Delivered);

        // Adjacent settlements at the cart's 6 hex/h speed arrive in well
        // under a game-hour; two hours is a generous margin.
        _factory.Time.Advance(TimeSpan.FromHours(2));

        SetOwner(client, acceptorOwnerId);
        var acceptorShipments = await client.GetFromJsonAsync<List<ShipmentResponse>>(
            $"/api/v1/settlements/{acceptor.Id}/shipments", ApiFixture.StrictJson, Ct);
        Assert.Contains(acceptorShipments!, s => s.Id == accepted.ToAcceptor.Id && s.Delivered);

        SetOwner(client, posterOwnerId);
        var posterShipments = await client.GetFromJsonAsync<List<ShipmentResponse>>(
            $"/api/v1/settlements/{poster.Id}/shipments", ApiFixture.StrictJson, Ct);
        Assert.Contains(posterShipments!, s => s.Id == accepted.ToPoster.Id && s.Delivered);

        var acceptorAfter = await GetSettlementAsync(client, acceptor.Id, acceptorOwnerId);
        var posterAfter = await GetSettlementAsync(client, poster.Id, posterOwnerId);

        Assert.True(acceptorAfter!.Resources.Stock.Wood >= acceptorBefore!.Resources.Stock.Wood + 199);
        Assert.True(posterAfter!.Resources.Stock.Iron >= posterBefore!.Resources.Stock.Iron + 99);

        var offerState = (await ReadOffersAsync(poster.Id)).Single(o => o.Id == posted.Id).State;
        Assert.Equal("Delivered", offerState);

        var reportCount = await WithDbAsync(db => db.TradeReports.CountAsync(r => r.OfferId == posted.Id, Ct));
        Assert.Equal(1, reportCount);
    }

    [Fact]
    public async Task Completed_trade_report_is_visible_to_both_settlements()
    {
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (acceptor, acceptorOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false),
            Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);

        SetOwner(client, acceptorOwnerId);
        var acceptResponse = await client.PostJsonAsync(
            $"/api/v1/trade-offers/{posted.Id}/accept",
            new AcceptTradeOfferRequest(acceptor.Id),
            Ct);
        Assert.Equal(HttpStatusCode.OK, acceptResponse.StatusCode);

        // Adjacent settlements at the cart's 6 hex/h speed arrive in well
        // under a game-hour; two hours is a generous margin.
        _factory.Time.Advance(TimeSpan.FromHours(2));

        // Settling deliveries is lazy, keyed off a read against the
        // arriving settlement — touch both settlements' shipments first so
        // TryCompleteOfferAsync has written the report before we ask for it.
        SetOwner(client, acceptorOwnerId);
        await client.GetFromJsonAsync<List<ShipmentResponse>>(
            $"/api/v1/settlements/{acceptor.Id}/shipments", ApiFixture.StrictJson, Ct);
        SetOwner(client, posterOwnerId);
        await client.GetFromJsonAsync<List<ShipmentResponse>>(
            $"/api/v1/settlements/{poster.Id}/shipments", ApiFixture.StrictJson, Ct);

        var posterReports = await client.GetFromJsonAsync<List<TradeReportResponse>>(
            $"/api/v1/worlds/{worldId}/trade-reports", ApiFixture.StrictJson, Ct);
        SetOwner(client, acceptorOwnerId);
        var acceptorReports = await client.GetFromJsonAsync<List<TradeReportResponse>>(
            $"/api/v1/worlds/{worldId}/trade-reports", ApiFixture.StrictJson, Ct);

        var posterReport = Assert.Single(posterReports!, r => r.OfferId == posted.Id);
        var acceptorReport = Assert.Single(acceptorReports!, r => r.OfferId == posted.Id);

        Assert.Equal(posterReport.Id, acceptorReport.Id);
        Assert.Equal(poster.Id, posterReport.PosterSettlementId);
        Assert.Equal(acceptor.Id, posterReport.AcceptorSettlementId);
        Assert.Equal("wood", posterReport.OfferedResource);
        Assert.Equal(200, posterReport.OfferedAmount);
        Assert.Equal("iron", posterReport.RequestedResource);
        Assert.Equal(100, posterReport.RequestedAmount);
        Assert.False(posterReport.GuildTrade);
    }

    // ------------------------------------------------------------ push events

    [Fact]
    public async Task Posting_cancelling_and_accepting_an_offer_tell_both_parties_and_the_board()
    {
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (acceptor, acceptorOwnerId) = await FoundAdjacentAsync(client, worldId, poster);

        SetOwner(client, posterOwnerId);
        _factory.Events.Clear();
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false), Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);
        Assert.Contains(PushKind.Trade, _factory.Events.KindsFor(worldId, posterOwnerId));
        Assert.Contains(PushKind.Settlement, _factory.Events.KindsFor(worldId, posterOwnerId));
        Assert.Contains(PushKind.Trade, _factory.Events.BroadcastsIn(worldId));

        _factory.Events.Clear();
        (await client.PostJsonAsync($"/api/v1/trade-offers/{posted.Id}/cancel", new CancelTradeOfferRequest(poster.Id), Ct)).EnsureSuccessStatusCode();
        Assert.Contains(PushKind.Trade, _factory.Events.KindsFor(worldId, posterOwnerId));
        Assert.Contains(PushKind.Settlement, _factory.Events.KindsFor(worldId, posterOwnerId));
        Assert.Contains(PushKind.Trade, _factory.Events.BroadcastsIn(worldId));

        var second = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false), Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);
        SetOwner(client, acceptorOwnerId);
        _factory.Events.Clear();
        (await client.PostJsonAsync($"/api/v1/trade-offers/{second.Id}/accept", new AcceptTradeOfferRequest(acceptor.Id), Ct)).EnsureSuccessStatusCode();
        foreach (var owner in new[] { posterOwnerId, acceptorOwnerId })
        {
            Assert.Contains(PushKind.Trade, _factory.Events.KindsFor(worldId, owner));
            Assert.Contains(PushKind.Settlement, _factory.Events.KindsFor(worldId, owner));
        }
    }

    [Fact]
    public async Task A_delivery_and_the_trade_report_it_completes_tell_both_parties()
    {
        using var client = Client();
        var (worldId, poster, posterOwnerId) = await FoundAsync(client);
        var (acceptor, acceptorOwnerId) = await FoundAdjacentAsync(client, worldId, poster);
        SetOwner(client, posterOwnerId);
        var posted = await (await client.PostJsonAsync(
            $"/api/v1/settlements/{poster.Id}/trade-offers",
            new PostTradeOfferRequest("wood", 200, "iron", 100, GuildOnly: false), Ct)).ReadStrictAsync<TradeOfferResponse>(Ct);
        SetOwner(client, acceptorOwnerId);
        (await client.PostJsonAsync($"/api/v1/trade-offers/{posted.Id}/accept", new AcceptTradeOfferRequest(acceptor.Id), Ct)).EnsureSuccessStatusCode();
        _factory.Time.Advance(TimeSpan.FromDays(1));
        _factory.Events.Clear();

        SetOwner(client, posterOwnerId);
        (await client.GetAsync($"/api/v1/settlements/{poster.Id}/shipments", Ct)).EnsureSuccessStatusCode();
        SetOwner(client, acceptorOwnerId);
        (await client.GetAsync($"/api/v1/settlements/{acceptor.Id}/shipments", Ct)).EnsureSuccessStatusCode();

        foreach (var owner in new[] { posterOwnerId, acceptorOwnerId })
        {
            var kinds = _factory.Events.KindsFor(worldId, owner);
            Assert.Contains(PushKind.Trade, kinds);
            Assert.Contains(PushKind.Settlement, kinds);
            Assert.Contains(PushKind.Reports, kinds);
        }
    }
}
