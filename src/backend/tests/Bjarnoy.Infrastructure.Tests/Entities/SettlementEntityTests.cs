using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Infrastructure.Tests.Entities;

/// <summary>
/// <see cref="SettlementEntity.ToDomain"/>'s defensive reads of stored rows.
/// </summary>
public class SettlementEntityTests
{
    private static readonly DateTimeOffset T0 = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static SettlementEntity Entity() => new()
    {
        Name = "Bjornstad",
        OwnerName = "Tester",
        OwnerId = "p1",
        CentreQ = 0,
        CentreR = 0,
        SettledAt = T0,
        FoundedAt = T0,
    };

    [Fact]
    public void A_stored_magic_tower_is_dropped_when_the_settlement_is_loaded()
    {
        var entity = Entity();
        entity.Buildings =
        [
            new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 2 },
            new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.MagicTower, Level = 3 },
            new PlacedBuildingEntity { Q = 2, R = 0, Type = BuildingType.Lumberjack, Level = 1 },
        ];

        var domain = entity.ToDomain();

        Assert.DoesNotContain(domain.Buildings, b => b.Type == BuildingType.MagicTower);
        Assert.Equal(2, domain.Buildings.Count);
    }

    [Fact]
    public void A_queued_magic_tower_order_is_dropped_with_it_and_the_settlement_still_settles()
    {
        var entity = Entity();
        entity.Buildings =
        [
            new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 1 },
            new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.MagicTower, Level = 0 },
        ];
        entity.Queue =
        [
            new BuildOrderEntity
            {
                Q = 1, R = 0, Type = BuildingType.MagicTower, TargetLevel = 1,
                QueuedAt = T0, BaseDuration = TimeSpan.FromMinutes(4),
                StartedAt = T0, CompletesAt = T0.AddMinutes(4),
            },
        ];

        var domain = entity.ToDomain();

        Assert.Empty(domain.Queue);
        // Nothing may throw on the missing definition when the aggregate settles.
        var settled = domain.SettleTo(T0.AddHours(1)).Settlement;
        Assert.DoesNotContain(settled.Buildings, b => b.Type == BuildingType.MagicTower);
    }

    [Fact]
    public void A_stored_fisher_hut_becomes_a_fishing_hut_at_the_same_hex_and_level()
    {
        var entity = Entity();
        entity.Buildings =
        [
            new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 2 },
            new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.FisherHut, Level = 7 },
        ];

        var domain = entity.ToDomain();

        Assert.DoesNotContain(domain.Buildings, b => b.Type == BuildingType.FisherHut);
        var hut = Assert.Single(domain.Buildings, b => b.Type == BuildingType.FishingHut);
        Assert.Equal(new Bjarnoy.Domain.World.HexCoord(1, 0), hut.Coord);
        Assert.Equal(7, hut.Level);
    }

    [Fact]
    public void A_queued_fisher_hut_order_becomes_a_fishing_hut_order_with_the_same_target_level()
    {
        var entity = Entity();
        entity.Buildings =
        [
            new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 1 },
            new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.FisherHut, Level = 3 },
        ];
        entity.Queue =
        [
            new BuildOrderEntity
            {
                Q = 1, R = 0, Type = BuildingType.FisherHut, TargetLevel = 4,
                QueuedAt = T0, BaseDuration = TimeSpan.FromMinutes(4),
                StartedAt = T0, CompletesAt = T0.AddMinutes(4),
            },
        ];

        var domain = entity.ToDomain();

        var order = Assert.Single(domain.Queue);
        Assert.Equal(BuildingType.FishingHut, order.Type);
        Assert.Equal(4, order.TargetLevel);
        var settled = domain.SettleTo(T0.AddHours(1)).Settlement;
        Assert.Contains(settled.Buildings, b => b.Type == BuildingType.FishingHut && b.Level == 4);
    }

    [Fact]
    public void A_stored_level_above_the_types_own_maximum_is_clamped()
    {
        var entity = Entity();
        entity.Buildings =
        [
            new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 99 },
            new PlacedBuildingEntity { Q = 1, R = 0, Type = BuildingType.ShrineOfThor, Level = 9 },
        ];

        var domain = entity.ToDomain();

        Assert.Equal(30, domain.Buildings.Single(b => b.Type == BuildingType.Longhouse).Level);
        Assert.Equal(5, domain.Buildings.Single(b => b.Type == BuildingType.ShrineOfThor).Level);
    }

    [Fact]
    public void A_running_feast_and_pending_feast_renown_round_trip_through_the_entity()
    {
        var entity = Entity();
        var feast = new Feast(T0, T0.AddHours(12), 4025);
        var domain = entity.ToDomain() with { Feast = feast, PendingFeastRenown = 123.5 };

        entity.ApplyDomain(domain);
        var back = entity.ToDomain();

        Assert.Equal(feast, back.Feast);
        Assert.Equal(123.5, back.PendingFeastRenown);

        entity.ApplyDomain(back with { Feast = null, PendingFeastRenown = 0 });

        Assert.Null(entity.ToDomain().Feast);
        Assert.Null(entity.FeastEndsAt);
        Assert.Equal(0, entity.FeastRenownGain);
    }

    [Fact]
    public void A_training_orders_delivered_count_round_trips_and_is_updated_on_the_known_row()
    {
        var entity = Entity();
        entity.Buildings = [new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 1 }];
        var orderId = Guid.CreateVersion7();
        entity.TrainingQueue =
        [
            new TrainingOrderEntity
            {
                Id = orderId, BuildingQ = 1, BuildingR = 0, UnitType = Bjarnoy.Domain.Units.UnitType.Thrall, Count = 10,
                StartedAt = T0, PerUnitDuration = TimeSpan.FromMinutes(1), Delivered = 3,
            },
        ];

        var domain = entity.ToDomain();
        Assert.Equal(3, Assert.Single(domain.TrainingQueue).Delivered);

        // A later settle delivers more units: the same row is updated, not recreated.
        var row = entity.TrainingQueue.Single();
        entity.ApplyDomain(domain with { TrainingQueue = [domain.TrainingQueue[0] with { Delivered = 7 }] });

        Assert.Same(row, Assert.Single(entity.TrainingQueue));
        Assert.Equal(7, row.Delivered);

        // A newly queued order stores its Delivered too.
        var added = domain.TrainingQueue[0] with { Id = Guid.CreateVersion7(), Delivered = 2 };
        entity.ApplyDomain(domain with { TrainingQueue = [domain.TrainingQueue[0] with { Delivered = 7 }, added] });
        Assert.Equal(2, entity.TrainingQueue.Single(o => o.Id == added.Id).Delivered);
    }

    [Fact]
    public void Cancelling_a_training_order_saves_the_earlier_start_of_the_orders_behind_it()
    {
        var entity = Entity();
        entity.Buildings = [new PlacedBuildingEntity { Q = 0, R = 0, Type = BuildingType.Longhouse, Level = 1 }];
        var first = Guid.CreateVersion7();
        var second = Guid.CreateVersion7();
        var perUnit = TimeSpan.FromMinutes(1);
        entity.TrainingQueue =
        [
            new TrainingOrderEntity
            {
                Id = first, BuildingQ = 1, BuildingR = 0, UnitType = Bjarnoy.Domain.Units.UnitType.Thrall, Count = 10,
                StartedAt = T0, PerUnitDuration = perUnit,
            },
            new TrainingOrderEntity
            {
                Id = second, BuildingQ = 1, BuildingR = 0, UnitType = Bjarnoy.Domain.Units.UnitType.Thrall, Count = 5,
                StartedAt = T0.AddMinutes(10), PerUnitDuration = perUnit,
            },
        ];

        // Cancel the first order before it starts its first unit: the second one moves up to start now.
        var cancelled = entity.ToDomain().CancelTraining(first, T0);
        Assert.True(cancelled.Accepted);
        var row = entity.TrainingQueue.Single(o => o.Id == second);
        entity.ApplyDomain(cancelled.Settlement!);

        Assert.Same(row, Assert.Single(entity.TrainingQueue));
        Assert.Equal(T0, row.StartedAt);
        Assert.Equal(T0, Assert.Single(entity.ToDomain().TrainingQueue).StartedAt);
    }
}
