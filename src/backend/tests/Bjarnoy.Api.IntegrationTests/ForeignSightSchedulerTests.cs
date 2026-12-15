using Bjarnoy.Api.IntegrationTests.Infrastructure;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Guilds;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Push;
using Bjarnoy.Infrastructure.Scheduling;
using Bjarnoy.Infrastructure.Services;
using Bjarnoy.Infrastructure.World;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Bjarnoy.Api.IntegrationTests;

/// <summary>
/// The army scheduler's sight items (<c>docs/plans/push-channel-phase3.md</c>): a foreign army that enters, crosses and leaves somebody's
/// sight, an order or a fold that changes what is seen, a change of a group's standing sight, and what an army's walk reveals — each
/// published to the viewer without anybody reading anything. Same world and clock as <see cref="ArmyDueSchedulerTests"/> (the marcher's
/// army walks one hex an hour along r = 0, and crosses a hex edge at every whole hour); one second before an instant nothing is published.
/// </summary>
public sealed class ForeignSightSchedulerTests : ArmyScenarioBase
{
    private static readonly HexCoord DefenderCentre = new(0, -2);

    /// <summary>
    /// One pass of the army scheduler's own engine, which keeps its index between the passes (a sight item is computed once, at a scan, and
    /// fires later: a fresh engine per call would only ever see the instants still ahead of it). Returns how many events were published in
    /// <paramref name="worldId"/>; the database may hold other tests' worlds, which the pass settles too.
    /// </summary>
    protected override async Task<int> ProcessAsync(Guid worldId)
    {
        var before = Factory.Events.Published.Count(e => e.WorldId == worldId);
        await Factory.Services.GetRequiredService<DueEngine<ArmyDueSource>>().IterateAsync(Ct);
        return Factory.Events.Published.Count(e => e.WorldId == worldId) - before;
    }

    /// <summary>What the request that made a change would have published (its owner event), told to the scheduler only: the change is written straight to the database.</summary>
    private void Nudge(Guid worldId, string? ownerId, PushKind kind) =>
        Factory.Services.GetRequiredService<DueNudges>().Notify(new PushEvent(worldId, ownerId, kind));

    private static int Radius(UnitType unit) => FogVisionRadii.ArmyVisionRadius([new UnitStack(unit, 1)]);

    private static DateTimeOffset Hours(Plant plant, double hours) => plant.Start + TimeSpan.FromHours(hours);

    /// <summary>The hours (after departure) at which an army walking <paramref name="path"/> is on a hex <paramref name="inside"/> says is in sight.</summary>
    private static List<int> InsideHours((int Q, int R)[] path, Func<HexCoord, bool> inside) =>
        [.. path.Select((p, i) => (p, i)).Where(x => inside(new HexCoord(x.p.Q, x.p.R))).Select(x => x.i)];

    private sealed record March(Plant Plant, ArmyEntity Army, (int Q, int R)[] Path, List<int> Inside);

    /// <summary>The marcher's army (axemen) walking q = -30 to 30 along r = 0, and a defender whose Longhouse sees five hexes of it.</summary>
    private async Task<March> PlantMarchPastDefenderAsync()
    {
        var plant = await PlantWorldAsync();
        var marcherHome = NewSettlement(plant, Marcher, new HexCoord(-35, 6));
        var defender = NewSettlement(plant, Defender, DefenderCentre);
        var path = Line(-30, 30);
        var army = NewArmy(marcherHome, path, [(UnitType.Axeman, 15)]);
        await PlantAsync([marcherHome, defender], army);

        var radius = FogVisionRadii.VisibleRadius(1);
        var inside = InsideHours(path, hex => HexCoord.Distance(hex, DefenderCentre) <= radius);
        Assert.Equal(5, inside.Count);
        return new March(plant, army, path, inside);
    }

    /// <summary>Moves the clock to <paramref name="hours"/> after the start, lets the scheduler look at the world once (it has nothing to say) and forgets what was published.</summary>
    private async Task StandAtAsync(Plant plant, double hours)
    {
        Factory.Time.Advance(Hours(plant, hours) - Factory.Time.GetUtcNow());
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        Factory.Events.Clear();
    }

