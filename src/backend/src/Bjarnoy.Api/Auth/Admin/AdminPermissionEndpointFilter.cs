using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Infrastructure.Entities;

namespace Bjarnoy.Api.Auth.Admin;

/// <summary>
/// Names the admin permission an endpoint needs. Group-level and endpoint-level markers stack like
/// <see cref="ApiKeyEndpointMarker"/>: the last one (the endpoint's own) wins, so a sub-permission endpoint inside a
/// broader group overrides it.
/// </summary>
/// <param name="Permission">An admin id of <see cref="ApiKeyFeature"/>.</param>
public sealed record AdminPermissionMarker(string Permission);

/// <summary>
/// Marks a list endpoint whose handler narrows its result to the worlds the caller holds the permission in (by
/// <see cref="EffectivePermissions.WorldsWith"/>), so <see cref="AdminPermissionEndpointFilter"/> lets a world-limited holder
/// through even though the request names no world.
/// </summary>
public sealed record AdminWorldFilteredMarker
{
    public static readonly AdminWorldFilteredMarker Instance = new();
}

/// <summary>
/// The admin gate: the caller (the signed-in user, or the account an API key acts as) must hold the endpoint's
/// <see cref="AdminPermissionMarker"/> permission at the level the HTTP method needs (<see cref="ApiKeyFeature.RequiredAccess"/>),
/// and for a world-scoped permission in the world the request names (<see cref="RequestWorldResolver"/>). A request that names
/// no world needs the permission in all worlds.
/// </summary>
/// <remarks>
/// For an API key this runs on top of <see cref="ApiKeyScopeMiddleware"/>, so a key's admin features are effective only up to
/// what its acting account holds. Runs once per request even when a group and an endpoint both added it.
/// </remarks>
public sealed class AdminPermissionEndpointFilter : IEndpointFilter
{
    private const string CheckedItemKey = "Bjarnoy.AdminPermissionChecked";

    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var http = context.HttpContext;
        if (http.Items.ContainsKey(CheckedItemKey))
        {
            return await next(context);
        }

        var endpoint = http.GetEndpoint();
        var marker = endpoint?.Metadata.GetMetadata<AdminPermissionMarker>();
        if (endpoint is null || marker is null)
        {
            return await next(context);
        }

        if (http.User.GetUserId() is not { } userId)
        {
            return Results.Unauthorized();
        }

        var permissions = await http.RequestServices.GetRequiredService<AdminPermissionService>()
            .GetAsync(userId, http.RequestAborted);
        var refusal = await CheckAsync(http, endpoint, marker.Permission, permissions);
        if (refusal is not null)
        {
            return Results.Problem(title: refusal, statusCode: StatusCodes.Status403Forbidden);
        }

        http.Items[CheckedItemKey] = true;
        return await next(context);
    }

    /// <summary>Null when the request is allowed, otherwise the 403 text.</summary>
    private static async Task<string?> CheckAsync(
        HttpContext http, Endpoint endpoint, string permission, EffectivePermissions permissions)
    {
        var required = ApiKeyFeature.RequiredAccess(http.Request.Method);
        var verb = required == ApiKeyAccess.Read ? "read" : "write";
        var missing = $"Missing permission {permission}:{verb}.";

        if (permissions.LevelAnywhere(permission) < required)
        {
            return missing;
        }

        if (permissions.AllWorldsLevel(permission) >= required
            || ApiKeyFeature.Find(permission) is not { WorldScoped: true })
        {
            // Everywhere is enough for any request; a permission that is not world-scoped has no per-world level at all
            // (LevelAnywhere above only passed for an all-worlds grant).
            return null;
        }

        // Held only in some worlds: the request must name a world among them.
        var requested = await http.RequestServices.GetRequiredService<RequestWorldResolver>().ResolveAsync(http, endpoint);
        if (requested.Sources == 0)
        {
            return endpoint.Metadata.GetMetadata<AdminWorldFilteredMarker>() is not null ? null : "Not allowed in this world.";
        }

        foreach (var worlds in requested.Lists)
        {
            // An empty list is a resource that does not exist: not a denial, the handler answers 404.
            if (worlds.Count > 0 && !worlds.Any(w => permissions.LevelFor(permission, w) >= required))
            {
                return "Not allowed in this world.";
            }
        }

        return null;
    }
}

/// <summary>Wiring of <see cref="AdminPermissionEndpointFilter"/> onto an admin group or endpoint.</summary>
public static class AdminPermissionEndpointExtensions
{
    /// <summary>
    /// Requires a signed-in caller who holds <paramref name="permission"/> (an admin id of <see cref="ApiKeyFeature"/>), and
    /// lets an API key holding the same feature call it (add <see cref="ApiKeyEndpointExtensions.ApiKeyForbidden{TBuilder}"/>
    /// after it for endpoints no key may call).
    /// </summary>
    public static TBuilder RequireAdminPermission<TBuilder>(this TBuilder builder, string permission)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        if (ApiKeyFeature.Find(permission) is not { Admin: true })
        {
            throw new ArgumentException($"'{permission}' is not an admin permission.", nameof(permission));
        }

        builder.RequireAuthorization();
        builder.WithMetadata(new AdminPermissionMarker(permission));
        builder.WithApiKeyFeature(permission);
        builder.AddEndpointFilter<TBuilder, AdminPermissionEndpointFilter>();
        return builder;
    }

    /// <summary>Marks a list whose handler filters by the caller's worlds, see <see cref="AdminWorldFilteredMarker"/>.</summary>
    public static TBuilder AdminWorldFiltered<TBuilder>(this TBuilder builder)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.WithMetadata(AdminWorldFilteredMarker.Instance);
    }
}
