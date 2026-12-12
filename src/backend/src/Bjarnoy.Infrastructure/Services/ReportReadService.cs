using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>The report tables a player's inbox is built from.</summary>
public enum InboxReportKind
{
    Battle,
    Field,
    Camp,
    Army,
    Trade,
}

/// <summary>Stored reports by id, as loaded for shared report attachments; a kind with none requested is an empty dictionary.</summary>
public sealed record LoadedReports(
    IReadOnlyDictionary<Guid, BattleReportEntity> Battles,
    IReadOnlyDictionary<Guid, FieldBattleReportEntity> Fields,
    IReadOnlyDictionary<Guid, CampReportEntity> Camps,
    IReadOnlyDictionary<Guid, ArmyReportEntity> Armies,
    IReadOnlyDictionary<Guid, TradeReportEntity> Trades);

/// <summary>
/// Per-player report read state: each report side stores the wall time its player first opened it
/// (<c>ReadAt</c>, null = unread). Matching on the side's owner id is the ownership check.
/// </summary>
public sealed class ReportReadService(WorldDbContext db, TimeProvider time)
{
    /// <summary>Parses the wire name of a report kind (battle|field|camp|army|trade, case-insensitive).</summary>
    public static bool TryParseKind(string? wire, out InboxReportKind kind)
    {
        kind = default;
        return wire is not null
            && Enum.TryParse(wire, ignoreCase: true, out kind)
            && Enum.IsDefined(kind)
            && !int.TryParse(wire, out _);
    }

