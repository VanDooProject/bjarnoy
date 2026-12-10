using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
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
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Kind = table.Column<int>(type: "integer", nullable: false),
                    Name = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: true),
                    GuildId = table.Column<Guid>(type: "uuid", nullable: true),
                    DirectKey = table.Column<string>(type: "character varying(65)", maxLength: 65, nullable: true),
                    CreatedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastMessageId = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_conversations", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "message_attachments",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    MessageId = table.Column<Guid>(type: "uuid", nullable: false),
                    Order = table.Column<int>(type: "integer", nullable: false),
                    ReportKind = table.Column<int>(type: "integer", nullable: false),
                    ReportId = table.Column<Guid>(type: "uuid", nullable: false),
                    WorldId = table.Column<Guid>(type: "uuid", nullable: false),
                    SharerOwnerId = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false)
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
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ConversationId = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    JoinedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    LastReadMessageId = table.Column<Guid>(type: "uuid", nullable: true),
                    LastReadAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    HistoryStartMessageId = table.Column<Guid>(type: "uuid", nullable: true)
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
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"));

            // Existing direct messages become one Direct conversation per pair of players: a member row for each (joined at the
            // first message, read cursor at the newest message they received and opened) and every message pointed at it.
            migrationBuilder.Sql(@"
CREATE TEMP TABLE _cm_pairs AS
SELECT m.""Id"" AS ""MessageId"", m.""SenderUserId"" AS ""SenderId"", r.""RecipientUserId"" AS ""RecipientId"", m.""SentAt"" AS ""SentAt"", r.""ReadAt"" AS ""ReadAt"",
       LEAST(replace(m.""SenderUserId""::text, '-', ''), replace(r.""RecipientUserId""::text, '-', ''))
       || ':' || GREATEST(replace(m.""SenderUserId""::text, '-', ''), replace(r.""RecipientUserId""::text, '-', '')) AS ""DirectKey""
FROM messages m JOIN message_recipients r ON r.""MessageId"" = m.""Id"";");

            migrationBuilder.Sql(@"
INSERT INTO conversations (""Id"", ""Kind"", ""Name"", ""GuildId"", ""DirectKey"", ""CreatedByUserId"", ""CreatedAt"", ""LastMessageId"")
SELECT gen_random_uuid(), 0, NULL, NULL, c.""DirectKey"",
       (SELECT p.""SenderId"" FROM _cm_pairs p WHERE p.""DirectKey"" = c.""DirectKey"" ORDER BY p.""MessageId"" LIMIT 1),
       c.""FirstAt"", c.""LastMessageId""
FROM (SELECT ""DirectKey"", MIN(""SentAt"") AS ""FirstAt"", MAX(""MessageId""::text)::uuid AS ""LastMessageId"" FROM _cm_pairs GROUP BY ""DirectKey"") c;");

            migrationBuilder.Sql(@"
INSERT INTO conversation_members (""Id"", ""ConversationId"", ""UserId"", ""JoinedAt"", ""LastReadMessageId"", ""LastReadAt"", ""HistoryStartMessageId"")
SELECT gen_random_uuid(), c.""Id"", u.""UserId"", c.""CreatedAt"",
       (SELECT MAX(p.""MessageId""::text)::uuid FROM _cm_pairs p WHERE p.""DirectKey"" = u.""DirectKey"" AND p.""RecipientId"" = u.""UserId"" AND p.""ReadAt"" IS NOT NULL),
       (SELECT MAX(p.""ReadAt"") FROM _cm_pairs p WHERE p.""DirectKey"" = u.""DirectKey"" AND p.""RecipientId"" = u.""UserId"" AND p.""ReadAt"" IS NOT NULL),
       NULL
FROM (SELECT ""DirectKey"", ""SenderId"" AS ""UserId"" FROM _cm_pairs UNION SELECT ""DirectKey"", ""RecipientId"" FROM _cm_pairs) u
JOIN conversations c ON c.""DirectKey"" = u.""DirectKey"";");

            migrationBuilder.Sql(@"
UPDATE messages SET ""ConversationId"" = c.""Id""
FROM _cm_pairs p JOIN conversations c ON c.""DirectKey"" = p.""DirectKey""
WHERE p.""MessageId"" = messages.""Id"";");

            // A message nobody received cannot be shown in any conversation.
            migrationBuilder.Sql(@"DELETE FROM messages WHERE ""Id"" NOT IN (SELECT ""MessageId"" FROM _cm_pairs);");

            // Every guild that exists gets its channel, with its members.
            migrationBuilder.Sql(@"
INSERT INTO conversations (""Id"", ""Kind"", ""Name"", ""GuildId"", ""DirectKey"", ""CreatedByUserId"", ""CreatedAt"", ""LastMessageId"")
-- A UUIDv7-shaped id from the guild's creation time, so an empty channel sorts by when it was made.
SELECT (lpad(to_hex((extract(epoch from g.""CreatedAt"") * 1000)::bigint), 12, '0') || '7' || substr(md5(random()::text), 1, 3)
           || '8' || substr(md5(random()::text), 1, 15))::uuid, 2, NULL, g.""Id"", NULL,
       COALESCE((SELECT gm.""UserId"" FROM guild_memberships gm WHERE gm.""GuildId"" = g.""Id"" AND gm.""Role"" = 0 LIMIT 1),
                (SELECT gm.""UserId"" FROM guild_memberships gm WHERE gm.""GuildId"" = g.""Id"" LIMIT 1)),
       g.""CreatedAt"", NULL
FROM guilds g
WHERE g.""DisbandedAt"" IS NULL AND EXISTS (SELECT 1 FROM guild_memberships gm WHERE gm.""GuildId"" = g.""Id"");");

            migrationBuilder.Sql(@"
INSERT INTO conversation_members (""Id"", ""ConversationId"", ""UserId"", ""JoinedAt"", ""LastReadMessageId"", ""LastReadAt"", ""HistoryStartMessageId"")
SELECT gen_random_uuid(), c.""Id"", gm.""UserId"", gm.""JoinedAt"", NULL, NULL, NULL
FROM guild_memberships gm JOIN conversations c ON c.""GuildId"" = gm.""GuildId"";");

            migrationBuilder.Sql(@"DROP TABLE _cm_pairs;");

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
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    MessageId = table.Column<Guid>(type: "uuid", nullable: false),
                    RecipientUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    ReadAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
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
