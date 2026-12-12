using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.World;
using Mv = Bjarnoy.Domain.Movement.Movement;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// <see cref="ArmySight"/> against the read side's own predicate: <see cref="Sight.Contains"/> over <see cref="Mv.PositionAt"/>. One tick
/// before a predicted instant nothing has changed, at it the audience is what the read side would show.
/// </summary>
public sealed class ArmySightTests
{
    private static readonly DateTimeOffset Start = new(2030, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Tick = TimeSpan.FromTicks(1);
    private const string Owner = "o:owner";
    private const string Viewer = "o:viewer";

    /// <summary>A walk along the given hexes: hex <c>i</c> is reached (its edge crossed) at <c>(i - 0.5) * hoursPerHex</c> hours, its centre at <c>i * hoursPerHex</c>.</summary>
    private static Mv Walk(HexCoord[] path, DateTimeOffset departedAt, double hoursPerHex = 1.0)
    {
        var centres = path.Select((_, i) => i * hoursPerHex).ToList();
        var edges = path.Select((_, i) => i == 0 ? 0 : (i - 0.5) * hoursPerHex).ToList();
        return Mv.Create(departedAt, path, centres, edges, [.. path.Reverse()], centres, edges, 1_000, 1);
    }

    private static HexCoord[] Line(int fromQ, int toQ, int r = 0)
    {
        var step = fromQ <= toQ ? 1 : -1;
        return [.. Enumerable.Range(0, Math.Abs(toQ - fromQ) + 1).Select(i => new HexCoord(fromQ + (i * step), r))];
    }

    private static SightViewer Standing(string key, params SightDisc[] discs) => new(key, discs, []);

    private static SightViewer WithArmy(string key, Mv movement, int radius) => new(key, [], [new SightObserver(Guid.NewGuid(), movement, radius)]);

    private static IReadOnlySet<string> Seen(Mv target, DateTimeOffset at, SightViewer viewer) =>
        ArmySight.ViewersAt(target, at, [viewer], Owner, ownerGroupSees: false);

    [Fact]
    public void Edge_crossings_are_exactly_the_instants_the_read_sides_position_changes()
    {
        // Uneven speeds so the edge instants do not fall on whole minutes.
        var path = Line(0, 12);
        var hours = path.Select((_, i) => i * 0.37).ToList();
        var edges = path.Select((_, i) => i == 0 ? 0 : (i - 0.45) * 0.37).ToList();
        var movement = Mv.Create(Start, path, hours, edges, [.. path.Reverse()], hours, edges, 1_000, 1);

        var crossings = ArmySight.EdgeCrossings(movement, Start - TimeSpan.FromHours(1), movement.ArrivesAt + TimeSpan.FromHours(1));

        Assert.Equal(12, crossings.Count);
        foreach (var crossing in crossings)
        {
            Assert.NotEqual(movement.PositionAt(crossing.At - Tick), movement.PositionAt(crossing.At));
            Assert.Equal(movement.Path[crossing.Index], movement.PositionAt(crossing.At));
        }

        // Brute force: sampled every second, every change of position is one of the crossings.
        var changes = new List<DateTimeOffset>();
        var previous = movement.PositionAt(Start);
        for (var at = Start; at <= movement.ArrivesAt + TimeSpan.FromMinutes(1); at += TimeSpan.FromSeconds(1))
        {
            var position = movement.PositionAt(at);
            if (position != previous)
            {
                changes.Add(at);
                previous = position;
            }
        }

        Assert.Equal(crossings.Count, changes.Count);
        for (var i = 0; i < changes.Count; i++)
        {
            Assert.InRange((changes[i] - crossings[i].At).TotalSeconds, 0, 1);
        }

        // The window cuts: only what is after `after` and up to `until`.
        var window = ArmySight.EdgeCrossings(movement, crossings[2].At, crossings[5].At);
        Assert.Equal([crossings[3].At, crossings[4].At, crossings[5].At], window.Select(c => c.At));
    }

    [Theory]
    [InlineData(60, 68)]
    [InlineData(-4, 3)]
    [InlineData(-70, -60)]
    public void Chunk_crossings_are_the_edge_crossings_that_enter_another_fog_chunk(int fromQ, int toQ)
    {
        var movement = Walk(Line(fromQ, toQ), Start);

        var crossings = ArmySight.ChunkCrossings(movement, Start, movement.ArrivesAt);

        var expected = new List<int>();
        for (var i = 1; i < movement.Path.Count; i++)
        {
            if (FogChunkLayout.ChunkOf(movement.Path[i]) != FogChunkLayout.ChunkOf(movement.Path[i - 1]))
            {
                expected.Add(i);
            }
        }

        Assert.NotEmpty(expected);
        Assert.Equal(expected, crossings.Select(c => c.Index));
        Assert.All(crossings, c => Assert.Equal(Start + TimeSpan.FromHours((c.Index - 0.5) * 1.0), c.At));
    }

    [Fact]
    public void A_walk_into_a_standing_disc_is_announced_at_the_edge_crossing_that_puts_it_inside()
    {
        var target = Walk(Line(0, 20), Start);
        var viewer = Standing(Viewer, new SightDisc(new HexCoord(10, 0), 3));

        var next = ArmySight.Next(target, Owner, false, Start, Start + TimeSpan.FromDays(1), [viewer]);

        // Hex 7 is the first one within 3 of hex 10; its edge is crossed half an hour before the hex centre.
        var at = Start + TimeSpan.FromHours(6.5);
        Assert.Equal(new ArmySight.SightDueAt(at, true), next);
        Assert.Empty(Seen(target, at - Tick, viewer));
        Assert.Equal([Viewer], Seen(target, at, viewer));
        Assert.Equal(Sight.Contains([new SightDisc(new HexCoord(10, 0), 3)], target.PositionAt(at)), Seen(target, at, viewer).Count == 1);
        Assert.Equal([Viewer], ArmySight.ChangeAt(target, at, [viewer], Owner, false).Audience);
    }

    [Fact]
    public void An_army_inside_sight_is_refreshed_at_every_edge_and_at_the_edge_that_leaves()
    {
        var target = Walk(Line(0, 20), Start);
        var viewer = Standing(Viewer, new SightDisc(new HexCoord(10, 0), 3));

        var instants = new List<DateTimeOffset>();
        var after = Start;
        while (ArmySight.Next(target, Owner, false, after, Start + TimeSpan.FromDays(1), [viewer]) is { Publishes: true } due)
        {
            instants.Add(due.At);
            after = due.At;
        }

        // Hexes 7..13 are inside, so the edges into 7, 8, ..., 13 and the edge out to 14 are announced.
        Assert.Equal(Enumerable.Range(7, 8).Select(i => Start + TimeSpan.FromHours(i - 0.5)), instants);

        var exit = instants[^1];
        Assert.Equal([Viewer], Seen(target, exit - Tick, viewer));
        Assert.Empty(Seen(target, exit, viewer));
        Assert.Equal([Viewer], ArmySight.ChangeAt(target, exit, [viewer], Owner, false).Audience);
    }

    [Fact]
    public void A_standing_army_is_announced_when_an_observer_walks_into_range_and_when_it_walks_away()
    {
        var target = Walk([new HexCoord(10, 0)], Start);
        var observer = Walk(Line(0, 25), Start);
        var viewer = WithArmy(Viewer, observer, 2);

        var enter = ArmySight.Next(target, Owner, false, Start, Start + TimeSpan.FromDays(1), [viewer]);
        var enterAt = Start + TimeSpan.FromHours(7.5);
        Assert.Equal(new ArmySight.SightDueAt(enterAt, true), enter);
        Assert.Empty(Seen(target, enterAt - Tick, viewer));
        Assert.Equal([Viewer], Seen(target, enterAt, viewer));
        var entering = ArmySight.ChangeAt(target, enterAt, [viewer], Owner, false);
        Assert.False(entering.TargetMoved);
        Assert.Equal([Viewer], entering.Audience);

        // Standing inside the range, the observer's steps change nothing until it leaves: the edge into hex 13.
        var leave = ArmySight.Next(target, Owner, false, enterAt, Start + TimeSpan.FromDays(1), [viewer]);
        var leaveAt = Start + TimeSpan.FromHours(12.5);
        Assert.Equal(new ArmySight.SightDueAt(leaveAt, true), leave);
        Assert.Equal([Viewer], Seen(target, leaveAt - Tick, viewer));
        Assert.Empty(Seen(target, leaveAt, viewer));

        Assert.Null(ArmySight.Next(target, Owner, false, leaveAt, DateTimeOffset.MaxValue, [viewer]));
    }

    [Fact]
    public void Without_a_viewer_in_reach_the_horizon_comes_back_and_publishes_nothing()
    {
        var target = Walk(Line(0, 20), Start);
        var far = Standing(Viewer, new SightDisc(new HexCoord(0, 90), 3));
        var horizon = Start + TimeSpan.FromHours(4.5);

        Assert.Equal(new ArmySight.SightDueAt(horizon, false), ArmySight.Next(target, Owner, false, Start, horizon, [far]));
        Assert.Null(ArmySight.Next(target, Owner, false, Start, DateTimeOffset.MaxValue, [far]));
        Assert.Null(ArmySight.Next(target, Owner, false, Start, DateTimeOffset.MaxValue, []));
    }

    [Fact]
    public void The_owners_own_group_is_no_foreign_viewer_but_its_other_members_always_see_the_army()
    {
        var target = Walk(Line(0, 20), Start);
        var own = Standing(Owner, new SightDisc(new HexCoord(0, 0), 30));
        var at = Start + TimeSpan.FromHours(3);

        Assert.Empty(ArmySight.ViewersAt(target, at, [own], Owner, ownerGroupSees: false));
        Assert.Equal([Owner], ArmySight.ViewersAt(target, at, [own], Owner, ownerGroupSees: true));

        // A guild of several members is told about every edge its own army crosses; a lone realm is not told.
        var edgeAt = Start + TimeSpan.FromHours(3.5);
        Assert.Equal(new ArmySight.SightDueAt(edgeAt, true), ArmySight.Next(target, Owner, true, at, Start + TimeSpan.FromDays(1), [own]));
        Assert.Equal([Owner], ArmySight.ChangeAt(target, edgeAt, [own], Owner, true).Audience);
        Assert.Null(ArmySight.Next(target, Owner, false, at, DateTimeOffset.MaxValue, [own]));
    }

    [Fact]
    public void The_viewer_set_is_what_Sight_Contains_says_over_the_position_at_every_instant()
    {
        var target = Walk(Line(-8, 12), Start, 0.7);
        var observer = Walk(Line(14, -14, 2), Start, 0.9);
        var viewer = new SightViewer(Viewer, [new SightDisc(new HexCoord(-6, 0), 2)], [new SightObserver(Guid.NewGuid(), observer, 3)]);

        for (var minutes = -10; minutes < 20 * 60; minutes += 7)
        {
            var at = Start + TimeSpan.FromMinutes(minutes);
            var discs = new List<SightDisc>(viewer.Static) { new(observer.PositionAt(at), 3) };
            Assert.Equal(Sight.Contains(discs, target.PositionAt(at)), Seen(target, at, viewer).Count == 1);
        }
    }

    [Fact]
    public void The_next_explore_instant_is_the_first_crossing_whose_disc_newly_reaches_a_chunk_or_a_zone()
    {
        var movement = Walk(Line(0, 140), Start);
        var chunk = new FogChunkCoord(1, 0);
        var islandChunks = new HashSet<FogChunkCoord> { chunk };
        var zone = new SightZone(new HexCoord(100, 6), 4);
        var radius = 2;

        var next = ArmySight.NextExplore(movement, radius, Start, islandChunks, [zone]);

        // Brute force over every hex of the leg, the way the doc says it: first index whose disc newly touches a listed chunk or zone.
        var touched = new HashSet<FogChunkCoord>();
        var near = false;
        DateTimeOffset? expectedAt = null;
        var expected = ExploreReveal.None;
        for (var i = 0; i < movement.Path.Count && expectedAt is null; i++)
        {
            var reveal = ExploreReveal.None;
            foreach (var c in FogChunkLayout.ChunksOf(movement.Path[i].WithinRadius(radius)))
            {
                if (touched.Add(c) && c == chunk)
                {
                    reveal |= ExploreReveal.Camps;
                }
            }

            if (!near && HexCoord.EuclideanDistance(movement.Path[i], zone.Centre) <= zone.Radius + radius + FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon)
            {
                near = true;
                reveal |= ExploreReveal.Settlements;
            }

            if (reveal != ExploreReveal.None && i > 0)
            {
                expectedAt = Start + TimeSpan.FromHours(i - 0.5);
                expected = reveal;
            }
        }

        Assert.NotNull(expectedAt);
        Assert.Equal(expectedAt.Value, next!.Value.At);
        Assert.Equal(expected, next.Value.Reveal);
        Assert.Equal(chunk, Assert.Single(next.Value.IslandChunks));
        Assert.True(next!.Value.Reveal.HasFlag(ExploreReveal.Camps));

        // After that crossing the next one is the zone's, and after both nothing is left on this leg.
        var second = ArmySight.NextExplore(movement, radius, next.Value.At, islandChunks, [zone]);
        Assert.Equal(ExploreReveal.Settlements, second!.Value.Reveal);
        Assert.True(second.Value.At > next.Value.At);
        Assert.Null(ArmySight.NextExplore(movement, radius, second.Value.At, islandChunks, [zone]));
        Assert.Null(ArmySight.NextExplore(movement, radius, Start, new HashSet<FogChunkCoord>(), []));
    }
}
