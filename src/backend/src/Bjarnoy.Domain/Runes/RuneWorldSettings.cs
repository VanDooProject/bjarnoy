namespace Bjarnoy.Domain.Runes;

/// <summary>What the wizard suggests for the rune copies of a world, from its size and the expected players.</summary>
/// <param name="FreeIslands">Islands a player could settle (no wasted islands).</param>
/// <param name="ExpectedPlayers">The admin's expected player count the suggestion was made for.</param>
/// <param name="ByIslands">Copies the free islands can hold.</param>
/// <param name="ByPlayers">Copies the expected players can use.</param>
/// <param name="Recommended">The copies to start with: the smaller of both, never below <see cref="RuneWorldSettings.MinCopies"/>.</param>
public readonly record struct RuneCopiesSuggestion(
    int FreeIslands, int ExpectedPlayers, int ByIslands, int ByPlayers, int Recommended);

/// <summary>The Bifröst pacing of a world.</summary>
/// <param name="StartAfter">Time after the world start before the first circle wakes.</param>
/// <param name="WakeInterval">How often a circle wakes.</param>
/// <param name="LeadTime">How long the aurora shows on the map before its circle wakes.</param>
public readonly record struct BifrostPacing(TimeSpan StartAfter, TimeSpan WakeInterval, TimeSpan LeadTime);

/// <summary>
/// The per-world rune settings an admin sets when activating a world (<c>runes.md</c>, per-world settings): the rules the
/// values must obey and the suggestion math of the wizard.
/// </summary>
public static class RuneWorldSettings
{
    /// <summary>Bindrunes use an extra copy of the partner rune, so every rune needs at least two copies.</summary>
    public const int MinCopies = 2;

    /// <summary>One copy is 24 runestones plus 24 hörgr, and every island holds one runestone.</summary>
    public const int IslandsPerCopy = 48;

    /// <summary>Players one copy of the 24 runes is meant for.</summary>
    public const int PlayersPerCopy = 200;

    /// <summary>Starting value: the first circle wakes 14 days after the world start.</summary>
    public static readonly TimeSpan DefaultStartAfter = TimeSpan.FromDays(14);

    /// <summary>Starting value: one circle wakes every 12 hours.</summary>
    public static readonly TimeSpan DefaultWakeInterval = TimeSpan.FromHours(12);

    /// <summary>Starting value: the aurora shows 48 hours before its circle wakes.</summary>
    public static readonly TimeSpan DefaultLeadTime = TimeSpan.FromHours(48);

    public static BifrostPacing DefaultPacing => new(DefaultStartAfter, DefaultWakeInterval, DefaultLeadTime);

    public static RuneCopiesSuggestion Suggest(int freeIslands, int expectedPlayers)
    {
        var islands = Math.Max(0, freeIslands);
        var players = Math.Max(0, expectedPlayers);
        var byIslands = islands / IslandsPerCopy;
        var byPlayers = (int)Math.Round(players / (double)PlayersPerCopy, MidpointRounding.AwayFromZero);
        var recommended = Math.Max(MinCopies, Math.Min(byIslands, byPlayers));
        return new RuneCopiesSuggestion(islands, players, byIslands, byPlayers, recommended);
    }

    public static bool IsValidCopies(int copies) => copies >= MinCopies;

    public static bool IsValidPacing(BifrostPacing pacing) =>
        pacing.StartAfter > TimeSpan.Zero && pacing.WakeInterval > TimeSpan.Zero && pacing.LeadTime > TimeSpan.Zero;
}
