using Bjarnoy.Domain.World;
using Bjarnoy.Infrastructure.World;
using SkiaSharp;

namespace Bjarnoy.Infrastructure.Tests.World;

public class FogMaskPngEncoderTests
{
    [Fact]
    public void Encodes_a_decodable_png_of_the_buffers_dimensions()
    {
        var bounds = FogMaskLayout.WorldBounds(3);
        var mask = FogMaskGenerator.Generate(bounds, [], new HashSet<HexCoord>());

        var png = FogMaskPngEncoder.Encode(mask);

        using var bitmap = SKBitmap.Decode(png);
        Assert.Equal(bounds.Width, bitmap.Width);
        Assert.Equal(bounds.Height, bitmap.Height);
    }

    [Fact]
    public void Channels_match_the_mask_format_layout_from_the_design_doc()
    {
        // §2.2: R = unknown, G = outOfSight, B = noise seed, A = reserved (opaque).
        var source = new FogVisionSource(HexCoord.Origin, ExploredRadius: 3, VisibleRadius: 1);
        var bounds = FogMaskLayout.WorldBounds(6);
        var mask = FogMaskGenerator.Generate(bounds, [source], new HashSet<HexCoord>());

        var png = FogMaskPngEncoder.Encode(mask);

        using var bitmap = SKBitmap.Decode(png);
        var originTexel = FogMaskLayout.ToTexel(HexCoord.Origin);
        var originCell = mask[originTexel];
        var pixel = bitmap.GetPixel(originTexel.U - bounds.MinU, originTexel.V - bounds.MinV);

        Assert.Equal(originCell.Unknown, pixel.Red);
        Assert.Equal(originCell.OutOfSight, pixel.Green);
        Assert.Equal(originCell.Lump, pixel.Blue);
        Assert.Equal(byte.MaxValue, pixel.Alpha);
    }

    [Fact]
    public void Every_pixel_round_trips_in_row_major_order()
    {
        // A non-square, off-origin mask with sources, so a swapped axis, a row offset or a channel mix-up shows somewhere.
        var sources = new[]
        {
            new FogVisionSource(new HexCoord(2, -1), ExploredRadius: 4, VisibleRadius: 2),
            new FogVisionSource(new HexCoord(-3, 2), ExploredRadius: 3, VisibleRadius: 1),
        };
        var world = FogMaskLayout.WorldBounds(8);
        var bounds = new MaskBounds(world.MinU + 3, world.MinV + 1, world.MaxU - 1, world.MaxV - 5);
        var mask = FogMaskGenerator.Generate(bounds, sources, new HashSet<HexCoord>());

        var png = FogMaskPngEncoder.Encode(mask);

        using var bitmap = SKBitmap.Decode(png);
        Assert.Equal(bounds.Width, bitmap.Width);
        Assert.Equal(bounds.Height, bitmap.Height);
        for (var v = bounds.MinV; v < bounds.MaxV; v++)
        {
            for (var u = bounds.MinU; u < bounds.MaxU; u++)
            {
                var cell = mask[new MaskTexel(u, v)];
                Assert.Equal(new SKColor(cell.Unknown, cell.OutOfSight, cell.Lump, byte.MaxValue), bitmap.GetPixel(u - bounds.MinU, v - bounds.MinV));
            }
        }
    }

    [Fact]
    public void Encoding_is_deterministic_for_the_same_mask()
    {
        var bounds = FogMaskLayout.WorldBounds(4);
        var mask = FogMaskGenerator.Generate(bounds, [], new HashSet<HexCoord>());

        var first = FogMaskPngEncoder.Encode(mask);
        var second = FogMaskPngEncoder.Encode(mask);

        Assert.Equal(first, second);
    }
}
