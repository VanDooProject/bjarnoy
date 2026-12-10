using System.Net;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.IntegrationTests.Infrastructure;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The conversation queries (id-ordered cursors, the grouped unread counts, the guild history cut) against the provider they
/// run on in production. Skipped, not failed, without Docker — see <see cref="PostgreSqlFixture.SkipReason"/>.
/// </summary>
public sealed class ConversationsPostgreSqlTests(PostgreSqlFixture postgres) : IClassFixture<PostgreSqlFixture>
{
    private readonly PostgreSqlFixture _postgres = postgres;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private async Task<(BjarnoyApiFactory Factory, ConversationTestKit Kit)> StartAsync()
    {
        Assert.SkipWhen(_postgres.SkipReason is not null, _postgres.SkipReason ?? string.Empty);
        var factory = BjarnoyApiFactory.PostgreSql(_postgres.ConnectionString);
        await factory.MigrateAsync(Ct);
        return (factory, new ConversationTestKit(factory));
    }

    [Fact]
    public async Task Unread_counts_and_the_read_cursor_work_on_postgresql()
    {
        var (factory, kit) = await StartAsync();
        await using var _ = factory;
        var a = await kit.PlayerAsync();
        var b = await kit.PlayerAsync();
        var conversation = await kit.OpenDirectAsync(a, b);

        await kit.SendAsync(a, conversation.Id, "one");
        await kit.SendAsync(a, conversation.Id, "two");
        Assert.Equal(2, await kit.UnreadAsync(b));
        Assert.Equal(0, await kit.UnreadAsync(a));

        Assert.Equal(2, await kit.MarkReadAsync(b, conversation.Id));
        await kit.SendAsync(a, conversation.Id, "three");
        Assert.Equal(1, await kit.UnreadAsync(b));
        Assert.Equal(["three", "two", "one"], (await kit.MessagesAsync(b, conversation.Id)).Select(m => m.Body));
        Assert.Equal(conversation.Id, Assert.Single(await kit.ListAsync(b)).Id);
    }

    [Fact]
    public async Task Groups_are_reused_by_member_set_and_left_on_postgresql()
    {
        var (factory, kit) = await StartAsync();
        await using var _ = factory;
        var a = await kit.PlayerAsync();
        var b = await kit.PlayerAsync();
        var c = await kit.PlayerAsync();

        using var client = kit.As(a);
        var created = await client.PostJsonAsync("/api/v1/conversations/groups", new CreateGroupConversationRequest("Crew", [b.Id, c.Id]), Ct);
        var again = await client.PostJsonAsync("/api/v1/conversations/groups", new CreateGroupConversationRequest("Other", [c.Id, b.Id]), Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        var group = await created.ReadStrictAsync<ConversationItemResponse>(Ct);
        Assert.Equal(group.Id, (await again.ReadStrictAsync<ConversationItemResponse>(Ct)).Id);

        using var leaver = kit.As(b);
        Assert.Equal(HttpStatusCode.NoContent, (await leaver.DeleteAsync($"/api/v1/conversations/{group.Id}/members/me", Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, await kit.StatusOfGetAsync(b, $"/api/v1/conversations/{group.Id}"));
    }

    [Fact]
    public async Task A_guild_member_sees_only_messages_from_joining_on_and_shared_reports_open_on_postgresql()
    {
        var (factory, kit) = await StartAsync();
        await using var _ = factory;
        var worldId = await kit.NewWorldAsync();
        var leader = await kit.PlayerWithRealmAsync(worldId);
        var foe = await kit.PlayerWithRealmAsync(worldId);
        var guild = await kit.FoundGuildAsync(leader, worldId);
        var channel = Assert.Single(await kit.ListAsync(leader));
        var report = await kit.PlantBattleAsync(worldId, leader.OwnerId!, foe.OwnerId!);
        var before = await kit.SendAsync(leader, channel.Id, "old", new ShareReportRequest(worldId, "battle", report));

        var joiner = await kit.PlayerWithRealmAsync(worldId);
        await kit.JoinGuildAsync(joiner, guild.Id);
        await kit.SendAsync(leader, channel.Id, "new");

        Assert.Equal(["new"], (await kit.MessagesAsync(joiner, channel.Id)).Select(m => m.Body));
        Assert.Equal(1, await kit.UnreadAsync(joiner));
        Assert.Equal(HttpStatusCode.NotFound,
            await kit.StatusOfGetAsync(joiner, $"/api/v1/conversations/{channel.Id}/attachments/{before.Attachments.Single().AttachmentId}"));
        Assert.Equal(HttpStatusCode.OK,
            await kit.StatusOfGetAsync(leader, $"/api/v1/conversations/{channel.Id}/attachments/{before.Attachments.Single().AttachmentId}"));

        using var left = kit.As(joiner);
        Assert.Equal(HttpStatusCode.OK, (await left.PostJsonAsync($"/api/v1/guilds/{guild.Id}/leave", new { }, Ct)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, await kit.StatusOfGetAsync(joiner, $"/api/v1/conversations/{channel.Id}/messages"));
    }
}
