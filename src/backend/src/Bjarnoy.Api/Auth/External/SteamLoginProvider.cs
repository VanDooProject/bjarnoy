using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.WebUtilities;

namespace Bjarnoy.Api.Auth.External;

/// <summary>
/// Steam sign-in: OpenID 2.0 (not OAuth, so the PKCE values of the shared flow are unused). The assertion is verified by
/// posting it back to Steam (<c>check_authentication</c>); the display name is the persona name from the Web API.
/// </summary>
/// <remarks>Config: <c>Auth:External:Steam:ApiKey</c> (a Steam Web API key, used only for the persona lookup).</remarks>
public sealed partial class SteamLoginProvider(HttpClient http, IConfiguration configuration) : IExternalLoginProvider
{
    public const string ProviderId = "steam";

    private const string OpenIdNamespace = "http://specs.openid.net/auth/2.0";
    private const string IdentifierSelect = "http://specs.openid.net/auth/2.0/identifier_select";
    private const string OpenIdEndpoint = "https://steamcommunity.com/openid/login";

    private static readonly Uri PlayerSummariesEndpoint = new("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/");

    /// <summary>Fields Steam must have signed; an unsigned field could be swapped by whoever forwards the assertion.</summary>
    private static readonly string[] RequiredSigned = ["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce"];

    private string? ApiKey => configuration["Auth:External:Steam:ApiKey"];

    public string Id => ProviderId;

    public string Name => "Steam";

    public bool IsConfigured => !string.IsNullOrWhiteSpace(ApiKey);

    public Uri BuildAuthorizeUrl(string state, string codeChallenge, Uri redirectUri) =>
        new(QueryHelpers.AddQueryString(OpenIdEndpoint, new Dictionary<string, string?>
        {
            ["openid.ns"] = OpenIdNamespace,
            ["openid.mode"] = "checkid_setup",
            ["openid.return_to"] = ReturnTo(redirectUri, state),
            ["openid.realm"] = redirectUri.GetLeftPart(UriPartial.Authority),
            ["openid.identity"] = IdentifierSelect,
            ["openid.claimed_id"] = IdentifierSelect,
        }));

    public async Task<ExternalIdentity> ResolveAsync(
        IQueryCollection callbackQuery, string codeVerifier, Uri redirectUri, CancellationToken cancellationToken)
    {
        var mode = callbackQuery["openid.mode"].ToString();
        if (mode == "cancel")
        {
            throw new ExternalLoginCancelledException();
        }

        if (mode != "id_res" || callbackQuery["openid.ns"] != OpenIdNamespace)
        {
            throw new ExternalLoginProviderException("Steam callback is not a positive assertion.");
        }

        if (callbackQuery["openid.return_to"] != ReturnTo(redirectUri, callbackQuery["state"].ToString())
            || callbackQuery["openid.op_endpoint"] != OpenIdEndpoint)
        {
            throw new ExternalLoginProviderException("Steam assertion is not for this login.");
        }

        var claimedId = callbackQuery["openid.claimed_id"].ToString();
        var match = ClaimedIdPattern().Match(claimedId);
        if (!match.Success || callbackQuery["openid.identity"] != claimedId)
        {
            throw new ExternalLoginProviderException("Steam assertion carries no valid SteamID.");
        }

        var signed = callbackQuery["openid.signed"].ToString().Split(',');
        if (RequiredSigned.Any(field => !signed.Contains(field)))
        {
            throw new ExternalLoginProviderException("Steam assertion does not sign the identity.");
        }

        var steamId = match.Groups[1].Value;
        try
        {
            await VerifyAssertionAsync(callbackQuery, cancellationToken);
        }
        catch (Exception ex) when (
            ex is HttpRequestException || (ex is TaskCanceledException && !cancellationToken.IsCancellationRequested))
        {
            throw new ExternalLoginProviderException("Steam verification failed.", ex);
        }

        return new ExternalIdentity(steamId, await PersonaNameAsync(steamId, cancellationToken));
    }

    private static string ReturnTo(Uri redirectUri, string state) =>
        QueryHelpers.AddQueryString(redirectUri.ToString(), "state", state);

    private async Task VerifyAssertionAsync(IQueryCollection callbackQuery, CancellationToken cancellationToken)
    {
        var fields = callbackQuery
            .Where(q => q.Key.StartsWith("openid.", StringComparison.Ordinal))
            .ToDictionary(q => q.Key, q => q.Value.ToString());
        fields["openid.mode"] = "check_authentication";

        using var request = new HttpRequestMessage(HttpMethod.Post, OpenIdEndpoint) { Content = new FormUrlEncodedContent(fields) };
        using var response = await http.SendAsync(request, cancellationToken);
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!body.Split('\n').Any(line => line.Trim() == "is_valid:true"))
        {
            throw new ExternalLoginProviderException("Steam did not confirm the assertion.");
        }
    }

    /// <summary>The persona name, or empty when Steam's Web API fails: the login still works, only the name suggestion is lost.</summary>
    private async Task<string> PersonaNameAsync(string steamId, CancellationToken cancellationToken)
    {
        try
        {
            var url = QueryHelpers.AddQueryString(PlayerSummariesEndpoint.ToString(), new Dictionary<string, string?>
            {
                ["key"] = ApiKey,
                ["steamids"] = steamId,
            });
            using var response = await http.GetAsync(url, cancellationToken);
            response.EnsureSuccessStatusCode();
            using var json = await JsonDocument.ParseAsync(
                await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
            var player = json.RootElement.GetProperty("response").GetProperty("players")[0];
            return player.GetProperty("personaname").GetString() ?? string.Empty;
        }
        catch (Exception ex) when (
            ex is HttpRequestException or JsonException or KeyNotFoundException or InvalidOperationException
                or ArgumentOutOfRangeException or IndexOutOfRangeException
            || (ex is TaskCanceledException && !cancellationToken.IsCancellationRequested))
        {
            return string.Empty;
        }
    }

    [GeneratedRegex(@"^https://steamcommunity\.com/openid/id/(\d{17})$")]
    private static partial Regex ClaimedIdPattern();
}
