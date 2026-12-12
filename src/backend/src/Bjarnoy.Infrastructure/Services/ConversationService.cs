using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Players;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

public enum SendOutcome
{
    Success,

    /// <summary>No such conversation, or the caller is not a current member (indistinguishable on purpose).</summary>
    NotFound,

    /// <summary>No body and no attachments.</summary>
    EmptyMessage,

    TooManyAttachments,
}

public enum DirectOutcome
{
    Success,
    Created,
    SelfChat,
    UserNotFound,
}

public enum GroupOutcome
{
    Created,

    /// <summary>The creator is already in a group with exactly this member set; that group is returned.</summary>
    Existing,
    InvalidName,
    NoOtherMembers,
    TooManyMembers,
    UserNotFound,

    /// <summary>The creator is in no guild; groups are for guild members and their allies.</summary>
    NotInAGuild,

    /// <summary>Some members are neither in the creator's guild nor in a guild with an active peace treaty with it.</summary>
    MembersNotAllowed,
}

public enum LeaveOutcome
{
    Success,
    NotFound,

    /// <summary>Direct chats and guild channels cannot be left (the guild decides who is in its channel).</summary>
    NotLeavable,
}

public enum ReportMessageOutcome
{
    Success,

    /// <summary>This reporter already has a Pending report against the same message — the existing report is returned instead.</summary>
    AlreadyReported,

    /// <summary>No such message, or the caller may not see it.</summary>
    MessageNotVisible,
}

public sealed record UserBrief(Guid Id, string UserName, string? DisplayName)
{
    public static UserBrief Of(PlayerInfo player) => new(player.UserId, player.UserName, player.DisplayName);
}

/// <summary>A player the caller may start a group with, and the tag of the guild that makes them eligible.</summary>
public sealed record GroupCandidate(UserBrief User, string GuildTag);

public sealed record GuildBrief(Guid Id, string Name, string Tag);

/// <summary>A report to attach to a message, already checked: the sender is a party to it.</summary>
public sealed record NewAttachment(Guid WorldId, InboxReportKind Kind, Guid ReportId, string SharerOwnerId);

/// <param name="LastMessage">With <see cref="MessageEntity.Attachments"/> loaded; null when the viewer sees none.</param>
/// <param name="LastMessageSender">Who sent <paramref name="LastMessage"/>, from the player directory; null when there is no last message or the sender is not an account.</param>
/// <param name="LastMessageReadAt">A direct chat only: when the other member read the viewer's last message, when the viewer may see that.</param>
public sealed record ConversationView(
    ConversationEntity Conversation,
    GuildBrief? Guild,
    UserBrief? OtherUser,
    IReadOnlyList<UserBrief> MembersPreview,
    int MemberCount,
    IReadOnlyList<UserBrief>? Members,
    MessageEntity? LastMessage,
    UserBrief? LastMessageSender,
    DateTimeOffset? LastMessageReadAt,
    bool LastMessageReadReceiptVisible,
    int UnreadCount);

/// <param name="Sender">The message's sender, from the player directory; null when the sender is not an account.</param>
/// <param name="ReadAt">A direct chat only: set on the viewer's own messages when the other member read them and the viewer may see that.</param>
public sealed record MessageView(MessageEntity Message, UserBrief? Sender, DateTimeOffset? ReadAt, bool ReadReceiptVisible);

public sealed record ConversationMessagesPage(IReadOnlyList<MessageView> Messages, int TotalCount);

public sealed record SendResult(SendOutcome Outcome, MessageEntity? Message = null, UserBrief? Sender = null);

public sealed record GroupResult(
    GroupOutcome Outcome, ConversationEntity? Conversation = null, IReadOnlyList<Guid>? NotAllowedUserIds = null);

/// <summary>
/// Direct, group and guild conversations: who may read and write them (current members only), the read cursor, the
/// message list and reporting a message. Guild channel membership is kept by <see cref="GuildConversations"/>, from the
/// same transaction as the guild change.
/// </summary>
public sealed class ConversationService(WorldDbContext dbContext, TimeProvider timeProvider, ReportService reportService, IPlayerDirectory players)
{
    public const int MaxGroupMembers = 20;

