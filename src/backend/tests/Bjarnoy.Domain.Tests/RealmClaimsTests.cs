using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>The first-claim rule and the held-hex tower connection (<c>docs/design/combat.md</c>, <c>docs/design/economy.md</c>).</summary>
public class RealmClaimsTests
{
    private static readonly Guid Island = Guid.Parse("00000000-0000-0000-0000-0000000000f1");
    private static readonly RealmKey KeyA = new("a", Island);
    private static readonly RealmKey KeyB = new("b", Island);
    private static readonly RealmKey KeyC = new("c", Island);
    private static readonly Guid IdA = Guid.Parse("00000000-0000-0000-0000-000000000001");
    private static readonly Guid IdB = Guid.Parse("00000000-0000-0000-0000-000000000002");
    private static readonly Guid IdC = Guid.Parse("00000000-0000-0000-0000-000000000003");
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private static HexCoord H(int q, int r) => new(q, r);

    private static PlacedBuilding Tower(int q, int r, int level) => new(H(q, r), BuildingType.Tower, level);

    private static ClaimRealm Realm(RealmKey key, Guid id, HexCoord centre, int longhouseLevel, params PlacedBuilding[] more) =>
        new(key, [new RealmSettlement(id, centre, [new PlacedBuilding(centre, BuildingType.Longhouse, longhouseLevel), .. more])]);

    /// <summary>Resolves one step at <c>T0 + minutes</c> and feeds the stored coverage back in.</summary>
    private sealed class Run(IGiantIndex? giants = null)
    {
        private IReadOnlyCollection<ClaimCoverage> _previous = [];
        public RealmClaims Last { get; private set; } = null!;

        public RealmClaims Step(int minutes, params ClaimRealm[] realms)
        {
            Last = RealmClaims.Resolve(realms, _previous, T0.AddMinutes(minutes), giants ?? GiantIndex.Empty);
            _previous = Last.Coverage;
            return Last;
        }
    }

    private static IEnumerable<HexCoord> RowRing(int fromQ, int toQ, int r = 0) =>
        Enumerable.Range(fromQ, toQ - fromQ + 1).Select(q => H(q, r));

    [Fact]
    public void Screenshot_case_first_claim_keeps_hexes_through_tower_upgrades()
    {
        var run = new Run();
        ClaimRealm A(int towerLevel) => towerLevel == 0
            ? Realm(KeyA, IdA, H(-5, 0), 2)
            : Realm(KeyA, IdA, H(-5, 0), 2, Tower(-2, 0, towerLevel));
        ClaimRealm B(int level) => Realm(KeyB, IdB, H(5, 0), 2, Tower(2, 0, level));

        var claims = run.Step(0, A(1), B(1));
        HexCoord[] aHexes = [H(-2, 0), H(-1, 0), H(-3, 0), H(-1, -1), H(-2, 1), H(-5, 0)];
        Assert.All(aHexes, h => Assert.True(claims.Holds(KeyA, h)));

        foreach (var level in new[] { 3, 5 })
        {
            claims = run.Step(level, A(1), B(level));
            Assert.All(aHexes, h => Assert.True(claims.Holds(KeyA, h), $"A keeps {h} at B level {level}"));
            Assert.False(claims.Holds(KeyB, H(-2, 0)));
        }

        Assert.True(claims.Holds(KeyB, H(0, 0)), "free hex goes to B");

        // A upgrades its tower: only free hexes are taken, what B holds stays B's.
        var before = claims;
        claims = run.Step(10, A(2), B(5));
        Assert.True(claims.Holds(KeyB, H(0, 0)));
        Assert.True(claims.Holds(KeyA, H(-1, 0)));
        Assert.True(claims.Holds(KeyA, H(-4, 0)), "free ground in the larger disc is A's");
        foreach (var (_, hex) in KeyedHexes(before, KeyB))
        {
            Assert.True(claims.Holds(KeyB, hex), $"B keeps {hex}");
        }

        // A's tower is destroyed: its ring hexes that B covers go to B, A's longhouse ground stays A's.
        claims = run.Step(20, A(0), B(5));
        Assert.True(claims.Holds(KeyB, H(-1, 0)));
        Assert.True(claims.Holds(KeyB, H(0, 0)));
        Assert.True(claims.Holds(KeyA, H(-2, 0)), "inside A's longhouse disc");
        Assert.True(claims.Holds(KeyA, H(-3, 0)));
        Assert.True(claims.Holds(KeyA, H(-5, 0)));
    }

