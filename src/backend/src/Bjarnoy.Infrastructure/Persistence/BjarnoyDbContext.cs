using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Storage;

namespace Bjarnoy.Infrastructure.Persistence;

/// <summary>
/// Shared base of the game's contexts: the unit-of-work machinery
/// (<see cref="ConcurrentWriteExecutor"/>) and the SaveChanges hooks every
/// settlement write depends on.
/// </summary>
public abstract class BjarnoyDbContext : DbContext
{
    protected BjarnoyDbContext(DbContextOptions options)
        : base(options)
    {
        // Writes that bypass SaveChanges (ExecuteUpdate) publish through the bus the interceptor was registered with.
        Outbox.Bus = options.Extensions.OfType<Microsoft.EntityFrameworkCore.Infrastructure.CoreOptionsExtension>()
            .SelectMany(e => e.Interceptors ?? [])
            .OfType<PushOutboxInterceptor>()
            .FirstOrDefault()?.Bus;
    }

    /// <summary>
    /// The push events this context's writes want to publish; see <see cref="PushOutbox"/>. Published by
    /// <see cref="PushOutboxInterceptor"/> after a successful save, or after the unit of work's commit.
    /// One per context: the world and the account side each hold back their own until their own commit.
    /// </summary>
    public PushOutbox Outbox { get; } = new();

    /// <summary>
    /// Set by <see cref="ConcurrentWriteExecutor"/> while it runs a request as
    /// one unit of work. While set, the first <c>SaveChanges</c> lazily opens
    /// a transaction (see <see cref="SaveChangesAsync(bool, CancellationToken)"/>).
    /// </summary>
    internal bool UnitOfWorkActive { get; set; }

    /// <summary>Raised by <see cref="ClearTracking"/>: whatever was loaded from this context is no longer tracked (<see cref="Services.WorldClaims"/>).</summary>
    internal event Action? TrackingCleared;

    /// <summary>
    /// Registers <paramref name="clear"/> to empty <paramref name="collection"/> whenever <see cref="ClearTracking"/> runs, and returns
    /// it: for per-request bookkeeping of a scoped service that a retry of <see cref="ConcurrentWriteExecutor"/> (which re-runs the
    /// request on the same service instance) must not carry over from the failed attempt.
    /// </summary>
    internal T ClearedWithTracking<T>(T collection, Action<T> clear)
    {
        TrackingCleared += () => clear(collection);
        return collection;
    }

    /// <summary>
    /// Forgets every tracked entity (a retry of <see cref="ConcurrentWriteExecutor"/>, the next item of a scheduler, a lost write
    /// race) and tells whoever holds state loaded from the tracked rows. The one way to clear the change tracker of a game
    /// context: a bare <c>ChangeTracker.Clear()</c> leaves such state pointing at detached rows.
    /// </summary>
    public void ClearTracking()
    {
        ChangeTracker.Clear();
        TrackingCleared?.Invoke();
    }

    /// <summary>The transaction this context began for the unit of work, if any.</summary>
    private IDbContextTransaction? _unitOfWorkTransaction;

    /// <summary>Actions queued by <see cref="OnCommitted"/> for the current attempt.</summary>
    private readonly List<Action> _afterCommit = [];

    /// <summary>
    /// Runs <paramref name="action"/> once the current unit of work has
    /// committed — for side effects that must not be visible before the data
    /// they describe is (a cache invalidation: a concurrent reader between an
    /// early invalidation and the commit would re-cache the stale rows).
    /// </summary>
    /// <remarks>
    /// Inside a unit of work the action is queued and runs after
    /// <see cref="CommitUnitOfWorkAsync"/> succeeds — also when the attempt
    /// never opened a transaction. A rolled-back or retried attempt drops its
    /// queue (the retry registers its own). Outside a unit of work there is no
    /// later commit to wait for, so it runs immediately.
    /// </remarks>
    public void OnCommitted(Action action)
    {
        ArgumentNullException.ThrowIfNull(action);

        if (UnitOfWorkActive)
        {
            _afterCommit.Add(action);
        }
        else
        {
            action();
        }
    }

    /// <summary>Commits the unit of work's transaction, if this context began one, then publishes (see <see cref="PublishCommitted"/>).</summary>
    internal async Task CommitUnitOfWorkAsync(CancellationToken cancellationToken)
    {
        await CommitTransactionAsync(cancellationToken).ConfigureAwait(false);
        PublishCommitted();
    }

