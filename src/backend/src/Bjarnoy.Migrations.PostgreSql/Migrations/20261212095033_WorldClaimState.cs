using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class WorldClaimState : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "island_claim_state");

            migrationBuilder.DropPrimaryKey(
                name: "PK_realm_claim_coverage",
                table: "realm_claim_coverage");

            migrationBuilder.DropIndex(
                name: "IX_realm_claim_coverage_WorldId_IslandId",
                table: "realm_claim_coverage");

            migrationBuilder.AddPrimaryKey(
                name: "PK_realm_claim_coverage",
                table: "realm_claim_coverage",
                columns: new[] { "WorldId", "IslandId", "Q", "R", "PlayerKey" });

            migrationBuilder.CreateTable(
                name: "world_claim_state",
                columns: table => new
                {
                    WorldId = table.Column<Guid>(type: "uuid", nullable: false),
                    Version = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_world_claim_state", x => x.WorldId);
                    table.ForeignKey(
                        name: "FK_world_claim_state_worlds_WorldId",
                        column: x => x.WorldId,
                        principalTable: "worlds",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "world_claim_state");

            migrationBuilder.DropPrimaryKey(
                name: "PK_realm_claim_coverage",
                table: "realm_claim_coverage");

            migrationBuilder.AddPrimaryKey(
                name: "PK_realm_claim_coverage",
                table: "realm_claim_coverage",
                columns: new[] { "WorldId", "Q", "R", "PlayerKey" });

            migrationBuilder.CreateTable(
                name: "island_claim_state",
                columns: table => new
                {
                    WorldId = table.Column<Guid>(type: "uuid", nullable: false),
                    IslandId = table.Column<Guid>(type: "uuid", nullable: false),
                    Version = table.Column<Guid>(type: "uuid", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_island_claim_state", x => new { x.WorldId, x.IslandId });
                    table.ForeignKey(
                        name: "FK_island_claim_state_worlds_WorldId",
                        column: x => x.WorldId,
                        principalTable: "worlds",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_realm_claim_coverage_WorldId_IslandId",
                table: "realm_claim_coverage",
                columns: new[] { "WorldId", "IslandId" });
        }
    }
}
