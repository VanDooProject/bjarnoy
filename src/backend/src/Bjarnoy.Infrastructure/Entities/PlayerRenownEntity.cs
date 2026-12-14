namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// One player's renown in one world (issue #55 §3): renown accrues from the player's buildings and feasts in that world,
/// so the total lives on the world side, one row per (world, player). No row means a total of 0; the first accrual
/// creates it (see <c>RenownService</c>).
/// </summary>
public class PlayerRenownEntity
{
    public Guid WorldId { get; set; }

    public WorldEntity? World { get; set; }

    /// <summary>The player (a <c>users</c> row; the foreign key is mapped in <c>AccountLinks</c>).</summary>
    public Guid UserId { get; set; }

    /// <summary>Renown as of <see cref="SettledAt"/>: never decays, only gates how many settlements the player may found next.</summary>
    public double Total { get; set; }

    /// <summary>Game instant the <see cref="Total"/> is true as of; accrual runs from here.</summary>
    public DateTimeOffset SettledAt { get; set; }

    /// <summary>Optimistic-concurrency token, bumped with every write: two settles of one player's renown cannot both apply to the same stored total.</summary>
    public Guid Version { get; set; } = Guid.NewGuid();
}
