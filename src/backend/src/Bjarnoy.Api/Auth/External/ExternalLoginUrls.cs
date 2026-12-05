namespace Bjarnoy.Api.Auth.External;

/// <summary>
/// The one place external login URLs come from. They are built from the configured public base URL
/// (<c>Auth:External:PublicBaseUrl</c>, the origin the API is reachable at, e.g. <c>https://bjarnoy.example</c>), never
/// from the request: the Host header is attacker-controlled and OpenID 2.0 has no registered redirect URI, so a callback
/// URL taken from the request would let an assertion issued for another site be replayed here.
/// </summary>
public sealed class ExternalLoginUrls(IConfiguration configuration)
{
    public const string ConfigKey = "Auth:External:PublicBaseUrl";

    /// <summary>The configured base URL, or null when it is unset or not an absolute http(s) URL.</summary>
    public Uri? BaseUrl =>
        Uri.TryCreate(configuration[ConfigKey]?.Trim().TrimEnd('/'), UriKind.Absolute, out var url)
        && (url.Scheme == Uri.UriSchemeHttps || url.Scheme == Uri.UriSchemeHttp)
            ? url
            : null;

    /// <summary>Providers count as configured only with a base URL, next to their own credentials.</summary>
    public bool IsConfigured => BaseUrl is not null;

    /// <summary>What the provider redirects back to; registered at the provider where it has such a setting.</summary>
    public Uri CallbackUri(string providerId) =>
        new($"{BaseUrl!.ToString().TrimEnd('/')}/api/v1/auth/external/{providerId}/callback");

    /// <summary>The frontend's done route on the same origin; where a token-in-fragment provider (itch.io) redirects the browser.</summary>
    public Uri DoneUri => new($"{BaseUrl!.ToString().TrimEnd('/')}/auth/external/done");

    /// <summary>Scheme and host (with port) of the base URL: Steam's <c>openid.realm</c>.</summary>
    public string Realm => BaseUrl!.GetLeftPart(UriPartial.Authority);
}
