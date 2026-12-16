namespace Bjarnoy.Domain.World;

/// <summary>
/// The world-name glob an admin role assignment uses to cover worlds, including ones created later
/// (<c>daily-*</c>, <c>Private ?</c>). Case-insensitive; <c>*</c> matches any run of characters (also none), <c>?</c>
/// exactly one character, every other character matches itself. The pattern <c>*</c> alone is the "all worlds" scope.
/// </summary>
public static class WorldPattern
{
    public const int MaxLength = 100;

    /// <summary>The pattern that covers every world, present and future.</summary>
    public const string AllWorlds = "*";

    /// <summary>Whether <paramref name="pattern"/> covers every world: it is made of <c>*</c> only (and is not empty).</summary>
    public static bool IsAllWorlds(string pattern)
    {
        ArgumentNullException.ThrowIfNull(pattern);
        return pattern.Length > 0 && pattern.All(c => c == '*');
    }

    public static bool Matches(string pattern, string name)
    {
        ArgumentNullException.ThrowIfNull(pattern);
        ArgumentNullException.ThrowIfNull(name);
        return Match(pattern.AsSpan(), name.AsSpan());
    }

    private static bool Match(ReadOnlySpan<char> pattern, ReadOnlySpan<char> name)
    {
        // Iterative glob with one backtrack point (the last '*'), linear in practice and immune to the exponential
        // blow-up a recursive matcher has on a pattern like "*a*a*a*b".
        int p = 0, n = 0, starP = -1, starN = 0;
        while (n < name.Length)
        {
            if (p < pattern.Length && pattern[p] == '*')
            {
                starP = p++;
                starN = n;
            }
            else if (p < pattern.Length
                && (pattern[p] == '?' || char.ToUpperInvariant(pattern[p]) == char.ToUpperInvariant(name[n])))
            {
                p++;
                n++;
            }
            else if (starP >= 0)
            {
                p = starP + 1;
                n = ++starN;
            }
            else
            {
                return false;
            }
        }

        while (p < pattern.Length && pattern[p] == '*')
        {
            p++;
        }

        return p == pattern.Length;
    }
}
