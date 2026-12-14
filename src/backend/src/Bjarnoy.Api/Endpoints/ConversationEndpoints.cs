using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Chat;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// Direct chats, player groups and guild channels, with reports shared in messages. Every route requires
/// authentication and every conversation route requires being a current member (anything else is a 404, so ids do not
/// leak); the writes also go through <see cref="ActiveUserEndpointFilter"/>.
/// </summary>
public static class ConversationEndpoints
{
    public static IEndpointRouteBuilder MapConversationEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var conversations = app.MapGroup("/api/v1/conversations")
            .WithApiVersionSet(versionSet)
            .HasApiVersion(new ApiVersion(1, 0))
            .WithTags("Chat")
            .RequireAuthorization()
            .WithApiKeyFeature(ApiKeyFeature.Chat);

        conversations.MapGet("/", List)
            .WithName("ListChatConversations")
            .WithSummary("Lists the caller's conversations (direct, group and guild), most recently active first.");

        conversations.MapGet("/unread-count", UnreadCount)
            .WithName("GetChatUnreadCount")
            .WithSummary("The caller's unread messages over all conversations.");

        conversations.MapPost("/direct", OpenDirect)
            .WithName("OpenDirectConversation")
            .WithSummary("Opens the direct chat with another player; returns the existing one when there is one.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        conversations.MapPost("/groups", CreateGroup)
            .WithName("CreateGroupConversation")
            .WithSummary("Creates a named group of up to 20 players, all of the caller's guild or of guilds allied to it (checked now, not later); returns the caller's existing group with exactly these members instead, when there is one.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        conversations.MapPost("/report-previews", PreviewReports)
            .WithName("PreviewSharedReports")
            .WithSummary("The cards a message with these reports would show, built the way the message list builds them; nothing is sent or saved. The caller must be a party to each report.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        conversations.MapGet("/group-candidates", GroupCandidates)
            .WithName("ListGroupCandidates")
            .WithSummary("The players the caller may start a group with: members of their guild and of guilds allied to it. 403 when the caller is in no guild.");

        conversations.MapGet("/{conversationId:guid}", Get)
            .WithName("GetChatConversation")
            .WithSummary("One conversation with its members.");

        conversations.MapDelete("/{conversationId:guid}/members/me", Leave)
            .WithName("LeaveGroupConversation")
            .WithSummary("Leaves a group. Direct chats and guild channels cannot be left.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        conversations.MapGet("/{conversationId:guid}/messages", Messages)
            .WithName("GetConversationMessages")
            .WithSummary("The messages of a conversation, newest first; a guild member sees those sent from joining on.");

        conversations.MapPost("/{conversationId:guid}/messages", Send)
            .WithName("SendConversationMessage")
            .WithSummary("Sends a message, optionally sharing reports the sender is a party to.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        conversations.MapPost("/{conversationId:guid}/read", MarkRead)
            .WithName("MarkConversationMessagesRead")
            .WithSummary("Marks everything in the conversation as read.")
            .AddEndpointFilter<ActiveUserEndpointFilter>();

        conversations.MapGet("/{conversationId:guid}/attachments/{attachmentId:guid}", GetAttachment)
            .WithName("GetConversationAttachment")
            .WithSummary("A shared report in full, as the sharer's side sees it.");

        return app;
    }

    private static Guid CallerId(ClaimsPrincipal principal) =>
        Guid.Parse(principal.FindFirstValue(ClaimTypes.NameIdentifier)!);

    private static (int Page, int PageSize) Paging(int? page, int? pageSize) =>
        (page is > 0 ? page.Value : 1, pageSize is > 0 and <= 100 ? pageSize.Value : 20);

    private static NotFound<ProblemDetails> NoSuchConversation() => TypedResults.NotFound(new ProblemDetails
    {
        Title = "No such conversation.",
        Status = StatusCodes.Status404NotFound,
    });

    private static JsonHttpResult<ProblemDetails> KeyRefused(string reason) => TypedResults.Json(
        new ProblemDetails { Title = reason, Status = StatusCodes.Status403Forbidden },
        statusCode: StatusCodes.Status403Forbidden);

    private static BadRequest<ProblemDetails> Bad(string title) => TypedResults.BadRequest(new ProblemDetails
    {
        Title = title,
        Status = StatusCodes.Status400BadRequest,
    });

    private static async Task<Ok<PagedConversationItemsResponse>> List(
        ClaimsPrincipal principal,
        ConversationService conversations,
        int? page,
        int? pageSize,
        CancellationToken cancellationToken)
    {
        var (effectivePage, effectivePageSize) = Paging(page, pageSize);
        var views = await conversations.ListAsync(CallerId(principal), effectivePage, effectivePageSize, cancellationToken: cancellationToken);
        return TypedResults.Ok(new PagedConversationItemsResponse(
            [.. views.Select(ConversationItemResponse.From)], effectivePage, effectivePageSize));
    }

    private static async Task<Ok<UnreadCountResponse>> UnreadCount(
        ClaimsPrincipal principal, ConversationService conversations, CancellationToken cancellationToken) =>
        TypedResults.Ok(new UnreadCountResponse(await conversations.UnreadCountAsync(CallerId(principal), cancellationToken)));

    private static async Task<Results<Ok<ConversationItemResponse>, Created<ConversationItemResponse>, BadRequest<ProblemDetails>, NotFound<ProblemDetails>>> OpenDirect(
        CreateDirectConversationRequest request,
        ClaimsPrincipal principal,
        ConversationService conversations,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var userId = CallerId(principal);
        var (outcome, conversation) = await conversations.GetOrCreateDirectAsync(userId, request.UserId, cancellationToken);
        switch (outcome)
        {
            case DirectOutcome.SelfChat:
                return Bad("You cannot chat with yourself.");
            case DirectOutcome.UserNotFound:
                return TypedResults.NotFound(new ProblemDetails { Title = "No such player.", Status = StatusCodes.Status404NotFound });
        }

        var view = await conversations.GetAsync(userId, conversation!.Id, cancellationToken);
        var response = ConversationItemResponse.From(view!);
        return outcome == DirectOutcome.Created
            ? TypedResults.Created($"/api/v1/conversations/{conversation.Id}", response)
            : TypedResults.Ok(response);
    }

    private static async Task<Results<Ok<ConversationItemResponse>, Created<ConversationItemResponse>, BadRequest<ProblemDetails>, NotFound<ProblemDetails>, JsonHttpResult<ProblemDetails>>> CreateGroup(
        CreateGroupConversationRequest request,
        ClaimsPrincipal principal,
        ConversationService conversations,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var userId = CallerId(principal);
        var (outcome, conversation, notAllowed) = await conversations.CreateGroupAsync(userId, request.Name, request.MemberUserIds, cancellationToken);
        switch (outcome)
        {
            case GroupOutcome.InvalidName:
                return Bad($"A group needs a name of 1 to {ConversationService.MaxGroupNameLength} characters.");
            case GroupOutcome.NoOtherMembers:
                return Bad("A group needs at least one other player.");
            case GroupOutcome.TooManyMembers:
                return Bad($"A group holds at most {ConversationService.MaxGroupMembers} players, you included.");
            case GroupOutcome.UserNotFound:
                return TypedResults.NotFound(new ProblemDetails { Title = "No such player.", Status = StatusCodes.Status404NotFound });
            case GroupOutcome.NotInAGuild:
                return TypedResults.Json(
                    new ProblemDetails { Title = "You need to be in a guild to start a group.", Status = StatusCodes.Status403Forbidden },
                    statusCode: StatusCodes.Status403Forbidden);
            case GroupOutcome.MembersNotAllowed:
                var problem = new ProblemDetails
                {
                    Title = "You can only start a group with members of your guild and of guilds allied to it.",
                    Status = StatusCodes.Status400BadRequest,
                };
                problem.Extensions["userIds"] = notAllowed;
                return TypedResults.Json(problem, statusCode: StatusCodes.Status400BadRequest);
        }

        var view = await conversations.GetAsync(userId, conversation!.Id, cancellationToken);
        var response = ConversationItemResponse.From(view!);
        return outcome == GroupOutcome.Created
            ? TypedResults.Created($"/api/v1/conversations/{conversation.Id}", response)
            : TypedResults.Ok(response);
    }

    private static async Task<Results<Ok<IReadOnlyList<GroupCandidateResponse>>, JsonHttpResult<ProblemDetails>>> GroupCandidates(
        ClaimsPrincipal principal, ConversationService conversations, CancellationToken cancellationToken)
    {
        var candidates = await conversations.GroupCandidatesAsync(CallerId(principal), cancellationToken);
        if (candidates is null)
        {
            return TypedResults.Json(
                new ProblemDetails { Title = "You need to be in a guild to start a group.", Status = StatusCodes.Status403Forbidden },
                statusCode: StatusCodes.Status403Forbidden);
        }

        return TypedResults.Ok<IReadOnlyList<GroupCandidateResponse>>([.. candidates.Select(GroupCandidateResponse.From)]);
    }

    private static async Task<Results<Ok<ConversationItemResponse>, NotFound<ProblemDetails>>> Get(
        Guid conversationId,
        ClaimsPrincipal principal,
        ConversationService conversations,
        CancellationToken cancellationToken)
    {
        var view = await conversations.GetAsync(CallerId(principal), conversationId, cancellationToken);
        return view is null ? NoSuchConversation() : TypedResults.Ok(ConversationItemResponse.From(view));
    }

    private static async Task<Results<NoContent, BadRequest<ProblemDetails>, NotFound<ProblemDetails>>> Leave(
        Guid conversationId,
        ClaimsPrincipal principal,
        ConversationService conversations,
        CancellationToken cancellationToken)
    {
        return await conversations.LeaveAsync(CallerId(principal), conversationId, cancellationToken) switch
        {
            LeaveOutcome.Success => TypedResults.NoContent(),
            LeaveOutcome.NotLeavable => Bad("Only a group can be left."),
            _ => NoSuchConversation(),
        };
    }

    private static async Task<Results<Ok<PagedConversationMessagesResponse>, NotFound<ProblemDetails>>> Messages(
        Guid conversationId,
        ClaimsPrincipal principal,
        ConversationService conversations,
        SharedReportRenderer renderer,
        int? page,
        int? pageSize,
        CancellationToken cancellationToken)
    {
        var (effectivePage, effectivePageSize) = Paging(page, pageSize);
        var result = await conversations.GetMessagesAsync(CallerId(principal), conversationId, effectivePage, effectivePageSize, cancellationToken);
        if (result is null)
        {
            return NoSuchConversation();
        }

        var summaries = await renderer.SummariesAsync(
            [.. result.Messages.SelectMany(m => m.Message.Attachments)], cancellationToken);
        var items = result.Messages.Select(m => ToResponse(m.Message, m.Sender, summaries, m.ReadAt, m.ReadReceiptVisible)).ToList();
        return TypedResults.Ok(new PagedConversationMessagesResponse(items, result.TotalCount, effectivePage, effectivePageSize));
    }

    private static ConversationMessageResponse ToResponse(
        MessageEntity message, UserBrief? sender, IReadOnlyDictionary<Guid, ReportAttachmentSummary> summaries, DateTimeOffset? readAt, bool readReceiptVisible) =>
        new(
            message.Id,
            message.ConversationId,
            message.SenderUserId,
            sender?.UserName ?? string.Empty,
            sender?.DisplayName,
            message.Body,
            message.SentAt,
            [.. message.Attachments.OrderBy(a => a.Order).Select(a => summaries[a.Id])],
            readAt,
            readReceiptVisible);

    private static async Task<Results<Created<ConversationMessageResponse>, BadRequest<ProblemDetails>, NotFound<ProblemDetails>, JsonHttpResult<ProblemDetails>>> Send(
        Guid conversationId,
        SendConversationMessageRequest request,
        HttpContext httpContext,
        ClaimsPrincipal principal,
        ConversationService conversations,
        ReportReadService reportReads,
        RealmDirectory realms,
        SharedReportRenderer renderer,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var userId = CallerId(principal);
        var shares = request.Reports ?? [];
        if (shares.Count > ConversationService.MaxAttachments)
        {
            return Bad($"A message carries at most {ConversationService.MaxAttachments} reports.");
        }

        // Anything but a current member sees a 404 first, before the shares are looked at.
        if (await conversations.GetAsync(userId, conversationId, cancellationToken) is null)
        {
            return NoSuchConversation();
        }

        var resolved = await ResolveSharesAsync(shares, httpContext, reportReads, realms, cancellationToken);
        if (resolved.Failure is { } failure)
        {
            return failure.KeyRefused ? KeyRefused(failure.Title) : Bad(failure.Title);
        }

        var attachments = resolved.Attachments!;

        var sent = await conversations.SendAsync(userId, conversationId, request.Body, attachments, cancellationToken);
        switch (sent.Outcome)
        {
            case SendOutcome.NotFound:
                return NoSuchConversation();
            case SendOutcome.EmptyMessage:
                return Bad("A message needs text or a report.");
            case SendOutcome.TooManyAttachments:
                return Bad($"A message carries at most {ConversationService.MaxAttachments} reports.");
        }

        var summaries = await renderer.SummariesAsync(sent.Message!.Attachments, cancellationToken);
        return TypedResults.Created(
            $"/api/v1/conversations/{conversationId}/messages",
            ToResponse(sent.Message, sent.Sender, summaries, readAt: null, readReceiptVisible: false));
    }

    private sealed record ShareFailure(string Title, bool KeyRefused);

    private sealed record ShareResolution(List<NewAttachment>? Attachments = null, ShareFailure? Failure = null);

    /// <summary>
    /// Checks the reports a caller wants to share (known kind, the API key's reach, the caller a party to each) and names the
    /// sharer of each. The one check behind sending a message with reports and previewing them.
    /// </summary>
    private static async Task<ShareResolution> ResolveSharesAsync(
        IReadOnlyList<ShareReportRequest> shares,
        HttpContext httpContext,
        ReportReadService reportReads,
        RealmDirectory realms,
        CancellationToken cancellationToken)
    {
        var attachments = new List<NewAttachment>();
        var sharerByWorld = new Dictionary<Guid, string?>();
        foreach (var share in shares)
        {
            if (!ReportReadService.TryParseKind(share.Kind, out var kind))
            {
                return new ShareResolution(Failure: new ShareFailure($"Unknown report kind '{share.Kind}'.", KeyRefused: false));
            }

            if (ReportKeyScope.Refusal(httpContext, kind, share.WorldId) is { } refusal)
            {
                return new ShareResolution(Failure: new ShareFailure(refusal, KeyRefused: true));
            }

            if (!sharerByWorld.TryGetValue(share.WorldId, out var ownerId))
            {
                ownerId = await ReportInbox.ViewerOwnerIdAsync(httpContext, share.WorldId, realms, cancellationToken);
                sharerByWorld[share.WorldId] = ownerId;
            }

            if (ownerId is null || !await reportReads.IsPartyAsync(share.WorldId, ownerId, kind, share.ReportId, cancellationToken))
            {
                return new ShareResolution(Failure: new ShareFailure("You can only share reports you are a party to.", KeyRefused: false));
            }

            attachments.Add(new NewAttachment(share.WorldId, kind, share.ReportId, ownerId));
        }

        return new ShareResolution(attachments);
    }

    private static async Task<Results<Ok<IReadOnlyList<ReportAttachmentSummary>>, BadRequest<ProblemDetails>, JsonHttpResult<ProblemDetails>>> PreviewReports(
        PreviewReportsRequest request,
        HttpContext httpContext,
        ReportReadService reportReads,
        RealmDirectory realms,
        SharedReportRenderer renderer,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var shares = request.Reports ?? [];
        if (shares.Count > ConversationService.MaxAttachments)
        {
            return Bad($"A message carries at most {ConversationService.MaxAttachments} reports.");
        }

        var resolved = await ResolveSharesAsync(shares, httpContext, reportReads, realms, cancellationToken);
        if (resolved.Failure is { } failure)
        {
            return failure.KeyRefused ? KeyRefused(failure.Title) : Bad(failure.Title);
        }

        // The same attachments a send would store, summarised by the same builder, only never saved.
        var transient = resolved.Attachments!
            .Select((a, order) => new MessageAttachmentEntity
            {
                Order = order, ReportKind = a.Kind, ReportId = a.ReportId, WorldId = a.WorldId, SharerOwnerId = a.SharerOwnerId,
            })
            .ToList();
        var summaries = await renderer.SummariesAsync(transient, cancellationToken);
        return TypedResults.Ok<IReadOnlyList<ReportAttachmentSummary>>([.. transient.Select(a => summaries[a.Id])]);
    }

    private static async Task<Results<Ok<MarkReadResponse>, NotFound<ProblemDetails>>> MarkRead(
        Guid conversationId,
        ClaimsPrincipal principal,
        ConversationService conversations,
        CancellationToken cancellationToken)
    {
        var marked = await conversations.MarkReadAsync(CallerId(principal), conversationId, cancellationToken);
        return marked is null ? NoSuchConversation() : TypedResults.Ok(new MarkReadResponse(marked.Value));
    }

    private static async Task<Results<Ok<SharedReportResponse>, NotFound<ProblemDetails>, JsonHttpResult<ProblemDetails>>> GetAttachment(
        Guid conversationId,
        Guid attachmentId,
        HttpContext httpContext,
        ClaimsPrincipal principal,
        ConversationService conversations,
        SharedReportRenderer renderer,
        IPlayerDirectory players,
        CancellationToken cancellationToken)
    {
        var attachment = await conversations.GetAttachmentAsync(CallerId(principal), conversationId, attachmentId, cancellationToken);
        if (attachment is not null
            && ReportKeyScope.Refusal(httpContext, attachment.ReportKind, attachment.WorldId) is { } refusal)
        {
            return KeyRefused(refusal);
        }

        // The message's sender is the sharer; their name replaces "you" for everyone else reading the report.
        var sharerId = attachment?.Message?.SenderUserId ?? Guid.Empty;
        var sharer = attachment is null ? null : await players.FindAsync(sharerId, cancellationToken);
        var report = attachment is null ? null : await renderer.RenderAsync(attachment, sharerId, sharer?.Name ?? string.Empty, cancellationToken);
        return report is null
            ? TypedResults.NotFound(new ProblemDetails { Title = "No such attachment.", Status = StatusCodes.Status404NotFound })
            : TypedResults.Ok(report);
    }
}
