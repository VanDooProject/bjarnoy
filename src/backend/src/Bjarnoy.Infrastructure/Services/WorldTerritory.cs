using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Who holds which hex of a world (<see cref="TerritoryHolders"/>, over the stored claims) and which sides count as holding it: a side holds a hex when the
/// holder is its own settlement or a guildmate's (a peace treaty does not share territory). The one place settlement fights and field
/// battles read the location rule from, so both agree.
/// </summary>
public sealed class WorldTerritory
{
    private readonly ClaimHolders _holders;
    private readonly IReadOnlyDictionary<Guid, TerritoryClaimant> _claimants;
    private readonly IReadOnlyDictionary<Guid, (Guid UserId, string OwnerId)> _ownerOf;
    private readonly Func<Guid, Guid, GuildRelation> _relationOf;
    private readonly IGiantIndex _giants;

    private WorldTerritory(
        ClaimHolders holders, IReadOnlyDictionary<Guid, TerritoryClaimant> claimants,
        IReadOnlyDictionary<Guid, (Guid UserId, string OwnerId)> ownerOf, Func<Guid, Guid, GuildRelation> relationOf, IGiantIndex giants)
    {
        _holders = holders;
        _claimants = claimants;
        _ownerOf = ownerOf;
        _relationOf = relationOf;
        _giants = giants;
    }

    /// <summary>
    /// The territory at <paramref name="hexes"/> (the only hexes <see cref="HolderAt"/>/<see cref="GroundAt"/> may be asked about): who
    /// holds them (the world's resolved claims, <see cref="PlayerRealms.ResolveWorldAsync"/>: read-only, kept in memory per claim
    /// version, <paramref name="now"/> = game time of the request) and only those holders' settlements, plus the guild relations
    /// (<paramref name="relationOf"/> when the caller already read them).
    /// </summary>
    public static async Task<WorldTerritory> LoadAsync(
        WorldDbContext dbContext, Guid worldId, IGiantIndex giants, DateTimeOffset now, IEnumerable<HexCoord> hexes,
        CancellationToken cancellationToken, Func<Guid, Guid, GuildRelation>? relationOf = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(hexes);
        var resolved = await PlayerRealms.ResolveWorldAsync(dbContext, worldId, now, giants, cancellationToken).ConfigureAwait(false);

        var holderIds = new HashSet<Guid>();
        foreach (var hex in hexes)
        {
            if (resolved.Holders.TryGetHolder(hex, out _, out var holderId))
            {
                holderIds.Add(holderId);
            }
        }

        var ids = holderIds.ToList();
        var rows = ids.Count == 0
            ? []
            : await dbContext.Settlements
                .AsNoTracking()
                .Where(s => s.WorldId == worldId && ids.Contains(s.Id))
                .Select(s => new
                {
                    s.Id,
                    s.UserId,
                    s.OwnerId,
                    s.IslandId,
                    s.CentreQ,
                    s.CentreR,
                    Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
                })
                .ToListAsync(cancellationToken).ConfigureAwait(false);

        var settlements = rows.Select(r => new PlayerRealms.Row(
            r.Id, r.UserId, r.OwnerId, r.IslandId, new HexCoord(r.CentreQ, r.CentreR),
            [.. r.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))])).ToList();
        relationOf ??= await GuildRelations.LoadAsync(dbContext, worldId, cancellationToken).ConfigureAwait(false);
        return new WorldTerritory(
            resolved.Holders,
            settlements.ToDictionary(s => s.Id, s => new TerritoryClaimant(s.Id, s.Centre, s.Buildings, resolved.Realms[s.Id])),
            settlements.ToDictionary(s => s.Id, s => (s.UserId, s.OwnerId)),
            relationOf, giants);
    }

    /// <summary>The settlement holding <paramref name="hex"/> and the bonus its claim gives there, or null when nobody does.</summary>
    public TerritoryHolder? HolderAt(HexCoord hex) => TerritoryHolders.HolderOf(hex, _holders, _claimants, _giants);

    /// <summary>Whether a side (account and owner id) holds the hex <paramref name="holder"/> holds: the holder is its own or a guildmate's.</summary>
    public bool Holds(Guid userId, string ownerId, TerritoryHolder holder)
    {
        if (!_ownerOf.TryGetValue(holder.SettlementId, out var owner))
        {
            return false;
        }

        return PlayerRealms.PlayerKey(userId, ownerId) == PlayerRealms.PlayerKey(owner.UserId, owner.OwnerId)
            || _relationOf(userId, owner.UserId) == GuildRelation.SameGuild;
    }

    /// <summary>
    /// The ground of an attack by (<paramref name="attackerUserId"/>, <paramref name="attackerOwnerId"/>) on
    /// (<paramref name="defenderUserId"/>, <paramref name="defenderOwnerId"/>) fought on <paramref name="hex"/>: who holds it and the
    /// holder's bonus. The two are never friends, so at most one of them holds it.
    /// </summary>
    public FightGround GroundAt(
        HexCoord hex, Guid attackerUserId, string attackerOwnerId, Guid defenderUserId, string defenderOwnerId)
    {
        if (HolderAt(hex) is not { } holder)
        {
            return new FightGround(FightHolder.Neither, 0);
        }

        if (Holds(defenderUserId, defenderOwnerId, holder))
        {
            return new FightGround(FightHolder.Defender, holder.DefenseBonusPercent);
        }

        return Holds(attackerUserId, attackerOwnerId, holder)
            ? new FightGround(FightHolder.Attacker, holder.DefenseBonusPercent)
            : new FightGround(FightHolder.Neither, 0);
    }
}
