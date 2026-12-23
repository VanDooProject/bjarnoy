using Bjarnoy.Domain.World;

namespace Bjarnoy.Domain.Tests;

public class GenerationVersionTests
{
    [Fact]
    public void Default_options_use_the_new_world_default_version()
    {
        Assert.Equal(GenerationVersions.NewWorldDefault, WorldGenerationOptions.ForSeed(1).GenerationVersion);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(GenerationVersions.Latest + 1)]
    public void Validate_rejects_a_version_this_build_does_not_generate(int version)
    {
        var options = WorldGenerationOptions.ForSeed(1) with { GenerationVersion = version };

        Assert.Throws<ArgumentOutOfRangeException>(options.Validate);
    }

    [Fact]
    public void Validate_accepts_version_1()
    {
        WorldGenerationOptions.ForSeed(1).Validate();
        (WorldGenerationOptions.ForSeed(1) with { GenerationVersion = GenerationVersions.V1 }).Validate();
    }

    [Theory]
    [InlineData(AssetPack.Default, "default")]
    [InlineData(AssetPack.Snow, "snow")]
    public void Asset_pack_wire_names_round_trip(AssetPack pack, string wire)
    {
        Assert.Equal(wire, pack.ToWireName());
        Assert.True(AssetPacks.TryParseWire(wire, out var parsed));
        Assert.Equal(pack, parsed);
    }

    [Fact]
    public void An_unknown_asset_pack_wire_name_does_not_parse()
    {
        Assert.False(AssetPacks.TryParseWire("autumn", out _));
        Assert.False(AssetPacks.TryParseWire(null, out _));
    }

    [Theory]
    [InlineData(MountainStyle.SingleTile, "singleTile")]
    [InlineData(MountainStyle.Peak, "peak")]
    public void Mountain_style_wire_names_round_trip(MountainStyle style, string wire)
    {
        Assert.Equal(wire, style.ToWireName());
        Assert.True(MountainStyles.TryParseWire(wire, out var parsed));
        Assert.Equal(style, parsed);
    }

    [Fact]
    public void Unknown_mountain_style_wire_name_does_not_parse()
    {
        Assert.False(MountainStyles.TryParseWire("volcano", out _));
    }
}
