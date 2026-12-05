using Bjarnoy.Domain.Economy;
using Bjarnoy.Domain.Units;

namespace Bjarnoy.Domain.Combat;

/// <summary>Which side came out on top of a <see cref="BattleResolver.Resolve"/> call.</summary>
public enum BattleWinner
{
    Attacker,
    Defender,
}

/// <summary>
/// The full outcome of one battle: enough to persist a <see cref="BattleReport"/>
/// and, later, to drive a premium simulator UI (issue #40 phase 7) directly —
/// this is why every number the fight produced is carried here rather than
/// only the final garrison/loot.
/// </summary>
public sealed record BattlePlan(
    IReadOnlyList<UnitStack> AttackerLosses,
    IReadOnlyList<UnitStack> AttackerSurvivors,
    IReadOnlyList<UnitStack> DefenderLosses,
    IReadOnlyList<UnitStack> DefenderSurvivors,
    ResourceAmounts LootTaken,
    BattleWinner Winner,
    double AttackPower,
    double DefensePower)
{
    /// <summary>What the attacker lost in the volley (<see cref="Volley"/>); already part of <see cref="AttackerLosses"/>.</summary>
    public IReadOnlyList<UnitStack> AttackerVolleyLosses { get; init; } = [];

    /// <summary>What the defender lost in the volley; already part of <see cref="DefenderLosses"/>.</summary>
    public IReadOnlyList<UnitStack> DefenderVolleyLosses { get; init; } = [];

    /// <summary>The attacker's ranged attack in the volley (zero without ranged units).</summary>
    public double AttackerVolleyPower { get; init; }

    /// <summary>The defender's ranged attack in the volley (zero without ranged units).</summary>
    public double DefenderVolleyPower { get; init; }
}

