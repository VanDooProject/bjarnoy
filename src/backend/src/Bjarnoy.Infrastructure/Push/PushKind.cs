namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// What a push event says changed. Events are invalidations only: the client refetches through the ordinary read
/// endpoints, so visibility rules stay in one place (docs/plans/push-channel.md).
/// </summary>
public enum PushKind
{
    /// <summary>The owner's settlement state (stock, buildings, queues, garrison).</summary>
    Settlement,

    /// <summary>The owner's own armies, and the armies guesting at their settlements.</summary>
    Armies,

    /// <summary>Armies of other players the owner can see.</summary>
    ForeignArmies,

    /// <summary>The owner's report inbox (battle, field, camp, army and trade reports).</summary>
    Reports,

    /// <summary>The owner's renown.</summary>
    Renown,

    /// <summary>The trade board and the owner's offers and shipments.</summary>
    Trade,

    /// <summary>The settlements of a world (founded, abandoned, destroyed, taken, renamed).</summary>
    WorldSettlements,

    /// <summary>Who holds which hex on an island changed (stored claim coverage).</summary>
    Claims,

    /// <summary>The wildlife camps of a world.</summary>
    Camps,

    /// <summary>The ground the owner sees and has explored: the fog mask and its overview.</summary>
    Fog,

    /// <summary>A setting of the world that clients show (its asset pack and dates).</summary>
    World,

    /// <summary>Refetch everything: sent on every (re)connect and when events were dropped.</summary>
    Resync,
}

/// <summary>The names the kinds carry on the wire.</summary>
public static class PushKindNames
{
    public static string ToWire(PushKind kind) => kind switch
    {
        PushKind.Settlement => "settlement",
        PushKind.Armies => "armies",
        PushKind.ForeignArmies => "foreignArmies",
        PushKind.Reports => "reports",
        PushKind.Renown => "renown",
        PushKind.Trade => "trade",
        PushKind.WorldSettlements => "worldSettlements",
        PushKind.Claims => "claims",
        PushKind.Camps => "camps",
        PushKind.Fog => "fog",
        PushKind.World => "world",
        PushKind.Resync => "resync",
        _ => throw new ArgumentOutOfRangeException(nameof(kind), kind, "Unknown push kind."),
    };

    /// <summary>The kind a wire name stands for, or false when the name is unknown.</summary>
    public static bool TryFromWire(string? name, out PushKind kind)
    {
        foreach (var candidate in Enum.GetValues<PushKind>())
        {
            if (string.Equals(ToWire(candidate), name, StringComparison.Ordinal))
            {
                kind = candidate;
                return true;
            }
        }

        kind = default;
        return false;
    }
}
