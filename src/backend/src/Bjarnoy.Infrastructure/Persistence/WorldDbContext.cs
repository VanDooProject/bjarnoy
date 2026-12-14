using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence.Model;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>
/// The world tables: everything a world owns, and nothing about accounts. World rows carry user ids only;
/// the foreign keys to <c>users</c> are mapped by <see cref="GameDbContext"/> (<see cref="AccountLinks"/>).
/// </summary>
/// <remarks>
/// No migrations of its own: for now it reads and writes the same <c>gamedb</c> tables, whose schema
/// <see cref="GameDbContext"/>'s migrations create. <see cref="Worlds"/> is mapped here and in
/// <see cref="GameDbContext"/>.
/// </remarks>
public class WorldDbContext(DbContextOptions<WorldDbContext> options) : BjarnoyDbContext(options)
{
    public DbSet<WorldEntity> Worlds => Set<WorldEntity>();

    public DbSet<IslandEntity> Islands => Set<IslandEntity>();

    public DbSet<SettlementEntity> Settlements => Set<SettlementEntity>();

    public DbSet<PlacedBuildingEntity> PlacedBuildings => Set<PlacedBuildingEntity>();

    public DbSet<BuildOrderEntity> BuildOrders => Set<BuildOrderEntity>();

    public DbSet<UnitStackEntity> UnitStacks => Set<UnitStackEntity>();

    public DbSet<TrainingOrderEntity> TrainingOrders => Set<TrainingOrderEntity>();

    public DbSet<RuneInstanceEntity> Runes => Set<RuneInstanceEntity>();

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

    public DbSet<LeaderboardSnapshotEntity> LeaderboardSnapshots => Set<LeaderboardSnapshotEntity>();

    public DbSet<LeaderboardEntryEntity> LeaderboardEntries => Set<LeaderboardEntryEntity>();

    public DbSet<LeaderboardWatermarkEntity> LeaderboardWatermarks => Set<LeaderboardWatermarkEntity>();

    public DbSet<WeeklyStatEntity> WeeklyStats => Set<WeeklyStatEntity>();

    public DbSet<PlayerExploredChunkEntity> PlayerExploredChunks => Set<PlayerExploredChunkEntity>();

    public DbSet<RealmClaimCoverageEntity> RealmClaimCoverage => Set<RealmClaimCoverageEntity>();

    public DbSet<WorldClaimStateEntity> WorldClaimStates => Set<WorldClaimStateEntity>();

    public DbSet<PlayerRenownEntity> PlayerRenown => Set<PlayerRenownEntity>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);
        WorldModel.Configure(modelBuilder);
    }
}
