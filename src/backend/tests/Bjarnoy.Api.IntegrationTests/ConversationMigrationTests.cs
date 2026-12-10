using System.Data.Common;
using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Services;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The <c>AddConversations</c> data migration on both providers: direct messages and their recipient rows, written under the
/// previous schema, come out as Direct conversations with members, read cursors and ordered messages, and every existing guild
/// gets its channel. The old rows are inserted with raw SQL (the current entity model no longer has the recipient table).
/// </summary>
public sealed class ConversationMigrationTests(PostgreSqlFixture postgres) : IClassFixture<PostgreSqlFixture>
{
    /// <summary>The last migration before <c>AddConversations</c>, in both migration sets.</summary>
    private const string SqliteBefore = "20261209073236_RenameWorldMountainGenVersionToGenerationVersion";

    private const string PostgreSqlBefore = "20261209073245_RenameWorldMountainGenVersionToGenerationVersion";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly PostgreSqlFixture _postgres = postgres;

    [Fact]
    public async Task Sqlite_turns_existing_direct_messages_and_guilds_into_conversations()
    {
        var file = Path.Combine(Path.GetTempPath(), $"bjarnoy-conv-migration-{Guid.CreateVersion7():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<GameDbContext>()
                .UseSqlite($"Data Source={file}", o => o.MigrationsAssembly(MigrationAssemblies.Sqlite))
                .Options;

            await RunAsync(options, SqliteBefore, isPostgres: false);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            File.Delete(file);
        }
    }

    [Fact]
    public async Task PostgreSql_turns_existing_direct_messages_and_guilds_into_conversations()
    {
        Assert.SkipWhen(_postgres.SkipReason is not null, _postgres.SkipReason ?? string.Empty);

        var options = new DbContextOptionsBuilder<GameDbContext>()
            .UseNpgsql(_postgres.ConnectionString, o => o.MigrationsAssembly(MigrationAssemblies.PostgreSql))
            .Options;

        await RunAsync(options, PostgreSqlBefore, isPostgres: true);
    }

