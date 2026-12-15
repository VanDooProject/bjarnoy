using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests.Combat;

/// <summary>Who holds a hex (<c>docs/design/combat.md</c> section 1): the realm that claimed it first, over the stored claims.</summary>
public class TerritoryHoldersTests
{
    private static readonly Guid Island = Guid.Parse("00000000-0000-0000-0000-0000000000f1");
    private static readonly Guid Older = new("00000000-0000-7000-8000-000000000001");
    private static readonly Guid Newer = new("00000000-0000-7000-8000-000000000002");
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private static RealmKey KeyOf(Guid id) => new(id.ToString(), Island);

    private static (Guid Id, HexCoord Centre, PlacedBuilding[] Buildings) Realm(Guid id, HexCoord centre, params PlacedBuilding[] extra) =>
        (id, centre, [new(centre, BuildingType.Longhouse, 3), .. extra]);

    private static (Guid Id, HexCoord Centre, PlacedBuilding[] Buildings) Camp(Guid id, HexCoord centre) =>
        (id, centre, [new(centre, BuildingType.BeachCamp, 1)]);

    /// <summary>Every settlement is a realm of its own player; <paramref name="previous"/> are the stored coverage rows.</summary>
    private static (ClaimHolders Holders, IReadOnlyDictionary<Guid, TerritoryClaimant> Claimants) Resolve(
        IReadOnlyCollection<ClaimCoverage>? previous = null, params (Guid Id, HexCoord Centre, PlacedBuilding[] Buildings)[] settlements)
    {
        var realms = settlements
            .Select(s => new ClaimRealm(KeyOf(s.Id), [new RealmSettlement(s.Id, s.Centre, s.Buildings)]))
            .ToList();
        var claims = RealmClaims.Resolve(realms, previous ?? [], T0, GiantIndex.Empty, ClaimGround.Everywhere);
        var claimants = settlements.ToDictionary(
            s => s.Id,
            s => new TerritoryClaimant(
                s.Id, s.Centre, s.Buildings,
                ConnectedRealm.FromClaims(claims, KeyOf(s.Id), [new RealmSettlement(s.Id, s.Centre, s.Buildings)])));
        return (new ClaimHolders(claims), claimants);
    }

    private static TerritoryHolder? HolderOf(HexCoord hex, params (Guid Id, HexCoord Centre, PlacedBuilding[] Buildings)[] settlements)
    {
        var (holders, claimants) = Resolve(null, settlements);
        return TerritoryHolders.HolderOf(hex, holders, claimants);
    }

    [Fact]
    public void A_hex_nobody_claims_has_no_holder() =>
        Assert.Null(HolderOf(new HexCoord(500, 500), Realm(Older, new HexCoord(0, 0))));

    [Fact]
    public void The_holder_gives_its_full_tower_bonus()
    {
        var tower = new PlacedBuilding(new HexCoord(1, 0), BuildingType.Tower, 4);

        var holder = HolderOf(new HexCoord(0, 2), Realm(Older, new HexCoord(0, 0), tower));

        Assert.Equal(new TerritoryHolder(Older, BuildingCatalogue.TowerDefenseBonusPercent(4)), holder);
    }

    [Fact]
    public void Claimed_at_the_same_moment_the_older_settlement_holds_the_hex_whichever_is_listed_first()
    {
        var older = Realm(Older, new HexCoord(0, 0));
        var newer = Realm(Newer, new HexCoord(1, 0));
        var hex = new HexCoord(1, 0);

        Assert.Equal(Older, HolderOf(hex, newer, older)!.Value.SettlementId);
        Assert.Equal(Older, HolderOf(hex, older, newer)!.Value.SettlementId);
    }

    [Fact]
    public void The_realm_that_claimed_the_hex_first_holds_it_not_the_oldest_settlement()
    {
        var older = Realm(Older, new HexCoord(0, 0));
        var newer = Realm(Newer, new HexCoord(1, 0));
        var hex = new HexCoord(1, 0);
        // The newer realm has covered the hex since T0; the older one's claim only reached it an hour later.
        IReadOnlyCollection<ClaimCoverage> previous =
        [
            new(KeyOf(Newer), hex, T0.AddHours(-2)),
            new(KeyOf(Older), hex, T0.AddHours(-1)),
        ];

        var (holders, claimants) = Resolve(previous, older, newer);

        Assert.Equal(Newer, TerritoryHolders.HolderOf(hex, holders, claimants)!.Value.SettlementId);
    }

    [Fact]
    public void A_beach_camp_holds_its_own_hex_even_inside_an_older_realm()
    {
        var older = Realm(Older, new HexCoord(0, 0));
        var camp = Camp(Newer, new HexCoord(1, 0));
        var (holders, claimants) = Resolve(null, older, camp);

        Assert.Equal(Newer, TerritoryHolders.HolderOf(new HexCoord(1, 0), holders, claimants)!.Value.SettlementId);
        Assert.Equal(Older, TerritoryHolders.HolderOf(new HexCoord(0, 1), holders, claimants)!.Value.SettlementId);
    }

    [Fact]
    public void Realms_of_two_islands_overlapping_over_sea_follow_the_first_claim_not_the_settlement_id()
    {
        // Older has the smaller id, but Newer's realm (on another island) covered the shared sea hex first.
        var otherIsland = Guid.Parse("00000000-0000-0000-0000-0000000000f2");
        var older = new ClaimRealm(KeyOf(Older), [new RealmSettlement(Older, new HexCoord(0, 0), [new(new HexCoord(0, 0), BuildingType.Longhouse, 3)])]);
        var newerKey = new RealmKey("b", otherIsland);
        var newer = new ClaimRealm(newerKey, [new RealmSettlement(Newer, new HexCoord(1, 0), [new(new HexCoord(1, 0), BuildingType.Longhouse, 3)])]);
        var shared = new HexCoord(1, 0);
        var previous = new[]
        {
            new ClaimCoverage(newerKey, shared, T0.AddHours(-2)),
            new ClaimCoverage(KeyOf(Older), shared, T0.AddHours(-1)),
        };

        var holders = new ClaimHolders(RealmClaims.Resolve([older, newer], previous, T0, GiantIndex.Empty, ClaimGround.Everywhere));

        Assert.True(holders.TryGetHolder(shared, out var realm, out var settlement));
        Assert.Equal(newerKey, realm);
        Assert.Equal(Newer, settlement);
        Assert.False(holders.IsHeld(new HexCoord(40, 0)));
    }
}
