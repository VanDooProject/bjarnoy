using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class WorldClaimStatePerIsland : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // The rows are only cache keys (a missing row reads as Guid.Empty and the first write creates it): nothing is lost.
            migrationBuilder.Sql("DELETE FROM world_claim_state;");

            migrationBuilder.DropPrimaryKey(
                name: "PK_world_claim_state",
                table: "world_claim_state");

            migrationBuilder.AddColumn<Guid>(
                name: "IslandId",
                table: "world_claim_state",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"));

            migrationBuilder.AddPrimaryKey(
                name: "PK_world_claim_state",
                table: "world_claim_state",
                columns: new[] { "WorldId", "IslandId" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // One row per world again: the per-island rows cannot be kept.
            migrationBuilder.Sql("DELETE FROM world_claim_state;");

            migrationBuilder.DropPrimaryKey(
                name: "PK_world_claim_state",
                table: "world_claim_state");

            migrationBuilder.DropColumn(
                name: "IslandId",
                table: "world_claim_state");

            migrationBuilder.AddPrimaryKey(
                name: "PK_world_claim_state",
                table: "world_claim_state",
                column: "WorldId");
        }
    }
}
