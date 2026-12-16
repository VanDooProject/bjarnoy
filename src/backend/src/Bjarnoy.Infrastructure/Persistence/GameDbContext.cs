using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence.Model;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>
/// The game database. One model, on PostgreSQL.
/// </summary>
/// <remarks>
/// Migrations live in <c>Bjarnoy.Migrations.PostgreSql</c>, selected in
/// <see cref="DatabaseServiceCollectionExtensions"/>.
/// </remarks>
public class GameDbContext(DbContextOptions<GameDbContext> options)
    : BjarnoyDbContext(options), Microsoft.AspNetCore.DataProtection.EntityFrameworkCore.IDataProtectionKeyContext
{
    public DbSet<WorldEntity> Worlds => Set<WorldEntity>();

    public DbSet<IslandEntity> Islands => Set<IslandEntity>();

    public DbSet<SettlementEntity> Settlements => Set<SettlementEntity>();

    public DbSet<PlacedBuildingEntity> PlacedBuildings => Set<PlacedBuildingEntity>();

    public DbSet<BuildOrderEntity> BuildOrders => Set<BuildOrderEntity>();

    public DbSet<UnitStackEntity> UnitStacks => Set<UnitStackEntity>();

    public DbSet<TrainingOrderEntity> TrainingOrders => Set<TrainingOrderEntity>();


    public DbSet<ArmyEntity> Armies => Set<ArmyEntity>();

    public DbSet<GatheringEntity> Gatherings => Set<GatheringEntity>();

    public DbSet<ArmyUnitStackEntity> ArmyUnitStacks => Set<ArmyUnitStackEntity>();

    public DbSet<BattleReportEntity> BattleReports => Set<BattleReportEntity>();

    public DbSet<BattleReportAttackerLineEntity> BattleReportAttackerLines => Set<BattleReportAttackerLineEntity>();

    public DbSet<BattleReportDefenderLineEntity> BattleReportDefenderLines => Set<BattleReportDefenderLineEntity>();

    public DbSet<FieldBattleClaimEntity> FieldBattleClaims => Set<FieldBattleClaimEntity>();

    public DbSet<FieldBattleReportEntity> FieldBattleReports => Set<FieldBattleReportEntity>();

    public DbSet<FieldBattleReportLineEntity> FieldBattleReportLines => Set<FieldBattleReportLineEntity>();

    public DbSet<CampStateEntity> CampStates => Set<CampStateEntity>();

    public DbSet<CampReportEntity> CampReports => Set<CampReportEntity>();

    public DbSet<CampReportUnitLineEntity> CampReportUnitLines => Set<CampReportUnitLineEntity>();

    public DbSet<CampReportBeastLineEntity> CampReportBeastLines => Set<CampReportBeastLineEntity>();

    public DbSet<ArmyReportEntity> ArmyReports => Set<ArmyReportEntity>();

    public DbSet<ArmyReportUnitLineEntity> ArmyReportUnitLines => Set<ArmyReportUnitLineEntity>();

    public DbSet<UserEntity> Users => Set<UserEntity>();

    public DbSet<RefreshTokenEntity> RefreshTokens => Set<RefreshTokenEntity>();

    public DbSet<UserExternalLoginEntity> UserExternalLogins => Set<UserExternalLoginEntity>();

    public DbSet<ExternalLoginStateEntity> ExternalLoginStates => Set<ExternalLoginStateEntity>();

    public DbSet<ExternalLoginCodeEntity> ExternalLoginCodes => Set<ExternalLoginCodeEntity>();

    public DbSet<UserRecoveryCodeEntity> UserRecoveryCodes => Set<UserRecoveryCodeEntity>();

    public DbSet<TwoFactorChallengeEntity> TwoFactorChallenges => Set<TwoFactorChallengeEntity>();

    public DbSet<TwoFactorFailureEntity> TwoFactorFailures => Set<TwoFactorFailureEntity>();

    /// <summary>ASP.NET Data Protection's key ring (encrypts the TOTP secrets).</summary>
    public DbSet<Microsoft.AspNetCore.DataProtection.EntityFrameworkCore.DataProtectionKey> DataProtectionKeys =>
        Set<Microsoft.AspNetCore.DataProtection.EntityFrameworkCore.DataProtectionKey>();

    public DbSet<ApiKeyEntity> ApiKeys => Set<ApiKeyEntity>();

    public DbSet<ApiKeyRequestEntity> ApiKeyRequests => Set<ApiKeyRequestEntity>();
    public DbSet<ApiKeyAccountEntity> ApiKeyAccounts => Set<ApiKeyAccountEntity>();

    public DbSet<ApiKeyAnonymousAccountEntity> ApiKeyAnonymousAccounts => Set<ApiKeyAnonymousAccountEntity>();

    public DbSet<GuildEntity> Guilds => Set<GuildEntity>();

    public DbSet<GuildMembershipEntity> GuildMemberships => Set<GuildMembershipEntity>();

    public DbSet<GuildBoardTopicEntity> GuildBoardTopics => Set<GuildBoardTopicEntity>();

    public DbSet<GuildBoardPostEntity> GuildBoardPosts => Set<GuildBoardPostEntity>();

    public DbSet<GuildPeaceTreatyEntity> GuildPeaceTreaties => Set<GuildPeaceTreatyEntity>();

    public DbSet<TradeOfferEntity> TradeOffers => Set<TradeOfferEntity>();

    public DbSet<ShipmentEntity> Shipments => Set<ShipmentEntity>();

    public DbSet<TradeReportEntity> TradeReports => Set<TradeReportEntity>();

    public DbSet<MessageEntity> Messages => Set<MessageEntity>();

    public DbSet<ConversationEntity> Conversations => Set<ConversationEntity>();

    public DbSet<ConversationMemberEntity> ConversationMembers => Set<ConversationMemberEntity>();

    public DbSet<MessageAttachmentEntity> MessageAttachments => Set<MessageAttachmentEntity>();

    public DbSet<ReportEntity> Reports => Set<ReportEntity>();

    public DbSet<LeaderboardSnapshotEntity> LeaderboardSnapshots => Set<LeaderboardSnapshotEntity>();

    public DbSet<LeaderboardEntryEntity> LeaderboardEntries => Set<LeaderboardEntryEntity>();

    public DbSet<LeaderboardWatermarkEntity> LeaderboardWatermarks => Set<LeaderboardWatermarkEntity>();

    public DbSet<WeeklyStatEntity> WeeklyStats => Set<WeeklyStatEntity>();

    public DbSet<UserActivityEntity> UserActivities => Set<UserActivityEntity>();

    public DbSet<UserActivitySessionEntity> UserActivitySessions => Set<UserActivitySessionEntity>();

    public DbSet<PlayerExploredChunkEntity> PlayerExploredChunks => Set<PlayerExploredChunkEntity>();

    public DbSet<RealmClaimCoverageEntity> RealmClaimCoverage => Set<RealmClaimCoverageEntity>();

    public DbSet<WorldClaimStateEntity> WorldClaimStates => Set<WorldClaimStateEntity>();

    public DbSet<PlayerRenownEntity> PlayerRenown => Set<PlayerRenownEntity>();

    public DbSet<RoleEntity> Roles => Set<RoleEntity>();

    public DbSet<GroupEntity> Groups => Set<GroupEntity>();

    public DbSet<GroupMemberEntity> GroupMembers => Set<GroupMemberEntity>();

    public DbSet<RoleAssignmentEntity> RoleAssignments => Set<RoleAssignmentEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);
        WorldModel.Configure(modelBuilder);
        AccountModel.Configure(modelBuilder);
        AccountLinks.Configure(modelBuilder);
    }
}
