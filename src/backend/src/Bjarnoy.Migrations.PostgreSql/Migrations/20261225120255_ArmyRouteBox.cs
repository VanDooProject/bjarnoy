using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <inheritdoc />
    public partial class ArmyRouteBox : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // The default is a box around everything: an army inserted by a server that does not know these columns yet
            // (still running while this migration ran) is never left out of a read. This version always writes the real box.
            migrationBuilder.AddColumn<int>(
                name: "RouteQMax",
                table: "armies",
                type: "integer",
                nullable: false,
                defaultValue: int.MaxValue);

            migrationBuilder.AddColumn<int>(
                name: "RouteQMin",
                table: "armies",
                type: "integer",
                nullable: false,
                defaultValue: int.MinValue);

            migrationBuilder.AddColumn<int>(
                name: "RouteRMax",
                table: "armies",
                type: "integer",
                nullable: false,
                defaultValue: int.MaxValue);

            migrationBuilder.AddColumn<int>(
                name: "RouteRMin",
                table: "armies",
                type: "integer",
                nullable: false,
                defaultValue: int.MinValue);

            // Armies already marching: the box around their stored routes ("q,r q,r ...", HexListConverter).
            migrationBuilder.Sql(
                """
                UPDATE armies AS a
                SET "RouteQMin" = b.qmin, "RouteQMax" = b.qmax, "RouteRMin" = b.rmin, "RouteRMax" = b.rmax
                FROM (
                    SELECT x."Id",
                        min(split_part(p, ',', 1)::int) AS qmin, max(split_part(p, ',', 1)::int) AS qmax,
                        min(split_part(p, ',', 2)::int) AS rmin, max(split_part(p, ',', 2)::int) AS rmax
                    FROM armies AS x
                    CROSS JOIN LATERAL unnest(string_to_array(x."Path" || ' ' || x."ReturnPath", ' ')) AS p
                    WHERE p <> ''
                    GROUP BY x."Id") AS b
                WHERE a."Id" = b."Id";
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "RouteQMax",
                table: "armies");

            migrationBuilder.DropColumn(
                name: "RouteQMin",
                table: "armies");

            migrationBuilder.DropColumn(
                name: "RouteRMax",
                table: "armies");

            migrationBuilder.DropColumn(
                name: "RouteRMin",
                table: "armies");
        }
    }
}
