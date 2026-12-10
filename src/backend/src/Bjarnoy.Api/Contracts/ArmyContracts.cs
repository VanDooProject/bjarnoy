using System.ComponentModel.DataAnnotations;
using Bjarnoy.Domain.Armies;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Combat;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;
using Movement = Bjarnoy.Domain.Movement.Movement;

namespace Bjarnoy.Api.Contracts;

public sealed record UnitCountRequest(
    [property: Required] string Unit,
    [property: Range(1, int.MaxValue)] int Count);

public sealed record HexPointRequest(int Q, int R)
{
    public HexCoord ToHexCoord() => new(Q, R);
}

/// <summary>The units, split by the garrison spot each group leaves from.</summary>
/// <param name="Spot">The garrison spot (longhouse, tower or dock hex) the group stands at.</param>
/// <param name="Units">The units of this group leaving from <paramref name="Spot"/>.</param>
public sealed record DispatchSpotUnitsRequest(
    [property: Required] HexPointRequest Spot,
    [property: Required] IReadOnlyList<UnitCountRequest> Units);

/// <param name="Waypoints">Ordered intermediate hexes; empty/omitted for a direct route.</param>
/// <param name="Destination">
/// Required for a <c>"move"</c> mission (the default); ignored for
/// <c>"attack"</c>/<c>"support"</c>/<c>"raid"</c>, whose destination is always
/// the target settlement's own hex.
/// </param>
/// <param name="Provisions">
/// Food to load onto the army, capped by what its units can carry and what
/// the settlement can afford. Every mission, including <c>"support"</c>,
/// must cover the full round trip: a guest is fed by its host while there,
/// but a recalled guest walks home on whatever provisions it still carries,
/// with nobody feeding it on the way.
/// </param>
/// <param name="Mission">
/// <c>"move"</c> (default), <c>"attack"</c>, <c>"support"</c>, or
/// <c>"raid"</c> (issue #40 phase 7 — like <c>"attack"</c>, but the fight
/// breaks off early with reduced losses on both sides) — see
/// <see cref="ArmyMission"/>.
/// </param>
/// <param name="TargetSettlementId">
/// Required when <paramref name="Mission"/> is <c>"attack"</c>/<c>"raid"</c>
/// (the settlement to fight on arrival) or <c>"support"</c> (the settlement
/// to garrison as a guest on arrival).
/// </param>
/// <param name="From">
/// The units, split by the garrison spot each group leaves from (longhouse, tower or dock hex of the settlement); only units
/// standing there can be sent, and the spot becomes the army's home spot. Entries with no units are ignored, the same spot
/// listed twice is merged. With more than one spot, each group leaves its spot as an army of its own, they meet on the way and move on
/// as one (<see cref="Bjarnoy.Domain.Armies.Gathering"/>); the response is the group that gets to the meeting first.
/// </param>
/// <param name="TargetBuildingCoord">
/// <b>Required for <c>"support"</c></b>: the target settlement's garrison spot the guest joins (it must be able to hold every unit of
/// the army). Otherwise only meaningful for <c>"attack"</c>/<c>"raid"</c> — the
/// coordinate of a building within the target settlement to hit with any
/// surviving catapults on arrival (issue #40 phase 5). <b>Required for a fleet</b>:
/// a fleet sails to this building, which must stand on the target's shore (inside its claim, on a
/// shoreline land hex or a sea hex), and only it can be damaged. For a land army omit (or leave
/// <see langword="null"/>) for "no preference" —
/// <see cref="Bjarnoy.Domain.Combat.SiegeResolver"/> then picks uniformly at
/// random among whatever buildings the defender actually has standing when
/// the army arrives. Not validated against the target's actual layout here —
/// that can change before arrival — only that it was not given for a mission
/// with no battle to apply it in (see <see cref="Army.TargetBuildingCoord"/>'s
/// remarks).
/// </param>
public sealed record DispatchArmyRequest(
    [property: Required, MinLength(1)] IReadOnlyList<DispatchSpotUnitsRequest> From,
    IReadOnlyList<HexPointRequest>? Waypoints,
    HexPointRequest? Destination,
    [property: Range(0, double.MaxValue)] double Provisions,
    string? Mission = null,
    Guid? TargetSettlementId = null,
    HexPointRequest? TargetBuildingCoord = null);

/// <summary>Redirects an in-transit or parked founding convoy to a different target hex (issue #55 §6).</summary>
public sealed record RetargetFoundingRequest([property: Required] HexPointRequest Target);

