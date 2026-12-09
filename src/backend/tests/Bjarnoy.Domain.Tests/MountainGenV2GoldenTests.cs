using System.Text.Json;
using Bjarnoy.Domain.World;
using Bjarnoy.Domain.World.Peaks;

namespace Bjarnoy.Domain.Tests;

/// <summary>
/// Mountain generation version 2 (the peak rule), against <c>src/shared/mountain-gen-v2-golden.json</c>: the output of the
/// Python reference (<c>scripts/mountain-gen-v2/peak_rule.py</c>) over real islands of the compact and default presets.
/// For every golden island the input digest, the pieces, roles, shoulders, springs and gorges must match exactly, and the
/// world's terrain must be mountain exactly on the plan's cells. The frontend's <c>mountainGenV2.golden.test.ts</c> reads
/// the same file. Never regenerate it to make a test pass (<c>scripts/mountain-gen-v2/regen-golden.sh</c>).
/// </summary>
public class MountainGenV2GoldenTests
{
    private static readonly Lazy<List<JsonElement>> Islands = new(() =>
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(SharedFile("mountain-gen-v2-golden.json")));
        return [.. doc.RootElement.EnumerateArray().Select(e => e.Clone())];
    });

    public static TheoryData<int> Cases()
    {
        var data = new TheoryData<int>();
        for (var i = 0; i < Islands.Value.Count; i++)
        {
            data.Add(i);
        }

        return data;
    }

    private static string SharedFile(string name)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Bjarnoy.slnx")))
        {
            dir = dir.Parent;
        }

        return Path.Combine(dir?.Parent?.FullName ?? throw new InvalidOperationException("repo root not found"), "shared", name);
    }

    private static WorldGenerationOptions OptionsOf(JsonElement g)
    {
        var seed = g.GetProperty("seed").GetInt32();
        var radius = g.GetProperty("radius").GetInt32();
        return g.GetProperty("preset").GetString() switch
        {
            "compact" => WorldGenerationOptions.Compact(seed, radius),
            "default" => WorldGenerationOptions.ForSeed(seed) with { Radius = radius },
            var p => throw new InvalidOperationException($"unknown preset {p}"),
        };
    }

    private static readonly Dictionary<string, TerrainSampler> Samplers = [];

    private static TerrainSampler SamplerOf(JsonElement g)
    {
        var key = $"{g.GetProperty("preset").GetString()}:{g.GetProperty("radius").GetInt32()}:{g.GetProperty("seed").GetInt32()}";
        lock (Samplers)
        {
            if (!Samplers.TryGetValue(key, out var sampler))
            {
                Samplers[key] = sampler = new TerrainSampler(OptionsOf(g));
            }

            return sampler;
        }
    }

    private static IslandShape ShapeOf(JsonElement g, TerrainSampler sampler) =>
        sampler.IslandShapeAt(g.GetProperty("cellCol").GetInt32(), g.GetProperty("cellRow").GetInt32())
            ?? throw new InvalidOperationException("golden island has no shape");

    private static List<string> Rows(JsonElement array) => [.. array.EnumerateArray().Select(e => e.GetRawText())];

    private static string Role(PeakCellRole r) => r switch
    {
        PeakCellRole.Summit => "summit",
        PeakCellRole.Crest => "crest",
        _ => "shoulder",
    };

    private static string Kind(PeakPieceKind k) => k switch
    {
        PeakPieceKind.Core => "core",
        PeakPieceKind.Main => "main",
        PeakPieceKind.Arm => "arm",
        _ => "foothill",
    };

    [Theory]
    [MemberData(nameof(Cases))]
    public void Input_and_plan_match_the_golden(int index)
    {
        var g = Islands.Value[index];
        var sampler = SamplerOf(g);
        var input = sampler.PeakIslandInput(ShapeOf(g, sampler));
        Assert.Equal(g.GetProperty("land").GetInt32(), input.Land.Count);
        Assert.Equal(g.GetProperty("eligible").GetInt32(), input.Eligible.Count);
        Assert.Equal(g.GetProperty("inputDigest").GetUInt32(), input.Digest());

        var plan = PeakRule.Plan(sampler.PeakSeed, input);

        var pieces = plan.Pieces.Select(p => JsonSerializer.Serialize(new object[]
        {
            p.Name, p.Anchor.Q, p.Anchor.R, p.Rotation, p.Range, Kind(p.Kind),
            p.Cells.Select(c => new[] { c.Q, c.R }).ToArray(),
            p.Exits.Select(e => new[] { e.Cell.Q, e.Cell.R, e.Dir }).ToArray(),
        })).ToList();
        Assert.Equal(Rows(g.GetProperty("pieces")), pieces);

        var roles = plan.Roles.OrderBy(kv => kv.Key.Q).ThenBy(kv => kv.Key.R)
            .Select(kv => JsonSerializer.Serialize(new object[] { kv.Key.Q, kv.Key.R, Role(kv.Value) })).ToList();
        Assert.Equal(Rows(g.GetProperty("roles")), roles);

        var shoulders = plan.Shoulders.OrderBy(c => c.Q).ThenBy(c => c.R)
            .Select(c => JsonSerializer.Serialize(new[] { c.Q, c.R })).ToList();
        Assert.Equal(Rows(g.GetProperty("shoulders")), shoulders);

        var springs = plan.Springs.Select(s => JsonSerializer.Serialize(new object[]
        {
            s.Look, s.LookAnchor.Q, s.LookAnchor.R, s.LookRotation, s.Cell.Q, s.Cell.R, s.Edge,
            s.Tier == PeakSpringTier.Reads ? "reads" : "plain",
        })).ToList();
        Assert.Equal(Rows(g.GetProperty("springs")), springs);

        var gorges = plan.Gorges.Select(x => JsonSerializer.Serialize(new[] { x.Cell.Q, x.Cell.R, x.EdgeA, x.EdgeB })).ToList();
        Assert.Equal(Rows(g.GetProperty("gorges")), gorges);
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void Terrain_is_mountain_exactly_on_the_plan_and_shapes_follow_the_roles(int index)
    {
        var g = Islands.Value[index];
        var sampler = SamplerOf(g);
        var plan = sampler.PeakPlanFor(ShapeOf(g, sampler))!;
        var input = sampler.PeakIslandInput(ShapeOf(g, sampler));
        foreach (var c in input.Land)
        {
            var isMountain = sampler.SeedTerrainAt(c) == Terrain.Mountain;
            Assert.Equal(plan.Mountains.Contains(c), isMountain);
            Assert.Same(plan, sampler.PeakPlanAt(c));
            if (isMountain)
            {
                var expected = plan.Roles[c] switch
                {
                    PeakCellRole.Summit => MountainShape.Cone,
                    PeakCellRole.Crest => MountainShape.Saddleback,
                    _ => plan.Shoulders.Contains(c) ? MountainShape.Corrie : MountainShape.Table,
                };
                Assert.Equal(expected, sampler.MountainShapeAt(c));
            }
        }
    }

    [Fact]
    public void A_version_1_world_has_no_peak_plan()
    {
        var sampler = new TerrainSampler(WorldGenerationOptions.Compact(1, 300) with { MountainGenVersion = MountainGenVersions.V1 });
        var g = Islands.Value[0];
        Assert.Null(sampler.PeakPlanFor(ShapeOf(g, sampler)));
        Assert.Null(sampler.PeakPlanAt(new HexCoord(-177, -20)));
    }

    [Fact]
    public void Hash2Int_is_the_hash_before_its_division()
    {
        for (var i = -5; i < 20; i++)
        {
            Assert.Equal(ValueNoise.Hash2(i, i * 7, 31 + i), ValueNoise.Hash2Int(i, i * 7, 31 + i) / 100000.0);
        }
    }

    [Fact]
    public void Catalogue_data_equals_the_shared_catalogue()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(SharedFile("peak-catalogue.json")));
        var root = doc.RootElement;
        static HexCoord Cell(JsonElement e) => new(e[0].GetInt32(), e[1].GetInt32());
        static PeakExitDef Exit(JsonElement e) => new(Cell(e[0]), e[1].GetInt32());

        var pieces = root.GetProperty("pieces").EnumerateArray().ToList();
        Assert.Equal(pieces.Count, PeakCatalogueData.Pieces.Length);
        for (var i = 0; i < pieces.Count; i++)
        {
            var p = pieces[i];
            var d = PeakCatalogueData.Pieces[i];
            Assert.Equal(p.GetProperty("name").GetString(), d.Name);
            Assert.Equal(p.GetProperty("size").GetInt32(), d.Size);
            Assert.Equal(p.GetProperty("cells").EnumerateArray().Select(Cell), d.Cells);
            Assert.Equal(p.GetProperty("exits").EnumerateArray().Select(Exit), d.Exits);
        }

        var looks = root.GetProperty("looks").EnumerateArray().ToList();
        Assert.Equal(looks.Count, PeakCatalogueData.Looks.Length);
        for (var i = 0; i < looks.Count; i++)
        {
            var l = looks[i];
            var d = PeakCatalogueData.Looks[i];
            Assert.Equal(l.GetProperty("name").GetString(), d.Name);
            Assert.Equal(l.GetProperty("cells").EnumerateArray().Select(Cell), d.Cells);
            Assert.Equal(l.GetProperty("exits").EnumerateArray().Select(Exit), d.Exits);
            Assert.Equal(Cell(l.GetProperty("outflowCell")), d.OutflowCell);
            Assert.Equal(l.GetProperty("outflowEdge").GetInt32(), d.OutflowEdge);
            Assert.Equal(l.GetProperty("readability").EnumerateArray().Select(e => e.GetString()), d.Readability);
            Assert.Equal(l.GetProperty("base").GetString(), d.Base);
        }

        var gorge = root.GetProperty("gorge");
        Assert.Equal(PeakCatalogueData.GorgePiece, gorge.GetProperty("piece").GetString());
        Assert.Equal(gorge.GetProperty("edges").EnumerateArray().Select(e => e.GetInt32()), PeakCatalogueData.GorgeEdges);
        Assert.Equal(PeakCatalogueData.GorgeBase, gorge.GetProperty("base").GetString());
        Assert.Equal(PeakCatalogueData.GorgeBaseRot, gorge.GetProperty("baseRot").GetInt32());
    }
}
