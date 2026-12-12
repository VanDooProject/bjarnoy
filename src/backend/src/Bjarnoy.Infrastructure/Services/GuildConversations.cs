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
    public static ConversationEntity AddChannel(WorldDbContext db, GuildEntity guild, Guid founderUserId, DateTimeOffset now)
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

    /// <summary>
    /// Stages a member row; the member sees only the messages sent from now on. The cut is a UUIDv7 made now, not the channel's
    /// last message id: that can lag behind when sends commit out of order, which would let the joiner see older messages.
    /// A guild that has no channel yet gets one here.
    /// </summary>
    public static async Task<ConversationMemberEntity> AddMemberAsync(
        WorldDbContext db, Guid guildId, Guid userId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var channel = await db.Conversations
            .FirstOrDefaultAsync(c => c.GuildId == guildId, cancellationToken).ConfigureAwait(false);

        var member = new ConversationMemberEntity
        {
            UserId = userId,
            JoinedAt = now,
            HistoryStartMessageId = Guid.CreateVersion7(),
        };

        if (channel is null)
        {
            channel = new ConversationEntity
            {
                Kind = ConversationKind.Guild,
                GuildId = guildId,
                CreatedByUserId = userId,
                CreatedAt = now,
                Members = [member],
            };
            member.HistoryStartMessageId = null;
            db.Conversations.Add(channel);
        }
        else
        {
            member.ConversationId = channel.Id;
            db.ConversationMembers.Add(member);
        }

        return member;
    }

    /// <summary>Stages the removal of a member row (leave, kick or disband): a former member has no access at all.</summary>
    public static async Task RemoveMemberAsync(
        WorldDbContext db, Guid guildId, Guid userId, CancellationToken cancellationToken)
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
