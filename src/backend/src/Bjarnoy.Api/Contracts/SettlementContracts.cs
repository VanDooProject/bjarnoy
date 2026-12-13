using System.ComponentModel.DataAnnotations;
using Bjarnoy.Domain.Buildings;
using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Settlers;
using Bjarnoy.Domain.Shrines;
using Bjarnoy.Domain.Units;
using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Persistence;
using Bjarnoy.Infrastructure.Players;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Contracts;

/// <param name="OwnerId">
/// A stable id for the player founding this settlement (a client-generated
/// local id today; a real account id once auth exists). Used to refuse a
/// second settlement for the same player in the same world — see
/// <see cref="Bjarnoy.Infrastructure.Services.FoundingRejection.AlreadyFounded"/>.
/// Unrelated to <c>OwnerName</c>, which is just the display name shown on
/// the map and can collide between players.
/// </param>
public sealed record FoundSettlementRequest(
    [property: Required] Guid IslandId,
    int Q,
    int R,
    [property: Required, MinLength(2), MaxLength(100)] string Name,
    [property: Required, MinLength(2), MaxLength(100)] string OwnerName,
    [property: Required, MinLength(1), MaxLength(200)] string OwnerId);

/// <param name="Name">The new display name; trimmed server-side, 2-100 characters after trimming.</param>
public sealed record RenameSettlementRequest(
    [property: Required, MinLength(2), MaxLength(100)] string Name);

/// <param name="Q">The hex whose building loses one level.</param>
public sealed record RazeBuildingRequest(int Q, int R);

public sealed record QueueBuildRequest(
    [property: Required] string Building,
    int Q,
    int R);

/// <param name="Q">The hex a shrine stands on, to slot this rune into.</param>
public sealed record SlotRuneRequest(int Q, int R);

/// <param name="Q">The building the order is placed from (the one whose window the player is in).</param>
/// <param name="R">See <paramref name="Q"/>.</param>
/// <param name="Split">"here" (default), "evenly" or "fastest" (premium).</param>
public sealed record TrainUnitsRequest(
    [property: Required] string Unit,
    [property: Range(1, int.MaxValue)] int Count,
    int Q,
    int R,
    string Split = "here");

/// <summary>The parts one train request was split into, one per building that got units.</summary>
public sealed record TrainUnitsResponse(IReadOnlyList<TrainingOrderResponse> Orders);

/// <param name="Stock">Whole units, as a player sees them.</param>
/// <param name="RatePerHour">
/// Production per hour. Zero on every resource while the world is paused would
/// be misleading, so this is the rate the settlement <em>has</em>; whether it is
/// currently accruing is <c>world.running</c>.
/// </param>
/// <param name="Reserved">
/// Earmarked for the premium waiting queue (issue #158 stage 1c) — still
/// physically sitting in <see cref="Stock"/> (still raidable, still counted
/// against <see cref="Capacity"/>), but unspendable on anything voluntary:
/// another build, training, trade, dispatch provisions, a guild fee. Lives
/// here, not under construction, because every one of those other panels has
/// to respect it too.
/// </param>
/// <param name="Available"><see cref="Stock"/> minus <see cref="Reserved"/>, floored at zero — what a client should actually offer the player to spend.</param>
public sealed record ResourcesResponse(
    ResourceLine Stock,
    ResourceLine RatePerHour,
    ResourceLine Capacity,
    ResourceLine Reserved,
    ResourceLine Available)
{
    public static ResourcesResponse From(
        ResourceAmounts stock, ResourceAmounts rate, ResourceAmounts capacity, ResourceAmounts reserved, ResourceAmounts available) =>
        new(
            ResourceLine.From(stock.Floor()),
            ResourceLine.From(rate),
            ResourceLine.From(capacity),
            ResourceLine.From(reserved.Floor()),
            ResourceLine.From(available.Floor()));
}

public sealed record ResourceLine(double Wood, double Stone, double Food, double Iron)
{
    public static ResourceLine From(ResourceAmounts a) => new(a.Wood, a.Stone, a.Food, a.Iron);
}

