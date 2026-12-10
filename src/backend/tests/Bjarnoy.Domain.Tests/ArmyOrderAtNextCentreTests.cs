using Bjarnoy.Domain.Armies;
using MovementLeg = Bjarnoy.Domain.Movement.Movement;
using Bjarnoy.Domain.World;
using static Bjarnoy.Domain.Tests.ArmyFieldRetreatTests;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// An order given to an army on the move (recall, field order, retarget, rehome) takes effect at the centre of the next hex on its route
/// (<c>docs/design/troop-movement-range.md</c> §3a) and must not move the marker: a client interpolates centre to centre, so the position
/// the order is built from may not be the edge-switching <c>PositionAt</c>.
/// </summary>
public sealed class ArmyOrderAtNextCentreTests
{
    /// <summary>The marker as a client draws it: interpolated from the centre it last passed to the next one (<c>CentreIndexAt</c>).</summary>
    private static (double Q, double R) Marker(MovementLeg leg, DateTimeOffset now)
    {
        var i = leg.CentreIndexAt(now);
        if (i >= leg.Path.Count - 1)
        {
            return (leg.Path[^1].Q, leg.Path[^1].R);
        }

        var elapsed = (now - leg.DepartedAt).TotalHours;
        var t = Math.Clamp((elapsed - leg.CumulativeHours[i]) / (leg.CumulativeHours[i + 1] - leg.CumulativeHours[i]), 0, 1);
        return (
            leg.Path[i].Q + ((leg.Path[i + 1].Q - leg.Path[i].Q) * t),
            leg.Path[i].R + ((leg.Path[i + 1].R - leg.Path[i].R) * t));
    }

    /// <summary>An instant on the outbound leg of <paramref name="leg"/> between the centre of hex <paramref name="index"/> - 1 and hex <paramref name="index"/>, before (<paramref name="afterEdge"/> false) or after the shared edge.</summary>
    private static DateTimeOffset MidEdge(MovementLeg leg, int index, bool afterEdge)
    {
        var from = leg.CumulativeHours[index - 1];
        var edge = leg.EdgeHours[index];
        var to = leg.CumulativeHours[index];
        var hours = afterEdge ? (edge + to) / 2 : (from + edge) / 2;
        return leg.DepartedAt + TimeSpan.FromHours(hours);
    }

    private static void AssertSameMarker(MovementLeg before, DateTimeOffset beforeNow, MovementLeg after, DateTimeOffset afterNow)
    {
        var (bq, br) = Marker(before, beforeNow);
        var (aq, ar) = Marker(after, afterNow);
        Assert.Equal(bq, aq, 6);
        Assert.Equal(br, ar, 6);
    }

