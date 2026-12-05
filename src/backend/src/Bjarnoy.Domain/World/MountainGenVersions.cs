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

    /// <summary>The version a new world gets. The peak-rule port flips this to 2.</summary>
    public const int NewWorldDefault = V1;

    /// <summary>The highest version this build generates.</summary>
    public const int Latest = V1;
}
