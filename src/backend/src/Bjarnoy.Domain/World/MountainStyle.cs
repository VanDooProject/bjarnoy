namespace Bjarnoy.Domain.World;

/// <summary>
/// How a world's mountains are drawn. Art only: it changes no terrain and can be switched on an existing world
/// without a reseed. Wasted and frozen islands always render <see cref="SingleTile"/>.
/// </summary>
public enum MountainStyle
{
    /// <summary>One mountain tile per mountain hex.</summary>
    SingleTile = 0,

    /// <summary>Peaks drawn across several hexes.</summary>
    Peak = 1,
}

/// <summary>Defaults and wire names for <see cref="MountainStyle"/>.</summary>
public static class MountainStyles
{
    /// <summary>The style a new world gets.</summary>
    public const MountainStyle NewWorldDefault = MountainStyle.SingleTile;

    /// <summary>The name of <paramref name="style"/> on the wire.</summary>
    public static string ToWireName(this MountainStyle style) => style switch
    {
        MountainStyle.SingleTile => "singleTile",
        MountainStyle.Peak => "peak",
        _ => throw new ArgumentOutOfRangeException(nameof(style), style, null),
    };

    /// <summary>Parses a wire name; false when unknown.</summary>
    public static bool TryParseWire(string? value, out MountainStyle style)
    {
        switch (value)
        {
            case "singleTile":
                style = MountainStyle.SingleTile;
                return true;
            case "peak":
                style = MountainStyle.Peak;
                return true;
            default:
                style = default;
                return false;
        }
    }
}
