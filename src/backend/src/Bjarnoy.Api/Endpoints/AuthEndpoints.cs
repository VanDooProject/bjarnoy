using System.Security.Claims;
using Asp.Versioning;
using Asp.Versioning.Builder;
using Bjarnoy.Api.Auth.ApiKeys;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Auth.Admin;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Services;
using Microsoft.AspNetCore.Mvc;

namespace Bjarnoy.Api.Endpoints;

public static class AuthEndpoints
{
    public static IEndpointRouteBuilder MapAuthEndpoints(
        this IEndpointRouteBuilder app,
        ApiVersionSet versionSet)
    {
        ArgumentNullException.ThrowIfNull(app);

        var auth = app.MapGroup("/api/v1/auth")
            .WithApiVersionSet(versionSet)
            .HasApiVersion(new ApiVersion(1, 0))
            .WithTags("Auth")
            .ApiKeyForbidden();

        auth.MapPost("/register", Register)
            .WithName("Register")
            .WithSummary("Creates a player account and logs it in.")
            .WithConcurrencyRetry();

        auth.MapPost("/login", Login)
            .WithName("Login")
            .WithSummary("Logs in with a username and password.");

        auth.MapPost("/refresh", Refresh)
            .WithName("RefreshToken")
            .WithSummary("Exchanges a refresh token for a new access token, rotating it.");

        auth.MapPost("/logout", Logout)
            .WithName("Logout")
            .WithSummary("Revokes a refresh token.");

        auth.MapGet("/me", Me)
            .WithName("Me")
            .WithSummary("The current user, from live database state.")
            .RequireAuthorization()
            // Public to a key (overriding the group's Forbidden): "who am I acting as" is how an agent checks its key.
            .ApiKeyPublic();

        auth.MapPost("/password", SetPassword)
            .WithName("SetPassword")
            .WithSummary("Sets a password (current one required only if one is set).")
            .RequireAuthorization();

        auth.MapPost("/login/2fa", LoginTwoFactor)
            .WithName("LoginTwoFactor")
            .WithSummary("Second step of a password login for an account with two-factor on: challenge plus code.");

        auth.MapExternalAuthEndpoints();
        auth.MapTwoFactorEndpoints();

        return app;
    }

    private static async Task<IResult> SetPassword(
        SetPasswordRequest request,
        ClaimsPrincipal principal,
        AuthService authService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        return await authService.SetPasswordAsync(id, request.NewPassword, request.CurrentPassword, cancellationToken) switch
        {
            PasswordChangeOutcome.Success => Results.NoContent(),
            PasswordChangeOutcome.InvalidPassword =>
                Results.Json(new AuthErrorResponse("invalidPassword"), statusCode: StatusCodes.Status400BadRequest),
            _ => Unauthenticated(),
        };
    }

    private static async Task<IResult> Register(
        RegisterRequest request,
        AuthService authService,
        JwtTokenService tokens,
        TimeProvider time,
        AdminPermissionService permissions,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await authService.RegisterAsync(
            request.UserName, request.Password, request.ExistingOwnerId, cancellationToken);

        if (result.Outcome == AuthOutcome.UserNameTaken)
        {
            var problem = new ProblemDetails
            {
                Title = "That username is taken.",
                Status = StatusCodes.Status409Conflict,
            };
            problem.Extensions["rejection"] = "UsernameTaken";
            return Results.Conflict(problem);
        }

        return Results.Ok(await ToAuthResponseAsync(result.User!, result.RefreshToken!, tokens, time, permissions, cancellationToken));
    }

    private static async Task<IResult> Login(
        LoginRequest request,
        AuthService authService,
        TwoFactorService twoFactor,
        JwtTokenService tokens,
        TimeProvider time,
        AdminPermissionService permissions,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await authService.LoginAsync(request.UserName, request.Password, cancellationToken);

        if (result.Outcome == AuthOutcome.TwoFactorRequired)
        {
            var challenge = await twoFactor.CreateChallengeAsync(result.User!, cancellationToken);
            return Results.Ok(new TwoFactorRequiredResponse("twoFactorRequired", challenge));
        }

        return result.Outcome switch
        {
            AuthOutcome.InvalidCredentials => InvalidCredentials(),
            AuthOutcome.Banned => Banned(),
            _ => Results.Ok(await ToAuthResponseAsync(result.User!, result.RefreshToken!, tokens, time, permissions, cancellationToken)),
        };
    }

