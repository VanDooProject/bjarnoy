using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

public sealed class WorldPatternTests
{
    [Theory]
    [InlineData("*", "anything", true)]
    [InlineData("*", "", true)]
    [InlineData("daily-*", "daily-2026-12-16", true)]
    [InlineData("daily-*", "Daily-1", true)]
    [InlineData("daily-*", "weekly-1", false)]
    [InlineData("daily-*", "daily", false)]
    [InlineData("Private ?", "private 7", true)]
    [InlineData("Private ?", "Private 77", false)]
    [InlineData("Private ?", "Private ", false)]
    [InlineData("*-eu", "world-eu", true)]
    [InlineData("*-eu", "world-eu2", false)]
    [InlineData("a*b*c", "aXXbYYc", true)]
    [InlineData("a*b*c", "aXXbYY", false)]
    [InlineData("exact", "EXACT", true)]
    [InlineData("exact", "exactly", false)]
    [InlineData("a.c", "abc", false)]
    [InlineData("a[bc]", "ab", false)]
    [InlineData("a[bc]", "a[bc]", true)]
    public void Matches_follows_the_glob_rules(string pattern, string name, bool expected) =>
        Assert.Equal(expected, WorldPattern.Matches(pattern, name));

    [Fact]
    public void Matches_a_pathological_pattern_in_linear_time()
    {
        var name = new string('a', 5000);
        Assert.False(WorldPattern.Matches("*a*a*a*a*a*a*a*b", name));
    }
}
