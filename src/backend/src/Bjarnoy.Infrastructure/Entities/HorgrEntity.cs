using Bjarnoy.Domain.Runes;

namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// A hörgr (stone circle) of a world's midgame (<c>docs/design/runes.md</c>, "Hörgr"): placed once when the midgame starts, one
/// rune each. Its rune is stored but not shipped while the circle sleeps.
/// </summary>
public class HorgrEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid WorldId { get; set; }

    public WorldEntity? World { get; set; }

    public Guid IslandId { get; set; }

    public IslandEntity? Island { get; set; }

    public int Q { get; set; }

    public int R { get; set; }

    public RuneType Rune { get; set; }

    public HorgrState State { get; set; } = HorgrState.Sleeping;

    /// <summary>
    /// The game instant the aurora over this circle appeared (<c>runes.md</c>, "The loop" step 1); null while none stands over it.
    /// Set by <c>WorldService.AdvanceBifrostAsync</c> to the scheduled instant, not the instant it was noticed.
    /// </summary>
    public DateTimeOffset? AuroraAt { get; set; }

    /// <summary>The game instant the circle wakes (<see cref="AuroraAt"/> plus the world's lead time); null while no aurora stands over it.</summary>
    public DateTimeOffset? WakesAt { get; set; }

    /// <summary>Wall-clock instant the circle was placed.</summary>
    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>Wall-clock instant <see cref="State"/> last changed (the placement for a circle that never changed).</summary>
    public DateTimeOffset StateChangedAt { get; set; }
}
