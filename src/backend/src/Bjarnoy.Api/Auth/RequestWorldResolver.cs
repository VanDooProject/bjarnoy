using Bjarnoy.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

using Bjarnoy.Api.Auth.ApiKeys;

namespace Bjarnoy.Api.Auth;

/// <summary>
/// Answers "which world does this request touch?" for <see cref="ApiKeyScopeMiddleware"/> and the admin permission
/// filter (<see cref="AdminPermissionEndpointFilter"/>): <see cref="ResolveAsync"/> reads the route and query, and one
/// method per kind of id a route can carry answers "which world does this resource live in?". Each is a single-column, no-tracking query; an id that does not exist yields an empty list,
/// which the middleware treats as "let the handler answer 404" rather than as a denial.
/// </summary>
/// <remarks>
/// A list rather than one id because a battle report has two parties and, in principle, two worlds; a report is
/// allowed when any party's world is allowed.
/// </remarks>
public sealed class RequestWorldResolver(WorldDbContext dbContext)
{
    private const string ItemKey = "Bjarnoy.RequestWorlds";

    /// <summary>
    /// The worlds the request names: the route <c>worldId</c>, the world of the settlement, army, guild, treaty, offer or
    /// report it names, and the <c>worldId</c> query value on an endpoint marked <see cref="ApiKeyWorldFromQueryMarker"/>.
    /// Resolved once per request and kept on the <see cref="HttpContext"/>.
    /// </summary>
    public async Task<RequestWorlds> ResolveAsync(HttpContext context, Endpoint endpoint)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(endpoint);

        if (context.Items.TryGetValue(ItemKey, out var cached) && cached is RequestWorlds known)
        {
            return known;
        }

        var cancellationToken = context.RequestAborted;
        var pattern = (endpoint as RouteEndpoint)?.RoutePattern.RawText ?? string.Empty;
        var lists = new List<IReadOnlyList<Guid>>();

        async Task Consider(string routeKey, Func<Guid, Task<IReadOnlyList<Guid>>> resolve)
        {
            if (context.Request.RouteValues.TryGetValue(routeKey, out var raw)
                && Guid.TryParse(raw?.ToString(), out var id))
            {
                lists.Add(await resolve(id));
            }
        }

        await Consider("worldId", id => Task.FromResult<IReadOnlyList<Guid>>([id]));
        await Consider("settlementId", id => ForSettlementAsync(id, cancellationToken));
        await Consider("armyId", id => ForArmyAsync(id, cancellationToken));
        await Consider("guildId", id => ForGuildAsync(id, cancellationToken));
        await Consider("treatyId", id => ForTreatyAsync(id, cancellationToken));
        await Consider("offerId", id => ForTradeOfferAsync(id, cancellationToken));

        if (pattern.StartsWith("/api/v1/reports/", StringComparison.Ordinal))
        {
            await Consider("reportId", id => ForBattleReportAsync(id, cancellationToken));
        }
        else if (pattern.StartsWith("/api/v1/field-reports/", StringComparison.Ordinal))
        {
            await Consider("reportId", id => ForFieldReportAsync(id, cancellationToken));
        }
        else if (pattern.StartsWith("/api/v1/camp-reports/", StringComparison.Ordinal))
        {
            await Consider("reportId", id => ForCampReportAsync(id, cancellationToken));
        }
        else if (pattern.StartsWith("/api/v1/army-reports/", StringComparison.Ordinal))
        {
            await Consider("reportId", id => ForArmyReportAsync(id, cancellationToken));
        }

        if (endpoint.Metadata.GetMetadata<ApiKeyWorldFromQueryMarker>() is not null
            && Guid.TryParse(context.Request.Query["worldId"].ToString(), out var queryWorld))
        {
            lists.Add([queryWorld]);
        }

        var resolved = new RequestWorlds(lists);
        context.Items[ItemKey] = resolved;
        return resolved;
    }

    public async Task<IReadOnlyList<Guid>> ForSettlementAsync(Guid settlementId, CancellationToken cancellationToken) =>
        await dbContext.Settlements.AsNoTracking()
            .Where(s => s.Id == settlementId)
            .Select(s => s.WorldId)
            .ToListAsync(cancellationToken);

    /// <summary>An army's world: its own column, so an army without a home has one too.</summary>
    public async Task<IReadOnlyList<Guid>> ForArmyAsync(Guid armyId, CancellationToken cancellationToken) =>
        await dbContext.Armies.AsNoTracking()
            .Where(a => a.Id == armyId)
            .Select(a => a.WorldId)
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<Guid>> ForGuildAsync(Guid guildId, CancellationToken cancellationToken) =>
        await dbContext.Guilds.AsNoTracking()
            .Where(g => g.Id == guildId)
            .Select(g => g.WorldId)
            .ToListAsync(cancellationToken);

    /// <summary>A treaty's world is its proposing guild's (both guilds are in one world).</summary>
    public async Task<IReadOnlyList<Guid>> ForTreatyAsync(Guid treatyId, CancellationToken cancellationToken) =>
        await (from t in dbContext.GuildPeaceTreaties.AsNoTracking()
               where t.Id == treatyId
               join g in dbContext.Guilds.AsNoTracking() on t.ProposerGuildId equals g.Id
               select g.WorldId)
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<Guid>> ForTradeOfferAsync(Guid offerId, CancellationToken cancellationToken) =>
        await dbContext.TradeOffers.AsNoTracking()
            .Where(o => o.Id == offerId)
            .Select(o => o.WorldId)
            .ToListAsync(cancellationToken);

    /// <summary>A battle report's world: its own column (its settlements may be gone, a destroyed beach camp, or the attacker had no home).</summary>
    public async Task<IReadOnlyList<Guid>> ForBattleReportAsync(Guid reportId, CancellationToken cancellationToken) =>
        await dbContext.BattleReports.AsNoTracking()
            .Where(r => r.Id == reportId)
            .Select(r => r.WorldId)
            .ToListAsync(cancellationToken);

    /// <summary>A field battle report's world: its own column, for the same reason.</summary>
    public async Task<IReadOnlyList<Guid>> ForFieldReportAsync(Guid reportId, CancellationToken cancellationToken) =>
        await dbContext.FieldBattleReports.AsNoTracking()
            .Where(r => r.Id == reportId)
            .Select(r => r.WorldId)
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<Guid>> ForCampReportAsync(Guid reportId, CancellationToken cancellationToken) =>
        await dbContext.CampReports.AsNoTracking()
            .Where(r => r.Id == reportId)
            .Select(r => r.WorldId)
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<Guid>> ForArmyReportAsync(Guid reportId, CancellationToken cancellationToken) =>
        await dbContext.ArmyReports.AsNoTracking()
            .Where(r => r.Id == reportId)
            .Select(r => r.WorldId)
            .ToListAsync(cancellationToken);
}

/// <summary>The worlds a request names, one list per named thing; empty when it names none.</summary>
/// <param name="Lists">
/// One entry per route or query value that names a world-bound resource. An empty list is a resource that does not exist:
/// not a denial, the handler answers 404.
/// </param>
public sealed record RequestWorlds(IReadOnlyList<IReadOnlyList<Guid>> Lists)
{
    /// <summary>How many world-bound values the request carries; zero means it names no world.</summary>
    public int Sources => Lists.Count;
}
