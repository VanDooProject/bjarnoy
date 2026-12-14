using Bjarnoy.Domain.World;
using SkiaSharp;

namespace Bjarnoy.Infrastructure.World;

/// <summary>
/// Encodes a <see cref="FogMaskBuffer"/> as an RGBA8 PNG, per
/// <c>docs/design/map-fog-v2.md</c> §2.2's channel layout: R = <see
/// cref="FogMaskCell.Unknown"/>, G = <see cref="FogMaskCell.OutOfSight"/>,
/// B = <see cref="FogMaskCell.Lump"/>, A = reserved (opaque). Kept
/// separate from <see cref="FogMaskGenerator"/> so the domain project can
/// stay free of package references — see <c>Bjarnoy.Domain.csproj</c>.
/// </summary>
/// <remarks>
/// The pixels are written into a plain byte array and handed to Skia once. <c>SKBitmap.SetPixel</c> must not be used here: it
/// creates and disposes an <c>SKCanvas</c> per pixel, and every canvas registers in SkiaSharp's process-wide handle dictionary
/// under a write lock, so concurrent encodes of a large overview serialised on that lock (docs/tech/performance.md, "API under
/// load").
/// </remarks>
public static class FogMaskPngEncoder
{
    public static byte[] Encode(FogMaskBuffer buffer)
    {
        var width = buffer.Bounds.Width;
        var height = buffer.Bounds.Height;
        var cells = buffer.Cells;
        var pixels = new byte[width * height * 4];
        for (var i = 0; i < cells.Length; i++)
        {
            var cell = cells[i];
            var p = i * 4;
            pixels[p] = cell.Unknown;
            pixels[p + 1] = cell.OutOfSight;
            pixels[p + 2] = cell.Lump;
            pixels[p + 3] = byte.MaxValue;
        }

        var info = new SKImageInfo(width, height, SKColorType.Rgba8888, SKAlphaType.Unpremul);
        using var image = SKImage.FromPixelCopy(info, pixels);
        using var data = image.Encode(SKEncodedImageFormat.Png, quality: 100);
        return data.ToArray();
    }
}
