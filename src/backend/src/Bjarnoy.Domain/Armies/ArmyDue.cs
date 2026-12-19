using Bjarnoy.Domain.Movement;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Armies;

/// <summary>The kinds of due instant <see cref="ArmyDue"/> finds (the <c>kind</c> tag of the army scheduler's metrics).</summary>
public static class ArmyDueKinds
{
    /// <summary>An attack or raid arrives and fights.</summary>
    public const string Battle = "battle";

    /// <summary>A hunt arrives at its camp.</summary>
    public const string Hunt = "hunt";

    /// <summary>A founding convoy arrives.</summary>
    public const string Found = "found";

    /// <summary>The camp builders have finished (arrival plus build time).</summary>
    public const string Camp = "camp";

    /// <summary>A supporting army arrives and becomes a guest.</summary>
    public const string Support = "support";

    /// <summary>A fleet reaches a dock, a land or sea army without a home reaches the end of its leg, or a land army on a move reaches a garrison spot of its own owner and folds in.</summary>
    public const string Arrive = "arrive";

    /// <summary>Two armies of one owner standing on one destination join.</summary>
    public const string Join = "join";

    /// <summary>An outbound army turns around.</summary>
    public const string Turn = "turn";

    /// <summary>A returning army reaches home and folds into the garrison.</summary>
    public const string Fold = "fold";

    /// <summary>An army that cannot get home runs out of food.</summary>
    public const string Starve = "starve";

    /// <summary>Two hostile armies meet on a hex.</summary>
    public const string FieldBattle = "field";

    /// <summary>A camp ambushes an army on its route.</summary>
    public const string Ambush = "ambush";

    /// <summary>An army finds a wall built after it set out in its way.</summary>
    public const string Wall = "wall";

    /// <summary>The wasted islands rise in a fleet's way.</summary>
    public const string Risen = "risen";

    /// <summary>A gathering leaves and merges its groups.</summary>
    public const string Gather = "gather";

    /// <summary>An army crosses an edge while others see it, or comes into or leaves their sight (<see cref="ArmySight"/>): publishes, settles nothing.</summary>
    public const string Sight = "sight";

    /// <summary>An army's order, route or stacks changed (or it left the field): the viewers that saw it or see it now are told.</summary>
    public const string Seen = "seen";

    /// <summary>An army's walk reaches an island or a rival the group has not seen yet.</summary>
    public const string Explore = "explore";

    /// <summary>The standing sight of a group changed (a tower, a Longhouse, a Raven bonus, a guild change): everything fog-gated is refetched.</summary>
    public const string Vision = "vision";
}

/// <summary>An instant something happens to an army without a player asking, and what.</summary>
public readonly record struct ArmyDueAt(DateTimeOffset At, string Kind);

/// <summary>What <see cref="ArmyDue.NextAt"/> needs to know besides the army: the world around it. Everything is optional.</summary>
public sealed record ArmyDueInputs
{
    /// <summary>The world's speed factor (a camp's build time scales with it).</summary>
    public double SpeedFactor { get; init; } = 1.0;

    /// <summary>
    /// Whether a fleet of this army that reaches the hex docks or fights there (<see cref="FleetDocking.Resolve"/> is not
    /// <see cref="FleetDockOutcome.None"/>): the settle's own rule, not merely "a settlement stands there".
    /// </summary>
    public Func<HexCoord, bool>? IsDock { get; init; }

    /// <summary>
    /// Whether a land army of this army's owner that reaches the hex on a move order folds into a garrison spot there (a spot of one of
    /// its owner's settlements that holds its stacks): the settle's own rule, so the fold is due at arrival.
    /// </summary>
    public Func<HexCoord, bool>? IsOwnSpot { get; init; }

    /// <summary>The army owner's other armies in transit (the ones <see cref="Army.JoinInstant"/> may join this one with).</summary>
    public IEnumerable<Army> Siblings { get; init; } = [];

    /// <summary>The armies in transit that are hostile to this one (<see cref="ArmyDue.FieldBattleAt"/> meets them).</summary>
    public IEnumerable<Army> Hostile { get; init; } = [];

    /// <summary>
    /// Replaces the pair prediction for <see cref="Hostile"/> armies with a cached one (given the other army); keeps the question
    /// itself in one place (<see cref="ArmyDue.FieldBattleAt"/>) while the caller decides when it is worth asking again.
    /// </summary>
    public Func<Army, DateTimeOffset?>? FieldBattleWith { get; init; }

    /// <summary>The strong camps that may ambush the army (the ones a building stands on left out), with their state.</summary>
    public IEnumerable<(Camp Camp, CampState State)> Camps { get; init; } = [];

    /// <summary>Whether a camp's hex lies inside some realm.</summary>
    public Func<HexCoord, bool>? InsideRealm { get; init; }

    /// <summary>The instant the army finds a wall built after it set out in its way, when it does (<see cref="WallEncounters.FindEarliest(Movement.Movement, Func{HexCoord, DateTimeOffset, DateTimeOffset, DateTimeOffset?}, DateTimeOffset)"/>).</summary>
    public DateTimeOffset? WallEncounterAt { get; init; }

