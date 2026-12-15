using System.Diagnostics;
using Bjarnoy.Domain.World;
using CsBench;

var specs = new (int seed, int radius, int[] idx)[]
{
    (1, 1000, new[] { 51, 33, 38 }),
    (676522584, 4000, new[] { 904 }),
};
var p = new V3Params();
int onlySpec = int.Parse(Environment.GetEnvironmentVariable("ONLY") ?? "-1");
int specNo = -1;
foreach (var (seed, radius, idxs) in specs)
{
    specNo++;
    if (onlySpec >= 0 && specNo != onlySpec) continue;
    var sw0 = Stopwatch.StartNew();
    var options = WorldGenerationOptions.ForSeed(seed) with { Radius = radius, GenerationVersion = 2 };
    var world = new WorldGenerator(options).Generate();
    var sampler = new TerrainSampler(options);
    Console.Error.WriteLine($"world seed {seed} generated in {sw0.ElapsedMilliseconds} ms, {world.Islands.Count} islands");
    foreach (int idx in idxs)
    {
        var gi = world.Islands.First(i => i.Index == idx);
        var tiles = gi.Tiles.Select(t => (q: t.Q, r: t.R)).OrderBy(t => t.q).ThenBy(t => t.r).ToList();
        int islSeed = checked(seed + idx * 104_729);
        var isl = Gen.BuildIsland(tiles, (q, r) => sampler.TerrainAt(new HexCoord(q, r)), islSeed);

        for (int w = 0; w < int.Parse(Environment.GetEnvironmentVariable("WARM") ?? "1"); w++) Gen.GenerateV3(isl, p); // warm-up
        var times = new List<double>();
        Result res = null;
        for (int k = 0; k < 5; k++)
        {
            long t0 = Stopwatch.GetTimestamp();
            res = Gen.GenerateV3(isl, p);
            times.Add(Stopwatch.GetElapsedTime(t0).TotalMilliseconds);
        }
        times.Sort();
        if (Prof.On) { Prof.T.Clear(); for (int k = 0; k < 5; k++) Gen.GenerateV3(isl, p); Console.WriteLine($"  prof idx={idx} (avg of 5, ms): " + string.Join(" ", Prof.T.Select(kv => $"{kv.Key}={kv.Value / 5:F2}"))); }

        var bogCnt = new int[3];
        long bogChk = 0;
        foreach (int k in res.Bog.Keys) { byte kind = res.Bog[k]; bogCnt[kind]++; bogChk += (long)k * 31 + kind; }
        var roleCnt = new int[4];
        foreach (var l in res.Lakes) roleCnt[(int)l.Role]++;
        long riverChk = 0;
        foreach (var kv in res.RiverNext) riverChk += (long)kv.Key * 31 + kv.Value;
        long springChk = 0;
        for (int k = 0; k < res.Starts.Count; k++) springChk += (long)(k + 1) * res.Starts[k];
        long lakeChk = 0;
        foreach (var l in res.Lakes) { long s = 0; foreach (int t in l.Tiles) s += t; lakeChk += s * 7 + l.Anchor + (int)l.Role; }
        long flowChk = 0;
        foreach (var kv in res.Flow) flowChk += (long)kv.Key * 31 + kv.Value;
        Console.WriteLine($"island seed={seed} idx={idx}: tiles={tiles.Count} bog(moss={bogCnt[0]},lake={bogCnt[2 - 1]},shore={bogCnt[2]}) lakes(river={roleCnt[0]},still={roleCnt[1]},spawn={roleCnt[2]},sink={roleCnt[3]}) rivertiles={res.RiverNext.Count} mouths={res.Mouths.Count} springs={res.Starts.Count} riverChk={riverChk} bogChk={bogChk} springChk={springChk} lakeChk={lakeChk} flowChk={flowChk}");
        Console.WriteLine($"  timing seed={seed} idx={idx}: median={times[2]:F2} ms runs=[{string.Join(", ", times.Select(t => t.ToString("F2")))}]");
    }
}
