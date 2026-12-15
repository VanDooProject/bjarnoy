using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Runes;

/// <summary>
/// The Bifröst (<c>docs/design/runes.md</c>, "The loop" steps 1 and 2): the first aurora stands over a hörgr at the midgame start,
/// then one more every wake interval; each aurora's circle wakes the lead time after it appeared. Pure: schedule and pick depend only
/// on the settings, the world seed and the aurora's index, so the same world always plays out the same way. All instants are game time.
/// </summary>
public static class Bifrost
{
    private const int PickSalt = 15_485_863;

    /// <summary>
    /// Starting value: how far an awake hörgr clears the fog for every player of the world, as the Longhouse level whose sight it
    /// has (the same fixed small sight a beach camp has, <see cref="FogVisionRadii.BeachCampSightLevel"/>).
    /// </summary>
    public const int AwakeHorgrSightLevel = FogVisionRadii.BeachCampSightLevel;

    /// <summary>The game instant the <paramref name="auroraIndex"/>th aurora (0 based) appears.</summary>
    public static DateTimeOffset AuroraAt(DateTimeOffset midgameStart, TimeSpan wakeInterval, int auroraIndex)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(auroraIndex);
        return midgameStart + (wakeInterval * auroraIndex);
    }

    /// <summary>The game instant the circle of an aurora that appeared at <paramref name="auroraAt"/> wakes.</summary>
    public static DateTimeOffset WakesAt(DateTimeOffset auroraAt, TimeSpan leadTime) => auroraAt + leadTime;

    /// <summary>
    /// How many auroras have appeared by <paramref name="gameNow"/>: the first at the midgame start, then one per wake interval.
    /// Zero before the start. A non-positive interval counts as one aurora only (nothing paces the next).
    /// </summary>
    public static int AurorasDue(DateTimeOffset midgameStart, TimeSpan wakeInterval, DateTimeOffset gameNow)
    {
        if (gameNow < midgameStart)
        {
            return 0;
        }

        if (wakeInterval <= TimeSpan.Zero)
        {
            return 1;
        }

        var elapsed = gameNow - midgameStart;
        return (int)Math.Min(int.MaxValue - 1, (elapsed.Ticks / wakeInterval.Ticks) + 1);
    }

    /// <summary>
    /// The sleeping hörgr the <paramref name="auroraIndex"/>th aurora stands over, or <see langword="null"/> when none is left.
    /// Seeded by the world seed and the index; the order of <paramref name="sleeping"/> does not matter (hörgr hexes are unique).
    /// </summary>
    public static HexCoord? PickHorgr(IReadOnlyCollection<HexCoord> sleeping, int seed, int auroraIndex)
    {
        ArgumentNullException.ThrowIfNull(sleeping);
        if (sleeping.Count == 0)
        {
            return null;
        }

        return sleeping
            .OrderBy(h => ValueNoise.Hash2Int(h.Q, h.R, seed + PickSalt + auroraIndex))
            .ThenBy(h => h.Q)
            .ThenBy(h => h.R)
            .First();
    }

    /// <summary>The fog source an awake hörgr at <paramref name="coord"/> gives every player of the world.</summary>
    public static FogVisionSource AwakeVisionSource(HexCoord coord) =>
        new(coord, FogVisionRadii.ExploredRadius(AwakeHorgrSightLevel), FogVisionRadii.VisibleRadius(AwakeHorgrSightLevel));
}