    /// <summary>The exact instant the marcher's army steps onto the hex at <paramref name="index"/> of its path (a crossing is not on a whole hour).</summary>
    private static DateTimeOffset CrossingInto(March march, int index) =>
        ArmySight.EdgeCrossings(((ArmyLocation.InTransit)march.Army.ToDomain().Location).Movement, march.Plant.Start, DateTimeOffset.MaxValue)
            .Single(c => c.Index == index).At;

    /// <summary>One tick before the crossing into hex <paramref name="index"/> nothing is published; at the instant the defender is told.</summary>
    private async Task AssertDefenderToldAtAsync(March march, int index)
    {
        var at = CrossingInto(march, index);
        Factory.Time.Advance(at - TimeSpan.FromTicks(1) - Factory.Time.GetUtcNow());
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(march.Plant.WorldId));
        AssertNothingPublished(march.Plant.WorldId);

        Factory.Time.Advance(TimeSpan.FromTicks(1));
        Assert.True(await ProcessAsync(march.Plant.WorldId) >= 1, $"nothing published at the crossing into hex {index}");
        AssertPublished(march.Plant.WorldId, Defender, PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(march.Plant.WorldId, Marcher));
    }

    // ----------------------------------------------------------------------------------------------------- 1 entry

    [Fact]
    public async Task A_foreign_army_walking_into_sight_is_published_to_the_viewer_when_it_steps_onto_the_first_hex_in_sight()
    {
        var march = await PlantMarchPastDefenderAsync();

        await AssertDefenderToldAtAsync(march, march.Inside[0]);

        // Nobody else hears of it, and a second pass has nothing left to say.
        Assert.Equal([PushKind.ForeignArmies], Factory.Events.KindsFor(march.Plant.WorldId, Defender));
        Assert.Empty(Factory.Events.KindsFor(march.Plant.WorldId, Marcher));
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(march.Plant.WorldId));
        AssertNothingPublished(march.Plant.WorldId);
    }

    [Fact]
    public async Task A_scan_that_runs_after_the_engine_settled_up_to_an_earlier_instant_still_finds_the_crossing_in_between()
    {
        var march = await PlantMarchPastDefenderAsync();

        // The engine settled up to a minute before the army steps into sight; the scan only runs half an hour after that step.
        var entry = Hours(march.Plant, march.Inside[0]);
        var settledUpTo = entry - TimeSpan.FromMinutes(1);
        Factory.Time.Advance(entry + TimeSpan.FromMinutes(30) - Factory.Time.GetUtcNow());
        Factory.Events.Clear();

        await using var scope = Factory.Services.CreateAsyncScope();
        var source = scope.ServiceProvider.GetRequiredService<ArmyDueSource>();
        var items = await source.ScanAsync(march.Plant.WorldId, null, settledUpTo, Ct);

        var crossing = Assert.Single(items, i => i.Kind == ArmyDueKinds.Sight && i.RefId == march.Army.Id);
        Assert.InRange(crossing.DueAt, settledUpTo + TimeSpan.FromTicks(1), Factory.Time.GetUtcNow());

        // It is due at once, and the viewer is told.
        var outcome = await source.ProcessAsync(march.Plant.WorldId, crossing, Factory.Time.GetUtcNow(), Ct);
        Assert.True(outcome.Settled);
        AssertPublished(march.Plant.WorldId, Defender, PushKind.ForeignArmies);
    }

    // ------------------------------------------------------------------------------------ 2 per-edge refresh and exit

    [Fact]
    public async Task An_army_inside_sight_is_published_at_every_edge_it_crosses_and_once_more_when_it_leaves_and_then_never()
    {
        var march = await PlantMarchPastDefenderAsync();

        // The edges into every hex in sight, then the edge out of the last one.
        for (var hour = march.Inside[0]; hour <= march.Inside[^1] + 1; hour++)
        {
            await AssertDefenderToldAtAsync(march, hour);
        }

        await ReachAsync(march.Plant.WorldId, Hours(march.Plant, march.Inside[^1] + 2));
        Assert.Equal(0, await ProcessAsync(march.Plant.WorldId));
        AssertNothingPublished(march.Plant.WorldId);

        // The rest of the walk is nobody's business.
        await ReachAsync(march.Plant.WorldId, Hours(march.Plant, 55));
        Assert.Equal(0, await ProcessAsync(march.Plant.WorldId));
        AssertNothingPublished(march.Plant.WorldId);
    }

    // ------------------------------------------------------------------------------- 3 observer approaches a standing army

    [Fact]
    public async Task A_standing_army_is_published_when_an_observer_walks_into_range_of_it_and_the_observer_when_it_comes_into_range_of_the_observer()
    {
        var plant = await PlantWorldAsync();
        var marcherHome = NewSettlement(plant, Marcher, new HexCoord(-35, 6));
        var defenderHome = NewSettlement(plant, Defender, new HexCoord(-40, 6));
        var standing = NewArmy(marcherHome, Line(20, 20), [(UnitType.Thrall, 15)]);
        var path = Line(-40, 18);
        var observer = NewArmy(defenderHome, path, [(UnitType.Axeman, 15)]);
        await PlantAsync([marcherHome, defenderHome], standing, observer);

        var seenByMarcher = Radius(UnitType.Thrall);
        var seenByDefender = Radius(UnitType.Axeman);
        Assert.NotEqual(seenByMarcher, seenByDefender);

        // The defender's army (hex index i is at q = -40 + i) is within the standing army's sight from q = 20 - 3, which is the target moving.
        var marcherToldAt = (20 - seenByMarcher) - -40;
        await ReachAsync(plant.WorldId, Hours(plant, marcherToldAt));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);
        AssertPublished(plant.WorldId, Marcher, PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(plant.WorldId, Defender));

        // The standing army comes into the defender's sight when the observer reaches q = 20 - 2: the observer moves, the target does not.
        var defenderToldAt = (20 - seenByDefender) - -40;
        Assert.True(defenderToldAt > marcherToldAt);
        await ReachAsync(plant.WorldId, Hours(plant, defenderToldAt));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);
        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);
    }

    // ------------------------------------------------------------------------------- 4 seen: order, halt, destruction, fold

    private async Task ChangeArmyAsync(Guid armyId, Action<ArmyEntity> change) => await SaveAsync(db =>
    {
        var army = db.Armies.Single(a => a.Id == armyId);
        change(army);
        army.Version = Guid.NewGuid();
    });

    [Fact]
    public async Task A_halt_inside_sight_is_published_to_the_viewer_that_saw_the_army_and_sees_it_still()
    {
        var march = await PlantMarchPastDefenderAsync();
        var haltedAt = march.Inside[1];
        await StandAtAsync(march.Plant, haltedAt + 0.5);

        // The order: stop on the hex it stands on (what a halt does at the next centre), written as a request would write it.
        var kept = march.Path[..(haltedAt + 1)];
        var hours = Enumerable.Range(0, kept.Length).Select(i => (double)i).ToList();
        await ChangeArmyAsync(march.Army.Id, a =>
        {
            a.Path = [.. kept.Select(p => new HexPoint(p.Q, p.R))];
            a.CumulativeHours = hours;
            a.EdgeHours = hours;
            a.ReturnPath = [.. kept.Reverse().Select(p => new HexPoint(p.Q, p.R))];
            a.ReturnCumulativeHours = hours;
            a.ReturnEdgeHours = hours;
        });
        Nudge(march.Plant.WorldId, Marcher, PushKind.Armies);

        Assert.True(await ProcessAsync(march.Plant.WorldId) >= 1);

        AssertPublished(march.Plant.WorldId, Defender, PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(march.Plant.WorldId, Marcher));
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(march.Plant.WorldId));
        AssertNothingPublished(march.Plant.WorldId);
    }

    [Fact]
    public async Task An_army_that_vanishes_from_the_field_is_published_to_the_viewer_that_saw_it()
    {
        var march = await PlantMarchPastDefenderAsync();
        await StandAtAsync(march.Plant, march.Inside[2] + 0.5);

        // Destroyed or folded into its garrison: either way the row is no longer an army in the field.
        await SaveAsync(db => db.Armies.Where(a => a.Id == march.Army.Id).ExecuteDelete());
        Nudge(march.Plant.WorldId, Marcher, PushKind.Armies);

        await ProcessAsync(march.Plant.WorldId);

        AssertPublished(march.Plant.WorldId, Defender, PushKind.ForeignArmies);
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(march.Plant.WorldId));
        AssertNothingPublished(march.Plant.WorldId);
    }

    [Fact]
    public async Task An_army_that_vanishes_in_the_same_scan_that_changes_its_group_is_published_and_forgotten()
    {
        var plant = await PlantWorldAsync();
        var mate = new UserEntity { UserName = $"m{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"M{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        await SaveUsersAsync(mate);
        var home = NewSettlement(plant, "walker-owner", new HexCoord(-35, 8));
        home.UserId = mate.Id;
        var defender = NewSettlement(plant, Defender, DefenderCentre);
        var path = Line(-30, 30);
        var army = NewArmy(home, path, [(UnitType.Axeman, 15)]);
        await PlantAsync([home, defender], army);
        var inside = InsideHours(path, hex => HexCoord.Distance(hex, DefenderCentre) <= FogVisionRadii.VisibleRadius(1));
        await StandAtAsync(plant, inside[2] + 0.5);

        // The army is destroyed while its owner joins a guild: its group key changes from the realm's to the guild's in the same full scan.
        var guild = new GuildEntity { WorldId = plant.WorldId, Name = "Guild", Tag = "GLD", CreatedAt = plant.Start };
        guild.Memberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = mate.Id, Role = GuildRole.Leader, JoinedAt = plant.Start });
        await SaveAsync(db =>
        {
            db.Armies.Where(a => a.Id == army.Id).ExecuteDelete();
            db.Guilds.Add(guild);
        });
        Factory.Time.Advance(TimeSpan.FromMinutes(1));
        Nudge(plant.WorldId, null, PushKind.WorldSettlements);
        await ProcessAsync(plant.WorldId);
        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);

        // Gone from the index too: its later edge crossings tell nobody anything.
        await ReachAsync(plant.WorldId, Hours(plant, inside[3]));
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        AssertNothingPublished(plant.WorldId);
    }

    [Fact]
    public async Task An_army_that_goes_into_the_field_in_sight_of_somebody_is_published_to_them()
    {
        var plant = await PlantWorldAsync();
        var marcherHome = NewSettlement(plant, Marcher, new HexCoord(0, 1));
        var defender = NewSettlement(plant, Defender, DefenderCentre);
        await PlantAsync([marcherHome, defender]);
        Assert.Equal(0, await ProcessAsync(plant.WorldId));

        var army = NewArmy(marcherHome, Line(0, 40, 1), [(UnitType.Axeman, 15)]);
        await SaveAsync(db => db.AddArmyRows(army));
        Factory.Events.Clear();
        Nudge(plant.WorldId, Marcher, PushKind.Armies);
        await ProcessAsync(plant.WorldId);

        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);
    }

    // ---------------------------------------------------------------------------------------- 5 vision: tower, Longhouse, guild

    [Fact]
    public async Task A_new_tower_changes_the_standing_sight_and_every_fog_gated_read_of_its_realm_is_published()
    {
        var plant = await PlantWorldAsync();
        var defender = NewSettlement(plant, Defender, DefenderCentre);
        var watcher = NewSettlement(plant, "watcher-owner", new HexCoord(-40, 10));
        await PlantAsync([defender, watcher]);
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        Factory.Events.Clear();

        await SaveAsync(db => db.PlacedBuildings.Add(new PlacedBuildingEntity
        {
            SettlementId = defender.Id, Q = DefenderCentre.Q + 1, R = DefenderCentre.R, Type = BuildingType.Tower, Level = 1,
        }));

        // A real build writes the island's claims (and so its version) in the same save; the planted tower does it afterwards.
        await WithDbAsync(async db =>
        {
            await new WorldClaims(db).RecomputeWorldAsync(plant.WorldId, Factory.Time.GetUtcNow(), Ct);
            return await db.SaveChangesAsync(Ct);
        });

        // A building publishes to its owner and the world's camps; the scheduler rescans the world at most every few seconds.
        Factory.Events.Clear();
        Factory.Time.Advance(TimeSpan.FromMinutes(1));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies, PushKind.Fog, PushKind.Camps, PushKind.WorldSettlements);
        Assert.Empty(Factory.Events.KindsFor(plant.WorldId, "watcher-owner"));
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        AssertNothingPublished(plant.WorldId);
    }

    [Fact]
    public async Task Joining_a_guild_makes_the_members_share_their_sight_and_both_old_groups_are_told()
    {
        var plant = await PlantWorldAsync();
        var first = NewSettlement(plant, Defender, DefenderCentre);
        var second = NewSettlement(plant, "mate-owner", new HexCoord(-40, 10));
        var mate = new UserEntity { UserName = $"m{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"M{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        await SaveUsersAsync(mate);
        second.UserId = mate.Id;
        await PlantAsync([first, second]);
        await ProcessAsync(plant.WorldId);
        Factory.Events.Clear();

        var guild = new GuildEntity { WorldId = plant.WorldId, Name = "Guild", Tag = "GLD", CreatedAt = plant.Start };
        guild.Memberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = plant.OtherUser, Role = GuildRole.Leader, JoinedAt = plant.Start });
        guild.Memberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = mate.Id, Role = GuildRole.Member, JoinedAt = plant.Start });
        await SaveAsync(db => db.Guilds.Add(guild));

        // A guild change announces itself to the world; the scheduler rescans the world at most every few seconds.
        Factory.Time.Advance(TimeSpan.FromMinutes(1));
        Nudge(plant.WorldId, null, PushKind.WorldSettlements);
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies, PushKind.Fog, PushKind.Camps, PushKind.WorldSettlements);
        AssertPublished(plant.WorldId, "mate-owner", PushKind.ForeignArmies, PushKind.Fog, PushKind.Camps, PushKind.WorldSettlements);
        Factory.Events.Clear();
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        AssertNothingPublished(plant.WorldId);
    }

    [Fact]
    public async Task A_guildmates_army_is_published_to_the_other_members_at_every_edge_it_crosses()
    {
        var plant = await PlantWorldAsync();
        var mate = new UserEntity { UserName = $"m{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"M{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        await SaveUsersAsync(mate);
        var home = NewSettlement(plant, "walker-owner", new HexCoord(-35, 8));
        home.UserId = mate.Id;
        var watcher = NewSettlement(plant, Defender, new HexCoord(-40, 12));
        var army = NewArmy(home, Line(-30, 30), [(UnitType.Axeman, 15)]);
        var guild = new GuildEntity { WorldId = plant.WorldId, Name = "Guild", Tag = "GLD", CreatedAt = plant.Start };
        guild.Memberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = plant.OtherUser, Role = GuildRole.Leader, JoinedAt = plant.Start });
        guild.Memberships.Add(new GuildMembershipEntity { GuildId = guild.Id, UserId = mate.Id, Role = GuildRole.Member, JoinedAt = plant.Start });
        await SaveAsync(db => db.Guilds.Add(guild));
        await PlantAsync([home, watcher], army);

        // Far from every disc of the watcher's, yet the guildmate's army is always in the sight the guild shares.
        await ReachAsync(plant.WorldId, Hours(plant, 12));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(plant.WorldId, "walker-owner"));
    }

    // ----------------------------------------------------------------------------------------- 6 explore: camps and rivals

    private static IEnumerable<FogChunkCoord> ChunksAround(HexCoord hex, int radius) => FogChunkLayout.ChunksOf(hex.WithinRadius(radius));

    [Fact]
    public async Task An_army_that_walks_up_to_an_island_the_group_has_not_seen_publishes_the_camps_when_its_sight_reaches_it()
    {
        var plant = await PlantWorldAsync();
        var island = new HexCoord(70, 0);
        var islandChunk = FogChunkLayout.ChunkOf(island);
        await SaveAsync(db => db.Islands.Single(i => i.Id == plant.IslandId).FogChunks = [islandChunk]);
        WorldIslandCaches.Invalidate(plant.WorldId);
        var home = NewSettlement(plant, Marcher, new HexCoord(30, 6));
        var path = Line(31, 100);
        var army = NewArmy(home, path, [(UnitType.Axeman, 15)]);
        await PlantAsync([home], army);

        var radius = Radius(UnitType.Axeman);
        var reachesAt = path.Select((p, i) => (p, i)).First(x => x.i > 0 && ChunksAround(new HexCoord(x.p.Q, x.p.R), radius).Contains(islandChunk)).i;
        await ReachAsync(plant.WorldId, Hours(plant, reachesAt));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        AssertPublished(plant.WorldId, Marcher, PushKind.Camps);
        Assert.DoesNotContain(PushKind.WorldSettlements, Factory.Events.KindsFor(plant.WorldId, Marcher));

        // Seen now: walking on through the island publishes the camps no more.
        await ReachAsync(plant.WorldId, Hours(plant, reachesAt + 10));
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        AssertNothingPublished(plant.WorldId);
    }

    [Fact]
    public async Task An_army_that_walks_up_to_a_rival_publishes_the_world_settlements_when_its_sight_comes_within_reach_of_the_rivals_claim()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(30, 6));
        var rival = NewSettlement(plant, Defender, new HexCoord(110, 3));
        var path = Line(31, 140);
        var army = NewArmy(home, path, [(UnitType.Axeman, 15)]);
        await PlantAsync([home, rival], army);

        var radius = Radius(UnitType.Axeman);
        var claims = await WithDbAsync(async db => RivalClaims.ClaimDiscs(
            await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == rival.Id, Ct),
            (await PlayerRealms.ResolveWorldAsync(db, plant.WorldId, Factory.Time.GetUtcNow(), cancellationToken: Ct)).Realms[rival.Id]));
        var reachesAt = path.Select((p, i) => (p, i))
            .First(x => claims.Any(c => HexCoord.EuclideanDistance(new HexCoord(x.p.Q, x.p.R), c.Disc.Centre)
                <= c.Disc.Radius + radius + FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon)).i;

        await ReachAsync(plant.WorldId, Hours(plant, reachesAt));
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        AssertPublished(plant.WorldId, Marcher, PushKind.WorldSettlements);
        Assert.DoesNotContain(PushKind.Camps, Factory.Events.KindsFor(plant.WorldId, Marcher));
    }

    [Fact]
    public async Task A_pass_that_comes_late_announces_every_reveal_behind_it_and_not_only_the_first()
    {
        var plant = await PlantWorldAsync();
        var island = new HexCoord(70, 0);
        var islandChunk = FogChunkLayout.ChunkOf(island);
        await SaveAsync(db => db.Islands.Single(i => i.Id == plant.IslandId).FogChunks = [islandChunk]);
        WorldIslandCaches.Invalidate(plant.WorldId);
        var home = NewSettlement(plant, Marcher, new HexCoord(30, 6));
        var rival = NewSettlement(plant, Defender, new HexCoord(110, 3));
        var path = Line(31, 140);
        var army = NewArmy(home, path, [(UnitType.Axeman, 15)]);
        await PlantAsync([home, rival], army);

        // The scheduler has indexed the world, then does not run until the army has walked past the island and up to the rival.
        Assert.Equal(0, await ProcessAsync(plant.WorldId));
        var radius = Radius(UnitType.Axeman);
        var claims = await WithDbAsync(async db => RivalClaims.ClaimDiscs(
            await db.Settlements.Include(s => s.Buildings).SingleAsync(s => s.Id == rival.Id, Ct),
            (await PlayerRealms.ResolveWorldAsync(db, plant.WorldId, Factory.Time.GetUtcNow(), cancellationToken: Ct)).Realms[rival.Id]));
        var rivalAt = path.Select((p, i) => (p, i))
            .First(x => claims.Any(c => HexCoord.EuclideanDistance(new HexCoord(x.p.Q, x.p.R), c.Disc.Centre)
                <= c.Disc.Radius + radius + FogVisionRadii.ArmyMistOpaqueMargin + FogVisionRadii.ReachEpsilon)).i;
        var islandAt = path.Select((p, i) => (p, i)).First(x => x.i > 0 && ChunksAround(new HexCoord(x.p.Q, x.p.R), radius).Contains(islandChunk)).i;
        Assert.True(islandAt + 1 < rivalAt);

        Factory.Time.Advance(Hours(plant, rivalAt + 0.5) - Factory.Time.GetUtcNow());
        Factory.Events.Clear();
        Assert.True(await ProcessAsync(plant.WorldId) >= 1);

        AssertPublished(plant.WorldId, Marcher, PushKind.Camps);
        AssertPublished(plant.WorldId, Marcher, PushKind.WorldSettlements);
    }

    // ---------------------------------------------------------------------------------------------------- 7 nothing to say

    [Fact]
    public async Task An_army_on_an_empty_sea_publishes_nothing_for_its_whole_walk()
    {
        var plant = await PlantWorldAsync();
        var home = NewSettlement(plant, Marcher, new HexCoord(-35, 6));
        var army = NewArmy(home, Line(-30, 30), [(UnitType.Axeman, 15)]);
        await PlantAsync([home], army);

        foreach (var hour in new[] { 5, 20, 40, 61 })
        {
            await ReachAsync(plant.WorldId, Hours(plant, hour));
            Assert.Equal(0, await ProcessAsync(plant.WorldId));
            AssertNothingPublished(plant.WorldId);
        }
    }

    // ---------------------------------------------------------------------------------------------------------- 8 treaty

    [Fact]
    public async Task A_peace_treaty_publishes_foreign_armies_to_every_realm_of_both_guilds_and_nobody_else()
    {
        var plant = await PlantWorldAsync();
        var userB = new UserEntity { UserName = $"b{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"B{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        var userC = new UserEntity { UserName = $"c{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"C{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        await SaveUsersAsync(userB, userC);
        var first = NewSettlement(plant, Defender, new HexCoord(0, 0));
        var second = NewSettlement(plant, "second-owner", new HexCoord(20, 0));
        second.UserId = userB.Id;
        var bystander = NewSettlement(plant, "bystander-owner", new HexCoord(-20, 0));
        bystander.UserId = userC.Id;
        var guildA = new GuildEntity { WorldId = plant.WorldId, Name = "A", Tag = "AAA", CreatedAt = plant.Start };
        guildA.Memberships.Add(new GuildMembershipEntity { GuildId = guildA.Id, UserId = plant.OtherUser, Role = GuildRole.Leader, JoinedAt = plant.Start });
        var guildB = new GuildEntity { WorldId = plant.WorldId, Name = "B", Tag = "BBB", CreatedAt = plant.Start };
        guildB.Memberships.Add(new GuildMembershipEntity { GuildId = guildB.Id, UserId = userB.Id, Role = GuildRole.Leader, JoinedAt = plant.Start });
        await PlantAsync([first, second, bystander]);
        await SaveAsync(db => db.Guilds.AddRange(guildA, guildB));
        Factory.Events.Clear();

        await using var scope = Factory.Services.CreateAsyncScope();
        var guilds = scope.ServiceProvider.GetRequiredService<GuildService>();
        var proposed = await guilds.ProposeTreatyAsync(guildA.Id, guildB.Id, plant.OtherUser, Ct);
        Assert.True(proposed.Accepted);
        var accepted = await guilds.RespondTreatyAsync(proposed.Treaty!.Id, userB.Id, accept: true, Ct);
        Assert.True(accepted.Accepted);

        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);
        AssertPublished(plant.WorldId, "second-owner", PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(plant.WorldId, "bystander-owner"));

        Factory.Events.Clear();
        Assert.True((await guilds.BreakTreatyAsync(proposed.Treaty.Id, plant.OtherUser, Ct)).Accepted);
        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);
        AssertPublished(plant.WorldId, "second-owner", PushKind.ForeignArmies);
    }

    [Fact]
    public async Task A_member_who_joins_leaves_is_kicked_or_disbands_the_guild_publishes_foreign_armies_to_the_realms_of_its_treaty_partners()
    {
        var plant = await PlantWorldAsync();
        var userB = new UserEntity { UserName = $"b{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"B{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        var userC = new UserEntity { UserName = $"c{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"C{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        var userD = new UserEntity { UserName = $"d{Guid.CreateVersion7():N}"[..20], NormalizedUserName = $"D{Guid.CreateVersion7():N}"[..20], PasswordHash = "hash" };
        await SaveUsersAsync(userB, userC, userD);
        var first = NewSettlement(plant, Defender, new HexCoord(0, 0));
        var partner = NewSettlement(plant, "partner-owner", new HexCoord(20, 0));
        partner.UserId = userB.Id;
        var bystander = NewSettlement(plant, "bystander-owner", new HexCoord(-20, 0));
        bystander.UserId = userD.Id;
        var guildA = new GuildEntity { WorldId = plant.WorldId, Name = "A", Tag = "AAA", CreatedAt = plant.Start };
        guildA.Memberships.Add(new GuildMembershipEntity { GuildId = guildA.Id, UserId = plant.OtherUser, Role = GuildRole.Leader, JoinedAt = plant.Start });
        var guildB = new GuildEntity { WorldId = plant.WorldId, Name = "B", Tag = "BBB", CreatedAt = plant.Start };
        guildB.Memberships.Add(new GuildMembershipEntity { GuildId = guildB.Id, UserId = userB.Id, Role = GuildRole.Leader, JoinedAt = plant.Start });
        var treaty = new GuildPeaceTreatyEntity
        {
            ProposerGuildId = guildA.Id, TargetGuildId = guildB.Id, ProposedByUserId = plant.OtherUser, Status = PeaceTreatyStatus.Active, ProposedAt = plant.Start,
        };
        await PlantAsync([first, partner, bystander]);
        await SaveAsync(db =>
        {
            db.Guilds.AddRange(guildA, guildB);
            db.GuildPeaceTreaties.Add(treaty);
        });

        await using var scope = Factory.Services.CreateAsyncScope();
        var guilds = scope.ServiceProvider.GetRequiredService<GuildService>();

        // Guild A gains a member: B's realms see A's armies in a different light, and nobody else is told.
        Factory.Events.Clear();
        Assert.True((await guilds.JoinAsync(guildA.Id, userC.Id, Ct)).Accepted);
        AssertPublished(plant.WorldId, "partner-owner", PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(plant.WorldId, "bystander-owner"));

        Factory.Events.Clear();
        Assert.True((await guilds.KickAsync(guildA.Id, plant.OtherUser, userC.Id, Ct)).Accepted);
        AssertPublished(plant.WorldId, "partner-owner", PushKind.ForeignArmies);

        // The other way round: A is told when B's members change, up to B's last one leaving, which disbands it.
        Assert.True((await guilds.JoinAsync(guildB.Id, userC.Id, Ct)).Accepted);
        Factory.Events.Clear();
        Assert.True((await guilds.LeaveAsync(guildB.Id, userC.Id, Ct)).Accepted);
        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);

        Factory.Events.Clear();
        Assert.True((await guilds.LeaveAsync(guildB.Id, userB.Id, Ct)).Accepted);
        AssertPublished(plant.WorldId, Defender, PushKind.ForeignArmies);
        Assert.DoesNotContain(PushKind.ForeignArmies, Factory.Events.KindsFor(plant.WorldId, "bystander-owner"));
    }
}
