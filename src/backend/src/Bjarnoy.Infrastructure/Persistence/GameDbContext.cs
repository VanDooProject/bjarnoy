using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Push;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>
/// The game database. One model, two providers: PostgreSQL for hosted
/// multi-world play and SQLite for a single-container deployment or local dev,
/// as the root README requires.
/// </summary>
/// <remarks>
/// Provider-specific migrations live in <c>Bjarnoy.Migrations.PostgreSql</c> and
/// <c>Bjarnoy.Migrations.Sqlite</c>, selected in
/// <see cref="DatabaseServiceCollectionExtensions"/>. Nothing here may use a
/// provider-only construct, or the other provider's migrations stop building.
/// </remarks>
public class GameDbContext : DbContext, Microsoft.AspNetCore.DataProtection.EntityFrameworkCore.IDataProtectionKeyContext
{
    public GameDbContext(DbContextOptions<GameDbContext> options)
        : base(options)
    {
        // Writes that bypass SaveChanges (ExecuteUpdate) publish through the bus the interceptor was registered with.
        Outbox.Bus = options.Extensions.OfType<Microsoft.EntityFrameworkCore.Infrastructure.CoreOptionsExtension>()
            .SelectMany(e => e.Interceptors ?? [])
            .OfType<PushOutboxInterceptor>()
            .FirstOrDefault()?.Bus;
    }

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

    /// <summary>
    /// Set by <see cref="ConcurrentWriteExecutor"/> while it runs a request as
    /// one unit of work. While set, the first <c>SaveChanges</c> lazily opens
    /// a transaction (see <see cref="SaveChangesAsync(bool, CancellationToken)"/>).
    /// </summary>
    internal bool UnitOfWorkActive { get; set; }

    /// <summary>
    /// The push events this context's writes want to publish; see <see cref="PushOutbox"/>. Published by
    /// <see cref="PushOutboxInterceptor"/> after a successful save, or after the unit of work's commit.
    /// </summary>
    public PushOutbox Outbox { get; } = new();

    /// <summary>The transaction this context began for the unit of work, if any.</summary>
    private IDbContextTransaction? _unitOfWorkTransaction;

    /// <summary>Actions queued by <see cref="OnCommitted"/> for the current attempt.</summary>
    private readonly List<Action> _afterCommit = [];

    /// <summary>
    /// Runs <paramref name="action"/> once the current unit of work has
    /// committed — for side effects that must not be visible before the data
    /// they describe is (a cache invalidation: a concurrent reader between an
    /// early invalidation and the commit would re-cache the stale rows).
    /// </summary>
    /// <remarks>
    /// Inside a unit of work the action is queued and runs after
    /// <see cref="CommitUnitOfWorkAsync"/> succeeds — also when the attempt
    /// never opened a transaction. A rolled-back or retried attempt drops its
    /// queue (the retry registers its own). Outside a unit of work there is no
    /// later commit to wait for, so it runs immediately.
    /// </remarks>
    public void OnCommitted(Action action)
    {
        ArgumentNullException.ThrowIfNull(action);

        if (UnitOfWorkActive)
        {
            _afterCommit.Add(action);
        }
        else
        {
            action();
        }
    }

    /// <summary>Commits the unit of work's transaction, if this context began one, then publishes the push outbox and runs the <see cref="OnCommitted"/> actions.</summary>
    internal async Task CommitUnitOfWorkAsync(CancellationToken cancellationToken)
    {
        var transaction = _unitOfWorkTransaction;
        _unitOfWorkTransaction = null;
        if (transaction is not null)
        {
            await using (transaction.ConfigureAwait(false))
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }

        // First: an after-commit action that throws must not drop the events of changes that are committed.
        Outbox.OnCommitted();

        var actions = _afterCommit.ToArray();
        _afterCommit.Clear();
        foreach (var action in actions)
        {
            action();
        }
    }

    /// <summary>Rolls back (by disposing) the unit of work's transaction, if this context began one, and drops the <see cref="OnCommitted"/> actions.</summary>
    internal async Task RollbackUnitOfWorkAsync()
    {
        _afterCommit.Clear();
        Outbox.OnRolledBack();
        var transaction = _unitOfWorkTransaction;
        _unitOfWorkTransaction = null;
        if (transaction is not null)
        {
            await transaction.DisposeAsync().ConfigureAwait(false);
        }
    }

    /// <inheritdoc />
    /// <remarks>
    /// Two things happen here that every settlement write depends on, see
    /// <see cref="SettlementEntity.Version"/> (issue #341): the settlement's
    /// concurrency token is bumped, and — inside a unit of work — a
    /// transaction is opened on demand so a request that saves several times
    /// commits all-or-nothing. It is lazy on purpose: a read-only request never
    /// saves, so it never holds a transaction (on SQLite that would be a
    /// whole-database write lock).
    /// </remarks>
    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        BumpConcurrencyTokens();
        if (UnitOfWorkActive && _unitOfWorkTransaction is null && Database.CurrentTransaction is null)
        {
            _unitOfWorkTransaction = Database.BeginTransaction();
        }

        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    /// <inheritdoc cref="SaveChanges(bool)"/>
    public override async Task<int> SaveChangesAsync(
        bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        BumpConcurrencyTokens();
        if (UnitOfWorkActive && _unitOfWorkTransaction is null && Database.CurrentTransaction is null)
        {
            _unitOfWorkTransaction = await Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        }

        return await base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// A building a settlement dropped from its list (razed, decayed, cancelled) is gone: with the settlement link now optional, EF would
    /// only clear the link and keep the row, so every row that lost its settlement without
    /// <see cref="PlacedBuildingEntity.ReleaseToNoOne"/> is deleted here.
    /// </summary>
    private void DeleteSeveredBuildings()
    {
        foreach (var entry in ChangeTracker.Entries<PlacedBuildingEntity>().ToList())
        {
            if (entry.State == EntityState.Modified
                && entry.Entity.SettlementId is null
                && !entry.Entity.IsReleasedToNoOne
                && entry.Property(b => b.SettlementId).OriginalValue is not null)
            {
                entry.State = EntityState.Deleted;
            }
        }
    }

    /// <summary>
    /// A building row always carries the island it stands on (<see cref="PlacedBuildingEntity.IslandId"/>): a new one of a settlement that
    /// does not name it yet gets its settlement's island, so a row added through the context directly cannot end up on no island.
    /// </summary>
    private void FillBuildingIslands()
    {
        var added = ChangeTracker.Entries<PlacedBuildingEntity>()
            .Where(e => e.State == EntityState.Added && e.Entity.IslandId == Guid.Empty && e.Entity.SettlementId is not null)
            .Select(e => e.Entity)
            .ToList();
        if (added.Count == 0)
        {
            return;
        }

        var tracked = ChangeTracker.Entries<SettlementEntity>().ToDictionary(e => e.Entity.Id, e => e.Entity.IslandId);
        foreach (var building in added)
        {
            var settlementId = building.SettlementId!.Value;
            building.IslandId = tracked.TryGetValue(settlementId, out var islandId)
                ? islandId
                : Settlements.AsNoTracking().Where(s => s.Id == settlementId).Select(s => s.IslandId).First();
        }
    }

    /// <summary>
    /// The armies whose unit stacks (the child rows) are added, changed or removed: an army changes with its stacks even when its own
    /// row does not, so both its version token and what is published about it (<see cref="Push.PushCapture"/>) follow them.
    /// </summary>
    internal HashSet<Guid> ArmiesWithChangedStacks()
    {
        ChangeTracker.DetectChanges();
        return
        [
            .. ChangeTracker.Entries<ArmyUnitStackEntity>()
                .Where(e => e.State is EntityState.Added or EntityState.Modified or EntityState.Deleted)
                .Select(e => e.Entity.ArmyId),
        ];
    }

    /// <summary>
    /// Gives every settlement that is about to be written a fresh
    /// <see cref="SettlementEntity.Version"/> — including one whose only change
    /// is a child row (building, queue order, garrison stack, training order,
    /// rune), which EF would otherwise not touch at all — and every modified
    /// trade offer a fresh <see cref="TradeOfferEntity.Version"/>.
    /// </summary>
    private void BumpConcurrencyTokens()
    {
        ChangeTracker.DetectChanges();
        FillBuildingIslands();
        DeleteSeveredBuildings();

        var touched = new HashSet<Guid>();
        var touchedArmies = ArmiesWithChangedStacks();
        foreach (var entry in ChangeTracker.Entries())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified or EntityState.Deleted))
            {
                continue;
            }

