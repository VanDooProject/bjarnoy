using Bjarnoy.Domain.Runes;

namespace Bjarnoy.Domain.Tests;

/// <summary>The per-world rune settings (<c>runes.md</c>): minimum copies, suggestion math and default pacing.</summary>
public class RuneWorldSettingsTests
{
    [Theory]
    [InlineData(480, 2000, 10, 10, 10)]
    [InlineData(480, 1000, 10, 5, 5)]
    [InlineData(100, 5000, 2, 25, 2)]
    [InlineData(47, 5000, 0, 25, 2)]
    [InlineData(2000, 100, 41, 1, 2)]
    [InlineData(2000, 300, 41, 2, 2)]
    [InlineData(2000, 500, 41, 3, 3)]
    public void SuggestsTheSmallerOfIslandsAndPlayersButAtLeastTwo(int islands, int players, int byIslands, int byPlayers, int recommended)
    {
        var suggestion = RuneWorldSettings.Suggest(islands, players);

        Assert.Equal(byIslands, suggestion.ByIslands);
        Assert.Equal(byPlayers, suggestion.ByPlayers);
        Assert.Equal(recommended, suggestion.Recommended);
        Assert.Equal(islands, suggestion.FreeIslands);
        Assert.Equal(players, suggestion.ExpectedPlayers);
    }

    [Fact]
    public void PlayersRoundHalfUp()
    {
        Assert.Equal(1, RuneWorldSettings.Suggest(1000, 100).ByPlayers);
        Assert.Equal(0, RuneWorldSettings.Suggest(1000, 99).ByPlayers);
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, false)]
    [InlineData(1, false)]
    [InlineData(2, true)]
    [InlineData(10, true)]
    public void CopiesBelowTwoAreRefused(int copies, bool valid) =>
        Assert.Equal(valid, RuneWorldSettings.IsValidCopies(copies));

    [Fact]
    public void DefaultPacingIsTheStartingValuesAndValid()
    {
        var pacing = RuneWorldSettings.DefaultPacing;

        Assert.Equal(TimeSpan.FromDays(14), pacing.StartAfter);
        Assert.Equal(TimeSpan.FromHours(12), pacing.WakeInterval);
        Assert.Equal(TimeSpan.FromHours(48), pacing.LeadTime);
        Assert.True(RuneWorldSettings.IsValidPacing(pacing));
    }

    [Theory]
    [InlineData(0, 12, 48)]
    [InlineData(14, 0, 48)]
    [InlineData(14, 12, 0)]
    [InlineData(-1, 12, 48)]
    [InlineData(14, -12, 48)]
    [InlineData(14, 12, -48)]
    public void ZeroOrNegativePacingIsRefused(int startDays, int intervalHours, int leadHours) =>
        Assert.False(RuneWorldSettings.IsValidPacing(
            new BifrostPacing(TimeSpan.FromDays(startDays), TimeSpan.FromHours(intervalHours), TimeSpan.FromHours(leadHours))));
}
