using Bjarnoy.Infrastructure.Entities;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Persistence.Model;

/// <summary> The account side of the model: users, sessions, API keys, 2FA, moderation and activity.</summary>
internal static class AccountModel
{
    public static void Configure(ModelBuilder modelBuilder)
    {
        ArgumentNullException.ThrowIfNull(modelBuilder);

        modelBuilder.Entity<UserEntity>(user =>
        {
            user.ToTable("users");
            user.HasKey(u => u.Id);
            user.Property(u => u.Id).ValueGeneratedNever();
            user.Property(u => u.UserName).HasMaxLength(50).IsRequired();
            user.Property(u => u.NormalizedUserName).HasMaxLength(50).IsRequired();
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
                    Status = UserStatus.Active,
                    IsSystem = true,
                    CreatedAt = systemSeededAt,
                },
                new UserEntity
                {
                    Id = SystemUserIds.Barbarians,
                    UserName = "Barbarians",
                    NormalizedUserName = "barbarians",
                    PasswordHash = "SYSTEM-ACCOUNT-NO-LOGIN",
                    Status = UserStatus.Active,
                    IsSystem = true,
                    CreatedAt = systemSeededAt,
                },
                new UserEntity
                {
                    Id = SystemUserIds.Endboss,
                    UserName = "Endboss",
                    NormalizedUserName = "endboss",
                    PasswordHash = "SYSTEM-ACCOUNT-NO-LOGIN",
                    Status = UserStatus.Active,
                    IsSystem = true,
                    CreatedAt = systemSeededAt,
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

        ConfigureAdminRoles(modelBuilder);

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
    }
    /// <summary>Roles, groups, memberships and assignments (docs/tech/admin-permissions.md).</summary>
    private static void ConfigureAdminRoles(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<RoleEntity>(role =>
        {
            role.ToTable("roles");
            role.HasKey(r => r.Id);
            role.Property(r => r.Id).ValueGeneratedNever();
            role.Property(r => r.Name).HasMaxLength(50).IsRequired();
            role.Property(r => r.Description).HasMaxLength(300);
            role.Property(r => r.Permissions)
                .HasMaxLength(1000)
                .IsRequired()
                .HasConversion(new ApiKeyFeaturesConverter())
                .Metadata.SetValueComparer(ApiKeyFeaturesConverter.Comparer);
            role.HasIndex(r => r.Name).IsUnique();

            var seededAt = DateTimeOffset.UnixEpoch;
            RoleEntity Seed(Guid id, string name, string description, bool isSystem, params (string Permission, ApiKeyAccess Level)[] grants) => new()
            {
                Id = id,
                Name = name,
                Description = description,
                IsSystem = isSystem,
                Permissions = grants.ToDictionary(g => g.Permission, g => g.Level),
                CreatedAt = seededAt,
                UpdatedAt = seededAt,
            };

            const ApiKeyAccess rw = ApiKeyAccess.ReadWrite;
            const ApiKeyAccess ro = ApiKeyAccess.Read;
            role.HasData(
                Seed(SystemRoleIds.Sysadmin, "Sysadmin", "Every permission, in every world. Locked.", true),
                Seed(
                    SystemRoleIds.Admin, "Admin", "Every area except API keys and roles.", false,
                    ("admin.worlds", rw), ("admin.settlements", rw), ("admin.armies", rw), ("admin.users", rw),
                    ("admin.users.moderation", rw), ("admin.users.entitlements", rw), ("admin.users.security", rw),
                    ("admin.reports", rw), ("admin.activity", rw)),
                Seed(
                    SystemRoleIds.Moderator, "Moderator", "Looks up users and locks or bans them; reads settlements, armies and activity.", false,
                    ("admin.users", ro), ("admin.users.moderation", rw), ("admin.settlements", ro), ("admin.armies", ro),
                    ("admin.activity", ro)),
                Seed(
                    SystemRoleIds.ChatModerator, "Chat moderator", "Handles chat and profile reports and locks or bans the users involved.", false,
                    ("admin.reports", rw), ("admin.users", ro), ("admin.users.moderation", rw)));
        });

        modelBuilder.Entity<GroupEntity>(group =>
        {
            group.ToTable("groups");
            group.HasKey(g => g.Id);
            group.Property(g => g.Id).ValueGeneratedNever();
            group.Property(g => g.Name).HasMaxLength(50).IsRequired();
            group.Property(g => g.Description).HasMaxLength(300);
            group.HasIndex(g => g.Name).IsUnique();
        });

        modelBuilder.Entity<GroupMemberEntity>(member =>
        {
            member.ToTable("group_members");
            member.HasKey(m => new { m.GroupId, m.UserId });
            member.HasIndex(m => m.UserId);
            member.HasOne(m => m.Group).WithMany().HasForeignKey(m => m.GroupId).OnDelete(DeleteBehavior.Cascade);
            member.HasOne(m => m.User).WithMany().HasForeignKey(m => m.UserId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<RoleAssignmentEntity>(assignment =>
        {
            assignment.ToTable("role_assignments", t => t.HasCheckConstraint(
                "CK_role_assignments_one_subject", "(\"UserId\" IS NULL) <> (\"GroupId\" IS NULL)"));
            assignment.HasKey(a => a.Id);
            assignment.Property(a => a.Id).ValueGeneratedNever();
            assignment.Property(a => a.WorldIds)
                .IsRequired()
                .HasConversion(new GuidListConverter())
                .Metadata.SetValueComparer(GuidListConverter.Comparer);
            assignment.Property(a => a.WorldPatterns)
                .IsRequired()
                .HasConversion(new StringListConverter())
                .Metadata.SetValueComparer(StringListConverter.Comparer);

            assignment.HasIndex(a => a.UserId);
            assignment.HasIndex(a => a.GroupId);
            assignment.HasIndex(a => new { a.RoleId, a.UserId }).IsUnique();
            assignment.HasIndex(a => new { a.RoleId, a.GroupId }).IsUnique();

            assignment.HasOne(a => a.Role).WithMany().HasForeignKey(a => a.RoleId).OnDelete(DeleteBehavior.Cascade);
            assignment.HasOne(a => a.User).WithMany().HasForeignKey(a => a.UserId).OnDelete(DeleteBehavior.Cascade);
            assignment.HasOne(a => a.Group).WithMany().HasForeignKey(a => a.GroupId).OnDelete(DeleteBehavior.Cascade);
        });
    }
}
