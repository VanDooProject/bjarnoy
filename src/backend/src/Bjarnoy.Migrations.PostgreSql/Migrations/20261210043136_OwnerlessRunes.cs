using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class OwnerlessRunes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<Guid>(
                name: "SettlementId",
                table: "runes",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<Guid>(
                name: "BuildingId",
                table: "runes",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_runes_BuildingId",
                table: "runes",
                column: "BuildingId");

            migrationBuilder.AddForeignKey(
                name: "FK_runes_placed_buildings_BuildingId",
                table: "runes",
                column: "BuildingId",
                principalTable: "placed_buildings",
                principalColumn: "Id",
                onDelete: ReferentialAction.Cascade);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_runes_placed_buildings_BuildingId",
                table: "runes");

            migrationBuilder.DropIndex(
                name: "IX_runes_BuildingId",
                table: "runes");

            migrationBuilder.DropColumn(
                name: "BuildingId",
                table: "runes");

            migrationBuilder.AlterColumn<Guid>(
                name: "SettlementId",
                table: "runes",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);
        }
    }
}