/// <summary>
/// Pure combat math (issue #40 phase 3): no I/O, no ambient clock, no ambient
/// RNG — every input, including the RNG seed, is a parameter, so a battle can
/// always be replayed exactly from the inputs a <see cref="BattleReport"/>
/// stores. Kept decoupled from persistence on purpose: the premium simulator
/// UI (phase 7) will call <see cref="Resolve"/> directly with no database in
/// the loop.
/// </summary>
public static class BattleResolver
{
    /// <summary>
    /// Resolves one battle. Both sides commit everything they bring — there is
    /// no partial commitment or retreat this phase.
    /// </summary>
    /// <param name="attackerStacks">The attacking army's stacks at the moment of battle.</param>
    /// <param name="defenderGarrison">The defending settlement's garrison, already settled to the battle instant.</param>
    /// <param name="defenseBonusPercent">
    /// Added to defense power as a percentage — see
    /// <see cref="Buildings.BuildingCatalogue.TowerDefenseBonusPercent"/> for
    /// the Tower's contribution.
    /// </param>
    /// <param name="lootAvailable">The defender's settled stock at the battle instant.</param>
    /// <param name="seed">
    /// Seeds the RNG used only to break ties when distributing a fractional
    /// rounding remainder across the winner's stacks (see
    /// <see cref="ApplyProportionalLosses"/>) — the same seed always produces
    /// the same result.
    /// </param>
    /// <param name="holder">
    /// Who holds the fight hex (<see cref="FightHolder"/>): that side fights with its Defense plus <paramref name="defenseBonusPercent"/>,
    /// the other with its Attack; with nobody holding it both fight with their Attack. The default is the defender at its own
    /// settlement, the shape every fight had before the location rule.
    /// </param>
    /// <param name="raid">
    /// When <see langword="true"/> (issue #40 phase 7, design doc §4's
    /// <see cref="Armies.ArmyMission.Raid"/>), the fight breaks off early:
    /// both sides' loss fraction is capped at <c>0.5</c> instead of the loser
    /// losing every committed unit — a raider prioritises loot over
    /// annihilating (or being annihilated by) the defender. Everything else —
    /// which side wins, attack/defense power, loot, and the caller's own
    /// siege step — is unaffected; this only ever makes a battle's losses
    /// smaller than the default (<see langword="false"/>, which preserves the
    /// original <see cref="Armies.ArmyMission.Attack"/> behavior exactly).
    /// </param>
    /// <param name="landAttackBonusPercent">
    /// Added to every non-<see cref="Units.UnitClass.Ship"/> attacker stack's
    /// attack power as a percentage — the attacker's own settlement's Thor
    /// shrine favour (see <see cref="Buildings.Settlement.AttackBonusPercent"/>).
    /// </param>
    /// <param name="shipAttackBonusPercent">
    /// Added to every <see cref="Units.UnitClass.Ship"/> attacker stack's
    /// attack power as a percentage — the attacker's own settlement's Njörd
    /// shrine favour.
    /// </param>
    /// <remarks>
    /// <para>
    /// Before the fight below, the ranged units of both sides volley (<see cref="Volley"/>): each side loses
    /// <c>min(1/3, the other side's ranged attack ÷ its own total defence)</c> of every unit type (the defender's defence with the
    /// tower bonus), both taken on the armies as they arrive. Everything below then runs on what is left, and the losses the plan
    /// reports are the volley's and the fight's together (<see cref="BattlePlan.AttackerVolleyLosses"/> splits them). A fight
    /// without ranged units has no volley, a ship fight neither (ships are not ranged).
    /// </para>
    /// <para>
    /// Attack power is Σ(count × Attack × (1 + bonus/100)), each stack's bonus
    /// being <paramref name="shipAttackBonusPercent"/> for
    /// <see cref="Units.UnitClass.Ship"/> stacks and
    /// <paramref name="landAttackBonusPercent"/> for every other stack;
    /// defense power is Σ(count × Defense) × (1 + <paramref name="defenseBonusPercent"/>/100).
    /// The higher power wins; an exact tie goes to the defender — the
    /// attacker needs a real edge, not parity, to take a settlement.
    /// </para>
    /// <para>
    /// Outside a raid, the loser loses every committed unit, and the winner
    /// loses <c>(loserPower / winnerPower)^1.5</c> of its own committed units,
    /// applied proportionally per stack — see <see cref="ApplyProportionalLosses"/>
    /// for how the fractional count is turned into exact integers. In a raid,
    /// both of those fractions (the loser's implicit <c>1.0</c> and the
    /// winner's computed one) are capped at <c>0.5</c> before being applied
    /// the same way.
    /// </para>
    /// <para>
    /// Handles degenerate inputs defensively rather than throwing: an empty
    /// attacker (should never reach this — <c>Settlement.PlanDispatch</c>
    /// rejects an empty unit list before an army can exist) or an empty
    /// defender garrison (an undefended settlement) both resolve cleanly, the
    /// latter as a costless attacker win.
    /// </para>
    /// </remarks>
    public static BattlePlan Resolve(
        IReadOnlyList<UnitStack> attackerStacks,
        IReadOnlyList<UnitStack> defenderGarrison,
        double defenseBonusPercent,
        ResourceAmounts lootAvailable,
        int seed,
        bool raid = false,
        double landAttackBonusPercent = 0,
        double shipAttackBonusPercent = 0,
        FightHolder holder = FightHolder.Defender)
    {
        ArgumentNullException.ThrowIfNull(attackerStacks);
        ArgumentNullException.ThrowIfNull(defenderGarrison);

        var rng = new Random(seed);
        var attackerHolds = holder == FightHolder.Attacker;
        var defenderHolds = holder == FightHolder.Defender;

        // The volley first, on the armies as they arrive; the fight is then fought by what is left.
        var volley = Volley.Exchange(
            attackerStacks, landAttackBonusPercent, attackerHolds ? defenseBonusPercent : 0,
            defenderGarrison, 0, defenderHolds ? defenseBonusPercent : 0, rng);
        var attackers = volley.SurvivorsA;
        var defenders = volley.SurvivorsB;

        // The side that holds the fight hex fights with its Defense plus the bonus, the other with its Attack (docs/design/combat.md).
        var attackPower = attackerHolds
            ? DefensePower(attackers, defenseBonusPercent)
            : attackers.Sum(s =>
            {
                var definition = UnitCatalogue.Get(s.Type);
                var bonusPercent = definition.Class == UnitClass.Ship ? shipAttackBonusPercent : landAttackBonusPercent;
                return definition.Attack * s.Count * (1 + (bonusPercent / 100.0));
            });
        var defensePower = defenderHolds
            ? DefensePower(defenders, defenseBonusPercent)
            : defenders.Sum(s => (double)UnitCatalogue.Get(s.Type).Attack * s.Count);

        // A tie goes to the defender — see the type-level remarks.
        var winner = attackPower > defensePower ? BattleWinner.Attacker : BattleWinner.Defender;

        IReadOnlyList<UnitStack> attackerLosses;
        IReadOnlyList<UnitStack> attackerSurvivors;
        IReadOnlyList<UnitStack> defenderLosses;
        IReadOnlyList<UnitStack> defenderSurvivors;

        if (winner == BattleWinner.Attacker)
        {
            // Outside a raid the loser loses everything (fraction 1.0); a
            // raid caps that at 0.5 — see raid's remarks — and routes it
            // through the same proportional-loss helper instead of the
            // "everyone dies" shortcut.
            (defenderLosses, defenderSurvivors) = raid
                ? ApplyProportionalLosses(defenders, RaidLossFraction(1.0), rng)
                : (defenders, []);

            var lossFraction = SafeRatioPow(defensePower, attackPower);
            if (raid)
            {
                lossFraction = RaidLossFraction(lossFraction);
            }

            (attackerLosses, attackerSurvivors) = ApplyProportionalLosses(attackers, lossFraction, rng);
        }
        else
        {
            (attackerLosses, attackerSurvivors) = raid
                ? ApplyProportionalLosses(attackers, RaidLossFraction(1.0), rng)
                : (attackers, []);

            var lossFraction = SafeRatioPow(attackPower, defensePower);
            if (raid)
            {
                lossFraction = RaidLossFraction(lossFraction);
            }

            (defenderLosses, defenderSurvivors) = ApplyProportionalLosses(defenders, lossFraction, rng);
        }

        var loot = winner == BattleWinner.Attacker
            ? ComputeLoot(attackerSurvivors.Sum(s => (double)UnitCatalogue.Get(s.Type).CarryCapacity * s.Count), lootAvailable)
            : ResourceAmounts.Zero;

        return new BattlePlan(
            Volley.TotalLosses(attackerStacks, volley.LossesA, attackerLosses), attackerSurvivors,
            Volley.TotalLosses(defenderGarrison, volley.LossesB, defenderLosses), defenderSurvivors,
            loot, winner, attackPower, defensePower)
        {
            AttackerVolleyLosses = volley.LossesA,
            DefenderVolleyLosses = volley.LossesB,
            AttackerVolleyPower = volley.PowerA,
            DefenderVolleyPower = volley.PowerB,
        };
    }