    [Fact]
    public void NextCentre_is_the_centre_ahead_of_the_marker_and_the_instant_it_gets_there()
    {
        var leg = MovementOf(Marching(provisions: 400));
        var now = MidEdge(leg, 3, afterEdge: true);

        var (hex, at, index) = leg.NextCentre(now);

        Assert.Equal(3, index);
        Assert.Equal(leg.Path[3], hex);
        Assert.Equal(leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[3]), at);
        Assert.True(at > now);
        // PositionAt already switched to hex 3 at the edge, while the marker is still behind it.
        Assert.Equal(leg.Path[3], leg.PositionAt(now));
        Assert.Equal(2, leg.CentreIndexAt(now));
    }

    [Fact]
    public void NextCentre_on_a_centre_or_after_the_end_is_that_hex_now()
    {
        var leg = MovementOf(Marching(provisions: 400));
        var onCentre = leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[2]);

        Assert.Equal((leg.Path[2], onCentre, 2), leg.NextCentre(onCentre));
        Assert.Equal((leg.Path[0], leg.DepartedAt, 0), leg.NextCentre(leg.DepartedAt));

        var after = leg.ArrivesAt.AddHours(1);
        Assert.Equal((leg.Path[^1], after, leg.Path.Count - 1), leg.NextCentre(after));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Recall_mid_edge_does_not_move_the_marker(bool afterEdge)
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3, afterEdge);

        var recalled = army.Recall(now, Home, Strip)!;
        var home = MovementOf(recalled);

        AssertSameMarker(leg, now, home, now);
        Assert.True(home.IsReturning);
        Assert.Equal(Home, home.Path[^1]);
        // It walks on to the next centre first, then turns: hex 3 is the second hex of the way home.
        Assert.Equal(leg.Path[2], home.Path[0]);
        Assert.Equal(leg.Path[3], home.Path[1]);
        Assert.Equal(leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[3]), home.DepartedAt + TimeSpan.FromHours(home.CumulativeHours[1]));
        Assert.Equal(army.ProvisionsAt(now), recalled.ProvisionsAt(now), 6);
    }

    [Fact]
    public void Recall_keeps_the_marker_continuous_while_it_walks_to_the_next_centre()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3, afterEdge: true);
        var home = MovementOf(army.Recall(now, Home, Strip)!);

        // Up to the next centre the marker stays on the old leg's path, with the old leg's timings.
        for (var minutes = 0; minutes <= 10; minutes++)
        {
            var at = now.AddMinutes(minutes);
            if (at > leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[3]))
            {
                break;
            }

            AssertSameMarker(leg, at, home, at);
        }
    }

    [Fact]
    public void Recall_on_a_centre_departs_at_once()
    {
        var army = Marching(provisions: 400);
        var leg = MovementOf(army);
        var now = leg.DepartedAt + TimeSpan.FromHours(leg.CumulativeHours[2]);

        var home = MovementOf(army.Recall(now, Home, Strip)!);

        Assert.Equal(now, home.DepartedAt);
        Assert.Equal(leg.Path[2], home.Path[0]);
    }

    [Fact]
    public void A_field_order_to_a_fleeing_army_mid_edge_does_not_move_the_marker()
    {
        var battleAt = T0.AddHours(6);
        var army = Marching(provisions: 400).ForceFieldRetreat(battleAt, new HexCoord(4, 0), Home, Strip);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 2, afterEdge: true);

        var result = Army.PlanFieldOrder(army, [], new HexCoord(6, 1), Home, now, Strip, isPremium: false);

        Assert.True(result.Accepted, result.Rejection.ToString());
        var ordered = MovementOf(result.Army!);
        AssertSameMarker(leg, now, ordered, now);
        Assert.Equal(leg.Path[2], ordered.Path[1]);
        Assert.Equal(new HexCoord(6, 1), ordered.Path[^1]);
        Assert.Equal(army.ProvisionsAt(now), result.Army!.ProvisionsAt(now), 6);
    }

    [Fact]
    public void Retargeting_a_founding_convoy_mid_edge_does_not_move_the_marker()
    {
        var army = Marching(provisions: 400) with { Mission = ArmyMission.Found };
        var leg = MovementOf(army);
        var now = MidEdge(leg, 3, afterEdge: false);

        var result = Army.RetargetFounding(army, new HexCoord(6, 2), now, Home, Strip);

        Assert.True(result.Accepted, result.Rejection.ToString());
        var retargeted = MovementOf(result.Army!);
        AssertSameMarker(leg, now, retargeted, now);
        Assert.Equal(new HexCoord(6, 2), retargeted.Path[^1]);
        Assert.Equal(army.ProvisionsAt(now), result.Army!.ProvisionsAt(now), 6);
    }

    [Fact]
    public void Rehoming_a_returning_army_mid_edge_does_not_move_the_marker()
    {
        var battleAt = T0.AddHours(6);
        var army = Marching(provisions: 400).ForceFieldRetreat(battleAt, new HexCoord(4, 0), Home, Strip);
        var leg = MovementOf(army);
        var now = MidEdge(leg, 2, afterEdge: true);

        var rehomed = army.RehomedTo(new HexCoord(1, 2), now, Strip)!;

        var march = MovementOf(rehomed);
        AssertSameMarker(leg, now, march, now);
        Assert.Equal(new HexCoord(1, 2), march.Path[^1]);
        Assert.Equal(army.ProvisionsAt(now), rehomed.ProvisionsAt(now), 6);
    }
}
