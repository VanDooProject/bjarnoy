using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests.Chat;

/// <summary>Membership, the read cursor and the guild channel's from-joining-on rule of <see cref="ConversationService"/>.</summary>
public sealed class ConversationServiceTests : IDisposable
{
    private static readonly DateTimeOffset T0 = new(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;
    private readonly WorldDbContext _db;
    private readonly GameDbContext _account;
    private readonly TestTimeProvider _clock = new(T0);
    private readonly ConversationService _service;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ConversationServiceTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        _db = new WorldDbContext(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);
        _account = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseNpgsql(_connectionString).Options);
        _service = new ConversationService(_db, _clock, null!, new UserPlayerDirectory(_account));
    }

    public void Dispose()
    {
        _db.Dispose();
        _account.Dispose();
        _postgres.DropDatabase(_connectionString);
    }

    private async Task<Guid> UserAsync(string name)
    {
        var user = new UserEntity { UserName = name, NormalizedUserName = name.ToUpperInvariant(), PasswordHash = "x" };
        _db.AddUsers(user);
        await _db.SaveChangesAsync(Ct);
        return user.Id;
    }

    private async Task<Guid> GuildOfAsync(params Guid[] members)
    {
        var world = new WorldEntity { Name = $"w-{Guid.CreateVersion7():N}" };
        _db.Worlds.Add(world);
        var guild = new GuildEntity { WorldId = world.Id, Name = "Hird", Tag = "HRD", CreatedAt = T0 };
        _db.Guilds.Add(guild);
        foreach (var member in members)
        {
            _db.GuildMemberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = member, JoinedAt = T0 });
        }

        await _db.SaveChangesAsync(Ct);
        return guild.Id;
    }

    private async Task<Guid> DirectAsync(Guid a, Guid b)
    {
        var (_, conversation) = await _service.GetOrCreateDirectAsync(a, b, Ct);
        return conversation!.Id;
    }

    private Task<SendResult> SendAsync(Guid from, Guid conversation, string body) =>
        _service.SendAsync(from, conversation, body, [], Ct);

    [Fact]
    public async Task A_direct_chat_is_found_again_from_either_side_and_has_two_members()
    {
        var a = await UserAsync("a");
        var b = await UserAsync("b");

        var (first, created) = await _service.GetOrCreateDirectAsync(a, b, Ct);
        var (second, found) = await _service.GetOrCreateDirectAsync(b, a, Ct);

        Assert.Equal(DirectOutcome.Created, first);
        Assert.Equal(DirectOutcome.Success, second);
        Assert.Equal(created!.Id, found!.Id);
        Assert.Equal(2, await _db.ConversationMembers.CountAsync(m => m.ConversationId == created.Id, Ct));
        Assert.Equal(created.Id, await _service.FindDirectIdAsync(a, b, Ct));
        Assert.Equal(DirectOutcome.SelfChat, (await _service.GetOrCreateDirectAsync(a, a, Ct)).Outcome);
        Assert.Equal(DirectOutcome.UserNotFound, (await _service.GetOrCreateDirectAsync(a, Guid.CreateVersion7(), Ct)).Outcome);
    }

    [Fact]
    public async Task The_cursor_marks_everything_up_to_the_newest_message_and_counts_only_others_messages()
    {
        var a = await UserAsync("a");
        var b = await UserAsync("b");
        var id = await DirectAsync(a, b);

        await SendAsync(a, id, "1");
        await SendAsync(b, id, "mine");
        await SendAsync(a, id, "2");

        Assert.Equal(2, await _service.UnreadCountAsync(b, Ct));
        Assert.Equal(1, await _service.UnreadCountAsync(a, Ct));
        Assert.Equal(2, await _service.MarkReadAsync(b, id, Ct));
        Assert.Equal(0, await _service.UnreadCountAsync(b, Ct));
        Assert.Equal(0, await _service.MarkReadAsync(b, id, Ct));

        var member = await _db.ConversationMembers.AsNoTracking().SingleAsync(m => m.ConversationId == id && m.UserId == b, Ct);
        var newest = (await _db.Messages.Where(m => m.ConversationId == id).Select(m => m.Id).ToListAsync(Ct))
            .OrderBy(x => x.ToString("N"), StringComparer.Ordinal).Last();
        Assert.Equal(newest, member.LastReadMessageId);
        Assert.Equal(T0, member.LastReadAt);
    }

    [Fact]
    public async Task Sending_needs_membership_and_text_or_a_report_and_at_most_ten_reports()
    {
        var a = await UserAsync("a");
        var b = await UserAsync("b");
        var outsider = await UserAsync("o");
        var id = await DirectAsync(a, b);
        var share = new NewAttachment(Guid.CreateVersion7(), InboxReportKind.Battle, Guid.CreateVersion7(), "owner");

        Assert.Equal(SendOutcome.NotFound, (await SendAsync(outsider, id, "hi")).Outcome);
        Assert.Equal(SendOutcome.EmptyMessage, (await SendAsync(a, id, "  ")).Outcome);
        Assert.Equal(SendOutcome.TooManyAttachments, (await _service.SendAsync(a, id, "x", [.. Enumerable.Repeat(share, 11)], Ct)).Outcome);

        var sent = await _service.SendAsync(a, id, null, [share, share], Ct);
        Assert.Equal(SendOutcome.Success, sent.Outcome);
        Assert.Equal(string.Empty, sent.Message!.Body);
        Assert.Equal([0, 1], sent.Message.Attachments.Select(x => x.Order));
        Assert.Equal("owner", sent.Message.Attachments[0].SharerOwnerId);
    }

    [Fact]
    public async Task A_group_is_reused_for_the_same_member_set_and_capped_at_twenty()
    {
        var a = await UserAsync("a");
        var b = await UserAsync("b");
        var c = await UserAsync("c");
        var many = new List<Guid>();
        for (var i = 0; i < 20; i++)
        {
            many.Add(await UserAsync($"u{i}"));
        }

        await GuildOfAsync([a, b, c, .. many]);

        var created = await _service.CreateGroupAsync(a, " Crew ", [b, c], Ct);
        var reused = await _service.CreateGroupAsync(b, "Other", [c, a, a], Ct);

        Assert.Equal(GroupOutcome.Created, created.Outcome);
        Assert.Equal("Crew", created.Conversation!.Name);
        Assert.Equal(GroupOutcome.Existing, reused.Outcome);
        Assert.Equal(created.Conversation.Id, reused.Conversation!.Id);

        Assert.Equal(GroupOutcome.TooManyMembers, (await _service.CreateGroupAsync(a, "Big", many, Ct)).Outcome);
        Assert.Equal(GroupOutcome.Created, (await _service.CreateGroupAsync(a, "Max", many.Take(19).ToList(), Ct)).Outcome);
        Assert.Equal(GroupOutcome.NoOtherMembers, (await _service.CreateGroupAsync(a, "Solo", [a], Ct)).Outcome);
        Assert.Equal(GroupOutcome.InvalidName, (await _service.CreateGroupAsync(a, " ", [b], Ct)).Outcome);
        Assert.Equal(GroupOutcome.UserNotFound, (await _service.CreateGroupAsync(a, "Ghost", [Guid.CreateVersion7()], Ct)).Outcome);
    }

    [Fact]
    public async Task A_group_is_for_guild_members_and_allies_only()
    {
        var a = await UserAsync("a");
        var mate = await UserAsync("mate");
        var ally = await UserAsync("ally");
        var stranger = await UserAsync("stranger");
        var guildless = await UserAsync("guildless");
        var guild = await GuildOfAsync(a, mate);
        var allied = await GuildOfAsync(ally);
        await GuildOfAsync(stranger);

        Assert.Equal(GroupOutcome.NotInAGuild, (await _service.CreateGroupAsync(guildless, "Crew", [mate], Ct)).Outcome);

        var refused = await _service.CreateGroupAsync(a, "Crew", [mate, ally, stranger, guildless], Ct);
        Assert.Equal(GroupOutcome.MembersNotAllowed, refused.Outcome);
        Assert.Equal(new[] { ally, stranger, guildless }.Order(), refused.NotAllowedUserIds!.Order());

        _db.GuildPeaceTreaties.Add(new GuildPeaceTreatyEntity
        {
            ProposerGuildId = allied, TargetGuildId = guild, ProposedByUserId = a, Status = PeaceTreatyStatus.Active, ProposedAt = T0,
        });
        await _db.SaveChangesAsync(Ct);

        Assert.Equal(GroupOutcome.Created, (await _service.CreateGroupAsync(a, "Crew", [mate, ally], Ct)).Outcome);
        Assert.Equal(GroupOutcome.MembersNotAllowed, (await _service.CreateGroupAsync(a, "Crew2", [mate, stranger], Ct)).Outcome);
    }

    [Fact]
    public async Task Leaving_works_for_groups_only_and_removes_all_access()
    {
        var a = await UserAsync("a");
        var b = await UserAsync("b");
        await GuildOfAsync(a, b);
        var group = (await _service.CreateGroupAsync(a, "Crew", [b], Ct)).Conversation!.Id;
        var direct = await DirectAsync(a, b);

        Assert.Equal(LeaveOutcome.NotLeavable, await _service.LeaveAsync(a, direct, Ct));
        Assert.Equal(LeaveOutcome.Success, await _service.LeaveAsync(b, group, Ct));
        Assert.Equal(LeaveOutcome.NotFound, await _service.LeaveAsync(b, group, Ct));
        Assert.Null(await _service.GetAsync(b, group, Ct));
        Assert.Null(await _service.GetMessagesAsync(b, group, 1, 20, Ct));
        Assert.Equal(SendOutcome.NotFound, (await SendAsync(b, group, "hi")).Outcome);
        Assert.NotNull(await _service.GetAsync(a, group, Ct));
    }

    [Fact]
    public async Task A_member_added_to_a_guild_channel_sees_only_what_is_sent_after_joining()
    {
        var leader = await UserAsync("leader");
        var joiner = await UserAsync("joiner");
        var world = new WorldEntity { Name = "w" };
        _db.Worlds.Add(world);
        var guild = new GuildEntity { WorldId = world.Id, Name = "Hird", Tag = "HRD", CreatedAt = T0 };
        _db.Guilds.Add(guild);
        var channel = GuildConversations.AddChannel(_db, guild, leader, T0);
        await _db.SaveChangesAsync(Ct);

        await SendAsync(leader, channel.Id, "old");
        await GuildConversations.AddMemberAsync(_db, guild.Id, joiner, T0, Ct);
        await _db.SaveChangesAsync(Ct);
        await SendAsync(leader, channel.Id, "new");

        var theirs = await _service.GetMessagesAsync(joiner, channel.Id, 1, 20, Ct);
        Assert.Equal(["new"], theirs!.Messages.Select(m => m.Message.Body));
        Assert.Equal(1, theirs.TotalCount);
        Assert.Equal(1, await _service.UnreadCountAsync(joiner, Ct));
        Assert.Equal(1, await _service.MarkReadAsync(joiner, channel.Id, Ct));

        var all = await _service.GetMessagesAsync(leader, channel.Id, 1, 20, Ct);
        Assert.Equal(2, all!.TotalCount);

        await GuildConversations.RemoveMemberAsync(_db, guild.Id, joiner, Ct);
        await _db.SaveChangesAsync(Ct);
        Assert.Null(await _service.GetMessagesAsync(joiner, channel.Id, 1, 20, Ct));
        Assert.Equal(0, await _service.UnreadCountAsync(joiner, Ct));
    }

    private async Task<(GuildEntity Guild, ConversationEntity Channel)> GuildChannelAsync(Guid leader)
    {
        var world = new WorldEntity { Name = $"w-{Guid.CreateVersion7():N}" };
        _db.Worlds.Add(world);
        var guild = new GuildEntity { WorldId = world.Id, Name = "Hird", Tag = "HRD", CreatedAt = T0 };
        _db.Guilds.Add(guild);
        var channel = GuildConversations.AddChannel(_db, guild, leader, T0);
        await _db.SaveChangesAsync(Ct);
        return (guild, channel);
    }

    [Fact]
    public async Task A_joiner_never_sees_messages_even_when_the_channels_last_message_id_lags()
    {
        var leader = await UserAsync("leader");
        var joiner = await UserAsync("joiner");
        var (guild, channel) = await GuildChannelAsync(leader);
        await SendAsync(leader, channel.Id, "old");

        // Sends that commit out of order can leave LastMessageId behind the newest message.
        await _db.Conversations.Where(c => c.Id == channel.Id).ExecuteUpdateAsync(s => s.SetProperty(c => c.LastMessageId, (Guid?)null), Ct);
        await GuildConversations.AddMemberAsync(_db, guild.Id, joiner, T0, Ct);
        await _db.SaveChangesAsync(Ct);

        Assert.Empty((await _service.GetMessagesAsync(joiner, channel.Id, 1, 20, Ct))!.Messages);
        Assert.Equal(0, await _service.UnreadCountAsync(joiner, Ct));
    }

    [Fact]
    public async Task The_last_message_id_and_the_read_cursor_only_move_forward()
    {
        var a = await UserAsync("a");
        var b = await UserAsync("b");
        var id = await DirectAsync(a, b);
        var sent = (await SendAsync(a, id, "one")).Message!;
        var future = Guid.CreateVersion7(T0.AddYears(5));

        await _db.Conversations.Where(c => c.Id == id).ExecuteUpdateAsync(s => s.SetProperty(c => c.LastMessageId, (Guid?)future), Ct);
        await SendAsync(a, id, "two");
        Assert.Equal(future, (await _db.Conversations.AsNoTracking().SingleAsync(c => c.Id == id, Ct)).LastMessageId);

        await _db.ConversationMembers.Where(m => m.ConversationId == id && m.UserId == b)
            .ExecuteUpdateAsync(s => s.SetProperty(m => m.LastReadMessageId, (Guid?)future), Ct);
        await _service.MarkReadAsync(b, id, Ct);
        Assert.Equal(future, (await _db.ConversationMembers.AsNoTracking().SingleAsync(m => m.ConversationId == id && m.UserId == b, Ct)).LastReadMessageId);
        Assert.NotEqual(sent.Id, future);
    }

    [Fact]
    public async Task Adding_a_member_to_a_guild_without_a_channel_creates_the_channel()
    {
        var leader = await UserAsync("leader");
        var world = new WorldEntity { Name = "w" };
        _db.Worlds.Add(world);
        var guild = new GuildEntity { WorldId = world.Id, Name = "Hird", Tag = "HRD", CreatedAt = T0 };
        _db.Guilds.Add(guild);
        await _db.SaveChangesAsync(Ct);

        await GuildConversations.AddMemberAsync(_db, guild.Id, leader, T0, Ct);
        await _db.SaveChangesAsync(Ct);

        var channel = await _db.Conversations.Include(c => c.Members).SingleAsync(c => c.GuildId == guild.Id, Ct);
        Assert.Equal(ConversationKind.Guild, channel.Kind);
        Assert.Equal(leader, Assert.Single(channel.Members).UserId);
    }
}
