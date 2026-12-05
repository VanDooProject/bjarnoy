using System.Security.Claims;
using Bjarnoy.Api.Auth;
using Bjarnoy.Api.Contracts;
using Bjarnoy.Infrastructure.Services;

namespace Bjarnoy.Api.Endpoints;

/// <summary>Two-factor (TOTP) management: <c>/api/v1/auth/2fa/*</c>. Mapped into the auth group, so API keys are refused.</summary>
public static class TwoFactorEndpoints
{
    public static RouteGroupBuilder MapTwoFactorEndpoints(this RouteGroupBuilder auth)
    {
        ArgumentNullException.ThrowIfNull(auth);

        var twoFactor = auth.MapGroup("/2fa").RequireAuthorization();

        twoFactor.MapGet("/", Status)
            .WithName("TwoFactorStatus")
            .WithSummary("Whether two-factor is on and how many recovery codes are left.");

        twoFactor.MapPost("/setup", Setup)
            .WithName("TwoFactorSetup")
            .WithSummary("Creates a pending secret for an authenticator app; two-factor stays off until enabled.");

        twoFactor.MapPost("/enable", Enable)
            .WithName("TwoFactorEnable")
            .WithSummary("Confirms the pending secret with a code, switches two-factor on and returns the recovery codes once.");

        twoFactor.MapPost("/disable", Disable)
            .WithName("TwoFactorDisable")
            .WithSummary("Switches two-factor off; needs an authenticator code or a recovery code.");

        twoFactor.MapPost("/recovery-codes", RegenerateRecoveryCodes)
            .WithName("TwoFactorRecoveryCodes")
            .WithSummary("Replaces the recovery codes with ten new ones; needs an authenticator code or a recovery code.");

        return auth;
    }

    private static async Task<IResult> Status(
        ClaimsPrincipal principal, TwoFactorService service, CancellationToken cancellationToken)
    {
        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        return await service.GetStatusAsync(id, cancellationToken) is { } status
            ? Results.Ok(new TwoFactorStatusResponse(status.Enabled, status.RecoveryCodesLeft))
            : Unauthenticated();
    }

    private static async Task<IResult> Setup(
        TwoFactorSetupRequest request, ClaimsPrincipal principal, TwoFactorService service, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        var (outcome, setup) = await service.SetupAsync(id, request.Password, cancellationToken);
        return outcome == TwoFactorOutcome.Success
            ? Results.Ok(new TwoFactorSetupResponse(setup!.Secret, setup.OtpauthUri))
            : Failure(outcome);
    }

    private static async Task<IResult> Enable(
        TwoFactorEnableRequest request, ClaimsPrincipal principal, TwoFactorService service, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        var (outcome, codes) = await service.EnableAsync(id, request.Code, request.RefreshToken, cancellationToken);
        return outcome == TwoFactorOutcome.Success
            ? Results.Ok(new TwoFactorRecoveryCodesResponse(codes!))
            : Failure(outcome);
    }

    private static async Task<IResult> Disable(
        TwoFactorCodeRequest request, ClaimsPrincipal principal, TwoFactorService service, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        var outcome = await service.DisableAsync(id, request.Code, cancellationToken);
        return outcome == TwoFactorOutcome.Success ? Results.NoContent() : Failure(outcome);
    }

    private static async Task<IResult> RegenerateRecoveryCodes(
        TwoFactorCodeRequest request, ClaimsPrincipal principal, TwoFactorService service, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (principal.GetUserId() is not { } id)
        {
            return Unauthenticated();
        }

        var (outcome, codes) = await service.RegenerateRecoveryCodesAsync(id, request.Code, cancellationToken);
        return outcome == TwoFactorOutcome.Success
            ? Results.Ok(new TwoFactorRecoveryCodesResponse(codes!))
            : Failure(outcome);
    }

    private static IResult Failure(TwoFactorOutcome outcome) => outcome switch
    {
        TwoFactorOutcome.InvalidCode => Error("invalidCode", StatusCodes.Status400BadRequest),
        TwoFactorOutcome.InvalidPassword => Error("invalidPassword", StatusCodes.Status400BadRequest),
        TwoFactorOutcome.TooManyAttempts => Error("tooManyAttempts", StatusCodes.Status429TooManyRequests),
        TwoFactorOutcome.AlreadyEnabled => Error("alreadyEnabled", StatusCodes.Status409Conflict),
        TwoFactorOutcome.NotEnabled => Error("notEnabled", StatusCodes.Status409Conflict),
        TwoFactorOutcome.LastSecondFactor => Error("lastSecondFactor", StatusCodes.Status409Conflict),
        TwoFactorOutcome.SetupRequired => Error("setupRequired", StatusCodes.Status409Conflict),
        _ => Unauthenticated(),
    };

    private static IResult Error(string error, int status) => Results.Json(new AuthErrorResponse(error), statusCode: status);

    private static IResult Unauthenticated() => Error("authentication_required", StatusCodes.Status401Unauthorized);
}
