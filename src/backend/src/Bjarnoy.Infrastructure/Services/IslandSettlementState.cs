namespace Bjarnoy.Infrastructure.Services;

/// <summary>An island of a world as the midgame wizard sees it: where it is, and whether anybody settled it.</summary>
/// <param name="Free">No settlement on the island (wasted islands are not listed at all).</param>
/// <param name="FreeLandShare">Share of the island's land without a building, 0 to 1; approximate (buildings against land tiles).</param>
public sealed record IslandSettlementState(Guid Id, int Index, string Name, int Q, int R, bool Free, double FreeLandShare);
