namespace Bjarnoy.Domain.World;

/// <summary>
/// The versions of the green-island mountain generation rule. A world stores the version it was generated with, so
/// a new rule can ship for new worlds without moving a single hex of existing ones. Wasted and frozen islands
/// always use version 1, whatever the world's version.
/// </summary>
public static class MountainGenVersions
{
    /// <summary>Version 1: <see cref="TerrainSampler.MountainV1At"/> plus the per-hex <c>MountainShape</c> art.</summary>
    public const int V1 = 1;

    /// <summary>
    /// Version 2: the peak rule (<see cref="Peaks.PeakRule"/>): ranges of placed pieces along the island's spine, a
    /// mountain exactly on the cells of the island's <see cref="Peaks.PeakPlan"/>.
    /// </summary>
    public const int V2 = 2;

    /// <summary>The version a new world gets.</summary>
    public const int NewWorldDefault = V2;

    /// <summary>The highest version this build generates.</summary>
    public const int Latest = V2;
}