/// <summary>
/// Sends an army already out in the field onward (issue #156) — "move on" when it is standing at its current
/// destination, "append goal" when it is still travelling there — on a move, attack, support, hunt, raid, found or setupcamp, against the
/// same targets and with the same checks as a dispatch from home. A standing army can send only part of itself. See
/// <see cref="Army.PlanFieldOrder"/> for the exact rules, including when waypoints and continuing a march require a premium
/// account.
/// </summary>
/// <param name="Waypoints">Ordered intermediate hexes; empty/omitted for a direct route.</param>
/// <param name="Destination">
/// Required for <c>"move"</c> (the default) and <c>"hunt"</c> (the camp's hex); ignored for
/// <c>"attack"</c>/<c>"support"</c>/<c>"raid"</c>, whose destination is always the target settlement's own hex.
/// </param>
/// <param name="Mission">
/// <c>"move"</c> (the default), <c>"attack"</c>, <c>"support"</c>, <c>"hunt"</c>, <c>"raid"</c>, <c>"found"</c> or <c>"setupcamp"</c>.
/// A <c>"found"</c> order needs at least five settlers among the units that leave (five are used up, the rest garrison the new
/// settlement); a <c>"setupcamp"</c> order at least two camp builders and one camp cost in the leaving part's loot (two builders and
/// one cost are used up). Both use the destination hex as the site.
/// </param>
/// <param name="TargetSettlementId">Required for <c>"attack"</c>/<c>"support"</c>/<c>"raid"</c>.</param>
/// <param name="TargetBuildingCoord">For <c>"attack"</c>/<c>"raid"</c>: required when the army that leaves is a fleet. For <c>"support"</c>: the garrison spot of the target to join (required).</param>
/// <param name="Units">
/// What leaves, for a standing army. Omitted: the whole army goes. Naming only part of it splits the army: the units listed
/// leave as a new army (the response), the rest keep standing where they are.
/// </param>
public sealed record FieldOrderRequest(
    IReadOnlyList<HexPointRequest>? Waypoints,
    HexPointRequest? Destination,
    string? Mission = null,
    Guid? TargetSettlementId = null,
    HexPointRequest? TargetBuildingCoord = null,
    IReadOnlyList<UnitCountRequest>? Units = null);

public sealed record ArmyUnitStackResponse(string Unit, int Count);

public sealed record HexPointResponse(int Q, int R)
{
    public static HexPointResponse From(HexCoord coord) => new(coord.Q, coord.R);
}

/// <param name="Path">Full outbound route, start and destination included — for a frontend to draw when the army is selected.</param>
/// <param name="CumulativeHours">
/// Game-hours elapsed to reach each hex of <paramref name="Path"/> from its
/// start (<c>[0]</c> is always 0, same length as <paramref name="Path"/>) —
/// see <see cref="Movement.CumulativeHours"/>. Exposed so a frontend can
/// interpolate an army's live position <em>per hex</em> rather than assuming a
/// uniform speed over the whole route: terrain makes legs cost wildly
/// different amounts of time, so a uniform-speed guess drifts visibly away
/// from the authoritative <c>Position</c> the backend reports (issue #94).
/// </param>
/// <param name="EdgeHours">
/// Game-hours elapsed when the army crosses the edge into each hex of <paramref name="Path"/> (<c>[0]</c> is 0, same length) — see
/// <see cref="Movement.EdgeHours"/>. Lies between the hex centres' <paramref name="CumulativeHours"/>; the marker moves at the speed
/// of the hex under it, so the time from a centre to the next edge is the first half of the leg.
/// </param>
/// <param name="ReturnCumulativeHours">The same per-hex schedule for <paramref name="ReturnPath"/>, measured from <paramref name="TurnAroundAt"/>.</param>
/// <param name="ReturnEdgeHours">The same edge-crossing schedule for <paramref name="ReturnPath"/>, measured from <paramref name="TurnAroundAt"/>.</param>
/// <param name="IsStranded">
/// True when the army cannot get home and stays where it stops (<see cref="Movement.IsStranded"/>): the last hex of <paramref name="Path"/>
/// (the path is that hex alone, or the walk there when a wall closed its way), and <see cref="ArmyResponse.StarvesAt"/> is when its food
/// runs out and the whole army dies.
/// </param>
/// <param name="IsFleeing">
/// True for an army fleeing after a lost field battle (<see cref="Movement.IsFleeing"/>), on its way home or stranded: it takes field orders
/// from where it is like a standing army, and an order ends its flee protection.
/// </param>
public sealed record MovementResponse(
    DateTimeOffset DepartedAt,
    IReadOnlyList<HexPointResponse> Path,
    IReadOnlyList<double> CumulativeHours,
    IReadOnlyList<double> EdgeHours,
    DateTimeOffset ArrivesAt,
    IReadOnlyList<HexPointResponse> ReturnPath,
    IReadOnlyList<double> ReturnCumulativeHours,
    IReadOnlyList<double> ReturnEdgeHours,
    DateTimeOffset TurnAroundAt,
    DateTimeOffset ReturnArrivesAt,
    bool IsReturning,
    bool IsStranded,
    bool IsFleeing)
{
    public static MovementResponse From(Movement movement) => new(
        movement.DepartedAt,
        [.. movement.Path.Select(HexPointResponse.From)],
        [.. movement.CumulativeHours],
        [.. movement.EdgeHours],
        movement.ArrivesAt,
        [.. movement.ReturnPath.Select(HexPointResponse.From)],
        [.. movement.ReturnCumulativeHours],
        [.. movement.ReturnEdgeHours],
        movement.TurnAroundAt,
        movement.ReturnArrivesAt,
        movement.IsReturning,
        movement.IsStranded,
        movement.IsFleeing);
}

