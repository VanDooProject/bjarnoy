namespace Bjarnoy.Infrastructure.Entities;

/// <summary>
/// One row of a realm's stored claim coverage (<c>docs/tech/realm-claims.md</c>, "Storage"): the realm of
/// <see cref="PlayerKey"/> on <see cref="IslandId"/> covers the hex (<see cref="Q"/>, <see cref="R"/>) with its connected claim and
/// has done so since <see cref="Since"/>, whether it holds the hex or not. The primary key is
/// <c>(WorldId, IslandId, Q, R, PlayerKey)</c>: a hex has at most one row per realm (a player's realms on different islands can
/// both cover the same sea hex).
/// </summary>
public class RealmClaimCoverageEntity
{
    public Guid WorldId { get; set; }

    public WorldEntity? World { get; set; }

    public Guid IslandId { get; set; }

    /// <summary>The player of the realm, <c>PlayerRealms.PlayerKey</c>: <c>user:&lt;id&gt;</c>, or <c>owner:&lt;ownerId&gt;</c> for anonymous play.</summary>
    public required string PlayerKey { get; set; }

    public int Q { get; set; }

    public int R { get; set; }

    /// <summary>Since when the realm's claim has covered the hex (game time, <c>RealmClaims</c>' <c>now</c> of the event that made it cover it).</summary>
    public DateTimeOffset Since { get; set; }

    /// <summary>Whether the realm held the hex when the row was written: a previous holder keeps it while its claim still reaches it.</summary>
    public bool Held { get; set; }
}

/// <summary>
/// The concurrency token of one island's coverage rows (<c>docs/tech/realm-claims.md</c>, "Storage"). Every write of the island's
/// <see cref="RealmClaimCoverageEntity"/> rows gives it a fresh <see cref="Version"/>, so two requests that recompute the same
/// island from the same stored state cannot both save: the loser gets a <see cref="Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException"/>
/// and <c>ConcurrentWriteExecutor</c> re-runs it.
/// </summary>
public class WorldClaimStateEntity
{
    public Guid WorldId { get; set; }

    public Guid IslandId { get; set; }

    public WorldEntity? World { get; set; }

    public Guid Version { get; set; }
}
