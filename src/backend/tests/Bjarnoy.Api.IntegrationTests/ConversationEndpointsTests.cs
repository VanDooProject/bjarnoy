using System.Net;
using System.Text.Json;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.ApiKeys;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// Direct, group and guild conversations through the real HTTP stack: who may read and write (current members only), the
/// read cursor, the guild channel's lifecycle and from-joining-on rule, message reports and shared reports.
/// </summary>
public sealed class ConversationEndpointsTests : IAsyncLifetime
{
    private readonly ApiFixture _fixture = new();
    private ConversationTestKit _kit = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        await _fixture.InitializeAsync();
        _kit = new ConversationTestKit(_fixture.Factory);
    }

    public async ValueTask DisposeAsync() => await _fixture.DisposeAsync();

    // ── Direct ────────────────────────────────────────────────────────────────

    [Fact]
    public async Task Opening_a_direct_chat_creates_it_once_for_the_pair_whoever_opens_it()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();

        using var clientA = _kit.As(a);
        var created = await clientA.PostJsonAsync("/api/v1/conversations/direct", new CreateDirectConversationRequest(b.Id), Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var first = await created.ReadStrictAsync<ConversationItemResponse>(Ct);

        using var clientB = _kit.As(b);
        var again = await clientB.PostJsonAsync("/api/v1/conversations/direct", new CreateDirectConversationRequest(a.Id), Ct);
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        var second = await again.ReadStrictAsync<ConversationItemResponse>(Ct);

        Assert.Equal(first.Id, second.Id);
        Assert.Equal("direct", first.Kind);
        Assert.Equal(b.Id, first.OtherUser!.Id);
        Assert.Equal(a.Id, second.OtherUser!.Id);
        Assert.Equal(2, first.MemberCount);
    }

    [Fact]
    public async Task A_direct_chat_with_yourself_is_refused_and_with_an_unknown_player_is_not_found()
    {
        var a = await _kit.PlayerAsync();
        using var client = _kit.As(a);

        var self = await client.PostJsonAsync("/api/v1/conversations/direct", new CreateDirectConversationRequest(a.Id), Ct);
        var unknown = await client.PostJsonAsync("/api/v1/conversations/direct", new CreateDirectConversationRequest(Guid.CreateVersion7()), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, self.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
    }

    [Fact]
    public async Task Only_a_current_member_can_read_write_mark_read_or_leave_a_conversation()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();
        var outsider = await _kit.PlayerAsync();
        var conversation = await _kit.OpenDirectAsync(a, b);
        var message = await _kit.SendAsync(a, conversation.Id, "hello");

        using var client = _kit.As(outsider);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/conversations/{conversation.Id}", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/v1/conversations/{conversation.Id}/messages", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostJsonAsync(
            $"/api/v1/conversations/{conversation.Id}/messages", new SendConversationMessageRequest("hi"), Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsync($"/api/v1/conversations/{conversation.Id}/read", null, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync($"/api/v1/conversations/{conversation.Id}/members/me", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(
            $"/api/v1/conversations/{conversation.Id}/attachments/{Guid.CreateVersion7()}", Ct)).StatusCode);
        Assert.Empty(await _kit.ListAsync(outsider));
        Assert.Equal(message.Id, (await _kit.MessagesAsync(b, conversation.Id)).Single().Id);
    }

    [Fact]
    public async Task Unread_counts_follow_the_read_cursor_and_never_count_your_own_messages()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();
        var conversation = await _kit.OpenDirectAsync(a, b);

        await _kit.SendAsync(a, conversation.Id, "one");
        await _kit.SendAsync(a, conversation.Id, "two");

        Assert.Equal(0, await _kit.UnreadAsync(a));
        Assert.Equal(2, await _kit.UnreadAsync(b));
        var item = Assert.Single(await _kit.ListAsync(b));
        Assert.Equal(2, item.UnreadCount);
        Assert.Equal("two", item.LastMessage!.BodyPreview);
        Assert.Equal(0, Assert.Single(await _kit.ListAsync(a)).UnreadCount);

        Assert.Equal(2, await _kit.MarkReadAsync(b, conversation.Id));
        Assert.Equal(0, await _kit.UnreadAsync(b));
        Assert.Equal(0, await _kit.MarkReadAsync(b, conversation.Id));

        await _kit.SendAsync(a, conversation.Id, "three");
        Assert.Equal(1, await _kit.UnreadAsync(b));
        Assert.Equal(["three", "two", "one"], (await _kit.MessagesAsync(b, conversation.Id)).Select(m => m.Body));
    }

    [Fact]
    public async Task The_list_puts_the_conversation_with_the_newest_message_first()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();
        var c = await _kit.PlayerAsync();
        var withB = await _kit.OpenDirectAsync(a, b);
        var withC = await _kit.OpenDirectAsync(a, c);
        await _kit.SendAsync(a, withB.Id, "to b");
        await _kit.SendAsync(a, withC.Id, "to c");

        Assert.Equal([withC.Id, withB.Id], (await _kit.ListAsync(a)).Select(i => i.Id));

        await _kit.SendAsync(b, withB.Id, "reply");
        Assert.Equal([withB.Id, withC.Id], (await _kit.ListAsync(a)).Select(i => i.Id));
    }

    [Fact]
    public async Task A_message_needs_text_or_a_report()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();
        var conversation = await _kit.OpenDirectAsync(a, b);

        using var client = _kit.As(a);
        var empty = await client.PostJsonAsync(
            $"/api/v1/conversations/{conversation.Id}/messages", new SendConversationMessageRequest(string.Empty), Ct);
        var tooLong = await client.PostJsonAsync(
            $"/api/v1/conversations/{conversation.Id}/messages", new SendConversationMessageRequest(new string('x', 2001)), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, empty.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
    }

    // ── Read receipts ─────────────────────────────────────────────────────────

    [Fact]
    public async Task A_direct_read_receipt_is_visible_to_the_sender_only_when_both_are_in_the_same_guild()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();
        var c = await _kit.PlayerAsync();
        var inGuild = await _kit.OpenDirectAsync(a, b);
        var apart = await _kit.OpenDirectAsync(a, c);
        await _kit.PutInSameGuildAsync(a.Id, b.Id);
        await _kit.PutInSameGuildAsync(c.Id);
        await _kit.SendAsync(a, inGuild.Id, "hi b");
        await _kit.SendAsync(a, apart.Id, "hi c");

        var before = Assert.Single(await _kit.MessagesAsync(a, inGuild.Id));
        Assert.True(before.ReadReceiptVisible);
        Assert.Null(before.ReadAt);

        await _kit.MarkReadAsync(b, inGuild.Id);
        await _kit.MarkReadAsync(c, apart.Id);

        var visible = Assert.Single(await _kit.MessagesAsync(a, inGuild.Id));
        Assert.True(visible.ReadReceiptVisible);
        Assert.NotNull(visible.ReadAt);
        // c is in a guild too, just not the same one.

        var hidden = Assert.Single(await _kit.MessagesAsync(a, apart.Id));
        Assert.False(hidden.ReadReceiptVisible);
        Assert.Null(hidden.ReadAt);

        // The reader's own copy never shows a read time.
        var theirs = Assert.Single(await _kit.MessagesAsync(b, inGuild.Id));
        Assert.False(theirs.ReadReceiptVisible);
        Assert.Null(theirs.ReadAt);
    }

    // ── Groups ────────────────────────────────────────────────────────────────

    private async Task<(HttpResponseMessage Response, ConversationItemResponse? Group)> CreateGroupAsync(
        ChatPlayer creator, string name, params Guid[] members)
    {
        using var client = _kit.As(creator);
        var response = await client.PostJsonAsync("/api/v1/conversations/groups", new CreateGroupConversationRequest(name, members), Ct);
        return (response, response.IsSuccessStatusCode ? await response.ReadStrictAsync<ConversationItemResponse>(Ct) : null);
    }

    [Fact]
    public async Task A_group_has_a_name_and_the_creator_as_a_member()
    {
        var (a, _, others) = await _kit.GuildCircleAsync(2);
        var (b, c) = (others[0], others[1]);

        var (response, group) = await CreateGroupAsync(a, "  Raiders  ", b.Id, c.Id);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal("group", group!.Kind);
        Assert.Equal("Raiders", group.Name);
        Assert.Equal(3, group.MemberCount);
        Assert.Equal(new[] { a.Id, b.Id, c.Id }.Order(), group.Members!.Select(m => m.Id).Order());
        Assert.Equal(2, group.MembersPreview.Count);
        Assert.DoesNotContain(group.MembersPreview, m => m.Id == a.Id);
        Assert.Contains(group.Id, (await _kit.ListAsync(c)).Select(i => i.Id));
    }

    [Fact]
    public async Task Creating_a_group_with_the_member_set_of_one_the_creator_is_in_returns_that_group()
    {
        var (a, _, others) = await _kit.GuildCircleAsync(3);
        var (b, c, d) = (others[0], others[1], others[2]);
        var (_, original) = await CreateGroupAsync(a, "First", b.Id, c.Id);

        // Another order, a duplicate, the creator listed again and another name: still the same set.
        var (response, again) = await CreateGroupAsync(a, "Second", c.Id, b.Id, c.Id, a.Id);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(original!.Id, again!.Id);
        Assert.Equal("First", again.Name);

        // Any member creating it gets the same group; another set is a new group.
        var (_, fromB) = await CreateGroupAsync(b, "Third", a.Id, c.Id);
        var (_, smaller) = await CreateGroupAsync(a, "First", b.Id);
        var (_, withD) = await CreateGroupAsync(a, "First", b.Id, c.Id, d.Id);
        Assert.Equal(original.Id, fromB!.Id);
        Assert.NotEqual(original.Id, smaller!.Id);
        Assert.NotEqual(original.Id, withD!.Id);
    }

    [Fact]
    public async Task A_group_holds_at_most_twenty_players_and_needs_one_other()
    {
        var (creator, _, others) = await _kit.GuildCircleAsync(20);
        var ids = others.Select(o => o.Id).ToArray();

        var (nineteen, group) = await CreateGroupAsync(creator, "Twenty", [.. ids.Take(19)]);
        Assert.Equal(HttpStatusCode.Created, nineteen.StatusCode);
        Assert.Equal(20, group!.MemberCount);

        Assert.Equal(HttpStatusCode.BadRequest, (await CreateGroupAsync(creator, "TwentyOne", ids)).Response.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateGroupAsync(creator, "Alone")).Response.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateGroupAsync(creator, "Self", creator.Id)).Response.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateGroupAsync(creator, "   ", ids[0])).Response.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateGroupAsync(creator, new string('x', 41), ids[0])).Response.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await CreateGroupAsync(creator, "Ghost", Guid.CreateVersion7())).Response.StatusCode);
    }

    [Fact]
    public async Task A_player_in_no_guild_cannot_start_a_group()
    {
        var (_, _, members) = await _kit.GuildCircleAsync(1);
        var guildless = await _kit.PlayerAsync();

        var (response, _) = await CreateGroupAsync(guildless, "Crew", members[0].Id);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        var problem = await response.ReadStrictAsync<Microsoft.AspNetCore.Mvc.ProblemDetails>(Ct);
        Assert.Equal("You need to be in a guild to start a group.", problem.Title);
        Assert.Empty(await _kit.ListAsync(guildless));
    }

    [Fact]
    public async Task A_group_may_hold_members_of_the_creators_guild_and_of_guilds_with_an_active_treaty_either_way()
    {
        var (creator, guild, ownGuild) = await _kit.GuildCircleAsync(1);
        var (_, proposedBy, proposers) = await _kit.GuildCircleAsync(1);
        var (_, proposedTo, targets) = await _kit.GuildCircleAsync(1);
        await _kit.AddTreatyAsync(proposedBy.Id, guild.Id, PeaceTreatyStatus.Active);
        await _kit.AddTreatyAsync(guild.Id, proposedTo.Id, PeaceTreatyStatus.Active);

        var (response, group) = await CreateGroupAsync(creator, "Allies", ownGuild[0].Id, proposers[0].Id, targets[0].Id);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(4, group!.MemberCount);
    }

    [Theory]
    [InlineData(PeaceTreatyStatus.Proposed)]
    [InlineData(PeaceTreatyStatus.Rejected)]
    [InlineData(PeaceTreatyStatus.Withdrawn)]
    [InlineData(PeaceTreatyStatus.Broken)]
    public async Task A_treaty_that_is_not_active_does_not_allow_the_other_guilds_members(PeaceTreatyStatus status)
    {
        var (creator, guild, ownGuild) = await _kit.GuildCircleAsync(1);
        var (_, other, strangers) = await _kit.GuildCircleAsync(1);
        await _kit.AddTreatyAsync(guild.Id, other.Id, status);

        var (response, _) = await CreateGroupAsync(creator, "Crew", ownGuild[0].Id, strangers[0].Id);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.ReadStrictAsync<Microsoft.AspNetCore.Mvc.ProblemDetails>(Ct);
        Assert.Equal([strangers[0].Id], ((JsonElement)problem.Extensions["userIds"]!).EnumerateArray().Select(e => e.GetGuid()));
        Assert.Empty(await _kit.ListAsync(strangers[0]));
    }

    [Fact]
    public async Task A_group_with_players_outside_the_creators_guilds_is_refused_naming_each_of_them()
    {
        var (creator, _, ownGuild) = await _kit.GuildCircleAsync(1);
        var (_, _, strangers) = await _kit.GuildCircleAsync(1);
        var guildless = await _kit.PlayerAsync();

        var (response, _) = await CreateGroupAsync(creator, "Crew", ownGuild[0].Id, strangers[0].Id, guildless.Id);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.ReadStrictAsync<Microsoft.AspNetCore.Mvc.ProblemDetails>(Ct);
        // The ids are in the extension for the client to name them, not in the text a person might read.
        Assert.Null(problem.Detail);
        var ids = ((JsonElement)problem.Extensions["userIds"]!).EnumerateArray().Select(e => e.GetGuid()).Order();
        Assert.Equal(new[] { strangers[0].Id, guildless.Id }.Order(), ids);
    }

    [Fact]
    public async Task Group_candidates_are_the_players_of_the_own_and_the_allied_guilds_with_their_guild_tag_and_not_the_caller()
    {
        var (creator, guild, ownGuild) = await _kit.GuildCircleAsync(1);
        var (_, allied, alliedMembers) = await _kit.GuildCircleAsync(1);
        var (_, broken, brokenMembers) = await _kit.GuildCircleAsync(1);
        var (_, _, strangers) = await _kit.GuildCircleAsync(1);
        await _kit.AddTreatyAsync(allied.Id, guild.Id, PeaceTreatyStatus.Active);
        await _kit.AddTreatyAsync(guild.Id, broken.Id, PeaceTreatyStatus.Broken);

        using var client = _kit.As(creator);
        var response = await client.GetAsync("/api/v1/conversations/group-candidates", Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var candidates = await response.ReadStrictAsync<List<GroupCandidateResponse>>(Ct);
        var ids = candidates.Select(c => c.Id).ToHashSet();
        Assert.Contains(ownGuild[0].Id, ids);
        Assert.Contains(alliedMembers[0].Id, ids);
        Assert.DoesNotContain(brokenMembers[0].Id, ids);
        Assert.DoesNotContain(strangers[0].Id, ids);
        Assert.DoesNotContain(creator.Id, ids);
        Assert.Equal(guild.Tag, candidates.Single(c => c.Id == ownGuild[0].Id).GuildTag);
        Assert.Equal(allied.Tag, candidates.Single(c => c.Id == alliedMembers[0].Id).GuildTag);
    }

    [Fact]
    public async Task Group_candidates_are_refused_with_403_for_a_player_in_no_guild()
    {
        var loner = await _kit.PlayerAsync();
        using var client = _kit.As(loner);
        var response = await client.GetAsync("/api/v1/conversations/group-candidates", Ct);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task A_direct_chat_nobody_has_written_in_is_listed_for_its_creator_only_until_the_first_message()
    {
        var a = await _kit.PlayerAsync();
        var b = await _kit.PlayerAsync();
        var chat = await _kit.OpenDirectAsync(a, b);

        Assert.Contains(await _kit.ListAsync(a), c => c.Id == chat.Id);
        Assert.DoesNotContain(await _kit.ListAsync(b), c => c.Id == chat.Id);

        await _kit.SendAsync(a, chat.Id, "hi");

        Assert.Contains(await _kit.ListAsync(b), c => c.Id == chat.Id);
    }

    [Fact]
    public async Task Leaving_the_guild_or_losing_the_treaty_later_does_not_take_anyone_out_of_a_group()
    {
        var (creator, guild, ownGuild) = await _kit.GuildCircleAsync(1);
        var (_, other, allies) = await _kit.GuildCircleAsync(1);
        await _kit.AddTreatyAsync(guild.Id, other.Id, PeaceTreatyStatus.Active);
        var (_, group) = await CreateGroupAsync(creator, "Allies", ownGuild[0].Id, allies[0].Id);

        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.GuildPeaceTreaties.RemoveRange(db.GuildPeaceTreaties);
            db.GuildMemberships.RemoveRange(db.GuildMemberships.Where(m => m.UserId == ownGuild[0].Id));
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal(3, (await _kit.ListAsync(allies[0])).Single().MemberCount);
        await _kit.SendAsync(ownGuild[0], group!.Id, "still here");
        Assert.Equal(["still here"], (await _kit.MessagesAsync(allies[0], group.Id)).Select(m => m.Body));
    }

    [Fact]
    public async Task A_member_can_leave_a_group_and_then_loses_all_access_while_the_others_keep_it()
    {
        var (a, _, others) = await _kit.GuildCircleAsync(2);
        var (b, c) = (others[0], others[1]);
        var (_, group) = await CreateGroupAsync(a, "Crew", b.Id, c.Id);
        await _kit.SendAsync(a, group!.Id, "before");

        using (var client = _kit.As(b))
        {
            Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/v1/conversations/{group.Id}/members/me", Ct)).StatusCode);
        }

        Assert.Equal(HttpStatusCode.NotFound, await _kit.StatusOfGetAsync(b, $"/api/v1/conversations/{group.Id}/messages"));
        Assert.Empty(await _kit.ListAsync(b));
        Assert.Equal(0, await _kit.UnreadAsync(b));
        Assert.Equal(2, (await _kit.ListAsync(c)).Single().MemberCount);

        // The leaver is no longer "currently in" the group, so the same set makes a new one.
        var (response, fresh) = await CreateGroupAsync(a, "Crew", b.Id, c.Id);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.NotEqual(group.Id, fresh!.Id);
    }

    [Fact]
    public async Task A_group_everyone_has_left_stays_invisible_and_direct_chats_cannot_be_left()
    {
        var (a, _, others) = await _kit.GuildCircleAsync(1);
        var b = others[0];
        var (_, group) = await CreateGroupAsync(a, "Pair", b.Id);
        var direct = await _kit.OpenDirectAsync(a, b);

        foreach (var player in new[] { a, b })
        {
            using var client = _kit.As(player);
            Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/v1/conversations/{group!.Id}/members/me", Ct)).StatusCode);
        }

        Assert.DoesNotContain(group!.Id, (await _kit.ListAsync(a)).Select(i => i.Id));
        Assert.Contains(direct.Id, (await _kit.ListAsync(a)).Select(i => i.Id));

        using var leaver = _kit.As(a);
        Assert.Equal(HttpStatusCode.BadRequest, (await leaver.DeleteAsync($"/api/v1/conversations/{direct.Id}/members/me", Ct)).StatusCode);
    }

    // ── Guild channel ─────────────────────────────────────────────────────────

    private async Task<(Guid WorldId, ChatPlayer Leader, GuildResponse Guild, Guid ChannelId)> GuildWithChannelAsync()
    {
        var worldId = await _kit.NewWorldAsync();
        var leader = await _kit.PlayerWithRealmAsync(worldId);
        var guild = await _kit.FoundGuildAsync(leader, worldId);
        var item = Assert.Single(await _kit.ListAsync(leader));
        return (worldId, leader, guild, item.Id);
    }

    [Fact]
    public async Task Founding_a_guild_creates_its_channel_with_the_founder_as_the_only_member()
    {
        var (_, leader, guild, channelId) = await GuildWithChannelAsync();

        using var client = _kit.As(leader);
        var channel = await (await client.GetAsync($"/api/v1/conversations/{channelId}", Ct)).ReadStrictAsync<ConversationItemResponse>(Ct);

        Assert.Equal("guild", channel.Kind);
        Assert.Equal(guild.Id, channel.Guild!.Id);
        Assert.Equal(guild.Name, channel.Guild.Name);
        Assert.Equal(guild.Tag, channel.Guild.Tag);
        Assert.Equal(1, channel.MemberCount);
        Assert.Null(channel.Name);
    }

    [Fact]
    public async Task A_guild_member_sees_only_the_messages_sent_from_joining_on()
    {
        var (worldId, leader, guild, channelId) = await GuildWithChannelAsync();
        await _kit.SendAsync(leader, channelId, "old news");

        var joiner = await _kit.PlayerWithRealmAsync(worldId);
        await _kit.JoinGuildAsync(joiner, guild.Id);

        var item = Assert.Single(await _kit.ListAsync(joiner));
        Assert.Equal(channelId, item.Id);
        Assert.Equal(2, item.MemberCount);
        Assert.Null(item.LastMessage);
        Assert.Equal(0, item.UnreadCount);
        Assert.Empty(await _kit.MessagesAsync(joiner, channelId));
        Assert.Equal(0, await _kit.UnreadAsync(joiner));
        Assert.Equal(0, await _kit.MarkReadAsync(joiner, channelId));

        await _kit.SendAsync(leader, channelId, "welcome");
        await _kit.SendAsync(joiner, channelId, "thanks");

        Assert.Equal(["thanks", "welcome"], (await _kit.MessagesAsync(joiner, channelId)).Select(m => m.Body));
        Assert.Equal(["thanks", "welcome", "old news"], (await _kit.MessagesAsync(leader, channelId)).Select(m => m.Body));
        Assert.Equal(1, await _kit.UnreadAsync(joiner));
        Assert.Equal("thanks", Assert.Single(await _kit.ListAsync(joiner)).LastMessage!.BodyPreview);
    }

    [Fact]
    public async Task Leaving_or_being_kicked_from_the_guild_ends_all_access_and_a_rejoin_starts_afresh()
    {
        var (worldId, leader, guild, channelId) = await GuildWithChannelAsync();
        var leaving = await _kit.PlayerWithRealmAsync(worldId);
        var kicked = await _kit.PlayerWithRealmAsync(worldId);
        await _kit.JoinGuildAsync(leaving, guild.Id);
        await _kit.JoinGuildAsync(kicked, guild.Id);
        await _kit.SendAsync(leader, channelId, "while you were here");

        using (var client = _kit.As(leaving))
        {
            Assert.Equal(HttpStatusCode.OK, (await client.PostJsonAsync($"/api/v1/guilds/{guild.Id}/leave", new { }, Ct)).StatusCode);
        }

        using (var client = _kit.As(leader))
        {
            Assert.Equal(HttpStatusCode.OK, (await client.PostJsonAsync(
                $"/api/v1/guilds/{guild.Id}/members/{kicked.Id}/kick", new { }, Ct)).StatusCode);
        }

        foreach (var gone in new[] { leaving, kicked })
        {
            Assert.Empty(await _kit.ListAsync(gone));
            Assert.Equal(HttpStatusCode.NotFound, await _kit.StatusOfGetAsync(gone, $"/api/v1/conversations/{channelId}/messages"));
            Assert.Equal(0, await _kit.UnreadAsync(gone));
        }

        Assert.Equal(1, (await _kit.ListAsync(leader)).Single().MemberCount);

        await _kit.JoinGuildAsync(leaving, guild.Id);
        Assert.Empty(await _kit.MessagesAsync(leaving, channelId));
    }

    [Fact]
    public async Task Disbanding_the_guild_removes_the_last_member_from_the_channel_and_a_channel_cannot_be_left()
    {
        var (_, leader, guild, channelId) = await GuildWithChannelAsync();

        using var client = _kit.As(leader);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.DeleteAsync($"/api/v1/conversations/{channelId}/members/me", Ct)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await client.PostJsonAsync($"/api/v1/guilds/{guild.Id}/leave", new { }, Ct)).StatusCode);

        Assert.Empty(await _kit.ListAsync(leader));
        Assert.Equal(HttpStatusCode.NotFound, await _kit.StatusOfGetAsync(leader, $"/api/v1/conversations/{channelId}"));
    }

    [Fact]
    public async Task Every_guild_has_its_own_channel()
    {
        var (_, _, _, first) = await GuildWithChannelAsync();
        var (_, other, _, second) = await GuildWithChannelAsync();

        Assert.NotEqual(first, second);
        Assert.Equal(HttpStatusCode.NotFound, await _kit.StatusOfGetAsync(other, $"/api/v1/conversations/{first}"));
    }

    // ── Reporting a message ───────────────────────────────────────────────────

    private async Task<HttpStatusCode> ReportAsync(ChatPlayer who, Guid messageId)
    {
        using var client = _kit.As(who);
        return (await client.PostJsonAsync($"/api/v1/messages/{messageId}/report", new ReportMessageRequest("rude"), Ct)).StatusCode;
    }

    [Fact]
    public async Task A_message_can_be_reported_by_current_members_of_its_conversation_only()
    {
        var (a, _, others) = await _kit.GuildCircleAsync(2);
        var (b, c) = (others[0], others[1]);
        var outsider = await _kit.PlayerAsync();
        var (_, group) = await CreateGroupAsync(a, "Crew", b.Id, c.Id);
        var message = await _kit.SendAsync(a, group!.Id, "insult");

        Assert.Equal(HttpStatusCode.Created, await ReportAsync(b, message.Id));
        Assert.Equal(HttpStatusCode.OK, await ReportAsync(b, message.Id));
        Assert.Equal(HttpStatusCode.NotFound, await ReportAsync(outsider, message.Id));

        using (var client = _kit.As(c))
        {
            await client.DeleteAsync($"/api/v1/conversations/{group.Id}/members/me", Ct);
        }

        Assert.Equal(HttpStatusCode.NotFound, await ReportAsync(c, message.Id));
        Assert.Equal(HttpStatusCode.NotFound, await ReportAsync(a, Guid.CreateVersion7()));
    }

    [Fact]
    public async Task A_guild_member_cannot_report_a_message_sent_before_joining()
    {
        var (worldId, leader, guild, channelId) = await GuildWithChannelAsync();
        var before = await _kit.SendAsync(leader, channelId, "before");
        var joiner = await _kit.PlayerWithRealmAsync(worldId);
        await _kit.JoinGuildAsync(joiner, guild.Id);
        var after = await _kit.SendAsync(leader, channelId, "after");

        Assert.Equal(HttpStatusCode.NotFound, await ReportAsync(joiner, before.Id));
        Assert.Equal(HttpStatusCode.Created, await ReportAsync(joiner, after.Id));
    }

    // ── Shared reports ────────────────────────────────────────────────────────

    private async Task<(Guid WorldId, ChatPlayer Sharer, ChatPlayer Foe, ChatPlayer Friend, Guid ChatId)> SharingSetupAsync()
    {
        var worldId = await _kit.NewWorldAsync();
        var sharer = await _kit.PlayerWithRealmAsync(worldId);
        var foe = await _kit.PlayerWithRealmAsync(worldId);
        var friend = await _kit.PlayerAsync();
        var chat = await _kit.OpenDirectAsync(sharer, friend);
        return (worldId, sharer, foe, friend, chat.Id);
    }

    [Fact]
    public async Task A_player_can_only_share_a_report_they_are_a_party_to()
    {
        var (worldId, sharer, foe, _, chatId) = await SharingSetupAsync();
        var uninvolved = await _kit.PlayerWithRealmAsync(worldId);
        var report = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);

        using var client = _kit.As(uninvolved);
        var chatWithSomeone = await _kit.OpenDirectAsync(uninvolved, sharer);
        var refused = await client.PostJsonAsync(
            $"/api/v1/conversations/{chatWithSomeone.Id}/messages",
            new SendConversationMessageRequest(null, [new ShareReportRequest(worldId, "battle", report)]), Ct);
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);

        // Wrong kind or wrong world is not the same report.
        using var own = _kit.As(sharer);
        foreach (var share in new[]
        {
            new ShareReportRequest(worldId, "trade", report),
            new ShareReportRequest(worldId, "nonsense", report),
            new ShareReportRequest(Guid.CreateVersion7(), "battle", report),
            new ShareReportRequest(worldId, "battle", Guid.CreateVersion7()),
        })
        {
            var response = await own.PostJsonAsync(
                $"/api/v1/conversations/{chatId}/messages", new SendConversationMessageRequest("look", [share]), Ct);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }

        Assert.Empty(await _kit.MessagesAsync(sharer, chatId));
    }

    [Fact]
    public async Task A_preview_answers_with_the_same_cards_the_sent_message_shows_and_saves_nothing()
    {
        var (worldId, sharer, foe, _, chatId) = await SharingSetupAsync();
        var battle = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);
        var trade = await _kit.PlantTradeAsync(worldId, sharer.OwnerId!, foe.OwnerId!);
        var shares = new[] { new ShareReportRequest(worldId, "battle", battle), new ShareReportRequest(worldId, "trade", trade) };

        using var client = _kit.As(sharer);
        var preview = await client.PostJsonAsync("/api/v1/conversations/report-previews", new PreviewReportsRequest(shares), Ct);
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var cards = await preview.ReadStrictAsync<List<ReportAttachmentSummary>>(Ct);
        Assert.Empty(await _kit.MessagesAsync(sharer, chatId));

        var sent = await _kit.SendAsync(sharer, chatId, null, shares);

        // One summary builder: the preview is the sent cards in order, bar the ids the attachments get when stored.
        Assert.Equal(sent.Attachments.Count, cards.Count);
        for (var i = 0; i < cards.Count; i++)
        {
            // Records with lists compare by reference, so compare what goes over the wire.
            Assert.Equal(
                JsonSerializer.Serialize(sent.Attachments[i] with { AttachmentId = Guid.Empty }),
                JsonSerializer.Serialize(cards[i] with { AttachmentId = Guid.Empty }));
        }
    }

    [Fact]
    public async Task A_preview_needs_a_party_to_each_report_a_known_kind_and_at_most_ten_reports()
    {
        var (worldId, sharer, foe, _, _) = await SharingSetupAsync();
        var uninvolved = await _kit.PlayerWithRealmAsync(worldId);
        var report = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);

        using var stranger = _kit.As(uninvolved);
        Assert.Equal(HttpStatusCode.BadRequest, (await stranger.PostJsonAsync(
            "/api/v1/conversations/report-previews", new PreviewReportsRequest([new ShareReportRequest(worldId, "battle", report)]), Ct)).StatusCode);

        using var own = _kit.As(sharer);
        Assert.Equal(HttpStatusCode.BadRequest, (await own.PostJsonAsync(
            "/api/v1/conversations/report-previews", new PreviewReportsRequest([new ShareReportRequest(worldId, "nonsense", report)]), Ct)).StatusCode);
        var eleven = Enumerable.Range(0, 11).Select(_ => new ShareReportRequest(worldId, "battle", report)).ToList();
        Assert.Equal(HttpStatusCode.BadRequest, (await own.PostJsonAsync(
            "/api/v1/conversations/report-previews", new PreviewReportsRequest(eleven), Ct)).StatusCode);
    }

    [Fact]
    public async Task A_preview_needs_the_reports_own_api_key_feature_like_sharing_does()
    {
        var (worldId, sharer, foe, _, _) = await SharingSetupAsync();
        var report = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);
        var harness = new ApiKeyHarness(_fixture.Factory);
        var (admin, _, _) = await harness.CreateAdminAsync();
        var chatOnly = await harness.CreateKeyAsync(admin, ApiKeyHarness.Features(("chat", ApiKeyAccess.ReadWrite)), ownerUserId: sharer.Id);
        var withArmies = await harness.CreateKeyAsync(
            admin, ApiKeyHarness.Features(("chat", ApiKeyAccess.ReadWrite), ("armies", ApiKeyAccess.Read)), ownerUserId: sharer.Id);
        var body = new PreviewReportsRequest([new ShareReportRequest(worldId, "battle", report)]);

        using (var narrow = harness.KeyClient(chatOnly.Token))
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await narrow.PostJsonAsync("/api/v1/conversations/report-previews", body, Ct)).StatusCode);
        }

        using var wide = harness.KeyClient(withArmies.Token);
        Assert.Equal(HttpStatusCode.OK, (await wide.PostJsonAsync("/api/v1/conversations/report-previews", body, Ct)).StatusCode);
    }

    [Fact]
    public async Task A_recipient_who_is_no_party_reads_the_shared_report_from_the_sharers_side()
    {
        var (worldId, sharer, foe, friend, chatId) = await SharingSetupAsync();
        var report = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);

        var sent = await _kit.SendAsync(sharer, chatId, null, new ShareReportRequest(worldId, "battle", report));
        Assert.Equal(string.Empty, sent.Body);
        var card = Assert.Single(sent.Attachments);
        Assert.Equal("battle", card.Kind);
        Assert.Equal(report, card.ReportId);
        Assert.Equal(worldId, card.WorldId);
        Assert.Equal("victory", card.Outcome);
        Assert.Equal("attack", card.Mission);

        var listed = Assert.Single(await _kit.MessagesAsync(friend, chatId));
        Assert.Equal(card.AttachmentId, Assert.Single(listed.Attachments).AttachmentId);
        Assert.Equal(1, Assert.Single(await _kit.ListAsync(friend)).LastMessage!.AttachmentCount);

        // The recipient has no realm in the report's world side at all, yet reads it, with the sharer as "you".
        using var client = _kit.As(friend);
        var response = await client.GetAsync($"/api/v1/conversations/{chatId}/attachments/{card.AttachmentId}", Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var shared = await response.ReadStrictAsync<SharedReportResponse>(Ct);
        Assert.Equal("battle", shared.Kind);
        // The world the report is from, so a viewer in another world is not sent to its coordinates on their own map.
        Assert.Equal(worldId, shared.WorldId);
        // Who shared it, so a reader who is not the sharer sees their name where the report says "you".
        Assert.Equal(sharer.Id, shared.SharerUserId);
        Assert.Equal(sharer.Auth.User.DisplayName ?? sharer.Auth.User.UserName, shared.SharerName);
        var dto = ((JsonElement)shared.Report).Deserialize<BattleReportResponse>(ApiFixture.StrictJson)!;
        Assert.Equal(report, dto.Id);
        Assert.Equal("attacker", dto.ViewerSide);

        // The defender's chat shows it from the defender's side only when the defender shares it.
        var foeFriend = await _kit.PlayerAsync();
        var foeChat = await _kit.OpenDirectAsync(foe, foeFriend);
        var foeCard = Assert.Single((await _kit.SendAsync(
            foe, foeChat.Id, "they hit me", new ShareReportRequest(worldId, "battle", report))).Attachments);
        Assert.Equal("defeat", foeCard.Outcome);
    }

    [Fact]
    public async Task Only_members_of_the_conversation_can_read_its_shared_reports()
    {
        var (worldId, sharer, foe, _, chatId) = await SharingSetupAsync();
        var report = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);
        var card = Assert.Single((await _kit.SendAsync(sharer, chatId, "x", new ShareReportRequest(worldId, "battle", report))).Attachments);

        // The foe is a party to the report but not in this conversation.
        Assert.Equal(HttpStatusCode.NotFound,
            await _kit.StatusOfGetAsync(foe, $"/api/v1/conversations/{chatId}/attachments/{card.AttachmentId}"));
        // An attachment of another conversation is not found under this one.
        var other = await _kit.OpenDirectAsync(sharer, foe);
        Assert.Equal(HttpStatusCode.NotFound,
            await _kit.StatusOfGetAsync(sharer, $"/api/v1/conversations/{other.Id}/attachments/{card.AttachmentId}"));
    }

    [Fact]
    public async Task A_guild_member_cannot_open_a_report_shared_before_they_joined()
    {
        var (worldId, leader, guild, channelId) = await GuildWithChannelAsync();
        var foe = await _kit.PlayerWithRealmAsync(worldId);
        var report = await _kit.PlantBattleAsync(worldId, leader.OwnerId!, foe.OwnerId!);
        var shared = await _kit.SendAsync(leader, channelId, "see", new ShareReportRequest(worldId, "battle", report));
        var joiner = await _kit.PlayerWithRealmAsync(worldId);
        await _kit.JoinGuildAsync(joiner, guild.Id);

        var attachmentId = shared.Attachments.Single().AttachmentId;
        Assert.Equal(HttpStatusCode.NotFound, await _kit.StatusOfGetAsync(joiner, $"/api/v1/conversations/{channelId}/attachments/{attachmentId}"));
        Assert.Equal(HttpStatusCode.OK, await _kit.StatusOfGetAsync(leader, $"/api/v1/conversations/{channelId}/attachments/{attachmentId}"));
    }

    [Fact]
    public async Task A_message_carries_at_most_ten_reports_and_a_trade_report_shares_too()
    {
        var (worldId, sharer, foe, friend, chatId) = await SharingSetupAsync();
        var battle = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);
        var trade = await _kit.PlantTradeAsync(worldId, foe.OwnerId!, sharer.OwnerId!);

        using var client = _kit.As(sharer);
        var eleven = Enumerable.Range(0, 11).Select(_ => new ShareReportRequest(worldId, "battle", battle)).ToList();
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostJsonAsync(
            $"/api/v1/conversations/{chatId}/messages", new SendConversationMessageRequest("many", eleven), Ct)).StatusCode);

        var two = await _kit.SendAsync(sharer, chatId, "both", new ShareReportRequest(worldId, "battle", battle), new ShareReportRequest(worldId, "trade", trade));
        Assert.Equal(["battle", "trade"], two.Attachments.Select(a => a.Kind));
        // A trade card carries whether it was a guild trade, so it reads like the inbox row.
        Assert.Equal("trade", two.Attachments[1].Mission);

        using var reader = _kit.As(friend);
        var tradeCard = await reader.GetAsync($"/api/v1/conversations/{chatId}/attachments/{two.Attachments[1].AttachmentId}", Ct);
        var dto = ((JsonElement)(await tradeCard.ReadStrictAsync<SharedReportResponse>(Ct)).Report)
            .Deserialize<TradeReportResponse>(ApiFixture.StrictJson)!;
        Assert.Equal("acceptor", dto.ViewerSide);
    }

    // ── Review follow-ups ─────────────────────────────────────────────────────

    [Fact]
    public async Task The_conversation_list_pages_in_newest_first_order()
    {
        var a = await _kit.PlayerAsync();
        var chats = new List<ConversationItemResponse>();
        for (var i = 0; i < 3; i++)
        {
            var other = await _kit.PlayerAsync();
            var chat = await _kit.OpenDirectAsync(a, other);
            await _kit.SendAsync(a, chat.Id, $"to {i}");
            chats.Add(chat);
        }

        using var client = _kit.As(a);
        var second = await (await client.GetAsync("/api/v1/conversations?page=2&pageSize=1", Ct))
            .ReadStrictAsync<PagedConversationItemsResponse>(Ct);

        Assert.Equal([chats[1].Id], second.Items.Select(i => i.Id));
        Assert.Equal([chats[2].Id, chats[1].Id, chats[0].Id], (await _kit.ListAsync(a)).Select(i => i.Id));
    }

    [Fact]
    public async Task A_player_who_left_their_guild_cannot_start_a_group_even_with_a_set_they_already_have()
    {
        var (creator, _, members) = await _kit.GuildCircleAsync(1);
        var (_, group) = await CreateGroupAsync(creator, "Crew", members[0].Id);
        Assert.NotNull(group);

        await using (var scope = _fixture.Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.GuildMemberships.RemoveRange(db.GuildMemberships.Where(m => m.UserId == creator.Id));
            await db.SaveChangesAsync(Ct);
        }

        var (response, _) = await CreateGroupAsync(creator, "Crew", members[0].Id);
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Sharing_and_opening_a_report_need_the_reports_own_api_key_feature()
    {
        var (worldId, sharer, foe, friend, chatId) = await SharingSetupAsync();
        var report = await _kit.PlantBattleAsync(worldId, sharer.OwnerId!, foe.OwnerId!);
        var harness = new ApiKeyHarness(_fixture.Factory);
        var (admin, _, _) = await harness.CreateAdminAsync();
        var chatOnly = await harness.CreateKeyAsync(
            admin, ApiKeyHarness.Features(("chat", ApiKeyAccess.ReadWrite)), ownerUserId: sharer.Id);
        var withArmies = await harness.CreateKeyAsync(
            admin, ApiKeyHarness.Features(("chat", ApiKeyAccess.ReadWrite), ("armies", ApiKeyAccess.Read)), ownerUserId: sharer.Id);
        var share = new SendConversationMessageRequest("see", [new ShareReportRequest(worldId, "battle", report)]);

        using (var narrow = harness.KeyClient(chatOnly.Token))
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await narrow.PostJsonAsync($"/api/v1/conversations/{chatId}/messages", share, Ct)).StatusCode);
            // Plain text needs nothing more than chat.
            Assert.Equal(HttpStatusCode.Created, (await narrow.PostJsonAsync(
                $"/api/v1/conversations/{chatId}/messages", new SendConversationMessageRequest("hello"), Ct)).StatusCode);
        }

        using var wide = harness.KeyClient(withArmies.Token);
        var sent = await wide.PostJsonAsync($"/api/v1/conversations/{chatId}/messages", share, Ct);
        Assert.Equal(HttpStatusCode.Created, sent.StatusCode);
        var attachment = (await sent.ReadStrictAsync<ConversationMessageResponse>(Ct)).Attachments.Single().AttachmentId;

        var url = $"/api/v1/conversations/{chatId}/attachments/{attachment}";
        using (var narrow = harness.KeyClient(chatOnly.Token))
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await narrow.GetAsync(url, Ct)).StatusCode);
        }

        Assert.Equal(HttpStatusCode.OK, (await wide.GetAsync(url, Ct)).StatusCode);
        // The member's own login is not a key and needs nothing extra.
        Assert.Equal(HttpStatusCode.OK, await _kit.StatusOfGetAsync(friend, url));
    }
}