    private static async Task RunAsync(DbContextOptions<GameDbContext> options, string before, bool isPostgres)
    {
        var t0 = new DateTimeOffset(2026, 3, 1, 10, 0, 0, TimeSpan.Zero);
        DateTimeOffset At(int minutes) => t0.AddMinutes(minutes);

        var a = Guid.CreateVersion7();
        var b = Guid.CreateVersion7();
        var c = Guid.CreateVersion7();
        var d = Guid.CreateVersion7();
        Guid Msg(int minutes) => Guid.CreateVersion7(At(minutes));
        var (m1, m2, m3, m4, m5, orphan) = (Msg(1), Msg(2), Msg(3), Msg(4), Msg(5), Msg(6));
        var world = Guid.CreateVersion7();
        var guild = Guid.CreateVersion7();
        var disbanded = Guid.CreateVersion7();

        await using (var context = new GameDbContext(options))
        {
            var migrator = context.GetInfrastructure().GetRequiredService<IMigrator>();
            await migrator.MigrateAsync(before, Ct);

            var db = new RawSeeder(context, isPostgres);
            foreach (var (id, name) in new[] { (a, "anna"), (b, "bjorn"), (c, "cora"), (d, "dag") })
            {
                await db.InsertAsync("users", ("Id", Id(id)), ("UserName", Str(name)), ("NormalizedUserName", Str(name.ToUpperInvariant())), ("CreatedAt", Ts(At(-1000), isPostgres)));
            }

            // a↔b: a→b read by b, b→a unread, a→b unread. a↔c: c→a read by a, a→c unread. The last message has no recipient.
            async Task Dm(Guid id, Guid from, Guid to, int minutes, int? readMinutes)
            {
                await db.InsertAsync("messages", ("Id", Id(id)), ("SenderUserId", Id(from)), ("Body", Str("hi")), ("SentAt", Ts(At(minutes), isPostgres)));
                if (to != Guid.Empty)
                {
                    await db.InsertAsync(
                        "message_recipients",
                        ("Id", Id(Guid.CreateVersion7())), ("MessageId", Id(id)), ("RecipientUserId", Id(to)),
                        ("ReadAt", readMinutes is { } r ? Ts(At(r), isPostgres) : "NULL"));
                }
            }

            await Dm(m1, a, b, 1, 10);
            await Dm(m2, b, a, 2, null);
            await Dm(m3, a, b, 3, null);
            await Dm(m4, c, a, 4, 20);
            await Dm(m5, a, c, 5, null);
            await Dm(orphan, a, Guid.Empty, 6, null);

            await db.InsertAsync("worlds", ("Id", Id(world)), ("Name", Str("w")));
            await db.InsertAsync("guilds", ("Id", Id(guild)), ("WorldId", Id(world)), ("Name", Str("Hird")), ("Tag", Str("HRD")), ("CreatedAt", Ts(At(-100), isPostgres)));
            await db.InsertAsync("guilds", ("Id", Id(disbanded)), ("WorldId", Id(world)), ("Name", Str("Old")), ("Tag", Str("OLD")), ("CreatedAt", Ts(At(-200), isPostgres)), ("DisbandedAt", Ts(At(-150), isPostgres)));
            await db.InsertAsync("guild_memberships", ("Id", Id(Guid.CreateVersion7())), ("GuildId", Id(guild)), ("UserId", Id(d)), ("Role", "0"), ("JoinedAt", Ts(At(-100), isPostgres)));
            await db.InsertAsync("guild_memberships", ("Id", Id(Guid.CreateVersion7())), ("GuildId", Id(guild)), ("UserId", Id(b)), ("Role", "2"), ("JoinedAt", Ts(At(-50), isPostgres)));

            await migrator.MigrateAsync(null, Ct);
        }

        await using var after = new GameDbContext(options);
        var conversations = await after.Conversations.AsNoTracking().Include(x => x.Members).ToListAsync(Ct);
        Assert.Equal(3, conversations.Count);

        var ab = conversations.Single(x => x.DirectKey == ConversationEntity.DirectKeyOf(a, b));
        Assert.Equal(ConversationKind.Direct, ab.Kind);
        Assert.Null(ab.Name);
        Assert.Null(ab.GuildId);
        Assert.Equal(a, ab.CreatedByUserId);
        Assert.Equal(At(1), ab.CreatedAt);
        Assert.Equal(m3, ab.LastMessageId);
        Assert.Equal(new[] { a, b }.Order(), ab.Members.Select(m => m.UserId).Order());
        Assert.All(ab.Members, m => Assert.Equal(At(1), m.JoinedAt));
        Assert.Null(ab.Members.Single(m => m.UserId == a).LastReadMessageId);
        Assert.Equal(m1, ab.Members.Single(m => m.UserId == b).LastReadMessageId);
        Assert.Equal(At(10), ab.Members.Single(m => m.UserId == b).LastReadAt);

        var ac = conversations.Single(x => x.DirectKey == ConversationEntity.DirectKeyOf(a, c));
        Assert.Equal(c, ac.CreatedByUserId);
        Assert.Equal(m5, ac.LastMessageId);
        Assert.Equal(m4, ac.Members.Single(m => m.UserId == a).LastReadMessageId);
        Assert.Null(ac.Members.Single(m => m.UserId == c).LastReadMessageId);

        var channel = conversations.Single(x => x.Kind == ConversationKind.Guild);
        Assert.Equal(guild, channel.GuildId);
        Assert.Null(channel.DirectKey);
        Assert.Equal(d, channel.CreatedByUserId);
        Assert.Equal(At(-100), channel.CreatedAt);

        // The channel's id is a UUIDv7 from the guild's creation time, so empty it sorts by that, below a chat with newer messages.
        Assert.Equal(At(-100).ToUnixTimeMilliseconds().ToString("x12"), channel.Id.ToString("N")[..12]);
        Assert.Equal('7', channel.Id.ToString("N")[12]);
        var listed = await new ConversationService(after, TimeProvider.System, null!).ListAsync(b, 1, 20, cancellationToken: Ct);
        Assert.Equal([ab.Id, channel.Id], listed.Select(v => v.Conversation.Id));
        Assert.Equal(new[] { b, d }.Order(), channel.Members.Select(m => m.UserId).Order());
        Assert.Equal(At(-50), channel.Members.Single(m => m.UserId == b).JoinedAt);
        Assert.All(channel.Members, m => Assert.Null(m.HistoryStartMessageId));

        var messages = await after.Messages.AsNoTracking().ToListAsync(Ct);
        Assert.Equal(5, messages.Count);
        Assert.All(new[] { m1, m2, m3 }, id => Assert.Equal(ab.Id, messages.Single(m => m.Id == id).ConversationId));
        Assert.All(new[] { m4, m5 }, id => Assert.Equal(ac.Id, messages.Single(m => m.Id == id).ConversationId));
        Assert.DoesNotContain(messages, m => m.Id == orphan);

        // The migrated data answers like live data, and the recipient table is gone.
        var service = new ConversationService(after, TimeProvider.System, null!);
        Assert.Equal(1, await service.UnreadCountAsync(a, Ct)); // b's message, not read; c's was read
        Assert.Equal(1, await service.UnreadCountAsync(b, Ct)); // a's second message
        Assert.Equal(1, await service.UnreadCountAsync(c, Ct));
        Assert.Equal(0, await service.UnreadCountAsync(d, Ct));

        var connection = after.Database.GetDbConnection();
        if (connection.State != System.Data.ConnectionState.Open)
        {
            await connection.OpenAsync(Ct);
        }

        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT COUNT(*) FROM message_recipients";
        await Assert.ThrowsAnyAsync<DbException>(() => command.ExecuteScalarAsync(Ct));
    }