    private static IEnumerable<(RealmKey, HexCoord)> KeyedHexes(RealmClaims claims, RealmKey key) =>
        claims.Coverage.Where(c => c.Realm == key && claims.Holds(key, c.Hex)).Select(c => (c.Realm, c.Hex));

    [Fact]
    public void A_claim_does_not_jump_over_a_chain_of_held_hexes()
    {
        var run = new Run();
        var band = Enumerable.Range(-4, 9).Select(r => Tower(0, r, 1)).ToArray();
        var a = Realm(KeyA, IdA, H(1, -7), 2, band);
        ClaimRealm B(int level, params PlacedBuilding[] extra) =>
            Realm(KeyB, IdB, H(6, 0), 2, [Tower(3, 0, level), .. extra]);

        var claims = run.Step(0, a, B(2));
        Assert.All(band, t => Assert.True(claims.IsTowerConnected(IdA, t.Coord), $"A's tower {t.Coord} connected"));
        Assert.True(claims.Holds(KeyA, H(0, 0)));

        claims = run.Step(1, a, B(5, Tower(-2, 0, 1)));
        // B's disc covers ground beyond the band (and keeps a coverage row there), but no path of B's hexes reaches it.
        Assert.Contains(claims.Coverage, c => c.Realm == KeyB && c.Hex.Q < -1);
        Assert.DoesNotContain(claims.Coverage.Where(c => c.Realm == KeyB && c.Hex.Q < -1), c => claims.Holds(KeyB, c.Hex));
        Assert.False(claims.IsTowerConnected(IdB, H(-2, 0)));
        Assert.True(claims.IsTowerConnected(IdB, H(3, 0)));
    }

    [Fact]
    public void A_burned_middle_tower_cuts_off_the_tower_behind_it_and_the_held_ground_stays_with_the_other_realm()
    {
        var run = new Run();
        ClaimRealm A(int level) => Realm(KeyA, IdA, H(-8, 0), 2, Tower(-5, 0, level));
        ClaimRealm B(bool middle) => middle
            ? Realm(KeyB, IdB, H(6, 0), 2, Tower(3, 0, 3), Tower(0, 0, 3))
            : Realm(KeyB, IdB, H(6, 0), 2, Tower(0, 0, 3));

        var claims = run.Step(0, A(3), B(true));
        Assert.True(claims.IsTowerConnected(IdB, H(0, 0)));
        Assert.True(claims.Holds(KeyB, H(0, 0)));

        claims = run.Step(1, A(5), B(true));
        Assert.True(claims.Holds(KeyB, H(0, 0)));
        Assert.True(claims.Holds(KeyB, H(-1, 0)));
        Assert.True(claims.IsTowerConnected(IdB, H(0, 0)));

        claims = run.Step(2, A(5), B(false));
        Assert.False(claims.IsTowerConnected(IdB, H(0, 0)));
        Assert.True(claims.Holds(KeyA, H(0, 0)));
        Assert.True(claims.Holds(KeyA, H(-1, 0)));

        claims = run.Step(3, A(5), B(true));
        Assert.True(claims.Holds(KeyA, H(0, 0)), "still A's: it covered the hex first");
        Assert.False(claims.IsTowerConnected(IdB, H(0, 0)));
        Assert.True(claims.Holds(KeyB, H(1, 0)));
    }