/// <param name="Orientation">
/// Which art-pack rotation to render the building with — set only for a
/// building whose art has a fixed connection to something around it (today,
/// the fishing hut's dock, which must face this settlement's own shore
/// rather than the coastal-water hex's generic, ownerless orientation). Null
/// for anything else; the tile's own <c>orientation</c> from
/// <c>GET /worlds/{id}/tiles</c> covers it.
/// </param>
/// <param name="OutsideRealmSince">
/// Game instant the building's hex stopped being inside the player's realm (<c>docs/design/economy.md</c> section 5,
/// "Buildings outside the realm decay"): from then on it has no function and loses levels. Null while it is inside.
/// </param>
/// <param name="NextLevelLossInSeconds">
/// Seconds until the building loses its next level while it stays outside the realm
/// (<see cref="OutsideRealmSince"/> plus <see cref="BuildingCatalogue.DecayInterval(BuildingType, double)"/> at the world speed, which the server advances by
/// every level lost). Null while the building is inside, while the world's clock is frozen, and in a rival's fog-gated view.
/// </param>
public sealed record PlacedBuildingResponse(
    int Q, int R, string Type, int Level, string? Orientation = null,
    DateTimeOffset? OutsideRealmSince = null, double? NextLevelLossInSeconds = null)
{
    /// <summary>The response for a stored building, with the realm decay fields filled from it.</summary>
    /// <param name="gameNow">The settlement's game time now, for <see cref="NextLevelLossInSeconds"/>; null leaves that out.</param>
    public static PlacedBuildingResponse From(
        PlacedBuilding b, string? orientation = null, DateTimeOffset? gameNow = null, bool freezesTime = false,
        double speedFactor = 1.0) => new(
        b.Coord.Q, b.Coord.R, b.Type.ToWireName(), b.Level, orientation, b.OutsideRealmSince,
        b.OutsideRealmSince is { } since && gameNow is { } now && !freezesTime
            ? Math.Max(0, (since + BuildingCatalogue.DecayInterval(b.Type, speedFactor) - now).TotalSeconds)
            : null);
}

/// <param name="State">
/// <c>"building"</c> while under construction, <c>"waiting"</c> while queued
/// behind a full set of construction slots (issue #158) — the premium
/// waiting queue.
/// </param>
/// <param name="SlotCost">
/// How many construction slots this order occupies once building — 90 % of the
/// slots the settlement currently has (rounded down), for a Longhouse upgrade
/// (<c>OccupiesMostSlots</c>); otherwise the catalogue's per-order
/// <c>SlotCost</c> (1 for everything today).
/// </param>
/// <param name="Kind">
/// <c>"build"</c> for an order that builds a level, <c>"raze"</c> for one that razes a level: then
/// <c>TargetLevel</c> is the level the building is left at (0 = removed) and <c>SlotCost</c> is that of the razed level.
/// </param>
/// <param name="CompletesAtGameTime">
/// <see langword="null"/> for a waiting order — it has not started, so there
/// is no real completion instant yet, only <see cref="TotalSeconds"/>'s
/// estimate.
/// </param>
/// <param name="CompletesInSeconds">
/// Remaining game time. Null while the world is frozen (the countdown is
/// suspended rather than merely postponed) or while the order is still
/// waiting for a slot.
/// </param>
/// <param name="TotalSeconds">
/// The order's full build duration (from <c>StartedAt</c> to
/// <c>CompletesAt</c>) for a started order, so the client can compute
/// progress as an absolute fraction of the whole order instead of relative
/// to whenever it last polled — see issue #99. For a still-waiting order this
/// is an <em>estimate</em> — the catalogue's base duration at the world's
/// current speed factor — since the real duration is only decided at
/// promotion, whatever the speed factor is then.
/// </param>
public sealed record BuildOrderResponse(
    Guid Id,
    int Q,
    int R,
    string Building,
    int TargetLevel,
    string State,
    int SlotCost,
    DateTimeOffset? CompletesAtGameTime,
    double? CompletesInSeconds,
    double TotalSeconds,
    string Kind);

public sealed record UnitStackResponse(string Unit, int Count);

/// <param name="SlottedAtQ">
/// The shrine hex this rune is slotted into, or <see langword="null"/> if it
/// is sitting unslotted in storage (issue #53). <see cref="SlottedAtR"/> is
/// always set alongside it.
/// </param>
public sealed record RuneInstanceResponse(
    Guid Id, string Type, string Rarity, int? SlottedAtQ, int? SlottedAtR);

/// <param name="CompletedCount">
/// How many units of the batch are done so far. Each finished unit has
/// already joined the garrison (see <c>TrainingOrder</c>'s remarks).
/// </param>
/// <param name="CompletesInSeconds">
/// Remaining game time until the last unit in the batch finishes. Null while
/// the world is frozen — same reasoning as <see cref="BuildOrderResponse"/>.
/// </param>
/// <param name="TotalSeconds">
/// The batch's full duration (<c>PerUnitDuration * Count</c>), for the same
/// absolute-progress reason as <see cref="BuildOrderResponse.TotalSeconds"/>.
/// </param>
/// <param name="Q">The building that trains this part (hex Q).</param>
/// <param name="R">The building that trains this part (hex R).</param>
/// <param name="StartsAtGameTime">When the first unit starts; later than now while the building trains earlier parts.</param>
/// <param name="StartsInSeconds">Game time until the part starts: 0 once started, null while the world is frozen.</param>
public sealed record TrainingOrderResponse(
    Guid Id,
    string Unit,
    int Count,
    int CompletedCount,
    DateTimeOffset CompletesAtGameTime,
    double? CompletesInSeconds,
    double TotalSeconds,
    int Q,
    int R,
    DateTimeOffset StartsAtGameTime,
    double? StartsInSeconds)
{
    public static TrainingOrderResponse From(TrainingOrder o, GameClock clock, DateTimeOffset gameNow) => new(
        o.Id,
        o.UnitType.ToWireName(),
        o.Count,
        o.CompletedCount(gameNow),
        o.CompletesAt,
        clock.FreezesTime ? null : o.RemainingAt(gameNow).TotalSeconds,
        o.PerUnitDuration.TotalSeconds * o.Count,
        o.BuildingCoord.Q,
        o.BuildingCoord.R,
        o.StartedAt,
        clock.FreezesTime ? null : Math.Max(0, (o.StartedAt - gameNow).TotalSeconds));
}

