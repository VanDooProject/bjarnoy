using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class AddWorldRuneAndMidgameSettings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<long>(
                name: "BifrostLeadTimeTicks",
                table: "worlds",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "BifrostWakeIntervalTicks",
                table: "worlds",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "MidgameAt",
                table: "worlds",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "MidgameStartedAt",
                table: "worlds",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "MidgameStartedGameAt",
                table: "worlds",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "RuneCopies",
                table: "worlds",
                type: "integer",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "BifrostLeadTimeTicks",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "BifrostWakeIntervalTicks",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "MidgameAt",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "MidgameStartedAt",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "MidgameStartedGameAt",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "RuneCopies",
                table: "worlds");
        }
    }
}