    private static double DefensePower(IReadOnlyList<UnitStack> stacks, double defenseBonusPercent) =>
        stacks.Sum(s => (double)UnitCatalogue.Get(s.Type).Defense * s.Count) * (1 + (defenseBonusPercent / 100.0));

    /// <summary>A raid caps any loss fraction at 0.5 — see <see cref="Resolve"/>'s <c>raid</c> remarks.</summary>
    private static double RaidLossFraction(double fraction) => Math.Min(fraction, 0.5);

    /// <summary>(loserPower / winnerPower)^1.5, or 0 when either power is non-positive — a powerless loser costs the winner nothing.</summary>
    private static double SafeRatioPow(double loserPower, double winnerPower) =>
        loserPower <= 0 || winnerPower <= 0 ? 0.0 : Math.Pow(loserPower / winnerPower, 1.5);

    /// <summary>
    /// Splits <paramref name="fraction"/> of <paramref name="stacks"/>' total
    /// count into losses, proportionally per stack.
    /// </summary>
    /// <remarks>
    /// Each stack's exact fractional loss (<c>count × fraction</c>) is floored
    /// first, which would systematically undercount the total — floor(2.4) +
    /// floor(1.4) = 3, not the 4 that round(3.8) demands. The missing units
    /// (the "remainder") are handed out one at a time to the stacks with the
    /// largest fractional remainder first, and <paramref name="rng"/> only
    /// breaks ties between equally-deserving stacks — so the total lost is
    /// always the correctly-rounded figure, deterministically for a given
    /// seed, without every stack being biased downward.
    /// </remarks>
    /// <summary>
    /// A raid caps any loss fraction at 0.5 — see <see cref="Resolve"/>'s
    /// <c>raid</c> remarks. Exposed internally so
    /// <see cref="FieldBattleResolver"/> can apply the exact same cap without
    /// re-deriving it (issue #206 — field battles always raid-cap, per the
    /// design's explicit "no field-battle-specific rounding carve-out" call).
    /// </summary>
    internal static double RaidLossFractionInternal(double fraction) => RaidLossFraction(fraction);

    /// <summary>
    /// Exposes <see cref="ApplyProportionalLosses"/> to <see cref="FieldBattleResolver"/>
    /// (issue #206), which needs the exact same floor + largest-remainder
    /// rounding for its own losses — reused as-is, not re-derived, per the
    /// design's explicit "no new rounding rule" call.
    /// </summary>
    internal static (IReadOnlyList<UnitStack> Losses, IReadOnlyList<UnitStack> Survivors) ApplyProportionalLossesInternal(
        IReadOnlyList<UnitStack> stacks, double fraction, Random rng) => ApplyProportionalLosses(stacks, fraction, rng);

