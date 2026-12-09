using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests.Settlers;

public class FoundingTests
{
    [Fact]
    public void Five_settlers_cost_the_same_in_total_as_the_former_three_settler_units()
    {
        var cost = UnitCatalogue.Get(UnitType.Settler).TrainingCost * Founding.RequiredSettlers;

        Assert.Equal(600, cost.Wood);
        Assert.Equal(450, cost.Stone);
        Assert.Equal(300, cost.Food);
        Assert.Equal(300, cost.Iron);
    }

    [Fact]
    public void IsHexFoundable_is_true_when_no_settlement_is_claimed_nearby()
    {
        var target = new HexCoord(50, 50);

        Assert.True(Founding.IsHexFoundable(target, [], minimumSpacing: 3));
    }

    [Fact]
    public void IsHexFoundable_is_false_on_a_giant_hex_regardless_of_spacing()
    {
        var target = new HexCoord(50, 50);
        var giants = new GiantIndex([new Giant(target, "giantmountain", TileOrientation.E)]);

        // No claimed settlements anywhere nearby — spacing alone would allow
        // it — but the giant rule refuses it outright.
        Assert.False(Founding.IsHexFoundable(target, [], minimumSpacing: 3, giants));
    }

    [Fact]
    public void IsHexFoundable_is_false_on_a_river_hex_regardless_of_spacing_and_ground()
    {
        var target = new HexCoord(50, 50);

        // The river replaces the ground under it: any river tile refuses, a neighbouring hex does not.
        Assert.False(Founding.IsHexFoundable(target, [], minimumSpacing: 3, isRiver: hex => hex == target));
        Assert.True(Founding.IsHexFoundable(target, [], minimumSpacing: 3, isRiver: hex => hex == new HexCoord(51, 50)));
    }

    [Fact]
    public void IsHexFoundable_is_true_for_a_non_giant_hex_when_a_giant_index_is_supplied()
    {
        var target = new HexCoord(50, 50);
        var giants = new GiantIndex([new Giant(new HexCoord(0, 0), "giantmountain", TileOrientation.E)]);

        Assert.True(Founding.IsHexFoundable(target, [], minimumSpacing: 3, giants));
    }

    [Theory]
    [InlineData(Terrain.Grass, false, true)]
    [InlineData(Terrain.Sand, false, true)]
    [InlineData(Terrain.Forest, false, false)]
    [InlineData(Terrain.Mountain, false, false)]
    [InlineData(Terrain.Bog, false, false)]
    [InlineData(Terrain.Sea, false, false)]
    [InlineData(Terrain.Grass, true, false)]
    [InlineData(Terrain.Sand, true, true)]
    [InlineData(Terrain.Forest, true, false)]
    public void GroundAllows_takes_grass_and_sand_by_land_and_sand_only_by_sea(Terrain terrain, bool byFleet, bool expected)
    {
        Assert.Equal(expected, Founding.GroundAllows(terrain, byFleet));
    }

    [Fact]
    public void IsHexFoundable_counts_a_tower_disc_the_longhouse_disc_alone_would_clear()
    {
        var longhouse = (Centre: new HexCoord(0, 0), Radius: 3);
        var tower = (Centre: new HexCoord(10, 0), Radius: 2);
        var target = new HexCoord(14, 0);

        // 11 hexes beyond the Longhouse border: clear of 3. The tower disc ends at 12, leaving only 2.
        Assert.True(Founding.IsHexFoundable(target, [longhouse], minimumSpacing: 3));
        Assert.False(Founding.IsHexFoundable(target, [longhouse, tower], minimumSpacing: 3));
    }

    [Fact]
    public void IsHexFoundable_is_false_inside_another_settlements_claim()
    {
        var settlements = new[] { (Centre: new HexCoord(0, 0), ClaimRadius: 3) };

        // Distance 2, inside the claim radius entirely.
        Assert.False(Founding.IsHexFoundable(new HexCoord(2, 0), settlements, minimumSpacing: 3));
    }

    [Fact]
    public void IsHexFoundable_is_false_within_the_spacing_buffer_past_the_border()
    {
        var settlements = new[] { (Centre: new HexCoord(0, 0), ClaimRadius: 3) };

        // Distance 5: 2 hexes clear of the border, less than the required 3.
        Assert.False(Founding.IsHexFoundable(new HexCoord(5, 0), settlements, minimumSpacing: 3));
    }