    private static async Task<IResult> LoginTwoFactor(
        TwoFactorLoginRequest request,
        TwoFactorService twoFactor,
        JwtTokenService tokens,
        TimeProvider time,
        AdminPermissionService permissions,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await twoFactor.CompleteLoginAsync(request.Challenge, request.Code, cancellationToken);

        return result.Outcome switch
        {
            TwoFactorLoginOutcome.InvalidChallenge =>
                Results.Json(new AuthErrorResponse("invalidChallenge"), statusCode: StatusCodes.Status401Unauthorized),
            TwoFactorLoginOutcome.InvalidCode =>
                Results.Json(new AuthErrorResponse("invalidCode"), statusCode: StatusCodes.Status401Unauthorized),
            TwoFactorLoginOutcome.TooManyAttempts =>
                Results.Json(new AuthErrorResponse("tooManyAttempts"), statusCode: StatusCodes.Status429TooManyRequests),
            TwoFactorLoginOutcome.Banned => Banned(),
            _ => Results.Ok(await ToAuthResponseAsync(result.Auth!.User!, result.Auth.RefreshToken!, tokens, time, permissions, cancellationToken)),
        };
    }

    private static async Task<IResult> Refresh(
        RefreshRequest request,
        AuthService authService,
        JwtTokenService tokens,
        TimeProvider time,
        AdminPermissionService permissions,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var result = await authService.RefreshAsync(request.RefreshToken, cancellationToken);

        return result.Outcome switch
        {
            RefreshOutcome.Invalid => InvalidRefreshToken(),
            RefreshOutcome.Banned => Banned(),
            _ => Results.Ok(await ToAuthResponseAsync(result.User!, result.RefreshToken!, tokens, time, permissions, cancellationToken)),
        };
    }

    private static async Task<IResult> Logout(
        LogoutRequest request,
        AuthService authService,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        await authService.LogoutAsync(request.RefreshToken, cancellationToken);
        return Results.NoContent();
    }

    private static async Task<IResult> Me(
        ClaimsPrincipal principal,
        AuthService authService,
        AdminPermissionService permissions,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        // Read live state rather than trusting the token's claims, so a status
        // change (locked/banned) shows up here immediately rather than only
        // once the access token expires.
        var user = await authService.GetByIdAsync(id, cancellationToken);
        return user is null ? Unauthenticated() : Results.Ok(UserResponse.From(user, time, await permissions.GetAsync(id, cancellationToken)));
    }

    private static IResult Banned() =>
        Results.Json(new AuthErrorResponse("user_banned"), statusCode: StatusCodes.Status403Forbidden);

    private static IResult InvalidCredentials() =>
        Results.Json(new AuthErrorResponse("invalid_credentials"), statusCode: StatusCodes.Status401Unauthorized);

    private static IResult InvalidRefreshToken() =>
        Results.Json(new AuthErrorResponse("invalid_refresh_token"), statusCode: StatusCodes.Status401Unauthorized);

    private static IResult Unauthenticated() =>
        Results.Json(new AuthErrorResponse("authentication_required"), statusCode: StatusCodes.Status401Unauthorized);

    internal static async Task<AuthResponse> ToAuthResponseAsync(
        Bjarnoy.Infrastructure.Entities.UserEntity user,
        string refreshToken,
        JwtTokenService tokens,
        TimeProvider time,
        AdminPermissionService permissions,
        CancellationToken cancellationToken) =>
        new(
            tokens.CreateAccessToken(user),
            refreshToken,
            UserResponse.From(user, time, await permissions.GetAsync(user.Id, cancellationToken)));
}
