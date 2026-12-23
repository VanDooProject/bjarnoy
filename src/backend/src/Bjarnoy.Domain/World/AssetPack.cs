namespace Bjarnoy.Domain.World;

/// <summary>
/// The tile art a world is drawn with. Look only: no rule reads it, and it can be switched on an existing world.
/// </summary>
public enum AssetPack
{
    /// <summary>The usual landscape.</summary>
    Default = 0,

    /// <summary>The same tiles in winter.</summary>
    Snow = 1,
}

/// <summary>Wire names for <see cref="AssetPack"/>.</summary>
public static class AssetPacks
{
    /// <summary>The name of <paramref name="pack"/> on the wire.</summary>
    public static string ToWireName(this AssetPack pack) => pack switch
    {
        AssetPack.Default => "default",
        AssetPack.Snow => "snow",
        _ => throw new ArgumentOutOfRangeException(nameof(pack), pack, null),
    };

    /// <summary>Parses a wire name; false when unknown.</summary>
    public static bool TryParseWire(string? value, out AssetPack pack)
    {
        switch (value)
        {
            case "default":
                pack = AssetPack.Default;
                return true;
            case "snow":
                pack = AssetPack.Snow;
                return true;
            default:
                pack = default;
                return false;
        }
    }
}
