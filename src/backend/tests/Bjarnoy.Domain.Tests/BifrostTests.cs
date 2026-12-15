using Bjarnoy.Domain.Runes;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>The Bifröst's schedule and which circle each aurora picks (<c>runes.md</c>, "The loop" steps 1 and 2).</summary>
public class BifrostTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 1, 8, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Interval = TimeSpan.FromHours(12);
    private static readonly TimeSpan Lead = TimeSpan.FromHours(48);

    [Fact]
    public void The_first_aurora_appears_at_the_midgame_start_and_the_next_one_every_interval()
    {
        Assert.Equal(Start, Bifrost.AuroraAt(Start, Interval, 0));
        Assert.Equal(Start + Interval, Bifrost.AuroraAt(Start, Interval, 1));
        Assert.Equal(Start + (Interval * 5), Bifrost.AuroraAt(Start, Interval, 5));
    }

    [Fact]
    public void A_circle_wakes_the_lead_time_after_its_aurora()
    {
        var aurora = Bifrost.AuroraAt(Start, Interval, 2);
        Assert.Equal(aurora + Lead, Bifrost.WakesAt(aurora, Lead));
    }

    [Theory]
    [InlineData(-1, 0)]
    [InlineData(0, 1)]
    [InlineData(11, 1)]
    [InlineData(12, 2)]
    [InlineData(35, 3)]
    [InlineData(36, 4)]
    public void Auroras_due_counts_the_start_and_every_full_interval(int hoursAfterStart, int expected) =>
        Assert.Equal(expected, Bifrost.AurorasDue(Start, Interval, Start.AddHours(hoursAfterStart)));

    [Fact]
    public void Without_an_interval_only_the_first_aurora_is_due() =>
        Assert.Equal(1, Bifrost.AurorasDue(Start, TimeSpan.Zero, Start.AddDays(30)));

    private static List<HexCoord> Circles(int count) => [.. Enumerable.Range(0, count).Select(i => new HexCoord(i * 7, -i * 3))];

    [Fact]
    public void The_pick_is_deterministic_and_does_not_depend_on_the_order_of_the_candidates()
    {
        var circles = Circles(20);
        var reversed = Enumerable.Reverse(circles).ToList();

        Assert.Equal(Bifrost.PickHorgr(circles, 42, 3), Bifrost.PickHorgr(circles, 42, 3));
        Assert.Equal(Bifrost.PickHorgr(circles, 42, 3), Bifrost.PickHorgr(reversed, 42, 3));
        Assert.Contains(Bifrost.PickHorgr(circles, 42, 3)!.Value, circles);
    }

    [Fact]
    public void Seed_and_aurora_index_change_the_pick()
    {
        var circles = Circles(24);
        var byIndex = Enumerable.Range(0, 12).Select(i => Bifrost.PickHorgr(circles, 42, i)).Distinct().Count();
        var bySeed = Enumerable.Range(0, 12).Select(s => Bifrost.PickHorgr(circles, s, 0)).Distinct().Count();

        Assert.True(byIndex > 1);
        Assert.True(bySeed > 1);
    }

    [Fact]
    public void Draining_the_circles_one_aurora_at_a_time_visits_each_once_and_then_nothing_is_left()
    {
        var sleeping = Circles(10);
        var visited = new List<HexCoord>();
        for (var index = 0; index < 10; index++)
        {
            var pick = Bifrost.PickHorgr(sleeping, 7, index);
            Assert.NotNull(pick);
            visited.Add(pick.Value);
            sleeping.Remove(pick.Value);
        }

        Assert.Equal(10, visited.Distinct().Count());
        Assert.Null(Bifrost.PickHorgr(sleeping, 7, 10));
    }

    [Fact]
    public void An_awake_circle_sees_like_a_beach_camp()
    {
        var source = Bifrost.AwakeVisionSource(new HexCoord(3, 4));

        Assert.Equal(new HexCoord(3, 4), source.Coord);
        Assert.Equal(FogVisionRadii.ExploredRadius(FogVisionRadii.BeachCampSightLevel), source.ExploredRadius);
        Assert.Equal(FogVisionRadii.VisibleRadius(FogVisionRadii.BeachCampSightLevel), source.VisibleRadius);
    }
}
