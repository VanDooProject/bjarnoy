using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The lazy model end to end: through HTTP, the EF model and a real database,
/// with the clock under the test's control.
/// </summary>
public sealed class SettlementEndpointsTests : IAsyncLifetime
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

    /// <summary>This suite's one client-local id — see FoundAsync's own X-Owner-Id remark.</summary>
    private const string OwnerId = "ulf-player";

    /// <summary>
    /// Creates a world and founds a settlement on its first usable plot.
    /// Also sets <paramref name="client"/>'s default <c>X-Owner-Id</c> header
    /// to <see cref="OwnerId"/> — the id the settlement was just founded
    /// under — so every other test in this file that goes on to mutate the
    /// settlement (build, train) needs no ownership boilerplate of its own;
    /// see SettlementOwnershipEndpointFilter. Tests that specifically probe
    /// the ownership boundary (the "ownership" region below) override or
    /// remove this header themselves afterwards.
    /// </summary>
    private async Task<(Guid WorldId, SettlementResponse Settlement)> FoundAsync(
        HttpClient client, int seed = 21, int radius = 60)
    {
        var world = await _factory.CreateWorldAsync(Unique("w"), seed, radius, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);

        var island = islands!.First(i => i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Bjornstad", "Ulf", OwnerId),
            Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);

        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", OwnerId);

        return (world.Id, await response.ReadStrictAsync<SettlementResponse>(Ct));
    }

    private Task<SettlementResponse?> GetAsync(HttpClient client, Guid id) =>
        client.GetFromJsonAsync<SettlementResponse>(
            $"/api/v1/settlements/{id}", ApiFixture.StrictJson, Ct);

    [Fact]
    public async Task Founding_a_settlement_gives_it_a_longhouse_and_a_starting_stock()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        Assert.Equal("Bjornstad", settlement.Name);
        Assert.Equal(1, settlement.LonghouseLevel);
        Assert.Contains(settlement.Buildings, b => b.Type == "longhouse" && b.Level == 1);
        Assert.True(settlement.Resources.Stock.Wood > 0);
        Assert.True(settlement.Resources.RatePerHour.Wood > 0);
        Assert.Empty(settlement.Queue);
        Assert.True(settlement.World.Running);
    }

    [Fact]
    public async Task A_plot_that_is_not_a_start_position_is_refused()
    {
        using var client = Client();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 0);

        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, 9999, 9999, "Nowhere", "Ulf", "ulf-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task A_stored_start_position_on_a_river_hex_cannot_be_founded_on()
    {
        // Worlds generated before the generator skipped rivers keep such plots in islands.StartPositions; founding
        // there leaves every land dispatch without a way home, so the founding path filters them out.
        using var client = Client();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);
        var islands = await client.GetFullIslandsAsync(world.Id, Ct);
        var island = islands!.First(i => i.StartPositions.Count > 1);
        var onRiver = island.StartPositions[0];
        var dry = island.StartPositions[1];

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var entity = await db.Islands.SingleAsync(i => i.Id == island.Id, Ct);
            entity.RiverTiles = [.. entity.RiverTiles, new RiverTileRecord(onRiver.Q, onRiver.R, 0, [], null, 0)];
            await db.SaveChangesAsync(Ct);
        }

        var refused = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, onRiver.Q, onRiver.R, "Wetstead", "Ulf", OwnerId),
            Ct);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("NotAStartPosition", await refused.RejectionAsync(Ct));

        var accepted = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(island.Id, dry.Q, dry.R, "Drystead", "Ulf", OwnerId),
            Ct);
        Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
    }

    [Fact]
    public async Task The_same_plot_cannot_be_founded_twice()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        var island = islands!.First(i => i.Id == settlement.IslandId);

        var again = await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(island.Id, settlement.Q, settlement.R, "Grimhold", "Sigrid", "sigrid-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        // The frontend picks its reaction off this field, not the 409
        // status alone (see LandingView.vue's foundHere) — PlotTaken means
        // "someone beat you here, try another plot", not "you already have
        // a settlement".
        Assert.Equal("PlotTaken", await again.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_player_cannot_found_a_second_settlement_in_the_same_world()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        // A different island's start position: still a legal plot on its own,
        // so only the per-player rule (checked ahead of spacing) can refuse it.
        var island = islands!.First(i => i.Id != settlement.IslandId && i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        // Same OwnerId as the settlement FoundAsync already created ("ulf-player"),
        // a different name and a different, otherwise-perfectly-legal plot.
        var again = await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Second realm", "Ulf", "ulf-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        // Distinguishes this from PlotTaken/TooCloseToNeighbour: this is the
        // one rejection where the frontend should navigate the player to
        // their existing settlement instead of retrying on the landing page.
        Assert.Equal("AlreadyFounded", await again.RejectionAsync(Ct));

        var list = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements", ApiFixture.StrictJson, Ct);
        Assert.Single(list!);
    }

    [Fact]
    public async Task A_different_player_can_found_alongside_an_existing_settlement()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        var islands = await client.GetFullIslandsAsync(worldId, Ct);
        // A different island entirely, so this can never collide with the
        // spacing rule — only the per-player uniqueness this test targets.
        var island = islands!.First(i => i.Id != settlement.IslandId && i.StartPositions.Count > 0);
        var plot = island.StartPositions[0];

        var again = await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(island.Id, plot.Q, plot.R, "Second realm", "Sigrid", "sigrid-player"),
            Ct);

        Assert.Equal(HttpStatusCode.Created, again.StatusCode);
    }

    /// <summary>
    /// Regression coverage for the fix scoping <c>MinimumSpacing</c> to the
    /// same island: raising that constant to cover the worst-case border
    /// overlap (two max-level longhouses — see <c>Settlement.MaxClaimRadius</c>)
    /// used to reject foundings on two separate, unrelated islands purely
    /// because their start positions happened to be within that many hexes
    /// of each other — even though separate islands are always divided by
    /// open sea and their claim discs can never overlap any real land.
    /// </summary>
    [Fact]
    public async Task Spacing_is_enforced_within_an_island_but_never_across_separate_islands()
    {
        using var client = Client();
        // Compact seed 31 (found by scanning seeds 1-300 after the island-density change): has an island with two
        // start positions closer than MinimumSpacing and a second island with a
        // start position that close to the first — the cross-island case below.
        var world = await _factory.CreateWorldAsync(Unique("w"), 31, 300, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);

        // Two start positions on the very same island, closer together than
        // MinimumSpacing — with an island's start positions this dense
        // (FindStartPositions places one on every qualifying grass hex),
        // any pair within a real island is essentially guaranteed to have
        // at least one such pair.
        (Guid IslandId, TileCoordinate First, TileCoordinate Second)? sameIsland = null;
        foreach (var island in islands!)
        {
            for (var i = 0; i < island.StartPositions.Count && sameIsland is null; i++)
            {
                for (var j = i + 1; j < island.StartPositions.Count; j++)
                {
                    var a = new HexCoord(island.StartPositions[i].Q, island.StartPositions[i].R);
                    var b = new HexCoord(island.StartPositions[j].Q, island.StartPositions[j].R);
                    if (a.DistanceTo(b) < SettlementService.MinimumSpacing)
                    {
                        sameIsland = (island.Id, island.StartPositions[i], island.StartPositions[j]);
                        break;
                    }
                }
            }

            if (sameIsland is not null)
            {
                break;
            }
        }

        Assert.True(sameIsland is not null, "Compact seed 31 no longer has an island dense enough to exercise same-island spacing.");
        var (islandId, first, second) = sameIsland!.Value;

        var founded = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, first.Q, first.R, "First realm", "Ulf", Unique("owner")),
            Ct);
        Assert.Equal(HttpStatusCode.Created, founded.StatusCode);

        var rejected = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, second.Q, second.R, "Second realm", "Sigrid", Unique("owner")),
            Ct);
        Assert.Equal(HttpStatusCode.Conflict, rejected.StatusCode);
        Assert.Equal("TooCloseToNeighbour", await rejected.RejectionAsync(Ct));

        // A start position on a *different* island, just as close to the
        // first settlement by raw hex distance, must still found cleanly.
        var firstCentre = new HexCoord(first.Q, first.R);
        (Guid IslandId, TileCoordinate Plot)? crossIsland = null;
        foreach (var island in islands.Where(i => i.Id != islandId))
        {
            var close = island.StartPositions.FirstOrDefault(
                p => new HexCoord(p.Q, p.R).DistanceTo(firstCentre) < SettlementService.MinimumSpacing);
            if (close is not null)
            {
                crossIsland = (island.Id, close);
                break;
            }
        }

        Assert.True(crossIsland is not null, "Compact seed 31 no longer has two islands close enough to exercise cross-island spacing.");
        var (crossIslandId, crossPlot) = crossIsland!.Value;

        var crossFounded = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(crossIslandId, crossPlot.Q, crossPlot.R, "Third realm", "Astrid", Unique("owner")),
            Ct);
        Assert.Equal(HttpStatusCode.Created, crossFounded.StatusCode);
    }

    /// <summary>
    /// Regression coverage for <c>FoundAsync</c>'s two-phase spacing check
    /// (<c>SettlementService.MinimumSpacing</c>/<c>FoundingSafetyMargin</c>):
    /// phase 1 alone (a cheap, longhouse-only centre-to-centre distance
    /// filter) cannot see a chain of Towers that has pushed a neighbour's
    /// *real* claimed territory out past that fixed radius — only phase 2,
    /// which reads the neighbour's actual current buildings live via
    /// <see cref="Settlement.ClaimDiscsFor"/>, can. This plants a short chain
    /// of max-level towers directly via <c>SettlementEntity.ApplyDomain</c>
    /// (the same reconciliation <c>SettlementService</c> itself writes
    /// through) rather than driving them through the real build queue —
    /// chaining placement itself is already covered, terrain-free and DB-free,
    /// by <c>SettlementTests.cs</c>'s own domain-level test; this one is
    /// purely about whether <c>FoundAsync</c> actually consults that live
    /// state instead of trusting the static distance constant alone.
    /// </summary>
    [Fact]
    public async Task A_founding_attempt_beyond_the_cheap_spacing_filter_is_still_rejected_by_the_live_phase_two_check()
    {
        using var client = Client();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);

        // Two start positions on the same island, far enough apart that the
        // cheap phase-1 filter (MinimumSpacing, longhouse-only) alone would
        // let the second one through — this is exactly the case phase 1 by
        // itself cannot catch. Islands are large enough (seed 21/radius 60)
        // that at least one has start positions spanning this far.
        (Guid IslandId, TileCoordinate Centre, TileCoordinate Candidate)? pair = null;
        foreach (var island in islands!)
        {
            for (var i = 0; i < island.StartPositions.Count && pair is null; i++)
            {
                for (var j = i + 1; j < island.StartPositions.Count; j++)
                {
                    var a = new HexCoord(island.StartPositions[i].Q, island.StartPositions[i].R);
                    var b = new HexCoord(island.StartPositions[j].Q, island.StartPositions[j].R);
                    if (a.DistanceTo(b) >= SettlementService.MinimumSpacing)
                    {
                        pair = (island.Id, island.StartPositions[i], island.StartPositions[j]);
                        break;
                    }
                }
            }

            if (pair is not null)
            {
                break;
            }
        }

        Assert.True(pair is not null, "Seed 21/radius 60 no longer has an island with two start positions at least MinimumSpacing apart to exercise this.");
        var (islandId, centrePlot, candidatePlot) = pair!.Value;
        var centre = new HexCoord(centrePlot.Q, centrePlot.R);
        var candidateCoord = new HexCoord(candidatePlot.Q, candidatePlot.R);

        var founding = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, centrePlot.Q, centrePlot.R, "Bjornstad", "Ulf", Unique("owner")),
            Ct);
        Assert.Equal(HttpStatusCode.Created, founding.StatusCode);
        var settlement = await founding.ReadStrictAsync<SettlementResponse>(Ct);

        // Plant a short chain of max-level towers directly on the entity,
        // stepping from centre toward the candidate, each landing within the
        // last one's own satellite disc — this is what a player's real,
        // already-standing buildings could look like; FoundAsync must read
        // exactly this, not just the centre.
        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var dbContext = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var entity = await dbContext.Settlements
                .Include(s => s.Buildings)
                .FirstAsync(s => s.Id == settlement.Id, Ct);
            var domain = entity.ToDomain();

            var line = HexLine(centre, candidateCoord);
            // Each tower stands inside the previous one's disc (a level-5 tower claims 5 rings; the first stands within the founding
            // longhouse's own radius of 2), so the whole chain is connected and claims (the chain rule).
            var towerCoords = Enumerable.Range(0, line.Length)
                .Select(step => 2 + (step * 4))
                .TakeWhile(index => index < line.Length - 1)
                .Select(index => line[index])
                .ToList();

            domain = domain with
            {
                Buildings =
                [
                    .. domain.Buildings.Where(b => b.Type != BuildingType.Tower),
                    .. towerCoords.Select(c => new PlacedBuilding(c, BuildingType.Tower, BuildingCatalogue.MaxLevelFor(BuildingType.Tower))),
                ],
            };
            entity.ApplyDomain(domain);
            await dbContext.SaveChangesAsync(Ct);
        }

        var founded = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(islandId, candidateCoord.Q, candidateCoord.R, "Too close after all", "Astrid", Unique("owner")),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, founded.StatusCode);
        Assert.Equal("TooCloseToNeighbour", await founded.RejectionAsync(Ct));
    }

    /// <summary>Standard cube-coordinate hex line: the sequence of hexes from <paramref name="a"/> to <paramref name="b"/> inclusive, one per step of their real hex distance.</summary>
    private static HexCoord[] HexLine(HexCoord a, HexCoord b)
    {
        var steps = a.DistanceTo(b);
        var result = new HexCoord[steps + 1];
        for (var i = 0; i <= steps; i++)
        {
            var t = steps == 0 ? 0.0 : (double)i / steps;
            result[i] = CubeRound(
                a.Q + ((b.Q - a.Q) * t),
                a.S + ((b.S - a.S) * t),
                a.R + ((b.R - a.R) * t));
        }

        return result;
    }

    private static HexCoord CubeRound(double x, double y, double z)
    {
        double rx = Math.Round(x), ry = Math.Round(y), rz = Math.Round(z);
        var xDiff = Math.Abs(rx - x);
        var yDiff = Math.Abs(ry - y);
        var zDiff = Math.Abs(rz - z);

        if (xDiff > yDiff && xDiff > zDiff)
        {
            rx = -ry - rz;
        }
        else if (yDiff > zDiff)
        {
            ry = -rx - rz;
        }
        else
        {
            rz = -rx - ry;
        }

        return new HexCoord((int)rx, (int)rz);
    }

    [Fact]
    public async Task Resources_accrue_between_reads_with_nothing_running_in_between()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var before = settlement.Resources.Stock.Food;
        var rate = settlement.Resources.RatePerHour.Food;

        // A new settlement starts 50 below its storage capacity
        // (BuildingCatalogue.FoundingStock), so the wait stays short enough
        // that production doesn't reach the cap.
        _factory.Time.Advance(TimeSpan.FromHours(3));
        var later = await GetAsync(client, settlement.Id);

        // No worker ran, no tick fired: three hours of production is simply what
        // the timestamp implies.
        Assert.Equal(before + (rate * 3), later!.Resources.Stock.Food, 0);
    }

    [Fact]
    public async Task Reading_a_settlement_with_nothing_due_does_not_write_to_the_database()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var settledAt = await ReadSettledAtAsync(settlement.Id);

        _factory.Time.Advance(TimeSpan.FromHours(3));
        await GetAsync(client, settlement.Id);
        await GetAsync(client, settlement.Id);

        // The stock is only written when it changes. Three hours of accrual and
        // two reads must leave the stored row exactly as it was.
        Assert.Equal(settledAt, await ReadSettledAtAsync(settlement.Id));
    }

    [Fact]
    public async Task A_queued_build_completes_by_clock_on_the_next_read()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var queued = await QueueFarmAsync(client, settlement);
        Assert.NotNull(queued);

        var duringBuild = await GetAsync(client, settlement.Id);
        Assert.Single(duringBuild!.Queue);
        // Issue #97: a brand-new building already stakes its level-0
        // foundation the instant it's queued, not just once it completes.
        Assert.Contains(duringBuild.Buildings, b => b.Type == "reindeerherder" && b.Level == 0);

        _factory.Time.Advance(TimeSpan.FromHours(2));
        var afterBuild = await GetAsync(client, settlement.Id);

        Assert.Empty(afterBuild!.Queue);
        Assert.Contains(afterBuild.Buildings, b => b.Type == "reindeerherder" && b.Level == 1);
        Assert.True(afterBuild.Resources.RatePerHour.Food > settlement.Resources.RatePerHour.Food);
    }

    [Fact]
    public async Task Queueing_a_build_charges_for_it_immediately()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var before = settlement.Resources.Stock.Wood;

        Assert.NotNull(await QueueFarmAsync(client, settlement));

        var after = await GetAsync(client, settlement.Id);
        Assert.True(after!.Resources.Stock.Wood < before);
    }

    [Fact]
    public async Task A_freshly_queued_building_already_shows_as_a_level_zero_foundation()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var order = await QueueFarmAsync(client, settlement);
        Assert.NotNull(order);

        var after = await GetAsync(client, settlement.Id);
        Assert.Contains(
            after!.Buildings, b => b.Q == order!.Q && b.R == order.R && b.Type == "reindeerherder" && b.Level == 0);
    }

    [Fact]
    public async Task Cancelling_a_new_buildings_order_refunds_it_and_clears_the_foundation()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var before = settlement.Resources.Stock.Wood;

        var order = await QueueFarmAsync(client, settlement);
        Assert.NotNull(order);

        var response = await client.PostAsync(
            $"/api/v1/settlements/{settlement.Id}/builds/{order!.Id}/cancel", content: null, Ct);
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);

        var after = await GetAsync(client, settlement.Id);
        Assert.Empty(after!.Queue);
        Assert.DoesNotContain(after.Buildings, b => b.Q == order.Q && b.R == order.R);
        Assert.Equal(before, after.Resources.Stock.Wood, 0);
    }

    [Fact]
    public async Task Cancelling_an_unknown_order_is_a_404()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var response = await client.PostAsync(
            $"/api/v1/settlements/{settlement.Id}/builds/{Guid.CreateVersion7()}/cancel", content: null, Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    /// <summary>The settlement's six neighbour hexes, in the same fixed order <see cref="QueueFarmAsync"/> walks.</summary>
    private static readonly (int Dq, int Dr)[] NeighbourOffsets =
        [(1, 0), (0, 1), (-1, 1), (1, -1), (-1, 0), (0, -1)];

    private Task<HttpResponseMessage> QueueFarmAtAsync(HttpClient client, Guid settlementId, int q, int r) =>
        client.PostJsonAsync(
            $"/api/v1/settlements/{settlementId}/builds", new QueueBuildRequest("reindeerherder", q, r), Ct);

    /// <summary>
    /// Level-1-buildable building types spanning grass, forest and mountain —
    /// tried in order per hex, so <see cref="QueueDistinctFarmsAsync"/> finds
    /// a legal build regardless of which land terrain the world happened to
    /// generate at that neighbour (a settlement's six neighbours are rarely
    /// all grass). Tower is deliberately excluded — it needs longhouse level
    /// 2, which these level-1 fixtures never have.
    /// </summary>
    private static readonly string[] AnyLevel1Building = ["reindeerherder", "lumberjack", "quarry", "storagehouse"];

    /// <summary>
    /// Queues one legal building on <paramref name="count"/> distinct
    /// neighbour hexes, walking <see cref="NeighbourOffsets"/> and, per hex,
    /// <see cref="AnyLevel1Building"/> — so this succeeds regardless of the
    /// mix of terrain the world happened to generate around the settlement.
    /// Fails the test outright if the world can't offer <paramref name="count"/>
    /// legal neighbours to queue on at all. Every returned order still counts
    /// as one construction slot (every building here has the catalogue's
    /// default <c>SlotCost</c> of 1), so it is interchangeable with a Farm for
    /// every assertion these tests make except the building type itself.
    /// </summary>
    /// <param name="alreadyUsed">
    /// Hexes to skip — a running set the caller owns and this method adds
    /// every newly-queued hex to, so a second call picks up where the first
    /// left off instead of re-walking (and re-rejecting on) hexes already
    /// queued.
    /// </param>
    private async Task<List<BuildOrderResponse>> QueueDistinctFarmsAsync(
        HttpClient client, SettlementResponse settlement, int count, HashSet<(int, int)> alreadyUsed)
    {
        var orders = new List<BuildOrderResponse>();
        foreach (var (dq, dr) in NeighbourOffsets)
        {
            if (orders.Count >= count)
            {
                break;
            }

            var q = settlement.Q + dq;
            var r = settlement.R + dr;
            if (!alreadyUsed.Add((q, r)))
            {
                continue;
            }

            foreach (var building in AnyLevel1Building)
            {
                var response = await client.PostJsonAsync(
                    $"/api/v1/settlements/{settlement.Id}/builds", new QueueBuildRequest(building, q, r), Ct);
                if (response.StatusCode == HttpStatusCode.Accepted)
                {
                    orders.Add(await response.ReadStrictAsync<BuildOrderResponse>(Ct));
                    break;
                }
            }
        }

        Assert.True(orders.Count == count, $"expected {count} legal neighbour hexes, only queued {orders.Count}");
        return orders;
    }

    /// <summary>
    /// Registers a fresh account claiming <paramref name="ownerId"/>'s
    /// already-founded settlement (via <c>ExistingOwnerId</c> — mirrors
    /// <c>AuthService.RegisterAsync</c>'s remarks), marks it premium directly
    /// in the DB (the same shortcut <c>AdminUserEndpointsTests.CreateAdminAsync</c>
    /// takes for <c>Role</c>, rather than going through the admin premium
    /// endpoint), and returns a client authorized as that account.
    /// </summary>
    private Task<HttpClient> MakePremiumAsync(string ownerId) => MakeAccountAsync(ownerId, premium: true, extraQueueSlots: 0);

    /// <summary>
    /// <see cref="MakePremiumAsync"/>'s account setup with the premium flag and the admin-granted
    /// <see cref="UserEntity.ExtraQueueSlots"/> as parameters (set directly in the DB, like the premium flag).
    /// </summary>
    private async Task<HttpClient> MakeAccountAsync(string ownerId, bool premium, int extraQueueSlots)
    {
        var client = _factory.CreateClient();
        var userName = Unique("premium");
        var registered = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse-battery", ownerId), Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        var auth = await registered.ReadStrictAsync<AuthResponse>(Ct);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var user = await db.Users.SingleAsync(u => u.Id == auth.User.Id, Ct);
            user.IsPremium = premium;
            user.ExtraQueueSlots = extraQueueSlots;
            await db.SaveChangesAsync(Ct);
        }

        var loggedIn = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, loggedIn.StatusCode);
        var token = (await loggedIn.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;

        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    /// <summary>
    /// Issue #158: a non-premium (here, still-anonymous) settlement has two
    /// construction slots at longhouse level 1 and no waiting-queue room at
    /// all — a third simultaneous build is refused 409/NoFreeSlot rather than
    /// silently queueing.
    /// </summary>
    [Fact]
    public async Task Non_premium_settlement_gets_409_NoFreeSlot_past_its_construction_slots()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var usedHexes = new HashSet<(int, int)>();

        await QueueDistinctFarmsAsync(client, settlement, count: 2, usedHexes);

        // Both slots are now full — any legal-terrain building on any
        // remaining hex must be refused NoFreeSlot, not merely rejected for
        // an unrelated reason. Try every candidate building per remaining
        // hex until one actually clears terrain, so this doesn't depend on
        // which specific land terrain the world generated at that neighbour.
        string? overflowRejection = null;
        foreach (var (dq, dr) in NeighbourOffsets)
        {
            var q = settlement.Q + dq;
            var r = settlement.R + dr;
            if (usedHexes.Contains((q, r)))
            {
                continue;
            }

            foreach (var building in AnyLevel1Building)
            {
                var response = await client.PostJsonAsync(
                    $"/api/v1/settlements/{settlement.Id}/builds", new QueueBuildRequest(building, q, r), Ct);
                var rejection = await response.RejectionAsync(Ct);
                if (rejection != "TerrainNotAllowed")
                {
                    overflowRejection = rejection;
                    break;
                }
            }

            if (overflowRejection is not null)
            {
                break;
            }
        }

        Assert.Equal("NoFreeSlot", overflowRejection);
    }

    /// <summary>
    /// Issue #158: the same third build a non-premium settlement gets refused
    /// for is accepted as a <em>waiting</em> order for a premium one — its
    /// cost is reserved (visible in <c>Resources.Reserved</c>/
    /// <c>Construction.WaitingOrders</c>) without being deducted from stock.
    /// </summary>
    [Fact]
    public async Task Premium_settlement_queues_a_third_build_as_waiting_with_reserved_resources()
    {
        using var anon = Client();
        var (_, settlement) = await FoundAsync(anon);

        using var client = await MakePremiumAsync(OwnerId);
        var usedHexes = new HashSet<(int, int)>();

        await QueueDistinctFarmsAsync(client, settlement, count: 2, usedHexes);

        var before = await GetAsync(client, settlement.Id);
        Assert.Equal(0, before!.Resources.Reserved.Wood);

        var third = await QueueDistinctFarmsAsync(client, settlement, count: 1, usedHexes);
        var thirdOrder = third[0];
        Assert.Equal("waiting", thirdOrder.State);
        Assert.Null(thirdOrder.CompletesAtGameTime);

        var after = await GetAsync(client, settlement.Id);
        Assert.Equal(1, after!.Construction.WaitingOrders);
        Assert.Equal(3, after.Construction.MaxWaitingOrders); // Settlement.MinWaitingOrders (2 slots at longhouse level 1)
        Assert.True(after.Resources.Reserved.Wood > 0);
        Assert.Equal(after.Resources.Stock.Wood - after.Resources.Reserved.Wood, after.Resources.Available.Wood, 0);
    }

    /// <summary>
    /// A non-premium account with one admin-granted extra queue slot gets a waiting-queue depth of exactly that one:
    /// the third build is accepted as waiting instead of 409/NoFreeSlot.
    /// </summary>
    [Fact]
    public async Task Non_premium_account_with_one_extra_queue_slot_queues_a_third_build_as_waiting()
    {
        using var anon = Client();
        var (_, settlement) = await FoundAsync(anon);

        using var client = await MakeAccountAsync(OwnerId, premium: false, extraQueueSlots: 1);
        var usedHexes = new HashSet<(int, int)>();

        await QueueDistinctFarmsAsync(client, settlement, count: 2, usedHexes);
        var third = await QueueDistinctFarmsAsync(client, settlement, count: 1, usedHexes);
        Assert.Equal("waiting", third[0].State);

        var after = await GetAsync(client, settlement.Id);
        Assert.Equal(1, after!.Construction.MaxWaitingOrders);
        Assert.Equal(1, after.Construction.WaitingOrders);
    }

    /// <summary>A premium account's extra queue slots add to the premium depth, max(3, slots) + extra.</summary>
    [Fact]
    public async Task Premium_account_with_extra_queue_slots_gets_the_premium_depth_plus_the_extra()
    {
        using var anon = Client();
        var (_, settlement) = await FoundAsync(anon);

        using var client = await MakeAccountAsync(OwnerId, premium: true, extraQueueSlots: 2);

        var after = await GetAsync(client, settlement.Id);
        Assert.Equal(5, after!.Construction.MaxWaitingOrders); // max(3, 2 slots at longhouse level 1) + 2
    }

    /// <summary>Cancelling a still-waiting order drops it with no refund (nothing was ever deducted) and it disappears from the queue.</summary>
    [Fact]
    public async Task Cancelling_a_waiting_order_drops_it_with_no_refund()
    {
        using var anon = Client();
        var (_, settlement) = await FoundAsync(anon);

        using var client = await MakePremiumAsync(OwnerId);
        var usedHexes = new HashSet<(int, int)>();

        await QueueDistinctFarmsAsync(client, settlement, count: 2, usedHexes);
        var thirdOrder = (await QueueDistinctFarmsAsync(client, settlement, count: 1, usedHexes))[0];

        var beforeCancel = await GetAsync(client, settlement.Id);
        var stockBefore = beforeCancel!.Resources.Stock.Wood;

        var cancelResponse = await client.PostAsync(
            $"/api/v1/settlements/{settlement.Id}/builds/{thirdOrder.Id}/cancel", content: null, Ct);
        Assert.Equal(HttpStatusCode.NoContent, cancelResponse.StatusCode);

        var after = await GetAsync(client, settlement.Id);
        Assert.DoesNotContain(after!.Queue, o => o.Id == thirdOrder.Id);
        Assert.Equal(0, after.Construction.WaitingOrders);
        Assert.Equal(stockBefore, after.Resources.Stock.Wood, 0);
    }

    /// <summary>Stage 1d ships gated off (MaxOrdersPerHex 1) — a second order on an already-queued hex is still refused, premium or not.</summary>
    [Fact]
    public async Task A_second_order_on_one_hex_is_still_refused_even_for_a_premium_settlement()
    {
        using var anon = Client();
        var (_, settlement) = await FoundAsync(anon);
        using var client = await MakePremiumAsync(OwnerId);

        var first = (await QueueDistinctFarmsAsync(client, settlement, count: 1, []))[0];

        var second = await QueueFarmAtAsync(client, settlement.Id, first.Q, first.R);
        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Equal("AlreadyQueuedOnHex", await second.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_building_cannot_be_put_on_terrain_it_does_not_belong_on()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        // A start position is grass with no water within two hexes, so a quarry
        // (mountain only) can never be legal on the centre hex.
        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("quarry", settlement.Q, settlement.R),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task An_unknown_building_name_is_a_400()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("castle", settlement.Q, settlement.R),
            Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task An_unknown_settlement_is_a_404()
    {
        using var client = Client();

        var response = await client.GetAsync($"/api/v1/settlements/{Guid.CreateVersion7()}", Ct);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("settlement_not_found", await response.ErrorCodeAsync(Ct));
    }

    [Fact]
    public async Task The_building_catalogue_reports_costs_and_allowed_terrain()
    {
        using var client = Client();

        var catalogue = await client.GetFromJsonAsync<List<BuildingDefinitionResponse>>(
            "/api/v1/buildings?level=1", ApiFixture.StrictJson, Ct);

        Assert.NotNull(catalogue);
        var lumber = catalogue.Single(d => d.Type == "lumberjack");

        Assert.Equal(["forest"], lumber.AllowedTerrain);
        Assert.False(lumber.RequiresCoastalWater);
        Assert.True(lumber.Cost.Wood > 0);
        Assert.True(lumber.BuildSeconds > 0);
        Assert.True(lumber.ProductionPerHour.Wood > 0);

        var fishingHut = catalogue.Single(d => d.Type == "fishinghut");
        Assert.True(fishingHut.RequiresCoastalWater);
        Assert.Empty(fishingHut.AllowedTerrain);
    }

    [Fact]
    public async Task The_building_catalogue_reports_where_each_building_sits_in_the_ring_and_its_bog_and_river_rules()
    {
        using var client = Client();

        var catalogue = await client.GetFromJsonAsync<List<BuildingDefinitionResponse>>(
            "/api/v1/buildings?level=1", ApiFixture.StrictJson, Ct);

        Assert.NotNull(catalogue);
        BuildingDefinitionResponse Of(string type) => catalogue.Single(d => d.Type == type);

        Assert.Null(Of("longhouse").RingCategory);
        Assert.Equal("defense", Of("tower").RingCategory);
        Assert.Equal(["bog"], Of("tower").AlsoOnBogKinds);
        Assert.Equal("military", Of("smithy").RingCategory);
        Assert.Equal("resource", Of("fishinghut").RingCategory);
        Assert.Equal("religion", Of("shrineofnjord").RingCategory);
        Assert.Equal("ships", Of("harbour").RingCategory);
        Assert.Equal("ships", Of("shipyard").RingCategory);
        Assert.Equal(["grass"], Of("smithy").AllowedTerrain);
        Assert.Equal(["creek"], Of("hammerschmiede").RequiresBogKinds);
        Assert.Equal(["half", "inlet", "shore"], Of("fishinghut").LakeShoreKinds);
        Assert.Equal(["bend", "bend60", "straight"], Of("sawmill").RequiresRiverShapes);
        Assert.Equal(["loop"], Of("sawmill").ExcludedRiverVariants);
        Assert.Equal(["bend", "straight"], Of("cropmill").RequiresRiverShapes);
        Assert.True(Of("quarry").NewPlacementDisabled);
        Assert.False(Of("farm").NewPlacementDisabled);
        Assert.True(Of("palisade").AlsoOnCoastalWater);
        Assert.False(Of("palisadegate").AlsoOnCoastalWater);
        Assert.True(Of("fishinghut").AlsoOnInlandLakeShore);
        Assert.False(Of("farm").AlsoOnInlandLakeShore);
    }

    [Fact]
    public async Task The_building_catalogue_reports_cross_building_prerequisites()
    {
        using var client = Client();

        var levelOne = await client.GetFromJsonAsync<List<BuildingDefinitionResponse>>(
            "/api/v1/buildings?level=1", ApiFixture.StrictJson, Ct);

        Assert.NotNull(levelOne);
        Assert.Empty(levelOne.Single(d => d.Type == "lumberjack").Prerequisites);

        Assert.Equal(
            [new BuildingPrerequisiteResponse("fishinghut", 3)],
            levelOne.Single(d => d.Type == "harbour").Prerequisites);
        Assert.Equal(
            [new BuildingPrerequisiteResponse("harbour", 5)],
            levelOne.Single(d => d.Type == "shipyard").Prerequisites);
        Assert.Empty(levelOne.Single(d => d.Type == "storagehouse").Prerequisites);
        Assert.Equal(
            [new BuildingPrerequisiteResponse("smithy", 5)],
            levelOne.Single(d => d.Type == "shrineofthor").Prerequisites);
        Assert.Equal(
            [new BuildingPrerequisiteResponse("storagehouse", 25)],
            levelOne.Single(d => d.Type == "greatstorehouse").Prerequisites);

        // A soil-tagged prerequisite applies only on islands of that soil, and a soil-bound building names its soil.
        Assert.Equal(
            [new BuildingPrerequisiteResponse("cropmill", 5, "wheat"), new BuildingPrerequisiteResponse("pumpkinfarm", 15, "pumpkin")],
            levelOne.Single(d => d.Type == "shrineoffreyja").Prerequisites);
        Assert.Equal("wheat", levelOne.Single(d => d.Type == "cropmill").RequiredSoil);
        Assert.Equal("pumpkin", levelOne.Single(d => d.Type == "pumpkinfarm").RequiredSoil);
        Assert.Null(levelOne.Single(d => d.Type == "meadery").RequiredSoil);

        // Prerequisites gate placement, so they sit on level 1 only — the
        // Great Storehouse no longer carries its own on every level.
        var levelTwo = await client.GetFromJsonAsync<List<BuildingDefinitionResponse>>(
            "/api/v1/buildings?level=2", ApiFixture.StrictJson, Ct);

        Assert.NotNull(levelTwo);
        Assert.Empty(levelTwo.Single(d => d.Type == "harbour").Prerequisites);
        Assert.Empty(levelTwo.Single(d => d.Type == "greatstorehouse").Prerequisites);
    }

    [Fact]
    public async Task A_fishing_hut_can_be_built_on_coastal_water_and_reports_its_orientation()
    {
        using var client = Client();

        // Seed 1 is arbitrary — chosen only because (checked by inspection)
        // it has an island whose start position reaches coastal water within
        // 3 hexes, so a level-4 longhouse's claim (radius 1 + level/2) can
        // reach the shore without an excessive number of upgrades here.
        // Everything past that is found dynamically through the same API a
        // player would use, not hard-coded.
        var world = await _factory.CreateWorldAsync(Unique("w"), 1, 60, cancellationToken: Ct);

        var islands = await client.GetFullIslandsAsync(world.Id, Ct);

        TileCoordinate? start = null;
        HexCoord waterCoord = default;
        foreach (var island in islands!)
        {
            foreach (var candidate in island.StartPositions)
            {
                var chunk = await client.GetFromJsonAsync<TileChunkResponse>(
                    $"/api/v1/worlds/{world.Id}/tiles?qMin={candidate.Q - 3}&qMax={candidate.Q + 3}"
                    + $"&rMin={candidate.R - 3}&rMax={candidate.R + 3}",
                    ApiFixture.StrictJson, Ct);

                var candidateCentre = new HexCoord(candidate.Q, candidate.R);
                var water = chunk!.Tiles.FirstOrDefault(t =>
                    t.IsCoastalWater && candidateCentre.DistanceTo(new HexCoord(t.Q, t.R)) <= 3);

                if (water is not null)
                {
                    start = candidate;
                    waterCoord = new HexCoord(water.Q, water.R);
                    break;
                }
            }

            if (start is not null)
            {
                break;
            }
        }

        Assert.NotNull(start);
        var foundStart = start!;

        var founded = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(
                islands!.First(i => i.StartPositions.Contains(foundStart)).Id,
                foundStart.Q, foundStart.R, "Sjostad", "Ulf", OwnerId),
            Ct);
        Assert.Equal(HttpStatusCode.Created, founded.StatusCode);
        client.DefaultRequestHeaders.Add("X-Owner-Id", OwnerId);
        var settlement = await founded.ReadStrictAsync<SettlementResponse>(Ct);
        var centre = new HexCoord(settlement.Q, settlement.R);

        // Claim radius is 2 + longhouseLevel/2 — grow to level 4 (radius 4)
        // so the shore found above is actually reachable. Each level costs
        // more than the settlement can afford right away (cost grows faster
        // than a single longhouse's own production), so a rejected attempt
        // just means "not stocked up yet" — advance time and retry rather
        // than treating it as a failure, bounded so a real regression still
        // fails loudly instead of spinning.
        for (var attempt = 0; settlement.LonghouseLevel < 4; attempt++)
        {
            Assert.True(attempt < 40, $"longhouse stuck at level {settlement.LonghouseLevel} after {attempt} attempts");

            var upgrade = await client.PostJsonAsync(
                $"/api/v1/settlements/{settlement.Id}/builds",
                new QueueBuildRequest("longhouse", settlement.Q, settlement.R),
                Ct);

            if (upgrade.StatusCode == HttpStatusCode.Accepted)
            {
                _factory.Time.Advance(TimeSpan.FromHours(2));
            }
            else
            {
                // Still saving up for this level — wait longer and retry.
                _factory.Time.Advance(TimeSpan.FromHours(24));
            }

            settlement = (await GetAsync(client, settlement.Id))!;
        }

        Assert.True(centre.DistanceTo(waterCoord) <= settlement.ClaimRadius);

        HttpResponseMessage queued;
        var queueAttempt = 0;
        while (true)
        {
            Assert.True(queueAttempt++ < 20, "fishing hut never became affordable");

            queued = await client.PostJsonAsync(
                $"/api/v1/settlements/{settlement.Id}/builds",
                new QueueBuildRequest("fishinghut", waterCoord.Q, waterCoord.R),
                Ct);
            if (queued.StatusCode == HttpStatusCode.Accepted)
            {
                break;
            }

            _factory.Time.Advance(TimeSpan.FromHours(6));
            settlement = (await GetAsync(client, settlement.Id))!;
        }

        _factory.Time.Advance(TimeSpan.FromHours(1));
        settlement = (await GetAsync(client, settlement.Id))!;

        var hut = settlement.Buildings.Single(b => b.Type == "fishinghut");
        Assert.Equal(1, hut.Level);
        Assert.NotNull(hut.Orientation);

        var expectedOrientation = new TerrainSampler(TestWorlds.For(1, 60))
            .FishingHutOrientation(waterCoord, centre)
            .ToWireName();
        Assert.Equal(expectedOrientation, hut.Orientation);
    }

    // ---------------------------------------------------------------- pausing

    [Fact]
    public async Task A_paused_world_stops_producing()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        await PauseAsync(client, worldId, "paused");
        var atPause = await GetAsync(client, settlement.Id);

        _factory.Time.Advance(TimeSpan.FromDays(3));
        var afterPause = await GetAsync(client, settlement.Id);

        Assert.False(afterPause!.World.Running);
        Assert.Equal(atPause!.Resources.Stock.Food, afterPause.Resources.Stock.Food, 0);
    }

    [Fact]
    public async Task A_paused_world_refuses_new_builds_with_a_machine_readable_reason()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        await PauseAsync(client, worldId, "paused");

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", settlement.Q + 1, settlement.R),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("WorldPaused", await response.RejectionAsync(Ct));
    }

    [Fact]
    public async Task Building_on_a_wildlife_camp_hex_is_refused_and_the_neighbouring_hex_is_not()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var campHex = new HexCoord(settlement.Q + 1, settlement.R);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var island = await db.Islands.SingleAsync(i => i.Id == settlement.IslandId, Ct);
            island.Camps = [new CampRecord(campHex.Q, campHex.R, CampFamilies.Wolfden, 3, 0)];
            await db.SaveChangesAsync(Ct);
        }

        var refused = await QueueFarmAtAsync(client, settlement.Id, campHex.Q, campHex.R);

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("HexOccupiedByCamp", await refused.RejectionAsync(Ct));

        // The rule is per hex: no other hex of the settlement reports the camp rejection.
        foreach (var (dq, dr) in NeighbourOffsets.Where(o => (o.Dq, o.Dr) != (1, 0)))
        {
            var other = await QueueFarmAtAsync(client, settlement.Id, settlement.Q + dq, settlement.R + dr);
            if (other.StatusCode == HttpStatusCode.Conflict)
            {
                Assert.NotEqual("HexOccupiedByCamp", await other.RejectionAsync(Ct));
            }
        }
    }

    [Fact]
    public async Task Resuming_gives_back_exactly_the_paused_time()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        var beforePause = await GetAsync(client, settlement.Id);
        var rate = beforePause!.Resources.RatePerHour.Food;

        await PauseAsync(client, worldId, "paused");
        _factory.Time.Advance(TimeSpan.FromDays(3));
        await PauseAsync(client, worldId, "running");

        _factory.Time.Advance(TimeSpan.FromHours(2));
        var afterResume = await GetAsync(client, settlement.Id);

        // Three days paused count for nothing; the two hours after count fully.
        Assert.Equal(
            beforePause.Resources.Stock.Food + (rate * 2),
            afterResume!.Resources.Stock.Food,
            0);
    }

    [Fact]
    public async Task A_build_keeps_its_remaining_time_across_a_pause()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        Assert.NotNull(await QueueFarmAsync(client, settlement));

        await PauseAsync(client, worldId, "paused");
        _factory.Time.Advance(TimeSpan.FromDays(7));

        var whilePaused = await GetAsync(client, settlement.Id);
        Assert.Single(whilePaused!.Queue);
        // The countdown is suspended, not merely postponed.
        Assert.Null(whilePaused.Queue[0].CompletesInSeconds);

        await PauseAsync(client, worldId, "running");
        _factory.Time.Advance(TimeSpan.FromHours(2));

        var afterResume = await GetAsync(client, settlement.Id);
        Assert.Empty(afterResume!.Queue);
        Assert.Contains(afterResume.Buildings, b => b.Type == "reindeerherder");
    }

    [Fact]
    public async Task A_build_orders_total_seconds_stays_fixed_across_polls()
    {
        // Issue #99: the client needs the order's full duration, not just its
        // remaining time, to compute progress without the bar snapping back
        // on every poll — see BuildQueuePanel.vue.
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var queued = await QueueFarmAsync(client, settlement);
        Assert.NotNull(queued);
        Assert.True(queued!.TotalSeconds > 0);

        _factory.Time.Advance(TimeSpan.FromSeconds(30));
        var polled = await GetAsync(client, settlement.Id);

        Assert.Single(polled!.Queue);
        Assert.Equal(queued.TotalSeconds, polled.Queue[0].TotalSeconds, 3);
    }

    [Fact]
    public async Task A_locked_world_finishes_queued_work_but_takes_no_new_orders()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        Assert.NotNull(await QueueFarmAsync(client, settlement));
        await PauseAsync(client, worldId, "locked");

        _factory.Time.Advance(TimeSpan.FromHours(2));
        var settled = await GetAsync(client, settlement.Id);

        // Time kept running, so the farm finished.
        Assert.Contains(settled!.Buildings, b => b.Type == "reindeerherder");
        Assert.True(settled.World.Running);
        Assert.False(settled.World.AcceptsCommands);

        var refused = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("storagehouse", settlement.Q, settlement.R + 1),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
    }

    [Fact]
    public async Task Maintenance_freezes_the_world_and_resuming_can_credit_grace()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        var before = await GetAsync(client, settlement.Id);
        var rate = before!.Resources.RatePerHour.Food;

        await PauseAsync(client, worldId, "maintenance");
        _factory.Time.Advance(TimeSpan.FromHours(1));

        // Resume crediting two extra hours on top of the hour of downtime.
        using var adminClient = await AdminClientAsync();
        var resumed = await adminClient.PostJsonAsync(
            $"/api/v1/admin/worlds/{worldId}/run-state",
            new SetWorldRunStateRequest("resume", GraceMinutes: 2 * 60),
            Ct);
        Assert.Equal(HttpStatusCode.OK, resumed.StatusCode);

        // One hour frozen plus two credited: game time is now two hours behind
        // where it was when the world stopped.
        var afterResume = await GetAsync(client, settlement.Id);

        // Grace delays what is still to come; it never claws back what was
        // already banked. Resources sit at the last settled figure rather than
        // going backwards.
        Assert.Equal(before.Resources.Stock.Food, afterResume!.Resources.Stock.Food, 0);

        // The two credited hours have to be served before anything accrues again.
        _factory.Time.Advance(TimeSpan.FromHours(2));
        var graceServed = await GetAsync(client, settlement.Id);
        Assert.Equal(before.Resources.Stock.Food, graceServed!.Resources.Stock.Food, 0);

        // And after that, production resumes at the normal rate.
        _factory.Time.Advance(TimeSpan.FromHours(3));
        var running = await GetAsync(client, settlement.Id);
        Assert.Equal(before.Resources.Stock.Food + (rate * 3), running!.Resources.Stock.Food, 0);
    }

    [Fact]
    public async Task An_unknown_world_state_is_a_400()
    {
        using var client = Client();
        var (worldId, _) = await FoundAsync(client);

        using var adminClient = await AdminClientAsync();
        var response = await adminClient.PostJsonAsync(
            $"/api/v1/admin/worlds/{worldId}/run-state", new SetWorldRunStateRequest("banana"), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Settlements_are_listed_for_their_world()
    {
        using var client = Client();
        var (worldId, settlement) = await FoundAsync(client);

        var list = await client.GetFromJsonAsync<List<SettlementSummary>>(
            $"/api/v1/worlds/{worldId}/settlements", ApiFixture.StrictJson, Ct);

        var only = Assert.Single(list!);
        Assert.Equal(settlement.Id, only.Id);
        Assert.Equal("Ulf", only.OwnerName);
        Assert.Equal(1, only.LonghouseLevel);
    }

    // ------------------------------------------------------------- ownership

    [Fact]
    public async Task Build_is_refused_with_no_owner_header()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        client.DefaultRequestHeaders.Remove("X-Owner-Id");

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", settlement.Q + 1, settlement.R),
            Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Build_is_refused_with_someone_elses_owner_header()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", "someone-else");

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", settlement.Q + 1, settlement.R),
            Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Build_succeeds_with_the_founding_browsers_own_owner_header()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        // FoundAsync already set X-Owner-Id to its own OwnerId — the
        // founding browser's client-local id — so nothing more to arrange.

        Assert.NotNull(await QueueFarmAsync(client, settlement));
    }

    [Fact]
    public async Task Train_units_is_refused_for_a_settlement_with_a_different_owner()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        client.DefaultRequestHeaders.Add("X-Owner-Id", "someone-else");

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/units",
            new TrainUnitsRequest("thrall", 1, 0, 0),
            Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Training_a_unit_not_yet_unlocked_carries_a_machine_readable_rejection_code()
    {
        // A count of 0 or less never reaches TrainRejection.InvalidCount at all — it's
        // refused by TrainUnitsRequest's [Range(1, int.MaxValue)] model validation as a
        // plain 400 before the request hits the domain. "axeman" requires longhouse
        // level 3, so it's refused by the domain (a real 409) at a freshly-founded
        // settlement's starting longhouse level.
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/units",
            new TrainUnitsRequest("axeman", 1, 0, 0),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("UnitNotAvailable", await response.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_claimed_settlement_refuses_a_build_from_a_different_account()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        await ClaimAsync(client, "ulf-player");

        // A different, unrelated account — proves the settlement's specific
        // claim is what's checked, not merely "any authenticated caller".
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", await RegisterAsync(client, Unique("rival")));

        var response = await client.PostJsonAsync(
            $"/api/v1/settlements/{settlement.Id}/builds",
            new QueueBuildRequest("reindeerherder", settlement.Q + 1, settlement.R),
            Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task A_claimed_settlement_accepts_a_build_from_its_own_account()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var ownerToken = await ClaimAsync(client, "ulf-player");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", ownerToken);

        Assert.NotNull(await QueueFarmAsync(client, settlement));
    }

    // ------------------------------------------------------- plot reservation

    [Fact]
    public async Task Founding_on_another_visitors_live_reservation_is_refused()
    {
        using var client = Client();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);

        client.DefaultRequestHeaders.Add("X-Owner-Id", "holder");
        var suggestion = await (await client.GetAsync($"/api/v1/worlds/{world.Id}/plot-suggestion", Ct))
            .ReadStrictAsync<PlotSuggestionResponse>(Ct);
        Assert.True(suggestion.Reserved);

        client.DefaultRequestHeaders.Remove("X-Owner-Id");
        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(suggestion.IslandId, suggestion.Plot.Q, suggestion.Plot.R, "Interloper", "Bjorn", "someone-else"),
            Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("PlotReserved", await response.RejectionAsync(Ct));
    }

    [Fact]
    public async Task The_reservations_own_owner_can_still_found_on_it()
    {
        using var client = Client();
        var world = await _factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct);

        client.DefaultRequestHeaders.Add("X-Owner-Id", "holder");
        var suggestion = await (await client.GetAsync($"/api/v1/worlds/{world.Id}/plot-suggestion", Ct))
            .ReadStrictAsync<PlotSuggestionResponse>(Ct);

        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{world.Id}/settlements",
            new FoundSettlementRequest(suggestion.IslandId, suggestion.Plot.Q, suggestion.Plot.R, "Holdersted", "Holder", "holder"),
            Ct);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    // ---------------------------------------------------------------- razing

    private Task<HttpResponseMessage> RazeAsync(HttpClient client, Guid settlementId, int q, int r) =>
        client.PostJsonAsync($"/api/v1/settlements/{settlementId}/razes", new RazeBuildingRequest(q, r), Ct);

    [Fact]
    public async Task A_razed_building_keeps_working_until_the_raze_finishes_then_is_gone_and_pays_a_third_back()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var built = await QueueFarmAsync(client, settlement);
        Assert.NotNull(built);
        _factory.Time.Advance(TimeSpan.FromHours(2));

        var standing = await GetAsync(client, settlement.Id);
        Assert.Contains(standing!.Buildings, b => b.Q == built!.Q && b.R == built.R && b.Level == 1);
        var woodBefore = standing.Resources.Stock.Wood;

        var response = await RazeAsync(client, settlement.Id, built!.Q, built.R);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var order = await response.ReadStrictAsync<BuildOrderResponse>(Ct);
        Assert.Equal("raze", order.Kind);
        Assert.Equal(0, order.TargetLevel);
        Assert.Equal("building", order.State);

        // Free, and the building stands at its level while the order runs.
        var during = await GetAsync(client, settlement.Id);
        var queued = Assert.Single(during!.Queue);
        Assert.Equal("raze", queued.Kind);
        Assert.Contains(during.Buildings, b => b.Q == built.Q && b.R == built.R && b.Level == 1);
        Assert.True(during.Resources.Stock.Wood >= woodBefore);

        _factory.Time.Advance(TimeSpan.FromHours(2));
        var after = await GetAsync(client, settlement.Id);

        Assert.Empty(after!.Queue);
        Assert.DoesNotContain(after.Buildings, b => b.Q == built.Q && b.R == built.R);
        Assert.True(after.Resources.RatePerHour.Food < during.Resources.RatePerHour.Food);
    }

    [Fact]
    public async Task Razing_the_longhouse_or_an_empty_hex_is_a_409_with_a_machine_readable_rejection()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);

        var longhouse = await RazeAsync(client, settlement.Id, settlement.Q, settlement.R);
        Assert.Equal(HttpStatusCode.Conflict, longhouse.StatusCode);
        Assert.Equal("LonghouseCannotBeRazed", await longhouse.RejectionAsync(Ct));

        var empty = await RazeAsync(client, settlement.Id, settlement.Q + 1, settlement.R);
        Assert.Equal(HttpStatusCode.Conflict, empty.StatusCode);
        Assert.Equal("NoBuildingOnHex", await empty.RejectionAsync(Ct));
    }

    [Fact]
    public async Task A_hex_with_a_raze_queued_refuses_a_second_one_and_cancelling_the_raze_leaves_the_building()
    {
        using var client = Client();
        var (_, settlement) = await FoundAsync(client);
        var built = await QueueFarmAsync(client, settlement);
        Assert.NotNull(built);
        _factory.Time.Advance(TimeSpan.FromHours(2));

        var woodBefore = (await GetAsync(client, settlement.Id))!.Resources.Stock.Wood;
        var first = await RazeAsync(client, settlement.Id, built!.Q, built.R);
        Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
        var order = await first.ReadStrictAsync<BuildOrderResponse>(Ct);

        var second = await RazeAsync(client, settlement.Id, built.Q, built.R);
        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Equal("AlreadyQueuedOnHex", await second.RejectionAsync(Ct));

        var cancel = await client.PostAsync(
            $"/api/v1/settlements/{settlement.Id}/builds/{order.Id}/cancel", content: null, Ct);
        Assert.Equal(HttpStatusCode.NoContent, cancel.StatusCode);

        var after = await GetAsync(client, settlement.Id);
        Assert.Empty(after!.Queue);
        Assert.Contains(after.Buildings, b => b.Q == built.Q && b.R == built.R && b.Level == 1);
        Assert.Equal(woodBefore, after.Resources.Stock.Wood, 0);
    }

    // ---------------------------------------------------------------- helpers

    private async Task<BuildOrderResponse?> QueueFarmAsync(
        HttpClient client, SettlementResponse settlement)
    {
        // Walk the settlement's own claim for a hex a farm is legal on.
        foreach (var (dq, dr) in new[] { (1, 0), (0, 1), (-1, 1), (1, -1), (-1, 0), (0, -1) })
        {
            var response = await client.PostJsonAsync(
                $"/api/v1/settlements/{settlement.Id}/builds",
                new QueueBuildRequest("reindeerherder", settlement.Q + dq, settlement.R + dr),
                Ct);

            if (response.StatusCode == HttpStatusCode.Accepted)
            {
                return await response.ReadStrictAsync<BuildOrderResponse>(Ct);
            }
        }

        return null;
    }

    /// <summary>
    /// World pause/lock/maintenance/resume, as a test fixture rather than the
    /// thing under test — routed through the real admin surface
    /// (<c>POST /api/v1/admin/worlds/{id}/run-state</c>) since the endpoint
    /// this used to hit (an unauthenticated duplicate at
    /// <c>POST /api/v1/worlds/{id}/state</c>) was removed as a bypass of the
    /// Admin policy the real one enforces — see
    /// docs/codebase-gap-analysis.md.
    /// </summary>
    private async Task PauseAsync(HttpClient client, Guid worldId, string state)
    {
        var action = state switch
        {
            "paused" => "pause",
            "running" => "resume",
            "locked" => "lock",
            "maintenance" => "maintenance",
            _ => throw new ArgumentOutOfRangeException(nameof(state), state, "Unknown world state."),
        };

        using var adminClient = await AdminClientAsync();
        var response = await adminClient.PostJsonAsync(
            $"/api/v1/admin/worlds/{worldId}/run-state", new SetWorldRunStateRequest(action), Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    /// <summary>Registers a fresh account, with no settlement claim, returning its access token.</summary>
    private async Task<string> RegisterAsync(HttpClient client, string userName)
    {
        var registered = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        return (await registered.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;
    }

    /// <summary>
    /// Registers a fresh account claiming every unclaimed settlement founded
    /// under the client-local <paramref name="ownerId"/> (see
    /// <c>AuthService.RegisterAsync</c>'s <c>existingOwnerId</c>), returning
    /// its access token.
    /// </summary>
    private async Task<string> ClaimAsync(HttpClient client, string ownerId)
    {
        var registered = await client.PostJsonAsync(
            "/api/v1/auth/register",
            new RegisterRequest(Unique("owner"), "correct-horse-battery", ownerId),
            Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        return (await registered.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;
    }

    /// <summary>An HTTP client already carrying a fresh admin's access token.</summary>
    private async Task<HttpClient> AdminClientAsync()
    {
        var client = _factory.CreateClient();

        var userName = Unique("admin");
        var registered = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, registered.StatusCode);
        var auth = await registered.ReadStrictAsync<AuthResponse>(Ct);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var user = await db.Users.SingleAsync(u => u.Id == auth.User.Id, Ct);
            user.Role = UserRole.Admin;
            await db.SaveChangesAsync(Ct);
        }

        var loggedIn = await client.PostJsonAsync(
            "/api/v1/auth/login", new LoginRequest(userName, "correct-horse-battery"), Ct);
        Assert.Equal(HttpStatusCode.OK, loggedIn.StatusCode);
        var token = (await loggedIn.ReadStrictAsync<AuthResponse>(Ct)).AccessToken;

        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private async Task<DateTimeOffset> ReadSettledAtAsync(Guid settlementId)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();

        return await db.Settlements
            .AsNoTracking()
            .Where(s => s.Id == settlementId)
            .Select(s => s.SettledAt)
            .FirstAsync(Ct);
    }
}
