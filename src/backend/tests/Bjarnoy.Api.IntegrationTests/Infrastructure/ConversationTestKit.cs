using System.Net;
using System.Net.Http.Headers;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Bjarnoy.TestSupport;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>A registered player: the login plus the realm owner id of the settlement they claimed, when they have one.</summary>
public sealed record ChatPlayer(AuthResponse Auth, string? OwnerId, Guid? WorldId)
{
    public Guid Id => Auth.User.Id;
}

/// <summary>Players, guilds and planted reports for the conversation tests, on any provider's factory.</summary>
public sealed class ConversationTestKit(BjarnoyApiFactory factory)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public BjarnoyApiFactory Factory { get; } = factory;

    public static string Unique(string prefix) => $"{prefix}-{Guid.CreateVersion7():N}"[..20];

    public HttpClient As(ChatPlayer player)
    {
        var client = Factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", player.Auth.AccessToken);
        return client;
    }

    /// <summary>A registered player without a settlement.</summary>
    public async Task<ChatPlayer> PlayerAsync(string? ownerId = null)
    {
        using var client = Factory.CreateClient();
        var response = await client.PostJsonAsync(
            "/api/v1/auth/register", new RegisterRequest(Unique("player"), "correct-horse-battery", ownerId), Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return new ChatPlayer(await response.ReadStrictAsync<AuthResponse>(Ct), ownerId, null);
    }

    public async Task<Guid> NewWorldAsync() =>
        (await Factory.CreateWorldAsync(Unique("w"), 21, 60, cancellationToken: Ct)).Id;

    /// <summary>A player with a real settlement in the world, at least the minimum distance from the ones standing.</summary>
    public async Task<ChatPlayer> PlayerWithRealmAsync(Guid worldId)
    {
        using var fresh = Factory.CreateClient();
        var islands = await fresh.GetFullIslandsAsync(worldId, Ct);

        List<(int Q, int R)> taken;
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            taken = (await db.Settlements.AsNoTracking().Where(s => s.WorldId == worldId)
                    .Select(s => new { s.CentreQ, s.CentreR }).ToListAsync(Ct))
                .Select(s => (s.CentreQ, s.CentreR)).ToList();
        }

        static int Distance(int q1, int r1, int q2, int r2) =>
            (Math.Abs(q1 - q2) + Math.Abs(q1 + r1 - q2 - r2) + Math.Abs(r1 - r2)) / 2;

        var (islandId, q, r) = islands!
            .SelectMany(i => i.StartPositions.Select(p => (i.Id, p.Q, p.R)))
            .First(p => taken.All(t => Distance(t.Q, t.R, p.Q, p.R) >= 15));

        var ownerId = Unique("owner");
        var found = await fresh.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/settlements",
            new FoundSettlementRequest(islandId, q, r, Unique("Stad"), Unique("Jarl"), ownerId),
            Ct);
        Assert.True(found.IsSuccessStatusCode, await found.Content.ReadAsStringAsync(Ct));

        var player = await PlayerAsync(ownerId);
        return player with { WorldId = worldId };
    }

    public async Task<GuildResponse> FoundGuildAsync(ChatPlayer leader, Guid worldId)
    {
        using var client = As(leader);
        var response = await client.PostJsonAsync(
            $"/api/v1/worlds/{worldId}/guilds", new CreateGuildRequest(Unique("Hird"), Unique("T")[..4], null), Ct);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return await response.ReadStrictAsync<GuildResponse>(Ct);
    }

    /// <summary>A guild founded by a player with a real settlement, plus <paramref name="others"/> more plain players put straight into it.</summary>
    public async Task<(ChatPlayer Leader, GuildResponse Guild, List<ChatPlayer> Members)> GuildCircleAsync(int others)
    {
        var worldId = await NewWorldAsync();
        var leader = await PlayerWithRealmAsync(worldId);
        var guild = await FoundGuildAsync(leader, worldId);
        var members = new List<ChatPlayer>();
        for (var i = 0; i < others; i++)
        {
            members.Add(await PlayerInGuildAsync(guild.Id));
        }

        return (leader, guild, members);
    }

    /// <summary>A plain player with a guild membership row written straight to the database (no channel membership).</summary>
    public async Task<ChatPlayer> PlayerInGuildAsync(Guid guildId)
    {
        var player = await PlayerAsync();
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        db.GuildMemberships.Add(new GuildMembershipEntity
        {
            GuildId = guildId, UserId = player.Id, Role = GuildRole.Member, JoinedAt = DateTimeOffset.UnixEpoch,
        });
        await db.SaveChangesAsync(Ct);
        return player;
    }

    public async Task AddTreatyAsync(Guid proposerGuildId, Guid targetGuildId, PeaceTreatyStatus status)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        db.GuildPeaceTreaties.Add(new GuildPeaceTreatyEntity
        {
            ProposerGuildId = proposerGuildId,
            TargetGuildId = targetGuildId,
            ProposedByUserId = Guid.CreateVersion7(),
            Status = status,
            ProposedAt = DateTimeOffset.UnixEpoch,
        });
        await db.SaveChangesAsync(Ct);
    }

    public async Task JoinGuildAsync(ChatPlayer player, Guid guildId)
    {
        using var client = As(player);
        var response = await client.PostJsonAsync($"/api/v1/guilds/{guildId}/join", new { }, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    public async Task<ConversationItemResponse> OpenDirectAsync(ChatPlayer from, ChatPlayer other)
    {
        using var client = As(from);
        var response = await client.PostJsonAsync(
            "/api/v1/conversations/direct", new CreateDirectConversationRequest(other.Id), Ct);
        Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync(Ct));
        return await response.ReadStrictAsync<ConversationItemResponse>(Ct);
    }

    public async Task<ConversationMessageResponse> SendAsync(
        ChatPlayer from, Guid conversationId, string? body, params ShareReportRequest[] reports)
    {
        using var client = As(from);
        var response = await client.PostJsonAsync(
            $"/api/v1/conversations/{conversationId}/messages",
            new SendConversationMessageRequest(body, reports.Length == 0 ? null : reports), Ct);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return await response.ReadStrictAsync<ConversationMessageResponse>(Ct);
    }

    public async Task<IReadOnlyList<ConversationMessageResponse>> MessagesAsync(ChatPlayer who, Guid conversationId)
    {
        using var client = As(who);
        var response = await client.GetAsync($"/api/v1/conversations/{conversationId}/messages", Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.ReadStrictAsync<PagedConversationMessagesResponse>(Ct)).Items;
    }

    public async Task<int> UnreadAsync(ChatPlayer who)
    {
        using var client = As(who);
        var response = await client.GetAsync("/api/v1/conversations/unread-count", Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.ReadStrictAsync<UnreadCountResponse>(Ct)).Unread;
    }

    public async Task<int> MarkReadAsync(ChatPlayer who, Guid conversationId)
    {
        using var client = As(who);
        var response = await client.PostAsync($"/api/v1/conversations/{conversationId}/read", null, Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.ReadStrictAsync<MarkReadResponse>(Ct)).MarkedRead;
    }

    public async Task<IReadOnlyList<ConversationItemResponse>> ListAsync(ChatPlayer who)
    {
        using var client = As(who);
        var response = await client.GetAsync("/api/v1/conversations", Ct);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.ReadStrictAsync<PagedConversationItemsResponse>(Ct)).Items;
    }

    public async Task<HttpStatusCode> StatusOfGetAsync(ChatPlayer who, string url)
    {
        using var client = As(who);
        return (await client.GetAsync(url, Ct)).StatusCode;
    }

    /// <summary>A battle report with <paramref name="attackerOwner"/> attacking and winning, planted straight into the database.</summary>
    public async Task<Guid> PlantBattleAsync(Guid worldId, string attackerOwner, string defenderOwner)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var report = new BattleReportEntity
        {
            OccurredAt = DateTimeOffset.UnixEpoch.AddHours(5),
            WorldId = worldId,
            AttackerOwnerId = attackerOwner,
            DefenderOwnerId = defenderOwner,
            Winner = 0,
        };
        db.BattleReports.Add(report);
        await db.SaveChangesAsync(Ct);
        return report.Id;
    }

    public async Task<Guid> PlantTradeAsync(Guid worldId, string posterOwner, string acceptorOwner)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var report = new TradeReportEntity
        {
            OfferId = Guid.CreateVersion7(),
            CompletedAt = DateTimeOffset.UnixEpoch,
            WorldId = worldId,
            PosterOwnerId = posterOwner,
            AcceptorOwnerId = acceptorOwner,
        };
        db.TradeReports.Add(report);
        await db.SaveChangesAsync(Ct);
        return report.Id;
    }

    /// <summary>Puts the users into one new guild (real membership rows, for the read-receipt rule).</summary>
    public async Task PutInSameGuildAsync(params Guid[] userIds)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var world = new WorldEntity { Name = Unique("w") };
        var guild = new GuildEntity { WorldId = world.Id, Name = Unique("g"), Tag = Unique("t")[..4], CreatedAt = DateTimeOffset.UnixEpoch };
        db.Worlds.Add(world);
        db.Guilds.Add(guild);
        foreach (var id in userIds)
        {
            db.GuildMemberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = id, Role = GuildRole.Member, JoinedAt = DateTimeOffset.UnixEpoch });
        }

        await db.SaveChangesAsync(Ct);
    }
}
