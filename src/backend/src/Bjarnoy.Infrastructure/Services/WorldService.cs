using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Runes;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Push;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// A world's spawn spots (island start positions): how many exist, and how
/// many new players could still found on them right now — see
/// <see cref="WorldService.GetSpawnCapacityAsync"/>.
/// </summary>
public readonly record struct SpawnCapacity(int Free, int Total);

/// <summary>Raised when a world cannot be created as asked.</summary>
public sealed class WorldCreationException(string message) : Exception(message);

/// <summary>Why <see cref="WorldService.ReseedAsync"/> did or did not reseed a world.</summary>
public enum ReseedOutcome
{
    /// <summary>The world was regenerated; its old islands and settlements are gone.</summary>
    Reseeded = 0,

    /// <summary>No world with that id.</summary>
    WorldNotFound,

    /// <summary>
    /// The world holds at least one settlement owned by a real player who is
    /// not the acting admin. Reseeding would destroy their progress, so it is
    /// refused outright rather than confirmed away — see issue #133.
    /// </summary>
    RealPlayersPresent,

    /// <summary>The candidate seed produced no islands at all, so it is not a usable map.</summary>
    NoIslands,
}

/// <param name="Outcome">Whether the reseed happened, and why not if it didn't.</param>
/// <param name="World">The reseeded world; null unless <paramref name="Outcome"/> is <see cref="ReseedOutcome.Reseeded"/>.</param>
/// <param name="IslandCount">Islands the new seed produced.</param>
/// <param name="DeletedSettlements">
/// Settlements destroyed by the reseed — the acting admin's own and abandoned
/// ones only, since anything else would have blocked it.
/// </param>
/// <param name="BlockingPlayers">
/// Distinct real, non-acting-admin owners standing in the way, when
/// <paramref name="Outcome"/> is <see cref="ReseedOutcome.RealPlayersPresent"/>.
/// </param>
public sealed record ReseedResult(
    ReseedOutcome Outcome,
    WorldEntity? World = null,
    int IslandCount = 0,
    int DeletedSettlements = 0,
    int BlockingPlayers = 0);

