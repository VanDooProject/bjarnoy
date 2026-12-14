using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Armies;

/// <summary>What an army is currently doing.</summary>
public enum ArmyMission
{
    /// <summary>Travel to a destination, stand there, and auto-return once provisions demand it.</summary>
    Move = 0,

    /// <summary>
    /// Travel to a target settlement and fight its garrison on arrival
    /// (issue #40 phase 3) — see <see cref="Army.SettleArrival"/>. Survivors
    /// (if any) and loot immediately start the precomputed return leg; there
    /// is no standing at the destination the way <see cref="Move"/> allows.
    /// </summary>
    Attack = 1,

    /// <summary>
    /// Travel to a target settlement and, on arrival, join it as a guest
    /// garrison — <see cref="ArmyLocation.Supporting"/> — rather than fighting
    /// or standing idle (issue #40 phase 4). Stays there, still owned by its
    /// origin <see cref="Army.SettlementId"/>, feeding off the host's food
    /// (see <c>Settlement.SettleTo</c>) and fighting alongside its garrison
    /// (see <c>Army.SettleArrival</c>'s <c>guestDefenderStacks</c> parameter)
    /// until the owner <see cref="Army.Recall"/>s it home.
    /// </summary>
    Support = 2,

    /// <summary>
    /// Travel to a target settlement and fight its garrison on arrival, same
    /// as <see cref="Attack"/>, but the fight breaks off early (issue #40
    /// phase 7, design doc §4): both sides' loss fraction is scaled down and
    /// capped rather than the loser losing everything, since a raider
    /// prioritises loot over annihilation. Dispatch validation, target-
    /// building support and food-range rules are identical to <see cref="Attack"/>, but a
    /// raid only plunders: it does no land siege, its catapults and rams destroy nothing. The other difference is the
    /// <c>raid: true</c> flag threaded into <see cref="Combat.BattleResolver.Resolve"/>
    /// by <see cref="SettleArrival"/>. See <see cref="Combat.BattleResolver.Resolve"/>'s
    /// remarks for the exact loss-fraction math.
    /// </summary>
    Raid = 3,

    /// <summary>
    /// Travel to an arbitrary hex — overland via land pathing, or by sea as a
    /// ship-carried convoy landing on a shoreline hex (issue #55 §2) — and, on
    /// arrival, found a new settlement there if the hex is still foundable
    /// (see <see cref="Army.PlanDispatch"/>'s Found-specific validation and
    /// the infrastructure layer's <c>ArmyService.ResolveFoundingAsync</c>).
    /// Otherwise behaves exactly like <see cref="Move"/>: it stands at the
    /// target, auto-returns once provisions demand it (same
    /// <see cref="Movement.TurnAroundAt"/> mechanism), and can be recalled or
    /// retargeted (<see cref="Army.RetargetFounding"/>) mid-journey or while
    /// parked — issue #55 §6's "claimed mid-transit" edge case is handled by
    /// simply never treating a no-longer-foundable arrival as a special case
    /// at all, letting it fall through to ordinary standing/auto-return.
    /// </summary>
    Found = 4,

    /// <summary>
    /// Travel to a wildlife camp's hex (<see cref="Army.TargetCampCoord"/>) and fight its garrison on arrival
    /// (<c>docs/design/wildlife-camps.md</c>, "Hunting a camp"). Land units hunt land camps, fleets hunt water camps
    /// (the whale road) and neither the other. Like <see cref="Attack"/> there
    /// is no standing at the destination: survivors (if any) and loot start the precomputed return leg at once,
    /// see <see cref="Army.SettleHuntArrival"/>.
    /// </summary>
    Hunt = 5,

    /// <summary>
    /// Travel to a free sand shore hex and, once the army has stood there for <see cref="BeachCamp.BuildDuration"/>, set up a
    /// beach camp: a one-hex settlement (<c>ArmyService.ResolveCampAsync</c>, <see cref="Army.PlanCampBuild"/>). Two camp
    /// builders and one <see cref="BeachCamp.Cost"/> from <see cref="Army.Loot"/> are used up; the materials ride in the loot until
    /// then, so a recall or an invalid site brings them home with the army. See <c>docs/design/skirmish/beach-camp.md</c>.
    /// </summary>
    SetUpCamp = 6,
}

/// <summary>
/// The outcome of <see cref="Army.RerouteAroundWall"/>: the army afterwards, and the hex it stopped on when it found no way past the wall
/// (<see langword="null"/> when it found another route or turned home).
/// </summary>
public sealed record WallRerouteResult(Army Army, HexCoord? StuckAt);

/// <summary>
/// A body of units in the field: dispatched from a settlement's
/// <see cref="Settlement.Garrison"/>, travelling under its own
/// <see cref="ArmyLocation"/>, independent of any settlement while away.
/// </summary>
/// <remarks>
/// <para>
/// Pure and immutable, mirroring <see cref="Settlement"/>'s shape: it takes
/// its clock as a parameter (<see cref="SettleTo"/>) and never reaches for a
/// database or ambient time. Not part of the <see cref="Settlement"/>
/// aggregate — an army must be able to exist (and be looked up, recalled,
/// etc.) while its home settlement is nowhere nearby, which a child
/// collection cannot do.
/// </para>
/// <para>
/// An army is a fleet when any stack is a <see cref="UnitClass.Ship"/>; its other stacks are passengers riding in the ships'
/// slots (<see cref="ShipCargo"/>). Otherwise it is a land army.
/// A fleet's destination/waypoints must be <see cref="Terrain.Sea"/>, a land
/// army's must be land — <see cref="HexPathfinder"/> treats the opposite
/// terrain as impassable either way.
/// </para>
/// </remarks>
public sealed partial record Army
{
    public required Guid Id { get; init; }

    /// <summary>
    /// The settlement this army was dispatched from, and returns to. <see langword="null"/> for an army without a home (its beach
    /// camp was destroyed and it could reach no other garrison spot of its owner): it cannot be recalled, still takes field
    /// orders, and the garrison spot of its owner it folds into becomes its home (<c>docs/design/troop-movement-range.md</c> §2a).
    /// </summary>
    public required Guid? SettlementId { get; init; }

    /// <summary>
    /// The hexes this army's routes run between (<see cref="HexArea.ForRoutesAmong"/>): its home spot, the hexes of its current movement
    /// (both legs), the spot it guests at and the building or camp it was sent at.
    /// </summary>
    public IEnumerable<HexCoord> RoutePoints()
    {
        yield return HomeSpot;
        switch (Location)
        {
            case ArmyLocation.InTransit { Movement: var movement }:
                foreach (var hex in movement.Path.Concat(movement.ReturnPath))
                {
                    yield return hex;
                }

                break;
            case ArmyLocation.Supporting { Spot: var spot }:
                yield return spot;
                break;
        }

        if (TargetBuildingCoord is { } building)
        {
            yield return building;
        }

        if (TargetCampCoord is { } camp)
        {
            yield return camp;
        }
    }

    /// <summary>Whether this army has a home settlement to return to (<see cref="SettlementId"/> is set).</summary>
    public bool HasHome => SettlementId is not null;

    /// <summary>The hex this army returns to: its <see cref="HomeSpot"/>, or <see langword="null"/> for an army without a home.</summary>
    public HexCoord? Home => HasHome ? HomeSpot : null;

    /// <summary>
    /// The hex an attack on the settlement centred on <paramref name="defenderCentre"/> is fought on: a land army fights at the
    /// target's centre, a fleet at the building it was sent at (<see cref="TargetBuildingCoord"/>).
    /// </summary>
    public HexCoord FightHex(HexCoord defenderCentre) =>
        IsFleet && TargetBuildingCoord is { } buildingHex ? buildingHex : defenderCentre;

    /// <summary>
    /// The garrison spot of <see cref="SettlementId"/> this army leaves from and returns to (and folds into when it arrives):
    /// the spot it was dispatched from, or the one it last folded into or was rehomed to.
    /// </summary>
    public required HexCoord HomeSpot { get; init; }

    public IReadOnlyList<UnitStack> Stacks { get; init; } = [];

    /// <summary>
    /// The <see cref="Gathering"/> this army is walking to or waiting at (a group of an army sent from several garrison spots), or
    /// <see langword="null"/> for an army that is not part of one. Recalling, a field order, a split, a lost fight and a turn-around
    /// all clear it.
    /// </summary>
    public Guid? GatheringId { get; init; }

    /// <summary>
    /// When the <see cref="Gathering"/> this army belongs to leaves (its fixed departure); set and cleared together with
    /// <see cref="GatheringId"/> (<see cref="JoinGathering"/>, <see cref="LeaveGathering"/>). Until then the army stands on its meeting hex
    /// and never turns around on its own (<see cref="SettleTo"/>).
    /// </summary>
    public DateTimeOffset? GatherDepartAt { get; init; }

    /// <summary>This army as a group of the gathering <paramref name="gatheringId"/>, which leaves at <paramref name="departAt"/>.</summary>
    public Army JoinGathering(Guid gatheringId, DateTimeOffset departAt) => this with { GatheringId = gatheringId, GatherDepartAt = departAt };

    /// <summary>This army as no group of any gathering.</summary>
    public Army LeaveGathering() => this with { GatheringId = null, GatherDepartAt = null };

    /// <summary>
    /// True when any stack is a <see cref="UnitClass.Ship"/> (the rest are passengers, see this file's own class
    /// remarks). False for an empty army, same as every other <c>isFleet</c> check in this file.
    /// </summary>
    public bool IsFleet => HoldsShips(Stacks);

    /// <summary>
    /// True when any non-empty stack of <paramref name="stacks"/> is a <see cref="UnitClass.Ship"/> — the one rule that makes a
    /// request, an army or a gathering a fleet (the other stacks are its passengers).
    /// </summary>
    public static bool HoldsShips(IEnumerable<UnitStack> stacks)
    {
        ArgumentNullException.ThrowIfNull(stacks);
        return stacks.Any(s => s.Count > 0 && UnitCatalogue.Get(s.Type).Class == UnitClass.Ship);
    }

    public required ArmyLocation Location { get; init; }

    /// <summary>
    /// Food carried, as of the currently active <see cref="Movement"/> leg's
    /// <see cref="Movement.DepartedAt"/> — see <see cref="ProvisionsAt"/> for
    /// the amount at an arbitrary instant. Meaningless (and left at its last
    /// value) while <see cref="Location"/> is <see cref="ArmyLocation.AtHome"/>.
    /// </summary>
    public double Provisions { get; init; }

    public ArmyMission Mission { get; init; } = ArmyMission.Move;

    /// <summary>
    /// The settlement this <see cref="ArmyMission.Attack"/> army is headed to
    /// fight. <see langword="null"/> for <see cref="ArmyMission.Move"/> — see
    /// <see cref="PlanDispatch"/>.
    /// </summary>
    public Guid? TargetSettlementId { get; init; }

    /// <summary>
    /// The building this <see cref="ArmyMission.Attack"/>/<see cref="ArmyMission.Raid"/> army was told to
    /// hit with its surviving siege power (catapults, issue #40 phase 5) — a coordinate
    /// within the target settlement, not an arbitrary hex. <see langword="null"/>
    /// means "no preference": <see cref="Combat.SiegeResolver.Resolve"/>
    /// picks uniformly at random among whatever buildings the defender
    /// actually has standing when the army arrives. Always set for a fleet (it is the building on the
    /// target's shore the fleet sails to, and the only building it can damage; if it is gone at arrival, nothing is hit). Only ever set for
    /// <see cref="ArmyMission.Attack"/> — see <see cref="PlanDispatch"/>.
    /// Deliberately unvalidated against the target's actual layout at
    /// dispatch time (that layout can change before the army arrives — see
    /// <see cref="PlanDispatch"/>'s remarks); <see cref="SettleArrival"/> is
    /// what checks whether a building still stands there.
    /// </summary>
    public HexCoord? TargetBuildingCoord { get; init; }

    /// <summary>
    /// The wildlife camp this <see cref="ArmyMission.Hunt"/> army was sent to fight. Its path may end on a
    /// neighbour hex when the camp's own hex is not walkable, so this is not necessarily the route's last hex.
    /// <see langword="null"/> for every other mission.
    /// </summary>
    public HexCoord? TargetCampCoord { get; init; }

    /// <summary>
    /// Resources looted from a won <see cref="ArmyMission.Attack"/> battle,
    /// carried home alongside the surviving stacks and deposited into the
    /// home settlement's stock only once the army actually arrives (mirroring
    /// how <see cref="Stacks"/> itself is only folded into the garrison on
    /// arrival — see <c>ArmyService</c>). Zero otherwise.
    /// </summary>
    public ResourceAmounts Loot { get; init; }

    /// <summary>The slowest unit type present sets the pace — a catapult army crawls at catapult speed. A fleet moves at its slowest ship; passengers do not slow it.</summary>
    public double TotalSpeed => ShipCargo.Pace(Stacks);

    public double TotalUpkeepPerHour => Stacks.Sum(s => UnitCatalogue.Get(s.Type).UpkeepPerHour * s.Count);

    public double TotalFoodCarryCapacity => Stacks.Sum(s => UnitCatalogue.Get(s.Type).FoodCarryCapacity * s.Count);

    /// <summary>
    /// How much loot (all resources together, <see cref="ResourceAmounts.Total"/>) this army can carry: its ships' storage
    /// when it has ships, else every unit's carry capacity (<see cref="BattleResolver.LootCapacity"/>).
    /// </summary>
    public double LootCapacity => BattleResolver.LootCapacity(Stacks);

    /// <summary>Provisions remaining at <paramref name="now"/>, burned at <see cref="TotalUpkeepPerHour"/> since the active leg departed.</summary>
    public double ProvisionsAt(DateTimeOffset now)
    {
        if (Location is not ArmyLocation.InTransit inTransit)
        {
            return Provisions;
        }

        var hours = Math.Max(0, (now - inTransit.Movement.DepartedAt).TotalHours);
        return Math.Max(0, Provisions - (TotalUpkeepPerHour * hours));
    }

    /// <summary>
    /// This army with its provisions rebased so that <see cref="ProvisionsAt"/> gives exactly <paramref name="provisionsAtThen"/> at
    /// <paramref name="at"/>, burning at the army's <em>current</em> upkeep from there on. The stored figure is the active leg's
    /// departure baseline, so after a fight that changed the stacks (smaller upkeep) or refilled the food it is set to
    /// <c>provisionsAtThen + upkeep * hours since the leg departed</c>; for a leg that departs at <paramref name="at"/> (a battle's
    /// return leg) that is <paramref name="provisionsAtThen"/> itself.
    /// </summary>
    public Army WithProvisionsAt(DateTimeOffset at, double provisionsAtThen)
    {
        var burnedSinceDeparture = Location is ArmyLocation.InTransit inTransit
            ? TotalUpkeepPerHour * Math.Max(0, (at - inTransit.Movement.DepartedAt).TotalHours)
            : 0;
        return this with { Provisions = Math.Max(0, provisionsAtThen) + burnedSinceDeparture };
    }

    /// <summary>
    /// True while this army cannot get home and so burns provisions until it starves (<c>docs/design/troop-movement-range.md</c>
    /// §2a): it has no route home (stranded), or no home at all (<see cref="HasHome"/>). The single place that decides it.
    /// </summary>
    public bool CannotGetHome => !HasHome || Location is ArmyLocation.InTransit { Movement.IsStranded: true };

    /// <summary>
    /// The instant the provisions of an army that cannot get home (<see cref="CannotGetHome"/>) hit zero and the whole army dies
    /// (<see cref="ProvisionsAt"/> reaches 0); <see langword="null"/> when it can get home, is not on a movement or burns nothing.
    /// </summary>
    public DateTimeOffset? StarvesAt =>
        CannotGetHome && TotalUpkeepPerHour > 0 && Location is ArmyLocation.InTransit { Movement: var movement }
            ? movement.DepartedAt + TimeSpan.FromHours(Provisions / TotalUpkeepPerHour)
            : null;

    /// <summary>
    /// This army left standing on <paramref name="hex"/> from <paramref name="at"/> because it has no way home: the provisions it carried at
    /// <paramref name="at"/> are kept and burn from there, and <see cref="Movement.TurnAroundAt"/> is the instant it starves, so the
    /// "standing" checks of orders and camp aggression keep working until then. Any later order builds a normal movement.
    /// </summary>
    public Army Strand(DateTimeOffset at, HexCoord hex, DateTimeOffset? fieldBattleImmuneUntil = null)
    {
        // The flee protection of the movement it leaves is kept (a stranded army that is stranded again stays protected).
        var immuneUntil = fieldBattleImmuneUntil
            ?? (Location is ArmyLocation.InTransit { Movement.FieldBattleImmuneUntil: { } carried } ? carried : null);
        var stranded = this with
        {
            Provisions = ProvisionsAt(at),
            Location = new ArmyLocation.InTransit(Movement.Movement.Stranded(at, hex) with { FieldBattleImmuneUntil = immuneUntil }),
        };
        var turnAround = stranded.StarvesAt ?? at.AddYears(100);
        return stranded with
        {
            Location = new ArmyLocation.InTransit(((ArmyLocation.InTransit)stranded.Location).Movement with { TurnAroundAt = turnAround }),
        };
    }

    /// <summary>
    /// <paramref name="at"/>, or the instant this army's current movement was ordered (<see cref="Movement.Movement.DepartedAt"/>,
    /// <see cref="Movement.Movement.RoutePlannedAt"/>), or a guest reached its host (<see cref="ArmyLocation.Supporting.Since"/>), when that is later: something settled late for an earlier instant (a camp
    /// that fell before the army was given its order) changes the army from its order on, it does not rewind it.
    /// </summary>
    public DateTimeOffset NotBeforeItsOrder(DateTimeOffset at) => Location switch
    {
        ArmyLocation.InTransit { Movement: var movement } => new[] { at, movement.DepartedAt, movement.RoutePlannedAt ?? at }.Max(),
        // A guest from the instant it reached its host.
        ArmyLocation.Supporting { Since: var since } => since > at ? since : at,
        _ => at,
    };

    /// <summary>Current hex: <paramref name="home"/> while <see cref="ArmyLocation.AtHome"/>, else the active leg's position.</summary>
    public HexCoord PositionAt(HexCoord home, DateTimeOffset now) => Location switch
    {
        ArmyLocation.InTransit inTransit => inTransit.Movement.PositionAt(now),
        _ => home,
    };

    /// <summary>Every hex the army has stood on by <paramref name="now"/> on its active leg; just <paramref name="home"/> while it is not travelling.</summary>
    public IReadOnlyList<HexCoord> HexesReachedBy(HexCoord home, DateTimeOffset now) => Location switch
    {
        ArmyLocation.InTransit inTransit => inTransit.Movement.HexesReachedBy(now),
        _ => [home],
    };

    /// <summary>The most waypoints one order takes.</summary>
    public const int MaxWaypoints = 5;

    /// <summary>The most waypoints one order takes for a premium account.</summary>
    public const int MaxWaypointsPremium = 10;

    /// <summary>The waypoint cap of an order: <see cref="MaxWaypointsPremium"/> with a premium account, else <see cref="MaxWaypoints"/>.</summary>
    public static int MaxWaypointsFor(bool isPremium) => isPremium ? MaxWaypointsPremium : MaxWaypoints;

