using Bjarnoy.Domain.Economy;

namespace Bjarnoy.Domain.World;

/// <summary>
/// The mutable part of a wildlife camp, stored as a snapshot and settled lazily like a resource pool:
/// the garrison at <see cref="SnapshotAt"/> plus the clock state. Every question is a pure function of
/// the state, the <see cref="Camp"/> (which carries family and rolled level) and an instant.
/// </summary>
/// <param name="Snapshot">Beasts alive at <see cref="SnapshotAt"/>.</param>
/// <param name="SnapshotAt">When <paramref name="Snapshot"/> was taken; regrowth runs from here.</param>
/// <param name="ClearedAt">Set while the camp stands cleared (the last fight killed every beast).</param>
/// <param name="CalmUntil">The camp does not attack before this instant; null when nobody has fought it.</param>
/// <param name="Clears">How many times the camp has been cleared; every 10th raises its effective level.</param>
/// <param name="Leftover">Loot a carry-capped hunt left behind, kept for the next visitor (default zero).</param>
public sealed record CampState(
    CampGarrison Snapshot,
    DateTimeOffset SnapshotAt,
    DateTimeOffset? ClearedAt,
    DateTimeOffset? CalmUntil,
    int Clears,
    ResourceAmounts Leftover = default)
{
    /// <summary>An untouched camp: full garrison at its rolled level, no clears, never calm.</summary>
    public static CampState Pristine(Camp camp, DateTimeOffset at) =>
        new(CampGarrison.Full(camp, camp.Level), at, null, null, 0);

    public int EffectiveLevel(Camp camp) => CampRules.EffectiveLevel(camp, Clears);

    /// <summary>
    /// The garrison at <paramref name="t"/>. An empty camp that was cleared stays empty inside a realm
    /// (except Fenrir's brood, which always regrows); otherwise each tier regrows linearly from the
    /// snapshot to its full count over <see cref="CampRules.RegrowDuration(Camp)"/>; an endgame camp starts only after
    /// <see cref="EndgameRules.TakenGrace"/> once cleared.
    /// </summary>
    public CampGarrison GarrisonAt(Camp camp, DateTimeOffset t, bool insideRealm)
    {
        // Fenrir's brood and every water camp always regrow: a sea hex is never held by a realm, so a
        // cleared whale road refills even if some settlement's claim disc happens to reach it.
        if (Snapshot.IsEmpty && ClearedAt is not null && insideRealm && camp.Family != CampFamilies.Fenrirbrood && !camp.IsWater)
        {
            return CampGarrison.Empty;
        }

        if (t <= SnapshotAt)
        {
            return Snapshot;
        }

        var full = CampGarrison.Full(camp, EffectiveLevel(camp));

        // An endgame camp that was cleared stays empty for the grace period, then regrows from that moment.
        var regrowFrom = camp.IsEndgame && Snapshot.IsEmpty && ClearedAt is not null
            ? SnapshotAt + EndgameRules.TakenGrace
            : SnapshotAt;
        if (t <= regrowFrom)
        {
            return Snapshot;
        }

        var progress = Math.Min(1.0, (t - regrowFrom) / CampRules.RegrowDuration(camp));

        int Regrown(int snap, int fullCount) =>
            Math.Min(fullCount, snap + (int)Math.Floor(fullCount * progress));

        return new CampGarrison(
            Regrown(Snapshot.Young, full.Young),
            Regrown(Snapshot.Adult, full.Adult),
            Regrown(Snapshot.Alpha, full.Alpha));
    }

    /// <summary>
    /// The first instant after <paramref name="after"/> at which something the player sees about the camp changes: a tier's
    /// beast count regrows by one (the steps <see cref="GarrisonAt"/> takes), an endgame camp's grace after being cleared ends
    /// and its regrowth starts, or the calm ends (<see cref="CalmUntil"/>). <see langword="null"/> when nothing will change by
    /// time alone (a full garrison without a running calm, or a cleared camp inside a realm that does not regrow). Pure, so the
    /// due scheduler needs no other rule than <see cref="GarrisonAt"/> and <see cref="IsCalmAt"/>.
    /// </summary>
    public DateTimeOffset? NextChangeAt(Camp camp, DateTimeOffset after, bool insideRealm)
    {
        DateTimeOffset? next = null;

        void Consider(DateTimeOffset at)
        {
            if (at > after && (next is null || at < next))
            {
                next = at;
            }
        }

        if (CalmUntil is { } until)
        {
            Consider(until);
        }

        var cleared = Snapshot.IsEmpty && ClearedAt is not null;
        if (cleared && insideRealm && camp.Family != CampFamilies.Fenrirbrood && !camp.IsWater)
        {
            return next;
        }

        var regrowFrom = camp.IsEndgame && cleared ? SnapshotAt + EndgameRules.TakenGrace : SnapshotAt;
        if (camp.IsEndgame && cleared)
        {
            Consider(regrowFrom);
        }

        var full = CampGarrison.Full(camp, EffectiveLevel(camp));
        var current = GarrisonAt(camp, after, insideRealm);
        var duration = CampRules.RegrowDuration(camp);

        void Tier(int snap, int fullCount, int now, Func<CampGarrison, int> pick)
        {
            if (now >= fullCount || fullCount <= 0)
            {
                return;
            }

            // The count reaches `now + 1` once floor(fullCount * progress) >= now + 1 - snap.
            var steps = now + 1 - snap;
            var at = regrowFrom + TimeSpan.FromTicks((long)Math.Ceiling((double)duration.Ticks * steps / fullCount));

            // Progress is a floating-point division: settle on the exact first tick GarrisonAt shows the step.
            var guard = 0;
            while (guard++ < 4 && pick(GarrisonAt(camp, at, insideRealm)) <= now)
            {
                at = at.AddTicks(1);
            }

            guard = 0;
            while (guard++ < 4 && at > regrowFrom && pick(GarrisonAt(camp, at.AddTicks(-1), insideRealm)) > now)
            {
                at = at.AddTicks(-1);
            }

            Consider(at);
        }

        Tier(Snapshot.Young, full.Young, current.Young, g => g.Young);
        Tier(Snapshot.Adult, full.Adult, current.Adult, g => g.Adult);
        Tier(Snapshot.Alpha, full.Alpha, current.Alpha, g => g.Alpha);
        return next;
    }

    /// <summary>
    /// The loot a hunt at <paramref name="t"/> can take: <see cref="Leftover"/> plus the level's
    /// <see cref="CampRules.LootPool"/> scaled by how much of the full garrison stands
    /// (defense power fraction, 0 for an empty camp), each resource rounded down.
    /// </summary>
    public ResourceAmounts LootAvailableAt(Camp camp, DateTimeOffset t, bool insideRealm) =>
        CampBattleResolver.LootAvailable(
            Leftover, camp, EffectiveLevel(camp), GarrisonAt(camp, t, insideRealm));

    /// <summary>
    /// The state after a hunt at <paramref name="at"/> (<see cref="AfterFight"/> with the plan's beast
    /// survivors). When the army won, <see cref="Leftover"/> becomes what it did not carry off, capped at one
    /// full pool of the level after the clear; otherwise it is unchanged. An already-empty camp is
    /// not a fight: use <see cref="AfterPickup"/>.
    /// </summary>
    public CampState AfterHunt(Camp camp, DateTimeOffset at, CampFightPlan plan)
    {
        ArgumentNullException.ThrowIfNull(plan);

        var next = AfterFight(camp, at, plan.BeastSurvivors);
        if (plan.Winner != CampFightWinner.Army)
        {
            return next;
        }

        if (camp.IsEndgame)
        {
            // The fleet that beats an endgame camp takes what it can carry; the rest is lost, nothing stays behind.
            return next with { Leftover = ResourceAmounts.Zero };
        }

        var pool = CampRules.LootPool(camp, next.EffectiveLevel(camp));
        var rest = (plan.LootAvailable - plan.Taken).ClampToZero();
        return next with { Leftover = rest.ClampTo(pool) };
    }

    /// <summary>
    /// A hunt on an empty camp took <paramref name="taken"/> from <see cref="Leftover"/>. Not a clear:
    /// clears, clear time, snapshot and calm are untouched.
    /// </summary>
    public CampState AfterPickup(ResourceAmounts taken) =>
        this with { Leftover = (Leftover - taken).ClampToZero() };

    public bool IsCalmAt(DateTimeOffset t) => CalmUntil is { } until && t < until;

    /// <summary>Only a strong camp attacks, and only when not calm and an adult or alpha is alive.</summary>
    public bool IsAggressiveAt(Camp camp, DateTimeOffset t, bool insideRealm) =>
        camp.Strong && !IsCalmAt(t) && GarrisonAt(camp, t, insideRealm).HasFighters;

    public bool IsEmptyAt(Camp camp, DateTimeOffset t, bool insideRealm) =>
        GarrisonAt(camp, t, insideRealm).IsEmpty;

    /// <summary>
    /// The state after a fight at <paramref name="at"/> left <paramref name="survivors"/>: a new snapshot,
    /// calm for <see cref="CampRules.CalmFor"/>; if no beast survived the camp is cleared
    /// (<see cref="ClearedAt"/> set, <see cref="Clears"/> + 1), otherwise <see cref="ClearedAt"/> is reset.
    /// </summary>
    public CampState AfterFight(Camp camp, DateTimeOffset at, CampGarrison survivors) => this with
    {
        Snapshot = survivors,
        SnapshotAt = at,
        CalmUntil = at + CampRules.CalmFor(camp),
        ClearedAt = survivors.IsEmpty ? at : null,
        Clears = survivors.IsEmpty ? Clears + 1 : Clears,
    };
}
