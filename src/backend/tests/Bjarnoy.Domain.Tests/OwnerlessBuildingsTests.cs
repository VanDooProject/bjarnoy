using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// A building that belongs to no one (<c>docs/design/economy.md</c> section 5): the realm that holds its hex takes it over (where two
/// realms overlap, the one that claimed the hex first); outside every realm it decays like any building outside a realm.
/// </summary>
public class OwnerlessBuildingsTests
{
    private static readonly DateTimeOffset T0 = DateTimeOffset.UnixEpoch;
    private static readonly Guid Island = Guid.Parse("00000000-0000-0000-0000-0000000000f1");
    private static readonly Guid Old = Guid.Parse("00000000-0000-0000-0000-0000000000a1");
    private static readonly Guid Young = Guid.Parse("00000000-0000-0000-0000-0000000000a2");
    private static readonly HexCoord Building = new(4, 0);

    private static RealmKey KeyOf(Guid id) => new(id.ToString(), Island);

    private static ClaimRealm Realm(Guid id, HexCoord centre) =>
        new(KeyOf(id), [new RealmSettlement(id, centre, [new PlacedBuilding(centre, BuildingType.Longhouse, 2)])]);

    private static ClaimHolders Holders(IReadOnlyCollection<ClaimCoverage>? previous, params ClaimRealm[] realms) =>
        new(RealmClaims.Resolve(realms, previous ?? [], T0, GiantIndex.Empty, ClaimGround.Everywhere));

    [Fact]
    public void NoRealmReachesIt_NoOneTakesIt() =>
        Assert.Null(OwnerlessBuildings.TakenBy(Building, Holders(null, Realm(Old, new HexCoord(20, 0)))));

    [Fact]
    public void NoSettlementAtAll_NoOneTakesIt() =>
        Assert.Null(OwnerlessBuildings.TakenBy(Building, ClaimHolders.Empty));

    [Fact]
    public void ARealmThatReachesIt_TakesIt() =>
        Assert.Equal(Young, OwnerlessBuildings.TakenBy(Building, Holders(null, Realm(Old, new HexCoord(20, 0)), Realm(Young, new HexCoord(2, 0)))));

    [Fact]
    public void WhereSeveralRealmsReachItAtTheSameMoment_TheOlderSettlementTakesIt()
    {
        var young = Realm(Young, new HexCoord(2, 0));
        var old = Realm(Old, new HexCoord(6, 0));

        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, Holders(null, young, old)));
        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, Holders(null, old, young)));
    }

    [Fact]
    public void WhereSeveralRealmsReachIt_TheRealmThatClaimedTheHexFirstTakesIt()
    {
        var young = Realm(Young, new HexCoord(2, 0));
        var old = Realm(Old, new HexCoord(6, 0));
        // Young has covered its whole disc for 5 hours, Old only the contested hex for 1.
        IReadOnlyCollection<ClaimCoverage> previous =
        [
            .. new HexCoord(2, 0).WithinRadius(3).Select(h => new ClaimCoverage(KeyOf(Young), h, T0.AddHours(-5))),
            new(KeyOf(Old), Building, T0.AddHours(-1)),
        ];

        Assert.Equal(Young, OwnerlessBuildings.TakenBy(Building, Holders(previous, old, young)));
    }

    [Fact]
    public void TheOlderSettlementDoesNotWinWhenItsClaimDoesNotReachIt() =>
        Assert.Equal(Young, OwnerlessBuildings.TakenBy(Building, Holders(null, Realm(Old, new HexCoord(30, 0)), Realm(Young, new HexCoord(2, 0)))));

    [Fact]
    public void ADiscEdgeCountsAsReached() =>
        Assert.Equal(Old, OwnerlessBuildings.TakenBy(Building, Holders(null, Realm(Old, new HexCoord(1, 0)))));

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
