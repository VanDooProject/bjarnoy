using System.Collections.Concurrent;
using System.Diagnostics;

namespace Bjarnoy.Domain.World;

/// <summary>
/// Where a <see cref="WorldGenerator.Generate"/> run spends its time, for the world generation benchmark
/// (<c>tools/Bjarnoy.WorldGenBench</c>, docs/tech/performance.md "World generation"). Pass one to the generator to
/// fill it; without one the generator measures nothing.
/// </summary>
/// <remarks>
/// <para>
/// Stages (<see cref="WorldGenerationStage"/>) run one after the other and are wall-clock times. Phases
/// (<see cref="WorldGenerationPhase"/>) run inside the parallel per-island and per-box loops, so their times are summed
/// over all threads: CPU time, comparable between machines with a different core count, and larger than the wall time of
/// the stage they run in.
/// </para>
/// <para>
/// Peak plans (generation version 2) are built lazily by <see cref="TerrainSampler"/> on the first terrain read of an
/// island, which is inside the landmass scan; <see cref="WorldGenerationPhase.PeakPlans"/> counts that time, and the
/// landmass phase includes it.
/// </para>
/// </remarks>
public sealed class WorldGenerationProfile
{
    private readonly long[] _stageTicks = new long[Enum.GetValues<WorldGenerationStage>().Length];
    private readonly long[] _phaseTicks = new long[Enum.GetValues<WorldGenerationPhase>().Length];
    private readonly long[] _phaseCounts = new long[Enum.GetValues<WorldGenerationPhase>().Length];
    private readonly ConcurrentBag<IslandTiming> _islands = [];

    /// <summary>Wall time of a stage.</summary>
    public TimeSpan Stage(WorldGenerationStage stage) => Stopwatch.GetElapsedTime(0, Volatile.Read(ref _stageTicks[(int)stage]));

    /// <summary>CPU time of a phase, summed over all threads.</summary>
    public TimeSpan Phase(WorldGenerationPhase phase) => Stopwatch.GetElapsedTime(0, Volatile.Read(ref _phaseTicks[(int)phase]));

    /// <summary>How often a phase ran (islands, boxes or peak plans).</summary>
    public long Count(WorldGenerationPhase phase) => Volatile.Read(ref _phaseCounts[(int)phase]);

    /// <summary>Per-island build time (rivers to start positions), in no particular order.</summary>
    public IReadOnlyCollection<IslandTiming> Islands => _islands;

    internal void AddStage(WorldGenerationStage stage, long startTimestamp) =>
        Interlocked.Add(ref _stageTicks[(int)stage], Stopwatch.GetTimestamp() - startTimestamp);

    /// <summary>Adds the time since <paramref name="startTimestamp"/> to a phase and returns the current timestamp.</summary>
    internal long AddPhase(WorldGenerationPhase phase, long startTimestamp)
    {
        var now = Stopwatch.GetTimestamp();
        Interlocked.Add(ref _phaseTicks[(int)phase], now - startTimestamp);
        Interlocked.Increment(ref _phaseCounts[(int)phase]);
        return now;
    }

    internal void AddIsland(int index, bool wasted, int tiles, long startTimestamp) =>
        _islands.Add(new IslandTiming(index, wasted, tiles, Stopwatch.GetElapsedTime(startTimestamp)));
}

/// <summary>One island's build time in a <see cref="WorldGenerationProfile"/>.</summary>
public readonly record struct IslandTiming(int Index, bool Wasted, int Tiles, TimeSpan Elapsed);

/// <summary>The sequential stages of <see cref="WorldGenerator.Generate"/>.</summary>
public enum WorldGenerationStage
{
    GreenLandmasses,
    GreenIslands,
    WastedLandmasses,
    WastedIslands,
    Names,
}

/// <summary>The per-island and per-box work inside the stages, timed per thread and summed.</summary>
public enum WorldGenerationPhase
{
    /// <summary>Scanning one island box for land and flood-filling what it finds (includes <see cref="PeakPlans"/>).</summary>
    Landmasses,

    /// <summary>Building one green island's peak plan (generation version 2), wherever it is first needed.</summary>
    PeakPlans,

    /// <summary>Green islands: rivers, bogs and inland lakes (<c>RiverGenerator.GenerateWithBogs</c>). Wasted: lava streams.</summary>
    Rivers,

    Giants,
    Camps,

    /// <summary>The whale-road water camps off a green island's coast.</summary>
    WhaleRoads,
    StartPositions,

    /// <summary>Wasted islands: Utgard's walls, the Jötun towers and Naglfar.</summary>
    Endgame,

    /// <summary>Wasted islands: the water they enclose.</summary>
    EnclosedWater,
}
