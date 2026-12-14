using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.Infrastructure.Push;
using Microsoft.EntityFrameworkCore;

namespace Bjarnoy.Infrastructure.Services;

/// <summary>
/// One player's settlements on one island, loaded tracked together and settled as one (<see cref="LinkedStore"/>): the unit
/// every resource or queue write works on (<c>docs/design/economy.md</c> section 5, "Linked realms share their stores").
/// </summary>
/// <remarks>
/// All members are tracked in the same <see cref="WorldDbContext"/>, so one <c>SaveChangesAsync</c> after <see cref="WriteBack"/>
/// covers every member's concurrency token (<see cref="SettlementEntity.Version"/>) and a retry re-runs the whole body.
/// </remarks>
public sealed class LinkedGroupSession
{
    private readonly WorldDbContext _dbContext;
    private readonly Dictionary<Guid, SettlementEntity> _entities;
    private readonly ILookup<Guid, ArmyEntity> _guestArmies;
    private readonly Dictionary<Guid, Dictionary<UnitType, int>> _appliedGuestDeaths = [];
    private readonly WorldClaimsState? _claims;
    private IGiantIndex? _giants;

    internal LinkedGroupSession(
        WorldDbContext dbContext,
        SettlementEntity anchor,
        IReadOnlyList<SettlementEntity> members,
        IReadOnlyList<ArmyEntity> guestArmies,
        LinkedStore store,
        TerrainSampler sampler,
        GameClock clock,
        DateTimeOffset now,
        IGiantIndex? giants,
        Guid firstSettlementId,
        PlayerInfo? owner,
        WorldClaimsState? claims = null)
    {
        _claims = claims;
        _dbContext = dbContext;
        Owner = owner;
        FirstSettlementId = firstSettlementId;
        Anchor = anchor;
        Members = members;
        _entities = members.ToDictionary(m => m.Id);
        _guestArmies = guestArmies.ToLookup(a => a.TargetSettlementId!.Value);
        Store = store;
        Sampler = sampler;
        Clock = clock;
        Now = now;
        _giants = giants;
    }

    /// <summary>
    /// The owner's oldest settlement in this world (by founding time, then id), across every island: the only one whose onboarding
    /// quests are enabled (economy.md section 7).
    /// </summary>
    public Guid FirstSettlementId { get; }

    /// <summary>The anchor's owning account, from the player directory (gates the premium waiting queue, issue #158); null when it has none.</summary>
    public PlayerInfo? Owner { get; }

    /// <summary>The settlement the session was loaded for (tracked, with its world).</summary>
    public SettlementEntity Anchor { get; }

    /// <summary>Every settlement of the player's island set, oldest first (tracked, full includes).</summary>
    public IReadOnlyList<SettlementEntity> Members { get; private set; }

    public LinkedStore Store { get; }

    public GameClock Clock { get; }

    /// <summary>The game time the group was settled to.</summary>
    public DateTimeOffset Now { get; }

    public WorldEntity World => Anchor.World!;

    public double SpeedFactor => World.SpeedFactor;

    public TerrainSampler Sampler { get; }

    public Func<HexCoord, Terrain> TerrainAt => Sampler.TerrainAt;

    /// <summary>The members whose rows <see cref="WriteBack"/> wrote.</summary>
    public IReadOnlyList<Guid> ChangedMembers { get; private set; } = [];

    /// <summary>The giants of the world (loaded on first use; already loaded when the group has several members).</summary>
    public async Task<IGiantIndex> GiantsAsync(CancellationToken cancellationToken = default) =>
        _giants ??= await WorldGiants.IndexAsync(_dbContext, Anchor.WorldId, cancellationToken).ConfigureAwait(false);

    internal void SetGiants(IGiantIndex giants) => _giants = giants;

    public SettlementEntity EntityOf(Guid id) => _entities[id];

    /// <summary><paramref name="id"/> as one realm sees it: the component's pooled stock over the member's own state.</summary>
    public Settlement View(Guid id) => Store.PooledView(id);

    public void Apply(Guid id, Settlement updated) => Store.Apply(id, updated);

    /// <summary>
    /// Takes the member <paramref name="id"/> out of the group (a beach camp that was destroyed): <see cref="WriteBackAsync"/> no longer
    /// writes it, so what its own piles held is lost. Its entity stays tracked for the caller to delete.
    /// </summary>
    public void Drop(Guid id)
    {
        Members = [.. Members.Where(m => m.Id != id)];
        _entities.Remove(id);
        _claims?.Removed(id);
    }

