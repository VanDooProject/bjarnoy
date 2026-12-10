using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// A building that belongs to no one (<c>docs/design/economy.md</c> section 5): the oldest settlement among those whose claim covers it takes it
/// over; outside every claim it decays like any building outside a realm.
/// </summary>
public class OwnerlessBuildingsTests
{
    private static readonly DateTimeOffset T0 = DateTimeOffset.UnixEpoch;
    private static readonly Guid Old = Guid.Parse("00000000-0000-0000-0000-0000000000a1");
    private static readonly Guid Young = Guid.Parse("00000000-0000-0000-0000-0000000000a2");
    private static readonly HexCoord Building = new(4, 0);

    private static TakeoverCandidate Candidate(Guid id, int foundedHoursAfterT0, params (HexCoord Centre, int Radius)[] discs) =>
        new(id, T0.AddHours(foundedHoursAfterT0), discs);

    [Fact]
    public void NoRealmReachesIt_NoOneTakesIt()
    {
        var far = Candidate(Old, 0, (new HexCoord(20, 0), 3));

        Assert.Null(OwnerlessBuildings.TakenBy(Building, [far], GiantIndex.Empty));
    }

    [Fact]
    public void NoSettlementAtAll_NoOneTakesIt() =>
        Assert.Null(OwnerlessBuildings.TakenBy(Building, [], GiantIndex.Empty));

    [Fact]
    public void ARealmThatReachesIt_TakesIt()
    {
        var reaching = Candidate(Young, 5, (new HexCoord(2, 0), 3));
        var other = Candidate(Old, 0, (new HexCoord(20, 0), 3));

        Assert.Equal(Young, OwnerlessBuildings.TakenBy(Building, [other, reaching], GiantIndex.Empty));
    }

    [Fact]
    public void WhereSeveralRealmsReachIt_TheOldestSettlementTakesIt()
    {
        var young = Candidate(Young, 10, (new HexCoord(2, 0), 3));
        var old = Candidate(Old, 1, (new HexCoord(6, 0), 3));

        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, [young, old], GiantIndex.Empty));
        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, [old, young], GiantIndex.Empty));
    }

    [Fact]
    public void TheOlderSettlementDoesNotWinWhenItsClaimDoesNotReachIt()
    {
        var young = Candidate(Young, 10, (new HexCoord(2, 0), 3));
        var oldButFar = Candidate(Old, 0, (new HexCoord(30, 0), 3));

        Assert.Equal(Young, OwnerlessBuildings.TakenBy(Building, [oldButFar, young], GiantIndex.Empty));
    }

    [Fact]
    public void FoundedAtTheSameInstant_TheSmallerIdWins()
    {
        var a = Candidate(Young, 0, (new HexCoord(2, 0), 3));
        var b = Candidate(Old, 0, (new HexCoord(6, 0), 3));

        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, [a, b], GiantIndex.Empty));
    }

    [Fact]
    public void ADiscEdgeCountsAsReached()
    {
        var edge = Candidate(Old, 0, (new HexCoord(0, 0), 4));

        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, [edge], GiantIndex.Empty));
    }

    [Fact]
    public void ABuildingOutsideEveryRealm_DecaysThroughTheOneRealmRule()
    {
        var tower = new PlacedBuilding(Building, BuildingType.Tower, 3, OutsideRealmSince: T0);
        var interval = BuildingCatalogue.DecayInterval(BuildingType.Tower);

        Assert.Equal(RealmStep.None, RealmDecay.StepFor(tower, isInside: false, T0 + (interval / 2)));
        Assert.Equal(new RealmStep(RealmStepKind.Decay, 2), RealmDecay.StepFor(tower, isInside: false, T0 + (interval * 2)));
    }

    [Fact]
    public void ABuildingASettlementTakesOver_StopsDecaying()
    {
        var tower = new PlacedBuilding(Building, BuildingType.Tower, 3, OutsideRealmSince: T0);

        Assert.Equal(new RealmStep(RealmStepKind.ReturnToRealm), RealmDecay.StepFor(tower, isInside: true, T0.AddDays(30)));
    }

    [Fact]
    public void AFreshlyOrphanedBuilding_IsMarkedOutside()
    {
        var tower = new PlacedBuilding(Building, BuildingType.Tower, 3);

        Assert.Equal(new RealmStep(RealmStepKind.LeaveRealm), RealmDecay.StepFor(tower, isInside: false, T0));
    }
}
