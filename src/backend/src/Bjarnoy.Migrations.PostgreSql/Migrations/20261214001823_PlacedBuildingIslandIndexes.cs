using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class PlacedBuildingIslandIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_placed_buildings_IslandId",
                table: "placed_buildings");

            migrationBuilder.CreateIndex(
                name: "IX_placed_buildings_IslandId_Q_R",
                table: "placed_buildings",
                columns: new[] { "IslandId", "Q", "R" });

            migrationBuilder.CreateIndex(
                name: "IX_placed_buildings_IslandId_Type",
                table: "placed_buildings",
                columns: new[] { "IslandId", "Type" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_placed_buildings_IslandId_Q_R",
                table: "placed_buildings");

            migrationBuilder.DropIndex(
                name: "IX_placed_buildings_IslandId_Type",
                table: "placed_buildings");

            migrationBuilder.CreateIndex(
                name: "IX_placed_buildings_IslandId",
                table: "placed_buildings",
                column: "IslandId");
        }
    }
}