    /// <summary>
    /// Marks one report read for <paramref name="ownerId"/> (both sides when the player is on both). Idempotent: the
    /// first read time is kept. False when the report is missing, in another world, or the player is no party to it.
    /// </summary>
    public async Task<bool> MarkReadAsync(Guid worldId, string ownerId, InboxReportKind kind, Guid reportId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var matched = 0;
        switch (kind)
        {
            case InboxReportKind.Battle:
                matched += await db.BattleReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.AttackerOwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.AttackerReadAt, r => r.AttackerReadAt ?? now), ct);
                matched += await db.BattleReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.DefenderOwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.DefenderReadAt, r => r.DefenderReadAt ?? now), ct);
                break;
            case InboxReportKind.Field:
                matched += await db.FieldBattleReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.SideAOwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.SideAReadAt, r => r.SideAReadAt ?? now), ct);
                matched += await db.FieldBattleReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.SideBOwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.SideBReadAt, r => r.SideBReadAt ?? now), ct);
                break;
            case InboxReportKind.Trade:
                matched += await db.TradeReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.PosterOwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.PosterReadAt, r => r.PosterReadAt ?? now), ct);
                matched += await db.TradeReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.AcceptorOwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.AcceptorReadAt, r => r.AcceptorReadAt ?? now), ct);
                break;
            case InboxReportKind.Camp:
                matched += await db.CampReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.OwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.ReadAt, r => r.ReadAt ?? now), ct);
                break;
            case InboxReportKind.Army:
                matched += await db.ArmyReports
                    .Where(r => r.Id == reportId && r.WorldId == worldId && r.OwnerId == ownerId)
                    .ExecuteUpdateAsync(s => s.SetProperty(r => r.ReadAt, r => r.ReadAt ?? now), ct);
                break;
            default:
                return false;
        }

        if (matched > 0)
        {
            // The player's other tabs and devices show the unread count too.
            db.Outbox.Add(worldId, ownerId, PushKind.Reports);
            db.Outbox.PublishNow();
        }

        return matched > 0;
    }

    /// <summary>Marks every unread report side of <paramref name="ownerId"/> in the world read; returns how many sides changed.</summary>
    public async Task<int> MarkAllReadAsync(Guid worldId, string ownerId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var n = 0;
        n += await db.BattleReports
            .Where(r => r.WorldId == worldId && r.AttackerOwnerId == ownerId && r.AttackerReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.AttackerReadAt, now), ct);
        n += await db.BattleReports
            .Where(r => r.WorldId == worldId && r.DefenderOwnerId == ownerId && r.DefenderReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.DefenderReadAt, now), ct);
        n += await db.FieldBattleReports
            .Where(r => r.WorldId == worldId && r.SideAOwnerId == ownerId && r.SideAReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.SideAReadAt, now), ct);
        n += await db.FieldBattleReports
            .Where(r => r.WorldId == worldId && r.SideBOwnerId == ownerId && r.SideBReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.SideBReadAt, now), ct);
        n += await db.TradeReports
            .Where(r => r.WorldId == worldId && r.PosterOwnerId == ownerId && r.PosterReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.PosterReadAt, now), ct);
        n += await db.TradeReports
            .Where(r => r.WorldId == worldId && r.AcceptorOwnerId == ownerId && r.AcceptorReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.AcceptorReadAt, now), ct);
        n += await db.CampReports
            .Where(r => r.WorldId == worldId && r.OwnerId == ownerId && r.ReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.ReadAt, now), ct);
        n += await db.ArmyReports
            .Where(r => r.WorldId == worldId && r.OwnerId == ownerId && r.ReadAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.ReadAt, now), ct);
        if (n > 0)
        {
            db.Outbox.Add(worldId, ownerId, PushKind.Reports);
            db.Outbox.PublishNow();
        }

        return n;
    }

    /// <summary>Whether the player <paramref name="ownerId"/> is a party to the report (either side) in <paramref name="worldId"/>.</summary>
    public Task<bool> IsPartyAsync(Guid worldId, string ownerId, InboxReportKind kind, Guid reportId, CancellationToken ct) => kind switch
    {
        InboxReportKind.Battle => db.BattleReports.AnyAsync(
            r => r.Id == reportId && r.WorldId == worldId && (r.AttackerOwnerId == ownerId || r.DefenderOwnerId == ownerId), ct),
        InboxReportKind.Field => db.FieldBattleReports.AnyAsync(
            r => r.Id == reportId && r.WorldId == worldId && (r.SideAOwnerId == ownerId || r.SideBOwnerId == ownerId), ct),
        InboxReportKind.Camp => db.CampReports.AnyAsync(r => r.Id == reportId && r.WorldId == worldId && r.OwnerId == ownerId, ct),
        InboxReportKind.Army => db.ArmyReports.AnyAsync(r => r.Id == reportId && r.WorldId == worldId && r.OwnerId == ownerId, ct),
        InboxReportKind.Trade => db.TradeReports.AnyAsync(
            r => r.Id == reportId && r.WorldId == worldId && (r.PosterOwnerId == ownerId || r.AcceptorOwnerId == ownerId), ct),
        _ => Task.FromResult(false),
    };

    /// <summary>Loads the reports named by <paramref name="refs"/> with what their response mappers need, one query per kind.</summary>
    public async Task<LoadedReports> LoadAsync(IEnumerable<(InboxReportKind Kind, Guid Id)> refs, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(refs);

        var list = refs.ToList();
        List<Guid> IdsOf(InboxReportKind kind) => [.. list.Where(r => r.Kind == kind).Select(r => r.Id).Distinct()];

        var battleIds = IdsOf(InboxReportKind.Battle);
        var fieldIds = IdsOf(InboxReportKind.Field);
        var campIds = IdsOf(InboxReportKind.Camp);
        var armyIds = IdsOf(InboxReportKind.Army);
        var tradeIds = IdsOf(InboxReportKind.Trade);

        var battles = battleIds.Count == 0 ? [] : await db.BattleReports.AsNoTracking()
            .Include(r => r.AttackerLines).Include(r => r.DefenderLines)
            .Where(r => battleIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, ct);
        var fields = fieldIds.Count == 0 ? [] : await db.FieldBattleReports.AsNoTracking()
            .Include(r => r.Lines)
            .Where(r => fieldIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, ct);
        var camps = campIds.Count == 0 ? [] : await db.CampReports.AsNoTracking()
            .Include(r => r.UnitLines).Include(r => r.BeastLines)
            .Where(r => campIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, ct);
        var armies = armyIds.Count == 0 ? [] : await db.ArmyReports.AsNoTracking()
            .Include(r => r.UnitLines)
            .Where(r => armyIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, ct);
        var trades = tradeIds.Count == 0 ? [] : await db.TradeReports.AsNoTracking()
            .Where(r => tradeIds.Contains(r.Id)).ToDictionaryAsync(r => r.Id, ct);

        return new LoadedReports(battles, fields, camps, armies, trades);
    }

    /// <summary>The names of the settlements <paramref name="ids"/>, by id; a settlement that is gone is absent.</summary>
    public async Task<IReadOnlyDictionary<Guid, string>> SettlementNamesAsync(IEnumerable<Guid> ids, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(ids);

        var distinct = ids.Distinct().ToList();
        return distinct.Count == 0
            ? new Dictionary<Guid, string>()
            : await db.Settlements.AsNoTracking()
                .Where(s => distinct.Contains(s.Id))
                .ToDictionaryAsync(s => s.Id, s => s.Name, ct);
    }
}
