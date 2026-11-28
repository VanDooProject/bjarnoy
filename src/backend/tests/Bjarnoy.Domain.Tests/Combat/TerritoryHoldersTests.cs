using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests.Combat;

public class TerritoryHoldersTests
{
    private static readonly Guid Older = new("00000000-0000-7000-8000-000000000001");
    private static readonly Guid Newer = new("00000000-0000-7000-8000-000000000002");

    private static TerritoryClaimant Realm(Guid id, HexCoord centre, params PlacedBuilding[] extra)
    {
        PlacedBuilding[] buildings = [new(centre, BuildingType.Longhouse, 3), .. extra];
        return new TerritoryClaimant(id, centre, buildings, ConnectedRealm.Resolve([new RealmSettlement(id, centre, buildings)]));
    }

    private static TerritoryClaimant Camp(Guid id, HexCoord centre)
    {
        PlacedBuilding[] buildings = [new(centre, BuildingType.BeachCamp, 1)];
        return new TerritoryClaimant(id, centre, buildings, ConnectedRealm.Resolve([new RealmSettlement(id, centre, buildings)]));
    }

    [Fact]
    public void A_hex_nobody_claims_has_no_holder() =>
        Assert.Null(TerritoryHolders.HolderOf(new HexCoord(500, 500), [Realm(Older, new HexCoord(0, 0))]));

    [Fact]
    public void The_holder_gives_its_full_tower_bonus()
    {
        var tower = new PlacedBuilding(new HexCoord(1, 0), BuildingType.Tower, 4);

        var holder = TerritoryHolders.HolderOf(new HexCoord(0, 2), [Realm(Older, new HexCoord(0, 0), tower)]);

        Assert.Equal(new TerritoryHolder(Older, BuildingCatalogue.TowerDefenseBonusPercent(4)), holder);
    }

    [Fact]
    public void Where_two_realms_overlap_the_older_settlement_holds_the_hex_whichever_is_listed_first()
    {
        var older = Realm(Older, new HexCoord(0, 0));
        var newer = Realm(Newer, new HexCoord(1, 0));
        var hex = new HexCoord(1, 0);

        Assert.Equal(Older, TerritoryHolders.HolderOf(hex, [newer, older])!.Value.SettlementId);
        Assert.Equal(Older, TerritoryHolders.HolderOf(hex, [older, newer])!.Value.SettlementId);
    }

    [Fact]
    public void A_beach_camp_holds_its_own_hex_even_inside_an_older_realm()
    {
        var older = Realm(Older, new HexCoord(0, 0));
        var camp = Camp(Newer, new HexCoord(1, 0));

        Assert.Equal(Newer, TerritoryHolders.HolderOf(new HexCoord(1, 0), [older, camp])!.Value.SettlementId);
        Assert.Equal(Older, TerritoryHolders.HolderOf(new HexCoord(0, 1), [older, camp])!.Value.SettlementId);
    }
}