    /// <summary>
    /// The settlement side and the movement side of dispatching an army in
    /// one pure decision — mirrors <see cref="Settlement.PlanBuild"/>'s shape.
    /// </summary>
    /// <remarks>
    /// Splits into two pure steps: <see cref="Settlement.PlanDispatch"/>
    /// checks the settlement can actually afford to hand over these units and
    /// this food, and only if that passes does this go on to plan the route
    /// (<see cref="HexPathfinder"/>, called once per waypoint leg plus once
    /// for the precomputed return leg) and validate the round trip's food
    /// range. <paramref name="terrainAt"/> keeps this pure — no DB, no
    /// singleton map — while still letting the caller (<c>ArmyService</c>)
    /// supply a real <c>TerrainSampler.TerrainAt</c>.
    /// </remarks>
    /// <param name="targetHolds">
    /// Whether the target's realm holds a hex (<see cref="ConnectedRealm.Holds"/>: its connected claim, minus ground another
    /// realm claimed first, giant rule included). Only consulted when <paramref name="mission"/> is
    /// <see cref="ArmyMission.Attack"/> or <see cref="ArmyMission.Raid"/> and the requested units are a fleet
    /// (design doc §8): the fleet's <paramref name="targetBuildingCoord"/> must lie inside the target's held territory
    /// (a tower can extend it to the coast even when the centre disc alone never reaches it) and be on its shore.
    /// <see langword="null"/> is treated as a single hex, <paramref name="destination"/>. Ignored for land
    /// armies and for every other mission.
    /// </param>
    /// <param name="isHexFoundable">
    /// Only consulted for <see cref="ArmyMission.Found"/> (issue #55): whether
    /// <paramref name="destination"/> is currently a free hex outside
    /// every other realm's claim — see
    /// <see cref="Founding.IsHexFoundable"/>. The caller
    /// (<c>ArmyService.DispatchAsync</c>) is the one with database access to
    /// every settlement in the world, so it always supplies this for a Found
    /// dispatch; <see langword="null"/> is only a valid default for every
    /// other mission, which ignores it entirely.
    /// </param>
    /// <param name="renownAndSlotAllowed">
    /// Only consulted for <see cref="ArmyMission.Found"/>: whether the
    /// dispatching player's current renown and settlement count already clear
    /// <see cref="RenownThresholds.AllowsAnotherSettlement"/> — computed
    /// by the caller and resolved here, at dispatch time, exactly once (issue
    /// #55 §6: a convoy already travelling is never invalidated later by a
    /// renown or slot rule that changes after it left).
    /// </param>
    /// <param name="isCampSiteOccupied">
    /// Only consulted for <see cref="ArmyMission.SetUpCamp"/>: whether <paramref name="destination"/> holds a building of any
    /// player, a settlement centre or a wildlife camp (see <see cref="BeachCamp.CheckSite"/>). The caller has the database, so it
    /// supplies this; <see langword="null"/> means nothing stands there.
    /// </param>
    /// <param name="speedFactor">
    /// The world's speed multiplier, mirroring how build/training durations
    /// are scaled in <see cref="Buildings.Settlement.PlanBuild"/>. Defaults to
    /// <c>1.0</c> (no scaling) for callers that have no world in hand.
    /// </param>
    /// <param name="isRiver">
    /// Optional river-tile lookup (issue #159 part A), threaded straight into
    /// every <see cref="HexPathfinder"/> call this makes. <see langword="null"/>
    /// (the default) prices no hex as a river.
    /// </param>
    /// <param name="walls">
    /// The palisade rules for this army's owner (<see cref="PalisadeIndex.ForOwner"/>): every wall hex blocks, a gate of the owner's
    /// passes, a half-open end costs the ground plus <see cref="HexPathfinder.HalfOpenEndCost"/>. <see langword="null"/> (the default) means no wall.
    /// Threaded alongside <c>isRiver</c>/<c>isWideRiver</c> into every route and travel-time query of this method, and into the
    /// same-named parameter of the other planning methods here.
    /// </param>
    /// <param name="isWideRiver">
    /// Which river hexes are wide and so impassable to a land army, threaded alongside
    /// <paramref name="isRiver"/> into every <see cref="HexPathfinder"/> call this makes.
    /// <see langword="null"/> (the default) treats every river hex as a crossable stream.
    /// </param>
    /// <param name="routeSearchBudget">
    /// Node expansions all route searches of this order share (default <see cref="HexPathfinder.MaxExpandedNodes"/>); an
    /// order that uses it up is refused <see cref="DispatchRejection.RouteTooLong"/>. Tests pass a small one.
    /// </param>
    /// <param name="isPremium">
    /// Whether the dispatching player has a premium account: only lifts the waypoint cap from <see cref="MaxWaypoints"/> to
    /// <see cref="MaxWaypointsPremium"/> (a dispatch from home has free waypoints).
    /// </param>
    /// <param name="isUnexplored">
    /// Whether the dispatching player never explored a hex (null: all explored). A waypoint, and the destination of a
    /// <see cref="ArmyMission.Move"/>, that is unexplored and off-terrain for the unit kind snaps to the nearest traversable hex
    /// instead of being refused, see <see cref="ResolveStops"/>.
    /// </param>
    public static DispatchDecision PlanDispatch(
        Settlement settlement,
        HexCoord fromSpot,
        IReadOnlyList<UnitStack> requestedUnits,
        double provisions,
        IReadOnlyList<HexCoord> waypoints,
        HexCoord destination,
        DateTimeOffset now,
        Guid armyId,
        Func<HexCoord, Terrain> terrainAt,
        ArmyMission mission = ArmyMission.Move,
        Guid? targetSettlementId = null,
        HexCoord? targetBuildingCoord = null,
        Func<HexCoord, bool>? targetHolds = null,
        Func<HexCoord, bool>? isHexFoundable = null,
        bool renownAndSlotAllowed = true,
        double speedFactor = 1.0,
        Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null,
        IGiantIndex? giants = null,
        WallRules? walls = null,
        HexCoord? targetCampCoord = null,
        bool targetCampIsWater = false,
        bool targetCampIsSand = false,
        IReadOnlyList<GarrisonSpot>? targetSpots = null,
        Func<HexCoord, bool>? isCampSiteOccupied = null,
        int routeSearchBudget = HexPathfinder.MaxExpandedNodes,
        bool isPremium = false,
        Func<HexCoord, bool>? isUnexplored = null)
    {
        ArgumentNullException.ThrowIfNull(settlement);
        ArgumentNullException.ThrowIfNull(requestedUnits);
        ArgumentNullException.ThrowIfNull(waypoints);
        ArgumentNullException.ThrowIfNull(terrainAt);

        if (waypoints.Count > MaxWaypointsFor(isPremium))
        {
            return DispatchDecision.Rejected(DispatchRejection.TooManyWaypoints);
        }

        var normalisedRequest = requestedUnits.Where(s => s.Count > 0).ToList();

        // Any request with at least one ship is a fleet, for every mission; the non-ship stacks in it are its
        // passengers (docs/design/economy.md, "Troops on ships"). Whether a requested unit type even exists is
        // Settlement.PlanDispatch's job below.
        var isFleet = HoldsShips(normalisedRequest);

        var check = ValidateDispatchRequest(
            mission, normalisedRequest, settlement.Id, targetSettlementId, targetBuildingCoord, targetHolds, destination,
            targetCampCoord, targetCampIsWater, targetCampIsSand, terrainAt, giants, targetSpots, isHexFoundable,
            renownAndSlotAllowed, isCampSiteOccupied, isRiver);
        if (check.Rejection != DispatchRejection.None)
        {
            return DispatchDecision.Rejected(check.Rejection);
        }

        var routeDestination = check.RouteDestination;
        var isCampMission = mission == ArmyMission.SetUpCamp;

        var settlementDecision = settlement.PlanDispatch(fromSpot, requestedUnits, provisions, now);
        if (!settlementDecision.Accepted)
        {
            return DispatchDecision.Rejected(settlementDecision.Rejection);
        }

        // Camp builders take their camp materials along, on any mission.
        var (campRejection, dispatchedFrom, campMaterials) = LoadCampMaterials(settlementDecision.Settlement!, settlementDecision.Stacks!, now);
        if (campRejection != DispatchRejection.None)
        {
            return DispatchDecision.Rejected(campRejection);
        }

        // A fleet needs every hex of its route to be open sea; a land army
        // needs every hex to be land — same shape, opposite terrain, so one
        // isLandUnit flag threads through both the terrain checks below and
        // every HexPathfinder call for this dispatch.
        var isLandUnit = !isFleet;

        var (endpointRejection, routeWaypoints, snappedDestination) = ResolveStops(
            isFleet, mission, targetCampIsSand, fromSpot, routeDestination, waypoints, terrainAt, isUnexplored);
        if (endpointRejection != DispatchRejection.None)
        {
            return DispatchDecision.Rejected(endpointRejection);
        }

        routeDestination = snappedDestination;

        // The army leaves from (and returns to) the garrison spot its units stood at.
        var router = new Router(terrainAt, speedFactor, isRiver, isWideRiver, walls, routeSearchBudget);
        var (fullPath, routeRejection) = router.Chain(fromSpot, [.. routeWaypoints, routeDestination], isLandUnit);
        if (fullPath is null)
        {
            return DispatchDecision.Rejected(routeRejection, router.LimitProgress);
        }

        var stacks = settlementDecision.Stacks!;
        var speed = ShipCargo.Pace(stacks);
        var upkeepPerHour = stacks.Sum(s => UnitCatalogue.Get(s.Type).UpkeepPerHour * s.Count);

        var outbound = router.Times(fullPath, speed, isLandUnit);
        var cumulativeHours = outbound.Cumulative;
        var edgeHours = outbound.Edges;

        // The way home is the way out walked backwards: a second search from the destination would be a fresh
        // search with its own node budget and could give up on a trip the outbound search just planned.
        var returnPath = Reversed(fullPath);
        var homeWay = router.Times(returnPath, speed, isLandUnit);
        var returnCumulativeHours = homeWay.Cumulative;
        var returnEdgeHours = homeWay.Edges;

        // Every mission, Support included, needs the full round trip: a guest
        // does not burn its own provisions while hosted (Settlement.SettleTo
        // feeds it), but Recall still walks it home on whatever it is
        // carrying, with nobody feeding it on the way — so the same
        // "can it get back" check that gates Move/Attack/Raid has to gate
        // Support too, or a recalled guest starves on the road home.
        // A camp army also stands on the site while the camp is built, and must not be due to turn around before it is up.
        var standingHours = isCampMission ? BeachCamp.ScaledBuildDuration(speedFactor).TotalHours : 0;
        var totalFoodNeeded = (cumulativeHours[^1] + standingHours + returnCumulativeHours[^1]) * upkeepPerHour;

        if (provisions < totalFoodNeeded)
        {
            return DispatchDecision.Rejected(DispatchRejection.InsufficientProvisionsForRoundTrip);
        }

        var movement = Movement.Movement.Create(
            now, fullPath, cumulativeHours, edgeHours, returnPath, returnCumulativeHours, returnEdgeHours, provisions, upkeepPerHour);

        var army = new Army
        {
            Id = armyId,
            SettlementId = settlement.Id,
            HomeSpot = fromSpot,
            Stacks = stacks,
            Location = new ArmyLocation.InTransit(movement),
            Provisions = provisions,
            Mission = mission,
            TargetSettlementId = mission is ArmyMission.Attack or ArmyMission.Support or ArmyMission.Raid ? targetSettlementId : null,
            TargetBuildingCoord = mission is ArmyMission.Attack or ArmyMission.Support or ArmyMission.Raid ? targetBuildingCoord : null,
            TargetCampCoord = mission == ArmyMission.Hunt ? targetCampCoord : null,
            Loot = campMaterials,
        };

        return DispatchDecision.Accept(dispatchedFrom, army);
    }

    /// <summary>
    /// The camp materials an army setting out from a realm takes along: one <see cref="BeachCamp.Cost"/> per full set of camp
    /// builders among <paramref name="travelling"/> (<see cref="BeachCamp.CostFor"/>), whatever its mission. They leave the stock now,
    /// like the provisions (and not out of what the build queue has reserved), and ride in the army's <see cref="Loot"/>, so they
    /// must fit its <see cref="LootCapacity"/>. Refused with <see cref="DispatchRejection.InsufficientResources"/> when the realm
    /// can't pay, <see cref="DispatchRejection.InsufficientLootCapacityForCampCost"/> when the loot doesn't fit.
    /// </summary>
    private static (DispatchRejection Rejection, Settlement Settlement, ResourceAmounts Materials) LoadCampMaterials(
        Settlement launching, IReadOnlyList<UnitStack> travelling, DateTimeOffset now)
    {
        var materials = BeachCamp.CostFor(travelling);
        if (materials.IsZero)
        {
            return (DispatchRejection.None, launching, default);
        }

        if (!launching.TrySpendAvailable(materials, now, out var paid))
        {
            return (DispatchRejection.InsufficientResources, launching, default);
        }

        if (materials.Total > BattleResolver.LootCapacity(travelling))
        {
            return (DispatchRejection.InsufficientLootCapacityForCampCost, launching, default);
        }

        return (DispatchRejection.None, launching with { Resources = paid }, materials);
    }

    /// <summary>
    /// The rules a dispatch holds its request to before any unit leaves the garrison, in one place for a dispatch from one spot
    /// (<see cref="PlanDispatch"/>) and one from several (<see cref="PlanGatheredDispatch"/>): the mission and target rules
    /// (<see cref="ValidateMissionTarget"/>), the settler count, renown and free site of a <see cref="ArmyMission.Found"/> convoy, and the
    /// builder count and site of a <see cref="ArmyMission.SetUpCamp"/> army. <paramref name="units"/> are all the units that travel.
    /// </summary>
    private static (DispatchRejection Rejection, HexCoord RouteDestination) ValidateDispatchRequest(
        ArmyMission mission,
        IReadOnlyList<UnitStack> units,
        Guid homeSettlementId,
        Guid? targetSettlementId,
        HexCoord? targetBuildingCoord,
        Func<HexCoord, bool>? targetHolds,
        HexCoord destination,
        HexCoord? targetCampCoord,
        bool targetCampIsWater,
        bool targetCampIsSand,
        Func<HexCoord, Terrain> terrainAt,
        IGiantIndex? giants,
        IReadOnlyList<GarrisonSpot>? targetSpots,
        Func<HexCoord, bool>? isHexFoundable,
        bool renownAndSlotAllowed,
        Func<HexCoord, bool>? isCampSiteOccupied,
        Func<HexCoord, bool>? isRiver)
    {
        // Ship slots, hunt camp, target settlement, target building and fleet shore rules: shared with
        // PlanFieldOrder, which holds a field order to exactly the same targets.
        var target = ValidateMissionTarget(
            mission, units, homeSettlementId, targetSettlementId, targetBuildingCoord, targetHolds,
            destination, targetCampCoord, targetCampIsWater, targetCampIsSand, terrainAt, giants, targetSpots);
        if (target.Rejection != DispatchRejection.None)
        {
            return target;
        }

        var rule = mission switch
        {
            ArmyMission.Found => CheckFoundingRules(
                units.Where(s => s.Type == UnitType.Settler).Sum(s => s.Count), exactCount: true, renownAndSlotAllowed,
                destination, isHexFoundable, terrainAt, byFleet: HoldsShips(units)),
            ArmyMission.SetUpCamp => CheckCampRules(
                BeachCamp.BuildersIn(units), exactCount: true, destination, terrainAt, giants, isCampSiteOccupied, isRiver),
            _ => DispatchRejection.None,
        };
        if (rule != DispatchRejection.None)
        {
            return (rule, destination);
        }

        return target;
    }

    /// <summary>
    /// How far (hex distance) a never-explored hex that is off-terrain for the unit kind is moved to the nearest hex it can stand
    /// on: a click into the fog on the water snaps a land army's stop to the closest shore point (a fleet's on land to the closest
    /// sea), see <see cref="ResolveStops"/>.
    /// </summary>
    public const int FogShoreSnapRadius = 50;

    /// <summary>
    /// The terrain rules for the hexes a dispatch or field order names, in one place for all three planners: the route's end and every
    /// waypoint must be traversable for the unit kind, except where a fleet lands (see <see cref="SkipsDestinationTerrainCheck"/>).
    /// A waypoint (and the destination of a plain <see cref="ArmyMission.Move"/>) the player never explored that is not traversable is
    /// not refused but moved to the nearest traversable hex within <see cref="FogShoreSnapRadius"/> (ties: closest to the previous stop,
    /// then lowest Q, then lowest R); with none in reach, or on an explored hex, the usual rejection stands. Returns the stops the route
    /// is built from. <paramref name="start"/> is the previous stop of the first stop; <paramref name="isUnexplored"/> null means
    /// everything is explored.
    /// </summary>
    private static (DispatchRejection Rejection, IReadOnlyList<HexCoord> Waypoints, HexCoord Destination) ResolveStops(
        bool isFleet, ArmyMission mission, bool targetCampIsSand, HexCoord start, HexCoord routeDestination,
        IReadOnlyList<HexCoord> waypoints, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool>? isUnexplored)
    {
        var isLandUnit = !isFleet;
        var previous = start;
        var resolvedWaypoints = new List<HexCoord>(waypoints.Count);
        var waypointRejection = DispatchRejection.None;

        foreach (var waypoint in waypoints)
        {
            var stop = waypoint;
            if (!terrainAt(waypoint).IsTraversable(isLandUnit))
            {
                if (isUnexplored?.Invoke(waypoint) == true && SnapToTraversable(waypoint, previous, isLandUnit, terrainAt) is { } snapped)
                {
                    stop = snapped;
                }
                else if (waypointRejection == DispatchRejection.None)
                {
                    waypointRejection = isFleet ? DispatchRejection.WaypointNotSea : DispatchRejection.WaypointNotLand;
                }
            }

            resolvedWaypoints.Add(stop);
            previous = stop;
        }

        // A land army's Attack/Support destination is always a real settlement's own centre — inherently land. A fleet's
        // Attack/Raid destination is the shore building it was sent at and its Support destination is the settlement centre; landing
        // on land is exactly the point for a fleet (see HexPathfinder.FindPath's beaching exemption at both route endpoints), so the
        // generic sea-only check is skipped for those missions, and for a sea Found convoy's landing hex (issue #55 §2).
        var destination = routeDestination;
        if (!SkipsDestinationTerrainCheck(isFleet, mission, targetCampIsSand) && !terrainAt(routeDestination).IsTraversable(isLandUnit))
        {
            if (mission == ArmyMission.Move && isUnexplored?.Invoke(routeDestination) == true
                && SnapToTraversable(routeDestination, previous, isLandUnit, terrainAt) is { } snapped)
            {
                destination = snapped;
            }
            else
            {
                return (isFleet ? DispatchRejection.DestinationNotSea : DispatchRejection.DestinationNotLand, waypoints, routeDestination);
            }
        }

        return (waypointRejection, resolvedWaypoints, destination);
    }

    /// <summary>
    /// The hex within <see cref="FogShoreSnapRadius"/> of <paramref name="hex"/> that is traversable for the unit kind and nearest to it
    /// (rings outward); among equally near ones the one closest to <paramref name="previous"/>, then lowest Q, then lowest R.
    /// <see langword="null"/> when there is none.
    /// </summary>
    private static HexCoord? SnapToTraversable(HexCoord hex, HexCoord previous, bool isLandUnit, Func<HexCoord, Terrain> terrainAt)
    {
        for (var radius = 1; radius <= FogShoreSnapRadius; radius++)
        {
            HexCoord? best = null;
            var bestDistance = int.MaxValue;
            foreach (var candidate in Ring(hex, radius))
            {
                if (!terrainAt(candidate).IsTraversable(isLandUnit))
                {
                    continue;
                }

                var distance = HexCoord.Distance(candidate, previous);
                if (best is null || distance < bestDistance
                    || (distance == bestDistance && (candidate.Q, candidate.R).CompareTo((best.Value.Q, best.Value.R)) < 0))
                {
                    best = candidate;
                    bestDistance = distance;
                }
            }

            if (best is not null)
            {
                return best;
            }
        }

        return null;
    }

    /// <summary>The hexes at exactly <paramref name="radius"/> steps from <paramref name="centre"/> (radius at least 1).</summary>
    private static IEnumerable<HexCoord> Ring(HexCoord centre, int radius)
    {
        // Start at the corner `radius` steps along direction 4, then walk each of the six sides.
        var hex = new HexCoord(centre.Q + (HexCoord.Directions[4].Q * radius), centre.R + (HexCoord.Directions[4].R * radius));
        for (var side = 0; side < 6; side++)
        {
            for (var step = 0; step < radius; step++)
            {
                yield return hex;
                hex += HexCoord.Directions[side];
            }
        }
    }

    /// <summary>
    /// The mission and target rules a dispatch from home (<see cref="PlanDispatch"/>) and a field order
    /// (<see cref="PlanFieldOrder"/>) both hold an army to, in one place: a fleet's passengers need ship slots, a
    /// <see cref="ArmyMission.Hunt"/> needs a camp the units can reach (land units a land camp, ships a water camp, a fleet a sand camp too with land troops aboard), an
    /// Attack/Support/Raid needs a target settlement other than the army's own, a target building only goes with
    /// Attack/Raid, and a fleet Attack/Raid is always sent at one building on the target's shore.
    /// </summary>
    /// <param name="units">The units that will actually travel (zero-count stacks already dropped).</param>
    /// <param name="homeSettlementId">The army's own settlement: "own settlement" means this one.</param>
    /// <param name="destination">
    /// The resolved destination: the target settlement's centre for Attack/Support/Raid, the camp's route hex for a Hunt,
    /// the plain hex for a Move.
    /// </param>
    /// <returns>
    /// The first rule broken, or <see cref="DispatchRejection.None"/> with the hex the route really ends on: the shore
    /// building for a fleet Attack/Raid, otherwise <paramref name="destination"/>.
    /// </returns>
    private static (DispatchRejection Rejection, HexCoord RouteDestination) ValidateMissionTarget(
        ArmyMission mission,
        IReadOnlyList<UnitStack> units,
        Guid? homeSettlementId,
        Guid? targetSettlementId,
        HexCoord? targetBuildingCoord,
        Func<HexCoord, bool>? targetHolds,
        HexCoord destination,
        HexCoord? targetCampCoord,
        bool targetCampIsWater,
        bool targetCampIsSand,
        Func<HexCoord, Terrain> terrainAt,
        IGiantIndex? giants,
        IReadOnlyList<GarrisonSpot>? targetSpots)
    {
        var classes = units.Select(s => UnitCatalogue.Get(s.Type).Class).ToHashSet();
        var isFleet = classes.Contains(UnitClass.Ship);

        if (isFleet)
        {
            // Passengers need slots on the ships, whatever the mission.
            if (ShipCargo.SlotsNeeded(ShipCargo.Passengers(units)) > ShipCargo.SlotsOffered(units))
            {
                return (DispatchRejection.InsufficientShipCapacity, destination);
            }
        }

        if (mission == ArmyMission.Hunt)
        {
            // The camp itself is looked up by the caller, which passes its hex as targetCampCoord only when one
            // exists (and says whether it stands on the sea). Land units hunt land camps and fleets hunt water
            // camps (the whale road); a fleet also hunts a sand camp (a haul-out) with the land troops it carries (they fight,
            // the ships do not), so it needs some aboard. Any other land camp is out of a fleet's reach, and land units cannot
            // reach a water camp.
            if (targetCampCoord is null)
            {
                return (DispatchRejection.NoCampAtDestination, destination);
            }

            if (isFleet && !targetCampIsWater && !(targetCampIsSand && ShipCargo.Passengers(units).Count > 0))
            {
                return (DispatchRejection.HuntRequiresLandUnits, destination);
            }

            if (!isFleet && targetCampIsWater && classes.Count > 0)
            {
                return (DispatchRejection.HuntRequiresFleet, destination);
            }
        }

        if (mission is ArmyMission.Attack or ArmyMission.Support or ArmyMission.Raid)
        {
            if (targetSettlementId is null)
            {
                return (DispatchRejection.TargetSettlementRequired, destination);
            }

            if (targetSettlementId == homeSettlementId)
            {
                return (mission == ArmyMission.Support
                    ? DispatchRejection.CannotSupportOwnSettlement
                    : DispatchRejection.CannotAttackOwnSettlement, destination);
            }
        }

        // Shape validation only — whether a building actually stands at this
        // coordinate on the target settlement is checked at resolution time
        // (see TargetBuildingCoord's remarks), since the layout can change
        // before the army arrives. All this rejects is "a target building was
        // named for a mission that has no battle to apply it in". Raid mirrors
        // Attack here (a fleet raid needs its shore building to land at), though a raid does no siege damage to it.
        if (targetBuildingCoord is not null && mission is not (ArmyMission.Attack or ArmyMission.Raid or ArmyMission.Support))
        {
            return (DispatchRejection.TargetBuildingRequiresAttackMission, destination);
        }

        // A guest joins one garrison spot of its host: the target building names it, and the spot must be able to hold
        // every one of the army's units. The army walks to that spot and stands there.
        if (mission == ArmyMission.Support)
        {
            if (targetBuildingCoord is not { } supportSpot)
            {
                return (DispatchRejection.SupportSpotRequired, destination);
            }

            var spot = targetSpots?.FirstOrDefault(s => s.Coord == supportSpot);
            if (spot is null || !spot.HoldsAll(units))
            {
                return (DispatchRejection.SupportSpotCannotHold, destination);
            }

            return (DispatchRejection.None, supportSpot);
        }

        // A fleet Attack/Raid is always sent at one building on the target's shore: it sails to that building's
        // hex, the fight happens there, and a won fight damages only that building. The target's Longhouse may be
        // inland. "On the shore" = inside the target's claim and either a shoreline land hex or a sea hex (the
        // coastal-water buildings: Harbour, Shipyard, Fishing Hut, Shrine of Njörd). Whether a building actually stands there
        // is checked at arrival, like for catapults. Land armies are unaffected.
        if (mission is ArmyMission.Attack or ArmyMission.Raid && isFleet)
        {
            if (targetBuildingCoord is not { } shoreBuilding)
            {
                return (DispatchRejection.FleetTargetBuildingRequired, destination);
            }

            // The hexes the target's realm holds (first-claim rule and giant rule included): ground only geometrically inside a
            // disc but held by another realm, or a giant's hex not fully claimed, is not the defender's shore either.
            var onShore = (targetHolds is null ? shoreBuilding == destination : targetHolds(shoreBuilding))
                && (terrainAt(shoreBuilding) == Terrain.Sea || Shoreline.IsShoreline(shoreBuilding, terrainAt));
            if (!onShore)
            {
                return (DispatchRejection.FleetTargetBuildingNotOnShore, destination);
            }

            return (DispatchRejection.None, shoreBuilding);
        }

        return (DispatchRejection.None, destination);
    }

