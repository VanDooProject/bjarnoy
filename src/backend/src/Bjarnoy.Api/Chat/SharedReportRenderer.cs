using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Chat;

/// <summary>
/// Reads the reports shared in messages: renders each one with the existing per-kind response mapper and the sharer as the
/// viewer (so the sharer's side is "you"), and derives the compact card summary from that response, so no combat logic is
/// duplicated here.
/// </summary>
internal sealed class SharedReportRenderer(ReportReadService reports, FieldBattleReportService fieldReports)
{
    public static string KindName(InboxReportKind kind) => kind.ToString().ToLowerInvariant();

    /// <summary>The card summary of each attachment, by attachment id. A report that cannot be found gets an empty summary.</summary>
    public async Task<IReadOnlyDictionary<Guid, ReportAttachmentSummary>> SummariesAsync(
        IReadOnlyCollection<MessageAttachmentEntity> attachments, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(attachments);
        if (attachments.Count == 0)
        {
            return new Dictionary<Guid, ReportAttachmentSummary>();
        }

        var loaded = await reports.LoadAsync(attachments.Select(a => (a.ReportKind, a.ReportId)), cancellationToken)
            .ConfigureAwait(false);

        var settlementIds = loaded.Battles.Values.SelectMany(r => new[] { r.AttackerSettlementId, r.DefenderSettlementId })
            .Concat(loaded.Fields.Values.SelectMany(r => new[] { r.SideASettlementId, r.SideBSettlementId }))
            .Concat(loaded.Camps.Values.Select(r => r.SettlementId))
            .Concat(loaded.Trades.Values.SelectMany(r => new[] { r.PosterSettlementId, r.AcceptorSettlementId }));
        var names = await reports.SettlementNamesAsync(settlementIds, cancellationToken).ConfigureAwait(false);

        var result = new Dictionary<Guid, ReportAttachmentSummary>();
        foreach (var a in attachments)
        {
            var summary = Summarize(a, loaded, names);
            result[a.Id] = summary;
        }

        return result;
    }

    /// <summary>The full report of an attachment as the sharer's side sees it, with who the sharer is; null when it cannot be found.</summary>
    public async Task<SharedReportResponse?> RenderAsync(
        MessageAttachmentEntity attachment, Guid sharerUserId, string sharerName, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(attachment);

        var loaded = await reports.LoadAsync([(attachment.ReportKind, attachment.ReportId)], cancellationToken).ConfigureAwait(false);
        var kind = KindName(attachment.ReportKind);
        var sharer = attachment.SharerOwnerId;

        switch (attachment.ReportKind)
        {
            case InboxReportKind.Battle when loaded.Battles.TryGetValue(attachment.ReportId, out var battle):
                return new SharedReportResponse(kind, attachment.WorldId, sharerUserId, sharerName, BattleReportResponse.From(battle, sharer));
            case InboxReportKind.Field when loaded.Fields.TryGetValue(attachment.ReportId, out var field):
                var sideNames = await fieldReports.GetSideNamesAsync([field], cancellationToken).ConfigureAwait(false);
                return new SharedReportResponse(kind, attachment.WorldId, sharerUserId, sharerName, FieldBattleReportResponse.From(field, sideNames, sharer));
            case InboxReportKind.Camp when loaded.Camps.TryGetValue(attachment.ReportId, out var camp):
                return new SharedReportResponse(kind, attachment.WorldId, sharerUserId, sharerName, CampReportResponse.From(camp));
            case InboxReportKind.Army when loaded.Armies.TryGetValue(attachment.ReportId, out var army):
                return new SharedReportResponse(kind, attachment.WorldId, sharerUserId, sharerName, ArmyReportResponse.From(army));
            case InboxReportKind.Trade when loaded.Trades.TryGetValue(attachment.ReportId, out var trade):
                return new SharedReportResponse(kind, attachment.WorldId, sharerUserId, sharerName, TradeReportResponse.From(trade, sharer));
            default:
                return null;
        }
    }