            switch (entry.Entity)
            {
                case SettlementEntity settlement when entry.State == EntityState.Modified:
                    touched.Add(settlement.Id);
                    break;
                case GatheringEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(GatheringEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case CampStateEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(CampStateEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case TradeOfferEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(TradeOfferEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case PlacedBuildingEntity { SettlementId: { } owner }:
                    touched.Add(owner);
                    break;
                case BuildOrderEntity child:
                    touched.Add(child.SettlementId);
                    break;
                case UnitStackEntity child:
                    touched.Add(child.SettlementId);
                    break;
                case TrainingOrderEntity child:
                    touched.Add(child.SettlementId);
                    break;
                case RuneInstanceEntity { SettlementId: { } owner }:
                    touched.Add(owner);
                    break;
            }
        }

        foreach (var entry in ChangeTracker.Entries<ArmyEntity>())
        {
            // A new army has nothing stale to protect; a deleted one is guarded by the token in its DELETE already.
            if (entry.State == EntityState.Modified
                || (entry.State == EntityState.Unchanged && touchedArmies.Contains(entry.Entity.Id)))
            {
                entry.Property(a => a.Version).CurrentValue = Guid.NewGuid();
            }
        }

        if (touched.Count == 0)
        {
            return;
        }

        foreach (var entry in ChangeTracker.Entries<SettlementEntity>())
        {
            // Added/Deleted settlements carry no stale read to protect; a
            // parent that is not tracked cannot be bumped (nothing loaded it).
            if (entry.State is EntityState.Unchanged or EntityState.Modified
                && touched.Contains(entry.Entity.Id))
            {
                entry.Property(s => s.Version).CurrentValue = Guid.NewGuid();
            }
        }
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);
        base.OnModelCreating(modelBuilder);

        // Every key is a UUIDv7 this application mints, so each is declared
        // ValueGeneratedNever. Two reasons, both load-bearing:
        //
        //  - EF's default for a Guid key is ValueGeneratedOnAdd, and it then
        //    reads "key already set" as "row already exists" when it discovers
        //    an entity through a navigation property. A newly queued build
        //    order would be marked Modified instead of Added, and SaveChanges
        //    would UPDATE a row that was never inserted — which surfaces as
        //    DbUpdateConcurrencyException, not as anything resembling the
        //    actual mistake.
        //  - It guarantees the stored key is our time-ordered v7 rather than a
        //    provider-generated v4, which is what lets "ORDER BY id" mean
        //    "in creation order" (see WorldService.GetWorldsAsync).

        modelBuilder.Entity<WorldEntity>(world =>
        {
            world.ToTable("worlds");
            world.HasKey(w => w.Id);
            world.Property(w => w.Id).ValueGeneratedNever();
            world.Property(w => w.Name).HasMaxLength(100).IsRequired();
            world.HasIndex(w => w.Name).IsUnique();
            world.Property(w => w.Status).HasConversion<int>();
            world.Property(w => w.CreationError).HasMaxLength(500);
            world.Property(w => w.RunState).HasConversion<int>();
            world.Property(w => w.MountainStyle).HasConversion<int>();
            // The C# property initializer only applies to rows created through
            // EF; existing rows picked up by this migration need the same
            // default at the SQL level too.
            world.Property(w => w.SpeedFactor).HasDefaultValue(1.0);
            world.HasMany(w => w.Islands)
                .WithOne(i => i.World!)
                .HasForeignKey(i => i.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<IslandEntity>(island =>
        {
            island.ToTable("islands");
            island.HasKey(i => i.Id);
            island.Property(i => i.Id).ValueGeneratedNever();
            island.Property(i => i.Name).HasMaxLength(100).IsRequired();
            island.HasIndex(i => new { i.WorldId, i.Index }).IsUnique();

            island.Property(i => i.StartPositions)
                .HasConversion(new HexListConverter())
                .Metadata.SetValueComparer(HexListConverter.Comparer);

            island.Property(i => i.FogChunks)
                .HasConversion(new FogChunkListConverter())
                .Metadata.SetValueComparer(FogChunkListConverter.Comparer);

            island.Property(i => i.RiverTiles)
                .HasConversion(new RiverTileListConverter())
                .Metadata.SetValueComparer(RiverTileListConverter.Comparer);

            island.Property(i => i.BogTiles)
                .HasConversion(new BogTileListConverter())
                .Metadata.SetValueComparer(BogTileListConverter.Comparer);

            island.Property(i => i.InlandLakeTiles)
                .HasConversion(new HexListConverter())
                .Metadata.SetValueComparer(HexListConverter.Comparer);

            island.Property(i => i.Giants)
                .HasConversion(new GiantListConverter())
                .Metadata.SetValueComparer(GiantListConverter.Comparer);

            island.Property(i => i.Camps)
                .HasConversion(new CampListConverter())
                .Metadata.SetValueComparer(CampListConverter.Comparer);
            island.Property(i => i.UtgardWalls)
                .HasConversion(new UtgardWallListConverter())
                .Metadata.SetValueComparer(UtgardWallListConverter.Comparer);
            island.Property(i => i.JotunTowers)
                .HasConversion(new JotunTowerListConverter())
                .Metadata.SetValueComparer(JotunTowerListConverter.Comparer);
        });

        modelBuilder.Entity<SettlementEntity>(settlement =>
        {
            settlement.ToTable("settlements");
            settlement.HasKey(s => s.Id);
            settlement.Property(s => s.Id).ValueGeneratedNever();
            settlement.Property(s => s.Name).HasMaxLength(100).IsRequired();
            settlement.Property(s => s.OwnerName).HasMaxLength(100).IsRequired();
            settlement.Property(s => s.OwnerId).HasMaxLength(200).IsRequired();

            // Optimistic concurrency (issue #341): every write loads the whole
            // settlement and writes it back, so without a token the last
            // save silently wins. Bumped in SaveChanges, including for
            // child-row-only changes.
            settlement.Property(s => s.Version).IsConcurrencyToken();

            // One settlement per hex per world: two players cannot found on the
            // same plot, and the database is what makes that a race-proof rule
            // rather than a check-then-act.
            settlement.HasIndex(s => new { s.WorldId, s.CentreQ, s.CentreR }).IsUnique();

            // Was a unique (WorldId, OwnerId) index enforcing "no second
            // village (yet)" from MECHANICS.md — removed by issue #55, which
            // is exactly that "(yet)": a player can now hold more than one
            // settlement per world (gated by Renown, not the database). Plot
            // exclusivity is still enforced above.
            settlement.HasIndex(s => new { s.WorldId, s.OwnerId });

            settlement.HasOne(s => s.World)
                .WithMany(w => w.Settlements)
                .HasForeignKey(s => s.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            settlement.HasOne(s => s.Island)
                .WithMany()
                .HasForeignKey(s => s.IslandId)
                .OnDelete(DeleteBehavior.Cascade);

            // Real, relational ownership (UserEntity.Settlements is the other
            // side) — required, and separate from the legacy OwnerId/OwnerName
            // strings above, which stay as the anonymous/unclaimed path.
            // Anonymous/unclaimed settlements are owned by the reserved
            // SystemUserIds.Abandoned user rather than left ownerless — see
            // SettlementService.FoundAsync and the AddUsers migration's
            // backfill. Restrict rather than cascade: a user account going
            // away should not take their settlements with it.
            settlement.HasOne(s => s.Owner)
                .WithMany(u => u.Settlements)
                .HasForeignKey(s => s.UserId)
                .OnDelete(DeleteBehavior.Restrict);

            settlement.HasIndex(s => s.UserId);

            settlement.HasMany(s => s.Buildings)
                .WithOne(b => b.Settlement!)
                .HasForeignKey(b => b.SettlementId)
                .OnDelete(DeleteBehavior.Cascade);

            settlement.HasMany(s => s.Queue)
                .WithOne(o => o.Settlement!)
                .HasForeignKey(o => o.SettlementId)
                .OnDelete(DeleteBehavior.Cascade);

            settlement.HasMany(s => s.Garrison)
                .WithOne(g => g.Settlement!)
                .HasForeignKey(g => g.SettlementId)
                .OnDelete(DeleteBehavior.Cascade);

            settlement.HasMany(s => s.TrainingQueue)
                .WithOne(o => o.Settlement!)
                .HasForeignKey(o => o.SettlementId)
                .OnDelete(DeleteBehavior.Cascade);

            settlement.HasMany(s => s.Runes)
                .WithOne(r => r.Settlement!)
                .HasForeignKey(r => r.SettlementId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<PlacedBuildingEntity>(building =>
        {
            building.ToTable("placed_buildings");
            building.HasKey(b => b.Id);
            building.Property(b => b.Id).ValueGeneratedNever();
            building.Property(b => b.Type).HasConversion<int>();

            // A hex holds one building. A building that belongs to no one has no settlement (SettlementId null), so the index does not
            // constrain it: the island is what it hangs on.
            building.HasIndex(b => new { b.SettlementId, b.Q, b.R }).IsUnique();

            building.Ignore(b => b.IsReleasedToNoOne);

            building.HasOne(b => b.Island)
                .WithMany()
                .HasForeignKey(b => b.IslandId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<BuildOrderEntity>(order =>
        {
            order.ToTable("build_orders");
            order.HasKey(o => o.Id);
            order.Property(o => o.Id).ValueGeneratedNever();
            order.Property(o => o.Type).HasConversion<int>();

            // Unique on (SettlementId, Q, R, TargetLevel) rather than just
            // (SettlementId, Q, R): with maxOrdersPerHex == 1 in force
            // everywhere today (issue #158 stage 1d), the app never produces
            // a second row per hex anyway, so this still refuses exact
            // duplicates — including the concurrent-double-queue race on one
            // hex, which a plain non-unique index would not catch — while
            // already permitting the level chain the day a stacking tier is
            // switched on, with no second migration needed then.
            order.HasIndex(o => new { o.SettlementId, o.Q, o.R, o.TargetLevel }).IsUnique();
        });

        modelBuilder.Entity<UnitStackEntity>(stack =>
        {
            stack.ToTable("unit_stacks");
            stack.HasKey(s => s.Id);
            stack.Property(s => s.Id).ValueGeneratedNever();
            stack.Property(s => s.UnitType).HasConversion<int>();

            // One stack row per unit type per garrison spot of a settlement.
            stack.HasIndex(s => new { s.SettlementId, s.SpotQ, s.SpotR, s.UnitType }).IsUnique();
        });

        modelBuilder.Entity<TrainingOrderEntity>(order =>
        {
            order.ToTable("training_orders");
            order.HasKey(o => o.Id);
            order.Property(o => o.Id).ValueGeneratedNever();
            order.Property(o => o.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<RuneInstanceEntity>(rune =>
        {
            rune.ToTable("runes");
            rune.HasKey(r => r.Id);
            rune.Property(r => r.Id).ValueGeneratedNever();
            rune.Property(r => r.Type).HasConversion<int>();
            rune.Property(r => r.Rarity).HasConversion<int>();

            rune.HasIndex(r => r.SettlementId);

            // An ownerless rune stays slotted in the building that belongs to no one; it goes with the building.
            rune.HasOne(r => r.Building)
                .WithMany()
                .HasForeignKey(r => r.BuildingId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ArmyEntity>(army =>
        {
            army.ToTable("armies");
            army.HasKey(a => a.Id);
            army.Property(a => a.Id).ValueGeneratedNever();
            army.Property(a => a.Version).IsConcurrencyToken();

            army.Property(a => a.Path)
                .HasConversion(new HexListConverter())
                .Metadata.SetValueComparer(HexListConverter.Comparer);

            army.Property(a => a.ReturnPath)
                .HasConversion(new HexListConverter())
                .Metadata.SetValueComparer(HexListConverter.Comparer);

            army.Property(a => a.CumulativeHours)
                .HasConversion(new DoubleListConverter())
                .Metadata.SetValueComparer(DoubleListConverter.Comparer);

            army.Property(a => a.ReturnCumulativeHours)
                .HasConversion(new DoubleListConverter())
                .Metadata.SetValueComparer(DoubleListConverter.Comparer);

            army.Property(a => a.EdgeHours)
                .HasConversion(new DoubleListConverter())
                .Metadata.SetValueComparer(DoubleListConverter.Comparer);

            army.Property(a => a.ReturnEdgeHours)
                .HasConversion(new DoubleListConverter())
                .Metadata.SetValueComparer(DoubleListConverter.Comparer);

            // Restrict rather than SetNull: the one place that deletes a settlement (a settlement that ended with its Longhouse or camp, ArmyService.RemoveSettlementAsync) first gives
            // every army homed there the nearest garrison spot it can reach, and only the rest lose their home (and so start to
            // starve). A delete anywhere else must make the same choice, not silently leave armies homeless.
            army.HasOne(a => a.Settlement)
                .WithMany()
                .HasForeignKey(a => a.SettlementId)
                .IsRequired(false)
                .OnDelete(DeleteBehavior.Restrict);

            army.HasIndex(a => a.SettlementId);

            // The army's own world and owner (it keeps them when it loses its home): ownership checks and the player's army
            // list read these, not the home settlement's.
            army.Property(a => a.OwnerId).HasMaxLength(200).IsRequired();
            army.HasOne(a => a.World)
                .WithMany()
                .HasForeignKey(a => a.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
            army.HasIndex(a => new { a.WorldId, a.OwnerId });

            // Same Restrict posture as the SettlementId FK above — an attack or support target/host settlement that ends
            // (RemoveSettlementAsync) first redirects or recalls every army pointed at it.
            army.HasOne(a => a.TargetSettlement)
                .WithMany()
                .HasForeignKey(a => a.TargetSettlementId)
                .OnDelete(DeleteBehavior.Restrict);

            // Guest-army lookups (issue #40 phase 4) filter on exactly this
            // pair — "who is currently supporting settlement X" — see
            // ArmyService/SettlementService's guest-loading helpers.
            army.HasIndex(a => new { a.TargetSettlementId, a.IsSupporting });

            // A group whose gathering is deleted (merged, or called off) is just an army again.
            army.HasOne(a => a.Gathering)
                .WithMany()
                .HasForeignKey(a => a.GatheringId)
                .OnDelete(DeleteBehavior.SetNull);

            army.HasIndex(a => a.GatheringId);

            army.HasMany(a => a.Stacks)
                .WithOne(s => s.Army!)
                .HasForeignKey(s => s.ArmyId)
                .OnDelete(DeleteBehavior.Cascade);

            // FieldBattleService's per-army scan (issue #206) filters
            // in-transit, non-home, non-guest armies before doing anything
            // else — this index covers exactly that predicate.
            army.HasIndex(a => new { a.AtHome, a.IsSupporting });
        });

        modelBuilder.Entity<GatheringEntity>(gathering =>
        {
            gathering.ToTable("gatherings");
            gathering.HasKey(g => g.Id);
            gathering.Property(g => g.Id).ValueGeneratedNever();

            gathering.Property(g => g.Stops)
                .HasConversion(new HexListConverter())
                .Metadata.SetValueComparer(HexListConverter.Comparer);

            gathering.HasOne(g => g.Settlement)
                .WithMany()
                .HasForeignKey(g => g.SettlementId)
                .OnDelete(DeleteBehavior.Cascade);

            gathering.HasOne(g => g.ParentGathering)
                .WithMany()
                .HasForeignKey(g => g.ParentGatheringId)
                .OnDelete(DeleteBehavior.SetNull);

            gathering.Property(g => g.Version).IsConcurrencyToken();

            // The due gatherings of a world are found by departure (ArmyService.ResolveDueGatheringsAsync), through the settlement.
            gathering.HasIndex(g => g.DepartAt);
            gathering.HasIndex(g => g.SettlementId);
            gathering.HasIndex(g => g.ParentGatheringId);
        });

        modelBuilder.Entity<ArmyUnitStackEntity>(stack =>
        {
            stack.ToTable("army_unit_stacks");
            stack.HasKey(s => s.Id);
            stack.Property(s => s.Id).ValueGeneratedNever();
            stack.Property(s => s.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<BattleReportEntity>(report =>
        {
            report.ToTable("battle_reports");
            report.HasKey(r => r.Id);
            report.Property(r => r.Id).ValueGeneratedNever();
            report.Property(r => r.Winner).HasConversion<int>();

            // Both endpoints of a battle (attacker's and defender's inbox) read
            // by settlement id — see BattleReportService.GetForSettlementAsync.
            report.HasIndex(r => r.AttackerSettlementId);
            report.HasIndex(r => r.DefenderSettlementId);

            // The player inbox reads by (world, owner) — see BattleReportService.GetForOwnerAsync.
            report.Property(r => r.AttackerOwnerId).HasMaxLength(200).IsRequired();
            report.Property(r => r.DefenderOwnerId).HasMaxLength(200).IsRequired();
            report.HasIndex(r => new { r.WorldId, r.AttackerOwnerId });
            report.HasIndex(r => new { r.WorldId, r.DefenderOwnerId });

            report.HasMany(r => r.AttackerLines)
                .WithOne(l => l.BattleReport!)
                .HasForeignKey(l => l.BattleReportId)
                .OnDelete(DeleteBehavior.Cascade);

            report.HasMany(r => r.DefenderLines)
                .WithOne(l => l.BattleReport!)
                .HasForeignKey(l => l.BattleReportId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<BattleReportAttackerLineEntity>(line =>
        {
            line.ToTable("battle_report_attacker_lines");
            line.HasKey(l => l.Id);
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.Fight).HasConversion<int>();
            line.Property(l => l.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<BattleReportDefenderLineEntity>(line =>
        {
            line.ToTable("battle_report_defender_lines");
            line.HasKey(l => l.Id);
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.Fight).HasConversion<int>();
            line.Property(l => l.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<FieldBattleClaimEntity>(claim =>
        {
            claim.ToTable("field_battle_claims");
            claim.HasKey(c => c.Id);
            claim.Property(c => c.Id).ValueGeneratedNever();
        });

        modelBuilder.Entity<FieldBattleReportEntity>(report =>
        {
            report.ToTable("field_battle_reports");
            report.HasKey(r => r.Id);
            report.Property(r => r.Id).ValueGeneratedNever();
            report.Property(r => r.Winner).HasConversion<int>();

            // Both sides' inboxes read by settlement id — mirrors
            // BattleReportEntity's own two indexes.
            report.HasIndex(r => r.SideASettlementId);
            report.HasIndex(r => r.SideBSettlementId);

            report.Property(r => r.SideAOwnerId).HasMaxLength(200).IsRequired();
            report.Property(r => r.SideBOwnerId).HasMaxLength(200).IsRequired();
            report.HasIndex(r => new { r.WorldId, r.SideAOwnerId });
            report.HasIndex(r => new { r.WorldId, r.SideBOwnerId });

            report.HasMany(r => r.Lines)
                .WithOne(l => l.FieldBattleReport!)
                .HasForeignKey(l => l.FieldBattleReportId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<FieldBattleReportLineEntity>(line =>
        {
            line.ToTable("field_battle_report_lines");
            line.HasKey(l => l.Id);
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.Side).HasConversion<int>();
            line.Property(l => l.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<CampStateEntity>(state =>
        {
            state.ToTable("camp_states");
            state.HasKey(c => new { c.WorldId, c.Q, c.R });
            state.Property(c => c.Version).IsConcurrencyToken();
            state.HasOne(c => c.World)
                .WithMany()
                .HasForeignKey(c => c.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<CampReportEntity>(report =>
        {
            report.ToTable("camp_reports");
            report.HasKey(r => r.Id);
            report.Property(r => r.Id).ValueGeneratedNever();
            report.Property(r => r.Family).HasMaxLength(32).IsRequired();

            // The inbox reads by the player's owner id — see CampReportService.GetForOwnerAsync. SettlementId is a
            // plain id, no foreign key: a report belongs to the player and outlives its settlement.
            report.Property(r => r.OwnerId).HasMaxLength(200).IsRequired();
            report.HasIndex(r => new { r.WorldId, r.OwnerId });

            report.HasOne<WorldEntity>()
                .WithMany()
                .HasForeignKey(r => r.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            report.HasMany(r => r.UnitLines)
                .WithOne(l => l.CampReport!)
                .HasForeignKey(l => l.CampReportId)
                .OnDelete(DeleteBehavior.Cascade);

            report.HasMany(r => r.BeastLines)
                .WithOne(l => l.CampReport!)
                .HasForeignKey(l => l.CampReportId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<CampReportUnitLineEntity>(line =>
        {
            line.ToTable("camp_report_unit_lines");
            line.HasKey(l => l.Id);
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<CampReportBeastLineEntity>(line =>
        {
            line.ToTable("camp_report_beast_lines");
            line.HasKey(l => l.Id);
            line.Property(l => l.Id).ValueGeneratedNever();
        });

        modelBuilder.Entity<ArmyReportEntity>(report =>
        {
            report.ToTable("army_reports");
            report.HasKey(r => r.Id);
            report.Property(r => r.Id).ValueGeneratedNever();
            report.Property(r => r.OwnerId).HasMaxLength(200).IsRequired();

            // The inbox reads by world and the player's owner key — see ArmyReportService.GetForPlayerAsync.
            report.HasIndex(r => new { r.WorldId, r.OwnerId });

            report.HasOne<WorldEntity>()
                .WithMany()
                .HasForeignKey(r => r.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            report.HasMany(r => r.UnitLines)
                .WithOne(l => l.ArmyReport!)
                .HasForeignKey(l => l.ArmyReportId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ArmyReportUnitLineEntity>(line =>
        {
            line.ToTable("army_report_unit_lines");
            line.HasKey(l => l.Id);
            line.Property(l => l.Id).ValueGeneratedNever();
            line.Property(l => l.UnitType).HasConversion<int>();
        });

        modelBuilder.Entity<UserEntity>(user =>
        {
            user.ToTable("users");
            user.HasKey(u => u.Id);
            user.Property(u => u.Id).ValueGeneratedNever();
            user.Property(u => u.UserName).HasMaxLength(50).IsRequired();
            user.Property(u => u.NormalizedUserName).HasMaxLength(50).IsRequired();
            user.Property(u => u.Role).HasConversion<int>();
            user.Property(u => u.Status).HasConversion<int>();
            user.Property(u => u.DisplayName).HasMaxLength(100);
            user.Property(u => u.TotpSecretEncrypted).HasMaxLength(500);
            user.Property(u => u.Bio).HasMaxLength(2000);
            user.Property(u => u.PreferredLocale).HasMaxLength(10);
            user.Property(u => u.StatusReason).HasMaxLength(500);

            // No FK: there is no guild table yet — see UserEntity.GuildId.
            user.HasIndex(u => u.GuildId);

            // Case-insensitive uniqueness, enforced on the normalized column —
            // see UserEntity.NormalizedUserName.
            user.HasIndex(u => u.NormalizedUserName).IsUnique();

            user.HasMany(u => u.RefreshTokens)
                .WithOne(t => t.User!)
                .HasForeignKey(t => t.UserId)
                .OnDelete(DeleteBehavior.Cascade);

            // Reserved system accounts, seeded here (rather than at app
            // startup) so they exist deterministically as soon as the
            // AddUsers migration applies — the same migration's backfill of
            // pre-existing settlements onto SystemUserIds.Abandoned depends
            // on that row already existing. PasswordHash is a value the
            // hasher never produces and AuthService.LoginAsync additionally
            // refuses any IsSystem user outright, so these can never log in
            // by either mechanism. CreatedAt is a fixed literal (HasData
            // requires compile-time constants, not TimeProvider).
            var systemSeededAt = DateTimeOffset.UnixEpoch;
            user.HasData(
                new UserEntity
                {
                    Id = SystemUserIds.Abandoned,
                    UserName = "Abandoned",
                    NormalizedUserName = "abandoned",
                    PasswordHash = "SYSTEM-ACCOUNT-NO-LOGIN",
                    Role = UserRole.Player,
                    Status = UserStatus.Active,
                    IsSystem = true,
                    CreatedAt = systemSeededAt,
                    RenownSettledAt = systemSeededAt,
                },
                new UserEntity
                {
                    Id = SystemUserIds.Barbarians,
                    UserName = "Barbarians",
                    NormalizedUserName = "barbarians",
                    PasswordHash = "SYSTEM-ACCOUNT-NO-LOGIN",
                    Role = UserRole.Player,
                    Status = UserStatus.Active,
                    IsSystem = true,
                    CreatedAt = systemSeededAt,
                    RenownSettledAt = systemSeededAt,
                },
                new UserEntity
                {
                    Id = SystemUserIds.Endboss,
                    UserName = "Endboss",
                    NormalizedUserName = "endboss",
                    PasswordHash = "SYSTEM-ACCOUNT-NO-LOGIN",
                    Role = UserRole.Player,
                    Status = UserStatus.Active,
                    IsSystem = true,
                    CreatedAt = systemSeededAt,
                    RenownSettledAt = systemSeededAt,
                });
        });

        modelBuilder.Entity<RefreshTokenEntity>(token =>
        {
            token.ToTable("refresh_tokens");
            token.HasKey(t => t.Id);
            token.Property(t => t.Id).ValueGeneratedNever();
            token.Property(t => t.TokenHash).HasMaxLength(64).IsRequired();

            // Looked up by hash on every refresh/logout call.
            token.HasIndex(t => t.TokenHash).IsUnique();
        });

        modelBuilder.Entity<UserExternalLoginEntity>(login =>
        {
            login.ToTable("user_external_logins");
            login.HasKey(l => l.Id);
            login.Property(l => l.Id).ValueGeneratedNever();
            login.Property(l => l.Provider).HasMaxLength(32).IsRequired();
            login.Property(l => l.ProviderUserId).HasMaxLength(200).IsRequired();
            login.Property(l => l.DisplayName).HasMaxLength(200).IsRequired();
            login.HasIndex(l => new { l.Provider, l.ProviderUserId }).IsUnique();
            login.HasIndex(l => new { l.UserId, l.Provider }).IsUnique();
            login.HasOne(l => l.User)
                .WithMany()
                .HasForeignKey(l => l.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ExternalLoginStateEntity>(state =>
        {
            state.ToTable("external_login_states");
            state.HasKey(s => s.Id);
            state.Property(s => s.Id).ValueGeneratedNever();
            state.Property(s => s.StateHash).HasMaxLength(64).IsRequired();
            state.Property(s => s.Provider).HasMaxLength(32).IsRequired();
            state.Property(s => s.Intent).HasMaxLength(16).IsRequired();
            state.Property(s => s.ExistingOwnerId).HasMaxLength(200);
            state.Property(s => s.ReturnUrl).HasMaxLength(2000).IsRequired();
            state.Property(s => s.CodeVerifier).HasMaxLength(128).IsRequired();
            state.Property(s => s.BrowserNonceHash).HasMaxLength(64).IsRequired();
            state.HasIndex(s => s.StateHash).IsUnique();
            state.HasIndex(s => s.ExpiresAt);
        });

        modelBuilder.Entity<ExternalLoginCodeEntity>(code =>
        {
            code.ToTable("external_login_codes");
            code.HasKey(c => c.Id);
            code.Property(c => c.Id).ValueGeneratedNever();
            code.Property(c => c.CodeHash).HasMaxLength(64).IsRequired();
            code.Property(c => c.Provider).HasMaxLength(32).IsRequired();
            code.Property(c => c.ProviderUserId).HasMaxLength(200).IsRequired();
            code.Property(c => c.DisplayName).HasMaxLength(200).IsRequired();
            code.Property(c => c.Intent).HasMaxLength(16).IsRequired();
            code.Property(c => c.ExistingOwnerId).HasMaxLength(200);
            code.Property(c => c.ReturnUrl).HasMaxLength(2000).IsRequired();
            code.Property(c => c.BrowserNonceHash).HasMaxLength(64).IsRequired();
            code.Property(c => c.ConsumedAt).IsConcurrencyToken();
            code.HasIndex(c => c.CodeHash).IsUnique();
            code.HasIndex(c => c.ExpiresAt);
        });

        modelBuilder.Entity<UserRecoveryCodeEntity>(code =>
        {
            code.ToTable("user_recovery_codes");
            code.HasKey(c => c.Id);
            code.Property(c => c.Id).ValueGeneratedNever();
            code.Property(c => c.CodeHash).HasMaxLength(64).IsRequired();
            code.HasIndex(c => new { c.UserId, c.CodeHash }).IsUnique();
            code.HasOne(c => c.User)
                .WithMany()
                .HasForeignKey(c => c.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<TwoFactorChallengeEntity>(challenge =>
        {
            challenge.ToTable("two_factor_challenges");
            challenge.HasKey(c => c.Id);
            challenge.Property(c => c.Id).ValueGeneratedNever();
            challenge.Property(c => c.ChallengeHash).HasMaxLength(64).IsRequired();
            challenge.HasIndex(c => c.ChallengeHash).IsUnique();
            challenge.HasIndex(c => c.UserId);
            challenge.HasIndex(c => c.ExpiresAt);
            challenge.HasOne(c => c.User)
                .WithMany()
                .HasForeignKey(c => c.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<TwoFactorFailureEntity>(failure =>
        {
            failure.ToTable("two_factor_failures");
            failure.HasKey(f => f.Id);
            failure.Property(f => f.Id).ValueGeneratedNever();
            failure.HasIndex(f => new { f.UserId, f.AtUnixSeconds });
            failure.HasOne<UserEntity>()
                .WithMany()
                .HasForeignKey(f => f.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ApiKeyEntity>(key =>
        {
            key.ToTable("api_keys");
            key.HasKey(k => k.Id);
            key.Property(k => k.Id).ValueGeneratedNever();
            key.Property(k => k.Name).HasMaxLength(100).IsRequired();
            key.Property(k => k.KeyId).HasMaxLength(16).IsRequired();
            key.Property(k => k.SecretHash).HasMaxLength(64).IsRequired();
            key.Property(k => k.Purpose).HasMaxLength(500);
            key.Property(k => k.OwnerCanAct).HasDefaultValue(true);

            // Same list-column convention as the island hex lists: one text column, a converter and a comparer so
            // in-place edits of the collection are seen by change tracking.
            key.Property(k => k.Features)
                .HasMaxLength(1000)
                .IsRequired()
                .HasConversion(new ApiKeyFeaturesConverter())
                .Metadata.SetValueComparer(ApiKeyFeaturesConverter.Comparer);
            key.Property(k => k.WorldIds)
                .IsRequired()
                .HasConversion(new GuidListConverter())
                .Metadata.SetValueComparer(GuidListConverter.Comparer);

            // Looked up by this public half of the token on every authenticated request.
            key.HasIndex(k => k.KeyId).IsUnique();
            key.HasIndex(k => k.OwnerUserId);

            // Restrict: deleting a user must not silently take the audit trail of what their keys did with it; an
            // admin revokes keys first. (Accounts are banned, not deleted, in practice.)
            key.HasOne(k => k.OwnerUser)
                .WithMany()
                .HasForeignKey(k => k.OwnerUserId)
                .OnDelete(DeleteBehavior.Restrict);
            key.HasOne(k => k.CreatedByUser)
                .WithMany()
                .HasForeignKey(k => k.CreatedByUserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        // Extra accounts a key may act as (the owner is not a row here). Rows die with the key; the account is
        // Restrict for the same audit-trail reason as the owner.
        modelBuilder.Entity<ApiKeyAccountEntity>(account =>
        {
            account.ToTable("api_key_accounts");
            account.HasKey(a => new { a.ApiKeyId, a.UserId });
            account.HasIndex(a => a.UserId);
            account.HasOne(a => a.ApiKey)
                .WithMany(k => k.Accounts)
                .HasForeignKey(a => a.ApiKeyId)
                .OnDelete(DeleteBehavior.Cascade);
            account.HasOne(a => a.User)
                .WithMany()
                .HasForeignKey(a => a.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ApiKeyAnonymousAccountEntity>(anon =>
        {
            anon.ToTable("api_key_anonymous_accounts");
            anon.HasKey(a => a.Id);
            anon.Property(a => a.Id).ValueGeneratedNever();
            anon.Property(a => a.OwnerId).HasMaxLength(200).IsRequired();
            anon.Property(a => a.Label).HasMaxLength(100).IsRequired();
            anon.HasIndex(a => new { a.ApiKeyId, a.Label }).IsUnique();
            anon.HasOne(a => a.ApiKey)
                .WithMany(k => k.AnonymousAccounts)
                .HasForeignKey(a => a.ApiKeyId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ApiKeyRequestEntity>(request =>
        {
            request.ToTable("api_key_requests");
            request.HasKey(r => r.Id);
            request.Property(r => r.Id).ValueGeneratedNever();
            request.Property(r => r.Kind).HasConversion<int>();

            // The concurrency token: an UPDATE only lands if Status is still what was read, so approve/deny/pickup
            // race to exactly one winner on both providers.
            request.Property(r => r.Status).HasConversion<int>().IsConcurrencyToken();

            request.Property(r => r.UserCode).HasMaxLength(9).IsRequired();
            request.Property(r => r.PollSecretHash).HasMaxLength(64).IsRequired();
            request.Property(r => r.Name).HasMaxLength(100).IsRequired();
            request.Property(r => r.Purpose).HasMaxLength(500);
            request.Property(r => r.Description).HasMaxLength(1000);
            request.Property(r => r.ContextUrl).HasMaxLength(500);
            request.Property(r => r.RequestedOwnerUserName).HasMaxLength(100);
            request.Property(r => r.RequesterIp).HasMaxLength(64);
            request.Property(r => r.RequesterUserAgent).HasMaxLength(500);

            request.Property(r => r.Features)
                .HasMaxLength(1000)
                .IsRequired()
                .HasConversion(new ApiKeyFeaturesConverter())
                .Metadata.SetValueComparer(ApiKeyFeaturesConverter.Comparer);
            request.Property(r => r.WorldIds)
                .IsRequired()
                .HasConversion(new GuidListConverter())
                .Metadata.SetValueComparer(GuidListConverter.Comparer);
            request.Property(r => r.ApprovedFeatures)
                .HasMaxLength(1000)
                .IsRequired()
                .HasConversion(new ApiKeyFeaturesConverter())
                .Metadata.SetValueComparer(ApiKeyFeaturesConverter.Comparer);
            request.Property(r => r.ApprovedWorldIds)
                .IsRequired()
                .HasConversion(new GuidListConverter())
                .Metadata.SetValueComparer(GuidListConverter.Comparer);
            request.Property(r => r.ApprovedAdditionalUserIds)
                .IsRequired()
                .HasConversion(new GuidListConverter())
                .Metadata.SetValueComparer(GuidListConverter.Comparer);
            request.Property(r => r.ApprovedAnonymousAccounts)
                .IsRequired()
                .HasConversion(new AnonymousAccountGrantListConverter())
                .Metadata.SetValueComparer(AnonymousAccountGrantListConverter.Comparer);
            request.Property(r => r.ApprovedOwnerCanAct).HasDefaultValue(true);
            request.Property(r => r.RequestedAdditionalUserNames)
                .IsRequired()
                .HasConversion(new StringListConverter())
                .Metadata.SetValueComparer(StringListConverter.Comparer);

            // Admins find a request by the code the agent shows them.
            request.HasIndex(r => r.UserCode).IsUnique();
            request.HasIndex(r => r.Status);
        });

        modelBuilder.Entity<GuildEntity>(guild =>
        {
            guild.ToTable("guilds");
            guild.HasKey(g => g.Id);
            guild.Property(g => g.Id).ValueGeneratedNever();
            guild.Property(g => g.Name).HasMaxLength(50).IsRequired();
            guild.Property(g => g.Tag).HasMaxLength(5).IsRequired();
            guild.Property(g => g.Description).HasMaxLength(500);

            // Names and tags are unique within a world, not globally — each
            // world is its own playthrough (MECHANICS.md: a sea/world holds
            // its own islands and players).
            guild.HasIndex(g => new { g.WorldId, g.Name }).IsUnique();
            guild.HasIndex(g => new { g.WorldId, g.Tag }).IsUnique();

            // No inverse collection on WorldEntity yet — nothing needs
            // "world.Guilds" today, so this stays a one-way reference.
            guild.HasOne(g => g.World)
                .WithMany()
                .HasForeignKey(g => g.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            guild.HasMany(g => g.Memberships)
                .WithOne(m => m.Guild!)
                .HasForeignKey(m => m.GuildId)
                .OnDelete(DeleteBehavior.Cascade);

            guild.HasMany(g => g.Topics)
                .WithOne(t => t.Guild!)
                .HasForeignKey(t => t.GuildId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<GuildMembershipEntity>(membership =>
        {
            membership.ToTable("guild_memberships");
            membership.HasKey(m => m.Id);
            membership.Property(m => m.Id).ValueGeneratedNever();
            membership.Property(m => m.Role).HasConversion<int>();

            // One active guild per account at a time, game-wide — the
            // "no multi-guild membership" rule from the design doc, enforced
            // at the database rather than only checked in the service.
            membership.HasIndex(m => m.UserId).IsUnique();
            membership.HasIndex(m => m.GuildId);

            // Restrict, not cascade: a user account going away should not
            // silently empty a guild's roster (same reasoning as
            // SettlementEntity.Owner).
            membership.HasOne(m => m.User)
                .WithMany()
                .HasForeignKey(m => m.UserId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<GuildBoardTopicEntity>(topic =>
        {
            topic.ToTable("guild_board_topics");
            topic.HasKey(t => t.Id);
            topic.Property(t => t.Id).ValueGeneratedNever();
            topic.Property(t => t.Title).HasMaxLength(120).IsRequired();
            topic.Property(t => t.Kind).HasConversion<int>();

            topic.HasIndex(t => t.GuildId);

            topic.HasMany(t => t.Posts)
                .WithOne(p => p.Topic!)
                .HasForeignKey(p => p.TopicId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<GuildBoardPostEntity>(post =>
        {
            post.ToTable("guild_board_posts");
            post.HasKey(p => p.Id);
            post.Property(p => p.Id).ValueGeneratedNever();
            post.Property(p => p.Body).HasMaxLength(4000).IsRequired();

            post.HasIndex(p => p.TopicId);
        });

        modelBuilder.Entity<GuildPeaceTreatyEntity>(treaty =>
        {
            treaty.ToTable("guild_peace_treaties");
            treaty.HasKey(t => t.Id);
            treaty.Property(t => t.Id).ValueGeneratedNever();
            treaty.Property(t => t.Status).HasConversion<int>();

            treaty.HasIndex(t => new { t.ProposerGuildId, t.TargetGuildId });
            treaty.HasIndex(t => t.TargetGuildId);

            // Restrict on both sides: a guild is never hard-deleted (disbanding
            // is the soft DisbandedAt above), so this only guards against ever
            // adding a hard delete later without also deciding what happens to
            // its treaty history.
            treaty.HasOne(t => t.ProposerGuild)
                .WithMany()
                .HasForeignKey(t => t.ProposerGuildId)
                .OnDelete(DeleteBehavior.Restrict);

            treaty.HasOne(t => t.TargetGuild)
                .WithMany()
                .HasForeignKey(t => t.TargetGuildId)
                .OnDelete(DeleteBehavior.Restrict);
        });

        // Trade offers and shipments are not a nested aggregate under
        // SettlementEntity the way Buildings/Queue are — a trade always
        // spans two settlements, so each is its own table, queried directly
        // off this context rather than synced through Settlement.ApplyDomain.
        // No navigation properties onto SettlementEntity: `.WithMany()`
        // below creates the foreign key without requiring a back-collection
        // on the settlement side, so SettlementEntity stays untouched.
        modelBuilder.Entity<TradeOfferEntity>(offer =>
        {
            offer.ToTable("trade_offers");
            offer.HasKey(o => o.Id);
            offer.Property(o => o.Id).ValueGeneratedNever();
            offer.Property(o => o.OfferedResource).HasConversion<int>();
            offer.Property(o => o.RequestedResource).HasConversion<int>();
            offer.Property(o => o.State).HasConversion<int>();

            // Two settlements' deliveries complete one offer; see
            // TradeOfferEntity.Version. Bumped in SaveChanges.
            offer.Property(o => o.Version).IsConcurrencyToken();

            offer.HasOne<SettlementEntity>().WithMany()
                .HasForeignKey(o => o.PosterSettlementId)
                .OnDelete(DeleteBehavior.Restrict);

            // The trade board's query: open, unexpired offers in a world,
            // excluding the caller's own.
            offer.HasIndex(o => new { o.WorldId, o.State, o.ExpiresAt });
            offer.HasIndex(o => o.PosterSettlementId);
        });

        modelBuilder.Entity<ShipmentEntity>(shipment =>
        {
            shipment.ToTable("shipments");
            shipment.HasKey(s => s.Id);
            shipment.Property(s => s.Id).ValueGeneratedNever();
            shipment.Property(s => s.CargoResource).HasConversion<int>();

            // A trade goes on when one end disappears (a destroyed Longhouse ends its settlement and deletes its offers): the carts keep
            // travelling, so a shipment outlives its offer and either settlement; the ends just become null.
            shipment.HasOne<TradeOfferEntity>().WithMany()
                .HasForeignKey(s => s.OfferId)
                .IsRequired(false)
                .OnDelete(DeleteBehavior.SetNull);

            shipment.HasOne<SettlementEntity>().WithMany()
                .HasForeignKey(s => s.FromSettlementId)
                .IsRequired(false)
                .OnDelete(DeleteBehavior.SetNull);

            shipment.HasOne<SettlementEntity>().WithMany()
                .HasForeignKey(s => s.ToSettlementId)
                .IsRequired(false)
                .OnDelete(DeleteBehavior.SetNull);

            shipment.HasIndex(s => s.OfferId);
            shipment.HasIndex(s => new { s.ToSettlementId, s.DeliveredAt, s.ArrivesAt });
            shipment.HasIndex(s => s.FromSettlementId);
        });

        modelBuilder.Entity<TradeReportEntity>(report =>
        {
            report.ToTable("trade_reports");
            report.HasKey(r => r.Id);
            report.Property(r => r.Id).ValueGeneratedNever();
            report.Property(r => r.OfferedResource).HasConversion<int>();
            report.Property(r => r.RequestedResource).HasConversion<int>();

            // OfferId is a plain id, no foreign key: a report belongs to the players and outlives its offer
            // (offers are deleted with their settlement).
            report.HasIndex(r => r.OfferId).IsUnique();
            report.HasIndex(r => r.PosterSettlementId);
            report.HasIndex(r => r.AcceptorSettlementId);

            report.Property(r => r.PosterOwnerId).HasMaxLength(200).IsRequired();
            report.Property(r => r.AcceptorOwnerId).HasMaxLength(200).IsRequired();
            report.HasIndex(r => new { r.WorldId, r.PosterOwnerId });
            report.HasIndex(r => new { r.WorldId, r.AcceptorOwnerId });
        });

        modelBuilder.Entity<ConversationEntity>(conversation =>
        {
            conversation.ToTable("conversations");
            conversation.HasKey(c => c.Id);
            conversation.Property(c => c.Id).ValueGeneratedNever();
            conversation.Property(c => c.Kind).HasConversion<int>();
            conversation.Property(c => c.Name).HasMaxLength(40);
            conversation.Property(c => c.DirectKey).HasMaxLength(65);

            // One channel per guild, one direct chat per pair — decided by the database, not only the service.
            conversation.HasIndex(c => c.GuildId).IsUnique();
            conversation.HasIndex(c => c.DirectKey).IsUnique();

            conversation.HasMany(c => c.Members)
                .WithOne(m => m.Conversation!)
                .HasForeignKey(m => m.ConversationId)
                .OnDelete(DeleteBehavior.Cascade);

            conversation.HasMany(c => c.Messages)
                .WithOne(m => m.Conversation!)
                .HasForeignKey(m => m.ConversationId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ConversationMemberEntity>(member =>
        {
            member.ToTable("conversation_members");
            member.HasKey(m => m.Id);
            member.Property(m => m.Id).ValueGeneratedNever();

            member.HasOne(m => m.User)
                .WithMany()
                .HasForeignKey(m => m.UserId)
                .OnDelete(DeleteBehavior.Restrict);

            member.HasIndex(m => new { m.ConversationId, m.UserId }).IsUnique();

            // "My conversations".
            member.HasIndex(m => m.UserId);
        });

        modelBuilder.Entity<MessageEntity>(message =>
        {
            message.ToTable("messages");
            message.HasKey(m => m.Id);
            message.Property(m => m.Id).ValueGeneratedNever();
            message.Property(m => m.Body).HasMaxLength(2000).IsRequired();

            message.HasOne(m => m.Sender)
                .WithMany()
                .HasForeignKey(m => m.SenderUserId)
                .OnDelete(DeleteBehavior.Restrict);

            message.HasIndex(m => m.SenderUserId);

            // A conversation's history, newest first, and the unread counts.
            message.HasIndex(m => new { m.ConversationId, m.Id });

            message.HasMany(m => m.Attachments)
                .WithOne(a => a.Message!)
                .HasForeignKey(a => a.MessageId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<MessageAttachmentEntity>(attachment =>
        {
            attachment.ToTable("message_attachments");
            attachment.HasKey(a => a.Id);
            attachment.Property(a => a.Id).ValueGeneratedNever();
            attachment.Property(a => a.ReportKind).HasConversion<int>();
            attachment.Property(a => a.SharerOwnerId).HasMaxLength(200).IsRequired();
            attachment.HasIndex(a => new { a.MessageId, a.Order }).IsUnique();
        });

        // A generic moderation report — issue #41 (chat) unified with issue
        // #42's profile reports (previously a separate ProfileReportEntity/
        // profile_reports table) onto one queue via SourceType/SourceId.
        modelBuilder.Entity<ReportEntity>(report =>
        {
            report.ToTable("reports");
            report.HasKey(r => r.Id);
            report.Property(r => r.Id).ValueGeneratedNever();
            report.Property(r => r.SourceType).HasConversion<int>();
            report.Property(r => r.Status).HasConversion<int>();
            report.Property(r => r.ContextSnapshot).HasMaxLength(2200).IsRequired();
            report.Property(r => r.Reason).HasMaxLength(500).IsRequired();
            report.Property(r => r.Note).HasMaxLength(2000);
            report.Property(r => r.ResolutionNote).HasMaxLength(500);

            report.HasOne(r => r.Reporter)
                .WithMany()
                .HasForeignKey(r => r.ReporterUserId)
                .OnDelete(DeleteBehavior.Restrict);

            // A user account going away must not silently delete the
            // moderation record either way round — same reasoning as
            // settlements' Restrict above. (Users are never deleted today.)
            report.HasOne(r => r.ReportedUser)
                .WithMany()
                .HasForeignKey(r => r.ReportedUserId)
                .OnDelete(DeleteBehavior.Restrict);

            report.HasOne(r => r.ResolvedBy)
                .WithMany()
                .HasForeignKey(r => r.ResolvedByUserId)
                .OnDelete(DeleteBehavior.Restrict);

            // The admin queue lists by status; the duplicate-pending guard
            // (only one Pending report per reporter+source at a time — see
            // ReportService.CreateAsync) looks up (reporter, source) pairs.
            report.HasIndex(r => new { r.Status, r.Id });
            report.HasIndex(r => new { r.ReporterUserId, r.SourceType, r.SourceId });
        });

        modelBuilder.Entity<LeaderboardSnapshotEntity>(snapshot =>
        {
            snapshot.ToTable("leaderboard_snapshots");
            snapshot.HasKey(s => s.Id);
            snapshot.Property(s => s.Id).ValueGeneratedNever();
            snapshot.Property(s => s.Scope).HasConversion<int>();
            snapshot.Property(s => s.Category).HasConversion<int>();

            snapshot.HasOne(s => s.World)
                .WithMany()
                .HasForeignKey(s => s.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            // A window is closed exactly once. This should be a unique index
            // filtered to IsFinal = true (only one final snapshot per board per
            // period; any number of superseded non-final ones), but there is no
            // existing precedent in this model for a provider-parity-safe
            // filtered index across both SQLite and PostgreSQL, so this is a
            // plain unique index for now: LeaderboardService enforces "at most
            // one non-final snapshot per board" itself by deleting the previous
            // one before/after inserting the replacement.
            snapshot.HasIndex(s => new { s.WorldId, s.Scope, s.Category, s.PeriodStart, s.IsFinal }).IsUnique();

            // Finds the latest current snapshot for a board.
            snapshot.HasIndex(s => new { s.WorldId, s.Scope, s.Category, s.ComputedAt });

            snapshot.HasMany(s => s.Entries)
                .WithOne(e => e.Snapshot!)
                .HasForeignKey(e => e.SnapshotId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<LeaderboardEntryEntity>(entry =>
        {
            entry.ToTable("leaderboard_entries");
            entry.HasKey(e => e.Id);
            entry.Property(e => e.Id).ValueGeneratedNever();
            entry.Property(e => e.SubjectName).HasMaxLength(100).IsRequired();

            // The keyset pagination key: ORDER BY Rank, WHERE Rank > @afterRank.
            entry.HasIndex(e => new { e.SnapshotId, e.Rank }).IsUnique();

            // The "my rank" lookup.
            entry.HasIndex(e => new { e.SnapshotId, e.SubjectId });
        });

        modelBuilder.Entity<LeaderboardWatermarkEntity>(watermark =>
        {
            watermark.ToTable("leaderboard_watermarks");
            watermark.HasKey(w => w.Id);
            watermark.Property(w => w.Id).ValueGeneratedNever();

            watermark.HasOne(w => w.World)
                .WithMany()
                .HasForeignKey(w => w.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            watermark.HasIndex(w => w.WorldId).IsUnique();
        });

        modelBuilder.Entity<WeeklyStatEntity>(stat =>
        {
            stat.ToTable("weekly_stats");
            stat.HasKey(s => s.Id);
            stat.Property(s => s.Id).ValueGeneratedNever();

            stat.HasOne(s => s.World)
                .WithMany()
                .HasForeignKey(s => s.WorldId)
                .OnDelete(DeleteBehavior.Cascade);

            // Same reasoning as SettlementEntity.Owner: a locked/banned user's
            // history should not vanish with them.
            stat.HasOne(s => s.User)
                .WithMany()
                .HasForeignKey(s => s.UserId)
                .OnDelete(DeleteBehavior.Restrict);

            // Recomputation is an upsert keyed on this triple.
            stat.HasIndex(s => new { s.WorldId, s.UserId, s.PeriodStart }).IsUnique();
        });

        modelBuilder.Entity<UserActivityEntity>(activity =>
        {
            activity.ToTable("user_activity");

            // UserId is the primary key, not a separately-generated one: this
            // is a one-row-per-user upsert target, not an append log. Same
            // ValueGeneratedNever reasoning as every other key in this model —
            // it is always assigned by application code (the user's own id),
            // never the database.
            activity.HasKey(a => a.UserId);
            activity.Property(a => a.UserId).ValueGeneratedNever();

            // Cascade: an activity summary has no meaning once its user is
            // gone, unlike SettlementEntity.Owner or WeeklyStatEntity.User,
            // which deliberately outlive the account.
            activity.HasOne(a => a.User)
                .WithOne()
                .HasForeignKey<UserActivityEntity>(a => a.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<UserActivitySessionEntity>(session =>
        {
            session.ToTable("user_activity_sessions");
            session.HasKey(s => s.Id);
            session.Property(s => s.Id).ValueGeneratedNever();

            session.HasOne(s => s.User)
                .WithMany()
                .HasForeignKey(s => s.UserId)
                .OnDelete(DeleteBehavior.Cascade);

            // UserActivityService.TrackAsync's hot lookup: "this user's most
            // recent session, by LastSeenAtUtc desc" — the composite index
            // covers it directly.
            session.HasIndex(s => new { s.UserId, s.LastSeenAtUtc });

            // Retention (a later PR) sweeps by age.
            session.HasIndex(s => s.StartedAtUtc);
        });

        modelBuilder.Entity<PlayerExploredChunkEntity>(chunk =>
        {
            chunk.ToTable("player_explored_chunks");

            // (WorldId, OwnerId) first so "everything this player explored in
            // this world" and any chunk-rectangle read are range scans on the
            // primary key itself; no separate index needed.
            chunk.HasKey(c => new { c.WorldId, c.OwnerId, c.ChunkU, c.ChunkV });
            chunk.Property(c => c.OwnerId).HasMaxLength(200).IsRequired();

            chunk.HasOne(c => c.World)
                .WithMany()
                .HasForeignKey(c => c.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }
}