/// <param name="MaxWaitingOrders">
/// Zero means the account has no premium and no extra queue slots, so it cannot wait behind full slots. Non-zero
/// (<c>Settlement.MaxWaitingOrdersFor</c>: premium gives the construction slots, at least 3; extra queue slots
/// an admin granted add on top, with or without premium) means the player can queue behind a full set of slots.
/// </param>
/// <param name="MaxOrdersPerHex">
/// Always 1 today (<c>Settlement.DefaultMaxOrdersPerHex</c>) — the same
/// "read the cap off the response" trick as <see cref="MaxWaitingOrders"/>,
/// this time for the stage 1d per-hex stacking tier once it exists.
/// </param>
/// <param name="TowerLimit">
/// How many towers the realm may hold: the settlement's own limit, or for a linked realm the members' limits added up. The same for
/// every member.
/// </param>
/// <param name="TowersHeld">
/// The towers counting against <paramref name="TowerLimit"/> (connected standing plus queued, the whole linked realm's): the number a
/// new tower is checked against.
/// </param>
public sealed record ConstructionResponse(
    int Slots, int SlotsUsed, int MaxWaitingOrders, int WaitingOrders, int MaxOrdersPerHex, int TowerLimit, int TowersHeld);

/// <summary>A Town Square feast in progress (economy.md section 6).</summary>
/// <param name="EndsAtGameTime">When the feast ends and grants its renown.</param>
/// <param name="EndsInSeconds">Null while the world's clock is frozen.</param>
/// <param name="RenownGain">Renown the account gains when it ends.</param>
public sealed record FeastResponse(
    DateTimeOffset StartedAtGameTime,
    DateTimeOffset EndsAtGameTime,
    double? EndsInSeconds,
    double RenownGain)
{
    public static FeastResponse From(Feast feast, GameClock clock, DateTimeOffset gameNow) => new(
        feast.StartedAt,
        feast.EndsAt,
        clock.FreezesTime ? null : Math.Max(0, (feast.EndsAt - gameNow).TotalSeconds),
        feast.RenownGain);
}

/// <summary>What holding a feast here would cost and grant, at the standing Town Square's level.</summary>
public sealed record FeastOfferResponse(
    int TownSquareLevel,
    ResourceLine Cost,
    double DurationSeconds,
    double RenownGain);

/// <summary>An onboarding quest and where this settlement stands on it (economy.md section 7).</summary>
/// <param name="Id">The quest's stable id (for example <c>longhouse2</c>).</param>
/// <param name="Completed">Whether its condition is met right now.</param>
/// <param name="Claimed">Whether its reward was already claimed.</param>
/// <param name="Reward">Wood, stone and food paid on claim (clamped to storage).</param>
/// <param name="Progress">Where the settlement stands toward the goal, or null for a quest without a counted goal.</param>
public sealed record QuestResponse(
    string Id, bool Completed, bool Claimed, ResourceLine Reward, QuestProgressResponse? Progress = null, int PremiumDays = 0);

/// <summary>Counted progress toward a quest: <paramref name="Current"/> of <paramref name="Target"/> (never above the target).</summary>
public sealed record QuestProgressResponse(int Current, int Target);

