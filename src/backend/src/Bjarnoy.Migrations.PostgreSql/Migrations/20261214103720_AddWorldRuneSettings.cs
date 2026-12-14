using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class AddWorldRuneSettings : Migration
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
                name: "BifrostStartAfterTicks",
                table: "worlds",
                type: "bigint",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "BifrostWakeIntervalTicks",
                table: "worlds",
                type: "bigint",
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
                name: "BifrostStartAfterTicks",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "BifrostWakeIntervalTicks",
                table: "worlds");

            migrationBuilder.DropColumn(
                name: "RuneCopies",
                table: "worlds");
        }
    }
}
