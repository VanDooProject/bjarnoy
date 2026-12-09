using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The generation constants the client mirrors the terrain from carry the two bog switches, so a compact world's client skips the
/// bog guarantee and the landing-spot bog rule exactly as the backend does (they used to be hardcoded 12 / 150 in the frontend).
/// </summary>
public class WorldGenerationResponseTests
{
    [Fact]
    public void The_default_world_sends_the_default_bog_switches()
    {
        var response = WorldGenerationResponse.From(WorldGenerationOptions.ForSeed(1));

        Assert.Equal(12, response.BogReach);
        Assert.Equal(150, response.BogGuaranteeMinTiles);
    }

    [Fact]
    public void The_compact_preset_sends_both_bog_switches_off()
    {
        var response = WorldGenerationResponse.From(WorldGenerationOptions.Compact(1));

        Assert.Equal(0, response.BogReach);
        Assert.Equal(0, response.BogGuaranteeMinTiles);
    }
}