    /// <summary>
    /// An instant the settle was already run at and changed nothing: everything due at or before it is skipped, so the army's next later
    /// instant comes back instead of the one the settle has no answer to (the scheduler would otherwise find it stuck again and again).
    /// </summary>
    public DateTimeOffset? NotBefore { get; init; }

    /// <summary>When the wasted islands rose (or will rise) and which hexes are the new land; <see langword="null"/> when they do not.</summary>
    public (DateTimeOffset RevealAt, Func<HexCoord, bool> IsRisen)? Risen { get; init; }
}

/// <summary>
/// When something next happens to an army that the lazy settle (<c>ArmyService.SettleAndFoldAsync</c>) would apply: the instant the
/// server-side scheduler has to settle it for the change to reach the player without a read (<c>docs/plans/push-channel-phase2.md</c>
/// §1b). No rule lives here: every instant comes from the function the settle itself asks (<see cref="Army.SettleTo"/>'s own edges,
/// <see cref="MovementOccupancy.EarliestMeeting"/>, <see cref="CampAmbush.FindEarliest"/>, <see cref="Movement.Movement.RisenLandEncounterAt"/>).
/// </summary>
public static class ArmyDue
{
    /// <summary>The earliest instant of everything <paramref name="inputs"/> knows about <paramref name="army"/>, or <see langword="null"/> when nothing is ahead of it.</summary>
    public static ArmyDueAt? NextAt(Army army, ArmyDueInputs inputs)
    {
        ArgumentNullException.ThrowIfNull(army);
        ArgumentNullException.ThrowIfNull(inputs);
        if (army.Location is not ArmyLocation.InTransit)
        {
            return null;
        }

        ArmyDueAt? best = null;
        void Consider(DateTimeOffset? at, string kind)
        {
            if (at is { } instant && (inputs.NotBefore is not { } skip || instant > skip) && (best is null || instant < best.Value.At))
            {
                best = new ArmyDueAt(instant, kind);
            }
        }

        foreach (var own in OwnInstants(army, inputs.SpeedFactor, inputs.IsDock, inputs.Siblings, inputs.IsOwnSpot))
        {
            Consider(own.At, own.Kind);
        }

        foreach (var other in inputs.Hostile)
        {
            Consider(inputs.FieldBattleWith is { } cached ? cached(other) : FieldBattleAt(army, other), ArmyDueKinds.FieldBattle);
        }

        if (inputs.InsideRealm is { } insideRealm)
        {
            Consider(AmbushAt(army, inputs.Camps, insideRealm), ArmyDueKinds.Ambush);
        }

        Consider(inputs.WallEncounterAt, ArmyDueKinds.Wall);
        if (inputs.Risen is { } risen)
        {
            Consider(RisenLandAt(army, risen.RevealAt, risen.IsRisen), ArmyDueKinds.Risen);
        }

        return best;
    }

    /// <summary>
    /// What happens to the army by itself, with nothing else in the world: arrival of its mission, the camp being built, the turn-around,
    /// the fold home, running out of food, joining a sibling, docking. A group of a gathering has none (the gathering decides when it goes).
    /// </summary>
    public static ArmyDueAt? OwnAt(Army army, double speedFactor, Func<HexCoord, bool>? isDock = null, IEnumerable<Army>? siblings = null, Func<HexCoord, bool>? isOwnSpot = null)
    {
        ArmyDueAt? best = null;
        foreach (var instant in OwnInstants(army, speedFactor, isDock, siblings, isOwnSpot))
        {
            if (best is null || instant.At < best.Value.At)
            {
                best = instant;
            }
        }

        return best;
    }

    /// <summary>Every instant <see cref="OwnAt"/> chooses its earliest from (the army's later ones are what is left when the earliest changed nothing).</summary>
    public static IEnumerable<ArmyDueAt> OwnInstants(Army army, double speedFactor, Func<HexCoord, bool>? isDock = null, IEnumerable<Army>? siblings = null, Func<HexCoord, bool>? isOwnSpot = null)
    {
        ArgumentNullException.ThrowIfNull(army);
        if (army.Location is not ArmyLocation.InTransit { Movement: var movement })
        {
            yield break;
        }

        // Stands (stranded) until its food runs out; the walk to the hex it stops on has nothing due of its own.
        if (movement.IsStranded)
        {
            if (army.StarvesAt is { } starves)
            {
                yield return new ArmyDueAt(starves, ArmyDueKinds.Starve);
            }

            yield break;
        }

        if (army.GatheringId is not null)
        {
            yield break;
        }

        if (!army.HasHome)
        {
            // Army.SettleWithoutHome: starves on the way when the food ends before the leg does, else stops at the end of the leg.
            if (!movement.IsReturning && army.StarvesAt is { } starvesOnTheWay && starvesOnTheWay < movement.ArrivesAt)
            {
                yield return new ArmyDueAt(starvesOnTheWay, ArmyDueKinds.Starve);
                yield break;
            }

            yield return movement.IsReturning
                ? new ArmyDueAt(movement.DepartedAt, ArmyDueKinds.Arrive)
                : new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Arrive);
            yield break;
        }