/// <param name="Name">The linked realm's name: the oldest member's (<c>docs/design/economy.md</c> section 5, "A linked group is one realm").</param>
/// <param name="Resources">
/// The linked realm's pooled stock, rates and capacity; <see cref="Construction"/> its slots added up. Both are the same for every member.
/// </param>
/// <param name="Buildings">
/// The oldest member's read: every building of every member of the linked realm. A newer member's read: its own.
/// </param>
/// <param name="Queue">The oldest member's read: the members' build orders in one FIFO order. A newer member's read: its own.</param>
/// <param name="Realm">
/// The owner's read only: every settlement of the realm this settlement belongs to (itself first), each with its
/// connected claim discs. Lists only the caller's own settlements, never another player's.
/// </param>
/// <param name="RealmId">The oldest member of the linked realm this settlement belongs to (itself when it is the oldest or stands alone). A client showing a newer member redirects to it.</param>
/// <param name="LinkedMemberIds">Every settlement of the linked realm, this one included, oldest first. Just this settlement when it stands alone.</param>
public sealed record SettlementResponse(
    Guid Id,
    Guid WorldId,
    Guid IslandId,
    string Name,
    string OwnerName,
    int Q,
    int R,
    int LonghouseLevel,
    int ClaimRadius,
    ResourcesResponse Resources,
    ConstructionResponse Construction,
    IReadOnlyList<PlacedBuildingResponse> Buildings,
    IReadOnlyList<BuildOrderResponse> Queue,
    IReadOnlyList<UnitStackResponse> Garrison,
    IReadOnlyList<GarrisonSpotResponse> GarrisonSpots,
    IReadOnlyList<TrainingOrderResponse> TrainingQueue,
    IReadOnlyList<RuneInstanceResponse> Runes,
    FeastResponse? Feast,
    FeastOfferResponse? NextFeast,
    IReadOnlyList<QuestResponse> Quests,
    WorldClockResponse World,
    IReadOnlyList<RealmMemberResponse> Realm,
    Guid RealmId,
    IReadOnlyList<Guid> LinkedMemberIds)
{
    /// <summary>
    /// The owner's read for a settlement that was just changed (<paramref name="entity"/>, tracked in <paramref name="db"/>): loads its
    /// linked group settled to <paramref name="gameNow"/> and builds the response. Every owner-facing settlement response goes through
    /// <see cref="Build"/>.
    /// </summary>
    public static async Task<SettlementResponse> ForOwnerAsync(
        WorldDbContext db, IPlayerDirectory players, SettlementEntity entity, GameClock clock, DateTimeOffset gameNow, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(entity);

        var session = await new LinkedGroupLoader(db, TimeProvider.System, players, new WorldClaims(db)).LoadAsync(entity.Id, gameNow, ct: ct).ConfigureAwait(false)
            ?? throw new InvalidOperationException($"Settlement {entity.Id} no longer exists.");
        return Build(session, entity.Id, clock, gameNow);
    }

    /// <summary>
    /// The owner's read of <paramref name="id"/> from its already settled linked group: the realm's pooled stock and slots, the oldest
    /// member's view of the whole group (its name, the union of the buildings, the merged queue), a newer member's own buildings and queue.
    /// </summary>
    public static SettlementResponse Build(
        LinkedGroupSession session, Guid id, GameClock clock, DateTimeOffset gameNow)
    {
        ArgumentNullException.ThrowIfNull(session);

        var store = session.Store;
        var entity = session.EntityOf(id);
        var realmId = store.RealmIdOf(id);
        var component = store.ComponentOf(id);
        var domain = session.View(id);

        // Garrison, training, feast, quests and runes stay the member's own; the group view only widens buildings and queue.
        var shown = realmId == id ? component : [id];
        var members = shown.Select(m => (Entity: session.EntityOf(m), Domain: store.Outcome(m).Settlement)).ToList();

        var speedFactor = session.SpeedFactor;
        var maxWaitingOrders = session.Owner?.MaxWaitingOrdersFor(domain, TimeProvider.System.GetUtcNow()) ?? 0;

        // Only a fishing hut needs its own orientation (see PlacedBuildingResponse), read off its own member's shore.
        string? OrientationFor(SettlementEntity member, BuildingType type, HexCoord coord) =>
            type == BuildingType.FishingHut
                ? session.Sampler.FishingHutOrientation(coord, new HexCoord(member.CentreQ, member.CentreR)).ToWireName()
                : null;

        // Component order is oldest first and the sort is stable, so equal queue times keep the older member first.
        var queue = members.SelectMany(m => m.Domain.Queue).OrderBy(o => o.QueuedAt).ToList();

        return new SettlementResponse(
            entity.Id,
            entity.WorldId,
            entity.IslandId,
            session.EntityOf(realmId).Name,
            entity.OwnerName,
            entity.CentreQ,
            entity.CentreR,
            domain.LonghouseLevel,
            domain.ClaimRadius,
            ResourcesResponse.From(
                domain.Resources.At(gameNow),
                domain.Resources.RatePerHour,
                domain.Resources.Capacity,
                domain.ReservedResources,
                domain.AvailableResources(gameNow)),
            new ConstructionResponse(
                domain.ConstructionSlots,
                domain.UsedSlots,
                maxWaitingOrders,
                domain.GroupWaitingOrders.Count(),
                Settlement.DefaultMaxOrdersPerHex,
                domain.TowerLimit,
                domain.TowersHeld(store.Realm)),
            [.. members.SelectMany(m => m.Domain.Buildings.Select(b =>
                PlacedBuildingResponse.From(b, OrientationFor(m.Entity, b.Type, b.Coord), gameNow, clock.FreezesTime, speedFactor)))],
            [.. queue.Select(o => new BuildOrderResponse(
                o.Id,
                o.Coord.Q,
                o.Coord.R,
                o.Type.ToWireName(),
                o.TargetLevel,
                o.IsWaiting ? "waiting" : "building",
                BuildingCatalogue.Get(o.Type, o.LevelInWork).OccupiesMostSlots
                    ? Settlement.LonghouseSlotCost(domain.ConstructionSlots)
                    : BuildingCatalogue.Get(o.Type, o.LevelInWork).SlotCost,
                o.CompletesAt,
                (clock.FreezesTime || o.IsWaiting) ? null : o.RemainingAt(gameNow).TotalSeconds,
                o.IsWaiting
                    ? o.BaseDuration.TotalSeconds * domain.BuildTimeFactor / speedFactor
                    : (o.CompletesAt!.Value - o.StartedAt!.Value).TotalSeconds,
                o.Kind.ToWireName()))],
            [.. domain.Garrison.Select(g => new UnitStackResponse(g.Type.ToWireName(), g.Count))],
            [.. domain.GarrisonSpots.Select(spot => new GarrisonSpotResponse(
                spot.Kind.ToWireName(),
                spot.Coord.Q,
                spot.Coord.R,
                [.. spot.Stacks.Select(g => new UnitStackResponse(g.Type.ToWireName(), g.Count))],
                [.. session.GuestStacksAt(id, spot.Coord).Select(g => new UnitStackResponse(g.Type.ToWireName(), g.Count))],
                spot.HoldsLand,
                spot.HoldsShips))],
            [.. domain.TrainingQueue.Select(o => TrainingOrderResponse.From(o, clock, gameNow))],
            [.. domain.Runes.Select(r => new RuneInstanceResponse(
                r.Id, r.Type.ToWireName(), r.Rarity.ToWireName(), r.SlottedAt?.Q, r.SlottedAt?.R))],
            domain.Feast is { } feast && !feast.IsComplete(gameNow) ? FeastResponse.From(feast, clock, gameNow) : null,
            domain.TownSquareLevel > 0
                ? new FeastOfferResponse(
                    domain.TownSquareLevel,
                    ResourceLine.From(Feasts.CostFor(domain.TownSquareLevel)),
                    Feasts.Duration.TotalSeconds / speedFactor,
                    Feasts.RenownFor(domain.TownSquareLevel))
                : null,
            // Quests are enabled on the player's first settlement only (economy.md section 7).
            [.. Bjarnoy.Domain.Settlers.Quests.For(domain).Where(_ => id == session.FirstSettlementId).Select(q => new QuestResponse(
                q.Id, q.IsCompleted(domain), domain.HasClaimed(q), ResourceLine.From(q.Reward),
                q.Progress?.Invoke(domain) is { } p ? new QuestProgressResponse(p.Current, p.Target) : null,
                q.PremiumDays))],
            WorldClockResponse.From(clock, gameNow),
            [.. store.Realm.SettlementIds
                .OrderBy(other => other == entity.Id ? 0 : 1)
                .Select(other => new RealmMemberResponse(
                    other,
                    [.. store.Realm.DiscsOf(other).Select(d => new ClaimDiscResponse(d.Centre.Q, d.Centre.R, d.Radius))],
                    HexRunResponse.From(store.Realm.HeldHexesOf(other))))],
            realmId,
            [.. component]);
    }
}

