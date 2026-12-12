namespace Bjarnoy.Infrastructure.Push;

/// <summary>One invalidation. A null <paramref name="OwnerId"/> reaches every subscriber of the world.</summary>
public sealed record PushEvent(Guid WorldId, string? OwnerId, PushKind Kind);
