using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

public class WorldGenerationProfileTests
{
    [Theory]
    [InlineData(GenerationVersions.V1)]
    [InlineData(GenerationVersions.V2)]
    public void Profiling_a_generation_does_not_change_the_world(int version)
    {
        var options = WorldGenerationOptions.Compact(2024, 300) with { GenerationVersion = version };
        var plain = new WorldGenerator(options).Generate(TestContext.Current.CancellationToken);
        var profiled = new WorldGenerator(options, new WorldGenerationProfile()).Generate(TestContext.Current.CancellationToken);

        Assert.Equal(
            plain.Islands.Select(i => (i.Index, i.Name, i.TileCount, i.StartPositions.Count, i.RiverTiles.Count, i.BogTiles.Count, i.Giants.Count, i.Camps.Count)),
            profiled.Islands.Select(i => (i.Index, i.Name, i.TileCount, i.StartPositions.Count, i.RiverTiles.Count, i.BogTiles.Count, i.Giants.Count, i.Camps.Count)));
    }

    [Fact]
    public void A_profile_counts_every_island_and_the_peak_plans_of_a_version_2_world()
    {
        var profile = new WorldGenerationProfile();
        var options = WorldGenerationOptions.Compact(2024, 300) with { GenerationVersion = GenerationVersions.V2 };
        var world = new WorldGenerator(options, profile).Generate(TestContext.Current.CancellationToken);

        Assert.Equal(world.Islands.Count, profile.Islands.Count);
        Assert.Equal(world.Islands.Count(i => !i.IsWasted), profile.Count(WorldGenerationPhase.Giants) - world.Islands.Count(i => i.IsWasted));
        Assert.True(profile.Count(WorldGenerationPhase.PeakPlans) > 0);
        Assert.True(profile.Stage(WorldGenerationStage.GreenLandmasses) > TimeSpan.Zero);
        Assert.True(profile.Phase(WorldGenerationPhase.Rivers) > TimeSpan.Zero);
    }
}