        if (movement.IsReturning)
        {
            yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Fold);
            yield break;
        }

        yield return new ArmyDueAt(movement.TurnAroundAt, ArmyDueKinds.Turn);
        switch (army.Mission)
        {
            case ArmyMission.Attack or ArmyMission.Raid:
                yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Battle);
                break;
            case ArmyMission.Hunt:
                yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Hunt);
                break;
            case ArmyMission.Found:
                yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Found);
                break;
            case ArmyMission.SetUpCamp:
                yield return new ArmyDueAt(movement.ArrivesAt + BeachCamp.ScaledBuildDuration(speedFactor), ArmyDueKinds.Camp);
                break;
            case ArmyMission.Support:
                yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Support);
                break;
            case ArmyMission.Move:
                if (army.IsFleet && isDock?.Invoke(movement.Path[^1]) == true)
                {
                    yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Arrive);
                }
                else if (!army.IsFleet && isOwnSpot?.Invoke(movement.Path[^1]) == true)
                {
                    yield return new ArmyDueAt(movement.ArrivesAt, ArmyDueKinds.Arrive);
                }

                foreach (var sibling in siblings ?? [])
                {
                    if (sibling.Id != army.Id && Army.JoinInstant(army, sibling) is { } joinAt)
                    {
                        yield return new ArmyDueAt(joinAt, ArmyDueKinds.Join);
                    }
                }

                break;
        }
    }

    /// <summary>
    /// The instant <paramref name="a"/> and <paramref name="b"/> (hostile to each other, both in transit) meet on a hex, or <see langword="null"/>:
    /// <c>FieldBattleService.TryResolveAsync</c>'s own question, with the flee protection of either side and a side that has starved by then
    /// left out.
    /// </summary>
    public static DateTimeOffset? FieldBattleAt(Army a, Army b)
    {
        ArgumentNullException.ThrowIfNull(a);
        ArgumentNullException.ThrowIfNull(b);
        if (a.Location is not ArmyLocation.InTransit { Movement: var ma } || b.Location is not ArmyLocation.InTransit { Movement: var mb })
        {
            return null;
        }

        var notBefore = ma.FieldBattleImmuneUntil is { } x && mb.FieldBattleImmuneUntil is { } y ? (x > y ? x : y) : ma.FieldBattleImmuneUntil ?? mb.FieldBattleImmuneUntil;
        if (MovementOccupancy.EarliestMeeting(ma, mb, a.HomeSpot, b.HomeSpot, notBefore) is not { } meeting)
        {
            return null;
        }

        return meeting.At >= a.StarvesAt || meeting.At >= b.StarvesAt ? null : meeting.At;
    }

    /// <summary>
    /// The instant a strong camp in <paramref name="camps"/> ambushes the army on its route (<c>CampAmbushService.TryResolveAsync</c>'s own
    /// question, asked without an upper bound), or <see langword="null"/>. A stranded army is only ambushed on its walk to the hex it stops on.
    /// </summary>
    public static DateTimeOffset? AmbushAt(Army army, IEnumerable<(Camp Camp, CampState State)> camps, Func<HexCoord, bool> insideRealm)
    {
        ArgumentNullException.ThrowIfNull(army);
        ArgumentNullException.ThrowIfNull(camps);
        ArgumentNullException.ThrowIfNull(insideRealm);
        if (army.Location is not ArmyLocation.InTransit { Movement: var movement })
        {
            return null;
        }

        var until = DateTimeOffset.MaxValue;
        if (movement.IsStranded)
        {
            if (movement.Path.Count <= 1)
            {
                return null;
            }

            until = army.StarvesAt is { } starves && starves < movement.ArrivesAt ? starves : movement.ArrivesAt;
        }

        // Land armies are only met by land camps, fleets only by water camps.
        var candidates = camps.Where(c => c.Camp.Strong && c.Camp.IsWater == army.IsFleet).ToList();
        HexCoord? exempt = army.Mission == ArmyMission.Hunt ? army.TargetCampCoord : null;
        return CampAmbush.FindEarliest(movement, candidates, insideRealm, exempt, movement.DepartedAt.AddTicks(-1), until)?.At;
    }

    /// <summary>The instant the wasted islands rise in a fleet's way (<c>ArmyService.RisenLandEncounterAsync</c>'s own question), or <see langword="null"/>.</summary>
    public static DateTimeOffset? RisenLandAt(Army army, DateTimeOffset revealAt, Func<HexCoord, bool> isRisen)
    {
        ArgumentNullException.ThrowIfNull(army);
        ArgumentNullException.ThrowIfNull(isRisen);
        return army.IsFleet && army.Location is ArmyLocation.InTransit { Movement: var movement } && movement.PlannedAt < revealAt
            ? movement.RisenLandEncounterAt(revealAt, isRisen)
            : null;
    }
}
