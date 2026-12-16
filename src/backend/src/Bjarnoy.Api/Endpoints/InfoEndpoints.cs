using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Api.Hosting;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bjarnoy.Api.Endpoints;

/// <summary>
/// What this deployment is running, for the admin UI to display.
/// </summary>
/// <remarks>
/// <para>
/// Unauthenticated on a branch deployment, so it can be identified while it is
/// still being brought up — before there is an admin account to log in with,
/// and while the thing being debugged may be login itself. Admin-only on main
/// and on releases, where naming a version and a commit to anyone who asks is a
/// small thing to hand an attacker for free. <c>DiagnosticsOptions</c> decides,
/// and can be overridden per deployment.
/// </para>
/// <para>
/// It answers only with what the build stamped into the image, never with
/// configuration, connection strings, or anything a request could influence —
/// so the open case leaks nothing beyond the identity of the build.
/// </para>
/// </remarks>
public static class InfoEndpoints
{
    /// <param name="publicAccess">
    /// Whether anyone may read it. False puts it behind any admin permission, which
    /// is what a production build does — see <c>DiagnosticsOptions</c>.
    /// </param>
    public static IEndpointRouteBuilder MapInfoEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet,
        bool publicAccess)
    {
        ArgumentNullException.ThrowIfNull(app);

        var info = app.MapGet("/api/v1/info", GetBuildInfo)
            .WithApiVersionSet(versionSet)
            .WithTags("Info")
            .WithName("GetBuildInfo")
            .WithSummary("The version, commit and branch this deployment was built from.")
            .ApiKeyPublic();

        if (!publicAccess)
        {
            // Any admin permission opens it (the admin UI shows it in its footer).
            info.RequireAuthorization()
                .AddEndpointFilter(async (context, next) =>
                {
                    var http = context.HttpContext;
                    var permissions = http.RequestServices.GetRequiredService<AdminPermissionService>();
                    return http.User.GetUserId() is { } id && (await permissions.GetAsync(id, http.RequestAborted)).HasAny
                        ? await next(context)
                        : Results.Problem(title: "Missing admin permission.", statusCode: StatusCodes.Status403Forbidden);
                });
        }

        return app;
    }

    private static Ok<BuildInfoResponse> GetBuildInfo(BuildInfo build, IHostEnvironment environment) =>
        TypedResults.Ok(new BuildInfoResponse(
            Version: build.Version,
            Commit: build.Commit,
            ShortCommit: build.ShortCommit,
            Branch: build.Branch,
            BuiltAt: build.BuiltAt,
            Environment: environment.EnvironmentName));
}