/// <param name="VisionRadius">
/// Rings of the map the army sees around itself while it travels: the highest <c>VisionRadius</c> among its unit types plus its
/// home settlement's Odin's Ravens (<see cref="FogVisionRadii.ArmyVisionRadius"/>). The client's live fog layer draws it as is.
/// </param>
/// <param name="SettlementId">The army's home settlement; <see langword="null"/> for an army without a home (it cannot be recalled).</param>
/// <param name="AtHome">True when the army is standing in its home settlement — <paramref name="Movement"/> is then null.</param>
/// <param name="Supporting">
/// True when the army is currently a guest garrison at
/// <paramref name="TargetSettlementId"/> (issue #40 phase 4) — mutually
/// exclusive with <paramref name="AtHome"/>; <paramref name="Movement"/> is
/// null here too, since a guest is not travelling.
/// </param>
/// <param name="StarvesAt">
/// When the army's provisions run out and the whole army dies; only set while it cannot get home (<see cref="MovementResponse.IsStranded"/>,
/// or it has no home).
/// </param>
/// <param name="Loot">
/// What the army carries in its loot: plunder from a won fight, and the camp materials its camp builders took along (one
/// camp cost per full set of builders). Zero when it carries nothing.
/// </param>
/// <param name="Position">
/// Current hex: the home settlement's centre while <paramref name="AtHome"/>,
/// the host settlement's centre while <paramref name="Supporting"/>, else the
/// active leg's position as of now.
/// </param>
public sealed record ArmyResponse(
    Guid Id,
    Guid? SettlementId,
    string Mission,
    Guid? TargetSettlementId,
    bool AtHome,
    bool Supporting,
    HexPointResponse Position,
    double Provisions,
    double TotalSpeed,
    double TotalUpkeepPerHour,
    int VisionRadius,
    IReadOnlyList<ArmyUnitStackResponse> Stacks,
    MovementResponse? Movement,
    DateTimeOffset? StarvesAt,
    ResourceAmountsResponse Loot,
    Guid? GatheringId = null,
    HexPointResponse? GatherHex = null,
    DateTimeOffset? GatherDepartsAt = null)
{
    public static ArmyResponse From(ArmyEntity entity, DateTimeOffset gameNow)
    {
        ArgumentNullException.ThrowIfNull(entity);
        if (entity.SettlementId is not null)
        {
            ArgumentNullException.ThrowIfNull(entity.Settlement);
        }

        var domain = entity.ToDomain();
        var home = entity.Settlement is { } homeSettlement ? new HexCoord(homeSettlement.CentreQ, homeSettlement.CentreR) : domain.HomeSpot;
        var atHome = domain.Location is ArmyLocation.AtHome;
        var supporting = domain.Location is ArmyLocation.Supporting;
        var movement = domain.Location is ArmyLocation.InTransit inTransit ? inTransit.Movement : null;

        // The gathering the army is a group of (hex and departure, game time like every other instant here); only when it is loaded.
        var gathering = entity.Gathering is { } loaded && loaded.Id == entity.GatheringId ? loaded.ToDomain() : null;

        var position = domain.Location switch
        {
            ArmyLocation.InTransit transitLeg => transitLeg.Movement.PositionAt(gameNow),
            ArmyLocation.Supporting guest => guest.Spot,
            _ => home,
        };

        return new ArmyResponse(
            entity.Id,
            entity.SettlementId,
            domain.Mission.ToString().ToLowerInvariant(),
            domain.TargetSettlementId,
            atHome,
            supporting,
            HexPointResponse.From(position),
            domain.ProvisionsAt(gameNow),
            domain.TotalSpeed,
            domain.TotalUpkeepPerHour,
            // An army without a home has no Odin's Ravens behind it.
            FogVisionRadii.ArmyVisionRadius(domain.Stacks, entity.Settlement?.ToDomain().VisionBonusRings ?? 0),
            [.. domain.Stacks.Select(s => new ArmyUnitStackResponse(s.Type.ToWireName(), s.Count))],
            movement is null ? null : MovementResponse.From(movement),
            domain.StarvesAt,
            ResourceAmountsResponse.From(domain.Loot),
            domain.GatheringId,
            gathering is null ? null : HexPointResponse.From(gathering.Hex),
            gathering?.DepartAt);
    }
}

