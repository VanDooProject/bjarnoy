using System.Globalization;
using Bjarnoy.Infrastructure.World;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// The optional <c>islands</c> query of the push stream and of the world reads (<c>settlements</c>, <c>rival-buildings</c>,
/// <c>walls</c>): the islands a client shows, as comma-separated ids, at most <see cref="MaxIslands"/>. The one place that parses it and
/// narrows it to what the caller may know (the islands it has seen), so the four endpoints agree.
/// </summary>
public static class IslandScope
{
    /// <summary>Islands one request may name; more is a 400.</summary>
    public const int MaxIslands = 256;

    /// <summary>
    /// Reads the query value. <paramref name="requested"/> is null when the query is absent (no narrowing asked), an empty set for an
    /// empty value. Returns a 400 problem for more than <see cref="MaxIslands"/> ids or any value that is not a GUID, else null.
    /// </summary>
    public static ValidationProblem? TryParse(string? raw, out IReadOnlySet<Guid>? requested)
    {
        requested = null;
        if (raw is null)
        {
            return null;
        }

        var ids = new HashSet<Guid>();
        if (raw.Length > 0)
        {
            var parts = raw.Split(',');
            if (parts.Length > MaxIslands)
            {
                return Problem($"At most {MaxIslands.ToString(CultureInfo.InvariantCulture)} islands.");
            }

            foreach (var part in parts)
            {
                if (!Guid.TryParse(part.Trim(), out var id))
                {
                    return Problem("Comma-separated island ids (GUIDs) expected.");
                }

                ids.Add(id);
            }
        }

        requested = ids;
        return null;
    }

    /// <summary>
    /// The islands a request covers: the caller's seen islands (<see cref="ExploredAreaService.SeenIslandIdsAsync"/>), narrowed to
    /// <paramref name="requested"/> when the query was given. Never an island the caller has not seen.
    /// </summary>
    public static async Task<IReadOnlySet<Guid>> VisibleAsync(
        IReadOnlySet<Guid>? requested, ExploredArea area, ExploredAreaService exploredArea, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(area);
        ArgumentNullException.ThrowIfNull(exploredArea);

        if (requested is { Count: 0 })
        {
            return new HashSet<Guid>();
        }

        var seen = await exploredArea.SeenIslandIdsAsync(area, cancellationToken: cancellationToken);
        if (requested is not null)
        {
            seen.IntersectWith(requested);
        }

        return seen;
    }

    private static ValidationProblem Problem(string detail) =>
        TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["islands"] = [detail] });
}
