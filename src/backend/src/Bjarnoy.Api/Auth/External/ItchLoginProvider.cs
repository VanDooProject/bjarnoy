using System.Net.Http.Headers;
using System.Text.Json;
using Bjarnoy.Infrastructure.Entities;
using Microsoft.AspNetCore.WebUtilities;

namespace Bjarnoy.Api.Auth.External;

/// <summary>
/// itch.io OAuth, implicit flow only: scope <c>profile:me</c>, no client secret, no code exchange, no PKCE. The access
/// token comes back in the URL fragment of the frontend's done page (never to the API); the page posts it to
/// <c>/auth/external/itch/token</c> and the identity is read from <c>/api/1/key/me</c>.
/// </summary>
/// <remarks>Config: <c>Auth:External:Itch:ClientId</c> plus the shared <c>Auth:External:PublicBaseUrl</c>. The API callback route is not used for itch.</remarks>
public sealed class ItchLoginProvider(HttpClient http, IConfiguration configuration, ExternalLoginUrls urls) : ITokenLoginProvider
{
    public const string ProviderId = ExternalLoginRules.ItchProviderId;

    private static readonly Uri AuthorizeEndpoint = new("https://itch.io/user/oauth");
    private static readonly Uri MeEndpoint = new("https://itch.io/api/1/key/me");

    private string? ClientId => configuration["Auth:External:Itch:ClientId"];

    public string Id => ProviderId;

    public string Name => "itch.io";

    public bool IsConfigured => !string.IsNullOrWhiteSpace(ClientId) && urls.IsConfigured;

    /// <summary>The redirect is the frontend's done route on the configured public base URL (not the API callback in <paramref name="redirectUri"/>), where the token fragment lands.</summary>
    public Uri BuildAuthorizeUrl(string state, string codeChallenge, Uri redirectUri) =>
        new(QueryHelpers.AddQueryString(AuthorizeEndpoint.ToString(), new Dictionary<string, string?>
        {
            ["client_id"] = ClientId,
            ["scope"] = "profile:me",
            ["response_type"] = "token",
            ["redirect_uri"] = urls.DoneUri.ToString(),
            ["state"] = state,
        }));

    public Task<ExternalIdentity> ResolveAsync(
        IQueryCollection callbackQuery, string codeVerifier, Uri redirectUri, CancellationToken cancellationToken) =>
        throw new ExternalLoginProviderException("itch.io has no API callback; the token is posted by the browser.");

    public async Task<ExternalIdentity> ResolveTokenAsync(string accessToken, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(accessToken))
        {
            throw new ExternalLoginProviderException("itch.io access token is empty.");
        }

        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, MeEndpoint);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
            using var response = await http.SendAsync(request, cancellationToken);
            response.EnsureSuccessStatusCode();
            using var me = await JsonDocument.ParseAsync(
                await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);

            var user = me.RootElement.GetProperty("user");
            var id = user.GetProperty("id").GetRawText();
            if (user.GetProperty("id").ValueKind != JsonValueKind.Number || string.IsNullOrEmpty(id))
            {
                throw new ExternalLoginProviderException("itch.io returned no user id.");
            }

            var displayName = StringProperty(user, "display_name") ?? StringProperty(user, "username") ?? id;
            return new ExternalIdentity(id, displayName);
        }
        catch (Exception ex) when (
            ex is JsonException or KeyNotFoundException or InvalidOperationException or FormatException
            || ExternalLoginHttp.IsProviderFailure(ex, cancellationToken))
        {
            throw new ExternalLoginProviderException("itch.io identity lookup failed.", ex);
        }
    }

    private static string? StringProperty(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
        && !string.IsNullOrWhiteSpace(value.GetString())
            ? value.GetString()
            : null;
}
