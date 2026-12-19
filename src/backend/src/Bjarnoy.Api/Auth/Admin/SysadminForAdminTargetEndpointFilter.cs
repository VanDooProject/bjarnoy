namespace Bjarnoy.Api.Auth.Admin;

/// <summary>
/// Guards the account actions that can lock someone out (lock/ban, 2FA reset, removing a sign-in link, ending sessions):
/// when the target account (route <c>userId</c>) holds any admin permission, only a sysadmin may act on it. Keeps a
/// moderator from locking out the people who manage them. Runs after <see cref="AdminPermissionEndpointFilter"/>.
/// </summary>
public sealed class SysadminForAdminTargetEndpointFilter : IEndpointFilter
{
    public const string Refusal = "Only a sysadmin can act on an account with admin permissions.";

    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var http = context.HttpContext;
        if (http.User.GetUserId() is not { } actorId)
        {
            return Results.Unauthorized();
        }

        if (http.Request.RouteValues.TryGetValue("userId", out var raw)
            && Guid.TryParse(raw?.ToString(), out var targetId)
            && targetId != actorId)
        {
            var permissions = http.RequestServices.GetRequiredService<AdminPermissionService>();
            var target = await permissions.GetAsync(targetId, http.RequestAborted);
            if (target.HasAny && !(await permissions.GetAsync(actorId, http.RequestAborted)).IsSysadmin)
            {
                return Results.Problem(title: Refusal, statusCode: StatusCodes.Status403Forbidden);
            }
        }

        return await next(context);
    }
}

/// <summary>Wiring of <see cref="SysadminForAdminTargetEndpointFilter"/>.</summary>
public static class SysadminForAdminTargetEndpointExtensions
{
    /// <summary>Only a sysadmin may run this on an account that holds admin permissions (add after the permission).</summary>
    public static RouteHandlerBuilder RequireSysadminForAdminTarget(this RouteHandlerBuilder builder) =>
        builder.AddEndpointFilter<SysadminForAdminTargetEndpointFilter>();
}
