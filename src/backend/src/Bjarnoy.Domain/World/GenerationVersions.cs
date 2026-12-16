namespace Bjarnoy.Domain.World;

/// <summary>
/// The world generation versions. A world stores the version it was generated with, so a new generation rule can
/// ship for new worlds without moving a single hex of existing ones. Version 2 is where the peak mountain rule
/// starts; wasted and frozen islands still use the version-1 mountain rule, whatever the world's version.
/// </summary>
public static class GenerationVersions
{
    /// <summary>Version 1: <see cref="TerrainSampler.MountainV1At"/> plus the per-hex <c>MountainShape</c> art.</summary>
    public const int V1 = 1;

    /// <summary>
    /// Version 2: the peak rule (<see cref="Peaks.PeakRule"/>): ranges of placed pieces along the island's spine, a
    /// mountain exactly on the cells of the island's <see cref="Peaks.PeakPlan"/>.
    /// </summary>
    public const int V2 = 2;

    /// <summary>
    /// Version 3: terrain and mountains exactly as version 2; only the island's rivers and bogland differ, from
    /// <see cref="V3.V3Water"/> (computed on demand per island and never stored, see <see cref="IslandWater"/>).
    /// </summary>
    public const int V3 = 3;

    /// <summary>The version a new world gets.</summary>
    public const int NewWorldDefault = V2;

    /// <summary>The highest version this build generates.</summary>
    public const int Latest = V3;
}