    private static string Id(Guid id) => $"'{id.ToString().ToUpperInvariant()}'";

    private static string Str(string value) => $"'{value}'";

    private static string Ts(DateTimeOffset value, bool isPostgres) =>
        isPostgres ? $"'{value:O}'::timestamptz" : $"'{value:O}'";

    /// <summary>Inserts one row with the given literals, filling every other required column with a neutral default.</summary>
    private sealed class RawSeeder(GameDbContext context, bool isPostgres)
    {
        public async Task InsertAsync(string table, params (string Column, string Literal)[] values)
        {
            var connection = context.Database.GetDbConnection();
            if (connection.State != System.Data.ConnectionState.Open)
            {
                await connection.OpenAsync(Ct);
            }

            var given = values.ToDictionary(v => v.Column, v => v.Literal);
            var columns = new List<string>();
            var literals = new List<string>();
            foreach (var (name, type) in await RequiredColumnsAsync(connection, table))
            {
                if (given.Remove(name, out var literal) || (literal = !isPostgres && name.EndsWith("At", StringComparison.Ordinal) ? "'2026-01-01T00:00:00.0000000+00:00'" : DefaultFor(type)) is not null)
                {
                    columns.Add($"\"{name}\"");
                    literals.Add(literal!);
                }
            }

            columns.AddRange(given.Keys.Select(k => $"\"{k}\""));
            literals.AddRange(given.Values);

            await using var insert = connection.CreateCommand();
            insert.CommandText = $"INSERT INTO {table} ({string.Join(", ", columns)}) VALUES ({string.Join(", ", literals)})";
            await insert.ExecuteNonQueryAsync(Ct);
        }

        private async Task<List<(string Name, string Type)>> RequiredColumnsAsync(DbConnection connection, string table)
        {
            await using var command = connection.CreateCommand();
            command.CommandText = isPostgres
                ? $"SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '{table}' AND is_nullable = 'NO' AND column_default IS NULL"
                : $"SELECT name, type FROM pragma_table_info('{table}') WHERE \"notnull\" = 1 AND dflt_value IS NULL";

            var result = new List<(string, string)>();
            await using var reader = await command.ExecuteReaderAsync(Ct);
            while (await reader.ReadAsync(Ct))
            {
                result.Add((reader.GetString(0), reader.GetString(1)));
            }

            return result;
        }

        private string DefaultFor(string type) => type.ToUpperInvariant() switch
        {
            "INTEGER" or "REAL" or "INT" or "BIGINT" or "SMALLINT" or "DOUBLE PRECISION" or "NUMERIC" => "0",
            "BOOLEAN" => isPostgres ? "false" : "0",
            "UUID" => "gen_random_uuid()",
            "TEXT" or "CHARACTER VARYING" => "''",
            "TIMESTAMP WITH TIME ZONE" => "now()",
            "JSONB" or "JSON" => "'{}'",
            _ => throw new NotSupportedException($"No neutral default for column type '{type}'."),
        };
    }
}
