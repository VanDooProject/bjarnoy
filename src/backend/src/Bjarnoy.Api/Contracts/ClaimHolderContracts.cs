using Bjarnoy.Domain.World;

namespace Bjarnoy.Api.Contracts;

/// <summary>Hexes <c>(Q .. Q + Length - 1, R)</c>: a horizontal run, the compact way to send a set of hexes.</summary>
public sealed record HexRunResponse(int Q, int R, int Length)
{
    /// <summary>The runs of <paramref name="hexes"/>, ordered by row then column; a hex appears in exactly one run.</summary>
    public static IReadOnlyList<HexRunResponse> From(IEnumerable<HexCoord> hexes)
    {
        ArgumentNullException.ThrowIfNull(hexes);

        var runs = new List<HexRunResponse>();
        foreach (var row in hexes.Distinct().GroupBy(h => h.R).OrderBy(g => g.Key))
        {
            var qs = row.Select(h => h.Q).Order().ToList();
            var start = qs[0];
            var length = 1;
            for (var i = 1; i < qs.Count; i++)
            {
                if (qs[i] == start + length)
                {
                    length++;
                    continue;
                }

                runs.Add(new HexRunResponse(start, row.Key, length));
                start = qs[i];
                length = 1;
            }

            runs.Add(new HexRunResponse(start, row.Key, length));
        }

        return runs;
    }
}

/// <summary>The hexes one settlement holds (<c>docs/tech/realm-claims.md</c>) and the realm it belongs to.</summary>
/// <param name="SettlementId">The holder settlement.</param>
/// <param name="RealmId">The settlement's linked realm: the id of the oldest member of its linked group, the key the client draws a rival border by.</param>
/// <param name="Runs">The hexes it holds that the caller sees.</param>
public sealed record HexHolderResponse(Guid SettlementId, Guid RealmId, IReadOnlyList<HexRunResponse> Runs);

/// <summary>Who holds the hexes the caller sees: one entry per holder settlement, a hex held by none is in no entry.</summary>
public sealed record ClaimHoldersResponse(IReadOnlyList<HexHolderResponse> Holders);