    [Fact]
    public void IsHexFoundable_is_true_exactly_at_the_spacing_buffer()
    {
        var settlements = new[] { (Centre: new HexCoord(0, 0), ClaimRadius: 3) };

        // Distance 6: exactly 3 hexes clear of the border.
        Assert.True(Founding.IsHexFoundable(new HexCoord(6, 0), settlements, minimumSpacing: 3));
    }

    [Fact]
    public void IsHexFoundable_checks_every_settlement_not_just_the_nearest()
    {
        var settlements = new[]
        {
            (Centre: new HexCoord(0, 0), ClaimRadius: 1),
            (Centre: new HexCoord(20, 0), ClaimRadius: 3),
        };

        // Clear of the first settlement but inside the spacing buffer of the second.
        Assert.False(Founding.IsHexFoundable(new HexCoord(18, 0), settlements, minimumSpacing: 3));
    }

    // CheckSpacing mirrors FoundAsync's own two-phase check byte-for-byte —
    // the landing-page plot-suggestion service (PlotReservationService) must
    // never disagree with founding about whether a plot is free.
    [Fact]
    public void CheckSpacing_is_ok_with_no_neighbours()
    {
        var verdict = Founding.CheckSpacing(new HexCoord(50, 50), [], minimumSpacing: 15, safetyMargin: 2);

        Assert.Equal(Founding.SpacingVerdict.Ok, verdict);
    }

    [Fact]
    public void CheckSpacing_reports_PlotTaken_on_an_exact_centre_match()
    {
        var neighbour = new Founding.NeighbourSnapshot(
            new HexCoord(0, 0), [new PlacedBuilding(new HexCoord(0, 0), BuildingType.Longhouse, 1)]);

        var verdict = Founding.CheckSpacing(new HexCoord(0, 0), [neighbour], minimumSpacing: 15, safetyMargin: 2);

        Assert.Equal(Founding.SpacingVerdict.PlotTaken, verdict);
    }

    [Fact]
    public void CheckSpacing_reports_TooClose_within_the_centre_distance_phase()
    {
        var neighbour = new Founding.NeighbourSnapshot(
            new HexCoord(0, 0), [new PlacedBuilding(new HexCoord(0, 0), BuildingType.Longhouse, 1)]);

        // Distance 10, less than minimumSpacing 15, but well outside a
        // level-1 longhouse's real claim disc — only phase 1 catches this.
        var verdict = Founding.CheckSpacing(new HexCoord(10, 0), [neighbour], minimumSpacing: 15, safetyMargin: 2);

        Assert.Equal(Founding.SpacingVerdict.TooClose, verdict);
    }

    [Fact]
    public void CheckSpacing_reports_TooClose_when_a_tower_chain_reaches_past_the_centre_distance_phase()
    {
        // A max-level longhouse (claim radius 3) plus a connected max-level tower
        // (TowerClaimRadius(5)) placed right at that border, chaining real
        // territory out past minimumSpacing's own centre-only radius — the
        // same scenario SettlementEndpointsTests already covers for
        // FoundAsync itself.
        var towerClaimRadius = Settlement.TowerClaimRadius(5);
        var neighbour = new Founding.NeighbourSnapshot(
            new HexCoord(0, 0),
            [
                new PlacedBuilding(new HexCoord(0, 0), BuildingType.Longhouse, 10),
                new PlacedBuilding(new HexCoord(3, 0), BuildingType.Tower, 5),
            ]);

        var candidate = new HexCoord(3 + towerClaimRadius + 2, 0);

        // minimumSpacing 8 sits below the tower chain's reach (3 + 5 rings): only the real claim discs can catch these.
        var verdict = Founding.CheckSpacing(candidate, [neighbour], minimumSpacing: 8, safetyMargin: 2);

        Assert.Equal(Founding.SpacingVerdict.TooClose, verdict);
    }

    [Fact]
    public void CheckSpacing_is_ok_just_past_a_tower_chains_reach()
    {
        var towerClaimRadius = Settlement.TowerClaimRadius(5);
        var neighbour = new Founding.NeighbourSnapshot(
            new HexCoord(0, 0),
            [
                new PlacedBuilding(new HexCoord(0, 0), BuildingType.Longhouse, 10),
                new PlacedBuilding(new HexCoord(3, 0), BuildingType.Tower, 5),
            ]);

        var candidate = new HexCoord(3 + towerClaimRadius + 3, 0);

        // minimumSpacing 8 sits below the tower chain's reach (3 + 5 rings): only the real claim discs can catch these.
        var verdict = Founding.CheckSpacing(candidate, [neighbour], minimumSpacing: 8, safetyMargin: 2);

        Assert.Equal(Founding.SpacingVerdict.Ok, verdict);
    }
}
