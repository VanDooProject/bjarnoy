using Bjarnoy.Infrastructure.Entities;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Persistence.Model;

/// <summary> The world side of the model: every world table. Maps no relationship to <see cref="UserEntity"/>.</summary>
internal static class WorldModel
{
    public static void Configure(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);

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

            // Read and written through the property: an unset value is the settlement's own id.
            settlement.Property(s => s.RealmId).UsePropertyAccessMode(PropertyAccessMode.Property);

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

            // The foreign key to users is mapped in AccountLinks.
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

            // World-wide reads of one kind of building (walls, bridges, docks) and hex-window reads (walls near a hex) join through the
            // island: without these they scan every building of the world. (IslandId, Type) also serves as the island foreign key's index.
            building.HasIndex(b => new { b.IslandId, b.Type });
            building.HasIndex(b => new { b.IslandId, b.Q, b.R });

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
            state.Ignore(c => c.IslandId);
            state.HasOne(c => c.World)
                .WithMany()
                .HasForeignKey(c => c.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<HorgrEntity>(horgr =>
        {
            horgr.ToTable("horgrs");
            horgr.HasKey(h => h.Id);
            horgr.Property(h => h.Id).ValueGeneratedNever();
            horgr.Property(h => h.Rune).HasConversion<string>().HasMaxLength(16);
            horgr.Property(h => h.State).HasConversion<string>().HasMaxLength(16);
            horgr.HasIndex(h => new { h.WorldId, h.Q, h.R }).IsUnique();
            horgr.HasIndex(h => new { h.WorldId, h.IslandId });
            horgr.HasOne(h => h.World)
                .WithMany()
                .HasForeignKey(h => h.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
            horgr.HasOne(h => h.Island)
                .WithMany()
                .HasForeignKey(h => h.IslandId)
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
            // existing precedent in this model for a filtered
            // index here, so this is a plain unique index for now: LeaderboardService enforces "at most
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

            // Recomputation is an upsert keyed on this triple.
            stat.HasIndex(s => new { s.WorldId, s.UserId, s.PeriodStart }).IsUnique();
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

        modelBuilder.Entity<RealmClaimCoverageEntity>(row =>
        {
            row.ToTable("realm_claim_coverage");
            row.HasKey(c => new { c.WorldId, c.IslandId, c.Q, c.R, c.PlayerKey });
            row.Property(c => c.PlayerKey).HasMaxLength(250).IsRequired();
            row.Property(c => c.Held).HasDefaultValue(false);

            // A world's rows are read and rewritten together (the primary key starts with the world).
            row.HasOne(c => c.World)
                .WithMany()
                .HasForeignKey(c => c.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<WorldClaimStateEntity>(state =>
        {
            state.ToTable("world_claim_state");
            state.HasKey(s => new { s.WorldId, s.IslandId });

            // Bumped with every write of the island's coverage rows: two recomputes of one island conflict, two islands do not.
            state.Property(s => s.Version).IsConcurrencyToken();

            state.HasOne(s => s.World)
                .WithMany()
                .HasForeignKey(s => s.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<PlayerRenownEntity>(renown =>
        {
            renown.ToTable("player_renown");
            renown.HasKey(r => new { r.WorldId, r.UserId });
            renown.Property(r => r.Version).IsConcurrencyToken();

            // The foreign key to users is mapped in AccountLinks.
            renown.HasOne(r => r.World)
                .WithMany()
                .HasForeignKey(r => r.WorldId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }
}
