namespace Bjarnoy.Domain.World;

/// <summary>
/// Deterministic Norse-flavoured island names, built from the world seed and the
/// island's index so a world always names its islands the same way.
/// </summary>
/// <remarks>
/// A name is an optional prefix word, a stem and an ending ("Rav" + "holm", or
/// "Litla Ravholm"). The legacy generator returned the constant string "Refugium"
/// for every island (<c>IslandFactoryOrganic.GenerateRandomName</c>), which is why
/// the old world map had nothing to label.
/// </remarks>
public static class IslandNames
{
    private static readonly string[] Prefixes =
    [
        "Litla", "Stora", "Ytre", "Indre", "Nordre", "Sudre",
        "Vestre", "Austre", "Svarta", "Kvita", "Rauda", "Helga",
    ];

    private static readonly string[] Stems =
    [
        "Bjorn", "Fjord", "Grim", "Hav", "Isa", "Jarl", "Kettil", "Lyng",
        "Mork", "Nord", "Orm", "Rav", "Sig", "Thor", "Ulf", "Vald",
        "Ymir", "Aske", "Brand", "Dyr", "Eik", "Frost", "Gard", "Hjalm",
        "Alf", "Bard", "Dag", "Egil", "Frey", "Gunn", "Hald", "Kol",
        "Leif", "Njord", "Odd", "Rune", "Skog", "Stein", "Torv", "Vind",
    ];

    private static readonly string[] Endings =
    [
        "ey", "holm", "vik", "nes", "fjell", "sund", "strand", "berg",
        "havn", "skar", "oy", "dal", "sker", "stad", "lund", "by",
    ];

    /// <summary>
    /// Stride of the walk through the combination space. Prime and not a divisor of
    /// <see cref="Combinations"/> (13 x 40 x 16 = 8320 = 2^7 x 5 x 13), so it is coprime
    /// with it and attempts 0..N-1 visit every combination exactly once.
    /// </summary>
    private const int Step = 7919;

    /// <summary>The number of distinct names available: (prefixes + no prefix) x stems x endings.</summary>
    public static int Combinations => (Prefixes.Length + 1) * Stems.Length * Endings.Length;

    /// <summary>
    /// Names the island at <paramref name="index"/> in the world seeded with
    /// <paramref name="seed"/>. Deterministic for a given seed/index/attempt, so
    /// a world always names its islands the same way.
    /// </summary>
    /// <param name="attempt">
    /// Which candidate to try for this island. Attempt 0 is the island's own
    /// starting candidate; attempt k is the combination k strides further on, so
    /// attempts 0..<see cref="Combinations"/>-1 cover every name exactly once.
    /// </param>
    public static string For(int seed, int index, int attempt = 0)
    {
        var combinations = Combinations;
        var combination = (int)((StartingCombination(seed, index) + ((long)attempt * Step)) % combinations);
        return Compose(combination);
    }

    /// <summary>
    /// Picks a name for the island at <paramref name="index"/> that is not yet in
    /// <paramref name="used"/>, trying successive candidates until one is free, and
    /// adds it to <paramref name="used"/>.
    /// </summary>
    public static string NextUnique(int seed, int index, ISet<string> used)
    {
        var combinations = Combinations;
        for (var attempt = 0; attempt < combinations; attempt++)
        {
            var candidate = For(seed, index, attempt);
            if (used.Add(candidate))
            {
                return candidate;
            }
        }

        // Every combination is already spoken for (a world with more islands than
        // the name lists have room for): fall back to a numbered variant of the
        // first candidate rather than looping forever.
        var fallback = For(seed, index);
        var suffix = 2;
        string numbered;
        do
        {
            numbered = $"{fallback} {suffix++}";
        }
        while (!used.Add(numbered));

        return numbered;
    }

    // Slot 0 = no prefix (two thirds of the hash range), slots 1..Prefixes.Length = a prefix.
    private static int StartingCombination(int seed, int index)
    {
        var stem = (int)(ValueNoise.Hash2(index, 0, seed + 101) * Stems.Length) % Stems.Length;
        var ending = (int)(ValueNoise.Hash2(index, 1, seed + 103) * Endings.Length) % Endings.Length;

        var prefixSlot = 0;
        var h = ValueNoise.Hash2(index, 2, seed + 107);
        if (h >= 2.0 / 3.0)
        {
            var prefix = Math.Min((int)((h - (2.0 / 3.0)) * 3 * Prefixes.Length), Prefixes.Length - 1);
            prefixSlot = prefix + 1;
        }

        return (((prefixSlot * Stems.Length) + stem) * Endings.Length) + ending;
    }

    private static string Compose(int combination)
    {
        var ending = combination % Endings.Length;
        var rest = combination / Endings.Length;
        var stem = rest % Stems.Length;
        var prefixSlot = rest / Stems.Length;

        var name = Stems[stem] + Endings[ending];
        return prefixSlot == 0 ? name : $"{Prefixes[prefixSlot - 1]} {name}";
    }
}
