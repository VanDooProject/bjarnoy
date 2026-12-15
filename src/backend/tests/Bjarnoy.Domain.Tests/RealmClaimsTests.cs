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
    private sealed class Run(IGiantIndex? giants = null, IClaimGround? ground = null)
    {
        private IReadOnlyCollection<ClaimCoverage> _previous = [];
        public RealmClaims Last { get; private set; } = null!;

        public RealmClaims Step(int minutes, params ClaimRealm[] realms)
        {
            Last = RealmClaims.Resolve(realms, _previous, T0.AddMinutes(minutes), giants ?? GiantIndex.Empty, ground ?? ClaimGround.Everywhere);
            _previous = Last.Coverage;
            return Last;
        }
    }

    private static IEnumerable<HexCoord> RowRing(int fromQ, int toQ, int r = 0) =>
        Enumerable.Range(fromQ, toQ - fromQ + 1).Select(q => H(q, r));

    [Fact]
    public void Resolving_again_later_with_no_disc_changed_gives_the_same_claims()
    {
        // The skip in LinkedStore.Relink rests on this: the stored rows of a resolve are its own fixpoint, whatever the instant.
        var run = new Run();
        ClaimRealm[] realms =
        [
            Realm(KeyA, IdA, H(-5, 0), 2, Tower(-2, 0, 1)),
            Realm(KeyB, IdB, H(5, 0), 2, Tower(2, 0, 3)),
            Realm(KeyC, IdC, H(0, 4), 1),
        ];

        var first = run.Step(0, realms);
        var later = run.Step(600, realms);

        Assert.Equal(first.Coverage.ToHashSet(), later.Coverage.ToHashSet());
        Assert.Equal(first.Holders().ToHashSet(), later.Holders().ToHashSet());
    }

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
    public void A_realm_that_held_a_hex_keeps_it_when_an_earlier_coverer_becomes_adjacent()
    {
        // Golden case (shared with realmClaims.test.ts). H = (-2,0) is the western tip of B's tower disc.
        // t0: A (centre (0,-4), towers at (0,-1), (0,0), (-1,1)) holds H's three neighbours (-1,0), (-1,-1), (-2,1) but does not cover H.
        // t1: B arrives and covers H from now on; B cannot reach it (every neighbour of H is A's), so H stays free.
        // t2: A's tower on (-1,-1) completes and reaches H: A holds H, since t2 (later than B's t1).
        // t3: A's other towers fall; the ground around (0,0) and (-2,1) is free, B floods in and is adjacent to H.
        //     B covered H first, but A held it and still covers it, so A keeps it.
        var run = new Run();
        var h = H(-2, 0);
        ClaimRealm A(params PlacedBuilding[] towers) => Realm(KeyA, IdA, H(0, -4), 2, towers);
        ClaimRealm B() => Realm(KeyB, IdB, H(6, 0), 2, Tower(3, 0, 5));
        PlacedBuilding[] pocket = [Tower(0, -1, 1), Tower(0, 0, 1), Tower(-1, 1, 1)];

        var claims = run.Step(0, A(pocket));
        Assert.True(claims.Holds(KeyA, H(-1, 0)));
        Assert.True(claims.Holds(KeyA, H(-1, -1)));
        Assert.True(claims.Holds(KeyA, H(-2, 1)));
        Assert.False(claims.Holds(KeyA, h));

        claims = run.Step(1, A(pocket), B());
        Assert.Contains(claims.Coverage, c => c.Realm == KeyB && c.Hex == h && c.Since == T0.AddMinutes(1));
        Assert.False(claims.TryGetHolder(h, out _, out _), "B covers H but cannot reach it");

        claims = run.Step(2, A([.. pocket, Tower(-1, -1, 1)]), B());
        Assert.True(claims.Holds(KeyA, h));
        Assert.Contains(claims.Coverage, c => c.Realm == KeyA && c.Hex == h && c.Since == T0.AddMinutes(2) && c.Held);

        claims = run.Step(3, A(Tower(-1, -1, 1)), B());
        Assert.True(claims.Holds(KeyB, H(-2, 1)), "B is adjacent to H now");
        Assert.True(claims.Holds(KeyA, h), "A held H and still covers it");
        Assert.False(claims.Holds(KeyB, h));

        // A row that only says "A covered it" (not held) does not keep it: B covered it first.
        var withoutHeld = RealmClaims.Resolve(
            [A(Tower(-1, -1, 1)), B()], [.. run.Last.Coverage.Select(c => c with { Held = false })], T0.AddMinutes(4), GiantIndex.Empty, ClaimGround.Everywhere);
        Assert.True(withoutHeld.Holds(KeyB, h));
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
    public void A_giant_whose_footprint_a_connecting_tower_completes_goes_to_the_realm_whole()
    {
        // Golden case (shared with realmClaims.test.ts). The longhouse (radius 2) covers one hex of the giant at (3,0), (2,0): popped
        // and rejected, the footprint is only partly covered. The tower on (1,0) connects and its disc (radius 3) covers the other six:
        // the hexes the disc newly covers and the rest of the footprint go into the queue, and all 7 go to the realm at once.
        var giant = new Giant(H(3, 0), "g", TileOrientation.E);
        var giants = new GiantIndex([giant]);
        var footprint = Giant.Footprint(giant.Anchor);

        var withoutTower = new Run(giants).Step(0, Realm(KeyA, IdA, H(0, 0), 1));
        Assert.All(footprint, h => Assert.False(withoutTower.Holds(KeyA, h)));

        var claims = new Run(giants).Step(0, Realm(KeyA, IdA, H(0, 0), 1, Tower(1, 0, 3)));
        Assert.True(claims.IsTowerConnected(IdA, H(1, 0)));
        Assert.All(footprint, h => Assert.True(claims.Holds(KeyA, h), $"{h} is held with the giant"));
        Assert.All(footprint, h => Assert.Contains(claims.Coverage, c => c.Realm == KeyA && c.Hex == h && c.Held));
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

    private static string Fingerprint(RealmClaims c) =>
        string.Join(
            ";",
            c.Holders().OrderBy(h => h.Hex.Q).ThenBy(h => h.Hex.R).Select(h => $"{h.Hex.Q},{h.Hex.R}={h.Realm.Player}/{h.SettlementId}")
            .Concat(c.Coverage.Select(x => $"c{x.Realm.Player}{x.Hex.Q},{x.Hex.R}@{x.Since:O}")));

    [Fact]
    public void Crossed_start_times_of_two_realms_with_two_towers_each_end_in_one_pass()
    {
        // The review's case: each realm's towers sit in the other realm's reach, and each realm covered some of the shared
        // hexes first and others later. The old fixed-point loop flipped between two answers.
        var s0 = Guid.Parse("00000000-0000-0000-0000-0000000000a0");
        var s1 = Guid.Parse("00000000-0000-0000-0000-0000000000a1");
        var r0 = new RealmKey("r0", Island);
        var r1 = new RealmKey("r1", Island);
        ClaimRealm R0() => Realm(r0, s0, H(1, -2), 1, Tower(3, 0, 2), Tower(2, -3, 2));
        ClaimRealm R1() => Realm(r1, s1, H(3, -1), 1, Tower(5, -4, 2), Tower(4, -3, 2));

        // Every hex of the area gets a row for both realms; r0 is earlier on even q, r1 earlier on odd q.
        List<ClaimCoverage> previous = [];
        for (var q = -4; q <= 9; q++)
        {
            for (var r = -9; r <= 6; r++)
            {
                var even = (q & 1) == 0;
                previous.Add(new ClaimCoverage(r0, H(q, r), T0.AddMinutes(even ? 1 : 5)));
                previous.Add(new ClaimCoverage(r1, H(q, r), T0.AddMinutes(even ? 5 : 1)));
            }
        }

        var now = T0.AddMinutes(10);
        var one = RealmClaims.Resolve([R0(), R1()], previous, now, GiantIndex.Empty, ClaimGround.Everywhere);
        var again = RealmClaims.Resolve([R0(), R1()], previous, now, GiantIndex.Empty, ClaimGround.Everywhere);
        var swapped = RealmClaims.Resolve([R1(), R0()], [.. Enumerable.Reverse(previous)], now, GiantIndex.Empty, ClaimGround.Everywhere);

        Assert.Equal(Fingerprint(one), Fingerprint(again));
        Assert.Equal(Fingerprint(one), Fingerprint(swapped));
        Assert.True(one.Holds(r0, H(1, -2)));
        Assert.True(one.Holds(r1, H(3, -1)));
    }

    [Fact]
    public void Random_worlds_end_with_held_hexes_that_are_covered_and_connected()
    {
        var rng = new Random(20260101);
        for (var round = 0; round < 300; round++)
        {
            var realmCount = rng.Next(2, 5);
            var realms = new List<ClaimRealm>();
            var next = 1;
            for (var i = 0; i < realmCount; i++)
            {
                var settlements = new List<RealmSettlement>();
                for (var k = 0; k < rng.Next(1, 3); k++)
                {
                    var centre = H(rng.Next(-8, 9), rng.Next(-8, 9));
                    List<PlacedBuilding> buildings = [new PlacedBuilding(centre, BuildingType.Longhouse, rng.Next(1, 4))];
                    for (var t = 0; t < rng.Next(0, 5); t++)
                    {
                        buildings.Add(Tower(centre.Q + rng.Next(-5, 6), centre.R + rng.Next(-5, 6), rng.Next(1, 4)));
                    }

                    settlements.Add(new RealmSettlement(new Guid(next++, 0, 0, new byte[8]), centre, buildings));
                }

                realms.Add(new ClaimRealm(new RealmKey("p" + i, Island), settlements));
            }

            List<ClaimCoverage> previous = [];
            foreach (var realm in realms)
            {
                for (var n = 0; n < rng.Next(0, 80); n++)
                {
                    previous.Add(new ClaimCoverage(realm.Key, H(rng.Next(-14, 15), rng.Next(-14, 15)), T0.AddMinutes(rng.Next(0, 4))));
                }
            }

            previous = [.. previous.GroupBy(c => (c.Realm, c.Hex)).Select(g => g.First())];
            var now = T0.AddMinutes(10);
            var claims = RealmClaims.Resolve(realms, previous, now, GiantIndex.Empty, ClaimGround.Everywhere);
            var shuffled = RealmClaims.Resolve([.. realms.OrderBy(_ => rng.Next())], [.. previous.OrderBy(_ => rng.Next())], now, GiantIndex.Empty, ClaimGround.Everywhere);
            Assert.Equal(Fingerprint(claims), Fingerprint(shuffled));

            foreach (var realm in realms)
            {
                var discs = realm.Settlements.SelectMany(s => claims.ActiveDiscsOf(s.Id)).ToList();
                var held = claims.Holders().Where(h => h.Realm == realm.Key).Select(h => h.Hex).ToHashSet();
                Assert.All(held, h => Assert.True(Territory.Claims(discs, h, GiantIndex.Empty), $"round {round}: {realm.Key.Player} holds {h} outside its discs"));

                var centres = realm.Settlements.Select(s => s.Centre).Where(held.Contains).ToList();
                var seen = new HashSet<HexCoord>(centres);
                var stack = new Stack<HexCoord>(centres);
                while (stack.Count > 0)
                {
                    foreach (var n in stack.Pop().Neighbours())
                    {
                        if (held.Contains(n) && seen.Add(n))
                        {
                            stack.Push(n);
                        }
                    }
                }

                Assert.True(held.SetEquals(seen), $"round {round}: {realm.Key.Player}'s held hexes are not connected to a centre");
            }
        }
    }

    // A one-ring island at the origin: its seven hexes are land, the ring around them is the coast, everything further out is open sea.
    private static IClaimGround IslandGround() =>
        ClaimGround.FromTerrain(h => h.DistanceTo(H(0, 0)) <= 1 ? Terrain.Grass : Terrain.Sea);

    [Fact]
    public void A_disc_claims_land_and_the_coastal_ring_but_not_open_sea()
    {
        var claims = RealmClaims.Resolve(
            [Realm(KeyA, IdA, H(0, 0), 3)], [], T0, GiantIndex.Empty, IslandGround());

        var (centre, radius) = Assert.Single(claims.ActiveDiscsOf(IdA));
        Assert.True(radius >= 3, "the disc reaches into open sea");
        Assert.All(H(0, 0).WithinRadius(1), h => Assert.True(claims.Holds(KeyA, h), $"{h} is land"));
        Assert.All(H(0, 0).WithinRadius(2).Where(h => h.DistanceTo(H(0, 0)) == 2), h => Assert.True(claims.Holds(KeyA, h), $"{h} is coastal water"));
        Assert.All(H(0, 0).WithinRadius(radius).Where(h => h.DistanceTo(H(0, 0)) >= 3), h => Assert.False(claims.Holds(KeyA, h), $"{h} is open sea"));
        Assert.DoesNotContain(claims.Coverage, c => c.Hex.DistanceTo(centre) >= 3);
    }

    [Fact]
    public void A_shared_claim_ground_samples_each_hex_once_across_resolves_and_threads()
    {
        var samples = new System.Collections.Concurrent.ConcurrentDictionary<HexCoord, int>();
        var ground = ClaimGround.FromTerrain(h =>
        {
            samples.AddOrUpdate(h, 1, (_, n) => n + 1);
            return h.DistanceTo(H(0, 0)) <= 1 ? Terrain.Grass : Terrain.Sea;
        });

        var first = RealmClaims.Resolve([Realm(KeyA, IdA, H(0, 0), 3)], [], T0, GiantIndex.Empty, ground);
        Parallel.For(0, 8, _ => RealmClaims.Resolve([Realm(KeyA, IdA, H(0, 0), 3)], [], T0, GiantIndex.Empty, ground));
        var again = RealmClaims.Resolve([Realm(KeyA, IdA, H(0, 0), 3)], [], T0, GiantIndex.Empty, ground);

        Assert.Equal(first.Coverage.Count, again.Coverage.Count);
        Assert.All(samples.Values, n => Assert.Equal(1, n));
    }

    [Fact]
    public void A_lake_inside_the_island_is_claimed_even_far_from_its_shore()
    {
        // Land at distance 2 around a lake of radius 1: the lake's centre has no land neighbour but is not the sea.
        var ground = ClaimGround.FromTerrain(h => h.DistanceTo(H(0, 0)) switch
        {
            0 => Terrain.InlandLake,
            1 => Terrain.Lake,
            2 => Terrain.Grass,
            _ => Terrain.Sea,
        });

        Assert.True(ground.Claimable(H(0, 0)));
        Assert.True(ground.Claimable(H(1, 0)));
        Assert.True(ground.Claimable(H(3, 0)), "coastal sea");
        Assert.False(ground.Claimable(H(4, 0)), "open sea");
    }

    [Fact]
    public void Open_sea_does_not_connect_a_tower()
    {
        // The tower stands on open sea inside the disc: the realm never holds the hex, so the tower stays disconnected.
        var claims = RealmClaims.Resolve(
            [Realm(KeyA, IdA, H(0, 0), 3, Tower(3, 0, 1))], [], T0, GiantIndex.Empty, IslandGround());

        Assert.False(claims.IsTowerConnected(IdA, H(3, 0)));
        Assert.False(claims.Holds(KeyA, H(3, 0)));
    }
}