/// <summary>
/// One garrison spot of a settlement: its longhouse hex, a tower or a dock (empty ones included).
/// </summary>
/// <param name="Kind"><c>"longhouse"</c>, <c>"tower"</c> or <c>"dock"</c>.</param>
/// <param name="Stacks">The settlement's own units standing here.</param>
/// <param name="Guests">The units of supporting armies standing here, pooled by type.</param>
/// <param name="HoldsLand">Whether land units may stand here.</param>
/// <param name="HoldsShips">Whether ships may stand here.</param>
public sealed record GarrisonSpotResponse(
    string Kind, int Q, int R, IReadOnlyList<UnitStackResponse> Stacks, IReadOnlyList<UnitStackResponse> Guests, bool HoldsLand, bool HoldsShips);

/// <summary>One connected claim disc: a longhouse's or a connected tower's centre and claim radius.</summary>
public sealed record ClaimDiscResponse(int Q, int R, int Radius);

/// <summary>One settlement of the owner's realm and the connected claim discs it contributes (longhouse disc first).</summary>
/// <param name="SettlementId">The settlement.</param>
/// <param name="Discs">Its connected claim discs (vision and previews), longhouse disc first.</param>
/// <param name="Held">The hexes it holds (<c>docs/tech/realm-claims.md</c>): the part of its discs the realm owns under the first-claim rule.</param>
public sealed record RealmMemberResponse(Guid SettlementId, IReadOnlyList<ClaimDiscResponse> Discs, IReadOnlyList<HexRunResponse> Held);