/// <summary>
/// Creates and reads worlds: runs the generator, stores what the client cannot
/// derive, and answers terrain queries from the stored seed.
/// </summary>
public sealed class WorldService(
    WorldDbContext dbContext,
    TimeProvider timeProvider,
    ILogger<WorldService> logger)
{
    private readonly WorldDbContext _dbContext = dbContext;
    private readonly TimeProvider _timeProvider = timeProvider;
    private readonly ILogger<WorldService> _logger = logger;

    /// <summary>
    /// Worlds where nobody picked the seed (<see cref="CreateWorldAsync"/>'s
    /// <c>autoSeed</c> true) get this many draws before a run of bad luck
    /// surfaces as a failure — see <see cref="GenerateWithRetryAsync"/>.
    /// </summary>
    private const int MaxAutoSeedAttempts = 10;

    /// <summary>
    /// Generates a world and persists it: the seed and its parameters, plus the
    /// islands the flood fill found and the plots players can be founded on.
    /// </summary>
    /// <param name="autoSeed">
    /// True when nobody chose <paramref name="options"/>'s seed on purpose
    /// (it was drawn at random for them): a seed that happens to produce no
    /// islands is then this method's problem to route around, not a
    /// creation failure to report back. False for an admin's explicit seed
    /// (including a reseed's candidate), where a no-islands result is
    /// meaningful feedback about the seed they picked and must surface as
    /// one — see <see cref="ReseedAsync"/> and <see cref="PreviewAsync"/>.
    /// </param>
    public async Task<WorldEntity> CreateWorldAsync(
        string name,
        WorldGenerationOptions options,
        int maxPlayers,
        bool autoSeed = false,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxPlayers);

        options.Validate();

        if (await _dbContext.Worlds.AnyAsync(w => w.Name == name, cancellationToken).ConfigureAwait(false))
        {
            throw new WorldCreationException($"A world named '{name}' already exists.");
        }

        var (generated, usedOptions) = await GenerateWithRetryAsync(options, autoSeed, cancellationToken)
            .ConfigureAwait(false);

        if (!HasFoundableIslands(generated))
        {
            throw new WorldCreationException(
                $"Seed {usedOptions.Seed} at radius {usedOptions.Radius} produced no islands. " +
                "Try another seed or a larger radius.");
        }

        var world = new WorldEntity
        {
            Name = name,
            MaxPlayers = maxPlayers,
            CreatedAt = _timeProvider.GetUtcNow(),
        };
        FillWorld(world, generated, usedOptions);

        _dbContext.Worlds.Add(world);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException)
        {
            // The AnyAsync check above is a courtesy, not a lock: two callers
            // racing to create a world with the same name both pass it, and
            // only the unique index on Name actually decides. Without this
            // catch the loser gets a raw 500 instead of the same
            // WorldCreationException (409) the earlier check already
            // promises — see SettlementService.FoundAsync's identical
            // PlotTaken race for the same reasoning.
            _dbContext.Entry(world).State = EntityState.Detached;
            throw new WorldCreationException($"A world named '{name}' already exists.");
        }

        _logger.LogInformation(
            "World {World} ({WorldId}) created with {Islands} islands and {Land} land hexes.",
            name, world.Id, generated.Islands.Count, generated.LandTileCount);

        return world;
    }

    /// <summary>
    /// First half of the admin creation flow: stores the world as <see cref="WorldStatus.Creating"/> with its generation
    /// parameters and no islands, so the request can answer at once. <see cref="CompleteWorldCreationAsync"/> generates the map.
    /// A <see cref="WorldStatus.Failed"/> world of the same name is replaced, so a failed attempt never blocks its name.
    /// </summary>
    public async Task<WorldEntity> BeginWorldCreationAsync(
        string name,
        WorldGenerationOptions options,
        int maxPlayers,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        ArgumentNullException.ThrowIfNull(options);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxPlayers);

        options.Validate();

        var sameName = await _dbContext.Worlds.AsNoTracking()
            .Where(w => w.Name == name)
            .Select(w => w.Status)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
        if (sameName.Any(status => status != WorldStatus.Failed))
        {
            throw new WorldCreationException($"A world named '{name}' already exists.");
        }

        await _dbContext.Worlds.Where(w => w.Name == name && w.Status == WorldStatus.Failed)
            .ExecuteDeleteAsync(cancellationToken)
            .ConfigureAwait(false);

        var world = new WorldEntity
        {
            Name = name,
            MaxPlayers = maxPlayers,
            Status = WorldStatus.Creating,
            CreatedAt = _timeProvider.GetUtcNow(),
        };
        world.ApplyGenerationOptions(options);
        _dbContext.Worlds.Add(world);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException)
        {
            // Same name race as in CreateWorldAsync: the unique index decides.
            _dbContext.Entry(world).State = EntityState.Detached;
            throw new WorldCreationException($"A world named '{name}' already exists.");
        }

        return world;
    }

    /// <summary>
    /// Second half: generates the map of a <see cref="WorldStatus.Creating"/> world and stores its islands, then
    /// activates it. A map that cannot be used, or an error, leaves the world <see cref="WorldStatus.Failed"/> with the reason.
    /// </summary>
    /// <param name="autoSeed">See <see cref="CreateWorldAsync"/>: the seed was drawn at random, so an island-less draw is redrawn.</param>
    public async Task CompleteWorldCreationAsync(Guid worldId, bool autoSeed, CancellationToken cancellationToken = default)
    {
        try
        {
            var stored = await _dbContext.Worlds.AsNoTracking().FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken)
                .ConfigureAwait(false);
            if (stored is null || stored.Status != WorldStatus.Creating)
            {
                return;
            }

            var (generated, usedOptions) = await GenerateWithRetryAsync(stored.ToGenerationOptions(), autoSeed, cancellationToken)
                .ConfigureAwait(false);

            if (!HasFoundableIslands(generated))
            {
                await FailWorldCreationAsync(
                    worldId,
                    $"Seed {usedOptions.Seed} at radius {usedOptions.Radius} produced no islands. Try another seed or a larger radius.",
                    cancellationToken).ConfigureAwait(false);
                return;
            }

            // Loaded only now, after the minute of generation, so a settings change made meanwhile is not overwritten.
            var world = await _dbContext.Worlds.FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);
            if (world is null || world.Status != WorldStatus.Creating)
            {
                return;
            }

            FillWorld(world, generated, usedOptions);
            world.Status = WorldStatus.Active;
            world.CreationError = null;
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            // The world was readable (and its empty island list cacheable) while it was still being generated.
            WorldIslandCaches.Invalidate(worldId);

            _logger.LogInformation(
                "World {World} ({WorldId}) created with {Islands} islands and {Land} land hexes.",
                world.Name, world.Id, generated.Islands.Count, generated.LandTileCount);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogError(ex, "Creating world {WorldId} failed.", worldId);
            _dbContext.ClearTracking();
            await FailWorldCreationAsync(worldId, "Generating the map failed; see the server log.", CancellationToken.None)
                .ConfigureAwait(false);
        }
    }

    /// <summary>
    /// Marks every world still <see cref="WorldStatus.Creating"/> that was created before <paramref name="startedAt"/> as
    /// failed: the process started at that instant, so no generation of those can be running — a restart interrupted them.
    /// </summary>
    public async Task FailInterruptedWorldCreationsAsync(DateTimeOffset startedAt, CancellationToken cancellationToken = default)
    {
        // Filtered in memory (a leftover from SQLite support; can move into SQL).
        var creating = await _dbContext.Worlds.AsNoTracking()
            .Where(w => w.Status == WorldStatus.Creating)
            .Select(w => new { w.Id, w.CreatedAt })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        foreach (var id in creating.Where(w => w.CreatedAt < startedAt).Select(w => w.Id))
        {
            await FailWorldCreationAsync(id, "Creation was interrupted by a restart. Create the world again.", cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private async Task FailWorldCreationAsync(Guid worldId, string reason, CancellationToken cancellationToken)
    {
        await _dbContext.Worlds
            .Where(w => w.Id == worldId && w.Status == WorldStatus.Creating)
            .ExecuteUpdateAsync(
                w => w.SetProperty(x => x.Status, WorldStatus.Failed).SetProperty(x => x.CreationError, reason),
                cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>Puts a generated map into a world: its parameters (the seed may have been redrawn) and its islands.</summary>
    private static void FillWorld(WorldEntity world, GeneratedWorld generated, WorldGenerationOptions usedOptions)
    {
        world.ApplyGenerationOptions(usedOptions);

        foreach (var island in generated.Islands)
        {
            world.Islands.Add(ToIslandEntity(world.Id, island));
        }
    }

    /// <summary>
    /// Runs the generator, redrawing the seed and trying again when
    /// <paramref name="autoSeed"/> is set and the draw produces no islands —
    /// roughly 1 in 10 random seeds do at the radii this game uses, and
    /// nobody chose this one on purpose, so it is this method's problem to
    /// route around rather than a failure to hand back to whoever asked for
    /// "just create me a world". Gives up after <see cref="MaxAutoSeedAttempts"/>
    /// draws (or immediately, when <paramref name="autoSeed"/> is false) and
    /// returns whatever the last attempt produced, islands or none, leaving
    /// the caller to report it.
    /// </summary>
    private async Task<(GeneratedWorld Generated, WorldGenerationOptions Options)> GenerateWithRetryAsync(
        WorldGenerationOptions options,
        bool autoSeed,
        CancellationToken cancellationToken)
    {
        var candidate = options;
        for (var attempt = 1; ; attempt++)
        {
            _logger.LogInformation(
                "Generating world from seed {Seed} at radius {Radius}.", candidate.Seed, candidate.Radius);

            // Generation is CPU-bound and can take a while for a large
            // radius, so it runs off the request thread.
            var generated = await Task.Run(
                () => new WorldGenerator(candidate).Generate(cancellationToken),
                cancellationToken).ConfigureAwait(false);

            if (HasFoundableIslands(generated) || !autoSeed || attempt >= MaxAutoSeedAttempts)
            {
                return (generated, candidate);
            }

            _logger.LogInformation(
                "Auto-drawn seed {Seed} at radius {Radius} produced no islands; drawing another (attempt {Attempt}).",
                candidate.Seed, candidate.Radius, attempt);
            candidate = candidate with { Seed = Random.Shared.Next() };
        }
    }

    /// <summary>
    /// Runs the generator against <paramref name="options"/> and hands back the
    /// result without touching the database at all — the "what would this seed
    /// look like?" query behind the admin seed preview (issue #133).
    /// </summary>
    /// <remarks>
    /// Deliberately static and DB-free: nothing here may create, mutate or even
    /// read a row, so an admin can flip through candidate seeds as freely as
    /// they like. Generation is CPU-bound, so it runs off the request thread the
    /// same way <see cref="CreateWorldAsync"/> runs it.
    /// </remarks>
    public static Task<GeneratedWorld> PreviewAsync(
        WorldGenerationOptions options,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.Validate();

        return Task.Run(() => new WorldGenerator(options).Generate(cancellationToken), cancellationToken);
    }

    /// <summary>
    /// Settlements in <paramref name="worldId"/> owned by a real player other
    /// than <paramref name="actingUserId"/>.
    /// </summary>
    /// <remarks>
    /// The reseed guard (issue #133). Distinct from
    /// <see cref="GetPlayerCountAsync"/>, which counts settlement rows
    /// regardless of who owns them: anonymous/abandoned play (owned by the
    /// reserved <see cref="SystemUserIds.Abandoned"/> user) and the acting
    /// admin's own test settlements are not real players' progress and do not
    /// block a reseed.
    /// </remarks>
    public Task<int> CountRealPlayerSettlementsAsync(
        Guid worldId,
        Guid actingUserId,
        CancellationToken cancellationToken = default) =>
        _dbContext.Settlements
            .AsNoTracking()
            .CountAsync(
                s => s.WorldId == worldId
                    && s.UserId != SystemUserIds.Abandoned
                    && s.UserId != actingUserId,
                cancellationToken);

    /// <summary>
    /// Regenerates an existing world's map from a new seed: replaces its
    /// generation parameters and its islands, and destroys every settlement in
    /// it (issue #133).
    /// </summary>
    /// <remarks>
    /// <para>
    /// Islands are the reason this is destructive rather than a settings
    /// change: <see cref="SettlementEntity.IslandId"/> points at an island row
    /// that a new seed simply does not have an equivalent of, so every
    /// settlement in the world goes with it. Guarded by
    /// <see cref="CountRealPlayerSettlementsAsync"/> — only a world whose
    /// settlements all belong to the acting admin or to
    /// <see cref="SystemUserIds.Abandoned"/> may be reseeded.
    /// </para>
    /// <para>
    /// Everything hanging off a settlement is deleted explicitly here rather
    /// than left to the database. Settlements' own children (buildings, build
    /// orders, garrison stacks, training orders) do cascade, but armies,
    /// trades and shipments are deliberately <c>Restrict</c> — "nothing should
    /// delete a settlement out from under an army still travelling", see
    /// <c>WorldDbContext</c> — precisely because no ordinary code path deletes a
    /// settlement. That posture is left as-is: this one admin path names the
    /// rows it destroys instead of loosening a constraint that protects every
    /// other path.
    /// </para>
    /// </remarks>
    /// <param name="worldId">The world to regenerate.</param>
    /// <param name="options">The candidate generation options, including the new seed.</param>
    /// <param name="actingUserId">The admin performing the reseed; their own settlements do not block it.</param>
    public async Task<ReseedResult> ReseedAsync(
        Guid worldId,
        WorldGenerationOptions options,
        Guid actingUserId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.Validate();

        var world = await _dbContext.Worlds
            .FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);

        if (world is null)
        {
            return new ReseedResult(ReseedOutcome.WorldNotFound);
        }

        var blocking = await CountRealPlayerSettlementsAsync(worldId, actingUserId, cancellationToken)
            .ConfigureAwait(false);

        if (blocking > 0)
        {
            _logger.LogInformation(
                "Refused to reseed world {WorldId}: {Blocking} settlement(s) belong to real players.",
                worldId, blocking);
            return new ReseedResult(ReseedOutcome.RealPlayersPresent, BlockingPlayers: blocking);
        }

        var generated = await PreviewAsync(options, cancellationToken).ConfigureAwait(false);
        if (!HasFoundableIslands(generated))
        {
            return new ReseedResult(ReseedOutcome.NoIslands);
        }

        var settlementIds = await _dbContext.Settlements
            .Where(s => s.WorldId == worldId)
            .Select(s => s.Id)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        // The one place in this backend that needs an explicit transaction:
        // the deletes below and the new islands are several statements that
        // must not be observable — or survivable — half-done.
        await using var transaction = await _dbContext.Database
            .BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        var deletedSettlements = await DeleteSettlementsAsync(worldId, settlementIds, cancellationToken)
            .ConfigureAwait(false);

        await _dbContext.Islands
            .Where(i => i.WorldId == worldId)
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);

        world.ApplyGenerationOptions(options);
        foreach (var island in generated.Islands)
        {
            _dbContext.Islands.Add(ToIslandEntity(worldId, island));
        }

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);

        // The reseed replaced the world's islands (and removed its settlements): published only now the transaction committed.
        _dbContext.Outbox.AddBroadcast(worldId, PushKind.Resync);
        _dbContext.Outbox.PublishNow();

        // The old islands' bog, rivers and start positions are gone with them.
        WorldIslandCaches.Invalidate(worldId);

        // Every settlement this world had is now gone — RealmDirectory's
        // cached realms for it (by settlement id, by user, by owner id) would
        // otherwise keep answering with rows that no longer exist until they
        // aged out on their own.
        RealmDirectory.InvalidateWorld(worldId);

        _logger.LogWarning(
            "World {WorldId} ({Name}) reseeded to seed {Seed} by admin {AdminId}: " +
            "{Islands} islands, {Deleted} settlement(s) destroyed.",
            worldId, world.Name, options.Seed, actingUserId, generated.Islands.Count, deletedSettlements);

        return new ReseedResult(
            ReseedOutcome.Reseeded,
            world,
            generated.Islands.Count,
            deletedSettlements);
    }

    /// <summary>
    /// Deletes every settlement in <paramref name="worldId"/> together with the
    /// rows that reference one but do not cascade from it. See
    /// <see cref="ReseedAsync"/> for why those are deleted by hand.
    /// </summary>
    private async Task<int> DeleteSettlementsAsync(
        Guid worldId,
        List<Guid> settlementIds,
        CancellationToken cancellationToken)
    {
        if (settlementIds.Count == 0)
        {
            return 0;
        }

        // Order matters: each step clears the references the next one would
        // otherwise trip over. Shipments before the offers they hang off,
        // everything before the settlements themselves. Reports (battle, field
        // battle, camp, trade) are not deleted: they belong to the players.
        await _dbContext.Shipments
            .Where(s => (s.FromSettlementId != null && settlementIds.Contains(s.FromSettlementId.Value))
                || (s.ToSettlementId != null && settlementIds.Contains(s.ToSettlementId.Value)))
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);

        await _dbContext.TradeOffers
            .Where(o => o.WorldId == worldId || settlementIds.Contains(o.PosterSettlementId))
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);

        // Both ends: an army sent *at* one of these settlements is as dangling
        // as one sent *from* it.
        // An army without a home has no settlement to match, so the world's own armies all go.
        await _dbContext.Armies
            .Where(a => a.WorldId == worldId
                || (a.SettlementId != null && settlementIds.Contains(a.SettlementId.Value))
                || (a.TargetSettlementId != null && settlementIds.Contains(a.TargetSettlementId.Value)))
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);

        // The claims go with the settlements they came from: the world's coverage rows are deleted and its claim version changes, so a
        // reader holding the resolved claims (ResolvedClaimsCache) resolves again and a founding on the new map starts from no rows.
        await WorldClaimsStore.ClearAsync(_dbContext, worldId, cancellationToken).ConfigureAwait(false);

        // The settlements themselves last; their own children (buildings,
        // build orders, garrison stacks, training orders) cascade.
        return await _dbContext.Settlements
            .Where(s => s.WorldId == worldId)
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>A generated island, as the row that stores it.</summary>
    /// <summary>
    /// Whether a generated world has at least one island a player could
    /// actually found on — i.e. a green (non-wasted) island. A wasted-only
    /// draw is not a usable map: wasted islands carry no start positions
    /// (see <see cref="GeneratedIsland.IsWasted"/>) and stay hidden as sea
    /// until the world's endboss triggers, so a seed that only produces
    /// those must be treated the same as one that produces no islands at
    /// all, not reported as a successful "islands found" draw.
    /// </summary>
    private static bool HasFoundableIslands(GeneratedWorld generated) => generated.Islands.Any(i => !i.IsWasted);

    private static IslandEntity ToIslandEntity(Guid worldId, GeneratedIsland island) => new()
    {
        WorldId = worldId,
        Index = island.Index,
        Name = island.Name,
        CentreQ = island.Centre.Q,
        CentreR = island.Centre.R,
        TileCount = island.TileCount,
        StartPositions = [.. island.StartPositions.Select(p => new HexPoint(p.Q, p.R))],
        FogChunks = FogChunkLayout.ChunksOf(island.Tiles),
        RiverTiles = [.. island.RiverTiles.Select(ToRiverTileRecord)],
        BogTiles = [.. island.BogTiles.Select(ToBogTileRecord)],
        InlandLakeTiles = [.. island.InlandLakeTiles.Select(p => new HexPoint(p.Q, p.R))],
        Giants = [.. island.Giants.Select(ToGiantRecord)],
        Camps = [.. island.Camps.Select(ToCampRecord)],
        UtgardWalls = [.. island.UtgardWalls.Select(w => new UtgardWallRecord(
            w.Coord.Q, w.Coord.R, (int)w.Ring, (int)w.Piece, (int)w.Dir, w.IsGate, w.Level))],
        JotunTowers = [.. island.JotunTowers.Select(t => new JotunTowerRecord(t.Coord.Q, t.Coord.R, (int)t.Orientation))],
        IsWasted = island.IsWasted,
    };

    /// <summary>
    /// Creates <paramref name="name"/> if — and only if — no world exists yet
    /// anywhere on this server. A no-op otherwise, including when
    /// <paramref name="name"/> specifically is already taken by something
    /// else (this is a bootstrap convenience, not a guarantee about that one
    /// name). <paramref name="radius"/> overrides the generator's default world
    /// radius (4000) when set — the AppHost tests use a small one so each
    /// test's startup world generates in under a second instead of ~14 s.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Frontend clients no longer create a world themselves — see
    /// <c>docs/codebase-gap-analysis.md</c>, "world-creation race handled
    /// client-side by any anonymous visitor" — so a freshly migrated database
    /// (a first local run, a fresh CI database, a new environment) needs
    /// something to seed the one it now expects to simply find and join.
    /// Called unconditionally at startup (see <c>Program.cs</c>), the same
    /// way <c>AuthService.SeedAdminIfConfiguredAsync</c> seeds the first
    /// admin — except this one needs no configuration to opt into, since an
    /// empty server with literally no world to join is never a state anyone
    /// wants, unlike an unconfigured bootstrap admin.
    /// </para>
    /// <para>
    /// Race-safe the same way <see cref="CreateWorldAsync"/> already is: if
    /// two replicas start at once and both pass the emptiness check, only one
    /// insert wins and the other's resulting <see cref="WorldCreationException"/>
    /// is swallowed here rather than crashing that replica's startup. Only that
    /// one: a <see cref="WorldCreationException"/> with still no world in the
    /// database (every auto-drawn seed produced no islands) is rethrown, so the
    /// caller learns why there is no world.
    /// </para>
    /// </remarks>
    public async Task SeedDefaultWorldIfNoneAsync(
        string name, ILogger logger, int? radius = null, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        ArgumentNullException.ThrowIfNull(logger);

        if (await _dbContext.Worlds.AnyAsync(cancellationToken).ConfigureAwait(false))
        {
            return;
        }

        try
        {
            var options = WorldGenerationOptions.ForSeed(Random.Shared.Next());
            if (radius is not null)
            {
                options = options with { Radius = radius.Value };
            }

            await CreateWorldAsync(
                name,
                options,
                maxPlayers: 500,
                autoSeed: true,
                cancellationToken)
                .ConfigureAwait(false);
        }
        catch (WorldCreationException ex)
        {
            if (!await _dbContext.Worlds.AnyAsync(cancellationToken).ConfigureAwait(false))
            {
                throw;
            }

            logger.LogInformation(
                ex, "Skipped seeding a default world — one already exists (likely another replica's race).");
        }
    }

    /// <summary>Worlds in creation order.</summary>
    /// <remarks>
    /// Ordered by id, not by <see cref="WorldEntity.CreatedAt"/>: ids are
    /// UUIDv7, so they already sort by creation time.
    /// </remarks>
    public Task<List<WorldEntity>> GetWorldsAsync(CancellationToken cancellationToken = default) =>
        _dbContext.Worlds
            .AsNoTracking()
            .OrderBy(w => w.Id)
            .ToListAsync(cancellationToken);

    public Task<WorldEntity?> GetWorldAsync(Guid id, CancellationToken cancellationToken = default) =>
        _dbContext.Worlds
            .AsNoTracking()
            .FirstOrDefaultAsync(w => w.Id == id, cancellationToken);

    /// <summary>
    /// Spawn spots (island start positions) per world, and how many new
    /// players could still found a settlement on them right now.
    /// </summary>
    /// <remarks>
    /// "Free" is not "total minus blocked": start positions sit closer
    /// together than the founding spacing, so one new player takes several
    /// of them out at once. Instead joins are simulated one after another,
    /// each island's start positions in their stored order (the order the
    /// plot suggestion walks them): a position counts when it clears the same
    /// spacing rule a real founding is checked against
    /// (<see cref="Founding.CheckSpacing"/>) — against every settlement
    /// already on the island, a player's first one and their expansions
    /// alike, and against the fresh settlements the simulation already
    /// placed. Transient landing-page plot reservations are not counted, and
    /// neither is <see cref="WorldEntity.MaxPlayers"/>: this is what the map
    /// has room for. Wasted islands carry no start positions.
    /// </remarks>
    /// <param name="worldId">One world only, or <see langword="null"/> for every world.</param>
    public async Task<Dictionary<Guid, SpawnCapacity>> GetSpawnCapacityAsync(
        Guid? worldId = null,
        CancellationToken cancellationToken = default)
    {
        var islandRows = await _dbContext.Islands
            .AsNoTracking()
            .Where(i => !i.IsWasted && (worldId == null || i.WorldId == worldId))
            .Select(i => new { i.Id, i.WorldId, i.StartPositions, i.RiverTiles })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // Stored plots on a river hex are never handed out (IslandEntity.FoundableStartPositions), so they are no capacity.
        var islands = islandRows
            .Select(i => new
            {
                i.Id,
                i.WorldId,
                StartPositions = IslandEntity.WithoutRiverHexes(i.StartPositions, i.RiverTiles),
            })
            .ToList();

        var settlements = await _dbContext.Settlements
            .AsNoTracking()
            .Where(s => worldId == null || s.WorldId == worldId)
            .Select(s => new
            {
                s.Id,
                s.UserId,
                s.OwnerId,
                s.WorldId,
                s.IslandId,
                s.CentreQ,
                s.CentreR,
                Buildings = s.Buildings.Select(b => new { b.Q, b.R, b.Type, b.Level }).ToList(),
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var settlementRows = settlements
            .Select(s => new PlayerRealms.Row(
                s.Id, s.UserId, s.OwnerId, s.IslandId, new HexCoord(s.CentreQ, s.CentreR),
                [.. s.Buildings.Select(b => new PlacedBuilding(new HexCoord(b.Q, b.R), b.Type, b.Level))]))
            .ToList();
        // The active discs of the stored claims (connected towers), world by world.
        var worldOf = settlements.ToDictionary(s => s.Id, s => s.WorldId);
        var realms = new Dictionary<Guid, ConnectedRealm>();
        foreach (var inWorld in settlementRows.GroupBy(r => worldOf[r.Id]))
        {
            var resolved = await PlayerRealms.ResolveStoredAsync(
                _dbContext, inWorld.Key, [.. inWorld],
                await PlayerRealms.GameNowAsync(_dbContext, inWorld.Key, _timeProvider.GetUtcNow(), cancellationToken).ConfigureAwait(false),
                giants: null, cancellationToken).ConfigureAwait(false);
            foreach (var (id, realm) in resolved.Realms)
            {
                realms[id] = realm;
            }
        }

        var neighboursByIsland = settlementRows
            .GroupBy(s => s.IslandId)
            .ToDictionary(
                g => g.Key,
                g => g.Select(s => new Founding.NeighbourSnapshot(s.Centre, s.Buildings, realms[s.Id].DiscsOf(s.Id))).ToList());

        return islands
            .GroupBy(i => i.WorldId)
            .ToDictionary(
                g => g.Key,
                g => new SpawnCapacity(
                    Free: g.Sum(island => CountFreeSpawns(
                        island.StartPositions, neighboursByIsland.GetValueOrDefault(island.Id, []))),
                    Total: g.Sum(island => island.StartPositions.Count)));
    }

    /// <summary>
    /// How many of <paramref name="startPositions"/> could be founded on one
    /// after another — see <see cref="GetSpawnCapacityAsync"/>. Each pick is
    /// added as a fresh settlement (a level-1 longhouse on its centre, exactly
    /// what founding builds) before the next position is checked.
    /// </summary>
    /// <remarks>
    /// A radius-4000 island can carry thousands of start positions and pick
    /// hundreds of them, so checking every candidate against every pick took
    /// seconds per world. Settlements are bucketed in a coarse grid instead,
    /// and <see cref="Founding.CheckSpacing"/> only sees the ones whose reach
    /// (see <see cref="SpacingReach"/>) could cover the candidate — the rest
    /// can never reject it, so the verdict is the same.
    /// </remarks>
    public static int CountFreeSpawns(
        IEnumerable<HexPoint> startPositions,
        IEnumerable<Founding.NeighbourSnapshot> existing)
    {
        const int cellSize = 32;
        var grid = new Dictionary<(int, int), List<(Founding.NeighbourSnapshot Snapshot, int Reach)>>();
        var maxReach = 0;

        static (int, int) CellOf(HexCoord c) =>
            ((int)Math.Floor(c.Q / (double)cellSize), (int)Math.Floor(c.R / (double)cellSize));

        void Add(Founding.NeighbourSnapshot snapshot)
        {
            var reach = SpacingReach(snapshot);
            maxReach = Math.Max(maxReach, reach);
            var cell = CellOf(snapshot.Centre);
            if (!grid.TryGetValue(cell, out var bucket))
            {
                grid[cell] = bucket = [];
            }

            bucket.Add((snapshot, reach));
        }

        foreach (var snapshot in existing)
        {
            Add(snapshot);
        }

        var nearby = new List<Founding.NeighbourSnapshot>();
        var free = 0;
        foreach (var position in startPositions)
        {
            var candidate = new HexCoord(position.Q, position.R);

            // Hex distance is at least max(|dq|, |dr|), so every settlement
            // within maxReach sits in a cell overlapping this q/r window.
            nearby.Clear();
            var (minQ, minR) = CellOf(new HexCoord(candidate.Q - maxReach, candidate.R - maxReach));
            var (maxQ, maxR) = CellOf(new HexCoord(candidate.Q + maxReach, candidate.R + maxReach));
            for (var cq = minQ; cq <= maxQ; cq++)
            {
                for (var cr = minR; cr <= maxR; cr++)
                {
                    if (!grid.TryGetValue((cq, cr), out var bucket))
                    {
                        continue;
                    }

                    foreach (var (snapshot, reach) in bucket)
                    {
                        if (candidate.DistanceTo(snapshot.Centre) <= reach)
                        {
                            nearby.Add(snapshot);
                        }
                    }
                }
            }

            if (Founding.CheckSpacing(
                    candidate,
                    nearby,
                    SettlementService.MinimumSpacing,
                    SettlementService.FoundingSafetyMargin) != Founding.SpacingVerdict.Ok)
            {
                continue;
            }

            Add(new Founding.NeighbourSnapshot(
                candidate, [new PlacedBuilding(candidate, BuildingType.Longhouse, 1)]));
            free++;
        }

        return free;
    }

    /// <summary>
    /// The farthest hex distance from <paramref name="snapshot"/>'s centre at
    /// which <see cref="Founding.CheckSpacing"/> can still reject a candidate
    /// because of it: closer than the minimum spacing, or inside one of its
    /// claim discs plus the safety margin.
    /// </summary>
    private static int SpacingReach(Founding.NeighbourSnapshot snapshot)
    {
        var reach = SettlementService.MinimumSpacing - 1;
        foreach (var (centre, radius) in snapshot.ClaimDiscs)
        {
            reach = Math.Max(reach, snapshot.Centre.DistanceTo(centre) + radius + SettlementService.FoundingSafetyMargin);
        }

        return reach;
    }

    /// <summary>Island count per world, for listing worlds without loading their islands.</summary>
    public async Task<Dictionary<Guid, int>> GetIslandCountsAsync(CancellationToken cancellationToken = default) =>
        await _dbContext.Islands
            .AsNoTracking()
            .GroupBy(i => i.WorldId)
            .Select(g => new { WorldId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.WorldId, x => x.Count, cancellationToken)
            .ConfigureAwait(false);

    public Task<int> GetIslandCountAsync(Guid worldId, CancellationToken cancellationToken = default) =>
        _dbContext.Islands.AsNoTracking().CountAsync(i => i.WorldId == worldId, cancellationToken);

    /// <summary>
    /// The islands the midgame's hörgr can go on: not wasted (wasted islands are the endgame, Utgard) and without a settlement,
    /// each with its share of land nobody has built on (1 for an island without buildings). The midgame starts in a running
    /// world, so settled islands are listed too, marked as not free, for the admin's map.
    /// </summary>
    public async Task<IReadOnlyList<IslandSettlementState>> GetIslandSettlementStatesAsync(
        Guid worldId, CancellationToken cancellationToken = default)
    {
        var islands = await _dbContext.Islands.AsNoTracking()
            .Where(i => i.WorldId == worldId && !i.IsWasted)
            .OrderBy(i => i.Index)
            .Select(i => new { i.Id, i.Index, i.Name, Q = i.CentreQ, R = i.CentreR, i.TileCount })
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        var settled = (await _dbContext.Settlements.AsNoTracking()
            .Where(s => s.WorldId == worldId)
            .Select(s => s.IslandId)
            .Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false)).ToHashSet();
        var built = await _dbContext.PlacedBuildings.AsNoTracking()
            .Where(b => b.Island!.WorldId == worldId)
            .GroupBy(b => b.IslandId)
            .Select(g => new { IslandId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.IslandId, x => x.Count, cancellationToken).ConfigureAwait(false);

        return [.. islands.Select(i => new IslandSettlementState(
            i.Id, i.Index, i.Name, i.Q, i.R,
            !settled.Contains(i.Id),
            i.TileCount <= 0 ? 0 : Math.Clamp(1.0 - (built.GetValueOrDefault(i.Id) / (double)i.TileCount), 0, 1)))];
    }

    /// <summary>
    /// Settlement count per world, i.e. player count: one settlement per player
    /// per world today (see <see cref="SettlementService.FoundAsync"/>).
    /// </summary>
    public async Task<Dictionary<Guid, int>> GetPlayerCountsAsync(CancellationToken cancellationToken = default) =>
        await _dbContext.Settlements
            .AsNoTracking()
            .GroupBy(s => s.WorldId)
            .Select(g => new { WorldId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(x => x.WorldId, x => x.Count, cancellationToken)
            .ConfigureAwait(false);

    public Task<int> GetPlayerCountAsync(Guid worldId, CancellationToken cancellationToken = default) =>
        _dbContext.Settlements.AsNoTracking().CountAsync(s => s.WorldId == worldId, cancellationToken);

    /// <summary>
    /// Updates a world's admin-controlled settings: speed factor, start date,
    /// stop-join toggle, endboss instant. Null fields are left unchanged.
    /// </summary>
    /// <remarks>
    /// Only the settings themselves are touched here — threading the speed
    /// factor through build/production math, and ticking a settlement's
    /// resources to "now" under the old factor before a change takes effect,
    /// lives in <c>Bjarnoy.Domain.Economy</c>, not here.
    /// </remarks>
    public async Task<WorldEntity?> UpdateAdminSettingsAsync(
        Guid worldId,
        double? speedFactor,
        bool hasStartsAt,
        DateTimeOffset? startsAt,
        bool? joinsClosed,
        bool? frozenIslesEnabled,
        bool hasEndbossAt,
        DateTimeOffset? endbossAt,
        string? name = null,
        bool? hidden = null,
        bool? renownFollowsSpeed = null,
        MountainStyle? mountainStyle = null,
        int? runeCopies = null,
        TimeSpan? bifrostWakeInterval = null,
        TimeSpan? bifrostLeadTime = null,
        bool hasMidgameAt = false,
        DateTimeOffset? midgameAt = null,
        CancellationToken cancellationToken = default)
    {
        var world = await _dbContext.Worlds
            .FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);

        if (world is null)
        {
            return null;
        }

        if (runeCopies is { } copies)
        {
            world.RuneCopies = copies;
        }

        if (bifrostWakeInterval is { } wakeInterval)
        {
            world.BifrostWakeIntervalTicks = wakeInterval.Ticks;
        }

        if (bifrostLeadTime is { } leadTime)
        {
            world.BifrostLeadTimeTicks = leadTime.Ticks;
        }

        if (name is not null && name != world.Name)
        {
            if (await _dbContext.Worlds.AnyAsync(w => w.Name == name && w.Id != worldId, cancellationToken)
                .ConfigureAwait(false))
            {
                throw new WorldCreationException($"A world named '{name}' already exists.");
            }

            world.Name = name;
        }

        if (hidden is { } isHidden)
        {
            world.Hidden = isHidden;
        }

        if (speedFactor is { } factor)
        {
            world.SpeedFactor = factor;
        }

        if (hasStartsAt)
        {
            world.StartsAt = startsAt;
        }

        if (joinsClosed is { } closed)
        {
            world.JoinsClosed = closed;
        }

        if (frozenIslesEnabled is { } frozenIsles)
        {
            world.FrozenIslesEnabled = frozenIsles;
        }

        if (mountainStyle is { } style)
        {
            world.MountainStyle = style;
        }

        if (renownFollowsSpeed is { } followsSpeed)
        {
            world.RenownFollowsSpeed = followsSpeed;
        }

        if (hasEndbossAt)
        {
            world.EndbossAt = endbossAt;
        }

        if (hasMidgameAt)
        {
            world.MidgameAt = midgameAt;
        }

        // Speed, clock and tuning changes alter what every player of the world sees.
        _dbContext.Outbox.AddBroadcast(worldId, PushKind.Resync);

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException) when (name is not null)
        {
            // The AnyAsync check above is a courtesy; the unique index on Name decides a race.
            throw new WorldCreationException($"A world named '{name}' already exists.");
        }

        _logger.LogInformation("World {WorldId} admin settings updated.", worldId);

        return world;
    }

    /// <summary>
    /// Transitions a world's <see cref="GameClock"/> state — the same machine
    /// <see cref="SettlementService.SetRunStateAsync"/> drives for the
    /// non-admin surface, exposed here too for the admin run-state endpoint.
    /// </summary>
    public async Task<WorldEntity?> SetRunStateAsync(
        Guid worldId,
        WorldRunState state,
        TimeSpan grace = default,
        CancellationToken cancellationToken = default)
    {
        var world = await _dbContext.Worlds
            .FirstOrDefaultAsync(w => w.Id == worldId, cancellationToken).ConfigureAwait(false);

        if (world is null)
        {
            return null;
        }

        var before = world.ToClock();
        var after = before.TransitionTo(state, _timeProvider.GetUtcNow(), grace);
        world.ApplyClock(after);

        // Pausing or resuming moves every countdown of the world.
        _dbContext.Outbox.AddBroadcast(worldId, PushKind.Resync);
        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        _logger.LogInformation(
            "World {WorldId} moved from {From} to {To}; clock offset now {Offset}.",
            worldId, before.State, after.State, after.AccumulatedOffset);

        return world;
    }

    /// <summary>
    /// Fires the endboss for every world whose <see cref="WorldEntity.EndbossAt"/>
    /// has come and has not fired yet.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Called on a poll by <c>WorldPhaseTriggerHostedService</c> rather than on any
    /// read path — everything else in this backend is lazy (see
    /// docs/tech/backend.md, "Everything is lazy"), but a world nobody happens
    /// to read would otherwise never trigger its endboss, so this one thing
    /// genuinely needs an active scan.
    /// </para>
    /// <para>
    /// <see cref="WorldEntity.EndbossTriggeredAt"/> is the idempotency marker:
    /// once set, a world is excluded from every later scan, so a slow poll
    /// interval or an overlapping run can never fire the same world twice.
    /// Joins are untouched — <see cref="WorldEntity.DetermineJoinability"/>
    /// does not look at this field, exactly as issue #27 specifies ("joins
    /// remain allowed" before and after).
    /// </para>
    /// <para>
    /// The actual endboss event is out of scope here (a follow-up issue): this
    /// only sets the marker and logs that it fired, which is enough for the
    /// admin/world DTOs to show it happened.
    /// </para>
    /// </remarks>
    /// <returns>The worlds whose endboss just fired.</returns>
    public async Task<IReadOnlyList<WorldEntity>> TriggerDueEndbossesAsync(
        CancellationToken cancellationToken = default)
    {
        var now = _timeProvider.GetUtcNow();

        var due = await _dbContext.Worlds
            .Where(w => w.EndbossAt.HasValue && !w.EndbossTriggeredAt.HasValue)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        due = [.. due.Where(w => w.EndbossAt!.Value <= now)];

        if (due.Count == 0)
        {
            return [];
        }

        foreach (var world in due)
        {
            world.EndbossTriggeredAt = now;
            world.EndbossTriggeredGameAt = world.ToClock().ToGameTime(now);

            // The risen land and the wasted islands' camps change much of what every client shows: refetch, and rescan the schedulers.
            _dbContext.Outbox.AddBroadcast(world.Id, PushKind.Resync);
        }

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        foreach (var world in due)
        {
            _logger.LogInformation(
                "World {WorldId} ({Name}) endboss triggered at {EndbossAt} (scanned at {Now}).",
                world.Id, world.Name, world.EndbossAt, now);
        }

        return due;
    }

    /// <summary>
    /// Starts the midgame of every world whose <see cref="WorldEntity.MidgameAt"/> has come and has not fired yet. Same scan as
    /// <see cref="TriggerDueEndbossesAsync"/> and run by the same hosted service loop; <see cref="WorldEntity.MidgameStartedAt"/>
    /// is the idempotency marker. Firing records the start and places the world's hörgr (<see cref="MidgameHorgr"/>); the Bifröst advances them (<see cref="AdvanceBifrostAsync"/>).
    /// </summary>
    /// <returns>The worlds whose midgame just started.</returns>
    public async Task<IReadOnlyList<WorldEntity>> TriggerDueMidgamesAsync(
        CancellationToken cancellationToken = default)
    {
        var now = _timeProvider.GetUtcNow();

        var due = await _dbContext.Worlds
            .Where(w => w.MidgameAt.HasValue && !w.MidgameStartedAt.HasValue)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        due = [.. due.Where(w => w.MidgameAt!.Value <= now)];

        if (due.Count == 0)
        {
            return [];
        }

        foreach (var world in due)
        {
            world.MidgameStartedAt = now;
            world.MidgameStartedGameAt = world.ToClock().ToGameTime(now);

            // The hörgr are placed with the start, saved in the same transaction as the marker: a world has them exactly once.
            var states = await GetIslandSettlementStatesAsync(world.Id, cancellationToken).ConfigureAwait(false);
            _dbContext.Horgrs.AddRange(await MidgameHorgr.PlaceAsync(_dbContext, world, states, now, cancellationToken).ConfigureAwait(false));
            _dbContext.Outbox.AddBroadcast(world.Id, PushKind.Resync);
        }

        await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        foreach (var world in due)
        {
            _logger.LogInformation(
                "World {WorldId} ({Name}) midgame started at {MidgameAt} (scanned at {Now}).",
                world.Id, world.Name, world.MidgameAt, now);
        }

        return due;
    }

    /// <summary>
    /// Runs the Bifröst of every world whose midgame has started and that still has a sleeping hörgr (<see cref="Bifrost"/>): stands the
    /// auroras that are due by the world's game clock over a seeded sleeping circle each, and wakes the circles whose lead time is over.
    /// Same loop as the endboss and midgame scans (<c>WorldPhaseTriggerHostedService</c>), because nothing else reads a world nobody
    /// looks at. Idempotent and catch-up safe: it derives how many auroras are due from the game time and the circles' own
    /// <see cref="HorgrEntity.AuroraAt"/>, so a late scan or a frozen world (the clock stands still) gives the same result as a timely one.
    /// </summary>
    /// <returns>The ids of the worlds whose circles changed.</returns>
    public async Task<IReadOnlyList<Guid>> AdvanceBifrostAsync(CancellationToken cancellationToken = default)
    {
        var now = _timeProvider.GetUtcNow();

        var sleepingIn = await _dbContext.Horgrs
            .Where(h => h.State == HorgrState.Sleeping)
            .Select(h => h.WorldId).Distinct()
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        if (sleepingIn.Count == 0)
        {
            return [];
        }

        var worlds = await _dbContext.Worlds
            .Where(w => sleepingIn.Contains(w.Id) && w.MidgameStartedGameAt != null
                && w.BifrostWakeIntervalTicks != null && w.BifrostLeadTimeTicks != null)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        var changed = new List<Guid>();
        foreach (var world in worlds)
        {
            var horgrs = await _dbContext.Horgrs.Where(h => h.WorldId == world.Id).ToListAsync(cancellationToken).ConfigureAwait(false);
            var gameNow = world.ToClock().ToGameTime(now);
            var start = world.MidgameStartedGameAt!.Value;
            var interval = TimeSpan.FromTicks(world.BifrostWakeIntervalTicks!.Value);
            var lead = TimeSpan.FromTicks(world.BifrostLeadTimeTicks!.Value);

            var touched = false;
            var due = Bifrost.AurorasDue(start, interval, gameNow);
            var stood = horgrs.Count(h => h.AuroraAt is not null);
            while (stood < due)
            {
                var candidates = horgrs.Where(h => h.State == HorgrState.Sleeping && h.AuroraAt is null).ToList();
                var pick = Bifrost.PickHorgr([.. candidates.Select(h => new HexCoord(h.Q, h.R))], world.Seed, stood);
                if (pick is not { } coord)
                {
                    break;
                }

                var horgr = candidates.First(h => h.Q == coord.Q && h.R == coord.R);
                horgr.AuroraAt = Bifrost.AuroraAt(start, interval, stood);
                horgr.WakesAt = Bifrost.WakesAt(horgr.AuroraAt.Value, lead);
                stood++;
                touched = true;
            }

            foreach (var horgr in horgrs.Where(h => h.State == HorgrState.Sleeping && h.WakesAt is { } wakes && wakes <= gameNow))
            {
                horgr.State = HorgrState.Awake;
                horgr.StateChangedAt = now;
                touched = true;
            }

            if (touched)
            {
                // The aurora and the awake circle's fog hole change what every client of the world shows.
                _dbContext.Outbox.AddBroadcast(world.Id, PushKind.Resync);
                changed.Add(world.Id);
            }
        }

        if (changed.Count > 0)
        {
            await _dbContext.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return changed;
    }

    /// <summary>The hörgr of a world by island; empty until its midgame has started.</summary>
    public async Task<ILookup<Guid, HorgrEntity>> GetHorgrsByIslandAsync(Guid worldId, CancellationToken cancellationToken = default) =>
        (await _dbContext.Horgrs.AsNoTracking()
            .Where(h => h.WorldId == worldId)
            .OrderBy(h => h.Q).ThenBy(h => h.R)
            .ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(h => h.IslandId);

    /// <summary>
    /// The islands of a world in index order as summaries: the labels and what changes while the world runs, without the bog tiles,
    /// river tiles and start positions. Those are the bulk of the row (tens of megabytes for a large world), change only on a reseed
    /// and are served cached by their own endpoints. A dedicated record, not <see cref="IslandEntity"/>, so no caller can mistake the
    /// missing terrain columns for an island that has none.
    /// </summary>
    public Task<List<IslandSummary>> GetIslandSummariesAsync(Guid worldId, CancellationToken cancellationToken = default) =>
        _dbContext.Islands
            .AsNoTracking()
            .Where(i => i.WorldId == worldId)
            .OrderBy(i => i.Index)
            .Select(i => new IslandSummary(
                i.Id,
                i.Index,
                i.Name,
                i.CentreQ,
                i.CentreR,
                i.TileCount,
                i.IsWasted,
                i.Giants,
                i.Camps,
                i.UtgardWalls,
                i.JotunTowers))
            .ToListAsync(cancellationToken);

    /// <summary>
    /// The terrain of an axial rectangle, derived from the world's seed rather
    /// than read from a table.
    /// </summary>
    /// <remarks>
    /// The caller is expected to bound the rectangle; <see cref="MaxTilesPerRequest"/>
    /// is the ceiling a request may ask for.
    /// </remarks>
    public static IEnumerable<GeneratedTile> GetTiles(
        WorldEntity world,
        int qMin,
        int qMax,
        int rMin,
        int rMax,
        IReadOnlyDictionary<HexCoord, Terrain>? bog = null)
    {
        ArgumentNullException.ThrowIfNull(world);

        var sampler = new TerrainSampler(world.ToGenerationOptions());
        if (bog is not null)
        {
            sampler = sampler.WithBogOverlay(bog);
        }

        return GetTiles(sampler, qMin, qMax, rMin, rMax);
    }

    /// <summary>
    /// <see cref="GetTiles(WorldEntity, int, int, int, int, IReadOnlyDictionary{HexCoord, Terrain}?)"/> from a sampler the caller
    /// already holds — the request path passes <see cref="WorldTerrain.UnrevealedSamplerAsync"/>'s cached one, whose island and
    /// peak-plan caches are already warm.
    /// </summary>
    public static IEnumerable<GeneratedTile> GetTiles(TerrainSampler sampler, int qMin, int qMax, int rMin, int rMax)
    {
        ArgumentNullException.ThrowIfNull(sampler);

        for (var q = qMin; q <= qMax; q++)
        {
            for (var r = rMin; r <= rMax; r++)
            {
                var coord = new HexCoord(q, r);
                yield return new GeneratedTile(
                    coord,
                    sampler.TerrainAt(coord),
                    sampler.IsCoastalWater(coord),
                    sampler.OrientationAt(coord),
                    sampler.VariantAt(coord));
            }
        }
    }

    /// <summary>
    /// Most tiles one request may ask for. Roughly a 90x90 window, comfortably
    /// more than a screen at full zoom-out.
    /// </summary>
    public const int MaxTilesPerRequest = 8192;

    /// <summary>The domain's <see cref="RiverTile"/>, as the entity's plain-numeric <see cref="RiverTileRecord"/>.</summary>
    private static RiverTileRecord ToRiverTileRecord(RiverTile tile) => new(
        tile.Coord.Q,
        tile.Coord.R,
        (int)tile.Shape,
        [.. tile.InDirections.Select(d => (int)d)],
        tile.OutDirection is { } outDirection ? (int)outDirection : null,
        (int)tile.Width);

    private static BogTileRecord ToBogTileRecord(BogTile tile) => new(
        tile.Coord.Q,
        tile.Coord.R,
        (int)tile.Kind,
        [.. tile.InDirections.Select(d => (int)d)],
        tile.OutDirection is { } outDirection ? (int)outDirection : null,
        [.. tile.WaterEdges.Select(d => (int)d)]);

    private static CampRecord ToCampRecord(Camp camp) => new(
        camp.Coord.Q,
        camp.Coord.R,
        camp.Family,
        camp.Level,
        (int)camp.Orientation);

    private static GiantRecord ToGiantRecord(Giant giant) => new(
        giant.Anchor.Q,
        giant.Anchor.R,
        giant.Family,
        (int)giant.Orientation);
}
