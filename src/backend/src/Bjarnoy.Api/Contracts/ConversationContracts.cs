using System.ComponentModel.DataAnnotations;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Contracts;

public sealed record CreateDirectConversationRequest([property: Required] Guid UserId);

public sealed record CreateGroupConversationRequest(
    [property: Required, MinLength(1), MaxLength(ConversationService.MaxGroupNameLength)] string Name,
    [property: Required] IReadOnlyList<Guid> MemberUserIds);

/// <param name="Kind"><c>direct</c>, <c>group</c> or <c>guild</c>.</param>
public sealed record ShareReportRequest([property: Required] Guid WorldId, [property: Required] string Kind, [property: Required] Guid ReportId);

/// <param name="Reports">Reports to preview; the caller must be a party to each (at most 10).</param>
public sealed record PreviewReportsRequest(IReadOnlyList<ShareReportRequest>? Reports);

/// <param name="Body">May be empty only when <paramref name="Reports"/> has entries.</param>
/// <param name="Reports">Reports to share; the sender must be a party to each (at most 10).</param>
public sealed record SendConversationMessageRequest(
    [property: MaxLength(2000)] string? Body,
    IReadOnlyList<ShareReportRequest>? Reports = null);

public sealed record UserBriefResponse(Guid Id, string UserName, string? DisplayName)
{
    public static UserBriefResponse From(UserBrief user) => new(user.Id, user.UserName, user.DisplayName);
}

/// <summary>A player the caller may start a group with, and the tag of the guild that makes them eligible.</summary>
public sealed record GroupCandidateResponse(Guid Id, string UserName, string? DisplayName, string GuildTag)
{
    public static GroupCandidateResponse From(GroupCandidate candidate) =>
        new(candidate.User.Id, candidate.User.UserName, candidate.User.DisplayName, candidate.GuildTag);
}

public sealed record GuildBriefResponse(Guid Id, string Name, string Tag);

public sealed record ConversationLastMessageResponse(
    Guid Id, Guid SenderUserId, string SenderName, string BodyPreview, int AttachmentCount, DateTimeOffset SentAt);

/// <param name="Kind"><c>direct</c>, <c>group</c> or <c>guild</c>.</param>
/// <param name="Name">The group's name; null for the other kinds.</param>
/// <param name="OtherUser">A direct chat's other player.</param>
/// <param name="MembersPreview">The first two members besides the caller.</param>
/// <param name="Members">Every member; only on the single-conversation read.</param>
public sealed record ConversationItemResponse(
    Guid Id,
    string Kind,
    string? Name,
    GuildBriefResponse? Guild,
    UserBriefResponse? OtherUser,
    IReadOnlyList<UserBriefResponse> MembersPreview,
    int MemberCount,
    ConversationLastMessageResponse? LastMessage,
    int UnreadCount,
    DateTimeOffset CreatedAt,
    IReadOnlyList<UserBriefResponse>? Members = null)
{
    private const int PreviewLength = 100;

    public static ConversationItemResponse From(ConversationView view)
    {
        ArgumentNullException.ThrowIfNull(view);

        var conversation = view.Conversation;
        var last = view.LastMessage;
        return new ConversationItemResponse(
            conversation.Id,
            KindName(conversation.Kind),
            conversation.Name,
            view.Guild is { } g ? new GuildBriefResponse(g.Id, g.Name, g.Tag) : null,
            view.OtherUser is { } o ? UserBriefResponse.From(o) : null,
            [.. view.MembersPreview.Select(UserBriefResponse.From)],
            view.MemberCount,
            last is null
                ? null
                : new ConversationLastMessageResponse(
                    last.Id,
                    last.SenderUserId,
                    view.LastMessageSender?.DisplayName ?? view.LastMessageSender?.UserName ?? string.Empty,
                    last.Body.Length <= PreviewLength ? last.Body : last.Body[..PreviewLength],
                    last.Attachments.Count,
                    last.SentAt),
            view.UnreadCount,
            conversation.CreatedAt,
            view.Members?.Select(UserBriefResponse.From).ToList());
    }

    public static string KindName(ConversationKind kind) => kind.ToString().ToLowerInvariant();
}

public sealed record PagedConversationItemsResponse(IReadOnlyList<ConversationItemResponse> Items, int Page, int PageSize);

public sealed record UnreadCountResponse(int Unread);

/// <param name="Route">Settlement names, where the report has them.</param>
/// <param name="Troops">The sharer's side only.</param>
public sealed record ReportRouteSummary(string? From, string? To);

/// <param name="Sent">Null when the report does not say how many were sent.</param>
public sealed record ReportTroopSummary(string Type, int? Sent, int Lost);

/// <summary>
/// What a message's report card needs, from the sharer's side, without opening the report. Every field the report kind
/// lacks is null.
/// </summary>
/// <param name="Kind"><c>battle</c>, <c>field</c>, <c>camp</c>, <c>army</c> or <c>trade</c>.</param>
/// <param name="Outcome"><c>victory</c>, <c>defeat</c>, <c>tie</c> (a field battle nobody won) or <c>other</c> (an army report, a trade, a battle the sharer was no side of).</param>
/// <param name="Mission"><c>attack</c> or <c>raid</c> for a battle, <c>hunt</c>, <c>ambush</c> or <c>tower</c> for a camp fight, <c>stuck</c>, <c>starved</c> or <c>fleetstuck</c> for an army report, <c>trade</c> or <c>guildtrade</c> for a trade; none for a field battle.</param>
public sealed record ReportAttachmentSummary(
    Guid AttachmentId,
    string Kind,
    Guid ReportId,
    Guid WorldId,
    DateTimeOffset? OccurredAt,
    string? Outcome,
    string? Mission,
    ReportRouteSummary? Route,
    IReadOnlyList<ReportTroopSummary>? Troops,
    ResourceAmountsResponse? Loot);

/// <param name="ReadAt">Only on the caller's own direct-chat messages, when the other player read it and the caller may see that.</param>
public sealed record ConversationMessageResponse(
    Guid Id,
    Guid ConversationId,
    Guid SenderUserId,
    string SenderUserName,
    string? SenderDisplayName,
    string Body,
    DateTimeOffset SentAt,
    IReadOnlyList<ReportAttachmentSummary> Attachments,
    DateTimeOffset? ReadAt,
    bool ReadReceiptVisible);

public sealed record PagedConversationMessagesResponse(
    IReadOnlyList<ConversationMessageResponse> Items, int TotalCount, int Page, int PageSize);

/// <summary>A shared report as the sharer's side sees it: <paramref name="Report"/> is the kind's own response (battle, field, camp, army or trade).</summary>
/// <param name="SharerUserId">Who shared it: a viewer who is not the sharer reads "you" in the report as this player.</param>
/// <param name="SharerName">The sharer's name as other players see it.</param>
public sealed record SharedReportResponse(string Kind, Guid WorldId, Guid SharerUserId, string SharerName, object Report);
