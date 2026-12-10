using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.Sqlite.Migrations
{
    /// <inheritdoc />
    public partial class AddConversations : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "conversations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    Kind = table.Column<int>(type: "INTEGER", nullable: false),
                    Name = table.Column<string>(type: "TEXT", maxLength: 40, nullable: true),
                    GuildId = table.Column<Guid>(type: "TEXT", nullable: true),
                    DirectKey = table.Column<string>(type: "TEXT", maxLength: 65, nullable: true),
                    CreatedByUserId = table.Column<Guid>(type: "TEXT", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "TEXT", nullable: false),
                    LastMessageId = table.Column<Guid>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_conversations", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "message_attachments",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    MessageId = table.Column<Guid>(type: "TEXT", nullable: false),
                    Order = table.Column<int>(type: "INTEGER", nullable: false),
                    ReportKind = table.Column<int>(type: "INTEGER", nullable: false),
                    ReportId = table.Column<Guid>(type: "TEXT", nullable: false),
                    WorldId = table.Column<Guid>(type: "TEXT", nullable: false),
                    SharerOwnerId = table.Column<string>(type: "TEXT", maxLength: 200, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_message_attachments", x => x.Id);
                    table.ForeignKey(
                        name: "FK_message_attachments_messages_MessageId",
                        column: x => x.MessageId,
                        principalTable: "messages",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "conversation_members",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    ConversationId = table.Column<Guid>(type: "TEXT", nullable: false),
                    UserId = table.Column<Guid>(type: "TEXT", nullable: false),
                    JoinedAt = table.Column<DateTimeOffset>(type: "TEXT", nullable: false),
                    LastReadMessageId = table.Column<Guid>(type: "TEXT", nullable: true),
                    LastReadAt = table.Column<DateTimeOffset>(type: "TEXT", nullable: true),
                    HistoryStartMessageId = table.Column<Guid>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_conversation_members", x => x.Id);
                    table.ForeignKey(
                        name: "FK_conversation_members_conversations_ConversationId",
                        column: x => x.ConversationId,
                        principalTable: "conversations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_conversation_members_users_UserId",
                        column: x => x.UserId,
                        principalTable: "users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.AddColumn<Guid>(
                name: "ConversationId",
                table: "messages",
                type: "TEXT",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"));

            // Existing direct messages become one Direct conversation per pair of players: a member row for each (joined at the
            // first message, read cursor at the newest message they received and opened) and every message pointed at it.
            migrationBuilder.Sql(@"
CREATE TEMP TABLE _cm_pairs AS
SELECT m.Id AS MessageId, m.SenderUserId AS SenderId, r.RecipientUserId AS RecipientId, m.SentAt AS SentAt, r.ReadAt AS ReadAt,
       CASE WHEN lower(replace(m.SenderUserId, '-', '')) <= lower(replace(r.RecipientUserId, '-', ''))
            THEN lower(replace(m.SenderUserId, '-', '')) || ':' || lower(replace(r.RecipientUserId, '-', ''))
            ELSE lower(replace(r.RecipientUserId, '-', '')) || ':' || lower(replace(m.SenderUserId, '-', '')) END AS DirectKey
FROM messages m JOIN message_recipients r ON r.MessageId = m.Id;");

            migrationBuilder.Sql(@"
CREATE TEMP TABLE _cm_convs AS
SELECT DirectKey, MIN(SentAt) AS FirstAt, MAX(MessageId) AS LastMessageId, hex(randomblob(16)) AS H
FROM _cm_pairs GROUP BY DirectKey;");

            migrationBuilder.Sql(@"
INSERT INTO conversations (Id, Kind, Name, GuildId, DirectKey, CreatedByUserId, CreatedAt, LastMessageId)
SELECT upper(substr(c.H, 1, 8) || '-' || substr(c.H, 9, 4) || '-' || substr(c.H, 13, 4) || '-' || substr(c.H, 17, 4) || '-' || substr(c.H, 21, 12)),
       0, NULL, NULL, c.DirectKey,
       (SELECT p.SenderId FROM _cm_pairs p WHERE p.DirectKey = c.DirectKey ORDER BY p.MessageId LIMIT 1),
       c.FirstAt, c.LastMessageId
FROM _cm_convs c;");

            migrationBuilder.Sql(@"
CREATE TEMP TABLE _cm_members AS
SELECT u.DirectKey AS DirectKey, u.UserId AS UserId, hex(randomblob(16)) AS H
FROM (SELECT DirectKey, SenderId AS UserId FROM _cm_pairs UNION SELECT DirectKey, RecipientId FROM _cm_pairs) u;");

            migrationBuilder.Sql(@"
INSERT INTO conversation_members (Id, ConversationId, UserId, JoinedAt, LastReadMessageId, LastReadAt, HistoryStartMessageId)
SELECT upper(substr(mm.H, 1, 8) || '-' || substr(mm.H, 9, 4) || '-' || substr(mm.H, 13, 4) || '-' || substr(mm.H, 17, 4) || '-' || substr(mm.H, 21, 12)),
       c.Id, mm.UserId, g.FirstAt,
       (SELECT MAX(p.MessageId) FROM _cm_pairs p WHERE p.DirectKey = mm.DirectKey AND p.RecipientId = mm.UserId AND p.ReadAt IS NOT NULL),
       (SELECT MAX(p.ReadAt) FROM _cm_pairs p WHERE p.DirectKey = mm.DirectKey AND p.RecipientId = mm.UserId AND p.ReadAt IS NOT NULL),
       NULL
FROM _cm_members mm
JOIN conversations c ON c.DirectKey = mm.DirectKey
JOIN _cm_convs g ON g.DirectKey = mm.DirectKey;");

            migrationBuilder.Sql(@"
UPDATE messages SET ConversationId = (
    SELECT c.Id FROM _cm_pairs p JOIN conversations c ON c.DirectKey = p.DirectKey WHERE p.MessageId = messages.Id)
WHERE Id IN (SELECT MessageId FROM _cm_pairs);");

            // A message nobody received cannot be shown in any conversation.
            migrationBuilder.Sql(@"DELETE FROM messages WHERE Id NOT IN (SELECT MessageId FROM _cm_pairs);");

            migrationBuilder.Sql(@"DROP TABLE _cm_pairs;");
            migrationBuilder.Sql(@"DROP TABLE _cm_convs;");
            migrationBuilder.Sql(@"DROP TABLE _cm_members;");

            // Every guild that exists gets its channel, with its members.
            migrationBuilder.Sql(@"
CREATE TEMP TABLE _cm_guilds AS
-- A UUIDv7-shaped id from the guild's creation time, so an empty channel sorts by when it was made.
SELECT g.Id AS GuildId, g.CreatedAt AS CreatedAt,
       printf('%012x', CAST(strftime('%s', g.CreatedAt) AS INTEGER) * 1000) || '7' || substr(lower(hex(randomblob(2))), 1, 3)
           || '8' || substr(lower(hex(randomblob(8))), 1, 15) AS H,
       COALESCE((SELECT gm.UserId FROM guild_memberships gm WHERE gm.GuildId = g.Id AND gm.Role = 0 LIMIT 1),
                (SELECT gm.UserId FROM guild_memberships gm WHERE gm.GuildId = g.Id LIMIT 1)) AS CreatedBy
FROM guilds g WHERE g.DisbandedAt IS NULL;");

            migrationBuilder.Sql(@"
INSERT INTO conversations (Id, Kind, Name, GuildId, DirectKey, CreatedByUserId, CreatedAt, LastMessageId)
SELECT upper(substr(H, 1, 8) || '-' || substr(H, 9, 4) || '-' || substr(H, 13, 4) || '-' || substr(H, 17, 4) || '-' || substr(H, 21, 12)),
       2, NULL, GuildId, NULL, CreatedBy, CreatedAt, NULL
FROM _cm_guilds WHERE CreatedBy IS NOT NULL;");

            migrationBuilder.Sql(@"
CREATE TEMP TABLE _cm_guild_members AS
SELECT c.Id AS ConversationId, gm.UserId AS UserId, gm.JoinedAt AS JoinedAt, hex(randomblob(16)) AS H
FROM guild_memberships gm JOIN conversations c ON c.GuildId = gm.GuildId;");

            migrationBuilder.Sql(@"
INSERT INTO conversation_members (Id, ConversationId, UserId, JoinedAt, LastReadMessageId, LastReadAt, HistoryStartMessageId)
SELECT upper(substr(H, 1, 8) || '-' || substr(H, 9, 4) || '-' || substr(H, 13, 4) || '-' || substr(H, 17, 4) || '-' || substr(H, 21, 12)),
       ConversationId, UserId, JoinedAt, NULL, NULL, NULL
FROM _cm_guild_members;");

            migrationBuilder.Sql(@"DROP TABLE _cm_guilds;");
            migrationBuilder.Sql(@"DROP TABLE _cm_guild_members;");

            migrationBuilder.DropTable(
                name: "message_recipients");

            migrationBuilder.CreateIndex(
                name: "IX_messages_ConversationId_Id",
                table: "messages",
                columns: new[] { "ConversationId", "Id" });

            migrationBuilder.CreateIndex(
                name: "IX_conversation_members_ConversationId_UserId",
                table: "conversation_members",
                columns: new[] { "ConversationId", "UserId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_conversation_members_UserId",
                table: "conversation_members",
                column: "UserId");

            migrationBuilder.CreateIndex(
                name: "IX_conversations_DirectKey",
                table: "conversations",
                column: "DirectKey",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_conversations_GuildId",
                table: "conversations",
                column: "GuildId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_message_attachments_MessageId_Order",
                table: "message_attachments",
                columns: new[] { "MessageId", "Order" },
                unique: true);

            migrationBuilder.AddForeignKey(
                name: "FK_messages_conversations_ConversationId",
                table: "messages",
                column: "ConversationId",
                principalTable: "conversations",
                principalColumn: "Id",
                onDelete: ReferentialAction.Cascade);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_messages_conversations_ConversationId",
                table: "messages");

            migrationBuilder.DropTable(
                name: "conversation_members");

            migrationBuilder.DropTable(
                name: "message_attachments");

            migrationBuilder.DropTable(
                name: "conversations");

            migrationBuilder.DropIndex(
                name: "IX_messages_ConversationId_Id",
                table: "messages");

            migrationBuilder.DropColumn(
                name: "ConversationId",
                table: "messages");

            migrationBuilder.CreateTable(
                name: "message_recipients",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "TEXT", nullable: false),
                    MessageId = table.Column<Guid>(type: "TEXT", nullable: false),
                    RecipientUserId = table.Column<Guid>(type: "TEXT", nullable: false),
                    ReadAt = table.Column<DateTimeOffset>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_message_recipients", x => x.Id);
                    table.ForeignKey(
                        name: "FK_message_recipients_messages_MessageId",
                        column: x => x.MessageId,
                        principalTable: "messages",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_message_recipients_users_RecipientUserId",
                        column: x => x.RecipientUserId,
                        principalTable: "users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_message_recipients_MessageId_RecipientUserId",
                table: "message_recipients",
                columns: new[] { "MessageId", "RecipientUserId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_message_recipients_RecipientUserId_MessageId",
                table: "message_recipients",
                columns: new[] { "RecipientUserId", "MessageId" });

            migrationBuilder.CreateIndex(
                name: "IX_message_recipients_RecipientUserId_ReadAt",
                table: "message_recipients",
                columns: new[] { "RecipientUserId", "ReadAt" });
        }
    }
}
