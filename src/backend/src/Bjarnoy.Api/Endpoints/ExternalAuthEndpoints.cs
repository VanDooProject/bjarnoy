using System.Security.Claims;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.External;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Entities;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Endpoints;

/// <summary>External (OAuth) login: <c>/api/v1/auth/external/*</c>. Mapped into the auth group, so API keys are refused.</summary>
public static class ExternalAuthEndpoints
{
    public static RouteGroupBuilder MapExternalAuthEndpoints(this RouteGroupBuilder auth)
    {
        ArgumentNullException.ThrowIfNull(auth);

        var external = auth.MapGroup("/external");

        external.MapGet("/providers", Providers)
            .WithName("ExternalProviders")
            .WithSummary("The external login providers this server has credentials for.");

        external.MapPost("/{provider}/start", Start)
            .WithName("ExternalLoginStart")
            .WithSummary("Begins an external login or link; returns the provider URL to send the browser to.");

        external.MapGet("/{provider}/callback", Callback)
            .WithName("ExternalLoginCallback")
            .WithSummary("Provider-facing redirect target; sends the browser on to the SPA's done page.");

        external.MapPost("/{provider}/token", Token)
            .WithName("ExternalLoginToken")
            .WithSummary("Implicit-flow providers only: verifies the access token the browser got and returns the completion code.");

        external.MapPost("/complete", Complete)
            .WithName("ExternalLoginComplete")
            .WithSummary("Exchanges the one-time code from the done page for a session, a name prompt or a link result.")
            .WithConcurrencyRetry();

        external.MapGet("/links", Links)
            .WithName("ExternalLinks")
            .WithSummary("The providers linked to the current account and whether it has a password.")
            .RequireAuthorization();

        external.MapDelete("/links/{provider}", Unlink)
            .WithName("ExternalUnlink")
            .WithSummary("Removes a provider link, unless it is the last way to log in.")
            .RequireAuthorization();

        return auth;
    }

    private static IResult Providers(ExternalLoginService service) =>
        Results.Ok(new ExternalProvidersResponse(
            [.. service.ConfiguredProviders.Select(p => new ExternalProviderInfo(p.Id, p.Name))]));

    private static async Task<IResult> Start(
        string provider,
        ExternalStartRequest request,
        HttpContext http,
        ExternalLoginService service,
        CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(request);

        var found = service.FindConfigured(provider);
        if (found is null)
        {
            return Results.NotFound();
        }

        var intent = request.Intent?.ToLowerInvariant();
        if (intent is not (ExternalLoginIntent.Login or ExternalLoginIntent.Link))
        {
            return Error("invalidIntent", StatusCodes.Status400BadRequest);
        }

        Guid? userId = null;
        if (intent == ExternalLoginIntent.Link)
        {
            userId = http.User.GetUserId();
            if (userId is null)
            {
                return Error("authentication_required", StatusCodes.Status401Unauthorized);
            }
        }

        if (userId is { } linkingUser && await service.SecondFactorMissingAsync(found.Id, linkingUser, ct))
        {
            return Error("secondFactorMissing", StatusCodes.Status409Conflict);
        }

        var started = await service.StartAsync(
            found, intent, userId, request.ReturnUrl, request.ExistingOwnerId, ct);
        return Results.Ok(new ExternalStartResponse(started.RedirectUrl.ToString(), started.BrowserNonce));
    }

    private static async Task<IResult> Callback(
        string provider, HttpContext http, ExternalLoginService service, CancellationToken ct)
    {
        var found = service.FindConfigured(provider);
        if (found is null or ITokenLoginProvider)
        {
            return Results.NotFound();
        }

        var next = await service.HandleCallbackAsync(found, http.Request.Query, ct);
        return Results.Redirect(next);
    }

    private static async Task<IResult> Token(
        string provider, ExternalTokenRequest request, ExternalLoginService service, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (service.FindConfigured(provider) is not ITokenLoginProvider found)
        {
            return Results.NotFound();
        }

        var result = await service.ExchangeTokenAsync(found, request.AccessToken, request.State, ct);
        return result.Code is { } code
            ? Results.Ok(new ExternalTokenResponse(code))
            : Error(result.Error!, StatusCodes.Status400BadRequest);
    }

