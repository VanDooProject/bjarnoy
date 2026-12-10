using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;

namespace Bjarnoy.Api.Auth.External;

/// <summary>Discord OAuth2: authorization code + PKCE (S256), scope <c>identify</c>, identity from <c>/users/@me</c>.</summary>
/// <remarks>Config: <c>Auth:External:Discord:ClientId</c> and <c>:ClientSecret</c>, plus the shared <c>Auth:External:PublicBaseUrl</c>.</remarks>
public sealed class DiscordLoginProvider(HttpClient http, IConfiguration configuration, ExternalLoginUrls urls) : IExternalLoginProvider
{
    public const string ProviderId = "discord";

    private static readonly Uri AuthorizeEndpoint = new("https://discord.com/oauth2/authorize");
    private static readonly Uri TokenEndpoint = new("https://discord.com/api/oauth2/token");
    private static readonly Uri MeEndpoint = new("https://discord.com/api/users/@me");

    private string? ClientId => configuration["Auth:External:Discord:ClientId"];

    private string? ClientSecret => configuration["Auth:External:Discord:ClientSecret"];

    public string Id => ProviderId;

    public string Name => "Discord";

    public bool IsConfigured => !string.IsNullOrWhiteSpace(ClientId) && !string.IsNullOrWhiteSpace(ClientSecret) && urls.IsConfigured;

    public Uri BuildAuthorizeUrl(string state, string codeChallenge, Uri redirectUri) =>
        new(QueryHelpers.AddQueryString(AuthorizeEndpoint.ToString(), new Dictionary<string, string?>
        {
            ["client_id"] = ClientId,
            ["response_type"] = "code",
            ["redirect_uri"] = redirectUri.ToString(),
            ["scope"] = "identify",
            ["state"] = state,
            ["code_challenge"] = codeChallenge,
            ["code_challenge_method"] = "S256",
        }));

    public async Task<ExternalIdentity> ResolveAsync(
        IQueryCollection callbackQuery, string codeVerifier, Uri redirectUri, CancellationToken cancellationToken)
    {
        var code = callbackQuery["code"].ToString();
        if (string.IsNullOrEmpty(code))
        {
            throw new ExternalLoginProviderException("Discord callback has no code.");
        }

        try
        {
            using var tokenRequest = new HttpRequestMessage(HttpMethod.Post, TokenEndpoint)
            {
                Content = new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["grant_type"] = "authorization_code",
                    ["code"] = code,
                    ["redirect_uri"] = redirectUri.ToString(),
                    ["client_id"] = ClientId!,
                    ["client_secret"] = ClientSecret!,
                    ["code_verifier"] = codeVerifier,
                }),
            };
            using var tokenResponse = await http.SendAsync(tokenRequest, cancellationToken);
            tokenResponse.EnsureSuccessStatusCode();
            using var tokenJson = await JsonDocument.ParseAsync(
                await tokenResponse.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
            var accessToken = tokenJson.RootElement.GetProperty("access_token").GetString();
            if (string.IsNullOrEmpty(accessToken))
            {
                throw new ExternalLoginProviderException("Discord returned no access token.");
            }

            using var meRequest = new HttpRequestMessage(HttpMethod.Get, MeEndpoint);
            meRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
            using var meResponse = await http.SendAsync(meRequest, cancellationToken);
            meResponse.EnsureSuccessStatusCode();
            using var me = await JsonDocument.ParseAsync(
                await meResponse.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);

            var id = me.RootElement.GetProperty("id").GetString();
            if (string.IsNullOrEmpty(id))
            {
                throw new ExternalLoginProviderException("Discord returned no user id.");
            }

            var displayName = StringProperty(me.RootElement, "global_name") ?? StringProperty(me.RootElement, "username") ?? id;
            return new ExternalIdentity(id, displayName);
        }
        catch (Exception ex) when (
            ExternalLoginHttp.IsProviderFailure(ex, cancellationToken)
            || ex is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            throw new ExternalLoginProviderException("Discord identity lookup failed.", ex);
        }
    }

    private static string? StringProperty(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
        && !string.IsNullOrWhiteSpace(value.GetString())
            ? value.GetString()
            : null;
}
