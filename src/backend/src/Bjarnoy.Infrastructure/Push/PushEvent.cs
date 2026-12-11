namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// One invalidation. A null <paramref name="OwnerId"/> reaches every subscriber of the world. <paramref name="Nudge"/> is false for
/// what a due scheduler announces itself: it already knows what follows, so it must not wake the schedulers.
/// </summary>
public sealed record PushEvent(Guid WorldId, string? OwnerId, PushKind Kind, bool Nudge = true);
