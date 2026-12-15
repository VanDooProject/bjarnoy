using System.Data.Common;
using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Test-only <see cref="DbCommandInterceptor"/> that makes a lost write race on <em>one chosen settlement</em>
/// deterministic: right after the application has read that settlement with its buildings (before it saves), a
/// competing write to the same settlement runs to completion, so the application's save is based on a stale
/// <c>Version</c> and fails. Dormant until <see cref="Arm"/> is called.
/// </summary>
/// <remarks>
/// The competing write fires once per attempt: the attempt's own write (even a refused one) re-arms it, so a retry is
/// beaten again when <c>repeat</c> is set. Writes made by the competing action itself never count.
/// </remarks>
public sealed class SettlementRaceInterceptor : DbCommandInterceptor
{
    private Guid _settlementId;
    private Func<Task>? _competing;
    private bool _repeat;
    private bool _afterGroupLoad;
    private bool _busy;
    private bool _firedSinceLastWrite;

    /// <summary>How many times the competing action ran since the last <see cref="Arm"/>.</summary>
    public int Fired { get; private set; }

    /// <summary>
    /// Races reads of <paramref name="settlementId"/>: <paramref name="competing"/> runs after the first such read of
    /// each attempt, once when <paramref name="repeat"/> is false, on every attempt when it is true.
    /// </summary>
    /// <param name="afterGroupLoad">
    /// Fire after the last query of the settlement's linked-group load (the hosted-armies read) instead of after the
    /// first settlement read, so the outer request holds a fully stale group when the competing write commits.
    /// </param>
    public void Arm(Guid settlementId, Func<Task> competing, bool repeat, bool afterGroupLoad = false)
    {
        _afterGroupLoad = afterGroupLoad;
        _settlementId = settlementId;
        _competing = competing;
        _repeat = repeat;
        _firedSinceLastWrite = false;
        Fired = 0;
    }

    public void Disarm() => _competing = null;

    /// <summary>Changes the settlement through its own context, which bumps its concurrency token like any player write.</summary>
    public static async Task BumpAsync(IServiceProvider services, Guid settlementId, CancellationToken cancellationToken)
    {
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<WorldDbContext>();
        var settlement = await db.Settlements.SingleAsync(s => s.Id == settlementId, cancellationToken);
        settlement.StockWood += 1;
        await db.SaveChangesAsync(cancellationToken);
    }

    public override async ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command,
        CommandExecutedEventData eventData,
        DbDataReader result,
        CancellationToken cancellationToken = default)
    {
        if (!_busy && IsWrite(command))
        {
            _firedSinceLastWrite = false;
        }

        if (_competing is { } competing && !_busy && !_firedSinceLastWrite && IsTrigger(command))
        {
            if (!_repeat)
            {
                _competing = null;
            }

            _firedSinceLastWrite = true;
            _busy = true;
            try
            {
                Fired++;
                await competing();
            }
            finally
            {
                _busy = false;
            }
        }

        return result;
    }

    private static bool IsWrite(DbCommand command)
    {
        var text = command.CommandText.AsSpan().TrimStart();
        return text.StartsWith("UPDATE", StringComparison.Ordinal)
            || text.StartsWith("INSERT", StringComparison.Ordinal)
            || text.StartsWith("DELETE", StringComparison.Ordinal);
    }

    private bool IsTrigger(DbCommand command) => _afterGroupLoad ? IsHostedArmiesReadOfTarget(command) : IsFullReadOfTarget(command);

    private bool IsHostedArmiesReadOfTarget(DbCommand command) =>
        command.CommandText.Contains("armies", StringComparison.Ordinal)
        && command.Parameters.Cast<DbParameter>().Any(p => p.Value is IEnumerable<Guid> ids && ids.Contains(_settlementId));

    private bool IsFullReadOfTarget(DbCommand command) =>
        // Npgsql emits identifiers bare ("FROM settlements AS s") unless they need quoting.
        command.CommandText.Contains("FROM settlements ", StringComparison.Ordinal)
        // A full read with the buildings, or the linked-group load's read of the settlement's own row with its world (the
        // load then reads the buildings through the group query, which names the island and owner, not the settlement).
        && (command.CommandText.Contains("placed_buildings", StringComparison.Ordinal)
            || command.CommandText.Contains("JOIN worlds ", StringComparison.Ordinal))
        && command.Parameters.Cast<DbParameter>().Any(p => Guid.TryParse(p.Value?.ToString(), out var id) && id == _settlementId);
}