/// <param name="Running">Whether game time is advancing.</param>
/// <param name="AcceptsCommands">Whether new actions are being taken.</param>
public sealed record WorldClockResponse(
    string State,
    bool Running,
    bool AcceptsCommands,
    DateTimeOffset GameTime)
{
    public static WorldClockResponse From(GameClock clock, DateTimeOffset gameNow) => new(
        clock.State.ToString().ToLowerInvariant(),
        !clock.FreezesTime,
        clock.AllowsCommands,
        gameNow);
}

/// <summary>
/// Another building the settlement must already have standing, at
/// <paramref name="Level"/> or higher, before this one may be placed.
/// </summary>
/// <param name="Soil">
/// <c>wheat</c> or <c>pumpkin</c> when the prerequisite applies only on islands of that soil; null when it applies everywhere.
/// </param>
public sealed record BuildingPrerequisiteResponse(string Type, int Level, string? Soil = null);

/// <param name="AllowedTerrain">
/// Empty both for "any land" and for a <paramref name="RequiresCoastalWater"/>
/// building — check that flag first; it means <em>land</em> terrain plays no
/// part in this building's placement at all, not "anywhere."
/// </param>
/// <param name="AlsoOnCoastalWater">
/// The building stands on land (<paramref name="AllowedTerrain"/>) <em>and</em>, as an exception, on a coastal-water hex: the palisade's
/// sea end. Unlike <paramref name="RequiresCoastalWater"/> it does not replace the land terrain.
/// </param>
/// <param name="AlsoOnInlandLakeShore">
/// The building also stands on an inland-lake hex that has land beside it (the Fishing Hut); nothing else stands on an inland lake.
/// </param>
/// <param name="RingCategory">
/// The build ring's group this building is listed under (<c>resource</c>, <c>military</c>, <c>logistics</c>, <c>defense</c>, <c>religion</c>,
/// <c>water</c>), or null when the ring never lists it (the Longhouse); the client builds its ring from this, so no client table repeats it.
/// </param>
/// <param name="RingOrder">The building's position within its <paramref name="RingCategory"/> (ascending).</param>
/// <param name="NewPlacementDisabled">The building can no longer be placed anew (the Quarry); standing ones keep working.</param>
/// <param name="RequiresBogKinds">Bog tile kinds the building must stand on (empty: no such requirement): plain moss, a creek.</param>
/// <param name="AlsoOnBogKinds">Bog tile kinds a land building may also stand on (the tower and the walls: plain moss).</param>
/// <param name="LakeShoreKinds">Bog tile kinds a coastal-water building may stand on instead of coastal water (the Fishing Hut: inlet, shore and half shore).</param>
/// <param name="RequiresRiverShapes">River tile shapes a river building's own hex must have (empty: no river building; the bridge's shapes too).</param>
/// <param name="ExcludedRiverVariants">River art variants that disqualify an otherwise matching shape (the Sawmill: the hairpin loop).</param>
/// <param name="RequiredSoil">
/// <c>wheat</c> or <c>pumpkin</c> when the building can only be newly placed on an island with that soil (Farm, Crop Mill: wheat;
/// Pumpkin Farm: pumpkin); null for any island.
/// </param>
/// <param name="Prerequisites">
/// Other buildings that must stand before this one may be placed — <em>all</em>
/// of them, not any one. Empty when there are none. These gate placement, so
/// they are listed on the level whose construction they gate: level 1 for
/// every building today, and every level for the Great Storehouse (a flat
/// level-10-only tier).
/// </param>
public sealed record BuildingDefinitionResponse(
    string Type,
    int Level,
    ResourceLine Cost,
    double BuildSeconds,
    ResourceLine ProductionPerHour,
    ResourceLine StorageCapacity,
    IReadOnlyList<string> AllowedTerrain,
    bool RequiresCoastalWater,
    bool AlsoOnCoastalWater,
    bool AlsoOnInlandLakeShore,
    int RequiredLonghouseLevel,
    int SlotCost,
    bool OccupiesMostSlots,
    int ClaimRadius,
    IReadOnlyList<BuildingPrerequisiteResponse> Prerequisites,
    string? RequiredSoil,
    string? RingCategory,
    int RingOrder,
    bool NewPlacementDisabled,
    IReadOnlyList<string> RequiresBogKinds,
    IReadOnlyList<string> AlsoOnBogKinds,
    IReadOnlyList<string> LakeShoreKinds,
    IReadOnlyList<string> RequiresRiverShapes,
    IReadOnlyList<string> ExcludedRiverVariants)
{
    public static BuildingDefinitionResponse From(BuildingDefinition definition)
    {
        ArgumentNullException.ThrowIfNull(definition);

        return new BuildingDefinitionResponse(
            definition.Type.ToWireName(),
            definition.Level,
            ResourceLine.From(definition.Cost),
            definition.BuildDuration.TotalSeconds,
            ResourceLine.From(definition.ProductionPerHour),
            ResourceLine.From(definition.StorageCapacity),
            [.. definition.AllowedTerrain.Select(t => t.ToWireName()).Order(StringComparer.Ordinal)],
            definition.RequiresCoastalWater,
            definition.AlsoOnCoastalWater,
            definition.AlsoOnInlandLakeShore,
            definition.RequiredLonghouseLevel,
            definition.SlotCost,
            definition.OccupiesMostSlots,
            definition.ClaimRadius,
            [.. definition.Prerequisites.Select(p => new BuildingPrerequisiteResponse(p.Type.ToWireName(), p.Level, p.Soil?.ToString().ToLowerInvariant()))],
            definition.RequiredSoil?.ToString().ToLowerInvariant(),
            definition.RingCategory?.ToString().ToLowerInvariant(),
            definition.RingOrder,
            BuildingCatalogue.NewPlacementDisabled.Contains(definition.Type),
            Wire(definition.RequiresBogKind),
            Wire(definition.AlsoOnBogKinds),
            Wire(definition.LakeShoreKinds),
            Wire(definition.RequiresRiverShape),
            Wire(definition.ExcludedRiverVariants));
    }

    private static IReadOnlyList<string> Wire<T>(IReadOnlySet<T>? set)
        where T : struct, Enum =>
        set is null ? [] : [.. set.Select(v => v.ToString().ToLowerInvariant()).Order(StringComparer.Ordinal)];
}