    /// <summary>The guest armies hosted by <paramref name="id"/> that still hold units.</summary>
    public IReadOnlyList<ArmyEntity> GuestArmiesOf(Guid id) => [.. _guestArmies[id].Where(a => a.Stacks.Count > 0)];

    /// <summary>The guest units standing at the garrison spot <paramref name="spot"/> of <paramref name="id"/>, pooled by type.</summary>
    public IReadOnlyList<UnitStack> GuestStacksAt(Guid id, HexCoord spot) =>
        Army.GuestsAt(_guestArmies[id].Select(a => a.ToDomain()), id, spot);

    /// <summary>The units hosted by <paramref name="id"/>, pooled by type.</summary>
    public List<UnitStack> GuestStacksOf(Guid id) => AggregateStacks(
        _guestArmies[id].SelectMany(a => a.Stacks.Select(s => new UnitStack(s.UnitType, s.Count))));

    internal static List<UnitStack> AggregateStacks(IEnumerable<UnitStack> stacks) =>
        [.. stacks.GroupBy(s => s.Type).Select(g => new UnitStack(g.Key, g.Sum(s => s.Count))).Where(s => s.Count > 0)];

    /// <summary>
    /// Writes every member that changed back onto its tracked entity (<see cref="SettlementEntity.ApplyDomain"/>) and takes the
    /// guest deaths of the settle off the hosted armies. Does not save.
    /// </summary>
    /// <remarks>
    /// The one write path that persists a settlement also finds the garrisons whose Tower, Harbour or Shipyard is gone
    /// (<see cref="Settlement.TakeOrphanedGarrisons"/>) and sends them marching to the owner's nearest fitting spot, and gives the
    /// armies that were homed there a new home (<see cref="GarrisonRelocation"/>).
    /// </remarks>
    /// <returns>Whether anything changed, a member or the world's claim coverage (the caller then saves).</returns>
    public async Task<bool> WriteBackAsync(CancellationToken cancellationToken = default)
    {
        await RelocateLostSpotsAsync(cancellationToken).ConfigureAwait(false);
        return WriteBackCore();
    }

    private bool WriteBackCore()
    {
        // The world's coverage rows the settle ended on, under the world's version: a concurrent recompute of the same world
        // from the same stored rows conflicts on save and the executor re-runs the request. The state is shared by every group of
        // the request, so the rows are one diff against what is stored, however many groups wrote back.
        var coverageChanged = false;
        if (_claims is { } claims)
        {
            claims.Settled(Store, Members.Select(m => (m.Id, m.OwnerId)));
            coverageChanged = claims.Write();
        }

        // The stored linked groups (SettlementEntity.RealmId): the oldest member of each component that is still a member (a dropped
        // beach camp is gone). Only a change of the claims moves them; then the save carries them.
        var memberIds = Members.Select(m => m.Id).ToHashSet();
        var regrouped = false;
        foreach (var member in Members)
        {
            var realmId = Store.ComponentOf(member.Id).First(memberIds.Contains);
            if (member.RealmId != realmId)
            {
                member.RealmId = realmId;
                regrouped = true;
            }
        }

        var changed = new List<Guid>();
        foreach (var member in Members)
        {
            var outcome = Store.Outcome(member.Id);
            if (!outcome.Changed)
            {
                continue;
            }

            member.ApplyDomain(outcome.Settlement);
            changed.Add(member.Id);

            // Every settlement write goes through here, commands and the lazy settle of a read alike. A settle that
            // finds nothing due is not Changed (see the remarks), so a read that only advances timestamps does not
            // publish, and the refetch an event triggers finds nothing due again.
            _dbContext.Outbox.Add(member.WorldId, member.OwnerId, PushKind.Settlement);
            _dbContext.Outbox.Add(member.WorldId, member.OwnerId, PushKind.Renown);
        }

        ApplyGuestDeaths();
        ChangedMembers = changed;
        return changed.Count > 0 || coverageChanged || regrouped;
    }

