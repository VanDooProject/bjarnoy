using System.Net.Http.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;

namespace Bjarnoy.AppHost.Tests;

/// <summary>
/// Reseeds the live test world so one non-Wasted island holds two start positions an unguarded land route apart, the
/// precondition of every test in which one player's land army fights another's settlement. A land army only ever fights
/// a settlement on its own island (<c>HexPathfinder</c> paths land units over land only), and the default world's map
/// comes from a random seed, so a seed that supports this is searched for through the admin seed-preview endpoint
/// (nothing persisted) and only then committed with <c>reseed</c>.
/// </summary>
internal static class RivalIslandWorld
{
    /// <summary>How many candidate seeds to try before giving up; each is one in-memory map generation, and a qualifying seed has always turned up within the first handful.</summary>
    private const int MaxSeedAttempts = 200;

    /// <summary>How far the army's land route may stray from the straight line between the two settlements.</summary>
    private const int RouteSlack = 6;

    /// <summary>
    /// Whether a land camp guards the corridor between <paramref name="a"/> and <paramref name="b"/>: a camp ambushes an army
    /// whose route enters its guard range, which turns the attack back before it reaches the target and leaves no battle
    /// report. The corridor is every hex whose distances to both ends add up to at most the straight distance plus twice
    /// <see cref="RouteSlack"/>, widened by the camp's guard range.
    /// </summary>
    private static bool CampGuardsCorridor(PreviewIslandResponse island, TileCoordinate a, TileCoordinate b)
    {
        var from = new HexCoord(a.Q, a.R);
        var to = new HexCoord(b.Q, b.R);
        var straight = HexCoord.Distance(from, to);
        return island.Camps.Any(c =>
        {
            var camp = new HexCoord(c.Q, c.R);
            return c.GuardRange > 0
                && HexCoord.Distance(camp, from) + HexCoord.Distance(camp, to) <= straight + (2 * (RouteSlack + c.GuardRange));
        });
    }

    /// <summary>Finds a qualifying seed, reseeds the world with it, and returns the island and both start positions.</summary>
    public static async Task<(Guid IslandId, TileCoordinate PlayerStart, TileCoordinate RivalStart)> ReseedAsync(
        HttpClient apiClient, HttpClient adminHttpClient, WorldSummaryResponse world, CancellationToken cancellationToken)
    {
        (int IslandIndex, TileCoordinate A, TileCoordinate B, int Seed)? found = null;
        for (var seed = 1; seed <= MaxSeedAttempts && found is null; seed++)
        {
            var previewResponse = await adminHttpClient.PostAsJsonAsync(
                $"/api/v1/admin/worlds/{world.Id}/preview-seed",
                new PreviewWorldSeedRequest(Seed: seed),
                cancellationToken);
            previewResponse.EnsureSuccessStatusCode();
            var preview = (await previewResponse.Content.ReadFromJsonAsync<WorldSeedPreviewResponse>(cancellationToken))!;

            // The preview keeps the world's own radius, so this also checks that
            // TestAppHost's --World:DefaultRadius actually reached the API's
            // startup world (otherwise every test silently pays for radius 4000).
            Assert.Equal(TestAppHost.WorldRadius, preview.Radius);

            foreach (var island in preview.Islands)
            {
                if (island.Wasted || island.StartPositions.Count < 2)
                {
                    continue;
                }

                for (var i = 0; i < island.StartPositions.Count && found is null; i++)
                {
                    for (var j = i + 1; j < island.StartPositions.Count; j++)
                    {
                        var a = island.StartPositions[i];
                        var b = island.StartPositions[j];
                        var distance = HexCoord.Distance(new HexCoord(a.Q, a.R), new HexCoord(b.Q, b.R));
                        if (distance >= SettlementService.MinimumSpacing && !CampGuardsCorridor(island, a, b))
                        {
                            found = (island.Index, a, b, seed);
                            break;
                        }
                    }
                }
            }
        }

        Assert.True(
            found is not null,
            $"No seed among the first {MaxSeedAttempts} produced a non-Wasted island with two unguarded start "
                + $"positions >= {SettlementService.MinimumSpacing} hexes apart.");

        var (islandIndex, playerStart, rivalStart, chosenSeed) = found!.Value;

        var reseedResponse = await adminHttpClient.PostAsJsonAsync(
            $"/api/v1/admin/worlds/{world.Id}/reseed",
            new ReseedWorldRequest(ConfirmWorldName: world.Name, Seed: chosenSeed),
            cancellationToken);
        reseedResponse.EnsureSuccessStatusCode();

        var islands = await apiClient.GetFullIslandsAsync(world.Id, cancellationToken);
        var targetIsland = Assert.Single(islands!, i => i.Index == islandIndex);
        return (targetIsland.Id, playerStart, rivalStart);
    }
}