    /// <summary>Commits the unit of work's transaction, if this context began one. Publishes nothing: see <see cref="PublishCommitted"/>.</summary>
    internal async Task CommitTransactionAsync(CancellationToken cancellationToken)
    {
        var transaction = _unitOfWorkTransaction;
        _unitOfWorkTransaction = null;
        if (transaction is not null)
        {
            await using (transaction.ConfigureAwait(false))
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
    }

    /// <summary>Publishes the push outbox and runs the <see cref="OnCommitted"/> actions. Only after this context's rows are committed.</summary>
    internal void PublishCommitted()
    {
        // First: an after-commit action that throws must not drop the events of changes that are committed.
        Outbox.OnCommitted();

        var actions = _afterCommit.ToArray();
        _afterCommit.Clear();
        foreach (var action in actions)
        {
            action();
        }
    }

    /// <summary>Rolls back (by disposing) the unit of work's transaction, if this context began one, and drops the <see cref="OnCommitted"/> actions.</summary>
    internal async Task RollbackUnitOfWorkAsync()
    {
        _afterCommit.Clear();
        Outbox.OnRolledBack();
        var transaction = _unitOfWorkTransaction;
        _unitOfWorkTransaction = null;
        if (transaction is not null)
        {
            await transaction.DisposeAsync().ConfigureAwait(false);
        }
    }

    /// <inheritdoc />
    /// <remarks>
    /// Two things happen here that every settlement write depends on, see
    /// <see cref="SettlementEntity.Version"/> (issue #341): the settlement's
    /// concurrency token is bumped, and — inside a unit of work — a
    /// transaction is opened on demand so a request that saves several times
    /// commits all-or-nothing. It is lazy on purpose: a read-only request never
    /// saves, so it never holds a transaction.
    /// </remarks>
    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        BumpConcurrencyTokens();
        if (UnitOfWorkActive && _unitOfWorkTransaction is null && Database.CurrentTransaction is null)
        {
            _unitOfWorkTransaction = Database.BeginTransaction();
        }

        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    /// <inheritdoc cref="SaveChanges(bool)"/>
    public override async Task<int> SaveChangesAsync(
        bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        BumpConcurrencyTokens();
        if (UnitOfWorkActive && _unitOfWorkTransaction is null && Database.CurrentTransaction is null)
        {
            _unitOfWorkTransaction = await Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        }

        return await base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Keeps the stored box around an army's route (<see cref="ArmyEntity.RouteQMin"/>) in step with the route being saved.</summary>
    private static void StoreRouteBox(EntityEntry<ArmyEntity> entry)
    {
        var box = ArmyRouteBox.Around(
            entry.Entity.Path.Concat(entry.Entity.ReturnPath).Select(p => new HexCoord(p.Q, p.R))) ?? default;
        entry.Property(a => a.RouteQMin).CurrentValue = box.QMin;
        entry.Property(a => a.RouteQMax).CurrentValue = box.QMax;
        entry.Property(a => a.RouteRMin).CurrentValue = box.RMin;
        entry.Property(a => a.RouteRMax).CurrentValue = box.RMax;
    }

    /// <summary>
    /// A building a settlement dropped from its list (razed, decayed, cancelled) is gone: with the settlement link now optional, EF would
    /// only clear the link and keep the row, so every row that lost its settlement without
    /// <see cref="PlacedBuildingEntity.ReleaseToNoOne"/> is deleted here.
    /// </summary>
    private void DeleteSeveredBuildings()
    {
        foreach (var entry in ChangeTracker.Entries<PlacedBuildingEntity>().ToList())
        {
            if (entry.State == EntityState.Modified
                && entry.Entity.SettlementId is null
                && !entry.Entity.IsReleasedToNoOne
                && entry.Property(b => b.SettlementId).OriginalValue is not null)
            {
                entry.State = EntityState.Deleted;
            }
        }
    }

    /// <summary>
    /// A building row always carries the island it stands on (<see cref="PlacedBuildingEntity.IslandId"/>): a new one of a settlement that
    /// does not name it yet gets its settlement's island, so a row added through the context directly cannot end up on no island.
    /// </summary>
    private void FillBuildingIslands()
    {
        var added = ChangeTracker.Entries<PlacedBuildingEntity>()
            .Where(e => e.State == EntityState.Added && e.Entity.IslandId == Guid.Empty && e.Entity.SettlementId is not null)
            .Select(e => e.Entity)
            .ToList();
        if (added.Count == 0)
        {
            return;
        }

        var tracked = ChangeTracker.Entries<SettlementEntity>().ToDictionary(e => e.Entity.Id, e => e.Entity.IslandId);
        foreach (var building in added)
        {
            var settlementId = building.SettlementId!.Value;
            building.IslandId = tracked.TryGetValue(settlementId, out var islandId)
                ? islandId
                : Set<SettlementEntity>().AsNoTracking().Where(s => s.Id == settlementId).Select(s => s.IslandId).First();
        }
    }

    /// <summary>
    /// The armies whose unit stacks (the child rows) are added, changed or removed: an army changes with its stacks even when its own
    /// row does not, so both its version token and what is published about it (<see cref="Push.PushCapture"/>) follow them.
    /// </summary>
    /// <param name="detect">False when the caller has just scanned the graph.</param>
    internal HashSet<Guid> ArmiesWithChangedStacks(bool detect = true)
    {
        if (detect)
        {
            ChangeTracker.DetectChanges();
        }

        return
        [
            .. ChangeTracker.Entries<ArmyUnitStackEntity>()
                .Where(e => e.State is EntityState.Added or EntityState.Modified or EntityState.Deleted)
                .Select(e => e.Entity.ArmyId),
        ];
    }

    /// <summary>
    /// Gives every settlement that is about to be written a fresh
    /// <see cref="SettlementEntity.Version"/> — including one whose only change
    /// is a child row (building, queue order, garrison stack, training order),
    /// which EF would otherwise not touch at all — and every modified trade offer a fresh <see cref="TradeOfferEntity.Version"/>.
    /// </summary>
    private void BumpConcurrencyTokens()
    {
        // One scan of the tracked graph is enough: the passes below only read entry states and set values through the entries. With
        // auto-detect on, every Entries() call would scan the whole graph again (a loaded linked group is hundreds of rows), about
        // eight times per save. SaveChanges scans once more after this, so a value set on an entity directly is still written.
        ChangeTracker.DetectChanges();
        var autoDetect = ChangeTracker.AutoDetectChangesEnabled;
        ChangeTracker.AutoDetectChangesEnabled = false;
        try
        {
            BumpDetectedConcurrencyTokens();
        }
        finally
        {
            ChangeTracker.AutoDetectChangesEnabled = autoDetect;
        }
    }

    private void BumpDetectedConcurrencyTokens()
    {
        FillBuildingIslands();
        DeleteSeveredBuildings();

        var touched = new HashSet<Guid>();
        var touchedArmies = ArmiesWithChangedStacks(detect: false);
        foreach (var entry in ChangeTracker.Entries())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified or EntityState.Deleted))
            {
                continue;
            }

            switch (entry.Entity)
            {
                case SettlementEntity settlement when entry.State == EntityState.Modified:
                    touched.Add(settlement.Id);
                    break;
                case GatheringEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(GatheringEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case CampStateEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(CampStateEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case PlayerRenownEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(PlayerRenownEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case TradeOfferEntity when entry.State == EntityState.Modified:
                    entry.Property(nameof(TradeOfferEntity.Version)).CurrentValue = Guid.NewGuid();
                    break;
                case PlacedBuildingEntity { SettlementId: { } owner }:
                    touched.Add(owner);
                    break;
                case BuildOrderEntity child:
                    touched.Add(child.SettlementId);
                    break;
                case UnitStackEntity child:
                    touched.Add(child.SettlementId);
                    break;
                case TrainingOrderEntity child:
                    touched.Add(child.SettlementId);
                    break;
            }
        }

        foreach (var entry in ChangeTracker.Entries<ArmyEntity>())
        {
            if (entry.State is EntityState.Added or EntityState.Modified)
            {
                StoreRouteBox(entry);
            }

            // A new army has nothing stale to protect; a deleted one is guarded by the token in its DELETE already.
            if (entry.State == EntityState.Modified
                || (entry.State == EntityState.Unchanged && touchedArmies.Contains(entry.Entity.Id)))
            {
                entry.Property(a => a.Version).CurrentValue = Guid.NewGuid();
            }
        }

        if (touched.Count == 0)
        {
            return;
        }

        foreach (var entry in ChangeTracker.Entries<SettlementEntity>())
        {
            // Added/Deleted settlements carry no stale read to protect; a
            // parent that is not tracked cannot be bumped (nothing loaded it).
            if (entry.State is EntityState.Unchanged or EntityState.Modified
                && touched.Contains(entry.Entity.Id))
            {
                entry.Property(s => s.Version).CurrentValue = Guid.NewGuid();
            }
        }
    }
}
