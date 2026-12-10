using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Infrastructure.Entities;

/// <summary>What a <see cref="ConversationEntity"/> is: a two-player chat, a named player group or a guild's channel.</summary>
public enum ConversationKind
{
    /// <summary>Exactly two members; one per pair of players.</summary>
    Direct = 0,

    /// <summary>A named group of up to 20 players. Members can only leave.</summary>
    Group = 1,

    /// <summary>A guild's one channel. Its members are the guild's members; see <see cref="ConversationMemberEntity.HistoryStartMessageId"/>.</summary>
    Guild = 2,
}

/// <summary>
/// A chat: a direct chat between two players, a player group, or a guild's channel. Every
/// <see cref="MessageEntity"/> belongs to one. Who may read and write it is decided by
/// <see cref="Members"/>, never by the conversation itself.
/// </summary>
public class ConversationEntity
{
    /// <summary>UUIDv7, so primary keys are time-ordered and index well.</summary>
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public ConversationKind Kind { get; set; }

    /// <summary>The group's name (trimmed, 1..40); null for direct chats and guild channels.</summary>
    public string? Name { get; set; }

    /// <summary>The guild a guild channel belongs to (unique); null for the other kinds.</summary>
    public Guid? GuildId { get; set; }

    /// <summary>
    /// For a direct chat: the two user ids as lowercase hex without dashes, smaller first, joined by <c>:</c> — the
    /// database's guarantee of one chat per pair. Null for the other kinds.
    /// </summary>
    public string? DirectKey { get; set; }

    public Guid CreatedByUserId { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>The newest message, for ordering the conversation list; null until the first message.</summary>
    public Guid? LastMessageId { get; set; }

    public List<ConversationMemberEntity> Members { get; set; } = [];

    public List<MessageEntity> Messages { get; set; } = [];

    /// <summary>The <see cref="DirectKey"/> of the pair <paramref name="a"/> and <paramref name="b"/>.</summary>
    public static string DirectKeyOf(Guid a, Guid b)
    {
        var x = a.ToString("N");
        var y = b.ToString("N");
        return string.CompareOrdinal(x, y) <= 0 ? $"{x}:{y}" : $"{y}:{x}";
    }
}

/// <summary>
/// A player's membership of a conversation. Removed outright on leave/kick: a former member has no access at all.
/// Read state is a cursor: a message is unread for the member when its id is after <see cref="LastReadMessageId"/>
/// (UUIDv7, so id order is send order) and somebody else sent it.
/// </summary>
public class ConversationMemberEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid ConversationId { get; set; }

    public ConversationEntity? Conversation { get; set; }

    public Guid UserId { get; set; }

    public UserEntity? User { get; set; }

    public DateTimeOffset JoinedAt { get; set; }

    /// <summary>The newest message this member has read; null = none.</summary>
    public Guid? LastReadMessageId { get; set; }

    /// <summary>When <see cref="LastReadMessageId"/> last moved: what a direct chat's sender sees as the read time.</summary>
    public DateTimeOffset? LastReadAt { get; set; }

    /// <summary>
    /// Guild channels only: the channel's newest message when the member joined. The member sees only messages after it,
    /// i.e. those sent from joining on. Null = the whole history (every other kind, and a member who joined an empty channel).
    /// </summary>
    public Guid? HistoryStartMessageId { get; set; }
}

/// <summary>
/// A chat message. The body may be empty only when the message carries <see cref="Attachments"/>.
/// </summary>
public class MessageEntity
{
    /// <summary>UUIDv7, so primary keys are time-ordered and index well.</summary>
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid ConversationId { get; set; }

    public ConversationEntity? Conversation { get; set; }

    public Guid SenderUserId { get; set; }

    public UserEntity? Sender { get; set; }

    public required string Body { get; set; }

    public DateTimeOffset SentAt { get; set; }

    public List<MessageAttachmentEntity> Attachments { get; set; } = [];
}

/// <summary>
/// A report shared in a message. The report itself is never copied: recipients read it through the conversation, rendered
/// from the sharer's side (<see cref="SharerOwnerId"/> counts as "you").
/// </summary>
public class MessageAttachmentEntity
{
    public Guid Id { get; set; } = Guid.CreateVersion7();

    public Guid MessageId { get; set; }

    public MessageEntity? Message { get; set; }

    public int Order { get; set; }

    public InboxReportKind ReportKind { get; set; }

    public Guid ReportId { get; set; }

    public Guid WorldId { get; set; }

    /// <summary>The sharer's realm in <see cref="WorldId"/> when they shared it (<c>SettlementEntity.OwnerId</c>).</summary>
    public required string SharerOwnerId { get; set; }
}