/// <summary>
/// An army as it appears in a settlement's army list. <paramref name="SettlementId"/> is its home settlement: null for an army
/// without a home, which every realm of its owner lists.
/// </summary>
public sealed record ArmySummary(Guid Id, Guid? SettlementId, string Mission, bool AtHome, bool Supporting, HexPointResponse Position)
{
    public static ArmySummary From(ArmyEntity entity, DateTimeOffset gameNow)
    {
        ArgumentNullException.ThrowIfNull(entity);

        var domain = entity.ToDomain();
        var home = entity.Settlement is { } homeSettlement ? new HexCoord(homeSettlement.CentreQ, homeSettlement.CentreR) : domain.HomeSpot;
        var atHome = domain.Location is ArmyLocation.AtHome;
        var supporting = domain.Location is ArmyLocation.Supporting;

        var position = domain.Location switch
        {
            ArmyLocation.InTransit inTransit => inTransit.Movement.PositionAt(gameNow),
            ArmyLocation.Supporting guest => guest.Spot,
            _ => home,
        };

        return new ArmySummary(
            entity.Id, entity.SettlementId, domain.Mission.ToString().ToLowerInvariant(), atHome, supporting,
            HexPointResponse.From(position));
    }
}

/// <summary>
/// A guest (<see cref="ArmyMission.Support"/>) army as the host settlement
/// sees it (issue #40 phase 4 §5) — counts only, since the host sees
/// no route or provisions (it can only send the army home, via
/// <c>SendGuestArmyHome</c>); the owner's own view is the ordinary <see cref="ArmyResponse"/>
/// via <see cref="ArmySummary"/> on their own settlement's army list.
/// </summary>
public sealed record GuestArmySummary(
    Guid ArmyId, Guid? OwnerSettlementId, double TotalUpkeepPerHour, IReadOnlyList<ArmyUnitStackResponse> Stacks)
{
    public static GuestArmySummary From(ArmyEntity entity)
    {
        ArgumentNullException.ThrowIfNull(entity);

        var domain = entity.ToDomain();
        return new GuestArmySummary(
            entity.Id,
            entity.SettlementId,
            domain.TotalUpkeepPerHour,
            [.. domain.Stacks.Select(s => new ArmyUnitStackResponse(s.Type.ToWireName(), s.Count))]);
    }
}

/// <summary>A guest army with the host settlement it stands at, for a caller who owns several hosts.</summary>
public sealed record GuestArmyAtResponse(
    Guid HostSettlementId, Guid ArmyId, Guid? OwnerSettlementId, double TotalUpkeepPerHour, IReadOnlyList<ArmyUnitStackResponse> Stacks)
{
    public static GuestArmyAtResponse From(ArmyEntity entity)
    {
        ArgumentNullException.ThrowIfNull(entity);

        var summary = GuestArmySummary.From(entity);
        return new GuestArmyAtResponse(
            entity.TargetSettlementId!.Value, summary.ArmyId, summary.OwnerSettlementId, summary.TotalUpkeepPerHour, summary.Stacks);
    }
}

/// <summary>Everything the caller sees of armies in one world: all their own, the guests at their settlements, and foreign armies in sight.</summary>
public sealed record VisibleArmiesResponse(
    IReadOnlyList<ArmyResponse> Own, IReadOnlyList<GuestArmyAtResponse> Guests, IReadOnlyList<ForeignArmyResponse> Foreign);

