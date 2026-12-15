using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.TestSupport;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Tests;

/// <summary>
/// <see cref="GuildRelations.LoadForAsync"/> answers like the world-wide <see cref="GuildRelations.LoadAsync"/> for every pair that
/// includes one of the users it was asked for: guildmates, guilds at peace (either side proposed), unrelated, treaties that are not
/// active, disbanded guilds and other worlds' guilds.
/// </summary>
public sealed class GuildRelationsTests : IDisposable
{
    private readonly PostgresTestServer _postgres;
    private readonly string _connectionString;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public GuildRelationsTests(PostgresTestServer postgres)
    {
        _postgres = postgres;
        _connectionString = postgres.CreateDatabase();
        using var setup = CreateContext();
    }

    public void Dispose() => _postgres.DropDatabase(_connectionString);

    private WorldDbContext CreateContext() =>
        new(new DbContextOptionsBuilder<WorldDbContext>().UseNpgsql(_connectionString).Options);

    private static UserEntity AddUser(WorldDbContext db)
    {
        var user = new UserEntity { UserName = $"u-{Guid.NewGuid()}", NormalizedUserName = $"u-{Guid.NewGuid()}", PasswordHash = "h" };
        db.AddUsers(user);
        return user;
    }

    private static GuildEntity AddGuild(WorldDbContext db, Guid worldId, string tag, DateTimeOffset? disbandedAt, params UserEntity[] members)
    {
        var guild = new GuildEntity { WorldId = worldId, Name = tag, Tag = tag, DisbandedAt = disbandedAt };
        foreach (var m in members)
        {
            guild.Memberships.Add(new GuildMembershipEntity { UserId = m.Id });
        }

        db.Guilds.Add(guild);
        return guild;
    }

    private static void AddTreaty(WorldDbContext db, GuildEntity proposer, GuildEntity target, PeaceTreatyStatus status) =>
        db.GuildPeaceTreaties.Add(new GuildPeaceTreatyEntity
        {
            ProposerGuildId = proposer.Id, TargetGuildId = target.Id, ProposedByUserId = Guid.NewGuid(), Status = status,
        });

    [Fact]
    public async Task Relations_for_given_users_equal_the_world_wide_ones_for_every_pair_with_one_of_them()
    {
        await using var db = CreateContext();
        var world = new WorldEntity { Name = "W", MaxPlayers = 10 };
        var other = new WorldEntity { Name = "Other", MaxPlayers = 10 };
        db.Worlds.AddRange(world, other);
        UserEntity[] users = [.. Enumerable.Range(0, 11).Select(_ => AddUser(db))];
        var (a1, a2, b1, c1, d1, e1, f1, g1, h1, loner, abroad) = (users[0], users[1], users[2], users[3], users[4], users[5], users[6], users[7], users[8], users[9], users[10]);
        var guildA = AddGuild(db, world.Id, "A", null, a1, a2);
        var guildB = AddGuild(db, world.Id, "B", null, b1);
        var guildC = AddGuild(db, world.Id, "C", null, c1);
        var guildD = AddGuild(db, world.Id, "D", DateTimeOffset.UtcNow, d1);
        var guildE = AddGuild(db, world.Id, "E", null, e1);
        var guildF = AddGuild(db, world.Id, "F", null, f1, g1);
        AddGuild(db, other.Id, "O", null, abroad, h1);
        // A is at peace with B (A proposed) and with C (C proposed); A's treaty with E is only proposed, F is at peace with E, which A has
        // nothing to do with; A and D (disbanded) have a treaty row that no longer counts for the member.
        AddTreaty(db, guildA, guildB, PeaceTreatyStatus.Active);
        AddTreaty(db, guildC, guildA, PeaceTreatyStatus.Active);
        AddTreaty(db, guildA, guildE, PeaceTreatyStatus.Proposed);
        AddTreaty(db, guildF, guildE, PeaceTreatyStatus.Active);
        AddTreaty(db, guildA, guildD, PeaceTreatyStatus.Active);
        await db.SaveChangesAsync(Ct);

        var everyone = await GuildRelations.LoadAsync(db, world.Id, Ct);
        var seen = new HashSet<GuildRelation>();
        foreach (var asked in new[] { [a1], [e1], [a2, f1], users.Select(u => u.Id).Select(id => users.Single(u => u.Id == id)).ToArray() })
        {
            var narrow = await GuildRelations.LoadForAsync(db, world.Id, asked.Select(u => u.Id), Ct);
            foreach (var user in asked)
            {
                foreach (var peer in users.Append(null))
                {
                    var peerId = peer?.Id ?? Guid.NewGuid();
                    Assert.Equal(everyone(user.Id, peerId), narrow(user.Id, peerId));
                    Assert.Equal(everyone(peerId, user.Id), narrow(peerId, user.Id));
                    seen.Add(narrow(user.Id, peerId));
                }
            }
        }

        // The scene holds every answer, so the comparison above is not all "none".
        Assert.Contains(GuildRelation.SameGuild, seen);
        Assert.Contains(GuildRelation.Treaty, seen);
        Assert.Contains(GuildRelation.None, seen);
        var forA = await GuildRelations.LoadForAsync(db, world.Id, [a1.Id], Ct);
        Assert.Equal(GuildRelation.SameGuild, forA(a1.Id, a2.Id));
        Assert.Equal(GuildRelation.Treaty, forA(a1.Id, b1.Id));
        Assert.Equal(GuildRelation.Treaty, forA(c1.Id, a1.Id));
        Assert.Equal(GuildRelation.None, forA(a1.Id, e1.Id));
        Assert.Equal(GuildRelation.None, forA(a1.Id, d1.Id));
        Assert.Equal(GuildRelation.None, forA(a1.Id, abroad.Id));
        Assert.Equal(GuildRelation.None, forA(a1.Id, loner.Id));
    }

    [Fact]
    public async Task No_users_and_users_in_no_guild_read_no_relations()
    {
        await using var db = CreateContext();
        var world = new WorldEntity { Name = "W", MaxPlayers = 10 };
        db.Worlds.Add(world);
        var member = AddUser(db);
        var loner = AddUser(db);
        AddGuild(db, world.Id, "A", null, member);
        await db.SaveChangesAsync(Ct);

        var none = await GuildRelations.LoadForAsync(db, world.Id, [], Ct);
        var lonerOnly = await GuildRelations.LoadForAsync(db, world.Id, [loner.Id], Ct);

        Assert.Equal(GuildRelation.None, none(member.Id, member.Id));
        Assert.Equal(GuildRelation.None, lonerOnly(loner.Id, member.Id));
    }
}