    private async Task RelocateLostSpotsAsync(CancellationToken cancellationToken)
    {
        GarrisonRelocation? relocation = null;
        GarrisonRelocation.Routing? routing = null;

        foreach (var member in Members)
        {
            var outcome = Store.Outcome(member.Id);
            if (!outcome.Changed)
            {
                continue;
            }

            var spotsNow = outcome.Settlement.GarrisonSpots.Select(s => s.Coord).ToHashSet();
            var lost = member.Buildings
                .Where(b => b.Type.HoldsGarrison() && b.Level >= 1)
                .Select(b => new HexCoord(b.Q, b.R))
                .Where(c => !spotsNow.Contains(c))
                .ToList();

            var (taken, orphans) = Store.PooledView(member.Id).TakeOrphanedGarrisons();
            if (lost.Count == 0 && orphans.Count == 0)
            {
                continue;
            }

            relocation ??= new GarrisonRelocation(_dbContext);
            routing ??= await relocation.LoadRoutingAsync(
                member.WorldId, SpeedFactor, TerrainAt, member.UserId, member.Id, Now, cancellationToken).ConfigureAwait(false);

            var known = Members.ToDictionary(m => m.Id, m => m.Id == member.Id ? taken : Store.Outcome(m.Id).Settlement);
            var candidates = await relocation.OwnerSpotsAsync(member.WorldId, member.OwnerId, TerrainAt, known, cancellationToken).ConfigureAwait(false);

            var view = taken;
            foreach (var orphan in orphans)
            {
                if (GarrisonRelocation.NearestMarch(orphan.Stacks, orphan.From, candidates, Now, routing, Guid.CreateVersion7()) is not { } found)
                {
                    // No spot of the owner's can be reached: the units stay where they stood until one can.
                    view = view.WithOrphanedGarrison(orphan);
                    continue;
                }

                var (army, resources) = GarrisonRelocation.WithWalkFood(found.March, view.Resources, Now);
                view = view with { Resources = resources };
                relocation.AddArmy(army, member);
            }

            Store.Apply(member.Id, view);

            foreach (var coord in lost)
            {
                await relocation.RehomeAsync(member.Id, coord, candidates, Now, routing, cancellationToken).ConfigureAwait(false);
            }

            // Garrisons marched off to another spot and armies were given a new home: the owner's army list changed.
            _dbContext.Outbox.Add(member.WorldId, member.OwnerId, PushKind.Armies);
        }
    }

    /// <summary>Takes the guest deaths not yet taken off the hosted armies (starvation) and drops armies left empty.</summary>
    internal void ApplyGuestDeaths()
    {
        foreach (var member in Members)
        {
            var deaths = Store.Outcome(member.Id).GuestDeaths;
            if (deaths.Count == 0)
            {
                continue;
            }

            var applied = _appliedGuestDeaths.TryGetValue(member.Id, out var a) ? a : _appliedGuestDeaths[member.Id] = [];
            var pending = new List<UnitStack>();
            foreach (var death in deaths)
            {
                var delta = death.Count - applied.GetValueOrDefault(death.Type);
                if (delta > 0)
                {
                    pending.Add(new UnitStack(death.Type, delta));
                    applied[death.Type] = death.Count;
                }
            }

            var guests = _guestArmies[member.Id].ToList();
            GuestArmyAllocation.ApplyLossesAndRemoveEmpty(_dbContext, guests, pending);
            if (pending.Count > 0)
            {
                foreach (var guest in guests)
                {
                    _dbContext.Outbox.Add(guest.WorldId, guest.OwnerId, PushKind.Armies);
                }
            }
        }
    }
}