    /// <summary>
    /// Whether a route to <paramref name="mission"/>'s destination skips the generic "destination must be traversable
    /// for this unit kind" check: a fleet landing on a settlement (Attack/Support/Raid) or on a founding site (Found)
    /// ends on land, which is exactly the point (see <see cref="HexPathfinder.FindPath"/>'s beaching exemption at both
    /// route endpoints). The real fleet-reachability gate for Attack/Raid is the shore-building check.
    /// </summary>
    private static bool SkipsDestinationTerrainCheck(bool isFleet, ArmyMission mission, bool targetCampIsSand) =>
        isFleet && (mission is ArmyMission.Attack or ArmyMission.Support or ArmyMission.Raid or ArmyMission.Found
            or ArmyMission.SetUpCamp
            || (mission == ArmyMission.Hunt && targetCampIsSand));

    /// <summary>
    /// Settles an <see cref="ArmyMission.Attack"/> or <see cref="ArmyMission.Raid"/>
    /// army's arrival at its target: if <paramref name="now"/> has reached the
    /// outbound leg's <see cref="Movement.ArrivesAt"/>, the battle happens
    /// right there — no standing at the destination the way <see cref="Move"/>
    /// allows — and this returns the fought-out <see cref="BattlePlan"/>
    /// alongside the updated army and defender settlement. A
    /// <see cref="ArmyMission.Raid"/> army fights through
    /// <see cref="BattleResolver.Resolve"/>'s <c>raid: true</c> path (reduced,
    /// capped losses on both sides — issue #40 phase 7); everything else
    /// (guest combining, loot) is identical to <see cref="ArmyMission.Attack"/>; only a won Attack does siege damage.
    /// Otherwise (mid-journey, already on the return leg, or a
    /// <see cref="Move"/>/<see cref="Support"/>-mission army) this is a no-op:
    /// <see cref="ArmyArrivalResult.Fought"/> is <see langword="false"/> and
    /// both aggregates come back unchanged, so a caller can call this
    /// unconditionally before falling back to plain <see cref="SettleTo"/>.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <paramref name="defenderSettlement"/> must be the defender's own
    /// aggregate — not yet settled to the battle instant, that is this
    /// method's job (mirroring how <c>Settlement.SettleTo</c> is always
    /// called before other settlement operations elsewhere): it is settled to
    /// the exact arrival instant first, so the garrison and food the battle
    /// sees are correct for that moment, the battle applies, and only then is
    /// the defender settled forward again to <paramref name="now"/> so
    /// ordinary production/starvation since the battle still happens.
    /// </para>
    /// <para>
    /// A wiped-out attacker (<see cref="BattlePlan.AttackerSurvivors"/> empty)
    /// simply ceases to exist — <see cref="ArmyArrivalResult.Army"/> comes
    /// back <see langword="null"/>, and the caller (<c>ArmyService</c>)
    /// removes the row rather than starting a return trip for zero units.
    /// Otherwise the survivors (plus <see cref="Loot"/>) are put straight onto
    /// the already-precomputed <see cref="Movement.ReturnPath"/>/
    /// <see cref="Movement.ReturnCumulativeHours"/> — no new pathfinding is
    /// needed, since that leg was already computed at dispatch.
    /// </para>
    /// <para>
    /// Simultaneous-arrival note (issue #40 design doc): this does not by
    /// itself impose an order between two different attackers landing on the
    /// same settlement in the same settle pass — the caller is responsible
    /// for processing due arrivals one at a time in a stable order (e.g. by
    /// <see cref="Id"/>) if that situation can occur. A real total order over
    /// simultaneous combat events is a nice-to-have, not required by issue #40
    /// phase 3.
    /// </para>
    /// </remarks>
    /// <param name="defenderRealm">
    /// The defender's chain-rule realm (<see cref="ConnectedRealm"/>, including the player's other settlements on the island),
    /// or <see langword="null"/> to resolve the defender alone. Only connected towers count for the defence bonus.
    /// </param>
    /// <param name="groundAt">
    /// Who holds a hex and what bonus that gives (the territory rule, <see cref="TerritoryHolders"/>), asked for the fight hex; or
    /// <see langword="null"/> for the defender holding its own centre with its own realm's bonus.
    /// </param>
    public static ArmyArrivalResult SettleArrival(
        Army army, Settlement defenderSettlement, double defenderSpeedFactor, DateTimeOffset now, int seed,
        IReadOnlyList<UnitStack>? guestDefenderStacks = null,
        double landAttackBonusPercent = 0,
        double shipAttackBonusPercent = 0,
        ConnectedRealm? defenderRealm = null,
        Func<HexCoord, Terrain>? terrainAt = null,
        Func<HexCoord, FightGround>? groundAt = null)
    {
        ArgumentNullException.ThrowIfNull(army);
        ArgumentNullException.ThrowIfNull(defenderSettlement);
        if (army.IsFleet)
        {
            ArgumentNullException.ThrowIfNull(terrainAt);
        }

        if (army.Mission is not (ArmyMission.Attack or ArmyMission.Raid)
            || army.Location is not ArmyLocation.InTransit { Movement.IsReturning: false } inTransit
            || now < inTransit.Movement.ArrivesAt)
        {
            return new ArmyArrivalResult(
                army, defenderSettlement, Fought: false, Battle: null, GuestLosses: [], Siege: null, Attack: null, defenderSettlement.Garrison);
        }

        guestDefenderStacks ??= [];

        var movement = inTransit.Movement;
        var battleInstant = movement.ArrivesAt;

        // The defender as of the exact instant the attacker lands — not
        // "now", which may be later — so the garrison and stock the battle
        // sees are the ones that were actually there. Deliberately not
        // guest-aware here (issue #40 phase 4 simplification): folding guest
        // upkeep into this specific settle-to-instant call would mean also
        // propagating a second, mid-battle cross-aggregate starvation death
        // list, on top of the one this method already produces for combat
        // losses. Guest starvation is instead applied continuously by the
        // ordinary SettlementService read/write path (see
        // Settlement.SettleTo's guestStacks parameter) — the same
        // last-time-anyone-looked staleness the engine already accepts for
        // ordinary garrison starvation between reads.
        var settledDefender = defenderSettlement.SettleTo(battleInstant, defenderSpeedFactor).Settlement;

        // Who holds the fight hex decides which stat each side fights with (docs/design/combat.md): a land army fights at the target's
        // centre, a fleet at the building it was sent at. Without a territory lookup (the simulator) the defender holds its own centre,
        // and only a tower connected to a longhouse (ConnectedRealm) adds its defence bonus; a cut-off one claims and defends nothing.
        var fightHex = army.FightHex(settledDefender.Centre);
        var ground = groundAt?.Invoke(fightHex) ?? new FightGround(
            FightHolder.Defender,
            BuildingCatalogue.TowerDefenseBonusPercent(
                (defenderRealm ?? ConnectedRealm.Resolve([settledDefender.AsRealmSettlement()]))
                    .HighestConnectedTowerLevel(settledDefender.Id, settledDefender.Buildings)));
        var defenseBonusPercent = ground.BonusPercent;

        var lootAvailable = settledDefender.Resources.At(battleInstant);

        // Guest armies fight alongside the home garrison (issue #40 phase 4 §3): their stacks are merged, by type, into the defense
        // side of each fight, so combined defense power (and hence the win/loss outcome itself) reflects everyone standing on the
        // wall. A land army fights the defender's land units; a fleet fights the defender's ships first and then lands what is still
        // aboard against the land units (AttackResolver, docs/design/economy.md "Fleets"). The defender's pooled losses are split
        // back home/guest inside the resolver (ProportionalAllocator, see its remarks). A second split, of the guest total across
        // the actual guest Army records, happens one layer up in ArmyService — this method only knows the pooled guest total, never
        // individual guest armies, to keep it DB-free.
        //
        // The provisions the (pre-battle, full-strength) army still carries at the battle instant: what it burned reaching it is gone,
        // and a won land fight refills them from the target's food (docs/design/troop-movement-range.md section 1b).
        var provisionsAtBattle = army.ProvisionsAt(battleInstant);
        var attack = AttackResolver.Resolve(
            army.Stacks, settledDefender.Garrison, guestDefenderStacks, defenseBonusPercent, lootAvailable, seed,
            raid: army.Mission == ArmyMission.Raid,
            landAttackBonusPercent: landAttackBonusPercent,
            shipAttackBonusPercent: shipAttackBonusPercent,
            army.TargetBuildingCoord, settledDefender.Buildings, terrainAt, provisionsAtBattle, ground.Holder, army.Loot);
        var plan = attack.Overall;

        // Loot leaves the defender's stock at the instant of battle even
        // though it does not reach the attacker's own stock until the
        // survivors physically get home (see Loot's remarks) — it is gone
        // from the defender either way. So is the food that refilled the army's provisions.
        var afterLoot = settledDefender.Resources.TrySpend(
            plan.LootTaken + new ResourceAmounts(0, 0, attack.Refill, 0), battleInstant, out var spent)
            ? spent
            : settledDefender.Resources.SettledTo(battleInstant);

        // Loot deliberately reaches into reserved resources too (taking them
        // is the entire point of a raid) — a reservation is only unspendable
        // by the settlement's own economy (issue #158 stage 1c). If the raid
        // took the stock below what the waiting queue has earmarked, the
        // first unfunded waiting order and everything behind it is dropped
        // at this same instant, not whenever someone next looks.
        settledDefender = (settledDefender with { Resources = afterLoot }).DropUnfundedOrders(battleInstant);

        var guestLosses = attack.DefenderGuestLosses;
        var homeLosses = attack.DefenderHomeLosses;

        // The home losses come off the spots pro rata per type (Settlement.WithHomeDeaths).
        var defenderPostBattle = settledDefender.WithHomeDeaths(homeLosses) with { Resources = afterLoot };

        // Building damage (issue #40 phase 5): the Fire Ships' fire first, then the siege engines' (only after a won land fight),
        // both already worked out by the resolver. Applied to Buildings before the forward SettleTo below, so the resulting
        // production/capacity totals (and hence any starvation the loss of a Farm/FishingHut/PumpkinFarm triggers) already reflect
        // the damage — Settlement.SettleTo recomputes both from Buildings on every call, nothing extra is needed here for that
        // to fall out correctly. Each step drops any build order still targeting a hex it destroyed outright, or the next SettleTo
        // would find nothing standing there and silently rebuild it (issue #158 stage 1b).
        var siege = attack.LandSiege;
        foreach (var step in new[] { attack.FireSiege, attack.LandSiege })
        {
            if (step.Applied)
            {
                defenderPostBattle = defenderPostBattle.WithSiegeDamage(
                    step.UpdatedBuildings!, step.TargetCoord!.Value, battleInstant, defenderSpeedFactor, guestDefenderStacks);
            }
        }

        var finalDefender = defenderPostBattle.SettleTo(now, defenderSpeedFactor).Settlement;

        var survivorCount = plan.AttackerSurvivors.Sum(s => s.Count);
        if (survivorCount == 0)
        {
            return new ArmyArrivalResult(null, finalDefender, Fought: true, plan, guestLosses, siege, attack, defenderPostBattle.Garrison);
        }

        var returning = new Movement.Movement
        {
            DepartedAt = battleInstant,
            Path = movement.ReturnPath,
            CumulativeHours = movement.ReturnCumulativeHours,
            EdgeHours = movement.ReturnEdgeHours,
            ReturnPath = movement.ReturnPath,
            ReturnCumulativeHours = movement.ReturnCumulativeHours,
            ReturnEdgeHours = movement.ReturnEdgeHours,
            TurnAroundAt = battleInstant,
            IsReturning = true,
            RoutePlannedAt = movement.RoutePlannedAt,
        };

        // Provisions are rebased to what the army carried at the battle instant, plus what the win refilled (same trick
        // SettleTo's turn-around branch uses for Move).
        var survivorArmy = (army with
        {
            Stacks = plan.AttackerSurvivors,
            Location = new ArmyLocation.InTransit(returning),
            Loot = army.Loot + plan.LootTaken,
        }).WithProvisionsAt(battleInstant, provisionsAtBattle + attack.Refill);

        return new ArmyArrivalResult(survivorArmy, finalDefender, Fought: true, plan, guestLosses, siege, attack, defenderPostBattle.Garrison);
    }

    /// <summary>
    /// The army after a hunt fought at <paramref name="battleInstant"/> (the outbound leg's arrival): the
    /// survivors of <paramref name="plan"/>, carrying <see cref="CampFightPlan.Loot"/>, are put straight onto the
    /// precomputed return leg, retreat-immune like <see cref="SettleArrival"/>'s survivors, with the provisions
    /// burned on the way out already deducted. Returns <see langword="null"/> when nobody survived.
    /// An empty-camp pickup is a plan with every unit surviving, so it turns the army home the same way.
    /// </summary>
    /// <exception cref="InvalidOperationException">The army is not on its outbound leg.</exception>
    public Army? SettleHuntArrival(CampFightPlan plan, DateTimeOffset battleInstant)
    {
        ArgumentNullException.ThrowIfNull(plan);

        if (Location is not ArmyLocation.InTransit { Movement.IsReturning: false } inTransit)
        {
            throw new InvalidOperationException("A hunt can only be settled on the outbound leg.");
        }

        if (plan.ArmySurvivors.Sum(s => s.Count) == 0)
        {
            return null;
        }

        var movement = inTransit.Movement;
        var provisionsAtBattle = ProvisionsAt(battleInstant);

        var returning = new Movement.Movement
        {
            DepartedAt = battleInstant,
            Path = movement.ReturnPath,
            CumulativeHours = movement.ReturnCumulativeHours,
            EdgeHours = movement.ReturnEdgeHours,
            ReturnPath = movement.ReturnPath,
            ReturnCumulativeHours = movement.ReturnCumulativeHours,
            ReturnEdgeHours = movement.ReturnEdgeHours,
            TurnAroundAt = battleInstant,
            IsReturning = true,
            RoutePlannedAt = movement.RoutePlannedAt,
        };

        // What the army carried at the battle instant, plus the food the win took from the camp to refill it.
        return (this with
        {
            Stacks = plan.ArmySurvivors,
            Location = new ArmyLocation.InTransit(returning),
            Loot = Loot + plan.Loot,
        }).WithProvisionsAt(battleInstant, provisionsAtBattle + plan.Refill);
    }

