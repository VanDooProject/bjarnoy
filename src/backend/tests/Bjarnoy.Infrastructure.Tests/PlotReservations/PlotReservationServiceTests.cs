using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.Services.PlotReservations;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace Bjarnoy.Infrastructure.Tests.PlotReservations;

public class PlotReservationServiceTests : IDisposable
{
    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly WorldDbContext _dbContext;
    private readonly TestTimeProvider _time = new(DateTimeOffset.UtcNow);
    private readonly InMemoryPlotReservationStore _store;
    private readonly PlotReservationOptions _options = new();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public PlotReservationServiceTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        var dbOptions = new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options;
        _dbContext = new WorldDbContext(dbOptions);
        _store = new InMemoryPlotReservationStore(_time);
    }

    public void Dispose()
    {
        _dbContext.Dispose();
        _postgres.DropDatabase(_connectionString);
    }

    private PlotReservationService CreateService() => new(_dbContext, _store, _time, Options.Create(_options));

    private Guid AddWorld(int maxPlayers = 100)
    {
        var worldId = Guid.NewGuid();
        _dbContext.Worlds.Add(new WorldEntity { Id = worldId, Name = "Test", MaxPlayers = maxPlayers }.WithTerrain());
        return worldId;
    }

    private Guid AddIsland(Guid worldId, int index, int centreQ, int centreR, params (int Q, int R)[] startPositions)
    {
        var islandId = Guid.NewGuid();
        _dbContext.Islands.Add(new IslandEntity
        {
            Id = islandId,
            WorldId = worldId,
            Index = index,
            Name = $"Island {index}",
            CentreQ = centreQ,
            CentreR = centreR,
            StartPositions = [.. startPositions.Select(p => new HexPoint(p.Q, p.R))],
        });
        return islandId;
    }

    [Fact]
    public async Task Same_owner_gets_the_same_pinned_plot_across_repeated_requests()
    {
        var worldId = AddWorld();
        AddIsland(worldId, 0, 0, 0, (0, 0), (2, 0));
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();

        var first = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);
        var second = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        Assert.True(first.Accepted);
        Assert.True(second.Accepted);
        Assert.Equal(first.Suggestion!.Plot, second.Suggestion!.Plot);
        Assert.Equal(first.Suggestion.IslandId, second.Suggestion.IslandId);
    }

    [Fact]
    public async Task Two_owners_get_plots_that_clear_ReservationSpacing_apart()
    {
        var worldId = AddWorld();
        var positions = Enumerable.Range(0, 40).Select(i => (i * 3, 0)).ToArray();
        AddIsland(worldId, 0, 0, 0, positions);
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();

        var first = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);
        var second = await service.GetOrRefreshAsync(worldId, "owner-2", "ip-2", "fp-2", Ct);

        Assert.True(first.Accepted);
        Assert.True(second.Accepted);
        var distance = first.Suggestion!.Plot.DistanceTo(second.Suggestion!.Plot);
        Assert.True(distance >= PlotReservationService.ReservationSpacing);
    }

    [Fact]
    public async Task An_owner_who_already_founded_gets_AlreadyFounded_and_their_reservation_is_released()
    {
        var worldId = AddWorld();
        var islandId = AddIsland(worldId, 0, 0, 0, (0, 0));
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();
        await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        var settlementId = Guid.NewGuid();
        _dbContext.Settlements.Add(new SettlementEntity
        {
            Id = settlementId,
            WorldId = worldId,
            IslandId = islandId,
            UserId = SystemUserIds.Abandoned,
            Name = "Home",
            OwnerName = "Astrid",
            OwnerId = "owner-1",
            CentreQ = 0,
            CentreR = 0,
            FoundedAt = DateTimeOffset.UnixEpoch,
        });
        await _dbContext.SaveChangesAsync(Ct);

        var result = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        Assert.Equal(PlotSuggestionRejection.AlreadyFounded, result.Rejection);
        Assert.Equal(settlementId, result.ExistingSettlementId);
        Assert.Null(_store.GetReservation(worldId, "owner-1"));
    }

    [Fact]
    public async Task Once_the_IP_cap_is_hit_further_owners_still_get_a_suggestion_but_not_reserved()
    {
        var worldId = AddWorld();
        var positions = Enumerable.Range(0, 10).Select(i => (i * 20, 0)).ToArray();
        AddIsland(worldId, 0, 0, 0, positions);
        await _dbContext.SaveChangesAsync(Ct);
        _options.MaxReservationsPerIp = 1;
        var service = CreateService();

        var first = await service.GetOrRefreshAsync(worldId, "owner-1", "shared-ip", "fp-1", Ct);
        var second = await service.GetOrRefreshAsync(worldId, "owner-2", "shared-ip", "fp-2", Ct);

        Assert.True(first.Suggestion!.Reserved);
        Assert.True(second.Accepted);
        Assert.False(second.Suggestion!.Reserved);
        Assert.Null(second.Suggestion.ReservedUntil);
    }

    [Fact]
    public async Task After_a_reservation_expires_a_different_owner_can_be_pinned_to_the_same_plot()
    {
        var worldId = AddWorld();
        AddIsland(worldId, 0, 0, 0, (0, 0));
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();

        var first = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);
        Assert.True(first.Suggestion!.Reserved);

        _time.Advance(_options.ReservationTtl + TimeSpan.FromSeconds(1));

        var second = await service.GetOrRefreshAsync(worldId, "owner-2", "ip-2", "fp-2", Ct);

        Assert.True(second.Accepted);
        Assert.Equal(first.Suggestion.Plot, second.Suggestion!.Plot);
    }

    [Fact]
    public async Task Alternatives_are_ordered_by_distance_from_the_pin_not_by_generator_score()
    {
        // docs/plans/landing-page-defects.md L3: `alternatives` used to keep
        // WorldGenerator.FindStartPositions' own score order (best first).
        // The pre-founding preview only draws a small radius around the
        // pinned plot with the camera locked (PREVIEW_ISLAND_RADIUS /
        // WorldModel.previewCropTiles), so a score-ordered alternative can
        // land anywhere on the island and never actually be on screen.
        // StartPositions below are listed worst-score-first (i.e. NOT in
        // distance order) so a fix that just kept list order would still
        // fail this test — (1,0), one hex from the pin, is score-worst but
        // the only one guaranteed inside any reasonable preview crop.
        var worldId = AddWorld();
        var pin = new HexCoord(0, 0);
        AddIsland(worldId, 0, 0, 0, (0, 0), (20, 0), (10, 0), (5, 0), (1, 0));
        await _dbContext.SaveChangesAsync(Ct);
        _options.AlternativeCount = 2;
        var service = CreateService();

        var result = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        Assert.True(result.Accepted);
        Assert.Equal(pin, result.Suggestion!.Plot);
        Assert.Equal(
            [new HexCoord(1, 0), new HexCoord(5, 0)],
            result.Suggestion.Alternatives);
    }

    [Fact]
    public async Task A_stored_start_position_on_a_river_hex_is_never_suggested_or_offered_as_an_alternative()
    {
        // Worlds generated before WorldGenerator.FindStartPositions skipped rivers still store such plots; a
        // settlement on a wide river hex can't send any land army out (no way home), so they are filtered here.
        var worldId = AddWorld();
        var islandId = AddIsland(worldId, 0, 0, 0, (0, 0), (3, 0), (6, 0));
        var island = _dbContext.Islands.Local.Single(i => i.Id == islandId);
        island.RiverTiles = [new RiverTileRecord(0, 0, 0, [], null, 0), new RiverTileRecord(3, 0, 0, [], null, 0)];
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();

        var result = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        Assert.True(result.Accepted);
        Assert.Equal(new HexCoord(6, 0), result.Suggestion!.Plot);
        Assert.Empty(result.Suggestion.Alternatives);
    }

    [Fact]
    public async Task An_island_whose_only_start_positions_are_on_rivers_offers_no_plot()
    {
        var worldId = AddWorld();
        var islandId = AddIsland(worldId, 0, 0, 0, (0, 0));
        _dbContext.Islands.Local.Single(i => i.Id == islandId).RiverTiles = [new RiverTileRecord(0, 0, 0, [], null, 1)];
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();

        var result = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        Assert.Equal(PlotSuggestionRejection.NoPlotAvailable, result.Rejection);
    }

    [Fact]
    public async Task The_islands_are_read_once_per_world_until_it_is_reseeded()
    {
        var worldId = AddWorld();
        var islandId = AddIsland(worldId, 0, 0, 0, (0, 0), (40, 0));
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();
        var first = (await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct)).Suggestion!.Plot;
        var other = first == new HexCoord(0, 0) ? new HexCoord(40, 0) : new HexCoord(0, 0);

        // The islands are cached for the world: a row changed behind its back is not read again, so the plot removed here is
        // still offered to the next owner (the first owner's plot is reserved, so it is the only one left)...
        var island = _dbContext.Islands.Local.Single(i => i.Id == islandId);
        island.StartPositions = [new HexPoint(first.Q, first.R)];
        await _dbContext.SaveChangesAsync(Ct);
        Assert.Equal(other, (await service.GetOrRefreshAsync(worldId, "owner-2", "ip-2", "fp-2", Ct)).Suggestion!.Plot);

        // ...until the world is reseeded, which is the only thing that replaces a world's islands: then only the reserved plot is left.
        WorldIslandCaches.Invalidate(worldId);
        Assert.Equal(
            PlotSuggestionRejection.NoPlotAvailable,
            (await service.GetOrRefreshAsync(worldId, "owner-3", "ip-3", "fp-3", Ct)).Rejection);
    }

    [Fact]
    public async Task No_islands_yields_NoPlotAvailable()
    {
        var worldId = AddWorld();
        await _dbContext.SaveChangesAsync(Ct);
        var service = CreateService();

        var result = await service.GetOrRefreshAsync(worldId, "owner-1", "ip-1", "fp-1", Ct);

        Assert.Equal(PlotSuggestionRejection.NoPlotAvailable, result.Rejection);
        Assert.False(result.Accepted);
    }
}