/// <summary>Loads a <see cref="LinkedGroupSession"/>.</summary>
public sealed class LinkedGroupLoader(
    WorldDbContext dbContext, TimeProvider timeProvider, IPlayerDirectory players, WorldClaims worldClaims)
{
    private readonly WorldClaims _worldClaims = worldClaims;
    private readonly WorldDbContext _dbContext = dbContext;
    private readonly IPlayerDirectory _players = players;
    private readonly TimeProvider _timeProvider = timeProvider;

    /// <summary>
    /// Loads the player's settlements on <paramref name="settlementId"/>'s island tracked with their full state, settles them
    /// together to <paramref name="settleTo"/> (default: the game clock now), and brings the realm state
    /// (<see cref="Settlement.ApplyRealmState"/>) of every member up to date when that can have something to do:
    /// <paramref name="forceRealm"/>, a building still marked as outside the realm (levels to lose, or the realm may have reached
    /// it again), or a tower or longhouse that just completed (the realm moved). Null when the settlement does not exist.
    /// </summary>
    public async Task<LinkedGroupSession?> LoadAsync(
        Guid settlementId,
        DateTimeOffset? settleTo = null,
        bool forceRealm = false,
        CancellationToken ct = default)
    {
        // The anchor's own row and world only: it is one of the members, and loading the members below fills in its
        // collections on this same tracked instance, so loading them here too would read them twice.
        var anchor = await _dbContext.Settlements
            .Include(s => s.World)
            .FirstOrDefaultAsync(s => s.Id == settlementId, ct).ConfigureAwait(false);
        if (anchor?.World is null)
        {
            return null;
        }

        var owner = await _players.FindAsync(anchor.UserId, ct).ConfigureAwait(false);

        var members = await Full(PlayerRealms.PlayerIslandSet(_dbContext, anchor, tracked: true)).ToListAsync(ct).ConfigureAwait(false);
        members = [.. members.OrderBy(m => m.FoundedAt).ThenBy(m => m.Id)];

        var ids = members.Select(m => m.Id).ToList();
        var guestArmies = await _dbContext.Armies
            .Include(a => a.Stacks)
            .Where(a => a.IsSupporting && ids.Contains(a.TargetSettlementId!.Value))
            .ToListAsync(ct).ConfigureAwait(false);
        var guestsByHost = guestArmies.ToLookup(a => a.TargetSettlementId!.Value);

        // The account's first settlement of the world (all anonymous play shares one account): the earliest founding instant in SQL, then the
        // ids founded at it, tie-broken by id on the client (Guid order, which the database's uuid order is not).
        var owned = _dbContext.Settlements.AsNoTracking().Where(s => s.UserId == anchor.UserId && s.WorldId == anchor.WorldId);
        var firstFoundedAt = await owned.MinAsync(s => s.FoundedAt, ct).ConfigureAwait(false);
        var firstSettlementId = (await owned.Where(s => s.FoundedAt == firstFoundedAt).Select(s => s.Id).ToListAsync(ct).ConfigureAwait(false)).Min();

        var world = anchor.World;
        var clock = world.ToClock();
        var now = settleTo ?? clock.ToGameTime(_timeProvider.GetUtcNow());
        var sampler = await WorldTerrain.SamplerAsync(_dbContext, world, ct).ConfigureAwait(false);

        // The island's other realms and their stored coverage (islands are independent): the realm is resolved against them at every relink of the
        // settle (RealmClaims), and the coverage the settle ends on is written back with the members.
        var claims = await _worldClaims.StateAsync(world.Id, anchor.IslandId, ct).ConfigureAwait(false);
        var otherRealms = await claims.OtherRealmsAsync(ids, ct).ConfigureAwait(false);
        var realmKey = new RealmKey(PlayerRealms.PlayerKey(anchor.UserId, anchor.OwnerId), anchor.IslandId);

        // Claims and linking both read the giants' footprints.
        var giants = await WorldGiants.IndexAsync(_dbContext, world.Id, ct).ConfigureAwait(false);

        var store = LinkedStore.Create(
            [.. members.Select(m => new LinkedMember(
                m.ToDomain(sampler.TerrainAt), m.FoundedAt, LinkedGroupSession.AggregateStacks(guestsByHost[m.Id].SelectMany(a => a.Stacks.Select(s => new UnitStack(s.UnitType, s.Count)))))) ],
            world.SpeedFactor, sampler.TerrainAt, giants,
            new RealmClaimContext(realmKey, otherRealms, claims.Coverage, ClaimGround.FromTerrain(sampler.TerrainAt)));
        store.SettleTo(now);

        // The next group of this request sees this realm as settled (trade accept: acceptor, then poster).
        claims.Settled(store, members.Select(m => (m.Id, m.OwnerId)));

        var session = new LinkedGroupSession(_dbContext, anchor, members, guestArmies, store, sampler, clock, now, giants, firstSettlementId, owner, claims);
        session.ApplyGuestDeaths();

        if (forceRealm
            || members.Any(m => store.Outcome(m.Id).Settlement.Buildings.Any(b => b.OutsideRealmSince is not null))
            || members.Any(m => store.Outcome(m.Id).Completed.Any(o => o.Type is BuildingType.Tower or BuildingType.Longhouse)))
        {
            var realmGiants = await session.GiantsAsync(ct).ConfigureAwait(false);
            foreach (var member in members)
            {
                var (applied, changed) = store.PooledView(member.Id).ApplyRealmState(
                    store.Realm, now, world.SpeedFactor, session.GuestStacksOf(member.Id), sampler.TerrainAt, realmGiants);
                if (changed)
                {
                    store.Apply(member.Id, applied);
                }
            }
        }

        return session;
    }

    private static IQueryable<SettlementEntity> Full(IQueryable<SettlementEntity> query) => query
        .Include(s => s.Buildings)
        .Include(s => s.Queue)
        .Include(s => s.Garrison)
        .Include(s => s.TrainingQueue)
        // Five sibling collections in one JOIN multiply into a cartesian product (buildings x queue x garrison x ...).
        .AsSplitQuery();
}