    [Fact]
    public void A_released_hex_goes_to_the_realm_that_covered_it_longest()
    {
        var run = new Run();
        ClaimRealm A(int level) => Realm(KeyA, IdA, H(0, 0), level);
        // C is the older settlement of the two, so only "covered longest" (B covers first) can pick B.
        ClaimRealm B(int level) => Realm(KeyB, IdC, H(6, 0), level);
        ClaimRealm C(int level) => Realm(KeyC, IdB, H(3, 3), level);
        var contested = H(3, 0);

        var claims = run.Step(0, A(2), B(1), C(1));
        Assert.True(claims.Holds(KeyA, contested));
        claims = run.Step(1, A(2), B(2), C(1));
        claims = run.Step(2, A(2), B(2), C(2));
        Assert.True(claims.Holds(KeyA, contested));

        // A's longhouse is destroyed: it covers nothing any more.
        var destroyed = Realm(KeyA, IdA, H(0, 0), 0);
        claims = run.Step(3, destroyed, B(2), C(2));
        Assert.True(claims.TryGetHolder(contested, out var holder, out var settlement));
        Assert.Equal(KeyB, holder);
        Assert.Equal(IdC, settlement);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Two_realms_reaching_a_free_hex_at_the_same_moment_the_older_settlement_wins(bool aIsOlder)
    {
        var idOfA = aIsOlder ? IdA : IdC;
        var claims = new Run().Step(0, Realm(KeyA, idOfA, H(0, 0), 2), Realm(KeyB, IdB, H(6, 0), 2));

        Assert.True(claims.TryGetHolder(H(3, 0), out var holder, out var settlement));
        var expected = aIsOlder ? (KeyA, IdA) : (KeyB, IdB);
        Assert.Equal(expected, (holder, settlement));
    }

    [Fact]
    public void A_giant_only_partly_covered_is_not_held()
    {
        var giant = new Giant(H(3, 0), "g", TileOrientation.E);
        var giants = new GiantIndex([giant]);
        var claims = new Run(giants).Step(0, Realm(KeyA, IdA, H(0, 0), 2));

        Assert.True(claims.Holds(KeyA, H(1, 0)));
        Assert.False(claims.Holds(KeyA, H(3, 0)));
        Assert.False(claims.Holds(KeyA, H(2, 0)));
        Assert.DoesNotContain(claims.Coverage, c => Giant.Footprint(giant.Anchor).Contains(c.Hex));

        var covered = new Giant(H(1, 0), "g", TileOrientation.E);
        claims = new Run(new GiantIndex([covered])).Step(0, Realm(KeyA, IdA, H(0, 0), 2));
        Assert.All(Giant.Footprint(covered.Anchor), h => Assert.True(claims.Holds(KeyA, h)));
    }

    [Fact]
    public void A_beach_camp_holds_its_own_hex_even_inside_an_older_realm()
    {
        var run = new Run();
        var a = Realm(KeyA, IdA, H(0, 0), 2);
        run.Step(0, a);

        var camp = new ClaimRealm(KeyB, [new RealmSettlement(IdB, H(2, 0), [new PlacedBuilding(H(2, 0), BuildingType.BeachCamp, 1)])]);
        var claims = run.Step(1, a, camp);

        Assert.True(claims.Holds(KeyB, H(2, 0)));
        Assert.True(claims.TryGetHolder(H(2, 0), out _, out var settlement));
        Assert.Equal(IdB, settlement);
        Assert.True(claims.Holds(KeyA, H(1, 0)));
    }

    [Fact]
    public void The_result_does_not_depend_on_the_order_of_the_input()
    {
        ClaimRealm A() => Realm(KeyA, IdA, H(-5, 0), 2, Tower(-2, 0, 2), Tower(-6, 0, 1));
        ClaimRealm B() => Realm(KeyB, IdB, H(5, 0), 2, Tower(2, 0, 5), Tower(4, 1, 1));
        ClaimRealm C() => Realm(KeyC, IdC, H(0, 5), 2, Tower(0, 2, 3));

        static string Digest(RealmClaims c) =>
            string.Join(";", c.Coverage.OrderBy(x => x.Realm.Player).ThenBy(x => x.Hex.Q).ThenBy(x => x.Hex.R)
                .Select(x => $"{x.Realm.Player}{x.Hex.Q},{x.Hex.R}@{x.Since:O}"));

        var one = new Run();
        var two = new Run();
        one.Step(0, A(), B(), C());
        two.Step(0, C(), B(), A());
        one.Step(5, A(), B(), C());
        two.Step(5, C(), A(), B());

        Assert.Equal(Digest(one.Last), Digest(two.Last));
        Assert.Equal(
            RowRing(-8, 8).Select(h => one.Last.TryGetHolder(h, out var r, out var s) ? (r, s) : default),
            RowRing(-8, 8).Select(h => two.Last.TryGetHolder(h, out var r, out var s) ? (r, s) : default));
    }
}