    /// <summary>
    /// Exposes the water-fill loot split to <see cref="FieldBattleResolver"/>
    /// (issue #206), which needs to fill a winner's *remaining* carry capacity
    /// (its own pre-existing <c>Army.Loot</c> already counted against it) from
    /// a defeated army's carried loot, rather than a settlement's stock —
    /// same algorithm, an explicit capacity instead of one derived fresh from
    /// survivors alone.
    /// </summary>
    internal static ResourceAmounts ComputeLootWithCapacity(double carryCapacity, ResourceAmounts available) =>
        ComputeLoot(carryCapacity, available);

    /// <summary>
    /// What a won fight takes from <paramref name="available"/> (a settlement's stock, a camp's loot pool, a beaten army's carried
    /// loot) and the order it is taken in (<c>docs/design/troop-movement-range.md</c> section 1b): first the food that refills the
    /// winner's provisions, <c>min(available food, foodCapacity - provisions)</c> (never negative), then the loot, filled up to
    /// <paramref name="carryCapacity"/> from what is left. The refill is on top of the loot and does not use the carry capacity.
    /// </summary>
    /// <param name="carryCapacity">The loot capacity (<see cref="UnitDefinition.CarryCapacity"/>) of whoever may carry it.</param>
    /// <param name="foodCapacity">The food capacity (<see cref="UnitDefinition.FoodCarryCapacity"/>) of every survivor, passengers included.</param>
    /// <param name="provisions">The winner's provisions at the instant of the fight.</param>
    internal static (ResourceAmounts Loot, double Refill) TakeLootAndRefill(
        double carryCapacity, double foodCapacity, double provisions, ResourceAmounts available)
    {
        var refill = Math.Min(Math.Max(0, available.Food), Math.Max(0, foodCapacity - provisions));
        var loot = ComputeLoot(carryCapacity, available with { Food = available.Food - refill });

        // (available - refill) + refill can round above available, and then spending loot + refill from the stock fails while
        // the winner still gets both: resources from nothing. Nudge the loot's food down until the two never exceed the stock.
        var lootFood = loot.Food;
        while (lootFood > 0 && lootFood + refill > available.Food)
        {
            lootFood = Math.BitDecrement(lootFood);
        }

        return (loot with { Food = lootFood }, refill);
    }

    /// <summary>The summed <see cref="UnitDefinition.FoodCarryCapacity"/> of <paramref name="stacks"/>.</summary>
    internal static double FoodCapacity(IEnumerable<UnitStack> stacks) =>
        stacks.Sum(s => (double)UnitCatalogue.Get(s.Type).FoodCarryCapacity * s.Count);

    /// <summary>
    /// What <paramref name="survivors"/> can carry home as loot: the surviving ships' <see cref="UnitDefinition.CarryCapacity"/> alone
    /// when the army has ships (a fleet carries with its ships; the troops aboard do not count), else everyone's.
    /// </summary>
    internal static double LootCapacity(IReadOnlyList<UnitStack> survivors)
    {
        var ships = ShipCargo.Ships(survivors);
        return CarryCapacity(ships.Count > 0 ? ships : survivors);
    }

    /// <summary><see cref="LootCapacity"/> of <paramref name="survivors"/> minus what they already carry, never below zero.</summary>
    internal static double RemainingLootCapacity(IReadOnlyList<UnitStack> survivors, ResourceAmounts alreadyCarried) =>
        Math.Max(0, LootCapacity(survivors) - alreadyCarried.Total);

    /// <summary>The summed <see cref="UnitDefinition.CarryCapacity"/> of <paramref name="stacks"/>.</summary>
    internal static double CarryCapacity(IEnumerable<UnitStack> stacks) =>
        stacks.Sum(s => (double)UnitCatalogue.Get(s.Type).CarryCapacity * s.Count);

