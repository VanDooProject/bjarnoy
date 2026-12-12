using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Buildings;

/// <summary>A batch of units being trained in one building of a settlement.</summary>
/// <remarks>
/// <para>
/// Mirrors <see cref="BuildOrder"/>'s "settled by clock, not by a background
/// worker" shape, but a batch drips out one unit at a time rather than
/// completing atomically: <see cref="CompletedCount"/> derives from
/// <see cref="StartedAt"/>, <see cref="PerUnitDuration"/> and
/// <see cref="Count"/> how many units are done at an instant.
/// </para>
/// <para>
/// <see cref="Settlement.SettleTo"/> moves every unit into the garrison at the
/// instant it finishes (and counts it for upkeep from then on).
/// <see cref="Delivered"/> tracks how many units of the order already did; the
/// order leaves the queue once all of them have.
/// </para>
/// </remarks>
public sealed record TrainingOrder
{
    public required Guid Id { get; init; }

    /// <summary>The hex of the building that trains this part. One building trains its parts one after another.</summary>
    public required HexCoord BuildingCoord { get; init; }

    public required UnitType UnitType { get; init; }

    /// <summary>How many units this batch trains.</summary>
    public required int Count { get; init; }

    /// <summary>
    /// When the first unit starts: now, or later when the building still trains earlier parts. A future value means the part is queued.
    /// </summary>
    public required DateTimeOffset StartedAt { get; init; }

    /// <summary>Time to train a single unit (fixed when ordered, from the building's level); the batch trains one after another.</summary>
    public required TimeSpan PerUnitDuration { get; init; }

    /// <summary>How many units of this order already joined the garrison (0..<see cref="Count"/>); they finished training and are no longer part of the queue's remaining work.</summary>
    public int Delivered { get; init; }

    /// <summary>The instant the next unit that has not joined the garrison yet finishes, or <see langword="null"/> when all did.</summary>
    public DateTimeOffset? NextUnitAt =>
        Delivered >= Count
            ? null
            : PerUnitDuration <= TimeSpan.Zero
                ? StartedAt
                : StartedAt + TimeSpan.FromTicks(PerUnitDuration.Ticks * (Delivered + 1));

    /// <summary>The instant the last unit in the batch finishes.</summary>
    public DateTimeOffset CompletesAt =>
        StartedAt + TimeSpan.FromTicks(PerUnitDuration.Ticks * Count);

    public bool IsComplete(DateTimeOffset now) => now >= CompletesAt;

    /// <summary>
    /// How many units of the batch are done as of <paramref name="now"/>, including those that already joined the garrison
    /// (<see cref="Delivered"/>). Each finished unit joins the garrison when settling reaches its instant (see the type-level remarks).
    /// </summary>
    public int CompletedCount(DateTimeOffset now)
    {
        if (now <= StartedAt || PerUnitDuration <= TimeSpan.Zero)
        {
            return now <= StartedAt ? 0 : Count;
        }

        var elapsed = now - StartedAt;
        var completed = (int)(elapsed.Ticks / PerUnitDuration.Ticks);
        return Math.Clamp(completed, 0, Count);
    }

    public TimeSpan RemainingAt(DateTimeOffset now)
    {
        var remaining = CompletesAt - now;
        return remaining > TimeSpan.Zero ? remaining : TimeSpan.Zero;
    }
}

/// <summary>Why a training request was refused.</summary>
public enum TrainRejection
{
    None = 0,
    UnitNotAvailable,
    TrainingQueueFull,
    NotEnoughResources,
    InvalidCount,

    /// <summary>
    /// A <see cref="Units.UnitClass.Ship"/> unit type was requested at a
    /// settlement that claims no shoreline hex (issue #40 phase 6, design doc
    /// §8) — see <see cref="Settlement.PlanTrain"/>'s <c>hasShoreline</c>
    /// parameter. Independent of any future Shipyard building requirement.
    /// </summary>
    SettlementNotCoastal,

    /// <summary>
    /// The building the unit is trained in stands outside the realm and has no function until the realm reaches it again
    /// (<c>docs/design/economy.md</c> section 5, "Buildings outside the realm decay").
    /// </summary>
    BuildingOutsideRealm,

    /// <summary>The requested hex holds no building of the type that trains the unit.</summary>
    WrongBuilding,

    /// <summary>The "fastest" split is a premium feature.</summary>
    PremiumRequired,

    /// <summary>The building the order goes to is below the unit's <see cref="Units.UnitDefinition.RequiredBuildingLevel"/>.</summary>
    BuildingLevelTooLow,
}

/// <summary>How an order is spread over the buildings that can train the unit.</summary>
public enum TrainingSplit
{
    /// <summary>Only the requested building.</summary>
    Here = 0,

    /// <summary>Over all functioning buildings of the type that have room, the count divided evenly (remainder to the highest levels).</summary>
    Evenly,

    /// <summary>Premium: split so every part finishes as early as possible, counting each building's backlog and speed.</summary>
    Fastest,
}

/// <summary>The outcome of asking to train units: one part per building that gets units.</summary>
public sealed record TrainDecision(TrainRejection Rejection, IReadOnlyList<TrainingOrder> Orders)
{
    public bool Accepted => Rejection == TrainRejection.None && Orders.Count > 0;

    public static TrainDecision Rejected(TrainRejection reason) => new(reason, []);

    public static TrainDecision Accept(IReadOnlyList<TrainingOrder> orders) => new(TrainRejection.None, orders);
}

/// <summary>Why cancelling a training order was refused.</summary>
public enum CancelTrainingRejection
{
    None = 0,

    /// <summary>The order was never there, or it finished (settling ran first) and left the queue.</summary>
    OrderNotFound,
}

/// <summary>The outcome of cancelling a training order.</summary>
public sealed record CancelTrainingResult(CancelTrainingRejection Rejection, Settlement? Settlement = null)
{
    public bool Accepted => Rejection == CancelTrainingRejection.None && Settlement is not null;

    public static CancelTrainingResult Rejected(CancelTrainingRejection reason) => new(reason);

    public static CancelTrainingResult Accept(Settlement settlement) => new(CancelTrainingRejection.None, settlement);
}
