using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

/// <summary>Linked realms share their stores: the group settle of <see cref="LinkedStore"/>.</summary>
public sealed class LinkedStoreTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly HexCoord CentreA = new(0, 0);

    // Two level-1 longhouses (claim radius 2) four hexes apart share the ring at x = 2 and so are linked.
    private static readonly HexCoord CentreB = new(4, 0);

    // Six apart they do not touch (x = 2 and x = 4 are not neighbours).
    private static readonly HexCoord CentreFar = new(6, 0);

    private static Settlement Member(
        HexCoord centre,
        ResourceAmounts stock,
        DateTimeOffset? settledAt = null,
        IReadOnlyList<PlacedBuilding>? extra = null,
        IReadOnlyList<BuildOrder>? queue = null,
        IReadOnlyList<UnitStack>? garrison = null,
        IReadOnlyList<UnitStack>? guests = null,
        int longhouse = 1)
    {
        var bare = new Settlement
        {
            Id = Guid.CreateVersion7(),
            Name = "Bjornstad",
            Centre = centre,
            Buildings = [new PlacedBuilding(centre, BuildingType.Longhouse, longhouse), .. extra ?? []],
            Queue = queue ?? [],
            Resources = ResourcePool.Create(ResourceAmounts.Zero, ResourceAmounts.Zero, ResourceAmounts.Zero, T0),
        }.WithGarrison(garrison ?? []);
        var (production, capacity) = bare.CurrentTotals(1.0, guests);
        return bare with { Resources = ResourcePool.Create(stock, production, capacity, settledAt ?? T0) };
    }

    private static BuildOrder Order(
        BuildingType type, HexCoord coord, int level = 1, bool waiting = false, int queuedSeconds = 0, int minutes = 10) => new()
    {
        Id = Guid.CreateVersion7(),
        Type = type,
        TargetLevel = level,
        Coord = coord,
        QueuedAt = T0.AddSeconds(queuedSeconds),
        BaseDuration = TimeSpan.FromMinutes(minutes),
        StartedAt = waiting ? null : T0,
        CompletesAt = waiting ? null : T0.AddMinutes(minutes),
    };

    private static LinkedStore Store(params Settlement[] oldestFirst) =>
        Store(null, oldestFirst);

    private static LinkedStore Store(IReadOnlyList<UnitStack>?[]? guests, params Settlement[] oldestFirst) =>
        LinkedStore.Create(
            [.. oldestFirst.Select((s, i) => new LinkedMember(s, T0.AddDays(i), guests?[i] ?? []))],
            1.0,
            null,
            GiantIndex.Empty);

    private static ResourceAmounts Pooled(LinkedStore store, DateTimeOffset at, params Settlement[] members) =>
        members.Aggregate(ResourceAmounts.Zero, (sum, m) => sum + store.Outcome(m.Id).Settlement.Resources.At(at));

    private static double[] V(ResourceAmounts a) => [a.Wood, a.Stone, a.Food, a.Iron];

    private static void AssertNear(ResourceAmounts expected, ResourceAmounts actual, double tolerance = 1e-6)
    {
        var (e, a) = (V(expected), V(actual));
        for (var i = 0; i < 4; i++)
        {
            Assert.True(Math.Abs(e[i] - a[i]) <= tolerance, $"resource {i}: expected {e[i]}, got {a[i]}");
        }
    }

    private static ResourceAmounts Rate(Settlement s, IReadOnlyList<UnitStack>? guests = null) => s.CurrentTotals(1.0, guests).ProductionPerHour;

    private static Settlement With(Settlement s, params PlacedBuilding[] more) =>
        s with { Buildings = [.. s.Buildings, .. more] };

    // ------------------------------------------------------------------ raze

    [Fact]
    public void A_finished_raze_in_a_linked_realm_pays_its_refund_into_the_pooled_stock()
    {
        var farmHex = new HexCoord(1, 0);
        var farm = new PlacedBuilding(farmHex, BuildingType.Farm, 3);
        var raze = new BuildOrder
        {
            Id = Guid.CreateVersion7(),
            Type = BuildingType.Farm,
            TargetLevel = 2,
            Kind = BuildOrderKind.Raze,
            Coord = farmHex,
            QueuedAt = T0,
            BaseDuration = TimeSpan.FromMinutes(10),
            StartedAt = T0,
            CompletesAt = T0.AddMinutes(10),
        };
        var stock = ResourceAmounts.Uniform(50);

        var withRaze = Member(CentreA, stock, extra: [farm], queue: [raze]);
        var baseline = Member(CentreA, stock, extra: [farm]);
        var b = Member(CentreB, stock);
        var b2 = Member(CentreB, stock);

        var razing = Store(withRaze, b);
        var plain = Store(baseline, b2);
        var at = T0.AddMinutes(10);
        razing.SettleTo(at);
        plain.SettleTo(at);

        Assert.Single(razing.Outcome(withRaze.Id).Completed);
        Assert.Equal(2, razing.Outcome(withRaze.Id).Settlement.Buildings.Single(x => x.Coord == farmHex).Level);

        var cost = BuildingCatalogue.Get(BuildingType.Farm, 3).Cost;
        var refund = new ResourceAmounts(Math.Floor(cost.Wood / 3), Math.Floor(cost.Stone / 3), Math.Floor(cost.Food / 3), Math.Floor(cost.Iron / 3));
        Assert.True(refund.Wood > 0);
        AssertNear(Pooled(plain, at, baseline, b2) + refund, Pooled(razing, at, withRaze, b));
    }

    // ------------------------------------------------------------------ shares

    [Fact]
    public void Shares_follow_capacity_and_all_hit_the_cap_together()
    {
        var a = Member(CentreA, ResourceAmounts.Zero);
        var b = Member(CentreB, ResourceAmounts.Zero, extra: [new PlacedBuilding(new HexCoord(5, 1), BuildingType.StorageHouse, 1)]);
        var store = Store(a, b);

        Assert.Equal(2, store.ComponentOf(a.Id).Count);
        var capA = V(store.Outcome(a.Id).Settlement.Resources.Capacity);
        var capB = V(store.Outcome(b.Id).Settlement.Resources.Capacity);
        Assert.NotEqual(capA[0], capB[0]);

        // Halfway through filling, every share sits at the same fraction of its own cap.
        store.SettleTo(T0.AddHours(3));
        var (poolRate, poolCap) = (V(Rate(a) + Rate(b)), V(store.Outcome(a.Id).Settlement.Resources.Capacity + store.Outcome(b.Id).Settlement.Resources.Capacity));
        var stockA = V(store.Outcome(a.Id).Settlement.Resources.At(T0.AddHours(3)));
        var stockB = V(store.Outcome(b.Id).Settlement.Resources.At(T0.AddHours(3)));
        for (var r = 0; r < 4; r++)
        {
            var fraction = poolRate[r] * 3 / poolCap[r];
            Assert.True(fraction < 1, "test needs a half-full pool");
            Assert.Equal(fraction, stockA[r] / capA[r], 9);
            Assert.Equal(fraction, stockB[r] / capB[r], 9);
        }

        // Far later both are exactly full of every resource that is produced at all (the Longhouse makes wood and food only).
        store.SettleTo(T0.AddDays(30));
        foreach (var member in new[] { a, b })
        {
            var resources = store.Outcome(member.Id).Settlement.Resources;
            var (cap, stock) = (V(resources.Capacity), V(resources.At(T0.AddDays(30))));
            for (var r = 0; r < 4; r++)
            {
                Assert.Equal(poolRate[r] > 0 ? cap[r] : 0, stock[r], 6);
            }
        }
    }

    [Fact]
    public void A_broken_link_leaves_each_member_with_its_share()
    {
        var tower = new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 1);
        var a = Member(CentreA, ResourceAmounts.Uniform(100), extra: [tower]);
        var b = Member(CentreFar, ResourceAmounts.Uniform(60));
        var store = Store(a, b);
        Assert.Equal([a.Id, b.Id], store.ComponentOf(b.Id));
        var before = Pooled(store, T0, a, b);
        var shareA = store.Outcome(a.Id).Settlement.Resources.At(T0);
        var shareB = store.Outcome(b.Id).Settlement.Resources.At(T0);

        var view = store.PooledView(a.Id);
        store.Apply(a.Id, view with { Buildings = [.. view.Buildings.Where(x => x.Type != BuildingType.Tower)] });

        Assert.Equal([a.Id], store.ComponentOf(a.Id));
        Assert.Equal([b.Id], store.ComponentOf(b.Id));
        Assert.Equal(b.Id, store.RealmIdOf(b.Id));
        AssertNear(before, Pooled(store, T0, a, b));
        AssertNear(shareA, store.Outcome(a.Id).Settlement.Resources.At(T0));
        AssertNear(shareB, store.Outcome(b.Id).Settlement.Resources.At(T0));
        Assert.Equal(Rate(a with { Buildings = [a.Buildings[0]] }), store.Outcome(a.Id).Settlement.Resources.RatePerHour);
        Assert.Null(store.Outcome(a.Id).Settlement.Linked);
    }

    // ------------------------------------------------------------------ timeline

    [Fact]
    public void A_build_completing_in_one_member_changes_the_pooled_rate_from_its_instant()
    {
        var lumberA = Order(BuildingType.Lumberjack, new HexCoord(-1, 0), minutes: 30);
        var lumberB = Order(BuildingType.Lumberjack, new HexCoord(5, 0), minutes: 20);
        var a = Member(CentreA, ResourceAmounts.Zero, queue: [lumberA]);
        var b = Member(CentreB, ResourceAmounts.Zero, queue: [lumberB]);
        var store = Store(a, b);

        var r0 = Rate(a) + Rate(b);
        var gainA = Rate(With(a, new PlacedBuilding(lumberA.Coord, BuildingType.Lumberjack, 1))) - Rate(a);
        var gainB = Rate(With(b, new PlacedBuilding(lumberB.Coord, BuildingType.Lumberjack, 1))) - Rate(b);
        Assert.True(gainA.Wood > 0 && gainB.Wood > 0);

        store.SettleTo(T0.AddHours(1));

        // 0-20 min: r0; 20-30 min: B's lumberjack; 30-60 min: both.
        var expected = (r0 * (20.0 / 60)) + ((r0 + gainB) * (10.0 / 60)) + ((r0 + gainB + gainA) * (30.0 / 60));
        var pooled = Pooled(store, T0.AddHours(1), a, b);
        AssertNear(expected, pooled);
        Assert.Single(store.Outcome(a.Id).Completed);
        Assert.Single(store.Outcome(b.Id).Completed);
        Assert.Equal(store.Outcome(a.Id).Settlement.Resources.RatePerHour + store.Outcome(b.Id).Settlement.Resources.RatePerHour, r0 + gainA + gainB);
    }

    [Fact]
    public void A_tower_completing_forms_the_link_at_its_completion_time()
    {
        var towerOrder = Order(BuildingType.Tower, new HexCoord(2, 0), minutes: 30);
        var a = Member(CentreA, ResourceAmounts.Uniform(200), queue: [towerOrder]);
        var b = Member(CentreFar, ResourceAmounts.Uniform(20));
        var store = Store(a, b);

        store.SettleTo(T0.AddMinutes(29));
        Assert.Equal([a.Id], store.ComponentOf(a.Id));
        Assert.Equal(Rate(a), store.Outcome(a.Id).Settlement.Resources.RatePerHour);

        store.SettleTo(T0.AddMinutes(31));
        Assert.Equal([a.Id, b.Id], store.ComponentOf(b.Id));
        Assert.Equal(a.Id, store.RealmIdOf(b.Id));

        // Apart until minute 30, then pooled: the sum matches stock at minute 30 plus the pooled rate for the last minute.
        var apartAt30 = a.Resources.At(T0.AddMinutes(30)) + b.Resources.At(T0.AddMinutes(30));
        var aWithTower = With(a, new PlacedBuilding(towerOrder.Coord, BuildingType.Tower, 1));
        var expected = apartAt30 + ((Rate(aWithTower) + Rate(b)) * (1.0 / 60));
        AssertNear(expected, Pooled(store, T0.AddMinutes(31), a, b));

        // Shares are proportional to capacity again.
        var capA = V(store.Outcome(a.Id).Settlement.Resources.Capacity);
        var capB = V(store.Outcome(b.Id).Settlement.Resources.Capacity);
        var stockA = V(store.Outcome(a.Id).Settlement.Resources.At(T0.AddMinutes(31)));
        var stockB = V(store.Outcome(b.Id).Settlement.Resources.At(T0.AddMinutes(31)));
        for (var r = 0; r < 4; r++)
        {
            Assert.Equal(stockA[r] / capA[r], stockB[r] / capB[r], 9);
        }
    }

    // ------------------------------------------------------------------ queue

    [Fact]
    public void Promotion_across_members_is_fifo_with_the_summed_slots()
    {
        // 2 + 2 slots; A already builds three, so one is free and the older waiting order (in B) takes it.
        var busy = Enumerable.Range(0, 3).Select(i => Order(BuildingType.Farm, new HexCoord(-1, i))).ToList();
        var waitingB = Order(BuildingType.Farm, new HexCoord(5, 0), waiting: true, queuedSeconds: 1);
        var waitingA = Order(BuildingType.Farm, new HexCoord(-1, -1), waiting: true, queuedSeconds: 2);
        var a = Member(CentreA, ResourceAmounts.Uniform(10_000), queue: [.. busy, waitingA]);
        var b = Member(CentreB, ResourceAmounts.Uniform(10_000), queue: [waitingB]);
        var store = Store(a, b);

        Assert.Equal(b.Id, store.MemberOwningOrder(waitingB.Id));
        var startedB = store.Outcome(b.Id).Settlement.Queue.Single(o => o.Id == waitingB.Id);
        Assert.False(startedB.IsWaiting);
        Assert.Equal(T0, startedB.StartedAt);
        Assert.True(store.Outcome(a.Id).Settlement.Queue.Single(o => o.Id == waitingA.Id).IsWaiting);

        // The farm's cost left the pool, and B stakes the foundation.
        var cost = BuildingCatalogue.Get(BuildingType.Farm, 1).Cost;
        AssertNear((a.Resources.At(T0) + b.Resources.At(T0)).ClampToZero() - cost, Pooled(store, T0, a, b));
        Assert.Contains(store.Outcome(b.Id).Settlement.Buildings, x => x.Coord == waitingB.Coord && x.Level == 0);

        // When one of A's orders completes, the next waiting order follows at exactly that instant.
        store.SettleTo(T0.AddMinutes(11));
        var startedA = store.Outcome(a.Id).Settlement.Queue.Single(o => o.Id == waitingA.Id);
        Assert.Equal(T0.AddMinutes(10), startedA.StartedAt);
    }

    [Fact]
    public void A_longhouse_upgrade_occupies_90_percent_of_the_slots_of_the_group()
    {
        var busyB = new[] { Order(BuildingType.Farm, new HexCoord(5, 0)), Order(BuildingType.Farm, new HexCoord(6, 0)) };
        var upgrade = Order(BuildingType.Longhouse, CentreA, level: 2, waiting: true, queuedSeconds: 1);
        var behind = Order(BuildingType.Farm, new HexCoord(-1, 0), waiting: true, queuedSeconds: 2);
        var behindToo = Order(BuildingType.Farm, new HexCoord(-1, 1), waiting: true, queuedSeconds: 3);
        var a = Member(CentreA, ResourceAmounts.Uniform(10_000), queue: [upgrade, behind, behindToo]);
        var b = Member(CentreB, ResourceAmounts.Uniform(10_000), queue: busyB);
        var store = Store(a, b);

        // The group has 4 slots and the upgrade needs 3; B's two orders leave only 2 free, so everything waits.
        Assert.True(store.Outcome(a.Id).Settlement.Queue.All(o => o.IsWaiting));

        store.SettleTo(T0.AddMinutes(11));
        var queueA = store.Outcome(a.Id).Settlement.Queue;
        Assert.Equal(T0.AddMinutes(10), queueA.Single(o => o.Id == upgrade.Id).StartedAt);
        Assert.False(queueA.Single(o => o.Id == behind.Id).IsWaiting, "the slot the upgrade leaves free goes to the next order");
        Assert.True(queueA.Single(o => o.Id == behindToo.Id).IsWaiting, "the upgrade and one farm fill the group's 4 slots");
    }

    [Fact]
    public void Unfunded_waiting_orders_are_dropped_from_their_owners_against_the_pool()
    {
        var cost = BuildingCatalogue.Get(BuildingType.Farm, 1).Cost;
        var busyA = Enumerable.Range(0, 2).Select(i => Order(BuildingType.Farm, new HexCoord(-1, i))).ToList();
        var busyB = Enumerable.Range(0, 2).Select(i => Order(BuildingType.Farm, new HexCoord(5, i))).ToList();
        var first = Order(BuildingType.Farm, new HexCoord(5, -1), waiting: true, queuedSeconds: 1);
        var second = Order(BuildingType.Farm, new HexCoord(-1, -1), waiting: true, queuedSeconds: 2);

        // Neither share covers one farm, the pool covers exactly one.
        var half = (cost * 0.5) + ResourceAmounts.Uniform(0.01);
        var a = Member(CentreA, half, queue: [.. busyA, second]);
        var b = Member(CentreB, half, queue: [.. busyB, first]);
        var store = Store(a, b);

        Assert.Contains(store.Outcome(b.Id).Settlement.Queue, o => o.Id == first.Id);
        Assert.DoesNotContain(store.Outcome(a.Id).Settlement.Queue, o => o.Id == second.Id);
        Assert.True(store.Outcome(a.Id).Changed);
    }

    [Fact]
    public void A_waiting_order_the_pool_covers_survives_a_member_that_joins_the_settle_later()
    {
        // A holds every waiting order; its own share does not cover them, the pool does. B was written a minute later than A, so the
        // settle starts at A's instant with A on its own until B joins.
        var cost = BuildingCatalogue.Get(BuildingType.Farm, 1).Cost;
        var busyA = Enumerable.Range(0, 2).Select(i => Order(BuildingType.Farm, new HexCoord(-1, i))).ToList();
        var busyB = Enumerable.Range(0, 2).Select(i => Order(BuildingType.Farm, new HexCoord(5, i))).ToList();
        var first = Order(BuildingType.Farm, new HexCoord(-1, -1), waiting: true, queuedSeconds: 1);
        var second = Order(BuildingType.Farm, new HexCoord(-1, 2), waiting: true, queuedSeconds: 2);
        var share = cost * 1.5;
        var a = Member(CentreA, share, queue: [.. busyA, first, second]);
        var b = Member(CentreB, share, settledAt: T0.AddMinutes(1), queue: busyB);
        var store = Store(a, b);

        store.SettleTo(T0.AddMinutes(2));

        var queueA = store.Outcome(a.Id).Settlement.Queue;
        Assert.Contains(queueA, o => o.Id == first.Id);
        Assert.Contains(queueA, o => o.Id == second.Id);

        // A kept its stored share until B joined: the pool is the two stored shares, grown at their stored rates.
        var at = T0.AddMinutes(2);
        AssertNear(a.Resources.At(at) + b.Resources.At(at), Pooled(store, at, a, b), 1e-3);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(1)]
    public void A_waiting_order_the_pool_covers_survives_while_a_third_member_has_not_joined(int lateIndex)
    {
        // A chain of three linked members (the middle one links the outer two). Every waiting order sits in A; the two members in
        // force before the late one joins do not cover both, the whole pool does.
        var cost = BuildingCatalogue.Get(BuildingType.Farm, 1).Cost;
        var centres = new[] { CentreA, CentreB, new HexCoord(8, 0) };
        var first = Order(BuildingType.Farm, new HexCoord(-1, -1), waiting: true, queuedSeconds: 1);
        var second = Order(BuildingType.Farm, new HexCoord(-1, 2), waiting: true, queuedSeconds: 2);
        var members = centres.Select((centre, i) =>
        {
            var busy = Enumerable.Range(0, 2).Select(j => Order(BuildingType.Farm, centre + new HexCoord(1, j - 1))).ToList();
            return Member(
                centre,
                cost * 0.7,
                settledAt: i == lateIndex ? T0.AddMinutes(1) : T0,
                queue: i == 0 ? [.. busy, first, second] : busy);
        }).ToArray();
        var store = Store(members);

        store.SettleTo(T0.AddMinutes(2));

        var queueA = store.Outcome(members[0].Id).Settlement.Queue;
        Assert.Contains(queueA, o => o.Id == first.Id);
        Assert.Contains(queueA, o => o.Id == second.Id);
    }

    [Fact]
    public void Members_in_force_keep_their_stored_shares_until_the_last_member_joins()
    {
        // A chain of three; A and B were written together, C a minute later. Their stored rates are shares of the whole realm's
        // production (here: A's share carries most of it), not their own production.
        static Settlement Stored(Settlement s, ResourceAmounts rate) =>
            s with { Resources = ResourcePool.Create(s.Resources.Stock, rate, s.Resources.Capacity, s.Resources.SettledAt) };
        var a = Stored(Member(CentreA, ResourceAmounts.Uniform(100)), ResourceAmounts.Uniform(600));
        var b = Stored(Member(CentreB, ResourceAmounts.Uniform(100)), ResourceAmounts.Uniform(60));
        var c = Member(new HexCoord(8, 0), ResourceAmounts.Uniform(100), settledAt: T0.AddMinutes(1));
        var store = Store(a, b, c);

        var join = T0.AddMinutes(1);
        store.SettleTo(join);

        // At the join the pool is exactly the stored shares grown along their stored trajectories, not re-split among A and B at
        // their own production.
        AssertNear(a.Resources.At(join) + b.Resources.At(join) + c.Resources.At(join), Pooled(store, join, a, b, c), 1e-6);
    }

    [Fact]
    public void A_completion_while_a_partner_has_not_joined_keeps_the_share_rate_and_adds_its_own_gain()
    {
        // As above, C joins 20 minutes after A and B; a farm on A completes after 10 minutes. A's share rate is kept, plus what
        // the farm adds to A's own net production.
        static Settlement Stored(Settlement s, ResourceAmounts rate) =>
            s with { Resources = ResourcePool.Create(s.Resources.Stock, rate, s.Resources.Capacity, s.Resources.SettledAt) };
        var farmHex = new HexCoord(-1, 0);
        var farm = Order(BuildingType.Farm, farmHex);
        var a = Stored(Member(CentreA, ResourceAmounts.Uniform(100), queue: [farm]), ResourceAmounts.Uniform(60));
        var b = Stored(Member(CentreB, ResourceAmounts.Uniform(100)), ResourceAmounts.Uniform(6));
        var c = Member(new HexCoord(8, 0), ResourceAmounts.Uniform(100), settledAt: T0.AddMinutes(20));
        var store = Store(a, b, c);

        var join = T0.AddMinutes(20);
        store.SettleTo(join);

        Assert.Single(store.Outcome(a.Id).Completed);
        var built = T0.AddMinutes(10);
        var gain = With(a, new PlacedBuilding(farmHex, BuildingType.Farm, 1)).CurrentTotals().ProductionPerHour - a.CurrentTotals().ProductionPerHour;
        Assert.NotEqual(ResourceAmounts.Zero, gain);
        var expectedA = ResourcePool.Create(a.Resources.At(built), a.Resources.RatePerHour + gain, a.Resources.Capacity, built).At(join);
        AssertNear(expectedA + b.Resources.At(join) + c.Resources.At(join), Pooled(store, join, a, b, c), 1e-6);
    }

    [Fact]
    public void A_guest_change_while_a_partner_has_not_joined_moves_the_pool_by_its_upkeep_only()
    {
        // C joins 20 minutes after A and B; after 10 minutes guests arrive at A. The pool's rate changes by their upkeep alone.
        var a = Member(CentreA, ResourceAmounts.Uniform(100));
        var b = Member(CentreB, ResourceAmounts.Uniform(100));
        var c = Member(new HexCoord(8, 0), ResourceAmounts.Uniform(100), settledAt: T0.AddMinutes(20));
        var store = Store(a, b, c);
        IReadOnlyList<UnitStack> guests = [new UnitStack(UnitType.Catapult, 100)];

        var arrived = T0.AddMinutes(10);
        store.SettleTo(arrived);
        var before = Pooled(store, arrived, a, b);
        var rateBefore = store.Outcome(a.Id).Settlement.Resources.RatePerHour + store.Outcome(b.Id).Settlement.Resources.RatePerHour;
        store.SetGuests(a.Id, guests);
        var join = T0.AddMinutes(20);
        store.SettleTo(join);

        var upkeep = a.CurrentTotals(1.0, guests).ProductionPerHour - a.CurrentTotals().ProductionPerHour;
        Assert.NotEqual(ResourceAmounts.Zero, upkeep);
        var expected = ResourcePool.Create(before, rateBefore + upkeep, a.Resources.Capacity + b.Resources.Capacity, arrived).At(join);
        AssertNear(expected + c.Resources.At(join), Pooled(store, join, a, b, c), 1e-6);
    }

    [Fact]
    public void A_spend_while_a_partner_has_not_joined_keeps_the_pool_total_and_shares_proportional()
    {
        // A and B were stored with rates out of proportion to their (equal) capacities; C joins 20 minutes later. A spend through
        // A's pooled view after 10 minutes leaves the pool on its stored trajectory less the cost.
        static Settlement Stored(Settlement s, ResourceAmounts rate) =>
            s with { Resources = ResourcePool.Create(s.Resources.Stock, rate, s.Resources.Capacity, s.Resources.SettledAt) };
        var a = Stored(Member(CentreA, ResourceAmounts.Uniform(100)), ResourceAmounts.Uniform(60));
        var b = Stored(Member(CentreB, ResourceAmounts.Uniform(100)), ResourceAmounts.Uniform(6));
        var c = Member(new HexCoord(8, 0), ResourceAmounts.Uniform(100), settledAt: T0.AddMinutes(20));
        var store = Store(a, b, c);
        var spentAt = T0.AddMinutes(10);
        store.SettleTo(spentAt);

        var view = store.PooledView(a.Id);
        var cost = ResourceAmounts.Uniform(150);
        Assert.True(view.Resources.TrySpend(cost, spentAt, out var paid));
        store.Apply(a.Id, view with { Resources = paid });

        // The spend comes off both shares by capacity: with equal capacities, A and B hold the same stock after it.
        AssertNear(store.Outcome(a.Id).Settlement.Resources.At(spentAt), store.Outcome(b.Id).Settlement.Resources.At(spentAt), 1e-9);
        var join = T0.AddMinutes(20);
        store.SettleTo(join);
        var expected = a.Resources.At(join) + b.Resources.At(join) - cost;
        AssertNear(expected + c.Resources.At(join), Pooled(store, join, a, b, c), 1e-6);
    }

    // ------------------------------------------------------------------ pooled spend

    [Fact]
    public void A_spend_larger_than_one_share_but_within_the_pool_succeeds()
    {
        var a = Member(CentreA, ResourceAmounts.Uniform(100));
        var b = Member(CentreB, ResourceAmounts.Uniform(100));
        var store = Store(a, b);
        var cost = ResourceAmounts.Uniform(150);

        Assert.False(a.Resources.TrySpend(cost, T0, out _));

        var view = store.PooledView(a.Id);
        Assert.True(view.Resources.TrySpend(cost, T0, out var paid));
        store.Apply(a.Id, view with { Resources = paid });

        AssertNear(ResourceAmounts.Uniform(50), Pooled(store, T0, a, b));
        Assert.True(store.Outcome(a.Id).Changed);
        Assert.True(store.Outcome(b.Id).Changed);

        // A spend beyond the whole pool is still refused.
        Assert.False(store.PooledView(b.Id).Resources.TrySpend(ResourceAmounts.Uniform(51), T0, out _));
    }

    [Fact]
    public void A_deposit_clamps_at_the_total_capacity()
    {
        var a = Member(CentreA, ResourceAmounts.Zero);
        var b = Member(CentreB, ResourceAmounts.Zero, extra: [new PlacedBuilding(new HexCoord(5, 1), BuildingType.StorageHouse, 1)]);
        var store = Store(a, b);
        var totalCapacity = store.Outcome(a.Id).Settlement.Resources.Capacity + store.Outcome(b.Id).Settlement.Resources.Capacity;

        var view = store.PooledView(a.Id);
        store.Apply(a.Id, view with { Resources = view.Resources.Deposit(ResourceAmounts.Uniform(1_000_000), T0) });

        AssertNear(totalCapacity, Pooled(store, T0, a, b));
        AssertNear(store.Outcome(a.Id).Settlement.Resources.Capacity, store.Outcome(a.Id).Settlement.Resources.At(T0));
        AssertNear(store.Outcome(b.Id).Settlement.Resources.Capacity, store.Outcome(b.Id).Settlement.Resources.At(T0));
    }

    // ------------------------------------------------------------------ starvation

    [Fact]
    public void Pooled_starvation_kills_the_highest_upkeep_units_across_members()
    {
        var thrallUpkeep = UnitCatalogue.Get(UnitType.Thrall).UpkeepPerHour;
        var catapultUpkeep = UnitCatalogue.Get(UnitType.Catapult).UpkeepPerHour;
        Assert.True(catapultUpkeep > thrallUpkeep);

        IReadOnlyList<UnitStack> guestsA = [new UnitStack(UnitType.Catapult, 10)];
        var a = Member(CentreA, new ResourceAmounts(0, 0, 10, 0), garrison: [new UnitStack(UnitType.Thrall, 80)], guests: guestsA);
        var b = Member(CentreB, new ResourceAmounts(0, 0, 10, 0), garrison: [new UnitStack(UnitType.Catapult, 20)]);
        var store = Store([guestsA, []], a, b);

        var gross = Rate(a.WithGarrison([])).Food + Rate(b.WithGarrison([])).Food;
        var upkeep = (80 * thrallUpkeep) + (30 * catapultUpkeep);
        Assert.True(upkeep > gross);
        var kills = (int)Math.Ceiling((upkeep - gross) / catapultUpkeep);

        store.SettleTo(T0.AddHours(2));

        var split = ProportionalAllocator.Allocate(kills, [0, 10, 20, 0]);
        var outcomeA = store.Outcome(a.Id);
        var outcomeB = store.Outcome(b.Id);
        Assert.Empty(outcomeA.Deaths);
        Assert.Equal(split[2], outcomeB.Deaths.Single(d => d.Type == UnitType.Catapult).Count);
        Assert.Equal(split[1], outcomeA.GuestDeaths.Single(d => d.Type == UnitType.Catapult).Count);
        Assert.Empty(outcomeB.GuestDeaths);
        Assert.Equal(kills, split.Sum());

        // The cheap units are all still there, and the pooled food rate is no longer negative.
        Assert.Equal(80, outcomeA.Settlement.Garrison.Single(g => g.Type == UnitType.Thrall).Count);
        var foodRate = outcomeA.Settlement.Resources.RatePerHour.Food + outcomeB.Settlement.Resources.RatePerHour.Food;
        Assert.True(foodRate >= -1e-9, $"food rate {foodRate}");
        Assert.True(outcomeB.Changed);
    }

    [Fact]
    public void Replacing_the_guests_after_a_battle_changes_the_pooled_food_rate()
    {
        IReadOnlyList<UnitStack> before = [new UnitStack(UnitType.Catapult, 10)];
        IReadOnlyList<UnitStack> after = [new UnitStack(UnitType.Catapult, 2)];
        var a = Member(CentreA, new ResourceAmounts(0, 0, 1_000_000, 0), guests: before);
        var b = Member(CentreB, new ResourceAmounts(0, 0, 1_000_000, 0));
        var store = Store([before, []], a, b);

        double PooledFoodRate() => store.Outcome(a.Id).Settlement.Resources.RatePerHour.Food
            + store.Outcome(b.Id).Settlement.Resources.RatePerHour.Food;

        var expectedBefore = Rate(a, before).Food + Rate(b).Food;
        Assert.Equal(expectedBefore, PooledFoodRate(), 6);

        store.SetGuests(a.Id, after);

        var expectedAfter = Rate(a, after).Food + Rate(b).Food;
        Assert.True(expectedAfter > expectedBefore);
        Assert.Equal(expectedAfter, PooledFoodRate(), 6);

        // The settle that follows goes on with the guests that are left.
        store.SettleTo(T0.AddHours(1));
        Assert.Empty(store.Outcome(a.Id).GuestDeaths);
        Assert.Equal(expectedAfter, PooledFoodRate(), 6);
    }

    // ------------------------------------------------------------------ joining

    [Fact]
    public void A_member_written_later_joins_from_its_own_settled_instant()
    {
        var a = Member(CentreA, ResourceAmounts.Uniform(100));
        var b = Member(CentreB, ResourceAmounts.Uniform(200), settledAt: T0.AddHours(1));
        var store = Store(a, b);

        Assert.Equal(T0, store.Cursor);
        store.SettleTo(T0.AddMinutes(30));
        Assert.False(store.Outcome(b.Id).Changed);
        Assert.Equal(b.Resources, store.Outcome(b.Id).Settlement.Resources);

        store.SettleTo(T0.AddHours(2));

        // A alone for the first hour, then both pooled: B's 200 counts once.
        var expected = ResourceAmounts.Uniform(300) + (Rate(a) * 2) + (Rate(b) * 1);
        AssertNear(expected, Pooled(store, T0.AddHours(2), a, b));
        Assert.Equal([a.Id, b.Id], store.ComponentOf(b.Id));
    }

    // ------------------------------------------------------------------ singleton

    [Fact]
    public void A_lone_member_settles_exactly_like_a_plain_settlement()
    {
        var order = Order(BuildingType.Lumberjack, new HexCoord(-1, 0), minutes: 30);
        var second = Order(BuildingType.Lumberjack, new HexCoord(-1, 1), waiting: true, queuedSeconds: 1, minutes: 30);
        var lone = Member(CentreA, ResourceAmounts.Uniform(50), queue: [order, second], garrison: [new UnitStack(UnitType.Thrall, 3)]);
        var store = Store(lone);
        var target = T0.AddHours(3);

        store.SettleTo(target);
        var plain = lone.SettleTo(target);
        var outcome = store.Outcome(lone.Id);

        Assert.Equal(plain.Changed, outcome.Changed);
        Assert.Equal(plain.Settlement.Buildings, outcome.Settlement.Buildings);
        Assert.Equal(plain.Settlement.Queue, outcome.Settlement.Queue);
        Assert.Equal(plain.Settlement.Resources.RatePerHour, outcome.Settlement.Resources.RatePerHour);
        Assert.Equal(plain.Settlement.Resources.Capacity, outcome.Settlement.Resources.Capacity);
        AssertNear(plain.Settlement.Resources.At(target), outcome.Settlement.Resources.At(target));
        Assert.Equal(plain.Completed.Count, outcome.Completed.Count);
    }

    // ------------------------------------------------------------------ booking

    [Fact]
    public void Booking_goes_to_the_member_that_has_or_claims_the_hex()
    {
        var a = Member(CentreA, ResourceAmounts.Zero);
        var shared = new HexCoord(2, 0);
        var b = Member(CentreB, ResourceAmounts.Zero, extra: [new PlacedBuilding(shared, BuildingType.Farm, 1)]);
        var store = Store(a, b);
        Assert.Equal([a.Id, b.Id], store.ComponentOf(a.Id));

        // Only A's realm reaches x = -1, only B's reaches x = 5; whoever asks, the claiming member books it.
        Assert.Equal(a.Id, store.BookingMemberFor(b.Id, new HexCoord(-1, 0)));
        Assert.Equal(b.Id, store.BookingMemberFor(a.Id, new HexCoord(5, 0)));

        // Both claim x = 2 (the oldest would win), but B already has a building there.
        Assert.Equal(b.Id, store.BookingMemberFor(a.Id, shared));
        Assert.Equal(a.Id, store.BookingMemberFor(b.Id, new HexCoord(1, 1)));

        // Nobody claims it: the requester keeps it.
        Assert.Equal(b.Id, store.BookingMemberFor(b.Id, new HexCoord(30, 30)));
    }

    [Fact]
    public void Rerating_uses_the_new_speed_from_then_on_without_touching_the_stock()
    {
        var a = Member(CentreA, ResourceAmounts.Uniform(100));
        var b = Member(CentreB, ResourceAmounts.Uniform(100));
        var store = Store(a, b);
        store.SettleTo(T0.AddHours(1));
        var before = Pooled(store, T0.AddHours(1), a, b);

        store.Rerate(2.0);

        AssertNear(before, Pooled(store, T0.AddHours(1), a, b));
        var rate = store.Outcome(a.Id).Settlement.Resources.RatePerHour + store.Outcome(b.Id).Settlement.Resources.RatePerHour;
        AssertNear((Rate(a) + Rate(b)) * 2, rate);
    }

    [Fact]
    public void A_store_with_a_claim_context_resolves_its_realm_against_the_other_realms_at_the_instant_it_steps()
    {
        var island = Guid.CreateVersion7();
        var mine = new RealmKey("me", island);
        var theirs = new RealmKey("them", island);

        // The other realm's longhouse (older settlement) is eight hexes away: its radius-2 disc stops at x = 6, mine at x = 2.
        var other = new ClaimRealm(
            theirs,
            [new RealmSettlement(Guid.Parse("00000000-0000-0000-0000-000000000001"), new HexCoord(8, 0), [new PlacedBuilding(new HexCoord(8, 0), BuildingType.Longhouse, 1)])]);
        var tower = new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 4);
        var done = T0.AddMinutes(10);
        var member = Member(
            CentreA, ResourceAmounts.Zero, extra: [new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 0)],
            queue: [Order(BuildingType.Tower, new HexCoord(2, 0), level: 4, minutes: 10)]);
        var store = LinkedStore.Create(
            [new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty, new RealmClaimContext(mine, [other], [], ClaimGround.Everywhere));

        Assert.False(store.Realm.Holds(new HexCoord(6, 0)));

        store.SettleTo(T0.AddMinutes(30));

        // The tower completed at T0 + 10 min: the rows it created carry that time, not the settle target.
        var reached = store.Realm.Holds(new HexCoord(6, 0));
        Assert.Contains(store.Coverage, c => c.Realm == mine && c.Hex == new HexCoord(5, 0) && c.Since == done);
        Assert.True(store.Realm.IsTowerConnected(member.Id, tower.Coord));
        Assert.False(reached, "the other realm's longhouse hex stays the other realm's");
        Assert.True(store.Realm.Holds(new HexCoord(4, 0)));
    }

    [Fact]
    public void Creating_a_store_writes_no_coverage_rows_and_a_settle_without_an_event_keeps_the_stored_ones()
    {
        var island = Guid.CreateVersion7();
        var mine = new RealmKey("me", island);
        var member = Member(CentreA, ResourceAmounts.Zero);
        var context = new RealmClaimContext(mine, [], [], ClaimGround.Everywhere);

        var store = LinkedStore.Create([new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty, context);

        // The resolve at creation only reads: the store has resolved its realm but holds no rows to store.
        Assert.Empty(store.Coverage);
        Assert.NotNull(store.InitialClaims);
        Assert.True(store.InitialClaims!.Holds(mine, CentreA));

        // The first settle step writes the rows, at the instant of the step.
        store.SettleTo(T0.AddMinutes(5));
        Assert.NotEmpty(store.Coverage);
        Assert.All(store.Coverage, c => Assert.Equal(T0.AddMinutes(5), c.Since));

        // Stored rows with an earlier time are kept by a later step.
        var again = LinkedStore.Create([new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty,
            new RealmClaimContext(mine, [], [.. store.Coverage], ClaimGround.Everywhere));
        again.SettleTo(T0.AddMinutes(30));
        Assert.All(again.Coverage, c => Assert.Equal(T0.AddMinutes(5), c.Since));
    }

    [Fact]
    public void A_settle_step_that_changes_no_claiming_building_keeps_the_claims_and_one_that_does_resolves_again()
    {
        var island = Guid.CreateVersion7();
        var mine = new RealmKey("me", island);
        var member = Member(
            CentreA, ResourceAmounts.Uniform(1000), extra: [new PlacedBuilding(new HexCoord(2, 0), BuildingType.Tower, 0)],
            queue: [Order(BuildingType.Farm, new HexCoord(1, 0), minutes: 10), Order(BuildingType.Tower, new HexCoord(2, 0), level: 1, minutes: 20)]);
        var store = LinkedStore.Create([new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty, new RealmClaimContext(mine, [], [], ClaimGround.Everywhere));

        // The first step writes the rows (nothing was stored), so it resolves.
        store.SettleTo(T0.AddMinutes(5));
        var written = store.Claims;

        // The farm completes: no disc changed, the claims are the same object and the rows stay as they are.
        store.SettleTo(T0.AddMinutes(15));
        Assert.Single(store.Outcome(member.Id).Completed);
        Assert.Same(written, store.Claims);

        // The tower completes: its disc is new, so the step resolves and the tower's rows carry its completion instant.
        store.SettleTo(T0.AddMinutes(25));
        Assert.NotSame(written, store.Claims);
        Assert.True(store.Realm.IsTowerConnected(member.Id, new HexCoord(2, 0)));
        Assert.Contains(store.Coverage, c => c.Hex == new HexCoord(3, 0) && c.Since == T0.AddMinutes(20));
    }

    [Fact]
    public void A_store_created_from_rows_that_already_are_its_claims_does_not_resolve_again_on_a_step_without_a_disc_change()
    {
        var island = Guid.CreateVersion7();
        var mine = new RealmKey("me", island);
        var member = Member(CentreA, ResourceAmounts.Uniform(1000), queue: [Order(BuildingType.Farm, new HexCoord(1, 0), minutes: 10)]);
        var first = LinkedStore.Create([new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty, new RealmClaimContext(mine, [], [], ClaimGround.Everywhere));
        first.SettleTo(T0.AddMinutes(1));

        var store = LinkedStore.Create(
            [new LinkedMember(member, T0, [])], 1.0, null, GiantIndex.Empty, new RealmClaimContext(mine, [], [.. first.Coverage], ClaimGround.Everywhere));
        var created = store.Claims;
        store.SettleTo(T0.AddMinutes(30));

        Assert.Single(store.Outcome(member.Id).Completed);
        Assert.Same(created, store.Claims);
        Assert.Equal(first.Coverage.ToHashSet(), store.Coverage.ToHashSet());
    }

    // ------------------------------------------------------------------ next event

    [Fact]
    public void Next_event_is_null_when_nothing_is_scheduled()
    {
        var store = Store(Member(CentreA, ResourceAmounts.Uniform(100)), Member(CentreB, ResourceAmounts.Uniform(100)));

        Assert.Null(store.NextEventAt());
    }

    [Fact]
    public void Next_event_is_the_first_completion_and_settling_one_tick_short_changes_nothing()
    {
        var a = Member(CentreA, ResourceAmounts.Uniform(1000), queue: [Order(BuildingType.Farm, new HexCoord(1, 0), minutes: 20)]);
        var b = Member(CentreB, ResourceAmounts.Uniform(1000), queue: [Order(BuildingType.Farm, new HexCoord(5, 0), minutes: 10)]);

        var early = Store(a, b);
        var at = early.NextEventAt();
        Assert.Equal(T0.AddMinutes(10), at);

        early.SettleTo(at!.Value.AddTicks(-1));
        Assert.Empty(early.Outcome(a.Id).Completed);
        Assert.Empty(early.Outcome(b.Id).Completed);

        var onTime = Store(a, b);
        onTime.SettleTo(at.Value);
        Assert.Single(onTime.Outcome(b.Id).Completed);
        Assert.Empty(onTime.Outcome(a.Id).Completed);
    }

    [Fact]
    public void Next_event_of_a_linked_realm_is_the_pooled_food_crossing_and_nobody_starves_before_it()
    {
        var a = Member(CentreA, new ResourceAmounts(0, 0, 10, 0), garrison: [new UnitStack(UnitType.Thrall, 80)]);
        var b = Member(CentreB, new ResourceAmounts(0, 0, 10, 0), garrison: [new UnitStack(UnitType.Catapult, 20)]);

        var probe = Store(a, b);
        var crossing = probe.NextEventAt();
        Assert.NotNull(crossing);
        Assert.True(crossing > T0);

        var before = Store(a, b);
        // A second short, not a tick: the store treats a pooled stock within 1e-4 of zero as already empty.
        before.SettleTo(crossing!.Value.AddSeconds(-1));
        Assert.Empty(before.Outcome(a.Id).Deaths);
        Assert.Empty(before.Outcome(b.Id).Deaths);

        var atCrossing = Store(a, b);
        atCrossing.SettleTo(crossing.Value);
        Assert.NotEmpty(atCrossing.Outcome(a.Id).Deaths.Concat(atCrossing.Outcome(b.Id).Deaths));
    }
}