public sealed record ResourceAmountsResponse(double Wood, double Stone, double Food, double Iron)
{
    public static ResourceAmountsResponse From(ResourceAmounts amounts) =>
        new(amounts.Wood, amounts.Stone, amounts.Food, amounts.Iron);
}

/// <param name="Lost">Every loss of the fight; <paramref name="VolleyLost"/> is the part the volley took.</param>
public sealed record BattleReportAttackerLineResponse(string Unit, int Sent, int Lost, int Survived, int VolleyLost = 0);

/// <param name="Lost">Every loss of the fight; <paramref name="VolleyLost"/> is the part the volley took.</param>
public sealed record BattleReportDefenderLineResponse(string Unit, int Lost, int Survived, int VolleyLost = 0);

/// <summary>The building-damage section of a battle report (issue #40 phase 5) — present only when catapult damage actually happened.</summary>
public sealed record BattleReportSiegeResponse(
    HexPointResponse TargetCoord, string TargetType, int LevelBefore, int LevelAfter, bool SettlementRazed)
{
    public static BattleReportSiegeResponse? From(BattleReportSiegeLine? siege) =>
        siege is null
            ? null
            : new BattleReportSiegeResponse(
                HexPointResponse.From(siege.TargetCoord), siege.TargetType.ToWireName(),
                siege.LevelBefore, siege.LevelAfter, siege.SettlementRazed);
}

/// <summary>The fight at sea of a fleet's attack: its ships against the defender's ships.</summary>
public sealed record BattleReportShipFightResponse(
    IReadOnlyList<BattleReportAttackerLineResponse> AttackerLines,
    IReadOnlyList<BattleReportDefenderLineResponse> DefenderLines,
    double AttackPower,
    double DefensePower,
    string Winner)
{
    public static BattleReportShipFightResponse? From(BattleReportShipFight? fight) =>
        fight is null
            ? null
            : new BattleReportShipFightResponse(
                [.. fight.AttackerLines.Select(l => new BattleReportAttackerLineResponse(l.Type.ToWireName(), l.Sent, l.Lost, l.Survived, l.VolleyLost))],
                [.. fight.DefenderLines.Select(l => new BattleReportDefenderLineResponse(l.Type.ToWireName(), l.Lost, l.Survived, l.VolleyLost))],
                fight.AttackPower,
                fight.DefensePower,
                fight.Winner.ToString().ToLowerInvariant());
}