    private static async Task<IResult> Complete(
        ExternalCompleteRequest request,
        ClaimsPrincipal principal,
        ExternalLoginService service,
        JwtTokenService tokens,
        TimeProvider time,
        CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await service.CompleteAsync(request.Code, request.BrowserNonce, request.UserName, request.Password, request.TotpCode, principal.GetUserId(), ct);
        return result.Outcome switch
        {
            ExternalCompleteOutcome.SignedIn => Results.Ok(new ExternalCompleteResponse(
                "signedIn",
                Auth: AuthEndpoints.ToAuthResponse(result.Auth!.User!, result.Auth.RefreshToken!, tokens, time),
                ReturnUrl: result.ReturnUrl)),
            ExternalCompleteOutcome.NameRequired => Results.Ok(new ExternalCompleteResponse(
                "nameRequired",
                Provider: result.Provider,
                SuggestedUserName: result.SuggestedUserName,
                PasswordRequired: result.PasswordRequired ? true : null)),
            ExternalCompleteOutcome.SecondFactorRequired => Results.Ok(new ExternalCompleteResponse(
                "secondFactorRequired", Provider: result.Provider, Methods: result.Methods)),
            ExternalCompleteOutcome.InvalidSecondFactor => Error("invalidSecondFactor", StatusCodes.Status400BadRequest),
            ExternalCompleteOutcome.InvalidPassword => Error("invalidPassword", StatusCodes.Status400BadRequest),
            ExternalCompleteOutcome.TooManyAttempts => Error("tooManyAttempts", StatusCodes.Status429TooManyRequests),
            ExternalCompleteOutcome.SecondFactorMissing => Error("secondFactorMissing", StatusCodes.Status409Conflict),
            ExternalCompleteOutcome.Linked => Results.Ok(new ExternalCompleteResponse(
                "linked", Provider: result.Provider, ReturnUrl: result.ReturnUrl)),
            ExternalCompleteOutcome.InvalidCode => Error("invalidCode", StatusCodes.Status400BadRequest),
            ExternalCompleteOutcome.InvalidUserName => Error("invalidUserName", StatusCodes.Status400BadRequest),
            ExternalCompleteOutcome.UserNameTaken => Error("userNameTaken", StatusCodes.Status409Conflict),
            ExternalCompleteOutcome.IdentityLinkedElsewhere => Error("identityLinkedElsewhere", StatusCodes.Status409Conflict),
            ExternalCompleteOutcome.ProviderAlreadyLinked => Error("providerAlreadyLinked", StatusCodes.Status409Conflict),
            ExternalCompleteOutcome.AuthenticationRequired => Error("authentication_required", StatusCodes.Status401Unauthorized),
            ExternalCompleteOutcome.Forbidden => Error("forbidden", StatusCodes.Status403Forbidden),
            _ => Error("accountDisabled", StatusCodes.Status403Forbidden),
        };
    }

    private static async Task<IResult> Links(ClaimsPrincipal principal, ExternalLoginService service, CancellationToken ct)
    {
        if (principal.GetUserId() is not { } id)
        {
            return Error("authentication_required", StatusCodes.Status401Unauthorized);
        }

        var found = await service.GetLinksAsync(id, ct);
        return found is null
            ? Error("authentication_required", StatusCodes.Status401Unauthorized)
            : Results.Ok(new ExternalLinksResponse(
                found.Value.HasPassword,
                [.. found.Value.Links.Select(l => new ExternalLinkResponse(l.Provider, l.DisplayName, l.LinkedAt))]));
    }

    private static async Task<IResult> Unlink(
        string provider, ClaimsPrincipal principal, ExternalLoginService service, CancellationToken ct)
    {
        if (principal.GetUserId() is not { } id)
        {
            return Error("authentication_required", StatusCodes.Status401Unauthorized);
        }

        return await service.UnlinkAsync(id, provider, ct) switch
        {
            UnlinkOutcome.Success => Results.NoContent(),
            UnlinkOutcome.LastLoginMethod => Error("lastLoginMethod", StatusCodes.Status409Conflict),
            _ => Results.NotFound(),
        };
    }

    private static IResult Error(string code, int status) =>
        Results.Json(new AuthErrorResponse(code), statusCode: status);
}
