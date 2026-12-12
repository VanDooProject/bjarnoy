using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Infrastructure.Services;

public enum SendMessageOutcome
{
    Success,
    RecipientNotFound,
    MessageToSelf,
    EmptyMessage,
}

/// <param name="LastMessageReadAt">When the other player read the caller's last message; null when unread or the caller may not see it.</param>
public sealed record ConversationSummary(
    UserBrief OtherUser, MessageEntity LastMessage, bool LastMessageReadReceiptVisible, DateTimeOffset? LastMessageReadAt, int UnreadCount);

public sealed record MessagesPage(IReadOnlyList<MessageView> Messages, int TotalCount);

/// <summary>
/// The player-to-player direct messages of <c>/api/v1/messages</c>, as a thin layer over the direct
/// <see cref="ConversationService">conversations</see>: the same messages, the same read cursor, only the
/// "other player" instead of a conversation id as the address. Removed with that route.
/// </summary>
public sealed class ChatService(ConversationService conversations)
{
    private readonly ConversationService _conversations = conversations;

    public async Task<(SendMessageOutcome Outcome, MessageEntity? Message)> SendAsync(
        Guid senderId, Guid recipientId, string body, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(body))
        {
            return (SendMessageOutcome.EmptyMessage, null);
        }

        var (direct, conversation) = await _conversations
            .GetOrCreateDirectAsync(senderId, recipientId, cancellationToken).ConfigureAwait(false);
        switch (direct)
        {
            case DirectOutcome.SelfChat:
                return (SendMessageOutcome.MessageToSelf, null);
            case DirectOutcome.UserNotFound:
                return (SendMessageOutcome.RecipientNotFound, null);
        }

        var sent = await _conversations
            .SendAsync(senderId, conversation!.Id, body, [], cancellationToken).ConfigureAwait(false);
        return sent.Outcome == SendOutcome.Success
            ? (SendMessageOutcome.Success, sent.Message)
            : (SendMessageOutcome.EmptyMessage, null);
    }

    /// <summary>One row per counterparty with messages, most recently active conversation first.</summary>
    public async Task<IReadOnlyList<ConversationSummary>> GetConversationsAsync(
        Guid userId, int page, int pageSize, CancellationToken cancellationToken = default)
    {
        var views = await _conversations
            .ListAsync(userId, page, pageSize, ConversationKind.Direct, onlyWithMessages: true, cancellationToken)
            .ConfigureAwait(false);

        return
        [
            .. views
                .Where(v => v.OtherUser is not null && v.LastMessage is not null)
                .Select(v => new ConversationSummary(
                    v.OtherUser!,
                    v.LastMessage!,
                    v.LastMessageReadReceiptVisible,
                    v.LastMessageReadAt,
                    v.UnreadCount)),
        ];
    }

    /// <summary>Messages between the caller and one other user, newest first.</summary>
    public async Task<MessagesPage> GetConversationAsync(
        Guid userId, Guid otherUserId, int page, int pageSize, CancellationToken cancellationToken = default)
    {
        var conversationId = await _conversations
            .FindDirectIdAsync(userId, otherUserId, cancellationToken).ConfigureAwait(false);
        var result = conversationId is { } id
            ? await _conversations.GetMessagesAsync(userId, id, page, pageSize, cancellationToken).ConfigureAwait(false)
            : null;

        return result is null ? new MessagesPage([], 0) : new MessagesPage(result.Messages, result.TotalCount);
    }

    /// <summary>Marks every unread message from <paramref name="otherUserId"/> to <paramref name="userId"/> as read.</summary>
    public async Task<int> MarkConversationReadAsync(
        Guid userId, Guid otherUserId, CancellationToken cancellationToken = default)
    {
        var conversationId = await _conversations
            .FindDirectIdAsync(userId, otherUserId, cancellationToken).ConfigureAwait(false);
        return conversationId is { } id
            ? await _conversations.MarkReadAsync(userId, id, cancellationToken).ConfigureAwait(false) ?? 0
            : 0;
    }

    public Task<(ReportMessageOutcome Outcome, ReportEntity? Report)> ReportMessageAsync(
        Guid reporterId, Guid messageId, string reason, CancellationToken cancellationToken = default) =>
        _conversations.ReportMessageAsync(reporterId, messageId, reason, cancellationToken);
}