/// <summary>A resolved battle (issue #40 phase 3), as read from either side's inbox.</summary>
/// <param name="Mission">
/// <c>"attack"</c> or <c>"raid"</c> (issue #40 phase 7) — which mission fought
/// this battle; see <see cref="Domain.Armies.ArmyMission.Raid"/>.
/// </param>
/// <param name="Winner">The whole attack's winner: <c>"attacker"</c> unless a fight was lost.</param>
/// <param name="AttackPower">The land fight's attack power (the only fight of a land army); zero when a fleet fought no land fight.</param>
/// <param name="AttackerVolleyPower">The attacker's ranged attack in the land fight's volley; zero without ranged units.</param>
/// <param name="DefenderVolleyPower">The defender's ranged attack in the land fight's volley; zero without ranged units.</param>
/// <param name="AttackerLines">The land fight's attacking side; empty when a fleet fought no land fight.</param>
/// <param name="Siege">The siege engines' building damage after a won land fight.</param>
/// <param name="ShipFight">The fight at sea of a fleet; <see langword="null"/> for a land army, a target without ships and older reports.</param>
/// <param name="Drowned">The passengers the surviving ships could not carry.</param>
/// <param name="FireShipsBurned">The Fire Ships burned by the fire damage.</param>
/// <param name="FireSiege">The Fire Ships' damage to a building in the water, if any burned.</param>
/// <param name="ViewerSide">
/// <c>"attacker"</c> or <c>"defender"</c>: the side the reading player fought on (a player's reports cover all their
/// settlements, so the side cannot be told from one settlement id); <see langword="null"/> when the reader fought neither.
/// </param>
public sealed record BattleReportResponse(
    Guid Id,
    DateTimeOffset OccurredAt,
    Guid AttackerArmyId,
    Guid AttackerSettlementId,
    Guid DefenderSettlementId,
    string Mission,
    string Winner,
    double AttackPower,
    double DefensePower,
    double AttackerVolleyPower,
    double DefenderVolleyPower,
    int Seed,
    ResourceAmountsResponse LootTaken,
    IReadOnlyList<BattleReportAttackerLineResponse> AttackerLines,
    IReadOnlyList<BattleReportDefenderLineResponse> DefenderLines,
    BattleReportSiegeResponse? Siege,
    BattleReportShipFightResponse? ShipFight,
    IReadOnlyList<ArmyUnitStackResponse> Drowned,
    int FireShipsBurned,
    BattleReportSiegeResponse? FireSiege,
    string? ViewerSide = null,
    bool Read = false)
{
    /// <param name="entity">The stored report.</param>
    /// <param name="viewerOwnerId">The reading player; <see cref="ViewerSide"/> is the side that player fought on.</param>
    public static BattleReportResponse From(BattleReportEntity entity, string? viewerOwnerId = null)
    {
        ArgumentNullException.ThrowIfNull(entity);

        var side = viewerOwnerId is null ? null
            : viewerOwnerId == entity.AttackerOwnerId ? "attacker"
            : viewerOwnerId == entity.DefenderOwnerId ? "defender"
            : null;
        var read = side switch
        {
            "attacker" => entity.AttackerReadAt is not null,
            "defender" => entity.DefenderReadAt is not null,
            _ => false,
        };
        return From(entity.ToDomain()) with { ViewerSide = side, Read = read };
    }

    public static BattleReportResponse From(BattleReport domain)
    {
        ArgumentNullException.ThrowIfNull(domain);

        return new BattleReportResponse(
            domain.Id,
            domain.OccurredAt,
            domain.AttackerArmyId,
            domain.AttackerSettlementId,
            domain.DefenderSettlementId,
            domain.WasRaid ? "raid" : "attack",
            domain.Winner.ToString().ToLowerInvariant(),
            domain.AttackPower,
            domain.DefensePower,
            domain.AttackerVolleyPower,
            domain.DefenderVolleyPower,
            domain.Seed,
            ResourceAmountsResponse.From(domain.LootTaken),
            [.. domain.AttackerLines.Select(l => new BattleReportAttackerLineResponse(l.Type.ToWireName(), l.Sent, l.Lost, l.Survived, l.VolleyLost))],
            [.. domain.DefenderLines.Select(l => new BattleReportDefenderLineResponse(l.Type.ToWireName(), l.Lost, l.Survived, l.VolleyLost))],
            BattleReportSiegeResponse.From(domain.Siege),
            BattleReportShipFightResponse.From(domain.ShipFight),
            [.. domain.Drowned.Select(d => new ArmyUnitStackResponse(d.Type.ToWireName(), d.Count))],
            domain.FireShipsBurned,
            BattleReportSiegeResponse.From(domain.FireSiege));
    }
}

/// <param name="VolleyCount">On a loss line: the part of <paramref name="Count"/> the volley took.</param>
public sealed record FieldBattleReportLineResponse(string Side, bool IsLoss, string Unit, int Count, int VolleyCount = 0)
{
    public static FieldBattleReportLineResponse From(FieldBattleReportLineEntity line) =>
        new(line.Side.ToString().ToLowerInvariant(), line.IsLoss, line.UnitType.ToWireName(), line.Count, line.VolleyCount);
}

