namespace Bjarnoy.Domain.Runes;

/// <summary>The three ættir (families of eight runes) of the Elder Futhark (<c>docs/design/runes.md</c>, "Sets").</summary>
public enum Aett
{
    /// <summary>Freyr's ætt: Fehu to Wunjo.</summary>
    Freyr,

    /// <summary>Hagal's ætt: Hagalaz to Sowilo.</summary>
    Hagal,

    /// <summary>Tyr's ætt: Tiwaz to Othala.</summary>
    Tyr,
}

/// <summary>The 24 runes of the Elder Futhark, in futhark order. The numeric value is the rune's place in the row (0 to 23).</summary>
public enum RuneType
{
    Fehu,
    Uruz,
    Thurisaz,
    Ansuz,
    Raidho,
    Kenaz,
    Gebo,
    Wunjo,
    Hagalaz,
    Nauthiz,
    Isa,
    Jera,
    Eihwaz,
    Perthro,
    Algiz,
    Sowilo,
    Tiwaz,
    Berkano,
    Ehwaz,
    Mannaz,
    Laguz,
    Ingwaz,
    Dagaz,
    Othala,
}

/// <summary>Facts about <see cref="RuneType"/>: the row, the ætt and the wire name.</summary>
public static class RuneFacts
{
    /// <summary>How many runes the futhark has.</summary>
    public const int Count = 24;

    /// <summary>Runes per ætt.</summary>
    public const int PerAett = 8;

    /// <summary>All runes in futhark order.</summary>
    public static IReadOnlyList<RuneType> All { get; } = [.. Enum.GetValues<RuneType>()];

    public static Aett AettOf(RuneType rune) => (Aett)((int)rune / PerAett);

    /// <summary>The lower-case name used on the wire and in the database (<c>fehu</c>, <c>thurisaz</c>, ...).</summary>
    public static string WireName(RuneType rune) => rune.ToString().ToLowerInvariant();

    public static bool TryParse(string? wireName, out RuneType rune) =>
        Enum.TryParse(wireName, ignoreCase: true, out rune) && Enum.IsDefined(rune);
}