    /// <summary>
    /// Whether a settlement's centre can harbour ships (<see cref="Settlement.CentreHarboursShips"/>): it is sand and a
    /// shoreline hex (<see cref="Shoreline.IsShoreline"/>). The one place that rule is read off the terrain.
    /// </summary>
    public static bool CentreHarbours(HexCoord centre, Func<HexCoord, Terrain> terrainAt)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);
        return terrainAt(centre) == Terrain.Sand && Shoreline.IsShoreline(centre, terrainAt);
    }

    /// <summary>
    /// The settlement's harbour spot: where its ships stand. The centre when it harbours ships (sand next to the sea, see
    /// <see cref="CentreHarbours"/>), otherwise the Harbour or Shipyard nearest the centre (ties by Q, then R); the centre when there is
    /// neither.
    /// </summary>
    public static HexCoord FleetAnchor(HexCoord centre, IEnumerable<PlacedBuilding> buildings, Func<HexCoord, Terrain> terrainAt)
    {
        ArgumentNullException.ThrowIfNull(buildings);
        ArgumentNullException.ThrowIfNull(terrainAt);

        if (CentreHarbours(centre, terrainAt))
        {
            return centre;
        }

        return buildings
            .Where(b => b.Type.IsDock() && b.IsFunctioning)
            .Select(b => b.Coord)
            .OrderBy(c => c.DistanceTo(centre)).ThenBy(c => c.Q).ThenBy(c => c.R)
            .Cast<HexCoord?>()
            .FirstOrDefault() ?? centre;
    }

    /// <inheritdoc cref="FleetAnchor(HexCoord, IEnumerable{PlacedBuilding}, Func{HexCoord, Terrain})"/>
    public static HexCoord FleetAnchor(Settlement settlement, Func<HexCoord, Terrain> terrainAt)
    {
        ArgumentNullException.ThrowIfNull(settlement);
        return FleetAnchor(settlement.Centre, settlement.Buildings, terrainAt);
    }

    /// <summary>
    /// A march of <paramref name="stacks"/> from <paramref name="from"/> to the garrison spot <paramref name="spot"/> of
    /// <paramref name="settlementId"/> (the army's new home), departing <paramref name="now"/>: the shape of a recall, a
    /// returning movement. The army's provisions are left at zero for the caller to set (<see cref="SpotMarch.FoodNeeded"/> is
    /// what the walk burns). <see langword="null"/> when no route exists.
    /// </summary>
    public static SpotMarch? PlanSpotMarch(
        Guid armyId, Guid? settlementId, HexCoord spot, IReadOnlyList<UnitStack> stacks, HexCoord from, DateTimeOffset now,
        Func<HexCoord, Terrain> terrainAt, double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null, WallRules? walls = null)
    {
        ArgumentNullException.ThrowIfNull(stacks);
        ArgumentNullException.ThrowIfNull(terrainAt);

        var isLandUnit = !HoldsShips(stacks);
        var path = from == spot
            ? [from]
            : HexPathfinder.FindPath(from, spot, terrainAt, isLandUnit, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        if (path is null || path.Count == 0)
        {
            return null;
        }

        var speed = ShipCargo.Pace(stacks);
        var cumulativeHours = HexPathfinder.CumulativeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var edgeHours = HexPathfinder.EdgeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);

        var movement = new Movement.Movement
        {
            DepartedAt = now,
            Path = path,
            CumulativeHours = cumulativeHours,
            EdgeHours = edgeHours,
            ReturnPath = path,
            ReturnCumulativeHours = cumulativeHours,
            ReturnEdgeHours = edgeHours,
            TurnAroundAt = now,
            IsReturning = true,
            RoutePlannedAt = now,
        };

        var army = new Army
        {
            Id = armyId,
            SettlementId = settlementId,
            HomeSpot = spot,
            Stacks = stacks,
            Location = new ArmyLocation.InTransit(movement),
            Provisions = 0,
        };

        var upkeep = stacks.Sum(s => UnitCatalogue.Get(s.Type).UpkeepPerHour * s.Count);
        return new SpotMarch(army, cumulativeHours[^1] * upkeep);
    }

    /// <summary>
    /// The units of every guest in <paramref name="armies"/> standing as a guest at <paramref name="spot"/> of
    /// <paramref name="hostId"/>, pooled by type: with <see cref="Settlement.GarrisonAt"/>, everything one spot holds.
    /// </summary>
    public static IReadOnlyList<UnitStack> GuestsAt(IEnumerable<Army> armies, Guid hostId, HexCoord spot)
    {
        ArgumentNullException.ThrowIfNull(armies);
        return
        [
            .. armies
                .Where(a => a.Location is ArmyLocation.Supporting s && s.HostSettlementId == hostId && s.Spot == spot)
                .SelectMany(a => a.Stacks)
                .Where(s => s.Count > 0)
                .GroupBy(s => s.Type).OrderBy(g => (int)g.Key)
                .Select(g => new UnitStack(g.Key, g.Sum(s => s.Count))),
        ];
    }

    /// <summary>
    /// Whether this army's food covers its way home: on its return leg, what it carries now; still outbound, what is left when
    /// it reaches its destination. <see langword="false"/> for an army that is not on a movement.
    /// </summary>
    public bool AffordsWayHome
    {
        get
        {
            if (Location is not ArmyLocation.InTransit { Movement: var m })
            {
                return false;
            }

            var carried = m.IsReturning ? Provisions : Provisions - (m.CumulativeHours[^1] * TotalUpkeepPerHour);
            return carried + 1e-9 >= m.ReturnCumulativeHours[^1] * TotalUpkeepPerHour;
        }
    }

    /// <summary>The hours of this army's way home (the whole return leg). Zero for an army that is not on a movement.</summary>
    public double WayHomeHours => Location is ArmyLocation.InTransit { Movement: var m } ? m.ReturnCumulativeHours[^1] : 0;

    /// <summary>
    /// The way home from <paramref name="from"/>: the route to <paramref name="home"/>, or, for an army without a home
    /// (<paramref name="home"/> <see langword="null"/>), no walk at all: it stays on <paramref name="from"/>. <see langword="null"/>
    /// when there is a home but no route to it.
    /// </summary>
    private static IReadOnlyList<HexCoord>? RouteHome(
        HexCoord from, HexCoord? home, Func<HexCoord, Terrain> terrainAt, bool isLandUnit, Func<HexCoord, bool>? isRiver,
        Func<HexCoord, bool>? isWideRiver, WallRules? walls) =>
        home is { } target
            ? HexPathfinder.FindPath(from, target, terrainAt, isLandUnit, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost)
            : [from];

    /// <summary>
    /// This army with its way home rebuilt to <paramref name="newHome"/> (its new <see cref="HomeSpot"/>) from where it stands
    /// at <paramref name="now"/>: <see langword="null"/> when it is not out in the field (at home, or a guest) or no route
    /// exists. An army still on its outbound leg keeps its outbound route and gets the new return leg appended from its
    /// destination; one already returning is re-routed from where it is.
    /// </summary>
    public Army? RehomedTo(
        HexCoord newHome, DateTimeOffset now, Func<HexCoord, Terrain> terrainAt, double speedFactor = 1.0,
        Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null, WallRules? walls = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        if (Location is not ArmyLocation.InTransit { Movement: var movement })
        {
            return null;
        }

        var isLandUnit = !IsFleet;
        var speed = TotalSpeed;

        if (movement.IsReturning)
        {
            // Re-routed from the next hex centre (Movement.OrderStartAt), with the stretch to it in front.
            var start = movement.OrderStartAt(now);
            var march = PlanSpotMarch(Id, SettlementId, newHome, Stacks, start.Hex, now, terrainAt, speedFactor, isRiver, isWideRiver, walls);
            return march is null
                ? null
                : this with
                {
                    Location = new ArmyLocation.InTransit(start.WithLeadOn(((ArmyLocation.InTransit)march.Army.Location).Movement)),
                    Provisions = start.ProvisionsBaseline(ProvisionsAt(now), TotalUpkeepPerHour, now),
                    HomeSpot = newHome,
                };
        }

        // Outbound: the route out stays as it is; only the way back changes, from the destination to the new home.
        var destination = movement.Path[^1];
        var back = HexPathfinder.FindPath(destination, newHome, terrainAt, isLandUnit, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        if (back is not { Count: > 0 })
        {
            return null;
        }

        var returnCumulative = HexPathfinder.CumulativeHours(back, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var returnEdge = HexPathfinder.EdgeHours(back, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        // The route out keeps the instant it was planned at (the earlier of the two).
        var rebuilt = Movement.Movement.Create(
            movement.DepartedAt, movement.Path, movement.CumulativeHours, movement.EdgeHours, back, returnCumulative, returnEdge,
            Provisions, TotalUpkeepPerHour) with { RoutePlannedAt = movement.RoutePlannedAt };
        return this with { Location = new ArmyLocation.InTransit(rebuilt), HomeSpot = newHome };
    }

    /// <summary>
    /// The hex a <see cref="ArmyMission.Hunt"/> route ends on: the camp's own hex when the hunters can stand on it
    /// (always for a fleet at a water camp: the whale road's own sea hex), otherwise its traversable neighbour nearest to
    /// <paramref name="from"/> (ties by neighbour order). Falls back to the camp's hex when no neighbour is traversable
    /// either, so the dispatch is refused as an unwalkable destination.
    /// </summary>
    /// <param name="isFleet">The hunters are ships (they traverse sea, not land).</param>
    public static HexCoord HuntRouteDestination(
        HexCoord camp, HexCoord from, Func<HexCoord, Terrain> terrainAt, bool isFleet = false)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        var isLandUnit = !isFleet;
        if (terrainAt(camp).IsTraversable(isLandUnit))
        {
            return camp;
        }

        return camp.Neighbours()
            .Where(n => terrainAt(n).IsTraversable(isLandUnit))
            .OrderBy(n => n.DistanceTo(from))
            .Cast<HexCoord?>()
            .FirstOrDefault() ?? camp;
    }

    /// <summary>Merges two stack lists into one, aggregated by type, in the order each type first appears.</summary>
    public static IReadOnlyList<UnitStack> MergeStacksByType(
        IReadOnlyList<UnitStack> a, IReadOnlyList<UnitStack> b) =>
        a.Concat(b)
            .GroupBy(s => s.Type)
            .Select(g => new UnitStack(g.Key, g.Sum(s => s.Count)))
            .ToList();

    /// <summary>Subtracts <paramref name="losses"/> from <paramref name="stacks"/>, per type, dropping a type that reaches zero.</summary>
    internal static IReadOnlyList<UnitStack> SubtractStacks(
        IReadOnlyList<UnitStack> stacks, IReadOnlyList<UnitStack> losses)
    {
        var lossByType = losses.ToDictionary(s => s.Type, s => s.Count);
        return stacks
            .Select(s => s with { Count = s.Count - lossByType.GetValueOrDefault(s.Type) })
            .Where(s => s.Count > 0)
            .ToList();
    }

    /// <summary>
    /// Splits <paramref name="pooled"/> (a per-type total already computed
    /// against the home+guest combined pool) into the home share or the guest
    /// share, per <see cref="ProportionalAllocator"/> — see
    /// <see cref="SettleArrival"/>'s remarks.
    /// </summary>
    internal static IReadOnlyList<UnitStack> SplitPooledByOwner(
        IReadOnlyList<UnitStack> pooled,
        IReadOnlyList<UnitStack> homeStacks,
        IReadOnlyList<UnitStack> guestStacks,
        bool wantHome)
    {
        var result = new List<UnitStack>();
        foreach (var entry in pooled)
        {
            var homeCount = homeStacks.FirstOrDefault(s => s.Type == entry.Type).Count;
            var guestCount = guestStacks.FirstOrDefault(s => s.Type == entry.Type).Count;
            var split = ProportionalAllocator.Allocate(entry.Count, [homeCount, guestCount]);
            var share = wantHome ? split[0] : split[1];
            if (share > 0)
            {
                result.Add(new UnitStack(entry.Type, share));
            }
        }

        return result;
    }

    /// <summary>
    /// Settles an <see cref="ArmyMission.Support"/> army's arrival at its
    /// host: once <paramref name="now"/> reaches the outbound leg's arrival,
    /// the army stops travelling and starts standing as a guest at
    /// <see cref="TargetSettlementId"/> — see <see cref="ArmyLocation.Supporting"/>.
    /// Unlike <see cref="ArmyMission.Attack"/> there is no battle, and unlike
    /// <see cref="ArmyMission.Move"/> there is no auto-return leg to start: a
    /// support army simply stays put until its owner calls
    /// <see cref="Recall"/>. A no-op (<see cref="ArmySupportArrivalResult.Arrived"/>
    /// <see langword="false"/>, the army unchanged) before arrival, on the
    /// return leg, or for any other mission — so a caller can call this
    /// unconditionally before falling back to plain <see cref="SettleTo"/>,
    /// mirroring <see cref="SettleArrival"/>'s own contract.
    /// </summary>
    public static ArmySupportArrivalResult SettleSupportArrival(Army army, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(army);

        if (army.Mission != ArmyMission.Support
            || army.Location is not ArmyLocation.InTransit { Movement.IsReturning: false } inTransit
            || now < inTransit.Movement.ArrivesAt)
        {
            return new ArmySupportArrivalResult(army, Arrived: false);
        }

        var movement = inTransit.Movement;

        // Rebase provisions to what was actually burned reaching the host —
        // same trick SettleTo's turn-around branch and SettleArrival's
        // battle-instant branch use.
        var elapsedHours = (movement.ArrivesAt - movement.DepartedAt).TotalHours;
        var provisionsAtArrival = Math.Max(0, army.Provisions - (army.TotalUpkeepPerHour * elapsedHours));

        var arrived = army with
        {
            Location = new ArmyLocation.Supporting(army.TargetSettlementId!.Value, army.TargetBuildingCoord!.Value, movement.ArrivesAt),
            Provisions = provisionsAtArrival,
        };

        return new ArmySupportArrivalResult(arrived, Arrived: true);
    }

    /// <summary>
    /// Decides, at the instant an <see cref="ArmyMission.Found"/> convoy
    /// reaches its target hex, whether founding actually happens (issue #55
    /// §5/§6). A pure decision only — creating the new settlement, an entity
    /// touching the settlement/user aggregates and requiring a fresh id, is
    /// the infrastructure layer's job (<c>ArmyService.ResolveFoundingAsync</c>),
    /// mirroring how <see cref="SettleArrival"/> itself never writes a
    /// <c>BattleReportEntity</c>.
    /// </summary>
    /// <param name="targetStillFoundable">
    /// Whether the target hex is still a free hex outside every other realm's claim as of
    /// <paramref name="now"/> (see <see cref="Founding.IsHexFoundable"/>) —
    /// re-checked at arrival, not trusted from dispatch time, since someone
    /// else may have claimed nearby territory in the meantime (issue #55 §6).
    /// When <see langword="false"/>, this is a no-op: the caller falls back to
    /// plain <see cref="SettleTo"/>, which treats an arrived-but-not-yet-
    /// turned-around <see cref="ArmyMission.Found"/> army exactly like a
    /// <see cref="ArmyMission.Move"/> one — it simply stands at the hex,
    /// auto-returns once provisions demand it, and can be recalled
    /// (<see cref="Recall"/>) or redirected (<see cref="RetargetFounding"/>)
    /// in the meantime. That is this issue's answer to "target hex claimed
    /// mid-transit": the mission is never silently lost, just never founds
    /// until either the hex frees up again or the player moves it.
    /// </param>
    public static FoundingArrivalResult PlanFoundingArrival(Army army, DateTimeOffset now, bool targetStillFoundable)
    {
        ArgumentNullException.ThrowIfNull(army);

        if (army.Mission != ArmyMission.Found
            || army.Location is not ArmyLocation.InTransit { Movement.IsReturning: false } inTransit
            || now < inTransit.Movement.ArrivesAt)
        {
            return new FoundingArrivalResult(Arrived: false, ShouldFound: false, army, [], default);
        }

        if (!targetStillFoundable)
        {
            return new FoundingArrivalResult(Arrived: true, ShouldFound: false, army, [], default);
        }

        var targetHex = inTransit.Movement.Path[^1];

        // Exactly RequiredSettlers are used up. A dispatch from home carries exactly that many; a field order may carry more,
        // and the extra settlers join whatever else travelled along (ships that carried them, any escort) as the new
        // settlement's starting garrison — "undefended except for any escort units that travelled with the
        // convoy" (issue #55 §5). Ships are not a sensible land garrison, but
        // this deliberately does not special-case them out: a player who
        // sailed settlers over with no other escort ends up with the ships
        // themselves as the only "defenders", exactly as reasonable a v1
        // reading of "leaves it undefended except escorts" as any other.
        var settlers = army.Stacks.Where(s => s.Type == UnitType.Settler).Sum(s => s.Count);
        if (settlers < Founding.RequiredSettlers)
        {
            // Casualties on the way left too few settlers to found anything: the convoy stands like a Move army.
            return new FoundingArrivalResult(Arrived: true, ShouldFound: false, army, [], default);
        }

        List<UnitStack> garrisonForNewSettlement = [.. army.Stacks.Where(s => s.Type != UnitType.Settler)];
        if (settlers > Founding.RequiredSettlers)
        {
            garrisonForNewSettlement.Add(new UnitStack(UnitType.Settler, settlers - Founding.RequiredSettlers));
        }

        return new FoundingArrivalResult(
            Arrived: true, ShouldFound: true, Army: null, GarrisonForNewSettlement: garrisonForNewSettlement, FoundedAt: targetHex);
    }

    /// <summary>
    /// Decides whether an <see cref="ArmyMission.SetUpCamp"/> army has stood on its site long enough
    /// (<see cref="Movement.ArrivesAt"/> plus <see cref="BeachCamp.ScaledBuildDuration"/>) for the camp to be up, and if so
    /// whether the site is still free. A pure decision; creating the settlement is <c>ArmyService.ResolveCampAsync</c>'s job.
    /// A recalled army (<see cref="Movement.IsReturning"/>) is never due: recalling during the build cancels the camp.
    /// When the site is no longer free the caller settles the army the ordinary way: it stands, auto-returns and can be
    /// recalled, and its <see cref="Loot"/> (the camp materials) comes home with it. The same happens when the army no longer
    /// holds <see cref="BeachCamp.RequiredBuilders"/> builders or one full <see cref="BeachCamp.Cost"/> in its loot (lost or plundered
    /// in a fight on the way). Otherwise two builders and one camp cost are used up; extra builders garrison the camp with the
    /// rest, and the rest of the loot goes into the camp's piles.
    /// </summary>
    /// <param name="siteStillFree">The site rule (<see cref="BeachCamp.CheckSite"/>) re-checked as of the completion instant.</param>
    public static CampBuildResult PlanCampBuild(Army army, DateTimeOffset now, double speedFactor, bool siteStillFree)
    {
        ArgumentNullException.ThrowIfNull(army);

        if (army.Mission != ArmyMission.SetUpCamp
            || army.Location is not ArmyLocation.InTransit { Movement.IsReturning: false } inTransit)
        {
            return new CampBuildResult(false, false, default, default, [], 0);
        }

        var completesAt = inTransit.Movement.ArrivesAt + BeachCamp.ScaledBuildDuration(speedFactor);
        var site = inTransit.Movement.Path[^1];
        if (now < completesAt)
        {
            return new CampBuildResult(false, false, site, completesAt, [], 0);
        }

        var builders = BeachCamp.BuildersIn(army.Stacks);
        if (!siteStillFree || builders < BeachCamp.RequiredBuilders || !army.Loot.Covers(BeachCamp.Cost))
        {
            return new CampBuildResult(true, false, site, completesAt, [], 0);
        }

        // Two camp builders are used up; whatever else travelled along (extra builders, troops, the ships that carried them)
        // garrisons the camp.
        List<UnitStack> garrison = [.. army.Stacks.Where(s => s.Type != UnitType.CampBuilder)];
        if (builders > BeachCamp.RequiredBuilders)
        {
            garrison.Add(new UnitStack(UnitType.CampBuilder, builders - BeachCamp.RequiredBuilders));
        }

        return new CampBuildResult(
            true, true, site, completesAt, garrison, army.ProvisionsAt(completesAt), army.Loot - BeachCamp.Cost);
    }

    /// <summary>
    /// Redirects an <see cref="ArmyMission.Found"/> convoy to a different
    /// target hex — issue #55 §6's "retargetable" edge case, for when the
    /// original target was claimed by someone else mid-transit (see
    /// <see cref="PlanFoundingArrival"/>) and the player would rather try
    /// somewhere else than recall all the way home. Works whether the convoy
    /// is still travelling or already standing/parked at the old target — in
    /// both cases a fresh route is planned from wherever it currently is.
    /// </summary>
    /// <remarks>
    /// Mirrors <see cref="Recall"/>'s shape closely — same current-position
    /// derivation, same <see cref="HexPathfinder"/> call — but the new
    /// <see cref="Movement"/> is an outbound Found leg to
    /// <paramref name="newTarget"/>, not a trip home: it gets its own
    /// precomputed <see cref="Movement.ReturnPath"/> back to
    /// <paramref name="home"/> so the round-trip food check
    /// (<see cref="Army.PlanDispatch"/>'s own logic, reapplied here against
    /// whatever provisions remain) and a later plain <see cref="Recall"/>
    /// both still work exactly as they would for a freshly dispatched Found
    /// convoy — this is issue #55 §6's food-gating requirement applied to
    /// retargeting the same way it already applies to recall.
    /// </remarks>
    /// <param name="speedFactor">
    /// The world's speed multiplier — see <see cref="PlanDispatch"/>'s own
    /// parameter of the same name. Defaults to <c>1.0</c> for callers with no
    /// world in hand.
    /// </param>
    /// <param name="isRiver">
    /// Optional river-tile lookup (issue #159 part A), threaded into both
    /// <see cref="HexPathfinder"/> calls this makes — a retargeted founding
    /// convoy prices river crossings exactly like every other movement.
    /// <see langword="null"/> (the default) charges no river penalty.
    /// </param>
    /// <param name="isWideRiver">
    /// Which river hexes are wide and so impassable to a land army, threaded alongside
    /// <paramref name="isRiver"/> into every <see cref="HexPathfinder"/> call this makes.
    /// <see langword="null"/> (the default) treats every river hex as a crossable stream.
    /// </param>
    /// <param name="isHexFoundable">
    /// The founding hex lookup (free hex, other realms' claims, river, giant — <see cref="Founding.IsHexFoundable"/>) the new target must pass, like a
    /// dispatch's target. <see langword="null"/> (the default) checks none of it; the ground is always checked.
    /// </param>
    public static RetargetFoundingResult RetargetFounding(
        Army army, HexCoord newTarget, DateTimeOffset now, HexCoord? home, Func<HexCoord, Terrain> terrainAt,
        double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null,
        WallRules? walls = null,
        Func<HexCoord, bool>? isHexFoundable = null)
    {
        ArgumentNullException.ThrowIfNull(army);
        ArgumentNullException.ThrowIfNull(terrainAt);

        if (army.Mission != ArmyMission.Found)
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.NotAFoundingMission);
        }

        // A convoy without a home stopped where it was when it lost it: its founding is over (it still takes field orders).
        if (!army.HasHome)
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.NothingToRetarget);
        }

        // The new route starts at the next hex centre of the convoy (Movement.OrderStartAt).
        OrderStart start;
        switch (army.Location)
        {
            case ArmyLocation.InTransit { Movement.IsReturning: false } inTransit:
                start = inTransit.Movement.OrderStartAt(now);
                break;

            default:
                return RetargetFoundingResult.Rejected(RetargetFoundingRejection.NothingToRetarget);
        }

        var fromHex = start.Hex;

        var isFleet = army.IsFleet;
        var isLandUnit = !isFleet;

        // The new target is a founding site like the first one: the same ground, placement, river and giant rules.
        if (!Founding.GroundAllows(terrainAt(newTarget), isFleet))
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.TargetGroundNotFoundable);
        }

        if (isHexFoundable is not null && !isHexFoundable(newTarget))
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.TargetHexNotFoundable);
        }

        // Mirrors PlanDispatch's own SkipsDestinationTerrainCheck: an overland
        // convoy's new target must itself be land; a sea convoy is exempt —
        // the beaching exemption baked into HexPathfinder/FindPath below
        // already requires the hex to be reachable by water, which is exactly
        // what a shoreline hex is.
        if (isLandUnit && !terrainAt(newTarget).IsLand())
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.TargetNotReachable);
        }

        // Both searches are one order: they share one expansion budget.
        var router = new Router(terrainAt, speedFactor, isRiver, isWideRiver, walls);
        var path = router.Find(fromHex, newTarget, isLandUnit).Path;
        if (path is null || path.Count == 0)
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.TargetNotReachable);
        }

        var returnPath = home is { } homeHex ? router.Find(newTarget, homeHex, isLandUnit).Path : [newTarget];
        if (returnPath is null || returnPath.Count == 0)
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.TargetNotReachable);
        }

        var speed = army.TotalSpeed;
        var upkeepPerHour = army.TotalUpkeepPerHour;
        var cumulativeHours = HexPathfinder.CumulativeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var edgeHours = HexPathfinder.EdgeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var returnCumulativeHours = HexPathfinder.CumulativeHours(returnPath, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var returnEdgeHours = HexPathfinder.EdgeHours(returnPath, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);

        // The leg departs at the stretch's start (OrderStart): its food is counted from there, the stretch included.
        var provisionsNow = army.ProvisionsAt(now);
        var provisionsAtDeparture = start.ProvisionsBaseline(provisionsNow, upkeepPerHour, now);
        var (fullPath, fullCumulative, fullEdge) = start.Prepend(path, cumulativeHours, edgeHours);
        var totalFoodNeeded = (fullCumulative[^1] + returnCumulativeHours[^1]) * upkeepPerHour;
        if (provisionsAtDeparture < totalFoodNeeded)
        {
            return RetargetFoundingResult.Rejected(RetargetFoundingRejection.InsufficientProvisionsForRoundTrip);
        }

        var movement = Movement.Movement.Create(
            start.DepartedAt, fullPath, fullCumulative, fullEdge, returnPath, returnCumulativeHours, returnEdgeHours, provisionsAtDeparture, upkeepPerHour)
            with { RoutePlannedAt = now };

        var retargeted = army with { Location = new ArmyLocation.InTransit(movement), Provisions = provisionsAtDeparture };
        return RetargetFoundingResult.Accept(retargeted);
    }

    /// <summary>
    /// Settles this army to <paramref name="now"/>: past <see cref="Movement.TurnAroundAt"/>
    /// it is put onto its precomputed return leg, and past the return leg's
    /// arrival it comes home. Mirrors <see cref="Settlement.SettleTo"/>'s
    /// "nothing due, nothing changed" contract — a caller sees
    /// <see cref="ArmySettleResult.Changed"/> false when there is nothing to
    /// persist.
    /// </summary>
    public ArmySettleResult SettleTo(DateTimeOffset now)
    {
        if (Location is not ArmyLocation.InTransit inTransit)
        {
            return new ArmySettleResult(this, Changed: false, ArrivedHome: false);
        }

        var movement = inTransit.Movement;

        if (movement.IsStranded)
        {
            // Never turns around: it waits for the food to run out, then the whole army is gone.
            return StarvesAt is { } starvesAt && now >= starvesAt
                ? new ArmySettleResult(
                    this with { Provisions = 0 }, Changed: true, ArrivedHome: false, [new WalkedLeg(movement, starvesAt)], Starved: true)
                : new ArmySettleResult(this, Changed: false, ArrivedHome: false);
        }

        if (!HasHome)
        {
            return SettleWithoutHome(movement, now);
        }

        if (!movement.IsReturning)
        {
            // A group of a gathering stands on its meeting hex until the army leaves, whatever its own food would allow.
            if (now < movement.TurnAroundAt || (GatheringId is not null && GatherDepartAt is { } departAt && now <= departAt))
            {
                return new ArmySettleResult(this, Changed: false, ArrivedHome: false);
            }

            // Rebase provisions to what is left at the moment of the turn —
            // the outbound leg (travel plus any standing time) has burned
            // upkeep since departure.
            var elapsedOutboundHours = (movement.TurnAroundAt - movement.DepartedAt).TotalHours;
            var provisionsAtTurnAround = Math.Max(0, Provisions - (TotalUpkeepPerHour * elapsedOutboundHours));

            var returning = new Movement.Movement
            {
                DepartedAt = movement.TurnAroundAt,
                Path = movement.ReturnPath,
                CumulativeHours = movement.ReturnCumulativeHours,
                EdgeHours = movement.ReturnEdgeHours,
                ReturnPath = movement.ReturnPath,
                ReturnCumulativeHours = movement.ReturnCumulativeHours,
                ReturnEdgeHours = movement.ReturnEdgeHours,
                TurnAroundAt = movement.TurnAroundAt,
                IsReturning = true,
                RoutePlannedAt = movement.RoutePlannedAt,
            };

            var turned = (this with
            {
                Location = new ArmyLocation.InTransit(returning),
                Provisions = provisionsAtTurnAround,
            }).LeaveGathering();

            var outbound = new WalkedLeg(movement, movement.TurnAroundAt);
            return now >= returning.ArrivesAt
                ? new ArmySettleResult(
                    // What is left on arrival is what folds into the stock at home (docs/design/troop-movement-range.md §1a).
                    turned with { Location = new ArmyLocation.AtHome(), Provisions = turned.ProvisionsAt(returning.ArrivesAt) },
                    Changed: true, ArrivedHome: true, [outbound, WalkedLeg.Full(returning)])
                : new ArmySettleResult(turned, Changed: true, ArrivedHome: false, [outbound]);
        }

        if (now >= movement.ArrivesAt)
        {
            return new ArmySettleResult(
                this with { Location = new ArmyLocation.AtHome(), Provisions = ProvisionsAt(movement.ArrivesAt) },
                Changed: true, ArrivedHome: true, [WalkedLeg.Full(movement)]);
        }

        return new ArmySettleResult(this, Changed: false, ArrivedHome: false);
    }

    /// <summary>
    /// <see cref="SettleTo"/> for an army without a home (<c>docs/design/troop-movement-range.md</c> §2a): it never turns around. It
    /// walks its leg to the end and stays there (stranded), and starves when its food runs out, on the way or standing. A leg that
    /// would take it home (a battle's or a flight's way back, built to the hex it stands on) leaves it standing where that leg starts.
    /// </summary>
    private ArmySettleResult SettleWithoutHome(Movement.Movement movement, DateTimeOffset now)
    {
        if (!movement.IsReturning && StarvesAt is { } starvesAt && starvesAt < movement.ArrivesAt)
        {
            return now >= starvesAt
                ? new ArmySettleResult(this with { Provisions = 0 }, Changed: true, ArrivedHome: false, [new WalkedLeg(movement, starvesAt)], Starved: true)
                : new ArmySettleResult(this, Changed: false, ArrivedHome: false);
        }

        // A group of a gathering stands on its meeting hex until the army leaves.
        if (!movement.IsReturning
            && (now < movement.ArrivesAt || (GatheringId is not null && GatherDepartAt is { } departAt && now <= departAt)))
        {
            return new ArmySettleResult(this, Changed: false, ArrivedHome: false);
        }

        var stopsAt = movement.IsReturning ? movement.DepartedAt : movement.ArrivesAt;
        var stopsOn = movement.IsReturning ? movement.Path[0] : movement.Path[^1];
        var standing = LeaveGathering().Strand(stopsAt, stopsOn);
        var then = standing.SettleTo(now);
        IReadOnlyList<WalkedLeg> walked = movement.IsReturning ? [.. then.Walked] : [WalkedLeg.Full(movement), .. then.Walked];
        return new ArmySettleResult(then.Army, Changed: true, ArrivedHome: false, walked, then.Starved);
    }

    /// <summary>
    /// Replaces the current movement with a fresh route from wherever this
    /// army has reached back to <paramref name="home"/>, departing
    /// <paramref name="now"/>. Rejected (returns <see langword="null"/>,
    /// leaving the caller's copy unchanged) when the army is already
    /// returning or already home — there is nothing left to redirect.
    /// </summary>
    /// <param name="currentHex">
    /// Required (and only meaningful) when <see cref="Location"/> is
    /// <see cref="ArmyLocation.Supporting"/> — a guest army has no active
    /// <see cref="Movement"/> to derive its position from, so the caller
    /// (<c>ArmyService</c>, which knows the host settlement's hex) supplies
    /// it directly. Ignored for <see cref="ArmyLocation.InTransit"/>, whose
    /// position comes from its own movement as before. A supporting army
    /// recalled this way departs straight for <paramref name="home"/> — this
    /// already <em>is</em> the trip home, not an outbound leg needing its own
    /// return (<see cref="Movement.IsReturning"/> is set immediately, same as
    /// a mid-journey <see cref="ArmyMission.Move"/> recall).
    /// </param>
    /// <param name="isRiver">
    /// Optional river-tile lookup (issue #159 part A), threaded straight into
    /// the recall route's <see cref="HexPathfinder"/> call. <see langword="null"/>
    /// (the default) prices no hex as a river.
    /// </param>
    /// <param name="isWideRiver">
    /// Which river hexes are wide and so impassable to a land army, threaded alongside
    /// <paramref name="isRiver"/> into every <see cref="HexPathfinder"/> call this makes.
    /// <see langword="null"/> (the default) treats every river hex as a crossable stream.
    /// </param>
    public Army? Recall(
        DateTimeOffset now, HexCoord? home, Func<HexCoord, Terrain> terrainAt, HexCoord? currentHex = null,
        double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null,
        WallRules? walls = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        // An army without a home has nowhere to be recalled to (docs/design/troop-movement-range.md §2a).
        if (!HasHome || home is not { } homeHex)
        {
            return null;
        }

        // The order takes effect at the next hex centre of a marching army (Movement.OrderStartAt); a guest starts at its host's spot now.
        OrderStart start;
        switch (Location)
        {
            case ArmyLocation.InTransit { Movement.IsReturning: false } inTransit:
                start = inTransit.Movement.OrderStartAt(now);
                break;

            case ArmyLocation.Supporting when currentHex is { } supportingHex:
                start = new OrderStart(supportingHex, now, now, [], [], []);
                break;

            default:
                return null;
        }

        return RecallFrom(start, now, homeHex, terrainAt, speedFactor, isRiver, isWideRiver, walls);
    }

    /// <summary>
    /// <see cref="Recall"/>'s way home from <paramref name="start"/>: a route from <see cref="OrderStart.Hex"/> to <paramref name="homeHex"/>
    /// behind the stretch <paramref name="start"/> still walks. A system re-route that must start from the exact hex the army has reached
    /// (<see cref="RerouteAroundWall"/>) passes a start without a stretch.
    /// </summary>
    private Army? RecallFrom(
        OrderStart start, DateTimeOffset now, HexCoord homeHex, Func<HexCoord, Terrain> terrainAt, double speedFactor,
        Func<HexCoord, bool>? isRiver, Func<HexCoord, bool>? isWideRiver, WallRules? walls)
    {
        var fromHex = start.Hex;

        // Any ship makes the whole army a fleet (a sea Found convoy carries settlers on its ships), the same
        // read IsFleet uses, so the route table always matches the fleet it belongs to.
        var isLandUnit = !IsFleet;

        var path = HexPathfinder.FindPath(fromHex, homeHex, terrainAt, isLandUnit, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        if (path is null || path.Count == 0)
        {
            return null;
        }

        var speed = TotalSpeed;
        var cumulativeHours = HexPathfinder.CumulativeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var edgeHours = HexPathfinder.EdgeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);

        // ProvisionsAt returns the raw Provisions field for anything other
        // than InTransit — including Supporting, which is exactly right here:
        // a guest army does not burn its own provisions while hosted (the
        // host feeds it), so nothing needs rebasing the way a mid-journey
        // Move/Attack recall rebases against elapsed outbound upkeep.
        var provisionsNow = ProvisionsAt(now);

        // The way home starts with the stretch to the next centre (OrderStart), so the marker does not jump when the order is given.
        var (fullPath, fullCumulative, fullEdge) = start.Prepend(path, cumulativeHours, edgeHours);
        var recallMovement = new Movement.Movement
        {
            DepartedAt = start.DepartedAt,
            Path = fullPath,
            CumulativeHours = fullCumulative,
            EdgeHours = fullEdge,
            ReturnPath = fullPath,
            ReturnCumulativeHours = fullCumulative,
            ReturnEdgeHours = fullEdge,
            TurnAroundAt = start.DepartedAt,
            IsReturning = true,
            RoutePlannedAt = now,
        };

        return (this with
        {
            Location = new ArmyLocation.InTransit(recallMovement),
            Provisions = start.ProvisionsBaseline(provisionsNow, TotalUpkeepPerHour, now),
        }).LeaveGathering();
    }

    /// <summary>
    /// Stops this army on the move (<c>docs/design/troop-movement-range.md</c> §3a): on its way out, on its way home, or fleeing after a lost
    /// field battle. It walks on to the next hex centre (<see cref="Movement.Movement.OrderStartAt"/>) and stands there like an army that has
    /// reached its destination: an outbound leg that ends on that hex, with the way home planned from it and its turn-around recomputed from
    /// the food it carries then (<see cref="Movement.Movement.Create"/>, as a dispatch does). <see langword="null"/> when there is nothing to
    /// halt: the army is not on a movement, is stranded, or already stands (arrived on its destination).
    /// </summary>
    /// <remarks>
    /// The mission becomes <see cref="ArmyMission.Move"/> and every target is dropped (an attack, raid, hunt, support or founding march
    /// loses it); the new movement has no <see cref="Movement.Movement.FieldBattleImmuneUntil"/>, so halting a fleeing army ends its
    /// protection. No food check refuses it: the halt hex lies on a route that was checked. An army without a home, or with no route home
    /// from the halt hex, is stranded there (<see cref="Strand"/>) and starves when its food runs out. An army of a gathering that still
    /// stands on its own garrison spot is recalled instead: it is home again at once (<see cref="Recall"/>).
    /// </remarks>
    /// <param name="home">The hex the army returns to (<see cref="Home"/>); <see langword="null"/> for an army without a home.</param>
    public Army? Halt(
        DateTimeOffset now, HexCoord? home, Func<HexCoord, Terrain> terrainAt, double speedFactor = 1.0,
        Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null, WallRules? walls = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        if (Location is not ArmyLocation.InTransit { Movement: var movement } || movement.IsStranded)
        {
            return null;
        }

        // A group that has not left its own spot yet stays home: leaving the gathering is recalling it from where it stands.
        if (GatheringId is not null && !movement.IsReturning && movement.Path.Count == 1 && movement.Path[0] == HomeSpot)
        {
            return Recall(now, home, terrainAt, null, speedFactor, isRiver, isWideRiver, walls);
        }

        // Standing on its destination (before it turns home on its own), or arrived home: nothing is moving.
        if (now >= movement.ArrivesAt)
        {
            return null;
        }

        var start = movement.OrderStartAt(now);
        var haltHex = start.Hex;
        var upkeepPerHour = TotalUpkeepPerHour;
        var provisionsNow = ProvisionsAt(now);
        var stopped = (this with
        {
            Mission = ArmyMission.Move,
            TargetSettlementId = null,
            TargetBuildingCoord = null,
            TargetCampCoord = null,
        }).LeaveGathering();

        var isLandUnit = !IsFleet;
        var back = HasHome ? RouteHome(haltHex, home, terrainAt, isLandUnit, isRiver, isWideRiver, walls) : null;
        if (back is not { Count: > 0 })
        {
            // No home, or no way home from here: it stays on the halt hex and starves when its food runs out. Stranded at the instant it
            // gets there, with the stretch to it in front, so the marker does not jump.
            var stranded = (ArmyLocation.InTransit)stopped.Strand(start.At, haltHex).Location;
            var (walk, walkHours, walkEdges) = start.Prepend(stranded.Movement.Path, stranded.Movement.CumulativeHours, stranded.Movement.EdgeHours);
            return stopped with
            {
                Location = new ArmyLocation.InTransit(stranded.Movement with
                {
                    DepartedAt = start.DepartedAt,
                    Path = walk,
                    CumulativeHours = walkHours,
                    EdgeHours = walkEdges,
                    FieldBattleImmuneUntil = null,
                }),
                Provisions = start.ProvisionsBaseline(provisionsNow, upkeepPerHour, now),
            };
        }

        var speed = TotalSpeed;
        var (path, cumulativeHours, edgeHours) = start.Prepend([haltHex], [0], [0]);
        var backHours = HexPathfinder.CumulativeHours(back, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var backEdges = HexPathfinder.EdgeHours(back, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var baseline = start.ProvisionsBaseline(provisionsNow, upkeepPerHour, now);
        var standing = Movement.Movement.Create(
            start.DepartedAt, path, cumulativeHours, edgeHours, back, backHours, backEdges, baseline, upkeepPerHour)
            with { RoutePlannedAt = now };

        return stopped with { Location = new ArmyLocation.InTransit(standing), Provisions = baseline };
    }

    /// <summary>
    /// Puts this army onto an immediate, non-cancellable, direct-path-home
    /// march (issue #206 §5) — the mechanical consequence of losing (or
    /// tying) a <see cref="FieldBattleResolver"/> interception. Deliberately
    /// not built through <see cref="Recall"/>: the resulting <see cref="Movement"/>
    /// carries <see cref="Movement.FieldBattleImmuneUntil"/> (the battle instant plus
    /// <see cref="Movement.FleeProtection"/>), so for those hours it can be neither intercepted again nor ambushed by a camp,
    /// unlike a voluntary Recall. Any order built afterwards (<see cref="Recall"/>, <see cref="PlanFieldOrder"/>,
    /// <see cref="RetargetFounding"/>) is a fresh movement and so ends that protection.
    /// </summary>
    /// <param name="battleInstant">
    /// When the fight happened — the new leg's <see cref="Movement.DepartedAt"/>,
    /// exactly like <see cref="Army.SettleArrival"/>'s own post-battle return.
    /// </param>
    /// <param name="fromHex">Where the fight happened — always a hex this army's original route actually passed through.</param>
    /// <param name="provisionsAtBattle">
    /// What the army carried at <paramref name="battleInstant"/>, when the caller has already swapped in the survivors (whose smaller upkeep would
    /// understate the burn so far). Defaults to <see cref="ProvisionsAt"/> of this army.
    /// </param>
    /// <returns>
    /// The army on its way home. When no route home exists (a wall now closes the way) it is instead left standing where it
    /// fought (<see cref="Strand"/>) and starves when its food runs out.
    /// </returns>
    public Army ForceFieldRetreat(
        DateTimeOffset battleInstant, HexCoord fromHex, HexCoord? home, Func<HexCoord, Terrain> terrainAt,
        double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null,
        WallRules? walls = null,
        double? provisionsAtBattle = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        var isLandUnit = !IsFleet;
        var provisionsNow = provisionsAtBattle ?? ProvisionsAt(battleInstant);
        var immuneUntil = battleInstant + Movement.Movement.FleeProtection;

        if (home is not { } homeHex
            || HexPathfinder.FindPath(fromHex, homeHex, terrainAt, isLandUnit, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost) is not { Count: > 0 } path)
        {
            // No home, or no way home (a wall in the way): it stays where it fought, still protected from further fights, and starves
            // when the food runs out (docs/design/troop-movement-range.md §2a).
            return LeaveGathering().WithProvisionsAt(battleInstant, provisionsNow).Strand(battleInstant, fromHex, immuneUntil);
        }

        var speed = TotalSpeed;
        var cumulativeHours = HexPathfinder.CumulativeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var edgeHours = HexPathfinder.EdgeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);

        var retreatMovement = new Movement.Movement
        {
            DepartedAt = battleInstant,
            Path = path,
            CumulativeHours = cumulativeHours,
            EdgeHours = edgeHours,
            ReturnPath = path,
            ReturnCumulativeHours = cumulativeHours,
            ReturnEdgeHours = edgeHours,
            TurnAroundAt = battleInstant,
            IsReturning = true,
            FieldBattleImmuneUntil = immuneUntil,
            RoutePlannedAt = battleInstant,
        };

        // The retreat departs at the battle instant, so the stored baseline is what the army carried then.
        return (this with { Location = new ArmyLocation.InTransit(retreatMovement) }).LeaveGathering().WithProvisionsAt(battleInstant, provisionsNow);
    }

    /// <summary>
    /// What a marching army does when a wall built after it set out blocks its way (<paramref name="encounter"/>, on its active leg;
    /// <c>docs/design/troop-movement-range.md</c> §5): it looks for a new route from the hex it has reached at <c>encounter.At</c>, and only
    /// when there is none stops at the last hex before the wall. The army must be settled to <c>encounter.At</c> already.
    /// </summary>
    /// <remarks>
    /// <list type="bullet">
    /// <item>Outbound, with a way on to its destination and back home from there: a fresh outbound leg from where it is, its turn-around
    /// recomputed from the food it carries then. When that food no longer covers the longer round trip it turns home at once.</item>
    /// <item>Outbound, with no way on: it walks its old route to the last hex before the wall and drops its target (mission
    /// <see cref="ArmyMission.Move"/>). With a way home from there it stands and turns home when its food demands it, like after a move
    /// order; without one it is stranded there.</item>
    /// <item>On its way home, or stranded and still walking to the hex it stops on: a fresh way home from where it is (a fleeing army keeps
    /// its flee protection); with none it walks to the last hex before the wall and is stranded there.</item>
    /// </list>
    /// <paramref name="walls"/> are the route rules of the army's owner at <c>encounter.At</c>.
    /// </remarks>
    /// <returns>The army afterwards, and the hex it stopped on when it found no way past the wall (the "army stuck" report's hex).</returns>
    public WallRerouteResult RerouteAroundWall(
        WallEncounter encounter, HexCoord? home, Func<HexCoord, Terrain> terrainAt, double speedFactor = 1.0,
        Func<HexCoord, bool>? isRiver = null, Func<HexCoord, bool>? isWideRiver = null, WallRules? walls = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);
        if (Location is not ArmyLocation.InTransit { Movement: var movement }
            || encounter.OnReturnLeg != movement.IsReturning || encounter.BlockedIndex < 1 || encounter.BlockedIndex >= movement.Path.Count)
        {
            return new WallRerouteResult(this, null);
        }

        var at = encounter.At;
        var from = movement.PositionAt(at);
        if (ReplanFrom(movement, from, at, home, terrainAt, speedFactor, isRiver, isWideRiver, walls) is { } replanned)
        {
            return new WallRerouteResult(replanned, null);
        }

        var isLandUnit = !IsFleet;
        var speed = TotalSpeed;
        return StopBeforeWall(
            movement, encounter, at,
            a => RouteHome(a, home, terrainAt, isLandUnit, isRiver, isWideRiver, walls) is { Count: > 0 } path ? path : null,
            path => HexPathfinder.CumulativeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost),
            path => HexPathfinder.EdgeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost));
    }

    /// <summary>
    /// Plans this army's current order afresh from <paramref name="from"/> at <paramref name="at"/> (the army is settled to <paramref name="at"/>
    /// already): outbound, a fresh leg to its destination and home from there when its food covers both, else a turn home from <paramref name="from"/>;
    /// returning or stranded, a fresh way home. <see langword="null"/> when there is no way (no way on or home, or the destination is
    /// <paramref name="targetBlocked"/>, or the turn home has no route), which each caller handles its own way.
    /// </summary>
    private Army? ReplanFrom(
        Movement.Movement movement, HexCoord from, DateTimeOffset at, HexCoord? home, Func<HexCoord, Terrain> terrainAt, double speedFactor,
        Func<HexCoord, bool>? isRiver, Func<HexCoord, bool>? isWideRiver, WallRules? walls, Func<HexCoord, bool>? targetBlocked = null)
    {
        var isLandUnit = !IsFleet;
        var speed = TotalSpeed;
        var upkeep = TotalUpkeepPerHour;

        IReadOnlyList<HexCoord>? Route(HexCoord a, HexCoord b) =>
            HexPathfinder.FindPath(a, b, terrainAt, isLandUnit, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost)
                is { Count: > 0 } path ? path : null;
        IReadOnlyList<HexCoord>? WayHomeFrom(HexCoord a) => RouteHome(a, home, terrainAt, isLandUnit, isRiver, isWideRiver, walls) is { Count: > 0 } path ? path : null;
        IReadOnlyList<double> Hours(IReadOnlyList<HexCoord> path) =>
            HexPathfinder.CumulativeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        IReadOnlyList<double> Edges(IReadOnlyList<HexCoord> path) =>
            HexPathfinder.EdgeHours(path, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);

        var provisionsNow = ProvisionsAt(at);
        if (!movement.IsReturning && !movement.IsStranded)
        {
            var target = movement.Path[^1];
            if (targetBlocked?.Invoke(target) != true && Route(from, target) is { } onward && WayHomeFrom(target) is { } back)
            {
                var onwardHours = Hours(onward);
                var backHours = Hours(back);
                if (provisionsNow >= (onwardHours[^1] + backHours[^1]) * upkeep)
                {
                    var rerouted = Movement.Movement.Create(
                        at, onward, onwardHours, Edges(onward), back, backHours, Edges(back), provisionsNow, upkeep);
                    return this with { Location = new ArmyLocation.InTransit(rerouted), Provisions = provisionsNow };
                }

                // The detour costs more food than it carries: it turns home at once.
                if (HasHome && home is { } homeNow
                    && RecallFrom(new OrderStart(from, at, at, [], [], []), at, homeNow, terrainAt, speedFactor, isRiver, isWideRiver, walls) is { } recalled)
                {
                    return recalled;
                }
            }
        }
        else if (home is { } homeHex && Route(from, homeHex) is { } wayHome)
        {
            var hours = Hours(wayHome);
            var edges = Edges(wayHome);
            var returning = new Movement.Movement
            {
                DepartedAt = at,
                Path = wayHome,
                CumulativeHours = hours,
                EdgeHours = edges,
                ReturnPath = wayHome,
                ReturnCumulativeHours = hours,
                ReturnEdgeHours = edges,
                TurnAroundAt = at,
                IsReturning = true,
                FieldBattleImmuneUntil = movement.FieldBattleImmuneUntil,
                RoutePlannedAt = at,
            };
            return this with { Location = new ArmyLocation.InTransit(returning), Provisions = provisionsNow };
        }

        return null;
    }

    /// <summary>
    /// What a fleet under way does when the wasted islands rise in its way (<paramref name="at"/>: the reveal, or, for a fleet standing on its
    /// destination whose only problem is the way home, its turn-around, see <see cref="Movement.Movement.RisenLandEncounterAt"/>;
    /// <c>docs/design/endgame.md</c>, "Movement"). The army must be settled to <paramref name="at"/> already. A land army, or a fleet whose
    /// active leg ahead touches no <paramref name="isRisenLand"/> hex, is returned unchanged. Otherwise the fleet is first moved off the new land
    /// to the nearest sea hex, then re-plans from there like an army whose way a wall closes (<see cref="RerouteAroundWall"/>): a fresh
    /// route to its target and home when its food covers both, else home; with no way on it drops its target and stands where it is until
    /// its food sends it home; on its way home it takes a new way home; with no way home it is stranded where it is.
    /// </summary>
    /// <param name="isRisenLand">Whether a hex was sea before the reveal and is land (or a lake) now.</param>
    /// <returns>The army afterwards, and the hex it stopped on when it cannot go on as ordered (the "fleet stuck" report's hex).</returns>
    public WallRerouteResult LeaveRisenLand(
        DateTimeOffset at, HexCoord? home, Func<HexCoord, Terrain> terrainAt, Func<HexCoord, bool> isRisenLand, double speedFactor = 1.0)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);
        ArgumentNullException.ThrowIfNull(isRisenLand);
        if (!IsFleet || Location is not ArmyLocation.InTransit { Movement: var movement }
            || !movement.Path.Skip(movement.ReachedIndexAt(at)).Any(isRisenLand))
        {
            return new WallRerouteResult(this, null);
        }

        var wasOutbound = !movement.IsReturning && !movement.IsStranded;
        var withoutTarget = this with { Mission = ArmyMission.Move, TargetSettlementId = null, TargetBuildingCoord = null, TargetCampCoord = null };

        var pos = movement.PositionAt(at);
        HexCoord from;
        if (isRisenLand(pos))
        {
            if (NearestSea(pos, terrainAt) is not { } sea)
            {
                return new WallRerouteResult((wasOutbound ? withoutTarget : this).Strand(at, pos), pos);
            }

            from = sea;
        }
        else
        {
            from = pos;
        }

        if (ReplanFrom(movement, from, at, home, terrainAt, speedFactor, null, null, null, isRisenLand) is { } replanned)
        {
            // An outbound fleet that turned home because its food no longer covers the detour cannot go on as ordered.
            var turnedHome = wasOutbound && replanned.Location is ArmyLocation.InTransit { Movement.IsReturning: true };
            return new WallRerouteResult(replanned, turnedHome ? from : null);
        }

        // It cannot go on as ordered: it stops where it is (on `from`, not before the land).
        if (wasOutbound)
        {
            var speed = TotalSpeed;
            if (RouteHome(from, home, terrainAt, false, null, null, null) is { Count: > 0 } back)
            {
                var backHours = HexPathfinder.CumulativeHours(back, terrainAt, speed, false, speedFactor);
                var backEdges = HexPathfinder.EdgeHours(back, terrainAt, speed, false, speedFactor);
                var standing = Movement.Movement.Create(
                    at, [from], [0], [0], back, backHours, backEdges, ProvisionsAt(at), TotalUpkeepPerHour)
                    with { RoutePlannedAt = at };
                return new WallRerouteResult(withoutTarget with { Location = new ArmyLocation.InTransit(standing), Provisions = ProvisionsAt(at) }, from);
            }

            return new WallRerouteResult(withoutTarget.Strand(at, from), from);
        }

        return new WallRerouteResult(Strand(at, from), from);
    }

    /// <summary>
    /// The nearest hex of sea around <paramref name="centre"/>: the first ring (distance 1 to 256) that holds one, and in it the lowest
    /// <c>Q</c>, then the lowest <c>R</c>. <see langword="null"/> when there is none that close.
    /// </summary>
    private static HexCoord? NearestSea(HexCoord centre, Func<HexCoord, Terrain> terrainAt)
    {
        for (var radius = 1; radius <= 256; radius++)
        {
            var sea = Ring(centre, radius).Where(h => terrainAt(h) == Terrain.Sea).OrderBy(h => h.Q).ThenBy(h => h.R).Cast<HexCoord?>().FirstOrDefault();
            if (sea is not null)
            {
                return sea;
            }
        }

        return null;
    }

    /// <summary>
    /// <see cref="RerouteAroundWall"/>'s last resort: the army keeps walking <paramref name="movement"/> as planned, but only up to the last hex
    /// before the wall, where it stops. An outbound army drops its target and, with a way home from there, stands until its food sends it
    /// home; otherwise (and on the way home) it is stranded there, its stranded movement being that walk.
    /// </summary>
    private WallRerouteResult StopBeforeWall(
        Movement.Movement movement, WallEncounter encounter, DateTimeOffset at,
        Func<HexCoord, IReadOnlyList<HexCoord>?> wayHomeFrom,
        Func<IReadOnlyList<HexCoord>, IReadOnlyList<double>> hours,
        Func<IReadOnlyList<HexCoord>, IReadOnlyList<double>> edges)
    {
        var stopIndex = encounter.BlockedIndex - 1;
        var stop = movement.Path[stopIndex];
        IReadOnlyList<HexCoord> walk = [.. movement.Path.Take(stopIndex + 1)];
        IReadOnlyList<double> walkHours = [.. movement.CumulativeHours.Take(stopIndex + 1)];
        IReadOnlyList<double> walkEdges = [.. movement.EdgeHours.Take(stopIndex + 1)];

        var army = movement.IsReturning || movement.IsStranded
            ? this
            : this with { Mission = ArmyMission.Move, TargetSettlementId = null, TargetBuildingCoord = null, TargetCampCoord = null };

        if (!movement.IsReturning && !movement.IsStranded && wayHomeFrom(stop) is { } back)
        {
            // The walk keeps its departure, so the stored provisions stay the leg's baseline. It turns around no earlier than now.
            var backHours = hours(back);
            var standing = Movement.Movement.Create(
                movement.DepartedAt, walk, walkHours, walkEdges, back, backHours, edges(back), Provisions, TotalUpkeepPerHour);
            // The walk was checked against the walls up to now and the way home is planned now.
            standing = standing with { RoutePlannedAt = at };
            if (standing.TurnAroundAt < at)
            {
                standing = standing with { TurnAroundAt = at };
            }

            return new WallRerouteResult(army with { Location = new ArmyLocation.InTransit(standing) }, stop);
        }

        var stranded = (army with
        {
            Location = new ArmyLocation.InTransit(new Movement.Movement
            {
                DepartedAt = movement.DepartedAt,
                Path = walk,
                CumulativeHours = walkHours,
                EdgeHours = walkEdges,
                ReturnPath = [stop],
                ReturnCumulativeHours = [0],
                ReturnEdgeHours = [0],
                TurnAroundAt = at,
                IsReturning = false,
                IsStranded = true,
                FieldBattleImmuneUntil = movement.FieldBattleImmuneUntil,
                RoutePlannedAt = at,
            }),
        }).WithProvisionsAt(at, ProvisionsAt(at));

        // Rebased to the food it carries when it is stranded, so an army whose food ran out on the way starves then, never earlier.
        var starvesAt = stranded.StarvesAt is { } starves ? (starves > at ? starves : at) : at.AddYears(100);

        return new WallRerouteResult(
            stranded with
            {
                Location = new ArmyLocation.InTransit(((ArmyLocation.InTransit)stranded.Location).Movement with { TurnAroundAt = starvesAt }),
            },
            stop);
    }

    private static FieldOrderRejection NoRouteRejection(PathSearch search, bool isLandUnit) =>
        search.LimitReached ? FieldOrderRejection.RouteTooLong
        : isLandUnit ? FieldOrderRejection.UnreachableLeg
        : FieldOrderRejection.NoSeaRoute;

    /// <summary>
    /// Orders an army already out in the field onward (issue #156) — the gap the design doc opens with: an army that
    /// has reached where it was sent could previously only be <see cref="Recall"/>ed, never sent further. The order
    /// carries a mission (<see cref="ArmyMission.Move"/>, Attack, Support, Hunt or Raid) held to exactly the same
    /// target rules as a dispatch from home (<see cref="ValidateMissionTarget"/>), and — for a standing army only —
    /// can take just part of it. Two shapes, one method, per the design doc's "an in-flight order may only extend the
    /// route, never divert it" rule:
    /// <list type="bullet">
    /// <item>
    /// Standing at its current destination (<c>now &gt;= Movement.ArrivesAt</c>,
    /// still before <see cref="Movement.TurnAroundAt"/>) — "move on": a fresh
    /// leg departs from here, right now, exactly like <see cref="Recall"/>
    /// builds its own fresh leg home.
    /// </item>
    /// <item>
    /// Still travelling the outbound leg (<c>now &lt; Movement.ArrivesAt</c>) —
    /// "append goal": the original route is never touched (it always finishes
    /// — <see cref="Movement.DepartedAt"/> and every hex already computed stay
    /// exactly as they were), only extended past the original destination
    /// through the new waypoints/destination. Food is still checked from the
    /// true original departure, so a chained append is exactly as affordable
    /// as if the whole extended route had been the plan from the start.
    /// </item>
    /// </list>
    /// Refused (<see cref="FieldOrderRejection.NoActiveJourney"/>) for
    /// <see cref="ArmyLocation.AtHome"/>, <see cref="ArmyLocation.Supporting"/>,
    /// or an already-returning <see cref="ArmyLocation.InTransit"/> — none of
    /// those have anywhere left to extend from (recall/re-dispatch cover them
    /// instead). Restricted by the caller (<c>ArmyService</c>) to armies whose current mission is
    /// <see cref="ArmyMission.Move"/>/<see cref="ArmyMission.Found"/>. An order may itself be a
    /// <see cref="ArmyMission.Found"/> order: see the remarks.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Split.</b> <paramref name="requestedUnits"/> names what leaves. Anything short of the whole army is a split,
    /// allowed only while the army stands (<see cref="FieldOrderRejection.SplitRequiresStandingArmy"/> otherwise): the
    /// leaving units become a new army (<paramref name="splitArmyId"/>, same home settlement) departing from here, and the
    /// rest stay standing where they are with their existing <see cref="Movement"/> (the result's
    /// <see cref="FieldOrderResult.Remainder"/>). For a fleet, both parts must still have ship slots for their passengers.
    /// </para>
    /// <para>
    /// <b>Founding.</b> A <see cref="ArmyMission.Found"/> order is allowed when the leaving units hold at least
    /// <see cref="Founding.RequiredSettlers"/> settlers (<see cref="FieldOrderRejection.WrongSettlerCount"/>), the army has a
    /// home (<see cref="FieldOrderRejection.FoundingRequiresHome"/>), and the same renown/slot and hex rules hold as for a dispatch
    /// from home, resolved by the caller when the order is given. On arrival <see cref="PlanFoundingArrival"/> uses up exactly
    /// <see cref="Founding.RequiredSettlers"/> settlers; every other unit garrisons the new settlement.
    /// </para>
    /// <para>
    /// <b>Beach camp.</b> A <see cref="ArmyMission.SetUpCamp"/> order needs at least <see cref="BeachCamp.RequiredBuilders"/> camp
    /// builders among the leaving units (<see cref="FieldOrderRejection.WrongCampBuilderCount"/>), one full <see cref="BeachCamp.Cost"/>
    /// in the leaving part's loot (<see cref="FieldOrderRejection.CampCostNotCarried"/>), a home and a free sand shore
    /// (<see cref="BeachCamp.CheckSite"/>). On a split the camp materials follow the builders: the leaving part takes
    /// <see cref="BeachCamp.CostFor"/> its units, as far as the loot holds it, whatever its mission.
    /// </para>
    /// <para>
    /// <b>Provisions.</b> The food on hand now is split by upkeep share: the leaving part takes
    /// <c>upkeepLeaving / upkeepTotal</c> of it. <see cref="Provisions"/> of an in-transit army is the figure at departure
    /// and its burn is derived from <see cref="TotalUpkeepPerHour"/>, so scaling the remainder's stored figure by its
    /// share keeps its <see cref="ProvisionsAt"/> and its <see cref="Movement.TurnAroundAt"/> (which depends only on
    /// provisions divided by upkeep) exactly as they were. Each part is capped at its own
    /// <see cref="TotalFoodCarryCapacity"/>; whatever is over one part's cap goes to the other part, and is dropped if
    /// that is full too. When the cap moved the remainder's food, its movement is rebuilt from the new figure so the
    /// turn-around matches it. The leaving part must then pass the usual round-trip food check from where it stands
    /// with its own share.
    /// </para>
    /// </remarks>
    /// <param name="isPremium">
    /// Gates the premium half of the design doc's rule table: waypoints on a
    /// "move on" order, and any "append goal" order at all, are premium-only
    /// (<see cref="FieldOrderRejection.PremiumRequired"/>) — a free "move on"
    /// straight to a new hex, no waypoints, is the one case every player gets, whatever the mission.
    /// A pure boolean rather than a user id: whether the caller resolves that
    /// from a live premium check or a test fixture is not this method's
    /// concern (mirrors how <see cref="PlanDispatch"/> takes already-resolved
    /// <c>renownAndSlotAllowed</c> for the same reason).
    /// </param>
    /// <param name="destination">
    /// The resolved destination, as for <see cref="PlanDispatch"/>: the target settlement's centre for
    /// Attack/Support/Raid, the camp's route hex (<see cref="HuntRouteDestination"/>) for a Hunt, the plain hex for a Move.
    /// </param>
    /// <param name="home">The army's home settlement's own hex — needed to price the new return leg, exactly as <see cref="Recall"/> needs it.</param>
    /// <param name="isRiver">Optional river-tile lookup (issue #159 part A), threaded into every <see cref="HexPathfinder"/> call this makes.</param>
    /// <param name="isWideRiver">Optional wide-river lookup (impassable to a land army), threaded alongside <paramref name="isRiver"/>.</param>
    /// <param name="mission">What the ordered army does on arrival.</param>
    /// <param name="isHexFoundable">Only consulted for <see cref="ArmyMission.Found"/>: whether the destination is a free hex outside other realms' claims, as for <see cref="PlanDispatch"/>.</param>
    /// <param name="renownAndSlotAllowed">Only consulted for <see cref="ArmyMission.Found"/>: whether the player's renown allows another settlement, as for <see cref="PlanDispatch"/>.</param>
    /// <param name="isCampSiteOccupied">Only consulted for <see cref="ArmyMission.SetUpCamp"/>: whether the site holds anything, as for <see cref="PlanDispatch"/>.</param>
    /// <param name="targetSettlementId">The settlement to fight/support; required for Attack/Support/Raid.</param>
    /// <param name="targetBuildingCoord">Attack/Raid only; always required for a fleet (see <see cref="PlanDispatch"/>).</param>
    /// <param name="targetHolds">Whether the target's realm holds a hex, for the fleet shore rule — see <see cref="PlanDispatch"/>.</param>
    /// <param name="targetCampCoord">The camp's hex for a Hunt, or <see langword="null"/> when no camp stands there.</param>
    /// <param name="targetCampIsWater">Whether that camp stands on the sea.</param>
    /// <param name="targetCampIsSand">Whether that camp is a sand camp (a haul-out), the one land camp a fleet hunts, with the land troops aboard.</param>
    /// <param name="giants">Giant hexes, for the fleet shore rule's territory test.</param>
    /// <param name="requestedUnits">What leaves; <see langword="null"/> means the whole army.</param>
    /// <param name="splitArmyId">The id of the new army when this is a split.</param>
    /// <param name="routeSearchBudget">
    /// Node expansions every route search of this order (each leg and the way home) shares; see <see cref="PlanDispatch"/>.
    /// </param>
    public static FieldOrderResult PlanFieldOrder(
        Army army,
        IReadOnlyList<HexCoord> waypoints,
        HexCoord destination,
        HexCoord? home,
        DateTimeOffset now,
        Func<HexCoord, Terrain> terrainAt,
        bool isPremium,
        double speedFactor = 1.0,
        Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null,
        WallRules? walls = null,
        ArmyMission mission = ArmyMission.Move,
        Guid? targetSettlementId = null,
        HexCoord? targetBuildingCoord = null,
        Func<HexCoord, bool>? targetHolds = null,
        HexCoord? targetCampCoord = null,
        bool targetCampIsWater = false,
        bool targetCampIsSand = false,
        IGiantIndex? giants = null,
        IReadOnlyList<UnitStack>? requestedUnits = null,
        Guid? splitArmyId = null,
        IReadOnlyList<GarrisonSpot>? targetSpots = null,
        int routeSearchBudget = HexPathfinder.MaxExpandedNodes,
        Func<HexCoord, bool>? isUnexplored = null,
        Func<HexCoord, bool>? isHexFoundable = null,
        bool renownAndSlotAllowed = true,
        Func<HexCoord, bool>? isCampSiteOccupied = null)
    {
        ArgumentNullException.ThrowIfNull(army);
        ArgumentNullException.ThrowIfNull(waypoints);
        ArgumentNullException.ThrowIfNull(terrainAt);

        // Only the waypoints the player sent count: "append goal" adds the old destination as a stop itself.
        if (waypoints.Count > MaxWaypointsFor(isPremium))
        {
            return FieldOrderResult.Rejected(FieldOrderRejection.TooManyWaypoints);
        }

        // A fleeing army (after a lost field battle) takes orders from where it is even on its way home
        // (docs/design/troop-movement-range.md §2a); every other returning army has nothing left to extend.
        if (army.Location is not ArmyLocation.InTransit inTransit
            || (inTransit.Movement.IsReturning && !inTransit.Movement.IsFleeing))
        {
            return FieldOrderResult.Rejected(FieldOrderRejection.NoActiveJourney);
        }

        var movement = inTransit.Movement;

        // A fleeing army on its way home is ordered like a standing one: a fresh leg from the hex it has reached. It still marches, so it
        // moves whole.
        var fleeingHome = movement.IsReturning;
        if (fleeingHome && requestedUnits is not null && SelectUnits(army.Stacks, requestedUnits) is { Remaining.Count: > 0 })
        {
            return FieldOrderResult.Rejected(FieldOrderRejection.SplitRequiresStandingArmy);
        }

        var arrived = fleeingHome || now >= movement.ArrivesAt;

        // Which units leave: everything, or the named part (a split).
        IReadOnlyList<UnitStack> leavingStacks = army.Stacks;
        IReadOnlyList<UnitStack> remainingStacks = [];
        if (requestedUnits is not null)
        {
            var selection = SelectUnits(army.Stacks, requestedUnits);
            if (selection is null)
            {
                return FieldOrderResult.Rejected(FieldOrderRejection.InvalidUnitSelection);
            }

            leavingStacks = selection.Value.Leaving;
            remainingStacks = selection.Value.Remaining;
        }

        var isSplit = remainingStacks.Count > 0;
        if (isSplit && !arrived)
        {
            return FieldOrderResult.Rejected(FieldOrderRejection.SplitRequiresStandingArmy);
        }

        // Both parts of a fleet keep riding in ship slots: a part left with passengers but too few (or no) ships is refused.
        if (isSplit && army.IsFleet
            && (!HasSlotsForPassengers(leavingStacks) || !HasSlotsForPassengers(remainingStacks)))
        {
            return FieldOrderResult.Rejected(FieldOrderRejection.InsufficientShipCapacity);
        }

        var leaving = army with { Stacks = leavingStacks };
        var isFleet = leaving.IsFleet;
        var isLandUnit = !isFleet;

        var target = ValidateMissionTarget(
            mission, leavingStacks, army.SettlementId, targetSettlementId, targetBuildingCoord, targetHolds,
            destination, targetCampCoord, targetCampIsWater, targetCampIsSand, terrainAt, giants, targetSpots);
        if (target.Rejection != DispatchRejection.None)
        {
            return FieldOrderResult.Rejected(ToFieldOrderRejection(target.Rejection));
        }

        if (mission == ArmyMission.Found)
        {
            var foundingRejection = ValidateFieldFounding(army, leavingStacks, destination, isHexFoundable, renownAndSlotAllowed, terrainAt, isFleet);
            if (foundingRejection != FieldOrderRejection.None)
            {
                return FieldOrderResult.Rejected(foundingRejection);
            }
        }

        // The camp materials follow the builders: the leaving part of a split takes what its full sets of builders need, as far
        // as the loot holds it (per resource); the rest stays with the part that keeps standing.
        var leavingLoot = isSplit ? army.Loot.ClampTo(BeachCamp.CostFor(leavingStacks)) : army.Loot;

        if (mission == ArmyMission.SetUpCamp)
        {
            var campRejection = ValidateFieldCamp(army, leavingStacks, leavingLoot, destination, terrainAt, giants, isCampSiteOccupied, isRiver);
            if (campRejection != FieldOrderRejection.None)
            {
                return FieldOrderResult.Rejected(campRejection);
            }
        }

        // The route's first stop is reached from where the order starts: the hex the army stands on (a fleeing army on its way home: the next
        // hex centre, Movement.OrderStartAt), or the end of its running leg.
        var start = movement.OrderStartAt(now);
        var orderStart = arrived ? start.Hex : movement.Path[^1];
        var (endpointRejection, routeWaypoints, routeDestination) = ResolveStops(
            isFleet, mission, targetCampIsSand, orderStart, target.RouteDestination, waypoints, terrainAt, isUnexplored);
        if (endpointRejection != DispatchRejection.None)
        {
            return FieldOrderResult.Rejected(ToFieldOrderRejection(endpointRejection));
        }

        if (!arrived)
        {
            // Appending onto an in-progress leg is premium regardless of
            // waypoints — the design doc's table has no free cell here.
            if (!isPremium)
            {
                return FieldOrderResult.Rejected(FieldOrderRejection.PremiumRequired);
            }
        }
        else if (waypoints.Count > 0 && !isPremium)
        {
            // Standing "move on" is free with no waypoints; adding any is premium.
            return FieldOrderResult.Rejected(FieldOrderRejection.PremiumRequired);
        }

        DateTimeOffset departedAt;
        double provisionsAtDeparture;
        List<HexCoord> fullPath;
        var router = new Router(terrainAt, speedFactor, isRiver, isWideRiver, walls, routeSearchBudget);
        Army? remainder = null;

        if (arrived)
        {
            var fromHex = start.Hex;
            departedAt = start.DepartedAt;
            provisionsAtDeparture = army.ProvisionsAt(now);

            if (isSplit)
            {
                (provisionsAtDeparture, remainder) = SplitStanding(army, leavingStacks, remainingStacks, now);
                remainder = remainder with { Loot = army.Loot - leavingLoot };
            }

            // A fleeing army still walking to its next centre keeps that stretch in front of the new route (OrderStart): the food is then
            // counted from where the stretch starts. A standing army has no stretch, the baseline is its food now.
            provisionsAtDeparture = start.ProvisionsBaseline(provisionsAtDeparture, army.TotalUpkeepPerHour, now);

            List<HexCoord> stops = [fromHex, .. routeWaypoints, routeDestination];
            fullPath = [fromHex];
            for (var i = 0; i < stops.Count - 1; i++)
            {
                var search = router.Find(stops[i], stops[i + 1], isLandUnit);
                if (search.Path is not { Count: > 0 } leg)
                {
                    return FieldOrderResult.Rejected(NoRouteRejection(search, isLandUnit), search.Progress);
                }

                fullPath.AddRange(leg.Skip(1));
            }
        }
        else
        {
            // The original leg always finishes — its already-computed hexes
            // are kept byte-for-byte, only extended past the old destination.
            departedAt = movement.DepartedAt;
            provisionsAtDeparture = army.Provisions;

            var originalDestination = movement.Path[^1];
            List<HexCoord> stops = [originalDestination, .. routeWaypoints, routeDestination];
            fullPath = [.. movement.Path];
            for (var i = 0; i < stops.Count - 1; i++)
            {
                var search = router.Find(stops[i], stops[i + 1], isLandUnit);
                if (search.Path is not { Count: > 0 } leg)
                {
                    return FieldOrderResult.Rejected(NoRouteRejection(search, isLandUnit), search.Progress);
                }

                fullPath.AddRange(leg.Skip(1));
            }
        }

        // An army without a home has no way back to plan: it stays where the order takes it (docs/design/troop-movement-range.md §2a).
        IReadOnlyList<HexCoord> returnPath = [routeDestination];
        if (home is { } homeHex)
        {
            var returnSearch = router.Find(routeDestination, homeHex, isLandUnit);
            if (returnSearch.Path is not { Count: > 0 } found)
            {
                return FieldOrderResult.Rejected(NoRouteRejection(returnSearch, isLandUnit), returnSearch.Progress);
            }

            returnPath = found;
        }

        var speed = leaving.TotalSpeed;
        var upkeepPerHour = leaving.TotalUpkeepPerHour;
        IReadOnlyList<HexCoord> routePath = fullPath;
        var routeCumulative = HexPathfinder.CumulativeHours(fullPath, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var routeEdge = HexPathfinder.EdgeHours(fullPath, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var returnCumulativeHours = HexPathfinder.CumulativeHours(returnPath, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var returnEdgeHours = HexPathfinder.EdgeHours(returnPath, terrainAt, speed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        if (arrived)
        {
            (routePath, routeCumulative, routeEdge) = start.Prepend(routePath, routeCumulative, routeEdge);
        }

        // The leaving part's own share of the food must carry it there and back from where it stands (and, for a camp, through
        // the build time it stands on the site, as for a dispatch).
        var standingHours = mission == ArmyMission.SetUpCamp ? BeachCamp.ScaledBuildDuration(speedFactor).TotalHours : 0;
        var totalFoodNeeded = (routeCumulative[^1] + standingHours + returnCumulativeHours[^1]) * upkeepPerHour;
        if (provisionsAtDeparture < totalFoodNeeded)
        {
            return FieldOrderResult.Rejected(FieldOrderRejection.InsufficientProvisionsForRoundTrip);
        }

        // A route planned now is checked against the walls from now on. An army still marching keeps its old hexes, so it keeps
        // the older planning instant too: an earlier instant only means more wall checks, never a missed one.
        var newMovement = Movement.Movement.Create(
            departedAt, routePath, routeCumulative, routeEdge, returnPath, returnCumulativeHours, returnEdgeHours, provisionsAtDeparture, upkeepPerHour)
            with { RoutePlannedAt = arrived ? now : movement.RoutePlannedAt };

        var ordered = (leaving with
        {
            Id = isSplit ? splitArmyId ?? Guid.CreateVersion7() : army.Id,
            Location = new ArmyLocation.InTransit(newMovement),
            Provisions = provisionsAtDeparture,
            Loot = leavingLoot,
            Mission = mission,
            TargetSettlementId = mission is ArmyMission.Attack or ArmyMission.Support or ArmyMission.Raid ? targetSettlementId : null,
            TargetBuildingCoord = mission is ArmyMission.Attack or ArmyMission.Support or ArmyMission.Raid ? targetBuildingCoord : null,
            TargetCampCoord = mission == ArmyMission.Hunt ? targetCampCoord : null,
        }).LeaveGathering();

        return FieldOrderResult.Accept(ordered, remainder);
    }

    /// <summary>
    /// The founding rules a <see cref="ArmyMission.Found"/> field order is held to, the same ones a dispatch from home meets
    /// (<see cref="ValidateDispatchRequest"/>) except that more than <see cref="Founding.RequiredSettlers"/> settlers may leave.
    /// </summary>
    private static FieldOrderRejection ValidateFieldFounding(
        Army army, IReadOnlyList<UnitStack> leavingStacks, HexCoord destination, Func<HexCoord, bool>? isHexFoundable, bool renownAndSlotAllowed,
        Func<HexCoord, Terrain> terrainAt, bool byFleet)
    {
        if (!army.HasHome)
        {
            return FieldOrderRejection.FoundingRequiresHome;
        }

        var rule = CheckFoundingRules(
            leavingStacks.Where(s => s.Type == UnitType.Settler).Sum(s => s.Count), exactCount: false, renownAndSlotAllowed,
            destination, isHexFoundable, terrainAt, byFleet);
        return rule == DispatchRejection.None ? FieldOrderRejection.None : ToFieldOrderRejection(rule);
    }

    /// <summary>
    /// The rules a <see cref="ArmyMission.SetUpCamp"/> field order is held to: a home, at least <see cref="BeachCamp.RequiredBuilders"/>
    /// builders leaving, the site rule a dispatch from home meets, and one camp cost in the leaving part's loot.
    /// </summary>
    private static FieldOrderRejection ValidateFieldCamp(
        Army army, IReadOnlyList<UnitStack> leavingStacks, ResourceAmounts leavingLoot, HexCoord destination,
        Func<HexCoord, Terrain> terrainAt, IGiantIndex? giants, Func<HexCoord, bool>? isCampSiteOccupied,
        Func<HexCoord, bool>? isRiver)
    {
        if (!army.HasHome)
        {
            return FieldOrderRejection.CampRequiresHome;
        }

        var rule = CheckCampRules(BeachCamp.BuildersIn(leavingStacks), exactCount: false, destination, terrainAt, giants, isCampSiteOccupied, isRiver);
        if (rule != DispatchRejection.None)
        {
            return ToFieldOrderRejection(rule);
        }

        return leavingLoot.Covers(BeachCamp.Cost) ? FieldOrderRejection.None : FieldOrderRejection.CampCostNotCarried;
    }

    /// <summary>
    /// The founding rules a dispatch from home and a field order share: the settler count (exactly
    /// <see cref="Founding.RequiredSettlers"/> from home, at least that many from an army in the field), renown and settlement slot,
    /// and the target hex.
    /// </summary>
    private static DispatchRejection CheckFoundingRules(
        int settlers, bool exactCount, bool renownAndSlotAllowed, HexCoord destination, Func<HexCoord, bool>? isHexFoundable,
        Func<HexCoord, Terrain> terrainAt, bool byFleet)
    {
        if (exactCount ? settlers != Founding.RequiredSettlers : settlers < Founding.RequiredSettlers)
        {
            return DispatchRejection.WrongSettlerCount;
        }

        if (!renownAndSlotAllowed)
        {
            return DispatchRejection.RenownOrSettlementSlotRequirementNotMet;
        }

        if (!Founding.GroundAllows(terrainAt(destination), byFleet))
        {
            return DispatchRejection.TargetGroundNotFoundable;
        }

        return isHexFoundable is not null && !isHexFoundable(destination)
            ? DispatchRejection.TargetHexNotFoundable
            : DispatchRejection.None;
    }

    /// <summary>
    /// The camp rules a dispatch from home and a field order share: the builder count (exactly <see cref="BeachCamp.RequiredBuilders"/>
    /// from home, at least that many from an army in the field) and the site (<see cref="BeachCamp.CheckSite"/>).
    /// </summary>
    private static DispatchRejection CheckCampRules(
        int builders, bool exactCount, HexCoord destination, Func<HexCoord, Terrain> terrainAt, IGiantIndex? giants,
        Func<HexCoord, bool>? isCampSiteOccupied, Func<HexCoord, bool>? isRiver)
    {
        if (exactCount ? builders != BeachCamp.RequiredBuilders : builders < BeachCamp.RequiredBuilders)
        {
            return DispatchRejection.WrongCampBuilderCount;
        }

        return BeachCamp.CheckSite(destination, terrainAt, giants, isCampSiteOccupied, isRiver);
    }

    /// <summary>
    /// Splits <paramref name="requested"/> off <paramref name="stacks"/>, per type. <see langword="null"/> when the
    /// selection is empty, names a type the army does not hold, or more of a type than it holds. An empty
    /// <c>Remaining</c> means the selection is the whole army (no split).
    /// </summary>
    private static (IReadOnlyList<UnitStack> Leaving, IReadOnlyList<UnitStack> Remaining)? SelectUnits(
        IReadOnlyList<UnitStack> stacks, IReadOnlyList<UnitStack> requested)
    {
        if (requested.Any(s => s.Count < 0))
        {
            return null;
        }

        var wanted = requested
            .Where(s => s.Count > 0)
            .GroupBy(s => s.Type)
            .Select(g => new UnitStack(g.Key, g.Sum(s => s.Count)))
            .ToList();
        if (wanted.Count == 0)
        {
            return null;
        }

        var held = MergeStacksByType(stacks, []);
        foreach (var stack in wanted)
        {
            if (held.FirstOrDefault(h => h.Type == stack.Type).Count < stack.Count)
            {
                return null;
            }
        }

        return (wanted, SubtractStacks(held, wanted));
    }

    private static bool HasSlotsForPassengers(IReadOnlyList<UnitStack> part) =>
        ShipCargo.SlotsNeeded(ShipCargo.Passengers(part)) <= ShipCargo.SlotsOffered(part);

    /// <summary>
    /// Divides a standing army's food between the part that leaves and the part that stays (see
    /// <see cref="PlanFieldOrder"/>'s remarks): by upkeep share, each part capped at its own carry capacity, the excess of
    /// one going to the other. Returns what the leaving part departs with and the remainder army, whose stored
    /// <see cref="Provisions"/> keeps <see cref="ProvisionsAt"/> and <see cref="Movement.TurnAroundAt"/> consistent.
    /// </summary>
    private static (double LeavingFood, Army Remainder) SplitStanding(
        Army army, IReadOnlyList<UnitStack> leavingStacks, IReadOnlyList<UnitStack> remainingStacks, DateTimeOffset now)
    {
        var movement = ((ArmyLocation.InTransit)army.Location).Movement;
        var leaving = army with { Stacks = leavingStacks };
        var staying = army with { Stacks = remainingStacks };

        var foodNow = army.ProvisionsAt(now);
        var totalUpkeep = army.TotalUpkeepPerHour;
        var leavingShare = totalUpkeep > 0
            ? leaving.TotalUpkeepPerHour / totalUpkeep
            : leavingStacks.Sum(s => s.Count) / (double)army.Stacks.Sum(s => s.Count);

        var proportionalStayingFood = foodNow * (1 - leavingShare);
        var leavingFood = foodNow * leavingShare;
        var stayingFood = foodNow - leavingFood;

        var leavingCap = leaving.TotalFoodCarryCapacity;
        var stayingCap = staying.TotalFoodCarryCapacity;
        if (leavingFood > leavingCap)
        {
            stayingFood += leavingFood - leavingCap;
            leavingFood = leavingCap;
        }

        if (stayingFood > stayingCap)
        {
            leavingFood = Math.Min(leavingCap, leavingFood + (stayingFood - stayingCap));
            stayingFood = stayingCap;
        }

        // The remainder keeps its Movement. Its stored (departure) figure is scaled by its share: with burn derived from
        // its own upkeep, ProvisionsAt(now) and the turn-around (departure + provisions / upkeep - way home) are then
        // exactly what they were. Only when capping moved its food is the movement rebuilt from the new figure.
        Army remainder;
        if (Math.Abs(stayingFood - proportionalStayingFood) < 1e-9)
        {
            remainder = staying with { Provisions = army.Provisions * (1 - leavingShare) };
        }
        else if (movement.IsStranded)
        {
            // A stranded remainder stays stranded; only its food (and so the instant it starves) changes.
            remainder = staying.WithProvisionsAt(now, stayingFood).Strand(now, movement.Path[^1]);
        }
        else
        {
            var stayingUpkeep = staying.TotalUpkeepPerHour;
            var hoursSinceDeparture = Math.Max(0, (now - movement.DepartedAt).TotalHours);
            var storedFood = stayingFood + (stayingUpkeep * hoursSinceDeparture);
            var rebuilt = Movement.Movement.Create(
                movement.DepartedAt, movement.Path, movement.CumulativeHours, movement.EdgeHours,
                movement.ReturnPath, movement.ReturnCumulativeHours, movement.ReturnEdgeHours, storedFood, stayingUpkeep)
                with { RoutePlannedAt = movement.RoutePlannedAt };
            remainder = staying with { Provisions = storedFood, Location = new ArmyLocation.InTransit(rebuilt) };
        }

        return (leavingFood, remainder);
    }

    /// <summary>The field-order name of a rule <see cref="ValidateMissionTarget"/>, <see cref="ResolveStops"/> or <see cref="BeachCamp.CheckSite"/> broke (the names match the dispatch ones).</summary>
    private static FieldOrderRejection ToFieldOrderRejection(DispatchRejection rejection) => rejection switch
    {
        DispatchRejection.TargetSettlementRequired => FieldOrderRejection.TargetSettlementRequired,
        DispatchRejection.CannotAttackOwnSettlement => FieldOrderRejection.CannotAttackOwnSettlement,
        DispatchRejection.CannotAttackFriendlySettlement => FieldOrderRejection.CannotAttackFriendlySettlement,
        DispatchRejection.TargetProtectedBySizeGap => FieldOrderRejection.TargetProtectedBySizeGap,
        DispatchRejection.CannotSupportOwnSettlement => FieldOrderRejection.CannotSupportOwnSettlement,
        DispatchRejection.NoCampAtDestination => FieldOrderRejection.NoCampAtDestination,
        DispatchRejection.HuntRequiresLandUnits => FieldOrderRejection.HuntRequiresLandUnits,
        DispatchRejection.HuntRequiresFleet => FieldOrderRejection.HuntRequiresFleet,
        DispatchRejection.TargetBuildingRequiresAttackMission => FieldOrderRejection.TargetBuildingRequiresAttackMission,
        DispatchRejection.FleetTargetBuildingRequired => FieldOrderRejection.FleetTargetBuildingRequired,
        DispatchRejection.FleetTargetBuildingNotOnShore => FieldOrderRejection.FleetTargetBuildingNotOnShore,
        DispatchRejection.InsufficientShipCapacity => FieldOrderRejection.InsufficientShipCapacity,
        DispatchRejection.SupportSpotRequired => FieldOrderRejection.SupportSpotRequired,
        DispatchRejection.SupportSpotCannotHold => FieldOrderRejection.SupportSpotCannotHold,
        DispatchRejection.DestinationNotLand => FieldOrderRejection.DestinationNotLand,
        DispatchRejection.DestinationNotSea => FieldOrderRejection.DestinationNotSea,
        DispatchRejection.WaypointNotLand => FieldOrderRejection.WaypointNotLand,
        DispatchRejection.WaypointNotSea => FieldOrderRejection.WaypointNotSea,
        DispatchRejection.CampSiteNotSandShore => FieldOrderRejection.CampSiteNotSandShore,
        DispatchRejection.CampSiteNotFree => FieldOrderRejection.CampSiteNotFree,
        DispatchRejection.WrongSettlerCount => FieldOrderRejection.WrongSettlerCount,
        DispatchRejection.WrongCampBuilderCount => FieldOrderRejection.WrongCampBuilderCount,
        DispatchRejection.RenownOrSettlementSlotRequirementNotMet => FieldOrderRejection.RenownOrSettlementSlotRequirementNotMet,
        DispatchRejection.TargetHexNotFoundable => FieldOrderRejection.TargetHexNotFoundable,
        DispatchRejection.TargetGroundNotFoundable => FieldOrderRejection.TargetGroundNotFoundable,
        _ => throw new ArgumentOutOfRangeException(nameof(rejection), rejection, "Not a rule the mission target or founding and camp checks can break."),
    };

    /// <summary>
    /// Admin god-mode "speed up": slides the whole active leg along the time
    /// axis so it arrives at <paramref name="arrivesAt"/> instead of
    /// <see cref="Movement.ArrivesAt"/>, keeping the route, the standing time
    /// after arrival and the provisions burn-rate exactly as they were.
    /// <see langword="null"/> when the army is not travelling at all (at home,
    /// or a guest), since there is no arrival to move.
    /// </summary>
    /// <remarks>
    /// Shifting <see cref="Movement.DepartedAt"/> rather than shortening the
    /// route is what keeps every other rule intact:
    /// <see cref="Movement.PositionAt"/>, the turn-around instant and
    /// <see cref="ProvisionsAt"/> are all measured from departure, so the army
    /// simply behaves as though it had set out earlier (or later). A negative
    /// shift into the past is allowed and is exactly what "arrive now" means
    /// for a long journey.
    /// </remarks>
    public Army? ShiftArrivalTo(DateTimeOffset arrivesAt)
    {
        if (Location is not ArmyLocation.InTransit inTransit)
        {
            return null;
        }

        var movement = inTransit.Movement;
        var shift = arrivesAt - movement.ArrivesAt;
        if (shift == TimeSpan.Zero)
        {
            return this;
        }

        return this with
        {
            Location = new ArmyLocation.InTransit(movement with
            {
                DepartedAt = movement.DepartedAt + shift,
                TurnAroundAt = movement.TurnAroundAt + shift,
                FieldBattleImmuneUntil = movement.FieldBattleImmuneUntil + shift,
                RoutePlannedAt = movement.RoutePlannedAt + shift,
            }),
        };
    }

    /// <summary>
    /// Admin god-mode "put it over there": drops the army onto
    /// <paramref name="coord"/> as of <paramref name="now"/>, standing at the
    /// end of a zero-length outbound leg with a freshly pathfound route home.
    /// <see langword="null"/> when no route from <paramref name="coord"/> back
    /// to <paramref name="home"/> exists for this army's unit class.
    /// </summary>
    /// <remarks>
    /// A one-hex <see cref="Movement.Path"/> is a legitimate movement, not a
    /// special case: <see cref="Movement.PositionAt"/> reports
    /// <c>Path[0]</c> and <see cref="Movement.ArrivesAt"/> equals
    /// <see cref="Movement.DepartedAt"/>, so the army reads as "arrived, now
    /// standing here". Building it through <see cref="Movement.Create"/> means
    /// the standing time before it heads home is derived from its remaining
    /// provisions by the same formula every dispatched army uses — a
    /// teleported army is fed, and starves, like any other.
    /// </remarks>
    /// <param name="provisions">
    /// Food the army should stand there with. <see langword="null"/> (the
    /// default) carries over what it has actually got left right now
    /// (<see cref="ProvisionsAt"/>) — the leg it flew so far really was
    /// eaten. Pass a value to override that, which is what an admin setting
    /// provisions and repositioning in one edit means: the number given is the
    /// army's food, and the standing window before it turns for home is
    /// derived from that same number rather than from a figure the override
    /// has already replaced.
    /// </param>
    /// <param name="isRiver">
    /// Optional river-tile lookup (issue #159 part A), threaded straight into
    /// the fresh return route's <see cref="HexPathfinder"/> call.
    /// <see langword="null"/> (the default) prices no hex as a river.
    /// </param>
    /// <param name="isWideRiver">
    /// Which river hexes are wide and so impassable to a land army, threaded alongside
    /// <paramref name="isRiver"/> into every <see cref="HexPathfinder"/> call this makes.
    /// <see langword="null"/> (the default) treats every river hex as a crossable stream.
    /// </param>
    public Army? TeleportTo(
        HexCoord coord, HexCoord? home, DateTimeOffset now, Func<HexCoord, Terrain> terrainAt,
        double? provisions = null, double speedFactor = 1.0, Func<HexCoord, bool>? isRiver = null,
        Func<HexCoord, bool>? isWideRiver = null,
        WallRules? walls = null)
    {
        ArgumentNullException.ThrowIfNull(terrainAt);

        // Same read of the army's unit class Recall uses: any ship makes it a fleet (see IsFleet).
        var isLandUnit = !IsFleet;

        if (!terrainAt(coord).IsTraversable(isLandUnit))
        {
            return null;
        }

        var returnPath = RouteHome(coord, home, terrainAt, isLandUnit, isRiver, isWideRiver, walls);
        if (returnPath is null || returnPath.Count == 0)
        {
            return null;
        }

        var returnCumulativeHours = HexPathfinder.CumulativeHours(returnPath, terrainAt, TotalSpeed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var returnEdgeHours = HexPathfinder.EdgeHours(returnPath, terrainAt, TotalSpeed, isLandUnit, speedFactor, isRiver, isWideRiver, walls?.Blocked, walls?.FriendlyGate, walls?.HalfOpen, walls?.BridgeCost);
        var provisionsNow = provisions is { } given ? Math.Max(0, given) : ProvisionsAt(now);

        var movement = Movement.Movement.Create(
            now, [coord], [0d], [0d], returnPath, returnCumulativeHours, returnEdgeHours, provisionsNow, TotalUpkeepPerHour);

        return this with { Location = new ArmyLocation.InTransit(movement), Provisions = provisionsNow };
    }
}

/// <param name="ArrivedHome">
/// True when this settle brought the army all the way home — the caller
/// (<c>ArmyService</c>) is then responsible for folding <see cref="Army.Stacks"/>
/// into the home settlement's <see cref="Settlement.Garrison"/> and retiring
/// the army row; see the type-level remarks on <see cref="Army"/>.
/// </param>
/// <param name="Walked">
/// The legs this settle finished, each with the instant it ended: what the army walked that the persisted
/// <see cref="Movement.Movement"/> no longer shows once the result is stored (the outbound leg when it turned around,
/// and the return leg too when the same call also brought it home). Empty when nothing changed.
/// </param>
public sealed record ArmySettleResult(
    Army Army, bool Changed, bool ArrivedHome, IReadOnlyList<WalkedLeg>? Walked = null, bool Starved = false)
{
    public IReadOnlyList<WalkedLeg> Walked { get; init; } = Walked ?? [];
}

/// <summary>
/// A leg of an army's route up to the instant it ended (it turned around, was replaced by a new route, or arrived).
/// <see cref="Hexes"/> are the hexes it crossed meanwhile — the ground that counts as explored by it.
/// </summary>
public sealed record WalkedLeg(Movement.Movement Leg, DateTimeOffset Until)
{
    /// <summary>The leg ran its whole path.</summary>
    public static WalkedLeg Full(Movement.Movement leg) => new(leg, DateTimeOffset.MaxValue);

    public IReadOnlyList<HexCoord> Hexes => Leg.HexesReachedBy(Until);

    /// <summary>
    /// The leg <paramref name="before"/> was travelling that <paramref name="after"/> no longer is: the whole leg when it
    /// ended in a non-travelling state, the part up to the new leg's departure when it was replaced by another route, and
    /// <see langword="null"/> when it is still the same leg (or <paramref name="before"/> was not travelling).
    /// </summary>
    public static WalkedLeg? Between(Army before, Army after)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);

        if (before.Location is not ArmyLocation.InTransit { Movement: var old })
        {
            return null;
        }

        if (after.Location is not ArmyLocation.InTransit { Movement: var next })
        {
            return Full(old);
        }

        var sameLeg = old.DepartedAt == next.DepartedAt
            && old.IsReturning == next.IsReturning
            && old.Path.Count == next.Path.Count
            && old.Path[0] == next.Path[0]
            && old.Path[^1] == next.Path[^1];
        return sameLeg ? null : new WalkedLeg(old, next.DepartedAt);
    }
}

/// <param name="Army">
/// The updated army — <see langword="null"/> when a wiped-out attacker
/// ceases to exist entirely; the unchanged input army when
/// <paramref name="Fought"/> is <see langword="false"/>.
/// </param>
/// <param name="DefenderSettlement">
/// The defender, settled through the battle instant (and, when
/// <paramref name="Fought"/>, forward to "now" as well) — always non-null,
/// since even a no-op result still needs somewhere to hand the caller's own
/// settlement back unchanged.
/// </param>
/// <param name="Fought">Whether a battle actually happened this call — see <see cref="Army.SettleArrival"/>.</param>
/// <param name="GuestLosses">
/// The guest side's pooled per-type share of <c>Battle.DefenderLosses</c>
/// (issue #40 phase 4 §3) — empty when no guest defenders were passed in, or
/// when nothing happened this call. The caller (<c>ArmyService</c>) still has
/// to split this further across the actual guest <c>ArmyEntity</c> rows
/// present (<see cref="Army.SettleArrival"/>'s remarks explain why that
/// second split cannot happen here).
/// </param>
/// <param name="Siege">
/// The catapult building-damage outcome (issue #40 phase 5) —
/// <see cref="Combat.SiegeOutcome.None"/> when the attacker lost, no
/// catapults survived to fire, or the defender had no buildings to hit, and
/// <see langword="null"/> only when <paramref name="Fought"/> is
/// <see langword="false"/> (no battle happened at all this call, so siege was
/// never even attempted) — see <see cref="Combat.SiegeResolver.Resolve"/>. The Fire Ships' fire damage is
/// <see cref="Combat.AttackPlan.FireSiege"/> on <paramref name="Attack"/>.
/// </param>
/// <param name="Attack">
/// The whole attack: the ship fight and the land fight, the drowned, the Fire Ships burned and both sieges (see
/// <see cref="Combat.AttackPlan"/>). <paramref name="Battle"/> is its <see cref="Combat.AttackPlan.Overall"/> summary.
/// <see langword="null"/> when nothing was fought.
/// </param>
/// <param name="DefenderGarrisonAtBattle">
/// The defender's own garrison right after the fight, at the battle instant: before <paramref name="DefenderSettlement"/> was
/// settled on to "now", so nothing that starved after the battle is missing from it. What decides whether a beach camp fell
/// (<see cref="Combat.SiegeResolver.CampFalls"/>). The garrison as given when nothing was fought.
/// </param>
public sealed record ArmyArrivalResult(
    Army? Army, Settlement DefenderSettlement, bool Fought, Combat.BattlePlan? Battle,
    IReadOnlyList<UnitStack> GuestLosses, Combat.SiegeOutcome? Siege, Combat.AttackPlan? Attack,
    IReadOnlyList<UnitStack> DefenderGarrisonAtBattle);

/// <param name="Arrived">
/// True when this call actually brought the army to its host — the caller
/// (<c>ArmyService</c>) writes <see cref="ArmySupportArrivalResult.Army"/>
/// back either way, but only that transition is a real change worth
/// persisting; see <see cref="Army.SettleSupportArrival"/>.
/// </param>
public sealed record ArmySupportArrivalResult(Army Army, bool Arrived);

/// <param name="Arrived">Whether the outbound leg's arrival instant has been reached — a no-op before then.</param>
/// <param name="ShouldFound">
/// True only when the convoy has arrived and the target hex is still a free
/// hex outside other realms' claims (see <see cref="Army.PlanFoundingArrival"/>). The caller
/// (<c>ArmyService.ResolveFoundingAsync</c>) creates the new settlement only
/// when this is true; otherwise it falls back to plain <see cref="Army.SettleTo"/>.
/// </param>
/// <param name="Army">
/// <see langword="null"/> when <paramref name="ShouldFound"/> — the convoy is
/// entirely consumed founding the new settlement, same shape as a wiped-out
/// attacker in <see cref="ArmyArrivalResult"/>. The unchanged input army in
/// every other case.
/// </param>
/// <param name="GarrisonForNewSettlement">
/// Everything but the <see cref="Founding.RequiredSettlers"/> used-up settlers (any extra settlers, any escort, and any ships
/// that carried a sea convoy): the new settlement's starting garrison — empty (and
/// meaningless) unless <paramref name="ShouldFound"/>.
/// </param>
/// <param name="FoundedAt">The target hex — meaningless unless <paramref name="ShouldFound"/>.</param>
public sealed record FoundingArrivalResult(
    bool Arrived, bool ShouldFound, Army? Army, IReadOnlyList<UnitStack> GarrisonForNewSettlement, HexCoord FoundedAt);

/// <summary>
/// What <see cref="Army.PlanCampBuild"/> decided about an <see cref="ArmyMission.SetUpCamp"/> army.
/// </summary>
/// <param name="Due">
/// Whether the army has stood on its site for the whole build time (<see cref="BeachCamp.ScaledBuildDuration"/>). When
/// <see langword="false"/> nothing is decided yet and the caller settles the army the ordinary way.
/// </param>
/// <param name="ShouldBuild">Due and the site is still free: the camp is set up and the army row goes.</param>
/// <param name="Site">The camp's hex.</param>
/// <param name="CompletesAt">When the camp was finished: arrival plus build time.</param>
/// <param name="GarrisonForCamp">Every stack but the two used-up camp builders (extra builders, troops and ships that came along).</param>
/// <param name="FoodForCamp">The army's leftover provisions at <paramref name="CompletesAt"/>, for the camp's food pile.</param>
/// <param name="MaterialsForCamp">The army's loot less the one camp cost used up, for the camp's piles.</param>
public sealed record CampBuildResult(
    bool Due, bool ShouldBuild, HexCoord Site, DateTimeOffset CompletesAt, IReadOnlyList<UnitStack> GarrisonForCamp, double FoodForCamp,
    ResourceAmounts MaterialsForCamp = default);

/// <summary>Why <see cref="Army.RetargetFounding"/> was refused.</summary>
public enum RetargetFoundingRejection
{
    None = 0,
    NotAFoundingMission,

    /// <summary>The convoy is already home, already returning, or a guest — nothing left to redirect.</summary>
    NothingToRetarget,

    TargetNotReachable,
    InsufficientProvisionsForRoundTrip,

    /// <summary>The new target is ground a settlement cannot stand on (<see cref="Founding.GroundAllows"/>).</summary>
    TargetGroundNotFoundable,

    /// <summary>The new target lies in another realm's claim, is not free, or lies in a giant or on a river (<see cref="Founding.IsHexFoundable"/>).</summary>
    TargetHexNotFoundable,
}

/// <summary>The outcome of asking to redirect a founding convoy — mirrors <see cref="DispatchDecision"/>.</summary>
public sealed record RetargetFoundingResult(RetargetFoundingRejection Rejection, Army? Army = null)
{
    public bool Accepted => Rejection == RetargetFoundingRejection.None && Army is not null;

    public static RetargetFoundingResult Rejected(RetargetFoundingRejection reason) => new(reason);

    public static RetargetFoundingResult Accept(Army army) => new(RetargetFoundingRejection.None, army);
}

/// <summary>Why <see cref="Army.PlanFieldOrder"/> was refused (issue #156).</summary>
public enum FieldOrderRejection
{
    None = 0,

    /// <summary>The army is at home, supporting as a guest, or already on its way home — nothing left to extend.</summary>
    NoActiveJourney,

    /// <summary>
    /// Only <see cref="ArmyMission.Move"/>/<see cref="ArmyMission.Found"/> armies can take a field order — checked by
    /// the caller (<c>ArmyService.FieldOrderAsync</c>), not <see cref="Army.PlanFieldOrder"/> itself: an army that
    /// already fights, hunts, supports or raids is on its way to that and finishes it (or is recalled).
    /// </summary>
    MissionNotFieldOrderable,

    /// <summary>The order's mission is none a field order can carry.</summary>
    MissionNotAllowed,

    /// <summary>A <see cref="ArmyMission.Move"/> or <see cref="ArmyMission.Hunt"/> order named no destination.</summary>
    DestinationRequired,

    /// <summary>An Attack/Support/Raid order named no target settlement.</summary>
    TargetSettlementRequired,

    /// <summary>The named target settlement does not exist (in this world).</summary>
    TargetSettlementNotFound,

    /// <summary>An army cannot attack or raid its own home settlement.</summary>
    CannotAttackOwnSettlement,

    /// <summary>An Attack or Raid cannot target a settlement of a friend: one of the army's own owner, a guildmate or a guild at peace.</summary>
    CannotAttackFriendlySettlement,

    /// <summary>An Attack or Raid cannot target a settlement protected by the size gap (<see cref="Combat.SizeGapProtection"/>).</summary>
    TargetProtectedBySizeGap,

    /// <summary>An army cannot support its own home settlement.</summary>
    CannotSupportOwnSettlement,

    /// <summary>A <see cref="ArmyMission.Hunt"/> order's destination holds no wildlife camp.</summary>
    NoCampAtDestination,

    /// <summary>A hunt by ships named a land camp; fleets only hunt water camps.</summary>
    HuntRequiresLandUnits,

    /// <summary>A hunt by land units named a water camp; only fleets reach one.</summary>
    HuntRequiresFleet,

    /// <summary>A target building was named for a mission other than Attack/Raid.</summary>
    TargetBuildingRequiresAttackMission,

    /// <summary>A fleet Attack/Raid named no target building on the target's shore.</summary>
    FleetTargetBuildingRequired,

    /// <summary>A fleet Attack/Raid's target building is not on the target's shore.</summary>
    FleetTargetBuildingNotOnShore,

    /// <summary>A fleet (or, for a split, one of its two parts) has more passengers than its ships have slots for.</summary>
    InsufficientShipCapacity,

    /// <summary>A Support order named no garrison spot of the target to join.</summary>
    SupportSpotRequired,

    /// <summary>The garrison spot a Support order named is none of the target's, or cannot hold the army's units.</summary>
    SupportSpotCannotHold,

    /// <summary>Only part of an army was ordered while it is still marching; only a standing army can be split.</summary>
    SplitRequiresStandingArmy,

    /// <summary>The selected units are empty, of a type the army does not hold, or more than it holds.</summary>
    InvalidUnitSelection,

    DestinationNotLand,
    DestinationNotSea,
    WaypointNotLand,
    WaypointNotSea,
    UnreachableLeg,

    /// <summary>A fleet's leg has no sea route (the water is cut off, or the target has no shore to land on).</summary>
    NoSeaRoute,

    /// <summary>The route search hit its node cap before reaching the destination: the trip is too long to plan.</summary>
    RouteTooLong,
    InsufficientProvisionsForRoundTrip,

    /// <summary>
    /// Waypoints on a "move on" order, or any "append goal" order at all,
    /// require a premium account — see <see cref="Army.PlanFieldOrder"/>'s
    /// own remarks and the design doc's rule table (issue #156 §3).
    /// </summary>
    PremiumRequired,

    /// <summary>The order carries more waypoints than <see cref="Army.MaxWaypointsFor"/> allows.</summary>
    TooManyWaypoints,

    /// <summary>A <see cref="ArmyMission.Found"/> order's leaving units hold fewer than <see cref="Founding.RequiredSettlers"/> settlers.</summary>
    WrongSettlerCount,

    /// <summary>A <see cref="ArmyMission.Found"/> order's player has not the renown (or the free settlement slot) for another settlement.</summary>
    RenownOrSettlementSlotRequirementNotMet,

    /// <summary>A <see cref="ArmyMission.Found"/> order's target hex lies in another realm's claim, is not free, or lies in a giant (<see cref="Founding.IsHexFoundable"/>).</summary>
    TargetHexNotFoundable,

    /// <summary>A <see cref="ArmyMission.Found"/> order's target hex is ground a settlement cannot stand on (<see cref="Founding.GroundAllows"/>).</summary>
    TargetGroundNotFoundable,

    /// <summary>A <see cref="ArmyMission.Found"/> order was given to an army without a home settlement: it has no settlement to found for.</summary>
    FoundingRequiresHome,

    /// <summary>A <see cref="ArmyMission.SetUpCamp"/> order's leaving units hold fewer than <see cref="BeachCamp.RequiredBuilders"/> camp builders.</summary>
    WrongCampBuilderCount,

    /// <summary>A <see cref="ArmyMission.SetUpCamp"/> order's leaving part does not carry one full <see cref="BeachCamp.Cost"/> in its loot.</summary>
    CampCostNotCarried,

    /// <summary>A <see cref="ArmyMission.SetUpCamp"/> order's target hex is not a sand hex on the shoreline.</summary>
    CampSiteNotSandShore,

    /// <summary>A <see cref="ArmyMission.SetUpCamp"/> order's target hex holds a building, a settlement centre, a wildlife camp or a giant.</summary>
    CampSiteNotFree,

    /// <summary>A <see cref="ArmyMission.SetUpCamp"/> order was given to an army without a home settlement: it has no realm for the camp to belong to.</summary>
    CampRequiresHome,
}

/// <summary>The outcome of asking to send an already-fielded army onward — mirrors <see cref="RetargetFoundingResult"/>.</summary>
/// <param name="Rejection">Why the order was refused, or <see cref="FieldOrderRejection.None"/>.</param>
/// <param name="Army">The army that leaves: the ordered army itself, or, for a split, the new army made of the selected units.</param>
/// <param name="Remainder">
/// For a split, the part that stays where it is (same id as the army that was ordered); <see langword="null"/> when the whole army was ordered.
/// </param>
public sealed record FieldOrderResult(FieldOrderRejection Rejection, Army? Army = null, Army? Remainder = null, double RouteProgress = 0)
{
    public bool Accepted => Rejection == FieldOrderRejection.None && Army is not null;

    /// <param name="routeProgress">For <see cref="FieldOrderRejection.RouteTooLong"/>: how far the failing leg's search got (<see cref="PathSearch.Progress"/>).</param>
    public static FieldOrderResult Rejected(FieldOrderRejection reason, double routeProgress = 0) => new(reason, RouteProgress: routeProgress);

    public static FieldOrderResult Accept(Army army, Army? remainder = null) => new(FieldOrderRejection.None, army, remainder);
}

/// <summary>Why a dispatch was refused.</summary>
public enum DispatchRejection
{
    None = 0,
    SettlementNotFound,
    NoUnitsRequested,
    InsufficientGarrison,
    ProvisionsExceedCarryCapacity,
    InsufficientResources,
    DestinationNotLand,
    WaypointNotLand,
    UnreachableLeg,
    InsufficientProvisionsForRoundTrip,

    /// <summary>An <see cref="ArmyMission.Attack"/> or <see cref="ArmyMission.Support"/> dispatch named no target settlement.</summary>
    TargetSettlementRequired,

    /// <summary>The named target settlement does not exist.</summary>
    TargetSettlementNotFound,

    /// <summary>An army cannot be sent to attack the settlement it was dispatched from.</summary>
    CannotAttackOwnSettlement,

    /// <summary>An Attack or Raid cannot target a settlement of a friend: one of the sender's own, a guildmate's or a peace partner's.</summary>
    CannotAttackFriendlySettlement,

    /// <summary>An Attack or Raid cannot target a settlement protected by the size gap (<see cref="Combat.SizeGapProtection"/>).</summary>
    TargetProtectedBySizeGap,

    /// <summary>A <see cref="ArmyMission.Move"/> dispatch named no destination.</summary>
    DestinationRequired,

    /// <summary>An army cannot be sent to support the settlement it was dispatched from.</summary>
    CannotSupportOwnSettlement,

    /// <summary>
    /// A target building coordinate was given for a mission other than
    /// <see cref="ArmyMission.Attack"/> — see <see cref="Army.TargetBuildingCoord"/>.
    /// </summary>
    TargetBuildingRequiresAttackMission,

    /// <summary>
    /// A fleet's destination is not <see cref="Terrain.Sea"/> — the fleet
    /// mirror of <see cref="DestinationNotLand"/> (issue #40 phase 6).
    /// </summary>
    DestinationNotSea,

    /// <summary>
    /// A fleet's waypoint is not <see cref="Terrain.Sea"/> — the fleet mirror
    /// of <see cref="WaypointNotLand"/> (issue #40 phase 6).
    /// </summary>
    WaypointNotSea,

    /// <summary>
    /// A fleet <see cref="ArmyMission.Attack"/>/<see cref="ArmyMission.Raid"/> named no target building: a fleet is
    /// always sent at one building on the target's shore. Never raised for a land army.
    /// </summary>
    FleetTargetBuildingRequired,

    /// <summary>
    /// A fleet <see cref="ArmyMission.Attack"/>/<see cref="ArmyMission.Raid"/>'s target building hex is not on the
    /// target's shore: outside the target's claim, or neither a <see cref="Shoreline.IsShoreline"/> land hex nor a
    /// <see cref="Terrain.Sea"/> hex. Never raised for a land army.
    /// </summary>
    FleetTargetBuildingNotOnShore,

    /// <summary>
    /// An <see cref="ArmyMission.Found"/> dispatch did not name exactly
    /// <see cref="Founding.RequiredSettlers"/>
    /// <see cref="UnitType.Settler"/> — too few to found, or more than the
    /// mission consumes (issue #55 §1).
    /// </summary>
    WrongSettlerCount,

    /// <summary>
    /// A fleet's passengers (its non-ship units) need more slots than its ships offer — see <see cref="ShipCargo"/>.
    /// </summary>
    InsufficientShipCapacity,

    /// <summary>
    /// The dispatching player's renown and current settlement count do not
    /// yet clear <see cref="RenownThresholds.AllowsAnotherSettlement"/>
    /// (issue #55 §3/§6) — checked once, at dispatch time.
    /// </summary>
    RenownOrSettlementSlotRequirementNotMet,

    /// <summary>
    /// An <see cref="ArmyMission.Found"/> dispatch's target hex fails the
    /// placement rule (issue #55 §4): another realm's claim, a building on it, a giant or a river — see <see cref="Founding.IsHexFoundable"/>.
    /// </summary>
    TargetHexNotFoundable,

    /// <summary>
    /// An <see cref="ArmyMission.Found"/> dispatch's target hex is ground a settlement cannot stand on: grass or sand by land,
    /// sand only by sea — see <see cref="Founding.GroundAllows"/>.
    /// </summary>
    TargetGroundNotFoundable,

    /// <summary>A <see cref="ArmyMission.Hunt"/> dispatch's destination hex holds no wildlife camp.</summary>
    NoCampAtDestination,

    /// <summary>A <see cref="ArmyMission.Hunt"/> dispatch of ships named a land camp; fleets only hunt water camps (the whale road).</summary>
    HuntRequiresLandUnits,

    /// <summary>A <see cref="ArmyMission.Hunt"/> dispatch of land units named a water camp (the whale road); only fleets reach one.</summary>
    HuntRequiresFleet,

    /// <summary>A fleet's leg has no sea route (the water is cut off, or the target has no shore to land on).</summary>
    NoSeaRoute,

    /// <summary>The route search hit its node cap before reaching the destination: the trip is too long to plan.</summary>
    RouteTooLong,

    /// <summary>The order carries more waypoints than <see cref="Army.MaxWaypointsFor"/> allows.</summary>
    TooManyWaypoints,

    /// <summary>An <see cref="ArmyMission.SetUpCamp"/> dispatch from home did not name exactly <see cref="BeachCamp.RequiredBuilders"/> camp builders.</summary>
    WrongCampBuilderCount,

    /// <summary>An <see cref="ArmyMission.SetUpCamp"/> dispatch's target hex is not a sand hex on the shoreline.</summary>
    CampSiteNotSandShore,

    /// <summary>An <see cref="ArmyMission.SetUpCamp"/> dispatch's target hex holds a building, a settlement centre, a wildlife camp or a giant.</summary>
    CampSiteNotFree,

    /// <summary>The dispatch's <c>FromSpot</c> is not a garrison spot (longhouse, tower or dock) of the settlement.</summary>
    NotAGarrisonSpot,

    /// <summary>An <see cref="ArmyMission.Support"/> dispatch named no garrison spot of the target to join.</summary>
    SupportSpotRequired,

    /// <summary>The garrison spot a <see cref="ArmyMission.Support"/> dispatch named is none of the target's, or cannot hold the army's units.</summary>
    SupportSpotCannotHold,

    /// <summary>
    /// The camp materials the army's camp builders take along (<see cref="BeachCamp.CostFor"/>) do not fit its loot capacity
    /// (<see cref="Army.LootCapacity"/>: on a fleet, the ships' storage).
    /// </summary>
    InsufficientLootCapacityForCampCost,
}

/// <summary>The outcome of asking to dispatch an army — mirrors <see cref="BuildDecision"/>.</summary>
public sealed record DispatchDecision(DispatchRejection Rejection, Settlement? Settlement = null, Army? Army = null, double RouteProgress = 0)
{
    public bool Accepted => Rejection == DispatchRejection.None && Settlement is not null && Army is not null;

    /// <param name="routeProgress">For <see cref="DispatchRejection.RouteTooLong"/>: how far the failing leg's search got (<see cref="PathSearch.Progress"/>).</param>
    public static DispatchDecision Rejected(DispatchRejection reason, double routeProgress = 0) => new(reason, RouteProgress: routeProgress);

    public static DispatchDecision Accept(Settlement settlement, Army army) => new(DispatchRejection.None, settlement, army);
}

/// <summary>
/// The settlement-only half of a dispatch decision: whether the garrison and
/// resources can cover what was requested, and — if so — the settlement with
/// those units and that food already removed, plus the normalised stack list
/// to actually send. Movement/food-range validation is
/// <see cref="Army.PlanDispatch"/>'s job, one layer up, since that needs
/// terrain the settlement itself has no access to.
/// </summary>
public sealed record SettlementDispatchDecision(
    DispatchRejection Rejection, Settlement? Settlement = null, IReadOnlyList<UnitStack>? Stacks = null)
{
    public bool Accepted => Rejection == DispatchRejection.None && Settlement is not null && Stacks is not null;

    public static SettlementDispatchDecision Rejected(DispatchRejection reason) => new(reason);

    public static SettlementDispatchDecision Accept(Settlement settlement, IReadOnlyList<UnitStack> stacks) =>
        new(DispatchRejection.None, settlement, stacks);
}

/// <summary>
/// The settlement-only half of dispatching an army from several garrison spots (<see cref="Settlement.PlanDispatch(IReadOnlyList{ValueTuple{HexCoord, IReadOnlyList{UnitStack}}}, double, DateTimeOffset)"/>):
/// the settlement with every group's units and the food removed, and each group's normalised stacks.
/// </summary>
public sealed record GatheredSettlementDispatchDecision(
    DispatchRejection Rejection, Settlement? Settlement = null, IReadOnlyList<(HexCoord Spot, IReadOnlyList<UnitStack> Units)>? GroupStacks = null)
{
    public bool Accepted => Rejection == DispatchRejection.None && Settlement is not null && GroupStacks is not null;

    public static GatheredSettlementDispatchDecision Rejected(DispatchRejection reason) => new(reason);

    public static GatheredSettlementDispatchDecision Accept(
        Settlement settlement, IReadOnlyList<(HexCoord Spot, IReadOnlyList<UnitStack> Units)> groupStacks) =>
        new(DispatchRejection.None, settlement, groupStacks);
}

/// <summary>A march to a garrison spot (<see cref="Army.PlanSpotMarch"/>): the army (no provisions yet) and the food its walk burns.</summary>
public sealed record SpotMarch(Army Army, double FoodNeeded);