    private static (IReadOnlyList<UnitStack> Losses, IReadOnlyList<UnitStack> Survivors) ApplyProportionalLosses(
        IReadOnlyList<UnitStack> stacks, double fraction, Random rng)
    {
        fraction = Math.Clamp(fraction, 0.0, 1.0);

        if (stacks.Count == 0 || fraction <= 0)
        {
            return ([], [.. stacks]);
        }

        var lostCounts = ProportionalLossCounts([.. stacks.Select(s => s.Count)], fraction, rng);

        var losses = new List<UnitStack>();
        var survivors = new List<UnitStack>();
        for (var i = 0; i < stacks.Count; i++)
        {
            var lost = lostCounts[i];
            if (lost > 0)
            {
                losses.Add(new UnitStack(stacks[i].Type, lost));
            }

            var survived = stacks[i].Count - lost;
            if (survived > 0)
            {
                survivors.Add(new UnitStack(stacks[i].Type, survived));
            }
        }

        return (losses, survivors);
    }

    /// <summary>
    /// The floor + largest-remainder rounding of <see cref="ApplyProportionalLosses"/> over plain
    /// counts (also used for a wildlife camp's three beast tiers by <c>CampBattleResolver</c>):
    /// how many of each entry are lost when <paramref name="fraction"/> of the total is lost.
    /// </summary>
    internal static int[] ProportionalLossCounts(IReadOnlyList<int> counts, double fraction, Random rng)
    {
        fraction = Math.Clamp(fraction, 0.0, 1.0);

        var floored = new int[counts.Count];
        if (counts.Count == 0 || fraction <= 0)
        {
            return floored;
        }

        var exact = new double[counts.Count];
        var totalExact = 0.0;

        for (var i = 0; i < counts.Count; i++)
        {
            exact[i] = counts[i] * fraction;
            floored[i] = (int)Math.Floor(exact[i]);
            totalExact += exact[i];
        }

        var targetTotal = (int)Math.Round(totalExact, MidpointRounding.AwayFromZero);
        var remainder = targetTotal - floored.Sum();

        var order = Enumerable.Range(0, counts.Count)
            .OrderByDescending(i => exact[i] - floored[i])
            .ThenBy(_ => rng.Next())
            .ToList();

        for (var k = 0; k < remainder && k < order.Count; k++)
        {
            var index = order[k];
            if (floored[index] < counts[index])
            {
                floored[index]++;
            }
        }

        for (var i = 0; i < counts.Count; i++)
        {
            floored[i] = Math.Min(floored[i], counts[i]);
        }

        return floored;
    }

    /// <summary>Internal view of <c>SafeRatioPow</c> for <c>CampBattleResolver</c>.</summary>
    internal static double SafeRatioPowInternal(double loserPower, double winnerPower) => SafeRatioPow(loserPower, winnerPower);

    /// <summary>
    /// Surviving attacker <c>CarryCapacity</c> total, filled from
    /// <paramref name="available"/> and split evenly across the four
    /// resources.
    /// </summary>
    /// <remarks>
    /// A simple deterministic water-filling split: start by offering each
    /// resource an equal quarter-share of the total carry capacity; whatever
    /// share a resource cannot use (because the defender does not hold that
    /// much) is not lost — it is re-offered, split evenly again, to the
    /// resources that still have more available. This is the classic "loot
    /// fills whatever's there, capped by total capacity" rule: a settlement
    /// heavy on wood and empty on iron still gives up close to a full hold of
    /// loot, just skewed toward wood, rather than 3/4 loot with the iron
    /// quarter wasted.
    /// </remarks>
    private static ResourceAmounts ComputeLoot(double carryCapacity, ResourceAmounts available)
    {
        if (carryCapacity <= 0)
        {
            return ResourceAmounts.Zero;
        }

        var avail = new[] { available.Wood, available.Stone, available.Food, available.Iron };
        var taken = new double[4];
        var active = new[] { true, true, true, true };
        var remaining = carryCapacity;

        // At most 4 rounds are ever needed: each round either finishes
        // allocating everything or permanently exhausts at least one more
        // resource, and there are only 4 resources to exhaust.
        for (var round = 0; round < 4 && remaining > 1e-9; round++)
        {
            var activeCount = active.Count(a => a);
            if (activeCount == 0)
            {
                break;
            }

            var share = remaining / activeCount;
            var exhaustedThisRound = false;

            for (var i = 0; i < 4; i++)
            {
                if (!active[i])
                {
                    continue;
                }

                var give = Math.Min(share, Math.Max(0, avail[i] - taken[i]));
                taken[i] += give;
                remaining -= give;

                if (give < share - 1e-9)
                {
                    active[i] = false;
                    exhaustedThisRound = true;
                }
            }

            if (!exhaustedThisRound)
            {
                break;
            }
        }

        return new ResourceAmounts(taken[0], taken[1], taken[2], taken[3]);
    }
}
