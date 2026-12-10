using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// Keeps a guild's channel (its <see cref="ConversationKind.Guild"/> conversation) in step with the guild: created with it,
/// a member row per guild member. Everything here only stages changes on the context — <see cref="GuildService"/> saves
/// them together with the guild change, so one transaction covers both.
/// </summary>
internal static class GuildConversations
{
    /// <summary>Stages the channel of a new guild with its founder as the only member.</summary>
    public static ConversationEntity AddChannel(GameDbContext db, GuildEntity guild, Guid founderUserId, DateTimeOffset now)
    {
        var channel = new ConversationEntity
        {
            Kind = ConversationKind.Guild,
            GuildId = guild.Id,
            CreatedByUserId = founderUserId,
            CreatedAt = now,
            Members = [new ConversationMemberEntity { UserId = founderUserId, JoinedAt = now }],
        };

        db.Conversations.Add(channel);
        return channel;
    }

    /// <summary>Stages a member row; the member sees only the messages sent from now on.</summary>
    public static async Task<ConversationMemberEntity> AddMemberAsync(
        GameDbContext db, Guid guildId, Guid userId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var channel = await db.Conversations
            .FirstAsync(c => c.GuildId == guildId, cancellationToken).ConfigureAwait(false);

        var member = new ConversationMemberEntity
        {
            ConversationId = channel.Id,
            UserId = userId,
            JoinedAt = now,
            HistoryStartMessageId = channel.LastMessageId,
        };

        db.ConversationMembers.Add(member);
        return member;
    }

    /// <summary>Stages the removal of a member row (leave, kick or disband): a former member has no access at all.</summary>
    public static async Task RemoveMemberAsync(
        GameDbContext db, Guid guildId, Guid userId, CancellationToken cancellationToken)
    {
        var member = await db.ConversationMembers
            .FirstOrDefaultAsync(m => m.UserId == userId && m.Conversation!.GuildId == guildId, cancellationToken)
            .ConfigureAwait(false);
        if (member is not null)
        {
            db.ConversationMembers.Remove(member);
        }
    }
}