    private static ReportAttachmentSummary Summarize(
        MessageAttachmentEntity a, LoadedReports loaded, IReadOnlyDictionary<Guid, string> names)
    {
        var kind = KindName(a.ReportKind);
        var sharer = a.SharerOwnerId;

        string? Name(Guid id) => names.TryGetValue(id, out var n) ? n : null;
        ReportAttachmentSummary Bare() => new(a.Id, kind, a.ReportId, a.WorldId, null, null, null, null, null, null);

        switch (a.ReportKind)
        {
            case InboxReportKind.Battle when loaded.Battles.TryGetValue(a.ReportId, out var entity):
            {
                var dto = BattleReportResponse.From(entity, sharer);
                var attacker = dto.ViewerSide == "attacker";
                return new ReportAttachmentSummary(
                    a.Id, kind, a.ReportId, a.WorldId, dto.OccurredAt,
                    dto.ViewerSide is null ? "other" : dto.Winner == dto.ViewerSide ? "victory" : "defeat",
                    dto.Mission,
                    new ReportRouteSummary(Name(dto.AttackerSettlementId), Name(dto.DefenderSettlementId)),
                    attacker
                        ? [.. dto.AttackerLines.Select(l => new ReportTroopSummary(l.Unit, l.Sent, l.Lost))]
                        : [.. dto.DefenderLines.Select(l => new ReportTroopSummary(l.Unit, l.Lost + l.Survived, l.Lost))],
                    dto.LootTaken);
            }

            case InboxReportKind.Field when loaded.Fields.TryGetValue(a.ReportId, out var entity):
            {
                var dto = FieldBattleReportResponse.From(entity, new Dictionary<Guid, FieldBattleSideName>(), sharer);
                var lines = dto.Lines.Where(l => l.Side == dto.ViewerSide).ToList();
                return new ReportAttachmentSummary(
                    a.Id, kind, a.ReportId, a.WorldId, dto.OccurredAt,
                    dto.ViewerSide is null ? "other" : dto.Winner == "tie" ? "tie" : dto.Winner == dto.ViewerSide ? "victory" : "defeat",
                    null,
                    new ReportRouteSummary(Name(dto.SideASettlementId), Name(dto.SideBSettlementId)),
                    [.. lines.GroupBy(l => l.Unit).Select(g => new ReportTroopSummary(
                        g.Key, g.Sum(l => l.Count), g.Where(l => l.IsLoss).Sum(l => l.Count)))],
                    dto.LootTaken);
            }

            case InboxReportKind.Camp when loaded.Camps.TryGetValue(a.ReportId, out var entity):
            {
                var dto = CampReportResponse.From(entity);
                return new ReportAttachmentSummary(
                    a.Id, kind, a.ReportId, a.WorldId, dto.OccurredAt,
                    dto.Winner == "army" ? "victory" : "defeat",
                    dto.Kind,
                    new ReportRouteSummary(Name(dto.SettlementId), null),
                    [.. dto.Units.Select(l => new ReportTroopSummary(l.Type, l.Sent, l.Lost))],
                    dto.Loot);
            }

            case InboxReportKind.Army when loaded.Armies.TryGetValue(a.ReportId, out var entity):
            {
                var dto = ArmyReportResponse.From(entity);
                var starved = dto.Kind == "starved";
                return new ReportAttachmentSummary(
                    a.Id, kind, a.ReportId, a.WorldId, dto.OccurredAt, "other", dto.Kind, null,
                    [.. dto.Units.Select(l => new ReportTroopSummary(l.Type, starved ? null : l.Count, starved ? l.Count : 0))],
                    null);
            }

            case InboxReportKind.Trade when loaded.Trades.TryGetValue(a.ReportId, out var entity):
            {
                var dto = TradeReportResponse.From(entity, sharer);
                return new ReportAttachmentSummary(
                    a.Id, kind, a.ReportId, a.WorldId, dto.CompletedAt, "other", dto.GuildTrade ? "guildtrade" : "trade",
                    new ReportRouteSummary(Name(dto.PosterSettlementId), Name(dto.AcceptorSettlementId)),
                    null, null);
            }

            default:
                return Bare();
        }
    }
}
