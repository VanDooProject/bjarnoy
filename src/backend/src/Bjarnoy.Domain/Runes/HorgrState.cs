namespace Bjarnoy.Domain.Runes;

/// <summary>Where a hörgr (stone circle) is in its life (<c>docs/design/runes.md</c>, "Hörgr").</summary>
public enum HorgrState
{
    /// <summary>The circle sleeps until the Bifröst wakes it. Every hörgr starts here.</summary>
    Sleeping,

    /// <summary>The circle is awake and holds its rune.</summary>
    Awake,

    /// <summary>The rune was taken; the circle is empty until the Bifröst wakes it again.</summary>
    Empty,
}

public static class HorgrStates
{
    public static string WireName(HorgrState state) => state.ToString().ToLowerInvariant();
}
