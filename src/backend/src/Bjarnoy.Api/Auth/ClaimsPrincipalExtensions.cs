using System.Security.Claims;

namespace Bjarnoy.Api.Auth;

public static class ClaimsPrincipalExtensions
{
    /// <summary>The account id of an authenticated caller, or null when there is no valid bearer.</summary>
    public static Guid? GetUserId(this ClaimsPrincipal principal)
    {
        ArgumentNullException.ThrowIfNull(principal);
        return principal.Identity?.IsAuthenticated == true
            && Guid.TryParse(principal.FindFirstValue(ClaimTypes.NameIdentifier), out var id)
                ? id
                : null;
    }
}