/// <summary>
/// A resolved in-flight interception (issue #206), as read from either side's
/// inbox — the army-vs-army sibling of <see cref="BattleReportResponse"/>. No
/// siege section (nobody was besieging anybody) and no attacker/defender
/// asymmetry baked into the shape: <c>SideAWasDefending</c>/<c>SideBWasDefending</c>
/// instead say whether that side happened to be standing on its own claimed
/// territory when the fight was resolved as asymmetric.
/// </summary>
public sealed record FieldBattleReportResponse(
    Guid Id,
    DateTimeOffset OccurredAt,
    HexPointResponse Hex,
    Guid SideAArmyId,
    Guid SideASettlementId,
    string? SideAName,
    string? SideAOwnerName,
    Guid SideBArmyId,
    Guid SideBSettlementId,
    string? SideBName,
    string? SideBOwnerName,
    string Winner,
    double SideAPower,
    double SideBPower,
    double SideAVolleyPower,
    double SideBVolleyPower,
    bool SideAWasDefending,
    bool SideBWasDefending,
    int Seed,
    ResourceAmountsResponse LootTaken,
    IReadOnlyList<FieldBattleReportLineResponse> Lines,
    string? ViewerSide = null,
    bool Read = false)
{
    /// <param name="names">Settlement/owner names by settlement id (<c>FieldBattleReportService.GetSideNamesAsync</c>); a side whose settlement is gone has null names.</param>
    /// <param name="viewerOwnerId">The reading player; <see cref="ViewerSide"/> is the side (<c>"sidea"</c>/<c>"sideb"</c>) that player fought on, null when neither.</param>
    public static FieldBattleReportResponse From(
        FieldBattleReportEntity entity, IReadOnlyDictionary<Guid, FieldBattleSideName> names, string? viewerOwnerId = null)
    {
        ArgumentNullException.ThrowIfNull(entity);
        ArgumentNullException.ThrowIfNull(names);

        names.TryGetValue(entity.SideASettlementId, out var a);
        names.TryGetValue(entity.SideBSettlementId, out var b);

        return new FieldBattleReportResponse(
            entity.Id,
            entity.OccurredAt,
            new HexPointResponse(entity.HexQ, entity.HexR),
            entity.SideAArmyId,
            entity.SideASettlementId,
            a?.SettlementName,
            a?.OwnerName,
            entity.SideBArmyId,
            entity.SideBSettlementId,
            b?.SettlementName,
            b?.OwnerName,
            ((FieldBattleWinner)entity.Winner).ToString().ToLowerInvariant(),
            entity.SideAPower,
            entity.SideBPower,
            entity.SideAVolleyPower,
            entity.SideBVolleyPower,
            entity.SideAWasDefending,
            entity.SideBWasDefending,
            entity.Seed,
            new ResourceAmountsResponse(entity.LootWood, entity.LootStone, entity.LootFood, entity.LootIron),
            [.. entity.Lines.Select(FieldBattleReportLineResponse.From)],
            viewerOwnerId is null ? null
                : viewerOwnerId == entity.SideAOwnerId ? "sidea"
                : viewerOwnerId == entity.SideBOwnerId ? "sideb"
                : null,
            viewerOwnerId is not null
                && (viewerOwnerId == entity.SideAOwnerId ? entity.SideAReadAt
                    : viewerOwnerId == entity.SideBOwnerId ? entity.SideBReadAt
                    : null) is not null);
    }
}

/// <summary>The camp a <see cref="CampReportResponse"/> was fought at.</summary>
public sealed record CampReportCampResponse(int Q, int R, string Family, int EffectiveLevel);

/// <summary>One unit type's sent/lost counts on the player's side of a camp fight.</summary>
public sealed record CampReportUnitLineResponse(string Type, int Sent, int Lost);

/// <summary>One beast tier's count before a camp fight and how many died.</summary>
/// <param name="Lost">Every beast of the tier that died; <paramref name="VolleyLost"/> is the part the army's volley killed.</param>
public sealed record CampReportBeastLineResponse(string Tier, int Before, int Lost, int VolleyLost = 0);

/// <summary>
/// A camp fight (hunt, ambush or tower attack), as read from the player's settlement inbox — see
/// <c>docs/design/wildlife-camps.md</c>, "Reports".
/// </summary>
/// <param name="Kind"><c>"hunt"</c>, <c>"ambush"</c> or <c>"tower"</c>.</param>
/// <param name="Winner"><c>"army"</c> (the player's side) or <c>"camp"</c>.</param>
/// <param name="ArmyId">The army that fought; null when none did (a tower with no defenders).</param>
/// <param name="Tower">The tower's hex for a <c>"tower"</c> report.</param>
public sealed record CampReportResponse(
    Guid Id,
    string Kind,
    DateTimeOffset OccurredAt,
    CampReportCampResponse Camp,
    Guid SettlementId,
    Guid? ArmyId,
    string Winner,
    double ArmyPower,
    double CampPower,
    double ArmyVolleyPower,
    IReadOnlyList<CampReportUnitLineResponse> Units,
    IReadOnlyList<CampReportBeastLineResponse> Beasts,
    ResourceAmountsResponse Loot,
    bool CampCleared,
    HexPointResponse? Tower,
    bool TowerBurned,
    bool Read = false)
{
    public static CampReportResponse From(CampReportEntity entity)
    {
        ArgumentNullException.ThrowIfNull(entity);

        var report = entity.ToDomain();
        return new CampReportResponse(
            report.Id,
            report.Kind.ToString().ToLowerInvariant(),
            report.OccurredAt,
            new CampReportCampResponse(report.CampCoord.Q, report.CampCoord.R, report.Family, report.EffectiveLevel),
            report.SettlementId,
            report.ArmyId,
            report.Winner == CampFightWinner.Army ? "army" : "camp",
            report.ArmyPower,
            report.CampPower,
            report.ArmyVolleyPower,
            [.. report.UnitLines.Select(l => new CampReportUnitLineResponse(l.Type.ToWireName(), l.Sent, l.Lost))],
            [.. report.BeastLines.Select(l => new CampReportBeastLineResponse(l.Tier.ToWireName(), l.Before, l.Lost, l.VolleyLost))],
            ResourceAmountsResponse.From(report.Loot),
            report.CampCleared,
            report.TowerCoord is { } tower ? HexPointResponse.From(tower) : null,
            report.TowerBurned,
            entity.ReadAt is not null);
    }
}

