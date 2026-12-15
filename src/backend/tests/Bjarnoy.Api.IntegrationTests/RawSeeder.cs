using System.Data.Common;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>Inserts one row with the given literals, filling every other required column with a neutral default.</summary>
internal sealed class RawSeeder(GameDbContext context)
{
    public static string Id(Guid id) => $"'{id.ToString().ToUpperInvariant()}'";

    public static string Str(string value) => $"'{value}'";

    public static string Ts(DateTimeOffset value) => $"'{value:O}'::timestamptz";

    public async Task InsertAsync(string table, params (string Column, string Literal)[] values)
    {
        var connection = context.Database.GetDbConnection();
        if (connection.State != System.Data.ConnectionState.Open)
        {
            await connection.OpenAsync(TestContext.Current.CancellationToken);
        }

        var given = values.ToDictionary(v => v.Column, v => v.Literal);
        var columns = new List<string>();
        var literals = new List<string>();
        foreach (var (name, type) in await RequiredColumnsAsync(connection, table))
        {
            if (given.Remove(name, out var literal) || (literal = DefaultFor(type)) is not null)
            {
                columns.Add($"\"{name}\"");
                literals.Add(literal!);
            }
        }

        columns.AddRange(given.Keys.Select(k => $"\"{k}\""));
        literals.AddRange(given.Values);

        await using var insert = connection.CreateCommand();
        insert.CommandText = $"INSERT INTO {table} ({string.Join(", ", columns)}) VALUES ({string.Join(", ", literals)})";
        await insert.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
    }

    private async Task<List<(string Name, string Type)>> RequiredColumnsAsync(DbConnection connection, string table)
    {
        await using var command = connection.CreateCommand();
        command.CommandText =
            $"SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '{table}' AND is_nullable = 'NO' AND column_default IS NULL";

        var result = new List<(string, string)>();
        await using var reader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
        while (await reader.ReadAsync(TestContext.Current.CancellationToken))
        {
            result.Add((reader.GetString(0), reader.GetString(1)));
        }

        return result;
    }

    private static string DefaultFor(string type) => type.ToUpperInvariant() switch
    {
        "INTEGER" or "REAL" or "INT" or "BIGINT" or "SMALLINT" or "DOUBLE PRECISION" or "NUMERIC" => "0",
        "BOOLEAN" => "false",
        "UUID" => "gen_random_uuid()",
        "TEXT" or "CHARACTER VARYING" => "''",
        "TIMESTAMP WITH TIME ZONE" => "now()",
        "JSONB" or "JSON" => "'{}'",
        _ => throw new NotSupportedException($"No neutral default for column type '{type}'."),
    };
}
