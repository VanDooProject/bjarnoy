namespace Bjarnoy.Infrastructure.Push;

/// <summary>
/// One invalidation. A null <paramref name="OwnerId"/> reaches every subscriber of the world, unless <paramref name="IslandId"/> is set:
/// that is an island broadcast, which reaches only the subscriptions holding the island (<see cref="IEventBus.Subscribe"/>); with an
/// owner the island plays no part in delivery. <paramref name="Nudge"/> is false for
/// what a due scheduler announces itself: it already knows what follows, so it must not wake the schedulers.
/// </summary>
public sealed record PushEvent(Guid WorldId, string? OwnerId, PushKind Kind, bool Nudge = true, Guid? IslandId = null);
