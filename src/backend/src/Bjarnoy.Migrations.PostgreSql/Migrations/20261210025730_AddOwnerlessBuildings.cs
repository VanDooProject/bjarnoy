using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class AddOwnerlessBuildings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_shipments_settlements_FromSettlementId",
                table: "shipments");

            migrationBuilder.DropForeignKey(
                name: "FK_shipments_settlements_ToSettlementId",
                table: "shipments");

            migrationBuilder.DropForeignKey(
                name: "FK_shipments_trade_offers_OfferId",
                table: "shipments");

            migrationBuilder.AlterColumn<Guid>(
                name: "ToSettlementId",
                table: "shipments",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AlterColumn<Guid>(
                name: "OfferId",
                table: "shipments",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AlterColumn<Guid>(
                name: "FromSettlementId",
                table: "shipments",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AlterColumn<Guid>(
                name: "SettlementId",
                table: "placed_buildings",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");

            migrationBuilder.AddColumn<Guid>(
                name: "IslandId",
                table: "placed_buildings",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"));

            // Every existing building belongs to a settlement: it stands on that settlement's island. Filled before the column is
            // indexed and keyed.
            migrationBuilder.Sql(
                @"UPDATE placed_buildings SET ""IslandId"" = s.""IslandId"" FROM settlements s WHERE s.""Id"" = placed_buildings.""SettlementId"";");

            migrationBuilder.CreateIndex(
                name: "IX_placed_buildings_IslandId",
                table: "placed_buildings",
                column: "IslandId");

            migrationBuilder.AddForeignKey(
                name: "FK_placed_buildings_islands_IslandId",
                table: "placed_buildings",
                column: "IslandId",
                principalTable: "islands",
                principalColumn: "Id",
                onDelete: ReferentialAction.Cascade);

            migrationBuilder.AddForeignKey(
                name: "FK_shipments_settlements_FromSettlementId",
                table: "shipments",
                column: "FromSettlementId",
                principalTable: "settlements",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);

            migrationBuilder.AddForeignKey(
                name: "FK_shipments_settlements_ToSettlementId",
                table: "shipments",
                column: "ToSettlementId",
                principalTable: "settlements",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);

            migrationBuilder.AddForeignKey(
                name: "FK_shipments_trade_offers_OfferId",
                table: "shipments",
                column: "OfferId",
                principalTable: "trade_offers",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_placed_buildings_islands_IslandId",
                table: "placed_buildings");

            migrationBuilder.DropForeignKey(
                name: "FK_shipments_settlements_FromSettlementId",
                table: "shipments");

            migrationBuilder.DropForeignKey(
                name: "FK_shipments_settlements_ToSettlementId",
                table: "shipments");

            migrationBuilder.DropForeignKey(
                name: "FK_shipments_trade_offers_OfferId",
                table: "shipments");

            migrationBuilder.DropIndex(
                name: "IX_placed_buildings_IslandId",
                table: "placed_buildings");

            migrationBuilder.DropColumn(
                name: "IslandId",
                table: "placed_buildings");

            migrationBuilder.AlterColumn<Guid>(
                name: "ToSettlementId",
                table: "shipments",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AlterColumn<Guid>(
                name: "OfferId",
                table: "shipments",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AlterColumn<Guid>(
                name: "FromSettlementId",
                table: "shipments",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AlterColumn<Guid>(
                name: "SettlementId",
                table: "placed_buildings",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"),
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);

            migrationBuilder.AddForeignKey(
                name: "FK_shipments_settlements_FromSettlementId",
                table: "shipments",
                column: "FromSettlementId",
                principalTable: "settlements",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_shipments_settlements_ToSettlementId",
                table: "shipments",
                column: "ToSettlementId",
                principalTable: "settlements",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_shipments_trade_offers_OfferId",
                table: "shipments",
                column: "OfferId",
                principalTable: "trade_offers",
                principalColumn: "Id",
                onDelete: ReferentialAction.Cascade);
        }
    }
}
