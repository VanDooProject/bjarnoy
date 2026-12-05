using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

public class IslandNamesTests
{
    [Theory]
    [InlineData(1)]
    [InlineData(2024)]
    public void A_large_world_gets_unique_unnumbered_names_with_a_mix_of_prefixes(int seed)
    {
        const int islands = 1500;
        var used = new HashSet<string>();

        var names = Enumerable.Range(0, islands).Select(i => IslandNames.NextUnique(seed, i, used)).ToList();

        Assert.Equal(islands, names.Distinct().Count());
        Assert.DoesNotContain(names, n => n.Any(char.IsDigit));
        var prefixedShare = names.Count(n => n.Contains(' ')) / (double)islands;
        Assert.InRange(prefixedShare, 0.2, 0.7);
    }

    [Fact]
    public void Walking_all_attempts_visits_every_combination_once()
    {
        var names = Enumerable.Range(0, IslandNames.Combinations).Select(a => IslandNames.For(7, 3, a)).ToList();

        Assert.Equal(IslandNames.Combinations, names.Distinct().Count());
    }

    [Fact]
    public void The_same_seed_index_and_attempt_give_the_same_name()
    {
        Assert.Equal(IslandNames.For(42, 17), IslandNames.For(42, 17));
        Assert.Equal(IslandNames.For(42, 17, 5), IslandNames.For(42, 17, 5));
    }
}