    public const int MaxGroupNameLength = 40;

    public const int MaxAttachments = 10;

    private readonly WorldDbContext _db = dbContext;
    private readonly TimeProvider _time = timeProvider;
    private readonly ReportService _reports = reportService;
    private readonly IPlayerDirectory _players = players;

    // ── Creating ──────────────────────────────────────────────────────────────

    /// <summary>The direct chat of <paramref name="userId"/> and <paramref name="otherUserId"/>; created when there is none.</summary>
    public async Task<(DirectOutcome Outcome, ConversationEntity? Conversation)> GetOrCreateDirectAsync(
        Guid userId, Guid otherUserId, CancellationToken cancellationToken = default)
    {
        if (userId == otherUserId)
        {
            return (DirectOutcome.SelfChat, null);
        }

        var key = ConversationEntity.DirectKeyOf(userId, otherUserId);
        var existing = await _db.Conversations
            .FirstOrDefaultAsync(c => c.DirectKey == key, cancellationToken).ConfigureAwait(false);
        if (existing is not null)
        {
            return (DirectOutcome.Success, existing);
        }

        if (!await _players.AllExistAsync([otherUserId], cancellationToken).ConfigureAwait(false))
        {
            return (DirectOutcome.UserNotFound, null);
        }

        var now = _time.GetUtcNow();
        var conversation = new ConversationEntity
        {
            Kind = ConversationKind.Direct,
            DirectKey = key,
            CreatedByUserId = userId,
            CreatedAt = now,
            Members =
            [
                new ConversationMemberEntity { UserId = userId, JoinedAt = now },
                new ConversationMemberEntity { UserId = otherUserId, JoinedAt = now },
            ],
        };

        _db.Conversations.Add(conversation);
        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException ex) when (!ConcurrentWriteExecutor.IsRetryable(ex))
        {
            // Both sides opened the chat at once; the unique key decided, so return the winner's. This re-reads on the same
            // connection, so it must never run inside an explicit transaction: PostgreSQL aborts the transaction on the
            // unique violation and the re-read would fail.
            _db.ChangeTracker.Clear();
            var winner = await _db.Conversations
                .FirstOrDefaultAsync(c => c.DirectKey == key, cancellationToken).ConfigureAwait(false);
            if (winner is null)
            {
                throw;
            }

            return (DirectOutcome.Success, winner);
        }