/// <summary>A settlement as it appears on the world map: enough to draw a marker.</summary>
/// <param name="Name">The linked realm's name (the oldest member's), the same on every longhouse of the realm.</param>
/// <param name="Mine">Whether the settlement belongs to the caller (never the owner or user id itself).</param>
/// <param name="RealmId">The oldest member of the linked realm this settlement belongs to (itself when it stands alone).</param>
/// <param name="Relation">How the owner stands to the caller, which picks the realm colour: <c>mine</c>, <c>guild</c> (same guild), <c>treaty</c> (guild with an active peace treaty) or <c>rival</c>.</param>
/// <param name="LabelQ">Axial q of the hex the client puts the settlement's label on, decided here: the centre for the caller's own settlements and for a rival whose centre is visible, else the visible hex (a standing building's or one inside its claim) of a rival closest to its centre.</param>
/// <param name="LabelR">Axial r of the label hex, see <paramref name="LabelQ"/>.</param>
/// <param name="IsBeachCamp">Whether the settlement is a beach camp (<see cref="Settlement.IsBeachCamp"/>): a one-hex settlement with no Longhouse.</param>
public sealed record SettlementSummary(
    Guid Id, string Name, string OwnerName, int Q, int R, int LonghouseLevel, Guid IslandId, bool Mine, Guid RealmId, string Relation,
    int LabelQ, int LabelR, bool IsBeachCamp = false)
{
    public static SettlementSummary From(SettlementEntity s, bool mine, RealmLabel realm, string relation, HexCoord label)
    {
        ArgumentNullException.ThrowIfNull(s);

        return new SettlementSummary(
            s.Id, realm.Name, s.OwnerName, s.CentreQ, s.CentreR,
            s.Buildings.FirstOrDefault(b => b.Type == BuildingType.Longhouse)?.Level ?? 0,
            s.IslandId, mine, realm.RealmId, relation, label.Q, label.R,
            Settlement.HasBeachCampAt([.. s.Buildings.Select(b => b.ToPlacedBuilding())], new HexCoord(s.CentreQ, s.CentreR)));
    }
}

/// <summary>The wire values of <see cref="SettlementSummary.Relation"/> and how a caller's relation to a settlement's owner is worked out.</summary>
public static class SettlementRelations
{
    public const string Mine = "mine";
    public const string Guild = "guild";
    public const string Treaty = "treaty";
    public const string Rival = "rival";

    /// <summary>
    /// A lookup from settlement to its relation for the caller: <c>mine</c> per <paramref name="isMine"/>, else <c>guild</c> or
    /// <c>treaty</c> through <see cref="GuildRelations"/>, else <c>rival</c>. An anonymous caller (no user id) is in no guild, so
    /// everything that is not theirs is a rival. Loads the guild data once, not per settlement.
    /// </summary>
    public static async Task<Func<SettlementEntity, string>> ForCallerAsync(
        WorldDbContext db, Guid worldId, Guid? callerUserId, Func<SettlementEntity, bool> isMine, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(isMine);
        var relationOfUser = await OfUserForCallerAsync(db, worldId, callerUserId, cancellationToken);
        return s => isMine(s) ? Mine : relationOfUser(s.UserId);
    }