/// <summary>
/// The stretch of a foreign army's route its viewer may see (<c>docs/design/map-fog-v2.md</c> §1g), rebased to start at the hex the marker
/// last passed: same fields and meaning as <see cref="MovementResponse"/> for that stretch alone, with no return route.
/// </summary>
public sealed record ForeignMovementResponse(
    DateTimeOffset DepartedAt,
    IReadOnlyList<HexPointResponse> Path,
    IReadOnlyList<double> CumulativeHours,
    IReadOnlyList<double> EdgeHours,
    DateTimeOffset ArrivesAt);

/// <summary>
/// A marching army of another player inside the viewer's sight. Deliberately nothing but identity (to colour by: its home, and
/// <paramref name="Relation"/>, how its owner stands to the viewer, <see cref="SettlementRelations"/>, so an army without a home
/// wears its owner's colour too; never the owner's ids, an anonymous owner id is that player's credential), kind of marker and where
/// it is going next, and its exact unit stacks (<paramref name="Stacks"/>, as for the viewer's own armies): no mission, target or provisions.
/// </summary>
/// <param name="VisionRadius">
/// How far the army sees, for the viewer's live fog layer. Only for an army whose owner shares vision with the viewer (a guildmate,
/// <c>docs/design/map-fog-v2.md</c> §1a); null otherwise, so a rival's radius never leaks.
/// </param>
public sealed record ForeignArmyResponse(
    Guid Id,
    Guid? SettlementId,
    string Relation,
    bool IsFleet,
    HexPointResponse Position,
    ForeignMovementResponse Movement,
    IReadOnlyList<ArmyUnitStackResponse> Stacks,
    int? VisionRadius = null)
{
    public static ForeignArmyResponse From(ForeignArmy army, string relation) => new(
        army.Id,
        army.SettlementId,
        relation,
        army.IsFleet,
        HexPointResponse.From(army.Position),
        new ForeignMovementResponse(
            army.Stretch.DepartedAt,
            [.. army.Stretch.Path.Select(HexPointResponse.From)],
            [.. army.Stretch.CumulativeHours],
            [.. army.Stretch.EdgeHours],
            army.Stretch.ArrivesAt),
        [.. army.Stacks.Select(s => new ArmyUnitStackResponse(s.Type.ToWireName(), s.Count))],
        army.SharedVisionRadius);
}

/// <summary>One unit type's count in an army report.</summary>
public sealed record ArmyReportUnitLineResponse(string Type, int Count);

/// <summary>
/// An army report, as read from the player's inbox (it belongs to the player, not to a settlement).
/// </summary>
/// <param name="Kind"><c>"stuck"</c>, <c>"starved"</c> or <c>"fleetstuck"</c>.</param>
/// <param name="Hex">Where the army stood.</param>
/// <param name="Mission">The army's mission when it happened, as the army responses name it.</param>
/// <param name="Units">The troops lost for <c>"starved"</c>, the troops in the army for <c>"stuck"</c> and <c>"fleetstuck"</c>.</param>
public sealed record ArmyReportResponse(
    Guid Id,
    string Kind,
    DateTimeOffset OccurredAt,
    Guid ArmyId,
    HexPointResponse Hex,
    string Mission,
    IReadOnlyList<ArmyReportUnitLineResponse> Units,
    bool Read = false)
{
    public static ArmyReportResponse From(ArmyReportEntity entity)
    {
        ArgumentNullException.ThrowIfNull(entity);

        return new ArmyReportResponse(
            entity.Id,
            ((ArmyReportKind)entity.Kind).ToString().ToLowerInvariant(),
            entity.OccurredAt,
            entity.ArmyId,
            new HexPointResponse(entity.Q, entity.R),
            ((ArmyMission)entity.Mission).ToString().ToLowerInvariant(),
            [.. entity.UnitLines.OrderBy(l => l.UnitType).Select(l => new ArmyReportUnitLineResponse(l.UnitType.ToWireName(), l.Count))],
            entity.ReadAt is not null);
    }
}
