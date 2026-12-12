namespace Bjarnoy.Domain.Combat;

/// <summary>
/// Who holds the hex a fight is fought on (<c>docs/design/combat.md</c> section 1): the side whose own or guildmates' territory covers
/// it. That side fights with its Defense plus the tower bonus, the other side with its Attack.
/// </summary>
public enum FightHolder
{
    /// <summary>The defender holds the hex (the usual case: an attack on a settlement inside its own territory).</summary>
    Defender,

    /// <summary>The attacker holds it (the target lies inside an older realm of the attacker or a guildmate).</summary>
    Attacker,

    /// <summary>Nobody holds it, or somebody who is neither side: both fight with their Attack.</summary>
    Neither,
}

/// <summary>The ground a settlement fight is fought on: who holds the fight hex and the defence bonus (percent) that holder gets.</summary>
public readonly record struct FightGround(FightHolder Holder, double BonusPercent);