        return (DirectOutcome.Created, conversation);
    }

    /// <summary>The id of the direct chat of the two players, or null when they have none.</summary>
    public async Task<Guid?> FindDirectIdAsync(Guid userId, Guid otherUserId, CancellationToken cancellationToken = default)
    {
        var key = ConversationEntity.DirectKeyOf(userId, otherUserId);
        var id = await _db.Conversations.AsNoTracking()
            .Where(c => c.DirectKey == key && c.Members.Any(m => m.UserId == userId))
            .Select(c => (Guid?)c.Id)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        return id;
    }

    /// <summary>
    /// A group of the creator and <paramref name="memberUserIds"/> (duplicates and the creator are ignored). When the creator
    /// is already in a group with exactly this member set, that group is returned instead, name unchanged. A new group is for
    /// guild members only: the creator must be in a guild, and every other member in that guild or in one with an active
    /// peace treaty with it. That is checked here, at creation, and never again.
    /// </summary>
    public async Task<GroupResult> CreateGroupAsync(
        Guid creatorId, string? name, IReadOnlyCollection<Guid> memberUserIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(memberUserIds);

        var trimmed = name?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > MaxGroupNameLength)
        {
            return new GroupResult(GroupOutcome.InvalidName);
        }

        var others = memberUserIds.Where(id => id != creatorId).Distinct().ToList();
        if (others.Count == 0)
        {
            return new GroupResult(GroupOutcome.NoOtherMembers);
        }

        if (others.Count + 1 > MaxGroupMembers)
        {
            return new GroupResult(GroupOutcome.TooManyMembers);
        }

        if (!await _players.AllExistAsync(others, cancellationToken).ConfigureAwait(false))
        {
            return new GroupResult(GroupOutcome.UserNotFound);
        }

        var wanted = new HashSet<Guid>(others) { creatorId };

        var allowed = await AllowedGroupMembersAsync(creatorId, cancellationToken).ConfigureAwait(false);
        if (allowed is null)
        {
            return new GroupResult(GroupOutcome.NotInAGuild);
        }

        var notAllowed = others.Where(id => !allowed.Contains(id)).ToList();
        if (notAllowed.Count > 0)
        {
            return new GroupResult(GroupOutcome.MembersNotAllowed, NotAllowedUserIds: notAllowed);
        }

        // Two creators racing on the same member set can both get past this and make two groups; that is accepted.

        var mine = await _db.ConversationMembers
            .Where(m => m.UserId == creatorId && m.Conversation!.Kind == ConversationKind.Group)
            .Select(m => m.ConversationId)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        if (mine.Count > 0)
        {
            var sets = (await _db.ConversationMembers
                    .Where(m => mine.Contains(m.ConversationId))
                    .Select(m => new { m.ConversationId, m.UserId })
                    .ToListAsync(cancellationToken).ConfigureAwait(false))
                .GroupBy(m => m.ConversationId);
            foreach (var set in sets)
            {
                if (set.Count() == wanted.Count && set.All(m => wanted.Contains(m.UserId)))
                {
                    var existing = await _db.Conversations
                        .FirstAsync(c => c.Id == set.Key, cancellationToken).ConfigureAwait(false);
                    return new GroupResult(GroupOutcome.Existing, existing);
                }
            }
        }

        var now = _time.GetUtcNow();
        var conversation = new ConversationEntity
        {
            Kind = ConversationKind.Group,
            Name = trimmed,
            CreatedByUserId = creatorId,
            CreatedAt = now,
            Members = [.. wanted.Select(id => new ConversationMemberEntity { UserId = id, JoinedAt = now })],
        };

        _db.Conversations.Add(conversation);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return new GroupResult(GroupOutcome.Created, conversation);
    }

    /// <summary>Removes the caller from a group. A group with nobody left stays as data and is visible to no one.</summary>
    public async Task<LeaveOutcome> LeaveAsync(Guid userId, Guid conversationId, CancellationToken cancellationToken = default)
    {
        var member = await FindMemberAsync(userId, conversationId, cancellationToken).ConfigureAwait(false);
        if (member is null)
        {
            return LeaveOutcome.NotFound;
        }

        if (member.Conversation!.Kind != ConversationKind.Group)
        {
            return LeaveOutcome.NotLeavable;
        }

        _db.ConversationMembers.Remove(member);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return LeaveOutcome.Success;
    }

    /// <summary>
    /// The players <paramref name="creatorId"/> may start a group with: the members of their guild and of every guild with an
    /// active peace treaty with it, the creator not included. Null when they are in no guild. The one rule behind both
    /// <see cref="CreateGroupAsync"/> and <see cref="GroupCandidatesAsync"/>.
    /// </summary>
    private async Task<HashSet<Guid>?> AllowedGroupMembersAsync(Guid creatorId, CancellationToken cancellationToken)
    {
        var candidates = await GroupCandidatesAsync(creatorId, cancellationToken).ConfigureAwait(false);
        return candidates?.Select(c => c.User.Id).ToHashSet();
    }

    /// <summary>
    /// The players the caller may start a group with, with their guild's tag, by name. Null when the caller is in no guild.
    /// </summary>
    public async Task<IReadOnlyList<GroupCandidate>?> GroupCandidatesAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var guildId = await _db.GuildMemberships.AsNoTracking()
            .Where(m => m.UserId == userId)
            .Select(m => (Guid?)m.GuildId)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (guildId is not { } mine)
        {
            return null;
        }

        var allowedGuilds = (await _db.GuildPeaceTreaties.AsNoTracking()
                .Where(t => t.Status == PeaceTreatyStatus.Active && (t.ProposerGuildId == mine || t.TargetGuildId == mine))
                .Select(t => t.ProposerGuildId == mine ? t.TargetGuildId : t.ProposerGuildId)
                .ToListAsync(cancellationToken).ConfigureAwait(false))
            .ToHashSet();
        allowedGuilds.Add(mine);

        var rows = await _db.GuildMemberships.AsNoTracking()
            .Where(m => allowedGuilds.Contains(m.GuildId) && m.UserId != userId)
            .Select(m => new { m.UserId, m.Guild!.Tag })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        // Accounts live elsewhere than the world's rows: the names come from the player directory, in one batch.
        var players = await _players.GetAsync([.. rows.Select(r => r.UserId).Distinct()], cancellationToken).ConfigureAwait(false);
        return
        [
            .. rows
                .Where(r => players.ContainsKey(r.UserId))
                .Select(r => new GroupCandidate(new UserBrief(r.UserId, players[r.UserId].UserName, players[r.UserId].DisplayName), r.Tag))
                .OrderBy(c => c.User.DisplayName ?? c.User.UserName, StringComparer.CurrentCultureIgnoreCase),
        ];
    }

    // ── Reading ───────────────────────────────────────────────────────────────

    /// <summary>The caller's conversations, newest activity first. <paramref name="kind"/> and <paramref name="onlyWithMessages"/> narrow the list.</summary>
    public async Task<IReadOnlyList<ConversationView>> ListAsync(
        Guid userId, int page, int pageSize, ConversationKind? kind = null, bool onlyWithMessages = false,
        CancellationToken cancellationToken = default)
    {
        // Newest activity first: the last message, or for a chat nobody has written in the conversation's own (UUIDv7) id.
        var ordered = await _db.ConversationMembers
            .AsNoTracking()
            .Include(m => m.Conversation)
            .Where(m => m.UserId == userId
                && (kind == null || m.Conversation!.Kind == kind)
                && (!onlyWithMessages || m.Conversation!.LastMessageId != null)
                // A direct chat nobody has written in yet is its creator's alone: the other player sees it with the first message.
                && !(m.Conversation!.Kind == ConversationKind.Direct && m.Conversation.LastMessageId == null && m.Conversation.CreatedByUserId != userId))
            .OrderByDescending(m => m.Conversation!.LastMessageId ?? m.Conversation.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return await BuildViewsAsync(userId, ordered, includeAllMembers: false, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>One conversation with its full member list; null when the caller is not a member.</summary>
    public async Task<ConversationView?> GetAsync(Guid userId, Guid conversationId, CancellationToken cancellationToken = default)
    {
        var member = await _db.ConversationMembers
            .AsNoTracking()
            .Include(m => m.Conversation)
            .FirstOrDefaultAsync(m => m.UserId == userId && m.ConversationId == conversationId, cancellationToken)
            .ConfigureAwait(false);
        if (member is null)
        {
            return null;
        }

        return (await BuildViewsAsync(userId, [member], includeAllMembers: true, cancellationToken).ConfigureAwait(false))[0];
    }

    /// <summary>Total unread messages over every conversation the caller is in.</summary>
    public async Task<int> UnreadCountAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var perConversation = await UnreadCountsAsync(userId, null, cancellationToken).ConfigureAwait(false);
        return perConversation.Values.Sum();
    }

    /// <summary>The messages of a conversation, newest first; null when the caller is not a member.</summary>
    public async Task<ConversationMessagesPage?> GetMessagesAsync(
        Guid userId, Guid conversationId, int page, int pageSize, CancellationToken cancellationToken = default)
    {
        var member = await FindMemberAsync(userId, conversationId, cancellationToken, track: false).ConfigureAwait(false);
        if (member is null)
        {
            return null;
        }

        var query = VisibleMessages(member);
        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var messages = await query
            .Include(m => m.Attachments)
            .OrderByDescending(m => m.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        foreach (var message in messages)
        {
            message.Attachments.Sort((a, b) => a.Order.CompareTo(b.Order));
        }

        var senders = await _players.GetAsync([.. messages.Select(m => m.SenderUserId).Distinct()], cancellationToken).ConfigureAwait(false);
        var receipt = await DirectReceiptAsync(member, cancellationToken).ConfigureAwait(false);
        var views = messages
            .Select(m => ViewOf(m, BriefOf(senders, m.SenderUserId), userId, receipt))
            .ToList();
        return new ConversationMessagesPage(views, total);
    }

    /// <summary>One attachment of a visible message, with its message; null when the caller may not see it.</summary>
    public async Task<MessageAttachmentEntity?> GetAttachmentAsync(
        Guid userId, Guid conversationId, Guid attachmentId, CancellationToken cancellationToken = default)
    {
        var member = await FindMemberAsync(userId, conversationId, cancellationToken, track: false).ConfigureAwait(false);
        if (member is null)
        {
            return null;
        }

        var visible = VisibleMessages(member).Select(m => m.Id);
        return await _db.MessageAttachments
            .AsNoTracking()
            .Include(a => a.Message)
            .FirstOrDefaultAsync(a => a.Id == attachmentId && visible.Contains(a.MessageId), cancellationToken)
            .ConfigureAwait(false);
    }

    // ── Writing ───────────────────────────────────────────────────────────────

    public async Task<SendResult> SendAsync(
        Guid userId, Guid conversationId, string? body, IReadOnlyList<NewAttachment> attachments,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(attachments);

        var member = await FindMemberAsync(userId, conversationId, cancellationToken, track: false).ConfigureAwait(false);
        if (member is null)
        {
            return new SendResult(SendOutcome.NotFound);
        }

        if (attachments.Count > MaxAttachments)
        {
            return new SendResult(SendOutcome.TooManyAttachments);
        }

        if (string.IsNullOrWhiteSpace(body) && attachments.Count == 0)
        {
            return new SendResult(SendOutcome.EmptyMessage);
        }

        var message = new MessageEntity
        {
            ConversationId = conversationId,
            SenderUserId = userId,
            Body = body ?? string.Empty,
            SentAt = _time.GetUtcNow(),
            Attachments =
            [
                .. attachments.Select((a, i) => new MessageAttachmentEntity
                {
                    Order = i,
                    ReportKind = a.Kind,
                    ReportId = a.ReportId,
                    WorldId = a.WorldId,
                    SharerOwnerId = a.SharerOwnerId,
                }),
            ],
        };

        _db.Messages.Add(message);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        // Only ever forward: sends that commit out of order must not move the newest message back.
        var newestId = message.Id;
        await _db.Conversations
            .Where(c => c.Id == conversationId && (c.LastMessageId == null || c.LastMessageId.Value.CompareTo(newestId) < 0))
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.LastMessageId, newestId), cancellationToken)
            .ConfigureAwait(false);
        var sender = await _players.FindAsync(userId, cancellationToken).ConfigureAwait(false);

        return new SendResult(SendOutcome.Success, message, sender is null ? null : UserBrief.Of(sender));
    }

    /// <summary>Moves the caller's read cursor to the newest message. Returns how many messages that marked read; null when not a member.</summary>
    public async Task<int?> MarkReadAsync(Guid userId, Guid conversationId, CancellationToken cancellationToken = default)
    {
        var member = await FindMemberAsync(userId, conversationId, cancellationToken, track: false).ConfigureAwait(false);
        if (member is null)
        {
            return null;
        }

        var visible = VisibleMessages(member);
        var newest = await visible.OrderByDescending(m => m.Id).Select(m => (Guid?)m.Id)
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false);
        if (newest is not { } newestId)
        {
            return 0;
        }

        var unread = member.LastReadMessageId is { } cursor
            ? visible.Where(m => m.SenderUserId != userId && m.Id.CompareTo(cursor) > 0)
            : visible.Where(m => m.SenderUserId != userId);
        var marked = await unread.CountAsync(cancellationToken).ConfigureAwait(false);

        // Only ever forward: a slower, older mark-read must not move the cursor back.
        var now = _time.GetUtcNow();
        await _db.ConversationMembers
            .Where(m => m.Id == member.Id && (m.LastReadMessageId == null || m.LastReadMessageId.Value.CompareTo(newestId) < 0))
            .ExecuteUpdateAsync(
                set => set.SetProperty(m => m.LastReadMessageId, newestId).SetProperty(m => m.LastReadAt, (DateTimeOffset?)now),
                cancellationToken)
            .ConfigureAwait(false);

        return marked;
    }

    public async Task<(ReportMessageOutcome Outcome, ReportEntity? Report)> ReportMessageAsync(
        Guid reporterId, Guid messageId, string reason, CancellationToken cancellationToken = default)
    {
        var message = await _db.Messages
            .AsNoTracking()
            .FirstOrDefaultAsync(m => m.Id == messageId, cancellationToken)
            .ConfigureAwait(false);
        if (message is null)
        {
            return (ReportMessageOutcome.MessageNotVisible, null);
        }

        var member = await FindMemberAsync(reporterId, message.ConversationId, cancellationToken, track: false).ConfigureAwait(false);
        var visible = member is not null
            && (member.HistoryStartMessageId is not { } start || message.Id.CompareTo(start) > 0);
        if (!visible)
        {
            return (ReportMessageOutcome.MessageNotVisible, null);
        }

        var sender = await _players.FindAsync(message.SenderUserId, cancellationToken).ConfigureAwait(false);
        var (outcome, report) = await _reports.CreateAsync(
            reporterId,
            message.SenderUserId,
            ReportSourceType.ChatMessage,
            messageId,
            contextSnapshot: $"{sender?.UserName ?? message.SenderUserId.ToString()}: {message.Body}",
            reason,
            note: null,
            cancellationToken).ConfigureAwait(false);

        return (outcome == CreateReportOutcome.AlreadyPending
            ? ReportMessageOutcome.AlreadyReported
            : ReportMessageOutcome.Success, report);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private async Task<ConversationMemberEntity?> FindMemberAsync(
        Guid userId, Guid conversationId, CancellationToken cancellationToken, bool track = true)
    {
        var query = _db.ConversationMembers.Include(m => m.Conversation).AsQueryable();
        if (!track)
        {
            query = query.AsNoTracking();
        }

        return await query
            .FirstOrDefaultAsync(m => m.UserId == userId && m.ConversationId == conversationId, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>The messages <paramref name="member"/> may see: a guild member only those sent after joining.</summary>
    private IQueryable<MessageEntity> VisibleMessages(ConversationMemberEntity member)
    {
        var query = _db.Messages.AsNoTracking().Where(m => m.ConversationId == member.ConversationId);
        return member.HistoryStartMessageId is { } start
            ? query.Where(m => m.Id.CompareTo(start) > 0)
            : query;
    }

    /// <summary>Unread messages per conversation of <paramref name="userId"/> (only those with any), optionally for some conversations only.</summary>
    private async Task<Dictionary<Guid, int>> UnreadCountsAsync(
        Guid userId, IReadOnlyCollection<Guid>? conversationIds, CancellationToken cancellationToken)
    {
        var rows = _db.ConversationMembers.AsNoTracking()
            .Where(m => m.UserId == userId && (conversationIds == null || conversationIds.Contains(m.ConversationId)))
            .Join(
                _db.Messages,
                m => m.ConversationId,
                msg => msg.ConversationId,
                (m, msg) => new { Member = m, Message = msg })
            .Where(x => x.Message.SenderUserId != userId
                && (x.Member.LastReadMessageId == null || x.Message.Id.CompareTo(x.Member.LastReadMessageId.Value) > 0)
                && (x.Member.HistoryStartMessageId == null || x.Message.Id.CompareTo(x.Member.HistoryStartMessageId.Value) > 0))
            .GroupBy(x => x.Member.ConversationId)
            .Select(g => new { ConversationId = g.Key, Count = g.Count() });

        return await rows.ToDictionaryAsync(r => r.ConversationId, r => r.Count, cancellationToken).ConfigureAwait(false);
    }

    private sealed record MemberRow(Guid Id, Guid ConversationId, UserBrief User, Guid? Cursor, DateTimeOffset? ReadAt);

    private sealed record DirectReceipt(bool Visible, Guid? OtherCursor, DateTimeOffset? OtherReadAt);

    /// <summary>For a direct chat: what the viewer may see of the other member's read state. Null for the other kinds.</summary>
    private async Task<DirectReceipt?> DirectReceiptAsync(ConversationMemberEntity viewer, CancellationToken cancellationToken)
    {
        if (viewer.Conversation!.Kind != ConversationKind.Direct)
        {
            return null;
        }

        var other = await _db.ConversationMembers.AsNoTracking()
            .FirstOrDefaultAsync(m => m.ConversationId == viewer.ConversationId && m.UserId != viewer.UserId, cancellationToken)
            .ConfigureAwait(false);
        if (other is null)
        {
            return new DirectReceipt(false, null, null);
        }

        var visible = await IsReadReceiptVisibleAsync(viewer.UserId, other.UserId, cancellationToken).ConfigureAwait(false);
        return new DirectReceipt(visible, other.LastReadMessageId, other.LastReadAt);
    }

    private static UserBrief? BriefOf(IReadOnlyDictionary<Guid, PlayerInfo> players, Guid userId) =>
        players.TryGetValue(userId, out var player) ? UserBrief.Of(player) : null;

    private static MessageView ViewOf(MessageEntity message, UserBrief? sender, Guid viewerId, DirectReceipt? receipt)
    {
        if (receipt is null || message.SenderUserId != viewerId)
        {
            return new MessageView(message, sender, null, false);
        }

        var read = receipt.Visible && receipt.OtherCursor is { } cursor && message.Id.CompareTo(cursor) <= 0;
        return new MessageView(message, sender, read ? receipt.OtherReadAt : null, receipt.Visible);
    }

    /// <summary>
    /// Whether <paramref name="senderId"/> may see when <paramref name="recipientId"/> read a message: only when both are
    /// members of the same guild.
    /// </summary>
    internal async Task<bool> IsReadReceiptVisibleAsync(Guid senderId, Guid recipientId, CancellationToken cancellationToken)
    {
        var guilds = await _db.GuildMemberships
            .AsNoTracking()
            .Where(m => m.UserId == senderId || m.UserId == recipientId)
            .Select(m => new { m.UserId, m.GuildId })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var senderGuild = guilds.FirstOrDefault(m => m.UserId == senderId)?.GuildId;
        var recipientGuild = guilds.FirstOrDefault(m => m.UserId == recipientId)?.GuildId;
        return senderGuild is not null && senderGuild == recipientGuild;
    }

    private async Task<IReadOnlyList<ConversationView>> BuildViewsAsync(
        Guid userId, IReadOnlyList<ConversationMemberEntity> memberships, bool includeAllMembers, CancellationToken cancellationToken)
    {
        if (memberships.Count == 0)
        {
            return [];
        }

        var ids = memberships.Select(m => m.ConversationId).ToList();

        var guildIds = memberships.Select(m => m.Conversation!.GuildId).OfType<Guid>().ToList();
        var guilds = guildIds.Count == 0
            ? new Dictionary<Guid, GuildBrief>()
            : await _db.Guilds.AsNoTracking()
                .Where(g => guildIds.Contains(g.Id))
                .ToDictionaryAsync(g => g.Id, g => new GuildBrief(g.Id, g.Name, g.Tag), cancellationToken).ConfigureAwait(false);

        var memberRecords = await _db.ConversationMembers.AsNoTracking()
            .Where(m => ids.Contains(m.ConversationId))
            .Select(m => new { m.Id, m.ConversationId, m.UserId, m.LastReadMessageId, m.LastReadAt })
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var lastIds = memberships
            .Select(m => m.Conversation!.LastMessageId)
            .OfType<Guid>()
            .ToList();
        var lastMessages = lastIds.Count == 0
            ? new Dictionary<Guid, MessageEntity>()
            : await _db.Messages.AsNoTracking()
                .Include(m => m.Attachments)
                .Where(m => lastIds.Contains(m.Id))
                .ToDictionaryAsync(m => m.Id, cancellationToken).ConfigureAwait(false);

        // One batch for everyone shown: the members and the senders of the last messages (who may have left a group).
        var memberPlayers = await _players.GetAsync(
            [.. memberRecords.Select(m => m.UserId).Concat(lastMessages.Values.Select(m => m.SenderUserId)).Distinct()],
            cancellationToken).ConfigureAwait(false);
        var allMembers = memberRecords
            .Select(m => new MemberRow(m.Id, m.ConversationId, BriefOf(memberPlayers, m.UserId)!, m.LastReadMessageId, m.LastReadAt))
            .GroupBy(m => m.ConversationId)
            .ToDictionary(g => g.Key, g => g.OrderBy(m => m.Id.ToString("N"), StringComparer.Ordinal).ToList());

        var unread = await UnreadCountsAsync(userId, ids, cancellationToken).ConfigureAwait(false);

        // Read receipts of the direct chats whose last message the viewer sent: every guild membership in one query.
        var receiptPartners = memberships
            .Where(m => m.Conversation!.Kind == ConversationKind.Direct
                && m.Conversation.LastMessageId is { } lastId
                && lastMessages.TryGetValue(lastId, out var lastMessage)
                && lastMessage.SenderUserId == userId)
            .SelectMany(m => allMembers.GetValueOrDefault(m.ConversationId) ?? [])
            .Select(m => m.User.Id)
            .Distinct()
            .ToList();
        var guildOf = receiptPartners.Count == 0
            ? new Dictionary<Guid, Guid>()
            : await _db.GuildMemberships.AsNoTracking()
                .Where(g => receiptPartners.Contains(g.UserId))
                .ToDictionaryAsync(g => g.UserId, g => g.GuildId, cancellationToken).ConfigureAwait(false);

        var views = new List<ConversationView>();
        foreach (var membership in memberships)
        {
            var conversation = membership.Conversation!;
            var memberRows = allMembers.GetValueOrDefault(conversation.Id) ?? [];
            var members = memberRows.Select(r => r.User).ToList();
            var others = members.Where(u => u.Id != userId).ToList();

            MessageEntity? last = null;
            if (conversation.LastMessageId is { } lastId
                && lastMessages.TryGetValue(lastId, out var found)
                && (membership.HistoryStartMessageId is not { } start || found.Id.CompareTo(start) > 0))
            {
                last = found;
            }

            var lastSender = last is null ? null : BriefOf(memberPlayers, last.SenderUserId);

            DateTimeOffset? lastReadAt = null;
            var receiptVisible = false;
            if (conversation.Kind == ConversationKind.Direct && last is not null && last.SenderUserId == userId
                && memberRows.FirstOrDefault(r => r.User.Id != userId) is { } other)
            {
                receiptVisible = guildOf.TryGetValue(userId, out var mine)
                    && guildOf.TryGetValue(other.User.Id, out var theirs) && mine == theirs;
                var read = receiptVisible && other.Cursor is { } cursor && last.Id.CompareTo(cursor) <= 0;
                lastReadAt = read ? other.ReadAt : null;
            }

            views.Add(new ConversationView(
                conversation,
                conversation.GuildId is { } gid ? guilds.GetValueOrDefault(gid) : null,
                conversation.Kind == ConversationKind.Direct ? others.FirstOrDefault() : null,
                [.. others.Take(2)],
                members.Count,
                includeAllMembers ? members : null,
                last,
                lastSender,
                lastReadAt,
                receiptVisible,
                unread.GetValueOrDefault(conversation.Id)));
        }

        return views;
    }
}
