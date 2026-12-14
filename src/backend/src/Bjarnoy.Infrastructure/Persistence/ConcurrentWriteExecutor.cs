using Bjarnoy.Infrastructure.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>
/// Runs one request as a unit of work that survives losing a write race:
/// if a concurrent writer changed a settlement between this request's read
/// and its save, the whole request is re-run against fresh state (issue #341).
/// </summary>
/// <remarks>
/// <para>
/// Works together with <see cref="SettlementEntity.Version"/>'s concurrency
/// token, which turns a lost update into a <see cref="DbUpdateConcurrencyException"/>,
/// and with the lazy transaction of <see cref="WorldDbContext"/> and <see cref="GameDbContext"/> (the unit of work covers both: world commits first, then account), which makes a
/// request that saves more than once (army arrival, trade, founding, renown
/// collection) commit all-or-nothing when the attempt ends. A request that
/// only reads never opens a transaction.
/// </para>
/// <para>
/// The action must be safe to re-run from the top: a retry clears the change
/// tracker and repeats it, so it must not do anything irreversible outside the
/// database. An action that opens its own transaction (the world reseed does)
/// is left alone — this only commits a transaction it began itself.
/// </para>
/// </remarks>
public sealed class ConcurrentWriteExecutor(
    WorldDbContext worldDb, GameDbContext accountDb, ILogger<ConcurrentWriteExecutor> logger)
{
    /// <summary>Attempts before giving up with <see cref="ConcurrentUpdateException"/>.</summary>
    public const int MaxAttempts = 3;

    public async Task<T> ExecuteAsync<T>(Func<CancellationToken, Task<T>> action, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(action);

        for (var attempt = 1; ; attempt++)
        {
            worldDb.UnitOfWorkActive = true;
            accountDb.UnitOfWorkActive = true;
            var worldCommitted = false;
            var worldPublished = false;
            try
            {
                var result = await action(cancellationToken).ConfigureAwait(false);

                // World first, then account: the world rows are the ones a lost write race is about, so a retry
                // is still possible while nothing has been committed. Once the world side is committed the request
                // cannot be re-run safely any more, so a failing account commit is not retried.
                await worldDb.CommitTransactionAsync(cancellationToken).ConfigureAwait(false);
                worldCommitted = true;
                await accountDb.CommitTransactionAsync(cancellationToken).ConfigureAwait(false);

                // Only now, with both sides committed, push events and after-commit actions go out: a client that
                // refetches on a push must see the account rows (premium days, ...) too.
                worldDb.PublishCommitted();
                worldPublished = true;
                accountDb.PublishCommitted();
                return result;
            }
            catch (Exception ex) when (!worldCommitted && IsRetryable(ex))
            {
                await RollbackAsync().ConfigureAwait(false);
                worldDb.ClearTracking();
                accountDb.ClearTracking();

                if (attempt >= MaxAttempts)
                {
                    throw new ConcurrentUpdateException(attempt, ex);
                }

                logger.LogWarning(
                    ex,
                    "Concurrent write conflict (attempt {Attempt} of {MaxAttempts}); re-running the request.",
                    attempt,
                    MaxAttempts);
            }
            catch
            {
                if (worldCommitted && !worldPublished)
                {
                    // The account commit failed after the world rows were committed: the world's events still go
                    // out (they describe committed rows), the account's are dropped by the rollback below.
                    try
                    {
                        worldDb.PublishCommitted();
                    }
                    finally
                    {
                        await RollbackAsync().ConfigureAwait(false);
                    }

                    throw;
                }

                await RollbackAsync().ConfigureAwait(false);
                throw;
            }
            finally
            {
                worldDb.UnitOfWorkActive = false;
                accountDb.UnitOfWorkActive = false;
            }
        }
    }

    /// <summary>Rolls back both contexts' transactions and drops their queued after-commit actions.</summary>
    private async Task RollbackAsync()
    {
        await worldDb.RollbackUnitOfWorkAsync().ConfigureAwait(false);
        await accountDb.RollbackUnitOfWorkAsync().ConfigureAwait(false);
    }

    /// <summary>
    /// Unique indexes on rows that belong to one settlement and are only ever
    /// written together with its Version-guarded row. A stale read that
    /// re-inserts such a row shows up as a unique violation instead of a
    /// concurrency exception: PostgreSQL aborts the whole batch at the INSERT,
    /// so EF never inspects the 0-row <c>UPDATE ... WHERE Version = N</c> that
    /// precedes it. Re-running the request re-reads the settled state.
    /// Other unique violations are domain outcomes and must not be retried.
    /// </summary>
    internal static readonly IReadOnlySet<string> SettlementChildUniqueIndexes = new HashSet<string>(StringComparer.Ordinal)
    {
        "IX_unit_stacks_SettlementId_SpotQ_SpotR_UnitType",
        "IX_placed_buildings_SettlementId_Q_R",
        "IX_build_orders_SettlementId_Q_R_TargetLevel",
    };

    /// <summary>
    /// The primary keys of a world's stored claim coverage (<c>docs/tech/realm-claims.md</c>): two requests recomputing the same world
    /// from the same stored state insert the same new rows (or the world's first state row), and PostgreSQL aborts the batch at the
    /// INSERT before EF inspects the version check. The re-run reads what the winner stored.
    /// </summary>
    internal static readonly IReadOnlySet<string> WorldClaimPrimaryKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "PK_realm_claim_coverage",
        "PK_world_claim_state",
    };

    /// <summary>The primary key of the stored explored chunks: two writers inserting the same new chunk collide on it.</summary>
    internal const string ExploredChunkPrimaryKey = "PK_player_explored_chunks";

    /// <summary>The primary key of a camp's stored state: two first fights at one pristine camp both insert its row and collide on it.</summary>
    internal const string CampStatePrimaryKey = "PK_camp_states";

    /// <summary>The primary key of a player's renown row in a world: two first accruals of one player both insert it and collide on it.</summary>
    internal const string PlayerRenownPrimaryKey = "PK_player_renown";

    internal static bool IsExploredChunkInsertRace(Exception exception)
    {
        for (var ex = exception; ex is not null; ex = ex.InnerException)
        {
            if (ex is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: ExploredChunkPrimaryKey })
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// A lost optimistic-concurrency race, or the database refusing a
    /// transaction that a concurrent one made impossible: a
    /// PostgreSQL serialization failure or deadlock. Provider
    /// errors usually arrive wrapped in <see cref="DbUpdateException"/>. Also
    /// a unique violation on one of <see cref="SettlementChildUniqueIndexes"/>,
    /// which is the same lost race seen through a different error, one on <see cref="WorldClaimPrimaryKeys"/> (a concurrent recompute of the world's coverage), and one on <see cref="ExploredChunkPrimaryKey"/>
    /// (a concurrent fog read inserted the same explored chunk first; the re-run merges into its row), and one on <see cref="PlayerRenownPrimaryKey"/> (a concurrent first renown accrual).
    /// </summary>
    internal static bool IsRetryable(Exception exception)
    {
        for (var ex = exception; ex is not null; ex = ex.InnerException)
        {
            switch (ex)
            {
                case DbUpdateConcurrencyException:
                    return true;
                case PostgresException { SqlState: "40001" or "40P01" }:
                    return true;
                case PostgresException { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: { } constraint }
                    when SettlementChildUniqueIndexes.Contains(constraint) || WorldClaimPrimaryKeys.Contains(constraint) || constraint is ExploredChunkPrimaryKey or CampStatePrimaryKey or PlayerRenownPrimaryKey:
                    return true;
            }
        }

        return false;
    }
}
