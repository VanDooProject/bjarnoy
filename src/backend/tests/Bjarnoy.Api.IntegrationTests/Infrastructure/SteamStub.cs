using System.Net;
using System.Net.Http.Json;

namespace Bjarnoy.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Stands in for steamcommunity.com (OpenID <c>check_authentication</c>) and api.steampowered.com
/// (<c>GetPlayerSummaries</c>). An assertion is valid when its <c>openid.response_nonce</c> is in <see cref="ValidNonces"/>.
/// </summary>
public sealed class SteamStub : HttpMessageHandler
{
    public const string ApiKey = "test-steam-key";

    public HashSet<string> ValidNonces { get; } = [];

    /// <summary>SteamID64 → persona name.</summary>
    public Dictionary<string, string> Personas { get; } = [];

    /// <summary>Makes the persona lookup answer 500.</summary>
    public bool PersonaLookupFails { get; set; }

    /// <summary>How <c>check_authentication</c> misbehaves; null answers normally.</summary>
    public HttpStatusCode? VerificationStatus { get; set; }

    /// <summary>Makes <c>check_authentication</c> time out.</summary>
    public bool VerificationTimesOut { get; set; }

    /// <summary>The form fields of the last <c>check_authentication</c> request.</summary>
    public Dictionary<string, string> LastVerification { get; private set; } = [];

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var uri = request.RequestUri!;
        if (uri.Host == "steamcommunity.com" && uri.AbsolutePath == "/openid/login" && request.Method == HttpMethod.Post)
        {
            var form = System.Web.HttpUtility.ParseQueryString(await request.Content!.ReadAsStringAsync(cancellationToken));
            LastVerification = form.AllKeys.ToDictionary(k => k!, k => form[k]!);
            Assert.Equal("check_authentication", form["openid.mode"]);
            if (VerificationTimesOut)
            {
                throw new TaskCanceledException("simulated timeout");
            }

            if (VerificationStatus is { } status)
            {
                return new HttpResponseMessage(status);
            }

            var valid = ValidNonces.Contains(form["openid.response_nonce"] ?? string.Empty);
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent($"ns:{form["openid.ns"]}\nis_valid:{(valid ? "true" : "false")}\n"),
            };
        }

        if (uri.Host == "api.steampowered.com" && uri.AbsolutePath == "/ISteamUser/GetPlayerSummaries/v2/")
        {
            var query = System.Web.HttpUtility.ParseQueryString(uri.Query);
            Assert.Equal(ApiKey, query["key"]);
            if (PersonaLookupFails)
            {
                return new HttpResponseMessage(HttpStatusCode.InternalServerError);
            }

            var players = Personas.TryGetValue(query["steamids"]!, out var name)
                ? new[] { new { steamid = query["steamids"], personaname = name } }
                : [];
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new { response = new { players } }) };
        }

        return new HttpResponseMessage(HttpStatusCode.NotFound);
    }
}
