using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Bjarnoy.Migrations.PostgreSql.Migrations
{
    /// <summary>
    /// Creates the <c>pg_stat_statements</c> view. The server also has to load
    /// the library at start (<c>shared_preload_libraries</c>, set by
    /// deploy/docker-compose.yaml and the AppHost); without it the extension
    /// still installs, only reading the view fails.
    /// </summary>
    [DbContext(typeof(GameDbContext))]
    [Migration("20261128120000_AddPgStatStatements")]
    public partial class AddPgStatStatements : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("CREATE EXTENSION IF NOT EXISTS pg_stat_statements;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("DROP EXTENSION IF EXISTS pg_stat_statements;");
        }
    }
}
