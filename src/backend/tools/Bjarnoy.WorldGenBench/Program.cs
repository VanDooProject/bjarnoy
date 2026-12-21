// World generation benchmark: generates each world (seed x generation version x radius) with Bjarnoy.Domain's
// WorldGenerator and prints where the time goes, as Markdown. See docs/tech/performance.md, "World generation benchmark".
//
//   cd src/backend
//   dotnet run -c Release --project tools/Bjarnoy.WorldGenBench -- --seeds 1 --versions 1,2 --radii 1000,2000,4000
//   dotnet run -c Release --project tools/Bjarnoy.WorldGenBench -- --seeds 114469760 --versions 1 --radii 4000   # Milfgard
//   DOTNET_PROCESSOR_COUNT=2 dotnet run -c Release --project tools/Bjarnoy.WorldGenBench -- ...   # fewer generation threads
using System.Diagnostics;
using System.Globalization;
using Bjarnoy.Domain.World;

const string Usage = """
    world generation benchmark: generates each world and prints its timings as Markdown

      --seeds LIST     seeds, e.g. 1-3 or 114469760,676522584 (default 1)
      --versions LIST  generation versions, e.g. 1,2 (default 1,2)
      --radii LIST     world radii (default 1000,2000,4000; 4000 is the production size)
      --runs N         runs per world; the table shows each run (default 1)
      --slowest N      slowest islands listed per world (default 5; 0 for none)

    Wall times are per stage; phase times are CPU time summed over the generator's threads
    (WorldGenerator.MaxParallelism, every core but one). A warm-up world runs first so JIT time is not counted.
    """;

var argv = args.ToList();
if (argv.Contains("--help") || argv.Contains("-h"))
{
    Console.WriteLine(Usage);
    return 0;
}

string? Opt(string name)
{
    var i = argv.IndexOf(name);
    return i >= 0 && i + 1 < argv.Count ? argv[i + 1] : null;
}

List<int> seeds, versions, radii;
int runs, slowest;
try
{
    seeds = ParseList(Opt("--seeds") ?? "1");
    versions = ParseList(Opt("--versions") ?? "1,2");
    radii = ParseList(Opt("--radii") ?? "1000,2000,4000");
    runs = int.Parse(Opt("--runs") ?? "1", CultureInfo.InvariantCulture);
    slowest = int.Parse(Opt("--slowest") ?? "5", CultureInfo.InvariantCulture);
}
catch (FormatException ex)
{
    Console.Error.WriteLine(ex.Message);
    Console.Error.WriteLine(Usage);
    return 2;
}

// Warm-up: JIT every generator path once (both versions, green and wasted islands) on a small world.
foreach (var version in versions)
{
    _ = new WorldGenerator(WorldGenerationOptions.Compact(1) with { GenerationVersion = version }).Generate();
}

Console.WriteLine(Invariant(
    $"machine: {Environment.ProcessorCount} logical cores, {WorldGenerator.MaxParallelism} generation threads, {Environment.OSVersion}, .NET {Environment.Version}"));
Console.WriteLine();

var stages = Enum.GetValues<WorldGenerationStage>();
var phases = Enum.GetValues<WorldGenerationPhase>();
Console.WriteLine(
    "| seed | v | radius | run | islands (green+wasted) | land hexes | total s | " +
    string.Join(" | ", stages.Select(s => $"{s} s")) + " | " +
    string.Join(" | ", phases.Select(p => $"{p} cpu s")) + " | peak plans | allocated GB |");
Console.WriteLine("|" + string.Concat(Enumerable.Repeat("---:|", 9 + stages.Length + phases.Length)));

var slowLines = new List<string>();
foreach (var seed in seeds)
{
    foreach (var version in versions)
    {
        foreach (var radius in radii)
        {
            for (var run = 1; run <= runs; run++)
            {
                GC.Collect();
                var options = WorldGenerationOptions.ForSeed(seed) with { Radius = radius, GenerationVersion = version };
                var profile = new WorldGenerationProfile();
                var allocatedBefore = GC.GetTotalAllocatedBytes(precise: false);
                var clock = Stopwatch.StartNew();
                var world = new WorldGenerator(options, profile).Generate();
                clock.Stop();
                var allocated = (GC.GetTotalAllocatedBytes(precise: false) - allocatedBefore) / 1e9;

                var green = world.Islands.Count(i => !i.IsWasted);
                var wasted = world.Islands.Count - green;
                Console.WriteLine(Invariant(
                    $"| {seed} | {version} | {radius} | {run} | {green}+{wasted} | {world.LandTileCount} | {clock.Elapsed.TotalSeconds:F2} | ") +
                    string.Join(" | ", stages.Select(s => Invariant($"{profile.Stage(s).TotalSeconds:F2}"))) + " | " +
                    string.Join(" | ", phases.Select(p => Invariant($"{profile.Phase(p).TotalSeconds:F2}"))) +
                    Invariant($" | {profile.Count(WorldGenerationPhase.PeakPlans)} | {allocated:F1} |"));

                if (run == 1 && slowest > 0)
                {
                    slowLines.Add(Invariant($"seed {seed} v{version} radius {radius}: ") + string.Join(", ",
                        profile.Islands.OrderByDescending(i => i.Elapsed).Take(slowest).Select(i =>
                            Invariant($"#{i.Index}{(i.Wasted ? " wasted" : string.Empty)} {i.Tiles} hexes {i.Elapsed.TotalSeconds:F2} s"))));
                }
            }
        }
    }
}

if (slowLines.Count > 0)
{
    Console.WriteLine();
    Console.WriteLine("slowest islands (rivers to start positions, one thread each):");
    foreach (var line in slowLines)
    {
        Console.WriteLine("- " + line);
    }
}

return 0;

static string Invariant(FormattableString text) => text.ToString(CultureInfo.InvariantCulture);

static List<int> ParseList(string text)
{
    var result = new List<int>();
    foreach (var part in text.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
    {
        var dash = part.IndexOf('-', 1);
        if (dash < 0)
        {
            result.Add(int.Parse(part, CultureInfo.InvariantCulture));
            continue;
        }

        var from = int.Parse(part[..dash], CultureInfo.InvariantCulture);
        var to = int.Parse(part[(dash + 1)..], CultureInfo.InvariantCulture);
        for (var s = from; s <= to; s++)
        {
            result.Add(s);
        }
    }

    return result;
}