    /// <summary>
    /// A lookup from an owner's account to how it stands to the caller: <c>mine</c> for the caller's own account, else <c>guild</c>
    /// or <c>treaty</c> through <see cref="GuildRelations"/>, else <c>rival</c> (an anonymous owner or caller is in no guild). The
    /// key a client colours by when it must not learn the owner's ids (a foreign army: <see cref="ForeignArmyResponse"/>).
    /// </summary>
    public static async Task<Func<Guid, string>> OfUserForCallerAsync(
        WorldDbContext db, Guid worldId, Guid? callerUserId, CancellationToken cancellationToken)
    {
        var guildRelation = callerUserId is not null
            ? await GuildRelations.LoadAsync(db, worldId, cancellationToken)
            : null;

        return userId =>
        {
            if (guildRelation is null || callerUserId is not { } caller) return Rival;
            if (userId == caller) return Mine;
            return guildRelation(caller, userId) switch
            {
                GuildRelation.SameGuild => Guild,
                GuildRelation.Treaty => Treaty,
                _ => Rival,
            };
        };
    }
}

/// <summary>
/// <c>GET /settlements/{id}/view</c>'s fog-gated read: what a rival's
/// visible ground on the world map earns them — identity, position and
/// <paramref name="Buildings"/> only (the ones standing on a hex they see, plus the towers and Longhouse whose claim disc reaches
/// ground they see; the read exists once the centre, a standing building's hex or a hex of a claim disc is visible). Deliberately missing everything
/// <see cref="SettlementResponse"/> carries beyond that: no stock, rates,
/// construction queue, garrison, training queue or runes — none of that is
/// something a rival's own map view could ever have told them, so none of it
/// belongs in a read that answers for anyone but the owner.
/// </summary>
public sealed record SettlementViewResponse(
    Guid Id,
    string Name,
    string OwnerName,
    int Q,
    int R,
    int LonghouseLevel,
    Guid IslandId,
    IReadOnlyList<PlacedBuildingResponse> Buildings);

/// <summary>
/// The caller's own renown in one world (issue #55 §3), plus the settlement
/// count it is measured against and the threshold for one more — everything
/// a "found another settlement" UI needs in one call.
/// </summary>
public sealed record RenownResponse(
    double Total,
    int SettlementCount,
    double RequiredForNextSettlement,
    bool CanFoundAnother,
    double PerHour,
    double PendingFeastRenown)
{
    /// <param name="perHour">Renown per hour the buildings currently accrue (feasts excluded).</param>
    /// <param name="pendingFeastRenown">Renown running feasts (and uncollected ones) will still add.</param>
    public static RenownResponse From(double total, int settlementCount, double perHour = 0, double pendingFeastRenown = 0) => new(
        total,
        settlementCount,
        RenownThresholds.RequiredFor(settlementCount + 1),
        RenownThresholds.AllowsAnotherSettlement(settlementCount, total),
        perHour,
        pendingFeastRenown);
}

public sealed record UnitDefinitionResponse(
    string Type,
    string Class,
    int Attack,
    int Defense,
    double Speed,
    int VisionRadius,
    int CarryCapacity,
    int FoodCarryCapacity,
    int CargoSlots,
    int ShipSlots,
    double UpkeepPerHour,
    bool Ranged,
    ResourceLine TrainingCost,
    double TrainingSeconds,
    int RequiredLonghouseLevel,
    string? RequiredUnitType,
    string RequiredBuildingType,
    int RequiredBuildingLevel,
    IReadOnlyList<string> SiegeTargets,
    int FireCraftPerLevel)
{
    public static UnitDefinitionResponse From(UnitDefinition definition)
    {
        ArgumentNullException.ThrowIfNull(definition);

        return new UnitDefinitionResponse(
            definition.Type.ToWireName(),
            definition.Class.ToString().ToLowerInvariant(),
            definition.Attack,
            definition.Defense,
            definition.Speed,
            definition.VisionRadius,
            definition.CarryCapacity,
            definition.FoodCarryCapacity,
            definition.CargoSlots,
            definition.ShipSlots,
            definition.UpkeepPerHour,
            definition.Ranged,
            ResourceLine.From(definition.TrainingCost),
            definition.TrainingDuration.TotalSeconds,
            definition.RequiredLonghouseLevel,
            definition.RequiredUnitType?.ToWireName(),
            definition.RequiredBuildingType.ToWireName(),
            definition.RequiredBuildingLevel,
            SiegeTargetNames(definition.SiegeTargets),
            definition.FireCraftPerLevel);
    }

    /// <summary>The lowercase wire names of the kinds of building a siege engine can damage: <c>walls</c>, <c>towers</c>, <c>buildings</c>.</summary>
    private static string[] SiegeTargetNames(Domain.Units.SiegeTargets targets) =>
        Enum.GetValues<Domain.Units.SiegeTargets>()
            .Where(t => t != Domain.Units.SiegeTargets.None && targets.HasFlag(t))
            .Select(t => t.ToString().ToLowerInvariant())
            .ToArray();
}
