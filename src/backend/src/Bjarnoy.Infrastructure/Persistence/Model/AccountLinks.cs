using Bjarnoy.Infrastructure.Entities;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Persistence.Model;

/// <summary> Foreign keys from world tables to <c>users</c>.</summary>
internal static class AccountLinks
{
    public static void Configure(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);

        modelBuilder.Entity<SettlementEntity>(settlement =>
        {
            // Real, relational ownership — required, and separate from the legacy OwnerId/OwnerName
            // strings above, which stay as the anonymous/unclaimed path.
            // Anonymous/unclaimed settlements are owned by the reserved
            // SystemUserIds.Abandoned user rather than left ownerless — see
            // SettlementService.FoundAsync and the AddUsers migration's
            // backfill. Restrict rather than cascade: a user account going
            // away should not take their settlements with it.
            settlement.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(s => s.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<GuildMembershipEntity>(membership =>
        {
            // Restrict, not cascade: a user account going away should not
            // silently empty a guild's roster (same reasoning as
            // SettlementEntity.Owner).
            membership.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(m => m.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ConversationMemberEntity>(member =>
        {
            member.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(m => m.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<MessageEntity>(message =>
        {
            message.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(m => m.SenderUserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<WeeklyStatEntity>(stat =>
        {
            // Same reasoning as SettlementEntity.Owner: a locked/banned user's
            // history should not vanish with them.
            stat.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(s => s.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<PlayerRenownEntity>(renown =>
        {
            // Restrict, like the other player-owned world rows.
            renown.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(r => r.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });
    }
}
