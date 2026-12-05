namespace Bjarnoy.Api.Auth.External;

/// <param name="ProviderUserId">The provider's stable id for the person (never the display name).</param>
public sealed record ExternalIdentity(string ProviderUserId, string DisplayName);

/// <summary>Thrown by a provider when the callback cannot be turned into an identity; the callback reports <c>providerError</c>.</summary>
public sealed class ExternalLoginProviderException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>Thrown by a provider when the player backed out at the provider itself; the callback reports <c>cancelled</c>.</summary>
public sealed class ExternalLoginCancelledException() : Exception("The player cancelled the login at the provider.");

/// <summary>
/// One external login provider. Hand-rolled over <see cref="HttpClient"/>: provider tokens are only used to read the
/// identity and are discarded, the result of a login is always our own token pair.
/// </summary>
public interface IExternalLoginProvider
{
    /// <summary>Route/storage id: <c>discord</c>, <c>steam</c>, <c>itch</c>.</summary>
    string Id { get; }

    /// <summary>Shown to players.</summary>
    string Name { get; }

    /// <summary>True when its credentials are set in config; unconfigured providers are not listed and cannot be started.</summary>
    bool IsConfigured { get; }

    Uri BuildAuthorizeUrl(string state, string codeChallenge, Uri redirectUri);

    /// <exception cref="ExternalLoginProviderException">The callback carries no usable identity.</exception>
    /// <exception cref="ExternalLoginCancelledException">The callback says the player cancelled (for providers that do not signal it with <c>error=access_denied</c>).</exception>
    Task<ExternalIdentity> ResolveAsync(
        IQueryCollection callbackQuery, string codeVerifier, Uri redirectUri, CancellationToken cancellationToken);
}

/// <summary>
/// A provider with no redirect-back code exchange (OAuth implicit flow): the access token lands in the URL fragment of
/// the frontend's done page and is posted to the API, which verifies it here. Its API callback route is not used.
/// </summary>
public interface ITokenLoginProvider : IExternalLoginProvider
{
    /// <exception cref="ExternalLoginProviderException">The token is not valid or the provider cannot be reached.</exception>
    Task<ExternalIdentity> ResolveTokenAsync(string accessToken, CancellationToken cancellationToken);
}
